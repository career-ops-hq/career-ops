// @ts-check
// The career-ops index around a scan: whether it runs (portals.yml `index`
// plus the user's one stored answer), which filters it sends, the local state
// it keeps, and the lines the scan and doctor print about it.
//
// The provider itself is providers/career-ops-index.mjs. Nothing here reads
// the CV or config/profile.yml: the searches come only from portals.yml keys
// the scan already applies locally.

import { existsSync, linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { homeCountryCodes, isCountryKeyword } from '../providers/_country.mjs';
import { normalizeWorkplaceType } from '../providers/_workplace-type.mjs';
import { isEmploymentType } from '../providers/_employment-type.mjs';
import {
  INDEX_ENDPOINT, INDEX_MAX_REQUESTS, INDEX_PAGE_SIZE, INDEX_PROVIDER_ID, INDEX_STATUS_URL, buildIndexRequest, indexInstant,
} from '../providers/career-ops-index.mjs';
import { withPipelineLock } from '../pipeline-lock.mjs';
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
export const INDEX_UNASKED_LINE = `${INDEX_PRODUCT_NAME}: not asked (no terminal), so this scan searched your other sources. To search it too, run \`${INDEX_CONSENT_YES_COMMAND}\`; \`${INDEX_CONSENT_NO_COMMAND}\` stops this line.`;

/** The same, for a scan with no other source to search. */
export const INDEX_UNASKED_ALONE_LINE = INDEX_UNASKED_LINE.replace('your other sources', 'only the companies you track');

/**
 * The line that follows an answer just given.
 * @param {'yes' | 'no'} answer
 */
export function indexAnswerLine(answer) {
  return answer === 'yes' ? INDEX_ON_LINE : INDEX_OFF_LINE;
}

/**
 * The line after a no that was saved although the old file could not be read.
 * @param {string} file - writeIndexState's result
 */
export function indexSetAsideLine(file) {
  return `Note: the old file with your ${INDEX_PRODUCT_NAME} answer and where its searches stood could not be read. It was kept as ${file}; delete it if you don't need it.`;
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
 * `use: true`. An answer that could not be stored counts for this scan:
 * `saveError` says why, and a later scan asks again. `setAside`: see
 * writeIndexState.
 * @param {{ setting: 'on' | 'off' | 'ask', dataRoot: string, interactive: boolean, dryRun?: boolean, ask?: () => Promise<'yes' | 'no'>, now?: () => Date }} input
 * @returns {Promise<{ use: boolean, asked: boolean, why: string, saveError?: string, setAside?: string }>}
 */
export async function settleIndexUse({ setting, dataRoot, interactive, dryRun = false, ask = askIndexConsent, now = () => new Date() }) {
  const stored = readIndexState(dataRoot).consent;
  const decision = decideIndexUse({ setting, stored, interactive });
  if (!decision.ask) return { use: decision.use, asked: false, why: decision.why };
  const answer = await ask();
  const settled = { use: answer === 'yes', asked: true, why: answer === 'yes' ? 'you said yes' : 'you said no' };
  try {
    const setAside = dryRun ? null : await writeIndexState(dataRoot, { consent: answer, consentAt: now().toISOString() });
    return { ...settled, ...(setAside ? { setAside } : {}) };
  } catch (err) {
    return { ...settled, saveError: err.message };
  }
}

// ── Local state ──────────────────────────────────────────────────────

/** @param {string} dataRoot */
export function indexStatePath(dataRoot) {
  return path.join(dataRoot, INDEX_STATE_FILE);
}

/**
 * The stored state, with unknown or broken values dropped. A file that cannot
 * be read counts as no answer, no places and no rotation, and is marked
 * `unreadable`.
 * @param {string} dataRoot
 * @returns {{ consent: 'yes' | 'no' | null, consentAt: string | null, lastBuiltAt: string | null, searches: IndexSearchProgress | null, unreadable?: true }}
 */
export function readIndexState(dataRoot) {
  try {
    return loadIndexState(dataRoot);
  } catch {
    return { ...parseIndexState({}), unreadable: true };
  }
}

/**
 * The same, but throws when the file is there and cannot be read: a save on
 * top of it would erase an answer nobody saw. A missing or empty file holds
 * nothing.
 * @param {string} dataRoot
 * @returns {ReturnType<typeof readIndexState>}
 */
function loadIndexState(dataRoot) {
  const file = indexStatePath(dataRoot);
  const refuse = (why, next) => new Error(`${file} ${why}, so it was left as it is. ${next}, then try again`);
  const repair = `Fix or delete it (deleting it forgets your ${INDEX_PRODUCT_NAME} answer and where its searches stand)`;
  let text;
  try {
    text = readFileSync(file, 'utf-8');
  } catch (err) {
    if (err.code === 'ENOENT') return parseIndexState({});
    throw refuse(`could not be read (${err.code ?? err.message})`, 'Check that it is a file you can open');
  }
  if (text.trim() === '') return parseIndexState({});
  let raw;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw refuse('is not valid JSON', repair);
  }
  if (!isObject(raw)) throw refuse('is not a JSON object', repair);
  return parseIndexState(raw);
}

/** @param {Record<string, any>} raw @returns {ReturnType<typeof readIndexState>} */
function parseIndexState(raw) {
  return {
    consent: raw.consent === 'yes' || raw.consent === 'no' ? raw.consent : null,
    consentAt: typeof raw.consent_at === 'string' ? raw.consent_at : null,
    lastBuiltAt: indexInstant(raw.last_catalog_built_at),
    searches: readSearchProgress(raw.searches),
    // Where the last scan stopped in the user's title keywords (#10440), and
    // how many scans have moved it: a full turn of the list brings the
    // position back to where it was, and the count tells the two apart.
    rotationStartAt: Number.isInteger(raw.rotation_start_at) && raw.rotation_start_at >= 0 ? raw.rotation_start_at : 0,
    rotationGeneration: Number.isInteger(raw.rotation_generation) && raw.rotation_generation > 0 ? raw.rotation_generation : 0,
  };
}

/**
 * Where each search stands, by indexSearchKey: `since`, the catalog time of
 * its last complete read; while it is cut short, the `cursor` to go on from
 * and the catalog it belongs to (`cursorBuiltAt`).
 * @typedef {Record<string, { since: string | null, cursor?: string, cursorBuiltAt?: string }>} IndexSearchProgress
 */

// One entry per search identity the user's keywords make. With the rotation a
// keyword keeps its entry while it waits its turn, so the file holds every
// active keyword, not only the ones the last scan sent.
const MAX_STORED_SEARCHES = 1000;

/** @param {unknown} raw @returns {IndexSearchProgress | null} */
function readSearchProgress(raw) {
  if (!isObject(raw)) return null;
  /** @type {IndexSearchProgress} */
  const out = {};
  for (const [key, value] of Object.entries(raw).slice(0, MAX_STORED_SEARCHES)) {
    if (!isObject(value) || key.length > 2_000) continue;
    const since = indexInstant(value.since);
    const cursorBuiltAt = indexInstant(value.cursor_built_at);
    const cursor = typeof value.cursor === 'string' && value.cursor.length > 0 && value.cursor.length <= 4_000 && cursorBuiltAt ? value.cursor : null;
    out[key] = { since, ...(cursor ? { cursor, cursorBuiltAt } : {}) };
  }
  return out;
}

/**
 * One search's identity across scans: its arguments, without the bound, the
 * page size or the cursor.
 * @param {Record<string, unknown>} search
 */
export function indexSearchKey(search) {
  const keep = Object.keys(search).filter((k) => !['first_seen_since', 'limit', 'cursor'].includes(k)).sort();
  return JSON.stringify(keep.map((k) => [k, search[k]]));
}

/**
 * The searches of this scan, each from where it stands: its own bound, and
 * the cursor of a read cut short. A search
 * the state does not know starts a first window back, unless the state has
 * no per-search record at all (written before them): then the plan's bound.
 * @param {Record<string, unknown>[]} searches - buildIndexSearches().searches
 * @param {IndexSearchProgress | null} progress
 * @param {number} [now]
 * @returns {{ searches: Record<string, unknown>[], resume: ({ cursor: string, builtAt: string } | null)[] }}
 */
export function planIndexResume(searches, progress, now = Date.now()) {
  const floor = resolveFirstSeenSince(null, now);
  const resume = [];
  const planned = searches.map((search) => {
    if (!progress) { resume.push(null); return search; }
    const entry = progress[indexSearchKey(search)];
    // An old bound stands however old (weeks without a scan lose nothing);
    // a bound in the future, or none, starts a first window back.
    const since = entry?.since && Date.parse(entry.since) <= now ? entry.since : floor;
    resume.push(entry?.cursor && since === entry.since ? { cursor: entry.cursor, builtAt: entry.cursorBuiltAt } : null);
    return { ...search, first_seen_since: since };
  });
  return { searches: planned, resume };
}

/**
 * The state after a read: a search read to its end moves to the catalog's
 * time; one cut short keeps its bound and the cursor to go on from. Searches
 * the scan did not plan are dropped; with no catalog time, nothing moves.
 * @param {Record<string, unknown>[]} planned - planIndexResume().searches
 * @param {{ done: boolean, cursor: string | null }[]} outcome - per search, in order
 * @param {string | null} builtAt
 * @param {IndexSearchProgress | null} previous
 * @returns {IndexSearchProgress}
 */
export function nextIndexProgress(planned, outcome, builtAt, previous) {
  /** @type {IndexSearchProgress} */
  const out = {};
  planned.forEach((search, i) => {
    const key = indexSearchKey(search);
    const since = typeof search.first_seen_since === 'string' ? search.first_seen_since : null;
    const result = outcome[i];
    if (!builtAt || !result) {
      out[key] = previous?.[key] ?? { since };
      return;
    }
    out[key] = result.done
      ? { since: builtAt }
      : { since, ...(result.cursor ? { cursor: result.cursor, cursorBuiltAt: builtAt } : {}) };
  });
  return out;
}

/** @typedef {{ consent?: 'yes' | 'no', consentAt?: string, lastBuiltAt?: string, searches?: IndexSearchProgress }} IndexStatePatch */

/**
 * Merge fields into the state file, written whole and renamed into place. The
 * read and the rename are under one lock: a scan saving its place must not put
 * back the yes it read over a no saved meanwhile. A patch that depends on what
 * the file holds is a function of the stored state; null writes nothing.
 * Rejects, and leaves the file alone, when it is there but cannot be read.
 * Only a no still goes through, or a yes in that file would count again once
 * it can be read. The file first gets a second name, which is the result, so
 * the state file is never missing and nothing is lost. Where that is not
 * possible (a folder, a disk without hard links) the no is refused too.
 * @param {string} dataRoot
 * @param {IndexStatePatch | ((stored: ReturnType<typeof readIndexState>) => IndexStatePatch | null)} patch
 * @returns {Promise<string | null>} where an unreadable file was kept, or null
 */
export function writeIndexState(dataRoot, patch) {
  const file = indexStatePath(dataRoot);
  return withPipelineLock(file, () => {
    let current;
    let setAside = null;
    try {
      current = loadIndexState(dataRoot);
    } catch (err) {
      if (typeof patch === 'function' || patch.consent !== 'no') throw err;
      setAside = `${file}.bak-${Date.now()}`;
      try { linkSync(file, setAside); } catch { throw err; }
      current = parseIndexState({});
    }
    const changes = typeof patch === 'function' ? patch(current) : patch;
    try {
      if (changes) replaceIndexState(dataRoot, { ...current, ...changes });
    } catch (err) {
      if (setAside) try { rmSync(setAside, { force: true }); } catch { /* the error above says more */ }
      throw err;
    }
    return setAside;
  });
}

/**
 * The state file, written whole. Only under writeIndexState's lock.
 * @param {string} dataRoot
 * @param {ReturnType<typeof readIndexState>} next
 */
function replaceIndexState(dataRoot, next) {
  const out = {};
  if (next.consent) out.consent = next.consent;
  if (next.consentAt) out.consent_at = next.consentAt;
  if (next.lastBuiltAt) out.last_catalog_built_at = next.lastBuiltAt;
  // The two go together: a position counts only with the generation that
  // saved it, and position 0 (a full turn of the list) is a real one.
  if (next.rotationGeneration > 0) {
    out.rotation_start_at = Number.isInteger(next.rotationStartAt) && next.rotationStartAt >= 0 ? next.rotationStartAt : 0;
    out.rotation_generation = next.rotationGeneration;
  }
  if (next.searches) {
    out.searches = {};
    for (const [key, v] of Object.entries(next.searches).slice(0, MAX_STORED_SEARCHES)) {
      out.searches[key] = { ...(v.since ? { since: v.since } : {}), ...(v.cursor ? { cursor: v.cursor, cursor_built_at: v.cursorBuiltAt } : {}) };
    }
  }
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
// The server wants two or more characters before a `*`, counted from the last
// space or punctuation (`+` and `#` count as characters): `FP&A*` is refused.
const LAST_SEGMENT = /[\p{L}\p{N}+#]*$/u;

function canBePrefix(word) {
  return [...word].length > 3 && ENDS_IN_LETTER_OR_DIGIT.test(word) && [...word.match(LAST_SEGMENT)[0]].length >= 2;
}

/**
 * A title_filter positive keyword as a query of whole words, or null when it
 * cannot be one. A plain keyword is a substring in the scan, so its longer
 * words become prefixes (`engineer*`); `word:` stays whole; `stem:` becomes
 * prefixes too. Short words (3 letters or fewer) stay whole, as the scan
 * matches them on word boundaries, and so do words like `FP&A` whose last
 * part after punctuation is a single character.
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
  const parts = words.map((w) => (!whole && canBePrefix(w) ? `${w}*` : w));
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
 * The title keywords in the user's order: `usable`, one per distinct search,
 * and `invalid`, those that cannot be one.
 * @param {any} config - parsed portals.yml
 * @returns {{ usable: { kw: string, q: string }[], invalid: string[] }}
 */
function indexTitleKeywords(config) {
  const invalid = [];
  /** @type {{ kw: string, q: string }[]} */
  const usable = [];
  const seen = new Set();
  const positives = isObject(config) && isObject(config.title_filter) ? stringList(config.title_filter.positive) : [];
  for (const kw of positives) {
    const q = keywordToQuery(kw);
    if (!q) { invalid.push(kw); continue; }
    const key = q.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    usable.push({ kw, q });
  }
  return { usable, invalid };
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
 * @returns {{ searches: Record<string, unknown>[], notSent: string[], nextStartAt: number }}
 */
export function buildIndexSearches(config, { firstSeenSince, startAt = 0 }) {
  const cfg = isObject(config) ? config : {};
  const base = indexSearchBase(cfg, firstSeenSince);

  const { usable, invalid } = indexTitleKeywords(cfg);
  const window = indexSearchWindow(usable, startAt);
  const queries = window.taken.map((c) => c.q);
  const notSent = [...invalid, ...window.rest.map((c) => c.kw)];
  // No usable keyword: one search over the filters alone. The scan's title
  // filter still judges every card it brings back.
  const searches = queries.length > 0 ? queries.map((query) => ({ query, ...base })) : [{ ...base }];
  return { searches, notSent, nextStartAt: window.nextStartAt, startAt: window.startAt, total: usable.length };
}

/**
 * The filters every Map search carries, from portals.yml. Pure.
 * @param {Record<string, any>} cfg
 * @param {string} firstSeenSince
 * @returns {Record<string, unknown>}
 */
function indexSearchBase(cfg, firstSeenSince) {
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

  return base;
}

/**
 * The title keywords one scan sends: a window of the user's list that starts
 * where the last scan stopped and wraps at the end, so a list longer than the
 * Map's searches per scan is searched in full over consecutive scans instead
 * of its tail never being searched at all (career-ops #10440). Inside a window
 * the user's own order is kept, since that order is their priority. (Ranking
 * by how specific a keyword looks dropped "AI" and "ML" first for someone
 * whose search is about AI.) Pure.
 * @param {{ kw: string, q: string }[]} usable - distinct keywords that can be a search
 * @param {number} [startAt] - index in usable the window starts at
 * @returns {{ taken: { kw: string, q: string }[], rest: { kw: string, q: string }[], nextStartAt: number, startAt: number }}
 */
export function indexSearchWindow(usable, startAt = 0) {
  const total = usable.length;
  if (total === 0) return { taken: [], rest: [], nextStartAt: 0, startAt: 0 };
  // A list that fits is sent whole from the top, and keeps no position: one
  // saved for a longer list would otherwise hold for good once the list
  // shrinks below the cap.
  const fits = total <= INDEX_MAX_SEARCHES;
  const start = fits || !Number.isInteger(startAt) || startAt <= 0 ? 0 : startAt % total;
  const count = Math.min(INDEX_MAX_SEARCHES, total);
  const taken = [];
  const sent = new Set();
  for (let i = 0; i < count; i += 1) {
    const at = (start + i) % total;
    sent.add(at);
    taken.push(usable[at]);
  }
  const rest = usable.filter((_, i) => !sent.has(i));
  return { taken, rest, nextStartAt: fits ? 0 : (start + count) % total, startAt: start };
}

// ── Lines the user reads ────────────────────────────────────────────

/** The `source` scan.mjs gives every offer the career-ops Map brought. */
export const INDEX_OFFER_SOURCE = `${INDEX_PROVIDER_ID}-api`;

/** Companies named in the held-back line; the rest are counted. */
const INDEX_HELD_SHOWN = 10;

/** Offers per employer the Map may add to one scan, unless portals.yml says otherwise. */
export const INDEX_PER_COMPANY_DEFAULT = 5;

/**
 * `index_per_company` in portals.yml: a positive whole number, else the default.
 * @param {any} config
 * @returns {{ limit: number, warning: string | null }}
 */
export function resolveIndexPerCompany(config) {
  const raw = isObject(config) ? config.index_per_company : undefined;
  if (raw === undefined || raw === null) return { limit: INDEX_PER_COMPANY_DEFAULT, warning: null };
  if (Number.isInteger(raw) && raw > 0) return { limit: raw, warning: null };
  return {
    limit: INDEX_PER_COMPANY_DEFAULT,
    warning: `index_per_company in portals.yml is ${JSON.stringify(raw)}; expected a whole number above 0. Using ${INDEX_PER_COMPANY_DEFAULT}.`,
  };
}

const roleTitleKey = (title) => (typeof title === 'string' ? title : '').toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Locations of two copies of one role, joined without repeats.
 * @param {string | undefined} a
 * @param {string | undefined} b
 * @returns {string}
 */
export function joinIndexLocations(a, b) {
  const parts = [];
  const seen = new Set();
  for (const raw of [a, b]) {
    for (const part of (typeof raw === 'string' ? raw : '').split(/\s*;\s*/)) {
      const key = part.toLowerCase();
      if (!part || seen.has(key)) continue;
      seen.add(key);
      parts.push(part);
    }
  }
  return parts.join('; ');
}

/**
 * What one scan keeps of the Map's new offers, in the order they arrive (the
 * provider reads the user's title keywords in their order, first pages
 * first, so earlier means a better match). Copies of one role at one
 * employer (the same title, posted once per country) count as one offer;
 * past `limit` offers per employer the rest are held back and counted, so
 * the summary can say so. An offer without an employer is never capped.
 * @param {number} limit
 * @param {(name: unknown) => string} canonicalize
 */
export function createIndexCompanyCap(limit, canonicalize) {
  /** @type {Map<string, any>} */
  const kept = new Map();
  /** @type {Map<string, number>} */
  const perCompany = new Map();
  /** @type {Map<string, { company: string, offers: number }>} */
  const held = new Map();
  /** @type {Map<string, any>} held offers by company+role, so their copies join them */
  const heldRoles = new Map();
  /** @type {Map<any, any[]>} kept offer -> the copies joined to it (another URL), in arrival order */
  const copies = new Map();
  const remember = (into, job) => {
    if (!job?.url || job.url === into?.url) return;
    const list = copies.get(into) ?? [];
    list.push(job);
    copies.set(into, list);
  };
  return {
    /**
     * A copy of a role already kept this scan: its locations join that offer.
     * Call it before the company+role dedup, which would drop the copy unread.
     * @param {{ company?: string, title?: string, location?: string }} job
     * @returns {boolean} true when the job was a copy
     */
    joinCopy(job) {
      const name = typeof job?.company === 'string' ? job.company.trim() : '';
      const companyKey = name ? canonicalize(name) : '';
      if (!companyKey) return false;
      const roleKey = `${companyKey}::${roleTitleKey(job.title)}`;
      // A copy of a held offer joins it too: held offers are never marked
      // seen, so without this each copy (or the same posting from a second
      // search) would be held, and counted, once more.
      const into = kept.get(roleKey) ?? heldRoles.get(roleKey);
      if (!into) return false;
      into.location = joinIndexLocations(into.location, job.location);
      if (kept.get(roleKey) === into) remember(into, job);
      return true;
    },
    /**
     * A copy's locations are added to the kept offer here.
     * @param {{ company?: string, title?: string, location?: string }} job
     * @returns {{ kind: 'new', roleKey: string | null, companyKey: string | null } | { kind: 'copy', into: any } | { kind: 'held' }}
     */
    check(job) {
      const name = typeof job?.company === 'string' ? job.company.trim() : '';
      const companyKey = name ? canonicalize(name) : '';
      if (!companyKey) return { kind: 'new', roleKey: null, companyKey: null };
      const roleKey = `${companyKey}::${roleTitleKey(job.title)}`;
      if (kept.has(roleKey)) {
        const into = kept.get(roleKey);
        into.location = joinIndexLocations(into.location, job.location);
        remember(into, job);
        return { kind: 'copy', into };
      }
      if ((perCompany.get(companyKey) ?? 0) >= limit) {
        const row = held.get(companyKey) ?? { company: name, offers: 0, jobs: [] };
        row.offers++;
        row.jobs.push(job);
        held.set(companyKey, row);
        heldRoles.set(roleKey, job);
        return { kind: 'held' };
      }
      return { kind: 'new', roleKey, companyKey };
    },
    /**
     * Records the offer a 'new' verdict let in, so its copies join it.
     * @param {{ roleKey: string | null, companyKey: string | null }} verdict
     * @param {any} offer
     */
    keep(verdict, offer) {
      if (!verdict.roleKey || !verdict.companyKey) return;
      kept.set(verdict.roleKey, offer);
      perCompany.set(verdict.companyKey, (perCompany.get(verdict.companyKey) ?? 0) + 1);
    },
    /**
     * The copies joined to a kept offer (other URLs for the same role), so a
     * kept offer that --verify finds dead can hand over to a live copy.
     * @param {any} offer
     * @returns {any[]}
     */
    copiesOf(offer) {
      return copies.get(offer) ?? [];
    },
    /** @returns {{ company: string, offers: number }[]} most held first */
    held() {
      return [...held.values()]
        .sort((a, b) => b.offers - a.offers || a.company.localeCompare(b.company))
        .map(({ company, offers }) => ({ company, offers }));
    },
    /** @returns {any[]} the held offers themselves, in arrival order per company */
    heldJobs() {
      return [...held.values()].flatMap((row) => row.jobs);
    },
  };
}

/**
 * The summary line for the offers createIndexCompanyCap held back.
 * @param {{ company: string, offers: number }[]} list
 * @param {number} limit
 * @param {{ saved?: boolean, failed?: boolean }} [options] - `saved` false for a dry run, `failed` when the held file could not be written.
 * @returns {string[]}
 */
export function formatIndexHeld(list, limit, { saved = true, failed = false } = {}) {
  if (!Array.isArray(list) || list.length === 0) return [];
  const total = list.reduce((n, r) => n + r.offers, 0);
  const shown = list.slice(0, INDEX_HELD_SHOWN).map((r) => `${r.company} (${r.offers})`);
  const rest = list.length - shown.length;
  const kept = `career-ops Map: kept ${limit} new offer${limit === 1 ? '' : 's'} per company; ${total} more`;
  const companies = `${shown.join(', ')}${rest > 0 ? `, and ${rest} more compan${rest === 1 ? 'y' : 'ies'}` : ''}`;
  if (failed) return [`${kept} NOT saved, ${INDEX_HELD_FILE} could not be written: ${companies}. The next scan asks the Map for them again.`];
  return [
    `${kept} ${saved ? 'saved' : 'would be saved'} in ${INDEX_HELD_FILE}: ${companies}.`,
    '  To add them to your pipeline: node scan.mjs --index-held-add all (or a company name); to list them: node scan.mjs --index-held.',
    '  For more per company from the next scan on, set index_per_company in portals.yml.',
  ];
}

const REMOTE_PART = new Set([...GENERIC_PLACE, 'fully remote', 'remote-first', 'remote first', 'home office', 'homeoffice', 'wfh', 'remote worker']);
// "N/A" in a place ("Remote Worker - N/A" on Paylocity) is a blank, not a
// place: it is dropped before the split, which would cut it at the slash.
const EMPTY_PLACE = /(?<![\p{L}\p{N}])n\/a(?![\p{L}\p{N}])/giu;

/**
 * A Map offer whose place is only remote words ("Remote", "Remote, Remote",
 * "Anywhere", "Remote Worker - N/A") and that names no country.
 * @param {{ location?: string, country?: string }} job
 */
export function isRemoteWithoutCountry(job) {
  if (typeof job?.country === 'string' && job.country) return false;
  const parts = (typeof job?.location === 'string' ? job.location : '')
    .replace(EMPTY_PLACE, '')
    .split(/\s*[;,·|/]\s*|\s+-\s+/).map((p) => p.trim().toLowerCase()).filter(Boolean);
  return parts.length > 0 && parts.every((p) => REMOTE_PART.has(p));
}

/** What the provider read an inferred place from, as the note names it. @type {Record<string, string>} */
const PLACE_HINT_SOURCE = { url: "posting's URL", hq: "employer's headquarters", site: 'career site' };

/**
 * The note a kept Map offer carries to its pipeline line and its summary
 * line: "remote, no country stated" when the user names a place and the
 * offer does not; for a card with no place, the regions a remote role is open
 * to ("place not confirmed" when the user names places and no region is one of
 * them) or "place inferred: <place>" when the provider inferred one (both
 * mark the offer, the location filter never drops on them); and "first seen by the Map <day>" when the card
 * had no posting date (never written as a posting date). '' when none applies.
 * @param {{ location?: string, country?: string, postedAt?: number, firstSeenAt?: number, placeHint?: string, placeHintFrom?: string, remoteRegions?: string[], regionNamesPlace?: boolean }} job
 * @param {{ placeFilter: boolean }} opts - placeFilter: locationFilterNamesPlaces()
 */
export function indexOfferNote(job, { placeFilter }) {
  const notes = [];
  if (placeFilter && isRemoteWithoutCountry(job)) notes.push('remote, no country stated');
  const stated = String(job?.location ?? '').trim() !== '';
  if (!stated && Array.isArray(job?.remoteRegions) && job.remoteRegions.length > 0) {
    notes.push(`${placeFilter && !job.regionNamesPlace ? 'place not confirmed: ' : ''}remote, open to ${job.remoteRegions.join(', ')}`);
  } else if (!stated && job?.placeHint) {
    notes.push(`place inferred: ${job.placeHint}, from the ${PLACE_HINT_SOURCE[job.placeHintFrom ?? ''] ?? 'career site'}`);
  }
  const hasPosted = typeof job?.postedAt === 'number' && Number.isFinite(job.postedAt);
  if (!hasPosted && typeof job?.firstSeenAt === 'number' && Number.isFinite(job.firstSeenAt) && job.firstSeenAt > 0) {
    notes.push(`first seen by the Map ${new Date(job.firstSeenAt).toISOString().slice(0, 10)}`);
  }
  return notes.join('; ');
}

/** The Map's offers a scan held back past index_per_company: one JSON object per line. */
export const INDEX_HELD_FILE = 'data/career-ops-map-held.jsonl';

/**
 * Held offers as stored: employer, title, posting URL, place and the day held.
 * A line that does not parse, or has no http(s) URL, is skipped.
 * @param {string} text
 * @returns {{ company: string, title: string, url: string, location: string, held_on: string }[]}
 */
export function parseIndexHeld(text) {
  const rows = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (!isObject(row) || typeof row.url !== 'string' || !/^https?:\/\//i.test(row.url)) continue;
    rows.push({
      company: typeof row.company === 'string' ? row.company : '',
      title: typeof row.title === 'string' ? row.title : '',
      url: row.url,
      location: typeof row.location === 'string' ? row.location : '',
      held_on: typeof row.held_on === 'string' ? row.held_on : '',
    });
  }
  return rows;
}

/** @param {{ company: string, title: string, url: string, location: string, held_on: string }[]} rows */
export function serializeIndexHeld(rows) {
  return rows.map((r) => JSON.stringify({ company: r.company, title: r.title, url: r.url, location: r.location, held_on: r.held_on })).join('\n') + (rows.length ? '\n' : '');
}

/**
 * Stored rows plus this scan's held offers, one row per URL (the newest wins).
 * @param {ReturnType<typeof parseIndexHeld>} stored
 * @param {{ company?: string, title?: string, url?: string, location?: string }[]} jobs
 * @param {string} date YYYY-MM-DD
 */
export function mergeIndexHeld(stored, jobs, date) {
  const byUrl = new Map(stored.map((r) => [r.url, r]));
  for (const row of parseIndexHeld(jobs.map((j) => JSON.stringify({ ...j, held_on: date })).join('\n'))) {
    byUrl.delete(row.url);
    byUrl.set(row.url, row);
  }
  return [...byUrl.values()];
}

/**
 * Splits stored rows into what `--index-held-add <which>` takes and what stays.
 * `which` is `all` or an employer name (aliases from portals.yml count).
 * @param {ReturnType<typeof parseIndexHeld>} rows
 * @param {string} which
 * @param {(name: unknown) => string} canonicalize
 */
export function takeIndexHeld(rows, which, canonicalize) {
  const wanted = String(which ?? '').trim();
  if (wanted.toLowerCase() === 'all') return { take: rows, keep: [] };
  const key = canonicalize(wanted);
  const take = [];
  const keep = [];
  for (const row of rows) (key && canonicalize(row.company) === key ? take : keep).push(row);
  return { take, keep };
}

/**
 * `--index-held`: held offers by employer, most first.
 * @param {ReturnType<typeof parseIndexHeld>} rows
 * @returns {string[]}
 */
export function formatIndexHeldList(rows) {
  if (rows.length === 0) return [`No held offers in ${INDEX_HELD_FILE}.`];
  const byCompany = new Map();
  for (const row of rows) {
    const list = byCompany.get(row.company) ?? [];
    list.push(row);
    byCompany.set(row.company, list);
  }
  const lines = [`${rows.length} held offer${rows.length === 1 ? '' : 's'} from the career-ops Map in ${INDEX_HELD_FILE}:`];
  for (const [company, list] of [...byCompany].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))) {
    lines.push('', `${company || '(no employer)'} (${list.length})`);
    for (const r of list) lines.push(`  ${r.title}${r.location ? ` | ${r.location}` : ''} | ${r.url}${r.held_on ? ` | held ${r.held_on}` : ''}`);
  }
  lines.push('', 'Add to your pipeline: node scan.mjs --index-held-add all (or a company name).');
  return lines;
}

/** @param {string} dataRoot */
export function loadIndexHeld(dataRoot) {
  const file = path.join(dataRoot, INDEX_HELD_FILE);
  return existsSync(file) ? parseIndexHeld(readFileSync(file, 'utf-8')) : [];
}

/**
 * Written whole and renamed into place; no rows left, no file.
 * @param {string} dataRoot
 * @param {ReturnType<typeof parseIndexHeld>} rows
 */
export function saveIndexHeld(dataRoot, rows) {
  const file = path.join(dataRoot, INDEX_HELD_FILE);
  if (rows.length === 0) {
    if (existsSync(file)) rmSync(file, { force: true });
    return;
  }
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, serializeIndexHeld(rows));
  renameSyncWithRetry(tmp, file);
}

/**
 * A place some Map cards carry raw, pipe-joined ("Bern|Bern|BE|Schweiz|CHE"),
 * made readable for the pipeline and the summary: parts without repeats,
 * joined with commas. Runs after the location filter, which reads the raw form.
 * @param {string | undefined} location
 */
export function tidyIndexLocation(location) {
  if (typeof location !== 'string' || !location.includes('|')) return location;
  return location.split(';').map((place) => {
    const seen = new Set();
    const parts = [];
    for (const part of place.split('|').map((p) => p.trim())) {
      if (!part || seen.has(part.toLowerCase())) continue;
      seen.add(part.toLowerCase());
      parts.push(part);
    }
    return parts.join(', ');
  }).filter(Boolean).join('; ');
}

/**
 * A Retry-After in words: " Try again in about 10 minutes.", rounded up, in
 * hours past 60 minutes. Without a number above 0, "in a few minutes".
 * @param {unknown} retryAfter - the header as it came, in seconds
 */
function indexTryAgain(retryAfter) {
  const seconds = /^\d+(\.\d+)?$/.test(String(retryAfter ?? '').trim()) ? Number(retryAfter) : 0;
  if (!(seconds > 0)) return 'Try again in a few minutes.';
  const [n, unit] = seconds > 3600 ? [Math.ceil(seconds / 3600), 'hour'] : [Math.ceil(seconds / 60), 'minute'];
  return `Try again in about ${n} ${unit}${n === 1 ? '' : 's'}.`;
}

/**
 * The summary line when the Map gave nothing. It says "not reachable" only
 * when no reply came back. The exact wait and "rate limited" stay in the
 * --json receipt (`index.reason`).
 * @param {string} reason
 * @param {'paused' | 'busy' | 'answered' | 'unreached'} [kind]
 * @param {{ retryAfter?: unknown, onlySource?: boolean }} [opts] - retryAfter:
 *   the Map's own, for 'busy'; onlySource: the scan had no other source
 */
export function indexUnavailableLine(reason, kind = 'unreached', { retryAfter, onlySource = false } = {}) {
  const why = kind === 'paused' ? 'paused for now'
    : kind === 'busy' ? 'busy right now'
      : kind === 'answered' ? `not available right now (${reason})`
        : `not reachable (${reason})`;
  return `⚠️  career-ops Map: ${why}${onlySource ? '. It is your only source, so this scan found nothing new.' : '; this scan used your other sources.'}${kind === 'busy' ? ` ${indexTryAgain(retryAfter)}` : ''}`;
}

/**
 * The summary line when the read stopped before its end. A 429 or a busy
 * answer is the Map asking for less, not a failure of the scan.
 * @param {string} reason
 * @param {number} found - offers read before it stopped
 * @param {{ busy?: boolean, retryAfter?: unknown, continues?: boolean, onlySource?: boolean, foundNew?: boolean }} [opts]
 *   continues: indexReadContinues(); foundNew: the scan added offers (with the
 *   Map as only source and nothing read, ones --verify had set aside before)
 */
export function indexPartialLine(reason, found, { busy = false, retryAfter, continues = false, onlySource = false, foundNew = false } = {}) {
  if (!busy) return `⚠️  career-ops Map: stopped early (${reason}); kept the ${found} offer(s) it had read.`;
  if (found === 0 && !(onlySource && foundNew)) return indexUnavailableLine(reason, 'busy', { retryAfter, onlySource });
  return `⚠️  career-ops Map: busy right now; kept the ${found} offer${found === 1 ? '' : 's'} it had read.${continues ? ' The next scan will look for the rest.' : ''}`;
}

/**
 * Whether the next scan goes on from where this read stopped: asked of the
 * state as stored, with the plan the next scan will make of it. False when a
 * cursor was not stored, or when a search came with one and lost it. Pure.
 * @param {Record<string, unknown>[]} planned - planIndexResume().searches of this scan
 * @param {({ cursor: string } | null)[]} resumed - planIndexResume().resume of this scan
 * @param {{ done: boolean, cursor: string | null }[]} outcome - per search, in order
 * @param {string} builtAt
 * @param {IndexSearchProgress | null} stored - readIndexState().searches after the scan saved
 * @param {number} [now]
 */
export function indexReadContinues(planned, resumed, outcome, builtAt, stored, now = Date.now()) {
  if (!stored) return false;
  const next = planIndexResume(planned, stored, now);
  return planned.every((search, i) => {
    const result = outcome[i];
    if (!result) return false;
    const since = next.searches[i].first_seen_since;
    if (result.done) return since === builtAt;
    return since === search.first_seen_since
      && (result.cursor ? next.resume[i]?.cursor === result.cursor : !resumed[i]);
  });
}

/**
 * What one scan sent to the Map, for the privacy receipt: how many title
 * searches went out and which of the user's filters rode along with them
 * (every search carries the same ones). Null when nothing went out.
 * Pure.
 * @param {number} sentSearches
 * @param {Record<string, unknown> | undefined} search - one of the scan's searches
 * @returns {null | { searches: number, filters: string[] }}
 */
export function indexSentReceipt(sentSearches, search) {
  const n = Number(sentSearches);
  if (!Number.isInteger(n) || n <= 0) return null;
  const filters = [];
  if (search?.workplace) filters.push('workplace');
  if (search?.employment_type) filters.push('job type');
  if (search?.candidate_country) filters.push('country');
  return { searches: n, filters };
}

/**
 * The receipt as the one line the summary prints.
 * @param {{ searches: number, filters: string[] }} receipt
 * @returns {string}
 */
export function indexSentLine({ searches, filters }) {
  const list = filters.length > 1 ? `${filters.slice(0, -1).join(', ')} and ${filters.at(-1)}` : filters[0];
  const plus = list ? `, plus your ${list} filter${filters.length > 1 ? 's' : ''}` : '';
  return `Sent to the Map: ${searches} search${searches === 1 ? '' : 'es'} by job title, each with the date to search from${plus}. Your CV is never sent to the Map.`;
}

/** Title keywords named in the not-searched line; the rest are counted. */
const INDEX_UNSEARCHED_SHOWN = 3;

/**
 * The rotation to save after a scan read, or nothing when another scan moved
 * it while this one ran. A position alone cannot tell: a full turn of the
 * list brings it back to where it was, so a count of the moves goes with it.
 * Pure.
 * @param {{ saved: { rotationStartAt?: number, rotationGeneration?: number }, current: { rotationStartAt?: number, rotationGeneration?: number }, nextStart: number }} opts
 *   saved: the state this scan read at startup; current: the state the lock holds now
 * @returns {{ rotationStartAt?: number, rotationGeneration?: number }}
 */
export function indexRotationPatch({ saved, current, nextStart, total }) {
  const generation = saved?.rotationGeneration ?? 0;
  if ((current?.rotationGeneration ?? 0) !== generation) return {};
  // A list that fits is sent whole every scan: it keeps no position at all.
  if (Number.isInteger(total) && total <= INDEX_MAX_SEARCHES) return {};
  // Position 0 is a real position, the one a full turn of the list reaches:
  // it is saved like any other, and the generation says it is newer than the
  // absent default.
  if (!Number.isInteger(nextStart) || nextStart < 0) return {};
  return { rotationStartAt: nextStart, rotationGeneration: generation + 1 };
}

/**
 * The progress to save after a scan read: the searches this plan sent move,
 * and a search the plan left out keeps where it stands, so a keyword deferred
 * by the rotation goes on from its own bound and cursor instead of falling
 * back to a fresh window and skipping what it had not read (#10440).
 * @param {Record<string, unknown>[]} plan - the searches this scan sent
 * @param {{ done?: boolean, cursor?: string | null }[] | null} results
 * @param {string | null} builtAt
 * @param {IndexSearchProgress | null} stored
 * @returns {IndexSearchProgress}
 */
export function mergeIndexProgress(plan, results, builtAt, stored, { active = null } = {}) {
  const next = nextIndexProgress(plan, results, builtAt, stored);
  const planned = new Set(plan.map((search) => indexSearchKey(search)));
  const kept = {};
  for (const [key, entry] of Object.entries(stored ?? {})) {
    // A keyword the user removed from portals.yml gives up its place; one the
    // rotation is only waiting on keeps it.
    if (planned.has(key) || (active && !active.has(key))) continue;
    kept[key] = entry;
  }
  return { ...kept, ...next };
}

/**
 * Every search identity the user's current keywords make, whether or not this
 * scan sends it: what a saved progress entry may belong to. Pure.
 * @param {any} config - parsed portals.yml
 * @param {{ firstSeenSince: string }} opts
 * @returns {Set<string>}
 */
export function indexActiveSearchKeys(config, { firstSeenSince }) {
  const cfg = isObject(config) ? config : {};
  const base = indexSearchBase(cfg, firstSeenSince);
  const { usable } = indexTitleKeywords(cfg);
  const searches = usable.length > 0 ? usable.map((c) => ({ query: c.q, ...base })) : [{ ...base }];
  return new Set(searches.map((search) => indexSearchKey(search)));
}

/**
 * Where the next scan starts after a read: past the keywords this read
 * answered, so a read that stopped early does not skip the ones it never
 * asked about. Pure.
 * @param {{ searches: Record<string, unknown>[], nextStartAt: number, startAt?: number, total?: number }} plan
 * @param {number} answered - leading searches of the plan that got a first page
 * @returns {number}
 */
export function indexNextStartAt(plan, answered) {
  const window = plan.searches.length;
  const total = plan.total ?? window;
  // A list that fits is sent whole from the top every scan: no position.
  if (total <= INDEX_MAX_SEARCHES) return plan.nextStartAt;
  if (total === 0 || !Number.isInteger(answered) || answered < 0 || answered >= window) return plan.nextStartAt;
  return ((plan.startAt ?? 0) + answered) % total;
}

/**
 * What the summary says about a search left with more to read: with the
 * rotation the next scan may send other keywords first, and a later one comes
 * back to it. Pure.
 * @param {{ continues: boolean, resumesNext: boolean }} opts
 * @returns {string} '' when this scan saved no place to go on from
 */
export function indexContinuesPhrase({ continues, resumesNext }) {
  if (!continues) return '';
  return resumesNext ? '; the next scan goes on from where it stopped' : '; a later scan goes on from where it stopped';
}

/**
 * The line for the title keywords past the Map's searches per scan. Both
 * counts are of distinct keywords that can be a search, so they add up: a
 * repeated one, or one that cannot be a search, is in neither. Pure.
 * @param {any} config - parsed portals.yml
 * @param {{ othersUseAll: boolean, startAt?: number }} opts - every other source of the scan filters by this whole list; startAt: the index this scan's window began at
 * @returns {string | null} null when every one was searched
 */
export function indexUnsearchedLine(config, { othersUseAll, startAt = 0, saves = true, answered = null, nextStartAt = null }) {
  const { usable } = indexTitleKeywords(config);
  const window = indexSearchWindow(usable, startAt);
  const count = window.taken.length;
  // A read that stopped early never asked about the rest of its own window:
  // those come before the keywords the rotation left out, and the next scan
  // starts at the first one it did not answer.
  const answeredCount = Number.isInteger(answered) && answered >= 0 && answered < count ? answered : count;
  const unanswered = Array.from({ length: count - answeredCount }, (_, i) => usable[(window.startAt + answeredCount + i) % usable.length]);
  const left = [...unanswered, ...window.rest].map((c) => `"${c.kw}"`);
  if (left.length === 0) return null;
  // The caller knows what was actually saved; without it, the window's own turn.
  const nextAt = Number.isInteger(nextStartAt) ? nextStartAt : !saves ? window.startAt
    : indexNextStartAt({ searches: window.taken, nextStartAt: window.nextStartAt, startAt: window.startAt, total: usable.length }, answeredCount);
  const hidden = left.length - INDEX_UNSEARCHED_SHOWN;
  const names = `${left.slice(0, INDEX_UNSEARCHED_SHOWN).join(', ')}${hidden > 0 ? ` and ${hidden} more` : ''}`;
  const nextWindow = indexSearchWindow(usable, nextAt);
  const next = `${saves ? 'the next scan starts at' : 'the next scan would start at'} "${nextWindow.taken[0].kw}"`;
  // The next window may wrap around or repeat a position that failed to save.
  const searched = new Set(window.taken.slice(0, answeredCount));
  const newCount = nextWindow.taken.filter((item) => !searched.has(item)).length;
  const coverage = `Searched ${answeredCount} of your ${usable.length} title keywords on the Map.`;
  const action = newCount === 0
    ? 'The next scan repeats the same keywords.'
    : `${saves ? 'Run the scan again to cover' : 'The next window would cover'} ${newCount} more ${newCount === 1 ? 'keyword' : 'keywords'}.`;
  return `${coverage} ${action} Not searched on the Map: ${left.length} of your ${usable.length} title keywords this scan (${names}). `
    + `The Map takes up to ${INDEX_MAX_SEARCHES} per scan, and ${next}`
    + (saves ? '.' : ' (a dry run saves nothing).')
    + (othersUseAll ? ` Your other sources still use all ${usable.length}.` : '');
}

/**
 * The value line: how many of the scan's new offers the Map brought, and from
 * how many companies, counting apart the ones the user's portals do not list.
 * Pure.
 * @param {{ company?: string }[]} fromMap - new offers the Map brought
 * @param {string[]} portalCompanies - company names in portals.yml
 * @param {(name: string) => string} normalize
 * @param {{ placeFilter?: boolean }} [opts] - placeFilter: the user's location_filter names where they can work
 * @returns {string | null}
 */
export function indexValueLine(fromMap, portalCompanies, normalize, { placeFilter = false } = {}) {
  if (!fromMap.length) return null;
  const tracked = new Set(portalCompanies.map((c) => normalize(c)).filter(Boolean));
  const names = new Set(fromMap.map((o) => normalize(o.company || '')).filter(Boolean));
  const outside = [...names].filter((n) => !tracked.has(n)).length;
  const firms = `${names.size} compan${names.size === 1 ? 'y' : 'ies'}`;
  const where = outside === names.size ? `${firms} you weren't tracking` : `${firms} (${outside} you weren't tracking)`;
  const line = `The career-ops Map found ${fromMap.length} of these new offers, from ${where}.`;
  // An offer with no place passes the location filter unseen; with a filter
  // that names where the user can work, say how many matched it and how many
  // only got through for lack of a place.
  const unplaced = placeFilter ? fromMap.filter((o) => !indexOfferHasPlace(o)).length : 0;
  if (unplaced === 0) return line;
  const placed = fromMap.length - unplaced;
  if (placed === 0) return `${line} The Map has no location for any of them.`;
  return `${line} ${placed} match${placed === 1 ? 'es' : ''} where you can work; the Map has no location for ${unplaced} more.`;
}

/** Companies named in the not-in-your-portals line; the rest are counted. */
export const INDEX_NEW_COMPANIES_SHOWN = 10;

/**
 * The companies indexValueLine() counts as not tracked, by name: where the
 * Map found something the user's own list does not watch. Pure.
 * @param {{ company?: string }[]} fromMap - new offers the Map brought
 * @param {string[]} portalCompanies - company names in portals.yml
 * @param {(name: string) => string} normalize - the same one indexValueLine() gets
 * @returns {{ company: string, offers: number }[]} most offers first, then in arrival order
 */
export function indexNewCompanies(fromMap, portalCompanies, normalize) {
  const tracked = new Set(portalCompanies.map((c) => normalize(c)).filter(Boolean));
  /** @type {Map<string, { company: string, offers: number }>} */
  const byKey = new Map();
  for (const offer of fromMap) {
    const name = String(offer?.company ?? '').trim();
    const key = normalize(name);
    if (!key || tracked.has(key)) continue;
    const row = byKey.get(key) ?? { company: name, offers: 0 };
    row.offers++;
    byKey.set(key, row);
  }
  // Ties keep arrival order: the Map's offers arrive best match first.
  return [...byKey.values()].sort((a, b) => b.offers - a.offers);
}

/**
 * The lines after the new offers for indexNewCompanies(): who they are (the
 * value line already gave the totals) and how to have a scan read one every
 * time. `--min-rows 1`, or the command leaves out a company with one offer.
 * @param {{ company: string, offers: number }[]} list
 * @returns {string[]} no lines when the list is empty
 */
export function formatIndexNewCompanies(list) {
  if (list.length === 0) return [];
  const shown = list.slice(0, INDEX_NEW_COMPANIES_SHOWN).map((r) => `${r.company} (${r.offers})`);
  const rest = list.length - shown.length;
  return [
    `career-ops Map: not in your portals: ${shown.join(', ')}${rest > 0 ? `, and ${rest} more compan${rest === 1 ? 'y' : 'ies'}` : ''}.`,
    '  To scan a company every time, add it to portals.yml: node discover-new-companies.mjs --added-only --min-rows 1 --summary lists them (after a scan without --dry-run); modes/discover.md has the next steps.',
  ];
}

/**
 * Whether a Map offer says where it is: a location, or a remote region that
 * is one of the user's places (regionNamesPlace, set by the scan). Any other
 * region leaves the place unconfirmed, as no place at all. Pure.
 * @param {{ location?: string, regionNamesPlace?: boolean }} offer
 */
export function indexOfferHasPlace(offer) {
  return String(offer?.location ?? '').trim() !== '' || offer?.regionNamesPlace === true;
}

/**
 * Whether a location_filter names places the user can work in (allow or
 * always_allow), so an offer with no place is one that did not match it. Pure.
 * @param {unknown} locationFilter
 */
export function locationFilterNamesPlaces(locationFilter) {
  if (!locationFilter || typeof locationFilter !== 'object') return false;
  const named = (v) => Array.isArray(v) && v.some((x) => String(x ?? '').trim() !== '');
  return named(/** @type {any} */ (locationFilter).allow) || named(/** @type {any} */ (locationFilter).always_allow);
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
      return { pass: true, warn: true, label: 'career-ops index: on, but the server says its catalog is not available; scans search only the companies you track', fix: `Check ${INDEX_STATUS_URL} later` };
    }
    return { pass: true, label: `career-ops index: on, server OK${builtAt ? ` (catalog built ${builtAt})` : ''}` };
  } catch (err) {
    const e = /** @type {any} */ (err);
    const reason = e?.indexReason || (typeof e?.status === 'number' ? `HTTP ${e.status}` : (/abort|time/i.test(String(e?.message)) ? 'timed out' : 'network error'));
    return {
      pass: true,
      warn: true,
      label: `career-ops index: on, server not reachable (${reason}); scans search only the companies you track`,
      fix: `Turn it off with \`index: off\` in portals.yml, or try again later (${INDEX_ENDPOINT})`,
    };
  }
}

// ── Map offers --verify could not decide (no Apply control found) ────
//
// A portal is read whole on every scan, so a posting --verify dropped for
// "no Apply control" is checked again next time. The Map only sends what is
// new since the last read: without this list such a posting would never come
// back. One JSON line per offer (company, title, url, location, held_on, and
// employmentType / workplaceType when the Map gave them, so the employment
// and workplace filters judge the offer again as they did the first time);
// held_on is the day it was first set aside, and a row goes after
// INDEX_RECHECK_DAYS. One that index_per_company then holds back stays, whatever
// its age, until a later scan finds it in INDEX_HELD_FILE.

export const INDEX_RECHECK_FILE = 'data/.career-ops-map-recheck.jsonl';
export const INDEX_RECHECK_DAYS = 14;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const asText = (v) => (typeof v === 'string' ? v : '');
/** employmentType and workplaceType, only those set to a non-empty string. */
const recheckTypes = (o) => ({
  ...(typeof o?.employmentType === 'string' && o.employmentType.trim() ? { employmentType: o.employmentType } : {}),
  ...(typeof o?.workplaceType === 'string' && o.workplaceType.trim() ? { workplaceType: o.workplaceType } : {}),
});

/**
 * Rows as stored; a line that does not parse, has no http(s) URL or no day
 * is skipped.
 * @param {string} text
 * @returns {{ company: string, title: string, url: string, location: string, held_on: string, employmentType?: string, workplaceType?: string }[]}
 */
export function parseIndexRecheck(text) {
  const rows = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (!isObject(row) || typeof row.url !== 'string' || !/^https?:\/\//i.test(row.url)) continue;
    if (typeof row.held_on !== 'string' || !DAY_RE.test(row.held_on)) continue;
    rows.push({ company: asText(row.company), title: asText(row.title), url: row.url, location: asText(row.location), held_on: row.held_on, ...recheckTypes(row) });
  }
  return rows;
}

/** @param {string} dataRoot */
export function loadIndexRecheck(dataRoot) {
  const file = path.join(dataRoot, INDEX_RECHECK_FILE);
  return existsSync(file) ? parseIndexRecheck(readFileSync(file, 'utf-8')) : [];
}

/**
 * Written whole and renamed into place; no rows left, no file.
 * @param {string} dataRoot
 * @param {ReturnType<typeof parseIndexRecheck>} rows
 */
export function saveIndexRecheck(dataRoot, rows) {
  const file = path.join(dataRoot, INDEX_RECHECK_FILE);
  if (rows.length === 0) {
    if (existsSync(file)) rmSync(file, { force: true });
    return;
  }
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, rows.map((r) => JSON.stringify({ company: r.company, title: r.title, url: r.url, location: r.location, held_on: r.held_on, ...recheckTypes(r) })).join('\n') + '\n');
  renameSyncWithRetry(tmp, file);
}

/**
 * The stored rows as jobs for this scan's Map read, minus the URLs the read
 * already brought.
 * @param {ReturnType<typeof parseIndexRecheck>} rows
 * @param {{ url?: string }[]} jobs
 */
export function indexRecheckJobs(rows, jobs) {
  const have = new Set(jobs.map((j) => j?.url));
  return rows.filter((r) => !have.has(r.url)).map((r) => ({ title: r.title, url: r.url, company: r.company, location: r.location, ...recheckTypes(r) }));
}

/**
 * The list after a scan that read the Map: this scan's undecided Map offers,
 * each keeping the day it was first set aside; older than the window, gone.
 * Every stored row was offered again this scan, so one that is not undecided
 * now was decided (or filtered) and leaves the list. The ones the per-company
 * limit held back are the caller's to keep.
 * @param {ReturnType<typeof parseIndexRecheck>} stored
 * @param {{ company?: string, title?: string, url?: string, location?: string, employmentType?: string, workplaceType?: string }[]} undecided
 * @param {string} date - YYYY-MM-DD
 */
export function nextIndexRecheck(stored, undecided, date) {
  const since = new Map(stored.map((r) => [r.url, r.held_on]));
  const floor = Date.parse(`${date}T00:00:00Z`) - INDEX_RECHECK_DAYS * 86_400_000;
  const rows = parseIndexRecheck(undecided.map((o) => JSON.stringify({
    company: o.company, title: o.title, url: o.url, location: o.location, held_on: since.get(o.url) || date, ...recheckTypes(o),
  })).join('\n'));
  const byUrl = new Map();
  for (const r of rows) if (Date.parse(`${r.held_on}T00:00:00Z`) >= floor) byUrl.set(r.url, r);
  return [...byUrl.values()];
}

/**
 * The Map, under --verify: for each kept offer that verification did not
 * settle (dead, dropped or invalid), one candidate per copy joined to it,
 * carrying the kept offer's source fields and joined locations.
 * @param {any[]} offers the offers sent to verification
 * @param {Set<any>} settled the ones verification accepted (or migrated)
 * @param {(offer: any) => any[]} copiesOf the cap's copiesOf
 * @returns {{ standIn: any, offer: any, copy: any }[]}
 */
export function indexStandInCandidates(offers, settled, copiesOf) {
  const out = [];
  for (const offer of offers) {
    if (settled.has(offer)) continue;
    for (const copy of copiesOf(offer)) {
      const standIn = { ...copy, source: offer.source, tracked: offer.tracked, careersUrlDomain: offer.careersUrlDomain, location: offer.location };
      if (offer.note !== undefined) standIn.note = offer.note;
      out.push({ standIn, offer, copy });
    }
  }
  return out;
}

/**
 * The first live candidate per dead kept offer, in arrival order.
 * @param {{ standIn: any, offer: any, copy: any }[]} candidates
 * @param {Set<any>} live the candidates' stand-ins that verification accepted
 * @returns {{ standIn: any, offer: any, copy: any }[]}
 */
export function chooseIndexStandIns(candidates, live) {
  const replaced = new Set();
  const out = [];
  for (const c of candidates) {
    if (replaced.has(c.offer) || !live.has(c.standIn)) continue;
    replaced.add(c.offer);
    out.push(c);
  }
  return out;
}
