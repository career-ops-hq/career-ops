import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractJdComp, scoreComp, profileFloor } from '../prescore.mjs';

const compScore = (text, currency = 'EUR', minimum = '100000') =>
  scoreComp(extractJdComp(text), profileFloor({ compensation: { currency, minimum } }));

test('"+ equity" after a salary adds a component, it does not open the band', () => {
  for (const text of [
    'Salary: €80,000 + equity',
    'Salary: €80,000 + bonus',
    'Salary: €80,000 + a bonus',
    'Salary: €70k–€90k + benefits',
    'Salary: 80.000 € + annual bonus',
    'Salary: EUR 80,000 + stock options',
  ]) {
    const [figure] = extractJdComp(text).annual;
    assert.equal(figure.open, false, text);
    assert.doesNotMatch(figure.raw, /\+$/, text);
    const result = compScore(text);
    assert.equal(result.score, 1, text);
    assert.equal(result.unknown, false, text);
  }
});

test('a bare "+" and a "+" before other words still leave the top open', () => {
  for (const text of ['Salary: €80,000+', 'Salary: €80,000+ DOE', 'Salary: €80,000 + depending on experience']) {
    const [figure] = extractJdComp(text).annual;
    assert.equal(figure.open, true, text);
    assert.match(figure.raw, /\+$/, text);
    assert.equal(compScore(text).unknown, true, text);
  }
  assert.equal(compScore('Salary: €120,000 + equity').score, 5);
  assert.equal(compScore('Salary: ₹18 LPA + bonus', 'INR', '2500000').score, 1);
});

test('CLI reports a below-floor salary with an add-on as below the floor', () => {
  const root = mkdtempSync(join(tmpdir(), 'prescore-plus-add-on-'));
  const profilePath = join(root, 'config/profile.yml');
  mkdirSync(join(root, 'config'));
  mkdirSync(join(root, 'data'));
  writeFileSync(join(root, 'cv.md'), 'Python\n');
  writeFileSync(profilePath, JSON.stringify({
    target_roles: { primary: ['Backend Engineer'] },
    compensation: { currency: 'EUR', minimum: '€100,000' },
  }));
  try {
    const run = spawnSync(process.execPath, [fileURLToPath(new URL('../prescore.mjs', import.meta.url)), '-'], {
      input: 'Title: Backend Engineer\nCompany: Acme\n\nSalary: €80,000 + equity\n',
      encoding: 'utf8', timeout: 10000, windowsHide: true,
      env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: '', CAREER_OPS_PROFILE: profilePath },
    });
    assert.equal(run.status, 0, run.stderr);
    const comp = JSON.parse(run.stdout).signals.comp;
    assert.equal(comp.score, 1);
    assert.equal(comp.unknown, false);
    assert.match(comp.evidence, /"€80,000"\) is below the 100000 EUR floor/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
