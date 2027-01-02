#!/usr/bin/env node
/**
 * rejection-latency.mjs — Post-Interview Response-Latency Signal for career-ops
 *
 * Cross-references data/active-interviews.md (interview round dates) with
 * data/applications.md (tracker status) and flags companies whose
 * post-interview silence exceeds a threshold, so slow employer processes feed
 * back into future apply/skip decisions instead of evaporating.
 *
 * An application is flagged only when BOTH hold:
 *   1. Its latest interview date in data/active-interviews.md is more than
 *      the threshold days ago, and
 *   2. A tracker row for the same company AND role (exact normalized match
 *      or role-matcher.mjs fuzzy match; company-only fallback when the
 *      interview row has no role) is still in the `Interview` state — i.e.
 *      no `Responded`/`Offer`/`Rejected` transition has been recorded since.
 *      (The tracker holds the current state, so "still Interview" is the
 *      deterministic proxy for "no employer response after the interview".
 *      The role join prevents a resolved application from borrowing an
 *      unrelated same-company application's silence, and vice versa.)
 *
 * Single courtesy tier: a soft 30-day default with no legal claim attached,
 * configurable via config/profile.yml `rejection_latency.courtesy_days` or
 * `--courtesy-days`. (An earlier revision of this script also shipped a
 * jurisdiction-backed statutory tier; it was removed because the underlying
 * legal threshold could change and the script has no way to re-verify it —
 * see PR #2014 review discussion. The courtesy tier, role-aware interview
 * matching, screening-round handling, blacklist suggestions, and read-only
 * guarantees are unaffected.)
 *
 * Each flag carries a ready-to-copy data/blacklist.md row (same
 * suggestion-only bridge as modes/interview-redflag.md, #1854/#1856). This
 * script NEVER writes to data/blacklist.md, data/applications.md, or
 * data/active-interviews.md — it reads and reports, the user acts (#1742
 * opt-in guarantee).
 *
 * Run: node rejection-latency.mjs             (JSON to stdout)
 *      node rejection-latency.mjs --summary   (human-readable table)
 *      node rejection-latency.mjs --courtesy-days 21
 *      node rejection-latency.mjs --today 2026-07-17         (deterministic runs/tests)
 *      node rejection-latency.mjs --file path/to/active-interviews.md
 *      node rejection-latency.mjs --tracker path/to/applications.md
 *      node rejection-latency.mjs --self-test
 *
 * Issue #2013 — github.com/career-ops-hq/career-ops
 */

import { readFileSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { loadYaml } from './lib/yaml-document.mjs';

import { parseActiveInterviews, findColumn } from './process-quality.mjs';
import { resolveColumns, parseTrackerRow, normalizeTextKey } from './tracker-parse.mjs';
import { isPlaceholderCompany } from './lib/placeholder-cell.mjs';
import { companiesMatchIgnoringCorporateForm, loadCanonicalStates, resolveCanonicalStateId, stripStatusDecoration } from './tracker-utils.mjs';
import { roleFuzzyMatch } from './role-matcher.mjs';
import { flagValue, hasFlag, validateFlags } from './lib/cli-flags.mjs';
import { localToday } from './lib/local-today.mjs';
import { parseDate } from './lib/parse-date.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { getCareerOpsRoot, getProfilePath, resolveTrackerPath } from './path-resolver.mjs';

const CAREER_OPS = dirname(fileURLToPath(import.meta.url));
const DATA_ROOT = getCareerOpsRoot();
const DEFAULT_ACTIVE_INTERVIEWS_PATH = existsSync(join(DATA_ROOT, 'data/active-interviews.md'))
  ? join(DATA_ROOT, 'data/active-interviews.md')
  : join(DATA_ROOT, 'active-interviews.md');
export const DEFAULT_TRACKER_PATH = resolveTrackerPath(DATA_ROOT);
const PROFILE_FILE = getProfilePath();

export const DEFAULT_COURTESY_DAYS = 30;

export const DISCLAIMER =
  'Elapsed-time observation only — not legal advice or a claim that the ' +
  'employer did anything wrong.';

// --- CLI args ---
const args = process.argv.slice(2);

const KNOWN_FLAGS = [
  '--file', '--tracker', '--courtesy-days', '--today',
  '--summary', '--self-test', '--help', '-h',
];
const VALUE_FLAGS = ['--file', '--tracker', '--courtesy-days', '--today'];

const USAGE = `Usage:
  node rejection-latency.mjs                        # JSON report
  node rejection-latency.mjs --summary              # human-readable table
  node rejection-latency.mjs --file <path>          # a different active-interviews.md
  node rejection-latency.mjs --tracker <path>       # a different applications.md
  node rejection-latency.mjs --courtesy-days <N>    # override the courtesy threshold (default ${DEFAULT_COURTESY_DAYS})
  node rejection-latency.mjs --today <YYYY-MM-DD>   # evaluate as of a fixed date
  node rejection-latency.mjs --self-test            # run the built-in fixtures
  node rejection-latency.mjs --help                 # show this message

Suggestion-only: nothing is ever written to data/blacklist.md for you.
${DISCLAIMER}`;

// A mistyped flag used to be ignored, so --traker fell back to
// DEFAULT_TRACKER_PATH and the tool reported "no post-interview silence
// exceeded the configured thresholds" at exit 0 — a false all-clear computed
// from a tracker the caller never named (#2919). Same shape as doctor.mjs's
// --targe (#2874). Runs before --help so `--help --bogus` still errors.
validateFlags(args, KNOWN_FLAGS, USAGE, { valueFlags: VALUE_FLAGS });

const summaryMode = args.includes('--summary');
const selfTestMode = args.includes('--self-test');
// Shared flagValue so `--tracker=path` is honoured too: the previous
// indexOf-only lookup returned -1 for the `=` form and silently discarded the
// value, the defect lib/cli-flags.mjs documents as #2401/#2402.
//
// The "value must not itself look like another flag" check is kept — it is
// stricter than the shared helper, and it is what stops `--today --summary`
// from setting cliToday to '--summary'.
const argValue = (flag) => {
  // hasFlag before flagValue: flagValue returns undefined for BOTH an absent
  // flag and one supplied with no value, so testing it alone would turn a
  // trailing `--tracker` from a usage error into a silent fall back to the
  // default path. lib/cli-flags.mjs documents pairing the two for exactly this.
  if (!hasFlag(args, flag)) return null;
  const value = flagValue(args, flag);
  if (value === undefined || value === '' || value.startsWith('--')) {
    console.error(`${flag} requires a value.`);
    process.exit(2);
  }
  return value;
};
const ACTIVE_INTERVIEWS_PATH = argValue('--file') || DEFAULT_ACTIVE_INTERVIEWS_PATH;
const TRACKER_PATH = argValue('--tracker') || DEFAULT_TRACKER_PATH;
const cliCourtesyDays = argValue('--courtesy-days');
const cliToday = argValue('--today');

// --- Date helpers (same conventions as detect-reposts.mjs) ---
// Extract a YYYY-MM-DD date from a free-form Date/Time cell
// (e.g. "2026-06-01 14:00 EST" → 2026-06-01). Returns null when the cell
// contains no valid date.
export function extractDate(cell) {
  const match = String(cell || '').match(/\d{4}-\d{2}-\d{2}/);
  return match ? parseDate(match[0]) : null;
}

// Calendar-day difference at UTC midnight. `new Date()` carries the current
// time-of-day while interview dates parse to UTC midnight — subtracting raw
// timestamps and rounding would tip the count one day early after noon UTC.
function daysBetween(d1, d2) {
  const first = Date.UTC(d1.getUTCFullYear(), d1.getUTCMonth(), d1.getUTCDate());
  const second = Date.UTC(d2.getUTCFullYear(), d2.getUTCMonth(), d2.getUTCDate());
  return (second - first) / (1000 * 60 * 60 * 24);
}

function isoDay(date) {
  return date.toISOString().slice(0, 10);
}

// --- Company key ---
// Case-folded, punctuation-free, script-preserving — so "Acme Corp." in
// active-interviews.md matches "Acme Corp" in the tracker without depending on
// the candidate's punctuation habits.
//
// Delegates to tracker-parse.mjs's normalizeTextKey rather than keeping a local
// regex. The local one was `[^\p{L}\p{N}]` — no \p{M} — which strips COMBINING
// MARKS. Latin survives that because NFKC precomposes its accents, which is why
// it read as correct; scripts whose vowel signs have no precomposed form do not:
//
//     कंपनी लिमिटेड  ->  कपनलमटड     (every vowel sign and the anusvara gone)
//     บริษัท          ->  บรษท         (Thai for "company")
//
// So two distinct Hindi employers differing only in vowel signs keyed the same,
// and one employer spelled identically on both sides could key differently from
// itself. career-ops ships modes/hi and modes/ar as supported markets.
//
// normalizeTextKey is the version that has been paid for. It keeps \p{M}, and
// it strips the U+0307 that lowercasing a Turkish dotted İ leaves behind
// (#2705/#2736) while deliberately NOT using NFD — decomposing first would
// collapse Żubr/Zubr, Ėmė/Eme and Ġenerali/Generali. The local regex got
// İstanbul right only by accident, because it threw away every mark.
export function companyKey(name) {
  return normalizeTextKey(name);
}

/**
 * The identity a row groups under, once a placeholder employer is accounted for.
 *
 * Mirrors process-quality.mjs:190-205, which solved this first and for the same
 * data. A `?` employer names nothing, but a `?` row that names its CHANNEL does
 * identify something the user can act on: every round brokered by one agency is
 * one relationship, and that is the thing going quiet. So the channel becomes
 * the bucket, and a row naming neither employer nor channel supports no
 * per-company claim at all.
 *
 * The prefix is ALWAYS `?`, never the cell's own spelling. isPlaceholderCompany
 * accepts `?`, `—`, `-` and an empty cell, and they all mean the same thing —
 * but keeping them verbatim would key `— (via Hays)` apart from `? (via Hays)`
 * and split one channel's totals, which is this file's own bug in miniature.
 *
 * @param {string} company
 * @param {string} via - The `via=` channel, or '' when the row has none.
 * @returns {{key: string, label: string}|null} null when the row identifies nothing.
 */
export function groupIdentity(company, via) {
  if (!isPlaceholderCompany(company)) {
    const key = companyKey(company);
    return key ? { key, label: String(company).trim() } : null;
  }
  const channel = String(via || '').trim();
  if (!channel || isPlaceholderCompany(channel)) return null;
  const label = `? (via ${channel})`;
  return { key: `?via:${companyKey(channel)}`, label };
}

// --- Profile / jurisdiction resolution ---
export function loadProfile(profilePath = PROFILE_FILE) {
  if (!profilePath || !existsSync(profilePath)) return {};
  try {
    return loadYaml(readFileSync(profilePath, 'utf-8')) || {};
  } catch {
    return {};
  }
}

// --- Tracker parsing ---
let canonicalStatesCache = null;

/**
 * Whether a tracker Status cell is the Interview state. The cell is resolved
 * through templates/states.yml after its bold and date are stripped, so a
 * legacy dated cell (`Interview 2026-09-10`) and an alias (`Entrevista`,
 * `Mülakat`) count, as they do in the other tracker readers.
 *
 * @param {*} cell - Raw Status cell from applications.md.
 * @returns {boolean}
 */
export function isInterviewStatus(cell) {
  if (canonicalStatesCache === null) {
    try {
      canonicalStatesCache = loadCanonicalStates(join(CAREER_OPS, 'templates', 'states.yml'));
    } catch (err) {
      // A missing or malformed states.yml is a broken install. Say so once and
      // keep checking the rows that still read as Interview without it, as
      // followup-cadence.mjs and merge-tracker.mjs do; aliases need the file.
      console.error(`rejection-latency: cannot read canonical states from templates/states.yml (${err.message}); only rows whose Status reads Interview are checked.`);
      canonicalStatesCache = [];
    }
  }
  if (!canonicalStatesCache.length) {
    return stripStatusDecoration(String(cell ?? '')).toLowerCase() === 'interview';
  }
  return resolveCanonicalStateId(cell ?? '', canonicalStatesCache) === 'interview';
}

// Reads data/applications.md via the shared header-aware column mapper
// (tracker-parse.mjs) and returns rows whose current status is `Interview`
// (see isInterviewStatus) grouped by company key.
export function parseTrackerInterviewRows(content) {
  if (typeof content !== 'string' || !content.trim()) return new Map();
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const colmap = resolveColumns(lines);
  const byCompany = new Map();
  for (const line of lines) {
    const row = parseTrackerRow(line, colmap);
    if (!row) continue;
    if (!isInterviewStatus(row.status)) continue;
    // A placeholder employer that names its channel groups under that channel;
    // one that names neither identifies nothing and is reported by
    // placeholderInterviewRows instead of being dropped in silence.
    const identity = groupIdentity(row.company, row.via);
    if (!identity) continue;
    if (!byCompany.has(identity.key)) byCompany.set(identity.key, []);
    byCompany.get(identity.key).push({ ...row, groupLabel: identity.label });
  }
  return byCompany;
}

/**
 * Interview-state tracker rows this signal CANNOT see, because their employer
 * cell is a placeholder rather than a name.
 *
 * companyKey() keeps only letters, marks and digits, so `?` — the documented
 * marker for an undisclosed end employer (#1596) — normalizes to the empty
 * string and parseTrackerInterviewRows' `if (!key) continue` discards the row.
 * The same goes for the `—`/`-` no-data sentinels.
 *
 * Dropping them is defensible; dropping them SILENTLY is not. This check exists
 * to flag applications that have gone quiet, and agency-brokered roles — the
 * ones that carry `?` plus a `via=` field — are where the candidate has the
 * least visibility and ghosting is most common. A report that quietly omits
 * them reads as "nothing is overdue" rather than "I did not look at these".
 *
 * Counting rather than guessing an identity is deliberate. Every `?` row says
 * `?` on both sides, so joining them to active-interviews.md by company would
 * match each one against all the others — a wrong answer in place of a stated
 * gap. Naming the gap is the honest result until the rows carry something that
 * can identify them (a `via=` agency, or a req ID in notes).
 *
 * Separate from parseTrackerInterviewRows rather than folded into its return so
 * that function's Map contract is untouched — two internal callers and
 * tests/local-today-gates.test.mjs consume it as a plain Map.
 *
 * @param {string} content - Raw tracker markdown.
 * @returns {object[]} The excluded rows, in file order.
 */
export function placeholderInterviewRows(content) {
  if (typeof content !== 'string' || !content.trim()) return [];
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const colmap = resolveColumns(lines);
  const excluded = [];
  for (const line of lines) {
    const row = parseTrackerRow(line, colmap);
    if (!row) continue;
    if (!isInterviewStatus(row.status)) continue;
    // Only rows that identify NOTHING. A placeholder employer with a via=
    // channel now groups under that channel, so counting it here would report
    // an exclusion that no longer happens — and would keep telling the user to
    // add a via= they already added.
    if (!groupIdentity(row.company, row.via)) excluded.push(row);
  }
  return excluded;
}

// --- Blacklist suggestion (suggestion-only, #1742/#1856) ---
// Mirrors data/blacklist.md's table format (templates/blacklist.example.md):
// | Company | Since | Scope | Reason |
export function buildBlacklistSuggestion(company, todayStr, reason) {
  // data/blacklist.md is read by splitting on every `|`, escaped or not, so a
  // pipe in the name would cut it short and list a different company.
  const name = String(company).replace(/\|/g, '/');
  return `| ${name} | ${todayStr} | company | ${reason} |`;
}

/**
 * Core check. Pure — no I/O, no clock reads (today is injected).
 *
 * @param {object[]} interviewRows - parsed data/active-interviews.md rows
 *   (parseActiveInterviews output: objects keyed by header cells).
 * @param {Map<string, object[]>} trackerByCompany - parseTrackerInterviewRows output.
 * @param {object} opts - { today: Date, courtesyDays: number }
 * @returns {{ flags: object[], warnings: string[], companiesChecked: number }}
 */
export function computeRejectionLatency(interviewRows, trackerByCompany, opts = {}) {
  // The default is the LOCAL calendar day at UTC midnight, not `new Date()`.
  // daysBetween() reduces both operands to their UTC date, so a bare clock read
  // west of Greenwich counts one extra day all evening: a company crosses the
  // courtesy threshold a day early and gets a ready-to-copy blacklist row —
  // stamped, via isoDay(), with tomorrow's date. The UTC-midnight anchor is
  // what daysBetween expects and is deliberately preserved; only WHICH day it
  // anchors on moves (#2765 drew the same line).
  const today = opts.today instanceof Date && !Number.isNaN(opts.today.getTime())
    ? opts.today
    : parseDate(localToday());
  const courtesyDays = Number.isFinite(opts.courtesyDays) && opts.courtesyDays > 0
    ? opts.courtesyDays
    : DEFAULT_COURTESY_DAYS;

  const warnings = [];
  const rows = Array.isArray(interviewRows) ? interviewRows : [];
  const tracker = trackerByCompany instanceof Map ? trackerByCompany : new Map();

  // Resolve each interview row to its tracker application FIRST, then
  // aggregate using the tracker's own stable row number(s) as the grouping
  // key — NOT normalized interview-row role text. Grouping by role text
  // meant two spelling variants of the same role at the same tracker
  // application ("Senior Data Engineer" vs "Sr Data Engineer") built two
  // separate aggregates instead of one, because their normalized text
  // differed even though role-matcher.mjs's fuzzy match resolves both to
  // the identical tracker row. Keying by `r.num` instead means any set of
  // interview rows that resolve to the same tracker application always
  // collapses into a single flag, regardless of how the role was spelled
  // on each individual interview-round line (#2014 CodeRabbit).
  const byApplication = new Map(); // key: sorted tracker row numbers joined with ','
  const companiesSeen = new Set();
  // Interview rounds whose employer AND channel are both placeholders. They
  // cannot be attributed, and the caller has to be able to say so.
  const placeholderRounds = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const company = findColumn(row, 'company').trim();
    if (!company) continue;
    // Same treatment as the tracker side, because THIS is the side the flags
    // come from: a `?` round dropped here produces no flag even when its
    // tracker row grouped fine. Reported rather than skipped, for the same
    // reason — an omission the user cannot see reads as "nothing is overdue".
    const identity = groupIdentity(company, findColumn(row, 'via'));
    if (!identity) {
      placeholderRounds.push(row);
      continue;
    }
    const cKey = identity.key;

    const dateCell = findColumn(row, 'date/time') || findColumn(row, 'date');
    const date = extractDate(dateCell);
    if (!date) {
      warnings.push(`Skipped a "${company}" interview row with no parseable YYYY-MM-DD date (Date/Time cell: "${String(dateCell).trim() || 'empty'}").`);
      continue;
    }
    companiesSeen.add(cKey);

    const role = findColumn(row, 'role').trim();

    const companyRows = tracker.get(cKey)
      ?? [...tracker.values()]
        .filter(group => companiesMatchIgnoringCorporateForm(company, group[0].company))
        .flat();
    if (!companyRows || companyRows.length === 0) {
      // No tracker row still in Interview state for this company at all →
      // either a response was recorded (Responded/Offer/Rejected — nothing
      // to flag) or the company isn't tracked. Only the latter is worth a
      // warning, but the two are indistinguishable here without
      // re-scanning all statuses — stay silent rather than warn on every
      // resolved application.
      continue;
    }

    // Role join: exact normalized match or role-matcher fuzzy match. An
    // interview row without a role falls back to company-level matching
    // (there is nothing to disambiguate against).
    const roleKey = companyKey(role);
    const trackerRows = roleKey
      ? companyRows.filter(r => companyKey(r.role) === roleKey || roleFuzzyMatch(role, r.role))
      : companyRows;

    if (trackerRows.length === 0) {
      // Elapsed days for THIS row only — the role-mismatch warning is only
      // worth surfacing when this row's own silence would clear the
      // courtesy threshold; a role mismatch on a 3-day-old interview
      // carries no latency signal and would just be noise.
      const daysRow = daysBetween(date, today);
      if (daysRow > courtesyDays) {
        warnings.push(`"${company}" has tracker row(s) still in Interview state, but none match the interviewed role "${role}" — skipped (check role naming between data/active-interviews.md and data/applications.md).`);
      }
      continue;
    }

    const appKey = trackerRows.map(r => r.num).sort((a, b) => a - b).join(',');
    if (!byApplication.has(appKey)) {
      // identity.label, not the raw cell. For a placeholder employer that is
      // `? (via Hays)`, which is what the report prints AND what the blacklist
      // suggestion row carries — a bare `?` there would be a do-not-apply entry
      // naming no company, and data/blacklist.md is matched by name.
      byApplication.set(appKey, { company: identity.label, role, lastDate: date, trackerRows });
    } else {
      const entry = byApplication.get(appKey);
      if (date > entry.lastDate) {
        entry.lastDate = date;
        entry.role = role; // keep the role text from the most recent interview row
      }
    }
  }

  const todayStr = isoDay(today);
  const flags = [];
  for (const entry of byApplication.values()) {
    const daysAll = daysBetween(entry.lastDate, today);
    if (daysAll < 0) continue; // interview is in the future
    if (daysAll <= courtesyDays) continue;

    const reason = `${daysAll} days post-interview silence exceeds the ${courtesyDays}-day courtesy threshold`;

    flags.push({
      company: entry.company,
      role: entry.role,
      trackerNums: entry.trackerRows.map(r => r.num),
      lastInterviewDate: isoDay(entry.lastDate),
      daysSinceLastInterview: daysAll,
      tier: 'courtesy',
      thresholdDays: courtesyDays,
      courtesyDays,
      reason,
      // Language-neutral machine code — agents rendering reminders in a
      // non-English `language.output` compose prose from this + the
      // structured fields instead of relaying the English `reason` string.
      reasonCode: 'courtesy-threshold-exceeded',
      blacklistSuggestion: buildBlacklistSuggestion(entry.company, todayStr, reason),
    });
  }

  flags.sort((a, b) => {
    if (b.daysSinceLastInterview !== a.daysSinceLastInterview) {
      return b.daysSinceLastInterview - a.daysSinceLastInterview;
    }
    return a.company.localeCompare(b.company);
  });

  if (placeholderRounds.length) {
    warnings.push(
      `${placeholderRounds.length} interview round${placeholderRounds.length === 1 ? '' : 's'} in `
      + 'data/active-interviews.md could not be attributed: the employer cell is a placeholder and '
      + 'no via= channel is set, so there is nothing to group by. Adding via= groups them under that channel.',
    );
  }
  return { flags, warnings, companiesChecked: companiesSeen.size, placeholderRounds: placeholderRounds.length };
}

// --- File loading (CRLF normalized at read time — this repo's CRLF bug class) ---
function readNormalized(path) {
  if (!existsSync(path)) return '';
  return readFileSync(path, 'utf-8').replace(/\r\n/g, '\n');
}

// --- Summary mode ---
function printSummary(result, meta) {
  console.log(`\n${'='.repeat(78)}`);
  console.log('  Rejection Latency — career-ops');
  console.log(`  as of: ${meta.today} | courtesy: ${meta.courtesyDays}d`);
  console.log(`${'='.repeat(78)}\n`);

  if (result.flags.length === 0) {
    // An all-clear only where everything was actually assessed. With rows this
    // check could not attribute, "nothing exceeded the thresholds" is a claim
    // about a subset printed as though it covered the whole file — the exact
    // silence this change exists to remove, restated one line higher.
    const unassessed = (meta.placeholderApplicationsExcluded || 0) + (result.placeholderRounds || 0);
    if (unassessed === 0) {
      console.log('  No post-interview silence exceeded the configured thresholds.\n');
    } else {
      console.log(`  Nothing flagged among the applications this check could assess — ${unassessed} could not be (see below).\n`);
    }
  } else {
    const header =
      '  ' +
      'Company'.padEnd(24) +
      'Last interview'.padEnd(16) +
      'Days'.padEnd(7) +
      'Tier'.padEnd(11) +
      'Threshold';
    console.log(header);
    console.log('  ' + '-'.repeat(70));
    for (const f of result.flags) {
      console.log(
        '  ' +
        (f.company || '').substring(0, 22).padEnd(24) +
        f.lastInterviewDate.padEnd(16) +
        String(f.daysSinceLastInterview).padEnd(7) +
        f.tier.padEnd(11) +
        `${f.thresholdDays}d`
      );
    }

    console.log('\n  Suggested do-not-apply rows (copy manually into the file the gate reads: CAREER_OPS_BLOCKLIST when it is set (it wins when both are set), otherwise CAREER_OPS_BLACKLIST when that is set, otherwise data/blocklist.md when it exists, otherwise data/blacklist.md; nothing is written for you):\n');
    console.log('  | Company | Since | Scope | Reason |');
    console.log('  |---------|-------|-------|--------|');
    for (const f of result.flags) {
      console.log('  ' + f.blacklistSuggestion);
    }
  }

  for (const w of result.warnings) {
    console.log(`  ⚠ ${w}`);
  }
  console.log(`\n  Note: ${DISCLAIMER}\n`);
}

// --- Self-test ---
function runSelfTest() {
  let pass = 0;
  let fail = 0;
  const check = (cond, label) => {
    if (cond) { pass += 1; } else { fail += 1; console.error(`  FAIL: ${label}`); }
  };

  const activeMd = [
    '# Active Interviews',
    '',
    '| Company | Role | Round | Date/Time | Interviewer | Status | Notes |',
    '|---------|------|-------|-----------|-------------|--------|-------|',
    '| Acme Corp | Backend Engineer | Prescreen | 2026-04-01 | Recruiter | Done | went fine |',
    '| Acme Corp | Backend Engineer | Round 2 | 2026-05-01 14:00 EST | Panel | Done | final round |',
    '| Globex | Coordinator | Prescreen | 2026-06-10 | HM | Done | quick chat |',
    '| Initech | Analyst | Round 1 | 2026-05-20 | Panel | Done | they rejected later |',
    '| Umbrella LLC | Designer | Round 1 | not scheduled yet | HM | Pending | date TBD |',
    '| Hooli | PM | Round 1 | 2026-07-10 | Panel | Done | recent, on time |',
    '| Vandelay Industries | Importer | Prescreen | 2026-04-10 | Recruiter | Done | screening only |',
    '| Stark Labs | Researcher | Round 1 | 2025-11-01 | Panel | Done | interviewed a while ago |',
    '| Wayne Corp | Analyst | Round 1 | 2026-04-01 | Panel | Done | this application was later rejected |',
    '| Initrode | Senior Data Engineer | Round 1 | 2026-05-01 | Panel | Done | tracker spells the role Sr Data Engineer |',
    '| Soylent Corp | Analyst | Round 1 | 2026-07-15 | Panel | Done | recent interview, role mismatch expected |',
    '| Massive Dynamic | Senior Data Engineer | Round 1 | 2026-05-01 | Panel | Done | fuzzy-spelling variant, round 1 |',
    '| Massive Dynamic | Sr Data Engineer | Round 2 | 2026-06-01 | Panel | Done | fuzzy-spelling variant, round 2 — must aggregate with round 1 |',
  ].join('\r\n'); // CRLF on purpose — parsing must normalize

  const trackerMd = [
    '# Applications Tracker',
    '',
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|------|---------|------|-------|--------|-----|--------|-------|',
    '| 1 | 2026-03-20 | Acme Corp | Backend Engineer | 4.2/5 | Interview | ✅ | — | waiting since final round |',
    '| 2 | 2026-05-30 | Globex | Coordinator | 3.8/5 | Interview | ❌ | — | prescreen done |',
    '| 3 | 2026-05-01 | Initech | Analyst | 4.0/5 | Rejected | ❌ | — | form rejection |',
    '| 4 | 2026-06-25 | Hooli | PM | 4.5/5 | Interview | ✅ | — | fresh |',
    '| 5 | 2026-03-15 | Vandelay Industries | Importer | 3.5/5 | Interview | ❌ | — | prescreen only so far |',
    '| 6 | 2025-10-01 | Stark Labs | Researcher | 4.1/5 | Interview | ❌ | — | pre-2026 interview |',
    '| 7 | 2026-03-01 | Wayne Corp | Analyst | 4.0/5 | Rejected | ❌ | — | resolved application |',
    '| 8 | 2026-03-05 | Wayne Corp | Designer | 3.9/5 | Interview | ❌ | — | different application, never interviewed |',
    '| 9 | 2026-04-01 | Initrode | Sr Data Engineer | 4.3/5 | Interview | ❌ | — | role spelled differently |',
    '| 10 | 2026-06-01 | Soylent Corp | Coordinator | 3.7/5 | Interview | ❌ | — | different role from the interview |',
    '| 11 | 2026-04-01 | Massive Dynamic | Data Engineer | 4.0/5 | Interview | ❌ | — | single tracker application, two fuzzy-spelling interview rounds |',
  ].join('\r\n');

  const interviewRows = parseActiveInterviews(activeMd.replace(/\r\n/g, '\n'));
  const trackerByCompany = parseTrackerInterviewRows(trackerMd);
  const today = parseDate('2026-07-17');

  const result = computeRejectionLatency(interviewRows, trackerByCompany, {
    today, courtesyDays: 30,
  });

  const acme = result.flags.find(f => f.company === 'Acme Corp');
  check(!!acme, 'Acme Corp (77 days, still Interview) is flagged');
  if (acme) {
    check(acme.tier === 'courtesy', 'Acme Corp flag is the courtesy tier');
    check(acme.lastInterviewDate === '2026-05-01', 'latest interview date wins (2026-05-01, not 2026-04-01)');
    check(acme.daysSinceLastInterview === 77, 'elapsed days computed from last interview to --today');
    check(acme.reason.includes('30-day courtesy threshold'), 'reason names the courtesy threshold');
    check(acme.reasonCode === 'courtesy-threshold-exceeded', 'flag carries the language-neutral reasonCode');
    check(acme.blacklistSuggestion === '| Acme Corp | 2026-07-17 | company | ' + acme.reason + ' |',
      'blacklist suggestion row matches data/blacklist.md column format');
    check(acme.trackerNums.includes(1), 'flag carries the tracker row number(s)');
  }

  const globex = result.flags.find(f => f.company === 'Globex');
  check(!!globex, 'Globex (37 days, still Interview) is flagged');
  if (globex) {
    check(globex.tier === 'courtesy', 'Globex is courtesy tier (37 > 30)');
    check(globex.reason.includes('30-day courtesy threshold'), 'courtesy reason names the courtesy threshold');
  }

  const vandelay = result.flags.find(f => f.company === 'Vandelay Industries');
  check(vandelay && vandelay.tier === 'courtesy', 'Vandelay Industries (98 days) is flagged courtesy tier');

  const stark = result.flags.find(f => f.company === 'Stark Labs');
  check(stark && stark.tier === 'courtesy', 'Stark Labs (interviewed 2025-11-01) is flagged courtesy tier');

  // Role-aware join: Wayne Corp's interviewed application (Analyst) is
  // Rejected in the tracker; the still-Interview row is a DIFFERENT
  // application (Designer, never interviewed). No flag, explicit warning
  // (the silence is well past the courtesy threshold, so the warning is
  // threshold-relevant).
  check(!result.flags.some(f => f.company === 'Wayne Corp'),
    'Wayne Corp is not flagged — the interviewed role is resolved, the Interview-state row is a different role');
  check(result.warnings.some(w => w.includes('Wayne Corp') && w.includes('Analyst')),
    'role mismatch at Wayne Corp (107 days, past threshold) produces an explicit warning');

  // Role-aware join: fuzzy title variants still match (role-matcher.mjs).
  const initrode = result.flags.find(f => f.company === 'Initrode');
  check(initrode && initrode.tier === 'courtesy' && initrode.trackerNums.includes(9),
    'Initrode matches "Senior Data Engineer" ↔ "Sr Data Engineer" via roleFuzzyMatch');

  // Stable-id aggregation: TWO interview rows spelling the same role
  // differently ("Senior Data Engineer" round 1, "Sr Data Engineer" round 2)
  // both resolve to the SAME tracker application (#11) and must collapse
  // into exactly ONE flag — not two — with the LATEST interview date kept.
  const massiveFlags = result.flags.filter(f => f.company === 'Massive Dynamic');
  check(massiveFlags.length === 1,
    'fuzzy-spelling variant interview rows for the same tracker application aggregate into exactly one flag');
  if (massiveFlags.length === 1) {
    check(massiveFlags[0].lastInterviewDate === '2026-06-01',
      'aggregate keeps the LATEST interview date among the fuzzy-spelling variant rows (round 2, not round 1)');
    check(massiveFlags[0].trackerNums.includes(11),
      'aggregate resolves to the stable tracker row number (#11), not role text');
  }

  // Role mismatch, but the interview was only 2 days ago — well under the
  // courtesy threshold. The role-mismatch warning must stay silent here:
  // it carries no latency signal, so surfacing it would just be noise.
  check(!result.flags.some(f => f.company === 'Soylent Corp'),
    'Soylent Corp (2 days elapsed, role mismatch) is not flagged — under the courtesy threshold');
  check(!result.warnings.some(w => w.includes('Soylent Corp')),
    'role mismatch at Soylent Corp produces NO warning — the silence is not threshold-relevant');

  check(!result.flags.some(f => f.company === 'Initech'),
    'Initech (Rejected in tracker — response recorded) is never flagged');
  check(!result.flags.some(f => f.company === 'Hooli'),
    'Hooli (7 days elapsed) is under the courtesy threshold — not flagged');
  check(result.warnings.some(w => w.includes('Umbrella LLC')),
    'row with unparseable date produces a warning, not a crash');
  check(result.companiesChecked === 10,
    'all 10 companies with at least one dated interview row were considered (Umbrella LLC has none)');

  // Day math is calendar-date based: a `today` that carries a time-of-day
  // (like a real `new Date()`) must not tip the count a day early.
  const lateToday = new Date('2026-07-17T18:30:00Z');
  const resultLate = computeRejectionLatency(interviewRows, trackerByCompany, {
    today: lateToday, courtesyDays: 30,
  });
  const acmeLate = resultLate.flags.find(f => f.company === 'Acme Corp');
  check(acmeLate && acmeLate.daysSinceLastInterview === 77,
    'elapsed days ignore time-of-day (UTC-midnight calendar math)');

  // -- Configurable courtesy threshold --
  const strict = computeRejectionLatency(interviewRows, trackerByCompany, {
    today, courtesyDays: 5,
  });
  check(strict.flags.some(f => f.company === 'Hooli' && f.tier === 'courtesy'),
    'lowering courtesy days flags fresher silences (Hooli at 7 days > 5)');

  // -- CRLF tracker content parses (Windows bug class) --
  check(trackerByCompany.size === 9, 'CRLF tracker content parses (9 companies still in Interview)');
  check(!trackerByCompany.has(companyKey('Initech')), 'Rejected tracker rows are excluded');

  // -- Company key normalization --
  check(companyKey('Acme Corp.') === companyKey('acme corp'), 'company match is case/punctuation-insensitive');

  // -- Empty / malformed inputs never crash --
  check(computeRejectionLatency([], new Map(), { today }).flags.length === 0, 'empty inputs return no flags');
  check(computeRejectionLatency(null, null, { today }).flags.length === 0, 'null inputs return no flags (no crash)');
  check(parseTrackerInterviewRows('').size === 0, 'empty tracker content returns no rows');
  check(parseTrackerInterviewRows(null).size === 0, 'non-string tracker content returns no rows (no crash)');

  console.log(`\n  rejection-latency self-test: ${pass} passed, ${fail} failed\n`);
  process.exit(fail > 0 ? 1 : 0);
}

// --- Run (CLI only; guarded so the module is safely importable for tests) ---
if (isMainModule(import.meta.url)) {
  if (selfTestMode) {
    runSelfTest();
  }

  // A non-numeric --courtesy-days used to hit Number.parseInt's trailing-junk
  // tolerance or NaN fallback, so `--courtesy-days abc` and `--courtesy-days -5`
  // ran at the default 30, and `--courtesy-days 2.5` / `--courtesy-days 10x`
  // silently became 2 and 10 — a threshold the caller never set, reported as
  // fact at exit 0. Same class as interview-jd-terms' --top (#8260).
  if (cliCourtesyDays !== null && (!/^\d+$/.test(cliCourtesyDays) || !Number.isSafeInteger(Number(cliCourtesyDays)) || Number(cliCourtesyDays) < 1)) {
    console.error(`--courtesy-days must be a positive integer no larger than ${Number.MAX_SAFE_INTEGER}, got "${cliCourtesyDays}".`);
    process.exit(2);
  }
  const profile = loadProfile();
  const profileCourtesyRaw = profile.rejection_latency?.courtesy_days;
  const profileCourtesy = Number.parseInt(profileCourtesyRaw, 10);
  if (profileCourtesyRaw !== undefined && profileCourtesyRaw !== null
      && (!/^\d+$/.test(String(profileCourtesyRaw).trim()) || Number(profileCourtesyRaw) < 1)) {
    const cliWins = cliCourtesyDays !== null && Number.parseInt(cliCourtesyDays, 10) > 0;
    console.error(`rejection-latency: config/profile.yml rejection_latency.courtesy_days must be a positive whole number; ${cliWins ? `ignored, --courtesy-days ${Number.parseInt(cliCourtesyDays, 10)} is used` : `using the default of ${DEFAULT_COURTESY_DAYS} days`}.`);
  }
  const cliCourtesy = cliCourtesyDays === null ? NaN : Number.parseInt(cliCourtesyDays, 10);
  const courtesyDays = Number.isFinite(cliCourtesy) && cliCourtesy > 0
    ? cliCourtesy
    : (Number.isFinite(profileCourtesy) && profileCourtesy > 0 && /^\d+$/.test(String(profileCourtesyRaw).trim()) ? profileCourtesy : DEFAULT_COURTESY_DAYS);

  // The local day, the default computeRejectionLatency() documents. Passing
  // `new Date()` bypassed it: that default applies only when no Date is
  // given, and daysBetween() reads a Date's UTC day, so the CLI counted from
  // the UTC day and flagged (or missed) a company a day early everywhere the
  // two days differ.
  let today = parseDate(localToday());
  if (cliToday) {
    const parsed = parseDate(cliToday);
    if (!parsed) {
      console.error(`--today expects YYYY-MM-DD, received "${cliToday}".`);
      process.exit(2);
    }
    today = parsed;
  }

  // An explicit --file or --tracker names the data to report on, so a path
  // that does not exist is an error. Only the default paths may be absent.
  for (const flag of ['--file', '--tracker']) {
    const path = argValue(flag);
    if (path && !existsSync(path)) {
      console.error(`rejection-latency: file not found: ${path}`);
      process.exit(1);
    }
  }

  const interviewRows = parseActiveInterviews(readNormalized(ACTIVE_INTERVIEWS_PATH));
  const trackerMd = readNormalized(TRACKER_PATH);
  const trackerByCompany = parseTrackerInterviewRows(trackerMd);
  // Applications this signal cannot see. Reported, not dropped: see
  // placeholderInterviewRows for why counting beats inventing an identity.
  const excluded = placeholderInterviewRows(trackerMd);

  const result = computeRejectionLatency(interviewRows, trackerByCompany, {
    today, courtesyDays,
  });

  if (excluded.length) {
    const nums = excluded.map(r => `#${r.num}`).join(', ');
    result.warnings.push(
      `${excluded.length} Interview-state application${excluded.length === 1 ? '' : 's'} (${nums}) `
      + 'excluded: the employer cell is a placeholder and no via= channel is set, so there is nothing '
      + 'to group by. Setting via= groups them under that channel — the only remediation this check reads.',
    );
  }

  const metadata = {
    today: isoDay(today),
    courtesyDays,
    interviewRows: interviewRows.length,
    companiesChecked: result.companiesChecked,
    // Distinguishes "nothing is overdue" from "I did not look at these".
    placeholderApplicationsExcluded: excluded.length,
    flagged: result.flags.length,
    disclaimer: DISCLAIMER,
  };

  if (summaryMode) {
    printSummary(result, metadata);
  } else {
    console.log(JSON.stringify({
      metadata,
      flags: result.flags,
      warnings: result.warnings,
    }, null, 2));
  }
}
