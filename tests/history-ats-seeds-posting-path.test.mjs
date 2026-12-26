// tests/history-ats-seeds-posting-path.test.mjs — a Deel, Kula, Darwinbox,
// Paycom or CareerPuck posting seeds its board, not itself.
//
// Each of these providers reads a board from part of the URL (a slug, a
// company id, a client key, a permalink) and ignores the posting path after
// it. atsBoardUrlOf() kept the whole posting path, so every recorded posting
// became its own seed. Seeds are deduplicated before detect() runs, so
// `scan-ats-full.mjs --history-seeds` fetched one board once per posting and
// spent --limit slots on the copies.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atsBoardUrlOf, loadHistoryAtsSeeds } from '../history-ats-seeds.mjs';
import careerpuck from '../providers/careerpuck.mjs';
import darwinbox from '../providers/darwinbox.mjs';
import deel from '../providers/deel.mjs';
import kula from '../providers/kula.mjs';
import paycom from '../providers/paycom.mjs';

const PAYCOM_KEY = '0123456789ABCDEF0123456789ABCDEF';

// [vendor, provider, two postings on one board, the board seed]
const CASES = [
  ['deel', deel, [
    'https://jobs.deel.com/acme/job-details/a1b2c3/overview',
    'https://jobs.deel.com/acme/job-details/d4e5f6/overview',
  ], 'https://jobs.deel.com/acme'],
  ['kula', kula, [
    'https://careers.kula.ai/acme/101',
    'https://careers.kula.ai/acme/202/apply',
  ], 'https://careers.kula.ai/acme'],
  ['darwinbox', darwinbox, [
    'https://acme.darwinbox.in/ms/candidatev2/a6f1c2e/careers/jobDetails/a1',
    'https://acme.darwinbox.in/ms/candidatev2/a6f1c2e/careers/jobDetails/b2',
  ], 'https://acme.darwinbox.in/ms/candidatev2/a6f1c2e/careers/allJobs'],
  ['paycom', paycom, [
    `https://www.paycomonline.net/v4/ats/web.php/portal/${PAYCOM_KEY}/jobs/111`,
    `https://www.paycomonline.net/v4/ats/web.php/portal/${PAYCOM_KEY}/jobs/222`,
  ], `https://www.paycomonline.net/v4/ats/web.php/portal/${PAYCOM_KEY}/career-page`],
  ['careerpuck', careerpuck, [
    'https://app.careerpuck.com/job-board/acme/job/1',
    'https://app.careerpuck.com/job-board/acme/job/2',
  ], 'https://app.careerpuck.com/job-board/acme'],
];

test('a posting seeds the board the provider reads from it', () => {
  for (const [vendor, provider, postings, seed] of CASES) {
    for (const link of postings) {
      assert.equal(atsBoardUrlOf(link), seed, link);
      // The provider reads the same board from the seed as from the posting.
      const board = provider.detect({ careers_url: seed });
      assert.ok(board, `${vendor} provider reads ${seed}`);
      assert.deepEqual(board, provider.detect({ careers_url: link }), link);
    }
  }
});

test('two postings on one board give one seed', () => {
  const root = mkdtempSync(join(tmpdir(), 'history-seeds-posting-path-'));
  try {
    const trackerPath = join(root, 'applications.md');
    writeFileSync(trackerPath, [
      '# Applications Tracker',
      '',
      '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |',
      '|---|---|---|---|---|---|---|---|---|---|',
      ...CASES.map(([vendor, , postings]) =>
        `| 1 | 2026-11-02 | Acme ${vendor} | Engineer | 4.1/5 | Applied | ❌ | — | | ${postings[0]} |`),
    ].join('\n'));
    const scanHistoryPath = join(root, 'scan-history.tsv');
    writeFileSync(scanHistoryPath, [
      'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\tlocation',
      ...CASES.map(([vendor, , postings]) =>
        `${postings[1]}\t2026-11-04\t${vendor}\tDesigner\tAcme ${vendor}\tadded\tRemote`),
    ].join('\n'));
    const seeds = loadHistoryAtsSeeds({ dataRoot: root, trackerPath, scanHistoryPath });
    assert.deepEqual(
      seeds.map(({ vendor, careersUrl }) => [vendor, careersUrl]),
      CASES.map(([vendor, , , seed]) => [vendor, seed]),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('an http:// posting is upgraded to the https board the provider reads', () => {
  for (const [, , postings, seed] of CASES) {
    assert.equal(atsBoardUrlOf(postings[0].replace(/^https:/, 'http:')), seed, postings[0]);
  }
});

test('a link that names no board gives no seed', () => {
  for (const [vendor, provider, link] of [
    ['deel', deel, 'https://jobs.deel.com/'],
    ['kula', kula, 'https://careers.kula.ai/api/v1/jobs'],
    ['darwinbox', darwinbox, 'https://acme.darwinbox.in/ms/candidate/careers'],
    ['paycom', paycom, 'https://www.paycomonline.net/v4/ats/web.php/portal/not-a-key/jobs/1'],
    ['careerpuck', careerpuck, 'https://app.careerpuck.com/login'],
  ]) {
    assert.equal(provider.detect({ careers_url: link }), null, `${vendor} provider: ${link}`);
    assert.equal(atsBoardUrlOf(link, vendor), null, link);
  }
});
