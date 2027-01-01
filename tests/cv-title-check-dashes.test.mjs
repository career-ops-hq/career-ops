// tests/cv-title-check-dashes.test.mjs — a title written "Staff Engineer --
// Platform" in both cv.md and the payload is not a mismatch.
//
// Reading cv.md turns "--" into an en dash. The payload is JSON and keeps "--",
// so the check reported the same title as changed. normalizeDates() already
// folded dashes for the date ranges; titles now follow the same rule.
//
// Run: node --test tests/cv-title-check-dashes.test.mjs

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeTitle } from '../cv-title-check.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const tmp = mkdtempSync(join(tmpdir(), 'career-ops-title-dashes-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

function check(cvTitle, payloadTitle) {
  writeFileSync(join(tmp, 'cv.md'), `# CV\n\n## Work Experience\n\n### Acme Corp -- Remote\n\n**${cvTitle}**\n2020-2024\n\n- Built things\n`);
  writeFileSync(join(tmp, 'cv.json'), JSON.stringify({ experience: [{ company: 'Acme Corp', role: payloadTitle, dates: '2020-2024' }] }));
  const result = spawnSync(process.execPath, [join(ROOT, 'cv-title-check.mjs'), join(tmp, 'cv.json'), '--summary'], {
    cwd: ROOT,
    encoding: 'utf-8',
    timeout: 60_000,
    env: { ...process.env, CAREER_OPS_ROOT: tmp, CAREER_OPS_DATA_DIR: '' },
  });
  assert.equal(result.status, 0, describeSpawn(result));
  assert.match(result.stdout, /Entries compared: 1/);
  return result.stdout;
}

test('the same title with "--" in both files is not a mismatch', () => {
  assert.doesNotMatch(check('Staff Engineer -- Platform', 'Staff Engineer -- Platform'), /title mismatch/);
});

test('hyphen, en dash, em dash and "--" are the same separator', () => {
  const forms = ['Staff Engineer - Platform', 'Staff Engineer – Platform', 'Staff Engineer — Platform', 'Staff Engineer -- Platform'];
  assert.equal(new Set(forms.map(normalizeTitle)).size, 1);
});

test('a changed title is still reported', () => {
  assert.match(check('Staff Engineer -- Platform', 'Principal Engineer -- Platform'), /1 title mismatch/);
  assert.match(check('Staff Engineer', 'Staff Engineer -- Platform'), /1 title mismatch/);
});
