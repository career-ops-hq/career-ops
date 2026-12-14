import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openDb, runTracker } from '../tracker.mjs';
import { rmSync } from './helpers.mjs';

const sqlite = await import('node:sqlite').catch(() => null);
const SQLITE = { skip: sqlite === null };
const ORIGINAL = `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
| 1 | 2026-01-01 | Acme | Engineer | 4/5 | Applied | ❌ | — | Keep |
`;
const EDITED = ORIGINAL.replace('| Applied |', '| Interview |');

function fixture(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'co-tracker-snapshot-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const mdPath = join(dir, 'applications.md');
  fs.writeFileSync(mdPath, ORIGINAL);
  return { mdPath, dbPath: join(dir, 'applications.db'), stderr: { write() {} } };
}

test('export preserves an edit made while the tracker index rebuilds', SQLITE, async (t) => {
  const options = fixture(t);
  const readFile = fs.readFileSync;
  let edited = false;
  const injectEdit = t.mock.method(fs, 'readFileSync', (path, ...args) => {
    const snapshot = readFile(path, ...args);
    if (path === options.mdPath && !edited) {
      // A regular edit lands after sync has read the source, before its commit.
      fs.writeFileSync(path, EDITED);
      edited = true;
    }
    return snapshot;
  });
  syncBuiltinESMExports();
  try {
    assert.equal(await runTracker('sync', [], options), 0);
  } finally {
    injectEdit.mock.restore();
    syncBuiltinESMExports();
  }

  assert.equal(edited, true);
  assert.equal(fs.readFileSync(options.mdPath, 'utf8'), EDITED);
  assert.equal(await runTracker('export', ['--out', options.mdPath], options), 0);
  assert.match(fs.readFileSync(options.mdPath, 'utf8'), /\| Interview \|/);
});

test('an older index marked fresh with the wrong snapshot is rebuilt', SQLITE, async (t) => {
  const options = fixture(t);
  assert.equal(await runTracker('sync', [], options), 0);
  fs.writeFileSync(options.mdPath, EDITED);
  const db = openDb(sqlite.DatabaseSync, options.dbPath);
  try {
    const update = db.prepare('UPDATE meta SET value = ? WHERE key = ?');
    update.run('4', 'schema_version');
    update.run(createHash('sha256').update(EDITED).digest('hex'), 'md_sha256');
  } finally {
    db.close();
  }

  let out = '';
  const stdout = { write: (text) => { out += text; } };
  assert.equal(await runTracker('query', ['--json'], { ...options, stdout }), 0);
  assert.equal(JSON.parse(out)[0].status, 'Interview');
});
