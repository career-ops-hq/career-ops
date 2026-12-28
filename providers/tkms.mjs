// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */
import { markTruncated } from '../lib/board-truncation.mjs';

// TKMS (thyssenkrupp Marine Systems) provider — the careers app at
// jobs.tkmsgroup.com. Single-employer, but the backend is a shared job-board
// platform keyed by a `subclient` param, so the provider takes the subclient
// (and locale) from a config block for reuse if another tenant on the same
// platform ever needs it.
//
//   POST {origin}/api/filter/query
//   Content-Type: application/json
//   {"searchQuery":"","filter":{},"subclient":"tkms","locale":"en","page":0}
//   → {"jobs":[{"_geoloc":[…],"data":{id,title,city,country,state,company,
//        postingDate:"2026-07-02T22:00:00",locations:[{city,cityState,…}],…}}],
//      "page":0,"jobsPerPage":20,"nextPage":1,"totalHits":330}
//
// `page` is 0-based; `nextPage` is null on the last page. The public job page is
// {origin}/{locale}/job/{slug}/{id} — the slug is cosmetic (a stub resolves the
// same posting, verified), so we slugify the title.
//
// Detection: jobs.tkmsgroup.com is the only known host, and it carries no
// generic platform token, so detect() claims that host explicitly.

// Titles arrive HTML-escaped, so the tag strip below is not enough on its own:
// an undecoded "R&amp;D Engineer" fails the user's own title_filter positive
// "r&d" and is silently dropped, and a negative like "sales & marketing" never
// vetoes "Sales &amp; Marketing Lead". Shared decoder, same as softgarden and
// radancy (#2487, #2921).
import { decodeEntities } from './_html-entities.mjs';
import { safeEncodeURIComponent } from './_safe-url.mjs';
import { sleep } from './_http.mjs';

const MAX_PAGES = 60; // safety cap on request count (60*20 = 1200 postings)
const MAX_JOBS = 1000; // cap total postings pulled
const PAGE_DELAY_MS = 150; // polite pacing between page requests

/** @param {import('./_types.js').PortalEntry} entry */
export function resolveConfig(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const raw = entry.api || entry.careers_url || '';
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let u;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  const host = u.hostname.replace(/\.$/, '').toLowerCase();
  if (host !== 'jobs.tkmsgroup.com') return null;
  // Only the validated hostname is kept: an input port never picks the service.
  const origin = `https://${host}`;
  const block = entry.tkms && typeof entry.tkms === 'object' ? entry.tkms : {};
  const locale = typeof block.locale === 'string' ? block.locale : 'en';
  return {
    origin,
    queryApi: `${origin}/api/filter/query`,
    subclient: typeof block.subclient === 'string' ? block.subclient : 'tkms',
    locale,
  };
}

// Slugify a title for the cosmetic job-page slug (TKMS uses `_` for the
// gender marker and `-` between words; a stub slug also resolves, so exactness
// doesn't matter — we just produce a clean, hyphenated string).
/** @param {string} title */
export function slugify(title) {
  return String(title)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'job';
}

// postingDate is a naive ISO local timestamp ("2026-07-02T22:00:00"); prefer
// the epoch-seconds `postingDate_timestamp` when present.
/** @param {any} data @returns {number | undefined} */
export function parseTkmsDate(data) {
  const ts = data?.postingDate_timestamp;
  if (typeof ts === 'number' && Number.isFinite(ts)) return ts * 1000;
  const raw = data?.postingDate;
  if (typeof raw === 'string' && raw.trim()) {
    const ms = Date.parse(raw.trim() + 'Z'); // treat naive stamp as UTC for determinism
    if (Number.isFinite(ms)) return ms;
  }
  return undefined;
}

// Location: prefer the `locations` array (cityState per site), else the flat
// city/country fields. Joined with " / ", deduped.
/** @param {any} data @returns {string} */
export function tkmsLocation(data) {
  const locs = Array.isArray(data?.locations) ? data.locations : [];
  const out = [];
  for (const l of locs) {
    const s = String(l?.cityState || l?.city || '').trim();
    if (s && !out.includes(s)) out.push(s);
  }
  if (out.length) return out.join(' / ');
  const flat = [data?.city, data?.country].map((p) => String(p || '').trim()).filter(Boolean);
  return [...new Set(flat)].join(', ');
}

/**
 * Map one query response to {total, nextPage, rows}. A record without an id or
 * title is skipped.
 * @param {any} json @param {{origin:string, locale:string}} cfg
 */
export function parseQuery(json, cfg) {
  const total = typeof json?.totalHits === 'number' ? json.totalHits : null;
  const nextPage = typeof json?.nextPage === 'number' ? json.nextPage : null;
  const list = Array.isArray(json?.jobs) ? json.jobs : [];
  const rows = [];
  // cfg.locale is a trusted config segment (portals.yml `tkms.locale`, the only
  // attested value being the default "en"). encodeURIComponent here, not
  // safeEncodeURIComponent + drop: a structural char (`/`, `?`, `#`) is escaped
  // so the URL stays well-formed, and a lone surrogate — a genuine config error
  // — throws out of parseQuery loudly rather than silently dropping every
  // posting one at a time. Hoisted out of the row loop so that throw lands
  // before any row work. Same call as garena's config-derived path.
  const localeSeg = encodeURIComponent(cfg.locale);
  for (const item of list) {
    const d = item?.data;
    if (!d) continue;
    const id = d.id != null ? String(d.id) : '';
    const title = decodeEntities(String(d.title || '').replace(/<[^>]*(>?)/g, (tag, close) => (close ? ' ' : tag))).replace(/\s+/g, ' ').trim();
    if (!id || !title) continue;
    // A lone surrogate in id throws URIError out of encodeURIComponent and
    // aborts this loop; id is also the dedup key. Drop this row on a null.
    const encodedId = safeEncodeURIComponent(id);
    if (encodedId === null) continue;
    rows.push({
      id,
      title,
      url: `${cfg.origin}/${localeSeg}/job/${slugify(title)}/${encodedId}`,
      location: tkmsLocation(d),
      postedAt: parseTkmsDate(d),
    });
  }
  return { total, nextPage, rows };
}

/** Resolve the page cap: positive integer `max_pages`, else default. */
function resolveMaxPages(entry) {
  const v = entry?.max_pages;
  if (Number.isInteger(v) && v > 0) return Math.min(v, MAX_PAGES);
  return MAX_PAGES;
}

/** @type {Provider} */
export default {
  id: 'tkms',

  detect(entry) {
    if (!entry || typeof entry !== 'object') return null;
    const url = entry.api || entry.careers_url || '';
    if (typeof url !== 'string') return null;
    return resolveConfig({ api: url }) ? { url } : null;
  },

  async fetch(entry, ctx) {
    const cfg = resolveConfig(entry);
    if (!cfg) throw new Error(`tkms: cannot resolve jobs host for ${entry?.name || 'tkms'}`);

    const probeMax = Number(ctx?.maxPages) > 0 ? Math.max(1, Math.floor(Number(ctx.maxPages))) : MAX_PAGES;
    const maxPages = Math.min(resolveMaxPages(entry), probeMax);
    const jobs = [];
    const seen = new Set();
    // Either cap — the page walk or MAX_JOBS — leaves postings unread, and
    // `nextPage` says so: it is only null on the real last page.
    let atCap = maxPages > 0;

    for (let page = 0; page < maxPages; page++) {
      if (page > 0) await sleep(PAGE_DELAY_MS, ctx);
      const json = await ctx.fetchJson(cfg.queryApi, {
        method: 'POST',
        redirect: 'error',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ searchQuery: '', filter: {}, subclient: cfg.subclient, locale: cfg.locale, page }),
      });
      const { nextPage, rows } = parseQuery(json, cfg);
      if (rows.length === 0) { atCap = false; break; }

      let fresh = 0;
      // Set when the job cap stops the row loop with rows still unread on the
      // same page: on the real last page that is still a short read, even
      // though `nextPage` is null and no further page would have helped.
      let capCutPage = false;
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        fresh++;
        const job = { title: row.title, url: row.url, company: entry.name, location: row.location };
        if (typeof row.postedAt === 'number') job.postedAt = row.postedAt;
        jobs.push(job);
        if (jobs.length >= MAX_JOBS) {
          // Only rows this run has not already taken count as unread: a last
          // page of [newId, seenId] after 999 distinct postings leaves nothing
          // behind, so it is a complete read, not a job-cap cut.
          capCutPage = rows.slice(i + 1).some((r) => !seen.has(r.id));
          break;
        }
      }
      if (fresh === 0) { atCap = false; break; } // server looped / ignored page
      // The page just read says whether another one follows. Asked before the
      // job cap, so a board with exactly MAX_JOBS postings ends here as a
      // complete read instead of being marked job-cap. The cap cutting this
      // page short is the one case where the last page still leaves rows
      // unread (1,001 postings on a page of 1,001), so it stays marked.
      if (nextPage === null) { atCap = capCutPage; break; } // last page
      if (jobs.length >= MAX_JOBS) break;
    }
    // A probe (verify-portals passes maxPages) reads one page on purpose.
    if (atCap && !(Number(ctx?.maxPages) > 0)) {
      return markTruncated(jobs, jobs.length >= MAX_JOBS ? 'job-cap' : 'page-cap', { fetched: jobs.length });
    }
    return jobs;
  },
};
