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

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { atomicWrite, captureBody, captureName, deriveLabels, freeCaptureName, today, withCaptureLock } from './capture-jd.mjs';
import { validateCaptureUrl } from './jd-capture.mjs';
import { snapshotBrowserProcessEnv } from './lib/browser-launch.mjs';
import { hasCapture, holdsJdText } from './lib/capture-readiness.mjs';
import { flagValue, hasFlag, validateFlags } from './lib/cli-flags.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { isTruncatedJd } from './lib/jd-page-fetch.mjs';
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

const NO_JD_REASON = 'the text has no job section and no full sentence: paste the JD instead';

/** What was read, or a miss when it cannot be saved as the JD. */
function savable(answer) {
  if (!answer.ok) return answer;
  // Saved, the start of a posting would pass for all of it.
  if (isTruncatedJd(answer.text)) return { ok: false, code: 'truncated', reason: 'the posting is too long to save whole: paste the JD instead' };
  return holdsJdText(answer.text) ? answer : { ok: false, code: 'empty_text', reason: NO_JD_REASON };
}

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
    if (hasCapture(jdsDir, posting.url)) { saved++; continue; }
    jobs.push({ url: posting.url, company: unescapeMarkdownField(posting.company), role: unescapeMarkdownField(posting.role) });
  }
  return { jobs, saved };
}

/**
 * Write one JD to jds/ and return its file name, or null when the posting already
 * has a readable capture. The first such copy stays, whichever run wrote it and under whatever
 * name, so the check and the write hold one lock. Throws on a URL that
 * `capture-jd.mjs --find` would refuse to look up, and on text the next run
 * would not count as a JD: null must always mean that a readable copy is there.
 */
export async function saveJd(jdsDir, job, { title = '', text }, date = today()) {
  validateCaptureUrl(job.url);
  const derived = deriveLabels(job.url, title);
  const company = job.company || derived.company;
  const role = job.role || derived.role;
  const name = captureName({ company, role, url: job.url, date });
  return withCaptureLock(jdsDir, () => {
    if (hasCapture(jdsDir, job.url)) return null;
    // The file as the next run reads it, not the text it was made from.
    const body = captureBody({ url: job.url, company, role, date, text, source: 'the posting' });
    if (!holdsJdText(body)) throw new Error(NO_JD_REASON);
    mkdirSync(jdsDir, { recursive: true });
    const file = freeCaptureName(jdsDir, name);
    atomicWrite(join(jdsDir, file), body, { followSymlinks: false });
    return file;
  });
}

// When each pending posting was last tried without success, keyed by a hash of
// its URL (a query string can carry a token). Only the order of the next run
// depends on it, so a missing or broken file costs nothing.
const attemptsPath = (dataRoot) => join(dataRoot, 'data', 'cache', 'prefetch-jds.json');
const urlKey = (url) => createHash('sha256').update(url).digest('hex').slice(0, 16);
function loadAttempts(dataRoot) {
  try {
    const parsed = JSON.parse(readFileSync(attemptsPath(dataRoot), 'utf-8'));
    return new Map(Object.entries(parsed).filter(([, at]) => Number.isFinite(at)));
  } catch {
    return new Map();
  }
}

export async function prefetch({ dataRoot, pipelinePath, portalsPath, limit = DEFAULT_LIMIT, browser = true, log = () => {}, browserOptions = {}, clock = Date.now }) {
  const jdsDir = join(dataRoot, 'jds');
  let { jobs, saved: already } = pendingWithoutCapture(existsSync(pipelinePath) ? readFileSync(pipelinePath, 'utf-8') : '', jdsDir);
  // Never-tried postings first, then the ones tried longest ago: postings that
  // keep failing must not fill every run and hide the rest.
  const attempts = loadAttempts(dataRoot);
  const triedAt = (job) => attempts.get(urlKey(job.url)) ?? 0;
  const batch = [...jobs].sort((a, b) => triedAt(a) - triedAt(b)).slice(0, limit);
  const startedAt = clock();
  const pendingKeys = new Set(jobs.map((job) => urlKey(job.url)));
  const noteFailure = (url) => {
    attempts.set(urlKey(url), startedAt);
    try {
      mkdirSync(dirname(attemptsPath(dataRoot)), { recursive: true });
      atomicWrite(attemptsPath(dataRoot), `${JSON.stringify(Object.fromEntries([...attempts].filter(([key]) => pendingKeys.has(key))))}\n`, { followSymlinks: false });
    } catch { /* the next run only keeps the file order */ }
  };
  const saved = [];
  const failed = [];
  const settle = (pass) => async (job, answer) => {
    const read = savable(answer);
    if (read.ok) {
      let file;
      try {
        file = await saveJd(jdsDir, job, read);
      } catch (err) {
        // One file that cannot be written does not cost the others theirs.
        const reason = `could not write the JD: ${String(err?.message ?? err).split('\n')[0]}`;
        failed.push({ url: job.url, code: 'save_failed', reason });
        noteFailure(job.url);
        log(`  not saved ${job.company || '?'} | ${job.role || '?'} (${reason.slice(0, 160)})`);
        return;
      }
      // Another run or a scan saved it since this run began.
      if (!file) {
        already++;
        return;
      }
      saved.push({ url: job.url, file, pass, method: read.method, chars: read.text.length });
      log(`  saved   ${job.company || '?'} | ${job.role || '?'} (${read.method}, ${read.text.length} chars)`);
    } else {
      failed.push({ url: job.url, code: read.code, reason: read.reason });
      noteFailure(job.url);
      log(`  not read ${job.company || '?'} | ${job.role || '?'} (${read.code}: ${read.reason.slice(0, 160)})`);
    }
  };

  const missed = [];
  for (const job of batch) {
    // A URL the lookup refuses would be saved where nothing finds it.
    try {
      validateCaptureUrl(job.url);
    } catch (err) {
      await settle(1)(job, { ok: false, code: 'invalid_url', reason: err.message });
      continue;
    }
    const read = savable(await readJdPlain(job.url));
    // The browser would only read the same long text again.
    if (read.ok || !browser || read.code === 'truncated' || !worthBrowser(read)) await settle(1)(job, read);
    else missed.push({ ...job, oneTry: read.code === 'bot_challenge' });
  }
  await readJdsInBrowser(missed, {
    policy: loadBrowserRetry(portalsPath, (m) => log(`⚠️  ${m}`)),
    log,
    onResult: settle(2),
    // Noted before the wait, so a run stopped during it still counts as a try.
    onWait: (job) => noteFailure(job.url),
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
