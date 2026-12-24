// tests/providers/larajobs.test.mjs — provider-contract tests for the LaraJobs
// provider (providers/larajobs.mjs), which reads the jobs employers post on the
// board out of the JSON its home page embeds (#8307).
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — larajobs');

const check = (ok, label, got) => (ok ? pass(label) : fail(`${label}, got: ${JSON.stringify(got)}`));

// One posted ad, with the fields and value shapes the live page carried on
// 2026-12-02: an ad moved over from the old site, so its id starts with v3-.
const ad = (over = {}) => ({
  id: 'v3-1-acme-laravel-developer',
  title: 'Laravel & Vue Developer',
  company: 'Acme,  Inc.',
  origin: 'direct',
  source: null,
  applyUrl: '/jobs/v3-1-acme-laravel-developer/apply',
  destinationHost: 'acme.example',
  detailsUrl: null,
  workplaces: [],
  employment: ['Full-time'],
  locations: [{ label: 'Lakeland, FL', country: null, kind: 'workplace' }],
  remoteWorldwide: false,
  salary: { amount: '$150,000', period: null },
  postedOn: '2026-11-25',
  ...over,
});

const collected = ad({
  id: 'bigco-php-developer-01abc',
  title: 'Collected PHP Developer',
  company: 'BigCo',
  origin: 'imported',
  source: 'indeed.com',
  applyUrl: '/jobs/bigco-php-developer-01abc/apply',
  detailsUrl: '/jobs/bigco-php-developer-1',
});

const homePage = (rows, group = {}) => {
  const direct = { data: rows, total: rows.length, page: 1, lastPage: 1, previousUrl: null, nextUrl: null, ...group };
  const data = { component: 'Jobs/Index', props: { groups: { direct, imported: { data: [collected], total: 2513 } } } };
  return '<!DOCTYPE html><html><head><script type="module" src="/app.js"></script></head><body>'
    + `<script data-page="app" type="application/json">${JSON.stringify(data)}</script><div id="app"></div></body></html>`;
};

const thrown = (fn) => {
  try { fn(); } catch (e) { return e.message; }
  return null;
};

try {
  const larajobsModule = await import(pathToFileURL(join(ROOT, 'providers/larajobs.mjs')).href);
  const larajobs = larajobsModule.default;
  const { parseLarajobsPage } = larajobsModule;

  check(larajobs.id === 'larajobs', 'larajobs.id is "larajobs"', larajobs.id);

  // detect(): explicit provider selection only (one board, no per-entry URL)
  const hit = larajobs.detect({ name: 'LaraJobs', provider: 'larajobs' });
  check(hit?.url === 'https://larajobs.com/', 'larajobs.detect() resolves provider:larajobs to the board', hit);
  check(larajobs.detect({ name: 'X' }) === null, 'larajobs.detect() returns null without provider:larajobs', larajobs.detect({ name: 'X' }));

  // Normalization, and the collected postings left out
  const jobs = parseLarajobsPage(homePage([ad()]));
  check(jobs.length === 1, 'keeps the posted ad and leaves out the one collected from another board', jobs);
  const expected = {
    title: 'Laravel & Vue Developer',
    company: 'Acme, Inc.',
    location: 'Lakeland, FL',
    locations: ['Lakeland, FL'],
    url: 'https://larajobs.com/jobs/v3-1-acme-laravel-developer/apply',
    employmentType: 'full_time',
    postedAt: Date.parse('2026-11-25'),
  };
  check(JSON.stringify(jobs[0]) === JSON.stringify(expected), 'normalizes title, company, location, url, employment type and date', jobs[0]);
  check(jobs.truncated === undefined, 'a complete list is not marked partial', jobs.truncated);

  // An ad posted since the rebuild (as on 2026-12-23): a new id, and often a
  // details page too. The URL is still the apply link.
  const ULID = '01m90yrgy8dk6hyjydk6zfmzq1';
  const newAd = parseLarajobsPage(homePage([ad({
    id: `acme-php-developer-${ULID}`,
    applyUrl: `/jobs/acme-php-developer-${ULID}/apply`,
    detailsUrl: '/jobs/acme-php-developer-9620',
  })]))[0];
  check(newAd?.url === `https://larajobs.com/jobs/acme-php-developer-${ULID}/apply`, 'reads an ad posted since the rebuild, keyed on its apply link', newAd);

  // The ULID that ends the id is the ad's identity; the slug before it is not.
  const identity = newAd?.listingIdentity;
  check(identity?.ats_provider === 'larajobs' && identity.board_slug === 'larajobs' && identity.posting_id === ULID && Object.keys(identity).length === 3,
    'an ad posted since the rebuild has the larajobs/larajobs/<ULID> listingIdentity', identity);
  check(!('listingIdentity' in jobs[0]), 'an ad moved over from the old site, with no ULID in its id, has no listingIdentity', jobs[0]);
  for (const id of [null, 42, '', ULID, `acme-${ULID.toUpperCase()}`, `acme-${ULID.slice(1)}`, `acme-${ULID}x`, `acme-${ULID.replace('m', 'i')}`, `acme-${ULID}/apply`]) {
    const row = parseLarajobsPage(homePage([ad({ id })]))[0];
    check(row && !('listingIdentity' in row), `an id without a ULID at its end sets no listingIdentity (${JSON.stringify(id)})`, row);
  }

  // An employer edits the title: the slug, and with it the link, changes. The
  // scanner still knows the ad (listingIdentity dedup).
  {
    const { isOfferSeen, markOfferSeen } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);
    const [before] = parseLarajobsPage(homePage([ad({ id: `acme-php-developer-${ULID}`, applyUrl: `/jobs/acme-php-developer-${ULID}/apply`, title: 'PHP Developer' })]));
    const [after] = parseLarajobsPage(homePage([ad({ id: `acme-senior-php-engineer-${ULID}`, applyUrl: `/jobs/acme-senior-php-engineer-${ULID}/apply`, title: 'Senior PHP Engineer' })]));
    const [other] = parseLarajobsPage(homePage([ad({ id: 'acme-php-developer-01m9v5ec9d9vnms5cmn3vyyqa7', applyUrl: '/jobs/acme-php-developer-01m9v5ec9d9vnms5cmn3vyyqa7/apply', title: 'PHP Developer II' })]));
    const seen = new Set();
    markOfferSeen(before, seen);
    check(before.url !== after.url && isOfferSeen(after, seen), 'an ad whose title and link changed is already seen', after);
    check(!isOfferSeen(other, seen), 'another ad of the same company is not', other);
  }

  // Location and work model
  const one = (over) => parseLarajobsPage(homePage([ad(over)]))[0];
  const offices = one({ locations: [{ label: 'Berlin, Germany' }, { label: 'Paris, France' }, { label: 'Berlin, Germany' }], workplaces: ['Hybrid'] });
  check(offices.location === 'Berlin, Germany · Paris, France' && offices.workplaceType === 'hybrid', 'joins several offices once each and reads the work model', offices);
  check(JSON.stringify(offices.locations) === '["Berlin, Germany","Paris, France"]', 'keeps the offices as separate locations, once each', offices.locations);
  const remote = one({ locations: [{ label: 'Germany', kind: 'remote_eligibility' }], workplaces: ['Remote'] });
  check(remote.location === 'Germany · Remote' && remote.workplaceType === 'remote', 'a remote ad says so in its location', remote);
  check(JSON.stringify(remote.locations) === '["Germany"]', 'the appended "Remote" stays out of locations', remote.locations);
  const onlyRemote = one({ locations: [{ label: 'Remote' }] });
  check(onlyRemote.location === 'Remote' && !('locations' in onlyRemote), 'an ad whose only label is "Remote" has no locations', onlyRemote);
  const remoteLabel = one({ locations: [{ label: 'Remote / EMEA' }], workplaces: ['Remote'] });
  check(remoteLabel.location === 'Remote / EMEA', 'a location that already says remote is kept as given', remoteLabel);
  const several = one({ workplaces: ['Hybrid', 'Remote'] });
  check(!('workplaceType' in several), 'an ad open to several work models sets no workplaceType', several);
  const bare = one({ locations: null, workplaces: null, employment: null, postedOn: null });
  check(bare.location === '' && !('locations' in bare) && !('employmentType' in bare) && !('postedAt' in bare), 'tolerates missing location, employment and date', bare);

  // Rows that cannot be used are skipped, one at a time
  const mixed = parseLarajobsPage(homePage([
    null,
    ad({ title: ' ' }),
    ad({ company: null }),
    ad({ applyUrl: null }),
    ad({ applyUrl: 'https://evil.example/jobs/1/apply' }),
    ad({ applyUrl: 'http://larajobs.com/jobs/1/apply' }),
    ad({ title: 'Kept' }),
  ]));
  check(mixed.length === 1 && mixed[0].title === 'Kept', 'skips rows with no title, employer or HTTPS link on larajobs.com', mixed);
  check(mixed.truncated?.reason === 'unreadable-rows' && mixed.truncated.fetched === 1 && mixed.truncated.total === 7,
    'a list with skipped rows is marked partial, counting the ads read', mixed.truncated);
  const mixedAndPaged = parseLarajobsPage(homePage([ad({ company: null }), ad()], { total: 9 }));
  check(mixedAndPaged.truncated?.reason === 'first-page-only+unreadable-rows' && mixedAndPaged.truncated.fetched === 1 && mixedAndPaged.truncated.total === 9,
    'skipped rows on a first page report both, against the board total', mixedAndPaged.truncated);
  const mixedAndNext = parseLarajobsPage(homePage([ad({ company: null }), ad()], { nextUrl: 'https://larajobs.com?direct_page=2' }));
  check(mixedAndNext.truncated?.reason === 'first-page-only+unreadable-rows' && mixedAndNext.truncated.fetched === 1 && !('total' in mixedAndNext.truncated),
    'skipped rows and a next page report both, with no total claimed', mixedAndNext.truncated);

  // Empty board vs broken page
  check(parseLarajobsPage(homePage([])).length === 0, 'an empty list is an empty board', null);
  const broken = [
    ['an empty body', '', /no data-page JSON/],
    ['a null body', null, /no data-page JSON/],
    ['a page without the JSON', '<html><body><h1>LaraJobs</h1></body></html>', /no data-page JSON/],
    ['JSON that does not parse', '<script data-page="app" type="application/json">{"props":</script>', /failed to parse/],
    ['JSON without the posted list', '<script data-page="app" type="application/json">{"props":{"groups":{}}}</script>', /no props\.groups\.direct\.data list/],
    ['a list with no readable row', homePage([{ name: 'renamed' }]), /none readable/],
  ];
  for (const [label, html, re] of broken) {
    const message = thrown(() => parseLarajobsPage(html));
    check(message !== null && re.test(message), `throws on ${label}`, message);
  }

  // A list longer than the page is reported as partial
  const byUrl = parseLarajobsPage(homePage([ad()], { nextUrl: 'https://larajobs.com?direct_page=2' }));
  const byTotal = parseLarajobsPage(homePage([ad()], { total: 9 }));
  check(byUrl.truncated?.reason === 'first-page-only' && byUrl.truncated.fetched === 1 && !('total' in byUrl.truncated), 'a next page marks the read partial, with no total claimed', byUrl.truncated);
  check(byTotal.truncated?.reason === 'first-page-only' && byTotal.truncated.total === 9, 'a total above the rows returned marks the read partial', byTotal.truncated);

  // fetch(): one request, pinned to larajobs.com
  const calls = [];
  const fetched = await larajobs.fetch(
    { name: 'LaraJobs', provider: 'larajobs' },
    {
      transport: 'http',
      fetchText: async (url, options) => { calls.push([url, options?.redirect]); return homePage([ad()]); },
      fetchJson: async () => { throw new Error('fetchJson should not be called'); },
    },
  );
  check(fetched.length === 1 && JSON.stringify(calls) === '[["https://larajobs.com/","error"]]', 'larajobs.fetch() makes one request, to the board, with redirect:error', calls);
} catch (e) {
  fail(`larajobs provider tests crashed: ${e.message}`);
}
