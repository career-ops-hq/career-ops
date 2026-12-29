// tests/openai-tailor-equals-flags.test.mjs — openai-tailor reads --url,
// --model, --key, --jd and --report in both flag spellings, and refuses an
// empty value.
//
// The argument loop matched each flag only as its own token (`--url <base>`), so
// `--url=<base>` was skipped and the request went to OPENAI_BASE_URL or the
// default api.openai.com instead of the endpoint asked for; `--model=<id>` fell
// back to OPENAI_MODEL the same way. A flag given an empty value was skipped too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listenOnSafePort } from './helpers/listen-safe-port.mjs';
import { ROOT, NODE } from './helpers.mjs';

const HTML = '<!DOCTYPE html><html><body><h1>Test Candidate</h1></body></html>';

function makeScratch() {
  const scratch = mkdtempSync(join(tmpdir(), 'openai-tailor-equals-'));
  mkdirSync(join(scratch, 'config'), { recursive: true });
  writeFileSync(join(scratch, 'cv.md'), '# Test Candidate\n\n## Experience\n');
  writeFileSync(join(scratch, 'config', 'profile.yml'), 'candidate:\n  full_name: Test Candidate\n');
  writeFileSync(join(scratch, 'jd.txt'), 'Senior Platform Engineer at Acme. Build and run the payments APIs.');
  writeFileSync(join(scratch, 'report.md'), '# Acme: Senior Platform Engineer\n');
  return scratch;
}

function childEnv(scratch) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(OPENAI_|CAREER_OPS_)/.test(k)));
  // The fallback endpoint is a closed local port, so a flag that is not read
  // shows up as a failed request instead of reaching a real provider.
  return { ...env, CAREER_OPS_ROOT: scratch, OPENAI_BASE_URL: 'http://127.0.0.1:9/v1' };
}

async function runAgainstMock(argsFor) {
  const requests = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      try { requests.push(JSON.parse(raw)); } catch { requests.push(null); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: HTML }, finish_reason: 'stop' }] }));
    });
  });
  await listenOnSafePort(server);
  const base = `http://127.0.0.1:${server.address().port}/v1`;
  const scratch = makeScratch();
  try {
    const result = await new Promise((resolve) => {
      execFile(NODE, [join(ROOT, 'openai-tailor.mjs'), ...argsFor(base, scratch)], { cwd: scratch, timeout: 30000, env: childEnv(scratch) },
        (err, stdout, stderr) => resolve({ code: err ? err.code : 0, out: (stdout ?? '') + (stderr ?? '') }));
    });
    return { ...result, body: requests.at(-1) ?? null };
  } finally {
    server.close();
    rmSync(scratch, { recursive: true, force: true });
  }
}

test('--url=<base>, --model=<id>, --jd=<file> and --report=<file> reach the request', async () => {
  const r = await runAgainstMock((base, dir) => [
    `--url=${base}`, '--model=test/model', `--jd=${join(dir, 'jd.txt')}`, `--report=${join(dir, 'report.md')}`,
  ]);
  assert.ok(r.body, `no request reached the --url endpoint\n${r.out.slice(-400)}`);
  assert.equal(r.body.model, 'test/model', r.out.slice(-400));
});

test('control: the space spelling still reaches the request', async () => {
  const r = await runAgainstMock((base, dir) => [
    '--url', base, '--model', 'test/model', '--jd', join(dir, 'jd.txt'), '--report', join(dir, 'report.md'),
  ]);
  assert.equal(r.body?.model, 'test/model', r.out.slice(-400));
});

test('an empty, blank or missing value is refused before any request', () => {
  const scratch = makeScratch();
  try {
    const files = ['--jd', join(scratch, 'jd.txt'), '--report', join(scratch, 'report.md')];
    const jd = join(scratch, 'jd.txt');
    const report = join(scratch, 'report.md');
    for (const [flag, args] of [
      ['--model', ['--model', '', ...files]], ['--model', ['--model', '  ', ...files]],
      ['--url', ['--url=', ...files]], ['--url', [...files, '--url']], ['--key', ['--key', '', ...files]],
      ['--jd', ['--jd', '', '--report', report]], ['--report', ['--report=', '--jd', jd]],
    ]) {
      const r = spawnSync(NODE, [join(ROOT, 'openai-tailor.mjs'), ...args], { cwd: scratch, encoding: 'utf-8', timeout: 30000, env: childEnv(scratch) });
      assert.equal(r.status, 1, `${JSON.stringify(args)}: exit ${r.status}\n${r.stderr}`);
      assert.match(r.stderr, new RegExp(`${flag} requires a value`), r.stderr);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
