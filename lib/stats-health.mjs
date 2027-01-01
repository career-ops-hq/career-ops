import { readFileSync, realpathSync } from 'node:fs';
import { basename, join, resolve, sep } from 'node:path';
import { resolveBatchStatePaths, resolvePipelinePath } from '../path-resolver.mjs';
import { trackerLinkDirsFor } from '../tracker-utils.mjs';
import { parseTrackerRow, resolveColumns, soleMarkdownLink, unwrapReportUrlToken } from '../tracker-parse.mjs';
import { canonicalJobKey } from '../url-key.mjs';
import { isReservedReportName } from './output-names.mjs';
import { entryPosting, parsePipelineEntry } from './pipeline-md.mjs';
import { loadYaml } from './yaml-document.mjs';
import {
  healthLine, inboxScoreStates, lastScanRun, latestPortalHealth, parseBatchState, parseScanRuns,
  readBatchStates, readLedger, readRunner, summarizePortals, widerRecentScan,
} from './pipeline-health.mjs';

function read(file, missing = '') {
  try {
    return readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return missing;
    throw err;
  }
}

function reportPostingUrls(report) {
  const urls = [];
  for (const line of report.split(/\r\n?|\n/)) {
    if (/^[ \t]*(?:#{2,}(?:\s|$)|`{3,}|~{3,}|<!--)/.test(line)) break;
    const token = line.match(/\*\*URL:\*\*[ \t]*(\S+)/)?.[1]
      ?? line.match(/^ {0,3}\*\*Official employer posting:\*\*[ \t]*(\S+)/i)?.[1];
    if (token) urls.push(unwrapReportUrlToken(token));
  }
  return urls;
}

function pendingJobs(root, tracker) {
  const jobs = new Map();
  for (const line of read(resolvePipelinePath(root)).split(/\r?\n/)) {
    const entry = parsePipelineEntry(line.replace(/^\uFEFF/, ''));
    if (!entry || entry.checked) continue;
    const job = entryPosting(entry);
    if (!job) continue;
    // A titled inbox line holds a markdown link where the URL goes.
    job.url = soleMarkdownLink(job.url)?.target ?? job.url;
    const key = canonicalJobKey(job.url) || job.url;
    if (!jobs.has(key)) jobs.set(key, job);
  }
  if (!jobs.size) return [];
  const lines = read(tracker).split(/\r?\n/);
  const columns = resolveColumns(lines, { allowLegacyHeader: true });
  const dirs = [...trackerLinkDirsFor(root), root];
  const prefix = realpathSync(root) + sep;
  // The tracker and its linked report can name different URLs for the same posting.
  for (const line of lines) {
    const app = parseTrackerRow(line, columns, { allowTabs: true, allowIndentation: true });
    if (!app) continue;
    jobs.delete(canonicalJobKey(app.url));
    const link = soleMarkdownLink(app.report)?.target;
    if (!link?.endsWith('.md') || isReservedReportName(basename(link))) continue;
    for (const dir of dirs) {
      try {
        const file = realpathSync(resolve(dir, link));
        if (!file.startsWith(prefix)) continue;
        for (const url of reportPostingUrls(readFileSync(file, 'utf8'))) jobs.delete(canonicalJobKey(url));
        break;
      } catch (err) {
        if (err.code !== 'ENOENT') console.warn('Could not read linked report:', err.code);
      }
    }
  }
  return [...jobs.values()];
}

const labels = {
  unscored: 'Not scored yet', scoring: 'Scoring now', unconfirmed: 'Scoring may have stopped',
  paused: 'Scoring paused on a rate limit', held: 'Held for review', failed: 'Scoring failed',
  skipped: 'Closed without a score', unrecorded: 'Scored, but missing from the tracker', unknown: 'Scoring state unknown',
};

const printable = (text) => text.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ');

export function printPipelineHealth(root, code, tracker) {
  const jobs = pendingJobs(root, tracker);
  const runs = readLedger(() => parseScanRuns(read(join(root, 'data', 'scan-runs.tsv'))));
  const latest = readLedger(() => latestPortalHealth(read(join(root, 'data', 'portal-health.tsv'))));
  const boards = readLedger(() => {
    if (!latest.value?.size) return null;
    const file = process.env.CAREER_OPS_PORTALS?.trim() || join(root, 'portals.yml');
    const source = read(file, null);
    if (source === null) return null;
    const doc = loadYaml(source);
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('Expected a portals mapping');
    return [doc.tracked_companies, doc.job_boards].filter(Array.isArray).flat()
      .filter((entry) => entry?.enabled !== false && typeof entry?.name === 'string' && entry.name.trim())
      .map((entry) => entry.name.trim());
  });
  // Match the web reader's tie-break order: data root first, checkout last.
  const { batch, broken: batchError } = readBatchStates(resolveBatchStatePaths(root).reverse(), (file) => parseBatchState(read(file)));
  const runner = readRunner(() => readFileSync(join(code, 'batch', 'batch-runner.pid'), 'utf8'));
  const scoring = inboxScoreStates(jobs.map((job) => job.url), batch, { runnerActive: runner.active, batchError });
  const portals = latest.value && summarizePortals(latest.value, { names: boards.value });
  const facts = healthLine({
    lastScan: lastScanRun(runs.value ?? []), widerScan: widerRecentScan(runs.value ?? []), scanError: runs.broken,
    portals,
    portalLedgerError: latest.broken, portalsError: boards.broken, scoring, batchError, runnerError: runner.broken,
  }, Date.now());
  const tones = { ok: 'OK', warn: 'Check', bad: 'Problem', idle: 'No data' };
  for (const fact of facts) console.log('[' + tones[fact.tone] + '] ' + fact.text);
  for (const { company, label, group } of portals?.problems ?? []) {
    if (group === 'failing') console.log(printable(company + ' | ' + label));
  }
  for (const { company, role, url } of jobs) {
    const { state, detail } = scoring.byUrl[url] ?? { state: 'unscored' };
    const row = [company, role, url, labels[state], detail].filter(Boolean).join(' | ');
    console.log(printable(row));
  }
}
