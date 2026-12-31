import { readFileSync, realpathSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { resolveBatchStatePaths } from '../path-resolver.mjs';
import { trackerLinkDirsFor } from '../tracker-utils.mjs';
import { pendingInbox, reconcileInbox, reportPostingUrls } from '../web/src/lib/inbox-pending.mjs';
import { parseInbox } from '../web/src/lib/pipeline-table.mjs';
import { loadPortalsDocument, portalsConfigPath, watchedCompanies } from '../web/src/lib/portals-config.mjs';
import { soleMarkdownLinkTarget } from '../web/src/lib/posting-url.mjs';
import { isReservedReportFile } from '../web/src/lib/report-files.mjs';
import { parseApplications } from '../web/src/lib/tracker-table.mjs';
import {
  healthLine, inboxScoreStates, lastScanRun, latestPortalHealth, parseBatchState, parseScanRuns,
  readBatchStates, readLedger, readRunner, rowScoreState, summarizePortals, widerRecentScan,
} from '../web/src/lib/pipeline-health.mjs';

function read(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return '';
    throw err;
  }
}

function pendingJobs(root, code, tracker) {
  const jobs = parseInbox(read(join(root, 'data', 'pipeline.md')));
  if (!jobs.length) return [];
  const apps = parseApplications(read(tracker), root, code);
  const dirs = [...trackerLinkDirsFor(root), root];
  const prefix = realpathSync(root) + sep;
  // The tracker and its linked report can name different URLs for the same posting.
  for (const app of apps) {
    const link = soleMarkdownLinkTarget(app.report);
    if (!link?.endsWith('.md') || isReservedReportFile(link)) continue;
    for (const dir of dirs) {
      try {
        const file = realpathSync(resolve(dir, link));
        if (!file.startsWith(prefix)) continue;
        app.reportUrls = reportPostingUrls(readFileSync(file, 'utf8'));
        break;
      } catch (err) {
        if (err.code !== 'ENOENT') console.warn('Could not read linked report:', err.code);
      }
    }
  }
  return pendingInbox(reconcileInbox(jobs, apps));
}

const labels = {
  unscored: 'Not scored yet', scoring: 'Scoring now', unconfirmed: 'Scoring may have stopped',
  paused: 'Scoring paused on a rate limit', held: 'Held for review', failed: 'Scoring failed',
  skipped: 'Closed without a score', unrecorded: 'Scored, but missing from the tracker', unknown: 'Scoring state unknown',
};

export function printPipelineHealth(root, code, tracker) {
  const jobs = pendingJobs(root, code, tracker);
  const runs = readLedger(() => parseScanRuns(read(join(root, 'data', 'scan-runs.tsv'))));
  const latest = readLedger(() => latestPortalHealth(read(join(root, 'data', 'portal-health.tsv'))));
  const boards = readLedger(() => {
    if (!latest.value?.size) return null;
    const { doc, seeded } = loadPortalsDocument(portalsConfigPath(root), join(code, 'templates', 'portals.example.yml'));
    return seeded ? null : watchedCompanies(doc).filter((c) => c.enabled).map((c) => c.name);
  });
  // Match the web reader's tie-break order: data root first, checkout last.
  const { batch, broken: batchError } = readBatchStates(resolveBatchStatePaths(root).reverse(), (file) => parseBatchState(read(file)));
  const runner = readRunner(() => readFileSync(join(code, 'batch', 'batch-runner.pid'), 'utf8'));
  const scoring = inboxScoreStates(jobs.map((job) => job.url), batch, { runnerActive: runner.active, batchError });
  const facts = healthLine({
    lastScan: lastScanRun(runs.value ?? []), widerScan: widerRecentScan(runs.value ?? []), scanError: runs.broken,
    portals: latest.value && summarizePortals(latest.value, { names: boards.value }),
    portalLedgerError: latest.broken, portalsError: boards.broken, scoring, batchError, runnerError: runner.broken,
  }, Date.now());
  const tones = { ok: 'OK', warn: 'Check', bad: 'Problem', idle: 'No data' };
  for (const fact of facts) console.log('[' + tones[fact.tone] + '] ' + fact.text);
  for (const { company, role, url } of jobs) {
    const { state, detail } = rowScoreState(null, scoring.byUrl[url]);
    const row = [company, role, url, labels[state], detail].filter(Boolean).join(' | ');
    console.log(row.replace(/[\x00-\x1f\x7f-\x9f]/g, ' '));
  }
}
