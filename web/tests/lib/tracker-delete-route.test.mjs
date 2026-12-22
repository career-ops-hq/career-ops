// The delete route pins the real delete to the row the dashboard previewed
// (#9081). It rejects a malformed expectRow before launching anything, and it
// reports the CLI's exit-3 refusals as 409 so the dialog knows nothing was removed.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "../helpers/web-ts-alias-loader.mjs";

const codeRoot = mkdtempSync(join(tmpdir(), "co-delete-route-code-"));
const dataRoot = mkdtempSync(join(tmpdir(), "co-delete-route-data-"));
const ENV_KEYS = ["CAREER_OPS_CODE_ROOT", "CAREER_OPS_ROOT", "CAREER_OPS_DATA_DIR", "CAREER_OPS_TRACKER"];
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
const HASH = "a".repeat(64);

before(() => {
  process.env.CAREER_OPS_CODE_ROOT = codeRoot;
  process.env.CAREER_OPS_ROOT = dataRoot;
  process.env.CAREER_OPS_DATA_DIR = "";
  process.env.CAREER_OPS_TRACKER = "";
});

after(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  rmSync(codeRoot, { recursive: true, force: true });
  rmSync(dataRoot, { recursive: true, force: true });
});

function standIn(body) {
  writeFileSync(join(codeRoot, "tracker.mjs"), `// tracker.mjs delete --num --expect-row\n${body}`);
}

async function post(body) {
  const { POST } = await import("@/app/api/tracker/delete/route.ts");
  const res = await POST(new Request("http://localhost/api/tracker/delete", {
    method: "POST",
    body: JSON.stringify(body),
  }));
  return { status: res.status, json: await res.json() };
}

test("a non-string expectRow is a 400, not a thrown conversion", async () => {
  standIn("process.exit(0);");
  const { status, json } = await post({ n: "42", expectRow: { toString: null } });
  assert.equal(status, 400);
  assert.match(json.error, /expectRow/);
});

test("a stale --expect-row refusal (exit 3) is a 409", async () => {
  standIn(`console.error("No row numbered 42 in /t/applications.md matches --expect-row; the row changed since review or the hash is wrong. Nothing was removed.");
process.exit(3);`);
  const { status, json } = await post({ n: "42", expectRow: HASH });
  assert.equal(status, 409);
  assert.equal(json.stale, true);
  assert.match(json.error, /^No row numbered 42/);
});

test("a Status-only twin (exit 3) is a 409 with the count of every row on the number, so the dialog shows its guidance", async () => {
  standIn(`console.error("Application #42 is on 3 rows in /t/applications.md; nothing was removed.");
console.error("2 of them match --expect-row (they differ only in Status).");
process.exit(3);`);
  const { status, json } = await post({ n: "42", expectRow: HASH });
  assert.equal(status, 409);
  assert.equal(json.matches, 3);
  assert.equal(json.tracker, "/t/applications.md");
  assert.equal(json.stale, undefined);
});

test("a dry run returns the previewed row's hash", async () => {
  standIn(`console.error("Would remove application 42 from /t/applications.md.");
console.error("(row identity: ${HASH})");`);
  const { status, json } = await post({ n: "42", dryRun: true });
  assert.equal(status, 200);
  assert.equal(json.expectRow, HASH);
});
