#!/usr/bin/env node
import { validateFlags } from './lib/cli-flags.mjs';
/**
 * stats.mjs — Lifetime pipeline stats aggregator (zero-token). #1604
 *
 * One JSON contract for "how is my pipeline doing, lifetime": tracker roll-up,
 * cumulative funnel, lifetime scanner totals from scan-history.tsv, portal
 * coverage from portals.yml, and follow-up compliance. Reads durable data
 * files only — no LLM cost anywhere.
 *
 * Run: node stats.mjs             (JSON to stdout)
 *      node stats.mjs --summary   (human-readable table)
 *
 * Sections degrade to null when their source file is missing, and
 * `metadata.sources` says which files were found — a fresh clone with zero
 * user data emits the full contract shape with null sections.
 *
 * `runs` aggregates data/scan-runs.tsv (per-run counters written by scan.mjs,
 * #1604 PR-2) — null until the first non-dry scan creates the file.
 */

import {
  closeSync,
  constants as fsConstants,
  existsSync,
  fstatSync,
  openSync,
  readSync,
  statSync,
} from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { loadYaml } from './lib/yaml-document.mjs';
import { localToday } from './lib/local-today.mjs';
import { resolveColumns, parseTrackerRow, parseScore } from './tracker-parse.mjs';
import { normalizeStatus, analyzeFromContent, loadFollowupsEnabled, parseFollowups } from './followup-cadence.mjs';
import { getCareerOpsRoot, resolveTrackerPath } from './path-resolver.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { parseStatusLogStages, recoverFunnelStages } from './funnel-stages.mjs';
export { parseStatusLogStages } from './funnel-stages.mjs';
import { StringDecoder } from 'node:string_decoder';
import { parseScanHistoryLine, OBSERVATIONAL_SCAN_HISTORY_STATUSES } from './lib/scan-history-columns.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const DATA_ROOT = getCareerOpsRoot();
const APPS_FILE = resolveTrackerPath(DATA_ROOT);
const MAX_STATS_FILE_BYTES = 32 * 1024 * 1024;

function statOrNull(filePath) {
  try {
    return statSync(filePath);
  } catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return null;
    throw err;
  }
}

// Sources are read through a link: `main` supports a user layer whose tracker,
// scan history and portals file are links into a private repo, and stats must
// read the same files the other scripts read. The size cap stays.
function readOptionalRegularFileUtf8Bounded(filePath, maxBytes, label = 'stats file') {
  const lst = statOrNull(filePath);
  if (!lst) return null;
  if (!lst.isFile()) {
    throw new Error(`Refusing non-regular ${label}: ${filePath}`);
  }
  let fd;
  try {
    // O_NONBLOCK so a FIFO swapped in for a source cannot hang the open: without
    // it, opening a FIFO for reading waits for a writer and stats never returns.
    // The fstat below then refuses it, since it is not a regular file.
    fd = openSync(filePath, fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0));
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) {
      throw new Error(`Refusing non-regular ${label}: ${filePath}`);
    }
    if (st.size > maxBytes) {
      throw new Error(`${label} exceeds maximum size of ${maxBytes} bytes: ${filePath}`);
    }
    const chunks = [];
    let total = 0;
    const buf = Buffer.allocUnsafe(64 * 1024);
    while (true) {
      const bytesRead = readSync(fd, buf, 0, buf.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > maxBytes) {
        throw new Error(`${label} exceeds maximum size of ${maxBytes} bytes: ${filePath}`);
      }
      chunks.push(Buffer.from(buf.subarray(0, bytesRead)));
    }
    return Buffer.concat(chunks, total).toString('utf-8');
  } finally {
    closeSync(fd);
  }
}
// scan-history.tsv is appended to for the life of the install and grows to
// hundreds of megabytes (lib/scan-history-columns.mjs), so it is read a line at a
// time: the whole history is aggregated, and the memory held is one line's
// (CodeRabbit on #8671). The guards are the ones the text reader keeps - a link
// is followed, a non-regular file is refused, and the open cannot hang on a FIFO.
// Returns false when the file is missing.
function forEachScanHistoryLine(filePath, onLine, label = 'scan-history.tsv') {
  const lst = statOrNull(filePath);
  if (!lst) return false;
  if (!lst.isFile()) {
    throw new Error(`Refusing non-regular ${label}: ${filePath}`);
  }
  let fd;
  try {
    fd = openSync(filePath, fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0));
  } catch (err) {
    if (err?.code === 'ENOENT') return false;
    throw err;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) {
      throw new Error(`Refusing non-regular ${label}: ${filePath}`);
    }
    const decoder = new StringDecoder('utf8');
    const buf = Buffer.allocUnsafe(64 * 1024);
    let pending = '';
    // Bytes of `pending` already searched: everything before it holds no line
    // break. Without this the search restarted at the head of the buffer after
    // every chunk, so a long line was re-read once per 64 KB
    // (lib/scan-history-columns.mjs does the same, at byte level).
    let searched = 0;
    while (true) {
      const bytesRead = readSync(fd, buf, 0, buf.length, null);
      if (bytesRead === 0) break;
      pending += decoder.write(buf.subarray(0, bytesRead));
      let index = pending.indexOf('\n', searched);
      if (index < 0) {
        searched = pending.length;
        continue;
      }
      // One slice at the end rather than one per line: slicing per line is
      // quadratic in the number of lines a chunk carries.
      let from = 0;
      while (index >= 0) {
        onLine(pending.slice(from, index).replace(/\r$/, ''));
        from = index + 1;
        index = pending.indexOf('\n', from);
      }
      pending = pending.slice(from);
      searched = pending.length;
    }
    pending += decoder.end();
    if (pending) onLine(pending.replace(/\r$/, ''));
  } finally {
    closeSync(fd);
  }
  return true;
}

const SCAN_HISTORY_FILE = join(DATA_ROOT, 'data', 'scan-history.tsv');
const FOLLOWUPS_FILE = join(DATA_ROOT, 'data', 'follow-ups.md');
const SCAN_RUNS_FILE = join(DATA_ROOT, 'data', 'scan-runs.tsv');
const PORTALS_FILE = join(DATA_ROOT, 'portals.yml');
const PORTAL_HEALTH_FILE = join(DATA_ROOT, 'data', 'portal-health.tsv');

const CANONICAL_STATUSES = ['Evaluated', 'Speculative', 'Applied', 'Responded', 'Assessment', 'Interview', 'Offer', 'Hired', 'Rejected', 'Discarded', 'SKIP'];

// In-flight applications, shared with the web Analytics and Go dashboard
// ActiveApps: an evaluated-but-never-sent row is a candidate, not an
// application in flight. Hired is a terminal success, not
// in flight, so it is intentionally excluded here (but see PURSUED/funnel).
const ACTIVE_STATUSES = new Set(['Applied', 'Responded', 'Assessment', 'Interview', 'Offer']);

// Rows that count toward avgScoreApplied — jobs the user actually pursued.
// Plain avgScore mixes in SKIP/Discarded and understates real fit. Hired is
// the fullest pursuit of all, so it belongs here.
const PURSUED_STATUSES = new Set(['Applied', 'Responded', 'Assessment', 'Interview', 'Offer', 'Hired', 'Rejected']);

const round1 = (n) => Math.round(n * 10) / 10;
const pct = (part, total) => (total > 0 ? round1((part / total) * 100) : 0);

/** Canonical display form ("aplicado" → "Applied", "skip" → "SKIP"); unknown → "Unknown" (counted, never dropped). */
function canonicalStatus(raw) {
  const norm = normalizeStatus(String(raw ?? ''));
  if (norm === 'skip') return 'SKIP';
  const cased = norm.charAt(0).toUpperCase() + norm.slice(1);
  return CANONICAL_STATUSES.includes(cased) ? cased : 'Unknown';
}

// ── Tracker roll-up ─────────────────────────────────────────────────

/**
 * Roll up applications.md: counts per canonical status, score stats, pdf and
 * report coverage, in-flight count. Header-aware via tracker-parse.mjs; CRLF
 * input is normalized first (Windows checkouts).
 *
 * @param {string} content - Raw applications.md text.
 */
export function computeTrackerStats(content) {
  const lines = String(content ?? '').replace(/\r/g, '').split('\n');
  // set-status.mjs and dedup-tracker.mjs accept an indented or tab-separated
  // header above ordinary pipe rows; without it the legacy fixed layout reads
  // a reordered Status/Score pair from the wrong cells.
  const colmap = resolveColumns(lines, { allowLegacyHeader: true });
  const byStatus = Object.fromEntries(CANONICAL_STATUSES.map((s) => [s, 0]));
  let total = 0, scoreSum = 0, scoreCount = 0, topScore = 0, withPdf = 0, withReport = 0, activeApps = 0;
  let pursuedSum = 0, pursuedCount = 0;
  for (const line of lines) {
    const row = parseTrackerRow(line, colmap);
    if (!row) continue;
    total++;
    const status = canonicalStatus(row.status);
    byStatus[status] = (byStatus[status] || 0) + 1;
    if (ACTIVE_STATUSES.has(status)) activeApps++;
    // The shared reader: a decimal comma, fullwidth digits and bold are the
    // same score. 0 is its "no number" result, so the row stays unscored (#9272).
    const score = parseScore(row.score);
    if (score > 0) {
      scoreSum += score;
      scoreCount++;
      if (score > topScore) topScore = score;
      if (PURSUED_STATUSES.has(status)) { pursuedSum += score; pursuedCount++; }
    }
    if ((row.pdf || '').includes('✅')) withPdf++;
    if (/\[.*\]\(.*\)/.test(row.report || '')) withReport++;
  }
  return {
    total,
    byStatus,
    avgScore: scoreCount > 0 ? round1(scoreSum / scoreCount) : null,
    avgScoreApplied: pursuedCount > 0 ? round1(pursuedSum / pursuedCount) : null,
    topScore: topScore > 0 ? topScore : null,
    pdfPct: pct(withPdf, total),
    reportPct: pct(withReport, total),
    activeApps,
  };
}

/** Map of tracker number → canonical status (for follow-up compliance). */
export function trackerStatusByNum(content) {
  const lines = String(content ?? '').replace(/\r/g, '').split('\n');
  const colmap = resolveColumns(lines, { allowLegacyHeader: true });
  const byNum = new Map();
  for (const line of lines) {
    const row = parseTrackerRow(line, colmap);
    if (row) byNum.set(row.num, canonicalStatus(row.status));
  }
  return byNum;
}

/**
 * Tracker numbers that followup-cadence.mjs's own cadence math already
 * classifies 'cold' (Applied, zero response after applied_max_followups
 * follow-ups). Reuses `analyzeFromContent` — the same function
 * followup-cadence.mjs's CLI runs — instead of re-deriving the
 * applied_max_followups/cadence rule here (#2123). A row can only be
 * classified cold when its status is 'applied', so every number returned
 * here is already a subset of ACTIVE_STATUSES.
 *
 * Missing follow-ups content (`null`/absent file, the common case) degrades
 * gracefully: analyzeFromContent treats it as zero logged follow-ups for
 * every row, so nothing can cross the follow-up-count threshold and this
 * returns an empty set — never an error, never a guess.
 *
 * @param {string} trackerContent - Raw applications.md text.
 * @param {string|null} followupsContent - Raw follow-ups.md text, or null when absent.
 */
export function computeColdAppNums(trackerContent, followupsContent) {
  const result = analyzeFromContent(trackerContent, followupsContent || '');
  if (result.error) return new Set();
  return new Set(result.entries.filter((e) => e.urgency === 'cold').map((e) => e.num));
}

// ── Cumulative funnel ───────────────────────────────────────────────

/**
 * Cumulative funnel: everX = "reached stage X or beyond, ever". The math
 * mirrors the dashboard's ComputeProgressMetrics (career.go): Rejected counts
 * into everApplied and everResponded (a rejection is a reply), Hired counts into every
 * stage through everOffer (a landed job proves the offer and everything before
 * it), and each later stage sums itself plus everything beyond it. Rates are
 * relative to everApplied.
 *
 * Keys are deliberately NOT bare status names — `tracker.byStatus.Applied` is
 * "currently in Applied" while `everApplied` is "ever applied"; the same word
 * for two different numbers would read as a bug.
 *
 * Snapshot interview/offer counts are lower bounds; use ledger history to
 * recover stages reached before a rejection or withdrawal (#3273).
 *
 * This is the canonical funnel definition for career-ops going forward;
 * dashboard/web consuming this JSON instead of keeping independent copies is
 * a named follow-up in #1604.
 */
export function computeFunnel(byStatus) {
  const n = (k) => byStatus[k] || 0;
  const everApplied = n('Applied') + n('Responded') + n('Assessment') + n('Interview') + n('Offer') + n('Hired') + n('Rejected');
  const everResponded = n('Responded') + n('Assessment') + n('Interview') + n('Offer') + n('Hired') + n('Rejected');
  const everInterview = n('Interview') + n('Offer') + n('Hired');
  const everOffer = n('Offer') + n('Hired');
  return {
    everApplied,
    everResponded,
    everInterview,
    everOffer,
    responseRate: pct(everResponded, everApplied),
    interviewRate: pct(everInterview, everApplied),
    offerRate: pct(everOffer, everApplied),
    smallSample: everApplied < 10,
  };
}


/**
 * Ledger-aware funnel: everX counts DISTINCT tracker rows that ever reached
 * stage X, folding the transition ledger so a row now sitting in a terminal
 * snapshot still counts for the stages it passed through — an Offer that was
 * declined (now Discarded) counts into everOffer; a Rejected that reached
 * Interview counts into everInterview. This resolves the snapshot limitation
 * computeFunnel() documents (#1428) for every row the ledger covers; a row with
 * no ledger history falls back to its current status alone, so pre-ledger middle
 * stages stay lower bounds. A current Rejected proves a response (rank 2)
 * with no ledger, matching the snapshot math. Same shape as computeFunnel() plus
 * `basis:'ledger'`.
 *
 * @param {Map<number,string>} statusByNum - num → current canonical status.
 * @param {Array<{num:number,from:string,to:string}>} ledger - parseStatusLogStages output.
 */
export function computeFunnelWithHistory(statusByNum, ledger) {
  const reached = recoverFunnelStages(statusByNum, ledger);
  let everApplied = 0, everResponded = 0, everInterview = 0, everOffer = 0;
  for (const rank of reached.values()) {
    if (rank >= 1) everApplied++;
    if (rank >= 2) everResponded++;
    if (rank >= 4) everInterview++;
    if (rank >= 5) everOffer++;
  }
  return {
    everApplied,
    everResponded,
    everInterview,
    everOffer,
    responseRate: pct(everResponded, everApplied),
    interviewRate: pct(everInterview, everApplied),
    offerRate: pct(everOffer, everApplied),
    smallSample: everApplied < 10,
    basis: 'ledger',
  };
}

// ── Lifetime scanner totals ─────────────────────────────────────────

/** ISO week key ("2026-W27") for a YYYY-MM-DD string; null for bad input. Exported for the year-boundary tests. */
export function isoWeek(dateStr) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  const day = (d.getUTCDay() + 6) % 7; // Mon=0
  d.setUTCDate(d.getUTCDate() - day + 3); // nearest Thursday decides the ISO year
  const jan4 = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((d - jan4) / 86400000 - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

/**
 * Lifetime totals from scan-history.tsv. Malformed rows (no URL in column 0)
 * are skipped rather than crashing — a torn row from an interrupted append
 * must never poison the aggregate. Extra trailing columns (e.g. the
 * fingerprint column, #1597) are ignored.
 *
 * @param {string} content - Raw scan-history.tsv text.
 * @param {{weeks?: number}} [opts] - How many trailing weeks of addedPerWeek to keep.
 */
/** Incremental scan-history aggregate: one line in, the same totals out. */
function scanStatsAccumulator({ weeks = 8 } = {}) {
  const byPortal = {}, byStatus = {};
  const companies = new Set();
  const weekCounts = new Map();
  let totalRecorded = 0, added = 0, firstSeen = null, lastSeen = null;
  return {
    add(line) {
      const { url, first_seen: date, portal, company, status: statusRaw } = parseScanHistoryLine(line);
      if (url === 'url') return; // header
      if (!/^https?:\/\//.test(url)) return; // torn/malformed row
      totalRecorded++;
      const status = (statusRaw || 'added').trim() || 'added';
      byStatus[status] = (byStatus[status] || 0) + 1;
      if (portal) byPortal[portal] = (byPortal[portal] || 0) + 1;
      if (company) companies.add(company.toLowerCase());
      if (status === 'added') {
        added++;
        const wk = isoWeek(date);
        if (wk) weekCounts.set(wk, (weekCounts.get(wk) || 0) + 1);
      }
      if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
        if (!firstSeen || date < firstSeen) firstSeen = date;
        if (!lastSeen || date > lastSeen) lastSeen = date;
      }
    },
    finish() {
      const addedPerWeek = [...weekCounts.entries()]
        .sort((a, b) => (a[0] < b[0] ? -1 : 1))
        .slice(-weeks)
        .map(([week, count]) => ({ week, count }));
      return { totalRecorded, added, byStatus, byPortal, distinctCompanies: companies.size, firstSeen, lastSeen, addedPerWeek };
    },
  };
}

/** The scan-history aggregate over lines, so a streamed history needs no whole copy. */
export function computeScanStatsFromLines(lines, options = {}) {
  const acc = scanStatsAccumulator(options);
  for (const line of lines) if (String(line).trim()) acc.add(line);
  return acc.finish();
}

export function computeScanStats(content, options = {}) {
  return computeScanStatsFromLines(String(content ?? '').replace(/\r/g, '').split('\n'), options);
}

// Rows a scanner recorded only so a drop stays visible (modes/scan.md): the
// user's title, location, age and experience filters, scan-dayforce.mjs's
// content, visa and country-eligibility cuts, and a posting --verify found no
// Apply control on. None of them reached the pipeline, so none is a match.
// Counted as one, any board that returned a posting at all "produced a match",
// and --prune could never point at a title_filter that matches nothing. The
// set is the one scan.mjs keeps unpinned, read from where it is defined, so a
// status added there is not missed here.
const FILTER_REJECTED_STATUSES = OBSERVATIONAL_SCAN_HISTORY_STATUSES;

/** Lowercased set of company names with a scan-history.tsv row the filters kept. */
export function scanCompanyNames(content) {
  const names = new Set();
  for (const line of String(content ?? '').replace(/\r/g, '').split('\n')) {
    const row = parseScanHistoryLine(line);
    if (!/^https?:\/\//.test(row.url) || FILTER_REJECTED_STATUSES.has(row.status.trim())) continue;
    const company = row.company.trim();
    if (company) names.add(company.toLowerCase());
  }
  return [...names];
}

/**
 * The company names a scan history produced, and the last date each was seen,
 * accumulated a line at a time so a streamed history needs no whole copy.
 */
function scanCompanyIndex(now = Date.now()) {
  const names = new Set();
  const lastMatch = new Map();
  const validDate = (value) => /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)?$/.test(value || '')
    && Number.isFinite(Date.parse(value)) && Date.parse(value) <= now;
  return {
    add(line) {
      const row = parseScanHistoryLine(line);
      if (!/^https?:\/\//.test(row.url)) return;
      const company = String(row.company ?? '').trim();
      if (!company) return;
      // A row the filters rejected never reached the pipeline: it neither
      // produced the board nor dates its last match, so it advances neither
      // index (CodeRabbit on #8671).
      if (FILTER_REJECTED_STATUSES.has(row.status.trim())) return;
      const key = company.toLowerCase();
      names.add(key);
      const seen = row.first_seen;
      if (validDate(seen) && (!lastMatch.has(key) || seen > lastMatch.get(key))) lastMatch.set(key, seen);
    },
    finish() {
      return { names: [...names], lastMatch };
    },
  };
}

// ── Portal coverage ─────────────────────────────────────────────────

/**
 * Configured-vs-producing portal coverage.
 *
 * producingPct = share of configured tracked_companies whose name has EVER
 * appeared as a scanned job's company. A low number usually means "no matching
 * openings from that company yet", NOT a broken portal — the --summary label
 * carries the same caveat. Matching is exact-lowercase between portals.yml
 * `name` and the scanner's company string; that undercounts when names differ
 * ("Acme" vs "Acme, Inc."). Documented v1 contract — no silent fuzzy-matching.
 *
 * configuredCompanies counts every tracked_companies entry, disabled ones
 * included; enabledCompanies is the distinct enabled names producingPct
 * divides by. They differ whenever an entry is disabled, as many are in the
 * shipped template, so a reader handed only the first would see a percentage
 * that does not divide out from the counts beside it.
 *
 * @param {string} portalsYmlContent - Raw portals.yml text.
 * @param {object|null} scanStats - Result of computeScanStats (for activePortals).
 * @param {string[]} [producingCompanyNames] - From scanCompanyNames().
 */
export function computePortalStats(portalsYmlContent, scanStats, producingCompanyNames = [], portalHealthContent = null) {
  let cfg;
  try {
    cfg = loadYaml(String(portalsYmlContent ?? '')) || {};
  } catch {
    return null; // malformed YAML → no portal section rather than a crash
  }
  const companies = Array.isArray(cfg.tracked_companies) ? cfg.tracked_companies : [];
  const boards = Array.isArray(cfg.job_boards) ? cfg.job_boards : [];
  // Only enabled entries count as configured: a disabled entry writes no new
  // health rows (resolveEntries skips it), so counting it here would let its
  // final failure streak light the 🚨 forever in a way no fix can clear — the
  // same trap documented below for probe staleness.
  const enabledEntries = companies.filter((c) => c?.enabled !== false);
  const configuredNames = new Set(
    enabledEntries.map((c) => String(c?.name || '').toLowerCase()).filter(Boolean),
  );
  const producing = new Set(producingCompanyNames.map((n) => String(n).toLowerCase()));
  let producingCompanies = 0;
  for (const name of configuredNames) if (producing.has(name)) producingCompanies++;

  let persistentlyDead = 0;
  if (portalHealthContent) {
    const lines = portalHealthContent.split('\n');
    const healthRecords = [];
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      const parts = line.split('\t');
      if (parts.length >= 3) {
        healthRecords.push({ ts: Date.parse(parts[0]), company: parts[1], status: parts[2] });
      }
    }
    const streaks = new Map();
    const lastProbed = new Map();
    let newestProbe = 0;
    for (const r of healthRecords) {
      // Mirrors scan.mjs computeConsecutiveFailures: reached statuses reset
      // (a `partial` board answered, it was only cut short), every other
      // status (slug_gone/network/auth/server/rate_limit/unknown) counts.
      if (r.status === 'reachable' || r.status === 'empty' || r.status === 'partial') {
        streaks.set(r.company, 0);
      } else {
        streaks.set(r.company, (streaks.get(r.company) || 0) + 1);
      }
      if (Number.isFinite(r.ts)) {
        if (r.ts > (lastProbed.get(r.company) || 0)) lastProbed.set(r.company, r.ts);
        if (r.ts > newestProbe) newestProbe = r.ts;
      }
    }
    // A failure streak is evidence of a dead portal only while the entry is
    // still being PROBED. An entry that stops resolving to a provider writes
    // no further health rows — scan.mjs skips it at resolveEntries(), before
    // the fetch loop that records health — so its final streak would stand as
    // a permanent 🚨 that no fix can clear. That is how switching a broken
    // board to scan_method: websearch (the documented remedy) leaves the
    // warning lit forever, and a warning that cannot clear trains the reader
    // to ignore the whole line.
    //
    // Staleness is measured against the newest row in this file rather than
    // the wall clock, so a checkout whose scanner has been idle for months
    // still reports its last known state instead of silently going green.
    const staleMs = (cfg.portal_health_stale_days || 14) * 86400000;
    const threshold = cfg.portal_health_threshold || 3;
    for (const [company, streak] of streaks.entries()) {
      if (streak < threshold) continue;
      if (!configuredNames.has(String(company).toLowerCase())) continue;
      const seen = lastProbed.get(company);
      if (newestProbe && seen && newestProbe - seen > staleMs) continue;
      persistentlyDead++;
    }
  }

  return {
    configuredCompanies: companies.length,
    enabledCompanies: configuredNames.size,
    configuredBoards: boards.length,
    activePortals: Object.keys(scanStats?.byPortal || {}).length,
    producingCompanies,
    producingPct: pct(producingCompanies, configuredNames.size),
    persistentlyDead,
  };
}

// ── Follow-up compliance ────────────────────────────────────────────

/** Read-only suggestions based on observed history, never config creation time.
 * Company identity deliberately uses the same exact-lowercase contract as
 * computePortalStats. Missing evidence never proves a board is dead.
 */
export function computePortalRecommendations(portalsContent, scanContent, healthContent, now = Date.now(), preScanned = null) {
  let cfg;
  try { cfg = loadYaml(String(portalsContent ?? '')) || {}; } catch { return null; }
  const positive = (n, fallback) => Number.isInteger(n) && n > 0 ? n : fallback;
  const days = positive(cfg.portal_prune_quiet_days, 30);
  const threshold = positive(cfg.portal_health_threshold, 3);
  const cutoff = now - days * 86400000;
  const validDate = (s) => /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)?$/.test(s || '') && Number.isFinite(Date.parse(s)) && Date.parse(s) <= now;
  // The scan history can be read once, a line at a time, by the caller: a
  // lifetime history is too large to hold twice (CodeRabbit on #8671).
  let produced;
  let lastMatch;
  if (preScanned) {
    produced = preScanned.produced;
    lastMatch = preScanned.lastMatch;
  } else {
    const index = scanCompanyIndex(now);
    for (const line of String(scanContent ?? '').split('\n')) index.add(line.trimEnd());
    const scanned = index.finish();
    produced = new Set(scanned.names);
    lastMatch = scanned.lastMatch;
  }
  const health = new Map();
  const healthRows = [];
  for (const line of String(healthContent ?? '').split('\n')) {
    const [date, company, status] = line.trimEnd().split('\t');
    if (!validDate(date) || !company || !['reachable', 'empty', 'slug_gone', 'network', 'auth', 'server', 'unknown', 'rate_limit', 'rate_limited', 'unverified_zero', 'partial'].includes(status)) continue;
    healthRows.push({ date, company, status });
  }
  healthRows.sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
  for (const { date, company, status } of healthRows) {
    const key = company.toLowerCase();
    const h = health.get(key) || { firstObserved: date, lastObserved: date, streak: 0, status };
    h.firstObserved = date < h.firstObserved ? date : h.firstObserved;
    h.lastObserved = date;
    h.status = status;
    // `partial` resets like reachable: the board answered (scan.mjs agrees).
    h.streak = status === 'reachable' || status === 'empty' || status === 'partial' ? 0 : h.streak + 1;
    health.set(key, h);
  }
  const buckets = { neverProduced: [], rotted: [], healthyButQuiet: [] };
  // A streamed history never arrives here as text: the caller passes the
  // indexes it accumulated, and their presence is what says the file was
  // read. Without either there is no evidence to judge a board by.
  if (scanContent == null && !preScanned) return { quietDays: days, failureThreshold: threshold, ...buckets };
  const seen = new Set();
  for (const company of Array.isArray(cfg.tracked_companies) ? cfg.tracked_companies : []) {
    if (!company?.name || company.enabled === false || company.scan_method === 'websearch') continue;
    const key = String(company.name).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const h = health.get(key);
    // Old health from a board no longer probed is not current evidence.
    if (!h || Date.parse(h.lastObserved) < cutoff) continue;
    const lastProduced = lastMatch.get(key) || null;
    const row = { company: company.name, ...h, lastProduced };
    if (produced.has(key) && h.streak >= threshold) {
      // A 429 does not mean the slug changed. Slug guidance stays for the
      // other failures, where the board itself may have moved.
      // verify-portals.mjs writes `rate_limit`, scan.mjs writes `rate_limited`.
      const recommendation = h.status === 'rate_limit' || h.status === 'rate_limited'
        ? 'Retry later or reduce request frequency before considering removal; a rate limit does not prove the slug is wrong.'
        : 'Verify reachability and find the current ATS slug before considering removal; failures do not prove closure.';
      buckets.rotted.push({ ...row, recommendation });
    } else if (!produced.has(key) && Date.parse(h.firstObserved) <= cutoff) {
      buckets.neverProduced.push({ ...row, recommendation: 'Review title_filter and company-name matching before considering removal; no recorded matches does not prove a dead board.' });
    } else if (produced.has(key) && lastProduced && Date.parse(lastProduced) <= cutoff && h.streak === 0) {
      buckets.healthyButQuiet.push({ ...row, recommendation: 'Keep monitoring: recently reachable, with no recent recorded matches.' });
    }
  }
  return { quietDays: days, failureThreshold: threshold, ...buckets };
}

/**
 * Follow-up compliance from follow-ups.md, read with followup-cadence.mjs's
 * parseFollowups(): table rows (| num | appNum | date | company | role | channel
 * | contact | notes |) and the legacy `- YYYY-MM-DD · #N Company — note`
 * bullets. Reading only the table made one --summary contradict itself: a row
 * was cold (analyzeFromContent() counts its bullet follow-ups) while the
 * Follow-ups line said none were sent.
 * appliedWithoutFollowup counts tracker rows currently in Applied with zero
 * logged follow-ups — the rows the followup mode would flag as aging silently.
 *
 * @param {string} followupsContent - Raw follow-ups.md text.
 * @param {Map<number,string>} trackerByNum - From trackerStatusByNum().
 */
export function computeFollowupStats(followupsContent, trackerByNum) {
  const byApp = new Map();
  const entries = parseFollowups(String(followupsContent ?? '').replace(/\r/g, ''));
  const totalFollowups = entries.length;
  for (const { appNum } of entries) byApp.set(appNum, (byApp.get(appNum) || 0) + 1);
  let appliedWithoutFollowup = 0;
  for (const [num, status] of trackerByNum) {
    if (status === 'Applied' && !byApp.has(num)) appliedWithoutFollowup++;
  }
  return {
    totalFollowups,
    appsWithFollowups: byApp.size,
    appliedWithoutFollowup,
    avgPerApp: byApp.size > 0 ? round1(totalFollowups / byApp.size) : 0,
  };
}

/**
 * Schema check for follow-ups.md, so a malformed table is distinguishable from
 * an empty one (#2971).
 *
 * computeFollowupStats() above and followup-cadence.mjs's parseTrackerContent()
 * both read this table POSITIONALLY, in the shape modes/followup.md documents:
 * `| num | appNum | date | company | role | channel | contact | notes |`. Both
 * skip any row where parts[1] or parts[2] fails parseInt. A table written with a
 * different column order is therefore dropped row by row and reports as ZERO
 * follow-ups in both tools — indistinguishable from a file where nothing has
 * been logged yet, with no error and no warning. This returns the counts needed
 * to tell those two cases apart; verify-pipeline.mjs turns them into output.
 *
 * Reports rather than throws: it is a diagnostic, and the consumers must keep
 * degrading gracefully on a bad file rather than crashing a stats run.
 *
 * @param {string|null} followupsContent - Raw follow-ups.md text, or null when absent.
 * @returns {{present: boolean, sawSeparator: boolean, pipeLines: number,
 *   dataRows: number, parsed: number, unparsedLines: number[]}}
 *   `unparsedLines` holds 1-based line numbers of data rows the consumers will skip.
 */
export function checkFollowupsSchema(followupsContent) {
  const empty = { present: false, sawSeparator: false, pipeLines: 0, dataRows: 0, parsed: 0, unparsedLines: [] };
  if (followupsContent == null) return empty;
  const lines = String(followupsContent).replace(/\r/g, '').split('\n');
  // A Markdown table's delimiter row is the boundary: everything before it is
  // the header (whose cells never parse as ints), everything after is data.
  const SEPARATOR_RE = /^\|[\s|:-]+\|?\s*$/;
  let sawSeparator = false;
  let pipeLines = 0;
  let dataRows = 0;
  let parsed = 0;
  const unparsedLines = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.startsWith('|')) continue; // followup-seed.mjs's "- next #N" pins live outside the table
    pipeLines++;
    if (SEPARATOR_RE.test(line)) { sawSeparator = true; continue; }
    if (!sawSeparator) continue; // header row, or a table missing its delimiter entirely
    dataRows++;
    const parts = line.split('|').map((s) => s.trim());
    // Mirrors both consumers' guard exactly; if it diverges, this check stops
    // predicting what they will actually do with the file.
    const readable = parts.length >= 8
      && !Number.isNaN(parseInt(parts[1], 10))
      && !Number.isNaN(parseInt(parts[2], 10));
    if (readable) parsed++;
    else unparsedLines.push(i + 1);
  }
  return { present: true, sawSeparator, pipeLines, dataRows, parsed, unparsedLines };
}

// ── Scan-run trends ─────────────────────────────────────────────────

/**
 * Aggregate data/scan-runs.tsv (written by scan.mjs, one row per non-dry run).
 *
 * Header-name parsing, NEVER positional: columns may be appended in later
 * schema versions and a positional slice would silently miscount from then on.
 * Torn rows (crash mid-append) and rows with a bad timestamp are skipped;
 * failed runs count in totalRuns/failedRuns but are excluded from averages so
 * an aborted run doesn't drag the trend down.
 *
 * @param {string} content - Raw scan-runs.tsv text.
 * @returns {object|null} null for empty/unknown-schema files.
 */
export function computeRunStats(content) {
  // A BOM (Notepad, PowerShell Set-Content -Encoding UTF8) would otherwise glue itself to the first column name.
  const lines = String(content ?? '').replace(/^\uFEFF/, '').replace(/\r/g, '').split('\n').filter((l) => l.trim());
  if (lines.length < 2) return null;
  const header = lines[0].split('\t');
  const idx = Object.fromEntries(header.map((h, i) => [h, i]));
  if (idx.timestamp == null || idx.found == null) return null; // unknown schema
  const filterCols = header.filter((h) => h.startsWith('filtered_'));
  const rows = [];
  // A row WIDER than the header is the dangerous case, and only the narrow one was guarded.
  // SCAN_RUNS_HEADER is written by appendScanRunSummary only when the file does not yet exist, so
  // when a release appends or inserts a counter the on-disk header silently stops describing the
  // rows beneath it. Every name-based lookup then reads a neighbouring column, and the result is a
  // confident, precise, wrong number rather than an obvious break. Count these and exclude them:
  // the averages must describe the rows the header can still describe, and the caller has to be
  // able to see when that is a minority of the file.
  let driftedRows = 0;
  for (const line of lines.slice(1)) {
    const cols = line.split('\t');
    if (cols.length > header.length) { driftedRows++; continue; } // header no longer describes this row
    if (cols.length < header.length) continue; // torn row
    if (!/^\d{4}-\d{2}-\d{2}/.test(cols[idx.timestamp] || '')) continue;
    const num = (name) => { const v = Number(cols[idx[name]]); return Number.isNaN(v) ? 0 : v; };
    rows.push({
      date: cols[idx.timestamp].slice(0, 10),
      status: idx.status != null ? cols[idx.status] : 'completed',
      found: num('found'),
      filtered: filterCols.reduce((a, h) => a + num(h), 0),
      newAdded: num('new_added'),
    });
  }
  // Distinguish "no runs recorded" from "every run was excluded as drifted". Returning null for
  // the second case hides the reason: the caller would report an absent scan section on a file
  // that is full of rows the header can no longer describe.
  if (rows.length === 0) {
    return driftedRows > 0
      ? { totalRuns: 0, driftedRows, failedRuns: 0, lastRunDate: null, avgFoundPerRun: 0, avgNewPerRun: 0, filterRemovalPct: 0 }
      : null;
  }
  // Inclusion by 'completed', not exclusion by known failure names: any
  // status a future scan.mjs writes is excluded from trend averages until
  // this aggregator learns what it means. Rows from pre-status files default
  // to 'completed' above, so old data keeps counting.
  //
  // No-op on today's data: scan.mjs only ever writes 'completed' or 'failed',
  // and both predicates ('!== failed' vs '=== completed') agree on those two.
  // The switch is a guard for a future third status (e.g. 'aborted'), not a
  // behavior change now. One edge is reachable only by hand-editing the TSV:
  // an explicitly empty status flips from counted to failedRuns, since
  // appendScanRunSummary always writes a non-empty status.
  const completed = rows.filter((r) => r.status === 'completed');
  const sum = (arr, k) => arr.reduce((a, r) => a + r[k], 0);
  return {
    totalRuns: rows.length,
    driftedRows,
    failedRuns: rows.length - completed.length,
    lastRunDate: rows.map((r) => r.date).sort().at(-1),
    avgFoundPerRun: completed.length ? round1(sum(completed, 'found') / completed.length) : 0,
    avgNewPerRun: completed.length ? round1(sum(completed, 'newAdded') / completed.length) : 0,
    filterRemovalPct: pct(sum(completed, 'filtered'), sum(completed, 'found')),
  };
}

// ── Assembler + CLI ─────────────────────────────────────────────────

/**
 * Assemble the full stats contract. Every section is null when its source
 * file is missing; metadata.sources records what was found.
 */
export function computeAllStats({
  appsFile = APPS_FILE,
  scanHistoryFile = SCAN_HISTORY_FILE,
  followupsFile = FOLLOWUPS_FILE,
  scanRunsFile = SCAN_RUNS_FILE,
  portalsFile = PORTALS_FILE,
  portalHealthFile = PORTAL_HEALTH_FILE,
  statusLogFile = join(dirname(appsFile), 'status-log.tsv'),
  prune = false,
} = {}) {
  const read = (f, label = 'stats file') => readOptionalRegularFileUtf8Bounded(f, MAX_STATS_FILE_BYTES, label);
  const apps = read(appsFile, 'tracker file');
  const scanStats = scanStatsAccumulator();
  const scanIndex = scanCompanyIndex();
  const hasScanHistory = forEachScanHistoryLine(scanHistoryFile, (line) => {
    if (!line.trim()) return;
    scanStats.add(line);
    scanIndex.add(line);
  });
  // Only a history that was read can say what a board has produced. Handing the
  // empty indexes over anyway let --prune read a missing scan-history.tsv as
  // "nothing was ever produced" and list every tracked board as never produced
  // (santifer on #8671); main passes no names in that case and neither do we.
  const scannedHistory = hasScanHistory ? scanIndex.finish() : null;
  const fups = read(followupsFile, 'follow-ups.md');
  const portals = read(portalsFile, 'portals.yml');
  const runs = read(scanRunsFile, 'scan-runs.tsv');
  const portalHealth = read(portalHealthFile, 'portal-health.tsv');
  const statusLog = read(statusLogFile, 'status-log.tsv');
  const trackerBase = apps ? computeTrackerStats(apps) : null;
  const scan = hasScanHistory ? scanStats.finish() : null;

  // Cold-classification wiring (#2123): activeApps is purely status-based and
  // stays untouched for backward compatibility. activeAppsLive subtracts rows
  // followup-cadence.mjs's own cadence math independently classifies 'cold'
  // (Applied, zero response after applied_max_followups follow-ups) — the more
  // honest "still worth expecting a reply from" figure. No follow-up data
  // (`fups` null) means no cold rows can be identified, so activeAppsLive
  // simply equals activeApps.
  let tracker = trackerBase;
  if (trackerBase) {
    const coldNums = computeColdAppNums(apps, fups);
    let activeAppsCold = 0;
    if (coldNums.size > 0) {
      const byNum = trackerStatusByNum(apps);
      for (const [num, status] of byNum) {
        if (ACTIVE_STATUSES.has(status) && coldNums.has(num)) activeAppsCold++;
      }
    }
    tracker = {
      ...trackerBase,
      activeAppsLive: trackerBase.activeApps - activeAppsCold,
      activeAppsCold,
    };
  }

  return {
    metadata: {
      generatedAt: localToday(),
      sources: {
        tracker: !!apps,
        scanHistory: hasScanHistory,
        followups: !!fups,
        portals: !!portals,
        scanRuns: !!runs,
        portalHealth: !!portalHealth,
        statusLog: !!statusLog,
      },
    },
    tracker,
    // Prefer the ledger-aware funnel once a transition log exists (#1428); fall
    // back to the pure status snapshot when it does not, so nothing regresses.
    funnel: !tracker
      ? null
      : statusLog
        ? computeFunnelWithHistory(trackerStatusByNum(apps), parseStatusLogStages(statusLog))
        : computeFunnel(tracker.byStatus),
    scan,
    portals: portals ? computePortalStats(portals, scan, scannedHistory ? scannedHistory.names : [], portalHealth) : null,
    ...(prune ? { portalRecommendations: portals ? computePortalRecommendations(portals, null, portalHealth, Date.now(), scannedHistory ? { produced: new Set(scannedHistory.names), lastMatch: scannedHistory.lastMatch } : null) : null } : {}),
    followups: fups && apps ? computeFollowupStats(fups, trackerStatusByNum(apps)) : null,
    runs: runs ? computeRunStats(runs) : null,
  };
}

/** Human-readable table. pdfPct/reportPct are JSON-only by design — no job-search decision follows from them. */
const MIGRATE_SCAN_RUNS = join(ROOT, 'migrate-scan-runs.mjs');

/**
 * What to tell a user whose scan-runs.tsv has excluded rows. migrate-scan-runs.mjs remaps a row only
 * when its width matches a header some release wrote; any other row it passes through untouched, and
 * applying it would then rewrite the header over that row. So recommend --apply only when the dry run
 * places every row, and otherwise say the rows stay excluded and name the fallback.
 * @param {{passedThrough: number, refused: string|null} | null} migration - migrateScanRuns() on the file, or null when not run
 * @returns {string}
 */
export function runsRecovery(migration) {
  const aside = 'move scan-runs.tsv aside to start a fresh file';
  if (migration?.refused) {
    return `migrate-scan-runs.mjs cannot migrate this file (${migration.refused}), so these rows stay excluded; ${aside}.`;
  }
  if (migration?.passedThrough > 0) {
    return `${migration.passedThrough} row(s) have a width no release of the scan wrote, so migrate-scan-runs.mjs cannot place them and they stay excluded; ${aside}.`;
  }
  return `Recover them with \`node "${MIGRATE_SCAN_RUNS}"\` (a dry run) and then \`--apply\`; if rows are still excluded after that, ${aside}.`;
}

function printSummary(stats, { followupsEnabled = true, migration = null } = {}) {
  const line = '━'.repeat(45);
  console.log(`\n${line}`);
  console.log(`Pipeline Stats — ${stats.metadata.generatedAt}`);
  console.log(line);
  const t = stats.tracker;
  if (t) {
    const fit = t.avgScore != null
      ? ` | avg fit ${t.avgScore}/5${t.avgScoreApplied != null ? ` (pursued roles ${t.avgScoreApplied}/5)` : ''} | top ${t.topScore}`
      : '';
    // Only break out live/cold when there's a cold row to report — with no
    // follow-up data (or genuinely zero cold rows) the plain count is exactly
    // as accurate and the parenthetical would be noise. 'Cold' is a follow-up
    // cadence verdict, so it goes too when follow-ups are off: the Follow-ups
    // line below says they are, and followup-cadence.mjs reports no cold rows
    // then. JSON is unchanged, as for the follow-up line (#5710).
    const liveInfo = followupsEnabled && t.activeAppsCold > 0 ? ` (${t.activeAppsLive} live, ${t.activeAppsCold} cold)` : '';
    console.log(`Tracker:    ${t.total} total | ${t.activeApps} active${liveInfo}${fit}`);
    const statusLine = Object.entries(t.byStatus).filter(([, c]) => c > 0).map(([s, c]) => `${s} ${c}`).join(' · ');
    if (statusLine) console.log(`Status:     ${statusLine}`);
  } else {
    console.log('Tracker:    — no data (data/applications.md missing)');
  }
  const f = stats.funnel;
  if (f) {
    const small = f.smallSample ? ' (small sample — rates indicative only)' : '';
    const basis = f.basis === 'ledger' ? ' · ledger-adjusted (folds status-log history)' : '';
    console.log(`Funnel:     ever applied ${f.everApplied} → responded ${f.everResponded} (${f.responseRate}%) → interview ${f.everInterview} (${f.interviewRate}%) → offer ${f.everOffer} (${f.offerRate}%)${small}${basis}`);
  }
  const s = stats.scan;
  if (s) {
    const portalsLine = Object.entries(s.byPortal).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([p, c]) => `${p} ${c}`).join(' · ');
    console.log(`Scanner:    ${s.totalRecorded} jobs recorded${s.firstSeen ? ` since ${s.firstSeen}` : ''} | ${s.added} added | ${s.distinctCompanies} companies${portalsLine ? ` | ${portalsLine}` : ''}`);
  } else {
    console.log('Scanner:    — no data (data/scan-history.tsv missing)');
  }
  const p = stats.portals;
  if (p) {
    const deadPart = p.persistentlyDead > 0 ? ` | 🚨 ${p.persistentlyDead} persistently dead (run verify-portals.mjs)` : '';
    console.log(`Portals:    ${p.configuredCompanies} companies + ${p.configuredBoards} boards configured | ${p.producingCompanies} of ${p.enabledCompanies} enabled have produced a match (${p.producingPct}%)${deadPart} — low ≠ broken, may just be no openings`);
  } else {
    console.log('Portals:    — no data (portals.yml missing)');
  }
  const fu = stats.followups;
  if (!followupsEnabled) {
    console.log('Follow-ups: turned off (follow_ups.enabled: false in config/profile.yml)');
  } else if (fu) {
    console.log(`Follow-ups: ${fu.totalFollowups} sent across ${fu.appsWithFollowups} apps | ${fu.appliedWithoutFollowup} Applied apps with none | avg ${fu.avgPerApp}/app`);
  } else {
    console.log('Follow-ups: — no data (data/follow-ups.md missing)');
  }
  const r = stats.runs;
  if (r && r.totalRuns === 0 && r.driftedRows > 0) {
    // Every row was excluded, so there is no last run to name and no average worth printing.
    // Rendering the normal line here would read `0 recorded (last null) | avg 0 found`, which
    // looks like an empty file rather than an unreadable one.
    console.log(`Runs:       none readable — all ${r.driftedRows} row(s) in scan-runs.tsv are wider than its header, so their columns cannot be read by name.`);
    console.log(`            ${runsRecovery(migration)}`);
  } else if (r) {
    const failed = r.failedRuns > 0 ? ` | ${r.failedRuns} failed` : '';
    console.log(`Runs:       ${r.totalRuns} recorded (last ${r.lastRunDate})${failed} | avg ${r.avgFoundPerRun} found / ${r.avgNewPerRun} new per run | filters remove ${r.filterRemovalPct}%`);
    if (r.driftedRows > 0) {
      // Say it rather than quietly averaging whichever rows still line up: those may be a small
      // and unrepresentative tail of the file.
      console.log(`            ${r.driftedRows} row(s) excluded — wider than scan-runs.tsv's header, so their columns cannot be read by name. ${runsRecovery(migration)}`);
    }
  } else {
    console.log('Runs:       — no data (data/scan-runs.tsv missing; created by the next scan)');
  }
  console.log('');
  if (stats.portalRecommendations) {
    console.log('Portal recommendations (read-only; exact-lowercase company matching):');
    for (const [key, label] of [['neverProduced', 'Never produced'], ['rotted', 'Previously producing, failing now'], ['healthyButQuiet', 'Healthy but quiet']]) {
      const rows = stats.portalRecommendations[key];
      console.log(`  ${label}: ${rows.length}`);
      for (const row of rows) console.log(`    ${row.company}: ${row.recommendation}`);
    }
    console.log('No suggestion means insufficient evidence or no current concern, not verified health.');
  }
}

// ── CLI flags + help ────────────────────────────────────────────────

const KNOWN_FLAGS = ['--summary', '--prune', '--help', '-h'];

const USAGE = `Usage:
  node stats.mjs             # full JSON stats to stdout
  node stats.mjs --summary   # human-readable table
  node stats.mjs --prune     # include read-only portal recommendations (also with --summary)
  node stats.mjs --help|-h   # print this usage block and exit`;

if (isMainModule(import.meta.url)) {
  const args = process.argv.slice(2);

  // stats takes no positional operand at all, so validateFlags rejects a stray
  // word itself (`rejectPositionals`). Its check runs before the --help branch,
  // which is what makes `--help extra` a usage error rather than a request for
  // the usage block, and an unrecognized flag is still reported first.
  validateFlags(args, KNOWN_FLAGS, USAGE, { rejectPositionals: true });

  try {
    const stats = computeAllStats({ prune: args.includes('--prune') });
    let migration = null;
    if (args.includes('--summary') && stats.runs?.driftedRows > 0) {
      // The same guarded read the other sources get: a link is followed, a
      // non-regular file is refused and the size is bounded. A plain
      // readFileSync here read whatever the path pointed at (santifer on #8671).
      const scanRuns = readOptionalRegularFileUtf8Bounded(SCAN_RUNS_FILE, MAX_STATS_FILE_BYTES, 'scan-runs.tsv');
      if (scanRuns != null) {
        // Loaded only here: the migrator imports scan.mjs, which the plain stats run does not need.
        const { migrateScanRuns } = await import('./migrate-scan-runs.mjs');
        migration = migrateScanRuns(scanRuns);
      }
    }
    if (args.includes('--summary')) printSummary(stats, { followupsEnabled: loadFollowupsEnabled(), migration });
    else console.log(JSON.stringify(stats, null, 2));
  } catch (err) {
    console.error(`stats: ${err.message}`);
    process.exit(1);
  }
}
