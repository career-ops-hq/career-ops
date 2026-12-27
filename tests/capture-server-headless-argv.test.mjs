// tests/capture-server-headless-argv.test.mjs — capture-server starts each
// evaluation CLI with that CLI's real headless command.
//
// capture-server used to give every CLI except opencode `<id> -p <prompt>`.
// codex takes a one-shot prompt through `codex exec`, and Antigravity installs
// as `agy`, so `codex -p` and `antigravity -p` never started an evaluation.
// The argv now comes from lib/headless-launch.mjs; these tests pin what
// startEvaluation hands to spawn for a CLI it runs detached.
// tests/capture-evaluation.test.mjs covers Claude Code and Codex, which run
// read-only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startEvaluation } from '../capture-server.mjs';

const JOB_URL = 'https://acme.test/jobs/42';

function launch(cli) {
  const dataRoot = mkdtempSync(path.join(tmpdir(), 'capture-headless-'));
  const calls = [];
  const spawnFn = (bin, args, options) => {
    calls.push({ bin, args, options });
    return { on() { return this; }, unref() {} };
  };
  try {
    const result = startEvaluation({ url: JOB_URL, dataRoot, cli, platform: 'linux', spawnFn });
    return { result, calls };
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
  }
}

const promptFor = (args) => args[args.length - 1];
// The URL must reach the CLI as one whole token of the prompt.
const carriesUrl = (prompt) => prompt.split(/\s+/).some((token) => token === JOB_URL);

test('Antigravity is launched as `agy -p <prompt>`, its installed binary', () => {
  const { result, calls } = launch('antigravity');
  assert.equal(result.started, true, JSON.stringify(result));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].bin, 'agy');
  assert.deepEqual(calls[0].args, ['-p', promptFor(calls[0].args)]);
  assert.ok(carriesUrl(promptFor(calls[0].args)));
});

test('opencode keeps its command', () => {
  const { result, calls } = launch('opencode');
  assert.equal(result.started, true, JSON.stringify(result));
  assert.equal(calls[0].bin, 'opencode');
  assert.deepEqual(calls[0].args, ['run', promptFor(calls[0].args)]);
});

test('no detached evaluation CLI gets a flag that grants write power', () => {
  // The web declares its evaluate worker non-writing (#2876), so
  // capture-server's evaluation may not gain write power headless.
  for (const cli of ['opencode', 'antigravity', 'copilot', 'gemini', 'grok', 'qwen']) {
    const { calls } = launch(cli);
    assert.equal(calls.length, 1, cli);
    assert.equal(calls[0].args.length, 2, `${cli}: ${JSON.stringify(calls[0].args)}`);
  }
});

test('CLIs barred from a headless evaluation are refused without a spawn', () => {
  // modes/_headless.md: an evaluation writes its report and tracker row, and
  // Pi, Oh My Pi, Hermes and Kimi may not run one headless.
  for (const cli of ['pi', 'omp', 'hermes', 'kimi']) {
    const { result, calls } = launch(cli);
    assert.equal(result.started, false, cli);
    assert.match(result.reason, /_headless\.md/, cli);
    assert.equal(calls.length, 0, `${cli} must not spawn`);
  }
});
