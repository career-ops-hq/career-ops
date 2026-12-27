import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { addMonthsUTC, checkFreshness, parsePositiveInt } from '../check-table-freshness.mjs';

test('the freshness threshold rejects imprecise month counts', () => {
  assert.equal(parsePositiveInt('9007199254740993'), null);
  assert.equal(parsePositiveInt(Number.MAX_SAFE_INTEGER + 1), null);
  assert.equal(parsePositiveInt('9'.repeat(400)), null);
  assert.equal(parsePositiveInt(String(Number.MAX_SAFE_INTEGER)), Number.MAX_SAFE_INTEGER);

  const script = fileURLToPath(new URL('../check-table-freshness.mjs', import.meta.url));
  const run = spawnSync(process.execPath, [script, '--max-age-months=9007199254740993'], { encoding: 'utf8' });
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stderr, /invalid --max-age-months/);
});

test('a threshold that predates all ISO rows still reports an expired change', () => {
  const result = checkFreshness([{
    file: 'test.yml',
    doc: [{ as_of: '2025-01-01', next_effective: '2025-02-01' }],
  }], new Date('2026-01-01T00:00:00Z'), Number.MAX_SAFE_INTEGER);
  assert.deepEqual(result.findings.map((finding) => finding.type), ['expired']);
});

test('shifting UTC months preserves four-digit years under 0100', () => {
  assert.equal(addMonthsUTC(new Date('0099-03-31T00:00:00Z'), -1).toISOString(), '0099-02-28T00:00:00.000Z');
});
