// tests/closing-soon-extension-lead-in.test.mjs — the announced date of an
// extended deadline takes the same lead-in as a stated one.
//
// A stated date may follow "on", "is", ":" or a weekday ("closes Thu, Oct 22"),
// but the date after an extension cue was read with none of them. On main,
// "closes 2026-10-22 (extended to Thu, Nov 5)" and "closes 2026-10-22, new
// deadline is 2026-11-05" both reported 2026-10-22, so on 2026-10-25 the row
// was 3 days overdue while the posting was open until 2026-11-05.
//
// Run: node --test tests/closing-soon-extension-lead-in.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const { extractClosingDates } = await import(pathToFileURL(join(ROOT, 'closing-soon.mjs')).href);

const TODAY = new Date('2026-10-25T00:00:00Z');
const dates = (text) => extractClosingDates(text, TODAY).dates.map(d => d.date);

test('a weekday before the announced date does not hide it', () => {
  assert.deepEqual(dates('closes 2026-10-22 (extended to Thu, Nov 5)'), ['2026-11-05']);
  assert.deepEqual(dates('closes 2026-10-22 (extended to Thursday Nov 5, 2026)'), ['2026-11-05']);
  assert.deepEqual(dates('closes 2026-10-22, pushed back to Fri. Nov 5'), ['2026-11-05']);
  assert.deepEqual(dates('closes 2026-10-22, now closes Fri Nov 5'), ['2026-11-05']);
});

test('"is" and a colon after the cue do not hide the announced date', () => {
  assert.deepEqual(dates('closes 2026-10-22, new deadline is 2026-11-05'), ['2026-11-05']);
  assert.deepEqual(dates('closes 2026-10-22 (extended until: 2026-11-05)'), ['2026-11-05']);
  assert.deepEqual(dates('closes 2026-10-22 - new deadline: Thu Nov 5'), ['2026-11-05']);
});

test('an announcement alone with a weekday is a deadline, not an unparsed claim', () => {
  const r = extractClosingDates('deadline extended to Friday, November 5', TODAY);
  assert.deepEqual(r.dates.map(d => d.date), ['2026-11-05']);
  assert.deepEqual(r.unparsed, []);
});

test('the guards still keep the stated date', () => {
  assert.deepEqual(dates('closes 2026-10-22 (no extension to Thu, Nov 5)'), ['2026-10-22']);
  assert.deepEqual(dates('closes 2026-10-22. Interview postponed to Thu, Nov 5'), ['2026-10-22']);
  assert.deepEqual(dates('closes 2026-10-22 (extension requested to Thu, Nov 5)'), ['2026-10-22']);
});

test('the CLI reports an extended row as closing soon, not overdue', () => {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-closing-lead-in-'));
  try {
    mkdirSync(join(dir, 'data'));
    const tracker = join(dir, 'data', 'applications.md');
    writeFileSync(tracker, [
      '# Applications Tracker',
      '',
      '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
      '|---|---|---|---|---|---|---|---|---|',
      '| 1 | 2026-10-10 | Acme | Data Engineer | 4.2/5 | Evaluated | - | - | closes 2026-10-22 (extended to Thu, Nov 5) |',
      '| 2 | 2026-10-10 | Beta | ML Engineer | 4.1/5 | Evaluated | - | - | closes 2026-10-22, new deadline is 2026-11-05 |',
      '',
    ].join('\n'));
    const run = spawnSync(process.execPath, [
      join(ROOT, 'closing-soon.mjs'),
      '--tracker', tracker, '--jds', join(dir, 'jds'),
      '--today', '2026-10-25', '--within', '14',
    ], { cwd: dir, encoding: 'utf-8' });
    assert.equal(run.status, 0, describeSpawn(run));
    const out = JSON.parse(run.stdout);
    assert.deepEqual(out.overdue, []);
    assert.deepEqual(out.closingSoon.map(r => [r.num, r.closes]), [[1, '2026-11-05'], [2, '2026-11-05']]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
