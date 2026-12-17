// tests/providers/jobstreet.test.mjs — moved verbatim from test-all.mjs (#1440).
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — jobstreet');


try {
  const jobstreetModule = await import(pathToFileURL(join(ROOT, 'providers/jobstreet.mjs')).href);
  const jobstreet = jobstreetModule.default;
  const { parseJobstreetItem } = jobstreetModule;

  // id check
  if (jobstreet.id === 'jobstreet') pass('jobstreet.id is "jobstreet"');
  else fail(`jobstreet.id is ${JSON.stringify(jobstreet.id)}`);

  // detect() always returns null (job board, not ATS)
  if (jobstreet.detect({ name: 'X', careers_url: 'https://id.jobstreet.com/jobs' }) === null) {
    pass('jobstreet.detect() returns null — explicit provider only, no URL auto-detection');
  } else {
    fail('jobstreet.detect() should return null for any URL');
  }

  // parseJobstreetItem — valid item (v5 API shape)
  const sampleItem = {
    id: '92996157',
    title: 'Facility Engineer',
    advertiser: { id: '60960115', description: 'PT YOFC International Indonesia' },
    companyName: 'YOFC International',
    locations: [{ label: 'Karawang, West Java', countryCode: 'ID' }],
    listingDate: '2026-06-29T02:53:00Z',
  };
  const parsed = parseJobstreetItem(sampleItem, 'https://id.jobstreet.com', 'FallbackCo');
  if (parsed && parsed.title === 'Facility Engineer'
      && parsed.url === 'https://id.jobstreet.com/id/job/92996157'
      && parsed.company === 'PT YOFC International Indonesia'
      && parsed.location === 'Karawang, West Java'
      && parsed.postedAt != null) {
    pass('parseJobstreetItem extracts title, url, company, location, postedAt correctly');
  } else {
    fail(`parseJobstreetItem returned ${JSON.stringify(parsed)}`);
  }

  // parseJobstreetItem — job-detail path is host-aware: only the Indonesian
  // sites use the /id/ locale prefix; seek.com.au & co serve /job/<id>
  const auParsed = parseJobstreetItem({ id: '94036672', title: 'Strategy Consultant' }, 'https://www.seek.com.au', 'Co');
  if (auParsed && auParsed.url === 'https://www.seek.com.au/job/94036672') {
    pass('parseJobstreetItem builds /job/<id> for www.seek.com.au (no /id/ locale prefix)');
  } else {
    fail(`parseJobstreetItem seek.com.au url was ${JSON.stringify(auParsed && auParsed.url)}`);
  }
  const sgParsed = parseJobstreetItem({ id: '94244276', title: 'Analyst' }, 'https://sg.jobstreet.com', 'Co');
  if (sgParsed && sgParsed.url === 'https://sg.jobstreet.com/job/94244276') {
    pass('parseJobstreetItem builds /job/<id> for sg.jobstreet.com');
  } else {
    fail(`parseJobstreetItem sg.jobstreet.com url was ${JSON.stringify(sgParsed && sgParsed.url)}`);
  }

  // parseJobstreetItem — appendWorkType is opt-in and suffixes the title
  const wtItem = { id: '1', title: 'Strategy Consultant', workTypes: ['Part time'] };
  const wtOff = parseJobstreetItem(wtItem, 'https://www.seek.com.au', 'Co');
  const wtOn = parseJobstreetItem(wtItem, 'https://www.seek.com.au', 'Co', { appendWorkType: true });
  if (wtOff && wtOff.title === 'Strategy Consultant'
      && wtOn && wtOn.title === 'Strategy Consultant [Part time]') {
    pass('parseJobstreetItem appends work type to the title only when appendWorkType is set');
  } else {
    fail(`appendWorkType titles were off=${JSON.stringify(wtOff && wtOff.title)} on=${JSON.stringify(wtOn && wtOn.title)}`);
  }
  const wtNone = parseJobstreetItem({ id: '2', title: 'Analyst' }, 'https://www.seek.com.au', 'Co', { appendWorkType: true });
  if (wtNone && wtNone.title === 'Analyst') pass('parseJobstreetItem leaves the title alone when workTypes is absent');
  else fail(`appendWorkType with no workTypes gave ${JSON.stringify(wtNone && wtNone.title)}`);

  // fetch() — appendWorkType on the portal entry flows through to parsed titles
  const auJobs = await jobstreet.fetch(
    {
      name: 'SEEK AU',
      provider: 'jobstreet',
      api: 'https://www.seek.com.au/api/jobsearch/v5/search',
      siteKey: 'AU-Main',
      searchKeywords: 'strategy',
      appendWorkType: true,
    },
    {
      transport: 'http',
      fetchJson: async () => ({
        data: [{ id: '94036672', title: 'Strategy Consultant', workTypes: ['Part time'], locations: [{ label: 'Melbourne VIC' }] }],
        totalCount: 1,
      }),
      fetchText: async () => { throw new Error('should not be called'); },
    },
  );
  if (auJobs.length === 1 && auJobs[0].title === 'Strategy Consultant [Part time]'
      && auJobs[0].url === 'https://www.seek.com.au/job/94036672') {
    pass('jobstreet.fetch() honours entry.appendWorkType and builds seek.com.au /job/ links');
  } else {
    fail(`jobstreet.fetch() SEEK AU gave ${JSON.stringify(auJobs)}`);
  }

  // fetch() — SEEK AU's API now lives on au.seek.com; links stay on www.seek.com.au
  let auNewHostUrl = '';
  let auNewHostRedirect;
  const auNewHostJobs = await jobstreet.fetch(
    {
      name: 'SEEK AU (au.seek.com)',
      provider: 'jobstreet',
      api: 'https://au.seek.com/api/jobsearch/v5/search',
      siteKey: 'AU-Main',
      searchKeywords: 'business analyst',
    },
    {
      transport: 'http',
      fetchJson: async (url, opts) => {
        auNewHostUrl = String(url);
        auNewHostRedirect = opts && opts.redirect;
        return { data: [{ id: '95650205', title: 'Technical Business Analyst' }], totalCount: 1 };
      },
      fetchText: async () => { throw new Error('should not be called'); },
    },
  );
  if (new URL(auNewHostUrl).hostname === 'au.seek.com'
      && auNewHostRedirect === 'error'
      && auNewHostJobs.length === 1
      && auNewHostJobs[0].url === 'https://www.seek.com.au/job/95650205') {
    pass('jobstreet.fetch() accepts au.seek.com and keeps /job/ links on www.seek.com.au');
  } else {
    fail(`jobstreet.fetch() au.seek.com gave url=${auNewHostUrl} redirect=${auNewHostRedirect} jobs=${JSON.stringify(auNewHostJobs)}`);
  }

  // fetch() — a config still naming the old www.seek.com.au API host is sent to au.seek.com
  let auLegacyHostUrl = '';
  let auLegacyHostRedirect;
  const auLegacyHostJobs = await jobstreet.fetch(
    {
      name: 'SEEK AU (legacy api host)',
      provider: 'jobstreet',
      api: 'https://www.seek.com.au/api/jobsearch/v5/search',
      siteKey: 'AU-Main',
      searchKeywords: 'business analyst',
    },
    {
      transport: 'http',
      fetchJson: async (url, opts) => {
        auLegacyHostUrl = String(url);
        auLegacyHostRedirect = opts && opts.redirect;
        return { data: [{ id: '95650205', title: 'Technical Business Analyst' }], totalCount: 1 };
      },
      fetchText: async () => { throw new Error('should not be called'); },
    },
  );
  if (new URL(auLegacyHostUrl).hostname === 'au.seek.com'
      && auLegacyHostRedirect === 'error'
      && auLegacyHostJobs.length === 1
      && auLegacyHostJobs[0].url === 'https://www.seek.com.au/job/95650205') {
    pass('jobstreet.fetch() sends a legacy www.seek.com.au api config to au.seek.com, links unchanged');
  } else {
    fail(`jobstreet.fetch() legacy AU host gave url=${auLegacyHostUrl} redirect=${auLegacyHostRedirect} jobs=${JSON.stringify(auLegacyHostJobs)}`);
  }

  // fetch() — a row whose id is an object is no id: it neither throws out of
  // the page nor fakes a repeat; the valid rows on that page stand.
  {
    let objIdJobs;
    try {
      objIdJobs = await jobstreet.fetch(
        { name: 'Obj id', provider: 'jobstreet', api: 'https://au.seek.com/api/jobsearch/v5/search', siteKey: 'AU-Main', searchKeywords: 'x' },
        {
          transport: 'http',
          fetchJson: async () => ({ data: [{ id: { toString: null }, title: 'Broken' }, { id: '95650205', title: 'Technical Business Analyst' }], totalCount: 2 }),
          fetchText: async () => { throw new Error('should not be called'); },
        },
      );
    } catch (e) {
      objIdJobs = e;
    }
    if (Array.isArray(objIdJobs) && objIdJobs.some((j) => j.url === 'https://www.seek.com.au/job/95650205')) pass('jobstreet.fetch() a malformed (object) row id does not abort the page');
    else fail(`jobstreet.fetch() object id: ${objIdJobs instanceof Error ? objIdJobs.message : JSON.stringify(objIdJobs)}`);
  }

  // parseJobstreetItem — uses companyName fallback when advertiser.description is absent
  const noAdvertiserItem = {
    id: '2',
    title: 'Data Scientist',
    companyName: 'TechCorp',
    locations: [{ label: 'Jakarta' }],
    listingDate: '2026-06-01T00:00:00Z',
  };
  const noAdvParsed = parseJobstreetItem(noAdvertiserItem, 'https://id.jobstreet.com', 'Fallback');
  if (noAdvParsed && noAdvParsed.company === 'TechCorp') {
    pass('parseJobstreetItem falls back to companyName when advertiser.description is absent');
  } else {
    fail(`parseJobstreetItem companyName fallback: ${JSON.stringify(noAdvParsed)}`);
  }

  // parseJobstreetItem — rejects items without title
  if (parseJobstreetItem({ id: '1' }, 'https://id.jobstreet.com', 'Co') === null) {
    pass('parseJobstreetItem returns null for items without title');
  } else {
    fail('parseJobstreetItem should return null for title-less items');
  }

  // parseJobstreetItem — rejects items without id (URL cannot be built)
  if (parseJobstreetItem({ title: 'Role' }, 'https://id.jobstreet.com', 'Co') === null) {
    pass('parseJobstreetItem returns null for items without id');
  } else {
    fail('parseJobstreetItem should return null for items without id');
  }

  // parseJobstreetItem — rejects off-domain base URLs
  const offDomain = parseJobstreetItem(
    { id: '1', title: 'Role', locations: [{ label: 'Remote' }] },
    'https://evil.example.com', 'Co'
  );
  if (offDomain === null) pass('parseJobstreetItem rejects off-domain base URLs');
  else fail(`parseJobstreetItem should reject off-domain base URLs, got ${JSON.stringify(offDomain)}`);

  // parseJobstreetItem — handles null/malformed input safely
  if (parseJobstreetItem(null, 'https://id.jobstreet.com', 'Co') === null) pass('parseJobstreetItem(null) → null');
  else fail('parseJobstreetItem(null) should return null');
  if (parseJobstreetItem(7, 'https://id.jobstreet.com', 'Co') === null) pass('parseJobstreetItem(7) → null');
  else fail('parseJobstreetItem(number) should return null');

  // parseJobstreetItem — uses fallback company when both advertiser and companyName are missing
  const noCompany = parseJobstreetItem(
    { id: '99', title: 'Engineer', locations: [{ label: 'Remote' }] },
    'https://id.jobstreet.com', 'PortalFallback'
  );
  if (noCompany && noCompany.company === 'PortalFallback') {
    pass('parseJobstreetItem uses fallback company when all company fields are missing');
  } else {
    fail(`parseJobstreetItem fallback company: ${JSON.stringify(noCompany)}`);
  }

  // parseJobstreetItem — handles empty locations gracefully
  const noLocItem = {
    id: '42',
    title: 'Remote Engineer',
    advertiser: { description: 'RemoteCo' },
    listingDate: '2026-06-15T00:00:00Z',
  };
  const noLocParsed = parseJobstreetItem(noLocItem, 'https://id.jobstreet.com', 'Fallback');
  if (noLocParsed && noLocParsed.location === '') {
    pass('parseJobstreetItem handles missing locations gracefully');
  } else {
    fail(`parseJobstreetItem empty location: ${JSON.stringify(noLocParsed)}`);
  }

  // fetch() — happy path with mock context (v5 API response shape)
  const mockCtx = {
    transport: 'http',
    fetchJson: async (url) => {
      if (!url.startsWith('https://id.jobstreet.com/api/jobsearch/v5/search')) throw new Error('Unexpected URL');
      return {
        data: [
          {
            id: '92884969',
            title: 'AI Engineer',
            advertiser: { id: '14025083', description: 'Capgemini' },
            companyName: 'Capgemini',
            locations: [{ label: 'Jakarta, Indonesia', countryCode: 'ID' }],
            listingDate: '2026-06-23T03:55:20Z',
          },
        ],
        totalCount: 1,
      };
    },
    fetchText: async () => { throw new Error('should not be called'); },
  };
  const jobs = await jobstreet.fetch(
    { name: 'Jobstreet ID', provider: 'jobstreet', searchKeywords: 'AI' },
    mockCtx,
  );
  if (jobs.length === 1 && jobs[0].title === 'AI Engineer') pass('jobstreet.fetch() returns parsed jobs via v5 API');
  else fail(`jobstreet.fetch() returned ${JSON.stringify(jobs)}`);

  // fetch() — handles empty results
  const emptyCtx = {
    transport: 'http',
    fetchJson: async () => ({ data: [], totalCount: 0 }),
    fetchText: async () => { throw new Error('should not be called'); },
  };
  const emptyJobs = await jobstreet.fetch(
    { name: 'Jobstreet ID', provider: 'jobstreet', searchKeywords: 'nonexistent' },
    emptyCtx,
  );
  if (emptyJobs.length === 0) pass('jobstreet.fetch() handles empty results');
  else fail(`jobstreet.fetch() should return empty array for no results, got ${emptyJobs.length}`);

  // fetch() — rejects invalid hostname
  let hostRejected = false;
  try {
    await jobstreet.fetch(
      { name: 'Bad', provider: 'jobstreet', api: 'https://evil.example.com/api/jobsearch/v5/search' },
      { transport: 'http', fetchJson: async () => ({}), fetchText: async () => '' },
    );
  } catch (e) {
    if (e.message.includes('untrusted hostname')) hostRejected = true;
    else fail(`jobstreet.fetch() host rejection wrong error: ${e.message}`);
  }
  if (hostRejected) pass('jobstreet.fetch() rejects untrusted hostnames');
  else fail('jobstreet.fetch() should reject non-jobstreet hostnames');

  // fetch() — accepts SEEK's Hong Kong host (JobsDB brand, same v5 API)
  let hkReached = false;
  const hkJobs = await jobstreet.fetch(
    {
      name: 'JobsDB HK',
      provider: 'jobstreet',
      api: 'https://hk.jobsdb.com/api/jobsearch/v5/search',
      siteKey: 'HK-Main',
      searchKeywords: 'business intelligence',
    },
    {
      transport: 'http',
      fetchJson: async (url) => {
        hkReached = String(url).startsWith('https://hk.jobsdb.com/');
        return { data: [], totalCount: 0 };
      },
      fetchText: async () => { throw new Error('should not be called'); },
    },
  );
  if (hkReached && hkJobs.length === 0) pass('jobstreet.fetch() accepts hk.jobsdb.com (HK-Main)');
  else fail('jobstreet.fetch() should accept hk.jobsdb.com and query it directly');

  // parseJobstreetItem — PH links use /job/<id>, no /id/ prefix
  const phParsed = parseJobstreetItem({ id: '95991620', title: 'AI Engineer' }, 'https://ph.jobstreet.com', 'Co');
  if (phParsed && phParsed.url === 'https://ph.jobstreet.com/job/95991620') pass('parseJobstreetItem builds /job/<id> url for ph.jobstreet.com');
  else fail(`parseJobstreetItem PH url wrong: ${JSON.stringify(phParsed)}`);

  // fetch() — accepts JobStreet Philippines (PH-Main)
  let phUrl = '';
  const phJobs = await jobstreet.fetch(
    {
      name: 'JobStreet PH',
      provider: 'jobstreet',
      api: 'https://ph.jobstreet.com/api/jobsearch/v5/search',
      siteKey: 'PH-Main',
      searchKeywords: 'AI engineer',
    },
    {
      transport: 'http',
      fetchJson: async (url) => {
        phUrl = String(url);
        return { data: [{ id: '95991620', title: 'AI Engineer', companyName: 'Co' }], totalCount: 1 };
      },
      fetchText: async () => { throw new Error('should not be called'); },
    },
  );
  if (phUrl.startsWith('https://ph.jobstreet.com/') && phUrl.includes('siteKey=PH-Main')
    && phJobs.length === 1 && phJobs[0].url === 'https://ph.jobstreet.com/job/95991620') {
    pass('jobstreet.fetch() accepts ph.jobstreet.com (PH-Main) with /job/ links');
  } else {
    fail(`jobstreet.fetch() PH gave url=${phUrl} jobs=${JSON.stringify(phJobs)}`);
  }


  // Regression: the API can report far more matches than the legacy 3-page
  // default. This is an OFFLINE synthetic response, not a new live measurement.
  let walkedPages = 0;
  const fullWalk = await jobstreet.fetch(
    { name: 'Example Board', provider: 'jobstreet', searchKeywords: 'engineering' },
    {
      transport: 'http',
      sleep: async () => {},
      fetchJson: async (url, opts) => {
        if (opts?.redirect !== 'error') throw new Error('redirect guard missing');
        const u = new URL(url);
        const page = Number(u.searchParams.get('page'));
        const size = Number(u.searchParams.get('pageSize'));
        if (size !== 30 || page < 1 || page > 50) throw new Error('bad pagination request');
        walkedPages++;
        const offset = (page - 1) * size;
        return {
          data: Array.from({ length: Math.max(0, Math.min(size, 1397 - offset)) }, (_, i) => ({
            id: String(offset + i + 1), title: 'Example role',
          })),
          totalCount: 1397,
        };
      },
    },
  );
  if (walkedPages === 47 && fullWalk.length === 1397 && !fullWalk.truncated) {
    pass('jobstreet.fetch() walks 1397 synthetic matches to the natural short last page');
  } else {
    fail(`jobstreet default pagination lost rows: pages=${walkedPages}, jobs=${fullWalk.length}`);
  }

  // Pagination ends only on proof (providers/_paginate.mjs): no page cap.
  const { boardTruncation } = await import(pathToFileURL(join(ROOT, 'lib/board-truncation.mjs')).href);
  const originalWarn = console.warn;
  const originalError = console.error;
  /** Run one fetch with console.warn / console.error captured. */
  const runCaptured = async (entry, ctx) => {
    const lines = [];
    console.warn = (...args) => lines.push(args.join(' '));
    console.error = (...args) => lines.push(args.join(' '));
    try {
      return { jobs: await jobstreet.fetch(entry, { transport: 'http', sleep: async () => {}, ...ctx }), lines };
    } finally {
      console.warn = originalWarn;
      console.error = originalError;
    }
  };
  /** A search of `size` matches served `pageSize` per page, with a short last page. */
  const board = (size, pages) => async (url, opts) => {
    if (opts?.redirect !== 'error') throw new Error('redirect guard missing');
    const u = new URL(url);
    const page = Number(u.searchParams.get('page'));
    const per = Number(u.searchParams.get('pageSize'));
    pages.push(page);
    const offset = (page - 1) * per;
    return {
      data: Array.from({ length: Math.max(0, Math.min(per, size - offset)) }, (_, i) => ({ id: String(offset + i + 1), title: 'Example role' })),
      totalCount: size,
    };
  };

  // (a) 60,010 matches at 100 a page = 601 pages: past the old 100-page default and the old 500-page hard cap.
  {
    const pages = [];
    const { jobs, lines } = await runCaptured({ name: 'Example Board', provider: 'jobstreet', pageSize: 100 }, { fetchJson: board(60_010, pages) });
    if (pages.length === 601 && jobs.length === 60_010 && new Set(jobs.map((j) => j.url)).size === 60_010 && !boardTruncation(jobs) && lines.length === 0) {
      pass('jobstreet.fetch() reads 60,010 matches (601 pages, past the old 500-page cap) whole, silently');
    } else {
      fail(`jobstreet big search: ${pages.length} pages, ${jobs.length} jobs, t=${JSON.stringify(boardTruncation(jobs))}, lines=${lines.join('; ')}`);
    }
  }

  // The legacy camelCase key is no longer a limit (it silently cut scans): the search is read whole.
  {
    const pages = [];
    const { jobs } = await runCaptured({ name: 'Example Board', provider: 'jobstreet', pageSize: 2, maxPages: 2 }, { fetchJson: board(8, pages) });
    if (pages.join(',') === '1,2,3,4,5' && jobs.length === 8 && !boardTruncation(jobs)) pass('jobstreet.fetch() reads the whole search past a legacy maxPages key');
    else fail(`jobstreet legacy key: pages=${pages.join(',')}, jobs=${jobs.length}`);
  }

  // (c) An entry max_pages is an explicit sample: honoured and reported (entry-limit).
  {
    const pages = [];
    const { jobs, lines } = await runCaptured({ name: 'Example Board', provider: 'jobstreet', pageSize: 2, max_pages: 2 }, { fetchJson: board(5, pages) });
    if (pages.join(',') === '1,2' && jobs.length === 4 && boardTruncation(jobs)?.reason === 'entry-limit'
        && lines.some((w) => /Example Board partly read \(entry-limit/.test(w))) {
      pass('jobstreet.fetch() honours an entry max_pages and reports it partial (entry-limit)');
    } else {
      fail(`jobstreet entry max_pages: ${JSON.stringify({ pages, lines, t: boardTruncation(jobs) })}`);
    }
  }

  // (b) A health probe only makes one listing request, even when the page is full,
  // and is never tagged partial.
  {
    const pages = [];
    const { jobs, lines } = await runCaptured({ name: 'Example Board', provider: 'jobstreet', pageSize: 2, max_pages: 10 }, { maxPages: 1, fetchJson: board(10, pages) });
    if (pages.length === 1 && jobs.length === 2 && !boardTruncation(jobs) && lines.length === 0) {
      pass('jobstreet.fetch() honours ctx.maxPages=1 without a false truncation warning');
    } else {
      fail(`jobstreet health probe: pages=${pages.join(',')}, lines=${lines.join('; ')}`);
    }
  }

  // A short final page wins even when the source still reports more, and even at max_pages.
  {
    const { jobs, lines } = await runCaptured({ name: 'Example Board', provider: 'jobstreet', pageSize: 2, max_pages: 2 }, {
      fetchJson: async (url) => {
        const page = Number(new URL(url).searchParams.get('page'));
        return { data: page === 1 ? [{ id: '1', title: 'A' }, { id: '2', title: 'B' }] : [{ id: '3', title: 'C' }], totalCount: 10 };
      },
    });
    if (jobs.length === 3 && !boardTruncation(jobs) && lines.length === 0) pass('jobstreet.fetch() treats a short last page as completion, not truncation');
    else fail(`jobstreet short-page completion misidentified: ${lines.join('; ')}`);
  }

  // totalCount is never proof of the end: a search that fills its last page exactly
  // costs one more (empty) request and is complete.
  {
    const pages = [];
    const { jobs, lines } = await runCaptured({ name: 'Example Board', provider: 'jobstreet', pageSize: 2 }, { fetchJson: board(4, pages) });
    if (pages.join(',') === '1,2,3' && jobs.length === 4 && !boardTruncation(jobs) && lines.length === 0) pass('jobstreet.fetch() ends a full last page on the next empty page, complete');
    else fail(`jobstreet exact multiple: pages=${pages.join(',')}, lines=${lines.join('; ')}`);
  }

  // A source ignoring `page` ends on the repeated page, not a cap.
  {
    let calls = 0;
    const { jobs } = await runCaptured({ name: 'Example Board', provider: 'jobstreet', pageSize: 2 }, {
      fetchJson: async () => { calls++; return { data: [{ id: '1', title: 'A' }, { id: '2', title: 'B' }] }; },
    });
    if (calls === 2 && jobs.length === 2 && !boardTruncation(jobs)) pass('jobstreet.fetch() ends on a page of already-seen ids');
    else fail(`jobstreet repeated page: ${calls} calls, ${jobs.length} jobs`);
  }

  // On a real scan, a failed second page retains page 1 and tags the partial
  // result as a fetch failure, not a max_pages limit.
  {
    let failureCalls = 0;
    const { jobs: partialJobs, lines: fetchWarnings } = await runCaptured({ name: 'Example Board', provider: 'jobstreet', pageSize: 2 }, {
      fetchJson: async () => {
        failureCalls++;
        if (failureCalls === 1) return { data: [{ id: '1', title: 'A' }, { id: '2', title: 'B' }], totalCount: 10 };
        throw Object.assign(new Error('fixture page failure'), { status: 400 });
      },
    });
    if (partialJobs.length === 2 && boardTruncation(partialJobs)?.reason === 'fetch-error'
        && fetchWarnings.some(w => w.includes('page 2 failed'))
        && !fetchWarnings.some(w => w.includes('entry-limit'))) {
      pass('jobstreet.fetch() preserves partial results and identifies a failed later page');
    } else {
      fail(`jobstreet page failure incorrectly treated as complete or capped: ${fetchWarnings.join('; ')}`);
    }
  }

  // Health probes must propagate a fetch-budget rejection by identity, not
  // swallow it as a truncated success.
  const budgetError = Object.assign(new Error('probe budget exhausted'), { status: 400 });
  let budgetCaught;
  try {
    let calls = 0;
    await jobstreet.fetch(
      { name: 'Example Board', provider: 'jobstreet', pageSize: 1, max_pages: 3 },
      {
        transport: 'http', maxPages: 2, sleep: async () => {},
        fetchJson: async () => {
          calls++;
          if (calls === 1) return { data: [{ id: '1', title: 'A' }], totalCount: 4 };
          throw budgetError;
        },
      },
    );
  } catch (e) {
    budgetCaught = e;
  }
  if (budgetCaught === budgetError) {
    pass('jobstreet.fetch() preserves the original health-probe request failure');
  } else {
    fail('jobstreet.fetch() swallowed or replaced a health-probe failure');
  }

  // A response without a data array is a changed or failing API, not an
  // empty board: page 1 throws and names what arrived instead.
  const badEnvelopes = [
    [{ error: 'boom', status: 500 }, '[error, status]'],
    [{}, '[]'],
    [{ data: null }, '[data]'],
    ['<html>', '[string]'],
    [null, '[null]'],
  ];
  for (const [body, expected] of badEnvelopes) {
    let envelopeErr;
    try {
      await jobstreet.fetch(
        { name: 'Example Board', provider: 'jobstreet' },
        { transport: 'http', sleep: async () => {}, fetchJson: async () => body },
      );
    } catch (e) {
      envelopeErr = e;
    }
    if (envelopeErr?.message.includes('expected data[]') && envelopeErr.message.includes(expected)) {
      pass(`jobstreet.fetch() rejects a page-1 response without data[]: ${expected}`);
    } else {
      fail(`jobstreet.fetch() accepted ${JSON.stringify(body)} as an empty board: ${envelopeErr?.message}`);
    }
  }

  // A malformed later page keeps earlier results and tags them as partial.
  const envelopeWarnings = [];
  let envelopeJobs;
  try {
    console.warn = (...args) => envelopeWarnings.push(args.join(' '));
    let calls = 0;
    envelopeJobs = await jobstreet.fetch(
      { name: 'Example Board', provider: 'jobstreet', pageSize: 2, max_pages: 3 },
      {
        transport: 'http', sleep: async () => {},
        fetchJson: async () => {
          calls++;
          if (calls === 1) return { data: [{ id: '1', title: 'A' }, { id: '2', title: 'B' }], totalCount: 6 };
          return { error: 'upstream timeout' };
        },
      },
    );
  } finally {
    console.warn = originalWarn;
  }
  if (envelopeJobs.length === 2 && boardTruncation(envelopeJobs)?.reason === 'fetch-error'
      && envelopeWarnings.some(w => w.includes('page 2 failed') && w.includes('[error]'))) {
    pass('jobstreet.fetch() tags a later page without data[] as a fetch-error truncation');
  } else {
    fail(`jobstreet later-page bad envelope read as complete: ${envelopeWarnings.join('; ')}`);
  }

  // Under a health probe, a malformed later page propagates.
  let probeEnvelopeErr;
  try {
    let calls = 0;
    await jobstreet.fetch(
      { name: 'Example Board', provider: 'jobstreet', pageSize: 1, max_pages: 3 },
      {
        transport: 'http', maxPages: 2, sleep: async () => {},
        fetchJson: async () => (++calls === 1 ? { data: [{ id: '1', title: 'A' }], totalCount: 4 } : {}),
      },
    );
  } catch (e) {
    probeEnvelopeErr = e;
  }
  if (probeEnvelopeErr?.message.includes('expected data[]')) {
    pass('jobstreet.fetch() propagates a later bad envelope during a health probe');
  } else {
    fail('jobstreet.fetch() swallowed a bad envelope during a health probe');
  }

  // Mocked 429 on page 2 is retried without restarting the first page.
  let retryCalls = 0;
  const retryWaits = [];
  const recovered = await jobstreet.fetch(
    { name: 'Example Board', provider: 'jobstreet', pageSize: 2, max_pages: 2 },
    {
      transport: 'http', sleep: async ms => retryWaits.push(ms),
      fetchJson: async (url, opts) => {
        if (opts?.redirect !== 'error') throw new Error('redirect guard missing');
        retryCalls++;
        const page = Number(new URL(url).searchParams.get('page'));
        if (page === 1) return { data: [{ id: '1', title: 'A' }, { id: '2', title: 'B' }], totalCount: 3 };
        if (retryCalls === 2) throw Object.assign(new Error('rate limited'), { status: 429 });
        return { data: [{ id: '3', title: 'C' }], totalCount: 3 };
      },
    },
  );
  if (retryCalls === 3 && recovered.length === 3
      && retryWaits.some(ms => ms === 200) && retryWaits.length === 2) {
    pass('jobstreet.fetch() retries 429 with shared backoff and inter-page pacing');
  } else {
    fail(`jobstreet fetch/retry coverage: calls=${retryCalls}, delays=${retryWaits.length}`);
  }

} catch (e) {
  fail(`jobstreet provider tests crashed: ${e.message}`);
}

