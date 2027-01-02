// tests/headless-launch.test.mjs — the command-line form batch/batch-runner.sh
// reads its worker argv from, and the web's byte copy of the module.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getBash, ROOT } from './helpers.mjs';
import { WORKERS } from '../lib/headless-launch.mjs';

const MODULE = join(ROOT, 'lib', 'headless-launch.mjs').replace(/\\/g, '/');
// A core-only checkout has no web/, so there is no copy to compare.
const NO_WEB = !existsSync(join(ROOT, 'web', 'src'));

// Turbopack cannot import lib/ from web/, so the web launches its workers from
// a byte copy. The copy imports is-main-module.mjs beside it, so that is copied too.
for (const name of ['headless-launch.mjs', 'is-main-module.mjs']) {
  test(`the web copy of ${name} is byte-identical to lib/${name}`, { skip: NO_WEB }, () => {
    const core = readFileSync(join(ROOT, 'lib', name));
    const web = readFileSync(join(ROOT, 'web', 'src', 'lib', 'core', name));
    assert.ok(core.equals(web), `web/src/lib/core/${name} drifted from lib/${name}: copy lib/${name} over it`);
  });
}

// Off Windows: its 32,767-character command-line cap stops the 90 KB prompt
// before node.exe starts, and the drain this checks does not depend on the OS.
test('a prompt longer than a pipe buffer reaches a slow reader whole', {
  skip: (process.platform === 'win32' && 'the prompt exceeds the Windows command-line cap') || (!getBash() && 'bash is required'),
}, () => {
  // The batch manual and the job run to about 90 KB. A process.exit() right
  // after the write cut the output at the 64 KB pipe buffer when the reader
  // had not drained it yet, and the worker launched without its prompt.
  const prompt = 'P'.repeat(90_000);
  const script = [
    'node "$MODULE" argv --worker batch --cli claude --system-prompt-file F --prompt "$PROMPT"',
    '| { sleep 1; args=(); while IFS= read -r -d \'\' a; do args+=("$a"); done; printf \'%s %s\\n\' "${#args[@]}" "${#args[${#args[@]}-1]}"; }',
  ].join(' ');
  const r = spawnSync(getBash(), ['-c', script], { encoding: 'utf8', env: { ...process.env, MODULE, PROMPT: prompt }, timeout: 30_000 });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), `7 ${prompt.length}`);
});

test('an unsupported CLI exits 2 and names the supported ones', () => {
  const r = spawnSync(process.execPath, [MODULE, 'info', '--worker', 'batch', '--cli', 'pi'], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /Supported: claude, opencode, gemini, qwen, grok/);
});

test('info names the binary for every worker and CLI, with no launch input', () => {
  for (const [worker, table] of Object.entries(WORKERS)) {
    for (const cli of Object.keys(table)) {
      const r = spawnSync(process.execPath, [MODULE, 'info', '--worker', worker, '--cli', cli], { encoding: 'utf8' });
      assert.equal(r.status, 0, `${worker}/${cli}: ${r.stderr}`);
      assert.match(r.stdout, /^\S+\t\S+\n$/, `${worker}/${cli}`);
    }
  }
});

test('a help flag prints usage, but a value that reads "--help" is launched', () => {
  for (const argv of [['--help'], ['-h'], ['argv', '--help'], ['argv', '--worker', 'batch', '-h']]) {
    const r = spawnSync(process.execPath, [MODULE, ...argv], { encoding: 'utf8' });
    assert.equal(r.status, 0, argv.join(' '));
    assert.match(r.stdout, /^Usage:/, argv.join(' '));
  }
  for (const prompt of ['--help', '-h']) {
    const r = spawnSync(process.execPath, [MODULE, 'argv', '--worker', 'batch', '--cli', 'claude', '--system-prompt-file', 'F', '--prompt', prompt], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.split('\0').at(-2), prompt);
  }
});
