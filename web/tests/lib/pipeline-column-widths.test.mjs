import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

test("1440px column widths sit on the columns after Posted and Reposted", () => {
  const source = fs.readFileSync(new URL("../../src/components/pipeline-view.tsx", import.meta.url), "utf8");
  const start = source.indexOf("commuteOn\n                ? ");
  const block = source.slice(start, source.indexOf(")}\n          >", start));
  const [withCommute, without] = block.split("\n                : ");
  const widths = (s) => Object.fromEntries([...s.matchAll(/nth-child\((\d+)\)\]:w-\[([^\]]+)\]/g)].map((m) => [Number(m[1]), m[2]]));
  const on = widths(withCommute);
  const off = widths(without);
  for (const col of [9, 10]) {
    assert.equal(on[col], "6.75rem", `date column ${col} with commute`);
    assert.equal(off[col], "6.75rem", `date column ${col} without commute`);
  }
  assert.equal(on[11], "5.5rem");
  assert.equal(on[12], "4.75rem");
  assert.equal(off[11], "4.75rem");
  assert.equal(off[12], undefined);
});
