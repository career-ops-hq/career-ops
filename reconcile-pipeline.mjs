#!/usr/bin/env node
/**
 * reconcile-pipeline.mjs — Sync pipeline.md "Pendientes" with batch-state.tsv
 *
 * THE PROBLEM
 * batch-runner.sh records every evaluated offer in batch/batch-state.tsv, but
 * it never writes back to data/pipeline.md. Offers processed via batch mode
 * therefore stay in the "Pendientes" section forever — the next scan and the
 * next `/career-ops pipeline` run both re-surface them, and they get evaluated
 * again (duplicate reports, duplicate tracker rows).
 *
 * WHAT THIS DOES
 * For each `completed` / `skipped` entry in batch-state.tsv whose URL is still
 * sitting in pipeline.md "Pendientes", move that line to "Procesadas" with its
 * report link, score and PDF flag.
 *
 * Idempotent: an entry already moved (no longer in Pendientes) is a no-op, and
 * an entry already present in Procesadas is dropped from Pendientes without a
 * second copy. Safe to run after every batch.
 *
 * --refilter (#9103) also replays the current portals.yml filters (and
 * data/blacklist.md) over every row still in Pendientes and drops the rows
 * they now reject. Opt-in, since a pending row can be one the user added by
 * hand; pair it with --dry-run to see the list first. A live run logs each
 * dropped row to data/discard.log (`{ISO8601}\t{url}\trefilter: {reason}`,
 * the format modes/pipeline.md describes) before it writes pipeline.md. A
 * second run with the same rules changes nothing.
 *
 * Run: node reconcile-pipeline.mjs [--dry-run] [--refilter] [--state <path>] [--pipeline <path>]
 */

import { readFileSync, existsSync, readdirSync, copyFileSync, lstatSync, realpathSync, statSync, appendFileSync, mkdirSync } from 'fs';
import { join, dirname, resolve, relative, isAbsolute, basename, sep } from 'path';
import { fileURLToPath } from 'url';
import { normalizeReportLink } from './tracker-links.mjs';
import { defaultPipelinePath, getCareerOpsRoot, pipelineOverride, resolvePipelinePath, resolveTrackerPath } from './path-resolver.mjs';
import { flagValue, validateFlags } from './lib/cli-flags.mjs';
import { withPipelineLock, LockTimeoutError } from './pipeline-lock.mjs';
import { canonicalLockPath } from './lib/lock-path.mjs';
import { writeFileAtomic, containedReportFile, reportUrlToken, resolveWorkspaceRoot, resolveWorkspaceRootFor, stripStatusDecoration } from './tracker-utils.mjs';
import { resolveColumns, parseTrackerRow } from './tracker-parse.mjs';
import { processedHeadingFor } from './lib/pipeline-sections.mjs';
import { entryPostingRef, formatPipelineRow, pipelineEntries, pipelineSection, unescapeMarkdownField } from './lib/pipeline-md.mjs';
import { isLossyPostingKey, normalizeUrl, stripTrackingParams } from './url-key.mjs';
import { entryPosting, parsePipelineEntry } from './lib/pipeline-md.mjs';

const CAREER_OPS = getCareerOpsRoot();
const CODEBASE_ROOT = dirname(fileURLToPath(import.meta.url));

const KNOWN_FLAGS = ['--dry-run', '--refilter', '--from-tracker', '--tracker', '--pipeline', '--state', '--help', '-h'];
const VALUE_FLAGS = ['--pipeline', '--state', '--tracker'];
const USAGE = `Usage: node reconcile-pipeline.mjs [--dry-run] [--refilter] [--from-tracker] [--tracker <path>] [--state <path>] [--pipeline <path>]
  Moves batch-processed offers out of pipeline.md "Pendientes" into "Procesadas".
  --from-tracker also moves pending offers whose posting URL is already a row
  of the applications tracker, using that row's report number, score and PDF
  flag (#5124). --tracker names the tracker file when it is not the workspace
  default.
  --refilter also drops pending offers that the current portals.yml filters
  (title_filter, location_filter, data/blacklist.md) now reject, and logs
  each one to data/discard.log.`;

// An unrecognized flag (typo'd --dry-run, say) used to be silently ignored
// and fall through to a LIVE run that writes pipeline.md — the caller
// believed they were in dry-run mode and were not. Fail fast instead.
const args = process.argv.slice(2);
validateFlags(args, KNOWN_FLAGS, USAGE, { valueFlags: VALUE_FLAGS, requireOperand: true });

const DRY_RUN = args.includes('--dry-run');
const REFILTER = args.includes('--refilter');
const FROM_TRACKER = args.includes('--from-tracker');

// Pipeline writes stay inside the data root. Batch state can also live in the
// code checkout, where batch-runner.sh keeps it under batch/.
// Symlinks are resolved first (realpathSync) so an in-repo symlink cannot
// smuggle the real target outside the tree past a purely lexical check.
function resolveInsideRepo(inputPath, fallbackPath, flag, roots = [CAREER_OPS]) {
  const abs = resolve(inputPath || fallbackPath);
  let repoRoots, targetReal;
  try {
    repoRoots = roots.map(root => realpathSync(root));
    // The target may not exist yet (a fresh --pipeline path, or data/ itself
    // missing in an empty data root); resolve its nearest existing ancestor so
    // the symlink-resolved boundary check still applies.
    let existing = abs;
    while (!existsSync(existing) && dirname(existing) !== existing) existing = dirname(existing);
    targetReal = realpathSync(existing);
  } catch {
    console.error(`Invalid ${flag}: cannot resolve path (${abs})`);
    process.exit(1);
  }
  if (!repoRoots.some(root => {
    const rel = relative(root, targetReal);
    return !rel.startsWith('..') && !isAbsolute(rel);
  })) {
    console.error(`Invalid ${flag}: path must stay inside the repository (${abs})`);
    process.exit(1);
  }
  // Reject a directory target early — otherwise readFileSync/copyFileSync would
  // throw an unhandled EISDIR later instead of failing with a clear message.
  if (existsSync(abs) && statSync(abs).isDirectory()) {
    console.error(`Invalid ${flag}: expected a file, not a directory (${abs})`);
    process.exit(1);
  }
  return abs;
}

// CAREER_OPS_PIPELINE is the user's own lane configuration, which doctor.mjs
// accepts outside the data root; only a --pipeline flag is held inside it.
const pipelineFlag = flagValue(args, '--pipeline');
const PIPELINE_FILE = !pipelineFlag && pipelineOverride()
  ? resolvePipelinePath(CAREER_OPS)
  : resolveInsideRepo(pipelineFlag, defaultPipelinePath(CAREER_OPS), '--pipeline');
const STATE_FILE = resolveInsideRepo(flagValue(args, '--state'), join(CODEBASE_ROOT, 'batch/batch-state.tsv'), '--state', [CODEBASE_ROOT, CAREER_OPS]);
const REPORTS_DIR = join(CAREER_OPS, 'reports');

// ---- guards ----
if (!existsSync(STATE_FILE) && !REFILTER && !FROM_TRACKER) {
  console.log('No batch-state.tsv found — nothing to reconcile.');
  process.exit(0);
}
if (!existsSync(PIPELINE_FILE)) {
  console.log('No pipeline.md found — nothing to reconcile.');
  process.exit(0);
}

// A symlinked inbox (a lane file linked in) is written at its target: renaming
// over the link would swap it for a copy and leave the inbox stale. Report links
// are relative to that target, with the data root resolved the same way.
// reconcile() calls this under the lock, so the read, the backup and the write
// all use the target the link names at that moment, even if it was retargeted
// after startup.
function inboxTarget() {
  const isLink = lstatSync(PIPELINE_FILE).isSymbolicLink();
  return {
    target: isLink ? realpathSync(PIPELINE_FILE) : PIPELINE_FILE,
    linkRoot: isLink ? realpathSync(CAREER_OPS) : CAREER_OPS,
  };
}

// Loaded only on --refilter: it pulls in scan.mjs and reads portals.yml.
let refilter = null;
if (REFILTER) {
  const { loadPendingRefilter } = await import('./lib/pipeline-refilter.mjs');
  const { PORTALS_PATH } = await import('./scan.mjs');
  if (!existsSync(PORTALS_PATH)) {
    console.error(`❌ --refilter needs portals.yml, not found at ${PORTALS_PATH}. Nothing was changed.`);
    process.exit(1);
  }
  refilter = loadPendingRefilter(PORTALS_PATH);
}
// A live --refilter logs what it drops, as every other discard does.
const DISCARD_LOG = join(CAREER_OPS, 'data', 'discard.log');
const discardLogLine = REFILTER && !DRY_RUN ? (await import('./prescore.mjs')).discardLogLine : null;

// ---- tracker source (#5124) ----
// An evaluation that runs outside batch mode (oferta, or a subagent's merged
// report) writes the applications tracker and never touches pipeline.md, so the
// offer stays in Pendientes and the next scan re-surfaces it. --from-tracker
// reads the tracker and moves a pending row whose canonical posting URL matches
// a tracker row, carrying that row's report, score and PDF flag. A row whose
// role disagrees with the tracker's is listed, never moved: one URL re-posted
// under another title is not the application the tracker row records.
const TRACKER = new Map(); // url key -> { num, role, score, pdf, report }
// The workspace the tracker's Report links are relative to: the tracker's own
// folder for a root-level tracker, its parent for data/applications.md.
let TRACKER_ROOT = null;
if (FROM_TRACKER) {
  const trackerFlag = flagValue(args, '--tracker');
  const TRACKER_FILE = trackerFlag
    ? resolveInsideRepo(trackerFlag, join(CAREER_OPS, 'data', 'applications.md'), '--tracker')
    : resolveTrackerPath(CAREER_OPS);
  if (!existsSync(TRACKER_FILE)) {
    console.error(`\u274c --from-tracker needs the applications tracker, not found at ${TRACKER_FILE}. Nothing was changed.`);
    process.exit(1);
  }
  // The LOGICAL workspace, not the realpathed one: a workspace that symlinks its
  // data/ directory keeps reports/ in the checkout, and resolveTrackerPath() has
  // already realpathed the tracker by the time it gets here.
  TRACKER_ROOT = trackerFlag ? resolveWorkspaceRoot(resolve(trackerFlag)) : resolveWorkspaceRootFor(CAREER_OPS);
  const lines = readFileSync(TRACKER_FILE, 'utf-8').split(/\r?\n/);
  // The tracker's own column map, not a hand-rolled one: the default nine-column
  // tracker has no URL cell at all, `Via` is the agency that referred the
  // candidate and never the posting, and a reordered or localized header has to
  // read the way it does for merge-tracker.mjs and dedup-tracker.mjs.
  const columns = resolveColumns(lines);
  let namedUrl = 0;
  for (const line of lines) {
    const row = parseTrackerRow(line, columns);
    if (!row || !(row.num > 0)) continue;
    // The posting URL is the URL cell when the tracker has one (merge-tracker
    // --migrate-urls adds it), and otherwise the URL the row's own report header
    // names. A `Via` agency name never passes this check.
    let url = /^https?:\/\//i.test(String(row.url ?? '')) ? String(row.url) : '';
    if (!url) url = reportUrlToken(containedReportFile(row.report, TRACKER_ROOT));
    if (!/^https?:\/\//i.test(url)) continue;
    namedUrl += 1;
    const key = normalizeUrl(url) || url;
    // The first row wins: a re-evaluation appends below it, and the oldest row
    // is the application this pending offer became.
    if (!TRACKER.has(key)) {
      TRACKER.set(key, {
        num: row.num,
        role: row.role || '',
        score: row.score || '',
        pdf: row.pdf || '',
        report: row.report || '',
        status: row.status || '',
      });
    }
  }
  if (namedUrl === 0) {
    console.warn(`\u26a0\ufe0f  no row of ${TRACKER_FILE} names a posting URL, so no pending row can be matched to it (merge-tracker.mjs --migrate-urls adds a URL column; a row whose report is on disk is matched through the report's **URL:** header).`);
  }
}

// ---- parse batch-state.tsv ----
// columns: id  url  status  started_at  completed_at  report_num  score  error  retries
const DONE = new Map(); // url key -> { reportNum, score }
// sync-batch-input.mjs records new URL(raw).href, which lowercases the host and
// adds a bare origin's trailing slash, so the state file need not spell a URL the
// way pipeline.md does. Compare keys, or the offer stays Pending for good. A
// local:jds/ row has no key, so it compares as written. Lossy keys can name
// several postings (notably hash routes); href preserves their full identity
// while still matching the host case and origin slash recorded by the batch.
// Only known outer tracking params are spelling aliases; unknown fragment
// contents and functional query params must retain their posting identity.
const urlKey = (url) => isLossyPostingKey(url) ? new URL(stripTrackingParams(url)).href : normalizeUrl(url) || url;
for (const line of existsSync(STATE_FILE) ? readFileSync(STATE_FILE, 'utf-8').split(/\r?\n/) : []) {
  if (!line.trim() || line.startsWith('id\t')) continue;
  const c = line.split('\t');
  if (c.length < 7) continue;
  const [, url, status, , , reportNum, score, error] = c;
  // "completed" and "skipped" (below --min-score) both produced a report. A
  // dealbreaker skip (batch-prompt.md Step 1.6) is finished without one: its
  // SKIP tracker row is the record.
  if (status !== 'completed' && status !== 'skipped') continue;
  if (!url || !url.trim()) continue;
  const dealbreaker = status === 'skipped' && (error || '').startsWith('dealbreaker:');
  DONE.set(urlKey(url.trim()), { reportNum: (reportNum || '').trim(), score: (score || '').trim(), dealbreaker });
}

if (DONE.size === 0 && !REFILTER && !FROM_TRACKER) {
  console.log('No completed batch entries in batch-state.tsv — nothing to reconcile.');
  process.exit(0);
}

// ---- report lookup ----
let reportFiles = [];
try { reportFiles = readdirSync(REPORTS_DIR).filter(f => f.endsWith('.md')); } catch { /* no reports dir */ }

function findReportFile(reportNum) {
  if (!reportNum || reportNum === '-') return null;
  const n = parseInt(reportNum, 10);
  if (Number.isNaN(n)) return null;
  return reportFiles.find(f => {
    const m = f.match(/^(\d+)-/);
    return m && parseInt(m[1], 10) === n;
  }) || null;
}

function readReportField(reportFile, field) {
  if (!reportFile) return null;
  try {
    const txt = readFileSync(join(REPORTS_DIR, reportFile), 'utf-8');
    // An empty header is unknown; never borrow the following URL/PDF line.
    const m = txt.match(new RegExp(`^\\*\\*${field}:\\*\\*([^\\r\\n]*)$`, 'm'));
    return m ? m[1].trim() : null;
  } catch { return null; }
}

function formatScore(value) {
  return /^\d+(?:\.\d+)?$/.test(value) && Number(value) <= 5 ? `${value}/5` : null;
}

// A valid numeric state score is authoritative; otherwise fall back to the report.
function resolveScore(stateScore, reportFile) {
  const state = formatScore(stateScore);
  if (state) return state;
  const rep = readReportField(reportFile, 'Score');
  if (rep) {
    // Scores may have Markdown decoration or trailing prose. The first
    // denominator is authoritative even when an annotation precedes it,
    // matching evaluator score cells: "4.2 (strong fit)/10" is not 4.2/5.
    const score = rep.match(/^[*_`]*(\d+(?:\.\d+)?)(?=$|[\s*_`/,(—–-])/);
    if (!score) return 'N/A';
    const denominator = rep.match(/\/[ \t]*(\d+(?:\.\d+)?)/);
    if (denominator) {
      const tail = rep.slice(denominator.index + denominator[0].length);
      if (Number(denominator[1]) !== 5 || (tail && !/^[\s*_`,;:.()\]—–-]/.test(tail))) return 'N/A';
    } else if (/^[*_`]*[ \t]*\//.test(rep.slice(score[0].length))) {
      return 'N/A'; // An explicit but unreadable scale is not a bare score.
    }
    return formatScore(score[1]) || 'N/A';
  }
  return 'N/A';
}

// The batch report header names the PDF path when one was generated, and
// otherwise says "not generated" in the user's output language. Only the path
// is the same in every language.
function resolvePdf(reportFile) {
  const rep = readReportField(reportFile, 'PDF');
  // A filename ending in .pdf (path or basename), not a bare ".pdf" mention in
  // a localized "not generated" note.
  return rep && (/[^\s]+\.pdf\b/i.test(rep) || rep.includes('✅')) ? '✅' : '❌';
}

// Open, live, unindented rows of the first Pending section, in file order.
// "- [!]" fetch errors, checked rows and struck-out rows stay where they are.
function pendingRows(text, section) {
  return pipelineEntries(text).filter((e) =>
    e.index >= section.start && e.index < section.end && !e.checked && !e.indented && !e.expired);
}

// The whole read → compute → write runs under the pipeline lock (#4895).
// scan.mjs and every other pipeline writer append under withPipelineLock; a
// bare read here followed by a bare write later silently dropped any offers
// appended in between — and the .pre-reconcile.bak, copied before they
// landed, did not have them either.
function reconcile(lockedPath = null) {
  const { target, linkRoot } = inboxTarget();
  // The lock guards the file the link named when it was taken. A link
  // retargeted while this run waited would be written without that lock.
  if (lockedPath !== null && canonicalLockPath(target) !== lockedPath) {
    console.error(`❌ ${PIPELINE_FILE} now points somewhere else than when the lock was taken; nothing was changed. Re-run reconcile.`);
    process.exitCode = 1;
    return;
  }
  const source = readFileSync(target, 'utf-8');
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source.split(/\r?\n/);

  const pending = pipelineSection(lines, 'pending');
  if (!pending) {
    console.log('No "Pendientes" section in pipeline.md — nothing to reconcile.');
    return;
  }
  const processed = pipelineSection(lines, 'processed');
  const pendStart = pending.heading;
  const procStart = processed ? processed.heading : -1;

  // URLs already in Procesadas — guards against a double copy on re-runs.
  const procUrls = new Set();
  if (processed) {
    for (const e of pipelineEntries(source)) {
      if (e.index < processed.start || e.index >= processed.end || !e.checked) continue;
      const url = entryPostingRef(e);
      if (url) procUrls.add(urlKey(url));
    }
  }

  // ---- walk Pendientes, decide keep vs. move ----
  const removeIdx = new Set();
  const movedProcLines = [];
  const moved = [];
  const skippedNoReport = [];
  const refiltered = [];
  const trackerMismatch = [];

  for (const row of pendingRows(source, pending)) {
    const i = row.index;
    const [url, company = '', role = ''] = row.cells;
    // batch-state.tsv has the posting's own URL; the cell keeps scan.mjs's escapes.
    const key = urlKey(unescapeMarkdownField(url));
    // Rows queued before parsePending dropped the escapes are recorded with them.
    const done = DONE.get(key) ?? DONE.get(urlKey(url));
    // With --refilter, a row batch reconcile cannot move leaves Pending when
    // today's filters reject it.
    const dropIfRefiltered = () => {
      const posting = refilter && entryPosting(parsePipelineEntry(lines[i]));
      const reason = posting && refilter(posting);
      if (!reason) return false;
      removeIdx.add(i);
      refiltered.push({ url: posting.url, company: posting.company, role: posting.role, reason });
      return true;
    };
    const tracked = done ? null : (FROM_TRACKER ? TRACKER.get(key) ?? TRACKER.get(urlKey(url)) : null);
    if (tracked) {
      // Same URL, different role: the posting was re-used, or the tracker row is
      // another application. Moving it would file this offer under that one.
      // The comparison keeps Unicode letters and numbers: an ASCII-only key
      // strips two different CJK titles to an empty string and passes them as
      // the same role.
      const norm = (v) => String(v).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
      if (tracked.role && role && norm(tracked.role) !== norm(role)) {
        trackerMismatch.push({ url, role, trackerRole: tracked.role });
        continue;
      }
      if (procUrls.has(key)) {
        removeIdx.add(i);
        moved.push({ url, role: '(already in Procesadas)', dup: true });
        continue;
      }
      // A row the tracker marks SKIP was stopped on purpose, and the processed
      // row says so, as the batch path does: the tracker keeps the status but the
      // pipeline is where a later reader looks.
      // A tracker cell can carry the markdown a person typed around the word
      // (`**SKIP**`, `~~SKIP~~`). Every other status reader strips that
      // decoration first; this guard compared the raw cell, so a decorated SKIP
      // moved as a numbered report instead of as a SKIP row.
      if (/^skip\b/i.test(stripStatusDecoration(String(tracked.status ?? '')).trim())) {
        movedProcLines.push(formatPipelineRow(['SKIP', url, company, role, 'N/A', 'PDF ❌'], { checked: true }));
        moved.push({ url, company, role, num: '-', score: 'SKIP, tracker' });
        procUrls.add(key);
        removeIdx.add(i);
        continue;
      }
      // The tracker `#` is not the report number: a merge that finds the number
      // taken renumbers the row. The link comes from the row's own Report cell.
      const trackedReportPath = containedReportFile(tracked.report, TRACKER_ROOT);
      // The Report cell's own number is the label, not the tracker `#`.
      const trackedReportNum = (String(tracked.report).match(/\[(\d+)\]\(/) || [])[1]
        || (trackedReportPath ? (basename(trackedReportPath).match(/^(\d+)-/) || [])[1] : null);
      // The tracker's score cell is written "4.2/5"; a bare number or a
      // different denominator is not a 1-5 score and is left as N/A.
      const trackedScoreNum = String(tracked.score).trim().match(/^(\d+(?:\.\d+)?)(?:\s*\/\s*5)?$/);
      const trackedScore = (trackedScoreNum && formatScore(trackedScoreNum[1])) || 'N/A';
      const trackedPdf = /\u2705/.test(tracked.pdf) ? '\u2705' : '\u274c';
      // A report in another workspace (a CAREER_OPS_TRACKER override) has no
      // path relative to this pipeline, so it is named by number rather than
      // linked to a file this workspace does not have.
      const reportInWorkspace = Boolean(trackedReportPath) && trackedReportPath.startsWith(CAREER_OPS + sep);
      const trackedLink = reportInWorkspace
        ? normalizeReportLink(`[${trackedReportNum ?? tracked.num}](reports/${basename(trackedReportPath)})`, dirname(target), linkRoot)
        : `#${trackedReportNum ?? tracked.num}`;
      movedProcLines.push(formatPipelineRow([trackedLink, url, company, role, trackedScore, `PDF ${trackedPdf}`], { checked: true }));
      moved.push({ url, company, role, num: tracked.num, score: trackedScore });
      procUrls.add(key);
      removeIdx.add(i);
      continue;
    }

    if (!done) {
      dropIfRefiltered();
      continue;
    }

    if (procUrls.has(key)) {
      // Already recorded in Procesadas — just drop the stale Pendientes copy.
      removeIdx.add(i);
      moved.push({ url, role: '(already in Procesadas)', dup: true });
      continue;
    }

    if (done.dealbreaker) {
      movedProcLines.push(formatPipelineRow(['SKIP', url, company, role, 'N/A', 'PDF ❌'], { checked: true }));
      moved.push({ url, company, role, num: '-', score: 'SKIP, dealbreaker' });
      procUrls.add(key);
      removeIdx.add(i);
      continue;
    }

    const reportFile = findReportFile(done.reportNum);
    if (!reportFile) {
      // No report on disk — leave it in Pendientes rather than write a dead link.
      if (dropIfRefiltered()) continue;
      skippedNoReport.push({ url, reportNum: done.reportNum || '?' });
      continue;
    }

    const score = resolveScore(done.score, reportFile);
    const pdf = resolvePdf(reportFile);
    const num = parseInt(done.reportNum, 10);

    const reportLink = normalizeReportLink(`[${num}](reports/${reportFile})`, dirname(target), linkRoot);
    movedProcLines.push(formatPipelineRow([reportLink, url, company, role, score, `PDF ${pdf}`], { checked: true }));
    moved.push({ url, company, role, num, score });
    procUrls.add(key);
    removeIdx.add(i);
  }

  // ---- report & exit early if nothing changed ----
  console.log('=== Reconcile pipeline.md ===');
  for (const s of skippedNoReport) {
    console.warn(`⚠️  ${s.url} — batch reports report #${s.reportNum} but no reports/${s.reportNum}-*.md found; left in Pendientes.`);
  }
  for (const m of trackerMismatch) {
    console.warn(`⚠️  ${m.url} — the tracker row is for "${m.trackerRole}", this pending row is "${m.role}"; left in Pendientes.`);
  }

  if (removeIdx.size === 0) {
    console.log('✅ pipeline.md already in sync — nothing to reconcile.');
    return;
  }

  // ---- rebuild the file ----
  const out = [];
  let skipBlankAfterProc = false;
  for (let i = 0; i < lines.length; i++) {
    if (removeIdx.has(i)) continue;
    if (skipBlankAfterProc) {
      skipBlankAfterProc = false;
      if (lines[i].trim() === '') continue; // drop the original blank after "## Procesadas"
    }
    out.push(lines[i]);
    if (i === procStart && movedProcLines.length > 0) {
      out.push('', ...movedProcLines);
      skipBlankAfterProc = true;
    }
  }
  // No Procesadas section yet — create one at the end of the file, matching the
  // language the pending section header already uses.
  if (procStart < 0 && movedProcLines.length > 0) {
    if (out.length && out[out.length - 1].trim() !== '') out.push('');
    out.push(processedHeadingFor(lines[pendStart]), '', ...movedProcLines);
  }

  const newContent = out.join(eol);

  const newCount = pendingRows(newContent, pipelineSection(out, 'pending')).length;

  const realMoves = moved.filter(m => !m.dup);
  if (realMoves.length || !REFILTER) {
    console.log(`🔄 ${realMoves.length} processed entr${realMoves.length === 1 ? 'y' : 'ies'} moved Pendientes → Procesadas:`);
    for (const m of realMoves) console.log(`   + #${m.num} ${m.company} — ${m.role} (${m.score})`);
  }
  const dups = moved.filter(m => m.dup);
  if (dups.length) console.log(`🧹 ${dups.length} stale Pendientes entr${dups.length === 1 ? 'y' : 'ies'} dropped (already in Procesadas).`);
  if (refiltered.length) {
    console.log(`🚫 ${refiltered.length} pending entr${refiltered.length === 1 ? 'y' : 'ies'} removed: the current filters reject ${refiltered.length === 1 ? 'it' : 'them'}:`);
    for (const r of refiltered) console.log(`   - ${r.company} — ${r.role} (${r.reason})`);
  }
  console.log(`📋 Pendientes now: ${newCount} entr${newCount === 1 ? 'y' : 'ies'}`);

  if (DRY_RUN) {
    console.log('(dry-run — no changes written)');
    return;
  }

  const appendDiscardLog = (text) => {
    try {
      mkdirSync(dirname(DISCARD_LOG), { recursive: true });
      // Windows lets an empty append to a folder succeed.
      if (statSync(DISCARD_LOG, { throwIfNoEntry: false })?.isDirectory()) throw new Error('it is a folder');
      appendFileSync(DISCARD_LOG, text, 'utf-8');
      return true;
    } catch (err) {
      console.error(`❌ could not write ${DISCARD_LOG} (${err.message}). pipeline.md was not changed.`);
      process.exitCode = 1;
      return false;
    }
  };
  // Appending nothing checks that the log is writable before the backup
  // replaces the last one.
  if (refiltered.length && !appendDiscardLog('')) return;
  // The backup comes before the audit line: a failed backup must not leave rows
  // logged as removed that are still pending.
  copyFileSync(target, `${PIPELINE_FILE}.pre-reconcile.bak`);
  // The audit line comes before the rewrite: a row is never dropped without it.
  if (refiltered.length) {
    const at = new Date().toISOString();
    if (!appendDiscardLog(refiltered.map(r => discardLogLine(at, r.url, `refilter: ${r.reason}`)).join(''))) return;
  }
  // The rename would otherwise give the inbox the writer's default mode, which
  // can open a private lane file to other local users.
  writeFileAtomic(target, newContent, { mode: statSync(target).mode & 0o777 });
  console.log(`✅ pipeline.md updated (backup: ${PIPELINE_FILE}.pre-reconcile.bak)`);
  if (refiltered.length) console.log(`🗒️  ${refiltered.length} removal${refiltered.length === 1 ? '' : 's'} logged to ${DISCARD_LOG}`);
}

// A dry run writes nothing, so it neither waits on nor blocks a writer.
if (DRY_RUN) {
  reconcile();
} else {
  let locked = false;
  try {
    const lockedPath = canonicalLockPath(PIPELINE_FILE);
    await withPipelineLock(lockedPath, () => { locked = true; return reconcile(lockedPath); });
  } catch (err) {
    // A throw from inside the locked section is not a lock failure.
    if (locked) throw err;
    console.error(err instanceof LockTimeoutError
      ? `❌ ${err.message} — another process is writing pipeline.md; nothing was changed. Re-run once it finishes.`
      : `❌ cannot lock pipeline.md (${err.message}); nothing was changed.`);
    process.exit(1);
  }
}
