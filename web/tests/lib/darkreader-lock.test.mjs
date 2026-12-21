import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// The app has its own dark theme; Dark Reader rewrites the lucide icons and the
// logo gradients before React hydrates, which shows up as two hydration mismatch
// errors on every load (#9543). The meta is the extension's documented opt-out:
// without it in the root layout every page gets the overlay again.
test("the root layout emits the Dark Reader lock meta", async () => {
  const layoutSource = await readFile(new URL("../../src/app/layout.tsx", import.meta.url), "utf8");

  const other = layoutSource.match(/other:\s*\{([^}]*)\}/);
  assert.ok(other, "layout metadata must declare an `other` block");

  const lock = other[1].match(/["']darkreader-lock["']\s*:\s*(["'])(.*?)\1/);
  assert.ok(lock, "the layout `other` metadata must carry the darkreader-lock key");
  // Next drops an `other` entry whose value is an empty string, so the meta
  // never reaches the head; Dark Reader only reads the name attribute.
  assert.notEqual(lock[2], "", "the darkreader-lock value must be non-empty or the meta is dropped");
});
