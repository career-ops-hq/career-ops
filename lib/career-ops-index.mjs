// @ts-check
// The career-ops index around a scan: whether it runs (portals.yml `index`
// plus the user's one stored answer), which filters it sends, the local state
// it keeps, and the lines the scan and doctor print about it.
//
// The provider itself is providers/career-ops-index.mjs. Nothing here reads
// the CV or config/profile.yml: the searches come only from portals.yml keys
// the scan already applies locally.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { homeCountryCodes, isCountryKeyword } from '../providers/_country.mjs';
import { normalizeWorkplaceType } from '../providers/_workplace-type.mjs';
import { isEmploymentType } from '../providers/_employment-type.mjs';
import {
  INDEX_ENDPOINT, INDEX_MAX_REQUESTS, INDEX_PAGE_SIZE, INDEX_STATUS_URL, buildIndexRequest, indexInstant,
} from '../providers/career-ops-index.mjs';
import { renameSyncWithRetry } from './rename-retry.mjs';

/**
 * What `index` means when portals.yml does not set it: ask once, on the first
 * scan someone can answer, and remember the answer.
 * @type {'on' | 'off' | 'ask'}
 */
export const INDEX_DEFAULT = 'ask';
export const INDEX_VALUES = Object.freeze(['on', 'off', 'ask']);

/** The one name the question and the lines below use. */
export const INDEX_PRODUCT_NAME = 'career-ops Map';

/** The one-time question, word for word, as an agent asks it in the chat: no default answer. */
export const INDEX_CHAT_QUESTION = `Search the ${INDEX_PRODUCT_NAME} too? Only your search filters are sent, never your CV.`;
/** The same question on a terminal, where Enter is yes. */
export const INDEX_CONSENT_QUESTION = `${INDEX_CHAT_QUESTION} [Y/n] `;

/** What an agent says to turn it on, and the command it runs for it. */
export const INDEX_AGENT_PHRASE = `use the ${INDEX_PRODUCT_NAME}`;
export const INDEX_CONSENT_YES_COMMAND = 'node scan.mjs --index-consent yes';
export const INDEX_CONSENT_NO_COMMAND = 'node scan.mjs --index-consent no';

/** Printed once, right after a yes (on a terminal or with --index-consent yes). */
export const INDEX_ON_LINE = `${INDEX_PRODUCT_NAME} on. To turn it off, run \`${INDEX_CONSENT_NO_COMMAND}\` or set \`index: off\` in portals.yml.`;
/** Printed once, right after a no (on a terminal or with --index-consent no). */
export const INDEX_OFF_LINE = `${INDEX_PRODUCT_NAME} off. To turn it on later, tell your agent "${INDEX_AGENT_PHRASE}" or run \`${INDEX_CONSENT_YES_COMMAND}\`.`;
/** Printed on each scan with ask, no stored answer and no terminal to ask on. */
export const INDEX_UNASKED_LINE = `${INDEX_PRODUCT_NAME}: not asked (no terminal), so this scan used your portals only. To search it too, run \`${INDEX_CONSENT_YES_COMMAND}\`; \`${INDEX_CONSENT_NO_COMMAND}\` stops this line.`;

/**
 * The line that follows an answer just given.
 * @param {'yes' | 'no'} answer
 */
export function indexAnswerLine(answer) {
  return answer === 'yes' ? INDEX_ON_LINE : INDEX_OFF_LINE;
}

/**
 * The value of --index-consent: yes or no, or an error. Nothing else is an
 * answer, so a typo never stores one.
 * @param {unknown} raw
 * @returns {{ answer: 'yes' | 'no' } | { error: string }}
 */
export function parseConsentFlag(raw) {
  const v = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (v === 'yes' || v === 'no') return { answer: v };
  return { error: `--index-consent expects yes or no, got ${JSON.stringify(raw ?? '')}` };
}

export const INDEX_TARGET_NAME = 'career-ops index';
export const INDEX_STATE_FILE = 'data/.career-ops-index.json';
/** First read, with nothing stored yet: postings first seen in the last week. */
export const INDEX_FIRST_WINDOW_DAYS = 7;
/**
 * Title keywords sent as searches, at most: one per request the provider may
 * make in a scan, so every search sent gets at least its first page.
 */
export const INDEX_MAX_SEARCHES = INDEX_MAX_REQUESTS;
export const INDEX_STATUS_TIMEOUT_MS = 5_000;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * The `index` value of portals.yml: on, off or ask. Absent means
 * INDEX_DEFAULT. YAML 1.1 booleans are read as on/off. Anything else is off,
 * with a warning for the caller to print.
 * @param {any} config
 * @returns {{ setting: 'on' | 'off' | 'ask', explicit: boolean, warning: string | null }}
 */
export function resolveIndexSetting(config) {
  const raw = isObject(config) ? config.index : undefined;
  if (raw === undefined || raw === null) return { setting: INDEX_DEFAULT, explicit: false, warning: null };
  if (raw === true) return { setting: 'on', explicit: true, warning: null };
  if (raw === false) return { setting: 'off', explicit: true, warning: null };
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (value === 'on' || value === 'off' || value === 'ask') return { setting: value, explicit: true, warning: null };
  return {
    setting: 'off',
    explicit: true,
    warning: `index in portals.yml is ${JSON.stringify(raw)}; expected on, off or ask. The career-ops index stays off.`,
  };
}

/**
 * Whether the question can be asked on this terminal: someone can type
 * (stdin), and the question, which is written to stderr, is on the screen.
 * With stderr sent to a file nobody sees it, and an Enter would be a yes to a
 * question never read.
 * @param {{ stdin?: { isTTY?: boolean }, stdout?: { isTTY?: boolean }, stderr?: { isTTY?: boolean }, json?: boolean, env?: Record<string, string | undefined> }} [io]
 * @returns {boolean}
 */
export function canAskOnTerminal({ stdin = process.stdin, stdout = process.stdout, stderr = process.stderr, json = false, env = process.env } = {}) {
  return Boolean(stdin.isTTY && stdout.isTTY && stderr.isTTY) && !json && !env.CI;
}

/**
 * Whether this scan uses the index, and whether it has to ask first.
 * `on` and `off` in the config win over a stored answer; `ask` uses the
 * stored answer and asks only when there is none and someone can answer.
 * @param {{ setting: 'on' | 'off' | 'ask', stored?: 'yes' | 'no' | null, interactive: boolean }} input
 * @returns {{ use: boolean, ask: boolean, why: string }}
 */
export function decideIndexUse({ setting, stored = null, interactive }) {
  if (setting === 'on') return { use: true, ask: false, why: 'on in portals.yml' };
  if (setting === 'off') return { use: false, ask: false, why: 'off' };
  if (stored === 'yes') return { use: true, ask: false, why: 'you said yes' };
  if (stored === 'no') return { use: false, ask: false, why: 'you said no' };
  if (!interactive) return { use: false, ask: false, why: 'not asked: no terminal to answer' };
  return { use: false, ask: true, why: 'ask' };
}

/**
 * An answer to the question: Enter and anything starting with y is yes.
 * @param {unknown} answer
 * @returns {'yes' | 'no'}
 */
export function parseConsentAnswer(answer) {
  const a = typeof answer === 'string' ? answer.trim().toLowerCase() : '';
  return a === '' || a === 'y' || a === 'yes' ? 'yes' : 'no';
}

/**
 * Ask the question once on a terminal. A closed input (Ctrl-D) is a no:
 * nothing is sent without a yes.
 * @param {{ input?: NodeJS.ReadableStream, output?: NodeJS.WritableStream }} [io]
 * @returns {Promise<'yes' | 'no'>}
 */
export function askIndexConsent({ input = process.stdin, output = process.stderr } = {}) {
  return new Promise((resolve) => {
    const rl = createInterface({ input, output, terminal: false });
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      rl.close();
      resolve(value);
    };
    output.write(INDEX_CONSENT_QUESTION);
    rl.once('line', (line) => finish(parseConsentAnswer(line)));
    rl.once('close', () => finish('no'));
  });
}

/**
 * The whole consent step of one scan: decide, ask when it has to (once), and
 * store the answer (not under --dry-run). Nothing is sent before this returns
 * `use: true`.
 * @param {{ setting: 'on' | 'off' | 'ask', dataRoot: string, interactive: boolean, dryRun?: boolean, ask?: () => Promise<'yes' | 'no'>, now?: () => Date }} input
 * @returns {Promise<{ use: boolean, asked: boolean, why: string }>}
 */
export async function settleIndexUse({ setting, dataRoot, interactive, dryRun = false, ask = askIndexConsent, now = () => new Date() }) {
  const stored = readIndexState(dataRoot).consent;
  const decision = decideIndexUse({ setting, stored, interactive });
  if (!decision.ask) return { use: decision.use, asked: false, why: decision.why };
  const answer = await ask();
  if (!dryRun) writeIndexState(dataRoot, { consent: answer, consentAt: now().toISOString() });
  return { use: answer === 'yes', asked: true, why: answer === 'yes' ? 'you said yes' : 'you said no' };
}

// ── Local state ──────────────────────────────────────────────────────

/** @param {string} dataRoot */
export function indexStatePath(dataRoot) {
  return path.join(dataRoot, INDEX_STATE_FILE);
}

/**
 * The stored state, with unknown or broken values dropped.
 * @param {string} dataRoot
 * @returns {{ consent: 'yes' | 'no' | null, consentAt: string | null, lastBuiltAt: string | null }}
 */
export function readIndexState(dataRoot) {
  const empty = { consent: null, consentAt: null, lastBuiltAt: null };
  const file = indexStatePath(dataRoot);
  if (!existsSync(file)) return empty;
  let raw;
  try {
    raw = JSON.parse(readFileSync(file, 'utf-8'));
  } catch {
    return empty;
  }
  if (!isObject(raw)) return empty;
  return {
    consent: raw.consent === 'yes' || raw.consent === 'no' ? raw.consent : null,
    consentAt: typeof raw.consent_at === 'string' ? raw.consent_at : null,
    lastBuiltAt: indexInstant(raw.last_catalog_built_at),
  };
}

/**
 * Merge fields into the state file, written whole and renamed into place.
 * @param {string} dataRoot
 * @param {{ consent?: 'yes' | 'no', consentAt?: string, lastBuiltAt?: string }} patch
 */
export function writeIndexState(dataRoot, patch) {
  const current = readIndexState(dataRoot);
  const next = { ...current, ...patch };
  const out = {};
  if (next.consent) out.consent = next.consent;
  if (next.consentAt) out.consent_at = next.consentAt;
  if (next.lastBuiltAt) out.last_catalog_built_at = next.lastBuiltAt;
  const file = indexStatePath(dataRoot);
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(out, null, 2)}\n`);
  renameSyncWithRetry(tmp, file);
}

/**
 * The lower bound sent as first_seen_since: the catalog time of the last
 * complete read, or a week back when there is none (or it is in the future).
 * @param {string | null} lastBuiltAt
 * @param {number} [now]
 */
export function resolveFirstSeenSince(lastBuiltAt, now = Date.now()) {
  if (lastBuiltAt && Date.parse(lastBuiltAt) <= now) return lastBuiltAt;
  const from = new Date(now - INDEX_FIRST_WINDOW_DAYS * 86_400_000);
  return `${from.toISOString().slice(0, 19)}Z`;
}

// ── Searches: filters only ──────────────────────────────────────────

const GENERIC_PLACE = new Set(['remote', 'remote work', 'work from home', 'anywhere', 'distributed', 'worldwide', 'global']);
const PREFIX = /^(word|stem):/i;
const AND_SEPARATOR = /\s+\+\s+/;
const ENDS_IN_LETTER_OR_DIGIT = /[\p{L}\p{N}]$/u;

/**
 * A title_filter positive keyword as a query of whole words, or null when it
 * cannot be one. A plain keyword is a substring in the scan, so its longer
 * words become prefixes (`engineer*`); `word:` stays whole; `stem:` becomes
 * prefixes too. Short words (3 letters or fewer) stay whole, as the scan
 * matches them on word boundaries.
 * @param {unknown} keyword
 * @returns {string | null}
 */
export function keywordToQuery(keyword) {
  if (typeof keyword !== 'string') return null;
  let kw = keyword.trim();
  const m = kw.match(PREFIX);
  const whole = m?.[1]?.toLowerCase() === 'word';
  if (m) kw = kw.slice(m[0].length).trim();
  const words = kw.split(AND_SEPARATOR).flatMap((term) => term.split(/\s+/)).filter(Boolean);
  if (words.length === 0 || words.length > 10) return null;
  const parts = words.map((w) => (!whole && [...w].length > 3 && ENDS_IN_LETTER_OR_DIGIT.test(w) ? `${w}*` : w));
  const query = parts.join(' ');
  return [...query].length <= 200 ? query : null;
}

function stringList(value) {
  return Array.isArray(value) ? value.filter((v) => typeof v === 'string' && v.trim() !== '').map((v) => v.trim()) : [];
}

/**
 * One country code when location_filter's allow lists name exactly one
 * country (and nothing but countries and generic remote words).
 * @param {any} locationFilter
 * @returns {string | null}
 */
export function candidateCountryFromLocation(locationFilter) {
  if (!isObject(locationFilter)) return null;
  const places = [...stringList(locationFilter.allow), ...stringList(locationFilter.always_allow)]
    .filter((p) => !GENERIC_PLACE.has(p.toLowerCase()));
  if (places.length === 0 || !places.every(isCountryKeyword)) return null;
  const codes = homeCountryCodes(places);
  return codes.size === 1 ? [...codes][0] : null;
}

/**
 * The searches one scan sends, from portals.yml keys the scan already applies
 * locally. A filter is sent only where it cannot drop a posting the local
 * filter would keep: the server leaves out every card that does not state a
 * filtered field, so workplace and employment type go only when the config
 * already rejects unknown values (`include_unknown: false`). `countries` is
 * never sent: most cards do not state it.
 * Pure.
 * @param {any} config - parsed portals.yml
 * @param {{ firstSeenSince: string }} opts
 * @returns {{ searches: Record<string, unknown>[], notSent: string[] }}
 */
export function buildIndexSearches(config, { firstSeenSince }) {
  const cfg = isObject(config) ? config : {};
  const base = { first_seen_since: firstSeenSince, limit: INDEX_PAGE_SIZE };

  const wp = cfg.workplace_filter;
  if (isObject(wp) && Array.isArray(wp.allow) && wp.include_unknown === false) {
    const allow = [...new Set(wp.allow.map(normalizeWorkplaceType).filter(Boolean))];
    if (allow.length > 0) base.workplace = allow;
  }
  const et = cfg.employment_type_filter;
  if (isObject(et) && Array.isArray(et.allow) && et.include_unknown === false) {
    const allow = [...new Set(et.allow.filter(isEmploymentType))];
    if (allow.length > 0) base.employment_type = allow;
  }
  const country = candidateCountryFromLocation(cfg.location_filter);
  if (country) base.candidate_country = country;

  const notSent = [];
  /** @type {{ kw: string, q: string }[]} */
  const candidates = [];
  const seen = new Set();
  const positives = isObject(cfg.title_filter) ? stringList(cfg.title_filter.positive) : [];
  for (const kw of positives) {
    const q = keywordToQuery(kw);
    if (!q) { notSent.push(kw); continue; }
    const key = q.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push({ kw, q });
  }
  // The user's order is the order of their own priorities: a cap drops the
  // end of the list. (Ranking by how specific a keyword looks dropped "AI"
  // and "ML" first for someone whose search is about AI.)
  const queries = [];
  for (const c of candidates) {
    if (queries.length >= INDEX_MAX_SEARCHES) { notSent.push(c.kw); continue; }
    queries.push(c.q);
  }
  // No usable keyword: one search over the filters alone. The scan's title
  // filter still judges every card it brings back.
  const searches = queries.length > 0 ? queries.map((query) => ({ query, ...base })) : [{ ...base }];
  return { searches, notSent };
}

// ── Lines the user reads ────────────────────────────────────────────

/** @param {string} reason */
export function indexUnavailableLine(reason) {
  return `⚠️  career-ops index: not reachable (${reason}); this scan used your portals only.`;
}

/**
 * The --index-debug output: every first-page request, as it would be sent.
 * @param {{ setting: string, decision: { use: boolean, why: string }, searches: Record<string, unknown>[], notSent: string[] }} plan
 * @returns {string}
 */
export function formatIndexDebug({ setting, decision, searches, notSent }) {
  const lines = [];
  lines.push(`career-ops index debug: nothing is sent. index = ${setting}; a scan would ${decision.use ? 'use it' : `not use it (${decision.why})`}.`);
  lines.push(`${searches.length} search${searches.length === 1 ? '' : 'es'}; later pages repeat the same body with the "cursor" the previous page returned.`);
  searches.forEach((search, i) => {
    const req = buildIndexRequest(search, i + 1);
    lines.push('');
    lines.push(`${req.method} ${req.url}`);
    for (const [name, value] of Object.entries(req.headers)) lines.push(`${name}: ${value}`);
    lines.push('');
    lines.push(req.body);
  });
  if (notSent.length > 0) lines.push('', `Title keywords not sent: ${notSent.map((k) => JSON.stringify(k)).join(', ')}`);
  return lines.join('\n');
}

// ── doctor ──────────────────────────────────────────────────────────

/**
 * One doctor line. Off (or ask with a stored no): says so and calls nothing.
 * Otherwise a GET of the status page with a short timeout.
 * @param {{ setting: 'on' | 'off' | 'ask', stored?: 'yes' | 'no' | null, fetchJson: (url: string, opts?: object) => Promise<any> }} input
 * @returns {Promise<{ pass: boolean, warn?: boolean, label: string, fix?: string }>}
 */
export async function checkIndexServer({ setting, stored = null, fetchJson }) {
  const active = setting === 'on' || (setting === 'ask' && stored === 'yes');
  if (!active) {
    const why = setting === 'ask' ? (stored === 'no' ? 'ask, answered no' : 'ask, not answered yet') : 'off';
    return { pass: true, label: `career-ops index: ${why} (server not checked)` };
  }
  try {
    const status = await fetchJson(INDEX_STATUS_URL, { redirect: 'error', timeoutMs: INDEX_STATUS_TIMEOUT_MS });
    if (!isObject(status)) throw Object.assign(new Error('malformed status'), { indexReason: 'malformed response' });
    const builtAt = isObject(status.catalog) ? indexInstant(status.catalog.built_at) : null;
    if (status.available === false) {
      return { pass: true, warn: true, label: 'career-ops index: on, but the server says its catalog is not available; scans use your portals only', fix: `Check ${INDEX_STATUS_URL} later` };
    }
    return { pass: true, label: `career-ops index: on, server OK${builtAt ? ` (catalog built ${builtAt})` : ''}` };
  } catch (err) {
    const e = /** @type {any} */ (err);
    const reason = e?.indexReason || (typeof e?.status === 'number' ? `HTTP ${e.status}` : (/abort|time/i.test(String(e?.message)) ? 'timed out' : 'network error'));
    return {
      pass: true,
      warn: true,
      label: `career-ops index: on, server not reachable (${reason}); scans use your portals only`,
      fix: `Turn it off with \`index: off\` in portals.yml, or try again later (${INDEX_ENDPOINT})`,
    };
  }
}
