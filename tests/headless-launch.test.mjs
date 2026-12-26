// tests/headless-launch.test.mjs — the command-line form batch/batch-runner.sh
// reads its worker argv from.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { getBash, ROOT } from './helpers.mjs';

const MODULE = join(ROOT, 'lib', 'headless-launch.mjs').replace(/\\/g, '/');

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
