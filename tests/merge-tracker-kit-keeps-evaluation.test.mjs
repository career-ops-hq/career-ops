// The web app's application-kit save writes a tracker addition with a
// placeholder report and at most a match estimate. It records that the user
// applied; it is not an evaluation, so merging it into a row that has one adds
// its note and changes nothing else, whoever runs the merge.
import { pass, fail, isolatedBatchStatePath } from './helpers.mjs';
import assert from 'node:assert';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const MERGE = join(HERE, '..', 'merge-tracker.mjs');
const ok = (name, fn) => { try { fn(); pass(name); } catch (e) { fail(`${name} — ${e.message}`); } };

const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |';
const SEP = '|---|---|---|---|---|---|---|---|---|';
const ROLE = 'Customer Success Manager';
const KIT_NOTE = 'Applied via Workspace; Application kit: kit-1';

/** Merges one addition into a tracker holding one row with a similar title. */
function merge({ rowScore, rowReport, score, notes = KIT_NOTE }) {
  const base = mkdtempSync(join(tmpdir(), 'merge-kit-'));
  const addDir = join(base, 'additions');
  const tracker = join(base, 'data', 'applications.md');
  mkdirSync(join(base, 'data'), { recursive: true });
  mkdirSync(join(base, 'reports'), { recursive: true });
  mkdirSync(addDir, { recursive: true });
  const row = `| 7 | 2026-12-01 | Fixture Co | ${ROLE} (Remote) | ${rowScore} | Interview | ✅ | ${rowReport} | Mine |`;
  writeFileSync(tracker, ['# Applications Tracker', '', HEADER, SEP, row, ''].join('\n'));
  writeFileSync(
    join(addDir, '8-fixture-co.tsv'),
    `num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\n8\t2026-12-14\tFixture Co\t${ROLE}\tEvaluated\t${score}\t❌\t[8](reports/008-fixture-co-2026-12-14.md)\t${notes}\n`,
  );
  const env = {
    ...process.env,
    CAREER_OPS_ROOT: base,
    CAREER_OPS_TRACKER: tracker,
    CAREER_OPS_ADDITIONS: addDir,
    CAREER_OPS_BATCH_STATE: isolatedBatchStatePath(addDir),
  };
  delete env.CAREER_OPS_DATA_DIR;
  delete env.CAREER_OPS_CODE_ROOT;
  delete env.CAREER_OPS_MERGE_CSV_IMPORT;
  try {
    const run = spawnSync(process.execPath, [MERGE], { encoding: 'utf-8', env, timeout: 60000 });
    assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
    const rows = readFileSync(tracker, 'utf-8').split('\n').filter((l) => /^\|\s*\d+\s*\|/.test(l));
    assert.equal(rows.length, 1, rows.join('\n'));
    return { before: row, after: rows[0], archived: existsSync(join(addDir, 'merged', '8-fixture-co.tsv')) };
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

console.log('\nmerge-tracker — an application kit does not replace an evaluation');

const REPORT = '[5](reports/005-fixture-co-2026-12-01.md)';
const evaluated = [
  ['a score and a report', '4.6/5', REPORT],
  ['a score only', '4.6/5', '—'],
  ['a report only', 'N/A', REPORT],
  ['a report link without a number', 'N/A', '[Deep dive](reports/005-fixture-co-2026-12-01.md)'],
  ['a report path that is not a link', '—', 'reports/fixture-deep.md'],
  ['a wiki link as report', 'N/A', '[[reports/fixture-deep]]'],
  ['a web address as report', 'N/A', 'https://docs.example.com/fixture'],
];
for (const [label, rowScore, rowReport] of evaluated) {
  for (const score of ['3.5/5', '—']) {
    ok(`a row with ${label} keeps them, and gains the note of a kit scored ${score}`, () => {
      const { before, after, archived } = merge({ rowScore, rowReport, score });
      assert.equal(after, before.replace('| Mine |', `| Mine. ${KIT_NOTE} |`));
      assert.ok(archived);
    });
  }
}

for (const [rowScore, rowReport] of [['N/A', '—'], ['', '—'], ['DUP', '—'], ['TBD', '—'], ['—', '❌'], ['N/A', 'TBD'], ['N/A', '**N/A**']]) {
  ok(`a row scored "${rowScore}" with report "${rowReport}" has no evaluation, and the kit fills it`, () => {
    const { after } = merge({ rowScore, rowReport, score: '3.5/5' });
    assert.match(after, /\| 3\.5\/5 \|.*008-fixture-co-2026-12-14\.md/);
  });
}

ok('a kit with no score still adds its note to a row scored DUP', () => {
  const { before, after } = merge({ rowScore: 'DUP', rowReport: '—', score: '—' });
  assert.equal(after, before.replace('| Mine |', `| Mine. ${KIT_NOTE} |`));
});

ok('an evaluation that mentions a kit still updates the row', () => {
  const { after } = merge({ rowScore: '4.6/5', rowReport: REPORT, score: '3.5/5', notes: 'Re-read the Application kit: kit-1 notes' });
  assert.match(after, /\| 3\.5\/5 \|.*008-fixture-co-2026-12-14\.md/);
});
