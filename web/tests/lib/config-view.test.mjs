import { test } from "node:test";
import assert from "node:assert/strict";
import { configNode } from "../../src/lib/config-view.mjs";
import { redactConfig } from "../../src/lib/config-files.mjs";

test("scalars have deterministic string displays", () => {
  for (const [value, display] of [
    ["hello", "hello"], ["", ""], [12, "12"], [false, "false"],
    [true, "true"], [null, "null"],
    [new Date("2026-01-02T03:04:05Z"), "2026-01-02T03:04:05.000Z"],
  ]) {
    assert.deepEqual(configNode(value), { kind: "scalar", value: display });
  }
});

test("scalar arrays become chips without truncating the tree", () => {
  assert.deepEqual(configNode(["go", 2, true, null]), {
    kind: "chips", items: ["go", "2", "true", "null"],
  });
  assert.equal(configNode(Array.from({ length: 41 }, (_, i) => i)).items.length, 41);
});

test("empty arrays and objects are empty nodes", () => {
  assert.deepEqual(configNode([]), { kind: "empty" });
  assert.deepEqual(configNode({}), { kind: "empty" });
});

test("objects become ordered fields with nested nodes", () => {
  assert.deepEqual(configNode({ enabled: true, nested: { names: ["one"] } }), {
    kind: "fields",
    fields: [
      { key: "enabled", node: { kind: "scalar", value: "true" } },
      { key: "nested", node: { kind: "fields", fields: [
        { key: "names", node: { kind: "chips", items: ["one"] } },
      ] } },
    ],
  });
});

test("object arrays use a first-seen column union and align missing cells", () => {
  assert.deepEqual(configNode([{ name: "one", enabled: true }, { url: "two", name: "three" }]), {
    kind: "table", columns: ["name", "enabled", "url"],
    rows: [
      [{ kind: "scalar", value: "one" }, { kind: "scalar", value: "true" }, { kind: "empty" }],
      [{ kind: "scalar", value: "three" }, { kind: "empty" }, { kind: "scalar", value: "two" }],
    ],
  });
});

test("tables allow eight columns and fall back to lists above eight", () => {
  const first = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`col${i}`, i]));
  assert.equal(configNode([first]).kind, "table");
  const rows = [first, { extra: 9 }];
  assert.deepEqual(configNode(rows), { kind: "list", items: rows.map(configNode) });
});

test("mixed arrays and nested arrays become lists", () => {
  for (const items of [["one", { name: "two" }], [[1], [2]]]) {
    assert.deepEqual(configNode(items), { kind: "list", items: items.map(configNode) });
  }
});

test("redacted values stay redacted in the render tree", () => {
  assert.deepEqual(configNode(redactConfig({ api_token: "secret" })), {
    kind: "fields", fields: [{ key: "api_token", node: { kind: "scalar", value: "[redacted]" } }],
  });
});
