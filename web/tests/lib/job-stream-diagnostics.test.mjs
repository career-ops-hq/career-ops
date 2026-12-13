import { test } from "node:test";
import assert from "node:assert/strict";
import { readJobStream } from "../../src/lib/job-stream.mjs";
import { recentLogs, recordWorkerStreamFailure } from "../../src/lib/report/logbuf.ts";

function streamEvent(event) {
  const response = new Response(`${JSON.stringify(event)}\n`, { status: 200 });
  return response.body;
}

test("an error inside a successful HTTP response reports a failure without any worker data", async () => {
  const message = "Unable to read https://example.invalid/private-posting";
  const diagnostics = [];
  const result = await readJobStream(
    streamEvent({ type: "error", msg: message }),
    () => {},
    (...args) => diagnostics.push(args),
  );

  assert.deepEqual(result, { status: "error", message });
  assert.deepEqual(diagnostics, [[]]);
});

test("completed and gated workers do not report a stream failure", async () => {
  const done = { type: "done" };
  const gated = {
    type: "gated",
    reason: "dealbreaker",
    message: "The role requires relocation.",
    confirmationRequired: true,
  };
  const diagnostics = [];
  for (const event of [done, gated]) {
    const result = await readJobStream(streamEvent(event), () => {}, () => diagnostics.push(event));
    assert.equal(result.status, event.type);
  }
  assert.deepEqual(diagnostics, []);
});

test("the bug report buffer receives a fixed entry for a failed worker stream", async () => {
  const message = "Unable to read https://example.invalid/private-posting";
  await readJobStream(streamEvent({ type: "error", msg: message }), () => {}, recordWorkerStreamFailure);

  assert.deepEqual(recentLogs(), ["[error] /api/run worker-stream-failure"]);
});
