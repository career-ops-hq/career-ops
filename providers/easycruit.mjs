// @ts-check
/** @typedef {import('./_types.js').Provider} Provider */

import { fetchTextWithRetry } from './_http.mjs';
import { decodeEntities } from './_html-entities.mjs';
import { hasWholeWord } from './_country.mjs';
import { employmentTypeField } from './_employment-type.mjs';

// EasyCruit provider (Norwegian ATS) — a single-company adapter for
// `tracked_companies:`.
//
// Every customer has a vacancy site at `https://<tenant>.easycruit.com/` that
// also serves the vendor's public XML export of its open vacancies,
//   GET https://<tenant>.easycruit.com/export/xml/vacancy/list.xml
// a `<VacancyList>` with one `<Vacancy id date_start date_end>` per job: its
// language `<Version>`s (title, location, region, categories) and the
// `<Department>`s it is advertised under, each with the posting page
// `<VacancyURL>`. No login, cookie or token; one request holds the whole
// board, with no pagination and no per-posting request.
//
// Config: `careers_url` / `api` = any link on `<tenant>.easycruit.com`; only
// the tenant label is read and the origin is rebuilt. The customer's own
// careers domain is never claimed: use `provider: easycruit` and a
// `<tenant>.easycruit.com` link in `api`.
//
// Failure answers: a body that is not a `<VacancyList>` document throws; a
// `<VacancyList>` without vacancies is an empty board; an unknown tenant
// answers 404. A vacancy is read in its first `<Version>` (the posting's own
// default language, whose code is set as `language`), with the place followed
// by the country name; it is advertised under its first department's page.

const HOST_RE = /^([a-z0-9](?:[a-z0-9-]{0,60}[a-z0-9])?)\.easycruit\.com$/;

/**
 * The tenant label of a `<tenant>.easycruit.com` link, or null.
 * @param {unknown} raw
 * @returns {string | null}
 */
export function tenantFromUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let u;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  const m = u.hostname.replace(/\.$/, '').toLowerCase().match(HOST_RE);
  return m && m[1] !== 'www' ? m[1] : null;
}

/** @param {import('./_types.js').PortalEntry} entry */
function tenantOf(entry) {
  return tenantFromUrl(entry?.api) ?? tenantFromUrl(entry?.careers_url);
}

/**
 * Text of the first `<tag>` element in `xml` (CDATA unwrapped, entities decoded).
 * @param {string} xml
 * @param {string} tag
 */
function part(xml, tag) {
  const m = xml.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'i'));
  if (!m) return '';
  const inner = m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  return decodeEntities(inner.replace(/<[^>]*(>?)/g, (tag, close) => (close ? ' ' : tag))).replace(/\s+/g, ' ').trim();
}

/** @param {string} attrs @param {string} name */
function attr(attrs, name) {
  const m = attrs.match(new RegExp(`\\b${name}="([^"]*)"`, 'i'));
  return m ? decodeEntities(m[1]).trim() : '';
}

/** @param {string} value  YYYY-MM-DD */
function toEpochMs(value) {
  const m = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return undefined;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const d = new Date(ms);
  return Number.isNaN(ms) || d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3]) ? undefined : ms;
}

/**
 * The posting page, accepted only as https on an `easycruit.com` host (a
 * tenant's postings can sit on another label of the vendor's domain, e.g. the
 * `borealis` export links `lat-nitrogen.easycruit.com`).
 * @param {string} raw
 */
function postingUrl(raw) {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && !u.username && !u.password && !u.port && HOST_RE.test(u.hostname.toLowerCase()) ? u.href : null;
  } catch {
    return null;
  }
}

/**
 * Read an export document. Throws unless it is a `<VacancyList>`.
 * @param {string} xml
 * @param {string} tenant
 * @param {string} companyName
 * @returns {import('./_types.js').Job[]}
 */
export function parseEasycruitList(xml, tenant, companyName) {
  if (typeof xml !== 'string' || !/<VacancyList\b/i.test(xml)) {
    throw new Error(`easycruit: unexpected response for ${tenant} — expected a <VacancyList> document, got: [${typeof xml === 'string' ? xml.trim().slice(0, 40).replace(/\s+/g, ' ') : typeof xml}]`);
  }
  /** @type {import('./_types.js').Job[]} */
  const jobs = [];
  const seen = new Set();
  for (const m of xml.matchAll(/<Vacancy\b([^>]*)>([\s\S]*?)<\/Vacancy>/gi)) {
    const id = attr(m[1], 'id');
    const version = m[2].match(/<Version\b([^>]*)>([\s\S]*?)<\/Version>/i);
    const department = m[2].match(/<Department\b[^>]*>([\s\S]*?)<\/Department>/i)?.[1] ?? '';
    const title = version ? part(version[2], 'Title') : '';
    const url = postingUrl(part(department, 'VacancyURL'));
    if (!title || !url || seen.has(url)) continue;
    seen.add(url);
    const vbody = version?.[2] ?? '';
    const place = part(vbody, 'Location');
    const country = attr(vbody.match(/<Country\b([^>]*)>/i)?.[1] ?? '', 'name');
    const location = !country ? place : !place ? country : hasWholeWord(place, country) ? place : `${place}, ${country}`;
    /** @type {import('./_types.js').Job} */
    const job = { title, url, company: companyName, location };
    const deptName = part(department, 'Name');
    if (deptName) job.department = deptName;
    const postedAt = toEpochMs(attr(m[1], 'date_start'));
    if (postedAt !== undefined) job.postedAt = postedAt;
    const language = attr(version?.[1] ?? '', 'language');
    if (language) job.language = language;
    const extent = vbody.match(/<Item\b[^>]*\btype="extent"[^>]*>([\s\S]*?)<\/Item>/i)?.[1];
    if (extent) Object.assign(job, employmentTypeField(decodeEntities(extent).trim()));
    if (/^[1-9]\d{0,15}$/.test(id)) job.listingIdentity = { ats_provider: 'easycruit', board_slug: tenant, posting_id: id };
    jobs.push(job);
  }
  return jobs;
}

/** @type {Provider} */
export default {
  id: 'easycruit',

  detect(entry) {
    const tenant = tenantOf(entry);
    return tenant ? { url: `https://${tenant}.easycruit.com/export/xml/vacancy/list.xml` } : null;
  },

  async fetch(entry, ctx) {
    const tenant = tenantOf(entry);
    if (!tenant) {
      throw new Error(`easycruit: no <tenant>.easycruit.com link in careers_url/api for ${entry?.name}`);
    }
    const xml = await fetchTextWithRetry(ctx, `https://${tenant}.easycruit.com/export/xml/vacancy/list.xml`, {
      redirect: 'error',
      headers: { accept: 'application/xml,text/xml' },
    });
    return parseEasycruitList(xml, tenant, entry.name);
  },
};
