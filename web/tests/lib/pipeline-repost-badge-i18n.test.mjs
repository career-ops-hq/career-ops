import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = readFileSync(new URL("../../src/components/pipeline-view.tsx", import.meta.url), "utf8");

test("the repost badge label and title go through t", () => {
  assert.match(source, /isReposted\(r\) && <Badge tone="info" title=\{t\("Reposted \{date\}", \{ date: r\.repostedAt \?\? "" \}\)\}>\{t\("Reposted"\)\}<\/Badge>/);
});
