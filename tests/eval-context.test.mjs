// tests/eval-context.test.mjs — all five direct-API evaluators send the same
// evaluation context for the same profile.
//
// gemini-eval, batch-evaluate-gemini, ollama-eval, openai-eval and
// openrouter-runner each used to assemble their prompt, and they disagreed:
// openrouter sent no _custom.md, no pay rule and no SCORE_SUMMARY format, and
// batch-evaluate-gemini sent no pay rule and told the model to write in
// English whatever language.output said. lib/eval-context.mjs now owns that
// context. This suite runs every engine against one profile (a market
// modes_dir, a non-English language.output and a _custom.md) and checks that
// each prompt carries every piece of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, rmSync } from './helpers.mjs';
import { dataRoot, modeFilesLine, runEngines } from './helpers/eval-engines.mjs';
import { customRulesSection, evaluationRules, readCustomRules, SCORE_SUMMARY_FORMAT } from '../lib/eval-context.mjs';
import { CUSTOM_RULES_LABEL } from '../lib/context-budget.mjs';
import { NO_INVENTED_PAY_RULE } from '../lib/eval-evidence.mjs';
import { describeEvalModeFiles, resolveEvalModeFiles } from '../lib/eval-mode-files.mjs';
import { outputLanguageInstruction } from '../profile-language.mjs';

const CUSTOM_BODY = 'Scoring Rules: add +0.3 for target-account companies.';

test('readCustomRules reads the data root, strips a BOM, and treats a missing file as no rules', () => {
  const root = mkdtempSync(join(tmpdir(), 'eval-context-'));
  try {
    assert.equal(readCustomRules(root), '');
    mkdirSync(join(root, 'modes'));
    writeFileSync(join(root, 'modes', '_custom.md'), `﻿\n${CUSTOM_BODY}\n\n`);
    assert.equal(readCustomRules(root), CUSTOM_BODY);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('customRulesSection labels the rules and emits nothing without them', () => {
  assert.equal(customRulesSection(''), '');
  const section = customRulesSection(CUSTOM_BODY);
  assert.ok(section.includes(`${CUSTOM_RULES_LABEL}\n`));
  assert.ok(section.endsWith(`\n${CUSTOM_BODY}`));
});

test('evaluationRules carries the pay rule, the language instruction and the summary format', () => {
  const rules = evaluationRules(outputLanguageInstruction('ja'));
  assert.ok(rules.includes(NO_INVENTED_PAY_RULE));
  assert.ok(rules.includes(outputLanguageInstruction('ja')));
  assert.ok(rules.includes(SCORE_SUMMARY_FORMAT));
  assert.doesNotMatch(rules, /in English/, 'the language comes from language.output alone');
});

test('all five evaluators send the same shared context for one profile', async () => {
  const root = dataRoot('language:\n  output: ja\n  modes_dir: modes/it\n', { custom: CUSTOM_BODY });
  const expected = describeEvalModeFiles(resolveEvalModeFiles(ROOT, 'modes/it'));
  try {
    const results = await runEngines(root);
    assert.equal(results.length, 5);
    for (const [engine, { prompt, out }] of results) {
      assert.equal(modeFilesLine(out), expected, `${engine}: mode files\n${out.slice(-1500)}`);
      assert.ok(prompt, `${engine} built no prompt\n${out.slice(-1500)}`);
      assert.ok(prompt.includes('[modes/it/annuncio.md]'), `${engine}: no Italian evaluation mode`);
      assert.ok(prompt.includes(customRulesSection(CUSTOM_BODY)), `${engine}: no _custom.md section`);
      assert.ok(prompt.includes(NO_INVENTED_PAY_RULE), `${engine}: no pay rule`);
      assert.ok(prompt.includes(outputLanguageInstruction('ja')), `${engine}: no language.output instruction`);
      assert.ok(prompt.includes(SCORE_SUMMARY_FORMAT), `${engine}: no SCORE_SUMMARY format`);
      assert.doesNotMatch(prompt, /Blocks A through G in full, in English/, `${engine}: hard-codes English output`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
