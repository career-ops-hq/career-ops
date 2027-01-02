/**
 * Canonical posting-URL key — algorithm mirror of the core's `normalizeUrl`
 * in url-key.mjs (root).
 *
 * Plain .mjs (same pattern as normalize-text-key.mjs) so node:test and client
 * bundles can import it without a TS runner or Node-only deps — this file has
 * none, same as the core it mirrors (only the global `URL`).
 *
 * WHY A COPY EXISTS AT ALL: the live core lives in the user's career-ops
 * checkout and is resolved at runtime via resolveCodeRoot() — unavailable to the
 * client bundle. Unlike normalize-text-key.mjs's split (a Node-only live
 * loader server-side, this mirror client-side), the URL key here is used to
 * build ONE Set server-side (assembleDedupContext, from data/scan-history.tsv)
 * that the CLIENT then does membership lookups against on each AI-streamed
 * offer (explore-ai.ts's canon()). Server and client MUST key with the exact
 * same function or `known.has(key)` silently stops matching anything — so both
 * sides import this one mirror rather than the server preferring a live-loaded
 * copy that could drift from what the client bundle was built with.
 *
 * Keep the body byte-for-byte aligned with url-key.mjs `normalizeUrl`. The
 * parity test in tests/lib/url-key.test.mjs fails the build if they drift.
 *
 * UNDER-STRIP ON PURPOSE (see the root file's docstring for the full RFC 3986
 * rationale). Never add path/query lowercasing or a broader strip list here:
 * that is exactly the over-normalization that collapsed two different
 * Greenhouse postings (same host+path, distinct `?gh_jid=`) into one dedup
 * key and silently dropped every opening after the first at that employer —
 * the bug this mirror exists to stop reintroducing.
 */

// Query params that identify a click/campaign, never the posting itself. Keep
// this list literal and board-specific, identical to the core's denylist.
const TRACKING_PARAMS = [
  /^utm_/i, /^gh_src$/i, /^fbclid$/i, /^gclid$/i,
  /^mc_cid$/i, /^mc_eid$/i, /^igshid$/i, /^_hsenc$/i, /^_hsmi$/i, /^trk$/i, /^trackingid$/i,
  /^msclkid$/i, /^gbraid$/i, /^wbraid$/i, /^yclid$/i, /^ttclid$/i, /^twclid$/i, /^li_fat_id$/i, /^mkt_tok$/i,
];

/**
 * Match the core URL key's DNS-root-label normalization: one trailing dot
 * names the same host, but two trailing dots must not be silently repaired.
 */
function foldHostname(host) {
  const h = String(host).toLowerCase();
  return h.length > 1 && h.endsWith(".") && !h.endsWith("..") ? h.slice(0, -1) : h;
}

/**
 * Promote a known identity-bearing SPA fragment into a functional query key
 * before generic URL normalization drops the fragment. Most fragments are
 * presentation-only. The narrow exceptions are recognized `#/job/{id}`,
 * `#/jobs/{id}` and `#detail/job/{id}` (RippleHire) routes, including a
 * trailing slash and a `#!` prefix.
 * A lang, language, or locale query inside that fragment is copied onto the
 * comparison URL. MokaHR keeps its established board-specific key.
 *
 * @param {URL} url
 */
export function promoteKnownFragmentIdentity(url) {
  const match = /^#!?(?:\/|detail\/)jobs?\/([^/?#]+)\/?(?:\?([^#]*))?$/i.exec(url.hash);
  if (!match) return;
  let jobId;
  try { jobId = decodeURIComponent(match[1]); } catch { return; }
  if (!jobId) return;
  if (match[2]) {
    const frag = new URLSearchParams(match[2]);
    const copied = new Set();
    for (const [name, value] of frag) {
      const lower = name.toLowerCase();
      if (!LANGUAGE_PARAMS.includes(lower) || copied.has(lower) || !value) continue;
      copied.add(lower);
      if (![...url.searchParams.keys()].some((k) => k.toLowerCase() === lower)) {
        url.searchParams.append(lower, value);
      }
    }
  }
  if (url.hostname.toLowerCase() === "app.mokahr.com") {
    url.searchParams.append("mokahr_job_id", jobId);
    return;
  }
  url.searchParams.append("_career_ops_fragment_job_id", jobId);
}

/**
 * Give one Microsoft requisition one URL shape, as the core's
 * canonicalizeKnownPostingUrl does (#7292): `/careers/job/{pid}` and
 * `/careers?pid={pid}&domain=microsoft.com` are the same posting. Only the
 * `apply.careers.microsoft.com` host is read, and a `/careers` results page with
 * no pid is left alone.
 *
 * @param {URL} url
 */
export function canonicalizeKnownPostingUrl(url) {
  const host = foldHostname(url.hostname);
  if (host !== "apply.careers.microsoft.com") return;
  const match = /^\/careers(?:\/job\/(\d+))?\/?$/i.exec(url.pathname);
  if (!match) return;
  const pid = match[1] ?? url.searchParams.get("pid");
  if (!pid || !/^\d+$/.test(pid)) return;
  url.hostname = host;
  url.pathname = "/careers";
  url.search = "";
  url.searchParams.set("pid", pid);
  url.searchParams.set("domain", "microsoft.com");
}

/**
 * Reduce a posting URL to a stable comparison key.
 *
 * @param {string} raw - A posting URL (or any string).
 * @returns {string} A normalized key, or '' when there is nothing to key on.
 *   '' means NO KEY — callers must treat it as unknown, never as a value that
 *   can match another ''.
 */
export function normalizeUrl(raw) {
  if (typeof raw !== "string") return "";
  const s = raw.trim();
  if (!s) return "";

  let u;
  try {
    u = new URL(s);
  } catch {
    return "";
  }

  if (u.protocol !== "http:" && u.protocol !== "https:") return "";

  u.protocol = "https:";
  u.hostname = foldHostname(u.hostname);
  promoteKnownFragmentIdentity(u);
  canonicalizeKnownPostingUrl(u);
  u.hash = "";

  const keep = [];
  for (const [k, v] of u.searchParams.entries()) {
    if (!TRACKING_PARAMS.some((re) => re.test(k))) keep.push([k, v]);
  }
  keep.sort((x, y) => (x[0] !== y[0] ? (x[0] < y[0] ? -1 : 1) : (x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0)));
  u.search = "";
  for (const [k, v] of keep) u.searchParams.append(k, v);

  if (u.pathname.length > 1 && u.pathname.endsWith("/")) {
    u.pathname = u.pathname.slice(0, -1);
  }

  return u.toString();
}

// The posting-language rule below mirrors the core's LANGUAGE_PARAMS,
// postingLanguageKey, postingScript, languageSubtag and postingUrlRelation
// (url-key.mjs, root), so What's New suppression reads two language versions
// of one posting the way the tracker does. Keep the bodies aligned with the
// core; the parity tests in tests/lib/url-key.test.mjs reuse its cases. The
// root file's docstrings carry the full rationale.

// Query params naming the language a posting page renders in.
export const LANGUAGE_PARAMS = ["language", "lang", "locale"];

/** Drop a language query from a known job fragment and report it.
 *  promoteKnownFragmentIdentity copies that query onto the comparison URL,
 *  which would put the language back into a key that just had it removed.
 *  @param {URL} url
 *  @returns {{language: string, script: string}}
 */
function stripFragmentLanguage(url) {
  const match = /^#(!?)((?:\/|detail\/)jobs?\/[^/?#]+\/?)(?:\?([^#]*))?$/i.exec(url.hash);
  if (!match?.[3]) return { language: "", script: "" };
  const frag = new URLSearchParams(match[3]);
  let language = "";
  let script = "";
  let removed = false;
  for (const name of [...frag.keys()]) {
    if (!LANGUAGE_PARAMS.includes(name.toLowerCase())) continue;
    if (!language) {
      const rawValue = frag.get(name);
      language = languageSubtag(rawValue);
      script = postingScript(rawValue);
    }
    frag.delete(name);
    removed = true;
  }
  if (!removed) return { language: "", script: "" };
  const rest = frag.toString();
  url.hash = `#${match[1]}${match[2]}${rest ? `?${rest}` : ""}`;
  return { language, script };
}

/**
 * The posting a URL names, apart from the language it asks for.
 *
 * @param {unknown} raw - A posting URL (or any string).
 * @returns {{key: string, language: string, script: string, fragment?: string}}
 *   `key` is '' when there is no key; `language` is '' when the URL names none;
 *   `fragment` is what droppedFragment() says.
 */
export function postingLanguageKey(raw) {
  if (typeof raw !== "string") return { key: "", language: "", script: "" };
  let u;
  try { u = new URL(raw.trim()); } catch { return { key: normalizeUrl(raw), language: "", script: "" }; }
  let language = "";
  let script = "";
  for (const name of [...u.searchParams.keys()]) {
    if (!LANGUAGE_PARAMS.includes(name.toLowerCase())) continue;
    if (!language) {
      const raw = u.searchParams.get(name);
      language = languageSubtag(raw);
      script = postingScript(raw);
    }
    u.searchParams.delete(name);
  }
  const fromFragment = stripFragmentLanguage(u);
  if (!language && fromFragment.language) {
    language = fromFragment.language;
    script = fromFragment.script;
  }
  const fragment = droppedFragment(u.href);
  return { key: normalizeUrl(u.href), language, script, ...(fragment && { fragment }) };
}

/**
 * The script a posting language param names, or '' when the value does not
 * say: an explicit script subtag, else the one an explicit region implies. A
 * bare `zh` is never resolved to a script.
 *
 * @param {unknown} value - A language param value.
 * @returns {string} A script subtag (`Hant`), or ''.
 */
export function postingScript(value) {
  if (typeof value !== "string") return "";
  const v = value.trim();
  if (!v) return "";
  let loc;
  try { loc = new Intl.Locale(v.replace(/_/g, "-")); } catch { return ""; }
  if (loc.script) return loc.script;
  if (!loc.region) return "";
  try { return loc.maximize().script || ""; } catch { return ""; }
}

/**
 * A posting language reduced to its language subtag (`en-GB` → `en`); a value
 * that does not parse is compared whole, case-folded.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function languageSubtag(value) {
  if (typeof value !== "string") return "";
  const v = value.trim();
  if (!v) return "";
  try {
    return new Intl.Locale(v.replace(/_/g, "-")).language;
  } catch {
    return v.toLowerCase();
  }
}

// What a posting key leaves out of the part after the `#`, as in the core:
// fragmentPostingId, CHANNEL_PARAM_NAMES, CHANNEL_PARAM_VALUE, foldFragmentQuery,
// fragmentRouteKey, dropsFragmentIdentity, PAGE_ANCHOR, droppedFragment and
// postingIdentityKey (url-key.mjs, root). Keep the bodies aligned; the parity test
// in tests/lib/url-key.test.mjs compares the answers.
const FRAGMENT_POSTING_ROUTE = /^#!?(?:\/|detail\/)jobs?\/([^/?#]+)\/?(?:\?([^#]*))?$/i;

function fragmentPostingId(hash) {
  const match = FRAGMENT_POSTING_ROUTE.exec(hash);
  if (!match) return null;
  try { return decodeURIComponent(match[1]) || null; } catch { return null; }
}

const CHANNEL_PARAM_NAMES = /^(?:source|src|ref)$/i;
const CHANNEL_PARAM_VALUE = /^(?:job\s*boards?\s*:\s*)?(?:linkedin\d*|linkedinjp|indeed|glassdoor|ziprecruiter|wellfound|dice|trueup)$/i;

function foldFragmentQuery(query) {
  const { searchParams } = new URL(normalizeUrl(`https://fragment.invalid/?${query}`));
  for (const [name, value] of [...searchParams]) {
    if (LANGUAGE_PARAMS.includes(name.toLowerCase())
      || (CHANNEL_PARAM_NAMES.test(name) && CHANNEL_PARAM_VALUE.test(value.trim()))) searchParams.delete(name, value);
  }
  return String(searchParams);
}

function fragmentRouteKey(raw) {
  const key = normalizeUrl(raw);
  if (!key) return "";
  const { hash } = new URL(raw.trim());
  if (!fragmentPostingId(hash)) return "";
  return `${key}#${foldFragmentQuery(FRAGMENT_POSTING_ROUTE.exec(hash)[2] ?? "")}`;
}

function dropsFragmentIdentity(hash) {
  if (hash.length <= 1) return false;
  const id = fragmentPostingId(hash);
  if (!id) return true;
  if (/\d/.test(id)) return false;
  return foldFragmentQuery(FRAGMENT_POSTING_ROUTE.exec(hash)[2] ?? "") !== "";
}

const PAGE_ANCHOR = /^\/?(?:app|apply|apply-now|application|application-form|top)$/i;

function droppedFragment(raw) {
  if (typeof raw !== "string" || !raw.includes("#") || !normalizeUrl(raw)) return "";
  const url = new URL(raw.trim());
  url.hash = url.hash.replace(/:~:.*$/s, "").replace(/^#!/, "#");
  if (!dropsFragmentIdentity(url.hash)) return "";
  // An ATS link that names its posting in the path has none after the `#`.
  if (namesItsOwnPosting(foldHostname(url.hostname))) return "";
  const route = fragmentRouteKey(url.href);
  if (route) return route.slice(route.indexOf("#"));
  const part = url.hash.slice(1);
  const cut = /^[^/?]*=/.test(part) ? 0 : (part + "?").indexOf("?");
  const path = part.slice(0, cut).replace(/\/+$/, "");
  const query = foldFragmentQuery(part.slice(cut).replace(/^\?/, ""));
  if (!query) {
    const page = new URL(normalizeUrl(raw));
    if (!path || PAGE_ANCHOR.test(path)) return "";
    if (/^[a-z_-]+$/i.test(path) && /\d/.test(page.pathname + page.search)) return "";
  }
  return `#${path}${path && query && "?"}${query}`;
}

/**
 * The normalizeUrl() key, plus the part after the `#` where that key alone may
 * stand for several postings (`/#/position/101` and `/#/position/202`). Use it
 * wherever an equal key means "the same posting".
 *
 * @param {unknown} raw - A posting URL (or any string).
 * @returns {string} "" when there is no key, as normalizeUrl().
 */
export function postingIdentityKey(raw) {
  const key = normalizeUrl(raw);
  return key && key + droppedFragment(raw);
}

/**
 * What two posting URLs say about whether they name the same posting:
 * `'no-key'` (either side has no key), `'same'`, `'distinct'` (two pages, two
 * different parts after the `#` that may each name a posting, or one page in
 * two known languages or scripts) or `'one-sided-language'` (one
 * page with a language on one side only: proof of neither one posting nor two).
 *
 * @param {string} rawA
 * @param {string} rawB
 * @returns {'no-key'|'same'|'distinct'|'one-sided-language'}
 */
export function postingUrlRelation(rawA, rawB) {
  const a = postingLanguageKey(rawA);
  const b = postingLanguageKey(rawB);
  if (!a.key || !b.key) return "no-key";
  if (a.key !== b.key && !sameJobSpelling(a.key, b.key)) return "distinct";
  if (a.key === b.key && a.fragment && b.fragment && a.fragment !== b.fragment) return "distinct";
  if (a.language === b.language) {
    if (a.language && a.script && b.script && a.script !== b.script) return "distinct";
    return "same";
  }
  return a.language && b.language ? "distinct" : "one-sided-language";
}

const PATH_FOLD_HOSTS = /^(?:jobs\.(?:eu\.)?lever\.co|jobs\.ashbyhq\.com|apply\.workable\.com|[\w-]+\.wd[\w-]*\.myworkdayjobs\.com|wd[\w-]*\.myworkdaysite\.com|jobs\.jobvite\.com|[\w-]+\.teamtailor\.com|[\w-]+\.recruitee\.com|[\w-]+\.breezy\.hr|ats\.rippling\.com|[\w-]+\.pinpointhq\.com)$/;

/**
 * Two normalizeUrl() keys that canonicalJobKey() reads as one posting: an
 * extracted id, whatever the rest of the query says, or one path on an ATS
 * host whose spellings it folds (sameFoldedPosting()).
 *
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function sameJobSpelling(a, b) {
  const job = canonicalJobKey(a);
  if (!job || job !== canonicalJobKey(b)) return false;
  if (!job.includes("://")) return true;
  return sameFoldedPosting(new URL(job).hostname, a, b);
}

const SAME_JOB_TRACKING = [
  /^ref$/i, /^src$/i, /^source$/i,
  // Lever links also carry the source in array form: `lever-source[]=LinkedIn`.
  /^lever-origin$/i, /^lever-source(?:\[\])?$/i, /^rltr$/i,
];

const ICIMS_HOST = /\.icims\.com$/;
const ICIMS_FRAME_PARAMS = /^(?:in_iframe|mobile|width|height|bga|wga|needsRedirect|jan1offset|jun1offset|hashed)$/i;

function postingQuery(key, host) {
  const u = new URL(key);
  for (const name of [...u.searchParams.keys()]) {
    if (SAME_JOB_TRACKING.some((re) => re.test(name)) || (ICIMS_HOST.test(host) && ICIMS_FRAME_PARAMS.test(name))) {
      u.searchParams.delete(name);
    }
  }
  return u.search;
}

/**
 * Two keys of one canonicalJobKey() posting on `host` are one page: on a
 * path-fold ATS host, the same query apart from channel params; on iCIMS, the
 * same path as written and the same query apart from channel and frame params.
 *
 * @param {string} host
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function sameFoldedPosting(host, a, b) {
  if (PATH_FOLD_HOSTS.test(host)) return postingQuery(a, host) === postingQuery(b, host);
  if (ICIMS_HOST.test(host)) {
    return new URL(a).pathname === new URL(b).pathname && postingQuery(a, host) === postingQuery(b, host);
  }
  return false;
}

const GREENHOUSE_BOARD_HOSTS = new Set([
  "boards.greenhouse.io",
  "boards.eu.greenhouse.io",
  "job-boards.greenhouse.io",
  "job-boards.eu.greenhouse.io",
  "boards-api.greenhouse.io",
]);

function linkedInCanonicalKey(raw) {
  let u;
  try { u = new URL(raw.trim()); } catch { return ""; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return "";
  const host = foldHostname(u.hostname);
  if (!/(^|\.)linkedin\.com$/.test(host)) return "";
  const path = u.pathname.match(/^\/(?:jobs\/view\/((?:.*-)?)|comm\/jobs\/view\/)(\d+)\/?$/);
  let pathId = null;
  if (path) {
    const slug = path[1];
    const id = path[2];
    if (!(slug && id.length < 7)) pathId = id;
  }
  const current = u.searchParams.get("currentJobId");
  const id = pathId || (current && /^\d+$/.test(current) ? current : null);
  return id ? `linkedin.com:${id}` : "";
}

// The other ATS hosts whose links this file reads. Those links name the posting
// themselves, so a `gh_jid` in the query is a leftover there, not the posting,
// and no part after the `#` names one (droppedFragment()).
function namesItsOwnPosting(host) {
  return PATH_FOLD_HOSTS.test(host) || ICIMS_HOST.test(host) || PERSONIO_POSTING_HOST.test(host)
    || host === "jobs.smartrecruiters.com" || host === "api.smartrecruiters.com";
}

function greenhouseJobId(url) {
  let pathId = null;
  if (GREENHOUSE_BOARD_HOSTS.has(url.hostname)) {
    const match = url.pathname.match(/\/jobs\/(\d+)\/?$/);
    const token = /^\/embed\/job_app\/?$/.test(url.pathname) ? url.searchParams.get("token") : null;
    if (match) pathId = match[1];
    else if (token && /^\d+$/.test(token)) pathId = token;
  }
  const query = namesItsOwnPosting(url.hostname) ? null : url.searchParams.get("gh_jid");
  const queryId = query && /^\d+$/.test(query) ? query : null;
  if (pathId && queryId && pathId !== queryId) return null;
  return pathId || queryId;
}

const SR_POSTING_ID = String.raw`([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d+)`;
const SR_PAGE_PATH = new RegExp(String.raw`^/([^/]+)/${SR_POSTING_ID}(?:-[^/]*)?/?$`, "i");
const SR_API_PATH = new RegExp(String.raw`^/v1/companies/([^/]+)/postings/${SR_POSTING_ID}/?$`, "i");

/**
 * SmartRecruiters' posting id with its company, or null when this URL is not a
 * SmartRecruiters posting.
 *
 * A public posting page is `jobs.smartrecruiters.com/{company}/{id}-{title-slug}`.
 * The title slug is cosmetic and is not spelled one way: the scanner rebuilds
 * it from the posting title (providers/smartrecruiters.mjs strips a trailing
 * hyphen), while the page SmartRecruiters links to can keep one after a title
 * that ends in punctuation, e.g. `...-analyst-m-f-d-` for "Analyst (m/f/d)".
 * Keyed on the full URL, the one posting came back as new on every scan. The
 * numeric id is the posting. The company stays in the key because the API
 * addresses a posting under its company (`/v1/companies/{company}/postings/{id}`),
 * so the id is not shown to be global the way Greenhouse's is.
 *
 * The API also addresses a posting by its UUID. A UUID is read whole, before
 * the numeric form, so one whose first group is all digits is not cut down
 * to that group and collapsed with another posting. A UUID key and a numeric
 * key for the same posting stay two keys: a visible duplicate, not a silent
 * merge.
 *
 * @param {URL} url - Hostname already folded.
 * @returns {string|null}
 */
function smartRecruitersJobId(url) {
  let match = null;
  if (url.hostname === "jobs.smartrecruiters.com") {
    match = url.pathname.match(SR_PAGE_PATH);
  } else if (url.hostname === "api.smartrecruiters.com") {
    match = url.pathname.match(SR_API_PATH);
  }
  return match ? `${match[1].toLowerCase()}/${match[2].toLowerCase()}` : null;
}

// A PeopleForce vacancy as `<tenant>/<id>` (mirror of the core's
// peopleForceJobId): the slug, `/a/new` and the query are spellings of one page.
function peopleForceJobId(url) {
  const tenant = /^([a-z0-9][a-z0-9-]*)\.peopleforce\.io$/.exec(url.hostname)?.[1];
  if (!tenant || tenant === "app") return null;
  const id = /^\/careers\/v\/([1-9][0-9]*)(?:-[^/]*)?(?:\/a\/new)?\/?$/i.exec(url.pathname)?.[1];
  return id ? `${tenant}/${id}` : null;
}

function indeedJobId(url) {
  if (!/(^|\.)indeed\.com$/.test(url.hostname)) return null;
  const jk = url.searchParams.get("jk") ?? url.searchParams.get("vjk");
  return jk && /^[\w-]+$/.test(jk) ? jk : null;
}

function googleCareersId(url) {
  if (url.hostname !== "www.google.com" && url.hostname !== "google.com") return null;
  return /^\/about\/careers\/applications\/jobs\/results\/(\d+)(?:-[^/]*)?\/?$/i.exec(url.pathname)?.[1] ?? null;
}

const PERSONIO_POSTING_HOST = /^([a-z0-9][a-z0-9-]*)\.jobs\.personio\.(?:de|com)$/;

/**
 * Personio's posting id with its tenant, or null when this URL is not a
 * Personio posting page.
 *
 * A tenant serves one board, with the same posting ids, on two hosts:
 * `{tenant}.jobs.personio.de` and `{tenant}.jobs.personio.com`
 * (providers/personio.mjs keys a posting the same way, in
 * personioListingIdentity). Keyed on the full URL, a row saved under one host
 * came back as new once the careers_url moved to the other. The tenant stays
 * in the key because ids are numbered per tenant. The `language` param is
 * left to the posting-language rule, as on every other host.
 *
 * @param {URL} url - Hostname already folded.
 * @returns {string|null}
 */
function personioJobId(url) {
  const host = url.hostname.match(PERSONIO_POSTING_HOST);
  const match = host && url.pathname.match(/^\/job\/(\d+)\/?$/);
  return match ? `${host[1]}/${match[1]}` : null;
}

export function canonicalJobKey(raw) {
  if (typeof raw !== "string") return "";
  const s = raw.trim();
  if (!s) return "";

  const linked = linkedInCanonicalKey(s);
  if (linked) return linked;

  let u;
  try { u = new URL(s); } catch { return ""; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return "";
  u.hostname = foldHostname(u.hostname);
  // A known posting shape is folded first, so its own id wins over a stray
  // query id (a Microsoft `/careers/job/{pid}?gh_jid=…` link is the pid's
  // posting, not a Greenhouse one).
  canonicalizeKnownPostingUrl(u);

  const google = googleCareersId(u);
  if (google) return `google-careers:${google}`;

  if (ICIMS_HOST.test(u.hostname)) {
    for (const key of [...u.searchParams.keys()]) {
      if (ICIMS_FRAME_PARAMS.test(key)) u.searchParams.delete(key);
    }
  }

  const indeed = indeedJobId(u);
  if (indeed) return `indeed.com:${indeed}`;

  // A PeopleForce vacancy is checked before Greenhouse: its own id wins over a
  // stray gh_jid query value, the same as the Microsoft shape above.
  const peopleForce = peopleForceJobId(u);
  if (peopleForce) return `peopleforce:${peopleForce}`;

  const greenhouse = greenhouseJobId(u);
  if (greenhouse) return `greenhouse:${greenhouse}`;

  const smartRecruiters = smartRecruitersJobId(u);
  if (smartRecruiters) return `smartrecruiters:${smartRecruiters}`;

  const personio = personioJobId(u);
  if (personio) return `personio:${personio}`;

  if (u.hostname === "jobs.ashbyhq.com") {
    u.pathname = u.pathname.replace(/^(\/[^/]+\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/application\/*$/i, "$1");
  }

  for (const key of [...u.searchParams.keys()]) {
    const lower = key.toLowerCase();
    if (LANGUAGE_PARAMS.includes(lower) || SAME_JOB_TRACKING.some((re) => re.test(key))) {
      u.searchParams.delete(key);
    }
  }
  // A single-page careers site keeps its route in the hash, so the language of a
  // hash-route posting sits inside the fragment (`#/jobs/123?lang=de`) where the
  // query loop above never looks. normalizeUrl() copies the route's parameters
  // into the key, which made each language its own posting (#9832).
  stripFragmentLanguage(u);
  const normalized = normalizeUrl(u.href);
  if (!normalized) return "";
  const out = new URL(normalized);
  if (out.pathname.length > 1) {
    out.pathname = out.pathname.toLowerCase().replace(/\/+$/, "") || "/";
  }
  if (/^jobs\.(?:eu\.)?lever\.co$/.test(out.hostname)) {
    out.pathname = out.pathname.replace(/^(\/[^/]+\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/apply$/, "$1");
  }
  if (out.hostname === "apply.workable.com") {
    out.pathname = out.pathname.replace(/^\/(?:[^/]+\/)?j\/([a-z0-9_-]+)(?:\/apply)?$/, "/j/$1");
  }
  if (/^[\w-]+\.wd[\w-]*\.myworkdayjobs\.com$/.test(out.hostname)) {
    out.pathname = out.pathname.replace(/^\/[a-z]{2}-[a-z]{2}(?=\/[^/]+\/job\/)/, "");
    out.pathname = out.pathname.replace(/^(\/[^/]+\/job\/.+?)\/apply(?:\/[^/]+)?$/, "$1");
  }
  if (/^wd[\w-]*\.myworkdaysite\.com$/.test(out.hostname)) {
    out.pathname = out.pathname.replace(/^\/[a-z]{2}-[a-z]{2}(?=\/recruiting\/[^/]+\/[^/]+\/job\/)/, "");
    out.pathname = out.pathname.replace(/^(\/recruiting\/[^/]+\/[^/]+\/job\/.+?)\/apply(?:\/[^/]+)?$/, "$1");
  }
  if (out.hostname === "jobs.jobvite.com") {
    out.pathname = out.pathname.replace(/^(\/[^/]+\/job\/[^/]+)\/apply$/, "$1");
  }
  if (/\.recruitee\.com$/.test(out.hostname)) {
    out.pathname = out.pathname.replace(/^((?:\/[a-z]{2}(?:-[a-z]{2})?)?\/o\/[^/]+)\/c\/new$/, "$1");
  }
  if (/\.teamtailor\.com$/.test(out.hostname)) {
    out.pathname = out.pathname.replace(/^((?:\/[a-z]{2}(?:-[a-z]{2})?)?\/jobs\/\d+[^/]*)\/applications\/new$/, "$1");
  }
  if (/\.breezy\.hr$/.test(out.hostname)) {
    out.pathname = out.pathname.replace(/^(\/p\/[^/]+)\/apply$/, "$1");
  }
  if (out.hostname === "ats.rippling.com") {
    out.pathname = out.pathname.replace(/^(\/[^/]+\/jobs\/[^/]+)\/apply$/, "$1");
  }
  if (/\.pinpointhq\.com$/.test(out.hostname)) {
    out.pathname = out.pathname.replace(/^((?:\/[a-z]{2}(?:-[a-z]{2})?)?\/postings\/[^/]+)\/applications\/new$/, "$1");
  }
  // The posting may be named only after the `#`, which the key above dropped.
  return out.toString() + droppedFragment(u.href);
}

export function postingKey(raw) {
  return canonicalJobKey(raw);
}

export default normalizeUrl;
