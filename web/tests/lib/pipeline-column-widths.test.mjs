import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

test("1440px column widths sit on the columns after Posted and Reposted, past the pay column", () => {
  const source = fs.readFileSync(new URL("../../src/components/pipeline-view.tsx", import.meta.url), "utf8");
  const start = source.indexOf("commuteOn\n                ? ");
  const block = source.slice(start, source.indexOf(")}\n          >", start));
  const [withCommute, without] = block.split("\n                : ");
  const widths = (s) => Object.fromEntries([...s.matchAll(/nth-child\((\d+)\)\]:w-\[([^\]]+)\]/g)].map((m) => [Number(m[1]), m[2]]));
  const on = widths(withCommute);
  const off = widths(without);
  // The pay column is the 6th, so the date columns after Applied are the 10th and 11th.
  for (const col of [10, 11]) {
    assert.equal(on[col], "6.75rem", `date column ${col} with commute`);
    assert.equal(off[col], "6.75rem", `date column ${col} without commute`);
  }
  assert.equal(on[12], "5.5rem");
  assert.equal(on[13], "4.75rem");
  assert.equal(off[12], "4.75rem");
  assert.equal(off[13], undefined);
});
