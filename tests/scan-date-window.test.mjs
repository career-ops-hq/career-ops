// tests/scan-date-window.test.mjs — the posting dates a scan accepts: the
// max_posting_age_days, --posted-after / --posted-before and --since filters, and
// the date at which a provider may stop paging. That last one must never be newer
// than the oldest posting the filters accept, or eligible postings go unread.

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  buildPostedDateFilter, buildPostingAgeFilter, parseSinceDays, resolveEarlyStopMs, resolveEffectiveAfter,
} from '../scan.mjs';
import { pageIsPastWindow } from '../providers/workday.mjs';
import { ROOT, ownRootEnv } from './helpers.mjs';

const DAY = 86_400_000;
const NOW = Date.parse('2026-08-01T00:00:00Z');
const utc = (iso) => Date.parse(iso);

test('max_posting_age_days drops only postings dated before the cutoff', () => {
  const accepts = buildPostingAgeFilter(45, NOW);
  assert.equal(accepts(NOW - 10 * DAY), true);
  assert.equal(accepts(NOW - 45 * DAY), true, 'the cutoff itself is kept');
  assert.equal(accepts(NOW - 45 * DAY - 1), false);
  for (const undated of [undefined, Number.NaN, '2026-01-01']) assert.equal(accepts(undated), true, String(undated));
});

test('a max_posting_age_days that is not a positive whole number filters nothing', () => {
  for (const days of [undefined, 0, -5, 3.5]) {
    assert.equal(buildPostingAgeFilter(days, NOW)(NOW - 9999 * DAY), true, String(days));
  }
});

test('the posted window includes both of its days, and undated postings pass', () => {
  const inside = buildPostedDateFilter('2026-07-17', '2026-07-20');
  assert.equal(inside(utc('2026-07-16T23:59:59.999Z')), false);
  assert.equal(inside(utc('2026-07-17T00:00:00Z')), true);
  assert.equal(inside(utc('2026-07-18T12:00:00Z')), true);
  assert.equal(inside(utc('2026-07-20T23:59:59Z')), true);
  assert.equal(inside(utc('2026-07-21T00:00:00Z')), false);
  assert.equal(inside(undefined), true);
  assert.equal(inside(Number.NaN), true);
});

test('either end of the posted window can be left open', () => {
  const [jul17, jul20] = [utc('2026-07-17T12:00:00Z'), utc('2026-07-20T12:00:00Z')];
  const accepts = (from, to) => [jul17, jul20].map(buildPostedDateFilter(from, to));
  assert.deepEqual(accepts(null, null), [true, true]);
  assert.deepEqual(accepts('2026-07-18', null), [false, true]);
  assert.deepEqual(accepts(null, '2026-07-18'), [true, false]);
});

test('--since becomes a date, and the newer of it and --posted-after applies', () => {
  for (const [postedAfter, sinceDays, expected] of [
    [null, null, null],
    ['2026-07-01', null, '2026-07-01'],
    [null, 7, '2026-07-25'],
    ['2026-07-01', 7, '2026-07-25'],
    ['2026-07-30', 7, '2026-07-30'],
    [null, 0, null],
    [null, Number.POSITIVE_INFINITY, null],
    // More days than a Date can hold must not throw.
    [null, 1e300, null],
    ['2026-07-01', 1e300, '2026-07-01'],
  ]) assert.equal(resolveEffectiveAfter(postedAfter, sinceDays, NOW), expected, `${postedAfter} / ${sinceDays}`);
});

test('parseSinceDays reads both spellings and refuses anything but a positive number of days', () => {
  assert.deepEqual(parseSinceDays(['--since', '7']), { days: 7, error: null });
  assert.deepEqual(parseSinceDays(['--since=7']), { days: 7, error: null });
  assert.deepEqual(parseSinceDays([]), { days: null, error: null }, 'each scanner picks its own default');

  const noValue = '--since expects a positive number of days, got (no value)';
  for (const [args, message] of [
    [['--since'], noValue],
    [['--since='], noValue],
    [['--since', '--posted-after', '2026-07-01'], noValue],
    [['--since', 'abc'], 'got "abc"'],
    [['--since', '0'], 'got "0"'],
    [['--since', '-3'], 'got "-3"'],
    [['--since', 'Infinity'], 'got "Infinity"'],
    [['--since', '1e400'], 'got "1e400"'],
    [['--since', '1e300'], 'is too large to express as a date'],
    [['--since=7', '--since'], '--since given 2 times; pass it once'],
  ]) {
    const { days, error } = parseSinceDays(args);
    assert.equal(days, null, args.join(' '));
    assert.ok(error?.includes(message), `${args.join(' ')}: ${error}`);
  }
});

const dataRoot = mkdtempSync(join(tmpdir(), 'co-scan-date-window-'));
after(() => rmSync(dataRoot, { recursive: true, force: true }));

// #2498: scan-ats-full.mjs read --since on its own and turned a bad value into 3.
// The second case holds both spellings, so a scanner that hands the parser only
// one of them reports a different error.
for (const script of ['scan.mjs', 'scan-ats-full.mjs']) {
  test(`${script} stops on a --since it cannot read`, () => {
    for (const [args, message] of [
      [['--since', '--dry-run'], '--since expects a positive number of days, got (no value)'],
      [['--dry-run', '--since=7', '--since'], '--since given 2 times; pass it once'],
    ]) {
      const run = spawnSync(process.execPath, [join(ROOT, script), ...args], {
        cwd: dataRoot, env: ownRootEnv({ CAREER_OPS_ROOT: dataRoot }), encoding: 'utf8', timeout: 30_000,
      });
      assert.equal(run.status, 1, run.stderr);
      assert.ok(run.stderr.includes(message), `${args.join(' ')}: ${run.stderr}`);
    }
  });
}

test('paging stops at the newest lower bound, and only when the command line sets one', () => {
  const jul25 = utc('2026-07-25T00:00:00Z');
  for (const [effectiveAfter, maxAgeDays, expected] of [
    [null, null, null],
    [null, 30, null],
    ['2026-07-25', null, jul25],
    ['2026-07-25', 5, NOW - 5 * DAY],
    ['2026-07-25', 60, jul25],
    ['2026-07-25', 0, jul25],
    ['2026-07-25', 'abc', jul25],
  ]) assert.equal(resolveEarlyStopMs(effectiveAfter, maxAgeDays, NOW), expected, `${effectiveAfter} / ${maxAgeDays}`);
});

test('a posting older than the paging stop would have been filtered out anyway', () => {
  for (const [postedAfter, sinceDays, maxAgeDays] of [
    [null, 7, null],
    ['2026-07-01', 7, null],
    ['2026-07-01', null, 30],
    ['2026-07-20', 3, 10],
    [null, 14, 5],
  ]) {
    const effectiveAfter = resolveEffectiveAfter(postedAfter, sinceDays, NOW);
    const justOlder = resolveEarlyStopMs(effectiveAfter, maxAgeDays, NOW) - 1000;
    const kept = buildPostedDateFilter(effectiveAfter, null)(justOlder)
      && buildPostingAgeFilter(maxAgeDays, NOW)(justOlder);
    assert.equal(kept, false, `${postedAfter} / ${sinceDays} / ${maxAgeDays}`);
  }
});

// modes/scan.md documents the last case. Change the two together.
test('Workday paging stops on stale dates, even next to undated postings', () => {
  const since = NOW - 7 * DAY;
  const stale = { postedAt: since - 30 * DAY };
  const fresh = { postedAt: NOW - DAY };
  const undated = { postedAt: undefined };
  assert.equal(pageIsPastWindow([stale], null), false, 'no window');
  assert.equal(pageIsPastWindow([undated, undated], since), false, 'no dates to judge by');
  assert.equal(pageIsPastWindow([fresh, undated], since), false);
  assert.equal(pageIsPastWindow([stale, undated], since), true, 'undated postings on later pages are not read');
});
