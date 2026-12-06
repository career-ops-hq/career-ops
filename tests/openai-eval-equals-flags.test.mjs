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
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listenOnSafePort } from './helpers/listen-safe-port.mjs';
import { ROOT, NODE } from './helpers.mjs';

// The child gets its own empty data root, so it never reads a developer's real
// cv.md or profile, and none of their CAREER_OPS_* or OPENAI_* settings.
function childEnv(dataRoot) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(CAREER_OPS_|OPENAI_)/.test(key)));
  // The fallback endpoint is a closed local port, so a flag that is not read
  // shows up as a failed request instead of reaching a real provider.
  return { ...env, CAREER_OPS_ROOT: dataRoot, OPENAI_BASE_URL: 'http://127.0.0.1:9/v1' };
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
      execFile(NODE, [join(ROOT, 'openai-eval.mjs'), ...argsFor(base, cwd)], { timeout: 30000, cwd, env: childEnv(cwd) },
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

test('--file=<path> reads the JD from that file', async () => {
  const r = await runAgainstMock((base, dir) => {
    const jd = join(dir, 'jd.txt');
    writeFileSync(jd, 'Staff Data Engineer at Northwind, owns the ingestion platform.');
    return [`--url=${base}`, '--model=test/model', `--file=${jd}`, '--no-save'];
  });
  assert.ok(r.body, `no request reached the --url endpoint\n${r.out.slice(-400)}`);
  assert.match(JSON.stringify(r.body.messages ?? []), /Staff Data Engineer at Northwind/, `the JD file never reached the request\n${r.out.slice(-400)}`);
});

test('a repeated flag keeps its last value, as the loop before these helpers did', async () => {
  const r = await runAgainstMock((base, dir) => {
    const first = join(dir, 'first.txt');
    const second = join(dir, 'second.txt');
    writeFileSync(first, 'First posting: Platform Engineer at Contoso.');
    writeFileSync(second, 'Second posting: Staff Data Engineer at Northwind.');
    return [`--url=${base}`, '--model=first/model', '--model', 'second/model', '--file', first, '--file', second, '--no-save'];
  });
  assert.equal(r.body?.model, 'second/model', r.out.slice(-400));
  const sent = JSON.stringify(r.body?.messages ?? []);
  assert.match(sent, /Second posting: Staff Data Engineer at Northwind/, r.out.slice(-400));
  assert.doesNotMatch(sent, /First posting/, 'the first --file was read in place of the second');
});

test('control: the space spelling still reaches the request', async () => {
  const r = await runAgainstMock((base) => ['--url', base, '--model', 'test/model', '--no-save', 'Some job description text.']);
  assert.equal(r.body?.model, 'test/model', r.out.slice(-400));
});

test('an empty, blank or missing value is refused before any request', () => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'openai-eval-equals-root-'));
  try {
    for (const args of [
      ['--model', '', 'JD text'], ['--model', '  ', 'JD text'], ['--url=', 'JD text'], ['JD text', '--url'],
      ['--key', '', 'JD text'], ['--posting-url=', 'JD text'], ['--file', '--no-save'],
      // A repeated flag: the first copy has a value, the second does not.
      ['JD text', '--model=test/model', '--model'],
    ]) {
      const r = spawnSync(NODE, [join(ROOT, 'openai-eval.mjs'), '--no-save', ...args], { cwd: dataRoot, encoding: 'utf-8', timeout: 30000, env: childEnv(dataRoot) });
      const flag = args.find((a) => a.startsWith('--') && a !== '--no-save').split('=')[0];
      assert.equal(r.status, 1, `${JSON.stringify(args)}: exit ${r.status}\n${r.stderr}`);
      assert.match(r.stderr, new RegExp(`${flag} requires a value`), r.stderr);
    }
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
  }
});
