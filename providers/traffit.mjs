// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Traffit provider (Traffit recruitment software, popular in Poland).
// Single-company ATS adapter for `tracked_companies:`. Auto-detects
// `https://<board>.traffit.com/...` career-site URLs.
//
// Every board's public career page is fed by
// `https://<board>.traffit.com/public/an/list/?limit=100&offset=N`, a JSON
// list of the published adverts (title, location, language, start date and
// the HTML description). Pages are walked to the board's proven end
// (providers/_paginate.mjs): a short page, an empty page, or a page of only
// already-seen adverts. No page count ends the walk.
//
// Learnt from the open-source `freehire` project (MIT,
// https://github.com/strelov1/freehire).

import { paginate, reportWalks } from './_paginate.mjs';
import { coerceId } from './_ids.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { fetchJsonWithRetry } from './_http.mjs';

const HOST_RE = /^(?!(?:www|api|app|cdn\d*|knowledge|help|status)\.)[a-z0-9][a-z0-9-]*\.traffit\.com$/;
const PAGE_SIZE = 100;
const INTER_PAGE_DELAY_MS = 250;
// A 100-advert page with full descriptions is ~1 MB and can take longer than the 10 s default.
const LIST_TIMEOUT_MS = 30_000;

/**
 * Resolve the board host from an entry (`api` first, then `careers_url`).
 * @param {any} entry
 * @returns {string | null}
 */
function resolveHost(entry) {
  if (!entry || typeof entry !== 'object') return null;
  for (const raw of [entry.api, entry.careers_url]) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    let parsed;
    try {
      parsed = new URL(raw.trim());
    } catch {
      continue;
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) continue;
    const host = parsed.hostname.replace(/\.$/, '').toLowerCase();
    if (HOST_RE.test(host)) return host;
  }
  return null;
}

/** @param {unknown} v */
const str = (v) => (typeof v === 'string' ? v.trim() : '');

/**
 * Parse one page of the advert list. Exported for unit tests.
 * `rawCount` is what the source returned, before malformed rows are dropped.
 * @param {any} json
 * @param {string} host
 * @param {string} company
 * @returns {{ jobs: any[], rawCount: number }}
 */
export function parseTraffitPage(json, host, company) {
  const rows = json && Array.isArray(json.items) ? json.items : null;
  if (!rows) {
    const got = json && typeof json === 'object' ? Object.keys(json).join(', ') : json === null ? 'null' : typeof json;
    throw new Error(`traffit: unexpected response for ${company} — expected items[], got: [${got}]`);
  }
  const jobs = [];
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    const title = htmlToText(str(r.title) || str(r.name));
    let url = '';
    try {
      const u = new URL(str(r.url));
      if (u.protocol === 'https:' && u.hostname.toLowerCase() === host && !u.username) url = u.href;
    } catch { /* unusable link: drop the row */ }
    if (!title || !url) continue;
    // `job_location` is the primary place; newer adverts list theirs in `locations[]`.
    const geos = [r.job_location, ...(Array.isArray(r.locations) ? r.locations : [])].filter((g) => g && typeof g === 'object');
    const places = [...new Set(geos.map((g) => [g.locality, g.region1, g.country].map(str).filter(Boolean).join(', ')).filter(Boolean))];
    const place = places.join(' | ');
    const description = htmlToText(typeof r.description === 'string' ? r.description : '');
    const startSec = typeof r.validStart === 'number' ? r.validStart : Number(r.validStart);
    const postedAt = Number.isFinite(startSec) && startSec > 0 ? startSec * 1000 : undefined;
    const advertId = coerceId(r.advertId);
    const requisition = coerceId(r.nrRef);
    const language = str(r.language);
    jobs.push({
      title,
      url,
      company,
      location: place,
      ...(places.length ? { locations: places } : {}),
      ...(description ? { description } : {}),
      ...(postedAt !== undefined ? { postedAt } : {}),
      ...(requisition ? { requisitionId: requisition } : {}),
      ...(language ? { language } : {}),
      ...(advertId && advertId === String(r.advertId)
        ? { listingIdentity: { ats_provider: 'traffit', board_slug: host.split('.')[0], posting_id: advertId } }
        : {}),
    });
  }
  return { jobs, rawCount: rows.length };
}

/** @type {Provider} */
export default {
  id: 'traffit',

  detect(entry) {
    const host = resolveHost(entry);
    return host ? { url: `https://${host}/public/an/list/` } : null;
  },

  async fetch(entry, ctx) {
    const host = resolveHost(entry);
    if (!host) throw new Error(`traffit: cannot derive a <board>.traffit.com host for ${entry?.name}`);
    /** @param {number} offset */
    const fetchPage = async (offset) => {
      const json = await fetchJsonWithRetry(ctx, `https://${host}/public/an/list/?limit=${PAGE_SIZE}&offset=${offset}`, {
        redirect: 'error',
        timeoutMs: LIST_TIMEOUT_MS,
        headers: { accept: 'application/json' },
      });
      const { jobs: rows, rawCount } = parseTraffitPage(json, host, entry.name);
      // Progress is read from every row the source returned, kept or not, so a
      // page of malformed rows is not read as "no new adverts".
      return { rows: json.items, items: rows, next: rawCount < PAGE_SIZE ? null : offset + rawCount };
    };
    // Page one failing is a broken board, and a probe sees any rejection
    // unwrapped; a later page failing on a scan keeps what was read (partial).
    // Advert ids and URLs are keyed in separate namespaces, and a row with
    // neither is keyed by its content, so no fallback can collide with a real id.
    const walk = await paginate(ctx, entry, {
      start: 0, fetchPage, idOf: (job) => job.url, delayMs: INTER_PAGE_DELAY_MS,
      rowId: (r) => {
        const id = r && typeof r === 'object' ? coerceId(r.advertId) : '';
        if (id) return `advert:${id}`;
        const url = r && typeof r === 'object' ? str(r.url) : '';
        return url ? `url:${url}` : null;
      },
    });
    if (walk.error) console.warn(`traffit: ${entry.name} stopped at page ${walk.pages + 1}: ${/** @type {any} */ (walk.error)?.message}`);
    return reportWalks(walk.items, 'traffit', entry.name, [walk.truncated]);
  },
};
