import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const script = fileURLToPath(new URL('../evals/record-claude.mjs', import.meta.url));

function dryRun(...args) {
  const result = spawnSync(process.execPath, [script, '--dry-run', '--model', 'local-stub',
    '--cases', 'llmops-long-realistic', ...args], { encoding: 'utf8', timeout: 15_000 });
  assert.ifError(result.error);
  return result;
}

test('a dry run with no budget flags uses the documented defaults', () => {
  const result = dryRun();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /\$4\/run, stop at \$20/);
});

test('the dry-run plan uses both caps in either flag spelling', () => {
  const spaced = dryRun('--max-run-usd', '0.75', '--budget-usd', '3');
  assert.equal(spaced.status, 0, spaced.stderr);
  assert.match(spaced.stdout, /\$0\.75\/run, stop at \$3/);

  const joined = dryRun('--max-run-usd=0.75', '--budget-usd=3');
  assert.equal(joined.status, 0, joined.stderr);
  assert.equal(joined.stdout, spaced.stdout);
});

test('an invocation cap below the per-run cap is rejected in the equals form', () => {
  const result = dryRun('--budget-usd=1');
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /--max-run-usd \(\$4\) exceeds --budget-usd \(\$1\)/);
});

for (const [option, reason] of [
  ['--budget-usd=NaN', /--budget-usd must be a positive number/],
  ['--max-run-usd=', /--max-run-usd must be a positive number/],
]) {
  test(`an invalid dollar operand is rejected (${option})`, () => {
    const result = dryRun(option);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, reason);
  });
}
