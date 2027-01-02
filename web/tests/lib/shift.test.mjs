import "../helpers/web-ts-alias-loader.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeT } from "../../src/lib/i18n/core.mjs";
import { reportShift } from "../../src/lib/report-shift.mjs";
import { shiftLabel, shortTime } from "../../src/lib/shift.mjs";

process.env.CAREER_OPS_CODE_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const { linkedShiftReader } = await import("../../src/lib/career-ops.ts");

const t = makeT("en");
const report = (yaml) => `# Eval\n\n## Machine Summary\n\n\`\`\`yaml\ncompany: "Acme"\n${yaml}\`\`\`\n`;
const NIGHT = 'shift_class: "night"\nshift_start: "23:00"\nshift_end: "07:00"\nshift_weekend: "every 3rd"\nshift_employment: "FT"\nshift_fte: 0.9\nshift_raw: "Nights 11p-7a"\n';

test("shortTime", () => {
  assert.equal(shortTime("07:00"), "7a");
  assert.equal(shortTime("15:30"), "3:30p");
  assert.equal(shortTime("00:00"), "12a");
  assert.equal(shortTime("12:00"), "12p");
  assert.equal(shortTime(null), "");
});

test("a report's shift reads from its Machine Summary", () => {
  assert.deepEqual(reportShift(report(NIGHT)), {
    shiftClass: "night", start: "23:00", end: "07:00", weekend: "every 3rd", employment: "FT", fte: 0.9, raw: "Nights 11p-7a",
  });
  assert.equal(shiftLabel(t, reportShift(report(NIGHT))), "Nights · 11p–7a · every 3rd weekend · FT · 0.9 FTE");
});

test("a report without the fields has no shift, and one that states nothing has no label", () => {
  assert.equal(reportShift(report("")), null);
  assert.equal(reportShift("# Eval\n\nshift_class: \"night\"\n"), null);
  const none = reportShift(report('shift_class: "not stated"\nshift_start: null\nshift_end: null\nshift_weekend: "not stated"\nshift_employment: "not stated"\nshift_fte: null\nshift_raw: null\n'));
  assert.equal(none.shiftClass, "not stated");
  assert.equal(shiftLabel(t, none), "");
  assert.equal(shiftLabel(t, null), "");
});

test("a value outside the known ones reads as not stated", () => {
  const odd = reportShift(report('shift_class: [day]\nshift_start: "7am"\nshift_weekend: "sometimes"\nshift_employment: 4\nshift_fte: "0.9"\nshift_raw: {a: 1}\n'));
  assert.deepEqual(odd, { shiftClass: "not stated", start: null, end: null, weekend: "not stated", employment: "not stated", fte: null, raw: "" });
});

test("a tracker row takes the shift of its own linked report only", (t2) => {
  const root = mkdtempSync(join(tmpdir(), "co-shift-"));
  const saved = process.env.CAREER_OPS_ROOT;
  process.env.CAREER_OPS_ROOT = root;
  // An inherited tracker override would point the reader away from the fixture.
  const tracker = process.env.CAREER_OPS_TRACKER;
  delete process.env.CAREER_OPS_TRACKER;
  t2.after(() => {
    if (saved === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = saved;
    if (tracker !== undefined) process.env.CAREER_OPS_TRACKER = tracker;
    rmSync(root, { recursive: true, force: true });
  });
  mkdirSync(join(root, "data"));
  mkdirSync(join(root, "reports"));
  // Report links are relative to the tracker's folder.
  writeFileSync(join(root, "data", "applications.md"), "# Applications Tracker\n");
  writeFileSync(join(root, "reports", "001-acme-2026-01-01.md"), report(NIGHT));
  mkdirSync(join(root, "reports", "002-dir-2026-01-01.md"));
  // The tracker folder's report comes first and states no shift: the second candidate must not answer.
  mkdirSync(join(root, "data", "reports"));
  writeFileSync(join(root, "data", "reports", "004-two-2026-01-01.md"), "# Eval\n");
  writeFileSync(join(root, "reports", "004-two-2026-01-01.md"), report(NIGHT));
  const shiftOf = linkedShiftReader();
  assert.equal(shiftOf({ n: "4", report: "[4](reports/004-two-2026-01-01.md)" }), null, "only the first report read");
  assert.equal(shiftOf({ n: "1", report: "[1](../reports/001-acme-2026-01-01.md)" })?.shiftClass, "night");
  assert.equal(shiftOf({ n: "1", report: "[1](../reports/001-acme-2026-01-01.md) (updated)" })?.shiftClass, "night", "a link the report page opens");
  assert.equal(shiftOf({ n: "1", report: "—" }), null, "never the report that shares the row's number");
  assert.equal(shiftOf({ n: "3", report: "[3](../reports/003-gone-2026-01-01.md)" }), null);
  assert.equal(shiftOf({ n: "2", report: "[2](../reports/002-dir-2026-01-01.md)" }), null, "an unreadable report only leaves its row blank");
  // The tracker folder's report cannot be read, and another with its name states a shift.
  mkdirSync(join(root, "data", "reports", "005-blocked-2026-01-01.md"), { recursive: true });
  writeFileSync(join(root, "reports", "005-blocked-2026-01-01.md"), report(NIGHT));
  const blocked = { n: "5", report: "[5](reports/005-blocked-2026-01-01.md)" };
  assert.equal(shiftOf(blocked), null, "never the next report after a read failure");
  assert.equal(shiftOf(blocked), null, "also once the warning was given");
});

test("the Pipeline row and the report page show the shift through t", () => {
  const src = (p) => readFileSync(new URL(`../../src/${p}`, import.meta.url), "utf8");
  assert.match(src("components/pipeline-view.tsx"), /shiftLabel\(t, shift\)/);
  assert.match(src("components/report-view.tsx"), /shiftLabel\(t, shift\)/);
  assert.match(src("app/pipeline/page.tsx"), /linkedShiftReader\(\)/);
});

test("every weekend value the core writes is shown", async () => {
  const { parseShiftFields } = await import("../../../lib/shift-fields.mjs");
  for (const [text, value] of [["every fourth weekend", "every 4th"], ["every 5th weekend", "every 5th"], ["1 in 6 weekends", "every 6th"]]) {
    assert.equal(parseShiftFields(text).shift_weekend, value);
    const md = `## Machine Summary\n\n\`\`\`yaml\nshift_class: day\nshift_weekend: "${value}"\n\`\`\`\n`;
    assert.match(shiftLabel(makeT("en"), reportShift(md)), new RegExp(`${value} weekend`));
  }
});

test("the weekend ordinal is written the Bokmål way", () => {
  for (const n of [4, 5, 6, 7, 8, 9]) {
    assert.equal(shiftLabel(makeT("nb"), { weekend: `every ${n}th` }), `hver ${n}. helg`);
  }
});
