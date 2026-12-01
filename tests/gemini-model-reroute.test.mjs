// tests/gemini-model-reroute.test.mjs: the Gemini paths name the model they
// run, and count the tokens they are billed for (#8060).
//
// From 2026-12-01 Google routes gemini-2.5-flash to gemini-3.5-flash-lite and
// gemini-2.5-pro to gemini-3.8-flash, billed at the new model's rates. The
// batch evaluator's standard and premium tiers named those two ids, so a run
// printed one model and was billed for another.
//
// Thinking models report thought tokens in usageMetadata.thoughtsTokenCount,
// apart from candidatesTokenCount, and Google bills them as output. Both
// evaluators priced only candidatesTokenCount, and the batch evaluator
// recorded no usage at all.
//
// No request leaves the machine: the batch evaluator gets a stubbed
// generateContent, and gemini-eval.mjs runs with a preload that answers its
// request.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { estimateCost, normalizeGeminiUsage, RATES } from '../utils/token-tracker.mjs';
import { spendTierToModel } from '../batch-evaluate-gemini.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const sandboxes = [];
after(() => { for (const d of sandboxes) rmSync(d, { recursive: true, force: true, maxRetries: 10 }); });

// A thinking model's usage: 3,000 thought tokens on top of 1,000 answer tokens.
const META = {
  promptTokenCount: 2000,
  candidatesTokenCount: 1000,
  thoughtsTokenCount: 3000,
  cachedContentTokenCount: 500,
  totalTokenCount: 6000,
};

// Rerouted on 2026-12-01 (ai.google.dev/gemini-api/docs/deprecations).
const REROUTED = ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-3.5-flash', 'gemini-3.7-flash'];

test('thought tokens count as completion tokens', () => {
  assert.deepEqual(normalizeGeminiUsage(META), {
    prompt_tokens: 2000, completion_tokens: 4000, total_tokens: 6000, cached_tokens: 500,
  });
});

test('a response with no usage metadata counts nothing', () => {
  assert.deepEqual(normalizeGeminiUsage(undefined), {
    prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, cached_tokens: 0,
  });
  assert.equal(normalizeGeminiUsage({ promptTokenCount: 7, candidatesTokenCount: 3 }).total_tokens, 10);
});

test('no spend tier names a model Google reroutes, and each has its own rate row', () => {
  for (const tier of ['economy', 'standard', 'premium', undefined, 'unknown']) {
    const model = spendTierToModel(tier);
    assert.ok(!REROUTED.includes(model), `${tier ?? '(absent)'} names ${model}, which Google reroutes`);
    assert.ok(RATES[model], `${model} has no row in RATES, so its cost would come from a fallback`);
  }
  assert.equal(spendTierToModel('standard'), 'gemini-3.6-flash');
  assert.equal(spendTierToModel(undefined), 'gemini-3.6-flash');
  assert.equal(spendTierToModel('premium'), 'gemini-3.8-flash');
  assert.equal(spendTierToModel('economy'), 'gemini-2.5-flash-lite');
});

test('a 2.5 id passed with --model is priced at the model it is routed to', () => {
  const usage = normalizeGeminiUsage(META);
  assert.equal(estimateCost('gemini-2.5-flash', usage, 'gemini'), estimateCost('gemini-3.5-flash-lite', usage, 'gemini'));
  assert.equal(estimateCost('gemini-2.5-pro', usage, 'gemini'), estimateCost('gemini-3.8-flash', usage, 'gemini'));
});

test('2.5 Flash-Lite is priced at its own rate, not 2.5 Flash\'s', () => {
  const usage = { prompt_tokens: 1_000_000, completion_tokens: 1_000_000, cached_tokens: 0 };
  // Pricing page: $0.10 input and $0.40 output per 1M tokens.
  assert.equal(estimateCost('gemini-2.5-flash-lite', usage, 'gemini').toFixed(2), '0.50');
  assert.notEqual(estimateCost('gemini-2.5-flash-lite', usage, 'gemini'), estimateCost('gemini-2.5-flash', usage, 'gemini'));
});

test('the batch evaluator records each call\'s usage, thought tokens included', () => {
  // A child with its own data root: evaluateWithRetry runs the privacy gate
  // before the stubbed call, and the gate reads config/privacy.yml from the
  // data root, so in this process it would read the developer's own.
  const dir = mkdtempSync(join(tmpdir(), 'co-gemini-batch-usage-'));
  sandboxes.push(dir);
  const child = join(dir, 'batch-usage.mjs');
  writeFileSync(child, `
import { TokenAccumulator } from ${JSON.stringify(pathToFileURL(join(ROOT, 'utils', 'token-tracker.mjs')).href)};
import { evaluateWithRetry } from ${JSON.stringify(pathToFileURL(join(ROOT, 'batch-evaluate-gemini.mjs')).href)};
const tracker = new TokenAccumulator();
const generate = async () => ({ response: { text: () => 'evaluation text', usageMetadata: ${JSON.stringify(META)} } });
const texts = [await evaluateWithRetry('Synthetic JD', 1, generate, tracker), await evaluateWithRetry('Synthetic JD', 1, generate, tracker)];
console.log(JSON.stringify({ texts, totals: tracker.getTotals() }));
`);
  const r = spawnSync(process.execPath, [child], {
    cwd: dir, encoding: 'utf-8', timeout: 60_000,
    env: { PATH: process.env.PATH, HOME: dir, CAREER_OPS_ROOT: dir, DOTENV_CONFIG_QUIET: 'true' },
  });
  assert.equal(r.status, 0, describeSpawn(r));
  const { texts, totals } = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.deepEqual(texts, ['evaluation text', 'evaluation text']);
  assert.deepEqual(totals, {
    prompt_tokens: 4000, completion_tokens: 8000, total_tokens: 12000, cached_tokens: 1000,
  });
});

test('gemini-eval prints a completion count that includes thought tokens', () => {
  const dir = mkdtempSync(join(tmpdir(), 'co-gemini-thoughts-'));
  sandboxes.push(dir);
  mkdirSync(join(dir, 'config'), { recursive: true });
  mkdirSync(join(dir, 'modes'), { recursive: true });
  writeFileSync(join(dir, 'cv.md'), '# Test Candidate\n\n## Experience\n');
  writeFileSync(join(dir, 'config', 'profile.yml'), 'candidate:\n  full_name: Test Candidate\n');
  writeFileSync(join(dir, 'modes', '_profile.md'), '# Profile\n');
  const blocks = ['A) Role Summary', 'B) Match with CV', 'C) Level and Strategy', 'D) Comp and Demand',
    'E) Customization Plan', 'F) Interview Plan', 'G) Posting Legitimacy'];
  const reply = `${blocks.map((h) => `## ${h}\nNotes.\n`).join('\n')}
---SCORE_SUMMARY---
COMPANY: Marrowfield Grocers
ROLE: Senior Data Analyst
SCORE: 4.1/5
ARCHETYPE: Data Analyst
LEGITIMACY: High Confidence
---END_SUMMARY---
`;
  const hook = join(dir, 'gemini-fetch.mjs');
  writeFileSync(hook, `
globalThis.fetch = async (url) => {
  if (String(url).includes(':countTokens')) return Response.json({ totalTokens: 1 });
  return Response.json({
    candidates: [{ index: 0, finishReason: 'STOP', content: { role: 'model', parts: [{ text: process.env.MODEL_REPLY }] } }],
    usageMetadata: ${JSON.stringify(META)},
  });
};
`);
  const r = spawnSync(process.execPath, ['--import', pathToFileURL(hook).href, join(ROOT, 'gemini-eval.mjs'),
    '--no-save', 'Senior Data Analyst at Marrowfield Grocers. Own the pricing dashboards.'], {
    cwd: dir, encoding: 'utf-8', timeout: 60_000,
    env: { PATH: process.env.PATH, HOME: dir, CAREER_OPS_ROOT: dir, GEMINI_API_KEY: 'test-key-not-real',
      DOTENV_CONFIG_QUIET: 'true', MODEL_REPLY: reply },
  });
  assert.equal(r.status, 0, describeSpawn(r));
  // 1,000 answer tokens + 3,000 thought tokens.
  assert.match(r.stdout, /evaluation:\s+2\.0k prompt \/ 4\.0k completion/);
});
