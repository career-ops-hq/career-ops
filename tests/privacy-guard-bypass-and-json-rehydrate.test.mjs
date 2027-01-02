// tests/privacy-guard-bypass-and-json-rehydrate.test.mjs
//
// Regression tests for outbound LLM privacy guard bypasses and redact-mode
// JSON round-trip corruption:
//   1. Trailing-dot FQDNs, IPv6 loopback local servers, and OpenAI Responses /
//      Gemini SSE streaming proxy paths in isLlmRequestUrl().
//   2. TypedArrays wider than 8 bits (Uint16Array, Uint32Array) and cross-realm
//      Uint8Array/Buffer views inside serializePayload() / assertSafe().
//   3. JSON-escaped strings (\uXXXX, \", \n, \/) evading raw text matching and
//      auto-detection inside JSON bodies.
//   4. Longest-first redaction so overlapping protected values never leak
//      trailing suffixes, plus safe JSON-aware response.json() rehydration when
//      protected values contain quotes, backslashes, or newlines.
//
// HERMETIC: fictional values only; no real user data or network calls.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

import { PrivacyGuard, PrivacyGuardError } from '../lib/privacy-guard.mjs';
import { assertLlmRequestAllowed, isLlmRequestUrl } from '../lib/llm-outbound.mjs';
import { wrapFetch } from '../lib/pii-interceptor.mjs';

const FAKE = Object.freeze({
  name: 'Jordan A. Placeholder',
  email: 'jordan.placeholder@example.com',
  phone: '+1 555 010 0199',
  quoted: 'Jordan "Ace"\\nPath\\\\Unit',
});

test('trailing-dot FQDNs, IPv6 loopback local endpoints, and modern streaming paths match isLlmRequestUrl', () => {
  assert.equal(isLlmRequestUrl('https://api.openai.com./v1/custom'), true);
  assert.equal(isLlmRequestUrl('https://generativelanguage.googleapis.com./v1beta/models'), true);
  assert.equal(isLlmRequestUrl('http://localhost.:11434/api/generate'), true);
  assert.equal(isLlmRequestUrl('http://[::1]:11434/api/generate'), true);
  assert.equal(isLlmRequestUrl('http://[::1]:1234/v1/chat/completions'), true);
  assert.equal(isLlmRequestUrl('http://[::1]:8000/custom'), true);
  assert.equal(isLlmRequestUrl('https://gateway.corp/v1/responses'), true);
  assert.equal(
    isLlmRequestUrl('https://proxy.corp/v1beta/models/gemini-2.5:streamGenerateContent?alt=sse'),
    true
  );

  // Unrelated trailing-dot hosts and non-matching paths still stay excluded.
  assert.equal(isLlmRequestUrl('https://boards-api.greenhouse.io./v1/boards/acme/jobs'), false);
  assert.equal(isLlmRequestUrl('https://x.example/v1/responses-metrics'), false);
});

test('TypedArrays beyond 8-bit and cross-realm Uint8Array views are inspected, never skipped as key-index JSON', () => {
  const guard = new PrivacyGuard({ values: [FAKE.email] });

  // Raw UTF-8 bytes viewed as Uint32Array (padded to 4-byte boundary).
  const raw = Buffer.from(`${FAKE.email}   `);
  const u32 = new Uint32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
  assert.throws(() => guard.assertSafe(u32), PrivacyGuardError, 'Uint32Array UTF-8 payload is blocked');

  // UTF-16 code units stored in Uint16Array.
  const u16 = Uint16Array.from(FAKE.email, (ch) => ch.charCodeAt(0));
  assert.throws(() => guard.assertSafe(u16), PrivacyGuardError, 'Uint16Array UTF-16 payload is blocked');

  // Cross-realm Uint8Array where `instanceof Uint8Array` is false in this realm.
  const crossRealm = vm.runInNewContext('Uint8Array.from(bytes)', {
    bytes: Array.from(new TextEncoder().encode(FAKE.email)),
  });
  assert.equal(crossRealm instanceof Uint8Array, false, 'precondition: cross-realm view');
  assert.throws(() => guard.assertSafe({ body: crossRealm }), PrivacyGuardError, 'cross-realm Uint8Array is blocked');

  // Clean Uint32Array payload passes.
  const cleanBytes = Buffer.from('Senior Engineer ');
  const cleanU32 = new Uint32Array(cleanBytes.buffer, cleanBytes.byteOffset, cleanBytes.byteLength / 4);
  assert.equal(guard.assertSafe(cleanU32), true);
});

test('JSON-escaped values and auto-detected emails are caught inside JSON bodies', () => {
  const guard = new PrivacyGuard({ values: [FAKE.email, 'O"Connor\\Lab'] });

  // \u0040 encodes '@', hiding both the configured email and EMAIL auto-detect from raw text search.
  const unicodeEscapedJson = '{"prompt":"Reach me at jordan.placeholder\\u0040example.com"}';
  assert.throws(() => guard.assertSafe(unicodeEscapedJson), PrivacyGuardError);

  // Quotes and backslashes serialized via JSON.stringify.
  const quotedJson = JSON.stringify({ prompt: 'Worked at O"Connor\\Lab for 3 years' });
  assert.throws(() => guard.assertSafe(quotedJson), PrivacyGuardError);

  // Auto-detect only (no configured values) still blocks \u0040-escaped email.
  const patternOnly = new PrivacyGuard({ values: [], autoDetect: { email: true } });
  assert.throws(() => patternOnly.assertSafe('{"contact":"hr\\u0040company.example"}'), PrivacyGuardError);
});

test('redact mode applies longest-first matching and rehydrates response.json() without JSON syntax corruption', async () => {
  const secretPhrase = 'Jane "Ace"\nPath\\Unit';
  const guard = new PrivacyGuard({
    values: ['Jordan', secretPhrase, 'Jordan A. Placeholder'],
    autoDetect: { email: false, phone: false },
  });

  let forwardedBody = null;
  const mockFetch = async (_url, init) => {
    forwardedBody = init?.body;
    const req = JSON.parse(forwardedBody);
    const wireReply = JSON.stringify({
      echo: req.prompt,
      nested: [req.note],
    });
    return {
      ok: true,
      text: async () => wireReply,
      json: async () => JSON.parse(wireReply),
    };
  };

  const wrapped = wrapFetch(mockFetch, { guard, redact: true });
  const response = await wrapped('https://api.openai.com./v1/responses', {
    method: 'POST',
    body: JSON.stringify({
      prompt: 'Candidate is Jordan A. Placeholder',
      note: `Ref: ${secretPhrase}`,
    }),
  });

  const sent = JSON.parse(forwardedBody);
  // Longest match replaced "Jordan A. Placeholder" wholesale rather than leaving " A. Placeholder".
  assert.equal(sent.prompt, 'Candidate is {{PRIVACY_REDACTED_1}}');
  assert.equal(sent.note, 'Ref: {{PRIVACY_REDACTED_2}}');

  // response.json() must parse wire JSON first and rehydrate values inside leaves cleanly.
  const decoded = await response.json();
  assert.equal(decoded.echo, 'Candidate is Jordan A. Placeholder');
  assert.equal(decoded.nested[0], `Ref: ${secretPhrase}`);

  // Clean preflight with JSON unicode escape for configured value only still allows redaction preview.
  const previewOk = assertLlmRequestAllowed(
    'https://api.openai.com/v1/responses',
    JSON.stringify({ prompt: 'Hello Jane "Ace"\nPath\\Unit' }),
    { guard, allowRedact: true }
  );
  assert.equal(previewOk.allowed, true);
});

test('redaction merges overlapping protected values so no suffix is left in the clear', async () => {
  const guard = new PrivacyGuard({
    values: [FAKE.name, 'Candidate is Jordan'],
    autoDetect: { email: false, phone: false },
  });
  let forwarded = null;
  const wrapped = wrapFetch(async (_url, init) => {
    forwarded = init?.body;
    const wire = JSON.stringify({ echo: JSON.parse(forwarded).prompt });
    return { ok: true, text: async () => wire, json: async () => JSON.parse(wire) };
  }, { guard, redact: true });
  const response = await wrapped('https://api.openai.com/v1/responses', {
    method: 'POST',
    body: JSON.stringify({ prompt: 'Candidate is Jordan A. Placeholder, thanks' }),
  });
  const sent = JSON.parse(forwarded).prompt;
  assert.ok(!/placeholder/i.test(sent), `suffix leaked: ${sent}`);
  assert.ok(!/Jordan/.test(sent), `prefix leaked: ${sent}`);
  assert.ok(sent.endsWith(', thanks'), sent);
  // The token stands for the whole merged span, so an echoed response restores all of it.
  assert.equal((await response.json()).echo, 'Candidate is Jordan A. Placeholder, thanks');
});

test('a duplicate JSON member holding an escaped protected number is still blocked after redaction', async () => {
  const guard = new PrivacyGuard({ values: ['Jordan Placeholder', 98765], autoDetect: { email: false, phone: false } });
  let called = false;
  const wrapped = wrapFetch(async () => {
    called = true;
    return { ok: true, text: async () => '{}', json: async () => ({}) };
  }, { guard, redact: true });
  await assert.rejects(
    wrapped('https://api.openai.com/v1/responses', {
      method: 'POST',
      body: '{"note":"\\u0039\\u0038\\u0037\\u0036\\u0035","note":"ok","prompt":"Jordan Placeholder"}',
    }),
    PrivacyGuardError,
  );
  assert.equal(called, false);
});

test('JSON redaction keeps unrelated number lexemes, whitespace and key order byte for byte', async () => {
  const guard = new PrivacyGuard({ values: ['Jordan Placeholder'], autoDetect: { email: false, phone: false } });
  let forwarded = null;
  const wrapped = wrapFetch(async (_url, init) => {
    forwarded = init?.body;
    return { ok: true, text: async () => '{}', json: async () => ({}) };
  }, { guard, redact: true });
  const body = '{ "seed": 9007199254740993, "big": 1e400, "n": 1.50, "prompt": "Jordan Placeholder says \\"hi\\"" ,"z":[ 12345678901234567890, "ok" ] }';
  await wrapped('https://api.openai.com/v1/responses', { method: 'POST', body });
  assert.equal(
    forwarded,
    '{ "seed": 9007199254740993, "big": 1e400, "n": 1.50, "prompt": "{{PRIVACY_REDACTED_1}} says \\"hi\\"" ,"z":[ 12345678901234567890, "ok" ] }',
  );
});

test('an escaped email in a JSON string is reported once, not once per decoder', () => {
  const guard = new PrivacyGuard({ values: [], autoDetect: { email: true, phone: false } });
  const findings = guard.inspect('{"contact":"hr\\u0040company.example"}');
  const total = findings.reduce((n, f) => n + f.count, 0);
  assert.equal(total, 1, JSON.stringify(findings));
});
