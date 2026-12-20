/**
 * tests/references-template.test.mjs - the opt-in references list (#9421)
 *
 * Every name in the template is invented.
 * Run: node --test tests/references-template.test.mjs
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const read = (path) => readFileSync(join(ROOT, path), 'utf8');

test('DATA_CONTRACT.md registers data/references.md as user layer', () => {
  assert.ok(read('DATA_CONTRACT.md').includes('`data/references.md`'));
});

test('templates/references.example.md ships the table seed with a Consent column', () => {
  assert.ok(existsSync(join(ROOT, 'templates/references.example.md')));
  const template = read('templates/references.example.md');
  assert.ok(template.includes('| Name | Relationship | Organization and dates | Contact | Consent | Notes |'));
  for (const consent of ['ask-first', 'no']) {
    assert.ok(template.includes(`| ${consent} |`), `the template shows a ${consent} row`);
  }
});

test('apply.md has Step 6a and keeps the referee rules', () => {
  const apply = read('modes/apply.md');
  assert.ok(apply.includes('## Step 6a — Reference fields (opt-in)'));
  assert.match(apply, /Enter only rows marked `yes`/);
  assert.match(apply, /never contact a referee for the user/);
});

test('reference privacy exclusions cover persistence and hosted reads', () => {
  const apply = read('modes/apply.md');
  const factGate = apply.split('## Step 7a')[1].split('## Step 7b')[0];
  const snapshot = apply.split('## Step 8')[1].split('## Step 9')[0];
  assert.match(factGate, /Exclude all reference-field values/);
  assert.match(factGate, /inputs file in item 2/);
  assert.match(snapshot, /Before creating `answers.json`/);
  assert.match(snapshot, /also applies to Step 9/);
  assert.match(apply, /only complete, eligible rows: `yes` with contact details/);
  assert.match(apply, /reconcile the live reference fields/);
  const template = read('templates/references.example.md');
  assert.match(template, /rows it reads reach its AI provider/);
  assert.match(template, /enter references manually/);
  assert.doesNotMatch(template, /never leave your machine/);
  assert.match(read('DATA_CONTRACT.md'), /configured data root’s own `.gitignore`/);
});

test('sample referees are never pre-consented', () => {
  assert.doesNotMatch(read('templates/references.example.md'), /\| yes \|/);
  assert.match(read('templates/references.example.md'), /do not let the assistant resume page inspection/);
  assert.match(read('DATA_CONTRACT.md'), /git check-ignore -q -- <path>` to exit successfully/);
  assert.match(read('backup.mjs'), /'data\/references.md'/);
});
