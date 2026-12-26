// tests/llm-outbound-bypass-guards.test.mjs — regression tests for percent-encoded
// path hints, duplicate slashes/matrix params, expanded local-loopback LLM endpoints,
// Request/URL inputs, and stale Content-Length cleanup during redaction.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CATEGORY, PrivacyGuard, PrivacyGuardError } from '../lib/privacy-guard.mjs';
import { assertLlmRequestAllowed, isLlmRequestUrl } from '../lib/llm-outbound.mjs';
import { wrapFetch } from '../lib/pii-interceptor.mjs';

const FAKE_EMAIL = 'candidate.test@example.com';

test('isLlmRequestUrl catches percent-encoded paths, duplicate slashes, matrix params, and all loopback forms', () => {
  const matched = [
    'https://gateway.corp/v1/chat/%63ompletions',
    'https://gateway.corp/v1/chat%2Fcompletions',
    'https://gateway.corp/v1/chat//completions',
    'https://gateway.corp/v1/messages;jsessionid=xyz',
    'https://proxy.corp/v1beta/models/gemini%3AgenerateContent',
    'http://127.0.0.2:11434/api/generate',
    'http://0.0.0.0:11434/api/generate',
    'http://[::]:11434/api/generate',
    'http://sub.localhost:1234/custom',
    'http://[::ffff:127.0.0.2]:8000/custom',
    new URL('https://gateway.corp/v1/chat/completions'),
  ];
  for (const url of matched) {
    assert.equal(isLlmRequestUrl(url), true, `expected match for ${String(url)}`);
  }

  const excluded = [
    'https://gateway.corp/v1/responses-metrics',
    'https://gateway.corp/feedback/completions-stats',
    'http://127.0.0.1:3000/v1/status',
    'https://evil-openrouter.ai.example/custom',
  ];
  for (const url of excluded) {
    assert.equal(isLlmRequestUrl(url), false, `expected non-match for ${url}`);
  }
});

test('assertLlmRequestAllowed accepts URL instances and wrapFetch preserves headers / strips stale Content-Length on redact', async () => {
  const guard = new PrivacyGuard({ values: [FAKE_EMAIL], autoDetect: { email: false, phone: false } });
  const targetUrl = new URL('https://api.openai.com/v1/responses');
  assert.equal(
    assertLlmRequestAllowed(targetUrl, JSON.stringify({ prompt: 'clean role summary' }), {
      guard,
      requireLlmHost: true,
      allowRedact: false,
    }).allowed,
    true,
  );
  assert.throws(
    () => assertLlmRequestAllowed(targetUrl, JSON.stringify({ prompt: FAKE_EMAIL }), {
      guard,
      requireLlmHost: true,
      allowRedact: false,
    }),
    (err) => err instanceof PrivacyGuardError && err.category === CATEGORY.CONFIGURED_TEXT,
  );

  let seenHeaders = null;
  let seenBody = null;
  const wrapped = wrapFetch(async (_input, init) => {
    seenHeaders = init?.headers;
    seenBody = init?.body;
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }, { guard, redact: true });

  const payload = JSON.stringify({ prompt: `Contact ${FAKE_EMAIL} directly` });
  const req = new Request('https://gateway.corp/v1/chat/%63ompletions', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(payload)),
    },
    body: payload,
  });

  await wrapped(req);
  assert.equal(seenHeaders instanceof Headers, true);
  assert.equal(seenHeaders.has('content-length'), false);
  assert.match(seenBody, /PRIVACY_REDACTED_1/);
  assert.equal(seenBody.includes(FAKE_EMAIL), false);

  function* oneShotHeaders() {
    yield ['authorization', 'Bearer test-token'];
    yield ['content-type', 'application/json'];
  }
  await wrapped('https://gateway.corp/v1/chat/completions', {
    method: 'POST',
    headers: oneShotHeaders(),
    body: payload,
  });
  assert.equal(seenHeaders instanceof Headers, true);
  assert.equal(seenHeaders.get('authorization'), 'Bearer test-token');
});
