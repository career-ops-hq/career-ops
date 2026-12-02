import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { applyArchive, isArchiveKey, parseArchive, readArchivedKeys, setArchived, ARCHIVE_FILE } from "../../src/lib/pipeline-archive.mjs";
import { applicationKey } from "../../src/lib/pipeline-status.mjs";
import { rowOnPipelineTab, pipelineTab } from "../../src/lib/pipeline-navigation.mjs";

const keyA = applicationKey({ n: "1", company: "Acme", role: "PM", date: "2026-11-01", report: "[1](reports/001-acme.md)" });
const keyB = applicationKey({ n: "2", company: "Beta", role: "Eng", date: "2026-11-02", report: "—" });

test("only applicationKey-shaped strings are archive keys", () => {
  assert.equal(isArchiveKey(keyA), true);
  for (const bad of ["", "1", "[1,2]", '["a","b"]', JSON.stringify([1, 2, 3, 4, 5]), null, 3]) {
    assert.equal(isArchiveKey(bad), false, String(bad));
  }
});

test("parseArchive tolerates junk and dedupes", () => {
  assert.deepEqual(parseArchive(""), []);
  assert.deepEqual(parseArchive("{nope"), []);
  assert.deepEqual(parseArchive(JSON.stringify({ archived: [keyA, keyA, "x", keyB] })), [keyA, keyB]);
});

test("applyArchive counts real changes only", () => {
  assert.deepEqual(applyArchive([keyA], [keyA, keyB], true), { keys: [keyA, keyB], changed: 1 });
  assert.deepEqual(applyArchive([keyA, keyB], [keyA], false), { keys: [keyB], changed: 1 });
  assert.equal(applyArchive([], [keyA], false).changed, 0);
});

test("setArchived writes and restores under the data root", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "archive-"));
  assert.deepEqual(await setArchived(root, ["bad"], true), { ok: false, error: "invalid-keys" });
  const [a, b] = await Promise.all([setArchived(root, [keyA], true), setArchived(root, [keyB], true)]);
  assert.equal(a.ok && b.ok, true);
  assert.deepEqual(readArchivedKeys(root).sort(), [keyA, keyB].sort());
  await setArchived(root, [keyA], false);
  assert.deepEqual(readArchivedKeys(root), [keyB]);
  assert.ok(fs.existsSync(path.join(root, ARCHIVE_FILE)));
});

test("ARCHIVED is a tab, never a status stage", () => {
  assert.equal(pipelineTab("archived"), "ARCHIVED");
  assert.equal(rowOnPipelineTab("Discarded", "ARCHIVED"), false);
});
