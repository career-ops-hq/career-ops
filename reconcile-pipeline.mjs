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
 * --from-tracker (#5124) also moves a pending offer whose posting URL is
 * already a row of the applications tracker: an evaluation that ran outside
 * batch mode (oferta, or a subagent's merged report) writes the tracker and
 * never touches pipeline.md, so the offer stayed in Pendientes and the next
 * scan re-surfaced it. The moved row takes the tracker's report number, score
 * and PDF flag. A row whose role disagrees with the tracker's is listed and
 * left alone, and a tracker with no URL column is reported rather than matched
 * on company and role, which would file one application under another.
 *
 * Run: node reconcile-pipeline.mjs [--dry-run] [--refilter] [--from-tracker] [--tracker <path>] [--state <path>] [--pipeline <path>]
 */

import { readFileSync, existsSync, readdirSync, copyFileSync, realpathSync, statSync, appendFileSync, mkdirSync } from 'fs';
import { join, dirname, resolve, relative, isAbsolute } from 'path';
import { fileURLToPath } from 'url';
import { normalizeReportLink } from './tracker-links.mjs';
import { getCareerOpsRoot, resolveTrackerPath } from './path-resolver.mjs';
import { flagValue, validateFlags } from './lib/cli-flags.mjs';
import { withPipelineLock, LockTimeoutError } from './pipeline-lock.mjs';
import { writeFileAtomic } from './tracker-utils.mjs';
import { sectionKind, processedHeadingFor } from './lib/pipeline-sections.mjs';
import { normalizeUrl } from './url-key.mjs';
import { entryPosting, parsePipelineEntry } from './lib/pipeline-md.mjs';

const CAREER_OPS = getCareerOpsRoot();
const CODEBASE_ROOT = dirname(fileURLToPath(import.meta.url));

const KNOWN_FLAGS = ['--dry-run', '--refilter', '--from-tracker', '--tracker', '--pipeline', '--state', '--help', '-h'];
const VALUE_FLAGS = ['--pipeline', '--state', '--tracker'];
const USAGE = `Usage: node reconcile-pipeline.mjs [--dry-run] [--refilter] [--from-tracker] [--tracker <path>] [--state <path>] [--pipeline <path>]
  Moves batch-processed offers out of pipeline.md "Pendientes" into "Procesadas".
  --from-tracker also moves pending offers whose posting URL is already a row of
  the applications tracker, using that row's report number, score and PDF flag
  (#5124). --tracker names the tracker file when it is not the workspace default.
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
    // The target may not exist yet (e.g. a fresh --pipeline path); fall back to
    // its parent directory so the symlink-resolved boundary check still applies.
    targetReal = existsSync(abs) ? realpathSync(abs) : realpathSync(dirname(abs));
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

const defaultPipeline = existsSync(join(CAREER_OPS, 'data/pipeline.md'))
  ? join(CAREER_OPS, 'data/pipeline.md')
  : join(CAREER_OPS, 'pipeline.md');
const PIPELINE_FILE = resolveInsideRepo(flagValue(args, '--pipeline'), defaultPipeline, '--pipeline');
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

// ---- parse batch-state.tsv ----
// columns: id  url  status  started_at  completed_at  report_num  score  error  retries
const DONE = new Map(); // url key -> { reportNum, score }
// sync-batch-input.mjs records new URL(raw).href, which lowercases the host and
// adds a bare origin's trailing slash, so the state file need not spell a URL the
// way pipeline.md does. Compare keys, or the offer stays Pending for good. A
// local:jds/ row has no key, so it compares as written.
const urlKey = (url) => normalizeUrl(url) || url;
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

// ---- tracker source (#5124) ----
// An evaluation that runs outside batch mode (oferta, or a subagent's merged
// report) writes the applications tracker and never touches pipeline.md, so the
// offer stays in Pendientes and the next scan re-surfaces it. --from-tracker
// reads the tracker and moves a pending row whose canonical posting URL matches
// a tracker row, using that row's report number, score and PDF flag. A row whose
// role disagrees with the tracker's is listed, never moved: one URL re-posted
// under another title is not the application the tracker row records.
const TRACKER = new Map(); // url key -> { num, role, score, pdf }
if (FROM_TRACKER) {
  const trackerFlag = flagValue(args, '--tracker');
  const TRACKER_FILE = trackerFlag
    ? resolveInsideRepo(trackerFlag, join(CAREER_OPS, 'data', 'applications.md'), '--tracker')
    : resolveTrackerPath(CAREER_OPS);
  if (!existsSync(TRACKER_FILE)) {
    console.error(`❌ --from-tracker needs the applications tracker, not found at ${TRACKER_FILE}. Nothing was changed.`);
    process.exit(1);
  }
  // Returns null when the table has no URL column, so the caller can say why no
  // row can be matched instead of reconciling nothing in silence.
  const readTrackerRows = (text) => {
    const rows = [];
    const lines = text.split(/\r?\n/);
    const headerIdx = lines.findIndex((l) => /^\|\s*#\s*\|/.test(l));
    if (headerIdx < 0) return rows;
    const cols = lines[headerIdx].split('|').slice(1, -1).map((c) => c.trim().toLowerCase());
    const col = (...names) => cols.findIndex((c) => names.includes(c));
    const iNum = col('#'), iCompany = col('company'), iRole = col('role');
    const iScore = col('score'), iPdf = col('pdf'), iUrl = col('via', 'url', 'link');
    if (iNum < 0 || iRole < 0) return rows;
    if (iUrl < 0) return null;
    for (let i = headerIdx + 1; i < lines.length; i++) {
      const line = lines[i];
      if (!line.startsWith('|')) continue;
      const cells = line.split('|').slice(1, -1).map((c) => c.trim());
      // The Via cell is a markdown link in every tracker this project writes,
      // and a bare URL in a hand-written one.
      const link = (cells[iUrl] ?? '').match(/\]\(([^)\s]+)\)/);
      const url = (link ? link[1] : cells[iUrl] ?? '').replace(/^<|>$/g, '').trim();
      if (!/^https?:\/\//i.test(url)) continue;
      const num = (cells[iNum] ?? '').replace(/[^\d]/g, '');
      rows.push({
        url,
        num: num || '-',
        company: cells[iCompany] ?? '',
        role: cells[iRole] ?? '',
        score: cells[iScore] ?? '',
        pdf: cells[iPdf] ?? '',
      });
    }
    return rows;
  };
  const trackerRows = readTrackerRows(readFileSync(TRACKER_FILE, 'utf-8'));
  if (trackerRows === null) {
    console.warn(`⚠️  ${TRACKER_FILE} has no Via/URL column, so no pending row can be matched to it (merge-tracker.mjs --migrate-via adds the column).`);
  }
  for (const row of trackerRows ?? []) {
    // The first row wins: a re-evaluation appends below it, and the oldest row
    // is the application this pending offer became.
    if (!TRACKER.has(urlKey(row.url))) TRACKER.set(urlKey(row.url), row);
  }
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

// ---- parse pipeline.md ----
const SECTION_RE = /^##\s+/;
const PENDING_ITEM_RE = /^- \[ \]\s+/;

function lineUrl(body) {
  // "{url} | company | role"  ->  "{url}"
  const i = body.indexOf(' |');
  return (i >= 0 ? body.slice(0, i) : body).trim();
}

// The whole read → compute → write runs under the pipeline lock (#4895).
// scan.mjs and every other pipeline writer append under withPipelineLock; a
// bare read here followed by a bare write later silently dropped any offers
// appended in between — and the .pre-reconcile.bak, copied before they
// landed, did not have them either.
function reconcile() {
  const source = readFileSync(PIPELINE_FILE, 'utf-8');
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source.split(/\r?\n/);

  let pendStart = -1, procStart = -1;
  for (let i = 0; i < lines.length; i++) {
    const kind = sectionKind(lines[i]);
    if (pendStart < 0 && kind === 'pending') pendStart = i;
    else if (procStart < 0 && kind === 'processed') procStart = i;
  }

  if (pendStart < 0) {
    console.log('No "Pendientes" section in pipeline.md — nothing to reconcile.');
    return;
  }

  function sectionEnd(start) {
    for (let i = start + 1; i < lines.length; i++) {
      if (SECTION_RE.test(lines[i])) return i;
    }
    return lines.length;
  }
  const pendEnd = sectionEnd(pendStart);
  const procEnd = procStart >= 0 ? sectionEnd(procStart) : -1;

  // URLs already in Procesadas — guards against a double copy on re-runs.
  const procUrls = new Set();
  if (procStart >= 0) {
    for (let i = procStart + 1; i < procEnd; i++) {
      const m = lines[i].match(/^- \[x\]\s+(.+)$/i);
      if (!m) continue;
      // "[num](path) | url | company | role | score | PDF x" — url is field 2
      const parts = m[1].split('|').map(s => s.trim());
      if (parts[1]) procUrls.add(urlKey(parts[1]));
    }
  }

  // ---- walk Pendientes, decide keep vs. move ----
  const removeIdx = new Set();
  const movedProcLines = [];
  const moved = [];
  const skippedNoReport = [];
  const refiltered = [];
  const trackerMismatch = [];

  for (let i = pendStart + 1; i < pendEnd; i++) {
    if (!PENDING_ITEM_RE.test(lines[i])) continue; // blank lines, "- [!]" errors → keep
    const body = lines[i].replace(PENDING_ITEM_RE, '');
    const url = lineUrl(body);
    const key = urlKey(url);
    const done = DONE.get(key);
    const tracked = done ? null : (FROM_TRACKER ? TRACKER.get(key) : null);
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
    if (tracked) {
      const parts = body.split('|').map(s => s.trim());
      const company = parts[1] || '';
      const role = parts[2] || '';
      // Same URL, different role: the posting was re-used, or the tracker row is
      // another application. Moving it would file this offer under that one.
      const norm = (v) => String(v).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      if (tracked.role && role && norm(tracked.role) !== norm(role)) {
        trackerMismatch.push({ url, role, trackerRole: tracked.role });
        continue;
      }
      if (procUrls.has(key)) {
        removeIdx.add(i);
        moved.push({ url, role: '(already in Procesadas)', dup: true });
        continue;
      }
      const trackedNum = parseInt(tracked.num, 10);
      const trackedReport = Number.isNaN(trackedNum) ? null : findReportFile(String(trackedNum));
      // The tracker's score cell is written "4.2/5"; a bare number or another
      // denominator is not a 1-5 score and stays N/A.
      const scoreNum = String(tracked.score).trim().match(/^(\d+(?:\.\d+)?)(?:\s*\/\s*5)?$/);
      const trackedScore = (scoreNum && formatScore(scoreNum[1])) || 'N/A';
      const trackedPdf = /✅/.test(tracked.pdf) ? '✅' : '❌';
      const trackedLink = trackedReport
        ? normalizeReportLink(`[${trackedNum}](reports/${trackedReport})`, dirname(PIPELINE_FILE), CAREER_OPS)
        : (Number.isNaN(trackedNum) ? '—' : `#${trackedNum}`);
      movedProcLines.push(`- [x] ${trackedLink} | ${url} | ${company} | ${role} | ${trackedScore} | PDF ${trackedPdf}`);
      moved.push({ url, company, role, num: Number.isNaN(trackedNum) ? '-' : trackedNum, score: trackedScore });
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
      const [, company = '', role = ''] = body.split('|').map(s => s.trim());
      movedProcLines.push(`- [x] SKIP | ${url} | ${company} | ${role} | N/A | PDF ❌`);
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

    const parts = body.split('|').map(s => s.trim());
    const company = parts[1] || '';
    const role = parts[2] || '';
    const score = resolveScore(done.score, reportFile);
    const pdf = resolvePdf(reportFile);
    const num = parseInt(done.reportNum, 10);

    const reportLink = normalizeReportLink(`[${num}](reports/${reportFile})`, dirname(PIPELINE_FILE), CAREER_OPS);
    movedProcLines.push(`- [x] ${reportLink} | ${url} | ${company} | ${role} | ${score} | PDF ${pdf}`);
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

  const newCount = (() => {
    let n = 0, inPend = false;
    for (const l of out) {
      if (sectionKind(l) === 'pending') { inPend = true; continue; }
      if (SECTION_RE.test(l)) { inPend = false; continue; }
      if (inPend && PENDING_ITEM_RE.test(l)) n++;
    }
    return n;
  })();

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

  // The audit line comes first: a row is never dropped without it.
  if (refiltered.length) {
    const at = new Date().toISOString();
    try {
      mkdirSync(dirname(DISCARD_LOG), { recursive: true });
      appendFileSync(DISCARD_LOG, refiltered.map(r => discardLogLine(at, r.url, `refilter: ${r.reason}`)).join(''), 'utf-8');
    } catch (err) {
      console.error(`❌ could not write ${DISCARD_LOG} (${err.message}). Nothing was changed.`);
      process.exitCode = 1;
      return;
    }
  }
  copyFileSync(PIPELINE_FILE, `${PIPELINE_FILE}.pre-reconcile.bak`);
  writeFileAtomic(PIPELINE_FILE, newContent);
  console.log(`✅ pipeline.md updated (backup: ${PIPELINE_FILE}.pre-reconcile.bak)`);
  if (refiltered.length) console.log(`🗒️  ${refiltered.length} removal${refiltered.length === 1 ? '' : 's'} logged to ${DISCARD_LOG}`);
}

// A dry run writes nothing, so it neither waits on nor blocks a writer.
if (DRY_RUN) {
  reconcile();
} else {
  try {
    await withPipelineLock(PIPELINE_FILE, reconcile);
  } catch (err) {
    if (!(err instanceof LockTimeoutError)) throw err;
    console.error(`❌ ${err.message} — another process is writing pipeline.md; nothing was changed. Re-run once it finishes.`);
    process.exit(1);
  }
}
