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

/** ASCII-only lower-casing. Unlike `toLowerCase()` it never changes the string length (`İ` -> 2 units), so offsets found in the folded text stay valid in the original. @param {string} s */
const foldAscii = (s) => s.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));

/**
 * The first `<tag ...>...</tag>` element of `xml`, found with `indexOf` only, so a
 * malformed document (repeated openers, no closers) costs one pass, never a rescan of
 * the suffix per opener. Null when there is none; throws when an opener has no closer.
 * @param {string} xml
 * @param {string} tag
 * @param {number} [from]
 * @param {string} [hay] - `foldAscii(xml)`, when the caller already holds it.
 * @returns {{ attrs: string, inner: string, end: number } | null}
 */
function element(xml, tag, from = 0, hay = foldAscii(xml)) {
  const lower = foldAscii(tag);
  /** Next real `<tag` opener at or after `i` (`<VacancyList` is not `<Vacancy`). */
  const opener = (i) => {
    for (let at = hay.indexOf(`<${lower}`, i); at !== -1; at = hay.indexOf(`<${lower}`, at + 1)) {
      const next = hay[at + 1 + lower.length];
      if (next === undefined || /[\s>/]/.test(next)) return at;
    }
    return -1;
  };
  for (let at = opener(from); at !== -1; at = opener(at + 1)) {
    const open = hay.indexOf('>', at);
    if (open === -1) throw new Error(`easycruit: malformed export — unterminated <${tag}> tag`);
    if (hay[open - 1] === '/') return { attrs: xml.slice(at + 1 + tag.length, open - 1), inner: '', end: open + 1 };
    const close = hay.indexOf(`</${lower}>`, open);
    if (close === -1) throw new Error(`easycruit: malformed export — <${tag}> without </${tag}>`);
    const nested = opener(open + 1);
    if (nested !== -1 && nested < close) throw new Error(`easycruit: malformed export — <${tag}> opened again before it was closed`);
    return { attrs: xml.slice(at + 1 + tag.length, open), inner: xml.slice(open + 1, close), end: close + tag.length + 3 };
  }
  return null;
}

/**
 * Text of the first `<tag>` element in `xml` (CDATA unwrapped, entities decoded).
 * @param {string} xml
 * @param {string} tag
 */
function part(xml, tag) {
  const m = element(xml, tag);
  if (!m) return '';
  const inner = m.inner.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  return decodeEntities(inner.replace(/<[^>]*(>?)/g, (tag, close) => (close ? ' ' : tag))).replace(/\s+/g, ' ').trim();
}

/**
 * Every `<tag>` element of `xml` in order (forward-only, see {@link element}).
 * @param {string} xml
 * @param {string} tag
 */
function* elements(xml, tag) {
  const hay = foldAscii(xml);
  for (let from = 0; ;) {
    const m = element(xml, tag, from, hay);
    if (!m) return;
    yield m;
    from = m.end;
  }
}

/** @param {string} attrs @param {string} name */
function attr(attrs, name) {
  const m = attrs.match(new RegExp(`\\b${name}="([^"]*)"`, 'i'));
  return m ? decodeEntities(m[1]).trim() : '';
}

/** The attribute value as written (entities still encoded, not trimmed), or ''. @param {string} attrs @param {string} name */
function rawAttr(attrs, name) {
  const m = attrs.match(new RegExp(`\\b${name}="([^"]*)"`, 'i'));
  return m ? m[1] : '';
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
 *
 * Each vacancy yields its first `<Version>` (the posting's default language). With
 * `preferredLanguageRank` the versions in a ranked language follow it, best first, and with
 * `allLanguages` every further version does, so the scan can keep the version it prefers.
 * @param {string} xml
 * @param {string} tenant
 * @param {string} companyName
 * @param {{ allLanguages?: boolean, preferredLanguageRank?: ((language: string) => number) | null }} [options]
 * @returns {import('./_types.js').Job[]}
 */
export function parseEasycruitList(xml, tenant, companyName, { allLanguages = false, preferredLanguageRank = null } = {}) {
  if (typeof xml !== 'string' || !/<VacancyList\b/i.test(xml)) {
    throw new Error(`easycruit: unexpected response for ${tenant} — expected a <VacancyList> document, got: [${typeof xml === 'string' ? xml.trim().slice(0, 40).replace(/\s+/g, ' ') : typeof xml}]`);
  }
  /** @type {import('./_types.js').Job[]} */
  const jobs = [];
  const seen = new Set();
  for (const vacancy of elements(xml, 'Vacancy')) {
    const rawId = rawAttr(vacancy.attrs, 'id');
    const id = decodeEntities(rawId);
    const versions = [...elements(vacancy.inner, 'Version')];
    const department = element(vacancy.inner, 'Department')?.inner ?? '';
    const url = postingUrl(part(department, 'VacancyURL'));
    if (!url || seen.has(url) || versions.length === 0) continue;
    const deptName = part(department, 'Name');
    const postedAt = toEpochMs(attr(vacancy.attrs, 'date_start'));
    const tagged = versions.map((v) => ({ v, language: attr(v.attrs, 'language') }));
    const [first, ...rest] = tagged;
    const extra = allLanguages
      ? rest
      : preferredLanguageRank
        ? rest.filter((t) => t.language && preferredLanguageRank(t.language) >= 0)
          .sort((x, y) => preferredLanguageRank(x.language) - preferredLanguageRank(y.language))
        : [];
    let kept = false;
    for (const { v, language } of [first, ...extra]) {
      const vbody = v.inner;
      const title = part(vbody, 'Title');
      if (!title) continue;
      const place = part(vbody, 'Location');
      const country = attr(element(vbody, 'Country')?.attrs ?? '', 'name');
      const location = !country ? place : !place ? country : hasWholeWord(place, country) ? place : `${place}, ${country}`;
      /** @type {import('./_types.js').Job} */
      const job = { title, url, company: companyName, location };
      if (deptName) job.department = deptName;
      if (postedAt !== undefined) job.postedAt = postedAt;
      if (language) job.language = language;
      const extent = [...elements(vbody, 'Item')].find((i) => attr(i.attrs, 'type') === 'extent')?.inner;
      if (extent) Object.assign(job, employmentTypeField(decodeEntities(extent).trim()));
      // The identity is the payload's own id, never trimmed: a padded id gets none.
      if (rawId === id && /^[1-9]\d{0,15}$/.test(rawId)) job.listingIdentity = { ats_provider: 'easycruit', board_slug: tenant, posting_id: rawId };
      jobs.push(job);
      kept = true;
    }
    if (kept) seen.add(url);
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
    return parseEasycruitList(xml, tenant, entry.name, {
      allLanguages: ctx?.dedupIncludeLanguage === true,
      preferredLanguageRank: typeof ctx?.preferredLanguageRank === 'function' ? ctx.preferredLanguageRank : null,
    });
  },
};
