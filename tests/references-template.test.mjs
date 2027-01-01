/**
 * tests/references-template.test.mjs - the opt-in references list (#9421)
 *
 * The wording rules for the template, apply.md and DATA_CONTRACT.md are rows in
 * tests/prompt-rules-contract.test.mjs. These two depend on a section or a script.
 * Run: node --test tests/references-template.test.mjs
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const read = (path) => readFileSync(join(ROOT, path), 'utf8');

test('reference privacy exclusions cover persistence and hosted reads', () => {
  const apply = read('modes/apply.md');
  const factGate = apply.split('## Step 7a')[1].split('## Step 7b')[0];
  const snapshot = apply.split('## Step 8')[1].split('## Step 9')[0];
  assert.match(factGate, /Exclude all reference-field values/);
  assert.match(factGate, /inputs file in item 2/);
  assert.match(snapshot, /Before creating `answers.json`/);
  assert.match(snapshot, /also applies to Step 9/);
});

test('backup.mjs copies data/references.md', () => {
  assert.match(read('backup.mjs'), /'data\/references.md'/);
});
