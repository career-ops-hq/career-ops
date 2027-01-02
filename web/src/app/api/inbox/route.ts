import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { careerOpsRoot, rootScript } from "@/lib/career-ops";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";
import { coreProfileEnv } from "@/lib/core/profile-path.mjs";
import { parseInbox } from "@/lib/agent-inbox-parse.mjs";
import { readJsonObject } from "@/lib/json-body";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function getInboxPath(root: string): string {
  const override = process.env.CAREER_OPS_INBOX?.trim();
  return override ? path.resolve(override) : path.join(root, "data", "agent-inbox.md");
}

function readInboxFile(inboxPath: string): { exists: boolean; content: string } {
  try {
    return { exists: true, content: fs.readFileSync(inboxPath, "utf8") };
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      return { exists: false, content: "" };
    }
    throw err;
  }
}

function runInboxCli(root: string, args: string[]): Promise<{ ok: boolean; stderr: string }> {
  const codeRoot = resolveCodeRoot(process.cwd(), process.env);
  const script = rootScript("agent-inbox");
  const override = process.env.CAREER_OPS_INBOX?.trim();
  const env: NodeJS.ProcessEnv = {
    ...coreProfileEnv(root),
    CAREER_OPS_ROOT: root,
    CAREER_OPS_DATA_DIR: root,
  };
  if (override) {
    env.CAREER_OPS_INBOX = path.resolve(override);
  }

  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [script, ...args],
      { cwd: codeRoot, env, timeout: 35_000, maxBuffer: 2 << 20, windowsHide: true },
      (err, _stdout, stderr) => {
        if (err) {
          resolve({ ok: false, stderr: (stderr || err.message || "agent-inbox CLI failed").trim() });
        } else {
          resolve({ ok: true, stderr: "" });
        }
      },
    );
  });
}

function cliErrorStatus(message: string): number {
  if (/no item #\d+/i.test(message)) return 404;
  if (/does not (contain --expect|match --expect-exact|match --expect-stamp)|already (resolved|pending)/i.test(message)) return 409;
  if (/needs (a|the)|unrecognized flag/i.test(message)) return 400;
  return 500;
}

export async function GET() {
  const root = careerOpsRoot();
  const inboxPath = getInboxPath(root);

  let exists = false;
  let content = "";
  try {
    const read = readInboxFile(inboxPath);
    exists = read.exists;
    content = read.content;
  } catch {
    return Response.json({ error: "Failed to read agent inbox" }, { status: 500 });
  }

  const items = exists ? parseInbox(content) : [];
  const pendingCount = items.filter((i) => !i.done).length;
  const resolvedCount = items.filter((i) => i.done).length;

  return Response.json({
    exists,
    items,
    pendingCount,
    resolvedCount,
    totalCount: items.length,
  });
}

export async function POST(req: Request) {
  try {
    const body = await readJsonObject<{
      action?: unknown;
      request?: unknown;
      id?: unknown;
      done?: unknown;
      result?: unknown;
      expect?: unknown;
      expectExact?: unknown;
      expectTimestamp?: unknown;
    }>(req);
    if (!body) {
      return Response.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const { action, request, id, done, result, expect, expectExact, expectTimestamp } = body;
    const root = careerOpsRoot();
    const inboxPath = getInboxPath(root);
    const expectText = typeof expect === "string" ? expect.trim() : "";
    const exactText = typeof expectExact === "string" ? expectExact.trim() : "";
    const exactGuard = exactText || (action === "delete" ? expectText : "");
    const hasExactArg =
      (typeof expectExact === "string" && expectExact.length > 0) ||
      (action === "delete" && typeof expect === "string" && expect.length > 0);
    const hasStampArg = typeof expectTimestamp === "string";
    const stampGuard = hasStampArg ? expectTimestamp.trim() : "";
    const stampCliArg = stampGuard || "none";

    let cliArgs: string[] | null = null;

    if (action === "add") {
      if (typeof request !== "string" || !request.trim()) {
        return Response.json({ error: "Request text is required" }, { status: 400 });
      }
      const singleLine = request.replace(/[\r\n\t]+/g, " ").trim();
      // "--" ends flag parsing: the request text is data, never an agent-inbox
      // flag (e.g. text starting with "--supersede=" must not be consumed).
      cliArgs = ["add", "--", singleLine];
    } else if (action === "resolve" || action === "toggle") {
      if (typeof id !== "number" || !Number.isInteger(id) || id < 1) {
        return Response.json({ error: "A valid integer id is required" }, { status: 400 });
      }

      const needRead = action === "toggle" && done === undefined;
      let current;
      if (needRead || hasExactArg || hasStampArg) {
        const read = readInboxFile(inboxPath);
        current = read.exists ? parseInbox(read.content).find((item) => item.id === id) : undefined;
      }

      if (current && ((hasExactArg && current.request !== exactGuard) || (hasStampArg && current.timestamp !== stampGuard))) {
        return Response.json(
          { error: `Item #${id} does not match expected item` },
          { status: 409 },
        );
      }

      let targetDone: boolean;
      if (action === "resolve") {
        targetDone = done !== undefined ? Boolean(done) : true;
      } else if (done !== undefined) {
        targetDone = Boolean(done);
      } else {
        if (!current) {
          return Response.json({ error: "Item not found" }, { status: 404 });
        }
        targetDone = !current.done;
      }

      if (targetDone) {
        cliArgs = ["resolve", String(id)];
        if (exactGuard) cliArgs.push(`--expect-exact=${exactGuard}`);
        else if (expectText) cliArgs.push(`--expect=${expectText}`);
        if (hasStampArg) cliArgs.push(`--expect-stamp=${stampCliArg}`);
        if (typeof result === "string" && result.trim()) {
          const cleanResult = result.replace(/[\r\n\t]+/g, " ").trim();
          if (cleanResult) cliArgs.push(`--result=${cleanResult}`);
        }
      } else {
        cliArgs = ["reopen", String(id)];
        if (exactGuard) cliArgs.push(`--expect-exact=${exactGuard}`);
        else if (expectText) cliArgs.push(`--expect=${expectText}`);
        if (hasStampArg) cliArgs.push(`--expect-stamp=${stampCliArg}`);
      }
    } else if (action === "delete") {
      if (typeof id !== "number" || !Number.isInteger(id) || id < 1) {
        return Response.json({ error: "A valid integer id is required" }, { status: 400 });
      }
      // `done` is the state the page showed. An open copy of a finished item can
      // have the same request and minute, and move into its place.
      const hasDoneArg = typeof done === "boolean";
      if (hasExactArg || hasStampArg || hasDoneArg) {
        const read = readInboxFile(inboxPath);
        const current = read.exists ? parseInbox(read.content).find((item) => item.id === id) : undefined;
        if (
          current &&
          ((hasExactArg && current.request !== exactGuard) ||
            (hasStampArg && current.timestamp !== stampGuard) ||
            (hasDoneArg && current.done !== done))
        ) {
          return Response.json(
            { error: `Item #${id} does not match expected item` },
            { status: 409 },
          );
        }
      }
      cliArgs = ["delete", String(id)];
      if (exactGuard) cliArgs.push(`--expect-exact=${exactGuard}`);
      if (hasStampArg) cliArgs.push(`--expect-stamp=${stampCliArg}`);
    } else if (action === "clear-resolved") {
      cliArgs = ["clear-resolved"];
    } else {
      return Response.json({ error: "Invalid action" }, { status: 400 });
    }

    const cliRes = await runInboxCli(root, cliArgs);
    if (!cliRes.ok) {
      return Response.json({ error: cliRes.stderr }, { status: cliErrorStatus(cliRes.stderr) });
    }

    const read = readInboxFile(inboxPath);
    const items = read.exists ? parseInbox(read.content) : [];
    return Response.json({ ok: true, items });
  } catch (err) {
    return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
