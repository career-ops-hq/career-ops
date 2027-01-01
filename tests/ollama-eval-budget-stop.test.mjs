// ollama-eval.mjs stops before the chat request when the prompt still does not
// fit OLLAMA_NUM_CTX after compression (#8698), and the size it prints is
// enough: the same run at that size reaches the request. The preload stubs
// fetch and records each request, so a check can tell a stopped run from a
// sent one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const URL_BASE = 'http://127.0.0.1:11434';

// `passExit` lets a process.exit() call through with its own code instead of
// 99: the pre-request stop is allowed to call it, an exit after a request is
// not (see ollama-eval-exit.test.mjs).
function runEval({ env = {}, passExit = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ollama-eval-budget-stop-'));
  try {
    mkdirSync(join(dir, 'config'), { recursive: true });
    mkdirSync(join(dir, 'modes'), { recursive: true });
    writeFileSync(join(dir, 'cv.md'), '# Synthetic Candidate\nWrites reliable software.\n');
    writeFileSync(join(dir, 'config', 'profile.yml'), 'language:\n  output: en\n');
    writeFileSync(join(dir, 'modes', '_profile.md'), 'Synthetic profile: engineering roles.\n');
    const log = join(dir, 'requests.txt');
    const preload = join(dir, 'preload.mjs');
    writeFileSync(preload, `import { writeFileSync, writeSync } from 'node:fs';
const exit = process.exit;
process.exit = (code) => { writeSync(2, 'process.exit called with ' + code + '\\n'); exit(${passExit ? 'code' : '99'}); };
const requests = [];
const reply = [
  JSON.stringify({ message: { content: 'Synthetic evaluation.' }, done: false }),
  JSON.stringify({ done: true, done_reason: 'stop', prompt_eval_count: 10, eval_count: 5 }),
].join('\\n') + '\\n';
globalThis.fetch = async (input, init = {}) => {
  const path = new URL(String(input)).pathname;
  requests.push((init.method ?? 'GET') + ' ' + path);
  if (path === '/api/tags') return new Response('{"models":[]}', { status: 200 });
  return new Response(reply, { status: 200, headers: { 'content-type': 'application/x-ndjson' } });
};
process.on('exit', () => writeFileSync(${JSON.stringify(log)}, requests.join('\\n')));
`);
    // Only the fixture above: no user override, .env, proxy or Ollama setting
    // from the developer's shell reaches the run.
    const childEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !/^(CAREER_OPS_|OLLAMA_|DOTENV_|NODE_OPTIONS$|NODE_PATH$|HTTPS?_PROXY$|ALL_PROXY$)/i.test(key)));
    // DOTENV_CONFIG_QUIET keeps dotenv's own banner out of the stderr checks.
    Object.assign(childEnv, { CAREER_OPS_ROOT: dir, OLLAMA_TIMEOUT_MS: '10000', DOTENV_CONFIG_QUIET: 'true' }, env);
    const result = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, join(ROOT, 'ollama-eval.mjs'),
      '--url', URL_BASE, '--model', 'synthetic-test', '--no-save', 'Synthetic JD: build reliable software.'],
    { cwd: dir, encoding: 'utf8', timeout: 60000, env: childEnv });
    let requests = [];
    try { requests = readFileSync(log, 'utf8').split('\n').filter(Boolean); } catch { /* the run never exited */ }
    return { ...result, requests };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('an over-budget prompt exits 1 before the chat request, naming OLLAMA_NUM_CTX', () => {
  const result = runEval({ env: { OLLAMA_NUM_CTX: '1000' }, passExit: true });
  assert.equal(result.status, 1, describeSpawn(result));
  assert.deepEqual(result.requests, ['GET /api/tags'], describeSpawn(result));
  assert.match(result.stderr, /OLLAMA_NUM_CTX is 1000; set it to at least \d+/, describeSpawn(result));
  assert.doesNotMatch(result.stdout, /Calling Ollama/, describeSpawn(result));
});

test('the size it prints is enough: that window reaches the chat request', () => {
  const stopped = runEval({ env: { OLLAMA_NUM_CTX: '1000' }, passExit: true });
  const needed = Number(stopped.stderr.match(/set it to at least (\d+)/)?.[1]);
  assert.ok(Number.isSafeInteger(needed), describeSpawn(stopped));
  const result = runEval({ env: { OLLAMA_NUM_CTX: String(needed) } });
  assert.equal(result.status, 0, describeSpawn(result));
  assert.deepEqual(result.requests, ['GET /api/tags', 'POST /api/chat'], describeSpawn(result));
});
