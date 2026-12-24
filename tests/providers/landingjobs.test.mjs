// tests/providers/landingjobs.test.mjs — moved verbatim from test-all.mjs (#1440).
import { pass, fail, ROOT, captureConsoleErrors } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { boardTruncation } from '../../lib/board-truncation.mjs';

console.log('\nProvider — landingjobs');

try {
  const ljModule = await import(pathToFileURL(join(ROOT, 'providers/landingjobs.mjs')).href);
  const landingjobs = ljModule.default;
  const { normalizeLandingJob, companyFromUrl, landingSalary } = ljModule;

  if (landingjobs.id === 'landingjobs') pass('landingjobs.id is "landingjobs"');
  else fail(`landingjobs.id is ${JSON.stringify(landingjobs.id)}`);

  // companyFromUrl — humanizes the /at/<slug>/ segment; '' for other shapes.
  if (companyFromUrl('https://landing.jobs/at/damia-group-portugal/some-job') === 'Damia Group Portugal'
      && companyFromUrl('https://landing.jobs/at/inscale/x') === 'Inscale'
      && companyFromUrl('https://landing.jobs/jobs/123') === ''
      && companyFromUrl('not a url') === '') {
    pass('companyFromUrl humanizes the /at/<slug>/ segment and returns "" for other shapes');
  } else {
    fail(`companyFromUrl = ${JSON.stringify([
      companyFromUrl('https://landing.jobs/at/damia-group-portugal/some-job'),
      companyFromUrl('https://landing.jobs/jobs/123'),
    ])}`);
  }

  // normalizeLandingJob — full mapping.
  const full = normalizeLandingJob(
    { title: '  Senior Java Dev  ', url: 'https://landing.jobs/at/inscale/senior-java-dev', locations: [{ city: 'Lisbon', country_code: 'PT' }], remote: false, published_at: '2025-02-26T09:38:38.127Z' },
    'Fallback',
  );
  if (full && full.title === 'Senior Java Dev' && full.url === 'https://landing.jobs/at/inscale/senior-java-dev'
      && full.company === 'Inscale' && full.location === 'Lisbon, PT'
      && full.postedAt === Date.parse('2025-02-26T09:38:38.127Z')) {
    pass('normalizeLandingJob maps title/url, derives company from slug, builds location, parses published_at');
  } else {
    fail(`normalizeLandingJob full row = ${JSON.stringify(full)}`);
  }

  // remote:true appends "Remote".
  const remoteJob = normalizeLandingJob({ title: 'R', url: 'https://landing.jobs/at/acme/r', locations: [{ city: 'Berlin', country_code: 'DE' }], remote: true });
  if (remoteJob?.location === 'Berlin, DE, Remote') pass('normalizeLandingJob appends "Remote" when remote is true');
  else fail(`normalizeLandingJob remote location = ${JSON.stringify(remoteJob?.location)}`);

  // company fallback: url is landing.jobs but not /at/<slug>/ → entry name, then "Landing.jobs".
  const coEntry = normalizeLandingJob({ title: 'T', url: 'https://landing.jobs/jobs/99' }, 'Entry Name');
  const coDefault = normalizeLandingJob({ title: 'T', url: 'https://landing.jobs/jobs/100' });
  const coBlank = normalizeLandingJob({ title: 'T', url: 'https://landing.jobs/jobs/101' }, '   '); // whitespace-only → "Landing.jobs"
  if (coEntry?.company === 'Entry Name' && coDefault?.company === 'Landing.jobs' && coBlank?.company === 'Landing.jobs') {
    pass('normalizeLandingJob falls back company → entry name → "Landing.jobs" (whitespace-only entry name ignored)');
  } else {
    fail(`normalizeLandingJob company fallbacks = ${JSON.stringify({ a: coEntry?.company, b: coDefault?.company, c: coBlank?.company })}`);
  }

  // postedAt falls back to created_at; omitted when both absent.
  const fromCreated = normalizeLandingJob({ title: 'T', url: 'https://landing.jobs/at/acme/cd', created_at: '2025-02-26T08:53:02.254Z' });
  const noDate = normalizeLandingJob({ title: 'T', url: 'https://landing.jobs/at/acme/nd' });
  if (fromCreated?.postedAt === Date.parse('2025-02-26T08:53:02.254Z') && noDate && !('postedAt' in noDate)) {
    pass('normalizeLandingJob falls back to created_at and omits postedAt when both dates are absent');
  } else {
    fail(`normalizeLandingJob date handling = ${JSON.stringify({ created: fromCreated?.postedAt, none: noDate })}`);
  }

  // host-lock + drops: off-host, non-https, missing url, empty title, non-object.
  const drops = [
    normalizeLandingJob({ title: 'Off host', url: 'https://evil.example/at/acme/x' }),
    normalizeLandingJob({ title: 'Insecure', url: 'http://landing.jobs/at/acme/x' }),
    normalizeLandingJob({ title: 'No URL' }),
    normalizeLandingJob({ title: '', url: 'https://landing.jobs/at/acme/x' }),
    normalizeLandingJob(null),
  ];
  if (drops.every(r => r === null)) {
    pass('normalizeLandingJob host-locks url to landing.jobs and drops off-host/non-https/no-url/empty-title/non-object');
  } else {
    fail(`normalizeLandingJob drops = ${JSON.stringify(drops)}`);
  }

  // fetch(): the first call goes to the bare feed URL; rows are normalized, with the SSRF guard.
  const sample = [
    { title: 'Role A', url: 'https://landing.jobs/at/acme/role-a', locations: [{ city: 'Porto', country_code: 'PT' }], remote: false, published_at: '2025-02-26T09:38:38.127Z' },
    { title: '', url: 'https://landing.jobs/at/acme/bad' }, // dropped: empty title
  ];
  let capturedUrl = null;
  let capturedOpts = null;
  const fetched = await landingjobs.fetch(
    { name: 'Landing.jobs' },
    { fetchJson: async (url, opts) => { capturedUrl ??= url; capturedOpts ??= opts; return sample; } },
  );

  if (capturedUrl === 'https://landing.jobs/api/v1/jobs') pass('landingjobs.fetch() requests the v1 feed URL');
  else fail(`landingjobs.fetch() requested ${JSON.stringify(capturedUrl)}`);

  if (capturedOpts && capturedOpts.redirect === 'error') pass('landingjobs.fetch() passes redirect:"error" (SSRF guard)');
  else fail(`landingjobs.fetch() should pass redirect:"error", got: ${JSON.stringify(capturedOpts)}`);

  if (fetched.length === 1 && fetched[0]?.company === 'Acme') {
    pass('landingjobs.fetch() returns normalized jobs (drops the empty-title row, derives company)');
  } else {
    fail(`landingjobs.fetch() returned ${fetched.length} jobs, row 0 = ${JSON.stringify(fetched[0])}`);
  }

  // unexpected (non-array) response → throws.
  let badThrew = false;
  try {
    await landingjobs.fetch({ name: 'X' }, { fetchJson: async () => ({ jobs: [] }) });
  } catch (e) {
    badThrew = /unexpected API response/.test(e.message);
  }
  if (badThrew) pass('landingjobs.fetch() throws on a non-array API response');
  else fail('landingjobs.fetch() should throw when the response is not an array');

  // --- gross salary -> Job.salary -------------------------------------
  // Shapes verified against the live v1 feed: gross_salary_low/high are
  // numbers, currency_code is a string, and the two bounds always arrive
  // together. The one-sided and junk cases below are defensive.
  const salCases = [
    [{ gross_salary_low: 50000, gross_salary_high: 67000, currency_code: 'EUR' },
     { min: 50000, max: 67000, currency: 'EUR' }, 'a full range maps straight through'],
    [{ gross_salary_low: 40000, currency_code: 'eur' },
     { min: 40000, max: 40000, currency: 'EUR' }, 'a low-only range fills max and upper-cases the currency'],
    [{ gross_salary_high: 40000, currency_code: 'EUR' },
     { min: 40000, max: 40000, currency: 'EUR' }, 'a high-only range fills min'],
    [{ gross_salary_low: 90000, gross_salary_high: 30000, currency_code: 'EUR' },
     { min: 30000, max: 90000, currency: 'EUR' }, 'inverted bounds are ordered'],
    [{ gross_salary_low: 50000, gross_salary_high: 60000 },
     { min: 50000, max: 60000, currency: '' }, 'a missing currency_code yields an empty string, not undefined'],
  ];
  for (const [input, want, label] of salCases) {
    const got = landingSalary(input);
    if (JSON.stringify(got) === JSON.stringify(want)) pass(`landingSalary: ${label}`);
    else fail(`landingSalary: ${label} — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  }

  const noSalary = [
    [{ currency_code: 'EUR' }, 'no salary fields'],
    [{ gross_salary_low: null, gross_salary_high: null }, 'explicit nulls'],
    [{ gross_salary_low: 'lots' }, 'a non-numeric bound'],
    [{ gross_salary_low: NaN }, 'NaN'],
    [{ gross_salary_low: -5000 }, 'a negative figure'],
    [null, 'a null posting'],
  ];
  for (const [input, label] of noSalary) {
    if (landingSalary(input) === undefined) pass(`landingSalary: ${label} -> undefined`);
    else fail(`landingSalary: ${label} should give undefined, got ${JSON.stringify(landingSalary(input))}`);
  }

  // the mapping must actually reach the normalized job
  const withSal = normalizeLandingJob({
    title: 'Senior AI Engineer',
    url: 'https://landing.jobs/at/acme/senior-ai-engineer',
    gross_salary_low: 50000, gross_salary_high: 65000, currency_code: 'EUR',
  }, 'Fallback');
  if (withSal && JSON.stringify(withSal.salary) === JSON.stringify({ min: 50000, max: 65000, currency: 'EUR' })) {
    pass('normalizeLandingJob attaches salary when the posting publishes a range');
  } else {
    fail(`normalizeLandingJob salary = ${JSON.stringify(withSal && withSal.salary)}`);
  }

  const withoutSal = normalizeLandingJob({
    title: 'Platform Engineer',
    url: 'https://landing.jobs/at/acme/platform-engineer',
  }, 'Fallback');
  if (withoutSal && !('salary' in withoutSal)) {
    pass('normalizeLandingJob omits salary entirely when the posting has none');
  } else {
    fail(`normalizeLandingJob should omit salary, got ${JSON.stringify(withoutSal && withoutSal.salary)}`);
  }

  // the feed returns 50 postings per request and pages with ?offset=N
  const mk = (from, n) => Array.from({ length: n }, (_, i) => ({
    id: from + i, title: `Engineer ${from + i}`, url: `https://landing.jobs/at/acme/job-${from + i}`,
  }));
  const feed = mk(1, 63);
  const stub = (requested) => async (url) => {
    requested.push(url);
    const offset = Number(new URL(url).searchParams.get('offset') || 0);
    return feed.slice(offset, offset + 50);
  };
  {
    const requested = [];
    const jobs = await landingjobs.fetch({ name: 'LJ' }, { fetchJson: stub(requested) });
    if (jobs.length === 63) pass('landingjobs.fetch reads every page of the feed');
    else fail(`landingjobs.fetch returned ${jobs.length} of 63 postings`);
    const offsets = requested.map((u) => new URL(u).searchParams.get('offset'));
    if (JSON.stringify(offsets) === JSON.stringify([null, '50'])) pass('landingjobs.fetch advances offset by the page length and stops on a short last page');
    else fail(`landingjobs.fetch requested offsets ${JSON.stringify(offsets)}`);
  }
  {
    const requested = [];
    const jobs = await landingjobs.fetch({ name: 'LJ' }, { fetchJson: stub(requested), maxPages: 1 });
    if (jobs.length === 50 && requested.length === 1) pass('landingjobs.fetch respects a one-page probe');
    else fail(`landingjobs one-page probe: ${jobs.length} jobs, ${requested.length} requests`);
  }
  {
    // Output is keyed by the posting's source id: two rows with one id are one
    // posting, even under different URLs. An invalid row with that id does not
    // reserve it, so a later valid row still counts.
    const rows = [
      { id: 7, title: '', url: 'https://landing.jobs/at/acme/job-7-broken' },
      { id: 7, title: 'Engineer 7', url: 'https://landing.jobs/at/acme/job-7' },
      { id: 7, title: 'Engineer 7 (moved)', url: 'https://landing.jobs/at/acme/job-7-moved' },
      { id: 8, title: 'Engineer 8', url: 'https://landing.jobs/at/acme/job-8' },
    ];
    const jobs = await landingjobs.fetch({ name: 'LJ' }, { fetchJson: async () => rows });
    if (jobs.length === 2 && jobs[0].url === 'https://landing.jobs/at/acme/job-7' && jobs[1].url.endsWith('job-8')) pass('landingjobs.fetch dedups by the source posting id, reserved only by a valid row');
    else fail(`landingjobs id dedup: ${JSON.stringify(jobs.map((j) => j.url))}`);
  }
  {
    // A page of only postings already seen is the feed's proof it ignored the
    // offset (providers/_paginate.mjs 'no-new-ids'); a page that merely
    // overlaps (some repeats, some new) keeps the walk going.
    const full = mk(1, 50);
    let calls = 0;
    const jobs = await landingjobs.fetch({ name: 'LJ' }, {
      fetchJson: async () => { calls += 1; return calls <= 2 ? full : calls === 3 ? mk(51, 50) : []; },
    });
    if (jobs.length === 50 && calls === 2 && !boardTruncation(jobs)) pass('landingjobs.fetch ends on a page of only repeated postings');
    else fail(`landingjobs repeat page: ${jobs.length} jobs, ${calls} requests`);
    calls = 0;
    const overlap = await landingjobs.fetch({ name: 'LJ' }, {
      fetchJson: async () => { calls += 1; return calls === 1 ? mk(1, 50) : calls === 2 ? mk(41, 50) : calls === 3 ? mk(91, 20) : []; },
    });
    if (overlap.length === 110 && calls === 3) pass('landingjobs.fetch keeps walking past a page that only partly overlaps');
    else fail(`landingjobs overlap: ${overlap.length} jobs, ${calls} requests`);
  }
  {
    // a transient error on a later page is retried, not fatal
    let calls = 0;
    const jobs = await landingjobs.fetch({ name: 'LJ' }, {
      sleep: async () => {},
      fetchJson: async (url) => {
        calls += 1;
        const offset = Number(new URL(url).searchParams.get('offset') || 0);
        if (offset === 50 && calls === 2) throw Object.assign(new Error('HTTP 503'), { status: 503 });
        return feed.slice(offset, offset + 50);
      },
    });
    if (jobs.length === 63 && calls === 3) pass('landingjobs.fetch retries a transient error on a later page');
    else fail(`landingjobs retry: ${jobs.length} jobs, ${calls} requests`);
  }
  {
    // the last page is short, so the board is complete even when it ends the page budget
    const jobs = await landingjobs.fetch({ name: 'LJ', max_pages: 2 }, { fetchJson: stub([]) });
    if (jobs.length === 63 && !boardTruncation(jobs)) pass('landingjobs.fetch does not mark a board truncated when the last page is short');
    else fail(`landingjobs short last page: ${jobs.length} jobs, truncation ${JSON.stringify(boardTruncation(jobs))}`);
  }
  {
    // an entry max_pages is an explicit sample, reported entry-limit
    const { result: jobs, errors } = await captureConsoleErrors(() => landingjobs.fetch({ name: 'LJ', max_pages: 1 }, { fetchJson: stub([]) }));
    if (jobs.length === 50 && boardTruncation(jobs)?.reason === 'entry-limit' && errors.some((m) => /partly read/.test(String(m)))) pass('landingjobs.fetch reports an entry max_pages that cut a full page (entry-limit)');
    else fail(`landingjobs entry limit: ${jobs.length} jobs, truncation ${JSON.stringify(boardTruncation(jobs))}`);
  }
  {
    // No page cap (old: 10 pages default, 50 max): a 5,020-posting feed (101 pages) is read whole.
    const big = mk(1, 5020);
    const requested = [];
    const { result: jobs, errors } = await captureConsoleErrors(() => landingjobs.fetch({ name: 'LJ' }, {
      sleep: async () => {},
      fetchJson: async (url) => { requested.push(url); const offset = Number(new URL(url).searchParams.get('offset') || 0); return big.slice(offset, offset + 50); },
    }));
    if (jobs.length === 5020 && new Set(jobs.map((j) => j.url)).size === 5020 && requested.length === 101 && errors.length === 0 && !boardTruncation(jobs)) pass('landingjobs.fetch reads a 5,020-posting feed whole in 101 requests');
    else fail(`landingjobs big feed: ${jobs.length} jobs, ${requested.length} requests, t=${JSON.stringify(boardTruncation(jobs))}`);
  }
  {
    // a probe is one page, silent
    const requested = [];
    const { result: jobs, errors } = await captureConsoleErrors(() => landingjobs.fetch({ name: 'LJ', max_pages: 1 }, { fetchJson: stub(requested), maxPages: 1 }));
    if (jobs.length === 50 && requested.length === 1 && !boardTruncation(jobs) && errors.length === 0) pass('landingjobs.fetch under a probe reads one page, silent');
    else fail(`landingjobs probe: ${jobs.length}, ${requested.length}, t=${JSON.stringify(boardTruncation(jobs))}`);
  }

} catch (e) {
  fail(`landingjobs provider tests crashed: ${e.message}`);
}
