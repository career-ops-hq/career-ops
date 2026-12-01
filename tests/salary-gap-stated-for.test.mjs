import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('salary-gap accepts both stated-for spellings and rejects missing tracker numbers', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'salary-stated-for-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'));
  writeFileSync(join(root, 'data', 'salary-observations.tsv'), [
    '42\t2026-07-01\tstated\t80k\tUSD\tuser',
    '43\t2026-07-01\tstated\t90k\tUSD\tuser',
  ].join('\n'));
  const script = fileURLToPath(new URL('../salary-gap.mjs', import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8',
    env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_TRACKER: '' },
  });

  for (const args of [['--stated-for', '42'], ['--stated-for=42']]) {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    const { num, stated } = JSON.parse(result.stdout);
    assert.equal(num, '42');
    assert.deepEqual(stated.map(({ amount }) => amount), ['80k']);
  }

  for (const args of [['--stated-for='], ['--stated-for'], ['--stated-for', '--summary']]) {
    const result = run(...args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /--stated-for requires a value/);
    assert.equal(result.stdout, '');
  }

  const nonNumeric = run('--stated-for', 'abc');
  assert.equal(nonNumeric.status, 1);
  assert.match(nonNumeric.stderr, /Usage: node salary-gap\.mjs --stated-for <tracker#>/);
  assert.equal(nonNumeric.stdout, '');
});
