// tests/history-ats-seeds-sf-classic.test.mjs — a classic SuccessFactors
// career-site link seeds the successfactors-classic board it names.
//
// A classic career site (career<N>.successfactors.eu/career?company=<id>) names
// its board in the company= query. atsBoardUrlOf() dropped the query and kept
// the bare SAP origin, and seedOf() labelled the seed "successfactors", so the
// scan handed it to the RMK provider, which answers 404 on these hosts. Two
// companies on one SAP host also collapsed into that one seed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atsBoardUrlOf, loadHistoryAtsSeeds, parseScanHistoryAtsSeeds } from '../history-ats-seeds.mjs';
import classic from '../providers/successfactors-classic.mjs';
import successfactors from '../providers/successfactors.mjs';

test('a classic posting link seeds its board with the company id kept', () => {
  for (const [link, seed] of [
    ['https://career5.successfactors.eu/career?company=NaturgyP&career_ns=job_listing&career_job_req_id=123&rcm_site_locale=es_ES',
      'https://career5.successfactors.eu/career?company=NaturgyP'],
    ['https://career2.successfactors.com/career?company=acme&navBarLevel=JOB_SEARCH',
      'https://career2.successfactors.com/career?company=acme'],
    // An http:// link: SAP serves these boards over HTTPS only.
    ['http://career8.successfactors.com/career/?company=Globex_1#top',
      'https://career8.successfactors.com/career?company=Globex_1'],
  ]) {
    assert.equal(atsBoardUrlOf(link, 'successfactors'), seed, link);
    assert.ok(classic.detect({ careers_url: seed }), `classic provider reads ${seed}`);
    assert.equal(successfactors.detect({ careers_url: seed }), null, `RMK provider leaves ${seed}`);
  }
});

test('a classic link with no usable company id gives no seed', () => {
  for (const link of [
    'https://career5.successfactors.eu/career',
    'https://career5.successfactors.eu/career?career_ns=job_listing',
    'https://career5.successfactors.eu/career?company=bad%2Fid',
  ]) {
    assert.equal(atsBoardUrlOf(link, 'successfactors'), null, link);
  }
});

test('an RMK link on a SuccessFactors host keeps its seed', () => {
  const link = 'https://jobs.successfactors.eu/acme/job/Berlin-Engineer/123/';
  assert.equal(atsBoardUrlOf(link, 'successfactors'), 'https://jobs.successfactors.eu/acme');
  assert.deepEqual(parseScanHistoryAtsSeeds([
    'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\tlocation',
    `${link}\t2026-11-04\tsuccessfactors\tEngineer\tAcme\tadded\tBerlin`,
  ].join('\n')).map(({ vendor }) => vendor), ['successfactors']);
});

test('classic links from different companies on one SAP host seed one classic board each', () => {
  const root = mkdtempSync(join(tmpdir(), 'history-seeds-sf-classic-'));
  try {
    const trackerPath = join(root, 'applications.md');
    writeFileSync(trackerPath, [
      '# Applications Tracker',
      '',
      '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |',
      '|---|---|---|---|---|---|---|---|---|---|',
      '| 1 | 2026-11-02 | Naturgy | Engineer | 4.1/5 | Applied | ❌ | — | | https://career5.successfactors.eu/career?company=NaturgyP&career_ns=job_listing&career_job_req_id=1 |',
    ].join('\n'));
    const scanHistoryPath = join(root, 'scan-history.tsv');
    writeFileSync(scanHistoryPath, [
      'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\tlocation',
      'https://career5.successfactors.eu/career?company=GlobexP&career_ns=job_listing&career_job_req_id=2\t2026-11-04\tsuccessfactors-classic\tAnalyst\tGlobex\tadded\t',
      'https://career5.successfactors.eu/career?company=NaturgyP&career_ns=job_listing&career_job_req_id=3\t2026-11-04\tsuccessfactors-classic\tAnalyst\tNaturgy\tadded\t',
    ].join('\n'));
    const seeds = loadHistoryAtsSeeds({ dataRoot: root, trackerPath, scanHistoryPath });
    assert.deepEqual(seeds.map(({ company, vendor, careersUrl }) => [company, vendor, careersUrl]), [
      ['Naturgy', 'successfactors-classic', 'https://career5.successfactors.eu/career?company=NaturgyP'],
      ['Globex', 'successfactors-classic', 'https://career5.successfactors.eu/career?company=GlobexP'],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
