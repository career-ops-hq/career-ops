// tests/rank-pipeline-empty-cli.test.mjs — an empty `--cli` or `--model` is a
// usage error, as the `=` form already is.
//
// requireOperand refuses `--cli=` and a swallowed flag, but an empty string
// after the flag (a shell variable that expanded to nothing) read as absent:
// `--cli ""` ranked with whichever agent CLI was detected on PATH, ignoring
// CAREER_OPS_RANK_CLI as well, and `--model ""` with the CLI's default model.
//
// No data/pipeline.md exists here, so a run that gets past the flags stops at
// "Nothing to rank" and never starts an agent CLI.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const root = mkdtempSync(join(tmpdir(), 'rank-pipeline-empty-cli-'));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));
mkdirSync(join(root, 'data'));

function run(...args) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toUpperCase().startsWith('CAREER_OPS_')) delete env[key];
  env.CAREER_OPS_ROOT = root;
  const r = spawnSync(process.execPath, [join(ROOT, 'rank-pipeline.mjs'), ...args], { cwd: root, encoding: 'utf-8', env, timeout: 60_000 });
  assert.equal(r.error, undefined, describeSpawn(r));
  return r;
}

test('an empty --cli or --model exits 1 instead of ranking with a default', () => {
  for (const args of [['--cli', ''], ['--cli', '  '], ['--model', ''], ['--cli', 'codex', '--model', '']]) {
    const r = run(...args);
    assert.equal(r.status, 1, `${JSON.stringify(args)}\n${describeSpawn(r)}`);
    assert.match(r.stderr, /--(cli|model) requires a value/);
    assert.doesNotMatch(r.stdout, /Nothing to rank/);
  }
});

test('an empty --cli or --model fails before --help exits 0', () => {
  for (const args of [['--cli', '', '--help'], ['-h', '--model', '']]) {
    const r = run(...args);
    assert.equal(r.status, 1, `${JSON.stringify(args)}\n${describeSpawn(r)}`);
    assert.match(r.stderr, /--(cli|model) requires a value/);
  }
});

test('control: a named --cli and --model still get past the flags', () => {
  const r = run('--cli', 'codex', '--model', 'fixture-model');
  assert.equal(r.status, 0, describeSpawn(r));
  assert.match(r.stdout, /Nothing to rank/);
});
