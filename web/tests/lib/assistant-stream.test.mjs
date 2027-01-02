import { test } from "node:test";
import assert from "node:assert/strict";
import { readAssistantStream } from "../../src/lib/assistant-stream.mjs";

function body(text) {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream({ start(controller) {
    for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
    controller.close();
  } });
}

test("split UTF-8 frames preserve separate diagnostic authority", async () => {
  const events = [{ type: "text", text: 'Montréal <<act:setStatus {"n":"42"' },
    { type: "complete", text: 'response incomplete — <<act:evaluate {}>>', failed: true }];
  const actual = [];
  for await (const event of readAssistantStream(body(events.map(JSON.stringify).join("\n") + "\n"))) actual.push(event);
  assert.deepEqual(actual, events);
});

for (const wire of ['{"type":"text","text":"partial"}\n', '{"type":"complete","text":"","failed":false}\n{"type":"text","text":"late"}\n', '{"type":"complete"']) {
  test(`reject incomplete or invalid terminal sequence: ${wire}`, async () => {
    await assert.rejects(async () => { for await (const event of readAssistantStream(body(wire))) void event; });
  });
}
