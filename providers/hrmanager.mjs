// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

import { fetchJsonWithRetry } from './_http.mjs';

// HR Manager provider (Talentech group; popular with Nordic employers) — a
// single-company ATS adapter for `tracked_companies:`.
//
// Every customer has an alias, the `customer` parameter of the public vacancy
// page `https://candidate.hr-manager.net/vacancies/list.aspx?customer=<alias>`.
// The embeddable vacancy widget reads the same data from the public JobPortal
// service, which needs no login, cookie or token:
//   GET https://api.hr-manager.net/JobPortal.svc/<alias>/PositionList/json/
// The answer is `{ CustomerAlias, CustomerName, TransactionStatus, Items[] }`.
// Each item carries the title, the posting's application page, the work place,
// the department and the publish date, so a scan needs no per-posting request.
// The list holds the whole board in one response, so there is no pagination.
//
// Config: put the vacancy-page link (or a `JobPortal.svc/<alias>/...` link) in
// `careers_url` / `api`; detect() claims it. The alias is not the employer's
// domain, so a branded careers page cannot be detected: set `provider: hrmanager`
// and `customer: <alias>` (the alias is in the page source's vacancy widget).
//
// Failure answers: an unknown alias answers HTTP 200 with
// `TransactionStatus.StatusCode` 1 and no `Items`; that is thrown (with
// `status: 404`) so it never reads as an empty board. A live board with no open
// roles answers StatusCode 0 and `Items: []`.
//
// An open (spontaneous) application is listed like any other position
// (`ProjectType: "OpenApplication"`) and kept.

const API_BASE = 'https://api.hr-manager.net/JobPortal.svc';
const VACANCY_HOST_RE = /^(?:candidate|api)\.hr-manager\.net$/;
const POSTING_HOST_RE = /^[a-z0-9][a-z0-9-]*\.hr-manager\.net$/;
// An alias starts with a letter, digit or underscore, so "." / ".." never pass.
const ALIAS_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{1,59}$/;

/** @param {unknown} v */
function str(v) {
  return typeof v === 'string' ? v.trim() : '';
}

/**
 * The customer alias a vacancy-page or JobPortal link names, or null.
 * @param {unknown} raw
 * @returns {string | null}
 */
export function aliasFromUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let u;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  const host = u.hostname.replace(/\.$/, '').toLowerCase();
  if (!VACANCY_HOST_RE.test(host)) return null;
  const portal = u.pathname.match(/^\/JobPortal\.svc\/([^/]+)\/(?:PositionList|Position)(?:\/|$)/i);
  const candidate = portal ? decodeSegment(portal[1]) : u.searchParams.get('customer');
  return candidate && ALIAS_RE.test(candidate) ? candidate : null;
}

/** @param {string} seg */
function decodeSegment(seg) {
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}

/**
 * The alias for an entry: the `customer` key, else a link in `api` or `careers_url`.
 * @param {import('./_types.js').PortalEntry & { customer?: unknown }} entry
 * @returns {string | null}
 */
export function resolveAlias(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const explicit = typeof entry.customer === 'string' ? entry.customer.trim() : '';
  if (explicit) return ALIAS_RE.test(explicit) ? explicit : null;
  return aliasFromUrl(entry.api) ?? aliasFromUrl(entry.careers_url);
}

/**
 * ASP.NET date `/Date(1722941325000+0200)/` → epoch ms. The .NET minimum date
 * (year 1) and anything unparseable give undefined.
 * @param {unknown} v
 * @returns {number | undefined}
 */
export function wcfDateToEpochMs(v) {
  const m = typeof v === 'string' ? v.match(/^\/Date\((-?\d{1,16})(?:[+-]\d{4})?\)\/$/) : null;
  if (!m) return undefined;
  const ms = Number(m[1]);
  if (!Number.isFinite(ms) || ms < -2208988800000) return undefined; // before 1900
  return Number.isNaN(new Date(ms).getTime()) ? undefined : ms;
}

/**
 * The posting's application page, accepted only as https on an hr-manager.net host.
 * @param {any} item
 * @returns {string | null}
 */
function postingUrl(item) {
  for (const raw of [item?.AdvertisementUrlSecure, item?.AdvertisementUrl]) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    let u;
    try {
      u = new URL(raw.trim());
    } catch {
      continue;
    }
    if (u.protocol === 'https:' && !u.username && !u.password && !u.port && POSTING_HOST_RE.test(u.hostname.toLowerCase())) {
      return u.href;
    }
  }
  return null;
}

/**
 * Map one position to a Job, or null when it lacks a title or a usable URL.
 * @param {any} item
 * @param {string} companyName
 * @param {string} alias
 */
export function parseHrManagerItem(item, companyName, alias) {
  if (!item || typeof item !== 'object') return null;
  const title = str(item.Name);
  const url = postingUrl(item);
  if (!title || !url) return null;
  /** @type {import('./_types.js').Job} */
  const job = { title, url, company: companyName, location: str(item.WorkPlace) || str(item.DepartmentTree?.City) || str(item.Department?.City) };
  const postedAt = wcfDateToEpochMs(item.Published) ?? wcfDateToEpochMs(item.Created);
  if (postedAt !== undefined) job.postedAt = postedAt;
  const department = str(item.Department?.Name);
  if (department) job.department = department;
  const id = typeof item.Id === 'number' && Number.isSafeInteger(item.Id) && item.Id > 0 ? String(item.Id) : '';
  if (id) {
    job.listingIdentity = { ats_provider: 'hrmanager', board_slug: alias, posting_id: id };
  }
  return job;
}

/**
 * Read a PositionList answer. Throws unless it is the documented envelope.
 * @param {any} json
 * @param {string} companyName
 * @param {string} alias
 */
export function parseHrManagerResponse(json, companyName, alias) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    throw new Error(`hrmanager: unexpected response for ${alias} — expected an object, got: [${json === null ? 'null' : Array.isArray(json) ? 'array' : typeof json}]`);
  }
  const status = json.TransactionStatus;
  if (status && typeof status === 'object' && status.StatusCode !== 0) {
    const text = str(status.Description).split(/\r?\n/)[0];
    const err = new Error(`hrmanager: no usable board for alias "${alias}" (StatusCode ${status.StatusCode}${text ? `: ${text}` : ''})`);
    /** @type {any} */ (err).status = 404;
    throw err;
  }
  if (!Array.isArray(json.Items)) {
    throw new Error(`hrmanager: unexpected response for ${alias} — expected Items[], got: [${Object.keys(json).join(', ')}]`);
  }
  /** @type {import('./_types.js').Job[]} */
  const jobs = [];
  const seen = new Set();
  for (const item of json.Items) {
    const job = parseHrManagerItem(item, companyName, alias);
    if (!job || seen.has(job.url)) continue;
    seen.add(job.url);
    jobs.push(job);
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'hrmanager',

  detect(entry) {
    const alias = aliasFromUrl(entry?.api) ?? aliasFromUrl(entry?.careers_url);
    return alias ? { url: `${API_BASE}/${encodeURIComponent(alias)}/PositionList/json/` } : null;
  },

  async fetch(entry, ctx) {
    const alias = resolveAlias(entry);
    if (!alias) {
      throw new Error(`hrmanager: no customer alias for ${entry?.name} — use a candidate.hr-manager.net/vacancies/list.aspx?customer=<alias> link, or provider: hrmanager with customer: <alias>`);
    }
    const url = `${API_BASE}/${encodeURIComponent(alias)}/PositionList/json/`;
    const json = await fetchJsonWithRetry(ctx, url, { redirect: 'error' });
    return parseHrManagerResponse(json, entry.name, alias);
  },
};
