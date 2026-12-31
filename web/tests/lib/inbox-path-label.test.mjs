// The empty inbox tells the user which file to add job URLs to. That must be the
// file readInbox reads, so a CAREER_OPS_PIPELINE lane is named, not data/pipeline.md.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pipelineLabel } from "../../src/lib/core/lane-paths.mjs";

function withLane(value, fn) {
  const saved = process.env.CAREER_OPS_PIPELINE;
  if (value === undefined) delete process.env.CAREER_OPS_PIPELINE;
  else process.env.CAREER_OPS_PIPELINE = value;
  try {
    return fn();
  } finally {
    if (saved === undefined) delete process.env.CAREER_OPS_PIPELINE;
    else process.env.CAREER_OPS_PIPELINE = saved;
  }
}

test("the inbox label names the file the inbox is read from", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "inbox-label-"));
  try {
    const outside = path.join(path.dirname(root), "lane", "pipeline.md");
    assert.equal(withLane(undefined, () => pipelineLabel(root)), "data/pipeline.md");
    assert.equal(withLane("  ", () => pipelineLabel(root)), "data/pipeline.md");
    assert.equal(withLane(path.join(root, "data", "bridge.md"), () => pipelineLabel(root)), "data/bridge.md");
    assert.equal(withLane(path.join(root, "..lane", "in.md"), () => pipelineLabel(root)), "..lane/in.md");
    assert.equal(withLane(outside, () => pipelineLabel(root)), outside);

    fs.writeFileSync(path.join(root, "pipeline.md"), "");
    assert.equal(withLane(undefined, () => pipelineLabel(root)), "pipeline.md");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
