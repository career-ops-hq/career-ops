#!/usr/bin/env node
/**
 * prefetch-jds.mjs — save the job description of every pending posting in
 * data/pipeline.md to jds/, before an evaluation needs it. No LLM tokens.
 *
 *   node prefetch-jds.mjs [--limit N] [--no-browser] [--json]
 *
 * Pass 1 reads each posting without a browser (ATS API, then the page's HTML)
 * and saves what it gets at once. Pass 2 opens one headless browser for the
 * rest, only if there is a rest. See lib/read-jd.mjs.
 *
 * It never changes data/pipeline.md: a posting that could not be read stays
 * pending, is listed with its reason, and is tried again on the next run. The
 * captures are the ones `node capture-jd.mjs --find <url>` returns.
 */

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWrite, captureBody, captureName, deriveLabels, today } from './capture-jd.mjs';
import { findCaptureForUrl } from './jd-capture.mjs';
import { snapshotBrowserProcessEnv } from './lib/browser-launch.mjs';
import { flagValue, hasFlag, validateFlags } from './lib/cli-flags.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { entryPosting, pipelineEntries, unescapeMarkdownField } from './lib/pipeline-md.mjs';
import { loadBrowserRetry, readJdPlain, readJdsInBrowser, worthBrowser } from './lib/read-jd.mjs';
import { getDataRoot, resolvePipelinePath } from './path-resolver.mjs';

const DEFAULT_LIMIT = 25;
const USAGE = `Usage: node prefetch-jds.mjs [--limit N] [--no-browser] [--json]

Saves the JD of pending postings in data/pipeline.md to jds/.

  --limit N      postings to read in this run (default ${DEFAULT_LIMIT})
  --no-browser   only read what needs no browser
  --json         print the result as JSON
  --help, -h     print this and exit`;

/** Pending postings without a saved JD, one per URL, in file order. */
export function pendingWithoutCapture(pipelineText, jdsDir) {
  const jobs = [];
  const seen = new Set();
  let saved = 0;
  for (const entry of pipelineEntries(pipelineText)) {
    if (entry.finished) continue;
    const posting = entryPosting(entry);
    if (!posting || !/^https?:/i.test(posting.url) || seen.has(posting.url)) continue;
    seen.add(posting.url);
    if (findCaptureForUrl(jdsDir, posting.url)) { saved++; continue; }
    jobs.push({ url: posting.url, company: unescapeMarkdownField(posting.company), role: unescapeMarkdownField(posting.role) });
  }
  return { jobs, saved };
}

/** Write one JD to jds/ and return its file name. */
export function saveJd(jdsDir, job, { title = '', text }, date = today()) {
  const derived = deriveLabels(job.url, title);
  const company = job.company || derived.company;
  const role = job.role || derived.role;
  mkdirSync(jdsDir, { recursive: true });
  const name = captureName({ company, role, url: job.url, date });
  atomicWrite(join(jdsDir, name), captureBody({ url: job.url, company, role, date, text, source: 'the posting' }), { followSymlinks: false });
  return name;
}

export async function prefetch({ dataRoot, pipelinePath, portalsPath, limit = DEFAULT_LIMIT, browser = true, log = () => {}, browserOptions = {} }) {
  const jdsDir = join(dataRoot, 'jds');
  const { jobs, saved: already } = pendingWithoutCapture(existsSync(pipelinePath) ? readFileSync(pipelinePath, 'utf-8') : '', jdsDir);
  const batch = jobs.slice(0, limit);
  const saved = [];
  const failed = [];
  const settle = (pass) => (job, read) => {
    if (read.ok) {
      saved.push({ url: job.url, file: saveJd(jdsDir, job, read), pass, method: read.method, chars: read.text.length });
      log(`  saved   ${job.company || '?'} | ${job.role || '?'} (${read.method}, ${read.text.length} chars)`);
    } else {
      failed.push({ url: job.url, code: read.code, reason: read.reason });
      log(`  not read ${job.company || '?'} | ${job.role || '?'} (${read.code}: ${read.reason.slice(0, 160)})`);
    }
  };

  const missed = [];
  for (const job of batch) {
    const read = await readJdPlain(job.url);
    if (read.ok || !browser || !worthBrowser(read)) settle(1)(job, read);
    else missed.push(job);
  }
  await readJdsInBrowser(missed, {
    policy: loadBrowserRetry(portalsPath, (m) => log(`⚠️  ${m}`)),
    log,
    onResult: settle(2),
    ...browserOptions,
  });
  return { already, left: jobs.length - batch.length, saved, failed };
}

async function main() {
  // Before anything can load the data root's .env (lib/browser-launch.mjs).
  const processEnv = snapshotBrowserProcessEnv();
  const args = process.argv.slice(2);
  validateFlags(args, ['--limit', '--no-browser', '--json', '--help', '-h'], USAGE, { valueFlags: ['--limit'], requireOperand: true, rejectPositionals: true });
  const limit = hasFlag(args, '--limit') ? Number(flagValue(args, '--limit')) : DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1) {
    console.error('prefetch-jds: --limit must be a whole number of 1 or more');
    process.exitCode = 1;
    return;
  }
  const dataRoot = getDataRoot();
  const json = hasFlag(args, '--json');
  const result = await prefetch({
    dataRoot,
    pipelinePath: resolvePipelinePath(dataRoot),
    portalsPath: process.env.CAREER_OPS_PORTALS || join(dataRoot, 'portals.yml'),
    limit,
    browser: !hasFlag(args, '--no-browser'),
    log: (line) => (json ? console.error(line) : console.log(line)),
    browserOptions: { launchProbe: { projectRoot: dataRoot, processEnv } },
  });
  if (json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  const count = (pass) => result.saved.filter((s) => s.pass === pass).length;
  console.log(`\nJDs saved: ${result.saved.length} (${count(1)} without a browser, ${count(2)} with one) · not read: ${result.failed.length} · already saved: ${result.already} · left for the next run: ${result.left}`);
  if (result.failed.length) console.log('Postings not read stay pending. Run this again later, or paste the JD.');
}

if (isMainModule(import.meta.url)) {
  main().catch((err) => {
    console.error(`prefetch-jds: ${err?.message || err}`);
    process.exitCode = 1;
  });
}
