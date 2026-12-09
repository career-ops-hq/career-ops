// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// WeRecruit provider (WeRecruit career sites, France). Single-company ATS
// adapter for `tracked_companies:`. Auto-detects
// `https://careers.werecruit.io/[<lang>/]<tenant>` career-site URLs.
//
// A tenant's home page embeds the whole offer list as a JSON array,
// `window.allOffers = [...]` (title per language, place, contract, publication
// date, canonical offer URL, id), so a scan is one page request. The list has
// no description; the postings themselves are not fetched.

import { coerceId } from './_ids.mjs';
import { employmentTypeField } from './_employment-type.mjs';
import { fetchTextWithRetry } from './_http.mjs';

const HOST = 'careers.werecruit.io';
const TENANT_RE = /^[a-z0-9][a-z0-9-]*$/;
const LANG_RE = /^[a-z]{2}(?:-[a-z]{2})?$/i;
const MARKER_RE = /window\.allOffers\s*=\s*\[/;

/**
 * Resolve the tenant from an entry (`api` first, then `careers_url`).
 * Accepts `/<lang>/<tenant>[/...]` and a bare `/<tenant>`.
 * @param {any} entry
 * @returns {string | null}
 */
function resolveTenant(entry) {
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
    const parts = parsed.pathname.split('/').filter(Boolean);
    // A lone language segment ("/en") names no tenant.
    if (parts.length === 1 && LANG_RE.test(parts[0])) continue;
    const tenant = (parts.length > 1 && LANG_RE.test(parts[0]) ? parts[1] : parts[0])?.toLowerCase();
    if (tenant && TENANT_RE.test(tenant)) return tenant;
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
 * Pull the `window.allOffers` array out of a tenant page. Throws when the
 * marker is absent or the array does not parse: that is a markup change, not
 * an empty board (an empty board carries `window.allOffers = []`).
 * Exported for unit tests.
 * @param {string} html
 * @returns {any[]}
 */
export function extractAllOffers(html) {
  const m = typeof html === 'string' ? MARKER_RE.exec(html) : null;
  if (!m) throw new Error('werecruit: page carries no window.allOffers list — the page markup changed');
  const start = m.index + m[0].length - 1;
  let depth = 0;
  let inString = false;
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '[') depth++;
    else if (c === ']' && --depth === 0) {
      let rows;
      try {
        rows = JSON.parse(html.slice(start, i + 1));
      } catch {
        throw new Error('werecruit: window.allOffers is not valid JSON — the page markup changed');
      }
      if (!Array.isArray(rows)) throw new Error('werecruit: window.allOffers is not a list');
      return rows;
    }
  }
  throw new Error('werecruit: window.allOffers list is not closed — the page markup changed');
}

/**
 * Map the embedded offers to jobs. Exported for unit tests.
 * @param {any[]} rows
 * @param {string} tenant
 * @param {string} company
 */
export function parseWeRecruitOffers(rows, tenant, company) {
  const out = [];
  const seen = new Set();
  for (const o of rows) {
    if (!o || typeof o !== 'object') continue;
    let url = '';
    try {
      const u = new URL(str(o.Url));
      if (u.protocol === 'https:' && u.hostname.toLowerCase() === HOST && !u.username) url = u.href;
    } catch { /* unusable link: drop the row */ }
    const slug = str(o.Slug) || url.split('/').pop() || '';
    // A tenant's standing "spontaneous application" page is not a posting.
    if (!url || /^(?:spontaneous-application|candidature-spontanee)/i.test(slug) || seen.has(url)) continue;
    const titles = o.Title && typeof o.Title === 'object' ? o.Title : {};
    const title = str(o.TitleTranslated) || str(titles[str(o.DefaultLanguage).toLowerCase()]) || str(Object.values(titles)[0]);
    if (!title) continue;
    seen.add(url);
    const place = [o.Address_City, o.Address_Region, o.Address_State].map(str).filter(Boolean).join(', ');
    const postedAt = toEpochMs(o.PublicationStartDate);
    const id = coerceId(o.Id);
    const language = str(o.DefaultLanguage);
    out.push({
      title,
      url,
      company,
      location: place,
      ...(place ? { locations: [place] } : {}),
      ...(postedAt !== undefined ? { postedAt } : {}),
      ...(language ? { language } : {}),
      ...(typeof o.Time === 'string' ? employmentTypeField(`${o.Time} time`) : {}),
      ...(id && id === String(o.Id) ? { listingIdentity: { ats_provider: 'werecruit', board_slug: tenant, posting_id: id } } : {}),
    });
  }
  return out;
}

/** @type {Provider} */
export default {
  id: 'werecruit',

  detect(entry) {
    const tenant = resolveTenant(entry);
    return tenant ? { url: `https://${HOST}/en/${tenant}` } : null;
  },

  async fetch(entry, ctx) {
    const tenant = resolveTenant(entry);
    if (!tenant) throw new Error(`werecruit: cannot derive a careers.werecruit.io tenant for ${entry?.name}`);
    const html = await fetchTextWithRetry(ctx, `https://${HOST}/en/${tenant}`, {
      redirect: 'error',
      headers: { accept: 'text/html' },
    });
    return parseWeRecruitOffers(extractAllOffers(html), tenant, entry.name);
  },
};
