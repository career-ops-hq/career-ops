// tests/providers/nofluffjobs.test.mjs — moved verbatim from test-all.mjs (#1440).
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { boardTruncation } from '../../lib/board-truncation.mjs';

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
        location: { places: [{ city: 'Kraków' }] },
      },
      { title: '', name: 'Broken', url: 'missing-title' },
      7,
    ],
    totalPages: 1,
  };

  const parsed = parseNoFluffJobsResponse(fakeResponse);
  if (parsed.length === 1) pass('nofluffjobs parser filters malformed rows');
  else fail(`nofluffjobs parser returned ${parsed.length} rows, expected 1`);

  if (parsed[0].title === 'Frontend Engineer' && parsed[0].url === 'https://nofluffjobs.com/pl/job/frontend-engineer-remote') {
    pass('nofluffjobs parser maps title and URL');
  } else {
    fail(`nofluffjobs parser mapped title/url incorrectly: ${JSON.stringify(parsed[0])}`);
  }

  if (parsed[0].company === 'ExampleCo' && parsed[0].location === 'Remote, Kraków' && parsed[0].postedAt === 1781270000000) {
    pass('nofluffjobs parser maps company, location, and postedAt');
  } else {
    fail(`nofluffjobs parser mapped fields incorrectly: ${JSON.stringify(parsed[0])}`);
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
  if (fetched.length === 1 && capturedUrl.startsWith('https://nofluffjobs.com/api/search/posting?')) {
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
    { name: 'NoFluff', careers_url: 'https://nofluffjobs.com/pl', max_pages: 2, page_size: 2 },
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
    { name: 'NoFluff', careers_url: 'https://nofluffjobs.com/pl', max_pages: 2, page_size: 2 },
    { transport: 'http', fetchJson: async () => late[lateCall++], fetchText: async () => '' },
  );
  if (lateSwept.length === 2 && lateSwept.some(j => j.url === 'https://nofluffjobs.com/pl/job/sn-consultant-sii-polska-krakow')) {
    pass('nofluffjobs.fetch() keeps the smallest slug when it arrives on a later page');
  } else {
    fail(`nofluffjobs.fetch() kept ${lateSwept.map(j => j.url).join(', ')}, expected the krakow variant`);
  }

  // Page 2 holds only new place rows of a posting seen on page 1: still progress,
  // so page 3's different posting is read (PRRT_kwDOR50T8s7FbTDb, PRRT_kwDOR50T8s7FbWIy).
  {
    const row = (ref, slug, city) => ({ title: `T ${ref}`, name: 'X', reference: ref, url: slug, location: { places: [{ city }] } });
    const placePages = [
      { postings: [row('A', 'a-1', 'Łódź'), row('B', 'b-1', 'Łódź')] },
      { postings: [row('A', 'a-2', 'Kraków'), row('A', 'a-3', 'Gdańsk')] },
      { postings: [row('C', 'c-1', 'Poznań')] },
    ];
    let pc = 0;
    const placeSwept = await nfj.fetch(
      { name: 'NoFluff', careers_url: 'https://nofluffjobs.com/pl', page_size: 2 },
      { transport: 'http', fetchJson: async () => placePages[pc++] ?? { postings: [] }, fetchText: async () => '' },
    );
    if (pc === 3 && placeSwept.length === 3 && !placeSwept.truncated) pass('nofluffjobs counts new place rows of a known posting as progress and reads the next page');
    else fail(`nofluffjobs place-row progress: ${pc} calls, ${placeSwept.length} jobs`);
  }

  const noRef = parseNoFluffJobsResponse({ postings: [
    { title: 'A', name: 'X', url: 'a-x-1', location: { places: [{ city: 'Łódź' }] } },
    { title: 'A', name: 'X', url: 'a-x-2', location: { places: [{ city: 'Poznań' }] } },
  ] });
  if (noRef.length === 2) pass('nofluffjobs rows without a reference stay separate');
  else fail(`nofluffjobs rows without a reference returned ${noRef.length}, expected 2`);

  // ── Pagination ends only on proof (providers/_paginate.mjs): no page cap ──
  // The old provider stopped at 5 pages (100 postings) unless max_pages was set.
  {
    const TOTAL = 5000, PER = 20, PAGES = TOTAL / PER;
    const board = (calls, { reportPages = true } = {}) => ({
      transport: 'http',
      fetchText: async () => '',
      fetchJson: async (url) => {
        calls.n++;
        const p = Number(new URL(url).searchParams.get('pageTo'));
        const n = Math.max(0, Math.min(PER, TOTAL - (p - 1) * PER));
        const postings = Array.from({ length: n }, (_, i) => ({ title: `Role ${(p - 1) * PER + i}`, name: 'X', url: `role-${(p - 1) * PER + i}`, reference: `R${(p - 1) * PER + i}` }));
        return reportPages === 'understated' ? { postings, totalPages: 1 } : reportPages ? { postings, totalPages: PAGES } : { postings };
      },
    });
    const warns = [];
    const origErr = console.error;
    console.error = (...a) => warns.push(a.join(' '));
    try {
      let calls = { n: 0 };
      let jobs = await nfj.fetch({ name: 'Big', careers_url: 'https://nofluffjobs.com/pl' }, board(calls));
      // totalPages is never an end: the walk still proves the end with the
      // empty page past the last full one (PRRT_kwDOR50T8s7FbWKq).
      if (jobs.length === TOTAL && new Set(jobs.map((j) => j.url)).size === TOTAL && calls.n === PAGES + 1 && !boardTruncation(jobs) && warns.length === 0) pass('nofluffjobs reads a 5,000-posting search (250 pages) whole, ending on the empty page past the end (totalPages is not an end), unreported');
      else fail(`nofluffjobs big board wrong: ${jobs.length} jobs, ${calls.n} calls, warns=${JSON.stringify(warns)}`);
      // An understated totalPages (1) does not cut the search (PRRT_kwDOR50T8s7FbTDf).
      calls = { n: 0 };
      jobs = await nfj.fetch({ name: 'Understated', careers_url: 'https://nofluffjobs.com/pl' }, board(calls, { reportPages: 'understated' }));
      if (jobs.length === TOTAL && calls.n === PAGES + 1 && !boardTruncation(jobs)) pass('nofluffjobs reads past an understated totalPages to the board\'s real end');
      else fail(`nofluffjobs understated totalPages wrong: ${jobs.length} jobs, ${calls.n} calls`);
      calls = { n: 0 };
      jobs = await nfj.fetch({ name: 'NoTotal', careers_url: 'https://nofluffjobs.com/pl' }, board(calls, { reportPages: false }));
      if (jobs.length === TOTAL && calls.n === PAGES + 1 && !boardTruncation(jobs)) pass('nofluffjobs without totalPages ends on the empty page past the end');
      else fail(`nofluffjobs no-total wrong: ${jobs.length} jobs, ${calls.n} calls`);
      calls = { n: 0 };
      jobs = await nfj.fetch({ name: 'Probe', careers_url: 'https://nofluffjobs.com/pl' }, { ...board(calls), maxPages: 1 });
      if (jobs.length === PER && calls.n === 1 && !boardTruncation(jobs) && warns.length === 0) pass('nofluffjobs probe (ctx.maxPages: 1) reads one page, silently');
      else fail(`nofluffjobs probe wrong: ${jobs.length} jobs, ${calls.n} calls, warns=${JSON.stringify(warns)}`);
      calls = { n: 0 };
      jobs = await nfj.fetch({ name: 'Sampled', careers_url: 'https://nofluffjobs.com/pl', max_pages: 3 }, board(calls));
      if (jobs.length === 3 * PER && calls.n === 3 && boardTruncation(jobs)?.reason === 'entry-limit' && warns.some((w) => /nofluffjobs: Sampled partly read \(entry-limit/.test(w))) pass('nofluffjobs entry max_pages is a reported partial read (entry-limit)');
      else fail(`nofluffjobs entry limit wrong: ${jobs.length} jobs, ${calls.n} calls, warns=${JSON.stringify(warns)}`);
    } finally { console.error = origErr; }
  }
} catch (e) {
  fail(`nofluffjobs provider tests crashed: ${e.message}`);
}
