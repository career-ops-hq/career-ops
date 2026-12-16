// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Ripplehire provider — a single-company ATS adapter for `tracked_companies:`.
// Ripplehire career sites live at
// `https://<tenant>.ripplehire.com/candidate/?token=<token>&source=CAREERSITE`.
// The token in that link is the public career-site token. The page lists its
// postings by POSTing the form field `careerSiteUrlParams` (JSON: page, search,
// token, source, pagesize) to `/candidate/candidatejobsearch` and reading the
// JSON answer; this provider makes the same request. It is the one POST the
// platform's own page makes to read its list (no data is sent about anyone).
//
//   - name: Example employer
//     careers_url: https://exampleco.ripplehire.com/candidate/?token=AbCdEf0123456789&source=CAREERSITE
//
// The walk (50 jobs/page) ends only on proof the board is done
// (providers/_paginate.mjs): a short or empty page, or a page of ids already
// seen. An entry max_pages is an explicit, reported sample.
//
// A link without a `token` is not claimed: nothing can be read without it.
// The answer carries title, locations, business unit and experience but no
// description or posting date. Posting URLs are the career site's own
// `#detail/job/<id>` route.

import { fetchJsonWithRetry, sleep } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';
import { paginate, reportWalks } from './_paginate.mjs';

const HOST_RE = /^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)\.ripplehire\.com$/;
const VENDOR_LABELS = new Set(['www', 'app', 'api']);
const TOKEN_RE = /^[A-Za-z0-9]{8,64}$/;
const SOURCE_RE = /^[A-Z_]{3,30}$/;

export const PAGE_SIZE = 50;
const INTER_PAGE_DELAY_MS = 500;

/** @param {unknown} value */
function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Tenant host, career-site token and source from the entry's `careers_url` /
 * `api`; null unless the link is an https `<tenant>.ripplehire.com` URL with a
 * well-formed `token`. The origin is rebuilt from the tenant label.
 * @param {import('./_types.js').PortalEntry} entry
 * @returns {{ tenant: string, origin: string, token: string, source: string } | null}
 */
export function resolveBoard(entry) {
  for (const raw of [entry?.api, entry?.careers_url]) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    let parsed;
    try {
      parsed = new URL(raw.trim());
    } catch {
      continue;
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) continue;
    const tenant = parsed.hostname.toLowerCase().match(HOST_RE)?.[1];
    const token = parsed.searchParams.get('token') ?? '';
    if (!tenant || VENDOR_LABELS.has(tenant) || !TOKEN_RE.test(token)) continue;
    const source = parsed.searchParams.get('source') ?? '';
    return { tenant, origin: `https://${tenant}.ripplehire.com`, token, source: SOURCE_RE.test(source) ? source : 'CAREERSITE' };
  }
  return null;
}

/**
 * @param {any} item
 * @param {{ tenant: string, origin: string, token: string, source: string }} board
 * @param {string} company
 * @returns {import('./_types.js').Job | null}
 */
export function parseItem(item, board, company) {
  if (!item || typeof item !== 'object') return null;
  const title = text(item.jobTitle);
  const rawId = item.jobSeq;
  const id = typeof rawId === 'string' || typeof rawId === 'number' ? String(rawId) : '';
  const seg = id && id === id.trim() ? safeEncodeURIComponent(id) : null;
  if (!title || !seg) return null;
  /** @type {import('./_types.js').Job} */
  const job = {
    title,
    url: `${board.origin}/candidate/?token=${board.token}&lang=en&source=${board.source}#detail/job/${seg}`,
    company,
    location: text(item.locations) || text(item.jobLocation),
  };
  if (!/[\u0000-\u001f\u007f]/u.test(id)) job.listingIdentity = { ats_provider: 'ripplehire', board_slug: board.tenant, posting_id: id };
  return job;
}

/** @type {Provider} */
export default {
  id: 'ripplehire',

  detect(entry) {
    const board = resolveBoard(entry);
    return board ? { url: `${board.origin}/candidate/candidatejobsearch` } : null;
  },

  async fetch(entry, ctx) {
    const board = resolveBoard(entry);
    if (!board) throw new Error(`ripplehire: no <tenant>.ripplehire.com career link with a token in careers_url/api for ${entry?.name}`);
    const company = text(entry?.name);

    /** @param {number} page */
    const fetchPage = async (page) => {
      if (page > 0) await sleep(INTER_PAGE_DELAY_MS, ctx);
      const params = JSON.stringify({ page, search: '*:*', token: board.token, source: board.source, pagesize: PAGE_SIZE });
      const json = await fetchJsonWithRetry(ctx, `${board.origin}/candidate/candidatejobsearch`, {
        redirect: 'error',
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
        body: new URLSearchParams({ careerSiteUrlParams: params, lang: 'en' }).toString(),
        timeoutMs: 30_000,
      });
      const rows = json && typeof json === 'object' && Array.isArray(json.jobVoList) ? json.jobVoList : null;
      if (!rows) {
        const got = json && typeof json === 'object' ? Object.keys(json).join(', ') : typeof json;
        throw new Error(`ripplehire: unexpected response — expected jobVoList[], got: [${got}]`);
      }
      if (json.errorStatus && json.errorStatus !== 'success') throw new Error(`ripplehire: ${String(json.errorStatus).slice(0, 80)}`);
      /** @type {import('./_types.js').Job[]} */
      const items = [];
      for (const item of rows) {
        const job = parseItem(item, board, company);
        if (job) items.push(job);
      }
      // Progress counts every row the source returned, kept or not.
      const ids = rows.map((r, i) => (r && typeof r === 'object' && (typeof r.jobSeq === 'string' || typeof r.jobSeq === 'number') ? String(r.jobSeq) : `${page}:${i}`));
      const total = Number.isFinite(json.totalJobCount) ? json.totalJobCount : null;
      return { items, ids, next: rows.length < PAGE_SIZE ? null : page + 1, total };
    };

    const walk = await paginate(ctx, entry, { start: 0, fetchPage, idOf: (job) => job.url });
    return reportWalks(walk.items, 'ripplehire', entry?.name, [walk.truncated]);
  },
};
