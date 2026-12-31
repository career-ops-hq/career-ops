#!/usr/bin/env node

/**
 * Read-only pipeline evaluation report: evaluates every pending, unchecked job
 * in data/pipeline.md with the existing gemini-eval.mjs (--no-save) and writes
 * a timestamped Markdown report.
 *
 * It reads pipeline.md, the local JD captures under jds/ and runs fetch-jd.mjs /
 * gemini-eval.mjs; it never writes into the data root, the tracker, scan
 * history or reports/, and never overwrites an existing report.
 *
 * Usage:
 *   node scripts/gemini-pipeline-eval-report.mjs [--out <file.md>] [--limit N] [--model <id>]
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { isMainModule } from '../lib/is-main-module.mjs';
import { entryLocalRef, entryPosting, entryPostingRef, pipelineEntries } from '../lib/pipeline-md.mjs';
import { getCareerOpsRoot, resolvePipelinePath } from '../path-resolver.mjs';
import { parseScoreSummary } from '../lib/tracker-addition.mjs';

const CODE_ROOT = dirname(fileURLToPath(import.meta.url)) + '/..';
const DEFAULT_ATTEMPTS = 3;
const CLOSED_EXIT = 3;
// gemini-eval.mjs tells users to wait 60s after the free-tier rate limit.
export const RATE_LIMIT_WAIT_MS = 60_000;
const RATE_LIMIT_PATTERN = /\b429\b|RESOURCE_EXHAUSTED|rate limit|too many requests|\bquota\b/i;
const PERMANENT_PATTERN = /GEMINI_API_KEY not found|API key not valid|API_KEY_INVALID|must be a complete http\(s\) URL|No Job Description provided|File not found/i;

/** Every pending, unchecked posting in pipeline.md, once per posting ref. */
export function collectPendingJobs(pipelineText) {
  const jobs = [];
  const seen = new Set();
  for (const entry of pipelineEntries(pipelineText)) {
    if (entry.finished || entry.expired || entry.section === 'processed') continue;
    const ref = entryPostingRef(entry);
    if (!ref || seen.has(ref)) continue;
    seen.add(ref);
    const posting = entryPosting(entry);
    jobs.push({
      ref,
      company: posting?.company || entry.cells[1] || '',
      role: posting?.role || entry.cells[2] || '',
      localRef: entryLocalRef(entry),
    });
  }
  return jobs;
}

function firstLine(text, max = 200) {
  const line = String(text ?? '').split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/**
 * The failure line to report for a subprocess: gemini-eval's own error line
 * (marked ❌) wins over warnings it printed first (⚠️ ... not found), then any
 * other non-empty output, then the caller's fallback.
 */
export function failureLine(stderr, fallback = '') {
  const lines = String(stderr ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  return firstLine(lines.find((l) => l.startsWith('❌')) ?? lines[0] ?? fallback);
}

/**
 * Sort a failed subprocess by what its stderr says: a permanent error cannot
 * succeed on retry, a rate limit only after the per-minute window (60s).
 */
export function classifyFailure(stderr) {
  const text = String(stderr ?? '');
  if (PERMANENT_PATTERN.test(text)) return 'permanent';
  if (RATE_LIMIT_PATTERN.test(text)) return 'rate-limit';
  return 'transient';
}

const attemptsWord = (n) => `${n} attempt${n === 1 ? '' : 's'}`;

/** Run a job's fetch and evaluation with bounded retries; never throws. */
export async function evaluateJob(job, io) {
  const attempts = io.attempts ?? DEFAULT_ATTEMPTS;
  const sleep = io.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  let jd = '';
  if (job.localRef) {
    const file = join(io.dataRoot, job.localRef.replace(/^local:/, ''));
    if (!existsSync(file)) return { job, status: 'failed', stage: 'jd', error: `local JD not found: ${job.localRef}` };
    try {
      jd = readFileSync(file, 'utf8').trim();
    } catch (err) {
      return { job, status: 'failed', stage: 'jd', error: `local JD unreadable: ${job.localRef}: ${firstLine(err?.message)}` };
    }
    if (!jd) return { job, status: 'failed', stage: 'jd', error: `local JD is empty: ${job.localRef}` };
  } else {
    let last = '';
    let tries = 0;
    for (let n = 1; n <= attempts; n++) {
      tries = n;
      const r = await io.fetchJd(job.ref);
      if (r.status === 0 && r.stdout.trim()) {
        jd = r.stdout.trim();
        break;
      }
      // fetch-jd runs without --visible, so a listing page (exit 4) cannot
      // occur: a page without structured data is a plain miss (exit 1).
      if (r.status === CLOSED_EXIT) return { job, status: 'closed', note: firstLine(r.stdout || 'posting is closed') };
      last = firstLine(r.stderr) || `fetch-jd exited ${r.status}`;
      const kind = classifyFailure(r.stderr);
      if (kind === 'permanent') break;
      if (kind === 'rate-limit' && n < attempts) await sleep(RATE_LIMIT_WAIT_MS);
    }
    if (!jd) return { job, status: 'failed', stage: 'jd', error: `fetch failed after ${attemptsWord(tries)}: ${last}` };
  }

  const dir = io.makeTempDir();
  const jdFile = join(dir, 'jd.txt');
  writeFileSync(jdFile, jd, 'utf8');
  try {
    let last = '';
    let tries = 0;
    for (let n = 1; n <= attempts; n++) {
      tries = n;
      const r = await io.evalGemini(jdFile, job.ref);
      if (r.status === 0) {
        const summary = parseScoreSummary(r.stdout);
        const score = summary?.score?.match(/^([0-9]+(?:\.[0-9]+)?)/)?.[1] ?? null;
        if (score === null) return { job, status: 'failed', stage: 'eval', error: 'gemini-eval produced no SCORE_SUMMARY score' };
        return { job, status: 'evaluated', score, archetype: summary.archetype || '', legitimacy: summary.legitimacy || '', report: r.stdout };
      }
      last = failureLine(r.stderr, `gemini-eval exited ${r.status}`);
      const kind = classifyFailure(r.stderr);
      if (kind === 'permanent') break;
      if (kind === 'rate-limit' && n < attempts) await sleep(RATE_LIMIT_WAIT_MS);
    }
    return { job, status: 'failed', stage: 'eval', error: `gemini-eval failed after ${attemptsWord(tries)}: ${last}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const cell = (v) => String(v ?? '').replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
const stamp = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

/** A backtick fence at least three long and longer than any backtick run in `text`. */
export function backtickFence(text) {
  const runs = String(text ?? '').match(/`+/g) ?? [];
  const longest = runs.reduce((n, run) => Math.max(n, run.length), 0);
  return '`'.repeat(Math.max(3, longest + 1));
}

/** The report text. Deterministic for a given time and results. */
export function buildReport(results, generatedAt) {
  const counts = { evaluated: 0, failed: 0, closed: 0 };
  for (const r of results) counts[r.status] = (counts[r.status] ?? 0) + 1;
  const lines = [
    '# Gemini pipeline evaluation report',
    '',
    `Generated: ${generatedAt.toISOString()}`,
    `Pending jobs: ${results.length} (evaluated ${counts.evaluated}, failed ${counts.failed}, closed ${counts.closed})`,
    '',
    'Read-only run: pipeline data, scan history, application records and reports/ were not modified.',
    '',
    '| # | Company | Role | Posting | Status | Score | Notes |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ];
  results.forEach((r, i) => {
    const notes = r.status === 'evaluated' ? [r.archetype, r.legitimacy].filter(Boolean).join(' / ') : r.error || r.note || '';
    const score = r.status === 'evaluated' ? `${r.score}/5` : '—';
    lines.push(`| ${i + 1} | ${cell(r.job.company)} | ${cell(r.job.role)} | ${cell(r.job.ref)} | ${r.status} | ${score} | ${cell(notes)} |`);
  });
  const evaluated = results.filter((r) => r.status === 'evaluated');
  if (evaluated.length) {
    lines.push('', '## Evaluations', '');
    for (const r of evaluated) {
      const body = r.report.trim();
      const fence = backtickFence(body);
      lines.push(`### ${cell(r.job.company)} — ${cell(r.job.role)} (${r.score}/5)`, '', `Posting: ${r.job.ref}`, '', `${fence}text`, body, fence, '');
    }
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

/** Resolve a path through symlinks, following the nearest existing ancestor for a path not yet created. */
function canonicalPath(target) {
  let probe = resolve(target);
  const tail = [];
  while (!existsSync(probe)) {
    const parent = dirname(probe);
    if (parent === probe) break;
    tail.unshift(basename(probe));
    probe = parent;
  }
  let base = probe;
  try {
    base = realpathSync(probe);
  } catch {
    // keep the resolved path when realpath cannot read the ancestor
  }
  return tail.length ? join(base, ...tail) : base;
}

function isInside(child, parent) {
  const rel = relative(parent, child);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`));
}

/** Refuse report destinations under the protected data/ or reports/ directories. */
export function assertReportDestination(outPath, dataRoot) {
  const dest = canonicalPath(outPath);
  const roots = [...new Set([dataRoot, CODE_ROOT, process.cwd()].filter(Boolean).map(canonicalPath))];
  for (const root of roots) {
    for (const name of ['data', 'reports']) {
      if (isInside(dest, canonicalPath(join(root, name)))) {
        throw new Error(`refusing to write a report under protected ${name}/ directory: ${outPath}`);
      }
    }
  }
  return outPath;
}

/**
 * Resolve the CLI report destination: --out when given, else
 * <dataRoot>/output/gemini-pipeline-eval-<stamp>.md. When the default lands in
 * a protected directory (a data root that is itself the checkout's data/),
 * fail early and name --out instead of rejecting it once evaluation begins.
 */
export function resolveReportDestination({ dataRoot, out = null, now = new Date() }) {
  const outPath = resolve(out ?? join(dataRoot, 'output', `gemini-pipeline-eval-${stamp(now)}.md`));
  if (!out) {
    try {
      assertReportDestination(outPath, dataRoot);
    } catch (err) {
      throw new Error(`${err.message}; pass --out <file> to write outside data/ and reports/`);
    }
  }
  return outPath;
}

/**
 * Evaluate `limit` pending jobs (all when null) and write the report to a new
 * path. Refuses to overwrite an existing file and to write under data/ or reports/.
 */
export async function runReport({ dataRoot, pipelinePath, outPath, now = new Date(), limit = null, io, attempts = DEFAULT_ATTEMPTS }) {
  assertReportDestination(outPath, dataRoot);
  if (existsSync(outPath)) throw new Error(`refusing to overwrite existing report: ${outPath}`);
  const pipelineText = readFileSync(pipelinePath, 'utf8');
  let jobs = collectPendingJobs(pipelineText);
  if (Number.isInteger(limit) && limit >= 0) jobs = jobs.slice(0, limit);
  const runIo = {
    dataRoot,
    attempts,
    fetchJd: io.fetchJd,
    evalGemini: io.evalGemini,
    sleep: io.sleep,
    makeTempDir: io.makeTempDir ?? (() => mkdtempSync(join(tmpdir(), 'gemini-eval-report-'))),
  };
  const results = [];
  for (const job of jobs) results.push(await evaluateJob(job, runIo));
  const report = buildReport(results, now);
  mkdirSync(dirname(outPath), { recursive: true });
  if (existsSync(outPath)) throw new Error(`refusing to overwrite existing report: ${outPath}`);
  writeFileSync(outPath, report, { encoding: 'utf8', flag: 'wx' });
  return { outPath, results, report };
}

export function evalArgs(file, url, model) {
  const args = [join(CODE_ROOT, 'gemini-eval.mjs'), '--no-save', '--file', file];
  if (/^https?:\/\//i.test(url)) args.push('--posting-url', url);
  if (model) args.push('--model', model);
  return args;
}

/** Keep a subprocess error's message when stderr is empty (e.g. a timeout). */
function runResult(r) {
  const stderr = r.stderr && r.stderr.trim() ? r.stderr : (r.error?.message ?? r.stderr ?? '');
  return { status: r.status ?? 1, stdout: r.stdout ?? '', stderr };
}

function cliRunner(cwd, model) {
  const node = process.execPath;
  return {
    fetchJd: async (url) => runResult(spawnSync(node, [join(CODE_ROOT, 'fetch-jd.mjs'), url], { cwd, encoding: 'utf8', timeout: 60_000 })),
    evalGemini: async (file, url) => runResult(spawnSync(node, evalArgs(file, url, model), { cwd, encoding: 'utf8', timeout: 300_000 })),
  };
}

/** Parse --limit: null when absent; a nonnegative integer; anything else throws. */
export function parseLimit(raw) {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim();
  if (!/^\d+$/.test(text)) throw new Error(`--limit must be a nonnegative integer, got "${raw}"`);
  return Number.parseInt(text, 10);
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(`Usage: node scripts/gemini-pipeline-eval-report.mjs [--out <file.md>] [--limit N] [--model <id>]

Reads pending jobs from data/pipeline.md, checks their JD with fetch-jd.mjs (exit 3 = closed),
evaluates with gemini-eval.mjs --no-save and writes a timestamped Markdown report
(default: output/gemini-pipeline-eval-<timestamp>.md; pass --out <file> when the data root is the checkout's data/ directory).
Nothing under data/, reports/, scan history or the applications tracker is written.`);
    return;
  }
  const value = (flag) => {
    const i = argv.indexOf(flag);
    if (i !== -1) return argv[i + 1];
    const eq = argv.find((a) => a.startsWith(`${flag}=`));
    return eq ? eq.slice(flag.length + 1) : null;
  };
  const dataRoot = getCareerOpsRoot();
  const pipelinePath = resolvePipelinePath(dataRoot);
  const now = new Date();
  const outPath = resolveReportDestination({ dataRoot, out: value('--out'), now });
  const limitGiven = argv.some((a) => a === '--limit' || a.startsWith('--limit='));
  const limit = parseLimit(limitGiven ? (value('--limit') ?? '') : null);
  if (existsSync(outPath)) throw new Error(`refusing to overwrite existing report: ${outPath}`);
  const { outPath: written, results } = await runReport({
    dataRoot,
    pipelinePath,
    outPath,
    now,
    limit,
    io: cliRunner(dataRoot, value('--model')),
  });
  const count = (s) => results.filter((r) => r.status === s).length;
  console.log(`Report written: ${written}`);
  console.log(`Evaluated ${count('evaluated')}, failed ${count('failed')}, closed ${count('closed')} of ${results.length} pending.`);
}

if (isMainModule(import.meta.url)) {
  main().catch((err) => {
    console.error(`gemini-pipeline-eval-report: ${err?.message || err}`);
    process.exitCode = 1;
  });
}
