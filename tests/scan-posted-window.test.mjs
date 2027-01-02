// scan.mjs must refuse a posted-date window whose lower bound is after
// --posted-before.
//
// Each bound is validated as a real date on its own, but a lower bound
// (--posted-after, or the date --since resolves to) past --posted-before leaves
// a window no dated posting can fall in. Before the check the scan ran anyway
// and dropped every dated posting under an ordinary "Filtered by posted date"
// count, the silent "no jobs matched" result the date checks exist to prevent.
//
// parseArgs() makes the check. One run of the command, against an empty data
// root, shows it happens before any config is read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT } from './helpers.mjs';
import { parseArgs } from '../scan.mjs';

const parse = (...args) => parseArgs(['node', 'scan.mjs', ...args]);
const SWAPPED = 'Error: --posted-after 2026-08-01 is later than --posted-before 2026-07-01, so no dated posting can match';

test('--posted-after later than --posted-before is refused, naming both dates', () => {
  assert.deepEqual(parse('--posted-after', '2026-08-01', '--posted-before', '2026-07-01'), { error: SWAPPED });
});

test('the =value form is refused the same way', () => {
  assert.deepEqual(parse('--posted-after=2026-08-01', '--posted-before=2026-07-01'), { error: SWAPPED });
});

test('a --since window past --posted-before is refused, with the date it resolved to', () => {
  // --since counts back from today, so any long-past --posted-before is behind it.
  assert.match(
    parse('--since', '7', '--posted-before', '2000-01-01').error,
    /--since 7 \(from \d{4}-\d{2}-\d{2}\) is later than --posted-before 2000-01-01/,
  );
});

test('a one-day window (both bounds the same date) is not refused', () => {
  // Both bounds are inclusive, so this window holds a day of postings.
  const { error, effectiveAfter, postedBefore } = parse('--posted-after', '2026-07-01', '--posted-before', '2026-07-01');
  assert.deepEqual({ error, effectiveAfter, postedBefore }, { error: undefined, effectiveAfter: '2026-07-01', postedBefore: '2026-07-01' });
});

test('the command exits 1 on a refused window, before it reads portals.yml', () => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'co-scan-window-'));
  // scan.mjs reads CAREER_OPS_PORTALS before the data root, so a value set in
  // the caller's shell would send the run to a real portals.yml.
  const env = { ...process.env, CAREER_OPS_ROOT: dataRoot };
  delete env.CAREER_OPS_PORTALS;
  try {
    const r = spawnSync(process.execPath, [join(ROOT, 'scan.mjs'), '--posted-after', '2026-08-01', '--posted-before', '2026-07-01'], {
      encoding: 'utf-8', timeout: 30000, cwd: ROOT, env,
    });
    assert.equal(r.status, 1, r.stderr);
    assert.ok(r.stderr.includes(SWAPPED), r.stderr);
    assert.doesNotMatch(r.stderr, /portals\.yml not found/);
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
  }
});
