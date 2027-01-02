// tests/eval-golden-flags.test.mjs — eval-golden reads --model, --golden and
// --fixtures in both flag spellings, and refuses an empty value.
//
// argValue() found a flag with indexOf() only, so `--model=nope` was invisible:
// the run graded the cheap-stub fixtures under the default model id, and with
// --allow-missing it printed PASS at exit 0, a verdict on a model nobody asked
// about. `--golden=dir` was ignored the same way, and `--model ""` fell back to
// the default through `|| 'cheap-stub'`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { ROOT, NODE } from './helpers.mjs';

const run = (...args) => spawnSync(NODE, [join(ROOT, 'eval-golden.mjs'), ...args], {
  cwd: ROOT, encoding: 'utf-8', timeout: 60000,
});

test('--model=<id> evaluates that model, not the default', () => {
  const r = run('--model=no-such-model', '--allow-missing');
  assert.match(r.stdout, /model "no-such-model"/, `graded another model\n${r.stdout}`);
  assert.equal(r.status, 1, `exit ${r.status}: nothing is recorded for that model\n${r.stdout}`);
  assert.match(r.stdout, /nothing recorded for "no-such-model"/, r.stdout);
});

test('--golden=<dir> reads that directory', () => {
  const r = run('--golden=/no/such/golden-dir');
  assert.equal(r.status, 1, `exit ${r.status}\n${r.stdout}`);
  assert.match(r.stderr, /golden-set directory not found: \/no\/such\/golden-dir/, r.stderr);
});

test('an empty, blank or missing value is refused', () => {
  for (const args of [
    ['--model', ''], ['--model', '  '], ['--model='], ['--model'], ['--model', '--allow-missing'],
    ['--golden', ''], ['--fixtures='],
  ]) {
    const r = run(...args);
    const flag = args[0].split('=')[0];
    assert.equal(r.status, 1, `${JSON.stringify(args)}: exit ${r.status}\n${r.stdout}`);
    assert.match(r.stderr, new RegExp(`${flag} requires a value`), r.stderr);
    assert.equal(r.stdout, '', `${JSON.stringify(args)} ran the eval`);
  }
});

for (const flags of [['--replay', '--live'], ['--live', '--replay']]) {
  test(`${flags.join(' ')} is refused before starting the eval`, () => {
    // A missing golden directory keeps the regression test offline on old code.
    const r = run(...flags, '--golden=/no/such/golden-dir');
    assert.equal(r.status, 1, `exit ${r.status}\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /--replay and --live are mutually exclusive/, r.stderr);
    assert.equal(r.stdout, '', 'the conflicting flags started the eval');
  });
}

test('control: the documented replay run still passes', () => {
  const r = run('--replay', '--model', 'cheap-stub', '--allow-missing');
  assert.equal(r.status, 0, `exit ${r.status}\n${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /model "cheap-stub"/, r.stdout);
});
