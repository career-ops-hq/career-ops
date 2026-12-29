// tests/tracker-tab-rows-roundtrip.test.mjs — tracker.mjs reads the tab layout.
//
// The readers learned the layout (#9269, #9865, #9866); the CLI that syncs,
// queries, exports and deletes rows did not. It split every row on '|' alone,
// so a tab-separated row arrived as a single cell: query showed it with an
// empty Date, Company, Role and Score, sync wrote that version into
// applications.db, export printed it back, and delete --num could not find it.
// The fields have to survive the whole round trip, not just the first read.
import { pass, fail, ROOT } from './helpers.mjs';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { describeSpawn } from './helpers/describe-spawn.mjs';

console.log('\ntracker.mjs — tab-separated rows');

const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |';
const SEPARATOR = '|---|---|---|---|---|---|---|---|---|';
const TAB_ROW = (n, company, role, score, status) =>
  `|${n}\t2026-12-0${n}\t${company}\t${role}\t${score}\t${status}\t❌\t[${n}](reports/${n}-${company.toLowerCase()}.md)\ttab row ${n}|`;
const TRACKER = [HEADER, SEPARATOR, TAB_ROW(1, 'Acme', 'Engineer', '4.2/5', 'Applied'), TAB_ROW(2, 'Beta', 'Developer', '3.8/5', 'Applied'), ''].join('\n');

const root = mkdtempSync(join(tmpdir(), 'tracker-tab-roundtrip-'));
const tracker = join(root, 'data', 'applications.md');
mkdirSync(join(root, 'data'), { recursive: true });
writeFileSync(tracker, TRACKER);

const run = (...args) => spawnSync(process.execPath, [join(ROOT, 'tracker.mjs'), ...args], {
  cwd: root,
  encoding: 'utf-8',
  env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_TRACKER: tracker, CAREER_OPS_DATA_DIR: '' },
});

const field = (rows, n, key) => (rows.find((r) => r.id === n) ?? {})[key];

try {
  // --- query: the fields the row actually holds
  {
    const r = run('query', '--json');
    let rows = null;
    try { rows = JSON.parse(r.stdout.replace(/^\(index stale[^\n]*\n/, '')); } catch { /* asserted below */ }
    const ok = rows
      && field(rows, 1, 'company') === 'Acme'
      && field(rows, 1, 'role') === 'Engineer'
      && field(rows, 1, 'date') === '2026-12-01'
      && field(rows, 1, 'score') === '4.2/5'
      && field(rows, 1, 'status') === 'Applied'
      && field(rows, 2, 'company') === 'Beta';
    if (ok) pass('query reads Date, Company, Role, Score and Status from a tab-separated row');
    else fail(`query fields = ${JSON.stringify(rows && rows.map((x) => [x.id, x.date, x.company, x.role, x.score, x.status]))}${describeSpawn(r)}`);
  }

  // --- sync: the index it writes holds the same fields
  {
    const s = run('sync');
    if (s.status === 0) pass('sync indexes a tab-separated tracker without a warning');
    else fail(`sync exited ${s.status}${describeSpawn(s)}`);
    const after = run('query', '--json', '--id', '1');
    let rows = null;
    try { rows = JSON.parse(after.stdout); } catch { /* asserted below */ }
    const row = Array.isArray(rows) ? rows[0] : null;
    if (row && row.company === 'Acme' && row.report === '[1](reports/1-acme.md)') {
      pass('a resynced row keeps Company and Report');
    } else {
      fail(`resynced row = ${JSON.stringify(row)}${describeSpawn(after)}`);
    }
  }

  // --- export: the round trip does not blank what it writes back
  {
    const e = run('export');
    const out = e.stdout;
    if (/Acme/.test(out) && /Engineer/.test(out) && /2026-12-01/.test(out) && /4\.2\/5/.test(out)) {
      pass('export writes the fields back, not blank cells');
    } else {
      fail(`export output = ${JSON.stringify(out.slice(0, 400))}${describeSpawn(e)}`);
    }
  }

  // --- delete: the row is found, and only that row goes
  {
    const d = run('delete', '--num', '1');
    const after = readFileSync(tracker, 'utf-8');
    if (d.status === 0 && !/Acme/.test(after) && /Beta/.test(after)) {
      pass('delete --num finds a tab-separated row and removes only it');
    } else {
      fail(`delete exited ${d.status}; tracker now ${JSON.stringify(after)}${describeSpawn(d)}`);
    }
    if (/\|2\t2026-12-02\tBeta/.test(after)) pass('the surviving row keeps its tab layout');
    else fail(`surviving row layout = ${JSON.stringify(after.split('\n').filter((l) => l.includes('Beta')))}`);
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
