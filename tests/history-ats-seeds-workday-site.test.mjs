// tests/history-ats-seeds-workday-site.test.mjs — a myworkdaysite.com link and
// a CXS API link seed the Workday board they name.
//
// The Workday provider reads three board forms: a myworkdayjobs.com careers
// page, the CXS API path /wday/cxs/{tenant}/{site} (#3498), and
// {wdN}.myworkdaysite.com/recruiting/{tenant}/{site}, where the tenant lives in
// the path. atsBoardUrlOf() kept the first path segment of every Workday link,
// so a myworkdaysite posting (the form the scanner itself records for those
// boards) became the seed https://wd1.myworkdaysite.com/recruiting, which the
// provider refuses, shared by every tenant on that instance. A CXS link became
// .../wday, which the provider reads as a site named "wday": the nonexistent
// /wday/cxs/{tenant}/wday/jobs endpoint, a live board that reports zero jobs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atsBoardUrlOf, loadHistoryAtsSeeds } from '../history-ats-seeds.mjs';
import workday from '../providers/workday.mjs';

test('a myworkdaysite link seeds its board, and the provider reads that seed as the link\'s board', () => {
  for (const [link, seed] of [
    ['https://wd1.myworkdaysite.com/recruiting/acme/External/job/Austin-TX/Software-Engineer_R123', 'https://wd1.myworkdaysite.com/recruiting/acme/External'],
    ['https://wd3.myworkdaysite.com/recruiting/acme_corp/Careers/details/Analyst_JR-7?q=1', 'https://wd3.myworkdaysite.com/recruiting/acme_corp/Careers'],
    ['https://wd1.myworkdaysite.com/recruiting/acme/External', 'https://wd1.myworkdaysite.com/recruiting/acme/External'],
  ]) {
    assert.equal(atsBoardUrlOf(link, 'workday'), seed, link);
    const board = workday.detect({ careers_url: seed });
    assert.ok(board, `provider reads ${seed}`);
    assert.deepEqual(board, workday.detect({ careers_url: link }), link);
  }
});

test('a myworkdaysite link copied from the browser, with its locale, seeds the same board', () => {
  // The career site shows /en-US/ before /recruiting/, so a link the user
  // pasted (a report's **URL:**, read through the tracker) carries it. The
  // provider reads the board only without the locale, so the seed drops it,
  // as it already does for a myworkdayjobs link.
  const plain = 'https://wd5.myworkdaysite.com/recruiting/acme/External/job/Austin-TX/Engineer_R1';
  const seed = 'https://wd5.myworkdaysite.com/recruiting/acme/External';
  assert.equal(atsBoardUrlOf(plain, 'workday'), seed);
  for (const locale of ['en-US', 'fr-CA']) {
    const link = plain.replace('/recruiting/', `/${locale}/recruiting/`);
    assert.equal(atsBoardUrlOf(link, 'workday'), seed, link);
  }
  assert.ok(workday.detect({ careers_url: seed }), `provider reads ${seed}`);
});

test('a CXS API link seeds the board it names, not a site called "wday"', () => {
  for (const [link, seed, api] of [
    ['https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/External/jobs',
      'https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/External',
      'https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/External/jobs'],
    // The host label and the tenant can differ; the seed keeps both.
    ['https://careers.wd1.myworkdayjobs.com/wday/cxs/acmecorp/Global/job/London/Analyst_R9',
      'https://careers.wd1.myworkdayjobs.com/wday/cxs/acmecorp/Global',
      'https://careers.wd1.myworkdayjobs.com/wday/cxs/acmecorp/Global/jobs'],
  ]) {
    assert.equal(atsBoardUrlOf(link, 'workday'), seed, link);
    assert.deepEqual(workday.detect({ careers_url: seed }), { url: api }, seed);
  }
});

test('a myworkdaysite or CXS link that names no board gives no seed', () => {
  for (const link of [
    'https://wd1.myworkdaysite.com/',
    'https://wd1.myworkdaysite.com/recruiting',
    'https://wd1.myworkdaysite.com/recruiting/acme',
    'https://wd1.myworkdaysite.com/recruiting/acme.corp/External',
    'https://acme.wd5.myworkdayjobs.com/wday/cxs/acme',
  ]) {
    assert.equal(atsBoardUrlOf(link, 'workday'), null, link);
  }
});

test('myworkdaysite links from different tenants seed one board each', () => {
  const root = mkdtempSync(join(tmpdir(), 'history-seeds-workday-'));
  try {
    const trackerPath = join(root, 'applications.md');
    writeFileSync(trackerPath, [
      '# Applications Tracker',
      '',
      '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |',
      '|---|---|---|---|---|---|---|---|---|---|',
      '| 1 | 2026-11-02 | Acme | Engineer | 4.1/5 | Applied | ❌ | — | | https://wd1.myworkdaysite.com/recruiting/acme/External/job/Austin/Engineer_R1 |',
    ].join('\n'));
    const scanHistoryPath = join(root, 'scan-history.tsv');
    writeFileSync(scanHistoryPath, [
      'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\tlocation',
      'https://wd1.myworkdaysite.com/recruiting/globex/Careers/job/Remote/Analyst_R2\t2026-11-04\tworkday\tAnalyst\tGlobex\tadded\tRemote',
    ].join('\n'));
    const seeds = loadHistoryAtsSeeds({ dataRoot: root, trackerPath, scanHistoryPath });
    assert.deepEqual(seeds.map(({ company, careersUrl }) => [company, careersUrl]), [
      ['Acme', 'https://wd1.myworkdaysite.com/recruiting/acme/External'],
      ['Globex', 'https://wd1.myworkdaysite.com/recruiting/globex/Careers'],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('control: myworkdayjobs posting links reduce to their careers page as before', () => {
  assert.equal(atsBoardUrlOf('https://acme.wd5.myworkdayjobs.com/External/job/Austin/Engineer_R1'), 'https://acme.wd5.myworkdayjobs.com/External');
  assert.equal(atsBoardUrlOf('https://acme.wd5.myworkdayjobs.com/en-US/External/job/Austin/Engineer_R1'), 'https://acme.wd5.myworkdayjobs.com/External');
  // A site whose name only starts with "wday" is a site, not the CXS route.
  assert.equal(atsBoardUrlOf('https://acme.wd5.myworkdayjobs.com/wdayCareers/job/X/R1'), 'https://acme.wd5.myworkdayjobs.com/wdayCareers');
});
