// MiniMax chat client for the study tutor.
//
// The side panel cannot reach the API directly (no host permission for it),
// so the call goes through the service worker, which holds the API key.
// This module is pure: it builds requests and parses streams, and takes its
// transport as an argument so it can be unit-tested without a network.

export const MINIMAX_ENDPOINT = 'https://api.minimax.io/v1/chat/completions';
export const MINIMAX_MODEL = 'MiniMax-M3';

/**
 * Build the request for a streaming chat completion.
 */
export function buildChatRequest({ apiKey, messages, model = MINIMAX_MODEL, temperature = 0.3, maxTokens = 900 }) {
  if (!apiKey) throw new Error('No MiniMax API key is configured.');
  if (!Array.isArray(messages) || messages.length === 0) throw new Error('No messages to send.');
  return {
    url: MINIMAX_ENDPOINT,
    options: {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model,
        messages,
        stream: true,
        temperature,
        max_tokens: maxTokens
      })
    }
  };
}

/**
 * Parse one line of a server-sent-events stream.
 * Returns { done, delta }.
 */
export function parseSseLine(line) {
  const text = String(line || '').trim();
  if (!text) return { done: false, delta: '' };
  if (text === 'data: [DONE]') return { done: true, delta: '' };
  if (!text.startsWith('data:')) return { done: false, delta: '' };

  const payload = text.slice(5).trim();
  if (!payload) return { done: false, delta: '' };

  try {
    const parsed = JSON.parse(payload);
    const choice = parsed && parsed.choices && parsed.choices[0];
    if (!choice) return { done: false, delta: '' };
    const delta = (choice.delta && choice.delta.content) || (choice.message && choice.message.content) || '';
    return { done: false, delta: typeof delta === 'string' ? delta : '' };
  } catch (error) {
    return { done: false, delta: '' };
  }
}

/**
 * Stream a chat completion, calling onDelta with each text chunk.
 * `fetchImpl` lets tests substitute a fake transport.
 */
export async function streamChat({ apiKey, messages, model = MINIMAX_MODEL, temperature, maxTokens, onDelta, signal, fetchImpl }) {
  const doFetch = fetchImpl || fetch;
  const { url, options } = buildChatRequest({ apiKey, messages, model, temperature, maxTokens });
  const response = await doFetch(url, options);
  if (!response.ok) {
    let detail = '';
    try {
      detail = (await response.text()).slice(0, 300);
    } catch (error) {
      detail = '';
    }
    throw new Error(`MiniMax request failed (${response.status}). ${detail}`);
  }
  if (!response.body) throw new Error('MiniMax returned an empty response body.');

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let full = '';
  let finished = false;

  while (!finished) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split('\n');
    buffer = parts.pop() || '';
    for (const part of parts) {
      const parsed = parseSseLine(part);
      if (parsed.done) {
        finished = true;
        break;
      }
      if (parsed.delta) {
        full += parsed.delta;
        if (onDelta) onDelta(parsed.delta, full);
      }
    }
  }

  if (buffer && !finished) {
    const parsed = parseSseLine(buffer);
    if (parsed.delta) {
      full += parsed.delta;
      if (onDelta) onDelta(parsed.delta, full);
    }
  }

  return full;
}
