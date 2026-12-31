// opencode, gemini and qwen took the scoring manual and the job as one prompt
// argument, about 94 KB before any profile text. Windows refuses a launch whose
// command line passes about 32 KB, and POSIX refuses one argument past 128 KB.
// The manual and the job go in a file inside batch/. The argument only names it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, normalize } from 'node:path';
import { getBash, rmSync, ROOT } from './helpers.mjs';

const bash = getBash();
const WIN_SAFE_ARG = 30000;
const SRC = readFileSync(join(ROOT, 'batch/batch-runner.sh'), 'utf8').replace(/\r\n/g, '\n');
const dispatchBlock = SRC.match(/  local full_prompt=""\n  local -a model_args=\(\)\n[\s\S]*?\n    esac\n/)?.[0];
const runWorker = SRC.match(/^run_worker\(\) \{\n[\s\S]*?\n\}\n/m)?.[0];

for (const cli of ['gemini', 'qwen', 'opencode']) {
  test(`${cli} batch prompt argument stays small and the task file keeps the full prompt`, { skip: !bash && 'bash is required' }, () => {
    assert.ok(dispatchBlock, 'dispatch block missing');
    assert.ok(runWorker, 'run_worker() missing');
    const dir = mkdtempSync(join(tmpdir(), `batch-arg-cap-${cli}-`));
    try {
      const bin = join(dir, 'bin');
      mkdirSync(bin);
      const batchDir = join(dir, 'batch');
      mkdirSync(batchDir);
      const manual = 'M'.repeat(90000);
      const systemPrompt = join(dir, 'system-prompt.md');
      writeFileSync(systemPrompt, manual);
      const logFile = join(dir, 'worker.log');
      const stub = join(bin, cli);
      writeFileSync(stub, '#!/bin/sh\nprintf \'ARG:%s\\n\' "$@"\n');
      chmodSync(stub, 0o755);
      const script = join(dir, 'run.sh');
      writeFileSync(script, [
        'set -euo pipefail',
        `CLI=${cli}`,
        'MODEL=""',
        'WORKER_TIMEOUT=0',
        'id=7',
        `BATCH_DIR=${JSON.stringify(batchDir)}`,
        'prompt="JOB PROMPT"',
        `resolved_prompt=${JSON.stringify(systemPrompt)}`,
        `log_file=${JSON.stringify(logFile)}`,
        runWorker,
        'wrapper() {',
        '  local -a claude_args=(-p)',
        dispatchBlock,
        '    break',
        '  done',
        '}',
        'wrapper',
        'ls "$BATCH_DIR" > "$BATCH_DIR/../left-over.txt"',
      ].join('\n'));
      execFileSync(bash, [script], {
        encoding: 'utf8',
        timeout: 30000,
        env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` },
      });
      const args = readFileSync(logFile, 'utf8').split('\n').filter((l) => l.startsWith('ARG:')).map((l) => l.slice(4));
      const promptArg = args[args.length - 1];
      assert.ok(promptArg, `${cli} was given no prompt`);
      assert.ok(Buffer.byteLength(promptArg) <= WIN_SAFE_ARG, `prompt argument is ${Buffer.byteLength(promptArg)} bytes`);
      assert.ok(!promptArg.includes(manual.slice(0, 80)), 'the scoring manual was passed as an argument');
      const quoted = promptArg.match(/"(?:[^"\\]|\\.)*"/);
      assert.ok(quoted, `no prompt file in: ${promptArg}`);
      // The path is JSON-quoted, and on Windows it mixes \ and / separators.
      const taskPath = normalize(JSON.parse(quoted[0]));
      assert.ok(taskPath.startsWith(normalize(batchDir)), `task file is outside batch/: ${taskPath}`);
      // The file is removed after the run only by the caller's cleanup, which this block does not include.
      const task = readFileSync(taskPath, 'utf8');
      assert.ok(task.startsWith(manual));
      assert.ok(task.includes('\n\nJOB PROMPT'));
      assert.ok(readdirSync(batchDir).length >= 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
