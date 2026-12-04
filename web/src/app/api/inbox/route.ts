import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { careerOpsRoot, rootScript } from "@/lib/career-ops";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";
import { coreProfileEnv } from "@/lib/core/profile-path.mjs";
import { readJsonObject } from "@/lib/json-body";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type InboxItem = {
  id: number;
  done: boolean;
  timestamp: string;
  request: string;
  result?: string;
  raw: string;
};

function getInboxPath(root: string): string {
  const override = process.env.CAREER_OPS_INBOX?.trim();
  return override ? path.resolve(override) : path.join(root, "data", "agent-inbox.md");
}

function parseInbox(content: string): InboxItem[] {
  const lines = content.split("\n");
  const items: InboxItem[] = [];

  let idx = 1;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    const match = /^- \[([ xX])\]\s*(.*)$/.exec(trimmed);
    if (!match) continue;

    const done = match[1].toLowerCase() === "x";
    const fullText = match[2];

    let timestamp = "";
    let request = fullText;
    let result: string | undefined = undefined;

    // Only parse result annotations on completed entries so literal
    // "→ result:" text in pending requests is preserved verbatim.
    if (done) {
      const resultSplit = fullText.split(/\s*→\s*result:\s*/i);
      if (resultSplit.length > 1) {
        request = resultSplit[0];
        result = resultSplit.slice(1).join(" → result: ").trim();
      }
    }

    const stampMatch = /^(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})\s*—\s*(.*)$/.exec(request);
    if (stampMatch) {
      timestamp = stampMatch[1];
      request = stampMatch[2];
    }

    items.push({
      id: idx++,
      done,
      timestamp,
      request,
      result,
      raw: lines[i],
    });
  }

  return items;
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
  if (/does not contain --expect|already (resolved|pending)/i.test(message)) return 409;
  if (/needs a|unrecognized flag/i.test(message)) return 400;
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
    }>(req);
    if (!body) {
      return Response.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const { action, request, id, done, result, expect } = body;
    const root = careerOpsRoot();
    const inboxPath = getInboxPath(root);
    const expectText = typeof expect === "string" ? expect.replace(/[\r\n\t]+/g, " ").trim() : "";

    let cliArgs: string[] | null = null;

    if (action === "add") {
      if (typeof request !== "string" || !request.trim()) {
        return Response.json({ error: "Request text is required" }, { status: 400 });
      }
      const singleLine = request.replace(/[\r\n\t]+/g, " ").trim();
      cliArgs = ["add", singleLine];
    } else if (action === "resolve" || action === "toggle") {
      if (typeof id !== "number" || !Number.isInteger(id) || id < 1) {
        return Response.json({ error: "A valid integer id is required" }, { status: 400 });
      }

      let targetDone: boolean;
      if (action === "resolve") {
        targetDone = done !== undefined ? Boolean(done) : true;
      } else if (done !== undefined) {
        targetDone = Boolean(done);
      } else {
        const read = readInboxFile(inboxPath);
        const current = read.exists ? parseInbox(read.content).find((item) => item.id === id) : undefined;
        if (!current) {
          return Response.json({ error: "Item not found" }, { status: 404 });
        }
        targetDone = !current.done;
      }

      if (targetDone) {
        cliArgs = ["resolve", String(id)];
        if (expectText) cliArgs.push("--expect", expectText);
        if (typeof result === "string" && result.trim()) {
          const cleanResult = result.replace(/[\r\n\t]+/g, " ").trim();
          if (cleanResult) cliArgs.push("--result", cleanResult);
        }
      } else {
        cliArgs = ["reopen", String(id)];
        if (expectText) cliArgs.push("--expect", expectText);
      }
    } else if (action === "delete") {
      if (typeof id !== "number" || !Number.isInteger(id) || id < 1) {
        return Response.json({ error: "A valid integer id is required" }, { status: 400 });
      }
      cliArgs = ["delete", String(id)];
      if (expectText) cliArgs.push("--expect", expectText);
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
