// modes/sv review guards: no company name pasted into shell source, and the
// holiday-pay row covers every case where semesterersättning is paid.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pass, fail, ROOT } from './helpers.mjs';

function check(label, run) {
  try { run(); pass(label); } catch (error) { fail(`${label}: ${error.message}`); }
}
const read = (f) => readFileSync(join(ROOT, 'modes', 'sv', f), 'utf8');

check('annons.md passes the company name as its own argument, never inside quoted shell text', () => {
  const line = read('annons.md').split('\n').find((l) => l.includes('company-history.mjs'));
  assert.ok(line, 'company-history line missing');
  assert.doesNotMatch(line, /--company\s+["'`]/);
  assert.match(line, /eget, enskilt argument/);
  assert.match(line, /aldrig in det i en längre shell-sträng/);
});

check('the semesterersättning row names termination, changed terms and the three-month case', () => {
  const row = read('_shared.md').split('\n').find((l) => l.startsWith('| **Semesterlön och semesterersättning**'));
  assert.ok(row, 'row missing');
  assert.match(row, /upphör/);
  assert.match(row, /28 §/);
  assert.match(row, /högst tre månader/);
  assert.match(row, /5 §/);
  assert.doesNotMatch(row, /gäller bara vid anställningens slut/);
});
