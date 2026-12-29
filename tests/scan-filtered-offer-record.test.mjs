// tests/scan-filtered-offer-record.test.mjs — a filtered-out posting must not
// hold its description until the scan ends. A scan of a few thousand boards
// filters out hundreds of thousands of postings at 5-8 KB of body each, which
// is more than Node's default heap: the scan aborted out of memory.
import { readFileSync } from 'fs';
import { join } from 'path';
import { pass, fail, ROOT } from './helpers.mjs';
import { filteredOfferRecord, formatScanHistoryRow } from '../scan.mjs';

console.log('\nscan.mjs — filtered-out postings do not keep their description');

const check = (ok, label) => (ok ? pass(label) : fail(label));

const body = 'Lead discovery with customers, design integrations and ship them to production. '.repeat(10);
const job = {
  url: 'https://boards.example.com/fixture/jobs/1',
  title: 'Solutions Engineer',
  company: 'Fixture Defense',
  location: 'Remote - United States',
  description: body,
  postedAt: Date.UTC(2026, 0, 5),
  requisitionId: 'R-1',
  language: 'en',
  listingKey: 'listing_v1_x',
  employmentType: 'full_time',
  workplaceType: 'remote',
  trustScore: 60,
  trustFlags: ['missing_apply_url'],
};
const row = (offer) => formatScanHistoryRow(offer, '2026-01-06', 'skipped_title');

const record = filteredOfferRecord(job, 'fixture-api');
check(!('description' in record), 'the record drops the description');
check(job.description === body, 'the job itself is left alone');
check(/^[0-9a-f]{16}$/.test(record.fingerprint), 'the record carries the fingerprint of the body');
check(row(record) === row({ ...job, source: 'fixture-api' }), 'the scan-history row is the one the full job gives');

const { description, ...bare } = job;
check(row(filteredOfferRecord(bare, 'fixture-api')) === row({ ...bare, source: 'fixture-api' }), 'a job with no description gives the same row too');

// The scan loop itself: no filter bucket may take the whole job again. This
// matches any `*FilteredOffers` list, so a bucket added later is covered too,
// and a call wrapped across lines is still read.
const source = readFileSync(join(ROOT, 'scan.mjs'), 'utf-8');
const slimPushes = (text) => {
  const pushes = text.match(/\b\w*FilteredOffers\s*\.push\(\s*[\w{]*\(?/g) || [];
  return pushes.length > 0 && pushes.every((call) => /\(\s*filteredOfferRecord\($/.test(call));
};
check(slimPushes(source), 'every filter bucket stores the slim record');
check(!slimPushes(`${source}\nsalaryFilteredOffers.push({ ...job, source });`), 'a new filter bucket that stores the whole job is caught');
check(!slimPushes(`${source}\ntitleFilteredOffers\n  .push({ ...job, source });`), 'a wrapped call that stores the whole job is caught');
check(!slimPushes(`${source}\ntitleFilteredOffers.push(filteredOfferRecord);`), 'the helper passed without being called is caught');
