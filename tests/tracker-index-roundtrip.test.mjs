// tests/tracker-index-roundtrip.test.mjs: applications.md is the source of
// truth and applications.db is an index rebuilt from it (#918).
//
// So a clean tracker survives md -> db -> md byte for byte, a damaged one is
// reported and repaired in the index only, and a query never answers from an
// index older than the markdown.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runTracker } from '../tracker.mjs';

const HAS_SQLITE = await import('node:sqlite').then(() => true, () => false);
const SQLITE = HAS_SQLITE ? {} : { skip: 'node:sqlite unavailable: tracker index cases skipped' };

const CLEAN = `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
| 2 | 2026-01-05 | Beta | Designer | 4.0/5 | Applied | ✅ | [2](../reports/002-beta-2026-01-05.md) | second |
| 1 | 2026-01-04 | Acme | Engineer | 4.2/5 | Evaluated | ❌ | [1](../reports/001-acme-2026-01-04.md) | first |
`;

function tracker(t, content) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-index-')));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10 }));
  const mdPath = join(dir, 'applications.md');
  writeFileSync(mdPath, content);
  const run = async (command, ...args) => {
    let [stdout, stderr] = ['', ''];
    const status = await runTracker(command, args, {
      mdPath, stdout: { write: (s) => { stdout += s; } }, stderr: { write: (s) => { stderr += s; } },
    });
    return { status, stdout, stderr };
  };
  return {
    run,
    read: () => readFileSync(mdPath, 'utf-8'),
    write: (text) => writeFileSync(mdPath, text),
    find: async (company) => {
      const r = await run('query', '--company', company, '--json');
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(r.stdout).map(({ id, status, score }) => ({ id, status, score }));
    },
  };
}

test('a clean tracker exports byte for byte and is never written', SQLITE, async (t) => {
  const { run, read } = tracker(t, CLEAN);
  const checked = await run('sync', '--check');
  assert.equal(checked.status, 0, checked.stderr);
  const exported = await run('export');
  assert.equal(exported.status, 0, exported.stderr);
  assert.equal(exported.stdout.trimEnd(), CLEAN.trimEnd());
  assert.equal(read(), CLEAN);
});

for (const [name, row, company, indexed, counts] of [
  ['a duplicate id, a score in the status column and mojibake',
    '| 1 | 2026-01-06 | Gamma | PM | — | 3.5/5 | ❌ | 鈥? | drifted |', 'Gamma',
    { id: 3, status: 'Evaluated', score: '3.5/5' }, [/1 mojibake/, /1 score\(s\) sitting in the status/, /1 missing\/malformed\/duplicate id/]],
  // parseInt() read `9junk` as 9, so the file passed as clean and the row could
  // take another application's status history.
  ['an id with a numeric prefix',
    '| 9junk | 2026-01-06 | Prefix Co | PM | 3.5/5 | Applied | ❌ | — | malformed id |', 'Prefix Co',
    { id: 3, status: 'Applied', score: '3.5/5' }, [/1 missing\/malformed\/duplicate id/]],
]) {
  test(`${name}: reported, and repaired in the index only`, SQLITE, async (t) => {
    const damaged = `${CLEAN}${row}\n`;
    const { run, read, find } = tracker(t, damaged);
    const { status, stderr } = await run('sync', '--check');
    assert.equal(status, 1, stderr);
    assert.match(stderr, /Corruption detected in/);
    for (const count of counts) assert.match(stderr, count);
    assert.deepEqual(await find(company), [indexed]);
    assert.equal(read(), damaged);
  });
}

test('--id takes a whole number, not a numeric prefix', SQLITE, async (t) => {
  const { run } = tracker(t, CLEAN);
  const query = await run('query', '--id', '1junk', '--json');
  assert.equal(query.status, 1);
  assert.match(query.stderr, /--id must be a positive integer/);
  const history = await run('history', '--id', '1junk');
  assert.equal(history.status, 1);
  assert.match(history.stderr, /history requires --id N \(a positive integer\)/);
});

test('a query after an edit sees the edit', SQLITE, async (t) => {
  const { find, write } = tracker(t, CLEAN);
  assert.deepEqual(await find('Delta'), []);
  write(`${CLEAN}| 3 | 2026-01-07 | Delta | Analyst | 4.5/5 | Applied | ✅ | [3](../reports/003-delta-2026-01-07.md) | new |\n`);
  assert.deepEqual(await find('Delta'), [{ id: 3, status: 'Applied', score: '4.5/5' }]);
});

test('a status edited between two syncs is kept in the history, in order', SQLITE, async (t) => {
  const { run, write } = tracker(t, CLEAN);
  assert.equal((await run('sync')).status, 0);
  write(CLEAN.replace('| 4.0/5 | Applied |', '| 4.0/5 | Interview |'));
  const { status, stdout, stderr } = await run('history', '--id', '2');
  assert.equal(status, 0, stderr);
  assert.match(stdout, /Applied[^]*Interview/);
});
