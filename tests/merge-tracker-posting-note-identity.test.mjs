// A tracker with no URL column keeps a report-less SKIP row's posting URL as
// the leading clause of its Notes. Quoted evidence copied from the posting
// (the dealbreaker rule and JD sentence) is never the row's posting identity,
// and a semicolon-bearing URL keeps its own key. The same applies to a pasted
// JD's `JD: local:jds/…` reference.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mergeTracker } from '../merge-tracker.mjs';
import { writeEvaluationArtifacts } from '../persist-evaluation-report.mjs';

const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |';
const SEP = '|---|---|---|---|---|---|---|---|---|';
const REAL = 'https://jobs.example.test/10740';
const OTHER = 'https://jobs.example.test/other';
const SEMI = 'https://jobs.example.test/vacancy;id=10740';
const SHORT = 'https://jobs.example.test/vacancy';
const JD_REAL = 'local:jds/real.md';
const JD_OTHER = 'local:jds/other.md';
const REPORT = (score, url) => `# Evaluation: ExampleCo\n\n**Score:** ${score}/5 | **URL:** ${url} | **PDF:** not generated\n\n## A. Summary\nA fictional evaluation.\n`;

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'posting-note-identity-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'));
  mkdirSync(join(root, 'reports'));
  mkdirSync(join(root, 'batch', 'tracker-additions'), { recursive: true });
  writeFileSync(join(root, 'batch', 'batch-state.tsv'), '');
  const tracker = join(root, 'data', 'applications.md');
  writeFileSync(tracker, `${HEADER}\n${SEP}\n`);
  const batchStateFile = join(root, 'batch', 'batch-state.tsv');
  const merge = () => mergeTracker({ appsFile: tracker, dataRoot: root, batchStateFile, logger: { log() {}, warn() {}, error() {} } });
  const rows = () => readFileSync(tracker, 'utf8').split('\n').filter((line) => /^\|\s*\d+\s*\|/.test(line));
  const notesOf = (row) => row.split('|').map((cell) => cell.trim()).at(-2);
  return { root, tracker, merge, rows, notesOf };
}

const skipTsv = (url, jdLine) => [
  'num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\turl',
  ['101', '2026-10-01', 'ExampleCo', 'Product Designer', 'SKIP', 'N/A', '❌', '-', `Dealbreaker: "No fully on-site roles" vs "${jdLine}"`, url].join('\t'),
  '',
].join('\n');

const evaluation = (root, { num, url, score, company }) => {
  assert.deepEqual(writeEvaluationArtifacts(root, {
    markdown: REPORT(score, url), num, today: '2026-10-02', company, role: 'Product Designer',
    score: `${score}/5`, url, notes: 'fresh evaluation', reportFile: `${num}-${company.toLowerCase()}-2026-10-02.md`,
  }), { ok: true });
};

const skipJdTsv = (jdRef, jdLine, { leading = true } = {}) => {
  const dealbreaker = `Dealbreaker: "No fully on-site roles" vs "${jdLine}"`;
  const notes = jdRef ? (leading ? `JD: ${jdRef}; ${dealbreaker}` : `${dealbreaker}; JD: ${jdRef}`) : dealbreaker;
  return [
    'num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes',
    ['101', '2026-10-01', 'ExampleCo', 'Product Designer', 'SKIP', 'N/A', '❌', '-', notes].join('\t'),
    '',
  ].join('\n');
};

const jdEvaluation = (root, { num, ref, score, company }) => {
  assert.deepEqual(writeEvaluationArtifacts(root, {
    markdown: REPORT(score, ''), num, today: '2026-10-02', company, role: 'Product Designer',
    score: `${score}/5`, url: '', notes: `; JD: ${ref}`, reportFile: `${num}-${company.toLowerCase()}-2026-10-02.md`,
  }), { ok: true });
};

test('quoted JD text is not the posting identity of a SKIP row', async (t) => {
  const ws = workspace(t);
  writeFileSync(join(ws.root, 'batch', 'tracker-additions', '101-exampleco.tsv'),
    skipTsv(REAL, `On site. Posting: ${OTHER} has details.`));
  assert.equal(await ws.merge(), 0);
  let rows = ws.rows();
  assert.equal(rows.length, 1);
  assert.ok(ws.notesOf(rows[0]).startsWith(`Posting: ${REAL}; Dealbreaker:`), rows[0]);

  // An evaluation of the URL quoted inside the JD sentence is another posting:
  // it adds its own row and never selects or overwrites the SKIP row, even
  // under a different company name.
  evaluation(ws.root, { num: '102', url: OTHER, score: '4.0', company: 'OtherCo' });
  assert.equal(await ws.merge(), 0);
  rows = ws.rows();
  assert.equal(rows.length, 2, rows.join('\n'));
  const skipped = rows.find((row) => row.includes('Dealbreaker:'));
  assert.ok(skipped.includes(`Posting: ${REAL};`), skipped);
  assert.match(skipped, /\| N\/A \| SKIP \|/, 'the SKIP row keeps its stop');
  assert.ok(!skipped.includes('4.0/5'), 'the quoted URL did not overwrite the SKIP row');

  // Evaluating the posting the stop actually named updates its SKIP row.
  evaluation(ws.root, { num: '103', url: REAL, score: '4.2', company: 'ExampleCo' });
  assert.equal(await ws.merge(), 0);
  rows = ws.rows();
  assert.equal(rows.length, 2, rows.join('\n'));
  const updated = rows.find((row) => row.includes('Dealbreaker:'));
  assert.ok(updated.includes(`Posting: ${REAL};`), updated);
  assert.match(updated, /\| 4\.2\/5 \| SKIP \|/);
});

test('a semicolon-bearing posting URL keeps its own row apart from its prefix', async (t) => {
  const ws = workspace(t);
  writeFileSync(join(ws.root, 'batch', 'tracker-additions', '101-exampleco.tsv'),
    skipTsv(SEMI, 'On site five days a week.'));
  assert.equal(await ws.merge(), 0);
  let rows = ws.rows();
  assert.equal(rows.length, 1);
  assert.ok(ws.notesOf(rows[0]).startsWith(`Posting: ${SEMI}; `), rows[0]);

  evaluation(ws.root, { num: '102', url: SHORT, score: '4.0', company: 'ExampleCo' });
  assert.equal(await ws.merge(), 0);
  rows = ws.rows();
  assert.equal(rows.length, 2, 'the shorter URL is a different posting');

  evaluation(ws.root, { num: '103', url: SEMI, score: '4.2', company: 'ExampleCo' });
  assert.equal(await ws.merge(), 0);
  rows = ws.rows();
  assert.equal(rows.length, 2, 'the semicolon URL updates its own SKIP row');
  const updated = rows.find((row) => row.includes('Dealbreaker:'));
  assert.ok(updated.includes(`Posting: ${SEMI}; `), updated);
  assert.match(updated, /\| 4\.2\/5 \| SKIP \|/);
});

test('a quoted JD reference in the JD sentence is not the posting identity of a SKIP row', async (t) => {
  const ws = workspace(t);
  writeFileSync(join(ws.root, 'batch', 'tracker-additions', '101-exampleco.tsv'),
    skipJdTsv(JD_REAL, `On site. JD: ${JD_OTHER} has details.`));
  assert.equal(await ws.merge(), 0);
  let rows = ws.rows();
  assert.equal(rows.length, 1);
  assert.ok(ws.notesOf(rows[0]).startsWith(`JD: ${JD_REAL}; Dealbreaker:`), rows[0]);

  // An evaluation of the reference quoted inside the JD sentence is another
  // posting: it adds its own row and never selects or overwrites the SKIP row,
  // even under a different company name.
  jdEvaluation(ws.root, { num: '102', ref: JD_OTHER, score: '4.0', company: 'OtherCo' });
  assert.equal(await ws.merge(), 0);
  rows = ws.rows();
  assert.equal(rows.length, 2, rows.join('\n'));
  const skipped = rows.find((row) => row.includes('Dealbreaker:'));
  assert.ok(skipped.includes(`JD: ${JD_REAL};`), skipped);
  assert.match(skipped, /\| N\/A \| SKIP \|/, 'the SKIP row keeps its stop');
  assert.ok(!skipped.includes('4.0/5'), 'the quoted reference did not overwrite the SKIP row');

  // Evaluating the pasted JD the stop actually named updates its SKIP row.
  jdEvaluation(ws.root, { num: '103', ref: JD_REAL, score: '4.2', company: 'ExampleCo' });
  assert.equal(await ws.merge(), 0);
  rows = ws.rows();
  assert.equal(rows.length, 2, rows.join('\n'));
  const updated = rows.find((row) => row.includes('Dealbreaker:'));
  assert.ok(updated.includes(`JD: ${JD_REAL};`), updated);
  assert.match(updated, /\| 4\.2\/5 \| SKIP \|/);
});

test('a legacy trailing JD clause is read outside quoted evidence', async (t) => {
  const ws = workspace(t);
  writeFileSync(join(ws.root, 'batch', 'tracker-additions', '101-exampleco.tsv'),
    skipJdTsv(JD_REAL, `On site. JD: ${JD_OTHER} has details.`, { leading: false }));
  assert.equal(await ws.merge(), 0);
  assert.equal(ws.rows().length, 1);

  jdEvaluation(ws.root, { num: '102', ref: JD_OTHER, score: '4.0', company: 'OtherCo' });
  assert.equal(await ws.merge(), 0);
  const rows = ws.rows();
  assert.equal(rows.length, 2, rows.join('\n'));
  const skipped = rows.find((row) => row.includes('Dealbreaker:'));
  assert.match(skipped, /\| N\/A \| SKIP \|/);
  assert.ok(!skipped.includes('4.0/5'), 'the quoted trailing reference did not claim the SKIP row');
});

test('an unbalanced literal quote in a legacy note does not hide its JD reference', async (t) => {
  const ws = workspace(t);
  writeFileSync(ws.tracker, `${HEADER}\n${SEP}\n`
    + `| 101 | 2026-10-01 | ExampleCo | Product Designer | N/A/5 | SKIP | ❌ | - | Requires 5" displays; JD: ${JD_REAL} |\n`);
  // The inch mark is literal text, not an opening quote: the trailing JD
  // reference still identifies the row, so this evaluation updates it.
  jdEvaluation(ws.root, { num: '102', ref: JD_REAL, score: '4.2', company: 'OtherCo' });
  assert.equal(await ws.merge(), 0);
  const rows = ws.rows();
  assert.equal(rows.length, 1, rows.join('\n'));
  assert.match(rows[0], /\| 4\.2\/5 \| SKIP \|/);
  assert.ok(rows[0].includes(`JD: ${JD_REAL}`), rows[0]);
});


test("a mixed-case URL scheme in the Posting clause still identifies the row", async (t) => {
  const ws = workspace(t);
  const upper = "HTTPS://jobs.example.test/10740";
  writeFileSync(join(ws.root, "batch", "tracker-additions", "101-exampleco.tsv"),
    skipTsv(upper, "On site five days a week."));
  assert.equal(await ws.merge(), 0);
  let rows = ws.rows();
  assert.equal(rows.length, 1);
  assert.ok(ws.notesOf(rows[0]).startsWith("Posting: " + upper + "; "), rows[0]);

  // Evaluating the same posting updates the SKIP row instead of adding a duplicate.
  evaluation(ws.root, { num: "102", url: upper, score: "4.2", company: "ExampleCo" });
  assert.equal(await ws.merge(), 0);
  rows = ws.rows();
  assert.equal(rows.length, 1, rows[0]);
  assert.ok(rows[0].includes("| 4.2/5 | SKIP |"), rows[0]);
  assert.ok(rows[0].includes("Posting: " + upper + ";"), rows[0]);
});
