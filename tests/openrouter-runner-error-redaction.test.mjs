// tests/openrouter-runner-error-redaction.test.mjs — an HTTP error body and an
// error event from the gateway are untrusted output, and the gateway may echo
// the request's own key in either one.
//
// openai-eval.mjs, openai-tailor.mjs and gemini-eval.mjs already redact the key
// from error text. openrouter-runner.mjs printed the first 120 characters of the
// body, then re-printed the message through the rotation loop's final
// "All ... failed. Last error: ..." wrapper, so the key reached the terminal and
// any captured batch log.
//
// fetch() is scripted, so no network is used.
//
// The data root is a throwaway that stays in place for the whole file. The
// runner's privacy guard reads config/privacy.yml from the root in effect at
// first use and memoizes it, so the root must not move between the two calls.
//
// Run:  node --test tests/openrouter-runner-error-redaction.test.mjs

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const KEY = 'sk-or-v1-secret-from-gateway-0123456789';

const DATA_ROOT = mkdtempSync(join(tmpdir(), 'career-ops-redact-'));
const ENV_NAMES = ['CAREER_OPS_ROOT', 'CAREER_OPS_DATA_DIR', 'CAREER_OPS_MODEL', 'OPENROUTER_API_KEY'];
const PREVIOUS_ENV = Object.fromEntries(ENV_NAMES.map((n) => [n, process.env[n]]));

process.env.CAREER_OPS_ROOT = DATA_ROOT;
delete process.env.CAREER_OPS_DATA_DIR;
delete process.env.CAREER_OPS_MODEL;
process.env.OPENROUTER_API_KEY = KEY;

after(() => {
  for (const n of ENV_NAMES) {
    if (PREVIOUS_ENV[n] === undefined) delete process.env[n];
    else process.env[n] = PREVIOUS_ENV[n];
  }
  rmSync(DATA_ROOT, { recursive: true, force: true });
});

async function loadRunner(label) {
  const url = `${pathToFileURL(join(ROOT, 'openrouter-runner.mjs')).href}?redact=${label}`;
  return await import(url);
}

/** A scripted fetch: `/models` lists one free model, the chat call returns `answer`. */
function scriptedFetch(answer) {
  return async (url) => {
    if (String(url).endsWith('/models')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [{ id: 'acme/model:free', pricing: { prompt: '0', completion: '0' } }] }),
      };
    }
    return answer();
  };
}

async function expectRedacted(label, answer) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = scriptedFetch(answer);
  try {
    const runner = await loadRunner(label);
    await assert.rejects(runner.callOpenRouter('system', 'user'), (err) => {
      assert.ok(!err.message.includes(KEY), `the error message leaked the key: ${err.message}`);
      assert.ok(err.message.includes('[REDACTED]'), `expected a [REDACTED] marker: ${err.message}`);
      return true;
    });
  } finally {
    globalThis.fetch = realFetch;
  }
}

test('an HTTP error body that echoes the key is redacted', async () => {
  await expectRedacted('http', () => ({
    ok: false,
    status: 401,
    text: async () => `{"error":{"message":"Incorrect API key provided: ${KEY}"}}`,
  }));
});

test('a 200 response whose error event quotes the key is redacted', async () => {
  await expectRedacted('event', () => ({
    ok: true,
    status: 200,
    json: async () => ({ error: { message: `Bad request, key ${KEY} rejected` } }),
  }));
});