// tests/history-ats-seeds-greenhouse-embed.test.mjs — a Greenhouse embed link
// in the tracker or the scan history seeds the board its ?for= names.
//
// atsBoardUrlOf() kept the first path segment, which on an embed link
// (/embed/job_app?for=acme&token=…) is the route, and dropped the query. Every
// such link became the one seed https://job-boards.greenhouse.io/embed, which
// the Greenhouse provider refuses, so `scan-ats-full.mjs --history-seeds`
// spent a --limit slot on it and never scanned the companies behind the links.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atsBoardUrlOf, loadHistoryAtsSeeds } from '../history-ats-seeds.mjs';
import greenhouse from '../providers/greenhouse.mjs';

const boardApi = (slug) => `https://boards-api.greenhouse.io/v1/boards/${slug}/jobs`;

test('an embed link seeds the board its ?for= names, and the provider reads that seed', () => {
  for (const [link, seed] of [
    ['https://boards.greenhouse.io/embed/job_app?for=acme&token=4012345', 'https://job-boards.greenhouse.io/acme'],
    ['https://job-boards.greenhouse.io/embed/job_board?for=acme', 'https://job-boards.greenhouse.io/acme'],
    ['https://job-boards.eu.greenhouse.io/embed/job_app?for=acme&token=17', 'https://job-boards.eu.greenhouse.io/acme'],
    ['https://boards.greenhouse.io/Embed/job_app?for=acme&token=4012345', 'https://job-boards.greenhouse.io/acme'],
  ]) {
    assert.equal(atsBoardUrlOf(link, 'greenhouse'), seed, link);
    assert.deepEqual(greenhouse.detect({ careers_url: seed }), { url: boardApi('acme') }, link);
  }
});

test('an embed link that names no board gives no seed', () => {
  for (const link of [
    'https://boards.greenhouse.io/embed/job_app?token=4012345',
    'https://boards.greenhouse.io/embed/job_app?for=&token=4012345',
    'https://job-boards.greenhouse.io/embed/job_board?for=%20',
  ]) {
    assert.equal(atsBoardUrlOf(link, 'greenhouse'), null, link);
  }
});

test('an embed link whose board the provider refuses gives no seed, not another board', () => {
  for (const link of [
    // Decodes to acme/other: seeded as /acme/other, it would scan acme's board.
    'https://boards.greenhouse.io/embed/job_app?for=acme%2Fother&token=4012345',
    'https://job-boards.greenhouse.io/embed/job_board?for=acme%20corp',
    'https://job-boards.greenhouse.io/embed/job_board?for=Embed',
    'https://job-boards.greenhouse.io/embed/job_board?for=..',
    // Not a board host, so the provider reads no board from it.
    'https://app.greenhouse.io/embed/job_app?for=acme',
  ]) {
    assert.equal(greenhouse.detect({ careers_url: link }), null, `provider: ${link}`);
    assert.equal(atsBoardUrlOf(link, 'greenhouse'), null, link);
  }
});

test('embed links from different companies seed one board each', () => {
  const root = mkdtempSync(join(tmpdir(), 'history-seeds-embed-'));
  try {
    const trackerPath = join(root, 'applications.md');
    writeFileSync(trackerPath, [
      '# Applications Tracker',
      '',
      '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |',
      '|---|---|---|---|---|---|---|---|---|---|',
      '| 1 | 2026-11-02 | Acme | Engineer | 4.1/5 | Applied | ❌ | — | | https://boards.greenhouse.io/embed/job_app?for=acme&token=4012345 |',
      '| 2 | 2026-11-03 | Globex | Analyst | 3.9/5 | Evaluated | ❌ | — | | https://boards.greenhouse.io/embed/job_app?for=globex&token=4098765 |',
    ].join('\n'));
    const scanHistoryPath = join(root, 'scan-history.tsv');
    writeFileSync(scanHistoryPath, [
      'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\tlocation',
      'https://job-boards.greenhouse.io/embed/job_app?for=initech&token=5550001\t2026-11-04\tgreenhouse\tDesigner\tInitech\tadded\tRemote',
    ].join('\n'));
    const seeds = loadHistoryAtsSeeds({ dataRoot: root, trackerPath, scanHistoryPath });
    assert.deepEqual(seeds.map(({ company, careersUrl }) => [company, careersUrl]), [
      ['Acme', 'https://job-boards.greenhouse.io/acme'],
      ['Globex', 'https://job-boards.greenhouse.io/globex'],
      ['Initech', 'https://job-boards.greenhouse.io/initech'],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('control: posting and board links reduce to their board as before', () => {
  assert.equal(atsBoardUrlOf('https://boards.greenhouse.io/acme/jobs/123?gh_src=history', 'greenhouse'), 'https://job-boards.greenhouse.io/acme');
  assert.equal(atsBoardUrlOf('https://job-boards.eu.greenhouse.io/acme/jobs/123', 'greenhouse'), 'https://job-boards.eu.greenhouse.io/acme');
  // A board whose name only starts with "embed" is a board, not the route.
  assert.equal(atsBoardUrlOf('https://job-boards.greenhouse.io/embedlabs/jobs/9?for=other', 'greenhouse'), 'https://job-boards.greenhouse.io/embedlabs');
  assert.equal(atsBoardUrlOf('https://job-boards.greenhouse.io/acme', 'greenhouse'), 'https://job-boards.greenhouse.io/acme');
});
