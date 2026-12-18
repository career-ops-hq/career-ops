// A remote posting located only in "United States" passes the scan's location
// filter. The pending-row refilter must keep it: the row itself carries no work
// mode, so the scan records it in scan-history's work_mode column and the
// refilter reads it back from there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPendingRefilter } from '../lib/pipeline-refilter.mjs';
import { formatScanHistoryRow } from '../scan.mjs';
import { parseScanHistoryLine } from '../lib/scan-history-columns.mjs';

const CONFIG = {
  location_filter: {
    always_allow: ['Chicago', 'Illinois', 'IL'],
    allow: ['Remote', 'Chicago', 'Illinois', 'IL'],
  },
};
const row = (n) => ({ url: `https://jobs.example.test/${n}`, company: 'Example Company', role: 'Analyst', location: 'United States' });

test('scan-history records the offer work mode when the location text names none', () => {
  const offer = { url: 'https://jobs.example.test/1', title: 'Analyst', company: 'Example Company', location: 'United States', workplaceType: 'remote' };
  assert.equal(parseScanHistoryLine(formatScanHistoryRow(offer, '2026-12-18')).work_mode, 'remote');
  const flagged = { ...offer, workplaceType: undefined, isRemote: true };
  assert.equal(parseScanHistoryLine(formatScanHistoryRow(flagged, '2026-12-18')).work_mode, 'remote');
  const unknown = { ...offer, workplaceType: undefined };
  assert.equal(parseScanHistoryLine(formatScanHistoryRow(unknown, '2026-12-18')).work_mode, '');
});

test('the refilter keeps a bare US row that scan-history records as remote', () => {
  const workModes = new Map([['https://jobs.example.test/1', 'remote']]);
  const refilter = buildPendingRefilter(CONFIG, new Map(), { workModes });
  assert.equal(refilter(row(1)), null);
});

test('the refilter still drops a bare US row with no remote evidence', () => {
  const workModes = new Map([['https://jobs.example.test/2', 'hybrid']]);
  const refilter = buildPendingRefilter(CONFIG, new Map(), { workModes });
  assert.equal(refilter(row(2)), 'location_filter');
  assert.equal(refilter(row(3)), 'location_filter');
});

test('the refilter reads the work mode of a cached-JD row through its posting url', () => {
  const workModes = new Map([['https://jobs.example.test/4', 'remote']]);
  const resolveLocalRef = (ref) => (ref === 'local:jds/example-4.md' ? 'https://jobs.example.test/4' : null);
  const refilter = buildPendingRefilter(CONFIG, new Map(), { workModes, resolveLocalRef });
  assert.equal(refilter({ ...row(4), url: 'local:jds/example-4.md' }), null);
  assert.equal(refilter({ ...row(4), url: 'local:jds/missing.md' }), 'location_filter');
});

test('loadWorkModes reads work_mode back from a scan-history file', async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { loadWorkModes } = await import('../lib/pipeline-refilter.mjs');
  const { SCAN_HISTORY_COLUMNS } = await import('../lib/scan-history-columns.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'refilter-modes-'));
  try {
    const offer = { url: 'https://jobs.example.test/1', title: 'Analyst', company: 'Example Company', location: 'United States', workplaceType: 'remote' };
    const file = join(dir, 'scan-history.tsv');
    writeFileSync(file, `${SCAN_HISTORY_COLUMNS.join('\t')}\n${formatScanHistoryRow(offer, '2026-12-18')}\n`);
    const refilter = buildPendingRefilter(CONFIG, new Map(), { workModes: loadWorkModes(file) });
    assert.equal(refilter(row(1)), null);
    assert.equal(refilter(row(2)), 'location_filter');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
