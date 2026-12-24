/**
 * tests/evaluators-custom-md.test.mjs — modes/_custom.md reaches every evaluator
 *
 * modes/_shared.md reads the user's modes/_custom.md "ALWAYS" and applies its
 * Scoring Rules to the Global score, and batch/batch-prompt.md honours it. The
 * five direct-API evaluators (gemini-eval, batch-evaluate-gemini, ollama-eval,
 * openai-eval, openrouter-runner) must pass it to the model as well, or house
 * rules and scoring rules silently stop applying depending on which evaluator
 * ran. openrouter-runner never sent it until lib/eval-context.mjs took over.
 *
 * Covers:
 *   1. buildBudgetedPrompt({ customContent }) — labelled section, ordering,
 *      omitted when empty, never compressed away.
 *   2. All five engines, run against one data root: a present _custom.md is in
 *      the system prompt under its label, BOM stripped; an absent one leaves
 *      no section and no warning.
 *
 * Run: node --test tests/evaluators-custom-md.test.mjs
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { buildBudgetedPrompt, CUSTOM_RULES_LABEL } from '../lib/context-budget.mjs';
import { dataRoot, runEngines } from './helpers/eval-engines.mjs';

const CUSTOM_HEADER = CUSTOM_RULES_LABEL;
const CUSTOM_BODY = 'Scoring Rules: add +0.3 for target-account companies.';

// A _shared.md large enough to be worth compressing, made of P2 sections.
const bigShared = ['<!-- preamble -->\n']
  .concat(Array.from({ length: 6 }, (_, i) => `## Voice DNA ${i}\n${'filler '.repeat(2000)}\n`))
  .join('\n');

const base = {
  sharedContent: '## Scoring System\nscore things\n',
  ofertaContent: 'oferta logic',
  cvContent: 'my cv',
  profileContent: 'my profile',
  jdText: 'the job',
};

test('customContent renders a labelled _custom.md section', () => {
  const { contextBody } = buildBudgetedPrompt({ ...base, customContent: CUSTOM_BODY });
  assert.ok(contextBody.includes(CUSTOM_HEADER), 'missing _custom.md header');
  assert.ok(contextBody.includes(CUSTOM_BODY), 'missing _custom.md content');
});

test('_custom.md sits right after _profile.md and before the JD', () => {
  const { contextBody } = buildBudgetedPrompt({ ...base, customContent: CUSTOM_BODY });
  const profileAt = contextBody.indexOf('USER ARCHETYPES & NARRATIVE (_profile.md)');
  const customAt = contextBody.indexOf(CUSTOM_HEADER);
  const jdAt = contextBody.indexOf('JOB DESCRIPTION');
  assert.ok(profileAt >= 0 && profileAt < customAt, '_custom.md must follow _profile.md');
  assert.ok(customAt < jdAt, '_custom.md must precede the JD');
});

test('empty or omitted customContent emits no _custom.md section', () => {
  for (const opts of [base, { ...base, customContent: '' }]) {
    const { contextBody } = buildBudgetedPrompt(opts);
    assert.ok(!contextBody.includes('_custom.md'), 'unexpected _custom.md section');
    assert.ok(!contextBody.includes(CUSTOM_HEADER));
  }
});

test('_custom.md is never removed by compression under a tight budget', () => {
  const { contextBody, budgetReport } = buildBudgetedPrompt({
    ...base,
    sharedContent: bigShared,
    customContent: CUSTOM_BODY,
    maxTokens: 12000,
    safetyMargin: 1000,
  });
  assert.ok(budgetReport.compressed, 'fixture must force compression');
  assert.ok(budgetReport.removed.length > 0);
  assert.ok(!budgetReport.removed.includes('_custom.md'));
  assert.ok(contextBody.includes(CUSTOM_BODY), '_custom.md was dropped by compression');
});

// ---------------------------------------------------------------------------
// Behavioural: every engine's system prompt, captured without a network call
// (tests/helpers/eval-engines.mjs).
// ---------------------------------------------------------------------------
const PROFILE = 'language:\n  output: en\n';

test('all five evaluators send a present _custom.md under its label', async () => {
  const root = dataRoot(PROFILE, { custom: `\uFEFF${CUSTOM_BODY}\n` });
  try {
    const results = await runEngines(root);
    assert.deepEqual(results.map(([engine]) => engine).sort(), [
      'batch-evaluate-gemini', 'gemini-eval', 'ollama-eval', 'openai-eval', 'openrouter-runner',
    ]);
    for (const [engine, { prompt, out }] of results) {
      assert.ok(prompt, `${engine} built no prompt\n${out.slice(-1500)}`);
      const labelAt = prompt.indexOf(CUSTOM_HEADER);
      assert.ok(labelAt >= 0, `${engine}: no _custom.md section`);
      assert.ok(prompt.indexOf(`${CUSTOM_HEADER}\n${'═'.repeat(55)}\n${CUSTOM_BODY}`) === labelAt, `${engine}: the body does not follow its label, or kept its BOM`);
      assert.ok(prompt.indexOf('# Profile') < labelAt, `${engine}: _custom.md must follow _profile.md`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('all five evaluators run without a _custom.md, with no section and no warning', async () => {
  const root = dataRoot(PROFILE);
  try {
    for (const [engine, { prompt, out }] of await runEngines(root)) {
      assert.ok(prompt, `${engine} built no prompt\n${out.slice(-1500)}`);
      assert.ok(!prompt.includes(CUSTOM_HEADER), `${engine}: a _custom.md section with no file`);
      assert.doesNotMatch(out.replace(prompt, ''), /_custom\.md/, `${engine}: an absent _custom.md must not warn`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
