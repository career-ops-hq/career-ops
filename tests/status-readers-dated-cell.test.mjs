// A legacy Status cell can carry a date next to its state (`Applied 2026-08-03`,
// `Rejected, 2026-09-01`, `2026-10-01 Rejected`). The Notion export and the
// SQLite index must read it as the state it names, like the shared reader in
// tracker-utils.mjs does (#9264).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, describeSpawn } from './helpers.mjs';
import { canonicalStatus } from '../plugins/notion/_notion.mjs';

test('the Notion export reads a dated status cell as its state', () => {
  assert.equal(canonicalStatus('Interview'), 'Interview');
  assert.equal(canonicalStatus('**Interview**'), 'Interview');
  assert.equal(canonicalStatus('Interview 2026-09-05'), 'Interview');
  assert.equal(canonicalStatus('Rejected (2026-10-01)'), 'Rejected');
  assert.equal(canonicalStatus('2026-10-01 Rejected'), 'Rejected');
  assert.equal(canonicalStatus('(2026-10-01) Rejected'), 'Rejected');
  assert.equal(canonicalStatus('**Applied** - 2026-08-03'), 'Applied');
});

test('the Notion export still sends no status for a cell that names no state', () => {
  assert.equal(canonicalStatus('Maybe 2026-08-03'), null);
  assert.equal(canonicalStatus(''), null);
  assert.equal(canonicalStatus(undefined), null);
});

const ROWS = [
  ['1', 'Applied', 'plain'],
  ['3', 'Applied 2026-08-03', 'dated'],
  ['5', 'Applied - 2026-08-03', 'dash'],
  ['6', 'Applied on 2026-08-03', 'on'],
  ['7', 'Applied: 2026-08-03', 'colon'],
  ['8', 'Applied 2026-08-03 via referral', 'trailing'],
  ['9', 'Rejected, 2026-09-01', 'comma'],
  ['10', '2026-10-01 Rejected', 'leading'],
  ['12', '(2026-10-01) Rejected', 'leading in parentheses'],
  ['11', 'Maybe 2026-08-03', 'unknown'],
  ['13', 'applied', 'lower case'],
  ['14', 'Entrevista', 'alias'],
  ['15', '**Applied**', 'bold'],
];

function trackerRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'status-readers-dated-cell-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'));
  writeFileSync(join(root, 'data', 'applications.md'), [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|------|---------|------|-------|--------|-----|--------|-------|',
    ...ROWS.map(([id, status, notes]) => `| ${id} | 2026-08-01 | Company ${id} | Engineer | 4.0/5 | ${status} | ❌ | — | ${notes} |`),
    '',
  ].join('\n'));
  return root;
}

function run(root, args) {
  const env = { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: root };
  // A developer shell can point these at a real tracker, profile or follow-up
  // log; sync would then rewrite that index with these synthetic rows, or read
  // the developer's own data into it.
  delete env.CAREER_OPS_TRACKER;
  delete env.CAREER_OPS_TRACKER_DB;
  delete env.CAREER_OPS_PROFILE;
  delete env.CAREER_OPS_FOLLOWUPS;
  return spawnSync(process.execPath, [join(ROOT, 'tracker.mjs'), ...args], {
    env,
    encoding: 'utf8',
    timeout: 20_000,
  });
}

function indexedRows(t) {
  const root = trackerRoot(t);
  const sync = run(root, ['sync']);
  assert.equal(sync.status, 0, describeSpawn(sync));
  const query = run(root, ['query', '--json']);
  assert.equal(query.status, 0, describeSpawn(query));
  const byId = new Map(JSON.parse(query.stdout).map(row => [String(row.id), row]));
  return { root, sync, byId };
}

test('tracker sync indexes every dated shape as the state it names', (t) => {
  const { sync, byId } = indexedRows(t);
  for (const id of ['1', '3', '5', '6', '7', '8']) assert.equal(byId.get(id).status, 'Applied', `row ${id}`);
  for (const id of ['9', '10', '12']) assert.equal(byId.get(id).status, 'Rejected', `row ${id}`);
  assert.match(sync.stderr, /1 non-canonical status/);
});

test('tracker sync still indexes a cell that names no state as Evaluated', (t) => {
  const { byId } = indexedRows(t);
  assert.equal(byId.get('11').status, 'Evaluated');
  assert.match(byId.get('11').notes, /\[sync: original status "Maybe 2026-08-03"\]/);
});

test('tracker sync keeps the text after a date, so export does not lose it', (t) => {
  const { root, byId } = indexedRows(t);
  assert.match(byId.get('8').notes, /via referral/);
  const exported = run(root, ['export']);
  assert.equal(exported.status, 0, describeSpawn(exported));
  assert.match(exported.stdout, /\| 8 \|.*via referral/);
});

test('tracker sync keeps a dated cell in Notes, so export does not lose the date', (t) => {
  const { root, byId } = indexedRows(t);
  for (const [id, status] of ROWS.filter(([id]) => ['3', '5', '6', '7', '9', '10', '12'].includes(id))) {
    assert.ok(byId.get(id).notes.includes(`[sync: original status "${status}"]`), `row ${id}: ${byId.get(id).notes}`);
  }
  // A cell with no date and no text after its state loses nothing to export,
  // so its Notes stay as the user wrote them.
  for (const [id, , notes] of ROWS.filter(([id]) => ['1', '13', '14', '15'].includes(id))) {
    assert.equal(byId.get(id).notes, notes, `row ${id}`);
  }
  const exported = run(root, ['export']);
  assert.equal(exported.status, 0, describeSpawn(exported));
  assert.match(exported.stdout, /\| 5 \|.*Applied - 2026-08-03/);
});

test('an index synced before dated cells were read is rebuilt, not served stale', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const { root, byId } = indexedRows(t);
  assert.equal(byId.get('3').status, 'Applied');
  // Put the index back in the state an older release left it: row 3 held as
  // Evaluated and stamped with the previous schema version.
  const dbName = readdirSync(join(root, 'data')).find((name) => name.endsWith('.db'));
  assert.ok(dbName, 'sync wrote no index under data/');
  const db = new DatabaseSync(join(root, 'data', dbName));
  db.prepare("UPDATE applications SET status = 'Evaluated' WHERE id = 3").run();
  db.prepare("UPDATE meta SET value = '5' WHERE key = 'schema_version'").run();
  db.close();
  const query = run(root, ['query', '--json']);
  assert.equal(query.status, 0, describeSpawn(query));
  const row = JSON.parse(query.stdout).find((r) => String(r.id) === '3');
  assert.equal(row.status, 'Applied');
});
