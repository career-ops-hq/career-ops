#!/usr/bin/env node

/**
 * check-liveness.mjs — Playwright job link liveness checker
 *
 * Tests whether job posting URLs are still active or have expired.
 * A verdict says whether the posting is still listed, never whether an
 * application to it is alive: an `active` posting can belong to a role that
 * already rejected the candidate. The Results line is followed by a scope
 * line that says so, and the run reads no candidacy evidence (#9028).
 * Uses the same detection logic as scan.md step 7.5.
 * Zero Claude API tokens. Two rungs: a free public-API check first
 * (liveness-api.mjs, no browser), then Playwright for everything else.
 *
 * An `expired` verdict is recorded back into data/scan-history.tsv as a
 * `skipped_expired` row, so a posting confirmed dead once stops resurfacing
 * (#3891). See recordExpiredVerdicts below for why that is default-on.
 *
 * Usage:
 *   node check-liveness.mjs <url1> [url2] ...
 *   node check-liveness.mjs --file urls.txt
 *
 * Exit code: 0 if all active, 1 if any expired or uncertain.
 * --uncertain-ok: 1 only if any expired or no browser could launch; uncertain postings alone exit 0.
 * --expired-ok: expired postings no longer fail the run (a sweep that closes them has done its job).
 */

import { readFile } from 'fs/promises';
import {
  checkUrlLivenessWithFallback,
  createHeadedPageProvider,
  newLivenessPage,
  createHostSpacer,
  takeSuppressedBlockCount,
  rejectPrivateOrInvalid,
  sleep,
} from './liveness-browser.mjs';
import { checkLivenessViaApi } from './liveness-api.mjs';
import { robotsAllows } from './robots-check.mjs';
import { planExpiredHistoryRows, pendingPipelineUrls, planPendingExpiry, trackerLivenessTargets, DEFAULT_TRACKER_STATUSES, planExpiredDiscards, postingClosedNote, DEFAULT_DISCARD_STATUSES, discardableExpiredUrls, trackerTargetLabel, livenessScopeLines } from './liveness-core.mjs';
import { appendToScanHistory, seenJobKey, atomicWriteFile, DATA_ROOT, PIPELINE_PATH, SCAN_HISTORY_PATH } from './scan.mjs';
import { mergeLivenessLog, parseLivenessLog } from './lib/posting-facts.mjs';
import { withPipelineLock } from './pipeline-lock.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { localToday } from './lib/local-today.mjs';
import { existsSync, lstatSync, mkdirSync, readFileSync, statSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { flagValue, hasFlag, validateFlags } from './lib/cli-flags.mjs';
import { execFileSync } from 'child_process';
import { createHash } from 'crypto';
import { getCareerOpsRoot, resolveTrackerPath } from './path-resolver.mjs';
import { loadCanonicalStates } from './tracker-utils.mjs';
import { browserLaunchOptions } from './lib/browser-launch.mjs';
import { playwrightInstallHint } from './lib/playwright-install-hint.mjs';

const USAGE = `Usage:
  node check-liveness.mjs [--no-fallback] [--throttle[=ms]] [--no-record] <url1> [url2] ...
  node check-liveness.mjs [--no-fallback] [--throttle[=ms]] [--no-record] --file urls.txt
  node check-liveness.mjs --tracker [--status=Evaluated,Applied]   # postings of tracker rows in these statuses
  node check-liveness.mjs --tracker --discard-expired [--apply]    # dry-run move expired Evaluated rows to Discarded; --apply writes
  node check-liveness.mjs --pipeline [--discard-expired [--apply]] # open Pending rows of data/pipeline.md; --apply closes expired ones ([x])
  node check-liveness.mjs --no-record             # check only; write nothing to scan-history
  node check-liveness.mjs --uncertain-ok ...      # exit 0 when postings are only uncertain; any expired, or no browser, still exits 1
  node check-liveness.mjs --expired-ok ...        # exit 0 when postings are expired; a sweep that closes them has done its job
  node check-liveness.mjs --help                  # print this usage block and exit
  node check-liveness.mjs -h                      # alias for --help`;

const KNOWN_FLAGS = [
  '--no-fallback', '--throttle', '--no-record', '--file', '--tracker', '--pipeline', '--status',
  '--discard-expired', '--apply', '--uncertain-ok', '--expired-ok', '--help', '-h',
];

/**
 * The run's exit code from its verdict counts. An uncertain posting fails the
 * run unless `uncertainOk`: a scheduled sweep always meets some pages it cannot
 * read, and that is not a failed sweep. An expired posting fails the run unless
 * `expiredOk`: a sweep that closes expired postings reports them as its result.
 * A browser that would not launch fails the run whatever the flags say.
 *
 * @param {{ expired: number, uncertain: number, browserUnavailable?: number }} counts
 * @param {{ uncertainOk?: boolean, expiredOk?: boolean }} [opts]
 * @returns {0 | 1}
 */
export function livenessExitCode({ expired, uncertain, browserUnavailable = 0 }, { uncertainOk = false, expiredOk = false } = {}) {
  if (browserUnavailable > 0) return 1;
  if (expired > 0 && !expiredOk) return 1;
  if (uncertain > 0 && !uncertainOk) return 1;
  return 0;
}

/**
 * `--throttle` alone means the 5000ms default. `--throttle 1000` and
 * `--throttle=1000` both mean 1000. A non-numeric equals value stays on the
 * default rather than becoming a URL to check.
 *
 * @param {string[]} args
 * @returns {number}
 */
function throttleBaseMsFrom(args) {
  if (!hasFlag(args, '--throttle')) return 0;
  const eq = args.find((a) => typeof a === 'string' && a.startsWith('--throttle='));
  const raw = eq !== undefined ? eq.slice('--throttle='.length) : (() => {
    const idx = args.indexOf('--throttle');
    const next = idx === -1 ? undefined : args[idx + 1];
    return typeof next === 'string' && /^\d+$/.test(next) ? next : undefined;
  })();
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 5000;
}

/**
 * Tokens that are not flags and not a flag's operand. Those are the URLs.
 * `--dry-run` is not a flag this script accepts, so it never reaches here:
 * validateFlags rejects it first. A numeric `--throttle` operand is not a URL.
 *
 * @param {string[]} args
 * @returns {string[]}
 */
function urlPositionals(args) {
  const skip = new Set();
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (typeof a !== 'string') continue;
    if (a.startsWith('--file=') || a.startsWith('--status=') || a.startsWith('--throttle=')) {
      skip.add(i);
      continue;
    }
    if (a === '--file' || a === '--status') {
      skip.add(i);
      if (args[i + 1] !== undefined) skip.add(i + 1);
      continue;
    }
    if (a === '--throttle') {
      skip.add(i);
      const next = args[i + 1];
      if (typeof next === 'string' && /^\d+$/.test(next)) skip.add(i + 1);
      continue;
    }
    if (a === '-h' || a.startsWith('--')) skip.add(i);
  }
  return args.filter((_, i) => !skip.has(i));
}

/**
 * Is this run allowed to record its verdicts?
 *
 * Default-ON, opt-OUT. An opt-IN flag would be the bug wearing a fix: the
 * scheduled routines pass no flags, so a gated recording never runs from the
 * one caller that produces most of these verdicts — which is precisely how the
 * expensive `expired` result came to be computed and discarded (#3891).
 * `--no-record` covers the real need for the opposite: a read-only spot check
 * that leaves no trace.
 *
 * @param {string[]} args - process.argv.slice(2).
 * @returns {boolean}
 */
export function recordingEnabled(args = []) {
  return !args.includes('--no-record');
}

/**
 * Write the run's `expired` verdicts into data/scan-history.tsv.
 *
 * Everything about WHICH rows get written is decided by planExpiredHistoryRows
 * (only expired, only URLs the history knows, once each); this is the effect.
 * A history file that does not exist yet means no URL is known, so there is
 * nothing to retire and nothing to create.
 *
 * The row is stamped with localToday(), like every other scan-history writer:
 * a UTC day is the wrong day for most of the world for part of every day.
 *
 * The read and the append share ONE critical section. What to append is decided
 * by what the file already says, so reading outside the lock is a check-then-act:
 * a scanner appending the same `skipped_expired` row in between would leave two
 * death certificates for one posting. The lock is not reentrant, hence
 * `alreadyLocked` on the append rather than a second acquisition.
 *
 * @param {{url: string, result: string}[]} verdicts
 * @returns {Promise<number>} How many rows were written.
 */
export async function recordExpiredVerdicts(verdicts) {
  // This one check is deliberately OUTSIDE the lock, unlike the read below.
  // No history means no URL is known, so there is nothing to retire and no
  // reason to pay for a lock — and locking it would buy nothing, because the
  // scenario it looks like it prevents is not preventable. A scanner that
  // creates the file and surfaces this URL a microsecond after the check is
  // indistinguishable from one that does it a second after the whole function
  // returns: either way the posting was discovered after the verdict, and the
  // next sweep is what covers it. (The file is created by atomicWriteFile,
  // which renames into place, so this can never see a half-written history.)
  if (!existsSync(SCAN_HISTORY_PATH)) return 0;
  return withPipelineLock(SCAN_HISTORY_PATH, async () => {
    const rows = planExpiredHistoryRows(
      readFileSync(SCAN_HISTORY_PATH, 'utf-8'),
      verdicts,
      seenJobKey,
    );
    // The writer drops an alias when another spelling of that posting already
    // has a pinning skipped_expired row. The number below is rows that landed.
    if (rows.length > 0) return await appendToScanHistory(rows, localToday(), 'skipped_expired', { alreadyLocked: true });
    return 0;
  });
}

/**
 * Local wall time with its UTC offset, YYYY-MM-DDTHH:MM:SS+HH:MM: when one
 * verdict was observed. The offset keeps the order right across a DST change
 * or a move to another time zone; the first ten characters stay the local day.
 */
export function localStamp(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  const off = -now.getTimezoneOffset();
  const zone = `${off < 0 ? '-' : '+'}${p(Math.floor(Math.abs(off) / 60))}:${p(Math.abs(off) % 60)}`;
  return `${localToday(now)}T${p(now.getHours())}:${p(now.getMinutes())}:${p(now.getSeconds())}${zone}`;
}

export const LIVENESS_LOG_PATH = process.env.CAREER_OPS_LIVENESS_LOG || join(DATA_ROOT, 'data', 'liveness-checks.tsv');

/**
 * Record each verdict with the time it was observed, so the Today page can
 * show when a posting was last checked. A conclusive verdict (open or closed)
 * is the answer. An uncertain or unreadable verdict is kept with its code only
 * while the posting has no conclusive answer, so the card can say the check
 * could not tell rather than "Not checked" (#8824); it never replaces a
 * conclusive one. See lib/posting-facts.mjs.
 *
 * @param {{url: string, result: string, code?: string, checkedAt?: string}[]} verdicts
 * @returns {Promise<number>} conclusive verdicts applied
 */
export async function recordLivenessChecks(verdicts) {
  mkdirSync(dirname(LIVENESS_LOG_PATH), { recursive: true });
  return withPipelineLock(LIVENESS_LOG_PATH, async () => {
    const before = existsSync(LIVENESS_LOG_PATH) ? readFileSync(LIVENESS_LOG_PATH, 'utf-8') : '';
    const day = localToday();
    const after = mergeLivenessLog(before, verdicts, day);
    const touched = [...parseLivenessLog(after).values()].filter((v) => v.day === day && v.result !== 'uncertain').length;
    if (after !== before) atomicWriteFile(LIVENESS_LOG_PATH, after);
    return touched;
  });
}

// A --tracker or --pipeline sweep walks every Evaluated or Pending posting, so
// it spaces repeat browser visits to one host. --file and URL arguments keep
// the old default.
const SWEEP_THROTTLE_MS = 5000;

export function sweepThrottleBaseMs(args) {
  const given = throttleBaseMsFrom(args);
  if (given) return given;
  return args.includes('--tracker') || args.includes('--pipeline') ? SWEEP_THROTTLE_MS : 0;
}

const CODE_ROOT = dirname(fileURLToPath(import.meta.url));
// The canonical states, so a sweep can read a state a Status cell names behind
// its date (`Evaluated 2026-12-01, Rejected`) instead of the one in front of it.
const STATES_FILE = join(CODE_ROOT, 'templates/states.yml');

function runSetStatus(args, trackerPath) {
  try {
    return JSON.parse(execFileSync(process.execPath, [join(CODE_ROOT, 'set-status.mjs'), ...args], {
      encoding: 'utf-8',
      env: { ...process.env, CAREER_OPS_TRACKER: trackerPath },
      stdio: ['ignore', 'pipe', 'pipe'],
    }));
  } catch (err) {
    try {
      return JSON.parse(err.stdout);
    } catch {
      return { error: (typeof err.stderr === 'string' && err.stderr.trim()) || err.message };
    }
  }
}

/**
 * Move planned rows to Discarded through set-status.mjs (locked atomic write).
 * Dry-run when apply is false: resolve only, write nothing.
 *
 * The liveness sweep can take minutes, so each row is planned again against
 * the tracker as it is now, and set-status refuses the write under its lock
 * if the tracker changed after that re-plan.
 *
 * @param {{num: number, company: string, role: string, status: string, url: string}[]} rows
 * @param {{apply: boolean, note: string, trackerPath: string, reportsRoot: string}} options
 * @returns {{num: number, company: string, role: string, url: string, changed: boolean, dryRun: boolean, error?: string, skipped?: string}[]}
 */
export function discardExpiredRows(rows, { apply, note, trackerPath, reportsRoot, states }) {
  return rows.map((row) => {
    const base = { num: row.num, company: row.company, role: row.role, url: row.url, changed: false, dryRun: !apply };
    const current = readFileSync(trackerPath, 'utf-8');
    if (!planExpiredDiscards(current, [row.url], { reportsRoot, states }).some((r) => r.num === row.num)) {
      return { ...base, skipped: 'no longer Evaluated with this posting' };
    }
    const args = ['--row', String(row.num), 'Discarded', '--note', note, '--json',
      '--expect-tracker', createHash('sha256').update(current, 'utf8').digest('hex')];
    if (!apply) args.push('--dry-run');
    const out = runSetStatus(args, trackerPath);
    if (out.error) return { ...base, error: out.error };
    return { ...base, changed: Boolean(out.changed), dryRun: Boolean(out.dryRun) || !apply };
  });
}

/**
 * True only for a path that does not exist. existsSync also says false for
 * EACCES and a dangling symlink, and Windows reports ENOENT for a path below a
 * regular file, so the nearest existing entry must be a directory.
 */
function isAbsent(path) {
  for (let entry = path; ; entry = dirname(entry)) {
    try {
      lstatSync(entry);
      try {
        return entry !== path && statSync(entry).isDirectory();
      } catch {
        return false; // the entry is there and its target is not
      }
    } catch (error) {
      if (error.code !== 'ENOENT') return false;
      if (dirname(entry) === entry) return true;
    }
  }
}

async function main() {
  const args = process.argv.slice(2);

  // Unknown flags used to survive into the URL list: `--dry-run --file urls.txt`
  // checked three strings and never opened the file, and `--help` ran before
  // that filter so `--help --bogus` exited 0. validateFlags rejects the unknown
  // flag first, then prints help. --throttle's operand is optional (bare
  // `--throttle` is the 5000ms default), and --status keeps the message the
  // status-flag test locks, so the missing-operand check stays here rather
  // than in requireOperand. See tests/validate-flags-value-operand.test.mjs.
  validateFlags(args, KNOWN_FLAGS, USAGE, {
    valueFlags: ['--file', '--status', '--throttle'],
  });

  if (hasFlag(args, '--file')) {
    const filePath = flagValue(args, '--file');
    if (typeof filePath !== 'string' || !filePath.trim() || filePath.startsWith('--')) {
      console.error('Error: --file requires a value');
      process.exit(1);
    }
  }

  // Portals like pracuj.pl serve a Cloudflare anti-bot wall to headless Chromium.
  // On a challenge we retry once in a headed browser (which clears it); pass
  // --no-fallback to stay fully headless (e.g. on a machine with no display).
  const noFallback = args.includes('--no-fallback');
  // --throttle, --throttle <ms>, or --throttle=<ms>: wait base..2*base ms
  // (jittered) between browser checks of the same host (createHostSpacer in
  // liveness-browser.mjs) to stay under rate-based WAF limits. pracuj.pl's
  // Cloudflare flags the session after ~2 rapid hits, so a bulk run needs
  // spacing. Bare --throttle uses a 5000ms base. The space form used to be
  // ignored (the number was checked as a URL) and the base stayed 5000.
  const throttleBaseMs = sweepThrottleBaseMs(args);
  const record = recordingEnabled(args);
  // `--status Rejected` as well as `--status=Rejected`. Only the `=` form was
  // read, so the space form, and any `--status` with no value, fell back to
  // the default statuses without a word, and `--discard-expired --apply`
  // then rewrote Evaluated and Applied rows the user never asked about.
  // A --status with no value is a usage error (the hasFlag + flagValue
  // pairing lib/cli-flags.mjs documents for this).
  const statusGiven = hasFlag(args, '--status');
  const statusValue = statusGiven ? flagValue(args, '--status') : undefined;
  if (statusGiven && (typeof statusValue !== 'string' || !statusValue.trim() || statusValue.startsWith('--'))) {
    console.error('--status needs a value, e.g. --status=Evaluated,Applied');
    process.exitCode = 1;
    return;
  }
  const fromTracker = args.includes('--tracker');
  const fromPipeline = args.includes('--pipeline');
  const discardExpired = args.includes('--discard-expired');
  const applyDiscards = args.includes('--apply');
  const positional = urlPositionals(args);

  if (discardExpired && !fromTracker && !fromPipeline) {
    console.error('--discard-expired requires --tracker or --pipeline.');
    process.exitCode = 1;
    return;
  }

  if (positional.length === 0 && !fromTracker && !fromPipeline && !hasFlag(args, '--file')) {
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }

  let urls;
  const labels = new Map();
  let trackerPath = null;
  let trackerText = null;
  let states = null;
  let reportsRoot = null;
  if (fromTracker) {
    const root = getCareerOpsRoot();
    trackerPath = resolveTrackerPath(root);
    // The resolver falls back to the legacy path when it cannot read the default one; report that error instead.
    const defaultTracker = join(root, 'data/applications.md');
    if (isAbsent(trackerPath) && !process.env.CAREER_OPS_TRACKER?.trim() && !isAbsent(defaultTracker)) trackerPath = defaultTracker;
    reportsRoot = join(root, 'reports');
    const hasTracker = !isAbsent(trackerPath);
    if (!hasTracker && !fromPipeline) {
      console.error(`No tracker at ${trackerPath}. Evaluate a role first.`);
      process.exitCode = 1;
      return;
    }
    // A new install has a pipeline before its first evaluation; sweep that alone.
    if (!hasTracker) console.log(`No tracker at ${trackerPath} yet: checking the pipeline only.`);
    trackerText = hasTracker ? readFileSync(trackerPath, 'utf-8') : '';
    states = loadCanonicalStates(STATES_FILE);
    const statuses = statusGiven ? statusValue.split(',').map((s) => s.trim()).filter(Boolean) : DEFAULT_TRACKER_STATUSES;
    const { targets, noUrl, superseded } = trackerLivenessTargets(trackerText, { statuses, reportsRoot, states });
    console.log(`Tracker rows with status ${statuses.join(' or ')}: ${targets.length} with a posting URL${noUrl.length ? `, ${noUrl.length} without (${noUrl.map((n) => `#${n}`).join(' ')})` : ''}`);
    if (superseded.length) {
      console.log(`Skipped ${superseded.length} row(s) whose Status names another state after its date (${superseded.map((n) => `#${n}`).join(' ')}).`);
    }
    for (const t of targets) labels.set(t.url, trackerTargetLabel(t));
    urls = targets.map((t) => t.url);
  }
  // No pipeline exists until a scan finds an offer; the tracker sweep must not wait for it.
  const skipPipeline = fromPipeline && fromTracker && existsSync(trackerPath) && isAbsent(PIPELINE_PATH);
  if (skipPipeline) console.log(`No pipeline at ${PIPELINE_PATH} yet: checking the tracker only.`);
  if (fromPipeline && !skipPipeline) {
    if (!existsSync(PIPELINE_PATH)) {
      console.error(`No pipeline at ${PIPELINE_PATH}.`);
      process.exitCode = 1;
      return;
    }
    const pending = pendingPipelineUrls(readFileSync(PIPELINE_PATH, 'utf-8'));
    console.log(`Pending pipeline rows with a posting URL: ${pending.length}`);
    urls = [...new Set([...(urls ?? []), ...pending])];
  }
  if (!fromTracker && !fromPipeline && hasFlag(args, '--file')) {
    const text = await readFile(flagValue(args, '--file'), 'utf-8');
    urls = text.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'));
  } else if (!fromTracker && !fromPipeline) {
    urls = positional;
  }

  const notes = [
    noFallback ? null : 'headed fallback on challenge',
    throttleBaseMs ? `throttle ~${throttleBaseMs / 1000}-${(throttleBaseMs * 2) / 1000}s` : null,
    record ? null : 'no-record',
  ].filter(Boolean);
  console.log(`Checking ${urls.length} URL(s)...${notes.length ? ` (${notes.join(', ')})` : ''}\n`);

  // Lazy browser: the API rung resolves ATS postings with no browser at all, so we
  // only launch Playwright if a URL actually needs the fallback.
  let browser = null, page = null, headed = null;
  async function ensureBrowser() {
    if (browser) return;
    const { chromium } = await import('./lib/hardened-chromium.mjs');
    const launched = await chromium.launch(browserLaunchOptions({ headless: true }));
    try {
      page = await newLivenessPage(launched);
      headed = noFallback ? null : createHeadedPageProvider(chromium);
    } catch (err) {
      // Never leave a launched process behind when setup fails half way.
      await launched.close().catch(() => {});
      throw err;
    }
    browser = launched;
  }

  let active = 0, expired = 0, uncertain = 0, viaApi = 0, browserUnavailable = 0;
  const verdicts = [];
  // --throttle spaces repeat browser visits to the same host; the API rung is
  // cheap and not WAF-rate-limited, so it never waits.
  const spacer = createHostSpacer(throttleBaseMs);
  // An Ashby board answers for every posting under its org: fetch each board
  // once per run, not once per posting.
  const boardCache = new Map();

  // Sequential — project rule: never Playwright in parallel
  for (let i = 0; i < urls.length; i++) {
    const url = urls[i];
    let result, reason, code;

    // Rung 1: zero-token ATS API check. A conclusive active/expired wins; otherwise fall through.
    const api = await checkLivenessViaApi(url, { boardCache });
    const guard = api ? null : rejectPrivateOrInvalid(url);
    if (api) {
      ({ result, reason, code } = api);
      viaApi++;
    } else if (guard) {
      ({ reason, code } = guard);
      result = 'uncertain';
    } else {
      // Rung 2: Playwright — handles non-ATS pages and inconclusive API results.
      // A browser that will not launch (missing binaries after a Playwright
      // update, no display) must not end the batch: every URL after it would
      // lose its verdict, including API-checkable ATS URLs that never needed
      // the browser. Report the URLs that needed it as uncertain with the
      // install hint and keep going; the exit code still reflects that they
      // were not confirmed.
      try {
        await ensureBrowser();
        const wait = spacer.waitBefore(url);
        if (wait) await sleep(wait);
        const getHeadedPage = headed ? () => headed.get() : undefined;
        try {
          ({ result, reason, code } = await checkUrlLivenessWithFallback(page, url, { getHeadedPage, robotsGate: robotsAllows }));
        } finally {
          // A failed visit counts too: that is when a WAF is most likely involved.
          spacer.visited(url);
        }
      } catch (err) {
        result = 'uncertain';
        code = 'browser_unavailable';
        if (!browser) browserUnavailable++; // never launched, unlike one page that failed
        const fix = err?.code === 'ERR_MODULE_NOT_FOUND' ? 'run `npm install`' : playwrightInstallHint();
        reason = `browser unavailable (${String(err?.message ?? err).split('\n')[0]}); ${fix}, and re-run`;
      }
    }

    const icon = { active: '✅', expired: '❌', uncertain: '⚠️' }[result];
    console.log(`${icon} ${result.padEnd(10)} ${api ? '(api) ' : '      '}${labels.has(url) ? `${labels.get(url)}  ` : ''}${url}`);
    if (result !== 'active') console.log(`           ${reason}`);
    if (result === 'active') active++;
    else if (result === 'expired') expired++;
    else uncertain++;
    verdicts.push({ url, result, code, checkedAt: localStamp() });
  }

  if (headed) await headed.close();
  if (browser) await browser.close();

  console.log(`\nResults: ${active} active  ${expired} expired  ${uncertain} uncertain  (${viaApi} via API, no browser)`);
  // After the Results line, never between a verdict and its reason:
  // batch-runner.sh reads `^Results: ` and the line after `❌ expired`.
  for (const line of livenessScopeLines({ fromTracker })) console.log(line);
  const quietBlocks = takeSuppressedBlockCount();
  if (quietBlocks) console.log(`(${quietBlocks} tracker/analytics requests skipped: their host had no usable address, e.g. a DNS ad-blocker; not counted against any posting)`);

  // Close the loop: the verdict is the expensive part of this run and it used
  // to die with the process. `--no-record` leaves no trace, so the write is
  // skipped entirely rather than computed and thrown away.
  if (record) {
    const recorded = await recordExpiredVerdicts(verdicts);
    if (recorded > 0) console.log(`Recorded ${recorded} expired posting(s) in ${SCAN_HISTORY_PATH}`);
    try {
      await recordLivenessChecks(verdicts);
    } catch (err) {
      console.error(`Could not write ${LIVENESS_LOG_PATH}: ${err?.message ?? err}`);
    }
  }

  if (discardExpired) {
    // Only closure EVIDENCE closes a row. An `insufficient_content` verdict
    // means the page could not be read, whether it arrives as `uncertain` or,
    // from an older verdict, as `expired`, and this path writes Discarded to
    // the tracker — see isClosureEvidence().
    const { closed: expiredUrls, unreadable } = discardableExpiredUrls(verdicts);
    if (unreadable.length > 0) {
      console.log(`\nDiscard expired: ${unreadable.length} page(s) could not be read and were left as they are `
        + '(an unreadable page is unconfirmed, not closed):');
      for (const url of unreadable) console.log(`  · ${url}`);
    }
    const note = postingClosedNote(localToday());
    if (fromPipeline && !skipPipeline) {
      const pipelineMode = applyDiscards ? 'apply' : 'dry-run';
      const wasPending = new Set(pendingPipelineUrls(readFileSync(PIPELINE_PATH, 'utf-8')));
      const closing = expiredUrls.filter((u) => wasPending.has(u));
      if (applyDiscards && closing.length > 0) {
        // Re-read under the lock: the sweep takes minutes and a scan may have appended since.
        const closed = await withPipelineLock(PIPELINE_PATH, async () => {
          const plan = planPendingExpiry(readFileSync(PIPELINE_PATH, 'utf-8'), closing, localToday());
          if (plan.closed.length > 0) atomicWriteFile(PIPELINE_PATH, plan.text);
          return plan.closed;
        });
        // Report the rows the write closed, not the plan: a row skipped or
        // moved during the sweep is left as it is, and is not listed.
        const closedSet = new Set(closed);
        console.log(`\nClose expired pending (${pipelineMode}): ${closed.length} pipeline row(s)`);
        for (const u of closing) if (closedSet.has(u)) console.log(`  ✅ ${u}`);
        const unchanged = closing.filter((u) => !closedSet.has(u));
        if (unchanged.length) {
          console.log(`  ${unchanged.length} no longer an open Pending row, left unchanged:`);
          for (const u of unchanged) console.log(`  · ${u}`);
        }
      } else {
        console.log(`\nClose expired pending (${pipelineMode}): ${closing.length} pipeline row(s)`);
        for (const u of closing) console.log(`  · ${u}`);
        if (closing.length > 0) console.log('Re-run with --apply to write.');
      }
    }
    const planned = fromTracker ? planExpiredDiscards(trackerText, expiredUrls, {
      statuses: DEFAULT_DISCARD_STATUSES,
      reportsRoot,
      states,
    }) : [];
    if (!fromTracker) {
      // pipeline-only run: tracker rows are not in scope
    } else if (planned.length === 0) {
      console.log('\nDiscard expired: no Evaluated rows matched an expired posting.');
    } else {
      const mode = applyDiscards ? 'apply' : 'dry-run';
      console.log(`\nDiscard expired (${mode}): ${planned.length} Evaluated row(s) → Discarded`);
      const results = discardExpiredRows(planned, { apply: applyDiscards, note, trackerPath, reportsRoot, states });
      for (const r of results) {
        if (r.skipped) {
          console.log(`  · #${r.num} ${r.company} · ${r.role} — skipped, ${r.skipped}`);
          continue;
        }
        if (r.error) {
          console.log(`  ❌ #${r.num} ${r.company} · ${r.role} — ${r.error}`);
          process.exitCode = 1;
          continue;
        }
        const verb = r.dryRun ? 'would discard' : (r.changed ? 'discarded' : 'already Discarded');
        console.log(`  ${r.dryRun ? '·' : '✅'} #${r.num} ${r.company} · ${r.role} — ${verb} (${note})`);
      }
      if (!applyDiscards) {
        console.log('Re-run with --apply to write. Uncertain and Applied rows are left alone.');
      }
    }
  }

  if (livenessExitCode({ expired, uncertain, browserUnavailable }, { uncertainOk: args.includes('--uncertain-ok'), expiredOk: args.includes('--expired-ok') })) process.exitCode = 1;
}

// Only run main() when invoked directly (`node check-liveness.mjs`), not when
// imported — the arg parsing above would otherwise read an importing test's argv.
if (isMainModule(import.meta.url)) {
  main().catch(err => {
    console.error('Fatal:', err.message);
    process.exitCode = 1;
  });
}
