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
  for (const consent of ['yes', 'ask-first', 'no']) {
    assert.ok(template.includes(`| ${consent} |`), `the template shows a ${consent} row`);
  }
});

test('apply.md has Step 6a and keeps the referee rules', () => {
  const apply = read('modes/apply.md');
  assert.ok(apply.includes('## Step 6a — Reference fields (opt-in)'));
  assert.match(apply, /Enter only rows marked `yes`/);
  assert.match(apply, /never contact a referee for the user/);
});
