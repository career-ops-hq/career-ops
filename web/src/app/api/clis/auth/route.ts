import fs from "node:fs";
import path from "node:path";
import { careerOpsRoot } from "@/lib/career-ops";
import { atomicWrite0600 } from "@/lib/clis-auth";
import { detectClis, resolveCli } from "@/lib/clis";
import { resolveUserFileWriteTarget } from "@/lib/core/safe-write";
import { readJsonObject } from "@/lib/json-body";
import { spawnDetachedCli } from "@/lib/spawn-cli.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_PROVIDERS: Record<string, string> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  google: "GEMINI_API_KEY",
  gemini: "GEMINI_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
};

const LOGIN_FLOWS: Record<string, { url: string; args: string[] }> = {
  claude: { url: "https://claude.ai/login", args: ["auth", "login"] },
  agy: { url: "https://antigravity.google", args: ["auth", "login"] },
  antigravity: { url: "https://antigravity.google", args: ["auth", "login"] },
  codex: { url: "https://platform.openai.com/api-keys", args: [] },
};

function parseEnvFile(content: string): Record<string, string> {
  const vars: Record<string, string> = Object.create(null);
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    if (key) vars[key] = value;
  }
  return vars;
}

function launchDetachedLogin(binPath: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let child;
    try {
      child = spawnDetachedCli(binPath, args, { stdio: "ignore" });
    } catch (err) {
      reject(err);
      return;
    }
    child.once("error", (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
    child.once("spawn", () => {
      if (settled) return;
      settled = true;
      child.unref();
      resolve();
    });
  });
}

export async function GET() {
  const envPath = path.join(careerOpsRoot(), ".career-ops.env");
  let fileVars: Record<string, string> = {};
  try {
    const content = fs.readFileSync(envPath, "utf8");
    fileVars = parseEnvFile(content);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      return Response.json({ error: "Failed to read .career-ops.env" }, { status: 500 });
    }
  }

  const providers: Record<string, boolean> = {};
  for (const [provider, envKey] of Object.entries(ALLOWED_PROVIDERS)) {
    const val = fileVars[envKey] || process.env[envKey] || "";
    providers[provider] = val.trim().length > 0;
  }

  const clis = detectClis().map((c) => ({
    id: c.id,
    name: c.name,
    installed: c.installed,
    supportsLogin: Object.hasOwn(LOGIN_FLOWS, c.id),
  }));

  const authenticated =
    Object.values(providers).some(Boolean) || clis.some((c) => c.installed);

  return Response.json({
    ok: true,
    authenticated,
    providers,
    clis,
  });
}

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
    if (!Object.hasOwn(ALLOWED_PROVIDERS, provKey)) {
      return Response.json({ error: `Unsupported provider: ${provider}` }, { status: 400 });
    }
    const keyName = ALLOWED_PROVIDERS[provKey];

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

    const flow = Object.hasOwn(LOGIN_FLOWS, cliId) ? LOGIN_FLOWS[cliId] : null;
    if (!flow) {
      return Response.json(
        {
          ok: false,
          cliId,
          unsupported: true,
          error: `Interactive login is not supported for ${resolved.spec.name}. Configure its API key instead.`,
        },
        { status: 400 },
      );
    }

    if (flow.args.length > 0) {
      try {
        await launchDetachedLogin(resolved.binPath, flow.args);
      } catch (err) {
        console.error(`Failed to launch ${resolved.spec.name} login:`, err);
        return Response.json(
          { error: `Failed to launch login process for ${resolved.spec.name}.` },
          { status: 500 },
        );
      }
      return Response.json({
        ok: true,
        cliId,
        loginUrl: flow.url,
        message: `Launched login flow for ${resolved.spec.name}. Check your browser to complete authorization.`,
      });
    }

    return Response.json({
      ok: true,
      cliId,
      loginUrl: flow.url,
      message: `Connect your ${resolved.spec.name} API key at ${flow.url}.`,
    });
  }

  return Response.json({ error: "Invalid action or CLI" }, { status: 400 });
}
