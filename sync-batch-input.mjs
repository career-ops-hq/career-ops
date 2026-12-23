#!/usr/bin/env node
/**
 * sync-batch-input.mjs — Sync pipeline.md "Pending" entries into batch-input.tsv
 *
 * THE PROBLEM
 * Scan results land in data/pipeline.md "Pending" section, but batch processing
 * reads from batch/batch-input.tsv. There is no built-in way to feed
 * scan-discovered offers into the batch pipeline without manually copying URLs.
 * reconcile-pipeline.mjs walks batch back into the pipeline; nothing walks the
 * pipeline forward into batch. This closes that gap.
 *
 * WHAT THIS DOES
 * Reads pipeline.md "Pending" section, parses each unchecked entry, and appends
 * it to batch/batch-input.tsv in the format the batch runner expects:
 *   id<tab>url<tab>source<tab>notes
 * Each new row is assigned the next unused numeric id (source is "pipeline").
 * A row's compensation cell (the 5th, which scan.mjs fills from a provider's
 * structured salary) goes into notes as `ats_comp=<cell>` (#3391).
 *
 * Deduplicates against existing batch-input.tsv entries and batch-state.tsv
 * (already-processed URLs). Before ids are assigned it also drops an aggregator
 * row (LinkedIn, Indeed, ...) whose company and title exactly match another
 * Pending row, so one job is not scored twice (#7259). Idempotent: safe to run repeatedly.
 * Read-only over the pipeline; the only write is appending to batch-input.tsv.
 *
 * --url <url> queues that one Pending row instead of all of them, with the same
 * normalization, dedupe, id allocation, lock and row format (#5269; the
 * dashboard's Inbox `e` key calls it). With --url the exit status says what
 * happened, so a caller need not read the output:
 *   0  the row was queued (or, with --dry-run, would be)
 *   3  nothing to queue: the URL is already in batch-input.tsv or batch-state.tsv
 *   4  the URL is not an unchecked Pending row this script can read (its URL
 *      must be the first cell after "- [ ] ")
 *   1  any other error, such as a --url that is not a public http(s) URL
 * Without --url a run with nothing to add still exits 0.
 *
 * The "Pending" section heading is read in every language a mode writes it
 * in (lib/pipeline-sections.mjs, shared with reconcile-pipeline.mjs and scan.mjs).
 *
 * --prune also rewrites batch-input.tsv to keep only the rows whose URL is still
 * Pending, so a posting that left Pending (applied, rejected, closed) never
 * drives a later batch run. Surviving rows keep their ids, and a row added in
 * the same run takes an id above every id the file held before the prune, so an
 * id is never handed to a different URL while batch-state.tsv still keys on it.
 * Comment and header lines are kept. It refuses to run on a pipeline.md that
 * has no Pending section (an unreadable heading must not empty the queue) and
 * cannot be combined with --url.
 *
 * Run: node sync-batch-input.mjs [--dry-run] [--prune] [--url <url>] [--pipeline <path>] [--input <path>] [--state <path>]
 */

import { readFileSync, writeFileSync, existsSync, appendFileSync, mkdirSync, realpathSync, lstatSync } from 'fs';
import { join, dirname, resolve, relative, isAbsolute } from 'path';
import { fileURLToPath } from 'url';
import { isIP } from 'net';
import { isBlockedAddress } from './providers/_ip-guard.mjs';
import { tmpdir } from 'os';
import { createHash } from 'crypto';
import { isMainModule } from './lib/is-main-module.mjs';
import { flagValue, hasFlag, validateFlags } from './lib/cli-flags.mjs';
import { getCareerOpsRoot, resolveBatchRuntimeReadPath } from './path-resolver.mjs';
import { sectionKind } from './lib/pipeline-sections.mjs';
import { writeFileAtomic } from './tracker-utils.mjs';
import { isAggregatorUrl } from './url-key.mjs';
import { acquirePipelineLock } from './pipeline-lock.mjs';
import { releaseOrWarn } from './lib/dir-lock.mjs';

const CAREER_OPS = getCareerOpsRoot();
const CHECKOUT_ROOT = dirname(fileURLToPath(import.meta.url));

/** Batch source label written into the source column. */
export const SOURCE = 'pipeline';

/** Exit statuses of a --url run besides 0 (queued) and 1 (error). */
export const URL_EXIT = Object.freeze({ ALREADY_QUEUED: 3, NOT_PENDING: 4 });

function canonicalInputPath(inputPath) {
  let existing = inputPath;
  while (!lstatSync(existing, { throwIfNoEntry: false })) existing = dirname(existing);
  return resolve(realpathSync(existing), relative(existing, inputPath));
}

// A writable input can live in a read-only directory. Keep its lock in the
// OS temp directory, with the same identity for direct paths and symlink aliases.
// The lock root is per uid: on a shared /tmp another account's 0755 root would
// make every mkdir fail with EACCES and the sync would wait out its timeout.
export function batchInputLockTarget(inputPath) {
  const identity = createHash('sha256').update(canonicalInputPath(resolve(inputPath))).digest('hex');
  const uid = typeof process.getuid === 'function' ? `-${process.getuid()}` : '';
  return join(realpathSync(tmpdir()), `career-ops-batch-input-locks${uid}`, identity);
}

/**
 * Atomically seed a missing data-root batch-input.tsv from a legacy checkout
 * copy under the same queue-writer lock that sync-batch-input.mjs uses, without
 * overwriting a file created concurrently.
 * @param {string} inputPath
 * @param {string} legacyPath
 * @returns {Promise<boolean>} true if seeded, false if inputPath already existed or legacyPath was absent
 */
export async function seedLegacyBatchInput(inputPath, legacyPath) {
  if (existsSync(inputPath) || !existsSync(legacyPath)) return false;
  const lock = await acquirePipelineLock(batchInputLockTarget(inputPath));
  const release = () => releaseOrWarn(lock);
  process.once('exit', release);
  try {
    if (existsSync(inputPath) || !existsSync(legacyPath)) return false;
    mkdirSync(dirname(inputPath), { recursive: true });
    try {
      writeFileSync(inputPath, readFileSync(legacyPath), { flag: 'wx' });
      return true;
    } catch (err) {
      if (err && err.code === 'EEXIST') return false;
      throw err;
    }
  } finally {
    release();
    process.off('exit', release);
  }
}

const SECTION_RE = /^##\s+/;
const PENDING_ITEM_RE = /^- \[ \]\s+/;

/**
 * Extract URL from a pipeline row body (first positional cell before " |").
 * @param {string} body - Raw pipeline row body after stripping the checkbox prefix.
 * @returns {string}
 */
export function lineUrl(body) {
  const i = body.indexOf(' |');
  return (i >= 0 ? body.slice(0, i) : body).trim();
}

function parseIpv4Part(part) {
  if (/^0x[0-9a-f]+$/i.test(part)) return Number.parseInt(part.slice(2), 16);
  if (/^0[0-7]+$/.test(part)) return Number.parseInt(part, 8);
  if (/^\d+$/.test(part)) return Number.parseInt(part, 10);
  return NaN;
}

function parseIpv4Hostname(host) {
  const parts = String(host || '').split('.');
  if (parts.length < 1 || parts.length > 4 || parts.some((part) => part === '')) return null;
  if (!parts.every((part) => /^(?:0x[0-9a-f]+|0[0-7]+|\d+)$/i.test(part))) return null;
  const nums = parts.map(parseIpv4Part);
  if (nums.some((num) => !Number.isSafeInteger(num) || num < 0)) return null;
  const prefix = nums.slice(0, -1);
  if (prefix.some((num) => num > 255)) return null;
  const last = nums.at(-1);
  const remainingBytes = 5 - nums.length;
  if (last > 256 ** remainingBytes - 1) return null;
  if (nums.length === 1) return [(last >>> 24) & 255, (last >>> 16) & 255, (last >>> 8) & 255, last & 255];
  if (nums.length === 2) return [nums[0], (last >>> 16) & 255, (last >>> 8) & 255, last & 255];
  if (nums.length === 3) return [nums[0], nums[1], (last >>> 8) & 255, last & 255];
  return nums;
}

// An IP literal is judged by the providers' address list
// (providers/_ip-guard.mjs isBlockedAddress), the one the batch prefetch and
// every fetcher use, so a URL this lets into batch-input.tsv is one they would
// fetch. Names keep this file's stricter rules.
function isPrivateOrInternalHostname(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (host === ':' || host === '::') return true;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (!host.includes('.') && isIP(host) === 0) return true;
  if (/\.(?:local|internal|lan|home|test|invalid)$/i.test(host)) return true;

  const ipv4 = parseIpv4Hostname(host);
  if (ipv4) return isBlockedAddress(ipv4.join('.'));
  if (isIP(host) === 6) return isBlockedAddress(new URL(`http://[${host}]/`).hostname.slice(1, -1));
  return false;
}

/**
 * Validate a URL is a publicly-reachable HTTP(S) destination.
 * Rejects loopback, link-local, multicast, private, and internal hostnames.
 * @param {string} raw - Raw URL string to validate.
 * @returns {boolean}
 */
export function isSafePublicHttpUrl(raw) {
  let url;
  try {
    url = new URL(String(raw || ''));
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  if (url.username || url.password) return false;
  return !isPrivateOrInternalHostname(url.hostname);
}

/**
 * Extract labeled segments from a pipeline row body ("| label: value").
 * @param {string} body - Raw pipeline row body.
 * @returns {{note?: string, trust?: string, yrs?: string, rank?: string, posted?: string}}
 */
export function extractLabels(body) {
  const labels = {};
  const labelRe = /\|\s*(posted|trust|yrs|note|rank):\s*([^|]+)/g;
  let m;
  while ((m = labelRe.exec(body)) !== null) {
    labels[m[1]] = m[2].trim();
  }
  return labels;
}

// A labeled segment (see extractLabels) is never a positional company or title cell.
const LABEL_CELL_RE = /^(?:posted|trust|yrs|note|rank):/;

/**
 * Extract the company name (positional 2nd cell) from a pipeline row body.
 * @param {string} body - Raw pipeline row body.
 * @returns {string}
 */
export function lineCompany(body) {
  const parts = body.split('|').map((s) => s.trim());
  return parts.length > 1 && !LABEL_CELL_RE.test(parts[1]) ? parts[1] : '';
}

/**
 * Extract the job title (positional 3rd cell) from a pipeline row body.
 * @param {string} body - Raw pipeline row body.
 * @returns {string}
 */
export function lineTitle(body) {
  const parts = body.split('|').map((s) => s.trim());
  return parts.length > 2 && !LABEL_CELL_RE.test(parts[2]) ? parts[2] : '';
}

/**
 * Extract the compensation (positional 5th cell, after location) that scan.mjs
 * writes from a provider's structured salary, such as `120000-160000 USD`.
 * '' when the row has none or the cell holds no figure.
 * @param {string} body - Raw pipeline row body.
 * @returns {string}
 */
export function lineCompensation(body) {
  const parts = body.split('|').map((s) => s.trim());
  const comp = parts.length > 4 && !LABEL_CELL_RE.test(parts[4]) ? parts[4] : '';
  return /\d/.test(comp) ? comp : '';
}

/**
 * Build the batch `notes` field from labeled segments.
 * @param {{note?: string, trust?: string, yrs?: string, rank?: string, posted?: string}} labels - Label dictionary from extractLabels.
 * @returns {string}
 */
export function buildNotes(labels) {
  return Object.entries(labels).map(([k, v]) => `${k}: ${v}`).join(' | ');
}

/**
 * Parse pending entries out of raw pipeline.md text (mirrors reconcile-pipeline.mjs).
 * @param {string} text - Raw pipeline.md contents.
 * @param {{includeUnsafe?: boolean}} [options] - `includeUnsafe` keeps every
 *   parseable URL, including those the public-URL safety filter rejects; the
 *   prune keep-set uses it so a row is never dropped for failing that filter.
 * @returns {Array<{url:string, company:string, title:string, notes:string}>}
 */
export function parsePending(text, { includeUnsafe = false } = {}) {
  // A BOM on the first line would hide a `## Pending` heading placed there.
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  let pendStart = -1;
  for (let i = 0; i < lines.length; i++) {
    if (sectionKind(lines[i]) === 'pending') { pendStart = i; break; }
  }
  if (pendStart < 0) return [];

  let pendEnd = lines.length;
  for (let i = pendStart + 1; i < lines.length; i++) {
    if (SECTION_RE.test(lines[i])) { pendEnd = i; break; }
  }

  const out = [];
  for (let i = pendStart + 1; i < pendEnd; i++) {
    if (!PENDING_ITEM_RE.test(lines[i])) continue;
    const body = lines[i].replace(PENDING_ITEM_RE, '');
    const raw = lineUrl(body);
    if (!includeUnsafe && !isSafePublicHttpUrl(raw)) continue;
    let url;
    try { url = new URL(raw).href; } catch { continue; }
    // The ATS salary rides in the notes as `ats_comp=<cell>`; batch-runner.sh
    // writes it into the report when the posting text states no pay.
    const comp = lineCompensation(body);
    const notes = [buildNotes(extractLabels(body)), comp && `ats_comp=${comp}`].filter(Boolean).join(' | ');
    out.push({ url, company: lineCompany(body), title: lineTitle(body), notes });
  }
  return out;
}

// The canonical form parsePending stores, so a hand-typed host case or default port still matches.
function tsvUrlKey(url) {
  try { return new URL(url).href; } catch { return url; }
}

/**
 * Collect URLs already in an existing TSV (batch-input.tsv or batch-state.tsv).
 * Handles the header/# comments and whitespace-only rows.
 * @param {string} [text] - Raw TSV contents.
 * @param {number} urlCol - Column index (0-based) holding the URL.
 * @returns {Set<string>}
 */
export function urlsFromTsv(text, urlCol) {
  const set = new Set();
  if (!text) return set;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('id\t')) continue;
    const url = line.split('\t')[urlCol];
    if (url) set.add(tsvUrlKey(url.trim()));
  }
  return set;
}

function tsvCell(value) {
  return String(value || '').replace(/[\t\r\n]+/g, ' ').trim();
}

/**
 * Find the largest numeric id in a TSV's first column (id<tab>url<tab>...).
 * Ignores the header row, # comments, and blanks. 0 if none found.
 * @param {string} [text] - Raw TSV contents.
 * @returns {number}
 */
export function maxTsvId(text) {
  let max = 0;
  if (!text) return max;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('id\t')) continue;
    const [field] = line.split('\t');
    const n = Number(field);
    if (Number.isInteger(n) && n > 0 && n > max) max = n;
  }
  return max;
}

/**
 * Drop every Pending row whose URL is on an aggregator, so a job is queued for
 * scoring only from an employer or ATS URL. An aggregator page often cannot be
 * read (bot challenge, 403) and some hide the employer. Employer rows are never
 * dropped, and input order is kept (#7259).
 * @param {Array<{url:string, company:string, title?:string}>} pending
 * @returns {Array<{url:string, company:string, title?:string}>}
 */
export function dropAggregatorDuplicates(pending) {
  return pending.filter((e) => !isAggregatorUrl(e.url));
}

/**
 * Whether pipeline.md text has a Pending section, in any language a mode writes it.
 * @param {string} text - Raw pipeline.md contents.
 * @returns {boolean}
 */
export function hasPendingSection(text) {
  return text.replace(/^\uFEFF/, '').split(/\r?\n/).some((line) => sectionKind(line) === 'pending');
}

/**
 * Drop every batch-input.tsv row whose URL is not in `pendingUrls`. Comment,
 * header and blank lines stay, as does a row with no URL column (it is not a
 * row this script wrote, so it is not this script's to delete). Surviving rows
 * are unchanged, so their ids are kept.
 * @param {string} text - Raw batch-input.tsv contents.
 * @param {Set<string>} pendingUrls - URLs still Pending.
 * @returns {{text: string, kept: number, dropped: number}}
 */
export function pruneBatchInput(text, pendingUrls) {
  const out = [];
  let kept = 0;
  let dropped = 0;
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('id\t')) { out.push(line); continue; }
    const url = (line.split('\t')[1] || '').trim();
    if (!url || pendingUrls.has(tsvUrlKey(url))) { out.push(line); kept++; continue; }
    dropped++;
  }
  return { text: out.join('\n'), kept, dropped };
}

/**
 * Build the final batch-input.tsv rows for the pending entries not already queued
 * or processed. Each row is id<tab>url<tab>source<tab>notes with a numeric id
 * allocated sequentially starting at `startId`.
 * @param {Array<{url:string, company:string, notes:string}>} pending
 * @param {Set<string>} existingUrls
 * @param {number} [startId] - First id to allocate (default 1).
 * @returns {Array<{url:string, notes:string, id:number, row:string}>}
 */
export function planBatchRows(pending, existingUrls, startId = 1) {
  const rows = [];
  const accepted = new Set();
  let nextId = startId;
  for (const e of pending) {
    if (existingUrls.has(e.url) || accepted.has(e.url)) continue;
    accepted.add(e.url);
    const notes = tsvCell(e.notes);
    rows.push({ ...e, notes, id: nextId, row: `${nextId}\t${e.url}\t${SOURCE}\t${notes}` });
    nextId++;
  }
  return rows;
}

// ── CLI entry point ────────────────────────────────────────────────────────

if (isMainModule(import.meta.url)) {
  const args = process.argv.slice(2);
  const USAGE = 'Usage: node sync-batch-input.mjs [--dry-run] [--prune] [--url <url>] [--pipeline <path>] [--input <path>] [--state <path>]\n'
    + '  Syncs pipeline.md "Pending" entries into batch/batch-input.tsv.\n'
    + '  --prune      also drop the batch-input.tsv rows whose URL is no longer Pending (ids are kept).\n'
    + '  --url <url>  queue only the Pending row with this posting URL. Exit status:\n'
    + '               0 queued, 3 already in batch-input.tsv or batch-state.tsv (nothing to queue),\n'
    + '               4 not an unchecked Pending row whose URL is the first cell after "- [ ] ", 1 other errors.';
  const VALUE_FLAGS = ['--pipeline', '--input', '--state', '--url'];
  // A mistyped --dry-run must not fall through to a real write, and --input=path
  // must not be dropped in favour of the default file.
  validateFlags(args, ['--dry-run', '--prune', ...VALUE_FLAGS, '--help', '-h'], USAGE, { valueFlags: VALUE_FLAGS, requireOperand: true });
  const DRY_RUN = hasFlag(args, '--dry-run');
  const PRUNE = hasFlag(args, '--prune');

  function argValue(flag) {
    if (!hasFlag(args, flag)) return null;
    const value = flagValue(args, flag);
    if (value === undefined || value === '') {
      console.error(`Missing value for ${flag}`);
      process.exit(1);
    }
    return value;
  }

  function resolveInsideRepo(inputPath, fallbackPath, flag, roots = [CAREER_OPS]) {
    // Explicit user-passed paths are trusted as-is; only defaults are checked.
    if (inputPath) return resolve(inputPath);
    const abs = resolve(fallbackPath);
    const allowed = Array.isArray(roots) ? roots : [roots];
    if (!allowed.some((root) => {
      const rel = relative(root, abs);
      return !rel.startsWith('..') && !isAbsolute(rel);
    })) {
      console.error(`Invalid ${flag}: path must stay inside the career-ops root (${abs})`);
      process.exit(1);
    }
    return abs;
  }

  const defaultPipeline = existsSync(join(CAREER_OPS, 'data/pipeline.md'))
    ? join(CAREER_OPS, 'data/pipeline.md')
    : join(CAREER_OPS, 'pipeline.md');
  const PIPELINE_FILE = resolveInsideRepo(argValue('--pipeline'), defaultPipeline, '--pipeline');
  // On a split-root install, batch-input.tsv lives under the data root so
  // batch-runner.sh reads the same queue and the code checkout is never
  // written to. batch-state.tsv prefers the data root and falls back to the
  // checkout copy so older installs still dedupe against prior runs.
  const explicitInput = argValue('--input');
  const inputPath = resolveInsideRepo(explicitInput, join(CAREER_OPS, 'batch', 'batch-input.tsv'), '--input', CAREER_OPS);
  const INPUT_FILE = canonicalInputPath(inputPath);
  const legacyCheckoutInput = (!explicitInput && resolve(CAREER_OPS) !== resolve(CHECKOUT_ROOT))
    ? join(CHECKOUT_ROOT, 'batch', 'batch-input.tsv')
    : null;
  const defaultState = resolveBatchRuntimeReadPath(CAREER_OPS, 'batch-state.tsv');
  const STATE_FILE = resolveInsideRepo(argValue('--state'), defaultState, '--state', [CAREER_OPS, CHECKOUT_ROOT]);

  // --url: normalized the way parsePending normalizes each row, so the match
  // and the dedupe below compare the same form of the URL.
  const urlArg = argValue('--url');
  let ONLY_URL = null;
  if (urlArg !== null) {
    if (!isSafePublicHttpUrl(urlArg)) {
      console.error(`--url must be a public http(s) URL: ${urlArg}`);
      process.exit(1);
    }
    ONLY_URL = new URL(urlArg).href;
  }
  if (PRUNE && ONLY_URL) {
    console.error('--prune cannot be combined with --url: it keeps only rows still Pending, and --url selects one.');
    process.exit(1);
  }
  const notPending = () => {
    console.error(`Not an unchecked Pending row in ${PIPELINE_FILE}: ${ONLY_URL} (the URL must be the first cell after "- [ ] ")`);
    process.exit(URL_EXIT.NOT_PENDING);
  };

  if (!existsSync(PIPELINE_FILE)) {
    if (ONLY_URL) notPending();
    if (PRUNE) {
      console.error(`--prune refused: ${PIPELINE_FILE} does not exist, so every row would look stale.`);
      process.exit(1);
    }
    console.log('No pipeline.md found — nothing to sync.');
    process.exit(0);
  }

  const pipelineText = readFileSync(PIPELINE_FILE, 'utf-8');
  if (PRUNE && !hasPendingSection(pipelineText)) {
    console.error(`--prune refused: ${PIPELINE_FILE} has no Pending section, so every row would look stale.`);
    process.exit(1);
  }
  const allPending = parsePending(pipelineText);
  // The first matching row wins, as it does in planBatchRows.
  const selected = ONLY_URL ? allPending.filter((e) => e.url === ONLY_URL).slice(0, 1) : allPending;
  // An explicit --url is the user's own pick, so it is queued as asked.
  const pending = ONLY_URL ? selected : dropAggregatorDuplicates(selected);
  const droppedAggregators = selected.length - pending.length;
  const droppedNotice = () => {
    if (droppedAggregators > 0) console.log(`🔁 Dropped ${droppedAggregators} aggregator row${droppedAggregators === 1 ? '' : 's'} (a job is scored only from an employer or ATS URL)`);
  };
  if (pending.length === 0 && !PRUNE) {
    droppedNotice();
    if (ONLY_URL) notPending();
    console.log('No valid pending entries found — nothing to sync.');
    process.exit(0);
  }

  // Allocation, deduplication and append share one snapshot across syncs.
  const lock = DRY_RUN ? null : await acquirePipelineLock(batchInputLockTarget(INPUT_FILE));
  const release = () => { if (lock) releaseOrWarn(lock); };
  process.once('exit', release);
  try {
    const existingUrls = new Set();
    let startId = 1;
    const seedInputPath = existsSync(INPUT_FILE)
      ? INPUT_FILE
      : (legacyCheckoutInput && existsSync(legacyCheckoutInput) ? legacyCheckoutInput : null);
    let seedInputText = seedInputPath ? readFileSync(seedInputPath, 'utf-8') : null;
    if (seedInputText !== null) {
      for (const u of urlsFromTsv(seedInputText, 1)) existingUrls.add(u);
      startId = Math.max(startId, maxTsvId(seedInputText) + 1);
    }
    if (existsSync(STATE_FILE)) {
      const stateText = readFileSync(STATE_FILE, 'utf-8');
      for (const u of urlsFromTsv(stateText, 1)) existingUrls.add(u);
      startId = Math.max(startId, maxTsvId(stateText) + 1);
    }

    // Under --prune the rows to add come from the same locked read as the keep
    // set, so a URL that left Pending during the lock wait is neither kept nor queued.
    let queueable = pending;
    if (PRUNE && seedInputText !== null) {
      // Read under the lock: a sync that held it first may have appended a row
      // for a URL that became Pending after the unlocked read above.
      const lockedText = existsSync(PIPELINE_FILE) ? readFileSync(PIPELINE_FILE, 'utf-8') : '';
      if (!hasPendingSection(lockedText)) {
        console.error(`--prune refused: ${PIPELINE_FILE} has no Pending section, so every row would look stale.`);
        process.exit(1);
      }
      const keep = new Set(parsePending(lockedText, { includeUnsafe: true }).map((e) => e.url));
      queueable = dropAggregatorDuplicates(parsePending(lockedText));
      const pruned = pruneBatchInput(seedInputText, keep);
      if (pruned.dropped > 0) {
        console.log(`✂️  ${DRY_RUN ? 'Would prune' : 'Pruned'} ${pruned.dropped} row${pruned.dropped === 1 ? '' : 's'} no longer Pending from batch-input.tsv (${pruned.kept} kept)`);
        seedInputText = pruned.text;
        if (!DRY_RUN) {
          mkdirSync(dirname(INPUT_FILE), { recursive: true });
          writeFileAtomic(INPUT_FILE, pruned.text);
        }
      }
    }

    const newRows = planBatchRows(queueable, existingUrls, startId);
    if (newRows.length === 0) {
      droppedNotice();
      if (ONLY_URL) {
        console.log(`${ONLY_URL} is already in batch-input.tsv or batch-state.tsv — nothing to queue.`);
        process.exit(URL_EXIT.ALREADY_QUEUED);
      }
      if (queueable.length === 0) {
        console.log('No pending entries — nothing to add.');
        process.exit(0);
      }
      console.log(`All ${queueable.length} pending entries already in batch-input.tsv or batch-state.tsv — nothing to sync.`);
      process.exit(0);
    }

    console.log('=== Sync pipeline.md -> batch-input.tsv ===');
    console.log(ONLY_URL ? `📋 Pipeline pending: ${allPending.length} entries, 1 selected with --url` : `📋 Pipeline pending: ${queueable.length} entries`);
    console.log(`⏭️  Already queued/processed: ${queueable.length - newRows.length}`);
    droppedNotice();
    console.log(`➕ New entries to add: ${newRows.length}`);
    for (const e of newRows) {
      const label = e.company ? ` (${e.company})` : '';
      console.log(`   ${e.url}${label}`);
    }

    if (DRY_RUN) {
      // Print where a real run would write. The defaults depend on which root
      // the install resolved (data root vs checkout), and that difference is the
      // one a dry run cannot otherwise show: it exits before touching either file.
      console.log(`(dry-run — no changes written; would append to ${relative(process.cwd(), INPUT_FILE) || INPUT_FILE})`);
      process.exit(0);
    }

    if (!existsSync(INPUT_FILE)) {
      mkdirSync(dirname(INPUT_FILE), { recursive: true });
      if (seedInputText !== null) {
        writeFileSync(INPUT_FILE, seedInputText);
      } else {
        writeFileSync(INPUT_FILE, `# batch-input.tsv — generated by sync-batch-input.mjs\n# id<tab>url<tab>source<tab>notes\n`);
      }
    }

    const existing = readFileSync(INPUT_FILE, 'utf-8');
    const lead = existing && !existing.endsWith('\n') ? '\n' : '';
    appendFileSync(INPUT_FILE, lead + newRows.map((e) => e.row).join('\n') + '\n');

    console.log(`✅ ${newRows.length} entries appended to ${relative(process.cwd(), INPUT_FILE) || INPUT_FILE}`);
    console.log('   Run `./batch/batch-runner.sh` to evaluate them.');
  } finally {
    release();
    process.off('exit', release);
  }
}
