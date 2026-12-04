import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { careerOpsRoot } from "@/lib/career-ops";
import { atomicWrite0600 } from "@/lib/clis-auth";
import { resolveCli } from "@/lib/clis";
import { resolveUserFileWriteTarget } from "@/lib/core/safe-write";
import { readJsonObject } from "@/lib/json-body";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_PROVIDERS: Record<string, string> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  google: "GEMINI_API_KEY",
  gemini: "GEMINI_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
};

export async function POST(req: Request) {
  const body = await readJsonObject<{
    cliId?: unknown;
    action?: unknown;
    apiKey?: unknown;
    provider?: unknown;
  }>(req);
  if (!body) {
    return Response.json({ error: "Expected a JSON object" }, { status: 400 });
  }

  const action = typeof body.action === "string" ? body.action.trim() : "";

  if (action === "save-key") {
    const rawKey = body.apiKey;
    if (typeof rawKey !== "string" || !rawKey.trim()) {
      return Response.json({ error: "API Key is required" }, { status: 400 });
    }
    if (/[\r\n]/.test(rawKey)) {
      return Response.json({ error: "API Key must not contain newlines" }, { status: 400 });
    }

    const provider = typeof body.provider === "string" ? body.provider : "";
    const provKey = provider.toLowerCase().trim();
    const keyName = ALLOWED_PROVIDERS[provKey];
    if (!keyName) {
      return Response.json({ error: `Unsupported provider: ${provider}` }, { status: 400 });
    }

    const trimmedKey = rawKey.trim();
    let target: string;
    try {
      target = resolveUserFileWriteTarget(path.join(careerOpsRoot(), ".career-ops.env"));
    } catch (err) {
      console.error("Failed to resolve .career-ops.env path:", err);
      return Response.json({ error: "Failed to resolve .career-ops.env path" }, { status: 500 });
    }

    let lines: string[] = [];
    try {
      const existing = fs.readFileSync(target, "utf8");
      lines = existing.split(/\r?\n/).filter((l, idx, arr) => idx < arr.length - 1 || l.length > 0);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        console.error("Failed to read .career-ops.env:", err);
        return Response.json({ error: "Failed to read .career-ops.env" }, { status: 500 });
      }
    }

    const prefix = `${keyName}=`;
    let replaced = false;
    const nextLines = lines.map((line) => {
      if (line.startsWith(prefix)) {
        replaced = true;
        return `${prefix}${trimmedKey}`;
      }
      return line;
    });
    if (!replaced) {
      nextLines.push(`${prefix}${trimmedKey}`);
    }
    const nextContent = nextLines.join("\n") + "\n";

    try {
      atomicWrite0600(target, nextContent);
    } catch (err) {
      console.error("Failed to persist .career-ops.env:", err);
      return Response.json({ error: "Failed to persist API key to file" }, { status: 500 });
    }

    process.env[keyName] = trimmedKey;

    return Response.json({
      ok: true,
      provider: provKey,
      authenticated: true,
      message: `Successfully connected ${provKey} key`,
    });
  }

  const cliId = typeof body.cliId === "string" ? body.cliId.trim() : "";
  if (cliId) {
    const resolved = resolveCli(cliId);
    if (!resolved) {
      return Response.json({ error: `CLI '${cliId}' is not installed on your system.` }, { status: 404 });
    }

    let loginUrl = "";
    let loginArgs: string[] = [];
    if (cliId === "claude") {
      loginUrl = "https://claude.ai/login";
      loginArgs = ["login"];
    } else if (cliId === "agy" || cliId === "antigravity") {
      loginUrl = "https://antigravity.google";
      loginArgs = ["auth", "login"];
    } else if (cliId === "codex") {
      loginUrl = "https://platform.openai.com/api-keys";
    }

    if (loginArgs.length > 0) {
      try {
        const child = spawn(resolved.binPath, loginArgs, {
          detached: true,
          stdio: "ignore",
          windowsHide: true,
        });
        child.on("error", (err) => {
          console.error(`Failed to launch ${resolved.spec.name} login:`, err);
        });
        child.unref();
      } catch (err) {
        console.error("Failed to spawn login process:", err);
      }
    }

    return Response.json({
      ok: true,
      cliId,
      loginUrl,
      message: `Launched login flow for ${resolved.spec.name}. Check your browser to complete authorization.`,
    });
  }

  return Response.json({ error: "Invalid action or CLI" }, { status: 400 });
}
