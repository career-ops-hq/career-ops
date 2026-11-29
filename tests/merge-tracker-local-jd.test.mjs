// merge-tracker and pasted job descriptions (#7854). A pasted JD's evaluation
// has no posting URL; web/src/lib/report-persist.mjs leaves its reference in
// Notes as `; JD: local:jds/{file}.md`. Two different references are two
// postings, so the guessed tiers (entry number, company + fuzzy role) must not
// fold one into the other. The same reference, or none on one side, merges as
// before.
//
// Drives the real merge-tracker.mjs CLI against a temp tracker, the way
// tests/merge-tracker-url-dedup.test.mjs does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isolatedBatchStatePath } from './helpers.mjs';

const MERGE = join(dirname(fileURLToPath(import.meta.url)), '..', 'merge-tracker.mjs');
const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |';
const SEP = '|---|---|---|---|---|---|---|---|---|---|';
const ROLE = 'Senior Platform Engineer';
const REF_A = 'local:jds/2026-11-20_fixture-labs_platform-engineer_0123456789abcdef.md';
const REF_B = 'local:jds/2026-11-21_fixture-labs_platform-engineer_fedcba9876543210.md';

function scratch(t, rows) {
  const base = mkdtempSync(join(tmpdir(), 'merge-local-jd-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  for (const dir of ['data', 'additions', 'reports']) mkdirSync(join(base, dir), { recursive: true });
  writeFileSync(join(base, 'reports', '1-fixture-labs-2026-11-20.md'), `# Fixture Labs\n\n**URL:** (pasted)\n`);
  const tracker = join(base, 'data', 'applications.md');
  writeFileSync(tracker, ['# Applications Tracker', '', HEADER, SEP, ...rows, ''].join('\n'));
  return { base, tracker, additions: join(base, 'additions') };
}

// `num` is the TSV entry number; `report` the report number, which is unique to
// one evaluation, so the provable report tiers never match two pastes.
function merge(env, { num, report = num, role = ROLE, notes }) {
  const reportFile = `${report}-fixture-labs-2026-11-21.md`;
  writeFileSync(join(env.base, 'reports', reportFile), `# Fixture Labs\n\n**URL:** (pasted)\n`);
  writeFileSync(join(env.additions, `${num}-fixture-labs.tsv`),
    [String(num), '2026-11-21', 'Fixture Labs', role, 'Evaluated', '4.2/5', '❌', `[${report}](reports/${reportFile})`, notes, ''].join('\t'));
  const childEnv = {
    ...process.env,
    CAREER_OPS_ROOT: env.base,
    CAREER_OPS_TRACKER: env.tracker,
    CAREER_OPS_ADDITIONS: env.additions,
    CAREER_OPS_BATCH_STATE: isolatedBatchStatePath(env.additions),
  };
  delete childEnv.CAREER_OPS_DATA_DIR;
  delete childEnv.CAREER_OPS_CODE_ROOT;
  execFileSync(process.execPath, [MERGE, '--allow-headerless'], { encoding: 'utf-8', env: childEnv });
  return readFileSync(env.tracker, 'utf-8').split('\n')
    .filter((l) => l.startsWith('|') && !/^\|[\s|:-]+\|\s*$/.test(l) && !/^\|\s*#\s*\|/.test(l));
}

const existing = (notes) => `| 1 | 2026-11-20 | Fixture Labs | ${ROLE} | 3.6/5 | Evaluated | ❌ | [1](reports/1-fixture-labs-2026-11-20.md) | ${notes} |  |`;

test('two different pasted postings for the same company and role stay two rows', (t) => {
  const env = scratch(t, [existing(`; JD: ${REF_A}`)]);
  const rows = merge(env, { num: 2, notes: `; JD: ${REF_B}` });
  assert.equal(rows.length, 2, rows.join('\n'));
  assert.ok(rows.some((r) => r.includes(REF_A) && r.includes('3.6/5')), 'the first posting keeps its score and report');
  assert.ok(rows.some((r) => r.includes(REF_B) && r.includes('4.2/5')));
});

test('a different pasted posting does not claim the row by entry number either', (t) => {
  const env = scratch(t, [existing(`; JD: ${REF_A}`)]);
  const rows = merge(env, { num: 1, report: 3, notes: `; JD: ${REF_B}` });
  assert.equal(rows.length, 2, rows.join('\n'));
});

test('the same pasted posting evaluated again still updates its row', (t) => {
  const env = scratch(t, [existing(`; JD: ${REF_A}`)]);
  const rows = merge(env, { num: 2, notes: `; JD: ${REF_A}` });
  assert.equal(rows.length, 1, rows.join('\n'));
  assert.match(rows[0], /4\.2\/5/);
});

test('the same pasted posting evaluated twice more still updates one row', (t) => {
  // After the first re-evaluation mergeNotes closes the clause with a period:
  // `JD: local:jds/….md. Re-eval …`. That period is not part of the name.
  const env = scratch(t, [existing(`; JD: ${REF_A}`)]);
  assert.equal(merge(env, { num: 2, notes: `; JD: ${REF_A}` }).length, 1);
  const rows = merge(env, { num: 3, notes: `; JD: ${REF_A}` });
  assert.equal(rows.length, 1, rows.join('\n'));
  assert.match(rows[0], new RegExp(`JD: ${REF_A.replace(/[.]/g, '\\.')}\\. Re-eval`), 'the note did read with a period after the name');
});

test('a period after the name does not make two different references equal', (t) => {
  const env = scratch(t, [existing(`; JD: ${REF_A}. Re-eval 2026-11-20 (3.1→3.6)`)]);
  const rows = merge(env, { num: 2, notes: `; JD: ${REF_B}` });
  assert.equal(rows.length, 2, rows.join('\n'));
});

test('a reference on one side only is unknown, not different: the rows merge as before', (t) => {
  const env = scratch(t, [existing('recruiter call')]);
  const rows = merge(env, { num: 2, notes: `; JD: ${REF_B}` });
  assert.equal(rows.length, 1, rows.join('\n'));
});
