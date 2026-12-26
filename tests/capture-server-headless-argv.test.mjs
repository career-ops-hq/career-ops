// tests/capture-server-headless-argv.test.mjs — capture-server starts each
// evaluation CLI with that CLI's real headless command.
//
// capture-server used to give every CLI except opencode `<id> -p <prompt>`.
// codex takes a one-shot prompt through `codex exec`, and Antigravity installs
// as `agy`, so `codex -p` and `antigravity -p` never started an evaluation.
// The argv now comes from lib/headless-launch.mjs; these tests pin what
// startEvaluation hands to spawn.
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

test('codex is launched as `codex exec <prompt>`, also outside a Git repository', () => {
  const { result, calls } = launch('codex');
  assert.equal(result.started, true, JSON.stringify(result));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].bin, 'codex');
  // A data root need not be a Git repository; codex exec refuses one without this.
  // The sandbox is pinned, so a danger-full-access config.toml cannot widen it.
  assert.deepEqual(calls[0].args, ['exec', '--skip-git-repo-check', '-c', 'sandbox_mode=read-only', promptFor(calls[0].args)]);
  assert.ok(carriesUrl(promptFor(calls[0].args)));
  assert.equal(result.command, 'codex exec');
});

test('Antigravity is launched as `agy -p <prompt>`, its installed binary', () => {
  const { result, calls } = launch('antigravity');
  assert.equal(result.started, true, JSON.stringify(result));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].bin, 'agy');
  assert.deepEqual(calls[0].args, ['-p', promptFor(calls[0].args)]);
  assert.ok(carriesUrl(promptFor(calls[0].args)));
});

test('claude and opencode keep their commands', () => {
  for (const [cli, first] of [['claude', '-p'], ['opencode', 'run']]) {
    const { result, calls } = launch(cli);
    assert.equal(result.started, true, `${cli}: ${JSON.stringify(result)}`);
    assert.equal(calls[0].bin, cli);
    assert.deepEqual(calls[0].args, [first, promptFor(calls[0].args)]);
  }
});

test('no evaluation CLI gets a flag that grants write power', () => {
  // The web declares its evaluate worker non-writing (#2876), so
  // capture-server's evaluation may not gain write power headless.
  for (const cli of ['claude', 'codex', 'opencode', 'antigravity', 'copilot', 'gemini', 'grok', 'qwen']) {
    const { calls } = launch(cli);
    assert.equal(calls.length, 1, cli);
    const narrowing = ['--skip-git-repo-check', '-c', 'sandbox_mode=read-only'];
    const flags = calls[0].args.slice(0, -1).filter((a) => !narrowing.includes(a));
    assert.equal(flags.length, 1, `${cli}: ${JSON.stringify(calls[0].args)}`);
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
