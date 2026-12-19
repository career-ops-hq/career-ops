// tests/providers/nofluffjobs.test.mjs — moved verbatim from test-all.mjs (#1440).
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { buildWorkplacePolicy } from '../../providers/_country.mjs';

console.log('\nProvider — nofluffjobs');

try {
  const nofluffjobsModule = await import(pathToFileURL(join(ROOT, 'providers/nofluffjobs.mjs')).href);
  const nfj = nofluffjobsModule.default;
  const { parseNoFluffJobsResponse } = nofluffjobsModule;

  if (nfj.id === 'nofluffjobs') pass('nofluffjobs.id is "nofluffjobs"');
  else fail(`nofluffjobs.id is ${JSON.stringify(nfj.id)}`);

  if (nfj.detect({ name: 'NoFluff', careers_url: 'https://nofluffjobs.com/pl' })?.url) {
    pass('nofluffjobs.detect() matches nofluffjobs.com URL');
  } else {
    fail('nofluffjobs.detect() should match nofluffjobs.com URL');
  }

  if (nfj.detect({ name: 'X', careers_url: 'https://evil.example/nofluffjobs.com/pl' }) === null) {
    pass('nofluffjobs.detect() rejects path-spoofed URLs');
  } else {
    fail('nofluffjobs.detect() must reject path-spoofed URLs');
  }

  const fakeResponse = {
    postings: [
      {
        title: 'Frontend Engineer',
        name: 'ExampleCo',
        url: 'frontend-engineer-remote',
        posted: 1781270000000,
        fullyRemote: true,
        location: { places: [{ city: 'Kraków', country: { name: 'Poland' } }] },
      },
      {
        title: 'Backend Engineer',
        name: 'ExampleCo',
        url: 'backend-engineer-remote',
        fullyRemote: true,
        location: { places: [{ city: 'Berlin', country: { name: 'Germany' } }] },
      },
      {
        title: 'Data Engineer',
        name: 'ExampleCo',
        url: 'data-engineer-remote',
        fullyRemote: true,
        location: { places: [] },
      },
      { title: '', name: 'Broken', url: 'missing-title' },
      7,
    ],
    totalPages: 1,
  };

  const parsed = parseNoFluffJobsResponse(fakeResponse);
  if (parsed.length === 3) pass('nofluffjobs parser filters malformed rows');
  else fail(`nofluffjobs parser returned ${parsed.length} rows, expected 3`);

  if (parsed[0].title === 'Frontend Engineer' && parsed[0].url === 'https://nofluffjobs.com/pl/job/frontend-engineer-remote') {
    pass('nofluffjobs parser maps title and URL');
  } else {
    fail(`nofluffjobs parser mapped title/url incorrectly: ${JSON.stringify(parsed[0])}`);
  }

  if (parsed[0].company === 'ExampleCo' && parsed[0].location === 'Remote, Kraków, Poland' && parsed[0].postedAt === 1781270000000) {
    pass('nofluffjobs parser maps company, location, and postedAt');
  } else {
    fail(`nofluffjobs parser mapped fields incorrectly: ${JSON.stringify(parsed[0])}`);
  }

  const polandPolicy = buildWorkplacePolicy({
    onsite_locations: ['Warsaw', 'Warszawa'],
    onsite_countries: ['Poland'],
    remote_countries: ['Poland'],
    remote_regions: ['EU', 'European Union'],
  });
  if (polandPolicy(parsed[0].location, parsed[0].title).eligible) {
    pass('remote Polish city posting retains country evidence for workplace policy');
  } else {
    fail('remote Polish city posting should pass the Poland workplace policy');
  }
  if (polandPolicy(parsed[1].location, parsed[1].title).reason === 'remote_country_restricted') {
    pass('remote German posting remains outside the Poland workplace policy');
  } else {
    fail('remote German posting should remain outside the Poland workplace policy');
  }
  if (polandPolicy(parsed[2].location, parsed[2].title).reason === 'remote_eligibility_unconfirmed') {
    pass('bare remote label remains unconfirmed without country evidence');
  } else {
    fail('bare remote label should remain unconfirmed without country evidence');
  }

  const multiPlace = parseNoFluffJobsResponse({
    postings: [{
      title: 'Backend Engineer',
      name: 'ExampleCo',
      url: 'backend-engineer-multiple-locations',
      location: {
        places: [
          { city: 'Warsaw' },
          { city: 'Berlin', country: { name: 'Germany' } },
        ],
      },
    }],
  })[0];
  if (multiPlace.location === 'Warsaw; Berlin, Germany' && polandPolicy(multiPlace.location, multiPlace.title).eligible) {
    pass('multiple places keep country evidence scoped to its city');
  } else {
    fail(`multiple places should retain distinct city-country groups: ${JSON.stringify(multiPlace)}`);
  }

  let capturedUrl = '';
  let capturedOpts = null;
  const fetched = await nfj.fetch(
    { name: 'NoFluffJobs', careers_url: 'https://nofluffjobs.com/pl', max_pages: 1 },
    {
      transport: 'http',
      fetchJson: async (url, opts) => {
        capturedUrl = url;
        capturedOpts = opts;
        return fakeResponse;
      },
      fetchText: async () => '',
    },
  );
  if (fetched.length === 3 && capturedUrl.startsWith('https://nofluffjobs.com/api/search/posting?')) {
    pass('nofluffjobs.fetch() uses search posting API endpoint');
  } else {
    fail(`nofluffjobs.fetch() endpoint/result wrong: ${capturedUrl} ${JSON.stringify(fetched)}`);
  }

  if (capturedOpts && capturedOpts.method === 'POST' && capturedOpts.redirect === 'error') {
    pass('nofluffjobs.fetch() uses POST and redirect:"error"');
  } else {
    fail(`nofluffjobs.fetch() should use POST and redirect:"error", got ${JSON.stringify(capturedOpts)}`);
  }

  let ssrfRejected = false;
  try {
    await nfj.fetch({ name: 'Evil', careers_url: 'https://evil.example/pl' }, { transport: 'http', fetchJson: async () => fakeResponse, fetchText: async () => '' });
  } catch (e) {
    if (e.message.includes('trusted nofluffjobs.com')) ssrfRejected = true;
  }
  if (ssrfRejected) pass('nofluffjobs.fetch() rejects untrusted host');
  else fail('nofluffjobs.fetch() should reject untrusted host');

  let badShape = false;
  try {
    parseNoFluffJobsResponse({ jobs: [] });
  } catch (e) {
    if (e.message.includes('unexpected API response')) badShape = true;
  }
  if (badShape) pass('nofluffjobs parser throws on bad response shape');
  else fail('nofluffjobs parser should throw on bad response shape');

  // The search API returns one row per place a job lists (each city, each
  // province, "Remote"), all sharing `reference`, with a different `url` per row.
  const variant = (slug, id) => ({
    id, reference: 'IB7Q1VK5', title: 'Senior ServiceNow Consultant', name: 'Sii Polska',
    url: slug, posted: 1795687103221, fullyRemote: false,
    location: { places: [{ city: 'Remote' }, { city: 'Kraków' }, { city: 'Warszawa' }] },
  });
  const variantResponse = {
    postings: [
      variant('sn-consultant-sii-polska-warszawa', 'sn-Warszawa'),
      variant('sn-consultant-sii-polska-krakow', 'sn-Kraków'),
      variant('sn-consultant-sii-polska-remote', 'sn-Remote'),
      { id: 'o', reference: 'OTHER001', title: 'Senior ServiceNow Consultant', name: 'Sii Polska', url: 'sn-consultant-sii-polska-other', location: { places: [{ city: 'Gdańsk' }] } },
    ],
    totalPages: 1,
  };
  const grouped = parseNoFluffJobsResponse(variantResponse);
  if (grouped.length === 2) pass('nofluffjobs parser collapses the per-place rows of one posting');
  else fail(`nofluffjobs parser returned ${grouped.length} rows for 3 variants + 1 other posting, expected 2`);
  if (grouped[0]?.url === 'https://nofluffjobs.com/pl/job/sn-consultant-sii-polska-krakow') {
    pass('nofluffjobs keeps the same variant (smallest slug) whatever the row order');
  } else {
    fail(`nofluffjobs kept ${grouped[0]?.url}, expected the krakow variant`);
  }
  const reversed = parseNoFluffJobsResponse({ postings: [...variantResponse.postings].reverse() });
  if (reversed.some(j => j.url.endsWith('-krakow')) && reversed.length === 2) pass('nofluffjobs variant choice is order independent');
  else fail('nofluffjobs variant choice depends on row order');

  const pages = [
    { postings: variantResponse.postings.slice(0, 2), totalPages: 2 },
    { postings: [variantResponse.postings[2], variantResponse.postings[3]], totalPages: 2 },
  ];
  let call = 0;
  const swept = await nfj.fetch(
    { name: 'NoFluff', careers_url: 'https://nofluffjobs.com/pl', max_pages: 2 },
    { transport: 'http', fetchJson: async () => pages[call++], fetchText: async () => '' },
  );
  if (swept.length === 2) pass('nofluffjobs.fetch() collapses a posting whose rows span pages');
  else fail(`nofluffjobs.fetch() returned ${swept.length} jobs, expected 2`);

  // The smallest slug sits on page two, after larger slugs were already kept.
  const late = [
    { postings: [variantResponse.postings[0], variantResponse.postings[2]], totalPages: 2 },
    { postings: [variantResponse.postings[1], variantResponse.postings[3]], totalPages: 2 },
  ];
  let lateCall = 0;
  const lateSwept = await nfj.fetch(
    { name: 'NoFluff', careers_url: 'https://nofluffjobs.com/pl', max_pages: 2 },
    { transport: 'http', fetchJson: async () => late[lateCall++], fetchText: async () => '' },
  );
  if (lateSwept.length === 2 && lateSwept.some(j => j.url === 'https://nofluffjobs.com/pl/job/sn-consultant-sii-polska-krakow')) {
    pass('nofluffjobs.fetch() keeps the smallest slug when it arrives on a later page');
  } else {
    fail(`nofluffjobs.fetch() kept ${lateSwept.map(j => j.url).join(', ')}, expected the krakow variant`);
  }

  const noRef = parseNoFluffJobsResponse({ postings: [
    { title: 'A', name: 'X', url: 'a-x-1', location: { places: [{ city: 'Łódź' }] } },
    { title: 'A', name: 'X', url: 'a-x-2', location: { places: [{ city: 'Poznań' }] } },
  ] });
  if (noRef.length === 2) pass('nofluffjobs rows without a reference stay separate');
  else fail(`nofluffjobs rows without a reference returned ${noRef.length}, expected 2`);
} catch (e) {
  fail(`nofluffjobs provider tests crashed: ${e.message}`);
}
