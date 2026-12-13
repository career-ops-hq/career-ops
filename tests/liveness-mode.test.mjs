// tests/liveness-mode.test.mjs — contract checks for modes/liveness.md, so the
// on-demand sweep keeps its safety rules: only `expired` closes anything, only
// Evaluated rows change status, the plan is shown before any write, LinkedIn
// stays out of the bulk sweep, and the script flags it hands to
// check-liveness.mjs still exist.
//
// Run:  node --test tests/liveness-mode.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const read = (...p) => readFileSync(join(ROOT, ...p), 'utf-8').replace(/\r\n/g, '\n');
const MODE = read('modes', 'liveness.md');
const CHECKER = read('check-liveness.mjs');

test('liveness mode sweeps the inbox through check-liveness.mjs --file and skips LinkedIn', () => {
  assert.match(MODE, /node check-liveness\.mjs --file <tmpfile> --throttle --no-record/);
  assert.match(MODE, /Which inbox/);
  assert.match(MODE, /LinkedIn JD loading guard \(#4121\)/);
  assert.match(MODE, /not checked \(LinkedIn\)/);
  assert.match(MODE, /not checked \(no URL\)/);
  assert.match(MODE, /not checked \(local entry\)/);
  assert.ok(MODE.includes("grep -nE '##|\\[ \\]' \"{INBOX}\""), 'inbox search must be unanchored, with the path quoted');
  assert.match(MODE, /non-breaking spaces\) and a byte-order mark/, 'headings and rows are recognized past any leading whitespace or BOM');
  assert.match(MODE, /starts with `##` and a space or tab is a section heading/, 'a heading may use a tab after ##, as lib/pipeline-sections.mjs reads it');
  assert.match(MODE, /every field stays, in order, a `note:` or `posted:` field included/, 'an expired entry keeps all its fields when it moves to Processed');
  assert.match(MODE, /between the first Pending heading .* and the next `##` heading/, 'only rows in the first Pending section are entries');
  assert.match(MODE, /posting URL is its first `\|`-separated field/);
  assert.match(MODE, /Skip every `local:` entry, even one that holds a link/);
});

test('liveness mode dry-runs the tracker sweep before applying it', () => {
  assert.match(MODE, /node check-liveness\.mjs --tracker --status=Evaluated,Applied,Responded,Assessment,Interview,Offer --discard-expired --skip-linkedin --no-record\n/);
  assert.match(MODE, /node set-status\.mjs --row <num> Discarded --note "posting closed YYYY-MM-DD" --expect-status Evaluated --expect-row <hash>/);
  assert.match(MODE, /Do not re-run the tracker sweep with `--apply`/);
  assert.match(MODE, /Dry run first/);
});

test('the flags the mode relies on are still check-liveness.mjs flags', () => {
  for (const flag of ['--file', '--throttle', '--tracker', '--status', '--discard-expired', '--skip-linkedin', '--no-record']) {
    assert.ok(CHECKER.includes(`'${flag}'`), `check-liveness.mjs no longer knows ${flag}`);
  }
});

test('only an expired verdict closes anything, and only Evaluated rows change status', () => {
  assert.match(MODE, /Only `expired` closes anything/);
  assert.match(MODE, /Only `Evaluated` rows change status/);
  assert.match(MODE, /Closed after you applied \(report only\)/);
  assert.match(MODE, /insufficient_content/);
});

test('liveness mode moves inbox entries to Processed and never hand-edits the tracker', () => {
  assert.match(MODE, /- \[x\] ~~\{entry\}~~ — posting expired \(liveness sweep\)/);
  assert.match(MODE, /Hand-edit `applications\.md`, or discard a row that was not in the plan/);
  assert.match(MODE, /Nothing is deleted/);
});

test('liveness mode holds a suspect mass expiry and names its unattended default', () => {
  assert.match(MODE, /more than half of the checked postings read `expired`/);
  assert.match(MODE, /## Unattended runs/);
  assert.match(MODE, /^needs_confirmation: liveness /m);
});

test('the set-status flags the mode relies on still exist', () => {
  const setStatus = read('set-status.mjs');
  for (const flag of ['--row', '--note', '--expect-status', '--expect-row']) {
    assert.ok(setStatus.includes(`'${flag}'`), `set-status.mjs no longer knows ${flag}`);
  }
});

test('liveness mode is registered in the update manifest', () => {
  assert.match(read('lib', 'update-manifest.mjs'), /'modes\/liveness\.md',/);
});
