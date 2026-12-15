import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { applyArchive, isArchiveKey, parseArchive, readArchivedKeys, readArchiveForView, setArchived, ARCHIVE_FILE } from "../../src/lib/pipeline-archive.mjs";
import { applicationKey } from "../../src/lib/pipeline-status.mjs";
import { rowOnPipelineTab, pipelineTab } from "../../src/lib/pipeline-navigation.mjs";

// Stands in for atomicWrite() from lib/core/safe-write.ts (TypeScript, so not importable here).
const writeFile = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, "utf8");
};

const keyA = applicationKey({ n: "1", company: "Acme", role: "PM", date: "2026-11-01", report: "[1](reports/001-acme.md)" });
const keyB = applicationKey({ n: "2", company: "Beta", role: "Eng", date: "2026-11-02", report: "—" });

test("only applicationKey-shaped strings are archive keys", () => {
  assert.equal(isArchiveKey(keyA), true);
  for (const bad of ["", "1", "[1,2]", '["a","b"]', JSON.stringify([1, 2, 3, 4, 5]), null, 3]) {
    assert.equal(isArchiveKey(bad), false, String(bad));
  }
});

test("parseArchive: empty is empty, malformed throws, junk keys dropped", () => {
  assert.deepEqual(parseArchive(""), []);
  assert.throws(() => parseArchive("{nope"), /not valid JSON/);
  assert.throws(() => parseArchive(JSON.stringify({ version: 1 })), /no "archived" list/);
  assert.deepEqual(parseArchive(JSON.stringify({ archived: [keyA, keyA, "x", keyB] })), [keyA, keyB]);
});

test("applyArchive counts real changes only", () => {
  assert.deepEqual(applyArchive([keyA], [keyA, keyB], true), { keys: [keyA, keyB], changed: 1 });
  assert.deepEqual(applyArchive([keyA, keyB], [keyA], false), { keys: [keyB], changed: 1 });
  assert.equal(applyArchive([], [keyA], false).changed, 0);
});

test("setArchived writes and restores under the data root", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "archive-"));
  assert.deepEqual(await setArchived(root, ["bad"], true, writeFile), { ok: false, error: "invalid-keys" });
  const [a, b] = await Promise.all([setArchived(root, [keyA], true, writeFile), setArchived(root, [keyB], true, writeFile)]);
  assert.equal(a.ok && b.ok, true);
  assert.deepEqual(readArchivedKeys(root).sort(), [keyA, keyB].sort());
  await setArchived(root, [keyA], false, writeFile);
  assert.deepEqual(readArchivedKeys(root), [keyB]);
  assert.ok(fs.existsSync(path.join(root, ARCHIVE_FILE)));
});

test("ARCHIVED is a tab, never a status stage", () => {
  assert.equal(pipelineTab("archived"), "ARCHIVED");
  assert.equal(rowOnPipelineTab("Discarded", "ARCHIVED"), false);
});

test("a malformed archive file is never overwritten by a write", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "archive-bad-"));
  const file = path.join(root, ARCHIVE_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "{broken", "utf8");
  assert.throws(() => readArchivedKeys(root), /not valid JSON/);
  const view = readArchiveForView(root);
  assert.deepEqual(view.keys, []);
  assert.match(view.error ?? "", /not valid JSON/);
  assert.equal(readArchiveForView(fs.mkdtempSync(path.join(os.tmpdir(), "archive-ok-"))).error, null);
  await assert.rejects(setArchived(root, [keyA], true, writeFile), /not valid JSON/);
  assert.equal(fs.readFileSync(file, "utf8"), "{broken");
});

test("a missing archive file is an empty archive, other read errors throw", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "archive-miss-"));
  assert.deepEqual(readArchivedKeys(root), []);
  // a directory where the file should be: EISDIR, not ENOENT
  fs.mkdirSync(path.join(root, ARCHIVE_FILE), { recursive: true });
  assert.throws(() => readArchivedKeys(root));
});
