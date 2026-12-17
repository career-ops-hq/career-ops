// tests/providers/mycareersfuture.test.mjs
import { pass, fail, ROOT, rmSync, captureConsoleErrors } from '../helpers.mjs';
import { boardTruncation } from '../../lib/board-truncation.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { mkdtempSync, mkdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';

console.log('\nProvider — mycareersfuture');

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/mycareersfuture.mjs')).href);
  const mycareersfuture = mod.default;
  const { parseConfig, cleanUrl, normalizeJob } = mod;

  if (mycareersfuture.id === 'mycareersfuture') pass('mycareersfuture.id is "mycareersfuture"');
  else fail(`mycareersfuture.id is ${JSON.stringify(mycareersfuture.id)}`);

  const hit = mycareersfuture.detect({ name: 'MCF', provider: 'mycareersfuture' });
  if (hit && hit.url === 'https://api.mycareersfuture.gov.sg/v2/search') {
    pass('mycareersfuture.detect() claims explicit provider config');
  } else {
    fail(`mycareersfuture.detect() returned ${JSON.stringify(hit)}`);
  }

  if (mycareersfuture.detect({ name: 'Other', provider: 'vdab' }) === null) {
    pass('mycareersfuture.detect() ignores other provider ids');
  } else {
    fail('mycareersfuture.detect() should only claim provider: mycareersfuture');
  }

  // ── parseConfig ──
  if (JSON.stringify(parseConfig({ mycareersfuture: { keywords: [' engineer ', 'nurse', '', 42] } }).keywords)
    === JSON.stringify(['engineer', 'nurse'])) {
    pass('parseConfig trims keywords and drops blank/non-string entries');
  } else {
    fail(`parseConfig returned ${JSON.stringify(parseConfig({ mycareersfuture: { keywords: [' engineer ', 'nurse', '', 42] } }))}`);
  }

  if (parseConfig({}).keywords.length === 0 && parseConfig({ mycareersfuture: {} }).keywords.length === 0) {
    pass('parseConfig defaults to no keywords when the block or array is absent');
  } else {
    fail('parseConfig should default to an empty keywords array');
  }

  if (parseConfig({ mycareersfuture: { size: 500 } }).size === 100) {
    pass('parseConfig clamps size down to the server-enforced 100 ceiling');
  } else {
    fail(`parseConfig({ size: 500 }).size = ${parseConfig({ mycareersfuture: { size: 500 } }).size} (expected 100)`);
  }

  if (parseConfig({}).size === 100) {
    pass('parseConfig defaults size to 100 (the max page size) when unset');
  } else {
    fail(`parseConfig({}).size = ${parseConfig({}).size} (expected 100)`);
  }

  if (!('maxPages' in parseConfig({ max_pages: 100 }))) {
    pass('parseConfig carries no page cap (pagination ends on the board, providers/_paginate.mjs)');
  } else {
    fail(`parseConfig still resolves a page cap: ${JSON.stringify(parseConfig({ max_pages: 100 }))}`);
  }

  // ── cleanUrl ──
  const trustedUrl = 'https://www.mycareersfuture.gov.sg/job/others/example-abc123';
  if (cleanUrl(trustedUrl) === trustedUrl) {
    pass('cleanUrl() returns a trusted https URL unchanged');
  } else {
    fail(`cleanUrl(trusted) = ${JSON.stringify(cleanUrl(trustedUrl))}`);
  }

  if (cleanUrl('https://evil.example.com/job/abc') === '') {
    pass('cleanUrl() rejects an untrusted hostname');
  } else {
    fail(`cleanUrl(untrusted host) = ${JSON.stringify(cleanUrl('https://evil.example.com/job/abc'))}`);
  }

  if (cleanUrl('http://www.mycareersfuture.gov.sg/job/abc') === '') {
    pass('cleanUrl() rejects a non-HTTPS URL');
  } else {
    fail(`cleanUrl(http) = ${JSON.stringify(cleanUrl('http://www.mycareersfuture.gov.sg/job/abc'))}`);
  }

  if (cleanUrl('') === '' && cleanUrl(null) === '' && cleanUrl(undefined) === '' && cleanUrl('not a url') === '') {
    pass('cleanUrl() returns "" for empty/non-string/unparseable input without throwing');
  } else {
    fail('cleanUrl() should return "" for empty/non-string/unparseable input');
  }

  // ── cleanUrl — port/userinfo rejection. `.hostname` alone can't be fooled
  // by the classic `https://TRUSTED@evil.example/` userinfo trick (it
  // extracts only the real host), but a non-default port or embedded
  // credentials on the REAL trusted host still passed a `.hostname`-only
  // check — confirmed by execution — and have no legitimate reason to
  // appear in this feed. ──
  if (cleanUrl('https://www.mycareersfuture.gov.sg:9999/job/evil') === '') {
    pass('cleanUrl() rejects a non-default port on the trusted host');
  } else {
    fail(`cleanUrl(non-default port) = ${JSON.stringify(cleanUrl('https://www.mycareersfuture.gov.sg:9999/job/evil'))}`);
  }
  if (cleanUrl('https://user:pass@www.mycareersfuture.gov.sg/job/x') === '') {
    pass('cleanUrl() rejects embedded username:password credentials on the trusted host');
  } else {
    fail(`cleanUrl(credentials) = ${JSON.stringify(cleanUrl('https://user:pass@www.mycareersfuture.gov.sg/job/x'))}`);
  }
  if (cleanUrl('https://user@www.mycareersfuture.gov.sg/job/x') === '') {
    pass('cleanUrl() rejects a bare username with no password on the trusted host');
  } else {
    fail(`cleanUrl(username only) = ${JSON.stringify(cleanUrl('https://user@www.mycareersfuture.gov.sg/job/x'))}`);
  }
  if (cleanUrl('https://www.mycareersfuture.gov.sg:443/job/x') === 'https://www.mycareersfuture.gov.sg/job/x') {
    pass('cleanUrl() still accepts an explicit default HTTPS port (443), normalized away by URL parsing');
  } else {
    fail(`cleanUrl(explicit :443) = ${JSON.stringify(cleanUrl('https://www.mycareersfuture.gov.sg:443/job/x'))}`);
  }

  // ── normalizeJob — fixture shaped from a real record captured 2026-08-21
  // from the live public search API. ──
  const sampleRecord = {
    metadata: {
      jobPostId: 'MCF-2026-1458520',
      newPostingDate: '2026-08-21',
      jobDetailsUrl: 'https://www.mycareersfuture.gov.sg/job/building-construction/site-supervisor-woh-hup-engineering-dbac8e747e21f520170b3a66a019480c',
    },
    address: {
      districts: [{ location: 'Islandwide' }],
    },
    postedCompany: { name: 'WOH HUP ENGINEERING PTE. LTD.' },
    hiringCompany: null,
    title: 'Site Supervisor',
  };
  const normalized = normalizeJob(sampleRecord);
  if (
    normalized
    && normalized.title === 'Site Supervisor'
    && normalized.url === sampleRecord.metadata.jobDetailsUrl
    && normalized.company === 'WOH HUP ENGINEERING PTE. LTD.'
    && normalized.location === 'Islandwide'
    && normalized.postedAt === Date.parse('2026-08-21')
    && normalized.id === 'MCF-2026-1458520'
  ) {
    pass('normalizeJob() maps a real-shaped record to title/url/company/location/postedAt/id');
  } else {
    fail(`normalizeJob(sample) = ${JSON.stringify(normalized)}`);
  }

  // hiringCompany (the real employer on an agency-posted listing) wins over
  // postedCompany (the agency) when both are present.
  const onBehalfRecord = {
    ...sampleRecord,
    postedCompany: { name: 'RECRUIT EXPERT PTE. LTD.' },
    hiringCompany: { name: 'Real Employer Pte Ltd' },
  };
  if (normalizeJob(onBehalfRecord)?.company === 'Real Employer Pte Ltd') {
    pass('normalizeJob() prefers hiringCompany over postedCompany when both are present');
  } else {
    fail(`normalizeJob(onBehalf).company = ${JSON.stringify(normalizeJob(onBehalfRecord)?.company)}`);
  }

  // Multiple districts join into one location string.
  const multiDistrictRecord = {
    ...sampleRecord,
    address: { districts: [{ location: 'D01 Marina' }, { location: 'D02 Tanjong Pagar' }] },
  };
  if (normalizeJob(multiDistrictRecord)?.location === 'D01 Marina, D02 Tanjong Pagar') {
    pass('normalizeJob() joins multiple districts into one comma-separated location');
  } else {
    fail(`normalizeJob(multiDistrict).location = ${JSON.stringify(normalizeJob(multiDistrictRecord)?.location)}`);
  }

  // Missing id / title / trusted url each drop the record.
  if (normalizeJob({ ...sampleRecord, metadata: { ...sampleRecord.metadata, jobPostId: undefined } }) === null) {
    pass('normalizeJob() returns null when jobPostId is missing');
  } else {
    fail('normalizeJob() should return null when jobPostId is missing');
  }
  if (normalizeJob({ ...sampleRecord, title: '' }) === null) {
    pass('normalizeJob() returns null when title is blank');
  } else {
    fail('normalizeJob() should return null when title is blank');
  }
  if (normalizeJob({ ...sampleRecord, metadata: { ...sampleRecord.metadata, jobDetailsUrl: 'https://evil.example.com/job/1' } }) === null) {
    pass('normalizeJob() returns null when jobDetailsUrl is off-host');
  } else {
    fail('normalizeJob() should return null when jobDetailsUrl is off-host');
  }

  // No districts / empty array → empty location, not a crash.
  if (normalizeJob({ ...sampleRecord, address: {} })?.location === '') {
    pass('normalizeJob() tolerates a missing address/districts, returning an empty location');
  } else {
    fail(`normalizeJob(no address).location = ${JSON.stringify(normalizeJob({ ...sampleRecord, address: {} })?.location)}`);
  }

  // ── fetch(): keyword requirement + config/profile.yml fallback. Runs in an
  // isolated tmp cwd (never this checkout's own config/profile.yml, so the
  // test is hermetic regardless of whether the checkout is onboarded) —
  // same pattern as tests/providers/jobbankca.test.mjs. ──
  {
    const withTmpCwd = async (setup, run) => {
      const tmp = mkdtempSync(join(tmpdir(), 'career-ops-mycareersfuture-fallback-'));
      const cwdBefore = process.cwd();
      const rootEnvBefore = { root: process.env.CAREER_OPS_ROOT, dir: process.env.CAREER_OPS_DATA_DIR };
      try {
        setup(tmp);
        process.chdir(tmp);
        process.env.CAREER_OPS_ROOT = tmp;
        process.env.CAREER_OPS_DATA_DIR = '';
        return await run();
      } finally {
        if (rootEnvBefore.root === undefined) delete process.env.CAREER_OPS_ROOT;
        else process.env.CAREER_OPS_ROOT = rootEnvBefore.root;
        if (rootEnvBefore.dir === undefined) delete process.env.CAREER_OPS_DATA_DIR;
        else process.env.CAREER_OPS_DATA_DIR = rootEnvBefore.dir;
        process.chdir(cwdBefore);
        rmSync(tmp, { recursive: true, force: true });
      }
    };

    // No entry keywords, but a profile.yml with target_roles → falls back.
    let sentSearch = null;
    await withTmpCwd(
      (tmp) => {
        mkdirSync(join(tmp, 'config'));
        writeFileSync(join(tmp, 'config', 'profile.yml'), 'target_roles:\n  primary:\n    - Data Engineer\n');
      },
      () => mycareersfuture.fetch(
        { provider: 'mycareersfuture', name: 'No own keywords' },
        { fetchJson: async (url, opts) => { sentSearch = JSON.parse(opts.body).search; return { results: [] }; } },
      ),
    );
    if (sentSearch === 'Data Engineer') {
      pass('mycareersfuture.fetch() falls back to config/profile.yml target_roles when mycareersfuture.keywords[] is empty');
    } else {
      fail(`mycareersfuture.fetch() fallback search = ${JSON.stringify(sentSearch)}`);
    }

    // No entry keywords AND no profile.yml at all → throws.
    let threwNoKeywords = false;
    let threwMessage = '';
    try {
      await withTmpCwd(
        () => {}, // no config/ dir created — profile.yml genuinely absent
        () => mycareersfuture.fetch({ provider: 'mycareersfuture', name: 'No Keywords' }, { fetchJson: async () => ({ results: [] }) }),
      );
    } catch (err) {
      threwNoKeywords = true;
      threwMessage = err.message;
    }
    if (threwNoKeywords && /no mycareersfuture\.keywords/.test(threwMessage)) {
      pass('mycareersfuture.fetch() throws a clear error when no keywords and no profile.yml fallback are available');
    } else {
      fail(`mycareersfuture.fetch() should throw when no keywords are available from any source, got: threw=${threwNoKeywords} message=${JSON.stringify(threwMessage)}`);
    }
  }

  // ── fetch(): pagination stops on a short page, and advances via the QUERY
  // STRING page param — confirmed live that the JSON body's page field is
  // NOT what advances pages, so a test that only varied body.page would pass
  // even on a provider that never changed the URL at all. ──
  {
    const record = (n) => ({
      metadata: { jobPostId: `id-${n}`, newPostingDate: '2026-08-20', jobDetailsUrl: `https://www.mycareersfuture.gov.sg/job/x/role-${n}` },
      address: { districts: [{ location: 'X' }] },
      postedCompany: { name: 'Co' },
      title: `role ${n}`,
    });
    const fullPage = Array.from({ length: 100 }, (_, i) => record(i));
    const shortPage = [record(100)];

    const requestedUrls = [];
    const fetched = await mycareersfuture.fetch(
      { provider: 'mycareersfuture', name: 'Full page test', mycareersfuture: { keywords: ['developer'] } },
      {
        fetchJson: async (url) => {
          requestedUrls.push(url);
          const page = new URL(url).searchParams.get('page');
          return { results: page === '1' ? shortPage : fullPage };
        },
      },
    );

    if (requestedUrls.length === 2) pass('mycareersfuture.fetch() paginates: a full (100-entry) page requests the next one');
    else fail(`mycareersfuture.fetch() made ${requestedUrls.length} requests (expected 2): ${JSON.stringify(requestedUrls)}`);

    if (fetched.length === 101) pass('mycareersfuture.fetch() stops after a short page and returns all collected jobs');
    else fail(`mycareersfuture.fetch() returned ${fetched.length} jobs (expected 101)`);

    if (new URL(requestedUrls[0]).searchParams.get('page') === '0' && new URL(requestedUrls[1]).searchParams.get('page') === '1') {
      pass('mycareersfuture.fetch() advances pages via the URL query string, not the JSON body');
    } else {
      fail(`mycareersfuture.fetch() request pages were ${requestedUrls.map((u) => new URL(u).searchParams.get('page'))} (expected ["0","1"])`);
    }
  }

  // ── fetch(): ctx.maxPages caps entry.max_pages, not the other way around ──
  {
    const fullPage = (n) => Array.from({ length: 100 }, (_, i) => ({
      metadata: { jobPostId: `${n}-${i}`, newPostingDate: '2026-08-20', jobDetailsUrl: `https://www.mycareersfuture.gov.sg/job/x/r-${n}-${i}` },
      address: { districts: [{ location: 'X' }] },
      postedCompany: { name: 'Co' },
      title: `r${n}`,
    }));
    let requestCount = 0;
    await mycareersfuture.fetch(
      { provider: 'mycareersfuture', name: 'Capped', mycareersfuture: { keywords: ['x'] }, max_pages: 3 },
      {
        maxPages: 1, // a health-probe-style cap
        fetchJson: async () => ({ results: fullPage(requestCount++) }),
      },
    );
    if (requestCount === 1) pass('mycareersfuture.fetch(): ctx.maxPages caps entry.max_pages, not the other way around');
    else fail(`mycareersfuture.fetch() made ${requestCount} requests under ctx.maxPages=1 (expected 1)`);
  }

  // ── fetch(): no page cap — each keyword walk ends only on proof of its end ──
  // The old walk stopped at 5 pages (500 postings) per keyword, 20 at most.
  {
    const rec = (n) => ({
      metadata: { jobPostId: `big-${n}`, newPostingDate: '2026-08-20', jobDetailsUrl: `https://www.mycareersfuture.gov.sg/job/x/big-${n}` },
      address: { districts: [{ location: 'X' }] },
      postedCompany: { name: 'Co' },
      title: `Role ${n}`,
    });
    const TOTAL = 6000; // 60 pages: 12x the old default, 3x the old cap
    let requestCount = 0;
    const board = async (url) => {
      requestCount++;
      const page = Number(new URL(url).searchParams.get('page'));
      return { results: Array.from({ length: Math.max(0, Math.min(100, TOTAL - page * 100)) }, (_, i) => rec(page * 100 + i)) };
    };
    const { result: big, errors } = await captureConsoleErrors(() => mycareersfuture.fetch(
      { provider: 'mycareersfuture', name: 'Big', mycareersfuture: { keywords: ['x'] } }, { fetchJson: board }));
    if (big.length === TOTAL && new Set(big.map((j) => j.url)).size === TOTAL && requestCount === 61 && errors.length === 0 && !boardTruncation(big)) {
      pass('mycareersfuture.fetch() reads a 6,000-posting keyword (3x the old 20-page cap) whole, ending on the empty page past it');
    } else {
      fail(`mycareersfuture.fetch() big keyword: ${big.length} jobs, ${requestCount} requests, errors=${JSON.stringify(errors)}`);
    }

    // An entry max_pages is an explicit sample: honoured, and reported partial (entry-limit).
    requestCount = 0;
    const sample = await captureConsoleErrors(() => mycareersfuture.fetch(
      { provider: 'mycareersfuture', name: 'Sampled', mycareersfuture: { keywords: ['x'] }, max_pages: 3 }, { fetchJson: board }));
    const t = boardTruncation(sample.result);
    if (sample.result.length === 300 && requestCount === 3 && t?.reason === 'entry-limit' && sample.errors.some((e) => /Sampled partly read \(entry-limit/.test(String(e)))) {
      pass('mycareersfuture.fetch() entry max_pages is a reported partial read (entry-limit), never silent');
    } else {
      fail(`mycareersfuture.fetch() entry max_pages: ${sample.result.length} jobs, ${requestCount} requests, t=${JSON.stringify(t)}, errors=${JSON.stringify(sample.errors)}`);
    }

    // A probe reads one page, silently.
    requestCount = 0;
    const probe = await captureConsoleErrors(() => mycareersfuture.fetch(
      { provider: 'mycareersfuture', name: 'Probe', mycareersfuture: { keywords: ['x'] } }, { fetchJson: board, maxPages: 1 }));
    if (probe.result.length === 100 && requestCount === 1 && probe.errors.length === 0 && !boardTruncation(probe.result)) {
      pass('mycareersfuture.fetch() probe (ctx.maxPages: 1) reads one page, unreported');
    } else {
      fail(`mycareersfuture.fetch() probe: ${probe.result.length} jobs, ${requestCount} requests, errors=${JSON.stringify(probe.errors)}`);
    }

    // A failure mid-walk keeps the pages already read and reports the board partial.
    requestCount = 0;
    const mid = await captureConsoleErrors(() => mycareersfuture.fetch(
      { provider: 'mycareersfuture', name: 'Mid', mycareersfuture: { keywords: ['x'] } },
      { sleep: async () => {}, fetchJson: async (url) => { if (new URL(url).searchParams.get('page') === '2') { const e = new Error('HTTP 400'); e.status = 400; throw e; } return board(url); } }));
    if (mid.result.length === 200 && boardTruncation(mid.result)?.reason === 'fetch-error') {
      pass('mycareersfuture.fetch() a mid-walk failure keeps the pages already read, reported partial (fetch-error)');
    } else {
      fail(`mycareersfuture.fetch() mid-walk failure: ${mid.result.length} jobs, t=${JSON.stringify(boardTruncation(mid.result))}`);
    }
  }

  // ── fetch(): recall-first — one failed keyword does not abort the others ──
  {
    const record = {
      metadata: { jobPostId: 'ok-1', newPostingDate: '2026-08-20', jobDetailsUrl: 'https://www.mycareersfuture.gov.sg/job/x/ok' },
      address: { districts: [{ location: 'X' }] },
      postedCompany: { name: 'Co' },
      title: 'ok',
    };
    const fetched = await mycareersfuture.fetch(
      { provider: 'mycareersfuture', name: 'Partial failure', mycareersfuture: { keywords: ['bad', 'good'] } },
      {
        fetchJson: async (url, opts) => {
          if (JSON.parse(opts.body).search === 'bad') throw new Error('network error');
          return { results: [record] };
        },
      },
    );
    if (fetched.length === 1 && fetched[0].title === 'ok') {
      pass('mycareersfuture.fetch(): a failed keyword does not abort keywords that still succeed');
    } else {
      fail(`mycareersfuture.fetch() with one failing keyword returned ${JSON.stringify(fetched)}`);
    }
    // The failed keyword was never read, so the result says the board is
    // partial: scan.mjs logs it partial instead of reachable.
    if (fetched.truncated?.reason === 'fetch-error' && fetched.truncated.fetched === 1) {
      pass('mycareersfuture.fetch(): a failed keyword marks the board partial (fetch-error)');
    } else {
      fail(`mycareersfuture.fetch() with one failing keyword: truncated = ${JSON.stringify(fetched.truncated)}`);
    }

    const complete = await mycareersfuture.fetch(
      { provider: 'mycareersfuture', name: 'Both answer', mycareersfuture: { keywords: ['one', 'two'] } },
      {
        fetchJson: async (url, opts) => {
          const search = JSON.parse(opts.body).search;
          return { results: [{ ...record, title: search, metadata: { ...record.metadata, jobPostId: search } }] };
        },
      },
    );
    if (complete.length === 2 && complete.truncated === undefined) {
      pass('mycareersfuture.fetch(): every keyword answering leaves the board unmarked');
    } else {
      fail(`mycareersfuture.fetch() with every keyword answering: ${complete.length} jobs, truncated = ${JSON.stringify(complete.truncated)}`);
    }
  }

  // ── fetch(): total outage throws ──
  try {
    await mycareersfuture.fetch(
      { provider: 'mycareersfuture', name: 'Outage', mycareersfuture: { keywords: ['a', 'b'] } },
      { fetchJson: async () => { throw new Error('boom'); } },
    );
    fail('mycareersfuture.fetch() should throw when every keyword request fails');
  } catch (err) {
    if (/all 2 keyword request\(s\) failed/.test(err.message)) pass('mycareersfuture.fetch() throws when every keyword fails (total outage)');
    else fail(`mycareersfuture.fetch() threw an unexpected error on total outage: ${err.message}`);
  }

  // ── fetch(): dedups across keywords by jobPostId ──
  {
    const shared = {
      metadata: { jobPostId: 'dup-1', newPostingDate: '2026-08-20', jobDetailsUrl: 'https://www.mycareersfuture.gov.sg/job/x/dup' },
      address: { districts: [{ location: 'X' }] },
      postedCompany: { name: 'Co' },
      title: 'duplicate role',
    };
    const fetched = await mycareersfuture.fetch(
      { provider: 'mycareersfuture', name: 'Dedup', mycareersfuture: { keywords: ['engineer', 'developer'] } },
      { fetchJson: async () => ({ results: [shared] }) },
    );
    if (fetched.length === 1) pass('mycareersfuture.fetch() dedups the same jobPostId returned by two different keywords');
    else fail(`mycareersfuture.fetch() with an overlapping keyword pair returned ${fetched.length} jobs (expected 1)`);
  }

  // ── fetch(): request hygiene ──
  {
    let capturedOpts = null;
    let capturedUrl = null;
    await mycareersfuture.fetch(
      { provider: 'mycareersfuture', name: 'Hygiene', mycareersfuture: { keywords: ['x'] } },
      {
        fetchJson: async (url, opts) => { capturedUrl = url; capturedOpts = opts; return { results: [] }; },
      },
    );
    if (capturedOpts && capturedOpts.redirect === 'error') {
      pass('mycareersfuture.fetch() passes redirect:"error" to fetchJson (SSRF-via-redirect guard)');
    } else {
      fail(`mycareersfuture.fetch() should pass redirect:"error", got: ${JSON.stringify(capturedOpts)}`);
    }
    if (capturedOpts && capturedOpts.headers && capturedOpts.headers['content-type'] === 'application/json') {
      pass('mycareersfuture.fetch() sends a JSON content-type header');
    } else {
      fail(`mycareersfuture.fetch() should send content-type: application/json, got: ${JSON.stringify(capturedOpts)}`);
    }
    if (capturedUrl && new URL(capturedUrl).origin + new URL(capturedUrl).pathname === 'https://api.mycareersfuture.gov.sg/v2/search') {
      pass('mycareersfuture.fetch() requests the pinned v2/search endpoint');
    } else {
      fail(`mycareersfuture.fetch() requested ${JSON.stringify(capturedUrl)}`);
    }
  }

  // ── fetch(): entry.mycareersfuture.size reaches the URL's `limit` param ──
  {
    let capturedUrl = null;
    await mycareersfuture.fetch(
      { provider: 'mycareersfuture', name: 'Custom size', mycareersfuture: { keywords: ['x'], size: 25 } },
      { fetchJson: async (url) => { capturedUrl = url; return { results: [] }; } },
    );
    if (new URL(capturedUrl).searchParams.get('limit') === '25') {
      pass('mycareersfuture.fetch() honors a custom mycareersfuture.size as the URL limit param');
    } else {
      fail(`mycareersfuture.fetch() with size:25 requested limit=${new URL(capturedUrl).searchParams.get('limit')}`);
    }
  }

  // ── fetch(): a malformed/missing `results` field is a failed page, never an
  // empty search: read as zero jobs it would hide an unannounced API shape
  // change as "no openings". With every keyword failing, the board fails;
  // a later page with no results array keeps what was read, marked partial. ──
  {
    for (const [label, body] of [['results:null', { results: null }], ['{}', {}]]) {
      let threw = null;
      try {
        await mycareersfuture.fetch(
          { provider: 'mycareersfuture', name: 'Malformed', mycareersfuture: { keywords: ['x'] } },
          { fetchJson: async () => body },
        );
      } catch (e) { threw = e; }
      if (threw && /could not be read/.test(threw.message)) pass(`mycareersfuture.fetch() fails on a ${label} response instead of reading it as an empty search`);
      else fail(`mycareersfuture.fetch() with ${label} response: ${threw ? threw.message : 'did not throw'}`);
    }
    const full = Array.from({ length: 100 }, (_, i) => ({ uuid: `u${i}`, title: `Role ${i}`, metadata: { jobPostId: `MCF-${i}`, jobDetailsUrl: `https://www.mycareersfuture.gov.sg/job/x/role-u${i}` }, postedCompany: { name: 'Acme' } }));
    const origErr = console.error; console.error = () => {};
    let later;
    try {
      later = await mycareersfuture.fetch(
        { provider: 'mycareersfuture', name: 'Later malformed', mycareersfuture: { keywords: ['x'] } },
        { fetchJson: async (url) => (new URL(url).searchParams.get('page') === '0' ? { results: full } : {}) },
      );
    } finally { console.error = origErr; }
    if (later.truncated?.reason === 'malformed-page' && later.length > 0) pass('mycareersfuture.fetch() keeps page 1 and marks partial when a later page has no results array');
    else fail(`mycareersfuture.fetch() later malformed page: ${later.length} jobs, truncated=${JSON.stringify(later.truncated)}`);
  }

  // ── fetch(): a non-ASCII keyword (Mandarin/Malay/Tamil are all official
  // search languages on this board) passes through JSON.stringify unmangled
  // — this provider, unlike the English-only ones, genuinely needs this to
  // work for a Singapore user's real target roles. ──
  {
    let sentSearch = null;
    await mycareersfuture.fetch(
      { provider: 'mycareersfuture', name: 'Unicode keyword', mycareersfuture: { keywords: ['软件工程师'] } },
      { fetchJson: async (url, opts) => { sentSearch = JSON.parse(opts.body).search; return { results: [] }; } },
    );
    if (sentSearch === '软件工程师') {
      pass('mycareersfuture.fetch() passes a non-ASCII (Mandarin) keyword through unmangled');
    } else {
      fail(`mycareersfuture.fetch() sent search=${JSON.stringify(sentSearch)} for a Mandarin keyword`);
    }
  }
} catch (e) {
  fail(`mycareersfuture provider tests crashed: ${e.message}`);
}
