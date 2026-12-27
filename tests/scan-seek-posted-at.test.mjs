// tests/scan-seek-posted-at.test.mjs — SEEK offers carried postedAt as a
// "YYYY-MM-DD" string, but scan.mjs postedAtIsoDate() reads only epoch ms, so
// no SEEK row ever got a `posted: YYYY-MM-DD` segment in pipeline.md (#9992).
//
// Run:  node --test tests/scan-seek-posted-at.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseSeekPage } from '../scan-seek.mjs';
import { appendToPipeline } from '../scan.mjs';

function seekHtml(jobs) {
  return `<html><script>window.SEEK_REDUX_DATA = ${JSON.stringify({ results: { results: { jobs } } })};</script></html>`;
}

test('a parsed SEEK page gives a numeric postedAt in epoch ms', () => {
  const offers = parseSeekPage(seekHtml([
    { id: '91001', title: 'Backend Engineer', advertiser: { description: 'Acme' }, location: 'Sydney NSW', listingDate: '2026-12-20' },
    { id: '91002', title: 'Platform Engineer', advertiser: { description: 'Acme' }, location: 'Sydney NSW' },
  ]));
  assert.equal(typeof offers[0].postedAt, 'number');
  assert.equal(offers[0].postedAt, Date.UTC(2026, 11, 20));
  assert.equal(offers[1].postedAt, '');
});

test('the pipeline row for a SEEK offer carries posted: YYYY-MM-DD', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'seek-posted-at-'));
  try {
    const pipelinePath = join(dir, 'pipeline.md');
    const scanHistoryPath = join(dir, 'scan-history.tsv');
    writeFileSync(pipelinePath, '# Pipeline\n\n## Pendientes\n\n## Procesadas\n');
    writeFileSync(scanHistoryPath, '');
    const offers = parseSeekPage(seekHtml([
      { id: '91001', title: 'Backend Engineer', advertiser: { description: 'Acme' }, location: 'Sydney NSW', listingDate: '2026-12-20' },
    ]));
    await appendToPipeline(offers, { pipelinePath, scanHistoryPath });
    const row = readFileSync(pipelinePath, 'utf8').split('\n').find((l) => l.includes(offers[0].url));
    assert.ok(row, 'SEEK row written to pipeline.md');
    assert.ok(row.includes('| posted: 2026-12-20'), row);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
