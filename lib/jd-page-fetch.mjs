/**
 * jd-page-fetch.mjs — read a JD out of the posting page's own bytes when no ATS
 * API covers the host.
 *
 * Template-driven career sites (Phenom, and most bespoke ones) render the job
 * body from <script> data: the page ships a schema.org JobPosting in
 * `application/ld+json`, and the visible HTML is title, location and Apply
 * chrome. Anything that converts the page to text drops script content, so it
 * sees ~270 characters and reports "partial page shell". WebFetch does exactly
 * that, which is how a live Robert Half posting (7 KB of JD in its JSON-LD) came
 * back from the web app as "Needs review".
 *
 * This is the same recovery the batch runner already does (batch/jd-rescue.mjs):
 * one unauthenticated GET, then offline parsing. The parsers are imported from
 * there, not copied, so the two paths cannot drift on what counts as a JD.
 *
 * The GET is the only network step, so it carries the egress guard every other
 * fetcher has, in three layers:
 *   1. a literal-host check (rejectPrivateOrInvalid) and a DNS pre-check
 *      (validateUrlSecurity) on the URL and on every redirect hop, which are
 *      followed by hand;
 *   2. each hop runs inside providerFetchContext, so the patched dns.lookup
 *      (providers/_dns-cache.mjs) validates the address the socket is actually
 *      dialled on. Layer 1 resolves once and layer 2 resolves again at connect
 *      time, so a name that answers public-then-private (DNS rebinding) is
 *      refused at the connection, not just at the pre-check;
 *   3. a body cap and an HTML content-type check.
 *
 * Four more refusals keep a wrong JD from reaching the evaluate worker, which
 * trusts what it is handed instead of fetching it:
 *   - LinkedIn is never fetched here (AGENTS.md "LinkedIn JD loading guard":
 *     one bounded browser attempt, no automatic extraction retry), nor is a
 *     site that does not allow automated access (automationRefusedBy());
 *   - a posting whose `validThrough` is past is closed, so it is a miss and the
 *     worker's own closed-posting rule decides;
 *   - a page answering HTTP 404 or 410 is closed, as in classifyLiveness;
 *   - a page that holds more than one posting (a listing) is a miss, never the
 *     longest description on it.
 */

import { rejectPrivateOrInvalid, validateUrlSecurity } from '../liveness-browser.mjs';
import { DEFAULT_USER_AGENT } from '../user-agent.mjs';
import { asciiLower, fromLdJson, fromEmbeddedDescription, embeddedDescriptionStrings, isJdHeading, ldJsonBlocks, wordCount, floorWordCount } from './jd-parse.mjs';
import { htmlChallenge, markChallenge } from './challenge-page.mjs';
import { decodeEntities } from '../providers/_html-entities.mjs';
import { classifyLiveness } from '../liveness-core.mjs';
// Imported for its side effect: it installs the connect-time dns.lookup guard
// that providerFetchContext switches on. _http.mjs gets it the same way.
import { dnsLookupPatched } from '../providers/_dns-cache.mjs';
import { providerFetchContext } from '../providers/_ip-guard.mjs';
import { isTelegramPostPermalink } from './telegram-url.mjs';

const MAX_REDIRECTS = 5;
const MAX_BODY_BYTES = 3 * 1024 * 1024;
// Enough of an error page to see whether it is a CAPTCHA.
const MAX_ERROR_BODY_BYTES = 256 * 1024;
// Same floor jd-rescue.mjs uses: below it the "JD" is a stub, not a posting.
export const MIN_PAGE_JD_WORDS = 80;
// Fewer words than this after a heading are a teaser, not a missing section.
const MIN_MISSING_WORDS = 40;

/** Whether a hostname is `domain` or under it. @param {string} hostname @param {string} domain */
function isUnder(hostname, domain) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  return host === domain || host.endsWith(`.${domain}`);
}

/** LinkedIn hosts, which this module never requests. */
export const isLinkedInHost = (/** @type {string} */ hostname) => isUnder(hostname, 'linkedin.com');

// Sites whose robots.txt says no to automated access: ElEmpleo
// (docs/SOURCE_INDEXING_LOG.md), FINN and Webcruiter (modes/nb/stilling.md).
const NO_AUTOMATION_DOMAINS = ['finn.no', 'elempleo.com', 'candidate.webcruiter.com'];

/** The site a hostname belongs to when that site refuses automated access, or ''. Never requested here either. @param {string} hostname */
export const automationRefusedBy = (hostname) => NO_AUTOMATION_DOMAINS.find((domain) => isUnder(hostname, domain)) ?? '';

/** The error for such a site. @param {string} site */
export const automationRefused = (site) => Object.assign(new Error(`${site} does not allow automated access: paste the JD or use the employer URL`), { code: 'automation_refused' });

/** The body as text. One over the cap is null, or its start with `truncate`. */
async function readCapped(res, maxBytes, { truncate = false } = {}) {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      if (!truncate) return null;
      chunks.push(value.subarray(0, value.byteLength - (total - maxBytes)));
      break;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * GET one HTML document, following redirects by hand so each hop is guarded.
 * Null on any failure: the caller falls through to its next source.
 *
 * @param {string} url
 * @param {number} timeoutMs
 * @returns {Promise<{html: string, finalUrl: string}|{gone: number, finalUrl: string}|null>}
 */
async function fetchHtml(url, timeoutMs, onFailure = () => {}) {
  // The connect-time guard lives in the patched dns.lookup. With the patch opted
  // out (CAREER_OPS_NO_DNS_CACHE=1) a name could pass the pre-check and resolve
  // to a private address at connect time, so fail closed: a miss sends the
  // worker back to WebFetch.
  if (!dnsLookupPatched()) return null;
  // NODE_USE_ENV_PROXY=1 makes Node's own fetch go through HTTP(S)_PROXY, where
  // the address check above no longer sees the destination. Providers only use a
  // proxy when CAREER_OPS_TRUST_PROXY_EGRESS=1 says it blocks private addresses;
  // hold this fetch to the same rule and miss otherwise.
  if (/^(1|true)$/i.test(process.env.NODE_USE_ENV_PROXY ?? '') && process.env.CAREER_OPS_TRUST_PROXY_EGRESS !== '1') return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let current = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (rejectPrivateOrInvalid(current)) return null;
      if (isLinkedInHost(new URL(current).hostname)) return null;
      const refusedBy = automationRefusedBy(new URL(current).hostname);
      if (refusedBy) {
        onFailure(automationRefused(refusedBy));
        return null;
      }
      // A Telegram post permalink is a channel message, not an employer page:
      // its 404/410 (or removed message) says nothing about the vacancy. It is
      // a miss, never closure evidence.
      if (isTelegramPostPermalink(current)) return null;
      await validateUrlSecurity(current);
      const targetHost = new URL(current).hostname.replace(/^\[|\]$/g, '');
      // The whole hop, body read included, runs inside the provider-fetch
      // context: the socket's DNS lookup happens inside fetch(), after its
      // synchronous part returns, and the context has to still be entered then.
      const outcome = await providerFetchContext.run({ url: current, targetHost }, async () => {
        const res = await fetch(current, {
          headers: { accept: 'text/html,application/xhtml+xml', 'user-agent': DEFAULT_USER_AGENT },
          redirect: 'manual',
          signal: controller.signal,
        });
        if (res.status >= 300 && res.status < 400) {
          const location = res.headers.get('location');
          await res.body?.cancel().catch(() => {});
          return location ? { redirect: new URL(location, current).href } : null;
        }
        // 404/410 is the server saying the posting is gone, the same answer
        // classifyLiveness reads as expired. Any other error status may be a
        // block or an outage, so it stays a miss.
        if (res.status === 404 || res.status === 410) { await res.body?.cancel().catch(() => {}); return { gone: res.status, finalUrl: current }; }
        // A challenge is not the page, whatever its status.
        if (!res.ok || /challenge/i.test(res.headers.get('cf-mitigated') ?? '')) {
          const body = await readCapped(res, MAX_ERROR_BODY_BYTES, { truncate: true }).catch(() => '');
          onFailure(markChallenge(Object.assign(new Error(`HTTP ${res.status}`), {
            status: res.status, retryAfter: res.headers.get('retry-after'), cfMitigated: res.headers.get('cf-mitigated') ?? undefined, body,
          })));
          return null;
        }
        const type = res.headers.get('content-type') || '';
        if (type && !/html|xml/i.test(type)) { await res.body?.cancel().catch(() => {}); return null; }
        const html = await readCapped(res, MAX_BODY_BYTES);
        return html == null ? null : { html, finalUrl: current };
      });
      if (!outcome) return null;
      if (outcome.redirect) { current = outcome.redirect; continue; }
      return outcome;
    }
    return null;
  } catch (err) {
    onFailure(err);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Every schema.org JobPosting node in the page's JSON-LD blocks. A malformed
 * block is skipped, and a block may be an array or an @graph wrapper.
 *
 * @param {string} html
 * @returns {object[]}
 */
function jobPostingNodes(html) {
  const found = [];
  for (const block of ldJsonBlocks(html)) {
    let parsed;
    try { parsed = JSON.parse(block.trim()); } catch { continue; }
    const queue = [parsed];
    for (let qi = 0; qi < queue.length; qi += 1) {
      const node = queue[qi];
      if (!node || typeof node !== 'object') continue;
      if (Array.isArray(node)) { for (const child of node) queue.push(child); continue; }
      if (Array.isArray(node['@graph'])) for (const child of node['@graph']) queue.push(child);
      const type = node['@type'];
      if (Array.isArray(type) ? type.includes('JobPosting') : type === 'JobPosting') found.push(node);
    }
  }
  return found;
}

/** Is a posting's `validThrough` in the past? An absent or unparseable date is not evidence. */
function isPastValidThrough(node, now) {
  const raw = node?.validThrough;
  if (typeof raw !== 'string' || !raw.trim()) return false;
  let when = Date.parse(raw);
  // A date-only value parses as UTC midnight, but means "through that day".
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw.trim())) when += 24 * 60 * 60 * 1000;
  return Number.isFinite(when) && when < now;
}

/** Distinct large description-like strings in a hydration payload (see fromEmbeddedDescription). */
function embeddedDescriptionCount(html) {
  const seen = new Set();
  for (const raw of embeddedDescriptionStrings(html, { lenient: true })) {
    if (wordCount(String(raw).replace(/<([^>]*)(>?)/g, (tag, body, close) => (close && body ? ' ' : tag))) >= MIN_PAGE_JD_WORDS) seen.add(String(raw).replace(/\s+/g, ' ').trim());
  }
  return seen.size;
}

/**
 * Pick the JD out of already-downloaded page HTML. Pure — exported for tests.
 * Null when the page holds no single posting of at least MIN_PAGE_JD_WORDS
 * words. A posting past its `validThrough` date returns `{closed: true,
 * evidence}` instead, so the caller can pass the closure on rather than
 * letting a fallback fetch score a posting the page itself calls closed.
 *
 * @param {string} html
 * @param {number} [now] epoch ms, injectable for tests
 * @returns {{text: string, method: string, closed?: boolean, evidence?: string}|null}
 */
export function jdFromPageHtml(html, now = Date.now()) {
  return inspectPage(html, now).found;
}

/**
 * Like jdFromPageHtml, but says when the page is ambiguous (several postings or several
 * description-sized payloads): nothing on such a page, closure included, belongs to one URL.
 * @returns {{found: object|null, ambiguous: boolean}}
 */
const collapseWs = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : v);

/** Stable form of a JSON value: object keys sorted at every depth, strings whitespace-collapsed. */
function canon(v) {
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])]));
  return collapseWs(v);
}

// Click-tracking query keys. They never name a job (utm_id is a campaign) and are ignored when comparing URLs.
const TRACKING_PARAM_RE = /^(utm_|gclid$|fbclid$)/i;

// Tokens that identify a job in a posting URL: path segments containing a digit, and id-like query values.
function jobIdTokens(u) {
  try {
    const x = new URL(u);
    // SPA routes carry the job id in the fragment (/careers#/job/2), so read it like the path.
    const toks = `${x.pathname}/${x.hash.replace(/^#/, '').split('?')[0]}`.split('/').filter((seg) => /\d/.test(seg)).map((seg) => seg.toLowerCase());
    // id-like query values, from the real query and from a query inside the fragment (#/job?jobId=1).
    const fragQuery = x.hash.includes('?') ? x.hash.slice(x.hash.indexOf('?') + 1) : '';
    for (const params of [x.searchParams, new URLSearchParams(fragQuery)]) {
      for (const [k, val] of params) if (/(^|_)(id|jid|jobid|job_id|reqid|req)$/i.test(k) && !TRACKING_PARAM_RE.test(k) && val) toks.push(val.toLowerCase());
    }
    return toks;
  } catch { return []; }
}

// A bare year or version segment (/2024/, /v2/) is shared structure, not a job id.
const STRUCTURAL_TOKEN_RE = /^(?:(?:19|20)\d\d|v\d+(?:\.\d+)*)$/;

/**
 * The token of a posting URL that is the job's own: the last one, since one before
 * it can be a department (/42-engineering/jobs/43). An anchor (#jobposting-1) is
 * not part of the address; the route of a single-page site (#/jobs/42, #?jobId=42) is.
 */
function jobToken(url) {
  return jobIdTokens(url.replace(/#(?!!?\/|\?).*$/, '')).pop() ?? '';
}

const UUID_RE = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/;

/**
 * The 5+ digit id a slug names, or ''. In front it is the job's whatever follows
 * (100001-iso-27001-auditor); further on only when it is the one such number, since
 * another can be the job's: 999999-engineer-100001, r999999-engineer-100001.
 */
function slugId(token) {
  if (UUID_RE.test(token)) return ''; // its digit groups are not ids
  const parts = token.split(/[-_]/);
  if (/^\d{5,}$/.test(parts[0])) return parts[0];
  const runs = new Set(token.match(/\d{5,}/g));
  return runs.size === 1 ? parts.find((part) => runs.has(part)) ?? '' : '';
}

/**
 * Whether two slugs each hold a 5+ digit number the other lacks. The number they share in
 * front can then be a department's: 10000-engineer-100003 and 10000-engineer-100004. A
 * number only one of them has can be from the title: engineer-100001, 100001-iso-27001-auditor.
 * @param {string} a @param {string} b
 */
export function numbersDiffer(a, b) {
  if (UUID_RE.test(a) || UUID_RE.test(b)) return false; // its digit groups are not ids
  const [inA, inB] = [a, b].map((slug) => slug.match(/\d{5,}/g) ?? []);
  return inA.some((n) => !inB.includes(n)) && inB.some((n) => !inA.includes(n));
}

/**
 * Whether two tokens name one job: 100001, engineer-100001 and 100001-engineer do, and
 * so do 42 and 42-engineer. One of them must start with the id: the number that
 * iso-27001-auditor and iso-27001-consultant share is part of the title. Nor may each
 * have a number of its own (numbersDiffer()).
 */
function namesSameJob(a, b) {
  const id = slugId(a);
  if (id && id === slugId(b) && (a.startsWith(id) || b.startsWith(id)) && !numbersDiffer(a, b)) return true;
  return [[a, b], [b, a]].some(([short, slug]) => /^\d+$/.test(short) && !UUID_RE.test(slug) && slug.startsWith(`${short}-`));
}

/**
 * Does this JobPosting's own URL clearly name a different job than the one requested? Only when both are
 * absolute URLs on the same host, both carry id-like tokens, and the tokens share nothing. Postings with no
 * URL, a different host (CDN or alias), or no identifying tokens are not rejected.
 */
function postingNamesOtherJob(node, requestedUrl) {
  if (!requestedUrl) return false;
  const own = typeof node?.url === 'string' ? node.url : (typeof node?.['@id'] === 'string' ? node['@id'] : '');
  if (!own) return false;
  try {
    const a = new URL(requestedUrl); const b = new URL(own);
    if (a.hostname.replace(/^www\./, '').toLowerCase() !== b.hostname.replace(/^www\./, '').toLowerCase()) return false;
  } catch { return false; }
  let want = jobIdTokens(requestedUrl); let got = jobIdTokens(own);
  // Compare without year/version segments when both sides still have a real id; otherwise the
  // raw tokens are the only identity there is (/job/2031 vs /job/2044 must still differ).
  const wantStrong = want.filter((t) => !STRUCTURAL_TOKEN_RE.test(t));
  const gotStrong = got.filter((t) => !STRUCTURAL_TOKEN_RE.test(t));
  if (wantStrong.length && gotStrong.length) { want = wantStrong; got = gotStrong; }
  if (!want.length || !got.length) return false;
  const [asked, named] = [jobToken(requestedUrl), jobToken(own)];
  return !want.some((t) => got.includes(t)) && !namesSameJob(asked, named);
}

/**
 * Whether a page's JobPosting records leave open which job it is about, or say it
 * is another one than `requestedUrl`.
 * @param {any[]} postings @param {string} requestedUrl
 */
export function postingsAreAmbiguous(postings, requestedUrl) {
  // A page that names more than one posting is a listing, or a page whose other
  // postings we cannot tell apart from the requested one. Nothing on it can be
  // attributed to this URL: not a JD, and not a closure either. Postings are
  // told apart by title, description, url, @id, identifier, employer and location, and an identical
  // duplicate representation of one posting does not count twice.
  const distinctLd = new Set(postings.map((node) => JSON.stringify(canon([node.title ?? '', node.description ?? '', node.url ?? '', node['@id'] ?? '', node.identifier ?? '', node.hiringOrganization ?? '', node.jobLocation ?? ''])))).size;
  if (distinctLd > 1) return true;
  // A single posting that names a different job than the requested URL is that other job's, not ours.
  return postings.length > 0 && postingNamesOtherJob(postings[0], requestedUrl);
}

export function inspectPage(html, now = Date.now(), requestedUrl = '') {
  const postings = jobPostingNodes(html);
  if (postingsAreAmbiguous(postings, requestedUrl)) return { found: null, ambiguous: true };

  // Closed per the page's own structured data: not a JD to score. A miss hands
  // the URL back to the worker's WebFetch path and the mode's closed-posting rule.
  const expired = postings.find((node) => isPastValidThrough(node, now));
  if (expired) return { found: { closed: true, evidence: `JobPosting validThrough ${String(expired.validThrough).slice(0, 40)}`, text: '', method: 'ld-json-expired' }, ambiguous: false };

  let ld = null;
  try { ld = fromLdJson(html); } catch { /* malformed JSON-LD fields: ignore, the ambiguity and closure checks still run */ }
  if (ld && floorWordCount(ld) >= MIN_PAGE_JD_WORDS) {
    const rawTitle = postings[0]?.title;
    const title = typeof rawTitle === 'string' ? rawTitle.trim().slice(0, 300) : '';
    return { found: { ...ld, title }, ambiguous: false };
  }

  // The embedded-payload fallback picks the LONGEST description on the page. It
  // is only trusted when the page holds one description-sized string (and, above,
  // at most one posting), so what it returns can only be this posting's.
  if (embeddedDescriptionCount(html) > 1) return { found: null, ambiguous: true };
  const embedded = fromEmbeddedDescription(html);
  return { found: embedded && wordCount(embedded.text) >= MIN_PAGE_JD_WORDS ? embedded : null, ambiguous: false };
}

/** Largest page the already-downloaded closure check will read (a 1-3 MB cap keeps hostile markup cheap). */
const PAGE_HTML_CAP = 3_000_000;

export const TRUNCATION_NOTICE = (cap) =>
  `[Job description truncated here: the posting is longer than ${cap} characters. This text is NOT the complete job description.]`;

/** Whether a JD carries that notice, so it is only the start of the posting. */
export const isTruncatedJd = (text) => String(text).includes('[Job description truncated here:');

// MIN_PREFETCH_JD_CHARS in web/src/lib/jd-prefetch.mjs, which measures this reader's text.
const MIN_WEB_PREFETCH_CHARS = 400;

/**
 * Cap a JD without splitting a surrogate pair, and say so when it was cut. A
 * silent cut would let a caller score and archive a partial JD as the whole
 * thing, so the notice is part of the text. Pure — exported for tests.
 */
export function capJdText(text, cap) {
  if (text.length <= cap) return text;
  let cut = text.slice(0, cap);
  // A UTF-16 slice can land between the halves of a surrogate pair.
  if (/[\ud800-\udbff]$/.test(cut)) cut = cut.slice(0, -1);
  // Prefer to end on a paragraph boundary when one is near the cap.
  const para = cut.lastIndexOf('\n\n');
  if (para > cap * 0.6) cut = cut.slice(0, para);
  return `${cut.trimEnd()}\n\n${TRUNCATION_NOTICE(cap)}`;
}

// Closure codes classifyLiveness can reach from page text alone. The softer
// codes (listing page, missing apply control) lean on a rendered DOM's apply
// buttons, which a plain download does not have, so they are not trusted here.
const VISIBLE_CLOSURE_CODES = new Set(['expired_url', 'expired_body', 'deadline_passed']);

const SKIP_ELEMENTS = new Set(['script', 'style', 'noscript', 'template']);
const VISIBLE_SCAN_CAP = 1_000_000;

/**
 * The text a reader of the page would see: no scripts, styles or markup.
 * One forward pass with indexOf, so hostile input (millions of `<`, `<!--` or
 * unclosed `<script`) costs linear time instead of the quadratic backtracking a
 * lazy regex would.
 */
function visibleText(html) {
  const src = String(html).slice(0, VISIBLE_SCAN_CAP);
  const lower = asciiLower(src);
  const out = [];
  const scan = newScan(src);
  let i = 0;
  let nextGt = -2;
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt === -1) { out.push(src.slice(i)); break; }
    out.push(src.slice(i, lt));
    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4);
      i = end === -1 ? src.length : end + 3;
      out.push(' ');
      continue;
    }
    const m = /^<(\/?)([a-z][^\s/>]*)/.exec(lower.slice(lt, lt + 24));
    // Cache the next '>' so a run of '<' with no '>' after it costs one scan, not one per '<'.
    if (nextGt !== -1 && nextGt <= lt) nextGt = src.indexOf('>', lt + 1);
    const gt = m && !m[1] ? openerEnd(src, lt, nextGt) : nextGt;
    if (!m || gt === -1) { out.push(' '); i = lt + 1; continue; }
    if (!m[1] && SKIP_ELEMENTS.has(m[2])) {
      i = skipElement(src, lower, m[2], lt, gt + 1, scan);
      out.push(' ');
      continue;
    }
    if (!m[1] && isHiddenOpen(lower, lt, gt, m[2])) {
      // An element that never closes (an implied </p>) hides only its own tag, not the rest of the page.
      const end = skipSubtree(src, lower, m[2], lt, gt + 1, scan);
      i = end === -1 ? gt + 1 : end;
      out.push(' ');
      continue;
    }
    out.push(/^(br|p|div|li|h[1-6]|tr|section|article|ul|ol|table|header|footer|main)$/.test(m[2]) ? '\n' : ' ');
    i = gt + 1;
  }
  return decodeEntities(out.join('')).replace(/[ \t]+/g, ' ');
}

// An opening tag longer than this is not tested for hidden attributes, so a run of `<a ` with one
// far-away `>` cannot make the attribute test quadratic.
const MAX_TAG_LEN = 4096;
// SVG and MathML elements, the only ones whose `/>` really self-closes (HTML ignores the slash on
// a non-void element: `<div hidden/>` stays open until `</div>`).
const FOREIGN_ELEMENTS = new Set(['svg', 'g', 'path', 'circle', 'rect', 'line', 'polyline', 'polygon', 'ellipse', 'use', 'defs', 'symbol', 'text', 'tspan', 'image', 'stop', 'lineargradient', 'radialgradient', 'clippath', 'mask', 'pattern', 'filter', 'marker', 'desc', 'foreignobject', 'animate', 'set', 'math', 'mi', 'mo', 'mn', 'ms', 'mtext', 'mrow', 'msup', 'msub', 'mfrac', 'msqrt', 'mspace']);
const ATTR_RE = /\s([^\s=>/"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;

/**
 * Index of the `>` that ends the opening tag at `lt`. `plainGt` is the first `>` after `lt`; a `>`
 * inside a quoted attribute value (`<div title="a > b" hidden>`) is not the end, so a tag whose
 * first segment holds a quote is re-read with the quotes tracked. Only that case pays for the
 * re-read, which stops at MAX_TAG_LEN, so a run of `<a "` stays linear. An unterminated quote, or
 * a tag longer than the cap, keeps `plainGt`: the same boundary the walk used before.
 */
function openerEnd(src, lt, plainGt) {
  if (plainGt === -1 || plainGt - lt >= MAX_TAG_LEN) return plainGt;
  if (!/["']/.test(src.slice(lt, plainGt))) return plainGt;
  const limit = Math.min(src.length, lt + MAX_TAG_LEN);
  let quote = '';
  for (let k = lt + 1; k < limit; k++) {
    const ch = src[k];
    if (quote) { if (ch === quote) quote = ''; }
    else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '>') return k;
  }
  return plainGt;
}

/**
 * Does this lowercased opening tag carry a hidden attribute: `hidden` or an inline `display:none`?
 * Attribute names only, so `class="flex hidden"` or `aria-label="no hidden fees"` do not count.
 * `aria-hidden` is not tested: it hides from screen readers, not from sighted readers of the page.
 */
function hasHiddenAttr(tag, name) {
  ATTR_RE.lastIndex = 0;
  const rest = tag.slice(1 + name.length);
  let a;
  while ((a = ATTR_RE.exec(rest))) {
    const value = (a[2] ?? a[3] ?? a[4] ?? '').trim();
    if (a[1] === 'hidden') return true;
    // The property name and its whole value, not a substring: `x-display:none` and
    // `display:none-ish` do not hide anything.
    if (a[1] === 'style' && /(?:^|;)\s*display\s*:\s*none\s*(?:!\s*important\s*)?(?:;|$)/.test(value)) return true;
  }
  return false;
}

/**
 * Does the opener at [lt, gt] end in a `/>` that is syntax? A `/` inside a quoted value, or at the end
 * of an unquoted one (`<g data-x=x/>`, where the value is `x/`), is part of the value, not a self-close.
 */
function endsSelfClosing(src, lt, gt) {
  if (src[gt - 1] !== '/') return false;
  let i = lt + 1;
  while (i < gt && !/[\s/]/.test(src[i])) i++; // tag name
  while (i < gt) {
    const c = src[i];
    if (c === '/') return i === gt - 1;
    if (/\s/.test(c)) { i++; continue; }
    while (i < gt && !/[\s=/]/.test(src[i])) i++; // attribute name
    while (i < gt && /\s/.test(src[i])) i++;
    if (src[i] !== '=') continue;
    i++;
    while (i < gt && /\s/.test(src[i])) i++;
    if (src[i] === '"' || src[i] === "'") { const q = src.indexOf(src[i], i + 1); i = q === -1 || q >= gt ? gt : q + 1; }
    else while (i < gt && !/\s/.test(src[i])) i++; // unquoted: runs to whitespace, `/` included
  }
  return false;
}

/** Is the opener at [lt, gt] an element a reader cannot see? */
function isHiddenOpen(lower, lt, gt, name) {
  // A browser ignores the `/` of `<div hidden/>`: the element stays open. Only foreign (SVG,
  // MathML) elements self-close, so the slash counts as an end there alone.
  const selfClosed = FOREIGN_ELEMENTS.has(name) && endsSelfClosing(lower, lt, gt);
  return !VOID_ELEMENTS.has(name) && !selfClosed && gt - lt < MAX_TAG_LEN && hasHiddenAttr(lower.slice(lt, gt + 1), name);
}

/** Scan state shared by one walk over a page: per-tag-name matching state and a total scan budget. */
function newScan(src) {
  return { names: new Map(), spent: 0, cap: 8 * src.length + 100_000 };
}

// Start tags that end an open `<p>` (HTML's "close a p element" list).
const P_CLOSING_BLOCKS = 'address|article|aside|blockquote|details|dialog|div|dl|fieldset|figcaption|figure|footer|form|h[1-6]|header|hgroup|hr|main|menu|nav|ol|pre|search|section|table|ul';

/**
 * Where a scan resumes after the start tag at `lt`: just past its `>`, with a `>` inside a quoted
 * value not counting. A tag with no `>` in reach leaves the scan where it was (`fallback`). The next
 * `>` is cached on the name's state, so a run of `<` with no `>` costs one scan, not one per `<`.
 */
function tagResume(src, st, lt, fallback) {
  if (st.tg !== -1 && st.tg <= lt) st.tg = src.indexOf('>', lt);
  const end = openerEnd(src, lt, st.tg);
  return end === -1 ? fallback : Math.max(fallback, end + 1);
}

/**
 * Index just past the `</name>` that closes the element opened at `open` (its opener ends before
 * `from`), counting same-name nesting; -1 when it never closes. Openers are asked about in page
 * order, so each name keeps one forward cursor with a stack of open elements and the pairs it has
 * resolved: a run of unclosed openers costs one scan to the end of the page, not one scan each,
 * and distinct names scan only as far as their own close. `scan.spent` caps the total work; once
 * it is spent the answer is -1 (the caller then hides only the opening tag).
 */
function skipSubtree(src, lower, name, open, from, scan) {
  let st = scan.names.get(name);
  // Comments and script/style/noscript contents are not markup: a tag inside one never nests or closes.
  if (!st) {
    // A tag name ends at whitespace, `/` or `>`, so `<main-nav>` is not a `<main>`. The name comes from the page: escape it.
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // A `<p>` has no nesting: the next `<p>` or block-level start tag ends it (an implied `</p>`).
    const impliedEnd = name === 'p' ? `|<(?<blk>${P_CLOSING_BLOCKS})(?![^\\s/>])` : '';
    // A `<template>` opens its own scope: a start tag inside it cannot end the `<p>`, so a `<p>` scan skips it whole.
    const raw = name === 'p' ? 'script|style|noscript|template' : 'script|style|noscript';
    // Any other start tag is matched only to be stepped over: its quoted attribute values can hold a `</name>` or `<name>` that is text, not markup.
    scan.names.set(name, st = { pos: 0, pairs: new Map(), gt: -2, tg: -2, re: new RegExp(`<!--|<(?:${raw})(?![^\\s/>])|<(/?)${escaped}(?![^\\s/>])${impliedEnd}|<[a-z][^\\s/>]*`, 'g') });
  }
  if (st.pairs.has(open)) return st.pairs.get(open);
  if (open < st.pos || scan.spent > scan.cap) return -1; // scanned past it, no close found
  const stack = [open];
  const re = st.re;
  re.lastIndex = from;
  let m;
  while ((m = re.exec(lower))) {
    if (name === 'p' && (m.groups?.blk !== undefined || m[1] === '')) {
      // The element was opened by `open`, and `<p>` never nests, so the first `<p>` or block-level
      // start tag after it ends it, there: not past it.
      st.pairs.set(open, m.index);
      st.pos = m.index;
      scan.spent += m.index - from;
      return m.index;
    }
    if (m[1] === undefined && m[0] !== '<!--' && !/^<(?:script|style|noscript|template)$/.test(m[0])) {
      // Some other element's start tag: continue after its closing `>`, past any quoted value.
      re.lastIndex = tagResume(src, st, m.index, re.lastIndex);
      continue;
    }
    if (m[1] === undefined && m[0] === '<template') {
      // Only a `<p>` scan matches this: jump past the whole (nesting) template.
      const tplGt = src.indexOf('>', m.index);
      re.lastIndex = tplGt === -1 ? src.length : skipElement(src, lower, 'template', m.index, tplGt + 1, scan);
      continue;
    }
    if (m[1] === undefined) {
      // A comment or a raw-text element: jump past it (to the end of the page when it never ends).
      const raw = m[0] === '<!--' ? '-->' : `</${m[0].slice(1)}`;
      const at = lower.indexOf(raw, re.lastIndex);
      if (at === -1) { re.lastIndex = src.length; continue; }
      const end = raw === '-->' ? at + 3 : src.indexOf('>', at);
      re.lastIndex = end === -1 ? src.length : (raw === '-->' ? end : end + 1);
      continue;
    }
    if (!m[1]) {
      const next = tagResume(src, st, m.index, re.lastIndex);
      // `<g/>` self-closes only in SVG/MathML; an HTML `<div/>` stays open, so nest everything else.
      const selfClosed = FOREIGN_ELEMENTS.has(name) && next > m.index + 2 && src[next - 1] === '>' && endsSelfClosing(src, m.index, next - 1);
      if (!selfClosed) stack.push(m.index);
      re.lastIndex = next;
      continue;
    }
    const o = stack.pop();
    if (o === undefined) continue;
    if (st.gt !== -1 && st.gt <= m.index) st.gt = src.indexOf('>', m.index);
    const end = st.gt === -1 ? -1 : st.gt + 1;
    st.pairs.set(o, end);
    if (o === open) { st.pos = re.lastIndex; scan.spent += re.lastIndex - from; return end; }
  }
  st.pos = src.length;
  scan.spent += src.length - from;
  return -1;
}

/**
 * Index just past a script/style/noscript/template element. Scripts, styles and noscript end at
 * the first closing tag, as a browser does (a `<script>` inside a script string does not nest);
 * only `template` nests. src.length when it never closes.
 */
function skipElement(src, lower, name, open, from, scan) {
  if (name === 'template') {
    // Scan budget spent: stop counting nesting and end the template at its first closing tag. Its
    // text is never visible, so never fall back to emitting it; with no closing tag, skip to the end.
    if (scan.spent > scan.cap) {
      const close = lower.indexOf('</template', from);
      const closeEnd = close === -1 ? -1 : src.indexOf('>', close);
      return closeEnd === -1 ? src.length : closeEnd + 1;
    }
    const end = skipSubtree(src, lower, name, open, from, scan);
    return end === -1 ? src.length : end;
  }
  const close = lower.indexOf(`</${name}`, from);
  const closeEnd = close === -1 ? -1 : src.indexOf('>', close);
  return closeEnd === -1 ? src.length : closeEnd + 1;
}

/**
 * Walk the markup a reader could see: not inside a comment, a script/style/template/noscript
 * element, or a hidden container. Calls `onTag(name, isClose, lt, gt)` for every other tag; an
 * `onTag` return of `true` stops the walk. Linear: the next '>' is cached, so a run of '<' with no
 * '>' costs one scan, not one per '<'.
 */
function walkVisibleTags(src, lower, onTag) {
  const scan = newScan(src);
  let i = 0;
  let nextGt = -2;
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt === -1) return;
    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4);
      i = end === -1 ? src.length : end + 3;
      continue;
    }
    const m = /^<(\/?)([a-z][^\s/>]*)/.exec(lower.slice(lt, lt + 24));
    if (nextGt !== -1 && nextGt <= lt) nextGt = src.indexOf('>', lt + 1);
    const gt = m && !m[1] ? openerEnd(src, lt, nextGt) : nextGt;
    if (!m || gt === -1) { i = lt + 1; continue; }
    const name = m[2];
    if (!m[1] && SKIP_ELEMENTS.has(name)) { i = skipElement(src, lower, name, lt, gt + 1, scan); continue; }
    if (!m[1] && isHiddenOpen(lower, lt, gt, name)) {
      const end = skipSubtree(src, lower, name, lt, gt + 1, scan);
      i = end === -1 ? gt + 1 : end;
      continue;
    }
    if (onTag(name, Boolean(m[1]), lt, gt)) return;
    i = gt + 1;
  }
}

/**
 * The visible `<tag>` elements of a page, as `{open, close}` offsets (`close` is the start of the
 * matching `</tag`, or -1 when it never closes). A tag, or a closing tag, inside a comment, script,
 * template or hidden container is not counted, so a `</main>` in a script string never ends a region.
 */
function visibleElements(src, lower, tag) {
  const found = [];
  const stack = [];
  walkVisibleTags(src, lower, (name, isClose, lt) => {
    if (name !== tag) return false;
    if (!isClose) { const el = { open: lt, close: -1 }; found.push(el); stack.push(el); return false; }
    const el = stack.pop();
    if (el) el.close = lt;
    return false;
  });
  return found;
}

/**
 * The <main> (else <article>) region of a page when it has exactly one visible one, so nav and
 * footer chrome stay out of a visible-text JD; the whole page otherwise. The doctype is dropped
 * either way. A tag inside a comment, template or hidden container is not counted. `capped` is
 * true when the page was longer than the scan cap, so the caller can say the text is partial.
 */
function mainRegion(html) {
  const full = String(html);
  const capped = full.length > VISIBLE_SCAN_CAP;
  const src = full.slice(0, VISIBLE_SCAN_CAP).replace(/^\s*<!doctype[^>]*>/i, '');
  const lower = asciiLower(src);
  for (const tag of ['main', 'article']) {
    const els = visibleElements(src, lower, tag);
    if (els.length !== 1 || els[0].close === -1) continue;
    return { region: src.slice(els[0].open, els[0].close), capped };
  }
  return { region: src, capped };
}


/**
 * Did the fetch land on the page that was asked for? A job URL that redirects to
 * a listing or another job would otherwise lend that page's one JobPosting (or
 * its closure) to the requested job. Host `www.` and a trailing slash are not a
 * different page; tracking parameters are ignored.
 *
 * A redirect that only puts a prefix in front of the requested path is the same
 * page when the requested path or query names a job id: a Jibe host sends
 * /jobs/<id> to /careers-home/jobs/<id>, a locale redirect adds /en_US. The host,
 * the query and the requested path (case and a trailing slash aside) must
 * survive, and the prefix must not name an id of its own, so a redirect to a
 * listing, to another id or to an error query is still another page. An id only
 * in the fragment does not count: the server never sees it.
 */
export function sameDocument(requested, final) {
  try {
    const parts = (u) => {
      const x = new URL(u);
      x.hash = '';
      // Tracking parameters are ignored, so they cannot name the job either (utm_id).
      for (const k of [...x.searchParams.keys()]) if (TRACKING_PARAM_RE.test(k)) x.searchParams.delete(k);
      const path = x.pathname.replace(/\/+$/, '').toLowerCase();
      return {
        href: x.href,
        host: x.hostname.toLowerCase().replace(/^www\./, ''),
        path,
        segs: path.split('/').slice(1),
        // Encoded, so a & or = inside a value cannot read as a parameter boundary.
        q: [...x.searchParams].map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).sort().join('&'),
      };
    };
    const a = parts(requested);
    const b = parts(final);
    if (a.host !== b.host || a.q !== b.q) return false;
    if (a.path === b.path) return true;
    const isId = (t) => !STRUCTURAL_TOKEN_RE.test(t);
    if (!jobIdTokens(a.href).some(isId) || !a.path || b.segs.length <= a.segs.length) return false;
    const cut = b.segs.length - a.segs.length;
    const prefix = b.segs.slice(0, cut);
    if (prefix.some((seg) => !seg || (/\d/.test(seg) && isId(seg)))) return false;
    return b.segs.slice(cut).every((seg, i) => seg === a.segs[i]);
  } catch { return false; }
}

// A script-toggled expiry view that is always present in the static markup (Phenom).
const EXPIRE_TEMPLATE_RE = /\b(?:job-expire-view|expire-job-view|job-expire-block)\b/i;
// `job-expired-view` is also a natural name for a visible closure banner, so
// that spelling counts only on a tag that shows a script toggles it.
const EXPIRED_VIEW_RE = /\bjob-expired-view\b/i;
const SCRIPT_TOGGLED_RE = /\bph-page-state\s*=|\bphw-d-none\b/i;

function isExpiryViewTag(tag) {
  return EXPIRE_TEMPLATE_RE.test(tag) || (EXPIRED_VIEW_RE.test(tag) && SCRIPT_TOGGLED_RE.test(tag));
}

/** The markup with script/style elements and comments removed (linear, indexOf-based). */
function withoutScripts(html) {
  const src = String(html).slice(0, VISIBLE_SCAN_CAP);
  const lower = asciiLower(src);
  const out = [];
  let i = 0;
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt === -1) { out.push(src.slice(i)); break; }
    out.push(src.slice(i, lt));
    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4);
      i = end === -1 ? src.length : end + 3;
      continue;
    }
    const m = /^<(script|style)\b/.exec(lower.slice(lt, lt + 10));
    if (m) {
      const close = lower.indexOf(`</${m[1]}`, lt + 1);
      const closeEnd = close === -1 ? -1 : src.indexOf('>', close);
      i = closeEnd === -1 ? src.length : closeEnd + 1;
      continue;
    }
    out.push('<');
    i = lt + 1;
  }
  return out.join('');
}

const VOID_ELEMENTS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

/**
 * Remove every element whose opening tag carries the expiry-view marker. One forward pass: the next
 * '>' is cached, tags are length-capped before the marker test, and nesting is a counter, so hostile
 * markup (a run of '<a', deep nesting) costs time linear in the page, never quadratic.
 */
function withoutExpiryViews(html) {
  const src = String(html);
  const lower = asciiLower(src);
  const out = [];
  let i = 0; let nextGt = -2; let skipName = ''; let depth = 0;
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt === -1) { if (!skipName) out.push(src.slice(i)); break; }
    if (!skipName) out.push(src.slice(i, lt));
    if (nextGt !== -1 && nextGt <= lt) nextGt = src.indexOf('>', lt + 1);
    const gt = nextGt;
    const m = /^<(\/?)([a-z][^\s/>]*)/.exec(lower.slice(lt, lt + 24));
    if (!m || gt === -1) { if (!skipName) out.push('<'); i = lt + 1; continue; }
    if (skipName) {
      if (m[2] === skipName) {
        if (m[1]) { if (--depth === 0) skipName = ''; } else depth++;
      }
      i = gt + 1;
      continue;
    }
    if (!m[1] && isExpiryViewTag(src.slice(lt, Math.min(gt, lt + 4096)))) {
      out.push(' ');
      // A void element (img, br, ...) or a self-closed tag has no end tag: drop just the tag.
      if (!VOID_ELEMENTS.has(m[2]) && lower[gt - 1] !== '/') { skipName = m[2]; depth = 1; }
    } else out.push(src.slice(lt, gt + 1));
    i = gt + 1;
  }
  return out.join('');
}

/**
 * Does the page's visible text say the posting is closed? JSON-LD often carries
 * no expiry, and a closure banner lives in the visible markup that the JD
 * extraction never reads, so check it with the repo's own classifier.
 *
 * @returns {string|null} evidence, or null when the page does not say so
 */
function visibleClosureEvidence(html, url, finalUrl, now = new Date()) {
  // Phenom career sites (observed on careers.roberthalf.com, every live posting) ship the
  // "the job you are trying to apply for has been filled" view inside the page markup and
  // show or hide it with script. Static HTML cannot say which, so the banner text proves
  // nothing there; only structured data (validThrough, an ATS flag) can still close it.
  // Only a marker in the page's own markup counts: one inside a script, style or comment
  // (a bundle that merely names the class) must not suppress a separate closure banner.
  // The expiry view itself is dropped; any other closure banner on the page still counts.
  const markup = withoutExpiryViews(withoutScripts(html));
  const verdict = classifyLiveness({ status: 200, requestedUrl: url, finalUrl, bodyText: visibleText(markup), now });
  return verdict.result === 'expired' && VISIBLE_CLOSURE_CODES.has(verdict.code)
    ? `page text: ${verdict.reason}`.slice(0, 200)
    : null;
}

/**
 * Closure evidence for a page already downloaded (the batch runner's static fetch): an
 * expired JobPosting validThrough, or closure text in the visible page. Null when the
 * page does not say it is closed.
 * @returns {string|null}
 */
export function pageClosureEvidence(html, url, finalUrl = url) {
  // Same gates as fetchJdFromPage: a redirect to another page is not this posting's closure,
  // an ambiguous page proves nothing, and the HTML is capped so hostile input stays cheap.
  if (finalUrl && !sameDocument(url, finalUrl)) {
    // Off the requested page: its text is not this posting's. Only the URL itself can still
    // say closed (a redirect to an error or "job not found" address).
    const verdict = classifyLiveness({ status: 200, requestedUrl: url, finalUrl, bodyText: '', now: new Date() });
    return verdict.result === 'expired' && verdict.code === 'expired_url' ? `redirect: ${verdict.reason}`.slice(0, 200) : null;
  }
  // A page past the cap cannot be checked whole: a second posting after the prefix could be hidden,
  // so nothing page-derived counts as closure (the URL check above and the ATS API still do).
  if (String(html).length > PAGE_HTML_CAP) return null;
  const capped = String(html);
  const { found, ambiguous } = inspectPage(capped, Date.now(), url);
  if (ambiguous) return null;
  if (found?.closed) return found.evidence;
  return visibleClosureEvidence(capped, url, finalUrl);
}

// Where the page stops being about this job.
const AFTER_JD_RE = /^(?:(?:related|similar|recommended|other|more|recent|latest|featured) (?:jobs|roles|positions|openings|opportunities|vacancies)|(?:jobs|roles) (?:you may|like this|for you)|you (?:may|might) also (?:like|be interested)|share this|(?:sign up for|get|create) (?:a )?job alerts?|looking for something else)/i;
const alphanumeric = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * The structured JD plus the sections the page shows only in its HTML.
 *
 * deshaw.com's JobPosting carries the opening paragraph and leaves "What you'll
 * do day-to-day" and "What we're looking for" to the page. They are added only
 * when the page's visible text repeats the end of the structured text and goes
 * on to a section heading the structured text lacks; otherwise the text comes
 * back unchanged. Lines the page also shows before that point (its menus,
 * repeated) are left out. Pure — exported for tests.
 */
export function withMissingSections(text, html) {
  const lines = visibleText(mainRegion(html).region).split('\n').map((line) => line.trim()).filter(Boolean);
  const tail = alphanumeric(text).slice(-60);
  if (tail.length < 30) return text;
  // The last line in which the structured text's ending completes.
  // A summary higher up may repeat it, so the search does not stop at the first,
  // only where the posting ends: a related job's card may repeat it too.
  let shown = '';
  let end = -1;
  for (let i = 0; i < lines.length; i++) {
    if (end !== -1 && AFTER_JD_RE.test(lines[i])) break;
    shown = shown.slice(-(tail.length - 1)) + alphanumeric(lines[i]);
    if (shown.includes(tail)) end = i;
  }
  if (end === -1) return text;
  // Headings only: a sentence that mentions requirements is not that section.
  const have = new Set(text.split('\n').filter(isJdHeading).map(alphanumeric));
  // Found first: a heading past it belongs to another job.
  const after = lines.findIndex((line, i) => i > end && AFTER_JD_RE.test(line));
  const stop = after === -1 ? lines.length : after;
  const start = lines.findIndex((line, i) => i > end && i < stop && isJdHeading(line) && !have.has(alphanumeric(line)));
  if (start === -1) return text;
  const before = new Set(lines.slice(0, end + 1));
  const rest = lines.slice(start, stop).filter((line) => !before.has(line)).join('\n');
  return wordCount(rest) >= MIN_MISSING_WORDS ? `${text.trimEnd()}\n\n${rest}` : text;
}

/**
 * ATS results are capped by browser-extract's compactText, which marks a cut
 * with a bare trailing `…`. Nothing downstream recognises that, so turn it into
 * the same explicit notice a cut page JD carries. Text that was not cut is
 * returned unchanged. Pure — exported for tests.
 *
 * @param {string} text
 * @param {number} cap the cap the text was compacted to
 */
export function markCappedAtsText(text, cap) {
  if (text.length !== cap + 1 || !text.endsWith('\u2026')) return text;
  return `${text.slice(0, -1).trimEnd()}\n\n${TRUNCATION_NOTICE(cap)}`;
}

/**
 * @param {string} url
 * @param {number} [textCap]
 * @param {number} [timeoutMs]
 * @param {{visibleFallback?: boolean, onFailure?: (err: any) => void}} [opts] onFailure: gets the
 *   request error (with its `status`) behind a null. visibleFallback: when the page carries no structured
 *   JD, return its visible text if it is posting-sized (#7507). Off by default: visible text of an
 *   unknown page can be a listing or a shell, so only a caller that has no other way to read the
 *   page (a worker whose WebFetch is intercepted) asks for it.
 * @returns {Promise<{url: string, title: string, text: string, method: string, closed?: boolean, evidence?: string, ambiguous?: boolean}|null>}
 */
export async function fetchJdFromPage(url, textCap = 20_000, timeoutMs = 15_000, opts = {}) {
  let host;
  try { host = new URL(url).hostname; } catch { return null; }
  if (isLinkedInHost(host)) return null;
  if (isTelegramPostPermalink(url)) return null;
  const page = await fetchHtml(url, timeoutMs, opts.onFailure);
  if (!page) return null;
  if (page.finalUrl && !sameDocument(url, page.finalUrl)) return null;
  if (page.gone) return { url, title: '', text: '', method: 'http-gone', closed: true, evidence: `HTTP ${page.gone}` };
  const { found, ambiguous } = inspectPage(page.html, Date.now(), url);
  if (!found) {
    // A denial page served as HTTP 200 is neither a JD nor a closure. A page with
    // a structured JD is a posting, even when its form carries such a check.
    const challenge = htmlChallenge(page.html);
    if (challenge) {
      opts.onFailure?.(Object.assign(new Error('the site shows a CAPTCHA or a Cloudflare challenge instead of the posting'), { code: 'bot_challenge', captcha: challenge === 'captcha' }));
      return null;
    }
    // No extractable JD, but a closure banner is still an answer: exit 3, not a plain miss.
    // Not on an ambiguous page, though: its text may be a listing's, not this posting's.
    const only = ambiguous ? null : visibleClosureEvidence(page.html, url, page.finalUrl);
    if (only) return { url, title: '', text: '', method: 'visible-closure', closed: true, evidence: only };
    // A page with several postings is a listing: say so (fetch-jd exit 4) instead of a plain miss, so a
    // caller does not go on to read the same page in a browser and score the listing as one job.
    if (opts.visibleFallback && ambiguous) return { url, title: '', text: '', method: 'ambiguous-page', ambiguous: true };
    if (opts.visibleFallback) {
      const { region, capped } = mainRegion(page.html);
      const text = visibleText(region).replace(/[ \t]*\n[ \t\n]*/g, '\n').trim();
      if (wordCount(text) >= MIN_PAGE_JD_WORDS) {
        // A page longer than the scan cap is read in part: say so, as the structured path does.
        const body = capJdText(text, textCap);
        const partial = capped && !body.endsWith(TRUNCATION_NOTICE(textCap));
        return { url, title: '', text: partial ? `${body}\n\n${TRUNCATION_NOTICE(VISIBLE_SCAN_CAP)}` : body, method: 'visible-text' };
      }
    }
    return null;
  }
  if (found.closed) return { url, title: '', text: '', method: found.method, closed: true, evidence: found.evidence };
  const visibleClosure = visibleClosureEvidence(page.html, url, page.finalUrl);
  if (visibleClosure) return { url, title: '', text: '', method: 'visible-closure', closed: true, evidence: visibleClosure };
  // The added places must not change what a reader accepts: not cut a description that fits
  // without them, nor lift a short one over the web prefetch's minimum length.
  const full = withMissingSections(found.text, page.html);
  const bareFull = found.bareText && withMissingSections(found.bareText, page.html);
  const bare = bareFull && (full.length > textCap || bareFull.length < MIN_WEB_PREFETCH_CHARS);
  return { url, title: found.title ?? '', text: capJdText(bare ? bareFull : full, textCap), method: found.method };
}
