/**
 * privacy-guard.mjs — centralized PII privacy guard for outbound LLM requests.
 *
 * WHAT IT IS FOR
 * --------------
 * career-ops sends CV text, profile data and job descriptions to external LLM
 * providers. This module is the single policy object that decides whether a
 * fully-built request is allowed to leave the machine. It is enforced at the
 * outbound request boundary (see `lib/llm-outbound.mjs` and
 * `lib/pii-interceptor.mjs`), never at prompt-construction time, so a caller
 * cannot accidentally send a request the guard would have blocked.
 *
 * TWO TIERS OF PROTECTION
 * -----------------------
 * 1. CONFIGURED PROTECTED VALUES — exact values the user has declared sensitive
 *    in `config/privacy.yml` (email, phone, address, portfolio URLs, salary,
 *    and any free-form custom strings). These are normalized before comparison
 *    so case, spacing and number-formatting variants still match (see
 *    `normalizeValue`).
 * 2. AUTOMATICALLY DETECTED PII — recognizable patterns (email addresses, phone
 *    numbers, social/profile URLs) found anywhere in the request. Only the
 *    pattern kinds the user enables are detected. When no config/privacy.yml
 *    exists, auto-detection is opt-in (off by default) so third-party job
 *    postings containing recruiter emails or phone numbers are not blocked.
 *
 * Ordinary professional information — skills, employers, dates, education,
 * achievements, the job description itself — is NOT matched by either tier
 * unless the user explicitly configures those strings. The policy is explicit:
 * nothing is blocked merely for being personal.
 *
 * FAIL-CLOSED
 * -----------
 * The guard distinguishes "I inspected the payload and found nothing" from "I
 * could not inspect the payload". The latter (unreadable/unserializable
 * request, unreadable config that is present but broken) raises instead of
 * returning a pass, so a request is never sent on the strength of a check that
 * did not actually run. The one deliberate exception is a config file that is
 * simply ABSENT: that is a documented, safe state meaning "no configured
 * values", and it is reported as such rather than treated as a failure.
 *
 * NO VALUE LEAKAGE
 * ----------------
 * A blocked request raises `PrivacyGuardError` (or the legacy `PiiGuardError`
 * alias). The message names the CATEGORY of what was found — never the value,
 * never a fragment, length or hash of it. Neither the error nor any diagnostic
 * this module emits contains the matched text.
 *
 * LIMITATIONS (documented, not hidden)
 * ------------------------------------
 * - Pattern detection is heuristic. It catches recognizable emails/phones/URLs;
 *   it does NOT catch indirect, encoded, obfuscated, base64'd, spelled-out, or
 *   paraphrased PII, aliases, or values the user did not configure.
 * - A configured value shorter than the length floors is not guarded, because
 *   guarding it would block ordinary prose (see MIN_TEXT_LEN / MIN_DIGITS_*).
 *   Store money as absolute annual amounts so they stay guardable.
 * - Enforcement only exists on the request paths that actually call the guard.
 *   It is not a guarantee of anonymity, only a check at the boundary.
 *
 * Design reference: the `PIIGuard` class in the `hunter` project
 * (`src/llm.py`, `tests/test_pii_guard.py`), adapted to career-ops' Node/ESM
 * architecture, extended with pattern detection and fail-closed config
 * handling. Not copied — the layering, error taxonomy, config surface and
 * enforcement points here are career-ops' own.
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadYaml } from './yaml-document.mjs';
import { getCareerOpsRoot } from '../path-resolver.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * The category name used in errors and diagnostics. Deliberately closed: an
 * error must not echo user input, so the only thing it ever interpolates is one
 * of these constants plus a count.
 */
export const CATEGORY = Object.freeze({
  CONFIGURED_TEXT: 'configured protected value',
  CONFIGURED_NUMBER: 'configured protected number',
  EMAIL: 'email address',
  PHONE: 'phone number',
  PROFILE_URL: 'personal profile URL',
});

/**
 * A blocked request. Distinct from a network or config error so callers (and
 * tests) can tell "policy refused this" from "the request was malformed".
 *
 * `category` is a CATEGORY constant. `hits` is the number of distinct protected
 * values found — a count, never the values.
 */
export class PrivacyGuardError extends Error {
  constructor(category, { hits = 1, detail = '' } = {}) {
    const suffix = hits > 1 ? ` (${hits} matches)` : '';
    super(
      `Privacy guard blocked an outbound LLM request: it contains a ${category}${suffix}. ` +
        `${detail ? detail + ' ' : ''}` +
        'Nothing was sent. Remove or generalize the value, or (only if you understand the ' +
        'risk) adjust config/privacy.yml.'
    );
    this.name = 'PrivacyGuardError';
    this.code = 'PRIVACY_GUARD_BLOCKED';
    this.category = category;
    this.hits = hits;
    this.safeToSend = false;
  }
}

/**
 * Legacy alias. The earlier redaction flow imports `PiiGuard` / the token API;
 * both names resolve to the same class so the two generations of the guard
 * cannot diverge.
 */
export const PiiGuardError = PrivacyGuardError;

/** A config file that is present but cannot be used. Never thrown for "absent". */
export class PrivacyConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PrivacyConfigError';
    this.code = 'PRIVACY_GUARD_CONFIG';
  }
}

/**
 * Floors that keep ordinary prose from being blocked.
 *
 * A protected value shorter than these is not guarded: a 2-character "value"
 * would match inside unrelated words, and guarding a bare 3-digit number would
 * refuse every posting that mentions a team size. Hunter arrived at the same
 * shape (`MIN_TEXT_LEN = 5`, `MIN_DIGITS_SUBSTR = 7`, `MIN_DIGITS_RUN = 5`) and
 * the numbers are kept because the reasoning transfers directly.
 */
export const MIN_TEXT_LEN = 5;
export const MIN_DIGITS_SUBSTR = 7;
export const MIN_DIGITS_RUN = 5;

/**
 * Fold every run of whitespace to one space. A name wrapped across a line in a
 * PDF, or typed with a non-breaking or double space, is still the same name;
 * `\s` covers the tab, newline, no-break space and the other Unicode spaces.
 *
 * @param {string} text
 * @returns {string}
 */
function foldSpaces(text) {
  // A lone plain space is already folded; leaving it alone keeps prose cheap.
  return text.replace(/\s{2,}|[^\S ]/g, ' ');
}

/**
 * A RegExp source that finds a configured text value, case set by the caller,
 * with any run of whitespace standing for each gap between its words. The one
 * place redaction and workspace scrubbing build their search from a value, so
 * they apply the same spacing rule as `inspect`. Whitespace at either end of
 * the value is ignored; a value with no words gets a pattern that never matches.
 *
 * @param {string} value A configured text key (as in `textValues`).
 * @returns {string}
 */
export function configuredTextPattern(value) {
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const words = String(value).split(/\s+/).filter(Boolean);
  return words.length ? words.map(escapeRe).join('\\s+') : '(?!)';
}

/** Strip everything that is not a digit. */
function digitsOf(value) {
  return String(value).replace(/\D/g, '');
}

/**
 * Is this string mostly a number? Used to route a configured value to the
 * numeric comparison path (digits only) instead of the text path, so a phone
 * written `+91 98765 43210` still matches `9876543210`.
 */
function looksNumeric(raw) {
  const digits = digitsOf(raw);
  if (!digits) return false;
  const nonSpace = raw.replace(/\s/g, '');
  return digits.length >= nonSpace.length * 0.6;
}

/**
 * Normalize a configured value the way comparison expects it.
 *
 * Returns `null` when the value is too short/generic to be guardable — the
 * caller drops it rather than guarding something that would false-positive.
 * A text key is lowercased with its whitespace runs folded to one space, so
 * case and spacing never decide a match.
 *
 * @param {unknown} value
 * @returns {{kind: 'text'|'digit_str'|'digit_run', key: string}|null}
 */
export function normalizeValue(value) {
  if (value === null || value === undefined || typeof value === 'boolean') return null;
  const raw = String(value).trim();
  if (!raw) return null;
  const digits = digitsOf(raw);

  // Numeric-looking values compare as digits.
  if (typeof value === 'number' || looksNumeric(raw)) {
    if (digits.length >= MIN_DIGITS_SUBSTR) {
      // A phone with a country code also matches its national number.
      return { kind: 'digit_str', key: digits };
    }
    if (digits.length >= MIN_DIGITS_RUN) return { kind: 'digit_run', key: digits };
    return null; // too short to identify anyone
  }

  const text = foldSpaces(raw);
  if (text.length >= MIN_TEXT_LEN) return { kind: 'text', key: text.toLowerCase() };
  return null;
}

/**
 * Extra keys to guard when a configured value is a URL: the bare handle is
 * identifying on its own ("linkedin.com/in/jane-example" implies "jane-example").
 *
 * For recognized profile hosts (LinkedIn, GitHub, GitLab, etc.) the last
 * non-empty path segment is the personal handle and is derived as a guarded
 * key. For all other hosts the normalized hostname is derived instead —
 * guarding a generic path segment like "portfolio" or "projects" from an
 * arbitrary site would cause false positives on unrelated prose.
 *
 * Accepts both the scheme'd and bare forms — a value without `https://` is
 * prefixed before parsing. Returns `[]` for anything that is not a URL, so the
 * caller can invoke it unconditionally.
 *
 * @param {string} raw
 * @returns {string[]}
 */

/** Hosts whose last path segment is a personal handle. */
const PROFILE_HOSTS = new Set([
  'linkedin.com',
  'github.com',
  'gitlab.com',
  'twitter.com',
  'x.com',
  'medium.com',
  'behance.net',
  'dribbble.com',
  'instagram.com',
  'dev.to',
]);

function derivedKeys(raw) {
  const out = [];
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    // "jane@gmail.com" parses as user-info + host; the host is not a secret.
    if (url.username || url.password) return out;
    // Strip leading "www." for host comparison, and normalize LinkedIn country subdomains.
    const host = url.hostname
      .replace(/^www\./, '')
      .replace(/^[a-z]{2,3}\.(?=linkedin\.com$)/, '')
      .toLowerCase();
    if (PROFILE_HOSTS.has(host)) {
      // Known profile host: the last path segment is a personal handle.
      const handle = url.pathname.replace(/\/+$/, '').split('/').pop();
      if (handle && handle.length >= MIN_TEXT_LEN) out.push(handle.toLowerCase());
    } else {
      // Unknown host: guard the hostname, not a generic path segment.
      if (host.length >= MIN_TEXT_LEN) out.push(host);
    }
  } catch {
    /* not a URL — nothing extra to derive */
  }
  return out;
}

/**
 * Recursively collect every non-null scalar out of a parsed config tree.
 *
 * Generic tree-walker: it does NOT filter booleans. A caller that needs
 * boolean-free scalars (the config reader, for consistent entry numbering)
 * filters them itself.
 *
 * @param {unknown} node
 * @param {unknown[]} [out]
 * @returns {unknown[]}
 */
export function flattenScalars(node, out = []) {
  if (node === null || node === undefined) return out;
  if (Array.isArray(node)) {
    for (const item of node) flattenScalars(item, out);
    return out;
  }
  if (typeof node === 'object') {
    for (const value of Object.values(node)) flattenScalars(value, out);
    return out;
  }
  out.push(node);
  return out;
}

/**
 * Default auto-detection policy. When no configuration exists, pattern detection
 * is opt-in (disabled by default) so third-party job postings containing
 * recruiter emails or phone numbers are not blocked during evaluation.
 */
const DEFAULT_AUTO_DETECT = Object.freeze({ email: false, phone: false, profile_url: false });

/**
 * The detection patterns, one entry per CATEGORY constant.
 *
 * Each is anchored to a recognizable shape rather than a broad digit run, so
 * `2026-10-20` or `25 LPA` do not read as a phone. The regexes are created per
 * call so they carry no shared `lastIndex` between requests.
 */
function patterns() {
  return [
    {
      category: CATEGORY.EMAIL,
      key: 'email',
      // Local@domain.tld — requires a dot in the domain so "user@host" in prose
      // is not treated as an address. The lookbehind starts a match only at the
      // beginning of a run of address characters: the match is the same, but a
      // long run with no @ is scanned once instead of once per character.
      regex: /(?<![a-z0-9._%+-])[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/gi,
    },
    {
      category: CATEGORY.PHONE,
      key: 'phone',
      // International or national formats with separators. Bounded length keeps
      // dates, years, ids and bare amounts out. Deliberately conservative: it
      // wants a leading + or a separator group, so a plain 10-digit blob that
      // is really an ID does not trip it.
      regex:
        /(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)|\d{2,4})[\s.-]\d{3,4}[\s.-]\d{3,4}(?!\d)|(?:\+\d{1,3}[\s.-]?)\d{6,11}(?!\d)/g,
    },
    {
      category: CATEGORY.PROFILE_URL,
      key: 'profile_url',
      // Personal profile URLs, not company/job pages.
      regex:
        /https?:\/\/(?:[a-z0-9-]+\.)?(?:linkedin\.com\/(?:in|pub)\/[\w%.-]+|github\.com\/[\w.-]+|gitlab\.com\/[\w.-]+|twitter\.com\/[\w.-]+|x\.com\/[\w.-]+|medium\.com\/@[\w.-]+|behance\.net\/[\w.-]+|dribbble\.com\/[\w.-]+)/gi,
    },
  ];
}

/**
 * Serialize an arbitrary request payload to a single string for inspection.
 *
 * Strings pass through unchanged. Everything else is JSON-stringified, which is
 * what the network layer would transmit anyway. `undefined` fields are dropped
 * by JSON, `BigInt`/cycles throw — the caller treats a throw as fail-closed.
 *
 * UNINSPECTABLE BODIES ARE REFUSED, NOT CLEARED.
 * ----------------------------------------------
 * `JSON.stringify` returns `"{}"` for several shapes `fetch` accepts as a body
 * — a `ReadableStream`, `FormData`, `URLSearchParams`, `Blob`, `ArrayBuffer`.
 * The guard would then "inspect" two bytes and clear a request whose real
 * content it never read, which is exactly the fail-open the module promises not
 * to have. Those shapes carry their content in internal slots JSON cannot see,
 * so there is no faithful text form to scan and the only honest answer is to
 * refuse. A caller that genuinely has one of these must read it to text itself
 * and pass the string.
 *
 * @param {unknown} payload
 * @returns {string}
 * @throws {TypeError} When the payload's shape cannot be read as text.
 */
export function serializePayload(payload) {
  if (typeof payload === 'string') return payload;
  if (isUninspectableBody(payload)) {
    throw new TypeError(
      `privacy guard: a ${Object.prototype.toString.call(payload).slice(8, -1)} body ` +
        'cannot be inspected as text and is refused rather than assumed clean'
    );
  }
  // A Buffer / typed array holds bytes whose text is invisible to the default
  // JSON view (`{"type":"Buffer","data":[74,111,...]}`), so a secret inside one
  // would never match a substring. Decode it to UTF-8 first — this is what the
  // network would carry, and it is the only form the patterns can read.
  if (isBinaryView(payload)) {
    return decodeBinaryView(payload);
  }
  return JSON.stringify(replaceBinaryViews(payload));
}

/**
 * Decode a binary view (Buffer / typed array) to UTF-8 text.
 *
 * Uses `TextDecoder` rather than `Buffer`, because this module is also loaded
 * by browser-side callers where `Buffer` is not defined.
 *
 * @param {Uint8Array} view
 * @returns {string}
 */
function decodeBinaryView(view) {
  const bytes =
    view instanceof Uint8Array && view.byteOffset === 0 && view.byteLength === view.buffer.byteLength
      ? view
      : new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  const tag = Object.prototype.toString.call(view);
  if (tag === '[object Uint16Array]' || tag === '[object Int16Array]') {
    // Include UTF-16LE decoding so JS char-code buffers cannot hide ASCII PII behind NUL bytes.
    const utf16 = new TextDecoder('utf-16le', { fatal: false }).decode(bytes);
    return `${utf8}\n${utf16}`;
  }
  return utf8;
}

/**
 * Is this a raw binary view (Buffer or any TypedArray other than DataView)
 * whose text is hidden by its default JSON representation?
 *
 * Uses `ArrayBuffer.isView` so TypedArrays wider than 8 bits (`Uint16Array`,
 * `Uint32Array`, etc.) and cross-realm `Uint8Array`/`Buffer` instances cannot
 * bypass inspection by falling through to `JSON.stringify`. `DataView` stays in
 * `isUninspectableBody` where it is refused.
 *
 * @param {unknown} payload
 * @returns {boolean}
 */
function isBinaryView(payload) {
  return ArrayBuffer.isView(payload) && Object.prototype.toString.call(payload) !== '[object DataView]';
}

/**
 * Parse `text` if it is a JSON object or array container; returns `null`
 * otherwise. Used by both inspection and redaction so JSON-escaped characters
 * (`\u0040`, `\"`, `\\n`, `\/`) cannot evade matching or corrupt JSON output.
 *
 * @param {string} text
 * @returns {object|unknown[]|null}
 */
export function parseJsonContainer(text) {
  if (typeof text !== 'string') return null;
  const trimmed = text.trimStart();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
  try {
    const parsed = JSON.parse(text);
    return parsed !== null && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Recursively apply `transform(str)` to every string key and leaf inside a
 * parsed JSON container, returning `{ value, changed }`.
 *
 * @param {unknown} root
 * @param {(s: string) => string} transform
 * @returns {{ value: unknown, changed: boolean }}
 */
export function mapJsonStrings(root, transform) {
  let changed = false;
  const seen = new WeakSet();
  const walk = (node) => {
    if (typeof node === 'string') {
      const next = transform(node);
      if (next !== node) changed = true;
      return next;
    }
    if (node === null || typeof node !== 'object') return node;
    if (seen.has(node)) return node;
    seen.add(node);
    if (Array.isArray(node)) {
      return node.map((item) => walk(item));
    }
    const out = {};
    for (const [k, v] of Object.entries(node)) {
      const nextKey = transform(k);
      if (nextKey !== k) changed = true;
      Object.defineProperty(out, nextKey, {
        value: walk(v),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  };
  return { value: walk(root), changed };
}

/**
 * Decode every string token of a JSON document in source order, including
 * duplicate members that a parse would drop. The text must already be valid JSON.
 *
 * @param {string} text
 * @returns {string[]}
 */
function collectJsonStringTokens(text) {
  const out = [];
  let i = 0;
  while (i < text.length) {
    if (text.charCodeAt(i) !== 34) { i++; continue; }
    let end = i + 1;
    while (text.charCodeAt(end) !== 34) end += text.charCodeAt(end) === 92 ? 2 : 1;
    end++;
    out.push(JSON.parse(text.slice(i, end)));
    i = end;
  }
  return out;
}

/**
 * Replace configured text values (longest-first so shorter keys cannot tear
 * longer phrases apart) inside either decoded JSON string keys/leaves or plain
 * text. Calls `replaceMatch(lowerKey, original, matched)` per hit, where
 * `lowerKey` is the match lowercased with its whitespace folded (the
 * `textValues` form) and `matched` is the text as it appeared.
 *
 * @param {string} text
 * @param {{textValues?: Set<string>, textOriginals?: Map<string, string>}} guard
 * @param {(lowerKey: string, original: string, matched: string) => string} replaceMatch
 * @returns {string}
 */
export function redactConfiguredText(text, guard, replaceMatch) {
  if (!guard?.textValues || typeof text !== 'string') return text;
  const keys = [...guard.textValues]
    .filter((v) => v.length >= MIN_TEXT_LEN)
    .sort((a, b) => b.length - a.length);
  if (keys.length === 0) return text;
  const regexes = keys.map((key) => new RegExp(configuredTextPattern(key), 'gi'));
  // Every configured value is matched on its own, then overlapping hits are merged
  // into one span: a leftmost-first alternation would let a shorter value that starts
  // earlier ("Candidate is Jordan") cut a longer one ("Jordan A. Placeholder") short
  // and leave its suffix in the clear. A merged span is replaced as a whole, with
  // the longest value in it naming the replacement.
  const scrubPlain = (s) => {
    /** @type {{start: number, end: number, key: number}[]} */
    const spans = [];
    regexes.forEach((re, key) => {
      re.lastIndex = 0;
      // Each search resumes one character after the match start, so an
      // occurrence that starts inside an earlier one ("Alex Kim Alex" twice in
      // "Alex Kim Alex Kim Alex") is found and merged rather than left partly in
      // the clear.
      for (let m = re.exec(s); m; m = re.exec(s)) {
        spans.push({ start: m.index, end: m.index + m[0].length, key });
        re.lastIndex = m.index + 1;
      }
    });
    if (spans.length === 0) return s;
    spans.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start) || a.key - b.key);
    let out = '';
    let at = 0;
    let i = 0;
    while (i < spans.length) {
      let { start, end } = spans[i];
      let lead = spans[i];
      i++;
      while (i < spans.length && spans[i].start < end) {
        if (spans[i].end - spans[i].start > lead.end - lead.start) lead = spans[i];
        end = Math.max(end, spans[i].end);
        i++;
      }
      const lowerKey = foldSpaces(s.slice(lead.start, lead.end)).toLowerCase();
      // One match covering the whole span keeps its configured spelling; a merged
      // span that reaches past the longest match is stored whole, so an echoed
      // response restores everything that was removed.
      // A merged span's whitespace is folded: it is put back into a response,
      // where a raw line break from the request would land inside a JSON string.
      const original = lead.start === start && lead.end === end
        ? (guard.textOriginals?.get(lowerKey) ?? lowerKey)
        : foldSpaces(s.slice(start, end));
      out += s.slice(at, start) + replaceMatch(lowerKey, original, s.slice(start, end));
      at = end;
    }
    return out + s.slice(at);
  };
  if (parseJsonContainer(text)) {
    const { text: next, changed } = mapJsonTextStrings(text, scrubPlain);
    return changed ? next : text;
  }
  return scrubPlain(text);
}

/**
 * Apply `transform(str)` to every string key and leaf of a JSON document while
 * copying everything else (numbers, whitespace, literals, key order, duplicate
 * keys) through byte for byte, so an integer past 2^53 is not rounded by a
 * parse and serialize round trip. The text must already be valid JSON.
 *
 * @param {string} text
 * @param {(s: string) => string} transform
 * @returns {{text: string, changed: boolean}}
 */
export function mapJsonTextStrings(text, transform) {
  let out = '';
  let changed = false;
  let copied = 0;
  let i = 0;
  while (i < text.length) {
    if (text.charCodeAt(i) !== 34) { i++; continue; }
    let end = i + 1;
    while (text.charCodeAt(end) !== 34) end += text.charCodeAt(end) === 92 ? 2 : 1;
    end++;
    const decoded = JSON.parse(text.slice(i, end));
    const next = transform(decoded);
    if (next !== decoded) {
      changed = true;
      out += text.slice(copied, i) + JSON.stringify(next);
      copied = end;
    }
    i = end;
  }
  return { text: changed ? out + text.slice(copied) : text, changed };
}

/**
 * Recursively replace binary views inside a JSON-able payload with their UTF-8
 * text, so a Buffer nested in a request object is scanned as text rather than
 * as a byte table.
 *
 * @param {unknown} node
 * @param {WeakSet<object>} [seen]
 * @returns {unknown}
 */
function replaceBinaryViews(node, seen = new WeakSet()) {
  if (node === null || typeof node !== 'object') return node;
  if (isBinaryView(node)) return decodeBinaryView(node);
  if (seen.has(node)) return node; // cycle: JSON.stringify will throw as before
  seen.add(node);
  if (Array.isArray(node)) return node.map((item) => replaceBinaryViews(item, seen));
  const out = {};
  for (const [key, value] of Object.entries(node)) out[key] = replaceBinaryViews(value, seen);
  return out;
}

/**
 * Shapes `fetch` accepts as a body whose content JSON cannot see.
 *
 * Detected structurally (duck-typed) rather than by `instanceof`, because the
 * caller's realm may be a different one from this module's — a cross-realm
 * `FormData` still fails `instanceof` here but is still uninspectable.
 *
 * @param {unknown} payload
 * @returns {boolean}
 */
function isUninspectableBody(payload) {
  if (payload === null || typeof payload !== 'object') return false;
  if (typeof ReadableStream !== 'undefined' && payload instanceof ReadableStream) return true;
  // Duck-type the rest: a stream-like body (has getReader), or one of the
  // multipart/urlencoded/binary containers that stringify to {}.
  if (typeof payload.getReader === 'function') return true;
  const tag = Object.prototype.toString.call(payload);
  return (
    tag === '[object FormData]' ||
    tag === '[object URLSearchParams]' ||
    tag === '[object Blob]' ||
    tag === '[object File]' ||
    tag === '[object ArrayBuffer]' ||
    tag === '[object SharedArrayBuffer]' ||
    tag === '[object DataView]'
  );
}

/**
 * The guard.
 *
 * Construct directly for tests, or use `loadPrivacyGuard()` /
 * `getDefaultGuard()` for the process-wide instance.
 */
export class PrivacyGuard {
  /**
   * @param {object} [options]
   * @param {unknown[]} [options.values] Configured protected values (already flattened).
   * @param {string[]} [options.valueKeys] YAML key path per value, e.g.
   *   `protected.salary.current_base`. Used in block errors so a finding names a
   *   line the user can find; falls back to a position label when absent.
   * @param {{email?: boolean, phone?: boolean, profile_url?: boolean}} [options.autoDetect]
   * @param {boolean} [options.enabled] When false the guard allows everything (explicit opt-out).
   * @param {string} [options.source] Where the values came from, for diagnostics.
   */
  constructor({ values = [], valueKeys = [], autoDetect = {}, enabled = true, source = 'inline' } = {}) {
    this.enabled = enabled !== false;
    this.source = source;
    this.autoDetect = { ...DEFAULT_AUTO_DETECT, ...autoDetect };

    /** @type {Set<string>} lowercased text keys, whitespace runs folded to one space */
    this.textValues = new Set();
    /** @type {Set<string>} digit strings (phone / long numbers) */
    this.digitStrings = new Set();
    /** @type {Set<string>} short whole-number runs (amounts) */
    this.digitRuns = new Set();

    /**
     * Which configured entry produced each guarded key, as its YAML path
     * (`protected.salary.current_base`) — or `value N` when the caller supplied
     * no key. Used to make an error actionable without ever echoing the value.
     * @type {Map<string, string>}
     */
    this.keyOrigin = new Map();

    /**
     * Each guarded text key mapped back to the spelling the user configured.
     *
     * `textValues` holds lowercased, space-folded keys because matching ignores
     * case and spacing.
     * Redact mode needs the original to put back: rehydrating `jordan a.
     * placeholder` in place of the name the user typed is a visible corruption
     * of their own document. Only the FIRST spelling seen wins, so a value
     * written twice in different cases or spacing restores consistently.
     * @type {Map<string, string>}
     */
    this.textOriginals = new Map();

    let position = 0;
    for (const value of values) {
      position += 1;
      const label = valueKeys[position - 1] || `value ${position}`;
      const normalized = normalizeValue(value);
      if (!normalized) continue;
      if (normalized.kind === 'text') {
        this.textValues.add(normalized.key);
        this.keyOrigin.set(normalized.key, label);
        // Remember the user's own spelling for redact-mode rehydration.
        if (!this.textOriginals.has(normalized.key)) {
          this.textOriginals.set(normalized.key, String(value).trim());
        }
        // Derive the bare handle regardless of how the value was written. The
        // earlier version gated this on a URL-shaped regex, so
        // "linkedin.com/in/jane" (no scheme) derived nothing while the docs
        // promised the handle was guarded. `derivedKeys` is the single decision
        // point — it returns [] for anything that is not a URL.
        for (const extra of derivedKeys(String(value).trim())) {
          this.textValues.add(extra);
          this.keyOrigin.set(extra, label);
        }
      } else if (normalized.kind === 'digit_str') {
        this.digitStrings.add(normalized.key);
        this.keyOrigin.set(normalized.key, label);
        // A country-coded number also matches without the country code.
        if (normalized.key.length > 10) {
          const national = normalized.key.slice(-10);
          this.digitStrings.add(national);
          this.keyOrigin.set(national, label);
        }
      } else {
        this.digitRuns.add(normalized.key);
        this.keyOrigin.set(normalized.key, label);
      }
    }
  }

  /** True when a configured text key has more than one word. */
  get spacedText() {
    for (const key of this.textValues) if (key.includes(' ')) return true;
    return false;
  }

  /**
   * True when a multi-word key also holds JSON punctuation, so it can span the
   * whitespace between JSON tokens ('"note":  "Jordan"') and the raw text of a
   * JSON body must be folded too.
   */
  get spacedJsonText() {
    for (const key of this.textValues) if (key.includes(' ') && /["{}[\]:,]/.test(key)) return true;
    return false;
  }

  /** How many configured values are actually being guarded. Diagnostic only. */
  get configuredCount() {
    return this.textValues.size + this.digitStrings.size + this.digitRuns.size;
  }

  /** The enabled pattern list for this instance. */
  get activePatterns() {
    return patterns().filter((p) => this.autoDetect[p.key]);
  }

  /**
   * Inspect a built request and return every finding.
   *
   * Never throws for a finding, and never includes a value in the result: each
   * finding is `{category, id, count}` where `id` is a stable, non-reversible
   * label (the configured key's index / the pattern's category), not the match.
   *
   * @param {unknown} payload A string, or a request body object to serialize.
   * @param {object} [options]
   * @param {string} [options.haystack] Pre-serialized text, to avoid re-serializing.
   * @returns {{category: string, id: string, count: number}[]}
   * @throws {Error} If the payload cannot be serialized (fail-closed; see caller).
   */
  inspect(payload, { haystack } = {}) {
    if (!this.enabled) return [];
    const text = haystack !== undefined ? haystack : serializePayload(payload);
    if (typeof text !== 'string') {
      throw new TypeError('privacy guard: payload could not be serialized to text');
    }

    const findings = [];
    // Decode JSON containers so string escapes (\u0040, \", \\n, \/) cannot
    // hide configured values or auto-detectable patterns from inspection.
    const jsonRoot = parseJsonContainer(text);
    // Configured text keys are lowercased with folded spaces (normalizeValue),
    // so the haystack is folded the same way before the substring test. A key
    // without a space cannot span whitespace, so folding is skipped when no
    // key has one. In a JSON body every string is folded as a decoded leaf
    // below, and whitespace outside strings sits next to a quote or bracket,
    // so the raw text is folded only when a key holds that punctuation.
    const fold = this.spacedText ? foldSpaces : (s) => s;
    const lower = (jsonRoot && !this.spacedJsonText ? text : fold(text)).toLowerCase();
    // Every string token, keys and values, including duplicate members that a
    // parse would drop; each decoded string appears once.
    const decodedLeaves = jsonRoot ? collectJsonStringTokens(text) : null;
    const leafLowers = decodedLeaves ? decodedLeaves.map((s) => fold(s).toLowerCase()) : null;

    // ── Tier 1: configured text values ──────────────────────────────────────
    for (const needle of this.textValues) {
      if (lower.includes(needle) || (leafLowers && leafLowers.some((leaf) => leaf.includes(needle)))) {
        findings.push({
          category: CATEGORY.CONFIGURED_TEXT,
          id: this.keyOrigin.get(needle) ?? 'configured value',
          count: 1,
        });
      }
    }

    // ── Tier 1: configured numeric values ────────────────────────────────────
    const digitStream = digitsOf(text);
    const leafDigits = decodedLeaves ? decodedLeaves.map((s) => digitsOf(s)) : null;
    for (const needle of this.digitStrings) {
      if (digitStream.includes(needle) || (leafDigits && leafDigits.some((d) => d.includes(needle)))) {
        findings.push({
          category: CATEGORY.CONFIGURED_NUMBER,
          id: this.keyOrigin.get(needle) ?? 'configured value',
          count: 1,
        });
      }
    }
    if (this.digitRuns.size > 0) {
      // Extract numeric runs from the original text AND after stripping
      // thousands-separator commas, so a protected number like 98765 is matched
      // both when formatted with separators (98,765) and when adjacent to
      // other numbers in arrays or lists (e.g. [98765,123]).
      const rawRuns = text.match(/\d+/g) ?? [];
      const normalizedRuns = text.replace(/(\d),(?=\d{3}(?!\d))/g, '$1').match(/\d+/g) ?? [];
      const runs = new Set([...rawRuns, ...normalizedRuns]);
      if (decodedLeaves) {
        for (const leaf of decodedLeaves) {
          for (const r of leaf.match(/\d+/g) ?? []) runs.add(r);
          for (const r of leaf.replace(/(\d),(?=\d{3}(?!\d))/g, '$1').match(/\d+/g) ?? []) runs.add(r);
        }
      }
      for (const needle of this.digitRuns) {
        if (runs.has(needle)) {
          findings.push({
            category: CATEGORY.CONFIGURED_NUMBER,
            id: this.keyOrigin.get(needle) ?? 'configured value',
            count: 1,
          });
        }
      }
    }

    // ── Tier 2: automatic pattern detection ──────────────────────────────────
    for (const { category, regex } of this.activePatterns) {
      // Fresh regex per request: a shared /g regex keeps lastIndex between calls.
      const matches = text.match(new RegExp(regex.source, regex.flags));
      let count = matches ? matches.length : 0;
      if (count === 0 && decodedLeaves) {
        for (const leaf of decodedLeaves) {
          const leafMatches = leaf.match(new RegExp(regex.source, regex.flags));
          if (leafMatches) count += leafMatches.length;
        }
      }
      if (count > 0) {
        findings.push({ category, id: `pattern-${category.replace(/\s+/g, '-')}`, count });
      }
    }

    return findings;
  }

  /**
   * Inspect a request and throw if anything protected is present.
   *
   * @param {unknown} payload
   * @param {object} [options]
   * @param {string} [options.haystack]
   * @returns {true} When the payload is safe to send.
   * @throws {PrivacyGuardError} When a protected value is found.
   */
  assertSafe(payload, options) {
    const findings = this.inspect(payload, options);
    if (findings.length === 0) return true;
    // One error, most severe category first, naming only counts and WHERE the
    // configured entries live. The category is what the user must act on; the
    // YAML key path lets them find it in config/privacy.yml without the error
    // ever echoing the value. A 10-digit configured number is matched as a
    // substring of any longer digit run, so without the label a user reading
    // "configured protected number" has no way to tell which line is at fault.
    const byCategory = new Map();
    for (const f of findings) byCategory.set(f.category, (byCategory.get(f.category) ?? 0) + f.count);
    const [category, hits] = [...byCategory.entries()].sort((a, b) => b[1] - a[1])[0];
    const origins = [...new Set(findings.map((f) => f.id))].join(', ');
    const detail = `Found: ${[...byCategory.keys()].join(', ')} (${origins}).`;
    throw new PrivacyGuardError(category, { hits, detail });
  }
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

/** The config path, honouring a data-root override and an explicit env var. */
export function getPrivacyConfigPath(explicit) {
  if (explicit) return resolve(explicit);
  if (process.env.CAREER_OPS_PRIVACY?.trim()) {
    const override = process.env.CAREER_OPS_PRIVACY.trim();
    return isAbsolute(override) ? override : resolve(getCareerOpsRoot(), override);
  }
  return join(getCareerOpsRoot(), 'config', 'privacy.yml');
}

/** The shipped sample, used only to explain setup in errors and docs. */
export function getPrivacyExamplePath() {
  return join(__dirname, '..', 'config', 'privacy.example.yml');
}

/**
 * Read the privacy config.
 *
 * Absent → `{present: false}` and the guard runs without configured values or
 * pattern detection (opt-in safe default). Present but unparseable/shapeless →
 * `PrivacyConfigError`, so an enabled guard never reports success on a config it
 * could not read.
 *
 * @param {string} [explicitPath]
 * @returns {{present: boolean, path: string, enabled: boolean, autoDetect: object, values: unknown[], source: string}}
 */
export function readPrivacyConfig(explicitPath) {
  const path = getPrivacyConfigPath(explicitPath);
  if (!existsSync(path)) {
    return { present: false, path, enabled: true, autoDetect: {}, values: [], source: 'absent' };
  }

  let parsed;
  try {
    parsed = loadYaml(readFileSync(path, 'utf-8'));
  } catch (err) {
    throw new PrivacyConfigError(
      `privacy: could not parse ${path}. Fix it, or remove it to disable all configured ` +
        `checks (pattern detection is opt-in and off by default). The guard refuses to treat ` +
        `an unreadable config as protection.`
    );
  }

  // A comment-only file parses to null/empty, which is the same "nothing
  // configured" state as an absent file — not an error, but reported distinctly.
  if (parsed === null || parsed === undefined || (typeof parsed === 'object' && Object.keys(parsed).length === 0)) {
    return { present: true, path, enabled: true, autoDetect: {}, values: [], source: 'empty' };
  }
  if (typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new PrivacyConfigError(
      `privacy: ${path} must be a YAML mapping at the top level, got ${Array.isArray(parsed) ? 'a list' : typeof parsed}.`
    );
  }

  if (parsed.protected !== undefined) {
    if (parsed.protected === null || typeof parsed.protected !== 'object') {
      throw new PrivacyConfigError(
        `privacy: ${path} protected section must be a mapping or list, got ${parsed.protected === null ? 'null' : typeof parsed.protected}.`
      );
    }
  }

  const protectedSection = parsed.protected ?? parsed;

  /**
   * Walk `protected:` and collect every guardable leaf WITH its YAML key path,
   * e.g. `protected.salary.current_base`.
   *
   * The path is what a block error reports (`protected.salary.current_base`),
   * so it must name something the user can find in the file — the earlier
   * flattened-index label ("entry 3") pointed at nothing visible once a value
   * was nested, which made the label useless for the nested case it was added
   * for. Booleans are control flags, not values, and are skipped here so they
   * never occupy a position.
   *
   * @param {unknown} node
   * @param {string} keyPath Dotted path to `node`.
   * @param {{value: unknown, key: string}[]} out
   */
  const collect = (node, keyPath, out) => {
    if (node === null || node === undefined || typeof node === 'boolean') return;
    if (Array.isArray(node)) {
      node.forEach((item, index) => collect(item, `${keyPath}[${index}]`, out));
      return;
    }
    if (typeof node === 'object') {
      for (const [key, value] of Object.entries(node)) collect(value, `${keyPath}.${key}`, out);
      return;
    }
    out.push({ value: node, key: keyPath });
  };

  const entries = [];
  const sectionName = parsed.protected !== undefined ? 'protected' : '';
  // `workspace_files:` lists paths, not personal data, and is read only at the
  // top level: nested under `protected:` it would guard the paths and scrub nothing.
  if (sectionName && protectedSection && typeof protectedSection === 'object' && !Array.isArray(protectedSection)
      && Object.hasOwn(protectedSection, 'workspace_files')) {
    throw new PrivacyConfigError(`privacy: ${path} workspace_files belongs at the top level, not under protected:.`);
  }
  // `protected:` is the documented block. Unknown top-level keys are ignored so
  // a comment or extra metadata does not become a "protected value".
  if (Array.isArray(protectedSection)) {
    protectedSection.forEach((item, index) => {
      collect(item, sectionName ? `${sectionName}[${index}]` : `[${index}]`, entries);
    });
  } else if (protectedSection && typeof protectedSection === 'object') {
    for (const [key, value] of Object.entries(protectedSection)) {
      // Without a `protected:` block the top level holds the values, but
      // `workspace_files:` (pii-workspace.mjs) lists paths, not personal data.
      if (!sectionName && key === 'workspace_files') continue;
      collect(value, sectionName ? `${sectionName}.${key}` : key, entries);
    }
  }

  const values = entries.map((entry) => entry.value);
  const valueKeys = entries.map((entry) => entry.key);

  const enabled = parsed.enabled !== false;
  const autoDetect = typeof parsed.auto_detect === 'object' && parsed.auto_detect !== null ? parsed.auto_detect : {};

  // Extra data-root files pii-workspace.mjs scrubs (paths, validated there).
  if (parsed.workspace_files !== undefined && (!Array.isArray(parsed.workspace_files) || parsed.workspace_files.some((f) => typeof f !== 'string'))) {
    throw new PrivacyConfigError(`privacy: ${path} workspace_files must be a list of paths relative to the data root.`);
  }
  const workspaceFiles = parsed.workspace_files ?? [];

  return { present: true, path, enabled, autoDetect, values, valueKeys, workspaceFiles, source: path };
}

/**
 * True when the guard has been explicitly switched off for this process.
 *
 * Two conditions must both hold: `PRIVACY_GUARD=off` AND a non-empty
 * `PRIVACY_BYPASS_TOKEN`. A single flag is not enough — this exists so a typo
 * or an inherited shell variable cannot silently disable protection in
 * production. Disabling is not something a workflow does by accident.
 *
 * @param {NodeJS.ProcessEnv} [env] Environment to read. Defaults to `process.env`.
 * @returns {boolean}
 */
export function bypassRequested(env = process.env) {
  const mode = String(env.PRIVACY_GUARD ?? '').trim().toLowerCase();
  if (mode !== 'off' && mode !== 'disabled' && mode !== '0') return false;
  const token = String(env.PRIVACY_BYPASS_TOKEN ?? '').trim();
  if (!token) {
    // Asked to disable without the second factor: refuse, and say so loudly.
    console.warn(
      'privacy: PRIVACY_GUARD=off was set without PRIVACY_BYPASS_TOKEN — the guard stays ON. ' +
        'See docs/PRIVACY.md.'
    );
    return false;
  }
  return true;
}

/**
 * Build the process-wide guard from the environment and config.
 *
 * @param {object} [options]
 * @param {string} [options.configPath] Override the config location (tests).
 * @param {object} [options.env] Override the environment (tests).
 * @returns {PrivacyGuard}
 */
export function loadPrivacyGuard({ configPath, env = process.env, config: preRead } = {}) {
  // `env` is threaded through explicitly rather than by reassigning the global
  // `process.env`: dotenv and other modules hold a reference to that object, so
  // swapping it out would break them for the duration of the call.
  if (bypassRequested(env)) {
    return new PrivacyGuard({ enabled: false, source: 'bypass' });
  }
  // A caller that already read the config (to report on its `source`, say) can
  // pass it in rather than have the file parsed a second time. The CLI status
  // path did exactly that, and re-reading could also disagree with itself if the
  // file changed between the two reads.
  const config = preRead ?? readPrivacyConfig(configPath);
  return new PrivacyGuard({
    values: config.values,
    valueKeys: config.valueKeys,
    autoDetect: config.autoDetect,
    enabled: config.enabled,
    source: config.source,
  });
}

/** Memoized process-wide guard. Reset with `resetDefaultGuard()` (tests). */
let defaultGuardInstance = null;

/** @returns {PrivacyGuard} */
export function getDefaultGuard() {
  if (defaultGuardInstance === null) defaultGuardInstance = loadPrivacyGuard();
  return defaultGuardInstance;
}

/** Drop the memoized guard so the next `getDefaultGuard()` reloads config. */
export function resetDefaultGuard() {
  defaultGuardInstance = null;
}

/**
 * Legacy compatibility surface.
 *
 * The earlier redaction flow (`lib/pii-interceptor.mjs`) imports `defaultGuard`
 * and the `PiiGuard` name. Keeping the same names means an install mid-upgrade
 * does not crash on a missing export, and the two generations of the guard
 * resolve to one policy object.
 *
 * `defaultGuard` is a lazy proxy rather than an eagerly-evaluated instance so
 * it does not call `loadPrivacyGuard()` at module-evaluation time — before
 * dotenv has had a chance to populate `process.env`. Any call site that needs
 * the guard should use `getDefaultGuard()` directly; this export exists only
 * for callers that were written against the old API.
 */
export class PiiGuard extends PrivacyGuard {}

/** @deprecated Use `getDefaultGuard()`. Kept for the legacy redaction flow. */
export const defaultGuard = new Proxy({}, {
  get(_target, prop, receiver) {
    const instance = getDefaultGuard();
    const value = Reflect.get(instance, prop, receiver);
    return typeof value === 'function' ? value.bind(instance) : value;
  },
  has(_target, prop) {
    return Reflect.has(getDefaultGuard(), prop);
  },
  getOwnPropertyDescriptor(_target, prop) {
    return Reflect.getOwnPropertyDescriptor(getDefaultGuard(), prop);
  },
  ownKeys(_target) {
    return Reflect.ownKeys(getDefaultGuard());
  },
  getPrototypeOf(_target) {
    return Reflect.getPrototypeOf(getDefaultGuard());
  },
});

/** Default pattern policy, exported so docs and tests read one definition. */
export const AUTO_DETECT_DEFAULTS = DEFAULT_AUTO_DETECT;

/** The four-shape confirmation UX vocabulary from AGENTS.md, for callers to reuse. */
export const CONFIRMATION_OUTCOMES = Object.freeze([
  'confirm-accurate',
  'provide-figure',
  'narrative-only',
  'user-cannot-confirm',
]);
