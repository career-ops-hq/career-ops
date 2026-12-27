// A logged follow-up's number is free again once the last entry is removed, and
// the next one logged takes it. A page left open must not remove that new entry.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";

const codeRoot = fileURLToPath(new URL("../../../", import.meta.url));
const dataRoot = mkdtempSync(join(tmpdir(), "co-followup-shown-"));
const log = join(dataRoot, "data", "follow-ups.md");
mkdirSync(join(dataRoot, "data"));
Object.assign(process.env, { CAREER_OPS_CODE_ROOT: codeRoot, CAREER_OPS_ROOT: dataRoot, CAREER_OPS_DATA_DIR: dataRoot, CAREER_OPS_FOLLOWUPS: log });
after(() => rmSync(dataRoot, { recursive: true, force: true }));

const { POST, DELETE } = await import("../../src/app/api/followups/log/route.ts");
const { displayedFollowup } = await import("../../src/lib/displayed-followup.mjs").catch(() => ({ displayedFollowup: (f) => f }));
// The page gets its entries from this parser, through the cadence script.
const { parseFollowups } = await import(pathToFileURL(join(codeRoot, "followup-cadence.mjs")).href);

const HEAD = "# Follow-ups\n\n| num | appNum | date | company | role | channel | contact | notes |\n|---|---|---|---|---|---|---|---|\n";
const FIRST = "| 1 | 4 | 2026-11-05 | Juniper Labs | Program Manager | Email |  | first |\n";
const LAST = "| 2 | 7 | 2026-11-08 | Harbor Labs | Analyst | LinkedIn | Sam Poe | sent a note |\n";
beforeEach(() => writeFileSync(log, HEAD + FIRST + LAST));

const send = async (handler, body) => {
  const res = await handler(new Request("http://127.0.0.1/api/followups/log", { method: "POST", body: JSON.stringify(body) }));
  return { status: res.status, ...(await res.json()) };
};
const shown = (num) => parseFollowups(readFileSync(log, "utf8")).find((f) => f.num === num);
const removeFrom = (entry) => send(DELETE, { num: entry.num, expectFollowup: displayedFollowup(entry) });

test("an open page does not remove the entry that took the number", async () => {
  const stale = shown(2);
  assert.equal((await removeFrom(stale)).status, 200);
  const next = await send(POST, { appNum: 9, company: "Acme Labs", role: "Engineer", date: "2026-12-20", channel: "Email", notes: "new note" });
  assert.equal(next.num, 2, "the number is used again");
  const before = readFileSync(log, "utf8");

  const refused = await removeFrom(stale);
  assert.equal(refused.status, 409);
  assert.equal(refused.code, "row-changed");
  assert.equal(readFileSync(log, "utf8"), before);
  assert.equal((await removeFrom(shown(2))).status, 200, "a reloaded page removes it");
  assert.equal(readFileSync(log, "utf8"), HEAD + FIRST);
});

test("the same application's new entry is not the old one either", async () => {
  const stale = shown(2);
  await removeFrom(stale);
  await send(POST, { appNum: 7, company: "Harbor Labs", role: "Analyst", date: "2026-11-08", channel: "LinkedIn", contact: "Sam Poe", notes: "second note" });
  assert.equal((await removeFrom(stale)).status, 409);
});

test("a new entry that differs only in company or role is not the old one", async () => {
  for (const other of [{ company: "Harbor Works" }, { role: "Senior Analyst" }]) {
    writeFileSync(log, HEAD + FIRST + LAST);
    const stale = shown(2);
    await removeFrom(stale);
    await send(POST, { ...stale, ...other });
    assert.equal((await removeFrom(stale)).status, 409);
    assert.equal((await removeFrom(shown(2))).status, 200);
  }
});

test("every row the page can show can be removed from it", async () => {
  const rows = [
    "| 3 | 7 | 2026-11-09 | Harbor Labs | Analyst | Email | sam@example.com | a / b |",
    "|4|7|2026-11-10|Harbor Labs|Analyst|Phone||no spaces|",
    "| 5 | 7 | 2026-11-11 | Harbor Labs | Analyst | Other | | an extra | cell |",
    "| 6 | 7 | 2026-11-12 | Harbor Labs | Analyst | Email | no notes cell |",
    "| 07 | 7 | 2026-11-13 | Harbor Labs | Analyst | Email |  | padded number |",
    "| 8 | 7 | 2026-11-14 | Harbor Labs | Analyst | Email |  | windows line |\r",
    "| 9 | 0x7 | 2026-11-15 | Harbor Labs | Analyst | Email |  | hex number |",
  ];
  writeFileSync(log, HEAD + rows.join("\n") + "\n");
  for (const num of [3, 4, 5, 6, 7, 8, 9]) assert.equal((await removeFrom(shown(num))).status, 200, `row ${num}`);
  assert.equal(readFileSync(log, "utf8"), HEAD);
});

test("with one number on two rows, the displayed one is removed", async () => {
  const twin = "| 2 | 9 | 2026-11-20 | Acme Labs | Engineer | Email |  | twin |\n";
  writeFileSync(log, HEAD + LAST + twin);
  assert.equal((await removeFrom(parseFollowups(twin)[0])).status, 200);
  assert.equal(readFileSync(log, "utf8"), HEAD + LAST);
});

test("an entry that is gone is a 404, and a caller without the guard still works", async () => {
  const stale = shown(2);
  await removeFrom(stale);
  assert.equal((await removeFrom(stale)).status, 404);
  assert.equal((await send(DELETE, { num: 1 })).status, 200);
});

test("an unusable guard is refused, not dropped", async () => {
  for (const expectFollowup of [null, 2, "x", {}, { appNum: "7", date: "", company: "", role: "", channel: "", contact: "", notes: "" }]) {
    assert.equal((await send(DELETE, { num: 2, expectFollowup })).status, 400);
  }
  assert.equal(readFileSync(log, "utf8"), HEAD + FIRST + LAST);
});

test("the history panel sends the entry it shows", () => {
  const src = readFileSync(new URL("../../src/components/followups/followups-view.tsx", import.meta.url), "utf8");
  assert.match(src, /JSON\.stringify\(\{ num: entry\.num, expectFollowup: displayedFollowup\(entry\) \}\)/);
  assert.match(src, /onClick=\{\(\) => onRemove\(f\)\}/);
});
