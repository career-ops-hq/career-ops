#!/usr/bin/env node

/**
 * verify-portals.mjs — ATS slug validator for portals.yml.
 *
 * When an entry is added to portals.yml, its ATS slug (the path segment in
 * `careers_url`, e.g. `jobs.lever.co/<slug>`) is easy to guess wrong — and a
 * wrong slug 404s silently on every future scan, so the entry never appears in
 * results and the mistake is invisible. This script probes each entry and
 * reports which resolve, in two tiers (see verifyCompanies() below):
 *   1. Greenhouse / Ashby / Lever — the URL carries a parseable slug, hit
 *      directly; `--add` also cross-probes candidate slugs derived from a name.
 *   2. Every other host (Workday, SmartRecruiters, the aggregator feeds …) —
 *      routed through the same provider plugins the scanner uses.
 *
 * A 200 that returns an empty job list is reported as 'live but empty' — a
 * legitimate state during between-hires periods — kept distinct from an
 * unresolved (404/wrong) slug so a quiet board isn't mistaken for a typo.
 *
 * Usage:
 *   node verify-portals.mjs                 # sweep tracked_companies + job_boards in portals.yml
 *   node verify-portals.mjs --add cursor    # probe slug variants for one name
 *   node verify-portals.mjs --unmined       # companies stuck in search_queries
 *                                           #   that actually have a scannable board
 *   node verify-portals.mjs --strict        # exit non-zero if any slug is unresolved
 *                                           #   (with --unmined: if any board is unmined)
 *   node verify-portals.mjs --file <path>   # use a specific portals file
 *   node verify-portals.mjs --help          # print this usage block and exit
 *
 * Network: only the sweep / --add paths hit the network. Importing the module
 * (for tests) runs nothing — main() is guarded — and all network access goes
 * through an injectable `fetchJson`, so the pure logic is testable offline.
 * `--help`/`-h` and an unrecognized flag are both handled BEFORE that network
 * work starts (#4250) — this script had never adopted `lib/cli-flags.mjs`'s
 * `validateFlags()`, unlike its siblings (audit-portals.mjs, scan.mjs), so
 * `--help` fell through main()'s argument checks untouched and ran the exact
 * same full portals.yml sweep as no flags at all. On a config with ~170
 * tracked companies that is minutes of sequential network probing with zero
 * output until it finishes — indistinguishable from a genuine hang, which is
 * exactly how it was reported: "`--help` behaves the same [as no args]".
 */

import { existsSync, readFileSync } from 'fs';
import { isIP } from 'net';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { loadYaml } from './lib/yaml-document.mjs';
import { applyEntryResponseCap } from './lib/entry-response-cap.mjs';
import { applyEntryTimeout } from './lib/entry-timeout.mjs';

import { fetchJson as defaultFetchJson, fetchText as defaultFetchFullText, fetchTextHead as defaultFetchText, makeHttpCtx } from './providers/_http.mjs';
import { ASHBY_MAX_BYTES, ASHBY_TIMEOUT_MS, buildEmbedUrl as ashbyEmbedUrl, parseEmbedAppData as parseAshbyEmbed } from './providers/ashby.mjs';
import { LEVER_TIMEOUT_MS } from './providers/lever.mjs';
import { isBlockedAddress } from './providers/_ip-guard.mjs';

// The portal probes are the one place that keeps following redirects: they hit
// the ATS vendors' own hosts, and a moved board answers with a 3xx. `_http.mjs`
// refuses redirects by default (#4079), so the probes follow them here, one hop
// at a time under redirect:'manual', and each hop is checked like the first
// request. A hostname is checked where it resolves (providers/_ip-guard.mjs),
// but a literal address is dialled without a lookup, so it is checked here.
const MAX_PROBE_REDIRECTS = 5;
const BLOCKED_REDIRECT_HOSTS = new Set(['localhost', '0', '0.0.0.0']);

function isBlockedRedirectHost(hostname) {
  const host = String(hostname || '')
    .replace(/^\[|\]$/g, '')
    .split('%')[0]
    .replace(/\.+$/, '')
    .toLowerCase();
  if (!host) return true;
  if (BLOCKED_REDIRECT_HOSTS.has(host)) return true;
  if (host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true;
  return isIP(host) ? isBlockedAddress(host) : false;
}

/** Where a refused 3xx points, or null when the probe must not go there. */
function probeRedirectTarget(err, from) {
  const status = err?.status;
  if (typeof status !== 'number' || status < 300 || status >= 400 || !err.location) return null;
  let next;
  let origin;
  try {
    origin = new URL(from);
    next = new URL(err.location, from);
  } catch {
    return null;
  }
  if (next.protocol !== 'https:' && next.protocol !== 'http:') return null;
  if (origin.protocol === 'https:' && next.protocol === 'http:') return null;
  if (next.username || next.password) return null;
  if (isBlockedRedirectHost(next.hostname)) return null;
  return next.href;
}

const followRedirects = (fetchFn) => async (url, opts = {}) => {
  let current = url;
  for (let hop = 0; ; hop++) {
    try {
      return await fetchFn(current, { ...opts, redirect: 'manual' });
    } catch (err) {
      const next = hop < MAX_PROBE_REDIRECTS ? probeRedirectTarget(err, current) : null;
      if (next === null) throw err;
      current = next;
    }
  }
};
const probeFetchJson = followRedirects(defaultFetchJson);
const probeFetchText = followRedirects(defaultFetchText);
import { decodeEntities } from './providers/_html-entities.mjs';
import { asciiFold } from './lib/ascii-fold.mjs';
import { loadProviders, resolveProvider } from './providers/_registry.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { flagValue, hasFlag, validateFlags } from './lib/cli-flags.mjs';
import { safeForTerminal } from './lib/terminal-safe.mjs';
import { getCareerOpsRoot } from './path-resolver.mjs';

// getCareerOpsRoot() (not a bare 'portals.yml'): scan.mjs, scan-ats-full.mjs
// and audit-portals.mjs all resolve their default portals.yml against the
// Data Root (CAREER_OPS_ROOT / CAREER_OPS_DATA_DIR / .career-ops-data —
// DATA_CONTRACT.md's Resolution Precedence), so this script was the
// one place still assuming the Data Root equals the current working
// directory — the same split-checkout mismatch class as #3867, just for
// this script's default path (CodeRabbit, #4254 review).
const DATA_ROOT = getCareerOpsRoot();
const DEFAULT_PORTALS_PATH = process.env.CAREER_OPS_PORTALS || join(DATA_ROOT, 'portals.yml');

// The core providers/ directory — the SAME plugins the scanner loads. Resolved
// from this file's location so it's independent of the caller's cwd.
const PROVIDERS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), 'providers');

// How to turn a slug into a probe URL, and where the job list lives in the
// response, for each supported ATS. Greenhouse/Ashby wrap jobs in `{ jobs }`;
// Lever returns a bare array. `includeCompensation` mirrors the ashby provider.
// `timeoutMs` is the one the provider fetches the same board with, so a board
// `scan` reads is not reported unreachable here (none: _http.mjs's default).
export const ATS = {
  greenhouse: {
    probeUrl: (slug) =>
      `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs`,
    jobCount: (json) => (Array.isArray(json?.jobs) ? json.jobs.length : null),
    // The board root publishes its owner: {"name":"Stripe","content":""}. The
    // Ashby and Lever posting APIs answer no such question, so those two read
    // their owner off the board page <title> instead (see below).
    ownerUrl: (slug) => `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}`,
    ownerKind: 'json',
    ownerName: (json) => (typeof json?.name === 'string' ? json.name.trim() : null),
  },
  ashby: {
    probeUrl: (slug) =>
      `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}?includeCompensation=true`,
    timeoutMs: ASHBY_TIMEOUT_MS,
    // The same body ceiling the provider reads this endpoint with, so a board
    // the scan can read is never reported missing here.
    maxBytes: ASHBY_MAX_BYTES,
    // Past even that ceiling the provider reads the embed listing instead
    // (providers/ashby.mjs), so the probe counts the board the same way rather
    // than reporting a board the scan can read as missing.
    oversized: async (slug, { fetchEmbed }) => {
      const html = await fetchEmbed(ashbyEmbedUrl(slug), { timeoutMs: ASHBY_TIMEOUT_MS, redirect: 'error' });
      const board = parseAshbyEmbed(String(html));
      return board ? board.jobPostings.length : null;
    },
    jobCount: (json) => (Array.isArray(json?.jobs) ? json.jobs.length : null),
    // The posting API returns only {jobs, apiVersion}; the board page titles
    // itself with the owner ('deepset Jobs'), which is the only name either
    // Ashby or Lever exposes publicly (#3019).
    ownerUrl: (slug) => `https://jobs.ashbyhq.com/${encodeURIComponent(slug)}`,
    ownerKind: 'html',
    ownerName: (html) => boardTitleOwner(html),
  },
  lever: {
    // EU boards (jobs.eu.lever.co) resolve to api.eu.lever.co, mirroring the
    // provider's resolveApiUrl; the default is the base instance.
    probeUrl: (slug, { eu = false } = {}) => `https://api.${eu ? 'eu.' : ''}lever.co/v0/postings/${encodeURIComponent(slug)}`,
    timeoutMs: LEVER_TIMEOUT_MS,
    jobCount: (json) => (Array.isArray(json) ? json.length : null),
    ownerUrl: (slug, { eu = false } = {}) => `https://jobs.${eu ? 'eu.' : ''}lever.co/${encodeURIComponent(slug)}`,
    ownerKind: 'html',
    ownerName: (html) => boardTitleOwner(html),
  },
};

const GREENHOUSE_BOARD_HOSTS = new Set([
  'job-boards.greenhouse.io',
  'job-boards.eu.greenhouse.io',
  'boards.greenhouse.io',
  'boards.eu.greenhouse.io',
]);

// Recognize an ATS + slug from a careers_url OR an `api:` URL. Every entry pins
// its exact host via new URL(), matching the providers' resolveApiUrl guards.
const ATS_URL_PATTERNS = [
  { ats: 'greenhouse', host: 'boards-api.greenhouse.io', re: /^\/v1\/boards\/([^/?#]+)/ },
  { ats: 'ashby', host: 'api.ashbyhq.com', re: /^\/posting-api\/job-board\/([^/?#]+)/ },
  { ats: 'ashby', host: 'jobs.ashbyhq.com', re: /^\/([^/?#]+)/ },
  { ats: 'lever', host: 'api.eu.lever.co', re: /^\/v0\/postings\/([^/?#]+)/, eu: true },
  { ats: 'lever', host: 'jobs.eu.lever.co', re: /^\/([^/?#]+)/, eu: true },
  { ats: 'lever', host: 'api.lever.co', re: /^\/v0\/postings\/([^/?#]+)/ },
  { ats: 'lever', host: 'jobs.lever.co', re: /^\/([^/?#]+)/ },
];

function normalizeSafeSlug(rawSlug, { rejectEmbed = false, decode = true } = {}) {
  const slug = String(rawSlug ?? '');
  if (!slug || slug === '.' || slug === '..') return null;
  if (rejectEmbed && slug === 'embed') return null;
  if (/[/?#\\;\s@]/.test(slug) || slug.includes('..')) return null;
  let value = slug;
  if (decode) {
    try {
      value = decodeURIComponent(slug);
    } catch {
      return null;
    }
    if (!value || value === '.' || value === '..') return null;
    if (rejectEmbed && value === 'embed') return null;
    if (/[/?#\\;\s@]/.test(value) || value.includes('..')) return null;
  }
  return value;
}

/**
 * Identify the ATS and slug embedded in a careers_url or api URL.
 *
 * @param {string} url - A `careers_url` or `api` value from portals.yml.
 * @returns {{ats: string, slug: string, eu?: boolean}|null} Match, or null for
 *   non-ATS URLs (branded careers pages, Workday, job boards, etc.) which this
 *   tool skips. `eu` is set for Lever's EU data-residency instance.
 */
export function parseAtsSlug(url) {
  let parsed;
  try {
    parsed = new URL(String(url || ''));
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.username || parsed.password) return null;
  const defaultPort = parsed.protocol === 'https:' ? '443' : '80';
  if (parsed.port && parsed.port !== defaultPort) return null;
  const hostname = parsed.hostname.replace(/\.$/, '').toLowerCase();
  const { pathname, searchParams } = parsed;
  if (GREENHOUSE_BOARD_HOSTS.has(hostname)) {
    const pathSlug = pathname.match(/^\/([^/?#]+)/)?.[1] ?? '';
    let slug;
    if (pathSlug && pathSlug !== 'embed') {
      slug = normalizeSafeSlug(pathSlug, { rejectEmbed: true, decode: true });
    } else {
      const querySlug = searchParams.get('for') || '';
      slug = normalizeSafeSlug(querySlug, { rejectEmbed: true, decode: false });
    }
    if (!slug) return null;
    return { ats: 'greenhouse', slug };
  }
  for (const { ats, re, eu, host } of ATS_URL_PATTERNS) {
    if (hostname !== host) continue;
    const m = pathname.match(re);
    const slug = m && m[1] ? normalizeSafeSlug(m[1]) : null;
    if (slug) return eu ? { ats, slug, eu: true } : { ats, slug };
  }
  return null;
}

/**
 * Derive candidate ATS slugs from a company name.
 *
 * Slugs are conventionally the company name lowercased with separators dropped
 * or dashed, so we generate the common shapes plus the first word alone (many
 * boards use just the brand, e.g. 'Acme Corp' → 'acme'). Order is deterministic
 * and duplicates are removed so `--add` probes each distinct candidate once.
 *
 * SUFFIXES ON THE FIRST WORD ARE PROBE-ONLY (#2937). Every other candidate here
 * either reformats the whole name ('nimbus-data'), abbreviates it without
 * adding anything ('nimbus'), or extends it ('nimbusdataai'). Building a suffix
 * on the FIRST WORD is the one rule that both drops part of the name AND
 * substitutes a token for what it dropped, so what comes out is not a form of
 * this company's name, it is a different company's: 'Nimbus Data' yields
 * 'nimbusai', 'nimbustech', 'nimbuslabs'. The rule has no legitimate yield to
 * lose either. When the name already ends in a suffix word ('Scale AI'), it
 * just reproduces words.join('') and is deduped away, so every candidate it
 * contributes uniquely belongs to somebody else.
 *
 * Offering those to `--add` is fine: an operator reads the slug beside the
 * company name and picks one, and a wrong guess costs a 404. Offering them to
 * discoverAlternates is not. That result is attached as `suggested`, and
 * `fix-slugs --fix` writes it into portals.yml with no further identity check,
 * after which scan.mjs labels the other employer's postings with this
 * company's name. Pass `firstWordSuffixes: false` on any path that writes.
 *
 * The bare first word stays on both paths deliberately: many boards really are
 * just the brand ('Acme Corp' → 'acme'), and it adds no token that the company
 * does not have. It is a narrower risk than this change addresses, not a
 * blessed one.
 *
 * @param {string} name - Company display name.
 * @param {{firstWordSuffixes?: boolean}} [opts] - `false` omits the suffix
 *   variants built on the first word alone.
 * @returns {string[]} Distinct candidate slugs, most-specific first.
 */
const SLUG_SUFFIXES = ['ai', 'tech', 'io', 'hq', 'labs'];

export function deriveSlugCandidates(name, { firstWordSuffixes = true } = {}) {
  if (!String(name ?? '').trim()) return [];
  // ASCII-fold BEFORE splitting. The previous `[^a-z0-9\s]` pass turned an
  // accented letter into a SEPARATOR, so "Telefónica" became the two words
  // "telef nica" and never produced "telefonica" — the slug the board actually
  // uses — while "Société Générale" shattered into four fragments and even the
  // first-word heuristic above yielded "soci" (#2930).
  const words = asciiFold(name).split(' ').filter(Boolean);
  if (words.length === 0) return [];
  const candidates = [
    words.join(''), // acmecorp
    words.join('-'), // acme-corp
    words.join('_'), // acme_corp
    words[0], // acme
  ];
  const bases = (firstWordSuffixes ? [words.join(''), words[0]] : [words.join('')]).filter(Boolean);
  for (const base of bases) {
    for (const suf of SLUG_SUFFIXES) candidates.push(`${base}${suf}`);
    candidates.push(`${base}.tech`, `${base}.io`);
  }
  return [...new Set(candidates)].filter(Boolean);
}

// ── Unmined search_queries ───────────────────────────────────────────────────
//
// A `search_queries` entry only produces links for a human to open; it never
// feeds the zero-LLM scanner. So a company that exists ONLY inside a query
// string is invisible to every scan, and until now nothing said so. Groq and
// Cerebras sat in one such entry with live ATS boards the scanner would have
// read for free — the miss was silent because both the entry and the scan
// looked healthy.
//
// The check below extracts the companies a query names, discards the ones that
// are really role/skill/location vocabulary, and probes what survives. The
// probe is the final arbiter: a bogus hint just resolves to no board, so the
// extraction is allowed to be generous.
//
// Scope: only the three slug-addressable ATSs (Greenhouse/Ashby/Lever) are
// probed, because a slug is the whole address there. Workday needs a tenant AND
// a site, Gem a board id — not guessable from a company name, so this reports
// "no Greenhouse/Ashby/Lever board" rather than "no board". Concretely, it
// would have caught Cerebras from that Tesla/Groq/Cerebras query but NOT Groq,
// whose board is on Gem. A silent partial answer would be worse than a stated
// one, hence the wording in the output.

/** Hosts that aggregate many employers. `site:jobs.ashbyhq.com` is a
 *  cross-company search — its host names no company worth promoting.
 *
 *  One host per line, in alphabetical order: PRs that add different hosts then
 *  touch different lines, which reduces merge conflicts. */
const AGGREGATOR_HOSTS = [
  'ashbyhq.com',
  'bamboohr.com',
  'breezy.hr',
  'careers.hibob.com',
  'gem.com',
  'glassdoor.com',
  'greenhouse.io',
  'hirehive.com',
  'icims.com',
  'indeed.com',
  'jobvite.com',
  'join.com',
  'lever.co',
  'linkedin.com',
  'myworkdayjobs.com',
  'paylocity.com',
  'personio.com',
  'recruitee.com',
  'recruitmentplatform.com',
  'smartrecruiters.com',
  'teamtailor.com',
  'wellfound.com',
  'workable.com',
  'workday.com',
  'ycombinator.com',
];

/** Subdomain labels that describe a careers site rather than the company. */
const CAREERS_SUBDOMAINS = new Set([
  'careers', 'career', 'jobs', 'job', 'job-boards', 'boards', 'apply', 'hire',
  'hiring', 'talent', 'work', 'working', 'recruiting', 'join', 'www',
]);

/** Two-label public suffixes we care about; anything else drops one label. */
const MULTI_LABEL_SUFFIXES = new Set([
  'co.uk', 'com.au', 'co.jp', 'com.br', 'co.in', 'com.cn', 'co.nz', 'com.mx',
]);

/** Recruiting boilerplate that is never a company. Role, skill and city
 *  vocabulary is deliberately NOT hardcoded here — buildHintStopwords pulls it
 *  from the user's own title_filter / location_filter, so this list stays small
 *  and does not rot as they retune their search. */
const GENERIC_QUERY_TERMS = [
  'visa sponsorship', 'will sponsor', 'sponsorship', 'h-1b', 'h1b', 'green card',
  'careers', 'career', 'jobs', 'job', 'hiring', 'apply', 'openings', 'engineer',
  'engineering', 'research', 'remote', 'onsite', 'on-site', 'hybrid', 'senior',
  'staff', 'principal', 'lead', 'intern', 'internship', 'new grad', 'usa',
  'united states', 'california', 'us', 'full-time', 'contract',
];

/**
 * Search vocabulary a query may quote, which is never a company name.
 *
 * Sourced from the user's own config rather than a fixed list: whatever they
 * put in title_filter is by definition role/skill language, and whatever is in
 * location_filter is by definition a place. Retuning the search therefore
 * retunes this automatically.
 *
 * Returns phrases AND their individual words, because queries quote fragments
 * of a keyword rather than the keyword itself — `"Verification"` against a
 * `Design Verification` filter, `"AI"` against `AI Engineer`. Matching only
 * whole phrases let both through as company names.
 *
 * @param {Record<string, any>|null|undefined} cfg - Parsed portals.yml.
 * @returns {{phrases: Set<string>, words: Set<string>}} Lowercased.
 */
export function buildHintStopwords(cfg) {
  const phrases = new Set(GENERIC_QUERY_TERMS);
  const words = new Set();
  const tf = cfg?.title_filter ?? {};
  const lf = cfg?.location_filter ?? {};
  for (const list of [tf.positive, tf.negative, lf.allow, lf.block, lf.always_allow]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (typeof item !== 'string' || !item.trim()) continue;
      phrases.add(item.trim().toLowerCase());
    }
  }
  for (const phrase of phrases) {
    for (const w of phrase.split(/[^a-z0-9+#]+/i)) if (w) words.add(w);
  }
  return { phrases, words };
}

/**
 * The company name behind a `site:` host, or null for aggregators.
 *
 * careers.amd.com → amd · google.com/about/careers → google · cerebras.ai →
 * cerebras · job-boards.greenhouse.io → null (aggregator).
 *
 * @param {string} host - Host, optionally with a trailing path.
 * @returns {string|null}
 */
export function companyFromHost(host) {
  const bare = String(host || '').toLowerCase().split('/')[0].replace(/^www\./, '').trim();
  if (!bare || !bare.includes('.')) return null;
  if (AGGREGATOR_HOSTS.some((h) => bare === h || bare.endsWith(`.${h}`))) return null;

  const labels = bare.split('.').filter(Boolean);
  const lastTwo = labels.slice(-2).join('.');
  const withoutSuffix = MULTI_LABEL_SUFFIXES.has(lastTwo) ? labels.slice(0, -2) : labels.slice(0, -1);
  // Walk in from the right: the registrable label sits just left of the suffix,
  // and anything further left is a subdomain like "careers".
  const meaningful = withoutSuffix.filter((l) => !CAREERS_SUBDOMAINS.has(l));
  const name = meaningful.length ? meaningful[meaningful.length - 1] : '';
  return name || null;
}

/**
 * Company names a websearch query mentions.
 *
 * Two sources: `site:` hosts (deterministic) and quoted proper nouns (fuzzy,
 * filtered by `stopwords`). Both are candidates only — probeSlug decides.
 *
 * @param {string} query
 * @param {{phrases: Set<string>, words: Set<string>}} [stopwords] - From buildHintStopwords().
 * @returns {string[]} Distinct hints, lowercased.
 */
export function companyHintsFromQuery(query, stopwords) {
  const phrases = stopwords?.phrases ?? new Set();
  const words = stopwords?.words ?? new Set();
  const q = String(query || '');
  const hints = [];

  /** Search vocabulary if every word of it is search vocabulary. A partial
   *  overlap is kept: "Physical Intelligence" survives a `Physical Design`
   *  filter because "intelligence" is the company's own word. The cost is that
   *  a company named exactly after a keyword it hires for ("Triton") is missed
   *  — a quiet miss, versus flooding the report with every role word quoted. */
  const isVocabulary = (text) => {
    if (phrases.has(text)) return true;
    const parts = text.split(/[^a-z0-9+#]+/i).filter(Boolean);
    return parts.length > 0 && parts.every((p) => words.has(p));
  };

  for (const m of q.matchAll(/site:([^\s)"']+)/gi)) {
    const name = companyFromHost(m[1]);
    if (name && !isVocabulary(name)) hints.push(name);
  }

  for (const m of q.matchAll(/"([^"]+)"/g)) {
    const raw = m[1].trim();
    const lower = raw.toLowerCase();
    if (!raw || isVocabulary(lower)) continue;
    // A company name in a query is a proper noun: it starts with a capital and
    // is not a sentence. Lowercase fragments ("will sponsor") and long phrases
    // are search language, not employers.
    if (!/^[A-Z0-9]/.test(raw)) continue;
    if (raw.split(/\s+/).length > 3) continue;
    hints.push(lower);
  }

  return [...new Set(hints)];
}

/**
 * Companies named in search_queries that are not tracked as scannable boards.
 *
 * @param {Record<string, any>|null|undefined} cfg - Parsed portals.yml.
 * @returns {{hint: string, sources: string[]}[]} Sorted by hint.
 */
export function unminedHints(cfg) {
  const stopwords = buildHintStopwords(cfg);

  // Already-tracked companies are the point of the exercise, not a finding.
  // Match on the derived slug shapes too, so "Cerebras" in a query is
  // recognised as the tracked "Cerebras" entry regardless of punctuation.
  const tracked = new Set();
  for (const c of cfg?.tracked_companies ?? []) {
    if (typeof c?.name !== 'string') continue;
    tracked.add(c.name.toLowerCase());
    for (const s of deriveSlugCandidates(c.name)) tracked.add(s);
  }

  /** @type {Map<string, Set<string>>} */
  const byHint = new Map();
  for (const entry of cfg?.search_queries ?? []) {
    if (entry?.enabled === false || typeof entry?.query !== 'string') continue;
    for (const hint of companyHintsFromQuery(entry.query, stopwords)) {
      // The joined form only ("scale nova" → "scalenova"), so a tracked
      // "ScaleNova" or "Scale-Nova" is recognised. Not every candidate: those
      // include the first word, and a tracked "Scale" would then hide an
      // untracked "Scale Nova" — the miss this report exists to surface.
      const [joined] = deriveSlugCandidates(hint);
      if (tracked.has(hint) || (joined && tracked.has(joined))) continue;
      if (!byHint.has(hint)) byHint.set(hint, new Set());
      byHint.get(hint).add(String(entry.name ?? '(unnamed)'));
    }
  }

  return [...byHint.entries()]
    .map(([hint, sources]) => ({ hint, sources: [...sources].sort() }))
    .sort((a, b) => a.hint.localeCompare(b.hint));
}

/**
 * What a failure says about its cause. A local parser that fails has a message
 * that opens with the command line execFile ran, and the paths and arguments in
 * it are not part of the cause.
 *
 * @param {any} err
 * @returns {string}
 */
function failureText(err) {
  const msg = String(err.message || err);
  const commandLine = `Command failed: ${err.cmd}`;
  return typeof err.cmd === 'string' && msg.startsWith(commandLine) ? msg.slice(commandLine.length) : msg;
}

/**
 * Whether a text says "network" outside a path or an address: a stack trace
 * from a parser in a folder named "network" is not a network failure. Words
 * are split at spaces, so part of a path with a space in it can still count.
 *
 * @param {string} text
 * @returns {boolean}
 */
function mentionsNetwork(text) {
  return text.split(/[\s'"()]+/).some((word) => /network/i.test(word) && !/\/|^[a-z]:\\/i.test(word));
}

/**
 * Classify a fetch/probe failure for scan summaries and slug diagnostics.
 *
 * @param {Error|{status?: number, name?: string, message?: string}|null|undefined} err
 * @returns {'slug_gone'|'auth'|'network'|'server'|'rate_limit'|'unknown'}
 */
export function classifyFetchError(err) {
  if (!err) return 'unknown';
  if (err.name === 'AbortError') return 'network';
  const msg = failureText(err);
  if (/ECONNREFUSED|ENOTFOUND|ETIMEDOUT|fetch failed/i.test(msg) || mentionsNetwork(msg)) {
    return 'network';
  }
  const status = err.status;
  if (status === 404 || status === 410) return 'slug_gone';
  if (status === 401 || status === 403) return 'auth';
  if (status === 429) return 'rate_limit';
  if (typeof status === 'number' && status >= 500) return 'server';
  if (/HTTP 404|HTTP 410/.test(msg)) return 'slug_gone';
  if (/HTTP 401|HTTP 403/.test(msg)) return 'auth';
  if (/HTTP 429\b/.test(msg)) return 'rate_limit';
  if (/HTTP 5\d\d/.test(msg)) return 'server';
  return 'unknown';
}

/**
 * Probe one ATS for one slug and classify the result.
 *
 * @param {string} ats - Key into ATS (greenhouse | ashby | lever).
 * @param {string} slug - Candidate slug to probe.
 * @param {{fetchJson?: Function, fetchEmbed?: Function, eu?: boolean}} [deps] - Injectable
 *   HTTP for testability; `eu` selects Lever's EU data-residency instance;
 *   `fetchEmbed` reads a full page for an ATS with an `oversized` fallback.
 * @returns {Promise<{ats,slug,url,status,jobCount?,httpStatus?,errorKind?,reason?}>}
 *   status is 'live' (jobs > 0), 'empty' (200, no jobs), or 'missing'
 *   (404/error/unexpected shape).
 */
export async function probeSlug(
  ats,
  slug,
  { fetchJson = probeFetchJson, fetchEmbed = defaultFetchFullText, eu = false, decoded = false } = {},
) {
  const spec = ATS[ats];
  if (!spec)
    return {
      ats,
      slug,
      url: '',
      status: 'missing',
      errorKind: 'unknown',
      reason: `unknown ATS: ${ats}`,
    };
  const safeSlug = normalizeSafeSlug(slug, { decode: !decoded });
  if (!safeSlug)
    return {
      ats,
      slug,
      url: '',
      status: 'missing',
      errorKind: 'unknown',
      reason: `invalid slug: ${String(slug || '')}`,
    };
  const url = spec.probeUrl(safeSlug, { eu });
  try {
    const probeOpts = {
      ...(spec.timeoutMs ? { timeoutMs: spec.timeoutMs } : {}),
      ...(spec.maxBytes ? { maxBytes: spec.maxBytes } : {}),
    };
    const json = await fetchJson(url, Object.keys(probeOpts).length ? probeOpts : undefined);
    const count = spec.jobCount(json);
    if (count == null)
      return {
        ats,
        slug: safeSlug,
        url,
        status: 'missing',
        errorKind: 'unknown',
        reason: 'unexpected response shape',
      };
    return {
      ats,
      slug: safeSlug,
      url,
      status: count > 0 ? 'live' : 'empty',
      jobCount: count,
    };
  } catch (err) {
    if (/** @type {any} */ (err)?.code === 'response_too_large' && spec.oversized) {
      try {
        const count = await spec.oversized(safeSlug, { fetchEmbed });
        if (count != null) return { ats, slug: safeSlug, url, status: count > 0 ? 'live' : 'empty', jobCount: count };
      } catch {
        // Fall through: report the original size error, not the fallback's.
      }
    }
    return {
      ats,
      slug: safeSlug,
      url,
      status: 'missing',
      errorKind: classifyFetchError(err),
      httpStatus: err?.status,
      reason: err?.message || String(err),
    };
  }
}

/**
 * Pull the board owner's name out of a careers page <title>.
 *
 * Both providers title the board after its owner and append a jobs suffix:
 * 'deepset Jobs' on Ashby, 'Diabolocom' or 'Lever Demo 2' on Lever. The suffix is
 * stripped when present; everything else is left for canonicalNameTokens to judge.
 *
 * @param {string} html - The head of the board page.
 * @returns {string|null} The owner name, or null when no title is present.
 */
export function boardTitleOwner(html) {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(String(html || ''));
  if (!m) return null;
  // Decode before collapsing whitespace: `&nbsp;` is a space once decoded, and
  // collapsing first would leave it as literal text in the middle of a name.
  const title = decodeEntities(m[1]).replace(/\s+/g, ' ').trim();
  if (!title) return null;
  return title.replace(/\s+jobs$/i, '').trim() || null;
}

// Tokens that carry no identity. A leading article and a trailing legal designator
// can differ between how a company writes its name and how its ATS board is titled,
// so they are dropped before comparing. Nothing else is: 'Systems', 'AI', 'Airlines'
// and 'Grumman' are exactly what distinguishes Mercury Systems from Mercury.
const NAME_ARTICLES = new Set(['the']);
const NAME_DESIGNATORS = new Set([
  'inc', 'incorporated', 'llc', 'llp', 'lp', 'ltd', 'limited', 'plc', 'corp',
  'corporation', 'co', 'company', 'gmbh', 'ag', 'kg', 'sa', 'sas', 'sarl', 'srl',
  'spa', 'bv', 'nv', 'ab', 'as', 'oy', 'aps', 'pty', 'pte', 'kk', 'kft',
]);

/**
 * Reduce a company or board name to the tokens that actually identify it.
 *
 * Accents fold through the shared `asciiFold` (Café -> cafe), which also carries
 * the Latin letters NFD does not decompose — Işık -> isik, Møller -> moller,
 * Großmann -> grossmann, Đại -> dai — where a bare strip-the-marks pass deletes
 * the letter outright (#2930).
 *
 * THE AMPERSAND RULE RUNS BEFORE THE FOLD, AND THE ORDER IS LOAD-BEARING.
 * A spaced ampersand is a word ('Hims & Hers' -> hims and hers); an unspaced one
 * is punctuation ('AT&T' -> att). Only the raw string still tells them apart:
 * `asciiFold` has resolved every '&' by the time it returns, whichever
 * `punctuation` mode it ran in. Fold first and 'Hims & Hers' silently loses its
 * 'and' under 'delete', or 'AT&T' splits into two tokens under 'space'.
 *
 * `punctuation: 'delete'` because these tokens are compared for EQUALITY, never
 * substring-matched, so a hyphen or apostrophe must keep joining its word
 * ("L'Oréal" -> loreal) exactly as the inline strip this replaced did.
 * Whitespace is collapsed to single spaces first, so 'delete' — which removes a
 * tab rather than collapsing it — cannot weld two words together.
 *
 * A leading article and any trailing legal designators are dropped afterwards.
 *
 * @param {string} name
 * @returns {string[]} Canonical identifying tokens.
 */
function canonicalNameTokens(name) {
  const spaced = String(name || '').replace(/\s+/g, ' ');
  const words = asciiFold(spaced.replace(/\s+&\s+/g, ' and '), { punctuation: 'delete' })
    .split(' ')
    .filter(Boolean);
  let start = 0;
  if (words.length > 1 && NAME_ARTICLES.has(words[0])) start = 1;
  let end = words.length;
  while (end - start > 1 && NAME_DESIGNATORS.has(words[end - 1])) end -= 1;
  return words.slice(start, end);
}

/**
 * Does a discovered board's owner name refer to the company we are repairing?
 *
 * Canonical equality, deliberately not a prefix. A shorter tracked name is not
 * evidence that a longer board name is the same company: Mercury and Mercury
 * Systems, Scale and Scale AI, Northrop and Northrop Grumman are all real and
 * distinct. A prefix-only match ('Nimbus Data' against a board named 'Nimbus')
 * may well be the same company, but this path writes portals.yml unreviewed, so
 * it goes to `--add` where a human can judge it rather than being adopted here.
 *
 * @param {string} companyName - The tracked company being repaired.
 * @param {string} boardName - The name the ATS reports for the probed board.
 * @returns {boolean} True only when both canonicalize to the same tokens.
 */
export function boardIdentityMatches(companyName, boardName) {
  const a = canonicalNameTokens(companyName);
  const b = canonicalNameTokens(boardName);
  if (!a.length || !b.length) return false;
  return a.length === b.length && a.every((tok, i) => tok === b[i]);
}

/**
 * Confirm a candidate board belongs to this company before it can be written.
 *
 * Fails CLOSED for any ATS that publishes an owner, and does not distinguish
 * "owned by someone else" from "could not ask": both mean unconfirmed, and an
 * unconfirmed board must not be written into portals.yml unreviewed. A missed
 * suggestion costs an operator one `--add`, where the slug is shown beside the
 * company name; a wrong one relabels another employer's postings in scan.mjs.
 * The reason is recorded so a transient outage is not read as a mismatch.
 *
 * Every ATS in the table above publishes an owner, so all three are confirmed
 * here. The `no-owner-endpoint` pass-through is a guard for a FUTURE entry that
 * defines no `ownerUrl`: it keeps this function total instead of throwing on
 * one. Such an entry would need its own identity signal before boards found on
 * it could be adopted, so the reason is returned rather than swallowed.
 */
async function ownerConfirmed(ats, slug, companyName, { fetchJson, fetchText, eu = false, cache }) {
  const spec = ATS[ats];
  if (!spec?.ownerUrl) return { ok: true, reason: 'no-owner-endpoint' };
  const key = `${ats}|${eu ? 'eu' : 'base'}|${slug}`;
  if (cache?.has(key)) return cache.get(key);
  let out;
  try {
    const url = spec.ownerUrl(slug, { eu });
    const raw = spec.ownerKind === 'html' ? await fetchText(url) : await fetchJson(url);
    const boardName = spec.ownerName(raw);
    if (!boardName) out = { ok: false, reason: 'owner-unnamed' };
    else if (boardIdentityMatches(companyName, boardName)) out = { ok: true, reason: 'owner-match', boardName };
    else out = { ok: false, reason: 'owner-mismatch', boardName };
  } catch (err) {
    // A 404 here means the board root is gone; anything else (429, 5xx, network)
    // means we could not ask. Neither confirms identity, but they are different
    // facts and the summary should not report an outage as somebody else's board.
    out = { ok: false, reason: classifyFetchError(err) === 'slug_gone' ? 'owner-absent' : 'owner-unreachable' };
  }
  cache?.set(key, out);
  return out;
}

/**
 * Strip control characters from text before it reaches a terminal.
 *
 * Owner names come from a remote board page's ``<title>``, so a hostile or
 * merely broken board can put ANSI escapes in our CLI output. Escape sequences
 * can recolour or rewrite prior lines, which is a misleading report rather than
 * a cosmetic problem: this command's whole job is telling an operator what is
 * live. Tab and newline are dropped too, since the row is one line.
 */
function sanitizeForTerminal(text) {
  if (typeof text !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').slice(0, 120).trim();
}

/**
 * Probe slug variants across all ATSes; prefer live boards over empty ones.
 *
 * No first-word suffix variants (#2937). Nothing downstream re-checks identity:
 * the winner is attached as `suggested` and `fix-slugs --fix` writes it into
 * portals.yml, so 'Nimbus Data' adopting the live board 'nimbusai' silently
 * relabels Nimbus AI's postings. Those candidates are never this company's name
 * to begin with, so dropping them here costs nothing and they stay available to
 * `--add`, where an operator sees the slug beside the name before adopting it.
 */
async function discoverAlternates(name, { fetchJson, fetchText }) {
  let bestEmpty = null;
  // A live board whose identity could not be confirmed is NOT a suggestion: it is
  // never adopted, and `fix-slugs` still refuses to write it. It is worth
  // reporting all the same, because "your slug 404s and there is a live board at
  // ashby/<slug> owned by someone else" and "your slug 404s and nothing answers"
  // are different facts about a company and the summary showed neither (#4230).
  let bestRejected = null;
  // One owner lookup per (ats, eu, slug) per company, so the added identity check
  // cannot multiply requests when candidates repeat across the probe order.
  const cache = new Map();
  for (const slug of deriveSlugCandidates(name, { firstWordSuffixes: false })) {
    for (const ats of Object.keys(ATS)) {
      // Lever no longer has a separate 'lever-eu' registry key (unified into a
      // single 'lever' + eu flag), so both instances must be probed explicitly
      // here or EU-only tenants become undiscoverable via --add.
      const euVariants = ats === 'lever' ? [false, true] : [false];
      for (const eu of euVariants) {
        const r = await probeSlug(ats, slug, { fetchJson, eu });
        if (r.status !== 'live' && r.status !== 'empty') continue;
        const owner = await ownerConfirmed(ats, slug, name, { fetchJson, fetchText, eu, cache });
        if (!owner.ok) {
          // Only a live board is worth reporting. An empty unconfirmed board says
          // nothing the operator can act on, and `!bestRejected` keeps the first
          // (widest-derived) candidate rather than the last one probed.
          if (r.status === 'live' && !bestRejected) {
            bestRejected = { ...r, ownerReason: owner.reason, ownerBoardName: owner.boardName || '' };
          }
          continue;
        }
        if (r.status === 'live') return r;
        if (!bestEmpty) bestEmpty = r;
      }
    }
  }
  // The winner still wins; the rejection rides along so the caller can report it
  // without the gate moving.
  if (bestEmpty) return { ...bestEmpty, rejectedAlternate: bestRejected };
  if (bestRejected) return { rejectedAlternate: bestRejected };
}

/**
 * A liveness probe must never paginate an entire board — that is slow and rude
 * to the careers site (many rate-limit or bot-block aggressively). We signal
 * this sentinel when a provider exhausts its request budget; the probe reads it
 * as "the budgeted pages came back fine → the endpoint is live", we just don't
 * learn the exact total. Distinct from a real HTTP error (a broken board).
 */
class ProbePageBudgetReached extends Error {}

/**
 * A handful of requests, not one: some providers must spend requests before
 * the first job can arrive — SuccessFactors CSB does a locale-discovery GET,
 * then one POST per advertised locale until it hits the job-bearing one. A
 * 1-request budget would misreport every such tenant as 'empty'.
 */
const PROBE_REQUEST_BUDGET = 4;

/**
 * Wrap an http context so a provider gets a bounded number of successful list
 * requests (PROBE_REQUEST_BUDGET).
 *
 * Cooperating providers also see `maxPages: 1` and stop on their own (we then
 * learn the first-page count). Providers that ignore the hint are cut off via
 * the sentinel above — so the probe is bounded for every provider, whether or
 * not it honors `maxPages`. `wasTripped()` reports a cut-off even when the
 * provider swallowed the sentinel internally (e.g. a per-locale try/catch).
 *
 * @param {import('./providers/_types.js').Context} base
 * @returns {{ctx: import('./providers/_types.js').Context, wasTripped: () => boolean}}
 */
function boundedProbeCtx(base) {
  let used = 0;
  let tripped = false;
  const guard = (fn) => async (url, opts) => {
    if (used >= PROBE_REQUEST_BUDGET) {
      tripped = true;
      throw new ProbePageBudgetReached();
    }
    used += 1;
    return fn(url, opts);
  };
  return {
    ctx: { ...base, maxPages: 1, fetchJson: guard(base.fetchJson), fetchText: guard(base.fetchText) },
    wasTripped: () => tripped,
  };
}

/**
 * Probe one non-ATS entry through the provider plugin the scanner would use.
 *
 * @param {object} entry - portals.yml entry (tracked_companies or job_boards).
 * @param {import('./providers/_types.js').Provider} provider
 * @param {import('./providers/_types.js').Context} baseCtx
 * @returns {Promise<{provider,status,jobCount?,partial?,httpStatus?,errorKind?,reason?}>}
 *   status is 'live' (postings found), 'empty' (endpoint OK, no postings), or
 *   'missing' (the board 404s/errors — the company would silently drop from
 *   every scan). `partial` marks a live board whose exact count the bounded
 *   probe didn't measure.
 */
export async function probeProvider(entry, provider, baseCtx) {
  const { ctx, wasTripped } = boundedProbeCtx(baseCtx);
  try {
    const jobs = await provider.fetch(entry, ctx);
    const count = Array.isArray(jobs) ? jobs.length : 0;
    if (count > 0) {
      const result = { provider: provider.id, status: 'live', jobCount: count };
      if (wasTripped()) result.partial = true;
      return result;
    }
    // Zero jobs but the budget guard fired: the provider swallowed the sentinel
    // (per-locale/per-page try/catch) after its budgeted requests all came back
    // fine — the endpoint is reachable, we just never reached a job-bearing
    // page. Same verdict as the propagated-sentinel case below.
    if (wasTripped()) return { provider: provider.id, status: 'live', partial: true };
    return { provider: provider.id, status: 'empty', jobCount: 0 };
  } catch (err) {
    if (err instanceof ProbePageBudgetReached) {
      return { provider: provider.id, status: 'live', partial: true };
    }
    return {
      provider: provider.id,
      status: 'missing',
      errorKind: classifyFetchError(err),
      httpStatus: err?.status,
      reason: err?.message || String(err),
    };
  }
}

/**
 * Verify each enabled portals.yml entry's board is reachable.
 *
 * Two tiers, cheapest first. An explicit provider id the scanner does not
 * load is reported before either tier, so a recognizable URL cannot hide the typo.
 *   1. Greenhouse/Ashby/Lever slugs are probed directly (one JSON request each),
 *      with cross-probe suggestions when a slug 404s.
 *   2. Everything else is routed through the SAME provider plugins the scanner
 *      uses (Workday, SuccessFactors, SmartRecruiters, Avature, …), bounded to
 *      a few requests. This catches broken non-ATS boards that used to be
 *      reported as an un-actionable "skipped".
 * An entry reaches `skipped` only when no provider claims it. Entries are
 * probed through a small bounded pool (`concurrency`, 6 by default, the same
 * width audit-portals.mjs uses on these boards): one entry at a time made a
 * large portals.yml outlast the web Portals page's 110 s budget, so the health
 * check timed out instead of naming the broken boards. Rows keep input order.
 *
 * @param {Array<object>} companies - portals.yml entries (tracked_companies and/or job_boards).
 * @param {{fetchJson?: Function, providers?: Map, httpCtx?: object, concurrency?: number}} [deps]
 *   `providers`/`httpCtx` enable tier 2; omit them (as the ATS unit tests do) to
 *   get tier-1-only behavior where non-ATS entries stay `skipped`.
 * @returns {Promise<Array<object>>} One result row per entry.
 */
export async function verifyCompanies(
  companies,
  { fetchJson = probeFetchJson, fetchText = probeFetchText, providers = null, httpCtx = null, concurrency = 6 } = {},
) {
  const list = (Array.isArray(companies) ? companies : []).filter(isChecked);
  if (list.length === 0) return [];
  const rows = new Array(list.length);
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const i = next++;
      rows[i] = await verifyOne(list[i], { fetchJson, fetchText, providers, httpCtx });
    }
  };
  const safeConcurrency = Number.isFinite(concurrency) && concurrency >= 1 ? Math.floor(concurrency) : 6;
  await Promise.all(Array.from({ length: Math.min(safeConcurrency, list.length) }, worker));
  return rows;
}

/** Whether the sweep checks this entry: one without `enabled: false`. */
function isChecked(entry) {
  return Boolean(entry) && typeof entry === 'object' && entry.enabled !== false;
}

/**
 * Apply an entry's `timeout_ms` and `max_response_mb` to a ctx, as scan.mjs
 * and audit-portals.mjs do, so the check reads a board with the same limits
 * the scan does. The ctx's fetchers are replaced in place; pass a copy when
 * it is shared.
 *
 * @param {object} ctx
 * @param {object} entry
 * @returns {any}
 */
function withEntryLimits(ctx, entry) {
  return applyEntryTimeout(applyEntryResponseCap(ctx, entry), entry);
}

/**
 * One health row for one enabled entry; the body of verifyCompanies' pool.
 *
 * @param {object} company
 * @param {{fetchJson: Function, fetchText: Function, providers: Map|null, httpCtx: object|null}} deps
 * @returns {Promise<object>}
 */
async function verifyOne(company, { fetchJson, fetchText, providers, httpCtx }) {
  const name = typeof company.name === 'string' ? company.name : '(unnamed)';
  // scan.mjs rejects an unknown provider before it looks at the URL. Probing
  // a Greenhouse URL first used to return live, and --strict never saw the typo.
  let resolved = null;
  if (providers && providers.size > 0) {
    resolved = resolveProvider(company, providers, { skipIds: ['local-parser'] });
    if (resolved?.error) {
      return {
        name,
        status: 'missing',
        errorKind: 'unknown',
        provider: typeof company.provider === 'string' ? company.provider : 'unknown',
        reason: resolved.error,
      };
    }
  }
  const match =
    parseAtsSlug(company.api) || parseAtsSlug(company.careers_url);
  // An Ashby entry that opts into the embed source (`ashby: { embed: true }`)
  // is one whose posting API is disabled. Tier 1 probes exactly that API, so
  // it would report a live board as a wrong slug; the provider layer below
  // reads the embed page instead.
  const embedOnly = match?.ats === 'ashby' && /** @type {any} */ (company).ashby?.embed === true;
  if (match && !embedOnly) {
    // The entry's own board is read with its timeout_ms and max_response_mb,
    // as scan.mjs reads it. Alternates below are other boards and keep the
    // defaults.
    const entryFetchJson = withEntryLimits({ fetchJson }, company).fetchJson;
    const probe = await probeSlug(match.ats, match.slug, { fetchJson: entryFetchJson, eu: match.eu, decoded: true });
    if (probe.status === 'live' || probe.status === 'empty') return { name, ...probe };
    // Wrong slug or ATS migration — cross-probe only for slug/unknown failures.
    if (probe.errorKind === 'slug_gone' || probe.errorKind === 'unknown') {
      const suggested = await discoverAlternates(name, { fetchJson, fetchText });
      if (suggested) return { name, ...probe, suggested };
    }
    return { name, ...probe };
  }

  // Tier 2: hand the entry to the scanner's provider layer. Skip the
  // local-parser provider. A health check must stay network-only and never
  // execute a configured local command. The unknown-provider error was
  // already returned above, before a recognizable URL could hide it.
  if (providers && providers.size > 0) {
    if (resolved && resolved.provider) {
      const probe = await probeProvider(company, resolved.provider, withEntryLimits({ ...(httpCtx || makeHttpCtx()) }, company));
      return { name, ...probe };
    }
    const full = resolveProvider(company, providers);
    if (full?.provider?.id === 'local-parser') {
      return {
        name,
        status: 'skipped',
        provider: 'local-parser',
        reason: 'local parser; verify-portals does not run it. Use scan.mjs to read this board.',
      };
    }
  }

  // A websearch entry is a deliberate agent handoff, so don't advise setting
  // what it already declares. audit-portals.mjs makes the same distinction.
  if (company.scan_method === 'websearch') {
    return {
      name,
      status: 'skipped',
      reason: 'scan_method: websearch, so scan.mjs hands this entry to the agent. verify-portals does not verify that board.',
    };
  }

  return {
    name,
    status: 'skipped',
    reason: 'no provider matched. Name a provider this scanner loads, set a careers_url a provider detects, or set scan_method: websearch for the scan.mjs agent handoff. verify-portals does not verify that board.',
  };
}

/**
 * Every tracked_companies and job_boards entry of a portals.yml. The two carry the
 * same entry shape and both feed the scanner, so both are swept: a job board going
 * dark is exactly as worth surfacing as a company board 404ing.
 *
 * @param {any} config - A parsed portals.yml.
 * @returns {Array<any>}
 */
export function portalsEntries(config) {
  return [
    ...(Array.isArray(config?.tracked_companies) ? config.tracked_companies : []),
    ...(Array.isArray(config?.job_boards) ? config.job_boards : []),
  ];
}

/**
 * Read a portals file and verify its tracked_companies and job_boards slugs.
 *
 * @param {string} filePath - Path to a portals.yml.
 * @param {{fetchJson?: Function}} [deps]
 * @returns {Promise<{found: boolean, results: Array<object>, entries: Array<object>}>}
 *   found=false when the file is absent (a graceful no-op for fresh setups / CI).
 *   `entries[i]` is the one `results[i]` was checked from.
 */
export async function verifyPortalsFile(
  filePath,
  { fetchJson = probeFetchJson, providers = null, httpCtx = null } = {},
) {
  if (!existsSync(filePath)) return { found: false, results: [], entries: [] };
  const entries = portalsEntries(loadYaml(readFileSync(filePath, 'utf-8'))).filter(isChecked);
  const results = await verifyCompanies(entries, { fetchJson, providers, httpCtx });
  return { found: true, results, entries };
}

const ICON = { live: '✅', empty: '🟡', missing: '❌', skipped: '➖' };

const ERROR_KIND_LABEL = {
  slug_gone: 'slug not found',
  auth: 'auth blocked',
  network: 'network error',
  server: 'server error',
  rate_limit: 'rate limited',
  unknown: 'unresolved',
};

export function printResults(results) {
  for (const r of results) {
    const icon = ICON[r.status] || '?';
    // ATS rows carry ats/slug; provider-layer rows carry the provider id.
    const source = r.ats ? `${r.ats}/${r.slug}` : (r.provider || '?');
    let detail;
    if (r.status === 'live') {
      detail = r.partial ? `${source} (first page live)` : `${source} (${r.jobCount} live)`;
    } else if (r.status === 'empty') {
      detail = `${source} (live but empty)`;
    } else if (r.status === 'missing') {
      const kind = ERROR_KIND_LABEL[r.errorKind] || 'unresolved';
      detail = `${source} (${kind}) — ${r.reason || 'unresolved'}`;
      // Only an *adoptable* suggestion gets the "try" line. A rejected-only
      // result carries `rejectedAlternate` and no top-level ats/slug, so gating
      // on `r.suggested` alone rendered `try undefined/undefined`.
      if (r.suggested && r.suggested.ats && r.suggested.slug) {
        detail += ` → try ${r.suggested.ats}/${r.suggested.slug}`;
      }
      // A live alternate whose identity could not be confirmed is reported, never
      // suggested: the operator learns the board exists and why it was refused,
      // and `fix-slugs` still will not write it (#4230).
      const rejected = r.suggested?.rejectedAlternate;
      if (rejected) {
        // The observed owner and the refusal reason are two different facts: the
        // first is what the board calls itself, the second is why we would not
        // adopt it. Printing one in place of the other told the operator
        // "identity unconfirmed" even when the identity was confirmed and simply
        // did not match.
        const board = sanitizeForTerminal(rejected.ownerBoardName);
        const reason = rejected.ownerReason || 'identity unconfirmed';
        const who = board ? `owned by "${board}" — ${reason}` : reason;
        detail += `; also found live ${rejected.ats}/${rejected.slug} ${who}`;
      }
    } else {
      detail = r.reason || '';
    }
    console.log(`  ${icon} ${sanitizeForTerminal(r.name)} — ${safeForTerminal(detail)}`);
  }
}

async function runAdd(name, { fetchJson }) {
  const candidates = deriveSlugCandidates(name);
  if (candidates.length === 0) {
    // Distinguish "you gave me nothing" from "nothing sluggable survived".
    // A CJK/Cyrillic/Greek name folds to '' because ATS slugs are ASCII, and
    // reporting that as a missing argument told the user they had omitted an
    // argument they did supply (#2930).
    if (!String(name ?? '').trim()) {
      console.error('verify-portals: --add needs a company name');
    } else {
      console.error(
        `verify-portals: no ASCII slug can be derived from '${name}' — ` +
        'ATS slugs are ASCII, so pass the latinized brand name (or add the board URL to portals.yml directly).',
      );
    }
    process.exit(1);
  }
  console.log(
    `Probing ${candidates.length} slug candidate(s) for '${name}' across Greenhouse/Ashby/Lever...\n`,
  );
  const hits = [];
  for (const slug of candidates) {
    for (const ats of Object.keys(ATS)) {
      const r = await probeSlug(ats, slug, { fetchJson });
      if (r.status !== 'missing') {
        hits.push(r);
        console.log(
          `  ${ICON[r.status]} ${ats}: ${slug}` +
            (r.status === 'empty'
              ? ' (live but empty)'
              : ` (${r.jobCount} jobs)`),
        );
      }
    }
  }
  if (hits.length === 0) {
    console.log(
      '  ❌ No slug variant resolved on any ATS. Check the careers_url manually.',
    );
  } else {
    const best = hits.find((h) => h.status === 'live') || hits[0];
    console.log(
      `\nSuggested: careers_url for ${best.ats} → slug '${best.slug}'`,
    );
  }
}

/**
 * Probe every company named in search_queries but not tracked.
 *
 * Stops at the first resolving slug per company: the goal is a yes/no on "is
 * there a board here", and the ATS directories rate-limit hard enough that
 * exhaustively probing every variant of every hint would poison the run.
 *
 * Only a 404/410 (`slug_gone`) is evidence that a slug has no board. Any other
 * failure (429, network, auth, server, an unexpected body) leaves the question
 * open, so a hint with no hit keeps the first such failure as `probeError`
 * and is reported as unverified rather than as "no board".
 *
 * @returns {Promise<{hint: string, sources: string[], hit: object|null, probeError: object|null}[]>}
 */
export async function findUnmined(cfg, { fetchJson = defaultFetchJson, onProgress } = {}) {
  const results = [];
  for (const { hint, sources } of unminedHints(cfg)) {
    let hit = null;
    let probeError = null;
    outer: for (const slug of deriveSlugCandidates(hint)) {
      for (const ats of Object.keys(ATS)) {
        // Lever is one registry key with an eu flag, so both instances are
        // probed or an EU-only tenant reads as "no Lever board" (as in
        // discoverAlternates).
        for (const eu of ats === 'lever' ? [false, true] : [false]) {
          const r = await probeSlug(ats, slug, { fetchJson, eu });
          if (r.status === 'live' || r.status === 'empty') { hit = { ...r, eu }; break outer; }
          if (r.errorKind !== 'slug_gone' && !probeError) probeError = r;
        }
      }
    }
    results.push({ hint, sources, hit, probeError: hit ? null : probeError });
    onProgress?.({ hint, hit });
  }
  return results;
}

export async function runUnmined(filePath, { fetchJson } = {}) {
  if (!existsSync(filePath)) {
    console.log(`verify-portals: no portals file at ${filePath} — nothing to check.`);
    return 0;
  }
  const cfg = loadYaml(readFileSync(filePath, 'utf8')) || {};
  const hints = unminedHints(cfg);
  if (hints.length === 0) {
    console.log('No untracked companies named in search_queries. Nothing to mine.');
    return 0;
  }

  console.log(
    `Probing ${hints.length} company name(s) found only in search_queries, across ${Object.keys(ATS).join('/')}...\n`,
  );
  const results = await findUnmined(cfg, { fetchJson });
  const found = results.filter((r) => r.hit);
  const unverified = results.filter((r) => r.probeError);

  const probed = Object.keys(ATS).join('/');
  for (const { hint, sources, hit, probeError } of results) {
    if (probeError) {
      const why = probeError.httpStatus ? `HTTP ${probeError.httpStatus}` : probeError.errorKind;
      console.log(`  ⚠️  ${safeForTerminal(hint)} — could not verify (${probeError.ats}/${probeError.slug}: ${safeForTerminal(why)}); re-run later`);
      continue;
    }
    if (!hit) {
      // Deliberately not "no board": only the three slug-addressable ATSs are
      // probed. AMD and Apple genuinely do have boards — on Workday and their
      // own stack — which need tenant/site identifiers this can't guess.
      console.log(`  ·  ${safeForTerminal(hint)} — no ${probed} board (may still be on Workday, Gem, or a custom site)`);
      continue;
    }
    const detail = hit.status === 'live' ? `${hit.jobCount} jobs` : 'live but empty';
    console.log(`  ${ICON[hit.status]} ${safeForTerminal(hint)} — ${hit.ats}${hit.eu ? ' (EU)' : ''}/${hit.slug} (${detail})`);
    console.log(`       named in: ${sources.map(safeForTerminal).join(', ')}`);
  }

  if (found.length) {
    console.log(
      `\n${found.length} of ${results.length} have a real board. A search_queries entry only ` +
        'produces links for a human;\nmove these to tracked_companies so the scanner actually reads them.',
    );
  } else if (!unverified.length) {
    console.log('\nNo scannable boards behind these names — the search entries are earning their keep.');
  }
  if (unverified.length) {
    console.log(
      `\n${unverified.length} of ${results.length} could not be checked, so they are not reported as having no board.`,
    );
  }
  // Both count for --strict: an unverified name may still hide a board.
  return found.length + unverified.length;
}

const KNOWN_FLAGS = ['--add', '--unmined', '--strict', '--file', '--help', '-h'];
const VALUE_FLAGS = ['--add', '--file'];

const USAGE = `Usage:
  node verify-portals.mjs                 # sweep tracked_companies + job_boards in portals.yml
  node verify-portals.mjs --add cursor    # probe slug variants for one name
  node verify-portals.mjs --unmined       # companies named only in search_queries that have a Greenhouse/Ashby/Lever board
  node verify-portals.mjs --strict        # exit non-zero if any slug is unresolved
  node verify-portals.mjs --file <path>   # use a specific portals file
  node verify-portals.mjs --help          # print this usage block and exit`;

async function main() {
  const args = process.argv.slice(2);
  // Before any network work: an unrecognized flag exits 1, --help/-h prints
  // USAGE and exits 0. Neither used to be checked at all (#4250) — --help
  // fell through untouched and triggered the exact same full portals.yml
  // sweep as no flags, which on a large config can run for minutes with zero
  // output and reads exactly like a hang.
  // requireOperand: without it, `--file --strict` reads --strict as the file
  // path (flagValue() returns args[idx+1] unconditionally, with no check that
  // it isn't itself another flag), and a bare `--file`/`--file=` reaches
  // resolve('') — the current directory — which readFileSync() then rejects
  // with a raw EISDIR instead of a usage error (CodeRabbit, #4254 review).
  // Same shape already fixed the same way in process-quality.mjs, doctor.mjs,
  // detect-reposts.mjs and others.
  validateFlags(args, KNOWN_FLAGS, USAGE, { valueFlags: VALUE_FLAGS, requireOperand: true });

  const unexpectedArgs = [];
  for (let i = 0; i < args.length; i += 1) {
    if (VALUE_FLAGS.includes(args[i])) { i += 1; continue; }
    if (typeof args[i] === 'string' && !args[i].startsWith('-')) unexpectedArgs.push(args[i]);
  }
  if (unexpectedArgs.length > 0) {
    console.error(`Error: unexpected argument(s): ${unexpectedArgs.join(', ')}. Valid flags: ${KNOWN_FLAGS.join(', ')}`);
    process.exit(1);
  }

  const strict = hasFlag(args, '--strict');
  const fetchJson = probeFetchJson;

  if (hasFlag(args, '--add')) {
    await runAdd(flagValue(args, '--add') || '', { fetchJson });
    return;
  }

  // requireOperand above catches a bare `--file` (nothing follows),
  // `--file --anotherflag` (the next token looks like a flag), and
  // `--file=` (empty value in equals form, #5127). Keep this check as
  // defense-in-depth so an empty or whitespace-only path never reaches resolve('').
  const fileArg = flagValue(args, '--file');
  if (hasFlag(args, '--file') && !fileArg?.trim()) {
    console.error('Error: --file requires a value');
    process.exit(1);
  }

  const filePath = resolve(
    hasFlag(args, '--file') ? fileArg : DEFAULT_PORTALS_PATH,
  );

  if (hasFlag(args, '--unmined')) {
    const n = await runUnmined(filePath, { fetchJson });
    // --strict makes this a CI gate: an unmined board is a silent coverage hole.
    // process.exitCode, not process.exit(1), for the reason given at the end of main().
    if (strict && n > 0) process.exitCode = 1;
    return;
  }

  // Load the scanner's provider plugins so non-ATS boards (Workday,
  // SuccessFactors, SmartRecruiters, …) get a real reachability probe instead
  // of an un-actionable "skipped".
  const providers = await loadProviders(PROVIDERS_DIR);
  // Fold in enabled keyed/auth-gated provider plugins, exactly as scan.mjs does
  // — without this the verifier resolves only providers/*.mjs and disagrees
  // with the scanner on every plugin-provider entry (#4026). No-op for a
  // plugin-free install (mergeProviderPlugins returns before config/plugins.yml
  // is read when it is absent).
  const { mergeProviderPlugins } = await import('./plugins/_engine.mjs');
  await mergeProviderPlugins(providers, { root: dirname(PROVIDERS_DIR), dataRoot: DATA_ROOT });
  const httpCtx = makeHttpCtx();
  const { found, results } = await verifyPortalsFile(filePath, { fetchJson, providers, httpCtx });
  if (!found) {
    // Graceful no-op: fresh setups (and CI, which ships no portals.yml) have
    // nothing to verify. Not an error.
    console.log(
      `verify-portals: no portals file at ${filePath} — nothing to verify (run onboarding first).`,
    );
    return;
  }

  console.log(`verify-portals: ${filePath}\n`);
  printResults(results);

  const live = results.filter((r) => r.status === 'live').length;
  const empty = results.filter((r) => r.status === 'empty').length;
  const missing = results.filter((r) => r.status === 'missing');
  const skipped = results.filter((r) => r.status === 'skipped').length;
  const kindCounts = Object.fromEntries(
    Object.keys(ERROR_KIND_LABEL).map((k) => [k, 0]),
  );
  for (const r of missing) {
    const k = r.errorKind && ERROR_KIND_LABEL[r.errorKind] ? r.errorKind : 'unknown';
    kindCounts[k]++;
  }
  const breakdown = Object.entries(kindCounts)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${n} ${ERROR_KIND_LABEL[k]}`)
    .join(', ');
  console.log(
    `\n${live} live, ${empty} live-but-empty, ${missing.length} unresolved${breakdown ? ` (${breakdown})` : ''}, ${skipped} no-provider (skipped)`,
  );

  if (strict && missing.length > 0) {
    console.log('🔴 Unresolved slugs found (--strict).');
    // process.exitCode, not process.exit(1): main() returns, and the process
    // exits 1 once the event loop drains. On Windows, Node 24 aborts when
    // process.exit() runs right after a request (nodejs/node#56645): it prints a
    // libuv assertion and exits with a crash code instead of 1. Measured
    // 2026-11-12 on Node 24.14.1: --strict on a Workday board that does not
    // exist, and --unmined --strict on a name with a Greenhouse board, aborted 4
    // times out of 4. The exits that run before any request (a bad flag or
    // --help, an empty --file, a name runAdd() cannot slug) keep process.exit().
    process.exitCode = 1;
  }
}

// Only run main() when invoked directly (`node verify-portals.mjs`), not when
// imported by tests. `|| ''` guards `node -e` invocations with no script arg.
if (isMainModule(import.meta.url)) {
  main().catch((err) => {
    console.error(`verify-portals failed: ${err.message}`);
    process.exitCode = 1; // not process.exit(1), for the reason given at the end of main()
  });
}
