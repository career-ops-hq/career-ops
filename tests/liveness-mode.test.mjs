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
  assert.ok(MODE.includes("grep -nE '^[^[:alnum:]]*##?[[:space:]]|\\[ \\]' \"{INBOX}\""), 'inbox search must find both heading levels, with the path quoted');
  assert.match(MODE, /non-breaking spaces\) and a byte-order mark/, 'headings and rows are recognized past any leading whitespace or BOM');
  assert.match(MODE, /starts with `#` or `##` and a space or tab is a section heading/, 'a heading may use a tab after #, as lib/pipeline-sections.mjs reads it');
  assert.match(MODE, /between the first `##` Pending heading .* and the next `#` or `##` heading/, 'only rows in the first Pending section are entries');
  assert.match(MODE, /a `# Pending` heading does not start the section/, 'only ## opens Pending, as sectionKind() reads it');
  assert.match(MODE, /posting URL is its first `\|`-separated field/);
  assert.match(MODE, /Skip every `local:` entry, even one that holds a link/);
});

test('liveness mode dry-runs the tracker sweep before applying it', () => {
  assert.match(MODE, /node check-liveness\.mjs --tracker --status=Evaluated,Applied,Responded,Assessment,Interview,Offer --discard-expired --skip-linkedin --no-record\n/);
  assert.match(MODE, /node set-status\.mjs --row <num> Discarded --note "posting closed YYYY-MM-DD" --expect-status Evaluated --expect-row <hash> --expect-posting-url '<url>'/);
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

test('liveness mode closes inbox entries under the pipeline lock and never hand-edits the tracker', () => {
  assert.match(MODE, /node inbox-skip\.mjs --url '<url>' --pending-only --expect-open <n> --pipeline "\{INBOX\}"/, 'the inbox write goes through the locked writer');
  assert.match(MODE, /under the pipeline lock `scan\.mjs` takes/);
  assert.match(MODE, /node check-liveness\.mjs --file <tmpfile> --throttle`, this time without `--no-record`/, 'an applied closure records skipped_expired, as the pipeline sweep does');
  assert.match(MODE, /write the approved URLs of plan item 1 \(all of them, unless the user approved only some\) to a temp file/, 'an entry the user did not approve gets no skipped_expired record');
  assert.match(MODE, /Hand-edit `applications\.md`, or discard a row that was not in the plan/);
  assert.match(MODE, /Nothing is deleted/);
  assert.doesNotMatch(MODE, /Edit tool|move its line to "Processed"/);
});

test('the inbox writer and the history record the mode relies on still exist', () => {
  const skip = read('inbox-skip.mjs');
  for (const flag of ['--url', '--pending-only', '--expect-open', '--pipeline']) assert.ok(skip.includes(`'${flag}'`), `inbox-skip.mjs no longer knows ${flag}`);
  assert.ok(CHECKER.includes('skipped_expired'), 'check-liveness.mjs no longer records skipped_expired');
});

test('a report-backed row is checked under the lock, and an unattended approval names its items', () => {
  assert.match(MODE, /`--expect-posting-url` makes `set-status\.mjs` read the report's `\*\*URL:\*\*` again under the same lock/);
  assert.match(MODE, /the approval covers only those items/);
  assert.match(MODE, /^needs_confirmation: liveness inbox \{url\} \{url\} in \{INBOX\}; rows #\{num\} \{url\}, #\{num\} \{url\} read as closed/m);
});

test('liveness mode holds a suspect mass expiry and names its unattended default', () => {
  assert.match(MODE, /more than half of the checked postings read `expired`/);
  // One expired posting is always most of the expired ones, so without a sample
  // the check would hold every plan, `--apply` included.
  assert.match(MODE, /make it only when at least five postings read `expired`/);
  assert.match(MODE, /## Unattended runs/);
  assert.match(MODE, /^needs_confirmation: liveness /m);
});

test('the set-status flags the mode relies on still exist', () => {
  const setStatus = read('set-status.mjs');
  for (const flag of ['--row', '--note', '--expect-status', '--expect-row', '--expect-posting-url']) {
    assert.ok(setStatus.includes(`'${flag}'`), `set-status.mjs no longer knows ${flag}`);
  }
});

test('liveness mode is registered in the update manifest', () => {
  assert.match(read('lib', 'update-manifest.mjs'), /'modes\/liveness\.md',/);
});

test('liveness mode unescapes inbox URLs, keeps the manual check read-only and survives a missing inbox', () => {
  assert.match(MODE, /unescapeMarkdownField/);
  assert.match(MODE, /node check-liveness\.mjs '<url>' --no-record/);
  assert.match(MODE, /the inbox is missing, skip Step 1 and the inbox writes, and go on to Step 2/);
});

test('a failed history write closes no inbox entry, and a row number is approved only with its URL', () => {
  assert.match(MODE, /starting with `Fatal:`, or no `Results:` line, close no inbox entry/);
  assert.ok(CHECKER.includes("console.error('Fatal:'"), 'check-liveness.mjs no longer prints Fatal:');
  assert.match(MODE, /A row number is approved only together with its URL/);
});
