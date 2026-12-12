import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildChatRequest,
  MINIMAX_ENDPOINT,
  MINIMAX_MODEL,
  parseSseLine,
  streamChat
} from '../sidepanel/lib/minimax.js';

test('buildChatRequest targets the MiniMax OpenAI-compatible endpoint', () => {
  const { url, options } = buildChatRequest({
    apiKey: 'test-key',
    messages: [{ role: 'user', content: 'hi' }]
  });
  assert.equal(url, MINIMAX_ENDPOINT);
  assert.equal(url, 'https://api.minimax.io/v1/chat/completions');
  assert.equal(options.method, 'POST');
  assert.equal(options.headers.Authorization, 'Bearer test-key');
  const body = JSON.parse(options.body);
  assert.equal(body.model, MINIMAX_MODEL);
  assert.equal(body.stream, true);
  assert.deepEqual(body.messages, [{ role: 'user', content: 'hi' }]);
});

test('buildChatRequest refuses to run without an API key', () => {
  assert.throws(() => buildChatRequest({ apiKey: '', messages: [{ role: 'user', content: 'x' }] }), /API key/);
});

test('buildChatRequest refuses to run without messages', () => {
  assert.throws(() => buildChatRequest({ apiKey: 'k', messages: [] }), /messages/);
});

test('parseSseLine extracts the content delta', () => {
  const line = 'data: {"choices":[{"delta":{"content":"Hello"}}]}';
  assert.deepEqual(parseSseLine(line), { done: false, delta: 'Hello' });
});

test('parseSseLine recognises the end of stream', () => {
  assert.deepEqual(parseSseLine('data: [DONE]'), { done: true, delta: '' });
});

test('parseSseLine ignores non-data lines and bad JSON', () => {
  assert.deepEqual(parseSseLine(': keep-alive'), { done: false, delta: '' });
  assert.deepEqual(parseSseLine(''), { done: false, delta: '' });
  assert.deepEqual(parseSseLine('data: {not json'), { done: false, delta: '' });
});

test('streamChat concatenates deltas and reports progress', async () => {
  const encoder = new TextEncoder();
  const chunks = [
    'data: {"choices":[{"delta":{"content":"Hel"}}]}\n',
    'data: {"choices":[{"delta":{"content":"lo"}}]}\n',
    'data: [DONE]\n'
  ];
  const fakeFetch = async () => ({
    ok: true,
    status: 200,
    body: {
      getReader() {
        let index = 0;
        return {
          async read() {
            if (index >= chunks.length) return { done: true, value: undefined };
            const value = encoder.encode(chunks[index]);
            index += 1;
            return { done: false, value };
          }
        };
      }
    }
  });

  const seen = [];
  const full = await streamChat({
    apiKey: 'k',
    messages: [{ role: 'user', content: 'x' }],
    fetchImpl: fakeFetch,
    onDelta: (delta, accumulated) => seen.push([delta, accumulated])
  });

  assert.equal(full, 'Hello');
  assert.deepEqual(seen, [['Hel', 'Hel'], ['lo', 'Hello']]);
});

test('streamChat surfaces HTTP errors with the status code', async () => {
  const fakeFetch = async () => ({
    ok: false,
    status: 401,
    text: async () => 'unauthorized'
  });
  await assert.rejects(
    () => streamChat({ apiKey: 'k', messages: [{ role: 'user', content: 'x' }], fetchImpl: fakeFetch }),
    /401/
  );
});
