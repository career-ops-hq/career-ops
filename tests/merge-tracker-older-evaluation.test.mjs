// An addition that arrives after a newer evaluation of the same posting does
// not put its older score, date and report back on the row. An addition the
// row already holds (a run killed after the tracker write, before the TSVs
// moved to merged/) leaves the row unchanged instead of adding a false
// `Re-eval` marker.
import { pass, fail, isolatedBatchStatePath } from './helpers.mjs';
import { describeSpawn, exitedNonZero } from './helpers/describe-spawn.mjs';
import { extractCellUrl, extractReqNumber } from '../tracker-parse.mjs';
import assert from 'node:assert';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, readdirSync, renameSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const MERGE = join(HERE, '..', 'merge-tracker.mjs');
const ok = (name, fn) => { try { fn(); pass(name); } catch (e) { fail(`${name} — ${e.message}`); } };

const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |';
const SEP = '|---|---|---|---|---|---|---|---|---|---|';
const TSV_HEADER = ['num', 'date', 'company', 'role', 'status', 'score', 'pdf', 'report', 'notes', 'url'].join('\t');
const URL = 'https://jobs.lever.co/fixture-co/0a1b2c3d-1111-2222-3333-444455556666';

function makeEnv() {
  const base = mkdtempSync(join(tmpdir(), 'merge-older-eval-'));
  const dataDir = join(base, 'data');
  const addDir = join(base, 'additions');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(addDir, { recursive: true });
  mkdirSync(join(base, 'reports'), { recursive: true });
  return { base, addDir, tracker: join(dataDir, 'applications.md') };
}
function writeTracker(env, rows) {
  writeFileSync(env.tracker, ['# Applications Tracker', '', HEADER, SEP, ...rows, ''].join('\n'));
}
function addTsv(env, name, { num, date, score, report, notes = 'fixture note', status = 'Evaluated', location, url = URL }) {
  const reportCell = report == null ? '—' : `[${report}](reports/${String(report).padStart(3, '0')}-fixture-co-${date}.md)`;
  const header = location ? `${TSV_HEADER}\tlocation` : TSV_HEADER;
  const values = [num, date, 'Fixture Co', 'Platform Lead', status, score, '❌', reportCell, notes, url];
  if (location) values.push(location);
  writeFileSync(join(env.addDir, name), `${header}\n${values.join('\t')}\n`);
}
function runMerge(env, { killAfterTrackerWrite = false, args = [] } = {}) {
  const childEnv = {
    ...process.env,
    CAREER_OPS_ROOT: env.base,
    CAREER_OPS_TRACKER: env.tracker,
    CAREER_OPS_ADDITIONS: env.addDir,
    CAREER_OPS_BATCH_STATE: isolatedBatchStatePath(env.addDir),
  };
  delete childEnv.CAREER_OPS_DATA_DIR;
  delete childEnv.CAREER_OPS_CODE_ROOT;
  delete childEnv.CAREER_OPS_MERGE_CSV_IMPORT;
  // Kill the process the moment the tracker's replacing rename lands, before
  // any TSV moves to merged/: the window a crash or a closed laptop leaves.
  const pre = [];
  if (killAfterTrackerWrite) {
    const stop = join(env.base, 'stop.cjs');
    writeFileSync(stop, `const fs = require('fs'); const rename = fs.renameSync;
fs.renameSync = (from, to) => { rename(from, to); if (/applications\\.md$/.test(String(to))) { fs.writeSync(1, 'KILLED'); process.kill(process.pid, 'SIGKILL'); } };
require('module').syncBuiltinESMExports();
`);
    pre.push('--require', stop);
  }
  const r = spawnSync(process.execPath, [...pre, MERGE, ...args], { encoding: 'utf-8', env: childEnv, timeout: 60000 });
  return { ...r, output: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}
function runSetStatus(env, args) {
  const childEnv = { ...process.env, CAREER_OPS_ROOT: env.base, CAREER_OPS_TRACKER: env.tracker };
  delete childEnv.CAREER_OPS_DATA_DIR;
  delete childEnv.CAREER_OPS_CODE_ROOT;
  const r = spawnSync(process.execPath, [join(HERE, '..', 'set-status.mjs'), ...args], { encoding: 'utf-8', env: childEnv, timeout: 60000 });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
}
function rows(env) {
  return readFileSync(env.tracker, 'utf-8').split('\n').filter((l) => /^\|\s*\d+\s*\|/.test(l));
}
function cells(row) {
  const c = row.split('|').map((s) => s.trim());
  return { num: c[1], date: c[2], score: c[5], status: c[6], report: c[8], notes: c[9], url: extractCellUrl(c[10]) };
}
function archived(env) {
  const dir = join(env.addDir, 'merged');
  return existsSync(dir) ? readdirSync(dir) : [];
}
/** Put a TSV that a previous run archived back where a merge looks, as a killed run leaves it. */
function unarchive(env, name) {
  renameSync(join(env.addDir, 'merged', name), join(env.addDir, name));
}
const cleanup = (env) => rmSync(env.base, { recursive: true, force: true });
const reportRow = (num, date, score, report, notes = 'fixture note', status = 'Evaluated') =>
  `| ${num} | ${date} | Fixture Co | Platform Lead | ${score} | ${status} | ❌ | [${report}](reports/${String(report).padStart(3, '0')}-fixture-co-${date}.md) | ${notes} | ${URL} |`;

console.log('\nmerge-tracker — an older evaluation does not replace a newer one');

ok('an older evaluation merged after a newer one keeps the newer score, date and report', () => {
  const env = makeEnv();
  try {
    writeTracker(env, [reportRow(9, '2026-12-09', '4.2/5', 9)]);
    addTsv(env, '5-fixture-co.tsv', { num: 5, date: '2026-12-05', score: '3.0/5', report: 5 });
    const run = runMerge(env);
    assert.equal(run.status, 0, run.output);
    const all = rows(env);
    assert.equal(all.length, 1, `one row expected:\n${all.join('\n')}`);
    const row = cells(all[0]);
    assert.equal(row.date, '2026-12-09');
    assert.equal(row.score, '4.2/5');
    assert.match(row.report, /^\[9\]/);
    assert.match(row.notes, /Superseded report \[5\] \(older evaluation, 2026-12-05, 3\/5\)/);
    assert.doesNotMatch(row.notes, /Re-eval/);
    assert.deepEqual(archived(env), ['5-fixture-co.tsv']);
  } finally { cleanup(env); }
});

ok('two evaluations in one run: the newer one stays on the row whichever file sorts first', () => {
  const env = makeEnv();
  try {
    writeTracker(env, []);
    // A batch offer id sorts before a report number, so the newer evaluation's
    // file (3) is merged before the older one's (412).
    addTsv(env, '3.tsv', { num: 9, date: '2026-12-09', score: '4.2/5', report: 9 });
    addTsv(env, '412-fixture-co.tsv', { num: 5, date: '2026-12-05', score: '3.0/5', report: 5 });
    const run = runMerge(env);
    assert.equal(run.status, 0, run.output);
    const all = rows(env);
    assert.equal(all.length, 1, `one row expected:\n${all.join('\n')}`);
    const row = cells(all[0]);
    assert.equal(row.date, '2026-12-09');
    assert.equal(row.score, '4.2/5');
    assert.match(row.report, /^\[9\]/);
    assert.match(row.notes, /Superseded report \[5\]/);
  } finally { cleanup(env); }
});

ok('a newer evaluation still writes through, including a lower score', () => {
  const env = makeEnv();
  try {
    writeTracker(env, [reportRow(5, '2026-12-05', '4.2/5', 5)]);
    addTsv(env, '9-fixture-co.tsv', { num: 9, date: '2026-12-09', score: '3.0/5', report: 9 });
    const run = runMerge(env);
    assert.equal(run.status, 0, run.output);
    const row = cells(rows(env)[0]);
    assert.equal(row.date, '2026-12-09');
    assert.equal(row.score, '3.0/5');
    assert.match(row.report, /^\[9\]/);
    assert.match(row.notes, /Re-eval 2026-12-09 \(4\.2→3\) — Superseded report \[5\] \(was 4\.2\/5\)/);
  } finally { cleanup(env); }
});

ok('an older evaluation still fills a row that has no score yet', () => {
  const env = makeEnv();
  try {
    writeTracker(env, [`| 4 | 2026-12-10 | Fixture Co | Platform Lead | N/A | Evaluated | ❌ | — | added by hand | ${URL} |`]);
    addTsv(env, '5-fixture-co.tsv', { num: 5, date: '2026-12-05', score: '3.0/5', report: 5 });
    const run = runMerge(env);
    assert.equal(run.status, 0, run.output);
    const row = cells(rows(env)[0]);
    assert.equal(row.score, '3.0/5');
    assert.match(row.report, /^\[5\]/);
  } finally { cleanup(env); }
});

ok('an evaluation from the same day still writes through (the Date column cannot order it)', () => {
  const env = makeEnv();
  try {
    writeTracker(env, [reportRow(9, '2026-12-09', '4.2/5', 9)]);
    addTsv(env, '5-fixture-co.tsv', { num: 5, date: '2026-12-09', score: '3.0/5', report: 5 });
    const run = runMerge(env);
    assert.equal(run.status, 0, run.output);
    const row = cells(rows(env)[0]);
    assert.equal(row.score, '3.0/5');
    assert.match(row.report, /^\[5\]/);
  } finally { cleanup(env); }
});

ok('a second arrival of the same older evaluation records it once', () => {
  const env = makeEnv();
  try {
    writeTracker(env, [reportRow(9, '2026-12-09', '4.2/5', 9)]);
    addTsv(env, '5-fixture-co.tsv', { num: 5, date: '2026-12-05', score: '3.0/5', report: 5 });
    assert.equal(runMerge(env).status, 0);
    const first = readFileSync(env.tracker, 'utf-8');
    unarchive(env, '5-fixture-co.tsv');
    const again = runMerge(env);
    assert.equal(again.status, 0, again.output);
    assert.equal(readFileSync(env.tracker, 'utf-8'), first);
    assert.equal((cells(rows(env)[0]).notes.match(/Superseded report \[5\]/g) ?? []).length, 1);
  } finally { cleanup(env); }
});

console.log('\nmerge-tracker — an addition the row already holds changes nothing');

ok('replaying an added row (killed before the TSV moved to merged/) leaves the tracker unchanged', () => {
  const env = makeEnv();
  try {
    writeTracker(env, []);
    addTsv(env, '7-fixture-co.tsv', { num: 7, date: '2026-12-07', score: '4.0/5', report: 7 });
    assert.equal(runMerge(env).status, 0);
    const first = readFileSync(env.tracker, 'utf-8');
    unarchive(env, '7-fixture-co.tsv');
    const again = runMerge(env);
    assert.equal(again.status, 0, again.output);
    assert.match(again.output, /already holds this evaluation/);
    assert.equal(readFileSync(env.tracker, 'utf-8'), first);
    assert.doesNotMatch(cells(rows(env)[0]).notes, /Re-eval/);
    assert.deepEqual(archived(env), ['7-fixture-co.tsv']);
  } finally { cleanup(env); }
});

ok('replaying an update keeps the row, including a status and note set-status wrote in between', () => {
  const env = makeEnv();
  try {
    writeTracker(env, [reportRow(5, '2026-12-05', '4.2/5', 5)]);
    addTsv(env, '9-fixture-co.tsv', { num: 9, date: '2026-12-09', score: '3.0/5', report: 9 });
    assert.equal(runMerge(env).status, 0);
    // The user applies before the replay; set-status joins its note with "; ".
    runSetStatus(env, ['--report', '9', 'Applied', '--note', 'Applied 2026-12-10']);
    const applied = readFileSync(env.tracker, 'utf-8');
    assert.match(cells(rows(env)[0]).notes, /; Applied 2026-12-10/);
    unarchive(env, '9-fixture-co.tsv');
    const again = runMerge(env);
    assert.equal(again.status, 0, again.output);
    assert.equal(readFileSync(env.tracker, 'utf-8'), applied);
    assert.equal(cells(rows(env)[0]).status, 'Applied');
  } finally { cleanup(env); }
});

ok('a replay that corrects the posting URL still updates it, with no Re-eval marker', () => {
  const env = makeEnv();
  try {
    writeTracker(env, []);
    const linkedin = 'https://www.linkedin.com/jobs/view/4000001';
    writeFileSync(join(env.addDir, '7-fixture-co.tsv'), `${TSV_HEADER}\n${[7, '2026-12-07', 'Fixture Co', 'Platform Lead', 'Evaluated', '4.0/5', '❌',
      '[7](reports/007-fixture-co-2026-12-07.md)', 'fixture note', linkedin].join('\t')}\n`);
    assert.equal(runMerge(env).status, 0);
    addTsv(env, '7-fixture-co-fixed.tsv', { num: 7, date: '2026-12-07', score: '4.0/5', report: 7 });
    const again = runMerge(env);
    assert.equal(again.status, 0, again.output);
    const all = rows(env);
    assert.equal(all.length, 1, all.join('\n'));
    assert.match(all[0], /jobs\.lever\.co\/fixture-co/);
    assert.doesNotMatch(cells(all[0]).notes, /Re-eval/);
  } finally { cleanup(env); }
});

ok('a replay after an older evaluation was recorded behind a location adds no Re-eval marker', () => {
  const env = makeEnv();
  try {
    writeTracker(env, []);
    addTsv(env, '9-fixture-co.tsv', { num: 9, date: '2026-12-09', score: '4.2/5', report: 9, location: 'Remote (US)' });
    assert.equal(runMerge(env).status, 0);
    addTsv(env, '5-fixture-co.tsv', { num: 5, date: '2026-12-05', score: '3.0/5', report: 5 });
    assert.equal(runMerge(env).status, 0);
    const before = readFileSync(env.tracker, 'utf-8');
    assert.match(cells(rows(env)[0]).notes, /Location: Remote \(US\); Superseded report \[5\]/);
    unarchive(env, '9-fixture-co.tsv');
    const again = runMerge(env);
    assert.equal(again.status, 0, again.output);
    assert.equal(readFileSync(env.tracker, 'utf-8'), before);
  } finally { cleanup(env); }
});

ok('an older evaluation with no report link warns that its notes were not written', () => {
  const env = makeEnv();
  try {
    writeTracker(env, [reportRow(9, '2026-12-09', '4.2/5', 9)]);
    addTsv(env, '5-fixture-co.tsv', { num: 5, date: '2026-12-05', score: '3.0/5', report: null, notes: 'important hand note' });
    const run = runMerge(env);
    assert.equal(run.status, 0, run.output);
    assert.match(run.output, /5-fixture-co\.tsv: its notes were not written to #9/);
    assert.equal(cells(rows(env)[0]).score, '4.2/5');
  } finally { cleanup(env); }
});

ok('when merged/ cannot be created, the next run does not add a false Re-eval marker', () => {
  const env = makeEnv();
  try {
    writeTracker(env, []);
    addTsv(env, '7-fixture-co.tsv', { num: 7, date: '2026-12-07', score: '4.0/5', report: 7 });
    // A plain file where the archive directory goes: the tracker is written,
    // then creating merged/ fails and the TSV stays pending.
    writeFileSync(join(env.addDir, 'merged'), 'not a directory');
    const first = runMerge(env);
    assert.ok(exitedNonZero(first), describeSpawn(first, 'the run should fail when merged/ cannot be created'));
    const afterFirst = readFileSync(env.tracker, 'utf-8');
    assert.equal(rows(env).length, 1);
    const second = runMerge(env);
    assert.ok(exitedNonZero(second), describeSpawn(second, 'the rerun should fail the same way'));
    assert.equal(readFileSync(env.tracker, 'utf-8'), afterFirst);
    assert.doesNotMatch(cells(rows(env)[0]).notes, /Re-eval/);
  } finally { cleanup(env); }
});

ok('the same report with a different score is still applied (not mistaken for a replay)', () => {
  const env = makeEnv();
  try {
    writeTracker(env, [reportRow(7, '2026-12-07', '4.0/5', 7)]);
    addTsv(env, '7-fixture-co.tsv', { num: 7, date: '2026-12-07', score: '3.5/5', report: 7 });
    const run = runMerge(env);
    assert.equal(run.status, 0, run.output);
    assert.equal(cells(rows(env)[0]).score, '3.5/5');
  } finally { cleanup(env); }
});

ok('a replay with a multi-sentence note and a location (no Location column) leaves the tracker unchanged', () => {
  const env = makeEnv();
  try {
    writeTracker(env, []);
    addTsv(env, '7-fixture-co.tsv', { num: 7, date: '2026-12-07', score: '4.0/5', report: 7,
      notes: 'Strong platform fit. Comp not listed.', location: 'Remote (US)' });
    assert.equal(runMerge(env).status, 0);
    const first = readFileSync(env.tracker, 'utf-8');
    assert.match(cells(rows(env)[0]).notes, /Location: Remote \(US\)/);
    unarchive(env, '7-fixture-co.tsv');
    const again = runMerge(env);
    assert.equal(again.status, 0, again.output);
    assert.equal(readFileSync(env.tracker, 'utf-8'), first);
  } finally { cleanup(env); }
});

ok('the same report, date and score with a new note still merges the note', () => {
  const env = makeEnv();
  try {
    writeTracker(env, [reportRow(7, '2026-12-07', '4.0/5', 7, 'Remote OK')]);
    addTsv(env, '7-fixture-co.tsv', { num: 7, date: '2026-12-07', score: '4.0/5', report: 7, notes: 'Remote' });
    const run = runMerge(env);
    assert.equal(run.status, 0, run.output);
    assert.doesNotMatch(run.output, /already holds this evaluation/);
    assert.match(cells(rows(env)[0]).notes, /Re-eval 2026-12-07 \(4→4\): Remote$/);
  } finally { cleanup(env); }
});

console.log('\nmerge-tracker — a merge killed after the tracker write is finished by the next run');

const EARLIER = reportRow(1, '2026-11-20', '4.2/5', 1, 'Applied 2026-11-22', 'Interview');
const crashCases = {
  'a new row': [[], {}],
  'notes of several sentences': [[], { notes: 'Strong fit. Gap: no Go. Remote.' }],
  'no notes': [[], { notes: '' }],
  'notes with a pipe': [[], { notes: 'Remote | EU only' }],
  'a higher score for an earlier row': [[EARLIER], {}],
  'a lower score for an earlier row': [[EARLIER], { score: '3.1/5', notes: 'Old posting. Gap: no Go.' }],
};
for (const [name, [seed, change]] of Object.entries(crashCases)) {
  ok(`killed after the tracker write, the rerun changes nothing: ${name}`, () => {
    const env = makeEnv();
    try {
      writeTracker(env, seed);
      addTsv(env, '2.tsv', { num: 2, date: '2026-12-01', score: '4.4/5', report: 2, notes: 'Remote', ...change });
      const killed = runMerge(env, { killAfterTrackerWrite: true });
      assert.match(killed.stdout, /KILLED$/, describeSpawn(killed, 'the merge should be killed after the tracker write'));
      // Windows reports no signal for a process that kills itself: it exits 1.
      if (process.platform === 'win32') assert.equal(killed.status, 1, describeSpawn(killed));
      else assert.equal(killed.signal, 'SIGKILL', describeSpawn(killed));
      assert.ok(existsSync(join(env.addDir, '2.tsv')), 'the TSV should still be pending');
      const written = readFileSync(env.tracker, 'utf-8');
      assert.match(written, /\[2\]\(/);
      const again = runMerge(env);
      assert.equal(again.status, 0, again.output);
      assert.equal(readFileSync(env.tracker, 'utf-8'), written);
      assert.deepEqual(archived(env), ['2.tsv']);
    } finally { cleanup(env); }
  });
}

console.log('\nmerge-tracker — review follow-ups');

ok('a note after a colon in ordinary text is new, not a replay ("Not eligible: Remote" vs "Remote")', () => {
  const env = makeEnv();
  try {
    writeTracker(env, [reportRow(7, '2026-12-07', '4.0/5', 7, 'Not eligible: Remote; onsite required')]);
    addTsv(env, '7-fixture-co.tsv', { num: 7, date: '2026-12-07', score: '4.0/5', report: 7, notes: 'Remote' });
    const run = runMerge(env);
    assert.equal(run.status, 0, run.output);
    assert.match(cells(rows(env)[0]).notes, /Re-eval 2026-12-07 \(4→4\): Remote$/);
  } finally { cleanup(env); }
});

ok('an earlier-dated addition under the row\'s own report keeps the row and warns about its notes', () => {
  const env = makeEnv();
  try {
    writeTracker(env, [reportRow(7, '2026-05-10', '4.5/5', 7)]);
    addTsv(env, '7-fixture-co.tsv', { num: 7, date: '2026-05-01', score: '3.0/5', report: 7, notes: 'first pass' });
    const run = runMerge(env);
    assert.equal(run.status, 0, run.output);
    const row = cells(rows(env)[0]);
    assert.equal(row.date, '2026-05-10');
    assert.equal(row.score, '4.5/5');
    assert.doesNotMatch(row.notes, /Superseded report/);
    assert.match(run.output, /its notes were not written to #7 \(an older evaluation of the report already on the row\)/);
  } finally { cleanup(env); }
});

ok('a replay that brings an aggregator URL joins its sighting after a trailing Location with "; "', () => {
  const env = makeEnv();
  try {
    writeTracker(env, []);
    addTsv(env, '7-fixture-co.tsv', { num: 7, date: '2026-12-07', score: '4.0/5', report: 7, location: 'Remote (US)' });
    assert.equal(runMerge(env).status, 0);
    const linkedin = 'https://www.linkedin.com/jobs/view/4000001';
    writeFileSync(join(env.addDir, '7-again.tsv'), `${TSV_HEADER}\tlocation\n${[7, '2026-12-07', 'Fixture Co', 'Platform Lead', 'Evaluated', '4.0/5', '❌',
      '[7](reports/007-fixture-co-2026-12-07.md)', 'fixture note', linkedin, 'Remote (US)'].join('\t')}\n`);
    const again = runMerge(env);
    assert.equal(again.status, 0, again.output);
    const row = rows(env)[0];
    const notes = cells(row).notes;
    assert.match(row, /jobs\.lever\.co\/fixture-co/);
    assert.match(notes, /Location: Remote \(US\); Also listed at /);
    assert.doesNotMatch(notes, /Re-eval/);
    // The same TSV once more: the sighting is already recorded.
    const once = readFileSync(env.tracker, 'utf-8');
    renameSync(join(env.addDir, 'merged', '7-again.tsv'), join(env.addDir, '7-again.tsv'));
    const third = runMerge(env);
    assert.equal(third.status, 0, third.output);
    assert.equal(readFileSync(env.tracker, 'utf-8'), once);
  } finally { cleanup(env); }
});

ok('a re-evaluation whose note appears only after a colon in ordinary text still records the note', () => {
  const env = makeEnv();
  try {
    writeTracker(env, [reportRow(5, '2026-12-05', '4.0/5', 5, 'Not eligible: Remote')]);
    addTsv(env, '9-fixture-co.tsv', { num: 9, date: '2026-12-09', score: '4.2/5', report: 9, notes: 'Remote' });
    const run = runMerge(env);
    assert.equal(run.status, 0, run.output);
    assert.match(cells(rows(env)[0]).notes, /Re-eval 2026-12-09 \(4→4\.2\): Remote$/);
  } finally { cleanup(env); }
});

ok('a replay of a headerless TSV whose date has spaces around it adds no second Re-eval marker', () => {
  const env = makeEnv();
  try {
    writeTracker(env, [reportRow(7, '2026-12-05', '3.0/5', 7)]);
    // A legacy TSV with no header row keeps the spaces around its Date cell,
    // and mergeNotes() writes them into the marker.
    writeFileSync(join(env.addDir, '7-fixture-co.tsv'), `${[7, ' 2026-12-07 ', 'Fixture Co', 'Platform Lead', 'Evaluated', '4.0/5', '❌',
      '[7](reports/007-fixture-co-2026-12-07.md)', 'new note', URL].join('\t')}\n`);
    const first = runMerge(env, { args: ['--allow-headerless'] });
    assert.equal(first.status, 0, first.output);
    assert.match(cells(rows(env)[0]).notes, /Re-eval\s+2026-12-07\s+\(3→4\): new note$/);
    const once = readFileSync(env.tracker, 'utf-8');
    unarchive(env, '7-fixture-co.tsv');
    const again = runMerge(env, { args: ['--allow-headerless'] });
    assert.equal(again.status, 0, again.output);
    assert.equal(readFileSync(env.tracker, 'utf-8'), once);
  } finally { cleanup(env); }
});

ok('a replay whose own notes carry a Location label leaves the tracker unchanged', () => {
  const env = makeEnv();
  try {
    writeTracker(env, []);
    addTsv(env, '7-fixture-co.tsv', { num: 7, date: '2026-12-07', score: '4.0/5', report: 7, notes: 'Remote; Location: Berlin' });
    assert.equal(runMerge(env).status, 0);
    assert.equal(cells(rows(env)[0]).notes, 'Remote; Location: Berlin');
    const once = readFileSync(env.tracker, 'utf-8');
    unarchive(env, '7-fixture-co.tsv');
    const again = runMerge(env);
    assert.equal(again.status, 0, again.output);
    assert.equal(readFileSync(env.tracker, 'utf-8'), once);
  } finally { cleanup(env); }
});

const noUrlRow = (num, date, score, report) =>
  `| ${num} | ${date} | Fixture Co | Platform Lead | ${score} | Evaluated | ❌ | [${report}](reports/${String(report).padStart(3, '0')}-fixture-co-${date}.md) | fixture note | — |`;

ok('an older evaluation of the row\'s own report fills an empty URL cell and keeps the evaluation', () => {
  const env = makeEnv();
  try {
    writeTracker(env, [noUrlRow(9, '2026-12-09', '4.2/5', 9)]);
    addTsv(env, '9-fixture-co.tsv', { num: 9, date: '2026-12-05', score: '3.0/5', report: 9 });
    const run = runMerge(env);
    assert.equal(run.status, 0, run.output);
    const all = rows(env);
    assert.equal(all.length, 1, all.join('\n'));
    const row = cells(all[0]);
    assert.equal(row.date, '2026-12-09');
    assert.equal(row.score, '4.2/5');
    assert.equal(row.url, URL, `the URL cell was not filled:\n${all[0]}`);
    assert.doesNotMatch(row.notes, /Re-eval/);
    assert.match(run.output, /filled #9's empty URL cell/);
  } finally { cleanup(env); }
});

ok('an older evaluation with an aggregator URL does not make it the key, and says so', () => {
  const env = makeEnv();
  try {
    writeTracker(env, [noUrlRow(9, '2026-12-09', '4.2/5', 9)]);
    const linkedin = 'https://www.linkedin.com/jobs/view/4000002';
    addTsv(env, '9-fixture-co.tsv', { num: 9, date: '2026-12-05', score: '3.0/5', report: 9, url: linkedin });
    const run = runMerge(env);
    assert.equal(run.status, 0, run.output);
    const line = rows(env)[0];
    assert.equal(line.split('|').map((c) => c.trim())[10], '—', `the aggregator URL became the key:\n${line}`);
    assert.equal(cells(line).score, '4.2/5');
    assert.match(run.output, /its URL https:\/\/www\.linkedin\.com\/jobs\/view\/4000002 was not applied to #9/);
  } finally { cleanup(env); }
});

ok('a replay after set-status joined a note to one ending in a period leaves the tracker unchanged', () => {
  const env = makeEnv();
  try {
    writeTracker(env, []);
    addTsv(env, '7-fixture-co.tsv', { num: 7, date: '2026-12-07', score: '4.0/5', report: 7, notes: 'Remote.' });
    assert.equal(runMerge(env).status, 0);
    runSetStatus(env, ['--report', '7', 'Evaluated', '--note', 'user note']);
    assert.match(cells(rows(env)[0]).notes, /^Remote\.; .*user note/);
    const once = readFileSync(env.tracker, 'utf-8');
    unarchive(env, '7-fixture-co.tsv');
    const again = runMerge(env);
    assert.equal(again.status, 0, again.output);
    assert.equal(readFileSync(env.tracker, 'utf-8'), once);
  } finally { cleanup(env); }
});

ok('an older evaluation of the row\'s own report replaces an aggregator URL with the employer one', () => {
  const env = makeEnv();
  try {
    const linkedin = 'https://www.linkedin.com/jobs/view/4000003';
    writeTracker(env, [noUrlRow(9, '2026-12-09', '4.2/5', 9).replace(/\| — \|$/, `| ${linkedin} |`)]);
    addTsv(env, '9-fixture-co.tsv', { num: 9, date: '2026-12-05', score: '3.0/5', report: 9 });
    const run = runMerge(env);
    assert.equal(run.status, 0, run.output);
    const line = rows(env)[0];
    assert.equal(cells(line).url, URL, `the employer URL is not the key:\n${line}`);
    assert.doesNotMatch(cells(line).notes, /linkedin/, `the aggregator URL went into Notes:\n${line}`);
    assert.equal(cells(line).score, '4.2/5');
    assert.equal(cells(line).date, '2026-12-09');
  } finally { cleanup(env); }
});

ok('an older evaluation of a pasted JD keeps its JD reference and req number on a row that has neither', () => {
  const env = makeEnv();
  try {
    writeTracker(env, [noUrlRow(9, '2026-12-09', '4.2/5', 9)]);
    addTsv(env, '9-fixture-co.tsv', {
      num: 9, date: '2026-12-05', score: '3.0/5', report: 9, url: '',
      notes: 'first pass; JD: local:jds/fixture-co-job-1234.md; Req #R4455',
    });
    const run = runMerge(env);
    assert.equal(run.status, 0, run.output);
    const row = cells(rows(env)[0]);
    assert.equal(row.score, '4.2/5');
    assert.match(row.notes, /JD: local:jds\/fixture-co-job-1234\.md/);
    assert.match(row.notes, /Req #R4455/);
    assert.equal(extractReqNumber(row.notes), 'R4455', `the row reads another req number: ${row.notes}`);
    assert.doesNotMatch(row.notes, /job-1234\.md\. job-1234|first pass|Re-eval/);
    assert.match(run.output, /its notes, other than what identifies the posting, were not written to #9/);
    // The same TSV again records nothing more.
    const once = readFileSync(env.tracker, 'utf-8');
    unarchive(env, '9-fixture-co.tsv');
    assert.equal(runMerge(env).status, 0);
    assert.equal(readFileSync(env.tracker, 'utf-8'), once);
  } finally { cleanup(env); }
});

ok('a replay with a report file name in parentheses and no Report column leaves the tracker unchanged', () => {
  const env = makeEnv();
  try {
    writeFileSync(env.tracker, ['# Applications Tracker', '',
      '| # | Date | Company | Role | Score | Status | PDF | Notes | URL |', '|---|---|---|---|---|---|---|---|---|', ''].join('\n'));
    writeFileSync(join(env.addDir, '7-fixture-co.tsv'), `${TSV_HEADER}\n${[7, '2026-12-07', 'Fixture Co', 'Platform Lead', 'Evaluated', '4.0/5', '❌',
      '[7](reports/007-fixture-co-(senior)-lead.md)', 'Remote', URL].join('\t')}\n`);
    assert.equal(runMerge(env).status, 0);
    const once = readFileSync(env.tracker, 'utf-8');
    assert.match(once, /Report: \[7\]\([^|]*\(senior\)-lead\.md\)/);
    unarchive(env, '7-fixture-co.tsv');
    const again = runMerge(env);
    assert.equal(again.status, 0, again.output);
    assert.equal(readFileSync(env.tracker, 'utf-8'), once);
  } finally { cleanup(env); }
});

ok('an older evaluation whose URL would not read back keeps the row\'s aggregator URL and says so', () => {
  const env = makeEnv();
  try {
    const linkedin = 'https://www.linkedin.com/jobs/view/4000004';
    const piped = 'https://jobs.lever.co/fixture-co/0a1b2c3d-1111-2222-3333-444455556666?team=eng|ml';
    writeTracker(env, [noUrlRow(9, '2026-12-09', '4.2/5', 9).replace(/\| — \|$/, `| ${linkedin} |`)]);
    addTsv(env, '9-fixture-co.tsv', { num: 9, date: '2026-12-05', score: '3.0/5', report: 9, url: piped });
    const run = runMerge(env);
    assert.equal(run.status, 0, run.output);
    const row = cells(rows(env)[0]);
    assert.equal(row.url, linkedin);
    assert.equal(row.score, '4.2/5');
    assert.match(run.output, /its URL .*team=eng\|ml was not applied to #9/);
  } finally { cleanup(env); }
});

ok('an older evaluation that puts its req number before its JD file name keeps that req number readable', () => {
  const env = makeEnv();
  try {
    writeTracker(env, [noUrlRow(9, '2026-12-09', '4.2/5', 9)]);
    addTsv(env, '9-fixture-co.tsv', {
      num: 9, date: '2026-12-05', score: '3.0/5', report: 9, url: '',
      notes: 'Req #R4455; JD: local:jds/fixture-co-job-1234.md',
    });
    const run = runMerge(env);
    assert.equal(run.status, 0, run.output);
    const row = cells(rows(env)[0]);
    assert.equal(extractReqNumber(row.notes), 'R4455', `the row reads another req number: ${row.notes}`);
    assert.match(row.notes, /JD: local:jds\/fixture-co-job-1234\.md/);
  } finally { cleanup(env); }
});

ok('an older evaluation matched only by company and title keeps the row and does not attest its report', () => {
  const env = makeEnv();
  try {
    writeTracker(env, [noUrlRow(9, '2026-12-09', '4.2/5', 9)]);
    addTsv(env, '5-fixture-co.tsv', { num: 5, date: '2026-12-05', score: '3.0/5', report: 5, url: '' });
    const run = runMerge(env);
    assert.equal(run.status, 0, run.output);
    const all = rows(env);
    assert.equal(all.length, 1, all.join('\n'));
    const row = cells(all[0]);
    assert.equal(row.score, '4.2/5');
    assert.match(row.report, /^\[9\]/);
    assert.doesNotMatch(row.notes, /Superseded report \[5\]/);
    assert.match(run.output, /report 5 was not linked to #9: the match is not by its URL or report/);
  } finally { cleanup(env); }
});

ok('a replay with nested parentheses in the report file name and no Report column leaves the tracker unchanged', () => {
  const env = makeEnv();
  try {
    writeFileSync(env.tracker, ['# Applications Tracker', '',
      '| # | Date | Company | Role | Score | Status | PDF | Notes | URL |', '|---|---|---|---|---|---|---|---|---|', ''].join('\n'));
    writeFileSync(join(env.addDir, '7-fixture-co.tsv'), `${TSV_HEADER}\n${[7, '2026-12-07', 'Fixture Co', 'Platform Lead', 'Evaluated', '4.0/5', '❌',
      '[7](reports/007-fixture-co-(lead-(platform)).md)', 'Remote', URL].join('\t')}\n`);
    assert.equal(runMerge(env).status, 0);
    const once = readFileSync(env.tracker, 'utf-8');
    assert.match(once, /\(lead-\(platform\)\)\.md\)/);
    unarchive(env, '7-fixture-co.tsv');
    const again = runMerge(env);
    assert.equal(again.status, 0, again.output);
    assert.equal(readFileSync(env.tracker, 'utf-8'), once);
  } finally { cleanup(env); }
});

ok('an older evaluation keeps its req number on a row whose only req-like text is a JD file name', () => {
  const env = makeEnv();
  try {
    writeTracker(env, [noUrlRow(9, '2026-12-09', '4.2/5', 9).replace('| fixture note |', '| fixture note; JD: local:jds/fixture-co-req-12345.md |')]);
    addTsv(env, '9-fixture-co.tsv', {
      num: 9, date: '2026-12-05', score: '3.0/5', report: 9, url: '',
      notes: 'Req #R4455; JD: local:jds/fixture-co-req-12345.md',
    });
    const run = runMerge(env);
    assert.equal(run.status, 0, run.output);
    const row = cells(rows(env)[0]);
    assert.equal(extractReqNumber(row.notes), 'R4455', `the row reads another req number: ${row.notes}`);
    assert.equal((row.notes.match(/JD: local:jds\//g) || []).length, 1, row.notes);
    assert.equal(row.score, '4.2/5');
  } finally { cleanup(env); }
});

const NO_REPORT_HEADER = ['| # | Date | Company | Role | Score | Status | PDF | Notes | URL |', '|---|---|---|---|---|---|---|---|---|'];
const noReportNotes = (row) => row.split('|').map((s) => s.trim())[8];

ok('a replay whose note holds an unfinished "Report: [1](" still strips the report link after it', () => {
  const env = makeEnv();
  try {
    writeFileSync(env.tracker, ['# Applications Tracker', '', ...NO_REPORT_HEADER, ''].join('\n'));
    writeFileSync(join(env.addDir, '7-fixture-co.tsv'), `${TSV_HEADER}\n${[7, '2026-12-07', 'Fixture Co', 'Platform Lead', 'Evaluated', '4.0/5', '❌',
      '[7](reports/007-fixture-co-2026-12-07.md)', 'Remote Report: [1](draft', URL].join('\t')}\n`);
    assert.equal(runMerge(env).status, 0);
    const first = noReportNotes(rows(env)[0]);
    assert.ok(first.includes('Remote Report: [1](draft'), `the user's text was not kept: ${first}`);
    assert.match(first, /Report: \[7\]\([^)]*007-fixture-co-2026-12-07\.md\)\.$/);
    const once = readFileSync(env.tracker, 'utf-8');
    unarchive(env, '7-fixture-co.tsv');
    const again = runMerge(env);
    assert.equal(again.status, 0, again.output);
    assert.equal(readFileSync(env.tracker, 'utf-8'), once);
  } finally { cleanup(env); }
});

ok('an older evaluation keeps its req number when the row\'s report file name reads as one (no Report column)', () => {
  const env = makeEnv();
  try {
    writeFileSync(env.tracker, ['# Applications Tracker', '', ...NO_REPORT_HEADER, ''].join('\n'));
    const tsv = (date, score, notes) => `${TSV_HEADER}\n${[9, date, 'Fixture Co', 'Platform Lead', 'Evaluated', score, '❌',
      '[9](reports/009-fixture-co-job-1234.md)', notes, ''].join('\t')}\n`;
    writeFileSync(join(env.addDir, '9-newer.tsv'), tsv('2026-12-09', '4.2/5', 'fixture note'));
    assert.equal(runMerge(env).status, 0);
    assert.equal(extractReqNumber(noReportNotes(rows(env)[0])), '1234', 'fixture: the report file name should read as a req number');
    writeFileSync(join(env.addDir, '9-older.tsv'), tsv('2026-12-05', '3.0/5', 'Req #R4455'));
    const run = runMerge(env);
    assert.equal(run.status, 0, run.output);
    const line = rows(env)[0];
    assert.equal(extractReqNumber(noReportNotes(line)), 'R4455', `the row reads another req number: ${noReportNotes(line)}`);
    assert.match(line, /\| 4\.2\/5 \|/);
  } finally { cleanup(env); }
});

ok('an older evaluation that links the row\'s own report file under another number records no superseded report', () => {
  const env = makeEnv();
  try {
    writeTracker(env, [noUrlRow(12, '2026-12-09', '4.2/5', 12).replace('reports/012-fixture-co-2026-12-09.md', 'reports/012-fixture-co.md')]);
    writeFileSync(join(env.base, 'reports', '012-fixture-co.md'), '# Fixture Co — Platform Lead\n');
    writeFileSync(join(env.addDir, '15-fixture-co.tsv'), `${TSV_HEADER}\n${[15, '2026-12-05', 'Fixture Co', 'Platform Lead', 'Evaluated', '3.0/5', '❌',
      '[15](reports/012-fixture-co.md)', 'fixture note', ''].join('\t')}\n`);
    const run = runMerge(env);
    assert.equal(run.status, 0, run.output);
    const all = rows(env);
    assert.equal(all.length, 1, all.join('\n'));
    const row = cells(all[0]);
    assert.equal(row.score, '4.2/5');
    assert.doesNotMatch(row.notes, /Superseded report \[15\]/);
    assert.doesNotMatch(run.output, /report 15 was not linked/);
  } finally { cleanup(env); }
});

ok('an older evaluation matched by URL that links the row\'s own report file under another number records no superseded report', () => {
  const env = makeEnv();
  try {
    writeTracker(env, [reportRow(12, '2026-12-09', '4.2/5', 12).replace('reports/012-fixture-co-2026-12-09.md', 'reports/012-fixture-co.md')]);
    writeFileSync(join(env.base, 'reports', '012-fixture-co.md'), '# Fixture Co — Platform Lead\n');
    writeFileSync(join(env.addDir, '15-fixture-co.tsv'), `${TSV_HEADER}\n${[15, '2026-12-05', 'Fixture Co', 'Platform Lead', 'Evaluated', '3.0/5', '❌',
      '[15](reports/012-fixture-co.md)', 'fixture note', URL].join('\t')}\n`);
    const run = runMerge(env);
    assert.equal(run.status, 0, run.output);
    const row = cells(rows(env)[0]);
    assert.equal(row.score, '4.2/5');
    assert.doesNotMatch(row.notes, /Superseded report \[15\]/);
  } finally { cleanup(env); }
});

ok('with no Report column, a URL-matched older evaluation of the row\'s own report file records nothing, and a different file is still recorded', () => {
  for (const [file, recorded] of [['012-fixture-co.md', false], ['015-fixture-co.md', true]]) {
    const env = makeEnv();
    try {
      writeFileSync(env.tracker, ['# Applications Tracker', '', ...NO_REPORT_HEADER,
        `| 12 | 2026-12-09 | Fixture Co | Platform Lead | 4.2/5 | Evaluated | ❌ | fixture note Report: [12](reports/012-fixture-co.md). | ${URL} |`, ''].join('\n'));
      writeFileSync(join(env.base, 'reports', '012-fixture-co.md'), '# Fixture Co — Platform Lead\n');
      writeFileSync(join(env.base, 'reports', '015-fixture-co.md'), '# Fixture Co — Platform Lead\n');
      writeFileSync(join(env.addDir, '15-fixture-co.tsv'), `${TSV_HEADER}\n${[15, '2026-12-05', 'Fixture Co', 'Platform Lead', 'Evaluated', '3.0/5', '❌',
        `[15](reports/${file})`, 'fixture note', URL].join('\t')}\n`);
      const run = runMerge(env);
      assert.equal(run.status, 0, run.output);
      const line = rows(env)[0];
      assert.match(line, /\| 4\.2\/5 \|/, line);
      if (recorded) assert.match(noReportNotes(line), /Superseded report \[15\]/, `${file}: ${line}`);
      else assert.doesNotMatch(noReportNotes(line), /Superseded report \[15\]/, `${file}: ${line}`);
    } finally { cleanup(env); }
  }
});

ok('an older evaluation with no report link and no URL match is left in place for review, not archived', () => {
  const env = makeEnv();
  try {
    writeTracker(env, [noUrlRow(9, '2026-12-09', '4.2/5', 9)]);
    addTsv(env, '5-fixture-co.tsv', { num: 5, date: '2026-12-05', score: '3.0/5', report: null, url: '' });
    const before = readFileSync(env.tracker, 'utf-8');
    for (const pass of [1, 2]) {
      const run = runMerge(env);
      assert.equal(run.status, 0, run.output);
      assert.match(run.output, /5-fixture-co\.tsv: left in place for review/, `run ${pass}`);
      assert.ok(existsSync(join(env.addDir, '5-fixture-co.tsv')), `run ${pass}: the TSV was archived`);
      assert.deepEqual(archived(env), []);
      assert.equal(readFileSync(env.tracker, 'utf-8'), before, `run ${pass}: the row changed`);
    }
  } finally { cleanup(env); }
});
