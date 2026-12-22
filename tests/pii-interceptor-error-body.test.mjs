// tests/pii-interceptor-error-body.test.mjs — in redact mode an error reply
// keeps the placeholder the provider echoed; only a successful reply is
// rehydrated.
//
// Redact mode (PRIVACY_REDACT=1) swaps each configured value for a placeholder
// on the way out and puts the value back in the reply. It did that for error
// replies too. Callers decide on an error body: OpenRouter reads daily-quota
// wording in a 429 and drops a model whose error says "HTTP 403". With the
// value restored, a protected value's own words could stop a batch or
// blacklist a working model, and the value was printed into the error message
// and batch logs.
//
// fetch() is scripted, so no network is used. The privacy config lives in a
// throwaway data root that stays in place for the whole file, because the
// guard memoizes the config it reads first.
import { pass, fail } from './helpers.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CHAT_URL = 'https://openrouter.ai/api/v1/chat/completions';
// The privacy guard resolves its data root when it is first loaded, so the
// data root and the environment are in place before any module under test is
// imported. Its two configured values happen to read like the provider's own
// error wording: with a value restored, the reply would carry that wording.
const QUOTA_VALUE = 'Free Model Daily Quota Group';
const FORBIDDEN_VALUE = 'HTTP 403 Partners';
const MODEL = 'acme/model:free';

const DATA_ROOT = mkdtempSync(join(tmpdir(), 'career-ops-error-body-'));
mkdirSync(join(DATA_ROOT, 'config'), { recursive: true });
writeFileSync(join(DATA_ROOT, 'config', 'privacy.yml'), [
  'enabled: true',
  'auto_detect:',
  '  email: false',
  '  phone: false',
  'protected:',
  '  custom:',
  `    - "${QUOTA_VALUE}"`,
  `    - "${FORBIDDEN_VALUE}"`,
  '',
].join('\n'));

const ENV_NAMES = ['CAREER_OPS_ROOT', 'CAREER_OPS_DATA_DIR', 'CAREER_OPS_MODEL', 'OPENROUTER_API_KEY', 'PRIVACY_REDACT'];
const previousEnv = Object.fromEntries(ENV_NAMES.map((n) => [n, process.env[n]]));
process.env.CAREER_OPS_ROOT = DATA_ROOT;
delete process.env.CAREER_OPS_DATA_DIR;
delete process.env.CAREER_OPS_MODEL;
process.env.OPENROUTER_API_KEY = 'test-key';
process.env.PRIVACY_REDACT = '1';

// The interceptor wraps whatever global fetch is present when it is first
// installed, and only once. `node test-all.mjs --jobs 1` runs every suite in
// one process, so an earlier suite may already have installed it over the real
// fetch and loaded the privacy config from another data root. The install
// marker is cleared here and the interceptor installed again over the scripted
// provider below, and the default guard is reloaded from this file's data
// root; all three are restored at the end. Each runner case swaps the reply
// behind the scripted provider and records what was sent.
const INSTALLED = Symbol.for('career-ops.pii-interceptor.installed');
const previousInstall = globalThis[INSTALLED];
delete globalThis[INSTALLED];
let reply = null;
let sentBody = '';
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (String(url).endsWith('/models')) {
    return new Response(JSON.stringify({ data: [{ id: MODEL, pricing: { prompt: '0', completion: '0' } }] }), { status: 200 });
  }
  sentBody = String(init?.body ?? '');
  return reply(init);
};

const { wrapFetch, installPiiInterceptor } = await import('../lib/pii-interceptor.mjs');
const { PrivacyGuard, resetDefaultGuard } = await import('../lib/privacy-guard.mjs');
installPiiInterceptor();
resetDefaultGuard();

const ok = async (name, fn) => { try { await fn(); pass(name); } catch (e) { fail(`${name} — ${e.message}`); } };

/** The placeholder the interceptor put in a request body. */
const placeholderIn = (body) => String(body).match(/\{\{PRIVACY_REDACTED_\d+\}\}/)?.[0] ?? '';

console.log('\npii-interceptor — an error reply keeps its placeholder');

const NAME = 'Jordan Placeholder';
const guard = new PrivacyGuard({ values: [NAME] });

/** A redacting fetch whose provider echoes the request's placeholder with `status`. */
function echoing(status, shape = (token) => `{"error":{"message":"echo: ${token}"}}`) {
  let sent = '';
  const redacting = wrapFetch(async (_input, init) => {
    sent = init.body;
    return new Response(shape(placeholderIn(init.body)), {
      status, headers: { 'content-type': 'application/json' },
    });
  }, { guard, redact: true });
  return {
    call: () => redacting(CHAT_URL, { method: 'POST', body: JSON.stringify({ prompt: `hello ${NAME}` }) }),
    sent: () => sent,
  };
}

await ok('a 429 reply keeps the placeholder in text()', async () => {
  const provider = echoing(429);
  const text = await (await provider.call()).text();
  assert.ok(!provider.sent().includes(NAME), 'the value was sent');
  assert.match(text, /echo: \{\{PRIVACY_REDACTED_\d+\}\}/);
  assert.ok(!text.includes(NAME), `the error body was rehydrated: ${text}`);
});

await ok('a 403 reply keeps the placeholder in json()', async () => {
  const body = await (await echoing(403).call()).json();
  assert.match(body.error.message, /^echo: \{\{PRIVACY_REDACTED_\d+\}\}$/);
});

await ok('a 500 reply that is not JSON keeps the placeholder', async () => {
  const text = await (await echoing(500, (token) => `upstream failed for ${token}`).call()).text();
  assert.match(text, /^upstream failed for \{\{PRIVACY_REDACTED_\d+\}\}$/);
});

await ok('a successful reply is still rehydrated in text() and json()', async () => {
  const provider = echoing(200, (token) => `{"choices":[{"message":{"content":"Hi ${token}"}}]}`);
  const text = await (await provider.call()).text();
  assert.equal(text, `{"choices":[{"message":{"content":"Hi ${NAME}"}}]}`);
  const json = await (await provider.call()).json();
  assert.equal(json.choices[0].message.content, `Hi ${NAME}`);
});

await ok('a reply with no ok flag (a test double) is treated as successful', async () => {
  const redacting = wrapFetch(async (_input, init) => ({
    text: async () => `Hi ${placeholderIn(init.body)}`,
    json: async () => ({}),
  }), { guard, redact: true });
  const res = await redacting(CHAT_URL, { method: 'POST', body: JSON.stringify({ prompt: `hello ${NAME}` }) });
  assert.equal(await res.text(), `Hi ${NAME}`);
});

console.log('\nopenrouter-runner — error decisions read the provider\'s own words');

/** Fail when the request went out without a placeholder: the case would test nothing. */
function assertRedacted(value) {
  assert.ok(placeholderIn(sentBody), `no placeholder was sent, so redaction did not run: ${sentBody.slice(0, 200)}`);
  assert.ok(!sentBody.includes(value), 'the protected value was sent');
}

try {
  const runner = await import(`${pathToFileURL(join(ROOT, 'openrouter-runner.mjs')).href}?error-body`);

  await ok('a 429 that echoes a value worded like the daily quota does not stop the batch', async () => {
    reply = (init) => new Response(`Rate limited: ${placeholderIn(init.body)}`, { status: 429 });
    await assert.rejects(runner.callOpenRouter('system', `Write to ${QUOTA_VALUE}`), (err) => {
      assert.notEqual(err.name, 'QuotaExhaustedError', `a restored value was read as the daily quota: ${err.message}`);
      assert.ok(!err.message.includes(QUOTA_VALUE), `the error message carries the protected value: ${err.message}`);
      return true;
    });
    assertRedacted(QUOTA_VALUE);
  });

  await ok('a 500 that echoes a value containing "HTTP 403" does not blacklist the model', async () => {
    reply = (init) => new Response(`upstream error near ${placeholderIn(init.body)}`, { status: 500 });
    await assert.rejects(runner.callOpenRouter('system', `Ask ${FORBIDDEN_VALUE}`));
    assertRedacted(FORBIDDEN_VALUE);
    assert.equal(runner.blacklistedModels.has(MODEL), false, 'a restored value made a 500 read as a 403');
  });

  await ok('a real 403 still blacklists the model', async () => {
    reply = () => new Response('forbidden', { status: 403 });
    await assert.rejects(runner.callOpenRouter('system', 'plain request'));
    assert.equal(runner.blacklistedModels.has(MODEL), true);
  });
} finally {
  globalThis.fetch = realFetch;
  if (previousInstall === undefined) delete globalThis[INSTALLED];
  else globalThis[INSTALLED] = previousInstall;
  resetDefaultGuard();
  for (const n of ENV_NAMES) {
    if (previousEnv[n] === undefined) delete process.env[n];
    else process.env[n] = previousEnv[n];
  }
  rmSync(DATA_ROOT, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
