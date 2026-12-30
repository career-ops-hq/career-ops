// inbox POST add: request text is passed as one argv token after "add" with no
// "--" separator. agent-inbox.mjs add() scans argv for --supersede and reads
// "--supersede=<prefix>" out of the single token, so request text that starts
// with --supersede= is consumed as a flag instead of being queued as text (the
// route's request is then refused as empty). The text is data, not a flag:
// separate it with "--" and have add() treat everything after it literally.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const { POST: postInbox } = await import("../../src/app/api/inbox/route.ts");

test("add text that starts with --supersede= is queued as text, not consumed as a flag", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "career-ops-inbox-flag-"));
  const inboxPath = path.join(root, "data", "agent-inbox.md");
  mkdirSync(path.join(root, "data"), { recursive: true });
  const prev = { root: process.env.CAREER_OPS_ROOT, inbox: process.env.CAREER_OPS_INBOX, code: process.env.CAREER_OPS_CODE_ROOT };
  process.env.CAREER_OPS_ROOT = root;
  process.env.CAREER_OPS_INBOX = inboxPath;
  process.env.CAREER_OPS_CODE_ROOT = REPO_ROOT;
  try {
    writeFileSync(inboxPath, "# Agent Inbox\n\n- [ ] 2026-12-01 10:00 — pending: old item\n");
    const res = await postInbox(new Request("http://fixture.invalid/api/inbox", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "add", request: "--supersede=pending: new text" }),
    }));
    assert.equal(res.status, 200, await res.clone().text());
    const text = readFileSync(inboxPath, "utf8");
    assert.match(text, /pending: old item/, "the --supersede text resolved an existing pending item");
    assert.ok(text.includes("--supersede=pending: new text"), `text not queued as data:\n${text}`);
  } finally {
    for (const [k, v] of Object.entries({ CAREER_OPS_ROOT: prev.root, CAREER_OPS_INBOX: prev.inbox, CAREER_OPS_CODE_ROOT: prev.code })) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    rmSync(root, { recursive: true, force: true });
  }
});
