// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

// onlyfy (formerly prescreen, Haufe Group) career-site provider. Target list:
// `tracked_companies:`, one entry per employer. Every tenant has a public career
// site at `<tenant>.onlyfy.jobs`, a Next.js app that server-renders the job list.
//
//   - name: Example Onlyfy Co
//     careers_url: https://exampleco.onlyfy.jobs/en
//
// The list page `https://<tenant>.onlyfy.jobs/en?page=N` carries the postings as a
// `"jobsData": { data: [...], meta: { currentPage, totalPages, itemsPerPage,
// totalItems } }` object inside the React Server Components stream
// (`self.__next_f.push([1,"..."])` script chunks). The chunks are decoded as the
// JavaScript string literals they are, joined in order, and the `jobsData` value
// is cut out of the stream by brace matching (not by a pattern over the escaped
// text). Each row has its own id, title, city, ISO `publishedAt`, position type
// and the absolute `jobAdUrl` of the posting on the same host; a row whose
// `jobAdUrl` is not an https URL on the tenant host is dropped.
//
// `detect()` claims `*.onlyfy.jobs` only. A career site that onlyfy serves on the
// employer's own domain is not claimed and not read. `/en` is used as the page
// path because the tenant root answers a 307 to the language path, and redirects
// are never followed.
//
// A page with no `jobsData` object throws (markup or stream format changed); an
// empty `data` array is an empty board. The walk ends only on proof the board is
// done (providers/_paginate.mjs): an empty or short page (fewer rows than
// `meta.itemsPerPage`), or a page of postings already seen. `meta.totalPages` /
// `totalItems` are not an end (a reported total can be clamped or stale). An entry
// `max_pages` is an explicit, reported sample; ctx.maxPages a silent probe bound.

import { fetchTextWithRetry, sleep } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { employmentTypeField } from './_employment-type.mjs';
import { paginate, reportWalks } from './_paginate.mjs';

const TENANT_HOST_RE = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.onlyfy\.jobs$/;
const INTER_PAGE_DELAY_MS = 1000; // robots.txt on the vendor hosts states Crawl-delay: 1

const CHUNK_RE = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g;

/** @param {unknown} raw @returns {string | null} the tenant subdomain, or null */
function tenantOf(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let u;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password) return null; // the port is ignored: only the hostname names the tenant
  const m = TENANT_HOST_RE.exec(u.hostname.toLowerCase().replace(/\.$/, ''));
  return m && m[1] !== 'www' ? m[1] : null;
}

/** @param {any} entry */
function resolveTenant(entry) {
  const fromApi = tenantOf(entry?.api);
  const fromCareers = tenantOf(entry?.careers_url);
  if (fromApi && fromCareers && fromApi !== fromCareers) return null;
  return fromApi ?? fromCareers;
}

/** The JSON value that starts at `start` (an opening brace), by brace matching. @param {string} text @param {number} start */
function jsonObjectAt(text, start) {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return text.slice(start, i + 1);
  }
  return null;
}

/** @param {string} value */
function toEpochMs(value) {
  if (!value) return undefined;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/**
 * Read the `jobsData` object out of a list page. Exported for unit tests.
 * @param {string} html
 * @returns {{ data: any[], meta: any }}
 */
export function readJobsData(html) {
  let stream = '';
  CHUNK_RE.lastIndex = 0;
  let m;
  while ((m = CHUNK_RE.exec(String(html ?? ''))) !== null) {
    try {
      stream += JSON.parse(m[1]);
    } catch { /* a chunk that is not a string literal is not part of the stream */ }
  }
  const at = stream.indexOf('"jobsData":{');
  const raw = at < 0 ? null : jsonObjectAt(stream, at + '"jobsData":'.length);
  let parsed;
  try {
    parsed = raw ? JSON.parse(raw) : null;
  } catch {
    parsed = null;
  }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.data)) {
    const got = parsed && typeof parsed === 'object' ? Object.keys(parsed).join(', ') : 'no jobsData object';
    throw new Error(`onlyfy: unexpected page — expected jobsData.data[], got: [${got}]`);
  }
  return { data: parsed.data, meta: parsed.meta && typeof parsed.meta === 'object' ? parsed.meta : {} };
}

/**
 * Map jobsData rows to jobs. A row without a title or a tenant-host https
 * `jobAdUrl` is dropped.
 * @param {any[]} rows
 * @param {string} tenant
 * @param {string} company
 * @returns {import('./_types.js').Job[]}
 */
export function parseRows(rows, tenant, company) {
  /** @type {import('./_types.js').Job[]} */
  const jobs = [];
  for (const row of rows) {
    if (!row || typeof row.title !== 'string' || typeof row.jobAdUrl !== 'string') continue;
    const title = decodeEntities(row.title).replace(/\s+/g, ' ').trim();
    let url;
    try {
      const u = new URL(row.jobAdUrl);
      if (u.protocol !== 'https:' || u.username || u.password || u.port || u.hostname.toLowerCase() !== `${tenant}.onlyfy.jobs`) continue;
      u.hash = '';
      url = u.href;
    } catch {
      continue;
    }
    if (!title) continue;
    const postedAt = toEpochMs(typeof row.publishedAt === 'string' ? row.publishedAt : '');
    const id = Number.isInteger(row.id) ? String(row.id) : typeof row.id === 'string' && /^\d+$/.test(row.id) ? row.id : '';
    jobs.push({
      title,
      url,
      company,
      location: typeof row.cityName === 'string' ? decodeEntities(row.cityName).trim() : '',
      ...employmentTypeField(row.positionTypeName),
      ...(postedAt !== undefined ? { postedAt } : {}),
      ...(id ? { listingIdentity: { ats_provider: 'onlyfy', board_slug: tenant, posting_id: id } } : {}),
    });
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'onlyfy',

  detect(entry) {
    const tenant = resolveTenant(entry);
    return tenant ? { url: `https://${tenant}.onlyfy.jobs/en` } : null;
  },

  async fetch(entry, ctx) {
    const tenant = resolveTenant(entry);
    if (!tenant) throw new Error(`onlyfy: expected an https <tenant>.onlyfy.jobs careers_url for ${entry?.name ?? 'entry'}`);
    const company = String(entry?.name ?? '');
    const walk = await paginate(ctx, entry, {
      start: 1,
      idOf: (job) => job.url,
      fetchPage: async (page) => {
        if (page > 1) await sleep(INTER_PAGE_DELAY_MS, ctx);
        const html = await fetchTextWithRetry(ctx, `https://${tenant}.onlyfy.jobs/en${page > 1 ? `?page=${page}` : ''}`, { redirect: 'error' });
        const { data, meta } = readJobsData(html);
        const items = parseRows(data, tenant, company);
        // Every raw row counts as progress (a dropped row is not "nothing new"):
        // by its id, else its ad url, else its content.
        const ids = data.map((r) => (r && (Number.isInteger(r.id) || typeof r.id === 'string') ? `id:${r.id}`
          : r && typeof r.jobAdUrl === 'string' ? `url:${r.jobAdUrl}` : `#${JSON.stringify(r)}`));
        const perPage = Number.isInteger(meta.itemsPerPage) && meta.itemsPerPage > 0 ? meta.itemsPerPage : 0;
        const total = Number.isInteger(meta.totalItems) && meta.totalItems >= 0 ? meta.totalItems : null;
        // The page's own raw row count decides: a short page is the board's end.
        return { items, ids, total, next: perPage && data.length < perPage ? null : page + 1 };
      },
    });
    return reportWalks(walk.items, 'onlyfy', entry?.name || tenant, [walk.truncated]);
  },
};
