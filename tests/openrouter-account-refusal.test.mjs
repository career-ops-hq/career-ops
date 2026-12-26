// A refusal of the account, or of one posting, does not put a model on the blacklist.
//
// openrouter-runner.mjs wrote every model that answered 403 to data/model-blacklist.json. OpenRouter
// also sends 403 when a budget or the key's own limit is spent, so one evaluation past a weekly limit
// listed every free model, and each later run failed without a request, also after the limit had reset.
// Three 429s from the per-minute limit on all free models did the same. With an unknown key or no
// credit, each posting tried every model.
//
// The error bodies are the ones in OpenRouter's docs (errors-and-debugging, limits) and its tutorial on
// rate limits, read 2026-12-24. No network.
// Run: node --test tests/openrouter-account-refusal.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

import { ROOT, NODE } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const MODELS = ['acme/a:free', 'borealis/b:free', 'cobalt/c:free'];
const body = (code, message, metadata) => JSON.stringify({ error: { code, message, ...(metadata && { metadata }) } });

const ACCOUNT = {
  'the key\'s own limit is spent': [403, body(403, 'Key limit exceeded (weekly limit). $5.00 of $5.00 used; resets 2026-12-28T00:00:00.000Z.', { limit_source: 'openrouter_key_limit', scope: 'key_limit' })],
  'a budget is spent': [403, body(403, 'Budget limit exceeded (weekly limit). Contact your org admin. $52.00 of $50.00 used; resets 2026-10-12T00:00:00.000Z.', { limit_source: 'openrouter_guardrail_budget' })],
  'the same without metadata': [403, body(403, 'Key limit exceeded (total limit).')],
  'the key is unknown': [401, body(401, 'User not found.')],
  'the credit is gone': [402, body(402, 'Insufficient credits. Add more credits and retry the request.')],
};
const DECLINED = {
  'moderation': [403, body(403, 'Your input was flagged', { reasons: ['violence'], flagged_input: 'kill the process', provider_name: 'Acme', model_slug: 'acme/a' })],
  'a content filter': [403, body(403, 'Blocked', { error_type: 'content_policy_violation', provider_name: 'Acme' })],
  'a guardrail': [403, body(403, 'Request blocked: prompt injection patterns detected', { patterns: ['ignore all previous instructions'] })],
  'a proxy\'s page': [403, '<html><title>Blocked</title></html>'],
  'a body that breaks off': [403, null],
};
const PER_MINUTE = [429, body(429, 'Rate limit exceeded: free-models-per-min. ', { limit_source: 'openrouter_free_tier_per_minute', provider_name: null })];
const UPSTREAM = [429, body(429, 'Provider returned error', { limit_source: 'upstream_provider_shared_pool', provider_name: 'Acme' })];
const REGION = [403, body(403, 'This model is not available in your region.')];
const TOO_BIG = [402, body(402, 'This request would exceed your available credits.', { reason: 'weight_exceeds_budget', limit_source: 'openrouter_credits' })];

const TIMEOUT = [0];

const brokenBody = () => new ReadableStream({ pull: (controller) => controller.error(new TypeError('terminated')) });

let loads = 0;
/**
 * Run `use` with a fresh copy of the runner. `answers` maps a model to the statuses it still sends, as
 * [status, body] pairs; without one it answers. The list on disk is read at import time.
 */
async function withRunner(use, { listed, pinned } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'co-or-account-'));
  // Settings of the developer's own shell, a privacy file among them, change what is sent.
  const isSetting = (name) => /^(?:CAREER_OPS_|OPENROUTER_|PRIVACY_)/i.test(name);
  const clearSettings = () => Object.keys(process.env).filter(isSetting).forEach((name) => delete process.env[name]);
  const before = Object.entries(process.env).filter(([name]) => isSetting(name));
  const { fetch, setTimeout } = globalThis;
  const file = join(dir, 'data', 'model-blacklist.json');
  try {
    if (listed) {
      mkdirSync(join(dir, 'data'));
      writeFileSync(file, JSON.stringify(listed));
    }
    clearSettings();
    Object.assign(process.env, { CAREER_OPS_ROOT: dir, OPENROUTER_API_KEY: 'test-key', ...(pinned && { CAREER_OPS_MODEL: pinned }) });
    const asked = [];
    const answers = {};
    // The pause between two models is not what is tested here.
    globalThis.setTimeout = (fn, ms, ...args) => setTimeout(fn, ms <= 3000 ? 0 : ms, ...args);
    globalThis.fetch = async (url, init) => {
      if (String(url).endsWith('/models')) return Response.json({ data: MODELS.map((id) => ({ id, pricing: { prompt: '0', completion: '0' } })) });
      const { model } = JSON.parse(init.body);
      asked.push(model);
      const [status, text] = answers[model]?.shift() ?? [200];
      if (status === 0) throw new DOMException('This operation was aborted', 'AbortError');
      return status === 200 ? Response.json({ choices: [{ message: { content: `answer from ${model}` }, finish_reason: 'stop' }] }) : new Response(text ?? brokenBody(), { status });
    };
    const runner = await import(`${pathToFileURL(join(ROOT, 'openrouter-runner.mjs')).href}?account=${loads++}`);
    await use({
      asked, answers, file,
      call: () => runner.callOpenRouter('system', 'user').then((reply) => reply.content, (error) => error),
      saved: () => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : []),
    });
  } finally {
    Object.assign(globalThis, { fetch, setTimeout });
    clearSettings();
    Object.assign(process.env, Object.fromEntries(before));
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
const everyModel = (answer, times = 1) => Object.fromEntries(MODELS.map((model) => [model, Array(times).fill(answer)]));

for (const [name, answer] of Object.entries(ACCOUNT)) {
  test(`${name}: one request, no model is blacklisted, and the next call answers`, async () => {
    await withRunner(async ({ asked, answers, call, saved }) => {
      Object.assign(answers, everyModel(answer));
      const error = await call();
      assert.equal(error.name, 'AccountRefusedError', String(error));
      assert.ok(error.message.includes(JSON.parse(answer[1]).error.message), error.message);
      assert.equal(asked.length, 1, 'every model would give the same answer');
      assert.deepEqual(saved(), []);
      for (const model of MODELS) answers[model] = [];
      assert.match(await call(), /^answer from/);
    });
  });
}

test('a pinned model reports the account the same way', async () => {
  await withRunner(async ({ answers, call }) => {
    answers['acme/paid'] = [ACCOUNT['the credit is gone'], [401, null], TOO_BIG, [402, null], [402, '']];
    assert.equal((await call()).name, 'AccountRefusedError');
    // A 401 says enough when the body breaks off.
    const lost = await call();
    assert.equal(lost.name, 'AccountRefusedError', String(lost));
    assert.match(lost.message, /\(HTTP 401\)$/);
    // One request that costs more than the balance allows says nothing about the next, smaller one.
    assert.equal((await call()).name, 'Error');
    // The body of a 402 says which of the two it is. Lost, the next posting is still tried; empty, it names no exception.
    assert.equal((await call()).name, 'Error');
    assert.equal((await call()).name, 'AccountRefusedError');
  }, { pinned: 'acme/paid' });
});

test('a declined posting goes to the next model, and the first one stays available', async () => {
  for (const [name, answer] of Object.entries(DECLINED)) {
    await withRunner(async ({ asked, answers, call, saved }) => {
      answers[MODELS[0]] = [answer];
      assert.equal(await call(), `answer from ${MODELS[1]}`, name);
      assert.deepEqual(asked, MODELS.slice(0, 2), name);
      assert.deepEqual(saved(), [], name);
    });
  }
});

test('the limit on all free models is not counted against a model, a provider\'s own limit is', async () => {
  await withRunner(async ({ answers, call, saved }) => {
    Object.assign(answers, everyModel(PER_MINUTE, 3));
    for (let i = 0; i < 3; i++) assert.match((await call()).message, /All 3 active models failed/);
    assert.deepEqual(saved(), []);
    assert.match(await call(), /^answer from/);
  });
  await withRunner(async ({ answers, call, saved }) => {
    answers[MODELS[0]] = Array(3).fill(UPSTREAM);
    Object.assign(answers, { [MODELS[1]]: Array(3).fill(PER_MINUTE), [MODELS[2]]: Array(3).fill(PER_MINUTE) });
    for (let i = 0; i < 3; i++) await call();
    assert.deepEqual(saved(), [MODELS[0]]);
  });
  // A 429 whose body breaks off can be that shared limit as well.
  await withRunner(async ({ asked, answers, call, saved }) => {
    answers[MODELS[0]] = Array(4).fill([429, null]);
    Object.assign(answers, { [MODELS[1]]: Array(4).fill(PER_MINUTE), [MODELS[2]]: Array(4).fill(PER_MINUTE) });
    for (let i = 0; i < 4; i++) await call();
    assert.equal(asked.filter((model) => model === MODELS[0]).length, 4);
    assert.deepEqual(saved(), []);
  });
  // Three in a row: a declined posting or a timeout in between starts the count again.
  for (const between of [DECLINED.moderation, TIMEOUT]) {
    await withRunner(async ({ asked, answers, call, saved }) => {
      answers[MODELS[0]] = [UPSTREAM, UPSTREAM, between, UPSTREAM];
      Object.assign(answers, { [MODELS[1]]: Array(4).fill(PER_MINUTE), [MODELS[2]]: Array(4).fill(PER_MINUTE) });
      for (let i = 0; i < 4; i++) await call();
      assert.equal(asked.filter((model) => model === MODELS[0]).length, 4);
      assert.deepEqual(saved(), []);
    });
  }
});

test('a 403 about the model itself still blacklists it', async () => {
  await withRunner(async ({ answers, call, saved }) => {
    answers[MODELS[0]] = [REGION];
    assert.equal(await call(), `answer from ${MODELS[1]}`);
    assert.deepEqual(saved(), [MODELS[0]]);
  });
});

test('when every model is on the list, the error names the file', async () => {
  await withRunner(async ({ asked, call, file }) => {
    const { message } = await call();
    assert.ok(message.includes(file), message);
    assert.deepEqual(asked, []);
  }, { listed: MODELS });
});

test('the pipeline stops at the first posting and exits 1, and so does evaluate, without a stack trace', () => {
  const dir = mkdtempSync(join(tmpdir(), 'co-or-account-cli-'));
  try {
    mkdirSync(join(dir, 'data'));
    writeFileSync(join(dir, 'cv.md'), '# Test Candidate\n');
    const rows = [1, 2, 3].map((n) => `- [ ] https://jobs.test/job-${n} | Acme | Backend Engineer ${n}`);
    writeFileSync(join(dir, 'data', 'pipeline.md'), `# Pipeline\n\n${rows.join('\n')}\n`);
    const posting = `Backend Engineer at Acme. ${'You will design, build and run our payments services in Go, and own their tests. Requirements: five years of backend work. Apply now. '.repeat(6)}`;
    const preload = join(dir, 'preload.mjs');
    writeFileSync(preload, `
      import { setHostResolver } from ${JSON.stringify(pathToFileURL(join(ROOT, 'liveness-browser.mjs')).href)};
      setHostResolver(async () => ['93.184.216.34']);
      globalThis.fetch = async (url) => {
        if (String(url).endsWith('/models')) return Response.json({ data: ${JSON.stringify(MODELS)}.map((id) => ({ id, pricing: { prompt: '0', completion: '0' } })) });
        if (String(url).endsWith('/chat/completions')) return new Response(${JSON.stringify(ACCOUNT['the key is unknown'][1])}, { status: 401 });
        return new Response(${JSON.stringify(posting)}, { headers: { 'content-type': 'text/html; charset=utf-8' } });
      };`);
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(CAREER_OPS_|OPENROUTER_|PRIVACY_|DOTENV_|NODE_OPTIONS$)/i.test(key)));
    Object.assign(env, { CAREER_OPS_ROOT: dir, OPENROUTER_API_KEY: 'test-key', CAREER_OPS_NO_PLAYWRIGHT: '1', DOTENV_CONFIG_QUIET: 'true' });
    const cli = (...args) => {
      const run = spawnSync(NODE, ['--import', pathToFileURL(preload).href, join(ROOT, 'openrouter-runner.mjs'), ...args], { cwd: dir, encoding: 'utf8', timeout: 60_000, env });
      return { run, out: run.stdout + run.stderr };
    };
    const pipeline = cli('pipeline');
    assert.equal(pipeline.out.split('[model]').length - 1, 1, pipeline.out);
    assert.match(pipeline.out, /OpenRouter refused the account or the key \(HTTP 401: User not found\.\)/);
    assert.match(pipeline.out, /Stopping pipeline/);
    assert.doesNotMatch(pipeline.out, /finished/);
    assert.equal(pipeline.run.status, 1, describeSpawn(pipeline.run));
    assert.equal(readFileSync(join(dir, 'data', 'pipeline.md'), 'utf8').split('- [ ]').length - 1, 3, 'the postings stay pending');

    const one = cli('evaluate', posting);
    assert.equal(one.run.status, 1, describeSpawn(one.run));
    assert.match(one.out, /HTTP 401: User not found/);
    assert.doesNotMatch(one.out, /^\s+at .*openrouter-runner/m);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
