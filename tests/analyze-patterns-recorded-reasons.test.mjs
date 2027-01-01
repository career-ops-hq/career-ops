// A reason recorded in a tracker note counts once per canonical id, however it
// was spelled. Until #8871 the dashboard picker copied a report's YAML quotes
// into the note (`SKIP: "tech_stack_mismatch"`), so one reason was reported as
// two rows and the top-reason recommendation read half its real share.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pass, fail, ROOT, NODE, rmSync } from './helpers.mjs';

console.log('\nanalyze-patterns — recorded reasons count by canonical id');

function check(name, fn) {
  try { fn(); pass(name); }
  catch (error) { fail(`${name}: ${error.message}`); }
}

/** Run the real CLI over a tracker holding one skipped row per note. */
function analyze(notes) {
  const work = mkdtempSync(join(tmpdir(), 'cops-recorded-reasons-'));
  try {
    mkdirSync(join(work, 'data'));
    writeFileSync(join(work, 'data', 'applications.md'), [
      '# Applications Tracker', '',
      '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
      '|---|------|---------|------|-------|--------|-----|--------|-------|',
      ...notes.map((note, i) => `| ${i + 1} | 2026-01-01 | Fixture ${i + 1} | Engineer | 3.0/5 | SKIP | ❌ | — | ${note} |`),
      // One submitted application, so the run clears --min-threshold.
      `| ${notes.length + 1} | 2026-01-01 | Fixture sent | Engineer | 4.0/5 | Applied | ❌ | — | |`,
    ].join('\n') + '\n');
    return JSON.parse(execFileSync(NODE, [join(ROOT, 'analyze-patterns.mjs'), '--min-threshold', '1'], {
      encoding: 'utf8', timeout: 30000,
      env: { ...process.env, CAREER_OPS_ROOT: work, CAREER_OPS_DATA_DIR: work },
    }));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const counts = result => Object.fromEntries(result.discardReasonStats.map(row => [row.reason, row.frequency]));

check('a quoted reason counts with the same reason unquoted', () => {
  const result = analyze(['SKIP: tech_stack_mismatch', 'SKIP: "tech_stack_mismatch"', "SKIP: 'tech_stack_mismatch'"]);
  assert.deepEqual(result.discardReasonStats, [{ reason: 'tech_stack_mismatch', frequency: 3, percentage: 100 }]);
});

check('a canonical id matches by spelling and may carry a note, as a predicted reason does', () => {
  const result = analyze(['SKIP: Tech stack mismatch', 'SKIP: tech-stack-mismatch', 'SKIP: tech_stack_mismatch: needs Rust']);
  assert.deepEqual(counts(result), { tech_stack_mismatch: 3 });
});

check('one row that records a reason both ways counts once', () => {
  assert.deepEqual(counts(analyze(['SKIP: "geo_restriction"; SKIP: geo_restriction'])), { geo_restriction: 1 });
});

check('a quote left open by the comma that ends the reason is dropped too', () => {
  assert.deepEqual(counts(analyze(['SKIP: "too far, no remote"'])), { 'too far': 1 });
});

check('free text keeps its own wording, with quotes inside it untouched', () => {
  const result = analyze(['SKIP: "supply chain"', 'SKIP: supply chain', 'SKIP: the "ninja" title', 'SKIP: "ninja" title', 'SKIP: ""']);
  assert.deepEqual(counts(result), { 'supply chain': 2, 'the "ninja" title': 1, '"ninja" title': 1 });
});

check('an empty quoted reason records nothing, so the row has no recorded reason', () => {
  const result = analyze(['SKIP: ""', "SKIP: ''", 'SKIP: "']);
  assert.deepEqual(result.discardReasonStats, []);
  assert.equal(result.discardReasonCoverage.entriesWithRecordedReasons, 0);
});

check('the filter recommendation reads the combined count and names the bare id', () => {
  // 3 of 20 eligible rows is the threshold; neither spelling reaches it alone.
  const notes = Array.from({ length: 20 }, () => '');
  notes.splice(0, 3, 'SKIP: geo_restriction', 'SKIP: "geo_restriction"', 'SKIP: "geo_restriction"');
  const actions = analyze(notes).recommendations.map(row => row.action);
  assert.ok(actions.some(action => action.startsWith('Add "geo_restriction" filter')), JSON.stringify(actions));
});
