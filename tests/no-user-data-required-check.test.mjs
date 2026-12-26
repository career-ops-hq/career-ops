import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInThisContext } from 'node:vm';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TRIAGE = '.github/scripts/triage.bundle.mjs';

function loadCiStatus() {
  const source = readFileSync(join(ROOT, TRIAGE), 'utf8');
  const start = source.indexOf('const CI_RED =');
  const end = source.indexOf('// ── tamaño / fronteras', start);
  assert.ok(start !== -1, `${TRIAGE} has no CI status implementation`);
  assert.ok(end > start, `${TRIAGE} has no boundary after ciStatus`);
  return runInThisContext(`(() => {\n${source.slice(start, end)}\nreturn ciStatus;\n})()`);
}

test('a failing no-user-data guard makes triage CI red', () => {
  const ciStatus = loadCiStatus();
  const requiredChecks = [
    'test (ubuntu-latest)',
    'test (macos-latest)',
    'test (windows-latest)',
  ];
  const runs = [
    ...requiredChecks.map((name) => ({ name, status: 'COMPLETED', conclusion: 'SUCCESS' })),
    { name: 'guard', status: 'COMPLETED', conclusion: 'FAILURE' },
  ];

  assert.equal(
    ciStatus(
      { checks: { state: 'FAILURE', runs }, files: [] },
      { requiredChecks, policyChecks: ['direction-gate'], informativeChecks: ['guard'] },
    ).status,
    'red',
  );
});
