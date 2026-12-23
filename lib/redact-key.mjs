/**
 * Replace every occurrence of `apiKey` in `text` with `[REDACTED]`.
 *
 * Text derived from the endpoint is untrusted output, and it is the one place a
 * request's own key can come back out: a gateway can answer 200 with an error
 * event that quotes the key, not only a non-2xx body. Redact it before printing;
 * locally generated diagnostics never contain the key.
 *
 * @param {unknown} text   value to sanitize (null/undefined become '')
 * @param {string} [apiKey] key to remove; when empty the text is returned as is
 * @returns {string}
 */
export function redactKey(text, apiKey) {
  const s = String(text ?? '');
  return apiKey ? s.split(apiKey).join('[REDACTED]') : s;
}
