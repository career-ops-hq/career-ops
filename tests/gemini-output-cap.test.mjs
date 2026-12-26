// The Gemini evaluators ask for enough output tokens for a whole report, and say so when a reply
// was cut off.
//
// Both sent a fixed maxOutputTokens of 8192. Gemini counts a thinking model's thoughts against
// that number, gemini-3.6-flash thinks by default, and a full A-G report is about 9K tokens
// (docs/RUNNING_ON_A_BUDGET.md). A reply that ran out was reported as "missing SCORE_SUMMARY
// block", with advice to lower the temperature, and no setting raised the cap: openai-eval,
// openai-tailor and openrouter-runner read CAREER_OPS_MAX_TOKENS, these two did not.
//
// No request leaves the machine: a preload answers the Gemini API and gives the batch a browser.
// Run: node --test tests/gemini-output-cap.test.mjs

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { listTree } from '../lib/walk-tree.mjs';
import { ROOT, NODE } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const sandboxes = [];
after(() => { for (const dir of sandboxes) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

const JD = 'Senior Data Analyst at Marrowfield Grocers. Own the pricing dashboards and the forecasting models behind them.';
const REPORT = `${['A) Role summary', 'B) CV match', 'C) Level', 'D) Comp', 'E) Personalization', 'F) Interview', 'G) Legitimacy']
  .map((heading) => `## ${heading}\nNotes.\n`).join('\n')}
---SCORE_SUMMARY---
COMPANY: Marrowfield Grocers
ROLE: Senior Data Analyst
SCORE: 4.3
ARCHETYPE: Data Analyst
LEGITIMACY: High Confidence
---END_SUMMARY---
`;

// Gemini as its API reference describes it: thoughts and answer share maxOutputTokens, and a
// reply that reaches it ends with finishReason MAX_TOKENS and the text written so far.
const PRELOAD = `
import { appendFileSync } from 'node:fs';
import { chromium } from 'playwright';
const spec = JSON.parse(process.env.FAKE_GEMINI);
globalThis.fetch = async (url, init) => {
  const cap = JSON.parse(init.body).generationConfig.maxOutputTokens;
  appendFileSync(process.env.FAKE_LOG, cap + '\\n');
  const room = Math.max(0, cap - spec.thinking);
  const cut = room < spec.answer;
  const text = cut ? spec.text.slice(0, Math.floor(spec.text.length * room / spec.answer)) : spec.text;
  return Response.json({
    candidates: [{ index: 0, ...(spec.noReason ? {} : { finishReason: spec.finishReason ?? (cut ? 'MAX_TOKENS' : 'STOP') }), content: { role: 'model', parts: text ? [{ text }] : [] } }],
    usageMetadata: { promptTokenCount: 10, thoughtsTokenCount: Math.min(cap, spec.thinking), candidatesTokenCount: Math.min(room, spec.answer), totalTokenCount: 10 + Math.min(cap, spec.thinking + spec.answer) },
  });
};
const page = {
  route: async () => {}, goto: async () => {}, url: () => 'https://jobs.example.com/marrowfield/42', waitForTimeout: async () => {},
  evaluate: async () => ${JSON.stringify(JD)}, close: async () => {},
};
chromium.launch = async () => ({ newPage: async () => page, close: async () => {} });
`;

/** Run one evaluator on one posting. Returns the caps it sent, the reports it saved and its output. */
function evaluate(script, reply, cap) {
  const dir = mkdtempSync(join(tmpdir(), 'co-gemini-cap-'));
  sandboxes.push(dir);
  for (const sub of ['config', 'modes', 'data']) mkdirSync(join(dir, sub));
  writeFileSync(join(dir, 'cv.md'), '# Test Candidate\n');
  writeFileSync(join(dir, 'config', 'profile.yml'), 'candidate:\n  full_name: Test Candidate\n');
  writeFileSync(join(dir, 'modes', '_profile.md'), '# Profile\n');
  writeFileSync(join(dir, 'jd.txt'), JD);
  const pending = '- [ ] https://jobs.example.com/marrowfield/42 | Marrowfield Grocers | Senior Data Analyst';
  writeFileSync(join(dir, 'data', 'pipeline.md'), `# Pipeline\n\n${pending}\n`);
  // playwright is resolved from the checkout, not from the sandbox the preload would sit in.
  const preload = join(dir, 'preload.mjs');
  writeFileSync(preload, PRELOAD.replace("from 'playwright'", `from ${JSON.stringify(import.meta.resolve('playwright'))}`));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(CAREER_OPS_|GEMINI_|GOOGLE_|DOTENV_|NODE_OPTIONS$)/i.test(key)));
  Object.assign(env, {
    CAREER_OPS_ROOT: dir, GEMINI_API_KEY: 'test-key-not-real', DOTENV_CONFIG_QUIET: 'true',
    FAKE_LOG: join(dir, 'caps.txt'), FAKE_GEMINI: JSON.stringify({ text: REPORT, thinking: 0, answer: 9000, ...reply }),
    ...(cap === undefined ? {} : { CAREER_OPS_MAX_TOKENS: cap }),
  });
  const args = script === 'gemini-eval.mjs' ? ['--file', join(dir, 'jd.txt')] : [];
  const run = spawnSync(NODE, ['--import', pathToFileURL(preload).href, join(ROOT, script), ...args], { cwd: dir, encoding: 'utf8', timeout: 90_000, env });
  const list = (sub) => (existsSync(join(dir, sub)) ? listTree(join(dir, sub)) : []);
  return {
    run,
    out: run.stdout + run.stderr,
    caps: existsSync(env.FAKE_LOG) ? readFileSync(env.FAKE_LOG, 'utf8').trim().split('\n').map(Number) : [],
    reports: list('reports').filter((name) => name.endsWith('.md') && !name.endsWith('-RESERVED.md')),
    rows: list(join('batch', 'tracker-additions')).filter((name) => name.endsWith('.tsv')),
    pending: readFileSync(join(dir, 'data', 'pipeline.md'), 'utf8').includes(pending),
  };
}

for (const script of ['gemini-eval.mjs', 'batch-evaluate-gemini.mjs']) {
  test(`${script}: a 9,000-token report after 3,000 tokens of thinking is saved`, () => {
    // The second reply names no finishReason: only a reason other than STOP refuses a reply.
    for (const noReason of [false, true]) {
      const r = evaluate(script, { thinking: 3000, noReason });
      assert.equal(r.run.status, 0, describeSpawn(r.run));
      assert.deepEqual(r.caps, [32768]);
      assert.equal(r.reports.length, 1, r.out);
      assert.equal(r.rows.length, 1, r.out);
    }
  });

  test(`${script}: CAREER_OPS_MAX_TOKENS sets the cap, and a cut-off reply names it`, () => {
    // Cut in the middle of the report, and with the whole cap spent on thinking.
    for (const thinking of [3000, 20000]) {
      const r = evaluate(script, { thinking }, ' 10000 ');
      assert.equal(r.run.status, 1, describeSpawn(r.run));
      assert.deepEqual(r.caps, [10000], 'one request: asking again with the same cap gives the same answer');
      assert.match(r.out, new RegExp(`finishReason "MAX_TOKENS" \\(cut off at 10000 output tokens, ${Math.min(thinking, 10000)} of them thinking; raise CAREER_OPS_MAX_TOKENS\\)`));
      assert.doesNotMatch(r.out, /SCORE_SUMMARY|temperature|rate limit/);
      assert.deepEqual([r.reports, r.rows], [[], []]);
      assert.ok(r.pending, 'the posting stays in the pipeline');
    }
  });

  test(`${script}: a reply that did not finish is not saved, even with a whole summary in it`, () => {
    for (const finishReason of ['MAX_TOKENS', 'OTHER']) {
      const r = evaluate(script, { finishReason, answer: 5000 });
      assert.equal(r.run.status, 1, `${finishReason}: ${describeSpawn(r.run)}`);
      assert.match(r.out, new RegExp(`finishReason "${finishReason}"`));
      assert.deepEqual([r.reports, r.rows], [[], []], finishReason);
    }
  });

  test(`${script}: an empty or invalid CAREER_OPS_MAX_TOKENS keeps the default`, () => {
    for (const [cap, warnings] of [['', 0], ['8k', 1], ['0', 1]]) {
      const r = evaluate(script, {}, cap);
      assert.equal(r.run.status, 0, describeSpawn(r.run));
      assert.deepEqual(r.caps, [32768], cap);
      assert.equal(r.out.split('Invalid CAREER_OPS_MAX_TOKENS').length - 1, warnings, r.out);
    }
  });
}
