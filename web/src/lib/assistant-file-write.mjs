// The assistant's confirm-gated profile and scan-target writes (/api/profile,
// /api/portals). Both routes answer `{ ok: true }` once the file is as it should be and
// a 4xx/5xx with `{ error }` when it is not, so a request that merely completed
// is not a save. `failure` is null when the route confirmed the write, and the
// reason otherwise, for the console to show instead of a silent success.

/**
 * @param {string} url
 * @param {unknown} body
 * @param {typeof fetch} [fetchFn]
 * @returns {Promise<{ failure: string } | { failure: null, data: any }>} `data` is the route's own reply.
 */
export async function requestAssistantWrite(url, body, fetchFn = fetch) {
  let response;
  try {
    response = await fetchFn(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    return { failure: "the request failed" };
  }
  const data = await response.json().catch(() => null);
  if (response.ok && data?.ok === true) return { failure: null, data };
  return { failure: typeof data?.error === "string" && data.error.trim() ? data.error : `HTTP ${response.status}` };
}

/**
 * The same, for a write whose reply says nothing more: just the failure.
 *
 * @param {string} url
 * @param {unknown} body
 * @param {typeof fetch} [fetchFn]
 * @returns {Promise<string | null>}
 */
export async function postAssistantWrite(url, body, fetchFn = fetch) {
  return (await requestAssistantWrite(url, body, fetchFn)).failure;
}
