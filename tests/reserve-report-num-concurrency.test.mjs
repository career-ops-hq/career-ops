// tests/reserve-report-num-concurrency.test.mjs: two `--count 4` reservations
// that contend for the tracker lock get disjoint, contiguous ranges.
//
// This case lived in test-all.mjs as two spawns left to race on their own,
// with one retry on an overlap. Nothing showed the two had met at the lock,
// and a real overlap passed whenever the retry happened not to collide.
//
// Here the test holds the tracker lock itself, so neither child can reach the
// critical section until it lets go. Each child runs with the test-only
// CAREER_OPS_TRACKER_TEST_LOCK_WAIT_MARKER hook (tracker-utils.mjs), which
// writes a marker once that child has found the lock held. The lock is
// released only after both markers exist: from then on the two children race
// each other for it. The first in gets 001-004 and the second 005-008, every
// run. An overlap fails outright; there is no retry.
//
// A reservation that scanned occupancy before taking the lock would scan an
// empty directory in both children, which is the race this pins: the
// sentinel's O_EXCL create then has to catch it.
import { pass, fail, rmSync, ROOT, NODE } from './helpers.mjs';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { acquireTrackerLock } from '../tracker-utils.mjs';
import { waitForContentionMarker } from './helpers/tracker-contention-marker.mjs';

const RESERVE = join(ROOT, 'reserve-report-num.mjs');
// How long the harness waits for a child to start or finish: machine speed,
// not a value under test.
const HARNESS_WAIT_MS = 10_000;

const dir = mkdtempSync(join(tmpdir(), 'career-ops-reserve-conc-'));
const tracker = join(dir, 'applications.md');
// trackerLockDirFor honors CAREER_OPS_TRACKER_LOCK only under tmpdir() and
// with this prefix; any other name sends the children to the hashed default.
const lockDir = join(dir, 'career-ops-merge-tracker-reserve-conc.lock');
writeFileSync(tracker, '# Applications Tracker\n\n'
  + '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n'
  + '|---|------|---------|------|-------|--------|-----|--------|-------|\n');

const children = [];

function startReserve(label) {
  const marker = join(dir, `${label}.lock-waiting.json`);
  const child = spawn(NODE, [RESERVE, '--count', '4'], {
    cwd: dir,
    env: {
      ...process.env,
      CAREER_OPS_ROOT: dir,
      CAREER_OPS_DATA_DIR: '',
      CAREER_OPS_FOLLOWUPS: '',
      CAREER_OPS_REPORTS_DIR: join(dir, 'reports'),
      CAREER_OPS_TRACKER: tracker,
      CAREER_OPS_TRACKER_LOCK: lockDir,
      CAREER_OPS_TRACKER_LOCK_RETRY_MS: '20',
      CAREER_OPS_TRACKER_LOCK_TIMEOUT_MS: String(HARNESS_WAIT_MS),
      CAREER_OPS_BATCH_STATE: join(dir, 'batch-state.tsv'),
      NODE_ENV: 'test',
      CAREER_OPS_TRACKER_TEST_LOCK_WAIT_MARKER: marker,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(child);
  let stdout = '';
  let stderr = '';
  let exited = false;
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const done = new Promise(resolve => child.once('close', code => {
    exited = true;
    resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() });
  }));
  return { label, marker, done, exited: () => exited };
}

function rangeNums(range) {
  const m = /^(\d+)-(\d+)$/.exec(range);
  if (!m) return null;
  const [start, end] = [Number(m[1]), Number(m[2])];
  return Array.from({ length: end - start + 1 }, (_, i) => start + i);
}

try {
  const lock = await acquireTrackerLock(lockDir, { timeoutMs: 2_000, retryMs: 20, staleMs: 60_000, tracker });
  let released = false;
  try {
    const runs = [startReserve('x'), startReserve('y')];
    const markers = await Promise.all(runs.map(run => waitForContentionMarker(
      run.marker, HARNESS_WAIT_MS, { stopWhen: run.exited },
    )));
    const missing = runs.filter((_, i) => !markers[i]).map(run => run.label);
    if (missing.length) {
      fail(`reservation ${missing.join(' and ')} never waited on the held tracker lock`);
    } else {
      pass('both --count 4 reservations wait on the held tracker lock');
    }

    lock.release();
    released = true;
    const results = await Promise.all(runs.map(run => Promise.race([
      run.done,
      new Promise(resolve => setTimeout(() => resolve(null), HARNESS_WAIT_MS).unref()),
    ])));

    if (results.some(r => r === null || r.code !== 0)) {
      fail(`a reservation did not finish cleanly: ${JSON.stringify(results)}`);
    } else {
      const ranges = results.map(r => r.stdout).sort();
      const [first, second] = ranges.map(rangeNums);
      const overlap = first && second ? first.filter(n => second.includes(n)) : null;
      if (ranges[0] === '001-004' && ranges[1] === '005-008') {
        pass(`contending --count 4 reservations are disjoint and contiguous (${ranges.join(' vs ')})`);
      } else if (overlap?.length) {
        fail(`contending reservations overlap: ${ranges.join(' vs ')} share [${overlap}]`);
      } else {
        fail(`contending reservations: got ${ranges.join(' vs ')}, want 001-004 vs 005-008`);
      }
    }
  } finally {
    if (!released) lock.release();
  }
} finally {
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
  rmSync(dir, { recursive: true, force: true });
}
