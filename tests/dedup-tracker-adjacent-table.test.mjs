// tests/dedup-tracker-adjacent-table.test.mjs
//
// A tracker file can hold more than one table, and the readers have to agree on
// which one is the tracker: the rows come from the table the resolver picked, so
// the COLUMN MAP has to come from that table's header too. dedup-tracker.mjs took
// the first header in the file that resolved, which is the example pasted above
// the tracker: on a flush-left example that ordered `Status | Score`, every live
// row was read with the two cells swapped (`status="4.1/5"`, `score="Applied"`),
// and a status promotion then wrote over the live Score cell.
//
// The boundary between the tables is structural. A separator row can only sit
// under a header, so the line above it starts another table whatever its labels
// say. Requiring the labels to be the tracker's own schema meant an example
// whose header renamed a column (`Example rating` for `Score`) was not a boundary
// at all: its row was read as an application of the tracker above it and, with a
// higher score, dedup kept the example and deleted the live row.
import { pass, fail, run, formatRunFailure, NODE } from './helpers.mjs';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

console.log('\ndedup-tracker.mjs — a second table next to the tracker');

const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |';
const SEP = '|---|------|---------|------|-------|--------|-----|--------|-------|';
// The same columns in the other order, which is what a pasted example looks like
// when it was written for a different tracker.
const REORDERED = '| # | Date | Company | Role | Status | Score | PDF | Report | Notes |';
// A header that renames one column, so its labels do not resolve as the schema.
const RENAMED = '| # | Date | Company | Role | Example rating | Status | PDF | Report | Notes |';
const row = (num, company, score, status, report) =>
  `| ${num} | 2026-09-0${num} | ${company} | Fullstack Engineer | ${score} | ${status} | ✅ | ${report} |  |`;

function runDedup(lines) {
  const dir = mkdtempSync(join(tmpdir(), 'dedup-adjacent-'));
  const tracker = join(dir, 'applications.md');
  writeFileSync(tracker, ['# Applications Tracker', '', ...lines, ''].join('\n'));
  const out = run(NODE, ['dedup-tracker.mjs'], {
    env: { ...process.env, CAREER_OPS_TRACKER: tracker, CAREER_OPS_FOLLOWUPS: join(dir, 'follow-ups.md') },
  });
  if (out === null) throw new Error(`dedup-tracker.mjs run failed: ${formatRunFailure()}`);
  const md = readFileSync(tracker, 'utf-8');
  rmSync(dir, { recursive: true, force: true });
  return { out, md };
}

function dataRows(md) {
  return md.split('\n').filter((l) => l.trimStart().startsWith('|') && !l.includes('|---') && !l.startsWith('| #'));
}

// 1. An example table above the tracker does not supply the tracker's columns.
// The two runs differ only by that example, so they must reach the same result:
// this pair has different statuses, and dedup keeps both.
{
  const pair = [
    row(1, 'Acme Corp', '4.0/5', 'Evaluated', '[1](reports/1.md)'),
    row(2, 'Acme Corp', '4.0/5', 'Applied', '[2](reports/2.md)'),
  ];
  const plain = runDedup([HEADER, SEP, ...pair]);
  const withExample = runDedup([REORDERED, SEP, row(7, 'Example Co', '3.5/5', 'Evaluated', '—'), '', HEADER, SEP, ...pair]);
  const plainRows = dataRows(plain.md);
  const exampleRows = dataRows(withExample.md);
  const live = exampleRows.filter((l) => l.includes('Acme Corp'));
  if (plainRows.length === 2 && live.length === 2 && live[0].includes('| Evaluated |') && live[1].includes('| Applied |')) {
    pass('a reordered example above the tracker does not reorder the live columns');
  } else {
    fail(`the example's header supplied the live tracker's columns: plain=${JSON.stringify(plainRows)} withExample=${JSON.stringify(exampleRows)}`);
  }
}

// 2. A second table below the tracker ends it, even when its header renames a
// column. Its row must not be counted as an application and must not replace the
// live row it happens to match.
{
  const live = row(1, 'Acme Corp', '4.0/5', 'Evaluated', '[1](reports/1.md)');
  const example = row(9, 'Acme Corp', '9.9/5', 'Evaluated', '—');
  const { out, md } = runDedup([HEADER, SEP, live, RENAMED, SEP, example]);
  const rows = dataRows(md);
  const liveKept = rows.some((l) => l.startsWith('| 1 |'));
  const exampleKept = rows.some((l) => l.startsWith('| 9 |'));
  if (/1 entries loaded/.test(out) && liveKept && exampleKept) {
    pass('an adjacent table with renamed labels ends the tracker instead of joining it');
  } else {
    fail(`the adjacent table was read as tracker rows: loaded=${(out.match(/\d+ entries loaded/) || ['none'])[0]} rows=${JSON.stringify(rows)}`);
  }
}
