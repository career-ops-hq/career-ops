// tests/history-ats-seeds-varbi-adp-myjobs.test.mjs — a Varbi or ADP myjobs
// posting in the user's history seeds the board its provider reads.
//
// providers/varbi.mjs reads <tenant>.varbi.com and providers/adp-myjobs.mjs
// reads myjobs.adp.com/<site>/, but ats-vendor.mjs had no rule for either
// host. atsVendorOf() gave the hostname (acme.varbi.com, myjobs.adp.com), so
// `scan-ats-full.mjs --history-seeds` counted these boards "without a scanner
// provider" and never scanned them, and a Varbi posting kept its own path:
// two postings on one board gave two seeds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atsVendorOf } from '../ats-vendor.mjs';
import { atsBoardUrlOf, loadHistoryAtsSeeds } from '../history-ats-seeds.mjs';
import { parseArgs, runHistorySeedScan } from '../scan-ats-full.mjs';
import varbi from '../providers/varbi.mjs';
import adpMyjobs, { buildPostingUrl, resolveSite } from '../providers/adp-myjobs.mjs';

const PROVIDERS = { varbi, 'adp-myjobs': adpMyjobs };

// The board a provider reads from a careers_url, or null. Varbi's feed URL
// names the tenant; every myjobs site shares one list URL, so the site slug
// names the board.
const BOARD_OF = {
  varbi: (url) => varbi.detect({ name: 'Acme', careers_url: url })?.url ?? null,
  'adp-myjobs': (url) => (adpMyjobs.detect({ name: 'Acme', careers_url: url }) ? resolveSite({ careers_url: url }) : null),
};

// [provider id, the board's careers page, two postings on it in the form the
// provider writes job.url, the seed]
const BOARDS = [
  ['varbi', 'https://acme.varbi.com/se/',
    ['https://acme.varbi.com/en/what:job/jobID:101/', 'https://acme.varbi.com/se/what:job/jobID:102'],
    'https://acme.varbi.com'],
  ['adp-myjobs', 'https://myjobs.adp.com/acme/cx/job-listing',
    [buildPostingUrl('acme', '9000123'), buildPostingUrl('acme', '9000124')],
    'https://myjobs.adp.com/acme/cx/job-listing'],
];

test('atsVendorOf names the provider of a Varbi or ADP myjobs posting', () => {
  for (const [id, , postings] of BOARDS) {
    for (const posting of postings) assert.equal(atsVendorOf(posting), id, posting);
  }
});

test('www.varbi.com and look-alike hosts keep their hostname, and neither provider reads them', () => {
  for (const [url, host] of [
    ['https://www.varbi.com/', 'www.varbi.com'],
    ['https://varbi.com/', 'varbi.com'],
    ['https://evilvarbi.com/se/what:job/jobID:1', 'evilvarbi.com'],
    ['https://a.b.varbi.com/se/', 'a.b.varbi.com'],
    ['https://acme.varbi.com.example.org/se/', 'acme.varbi.com.example.org'],
    ['https://myjobs.adp.com.example.org/acme/cx/job-listing', 'myjobs.adp.com.example.org'],
    ['https://acme.myjobs.adp.com/acme/cx/job-listing', 'acme.myjobs.adp.com'],
  ]) {
    assert.equal(atsVendorOf(url), host, url);
    for (const provider of Object.values(PROVIDERS)) {
      assert.equal(provider.detect({ name: 'Acme', careers_url: url }), null, `${provider.id}: ${url}`);
    }
  }
});

test('two postings on one board give one seed, which the provider reads as that board', () => {
  for (const [id, careersPage, postings, seed] of BOARDS) {
    const board = BOARD_OF[id](careersPage);
    assert.ok(board, `${id} reads ${careersPage}`);
    assert.equal(BOARD_OF[id](seed), board, `${id}: ${seed} reads as ${careersPage}`);
    for (const posting of postings) {
      assert.equal(atsBoardUrlOf(posting), seed, posting);
      assert.equal(BOARD_OF[id](posting), board, `${id}: ${posting} names the same board`);
    }
  }
});

test('an http:// link seeds the HTTPS board, and a myjobs route that names no site gives no seed', () => {
  assert.equal(atsBoardUrlOf('http://acme.varbi.com/se/what:job/jobID:103'), 'https://acme.varbi.com');
  assert.equal(
    atsBoardUrlOf('http://myjobs.adp.com/acme/cx/job-details?rb=CareerSite&reqId=9000125'),
    'https://myjobs.adp.com/acme/cx/job-listing',
  );
  for (const url of [
    'https://myjobs.adp.com/',
    'https://myjobs.adp.com/public/staffing/v1/career-site/acme',
    'https://myjobs.adp.com/admin/acme',
  ]) {
    assert.equal(adpMyjobs.detect({ name: 'Acme', careers_url: url }), null, `provider: ${url}`);
    assert.equal(atsBoardUrlOf(url), null, url);
  }
});

test('--history-seeds gives one seed per board and scans each through its provider', async () => {
  const root = mkdtempSync(join(tmpdir(), 'history-seeds-varbi-adp-myjobs-'));
  try {
    const scanHistoryPath = join(root, 'scan-history.tsv');
    writeFileSync(scanHistoryPath, [
      'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\tlocation',
      ...[
        ['https://acme.varbi.com/en/what:job/jobID:101/', 'Acme AB'],
        ['https://acme.varbi.com/se/what:job/jobID:102', 'Acme AB'],
        ['https://globex.varbi.com/se/what:job/jobID:201', 'Globex AB'],
        ['https://globex.varbi.com/en/what:job/jobID:202/', 'Globex AB'],
        [buildPostingUrl('acme', '9000123'), 'Acme Inc'],
        [buildPostingUrl('acme', '9000124'), 'Acme Inc'],
        [buildPostingUrl('globex', '7000001'), 'Globex Inc'],
        [buildPostingUrl('globex', '7000002'), 'Globex Inc'],
      ].map(([url, company]) => `${url}\t2026-12-01\tscan\tEngineer\t${company}\tadded\t`),
    ].join('\n'));
    const seeds = loadHistoryAtsSeeds({ dataRoot: root, trackerPath: join(root, 'applications.md'), scanHistoryPath });
    assert.deepEqual(seeds.map(({ company, vendor, careersUrl }) => [company, vendor, careersUrl]), [
      ['Acme AB', 'varbi', 'https://acme.varbi.com'],
      ['Globex AB', 'varbi', 'https://globex.varbi.com'],
      ['Acme Inc', 'adp-myjobs', 'https://myjobs.adp.com/acme/cx/job-listing'],
      ['Globex Inc', 'adp-myjobs', 'https://myjobs.adp.com/globex/cx/job-listing'],
    ]);

    // The providers' own detect(), with fetch stubbed: no network.
    const fetched = [];
    const providers = new Map(Object.entries(PROVIDERS).map(([id, provider]) => [id, {
      ...provider,
      async fetch(entry) { fetched.push(entry.careers_url); return []; },
    }]));
    const opts = parseArgs(['node', 'scan-ats-full.mjs', '--history-seeds', '--ats', 'varbi,adp-myjobs']);
    const run = await runHistorySeedScan(seeds, providers, opts, {}, async () => {});
    assert.deepEqual(run, { total: 4, derived: 4, unsupported: 0, errors: 0, rateLimitedBoards: 0 });
    assert.deepEqual(fetched.sort(), seeds.map(({ careersUrl }) => careersUrl).sort());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
