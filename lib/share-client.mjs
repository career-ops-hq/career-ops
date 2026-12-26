// @ts-check
/**
 * share-client.mjs: send the job boards a user chose to share to career-ops.org.
 *
 * Only after the user's yes (modes/scan.md, "Share suggestion"), and only board
 * addresses: each line is read again with parseBoardUrl and only its canonical
 * careers_url leaves the computer. No name, no file, no install id. One request per
 * 200 boards, 4 seconds each, no retry. Whatever goes wrong (404, paused, 429, a 5xx,
 * an answer that is not the contract, no answer), the result is "not sent" with its
 * reason and the caller keeps the local list and offers the pull request instead.
 *
 * Contract (product-ops spec, 2026-12-15): POST {"boards": [url, …]} →
 * 200 {"results": [{"board", "status": "known"|"saved"|"unreadable"|"not_accepted", "name"?}]}
 * or 200 {"paused": true}.
 */

import { parseBoardUrl } from '../seeds/employers-import.mjs';

/** Where shared boards go. CAREER_OPS_SHARE_ENDPOINT overrides it (tests, a local server). */
export const SHARE_ENDPOINT = 'https://career-ops.org/api/v1/companies';
export const SHARE_BATCH = 200;
export const SHARE_TIMEOUT_MS = 4000;
const STATUSES = ['saved', 'known', 'unreadable', 'not_accepted'];

/**
 * The canonical board addresses of these lines, without duplicates; lines that are
 * not a board address are dropped.
 * @param {string[]} lines
 * @returns {string[]}
 */
export function boardsToSend(lines) {
  const out = new Set();
  for (const raw of lines) {
    const line = String(raw ?? '').trim();
    if (!/^https?:\/\//i.test(line)) continue;
    const coords = parseBoardUrl(line);
    if (coords && !('error' in coords) && coords.careers_url) out.add(coords.careers_url);
  }
  return [...out].sort();
}

/**
 * Send the boards. Never throws.
 * @param {string[]} boards canonical board addresses (boardsToSend)
 * @param {{endpoint?: string, fetchImpl?: typeof fetch, timeoutMs?: number}} [opts]
 * @returns {Promise<{endpoint: string, sent: number, counts: Record<string, number>, ok: boolean, reason?: string}>}
 */
export async function shareBoards(boards, { endpoint = process.env.CAREER_OPS_SHARE_ENDPOINT || SHARE_ENDPOINT, fetchImpl = fetch, timeoutMs = SHARE_TIMEOUT_MS } = {}) {
  /** @type {Record<string, number>} */
  const counts = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  let sent = 0;
  for (let i = 0; i < boards.length; i += SHARE_BATCH) {
    const batch = boards.slice(i, i + SHARE_BATCH);
    let res;
    try {
      res = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ boards: batch }),
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
      });
    } catch (err) {
      const e = /** @type {any} */ (err);
      const reason = e?.name === 'TimeoutError' || e?.name === 'AbortError' ? `no answer in ${timeoutMs / 1000} s` : 'not reachable';
      return { endpoint, sent, counts, ok: false, reason };
    }
    if (!res.ok) return { endpoint, sent, counts, ok: false, reason: `HTTP ${res.status}` };
    /** @type {any} */
    let body;
    try { body = await res.json(); } catch { return { endpoint, sent, counts, ok: false, reason: 'the answer was not JSON' }; }
    if (body?.paused === true) return { endpoint, sent, counts, ok: false, reason: 'paused' };
    const wanted = new Set(batch);
    const results = Array.isArray(body?.results) ? body.results : null;
    // One result for each board sent, no more and no fewer: a short or repeated answer is not
    // counted as shared.
    if (!results || results.length !== wanted.size || new Set(results.map((r) => r?.board)).size !== results.length
      || !results.every((r) => r && wanted.has(r.board) && STATUSES.includes(r.status))) {
      return { endpoint, sent, counts, ok: false, reason: 'the answer did not follow the contract' };
    }
    for (const r of results) counts[r.status] += 1;
    sent += batch.length;
  }
  return { endpoint, sent, counts, ok: true };
}

/**
 * The receipt lines for the user.
 * @param {Awaited<ReturnType<typeof shareBoards>>} r
 * @param {{listPath: string}} opts
 * @returns {string[]}
 */
export function shareReceipt(r, { listPath }) {
  const host = (() => { try { return new URL(r.endpoint).host; } catch { return r.endpoint; } })();
  const lines = [];
  if (r.sent > 0) {
    const c = r.counts;
    lines.push(`Sent ${r.sent} board address${r.sent === 1 ? '' : 'es'} to ${host}: ${c.saved} saved for review, ${c.known} already known, ${c.unreadable + c.not_accepted} not taken.`);
  }
  if (!r.ok) {
    lines.push(`${r.sent > 0 ? 'The rest were not sent' : 'Not sent'} (${host}: ${r.reason}). Your list stays in ${listPath}; you can share it by pull request: employers/README.md#share-a-company-you-know`);
  }
  return lines;
}
