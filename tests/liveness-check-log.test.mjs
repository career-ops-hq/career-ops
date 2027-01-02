// check-liveness records every verdict with the day it ran in
// data/liveness-checks.tsv, so the Today page can say "open, checked 2 days
// ago", or "uncertain (blocked)" when no check could tell. A --tracker sweep
// paces browser visits.
//
// Run:  node --test tests/liveness-check-log.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const sandbox = mkdtempSync(join(tmpdir(), 'liveness-log-'));
process.env.CAREER_OPS_LIVENESS_LOG = join(sandbox, 'data', 'liveness-checks.tsv');
process.on('exit', () => rmSync(sandbox, { recursive: true, force: true, maxRetries: 10 }));

const { recordLivenessChecks, sweepThrottleBaseMs } = await import('../check-liveness.mjs');
const { parseLivenessLog } = await import('../lib/posting-facts.mjs');
const { localToday } = await import('../lib/local-today.mjs');

test('recordLivenessChecks writes active and closed verdicts with today, creating the data dir', async () => {
  const log = process.env.CAREER_OPS_LIVENESS_LOG;
  assert.equal(existsSync(log), false);
  const n = await recordLivenessChecks([
    { url: 'https://a.example.com/j/1', result: 'active', code: 'ok' },
    { url: 'https://a.example.com/j/2', result: 'expired', code: 'expired_banner' },
    { url: 'https://a.example.com/j/3', result: 'uncertain', code: 'blocked' },
  ]);
  assert.equal(n, 2);
  const parsed = parseLivenessLog(readFileSync(log, 'utf-8'));
  assert.deepEqual(parsed.get('https://a.example.com/j/1'), { result: 'active', day: localToday(), at: localToday() });
  assert.equal(parsed.get('https://a.example.com/j/2').result, 'expired');
  // An uncertain verdict is recorded with its code (#8824), but not counted as an answer.
  assert.deepEqual(parsed.get('https://a.example.com/j/3'), { result: 'uncertain', day: localToday(), at: localToday(), code: 'blocked' });
});

const LIVE = 'https://jobs.smartrecruiters.com/Example/100000000000001';
const DEAD = 'https://jobs.smartrecruiters.com/Example/100000000000002';
const HISTORY = [
  'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\tlocation',
  ...[LIVE, DEAD].map((url) => `${url}\t2026-01-01\tsmartrecruiters-api\tEngineer\tExample\tadded\tRemote`),
  '',
].join('\n');
// SmartRecruiters answers for one open and one closed posting.
const FETCH_STUB = `globalThis.fetch = async (url) => {
  const id = String(url).split('/').at(-1);
  return Response.json({ id, active: id.endsWith('1') });
};`;

/** Runs the CLI on both postings under a data root of its own, with no network and no browser. */
function checkBoth(t, flags = []) {
  const root = mkdtempSync(join(tmpdir(), 'liveness-cli-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));
  mkdirSync(join(root, 'data'));
  const history = join(root, 'data', 'scan-history.tsv');
  const log = join(root, 'data', 'liveness-checks.tsv');
  const launched = join(root, 'browser-loaded');
  writeFileSync(history, HISTORY);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('CAREER_OPS_')));
  const r = spawnSync(process.execPath, [
    '--import', new URL('./helpers/block-playwright-register.mjs', import.meta.url).href,
    '--import', `data:text/javascript,${encodeURIComponent(FETCH_STUB)}`,
    join(ROOT, 'check-liveness.mjs'), ...flags, LIVE, DEAD,
  ], { cwd: root, env: { ...env, CAREER_OPS_ROOT: root, PLAYWRIGHT_MARKER: launched }, encoding: 'utf-8', timeout: 60_000 });
  assert.match(r.stdout, /Results: 1 active {2}1 expired {2}0 uncertain/, describeSpawn(r));
  return { r, launched, history: readFileSync(history, 'utf-8'), log: existsSync(log) ? readFileSync(log, 'utf-8') : null };
}

test('a flagless run retires the closed posting and logs both verdicts with the time they were seen', (t) => {
  const { history, log } = checkBoth(t);
  const added = history.slice(HISTORY.length).trim().split('\n').map((line) => line.split('\t'));
  assert.equal(history.startsWith(HISTORY), true, 'the existing rows are kept');
  assert.deepEqual(added.map((row) => [row[0], row[1], row[5]]), [[DEAD, localToday(), 'skipped_expired']]);
  const parsed = parseLivenessLog(log);
  assert.deepEqual([parsed.get(LIVE)?.result, parsed.get(DEAD)?.result], ['active', 'expired']);
  assert.match(parsed.get(DEAD).at, /T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/, 'the verdict carries its time, not just its day');
});

test('--no-record checks the same postings and writes nothing', (t) => {
  const { history, log } = checkBoth(t, ['--no-record']);
  assert.equal(history, HISTORY);
  assert.equal(log, null);
});

test('a posting its ATS API answers for never loads a browser', (t) => {
  const { r, launched } = checkBoth(t);
  assert.match(r.stdout, /\(2 via API, no browser\)/);
  assert.equal(existsSync(launched), false, 'playwright was imported');
});

test('each verdict carries its local observation time, so a late commit cannot replace a newer one', async () => {
  const { localStamp } = await import('../check-liveness.mjs');
  const when = new Date(2026, 10, 23, 9, 5, 7);
  const stamp = localStamp(when);
  assert.match(stamp, /^2026-11-23T09:05:07[+-]\d{2}:\d{2}$/, 'local wall time plus its UTC offset');
  assert.equal(Date.parse(stamp), when.getTime());
});

test('a tracker or pipeline sweep paces browser visits by default; --file and a spot check keep the old default', () => {
  assert.equal(sweepThrottleBaseMs(['--tracker', '--discard-expired', '--apply']), 5000);
  assert.equal(sweepThrottleBaseMs(['--pipeline', '--discard-expired', '--apply']), 5000);
  assert.equal(sweepThrottleBaseMs(['--pipeline', '--throttle=1000']), 1000);
  assert.equal(sweepThrottleBaseMs(['--file', 'urls.txt']), 0);
  assert.equal(sweepThrottleBaseMs(['--file', 'urls.txt', '--throttle']), 5000);
  assert.equal(sweepThrottleBaseMs(['--tracker', '--throttle=1000']), 1000);
  assert.equal(sweepThrottleBaseMs(['https://a.example.com/j/1']), 0);
});
