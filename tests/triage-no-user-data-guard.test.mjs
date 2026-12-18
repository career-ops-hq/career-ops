import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInThisContext } from 'node:vm';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TRIAGE = '.github/scripts/triage.bundle.mjs';

function loadPolicyAndCiStatus() {
  const source = readFileSync(join(ROOT, TRIAGE), 'utf8');
  const policyMatch = source.match(/^const POLICIES = (.*);$/m);
  assert.ok(policyMatch, `${TRIAGE} has no POLICIES declaration`);
  const helpersStart = source.indexOf('const CI_RED =');
  const statusStart = source.indexOf('function ciStatus(snapshot, trivialPolicy) {');
  const end = source.indexOf('// ── tamaño / fronteras', statusStart);
  assert.ok(helpersStart !== -1 && statusStart > helpersStart && end > statusStart, `${TRIAGE} has no CI status implementation`);

  const ciStatus = runInThisContext(`(() => {
    ${source.slice(helpersStart, end)}
    return ciStatus;
  })()`);

  return { policy: JSON.parse(policyMatch[1]).trivial, ciStatus };
}

test('triage treats a failing no-user-data guard as red', () => {
  const { policy, ciStatus } = loadPolicyAndCiStatus();
  const runs = [
    ...policy.requiredChecks.map((name) => ({ name, status: 'COMPLETED', conclusion: 'SUCCESS' })),
    { name: 'guard', status: 'COMPLETED', conclusion: 'FAILURE' },
  ];

  assert.equal(
    ciStatus({ checks: { state: 'completed', runs } }, policy).status,
    'red',
    'a failed no-user-data guard must not be treated as green CI',
  );
});
