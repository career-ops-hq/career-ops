// tests/tracker-row-removal-references.test.mjs — what a removed tracker row's
// status-log lines, salary observations and active-interviews reference point
// at after a dedup merge and after `tracker.mjs delete` (#5663).
//
// Merge: the kept row inherits the removed row's history. The removed row's
// lines stay as written (both ledgers are append-only) and copies go under the
// kept number. Delete: nothing moves; readers stop counting the dead number and
// the delete notice names what it leaves behind.
import { pass, fail, rmSync, ROOT } from './helpers.mjs';
import { describeSpawn, exitedNonZero } from './helpers/describe-spawn.mjs';
import assert from 'node:assert';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, existsSync, chmodSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { analyze, parseStatusLog, foldObservations } from '../funnel-velocity.mjs';
import { parseObservations, getStatedObservations, copySalaryObservations } from '../salary-gap.mjs';
import { extractTrackerRef, countTrackerRefs } from '../tracker-sync-check.mjs';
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

// The same posting where the kept row is already the furthest along: #9's
// history still moves to #7, but no status is promoted.
const TRACKER_NO_PROMOTION = ['# Applications Tracker', '', HEADER, SEP,
  '| 7 | 2026-10-01 | Acme | Platform Engineer | 4.5/5 | Applied | ❌ | [40](reports/040-acme.md) |  |',
  '| 9 | 2026-09-28 | Acme | Platform Engineer | 4.0/5 | Evaluated | ❌ | [40](reports/040-acme.md) |  |',
  ''].join('\n');
const STATUS_LOG_NO_PROMOTION = [
  '9\t2026-09-28\t-\tEvaluated\tset-status\t',
  '7\t2026-10-01\t-\tEvaluated\tset-status\t',
  '7\t2026-10-03\tEvaluated\tApplied\tset-status\t',
  ''].join('\n');

// A preload that sees every append to status-log.tsv: it writes each one's text
// to ledger-appends.jsonl and, with `refuse`, fails it, as a ledger that cannot
// be written would. It replaces fs.appendFileSync and republishes it with
// syncBuiltinESMExports() so the ESM import in tracker-utils.mjs sees it
// (close-stale.test.mjs does the same). Reads of the ledger still work.
function ledgerPreload(dir, { refuse }) {
  const preload = join(dir, 'watch-ledger.mjs');
  writeFileSync(preload, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const realAppend = fs.appendFileSync;
fs.appendFileSync = function appendFileSync(path, data, options) {
  if (!String(path).endsWith('status-log.tsv')) return realAppend.call(this, path, data, options);
  realAppend(${JSON.stringify(join(dir, 'ledger-appends.jsonl'))}, JSON.stringify(String(data)) + '\\n');
  if (${refuse}) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
  return realAppend.call(this, path, data, options);
};
syncBuiltinESMExports();
`);
  return preload;
}

function sandbox(fn, { tracker = TRACKER, log = STATUS_LOG, salary = SALARY, refuseLedger = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'row-removal-refs-'));
  const data = join(dir, 'data');
  mkdirSync(data, { recursive: true });
  const files = {
    tracker: join(data, 'applications.md'),
    log: join(data, 'status-log.tsv'),
    salary: join(data, 'salary-observations.tsv'),
    interviews: join(data, 'active-interviews.md'),
  };
  writeFileSync(files.tracker, tracker);
  writeFileSync(files.log, log);
  writeFileSync(files.salary, salary);
  writeFileSync(files.interviews, INTERVIEWS);
  const env = {
    ...process.env,
    CAREER_OPS_ROOT: dir,
    CAREER_OPS_TRACKER: '',
    CAREER_OPS_FOLLOWUPS: '',
    CAREER_OPS_TRACKER_DB: join(dir, 'applications.db'),
    CAREER_OPS_ACTIVITY_DIR: join(dir, 'activity'),
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import ${pathToFileURL(ledgerPreload(dir, { refuse: refuseLedger })).href}`.trim(),
  };
  const node = (script, ...args) => {
    const r = spawnSync(process.execPath, [join(ROOT, script), ...args], { encoding: 'utf-8', env, timeout: 30_000 });
    return { ...r, all: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  const read = (k) => readFileSync(files[k], 'utf-8');
  const appendsPath = join(dir, 'ledger-appends.jsonl');
  const ledgerAppends = () => (existsSync(appendsPath) ? readFileSync(appendsPath, 'utf-8') : '')
    .split('\n').filter(Boolean).map(l => JSON.parse(l));
  try { return fn({ node, read, ledgerAppends, files }); } finally { rmSync(dir, { recursive: true, force: true }); }
}

const timelineOf = (log, num) => foldObservations(parseStatusLog(log, STATES).observations).get(num) ?? [];
const velocity = (tracker, log) =>
  analyze({ trackerContent: tracker, logContent: log, benchmarks: {}, states: STATES, todayStr: '2026-11-01' }).velocity;

console.log('\ntracker row removal — dependent references');

ok('merge: the kept row inherits the removed row\'s dated status history', () => sandbox(({ node, read, ledgerAppends }) => {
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
  // The copies and the promotion line went in as one write.
  const appends = ledgerAppends();
  assert.equal(appends.length, 1, JSON.stringify(appends));
  assert.match(appends[0], /^7\t2026-10-03\tEvaluated\tApplied\tset-status\tmoved from #9$/m);
  assert.match(appends[0], /^7\t\d{4}-\d{2}-\d{2}\tEvaluated\tResponded\tdedup-tracker\tfrom #9$/m);
}));

ok('merge: with no status to promote, the removed row\'s history still moves to the kept row', () => sandbox(({ node, read }) => {
  const r = node('dedup-tracker.mjs');
  assert.equal(r.status, 0, r.all);
  assert.ok(!/^\|\s*9\s*\|/m.test(read('tracker')), 'premise: #9 was removed');
  const log = read('log');
  assert.ok(!log.includes('\tdedup-tracker\tfrom #'), `premise: nothing was promoted:\n${log}`);
  assert.ok(log.startsWith(STATUS_LOG_NO_PROMOTION), 'the lines already there stay as written');
  assert.match(log, /^7\t2026-09-28\t-\tEvaluated\tset-status\tmoved from #9$/m);
  assert.match(r.all, /1 status-log line\(s\) copied/, r.all);
  assert.deepEqual(timelineOf(log, 7).map(o => [o.date, o.to]),
    [['2026-09-28', 'Evaluated'], ['2026-10-01', 'Evaluated'], ['2026-10-03', 'Applied']]);
}, { tracker: TRACKER_NO_PROMOTION, log: STATUS_LOG_NO_PROMOTION }));

ok('merge: --undo on the kept row takes back its own last change, not the removed row\'s', () => {
  // #9 also reached Applied, so its copy would match #7's status and be popped.
  const log = `${STATUS_LOG_NO_PROMOTION}9\t2026-10-05\tEvaluated\tApplied\tset-status\t\n`;
  for (const fixture of [STATUS_LOG_NO_PROMOTION, log]) {
    sandbox(({ node, read }) => {
      const before = timelineOf(fixture, 9).map(o => [o.date, o.to]);
      assert.equal(node('dedup-tracker.mjs').status, 0);
      const r = node('set-status.mjs', '--row', '7', '--undo');
      assert.equal(r.status, 0, r.all);
      assert.match(read('tracker'), /^\| 7 \|.*\| Evaluated \|/m);
      const kept = timelineOf(read('log'), 7).map(o => [o.date, o.to]);
      assert.ok(!kept.some(([date]) => date === '2026-10-03'), JSON.stringify(kept));
      for (const entry of before) assert.ok(kept.some(k => k.join() === entry.join()), `lost ${entry}: ${JSON.stringify(kept)}`);
    }, { tracker: TRACKER_NO_PROMOTION, log: fixture });
  }
});

// A status-log that cannot be written: the copies and the promotion fail in one
// append, and the tracker goes back. A directory in place of the ledger
// (dedup-tracker-promotion-ledger.test.mjs) fails at the read, before the
// append this case is about.
for (const [label, fixture] of [
  ['with a promotion', {}],
  ['with no promotion', { tracker: TRACKER_NO_PROMOTION, log: STATUS_LOG_NO_PROMOTION }],
]) {
  ok(`merge: a failed status-log append ${label} leaves the tracker and every ledger as they were`, () => sandbox(({ node, read, ledgerAppends }) => {
    const before = { tracker: read('tracker'), log: read('log'), salary: read('salary'), interviews: read('interviews') };
    const r = node('dedup-tracker.mjs');
    assert.ok(exitedNonZero(r), describeSpawn(r, 'expected dedup-tracker to fail on the status-log append'));
    assert.match(r.all, /Could not write the status log \(.+\), so the tracker was put back: no duplicate was removed\./, r.all);
    assert.doesNotMatch(r.all, /Written to|copied to the kept row|moved to the kept row/, r.all);
    for (const k of Object.keys(before)) assert.equal(read(k), before[k], `${k} changed`);
    assert.equal(ledgerAppends().length, 1, 'premise: the one append carrying the copies was tried and failed');
    assert.match(ledgerAppends()[0], /moved from #9/);
  }, { ...fixture, refuseLedger: true }));
}

ok('merge: a corrected observation is copied so it does not correct again under the kept number', () => {
  // #9 responded, reapplied, responded again, then corrected that second date.
  const log = [
    '7\t2026-10-01\t-\tEvaluated\tset-status\t',
    '9\t2026-10-01\t-\tEvaluated\tset-status\t',
    '9\t2026-10-03\tEvaluated\tApplied\tset-status\t',
    '9\t2026-10-10\tApplied\tResponded\tset-status\t',
    '9\t2026-10-12\tResponded\tApplied\tset-status\t',
    '9\t2026-10-20\tApplied\tResponded\tset-status\t',
    '9\t2026-10-21\tApplied\tResponded\tcorrection\twrong day',
    ''].join('\n');
  sandbox(({ node, read }) => {
    const r = node('dedup-tracker.mjs');
    assert.equal(r.status, 0, r.all);
    const kept = timelineOf(read('log'), 7).filter(o => o.to === 'Responded' && o.dayMath).map(o => o.date);
    assert.deepEqual(kept, ['2026-10-10', '2026-10-21']);
  }, { log });
});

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

ok('merge: a salary observation the kept row already has is not copied again', () => {
  // The same recruiter call logged under both numbers before the merge.
  const salary = `${SALARY}7\t2026-10-10\tstated\t150000\tUSD\trecruiter call\talready on the kept row\n`;
  sandbox(({ node, read }) => {
    const r = node('dedup-tracker.mjs');
    assert.equal(r.status, 0, r.all);
    assert.ok(!/^\|\s*9\s*\|/m.test(read('tracker')), 'premise: #9 was removed');
    assert.equal(read('salary'), salary, 'no copy was written');
    assert.doesNotMatch(r.all, /salary observation/, r.all);
    assert.equal(getStatedObservations(parseObservations(read('salary')), 7).length, 1);
  }, { salary });
});

ok('merge: a stated figure from another round on the same day is still copied', () => {
  const salary = [
    '9\t2026-10-10\tstated\t150000\tUSD\trecruiter call\t\tscreen\tRecruiter',
    '7\t2026-10-10\tstated\t150000\tUSD\trecruiter call\t\thiring manager\tManager',
    ''].join('\n');
  sandbox(({ node, read }) => {
    assert.equal(node('dedup-tracker.mjs').status, 0);
    assert.deepEqual(getStatedObservations(parseObservations(read('salary')), 7).map(o => o.round).sort(), ['hiring manager', 'screen']);
  }, { salary });
});

ok('merge: salary copies are appended, so the salary log is never replaced', () => sandbox(({ node, files, read }) => {
  const { ino } = statSync(files.salary);
  assert.equal(node('dedup-tracker.mjs').status, 0);
  assert.ok(read('salary').startsWith(SALARY) && read('salary') !== SALARY, 'premise: a copy was written');
  assert.equal(statSync(files.salary).ino, ino, 'the same file, not a replacement');
}));

ok('copySalaryObservations: a truncated line under the kept number does not count as the observation', () => sandbox(({ files, read }) => {
  writeFileSync(files.salary, `${SALARY}7\n`);
  assert.deepEqual(copySalaryObservations(files.salary, [{ from: 9, to: 7 }]), { moved: 1 });
  assert.equal(getStatedObservations(parseObservations(read('salary')), 7).length, 1);
}));

// replaceUserFile keeps the mode; Windows has no group or other bits to keep.
if (process.platform !== 'win32') {
  ok('merge: the salary and active-interviews files keep their permissions', () => sandbox(({ node, files }) => {
    chmodSync(files.salary, 0o600);
    chmodSync(files.interviews, 0o600);
    assert.equal(node('dedup-tracker.mjs').status, 0);
    assert.equal(statSync(files.salary).mode & 0o777, 0o600);
    assert.equal(statSync(files.interviews).mode & 0o777, 0o600);
  }));
}

ok('merge: an active-interviews reference to the removed row points at the kept row', () => sandbox(({ node, read }) => {
  assert.equal(node('dedup-tracker.mjs').status, 0);
  const refs = read('interviews').split('\n').map(extractTrackerRef).filter(n => n !== null);
  assert.deepEqual(refs, [7, 12]);
}));

ok('countTrackerRefs: every reference on a line counts', () => {
  const text = '| Acme | #9 in tracker; #12 in tracker |\n| Globex | #12 in tracker |\n';
  assert.equal(countTrackerRefs(text, 12), 2);
  assert.equal(countTrackerRefs(text, 9), 1);
});

ok('delete: velocity stops counting the deleted row', () => sandbox(({ node, read }) => {
  assert.equal(velocity(read('tracker'), read('log')).appliedToResponded.n, 1, 'premise: #9 counts before the delete');
  const r = node('tracker.mjs', 'delete', '--num', '9');
  assert.equal(r.status, 0, r.all);
  assert.equal(velocity(read('tracker'), read('log')).appliedToResponded.n, 0);
}));

ok('delete: moves nothing, so the status-log, salary and active-interviews files are byte-identical', () => sandbox(({ node, read }) => {
  const r = node('tracker.mjs', 'delete', '--num', '9');
  assert.equal(r.status, 0, r.all);
  assert.ok(!/^\|\s*9\s*\|/m.test(read('tracker')), 'premise: #9 was deleted');
  assert.equal(read('log'), STATUS_LOG);
  assert.equal(read('salary'), SALARY);
  assert.equal(read('interviews'), INTERVIEWS);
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
