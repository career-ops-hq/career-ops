// tests/ollama-eval-equals-flags.test.mjs — ollama-eval reads --model, --url,
// --file and --posting-url in both flag spellings, and refuses an empty value.
//
// The argument loop matched each flag only as its own token (`--model qwen3:8b`),
// so `--model=qwen3:8b` was skipped and the evaluation ran on the default model
// (llama3.3) without a word; `--url=...` fell back to the default server the
// same way. A flag given an empty value (`--model ""`) was skipped too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listenOnSafePort } from './helpers/listen-safe-port.mjs';
import { ROOT, NODE } from './helpers.mjs';

// The child gets its own empty data root, so it never reads a developer's real
// cv.md or profile, and none of their CAREER_OPS_* or OLLAMA_* settings: an
// exported CAREER_OPS_PROFILE would otherwise put their profile in the prompt.
function childEnv(dataRoot) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(CAREER_OPS_|OLLAMA_)/.test(key)));
  return { ...env, CAREER_OPS_ROOT: dataRoot, OLLAMA_BASE_URL: 'http://127.0.0.1:9', OLLAMA_NUM_CTX: '32768' };
}

async function runAgainstMock(argsFor) {
  const captured = { model: null, prompt: '' };
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      if (req.url === '/api/chat') {
        try {
          const body = JSON.parse(raw);
          captured.model = body.model;
          captured.prompt = JSON.stringify(body.messages ?? []);
        } catch { /* leave null */ }
      }
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      res.end([
        { model: 'test', message: { role: 'assistant', content: 'Evaluation.\nVERDICT: 4/5 — fit' }, done: false },
        { model: 'test', message: { role: 'assistant', content: '' }, done: true, prompt_eval_count: 1, eval_count: 1 },
      ].map((c) => JSON.stringify(c)).join('\n') + '\n');
    });
  });
  await listenOnSafePort(server);
  const cwd = mkdtempSync(join(tmpdir(), 'ollama-eval-equals-'));
  try {
    const result = await new Promise((resolve) => {
      execFile(NODE, [join(ROOT, 'ollama-eval.mjs'), ...argsFor(`http://127.0.0.1:${server.address().port}`)],
        { timeout: 30000, cwd, env: childEnv(cwd) },
        (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout: stdout ?? '', stderr: stderr ?? '' }));
    });
    return { ...result, model: captured.model, prompt: captured.prompt };
  } finally {
    server.close();
    rmSync(cwd, { recursive: true, force: true });
  }
}

test('--model=<name> and --url=<url> reach the request', async () => {
  const r = await runAgainstMock((url) => [`--url=${url}`, '--model=fixture-model', '--no-save', 'Senior Platform Engineer at Acme.']);
  assert.equal(r.model, 'fixture-model', `the request used ${JSON.stringify(r.model)}\n${r.stderr.slice(-400)}`);
});

test('--file=<path> reads the JD from that file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ollama-eval-jd-'));
  try {
    const jd = join(dir, 'jd.txt');
    writeFileSync(jd, 'Staff Data Engineer at Northwind, owns the ingestion platform.');
    const r = await runAgainstMock((url) => [`--url=${url}`, `--file=${jd}`, '--no-save']);
    assert.match(r.prompt, /Staff Data Engineer at Northwind/, `the JD file never reached the request\n${r.stderr.slice(-400)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a repeated flag keeps its last value, as the loop before these helpers did', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ollama-eval-jd-'));
  try {
    const first = join(dir, 'first.txt');
    const second = join(dir, 'second.txt');
    writeFileSync(first, 'First posting: Platform Engineer at Contoso.');
    writeFileSync(second, 'Second posting: Staff Data Engineer at Northwind.');
    const r = await runAgainstMock((url) => [`--url=${url}`, '--model=first-model', '--model', 'second-model', '--file', first, '--file', second, '--no-save']);
    assert.equal(r.model, 'second-model', r.stderr.slice(-400));
    assert.match(r.prompt, /Second posting: Staff Data Engineer at Northwind/, r.stderr.slice(-400));
    assert.doesNotMatch(r.prompt, /First posting/, 'the first --file was read in place of the second');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('control: the space spelling still reaches the request', async () => {
  const r = await runAgainstMock((url) => ['--url', url, '--model', 'fixture-model', '--no-save', 'Senior Platform Engineer at Acme.']);
  assert.equal(r.model, 'fixture-model', r.stderr.slice(-400));
});

test('an empty, blank or missing value is refused before the server is contacted', () => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'ollama-eval-equals-root-'));
  try {
    for (const args of [
      ['--model', '', 'JD text'], ['--model', '  ', 'JD text'], ['--model=', 'JD text'], ['JD text', '--model'],
      ['--url', '', 'JD text'], ['--posting-url=', 'JD text'], ['--file', '--no-save'],
      // A repeated flag: the first copy has a value, the second does not.
      ['JD text', '--model=fixture-model', '--model'],
    ]) {
      const r = spawnSync(NODE, [join(ROOT, 'ollama-eval.mjs'), '--no-save', ...args], { cwd: dataRoot, encoding: 'utf-8', timeout: 30000, env: childEnv(dataRoot) });
      const flag = args.find((a) => a.startsWith('--') && a !== '--no-save').split('=')[0];
      assert.equal(r.status, 1, `${JSON.stringify(args)}: exit ${r.status}\n${r.stderr}`);
      assert.match(r.stderr, new RegExp(`${flag} requires a value`), r.stderr);
      assert.doesNotMatch(r.stderr, /not reachable/, r.stderr);
    }
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
  }
});
