import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../classify-tier.mjs', import.meta.url));

test('the CLI classifies all title words whether quoted or not', () => {
  for (const title of [['Software Engineer Intern'], ['Software', 'Engineer', 'Intern']]) {
    const result = spawnSync(process.execPath, [script, ...title], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), 'intern');
  }
});
