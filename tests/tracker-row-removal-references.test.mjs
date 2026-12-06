// tests/tracker-row-removal-references.test.mjs — what a removed tracker row's
// status-log lines, salary observations and active-interviews reference point
// at after a dedup merge and after `tracker.mjs delete` (#5663).
//
// Merge: the kept row inherits the removed row's history. The removed row's
// lines stay as written (both ledgers are append-only) and copies go under the
// kept number. Delete: nothing moves; readers stop counting the dead number and
// the delete notice names what it leaves behind.
import { pass, fail, rmSync, ROOT } from './helpers.mjs';
import assert from 'node:assert';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { analyze, parseStatusLog, foldObservations } from '../funnel-velocity.mjs';
import { parseObservations, getStatedObservations } from '../salary-gap.mjs';
import { extractTrackerRef } from '../tracker-sync-check.mjs';
import { loadCanonicalStates } from '../tracker-utils.mjs';

const ok = (name, fn) => { try { fn(); pass(name); } catch (e) { fail(`${name} — ${e.message}`); } };
const STATES = loadCanonicalStates(join(ROOT, 'templates', 'states.yml'));

const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |';
const SEP = '|---|---|---|---|---|---|---|---|---|';
// #7 and #9 are one posting evaluated twice; #9 is the one the user applied
// to and heard back on, so dedup keeps #7 (higher score) and promotes onto it.
const TRACKER = ['# Applications Tracker', '', HEADER, SEP,
  '| 7 | 2026-10-01 | Acme | Platform Engineer | 4.5/5 | Evaluated | ❌ | [40](reports/040-acme.md) |  |',
  '| 9 | 2026-10-01 | Acme | Platform Engineer | 4.0/5 | Responded | ❌ | [40](reports/040-acme.md) |  |',
  '| 12 | 2026-10-02 | Globex | Data Engineer | 4.0/5 | Applied | ❌ | [41](reports/041-globex.md) |  |',
  ''].join('\n');
const STATUS_LOG = [
  '7\t2026-10-01\t-\tEvaluated\tset-status\t',
  '9\t2026-10-01\t-\tEvaluated\tset-status\t',
  '9\t2026-10-03\tEvaluated\tApplied\tset-status\t',
  '9\t2026-10-10\tApplied\tResponded\tset-status\trecruiter replied',
  '12\t2026-10-04\tEvaluated\tApplied\tset-status\t',
  ''].join('\n');
const SALARY = [
  '9\t2026-10-10\tstated\t150000\tUSD\trecruiter call\tasked on the screen',
  '12\t2026-10-05\tdesired\t160000\tUSD\tprofile\t',
  ''].join('\n');
const INTERVIEWS = [
  '# Active Interviews', '',
  '| Company | Role | Status | Next | Notes |',
  '|---|---|---|---|---|',
  '| Acme | Platform Engineer | Scheduled | 2026-10-20 | #9 in tracker; panel |',
  '| Globex | Data Engineer | Scheduled | 2026-10-21 | #12 in tracker |',
  ''].join('\n');

function sandbox(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'row-removal-refs-'));
  const data = join(dir, 'data');
  mkdirSync(data, { recursive: true });
  const files = {
    tracker: join(data, 'applications.md'),
    log: join(data, 'status-log.tsv'),
    salary: join(data, 'salary-observations.tsv'),
    interviews: join(data, 'active-interviews.md'),
  };
  writeFileSync(files.tracker, TRACKER);
  writeFileSync(files.log, STATUS_LOG);
  writeFileSync(files.salary, SALARY);
  writeFileSync(files.interviews, INTERVIEWS);
  const env = {
    ...process.env,
    CAREER_OPS_ROOT: dir,
    CAREER_OPS_TRACKER: '',
    CAREER_OPS_FOLLOWUPS: '',
    CAREER_OPS_TRACKER_DB: join(dir, 'applications.db'),
  };
  const node = (script, ...args) => {
    const r = spawnSync(process.execPath, [join(ROOT, script), ...args], { encoding: 'utf-8', env, timeout: 30_000 });
    return { ...r, all: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  const read = (k) => readFileSync(files[k], 'utf-8');
  try { return fn({ node, read }); } finally { rmSync(dir, { recursive: true, force: true }); }
}

const timelineOf = (log, num) => foldObservations(parseStatusLog(log, STATES).observations).get(num) ?? [];
const velocity = (tracker, log) =>
  analyze({ trackerContent: tracker, logContent: log, benchmarks: {}, states: STATES, todayStr: '2026-11-01' }).velocity;

console.log('\ntracker row removal — dependent references');

ok('merge: the kept row inherits the removed row\'s dated status history', () => sandbox(({ node, read }) => {
  const r = node('dedup-tracker.mjs');
  assert.equal(r.status, 0, r.all);
  assert.ok(!/^\|\s*9\s*\|/m.test(read('tracker')), 'premise: #9 was removed');
  const log = read('log');
  for (const line of STATUS_LOG.split('\n').filter(Boolean)) assert.ok(log.includes(line), `ledger line rewritten or lost: ${line}`);
  const kept = timelineOf(log, 7);
  const applied = kept.find(o => o.to === 'Applied' && o.dayMath);
  assert.ok(applied, `kept row #7 has no day-math Applied: ${JSON.stringify(kept)}`);
  assert.equal(applied.date, '2026-10-03');
  assert.ok(kept.some(o => o.to === 'Responded' && o.dayMath && o.date === '2026-10-10'), 'kept row #7 lost the Responded date');
  assert.deepEqual(timelineOf(log, 12).map(o => o.to), ['Applied'], 'other applications are untouched');
}));

ok('merge: velocity counts the merged application once', () => sandbox(({ node, read }) => {
  assert.equal(node('dedup-tracker.mjs').status, 0);
  assert.equal(velocity(read('tracker'), read('log')).appliedToResponded.n, 1);
}));

ok('merge: the kept row inherits the removed row\'s salary observations, once', () => sandbox(({ node, read }) => {
  assert.equal(node('dedup-tracker.mjs').status, 0);
  const salary = read('salary');
  for (const line of SALARY.split('\n').filter(Boolean)) assert.ok(salary.includes(line), `observation rewritten or lost: ${line}`);
  const stated = getStatedObservations(parseObservations(salary), 7);
  assert.equal(stated.length, 1, salary);
  assert.equal(stated[0].amount, '150000');
  assert.equal(stated[0].date, '2026-10-10');
  // A second run finds nothing to merge and copies nothing again.
  assert.equal(node('dedup-tracker.mjs').status, 0);
  assert.equal(read('salary'), salary);
}));

ok('merge: an active-interviews reference to the removed row points at the kept row', () => sandbox(({ node, read }) => {
  assert.equal(node('dedup-tracker.mjs').status, 0);
  const refs = read('interviews').split('\n').map(extractTrackerRef).filter(n => n !== null);
  assert.deepEqual(refs, [7, 12]);
}));

ok('delete: velocity stops counting the deleted row', () => sandbox(({ node, read }) => {
  assert.equal(velocity(read('tracker'), read('log')).appliedToResponded.n, 1, 'premise: #9 counts before the delete');
  const r = node('tracker.mjs', 'delete', '--num', '9');
  assert.equal(r.status, 0, r.all);
  assert.equal(read('log'), STATUS_LOG, 'the ledger is append-only');
  assert.equal(velocity(read('tracker'), read('log')).appliedToResponded.n, 0);
}));

ok('delete: the notice names the status-log, salary and active-interviews references left behind', () => sandbox(({ node }) => {
  for (const args of [['--dry-run'], []]) {
    const r = node('tracker.mjs', 'delete', '--num', '9', ...args);
    assert.equal(r.status, 0, r.all);
    assert.match(r.all, /3 status-log lines for #9/, r.all);
    assert.match(r.all, /1 salary observation for #9/, r.all);
    assert.match(r.all, /1 active-interviews reference to #9/, r.all);
  }
}));
