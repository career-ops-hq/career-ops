// tests/history-ats-seeds-rippling-paths.test.mjs — a Rippling link with a
// locale or /embed/ before the board slug seeds that board.
//
// Rippling serves one board under /<slug>, /<locale>/<slug>, /embed/<slug> and
// /<locale>/embed/<slug>. The provider reads all four through
// ripplingBoardSlug() (#8027), but atsBoardUrlOf() kept the first path
// segment, so /en-GB/acme/jobs/… became the seed https://ats.rippling.com/en-GB
// and every embed link became https://ats.rippling.com/embed. The provider
// refuses both, so `scan-ats-full.mjs --history-seeds` spent a --limit slot on
// a dead seed and never scanned the board behind the link.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atsBoardUrlOf, loadHistoryAtsSeeds } from '../history-ats-seeds.mjs';
import rippling from '../providers/rippling.mjs';

test('a link with a locale or /embed/ seeds its board, and the provider reads that seed', () => {
  for (const [link, seed] of [
    ['https://ats.rippling.com/en-GB/acme/jobs/1b2c3d4e', 'https://ats.rippling.com/acme'],
    ['https://ats.rippling.com/embed/acme-inc/jobs', 'https://ats.rippling.com/acme-inc'],
    ['https://ats.rippling.com/en-US/embed/acme-inc/jobs/1b2c3d4e?jobSite=LinkedIn', 'https://ats.rippling.com/acme-inc'],
    ['https://ats.rippling.com/Embed/acme/jobs', 'https://ats.rippling.com/acme'],
  ]) {
    assert.equal(atsBoardUrlOf(link, 'rippling'), seed, link);
    const board = rippling.detect({ careers_url: seed });
    assert.ok(board, `provider reads ${seed}`);
    // The seed names the same board the provider reads from the link itself.
    assert.deepEqual(board, rippling.detect({ careers_url: link }), link);
  }
  assert.equal(atsBoardUrlOf('http://ats.rippling.com/fr-FR/acme/jobs'), 'https://ats.rippling.com/acme');
});

test('a link that names no board gives no seed', () => {
  for (const link of [
    'https://ats.rippling.com/',
    'https://ats.rippling.com/en-GB',
    'https://ats.rippling.com/embed',
    'https://ats.rippling.com/en-GB/embed/',
    'https://ats.rippling.com/api/v2/board/acme/jobs',
    'https://ats.rippling.com/cdn-cgi/l/email-protection',
  ]) {
    assert.equal(rippling.detect({ careers_url: link }), null, `provider: ${link}`);
    assert.equal(atsBoardUrlOf(link, 'rippling'), null, link);
  }
});

test('embed links from different companies seed one board each', () => {
  const root = mkdtempSync(join(tmpdir(), 'history-seeds-rippling-'));
  try {
    const trackerPath = join(root, 'applications.md');
    writeFileSync(trackerPath, [
      '# Applications Tracker',
      '',
      '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |',
      '|---|---|---|---|---|---|---|---|---|---|',
      '| 1 | 2026-11-02 | Acme | Engineer | 4.1/5 | Applied | ❌ | — | | https://ats.rippling.com/embed/acme/jobs/1b2c3d4e |',
      '| 2 | 2026-11-03 | Globex | Analyst | 3.9/5 | Evaluated | ❌ | — | | https://ats.rippling.com/embed/globex/jobs/5f6a7b8c |',
    ].join('\n'));
    const scanHistoryPath = join(root, 'scan-history.tsv');
    writeFileSync(scanHistoryPath, [
      'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\tlocation',
      'https://ats.rippling.com/en-GB/initech/jobs/9d8e7f6a\t2026-11-04\trippling\tDesigner\tInitech\tadded\tLondon',
    ].join('\n'));
    const seeds = loadHistoryAtsSeeds({ dataRoot: root, trackerPath, scanHistoryPath });
    assert.deepEqual(seeds.map(({ company, careersUrl }) => [company, careersUrl]), [
      ['Acme', 'https://ats.rippling.com/acme'],
      ['Globex', 'https://ats.rippling.com/globex'],
      ['Initech', 'https://ats.rippling.com/initech'],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('control: posting and board links reduce to their board as before', () => {
  assert.equal(atsBoardUrlOf('https://ats.rippling.com/acme/jobs/1b2c3d4e'), 'https://ats.rippling.com/acme');
  assert.equal(atsBoardUrlOf('https://ats.rippling.com/acme/jobs'), 'https://ats.rippling.com/acme');
  // A board whose name only starts with "embed" is a board, not the route.
  assert.equal(atsBoardUrlOf('https://ats.rippling.com/embedded-co/jobs/1'), 'https://ats.rippling.com/embedded-co');
  // A two-letter board id is not a locale.
  assert.equal(atsBoardUrlOf('https://ats.rippling.com/ab/jobs/1'), 'https://ats.rippling.com/ab');
});
