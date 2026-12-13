// tests/apply-mode-fact-gate.test.mjs — apply runs the fact gate on its drafted
// answers before showing them.
//
// The CV, the text CV, the LaTeX CV and the cover letter all pass through
// verify-cv-facts.mjs. Answers drafted for an application form went straight to
// copy-paste, so a figure invented for one form question reached the employer
// unchecked (#9137). Each apply mode that carries the full
// workflow (English, zh, zh-TW) must order the gate between generating the
// answers and presenting them, and must run it on the answers file.
//
// Run:  node --test tests/apply-mode-fact-gate.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const MODES = ['modes/apply.md', 'modes/zh/apply.md', 'modes/zh-TW/apply.md'];
const ANSWERS = '{data_root}/output/apply-answers-{company-slug}-{role-slug}-{YYYY-MM-DD}.md';

for (const mode of MODES) {
  const text = readFileSync(join(ROOT, mode), 'utf-8');

  test(`${mode}: the workflow puts the fact gate between generating and presenting`, () => {
    const generate = text.indexOf('7. GENERATE');
    const gate = text.indexOf('7a. FACT GATE');
    const present = text.indexOf('8. PRESENT');
    assert.ok(generate !== -1 && gate > generate && present > gate,
      'the workflow overview no longer runs 7a between 7 and 8');
  });

  test(`${mode}: Step 7a runs verify-cv-facts on the drafted answers before the output format`, () => {
    const step = text.search(/^## (?:Step|步骤|步驟) 7a\b/m);
    assert.notEqual(step, -1, 'Step 7a is gone');
    const output = text.search(/^\*\*(?:Output format:|输出格式：|輸出格式：)\*\*/m);
    assert.ok(output > step, 'the gate must come before the answers are shown');
    const body = text.slice(step, output);
    assert.ok(body.includes(`node verify-cv-facts.mjs "${ANSWERS}"`), 'the gate no longer reads the answers file');
    for (const source of ['{data_root}/cv.md', '{profile}', '{data_root}/article-digest.md']) {
      assert.ok(body.includes(`--source "${source}"`), `the gate no longer reads ${source}`);
    }
    assert.ok(body.includes('CAREER_OPS_PROFILE'), 'the profile source no longer follows CAREER_OPS_PROFILE');
  });
}
