// tests/openrouter-parsed-company.test.mjs — openrouter-runner names the report
// and the tracker row from the reply's SCORE_SUMMARY.
//
// The runner used to guess the company from the posting text with an
// unbounded `at|@|company` regex, so a posting that opens "What You Will Do"
// was saved as company "You" (the `at` in "What"), and it wrote the role as
// "(see report)". Every other engine reads both from the SCORE_SUMMARY block
// its prompt asks for; the runner now asks for the same block
// (lib/eval-context.mjs) and reads it with parseScoreSummary().
//
// fetch() is scripted, so no network is used.
//
// Run: node --test tests/openrouter-parsed-company.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { TSV_ADDITION_HEADER } from '../tracker-parse.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const MODEL = 'google/model-a:free';

const JD = [
  'What You Will Do',
  '- Run the deployment platform that every product team ships through.',
  '- Own on-call for the build fleet and cut its p95 queue time.',
  'What You Bring',
  '- Eight years running production infrastructure at scale.',
].join('\n');

const BLOCKS = ['A', 'B', 'C', 'D', 'E', 'F', 'G']
  .map((b) => `## ${b}) Block ${b}\n\nNotes for block ${b}, long enough to read as a real section of the report.`)
  .join('\n\n');
const SUMMARY = [
  '---SCORE_SUMMARY---',
  '**COMPANY:** Northwind Labs',
  '**ROLE:** Staff Platform Engineer',
  '**SCORE:** 4.1/5',
  'ARCHETYPE: Platform',
  'LEGITIMACY: High Confidence',
  '---END_SUMMARY---',
].join('\n');
const REPLY = `**Score:** 4.1/5\n**Legitimacy:** High Confidence\n\n${BLOCKS}\n\n${SUMMARY}\n`;

const CTX = {
  cv: '# Test Candidate', profile: '', shared: '', evaluation: '', profileMode: '',
  custom: '', languageInstruction: 'Write all human-facing output in en.',
};

/** A fetch that lists one model and answers every chat request with `content`. */
const replyFetch = (content) => async (url) => {
  if (String(url).endsWith('/models')) {
    return { ok: true, status: 200, json: async () => ({ data: [{ id: MODEL, pricing: { prompt: '0', completion: '0' } }] }) };
  }
  return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content }, finish_reason: 'stop' }], usage: {} }) };
};

// Every CAREER_OPS_* variable is cleared for the run: an inherited
// CAREER_OPS_TRACKER outranks the temporary root.
const isRunnerEnv = (n) => n.startsWith('CAREER_OPS_') || n === 'OPENROUTER_API_KEY';

async function withRunner(label, content, body) {
  const dataRoot = mkdtempSync(join(tmpdir(), 'career-ops-or-company-'));
  const inherited = Object.fromEntries(Object.keys(process.env).filter(isRunnerEnv).map((n) => [n, process.env[n]]));
  const realFetch = globalThis.fetch;
  try {
    for (const n of Object.keys(inherited)) delete process.env[n];
    process.env.CAREER_OPS_ROOT = dataRoot;
    process.env.CAREER_OPS_BATCH_STATE = join(dataRoot, 'batch-state.tsv');
    process.env.OPENROUTER_API_KEY = 'test-key';
    const runner = await import(`${pathToFileURL(join(ROOT, 'openrouter-runner.mjs')).href}?parsed-company=${label}`);
    process.env.CAREER_OPS_MODEL = MODEL;
    globalThis.fetch = replyFetch(content);
    await body(runner, dataRoot);
  } finally {
    globalThis.fetch = realFetch;
    for (const n of Object.keys(process.env).filter(isRunnerEnv)) delete process.env[n];
    Object.assign(process.env, inherited);
    rmSync(dataRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

const listing = (dataRoot, dir) => (existsSync(join(dataRoot, dir)) ? readdirSync(join(dataRoot, dir)) : []);

test('a "What You Will Do" posting is saved under the company and role from SCORE_SUMMARY', async () => {
  await withRunner('what-you-will-do', REPLY, async (runner, dataRoot) => {
    const res = await runner.cmdEvaluate(JD, CTX);
    assert.equal(res?.success, true);

    const [report] = listing(dataRoot, 'reports');
    assert.match(report, /^001-northwind-labs-\d{4}-\d{2}-\d{2}\.md$/);

    const additions = listing(dataRoot, join('batch', 'tracker-additions'));
    assert.deepEqual(additions, ['or-001-northwind-labs.tsv']);
    const [header, row, ...rest] = readFileSync(join(dataRoot, 'batch', 'tracker-additions', additions[0]), 'utf-8').split('\n');
    assert.equal(header, TSV_ADDITION_HEADER);
    assert.deepEqual(rest, ['']);
    const cells = Object.fromEntries(header.split('\t').map((label, i) => [label, row.split('\t')[i]]));
    assert.equal(cells.company, 'Northwind Labs');
    assert.equal(cells.role, 'Staff Platform Engineer');
    assert.equal(cells.status, 'Evaluated');
    assert.equal(cells.score, '4.1/5');
    assert.equal(cells.report, `[001](reports/${report})`);
  });
});

test('the score cell comes from SCORE_SUMMARY, not the first digit after "score"', async () => {
  // No Score label before the block, and a digit in the company name.
  const reply = `${BLOCKS}\n\n${SUMMARY.replace('Northwind Labs', '3M')}\n`;
  await withRunner('score-from-summary', reply, async (runner, dataRoot) => {
    const res = await runner.cmdEvaluate(JD, CTX);
    assert.equal(res?.success, true);
    assert.equal(res.score, '4.1/5');
    const [file] = listing(dataRoot, join('batch', 'tracker-additions'));
    const [header, row] = readFileSync(join(dataRoot, 'batch', 'tracker-additions', file), 'utf-8').split('\n');
    const cells = Object.fromEntries(header.split('\t').map((label, i) => [label, row.split('\t')[i]]));
    assert.equal(cells.company, '3M');
    assert.equal(cells.score, '4.1/5');
  });
});

for (const [label, reply] of [
  ['no SCORE_SUMMARY block', REPLY.replace(SUMMARY, '')],
  ['company "Unknown"', REPLY.replace('Northwind Labs', 'Unknown')],
]) {
  test(`a reply with ${label} saves nothing`, async () => {
    await withRunner(label.replace(/\W+/g, '-'), reply, async (runner, dataRoot) => {
      const res = await runner.cmdEvaluate(JD, CTX);
      assert.deepEqual(res, { success: false, reason: 'missing_score_summary' });
      assert.deepEqual(listing(dataRoot, 'reports'), []);
      assert.deepEqual(listing(dataRoot, join('batch', 'tracker-additions')), []);
    });
  });
}
