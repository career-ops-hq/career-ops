// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// Tenstreet (Driver Pulse) provider (→ tracked_companies:). A carrier's public
// Driver Pulse page lists its open driver jobs on one server-rendered page:
//
//   GET https://pulse.tenstreet.com/share_app_index.php?company_id=<n>
//
// The carrier name sits in `#carrier_detail_company_name`; every posting is a
// block whose `onclick` opens
// `share_app_show_active_jobs.php?active_job_id=<id>&company_id=<n>&portal_user_id=0`
// and whose first `<div>` holds the title. The page carries no location and
// only a pay teaser, so `location` is empty and no `description` is set. An
// unknown company answers a plain "Not an active company" body, which is a
// throw; a known company with no job blocks is an empty board.
//
// Detection: a `https://pulse.tenstreet.com/...?company_id=<n>` URL. The host
// is a fixed literal; only the numeric company id is taken from the entry.

import { decodeEntities } from './_html-entities.mjs';
import { fetchTextWithRetry } from './_http.mjs';

const ORIGIN = 'https://pulse.tenstreet.com';
const ID_RE = /^\d{1,12}$/;

/** @param {unknown} raw @returns {string | null} the numeric company id in a pulse URL, or null */
function companyIdFromUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let parsed;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
  if (parsed.hostname.replace(/\.$/, '').toLowerCase() !== 'pulse.tenstreet.com') return null;
  const id = parsed.searchParams.get('company_id');
  return id && ID_RE.test(id) ? id : null;
}

/** @param {any} entry @returns {string | null} the numeric company id, or null */
function resolveCompanyId(entry) {
  if (!entry || typeof entry !== 'object') return null;
  for (const raw of [entry.api, entry.careers_url]) {
    const id = companyIdFromUrl(raw);
    if (id) return id;
  }
  return null;
}

/** @param {string} s */
function clean(s) {
  return decodeEntities(String(s).replace(/<[^>]*(>?)/g, (tag, close) => (close ? ' ' : tag))).replace(/\s+/g, ' ').trim();
}

/**
 * Parse a Driver Pulse company page. Exported for unit tests.
 * @param {string} html
 * @param {string} companyId
 * @returns {{ company: string, jobs: Array<{title: string, url: string, company: string, location: string}> }}
 */
export function parseTenstreetPage(html, companyId) {
  const page = typeof html === 'string' ? html : '';
  const nameMatch = page.match(/id=["']carrier_detail_company_name["'][^>]*>([\s\S]*?)</);
  const company = nameMatch ? clean(nameMatch[1]) : '';
  if (!company) {
    throw new Error(`tenstreet: company ${companyId} has no Driver Pulse page (no carrier name in the response)`);
  }
  const jobs = [];
  const seen = new Set();
  const re = /onclick="[^"]*?share_app_show_active_jobs\.php\?([^"']+)['"]/gi;
  const hits = [...page.matchAll(re)];
  hits.forEach((m, i) => {
    const q = new URLSearchParams(decodeEntities(m[1]));
    const id = q.get('active_job_id');
    if (!id || !ID_RE.test(id) || q.get('company_id') !== companyId || seen.has(id)) return;
    const end = i + 1 < hits.length ? hits[i + 1].index : page.length;
    const block = page.slice(m.index, end);
    const title = clean(block.match(/<div\b[^>]*>([^<]+)<\/div>/i)?.[1] ?? '');
    if (!title) return;
    seen.add(id);
    jobs.push({
      title,
      url: `${ORIGIN}/share_app_show_active_jobs.php?active_job_id=${id}&company_id=${companyId}&portal_user_id=0`,
      company,
      location: '',
    });
  });
  // Independent signal: posting links present (in any markup) but no card read is a markup
  // change, not an empty board. A carrier page with no posting links stays an empty board.
  if (jobs.length === 0 && /\bactive_job_id=\d+/.test(page)) {
    throw new Error(`tenstreet: company ${companyId} lists posting links but no card could be read — markup changed?`);
  }
  return { company, jobs };
}

/** @type {Provider} */
export default {
  id: 'tenstreet',

  detect(entry) {
    const id = resolveCompanyId(entry);
    return id ? { url: `${ORIGIN}/share_app_index.php?company_id=${id}` } : null;
  },

  async fetch(entry, ctx) {
    const id = resolveCompanyId(entry);
    if (!id) throw new Error(`tenstreet: cannot derive company id for ${entry?.name} — use https://pulse.tenstreet.com/share_app_index.php?company_id=<n>`);
    const html = await fetchTextWithRetry(ctx, `${ORIGIN}/share_app_index.php?company_id=${id}`, { redirect: 'error' });
    const { company, jobs } = parseTenstreetPage(html, id);
    // Prefer the portals.yml name when set, the carrier name from the page otherwise.
    return jobs.map((j) => ({ ...j, company: entry.name || company }));
  },
};
