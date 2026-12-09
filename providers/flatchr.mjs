// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Flatchr provider (Flatchr recruiting software, France). Single-company ATS
// adapter for `tracked_companies:`. Auto-detects
// `https://careers.flatchr.io/[<lang>/]company/<slug>` career-site URLs.
//
// Each company's public career site is backed by one JSON document,
// `https://careers.flatchr.io/company/<slug>.json`, with every published
// vacancy embedded in `items[].vacancy` (title, descriptions, address,
// dates). One request per scan, no pagination.
//
// Learnt from the open-source `ever-jobs` project (MIT).

import { coerceId } from './_ids.mjs';
import { htmlToText } from './_html-to-text.mjs';
import { fetchJsonWithRetry } from './_http.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';

const HOST = 'careers.flatchr.io';
const SLUG_RE = /^[a-z0-9][a-z0-9_-]*$/;
const PATH_RE = /^\/(?:[a-z]{2}\/)?company\/([A-Za-z0-9_-]+)(?:\.json)?(?:\/|$)/;

/**
 * Resolve the company slug from an entry (`api` first, then `careers_url`).
 * Only the host is a trust boundary; the slug is the one path segment kept.
 * @param {any} entry
 * @returns {string | null}
 */
function resolveSlug(entry) {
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
    if (parsed.hostname.replace(/\.$/, '').toLowerCase() !== HOST) continue;
    const slug = parsed.pathname.match(PATH_RE)?.[1]?.toLowerCase();
    if (slug && SLUG_RE.test(slug)) return slug;
  }
  return null;
}

/** @param {unknown} value */
function toEpochMs(value) {
  if (!value || typeof value !== 'string') return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/** @param {unknown} v */
const str = (v) => (typeof v === 'string' ? v.trim() : '');

/**
 * Parse a Flatchr company document. Exported for unit tests.
 * @param {any} json
 * @param {string} slug
 * @param {string} company
 */
export function parseFlatchrResponse(json, slug, company) {
  const rows = json && Array.isArray(json.items) ? json.items : null;
  if (!rows) {
    const got = json && typeof json === 'object' ? Object.keys(json).join(', ') : json === null ? 'null' : typeof json;
    throw new Error(`flatchr: unexpected response for ${company} — expected items[], got: [${got}]`);
  }
  const out = [];
  for (const it of rows) {
    const v = it && typeof it === 'object' ? (it.vacancy && typeof it.vacancy === 'object' ? it.vacancy : it) : null;
    if (!v || it.published === false) continue;
    const title = htmlToText(str(v.title), { cap: 300 });
    const id = coerceId(v.id);
    const seg = safeEncodeURIComponent(str(v.slug) || id || '');
    if (!title || !seg) continue;
    const a = v.address && typeof v.address === 'object' ? v.address : {};
    const places = [a.locality ?? a.city, a.administrative_area_level_1, a.country].map(str).filter(Boolean);
    const description = htmlToText([v.description, v.mission, v.profile].filter((x) => typeof x === 'string').join(' '));
    const postedAt = toEpochMs(v.created_at ?? it.created_at);
    const reference = coerceId(v.reference);
    const language = str(v.language).replace('_', '-');
    out.push({
      title,
      url: `https://${HOST}/company/${slug}/vacancy/${seg}/`,
      company,
      location: places.join(', '),
      ...(places.length ? { locations: [places.join(', ')] } : {}),
      ...(description ? { description } : {}),
      ...(postedAt !== undefined ? { postedAt } : {}),
      ...(reference ? { requisitionId: reference } : {}),
      ...(language ? { language } : {}),
      ...(id && id === String(v.id) ? { listingIdentity: { ats_provider: 'flatchr', board_slug: slug, posting_id: id } } : {}),
    });
  }
  return out;
}

/** @type {Provider} */
export default {
  id: 'flatchr',

  detect(entry) {
    const slug = resolveSlug(entry);
    return slug ? { url: `https://${HOST}/company/${slug}.json` } : null;
  },

  async fetch(entry, ctx) {
    const slug = resolveSlug(entry);
    if (!slug) throw new Error(`flatchr: cannot derive a careers.flatchr.io company slug for ${entry?.name}`);
    const json = await fetchJsonWithRetry(ctx, `https://${HOST}/company/${slug}.json`, {
      redirect: 'error',
      headers: { accept: 'application/json' },
    });
    return parseFlatchrResponse(json, slug, entry.name);
  },
};
