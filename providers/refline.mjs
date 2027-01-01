// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

import { decodeEntities } from './_html-entities.mjs';

// Refline provider — the Swiss ATS behind a large share of public-sector,
// cantonal and institutional employers here (WSL, Empa, Eawag, Zürcher
// Kantonalbank, many cantons and city administrations). Targets
// `tracked_companies:` — one entry per employer.
//
// Host pattern (tenant lives in the PATH, not the subdomain):
//   https://apply.refline.ch/<tenantId>/search.html
// The tenant id is a 4-12 digit number Refline assigns (WSL 273855, Empa
// 673276, Eawag 673277, ZKB 792841). It is read as an opaque id — the rest
// of the input path is discarded and never inspected for shape.
//
// ── Two skins, one backend ───────────────────────────────────────────────────
// (a) CLASSIC (the common case). A GET with the search form's own submit
//     parameter returns the full result table, server-rendered:
//
//       GET {origin}/{tenant}/search.html?form.buttons.query=1&lang=en
//
//     → <table class="jquery-tablesorter"> with one <tr> per posting and
//       <td class="position|workload|workplace|published">. The position cell
//       carries the permalink: {origin}/{tenant}/{jobId}/pub/{n}/index.html.
//     No pagination: every posting is in that one table (measured against
//     WSL/Empa/Eawag, 15-21 rows each).
//
// (b) SBROWSER (newer skin, e.g. ZKB). The same path serves a select2 filter
//     shell whose results load over JSON-RPC 2.0 to the SAME URL:
//
//       POST {origin}/{tenant}/search.html
//       Content-Type: application/json-rpc        <-- application/json is
//                                                     answered with the HTML
//                                                     shell, not JSON
//       {"jsonrpc":"2.0","method":"j01FormProcessor","id":"doSearch",
//        "params":{...form fields..., "j01FormHandlerName":"doSearch"}}
//
//     `params` is a bare object, NOT wrapped in an array — the array form is
//     rejected with JSON-RPC -32603. The reply is
//     {result:{content:"<rendered html>"}} carrying the same table markup, so
//     one parser serves both skins.
//
// An empty board is a first-class answer, not an error: Refline renders
// "Derzeit sind keine Stellenangebote verfügbar" / "no job offers" and no
// table (verified live on ZKB, 2026-12-13). fetch() returns [] for it.
//
// Dates: the published cell is dd.mm.yyyy in the tenant's timezone, parsed to
// epoch ms at UTC midnight. A row with an unparseable date keeps its posting
// and omits postedAt rather than dropping it.

const HOST_RE = /^[a-z0-9-]+\.refline\.ch$/;
const TENANT_RE = /^\/(\d{4,12})(?:\/|$)/;
const DATE_RE = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/;
const MAX_BYTES = 3_000_000;

/**
 * Resolve the board origin and tenant id from an entry, host-allowlisted.
 * Only the hostname is trusted; the origin is rebuilt rather than reused, so
 * a port in the input cannot survive. `api` and `careers_url` are validated in
 * turn, so an unusable `api` value (malformed, or belonging to another provider
 * on the same entry) does not hide a valid Refline careers_url.
 *
 * @param {any} entry
 * @returns {{origin: string, tenant: string} | null}
 */
export function resolveBoard(entry) {
  const fromConfig = entry?.refline?.tenant;
  const configured = fromConfig === undefined || fromConfig === null ? undefined : String(fromConfig).trim();
  if (configured !== undefined && !/^\d{4,12}$/.test(configured)) return null;
  for (const raw of [entry?.api, entry?.careers_url]) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    let url;
    try {
      url = new URL(raw.trim());
    } catch {
      continue;
    }
    if (url.protocol !== 'https:') continue;
    const hostname = url.hostname.toLowerCase();
    if (!HOST_RE.test(hostname)) continue;
    const tenant = configured ?? TENANT_RE.exec(url.pathname)?.[1];
    if (!tenant || !/^\d{4,12}$/.test(tenant)) continue;
    return { origin: `https://${hostname}`, tenant };
  }
  return null;
}

/** @param {string} origin @param {string} tenant @returns {string} */
export function searchUrl(origin, tenant) {
  return `${origin}/${tenant}/search.html?form.buttons.query=1&lang=en`;
}

/** @param {string} value @returns {string} */
function cellText(value) {
  // `(>?)` + replacer, not `<[^>]*>`: an unclosed "<" must not make the
  // strip quadratic (tests/providers/linear-tag-strip.test.mjs).
  return decodeEntities(String(value).replace(/<[^>]*(>?)/g, (tag, close) => (close ? ' ' : tag)))
    .replace(/\s+/g, ' ')
    .trim();
}

/** @param {string} value @returns {number | undefined} */
export function parsePublished(value) {
  const m = DATE_RE.exec(value.trim());
  if (!m) return undefined;
  const [, d, mo, y] = m;
  const day = Number(d);
  const month = Number(mo);
  const year = Number(y);
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  const ms = Date.UTC(year, month - 1, day);
  // Date.UTC rolls 31.02 forward into March; reject what it rewrote.
  const back = new Date(ms);
  if (back.getUTCDate() !== day || back.getUTCMonth() !== month - 1) return undefined;
  return ms;
}

/**
 * Parse the Refline result table out of a page or an RPC content fragment.
 * Tolerates a missing table (empty board) and skips malformed rows.
 *
 * @param {string} html
 * @param {string} origin
 * @param {string} company
 * @returns {import('./_types.js').Job[]}
 */
export function parseJobs(html, origin, company) {
  /** @type {import('./_types.js').Job[]} */
  const jobs = [];
  const seen = new Set();
  for (const rowMatch of String(html).matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const row = rowMatch[1];
    const anchor = /<td\b[^>]*class="[^"]*\bposition\b[^"]*"[^>]*>[\s\S]*?<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(row);
    if (!anchor) continue;

    const title = cellText(anchor[2]);
    if (!title) continue;

    let href = decodeEntities(anchor[1].trim());
    let absolute;
    try {
      absolute = new URL(href, `${origin}/`);
    } catch {
      continue;
    }
    if (absolute.protocol !== 'https:' || !HOST_RE.test(absolute.hostname.toLowerCase())) continue;
    const url = absolute.href;
    if (seen.has(url)) continue;
    seen.add(url);

    const cell = (name) => {
      const m = new RegExp(`<td\\b[^>]*class="[^"]*\\b${name}\\b[^"]*"[^>]*>([\\s\\S]*?)</td>`, 'i').exec(row);
      return m ? cellText(m[1]) : '';
    };
    const location = cell('workplace');
    const postedAt = parsePublished(cell('published'));

    /** @type {import('./_types.js').Job} */
    const job = { title, url, company, location };
    if (postedAt !== undefined) job.postedAt = postedAt;
    jobs.push(job);
  }
  return jobs;
}

/** @param {string} html @returns {boolean} */
export function isSbrowserSkin(html) {
  return /j01FormProcessor/.test(html);
}

/**
 * The newer skin's results come over JSON-RPC. The field names are the ones
 * its own form posts; the empty markers are what Refline uses to say "this
 * multi-select is unset" (omitting them returns the unfiltered shell).
 *
 * @param {string} origin @param {string} tenant @param {any} ctx
 * @returns {Promise<string>}
 */
async function fetchRenderedContent(origin, tenant, ctx) {
  const payload = {
    jsonrpc: '2.0',
    method: 'j01FormProcessor',
    id: 'doSearch',
    params: {
      searchText: '',
      'operationArea-empty-marker': '1',
      'workload-empty-marker': '1',
      'workplace-empty-marker': '1',
      'segment-empty-marker': '1',
      'locale-empty-marker': '1',
      j01FormHandlerName: 'doSearch',
    },
  };
  const body = await ctx.fetchText(`${origin}/${tenant}/search.html`, {
    method: 'POST',
    redirect: 'error',
    maxBytes: MAX_BYTES,
    headers: { 'content-type': 'application/json-rpc', accept: 'application/json' },
    body: JSON.stringify(payload),
  });
  try {
    const parsed = JSON.parse(String(body));
    const content = parsed?.result?.content;
    return typeof content === 'string' ? content : '';
  } catch {
    return '';
  }
}

/** @type {Provider} */
export default {
  id: 'refline',

  detect(entry) {
    const board = resolveBoard(entry);
    return board ? { url: searchUrl(board.origin, board.tenant) } : null;
  },

  async fetch(entry, ctx) {
    const board = resolveBoard(entry);
    if (!board) {
      throw new Error(`refline: cannot derive a Refline board URL for ${entry?.name ?? 'entry'}`);
    }
    const { origin, tenant } = board;
    const company = typeof entry?.name === 'string' ? entry.name : '';

    const html = String(await ctx.fetchText(searchUrl(origin, tenant), {
      redirect: 'error',
      maxBytes: MAX_BYTES,
      headers: { accept: 'text/html' },
    }));

    const jobs = parseJobs(html, origin, company);
    if (jobs.length || !isSbrowserSkin(html)) return jobs;

    // Newer skin: the table only exists in the JSON-RPC reply.
    const rendered = await fetchRenderedContent(origin, tenant, ctx);
    return rendered ? parseJobs(rendered, origin, company) : [];
  },
};
