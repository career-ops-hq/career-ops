// @ts-check
// Pure, side-effect-free Gmail helpers. Ported verbatim from the gmail-helpers
// contributed by @SparshGarg999 in #1203 (with thanks). Files prefixed with _
// are never discovered as plugins.

import { decodeEntities } from '../../providers/_html-entities.mjs';
import { HTML_TAG_RE } from '../../providers/_html-to-text.mjs';
import { linkedInPathJobId } from '../../lib/linkedin-url.mjs';
import { fragmentPostingId } from '../../url-key.mjs';

/** `&` as HTML writes it in a link: `&amp;`, `&#38;` or `&#x26;`. */
const AMPERSAND_RE = /&(?:amp|#0*38|#x0*26);/gi;
const TEXT_BREAK_RE = /^<\/?(?:br|hr|p|div|li|ul|ol|h[1-6]|section|article|header|footer|main|blockquote|pre|table|tr|th|td)[\s/>]/i;

/**
 * Extract all http/https URLs from a string (plain text or HTML). Normalizes
 * encoded ampersands and strips trailing punctuation. Dedups.
 * @param {string} body
 * @returns {string[]}
 */
export function extractUrls(body) {
  if (!body) return [];
  const urls = [];
  const regex = /https?:\/\/[^\s"'<>\(\)]+/gi;
  let match;
  while ((match = regex.exec(body)) !== null) {
    const url = match[0].replace(/[.,;:!?]+$/, '').replace(AMPERSAND_RE, '&');
    urls.push(url);
  }
  return [...new Set(urls)];
}

/**
 * Visible text of each `<a href>` in an HTML body, keyed by its URL (with
 * ampersands decoded, as extractUrls returns it). A digest alert (one email,
 * many jobs, e.g. x28 / jobagent.ch) names each job only in its link text; the
 * subject names none. First text wins for a URL linked twice. A link with the
 * `hidden` attribute is skipped; CSS visibility is not evaluated.
 * @param {string} body
 * @returns {Map<string, string>}
 */
export function extractLinkTexts(body) {
  const texts = new Map();
  if (!body) return texts;
  // Match whole tags so a quoted ">" or "<!--" stays inside its attribute.
  const tags = new RegExp(`<!--|${HTML_TAG_RE.source}`, 'gi');
  const attrs = /\s([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let url = '';
  let parts = [];
  let start = 0;
  for (let match; (match = tags.exec(body));) {
    const tag = match[0];
    if (url && match.index > start) parts.push(decodeEntities(body.slice(start, match.index)));
    if (tag === '<!--') {
      const end = body.indexOf('-->', tags.lastIndex);
      if (end < 0) break;
      tags.lastIndex = end + 3;
    } else if (/^<(script|style)[\s/>]/i.test(tag)) {
      const close = /^<script/i.test(tag) ? /<\/script\s*>/gi : /<\/style\s*>/gi;
      close.lastIndex = tags.lastIndex;
      if (!close.test(body)) break;
      tags.lastIndex = close.lastIndex;
    } else if (/^<a[\s>]/i.test(tag)) {
      parts = [];
      const values = new Map();
      for (const [, rawName, double, single, bare] of tag.matchAll(attrs)) {
        const name = rawName.toLowerCase();
        if (!values.has(name)) values.set(name, double ?? single ?? bare ?? '');
      }
      url = values.has('hidden') ? '' : (values.get('href') ?? '').replace(AMPERSAND_RE, '&');
    } else if (url && TEXT_BREAK_RE.test(tag)) {
      parts.push(' ');
    } else if (url && /^<\/a\s*>$/i.test(tag)) {
      const text = parts.join('').replace(/\s+/g, ' ').trim().slice(0, 200);
      if (text && !texts.has(url)) texts.set(url, text);
      url = '';
    }
    start = tags.lastIndex;
  }
  return texts;
}

/** File types that are page furniture (logos, webfonts, media), never a posting. */
const ASSET_EXT_RE =
  /\.(jpe?g|png|gif|svg|webp|avif|ico|bmp|tiff?|css|js|mjs|woff2?|ttf|otf|eot|mp4|webm|mp3|wav)(\?|#|$)/i;

/** Subdomains that only ever serve static files. */
const ASSET_HOST_PREFIXES = ['cdn.', 'static.', 'assets.', 'img.', 'images.', 'media.'];

/**
 * Mail-vendor and ad-network domains. Matched anywhere in the hostname: a
 * posting is never hosted on one of these.
 */
const TRACKER_HOST_PARTS = [
  'doubleclick', 'googleadservices', 'googlesyndication', 'mailgun', 'mandrill',
  'mjml', 'openpixel', 'sendgrid', 'w3.org',
];

/**
 * Words that mark a click tracker, pixel or list-management link. Matched only
 * as a whole hostname word or a whole path segment, never as a substring of the
 * URL: `boards.greenhouse.io/clickhouse/jobs/1`, `jobs.lever.co/acme/fast-track-engineer`
 * and `?gh_src=newsletter` are all real postings.
 */
const TRACKER_WORDS = new Set([
  'click', 'clicks', 'newsletter', 'newsletters', 'openpixel', 'opt-out', 'optout',
  'profile', 'subscribe', 'subscription', 'subscriptions', 'track', 'tracker', 'tracking',
  'unsubscribe',
]);

/** Host-plus-path fragments that are account or legal pages, not postings. */
const NON_POSTING_PATHS = ['github.com/login'];

/**
 * Is a URL clean and relevant (not a click tracker, unsubscribe link, or pixel)?
 * The query string is never read for tracker words: ATS postings routinely
 * carry `gh_src=newsletter` or `utm_medium=click` and are still postings.
 * @param {string} url
 * @returns {boolean}
 */
export function isCleanUrl(url) {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    const path = u.pathname.toLowerCase();
    if (TRACKER_HOST_PARTS.some(part => host.includes(part))) return false;
    // Hostname words: `click.mail.example.com`, `email-tracking.example.com`.
    // A label is split on `-` so a tracker word joined to another word still
    // counts, while `clickup.wd5.myworkdayjobs.com` does not.
    if (host.split('.').flatMap(label => label.split('-')).some(w => TRACKER_WORDS.has(w))) return false;
    // Path segments, whole, with any file extension dropped: `/ls/click`,
    // `/track/open`, `/unsubscribe.php`. A slug such as `fast-track-engineer`
    // or `trackman` is one segment and does not match.
    const segments = path.split('/').map(seg => {
      try { return decodeURIComponent(seg); } catch { return seg; }
    }).map(seg => seg.toLowerCase().replace(/\.[a-z0-9]+$/, ''));
    if (segments.some(seg => TRACKER_WORDS.has(seg))) return false;
    if (NON_POSTING_PATHS.some(prefix => `${host}${path}`.includes(prefix))) return false;
    // The shapes of a LinkedIn job link are known (lib/linkedin-url.mjs), so any
    // other LinkedIn link names no job: alert settings, unsubscribe, a saved
    // search, the feed, a member page. A /jobs/view/ link the parser cannot read
    // is kept: a message left with no lead is marked processed and not read again.
    if (/(^|\.)linkedin\.com$/.test(host) && !linkedInPathJobId(u)
      && !/^\/(comm\/)?jobs\/view\/[^/]/.test(path)) return false;
    // Page assets, not postings. Job-alert emails embed one company logo per job,
    // and those URLs pass every check above: https, no tracker keyword, hosted on
    // the board's own domain. They land in the pipeline as untitled "job leads" you
    // have to click to discover are 160x160 PNGs. Extension check first (query
    // string included, since CDNs append cache-busters), then the CMS upload paths
    // and asset subdomains that serve files without one.
    if (ASSET_EXT_RE.test(u.pathname + u.search)) return false;
    if (/\/(wp-content|wp-includes)\//i.test(u.pathname)) return false;
    if (host === 'fonts.googleapis.com' || host === 'fonts.gstatic.com') return false;
    if (ASSET_HOST_PREFIXES.some(prefix => host.startsWith(prefix))) return false;
    // Alert-management hosts. These carry the recipient's own alert/unsubscribe
    // token in the query string: not a posting, and not something to write into a
    // file. Only reachable since quoted-printable parts are decoded — before that
    // the URL arrived cut at the fold (`https://subscriptio=`).
    if (/^subscriptions?\./.test(host)) return false;
    // A board's homepage (alert footers link it, often with utm_ or language tags)
    // is never a posting; a root URL carrying a real query such as `?gh_jid=` is kept,
    // and so is a hash-routed posting such as `/#/jobs/123`.
    if (path === '/' && !fragmentPostingId(u.hash)
      && [...u.searchParams.keys()].every(k => /^(utm_|lang$|locale$|hl$)/i.test(k))) return false;
    return u.protocol === 'https:';
  } catch {
    return false;
  }
}

// Gmail stamps its own verdict with the authserv-id `mx.google.com`. RFC 8601 §5
// only requires a receiver to strip Authentication-Results headers claiming its
// OWN authserv-id, so a header the sender wrote under any other id survives
// delivery byte-for-byte: `Authentication-Results: evil.test; dmarc=pass
// header.from=linkedin.com` arrives exactly as sent, sitting below Gmail's real
// verdict. Reading those is letting the sender grade their own homework.
/** Gmail's own authserv-id, with the optional RFC 8601 authres-version. */
const GMAIL_AUTHSERV_ID = /^mx\.google\.com(?:\s+\d+)?$/i;

/**
 * Split an Authentication-Results value into its clauses in one pass, dropping
 * comments and respecting quoted strings.
 *
 * Both matter for a security decision. `smtp.mailfrom=` carries the sender's own
 * MAIL FROM, and RFC 5321 lets a quoted local-part hold `;`, so a naive split
 * would let a sender forge a clause boundary and open a clause of their own.
 * Comments nest, so they are tracked with a depth counter rather than a repeated
 * regex — linear in the length of the value however deeply they are nested.
 * @param {string} value
 * @returns {string[]} clauses, in order, trimmed
 */
function authResultsClauses(value) {
  const clauses = [];
  let current = '';
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === '\\' && i + 1 < value.length && (quoted || depth > 0)) {
      if (depth === 0) current += ch + value[i + 1];
      i++;
      continue;
    }
    if (quoted) {
      current += ch;
      if (ch === '"') quoted = false;
      continue;
    }
    if (depth > 0) {
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      continue;
    }
    if (ch === '(') { depth++; current += ' '; continue; }
    if (ch === '"') { quoted = true; current += ch; continue; }
    if (ch === ';') { clauses.push(current.trim()); current = ''; continue; }
    current += ch;
  }
  clauses.push(current.trim());
  return clauses;
}

/**
 * Gmail's own DMARC clause, when it passed. '' otherwise — including when Gmail
 * reported a failure, when the domain publishes no DMARC record at all, and when
 * the only Authentication-Results present were written by someone else.
 *
 * The clause is read whole rather than by scanning the header for `dmarc=pass`
 * anywhere in it: `dmarc=fail reason="not dmarc=pass"` is a real shape.
 * @param {Array<{ name: string, value: string }>} headers
 * @returns {string} the `dmarc=pass …` clause, or ''
 */
function gmailDmarcClause(headers) {
  for (const h of Array.isArray(headers) ? headers : []) {
    if (h?.name?.toLowerCase() !== 'authentication-results') continue;
    const clauses = authResultsClauses(h.value || '');
    if (!GMAIL_AUTHSERV_ID.test(clauses[0])) continue;
    for (const clause of clauses.slice(1)) {
      if (/^dmarc\s*=\s*pass\b/i.test(clause)) return clause;
    }
    // Gmail spoke and it was not a pass. No header below it overrides that.
    return '';
  }
  return '';
}

/**
 * DMARC alignment check (anti-spoof gate, fail-closed). Only mail whose *Gmail*
 * Authentication-Results header reports dmarc=pass is trusted; a header carrying
 * any other authserv-id is the sender's own claim and is ignored.
 * @param {Array<{ name: string, value: string }>} headers
 * @returns {boolean}
 */
export function isAuthenticEmail(headers) {
  if (!Array.isArray(headers)) return false;
  return gmailDmarcClause(headers) !== '';
}

/**
 * Parse a role and company from a job-alert subject line.
 * Supports:
 * - "{Company} is hiring (a|an|:)? {Role}" (LinkedIn alerts)
 * - "{Role} at {Company}" (generic / recruiter alerts)
 * - "{Role} @ {Company}" (Indeed alerts; requires spaces around `@` so email addresses never match)
 * @param {string} subject
 * @returns {{ role: string, company: string } | null}
 */
export function parseRoleAtCompany(subject) {
  if (!subject) return null;
  let clean = subject.replace(/^(re|fwd|new match|job alert|alert|match|notification|alert for|daily alert for):\s*/i, '').trim();
  clean = clean.split(/\s+[-|]\s+/)[0].trim();
  const stripEllipsis = (s) => s.replace(/(?:\.\.\.|…)+$/, '').trim();
  const accept = (rawRole, rawCompany) => {
    const role = stripEllipsis(rawRole);
    const company = stripEllipsis(rawCompany);
    if (role && company && !/^(?:a|an)$/i.test(role) && role.length < 100 && company.length < 100) {
      return { role, company };
    }
    return null;
  };
  const splitRoleCompany = (text) =>
    text.match(/^(.+?)\s+@\s+(.+)$/) || text.match(/^(.+?)\s+at\s+(.+)$/i);
  const hiringMatch = clean.match(/^(.+?)\s+is\s+hiring:?(?:\s+(?:a|an)\b)?\s+(.+)$/i);
  if (hiringMatch) {
    const nested = splitRoleCompany(hiringMatch[2]);
    if (nested) return accept(nested[1], nested[2]);
    return accept(hiringMatch[2], hiringMatch[1]);
  }
  const match = splitRoleCompany(clean);
  if (match) return accept(match[1], match[2]);
  return null;
}

/**
 * Decode a quoted-printable body.
 *
 * Needed because Gmail hands some parts through with their transfer encoding
 * intact, and quoted-printable does two things that break the URL sweep: it
 * folds long lines with a trailing `=` (which splits a job URL across two lines
 * mid-token) and it escapes every `=` in a query string as `=3D` (so `jk=c3626a…`
 * arrives as `jk=3Dc3626a…`, a plausible-looking id for a posting that does not
 * exist). Decoding is done byte-wise and only then read as UTF-8, because one CJK
 * character is three separate `=XX` escapes and decoding them individually
 * yields mojibake.
 * @param {string} text
 * @returns {string}
 */
export function decodeQuotedPrintable(text) {
  const unfolded = text.replace(/=\r?\n/g, '');
  const bytes = [];
  for (let i = 0; i < unfolded.length; i++) {
    if (unfolded[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(unfolded.slice(i + 1, i + 3))) {
      bytes.push(parseInt(unfolded.slice(i + 1, i + 3), 16));
      i += 2;
      continue;
    }
    // A code point, not a code unit. Quoted-printable is supposed to escape every
    // non-ASCII byte, but senders emit raw UTF-8 in these parts anyway, and an
    // astral character is two UTF-16 halves — encoding each half alone yields two
    // U+FFFD.
    const cp = String.fromCodePoint(/** @type {number} */ (unfolded.codePointAt(i)));
    for (const b of Buffer.from(cp, 'utf-8')) bytes.push(b);
    i += cp.length - 1;
  }
  return Buffer.from(bytes).toString('utf-8');
}

/**
 * @param {any} part
 * @param {string} name lowercased header name
 */
const partHeader = (part, name) =>
  (part?.headers || []).find(h => h.name?.toLowerCase() === name)?.value || '';

/**
 * Whether text still reads as quoted-printable: it has an `=`, and every `=`
 * opens an escape (two uppercase hex digits, RFC 2045 §6.7) or a soft line
 * break. Encoded text can hold no other `=`, since a literal one is written
 * `=3D`. Decoded text almost always has one: any query string does
 * (`from=ja`, `q=python`).
 * @param {string} text
 * @returns {boolean}
 */
export function stillQuotedPrintable(text) {
  return text.includes('=') && !/=(?![0-9A-F]{2}|\r?\n)/.test(text);
}

/**
 * Decode one MIME part's own body: base64url off the wire, then its declared
 * transfer encoding when the body still carries it.
 *
 * Only a part that *declares* quoted-printable is decoded. Sniffing the content
 * of an undeclared part for a trailing-`=` fold looks tempting and is wrong in
 * the common case: RFC 2045 makes 7bit the default, plenty of senders omit the
 * header entirely, and an ordinary 7bit body that happens to wrap after
 * `?gh_src=` would then have the fold eaten and `=ab` read as a byte.
 *
 * The declaration alone is not enough either. Gmail's `format=full` usually
 * hands a part over already decoded while its header still reads
 * `quoted-printable`; decoding that a second time reads every `=XX` that
 * happens to follow an `=` as a byte, so `jk=2e3cae2d81bbe264` loses its `jk`
 * parameter and the posting URL is gone. A declared part is therefore decoded
 * only while it still reads as encoded (stillQuotedPrintable).
 * @param {any} part
 * @returns {string}
 */
function decodePartText(part) {
  if (!part?.body?.data) return '';
  const base64 = part.body.data.replace(/-/g, '+').replace(/_/g, '/');
  const text = Buffer.from(base64, 'base64').toString('utf-8');
  const encoding = partHeader(part, 'content-transfer-encoding').trim().toLowerCase();
  return encoding === 'quoted-printable' && stillQuotedPrintable(text) ? decodeQuotedPrintable(text) : text;
}

/**
 * Recursively decode a Gmail message payload's body parts to text: base64url,
 * then each part's declared transfer encoding.
 * @param {any} payload
 * @param {string[]} [htmlParts] Collect each HTML part separately for link titles.
 * @returns {string}
 */
export function getMessageBody(payload, htmlParts) {
  if (!payload) return '';
  let body = decodePartText(payload);
  if (body && /^text\/html(?:;|$)/i.test(payload.mimeType)) htmlParts?.push(body);
  for (const part of payload.parts || []) body += getMessageBody(part, htmlParts);
  return body;
}

/**
 * Best-effort company name from a known ATS URL (greenhouse/lever slug).
 * @param {string} url
 * @returns {string}
 */
export function companyFromUrl(url) {
  try {
    const { hostname, pathname } = new URL(url);
    if (hostname === 'boards.greenhouse.io' || hostname.endsWith('.greenhouse.io') ||
        hostname === 'jobs.lever.co' || hostname.endsWith('.lever.co')) {
      const parts = pathname.split('/').filter(Boolean);
      if (parts.length > 0) return parts[0];
    }
  } catch { /* malformed → no company */ }
  return '';
}
