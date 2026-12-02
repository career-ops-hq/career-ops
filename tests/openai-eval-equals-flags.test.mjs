// tests/openai-eval-equals-flags.test.mjs — openai-eval reads --url, --model,
// --key, --file and --posting-url in both flag spellings, and refuses an empty
// value.
//
// The argument loop matched each flag only as its own token (`--url <base>`), so
// `--url=<base>` was skipped and the request went to OPENAI_BASE_URL or the
// default api.openai.com instead of the endpoint asked for; `--model=<id>` fell
// back to OPENAI_MODEL the same way. A flag given an empty value was skipped too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listenOnSafePort } from './helpers/listen-safe-port.mjs';
import { ROOT, NODE } from './helpers.mjs';

function childEnv() {
  const env = { ...process.env };
  for (const k of ['CAREER_OPS_MAX_TOKENS', 'OPENAI_API_KEY', 'OPENAI_MODEL']) delete env[k];
  // The fallback endpoint is a closed local port, so a flag that is not read
  // shows up as a failed request instead of reaching a real provider.
  env.OPENAI_BASE_URL = 'http://127.0.0.1:9/v1';
  return env;
}

async function runAgainstMock(argsFor) {
  const requests = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      try { requests.push(JSON.parse(raw)); } catch { requests.push(null); }
      const event = (delta, finish_reason = null) => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(event({ content: 'Evaluation body.\n' }) + event({}, 'stop') + 'data: [DONE]\n\n');
    });
  });
  await listenOnSafePort(server);
  const base = `http://127.0.0.1:${server.address().port}/v1`;
  const cwd = mkdtempSync(join(tmpdir(), 'openai-eval-equals-'));
  try {
    const result = await new Promise((resolve) => {
      execFile(NODE, [join(ROOT, 'openai-eval.mjs'), ...argsFor(base)], { timeout: 30000, cwd, env: childEnv() },
        (err, stdout, stderr) => resolve({ code: err ? err.code : 0, out: (stdout ?? '') + (stderr ?? '') }));
    });
    return { ...result, body: requests.at(-1) ?? null };
  } finally {
    server.close();
    rmSync(cwd, { recursive: true, force: true });
  }
}

test('--url=<base> and --model=<id> reach the request', async () => {
  const r = await runAgainstMock((base) => [`--url=${base}`, '--model=test/model', '--no-save', 'Some job description text.']);
  assert.ok(r.body, `no request reached the --url endpoint\n${r.out.slice(-400)}`);
  assert.equal(r.body.model, 'test/model', r.out.slice(-400));
});

test('control: the space spelling still reaches the request', async () => {
  const r = await runAgainstMock((base) => ['--url', base, '--model', 'test/model', '--no-save', 'Some job description text.']);
  assert.equal(r.body?.model, 'test/model', r.out.slice(-400));
});

test('an empty, blank or missing value is refused before any request', () => {
  for (const args of [
    ['--model', '', 'JD text'], ['--model', '  ', 'JD text'], ['--url=', 'JD text'], ['JD text', '--url'],
    ['--key', '', 'JD text'], ['--posting-url=', 'JD text'], ['--file', '--no-save'],
  ]) {
    const r = spawnSync(NODE, [join(ROOT, 'openai-eval.mjs'), '--no-save', ...args], { encoding: 'utf-8', timeout: 30000, env: childEnv() });
    const flag = args.find((a) => a.startsWith('--') && a !== '--no-save').split('=')[0];
    assert.equal(r.status, 1, `${JSON.stringify(args)}: exit ${r.status}\n${r.stderr}`);
    assert.match(r.stderr, new RegExp(`${flag} requires a value`), r.stderr);
  }
});
