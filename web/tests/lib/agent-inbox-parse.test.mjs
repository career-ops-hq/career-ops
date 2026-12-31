import { test } from "node:test";
import assert from "node:assert/strict";
import { assignInboxItemKeys, parseInbox, parseInboxItemBody } from "../../src/lib/agent-inbox-parse.mjs";

test("parseInbox preserves 1-based checklist numbering and skips non-item prose", () => {
  const md = [
    "# Agent Inbox",
    "",
    "> Header note — should not be counted",
    "- Regular bullet",
    "- [ ] 2026-12-05 06:00 — evaluate Acme",
    "- [x] 2026-12-05 06:10 — draft follow-up → result: Sent email",
    "- [X] hand-edited task without timestamp → result: Done",
  ].join("\n");

  const items = parseInbox(md);
  assert.equal(items.length, 3);
  assert.deepEqual(
    items.map((i) => ({ id: i.id, done: i.done, timestamp: i.timestamp, request: i.request, result: i.result })),
    [
      { id: 1, done: false, timestamp: "2026-12-05 06:00", request: "evaluate Acme", result: undefined },
      { id: 2, done: true, timestamp: "2026-12-05 06:10", request: "draft follow-up", result: "Sent email" },
      { id: 3, done: true, timestamp: "", request: "hand-edited task without timestamp", result: "Done" },
    ],
  );
});

test("parseInboxItemBody preserves literal '→ result:' on pending items", () => {
  const pending = parseInboxItemBody("2026-12-05 06:00 — test → result: example", false);
  assert.deepEqual(pending, {
    timestamp: "2026-12-05 06:00",
    request: "test → result: example",
    result: undefined,
  });

  const resolved = parseInboxItemBody("2026-12-05 06:00 — task → result: A → result: B", true);
  assert.deepEqual(resolved, {
    timestamp: "2026-12-05 06:00",
    request: "task → result: A",
    result: "B",
  });
});

test("parseInboxItemBody ends a resolved request where agent-inbox.mjs does, at its last '→ result:'", () => {
  const read = (body) => {
    const { request, result } = parseInboxItemBody(`2026-12-05 06:00 — ${body}`, true);
    return [request, result];
  };
  assert.deepEqual(read("no result given"), ["no result given", undefined]);
  assert.deepEqual(read("compare A → B → result: B"), ["compare A → B", "B"]);
  assert.deepEqual(read("a → Result: b →result:c"), ["a → Result: b", "c"]);
  assert.deepEqual(read("a → result: → result: b"), ["a → result:", "b"]);
  assert.deepEqual(read("→ result: pasted → result: done"), ["→ result: pasted", "done"]);
});

test("assignInboxItemKeys keeps identities stable across deletions before an item", () => {
  const before = parseInbox([
    "- [ ] 2026-12-05 06:00 — first",
    "- [ ] 2026-12-05 06:01 — target",
    "- [ ] 2026-12-05 06:02 — duplicate",
    "- [ ] 2026-12-05 06:02 — duplicate",
  ].join("\n"));
  const afterDeleteFirst = parseInbox([
    "- [ ] 2026-12-05 06:01 — target",
    "- [ ] 2026-12-05 06:02 — duplicate",
    "- [ ] 2026-12-05 06:02 — duplicate",
  ].join("\n"));

  const keysBefore = assignInboxItemKeys(before);
  const keysAfter = assignInboxItemKeys(afterDeleteFirst);
  assert.equal(keysAfter[0], keysBefore[1]);
  assert.notEqual(keysAfter[1], keysAfter[2]);
});

test("assignInboxItemKeys keeps a pending duplicate's key stable when a resolved duplicate is cleared", () => {
  const beforeClear = parseInbox([
    "- [x] 2026-12-05 06:00 — repeat task → result: done",
    "- [ ] 2026-12-05 06:00 — repeat task",
  ].join("\n"));
  const afterClear = parseInbox([
    "- [ ] 2026-12-05 06:00 — repeat task",
    "- [ ] 2026-12-05 06:05 — new task",
  ].join("\n"));

  const keysBefore = assignInboxItemKeys(beforeClear);
  const keysAfter = assignInboxItemKeys(afterClear);
  assert.equal(keysAfter[0], keysBefore[1]);
});

test("parseInbox keeps an item whose text holds an invisible line break", () => {
  for (const br of ["\u2028", "\u2029"]) {
    const items = parseInbox([
      `- [ ] 2026-12-05 06:00 — ask about Globex${br}before Friday`,
      `- [x] 2026-12-05 06:01 — evaluate Acme → result: scored 4.2${br}applied`,
      "- [ ] 2026-12-05 06:02 — prepare Initech",
    ].join("\r\n"));
    assert.deepEqual(
      items.map((i) => [i.id, i.done, i.timestamp, i.request, i.result]),
      [
        [1, false, "2026-12-05 06:00", `ask about Globex${br}before Friday`, undefined],
        [2, true, "2026-12-05 06:01", "evaluate Acme", `scored 4.2${br}applied`],
        [3, false, "2026-12-05 06:02", "prepare Initech", undefined],
      ],
    );
  }
});
