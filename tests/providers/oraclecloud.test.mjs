// tests/providers/oraclecloud.test.mjs — contract test for the Oracle Recruiting
// Cloud (ORC) provider. Auto-discovered by test-all.mjs under tests/**.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — oraclecloud');

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/oraclecloud.mjs')).href);
  const { boardTruncation } = await import(pathToFileURL(join(ROOT, 'lib/board-truncation.mjs')).href);
  const oc = mod.default;
  const { parseOracleResponse, resolveSite, buildApiUrl, buildJobUrl } = mod;

  // Validate a derived URL by its parsed hostname, never by substring-matching
  // the whole URL string — a trusted host fragment can appear in a hostile
  // URL's path/query/userinfo (CodeQL js/incomplete-url-substring-sanitization).
  // Mirrors the provider's own assertOracleUrl discipline.
  const hostOf = (u) => { try { return new URL(u).hostname; } catch { return null; } };

  // ── id ──────────────────────────────────────────────────────────────
  if (oc.id === 'oraclecloud') pass('oraclecloud.id is "oraclecloud"');
  else fail(`oraclecloud.id is ${JSON.stringify(oc.id)}`);

  // ── detect ──────────────────────────────────────────────────────────
  const careers = 'https://jpmc.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1002/jobs';
  const hit = oc.detect({ name: 'JPMC', careers_url: careers });
  if (hit && hostOf(hit.url) === 'jpmc.fa.oraclecloud.com'
      && new URL(hit.url).pathname === '/hcmRestApi/resources/latest/recruitingCEJobRequisitions'
      && hit.url.includes('findReqs;siteNumber=CX_1002')) {
    pass('oraclecloud.detect() derives the requisitions API URL with siteNumber from careers_url');
  } else {
    fail(`oraclecloud.detect(careers) returned ${JSON.stringify(hit)}`);
  }

  // finder grammar: `findReqs;` (semicolon) then comma-separated pairs
  if (hit && hit.url.includes('finder=findReqs;siteNumber=CX_1002,') && !hit.url.includes('findReqs,siteNumber')) {
    pass('oraclecloud.detect() uses findReqs; (semicolon) finder grammar');
  } else {
    fail(`finder grammar wrong in ${JSON.stringify(hit?.url)}`);
  }

  // region host variant (<tenant>.fa.<region>.oraclecloud.com)
  const regionHit = oc.detect({ name: 'Oracle', careers_url: 'https://oracle.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1001/jobs' });
  if (regionHit && hostOf(regionHit.url) === 'oracle.fa.us2.oraclecloud.com') {
    pass('oraclecloud.detect() handles the <region> host variant (us2)');
  } else {
    fail(`region variant returned ${JSON.stringify(regionHit)}`);
  }

  // ocs host variant
  const ocsHit = oc.detect({ name: 'X', careers_url: 'https://acme.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/jobs' });
  if (ocsHit && hostOf(ocsHit.url) === 'acme.fa.ocs.oraclecloud.com') {
    pass('oraclecloud.detect() handles the .ocs. host variant');
  } else {
    fail(`ocs variant returned ${JSON.stringify(ocsHit)}`);
  }

  // ── numbered apex (oraclecloud<NN>.com) ─────────────────────────────
  // Oracle issues newer tenants a numbered apex; the same three host shapes
  // exist there. Before this was accepted, detect() returned null and the
  // board scanned as zero jobs with no error.
  const numberedShapes = [
    ['plain', 'https://acme.fa.oraclecloud26.com/hcmUI/CandidateExperience/en/sites/CX_1/jobs', 'acme.fa.oraclecloud26.com'],
    ['<region>', 'https://acme.fa.us2.oraclecloud26.com/hcmUI/CandidateExperience/en/sites/CX_1/jobs', 'acme.fa.us2.oraclecloud26.com'],
    ['.ocs.', 'https://acme.fa.ocs.oraclecloud26.com/hcmUI/CandidateExperience/en/sites/CX_1/jobs', 'acme.fa.ocs.oraclecloud26.com'],
  ];
  const numberedBad = numberedShapes.filter(([, url, host]) => {
    const r = oc.detect({ name: 'X', careers_url: url });
    return !(r && hostOf(r.url) === host);
  });
  if (numberedBad.length === 0) {
    pass('oraclecloud.detect() handles the numbered apex (oraclecloud26.com) on all three host shapes');
  } else {
    fail(`numbered apex rejected for shape(s): ${numberedBad.map(([n]) => n).join(', ')}`);
  }

  // bounded family: 1..99 in, everything outside out. The regex is an SSRF
  // pin — it must enumerate a finite apex set, never `oraclecloud<any>.com`.
  const apexUrl = (apex) => `https://acme.fa.ocs.${apex}.com/hcmUI/CandidateExperience/en/sites/CX_1/jobs`;
  const acceptedApexes = ['oraclecloud', 'oraclecloud1', 'oraclecloud9', 'oraclecloud26', 'oraclecloud99'];
  const rejectedApexes = ['oraclecloud0', 'oraclecloud01', 'oraclecloud100', 'oraclecloud26x', 'oraclecloudabc'];
  const apexMisses = [
    ...acceptedApexes.filter((a) => oc.detect({ name: 'X', careers_url: apexUrl(a) }) === null),
    ...rejectedApexes.filter((a) => oc.detect({ name: 'X', careers_url: apexUrl(a) }) !== null),
  ];
  if (apexMisses.length === 0) {
    pass('oraclecloud host pin is a BOUNDED apex family (1-99 accepted; 0, 01, 100, suffixed → null)');
  } else {
    fail(`apex boundary wrong for: ${apexMisses.join(', ')}`);
  }

  // numbered apex as a LABEL inside a hostile host → null (suffix spoof)
  if (oc.detect({ name: 'Spoof3', careers_url: 'https://x.fa.ocs.oraclecloud26.evil.example/hcmUI/CandidateExperience/en/sites/CX_1/jobs' }) === null) {
    pass('oraclecloud.detect() rejects a numbered apex used as a label of a hostile host');
  } else {
    fail('oraclecloud.detect() must reject oraclecloud26.<evil-domain>');
  }

  // numbered apex in the PATH, not the host → null
  if (oc.detect({ name: 'Spoof4', careers_url: 'https://evil.example/x.fa.ocs.oraclecloud26.com/sites/CX_1/jobs' }) === null) {
    pass('oraclecloud.detect() rejects a numbered apex placed in the path');
  } else {
    fail('oraclecloud.detect() must reject a path-spoofed numbered apex');
  }

  // numbered apex in USERINFO (before the @) → real host is evil → null
  if (oc.detect({ name: 'Spoof5', careers_url: 'https://acme.fa.ocs.oraclecloud26.com@evil.example/hcmUI/CandidateExperience/en/sites/CX_1/jobs' }) === null) {
    pass('oraclecloud.detect() rejects a numbered apex hidden in URL userinfo');
  } else {
    fail('oraclecloud.detect() must reject a userinfo-spoofed numbered apex');
  }

  // right label, wrong TLD → null
  if (oc.detect({ name: 'Spoof6', careers_url: 'https://acme.fa.ocs.oraclecloud26.net/hcmUI/CandidateExperience/en/sites/CX_1/jobs' }) === null) {
    pass('oraclecloud.detect() rejects the numbered apex on a non-.com TLD');
  } else {
    fail('oraclecloud.detect() must reject oraclecloud26.net');
  }

  // plaintext numbered apex → null (HTTPS-only, same as the unnumbered apex)
  if (oc.detect({ name: 'X', careers_url: 'http://acme.fa.ocs.oraclecloud26.com/hcmUI/CandidateExperience/en/sites/CX_1/jobs' }) === null) {
    pass('oraclecloud.detect() rejects a plaintext numbered-apex URL');
  } else {
    fail('oraclecloud.detect() must reject http:// on the numbered apex');
  }

  // default siteNumber CX_1 when no /sites/<n>/ in the path
  const noSite = oc.detect({ name: 'X', careers_url: 'https://acme.fa.oraclecloud.com/hcmUI/CandidateExperience/en/' });
  if (noSite && noSite.url.includes('siteNumber=CX_1,')) {
    pass('oraclecloud.detect() falls back to siteNumber CX_1');
  } else {
    fail(`default site returned ${JSON.stringify(noSite?.url)}`);
  }

  // siteNumber override on the entry
  const override = oc.detect({ name: 'X', careers_url: careers, siteNumber: 'CX_2001' });
  if (override && override.url.includes('siteNumber=CX_2001,')) {
    pass('oraclecloud.detect() honors an explicit siteNumber override');
  } else {
    fail(`siteNumber override returned ${JSON.stringify(override?.url)}`);
  }

  // locationId override surfaces in the finder
  const locId = oc.detect({ name: 'X', careers_url: careers, locationId: 300000000123456 });
  if (locId && locId.url.includes('locationId=300000000123456')) {
    pass('oraclecloud.detect() includes locationId when provided');
  } else {
    fail(`locationId override returned ${JSON.stringify(locId?.url)}`);
  }

  // entry.api precedence over a branded careers_url
  const apiPinned = oc.detect({
    name: 'Branded',
    careers_url: 'https://careers.branded.com',
    api: 'https://tenant.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1005/jobs',
  });
  if (apiPinned && hostOf(apiPinned.url) === 'tenant.fa.oraclecloud.com' && apiPinned.url.includes('siteNumber=CX_1005')) {
    pass('oraclecloud.detect() honors api: over a branded careers_url');
  } else {
    fail(`api-pinned returned ${JSON.stringify(apiPinned)}`);
  }

  // non-Oracle URL → null
  if (oc.detect({ name: 'X', careers_url: 'https://example.com/careers' }) === null) {
    pass('oraclecloud.detect() returns null for non-Oracle URLs');
  } else {
    fail('oraclecloud.detect() should return null for non-Oracle URLs');
  }

  // missing / null / non-string careers_url → null
  if (oc.detect({ name: 'X' }) === null
      && oc.detect({ name: 'X', careers_url: null }) === null
      && oc.detect({ name: 'X', careers_url: { foo: 'bar' } }) === null) {
    pass('oraclecloud.detect() returns null for missing/null/non-string careers_url');
  } else {
    fail('oraclecloud.detect() should treat missing/null/non-string careers_url as no-match');
  }

  // host-suffix spoof (oraclecloud.com in a longer evil host) → null
  if (oc.detect({ name: 'Spoof', careers_url: 'https://x.fa.oraclecloud.com.evil.example/hcmUI/CandidateExperience/en/sites/CX_1/jobs' }) === null) {
    pass('oraclecloud.detect() rejects host-suffix spoofing');
  } else {
    fail('oraclecloud.detect() must reject host-suffix spoofing');
  }

  // path-spoof (oracle host in the path, not the host) → null
  if (oc.detect({ name: 'Spoof2', careers_url: 'https://evil.example/x.fa.oraclecloud.com/sites/CX_1/jobs' }) === null) {
    pass('oraclecloud.detect() rejects path-spoofed URLs');
  } else {
    fail('oraclecloud.detect() must reject path-spoofed URLs');
  }

  // non-HTTPS → null
  if (oc.detect({ name: 'X', careers_url: 'http://jpmc.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/jobs' }) === null) {
    pass('oraclecloud.detect() rejects non-HTTPS URLs');
  } else {
    fail('oraclecloud.detect() must reject non-HTTPS URLs');
  }

  // ── parseOracleResponse (pure) ──────────────────────────────────────
  const site = { host: 'jpmc.fa.oraclecloud.com', lang: 'en', siteNumber: 'CX_1002' };
  const sample = {
    items: [{
      TotalJobsCount: 2,
      requisitionList: [
        {
          Id: '210577366',
          Title: 'Client Service Associate',
          PrimaryLocation: 'Newark, DE, United States',
          PostedDate: '2026-07-15',
          WorkplaceTypeCode: 'ORA_ON_SITE',
          ShortDescriptionStr: 'Support the Private Bank &amp; clients',
        },
        {
          Id: '999',
          Title: 'Remote Engineer',
          WorkplaceTypeCode: 'ORA_REMOTE',
          workLocation: [{ TownOrCity: 'Austin', Region: 'TX', Country: 'United States' }],
          ExternalURL: 'https://jpmc.fa.oraclecloud.com/some/external/link',
        },
      ],
    }],
  };
  const jobs = parseOracleResponse(sample, site, 'JPMorgan Chase');
  if (jobs.length === 2) pass('parseOracleResponse extracts 2 jobs');
  else fail(`parseOracleResponse returned ${jobs.length} jobs`);

  if (jobs[0]?.url === 'https://jpmc.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1002/job/210577366') {
    pass('parseOracleResponse builds the /sites/<site>/job/<Id> URL when ExternalURL is absent');
  } else {
    fail(`row 0 url = ${JSON.stringify(jobs[0]?.url)}`);
  }

  if (jobs[1]?.url === 'https://jpmc.fa.oraclecloud.com/some/external/link') {
    pass('parseOracleResponse prefers ExternalURL when present');
  } else {
    fail(`row 1 url = ${JSON.stringify(jobs[1]?.url)}`);
  }

  if (jobs[0]?.location === 'Newark, DE, United States') {
    pass('parseOracleResponse uses PrimaryLocation');
  } else {
    fail(`row 0 location = ${JSON.stringify(jobs[0]?.location)}`);
  }

  if (jobs[1]?.location === 'Austin, TX, United States · Remote') {
    pass('parseOracleResponse assembles location from workLocation + remote hint');
  } else {
    fail(`row 1 location = ${JSON.stringify(jobs[1]?.location)}`);
  }

  if (jobs[0]?.description === 'Support the Private Bank & clients') {
    pass('parseOracleResponse decodes HTML entities in the description');
  } else {
    fail(`row 0 description = ${JSON.stringify(jobs[0]?.description)}`);
  }

  if (typeof jobs[0]?.postedAt === 'number' && !Number.isNaN(jobs[0].postedAt)) {
    pass('parseOracleResponse parses PostedDate to an epoch number');
  } else {
    fail(`row 0 postedAt = ${JSON.stringify(jobs[0]?.postedAt)}`);
  }

  // row without Id AND without ExternalURL → dropped (no linkable URL)
  const dropped = parseOracleResponse(
    { items: [{ requisitionList: [{ Title: 'No Id No URL' }, { Id: '1', Title: 'Keep' }] }] },
    site, 'X',
  );
  if (dropped.length === 1 && dropped[0].title === 'Keep') {
    pass('parseOracleResponse drops rows with no resolvable URL');
  } else {
    fail(`expected 1 kept row, got ${JSON.stringify(dropped)}`);
  }

  // RequisitionNumber fallback when Id is absent
  const reqNum = parseOracleResponse(
    { items: [{ requisitionList: [{ RequisitionNumber: 'R-42', Title: 'Fallback' }] }] },
    site, 'X',
  );
  if (reqNum.length === 1 && reqNum[0].url.endsWith('/job/R-42')) {
    pass('parseOracleResponse falls back to RequisitionNumber for the URL');
  } else {
    fail(`RequisitionNumber fallback = ${JSON.stringify(reqNum[0]?.url)}`);
  }

  // malformed / empty bodies → [] (no crash)
  const safe = [null, {}, { items: null }, { items: [] }, { items: [{ requisitionList: 'nope' }] }, 'string'];
  if (safe.every((b) => parseOracleResponse(b, site, 'X').length === 0)) {
    pass('parseOracleResponse returns [] for null/{}/{items:null}/non-array (no crash)');
  } else {
    fail('parseOracleResponse should be empty-safe on malformed bodies');
  }

  // ── secondaryLocations: every place a requisition is open in ────────
  // buildApiUrl() expands requisitionList.secondaryLocations, where a
  // requisition open in several places lists the ones besides its
  // PrimaryLocation, each with its own Name (seen on JPMorgan Chase and Uber
  // boards). Reading PrimaryLocation alone dropped them, so a location_filter
  // that names only a secondary place rejected the posting.
  const multiSample = {
    items: [{
      requisitionList: [
        {
          Id: '1001',
          Title: 'Machine Learning Engineer',
          PrimaryLocation: 'Sunnyvale, CA, United States',
          secondaryLocations: [
            { Name: 'San Francisco, CA, United States', CountryCode: 'US' },
            { Name: 'Seattle, WA, United States', CountryCode: 'US' },
            { Name: 'Sunnyvale, CA, United States', CountryCode: 'US' },
            { Name: ' ', CountryCode: 'US' },
            { CountryCode: 'US' },
            null,
          ],
        },
        {
          Id: '1002',
          Title: 'Operations Manager',
          PrimaryLocation: 'Paris, Ile-de-France, France',
          WorkplaceTypeCode: 'ORA_HYBRID',
          secondaryLocations: [{ Name: 'Madrid, Spain', CountryCode: 'ES' }],
        },
        { Id: '1003', Title: 'Client Associate', PrimaryLocation: 'Newark, DE, United States', secondaryLocations: [] },
        {
          Id: '1004',
          Title: 'Support Engineer',
          PrimaryLocation: 'Austin, TX, United States',
          secondaryLocations: [{ Name: 'Remote', CountryCode: 'US' }],
        },
      ],
    }],
  };
  const [multi, hybrid, single, workModel] = parseOracleResponse(multiSample, site, 'Acme');

  if (multi?.location === 'Sunnyvale, CA, United States · San Francisco, CA, United States · Seattle, WA, United States'
      && JSON.stringify(multi?.locations) === JSON.stringify(['Sunnyvale, CA, United States', 'San Francisco, CA, United States', 'Seattle, WA, United States'])) {
    pass('parseOracleResponse adds each secondary location once, after the primary one');
  } else {
    fail(`multi-location row = location: ${JSON.stringify(multi?.location)}, locations: ${JSON.stringify(multi?.locations)}`);
  }

  if (hybrid?.location === 'Paris, Ile-de-France, France · Madrid, Spain · Hybrid'
      && JSON.stringify(hybrid?.locations) === JSON.stringify(['Paris, Ile-de-France, France', 'Madrid, Spain'])) {
    pass('parseOracleResponse puts the work-model hint after every place and leaves it out of locations');
  } else {
    fail(`hybrid row = location: ${JSON.stringify(hybrid?.location)}, locations: ${JSON.stringify(hybrid?.locations)}`);
  }

  if (single?.location === 'Newark, DE, United States'
      && JSON.stringify(single?.locations) === JSON.stringify(['Newark, DE, United States'])) {
    pass('parseOracleResponse keeps the location of a requisition with no secondary locations');
  } else {
    fail(`single-location row = location: ${JSON.stringify(single?.location)}, locations: ${JSON.stringify(single?.locations)}`);
  }

  if (workModel?.location === 'Austin, TX, United States · Remote'
      && JSON.stringify(workModel?.locations) === JSON.stringify(['Austin, TX, United States'])) {
    pass('parseOracleResponse keeps a work-model-only secondary name out of locations');
  } else {
    fail(`work-model row = location: ${JSON.stringify(workModel?.location)}, locations: ${JSON.stringify(workModel?.locations)}`);
  }

  const { buildLocationFilter } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);
  if (buildLocationFilter({ allow: ['Seattle'] })(multi?.location, multi?.url, multi?.title)) {
    pass('location_filter allow: [Seattle] keeps a requisition whose secondary location is Seattle');
  } else {
    fail(`location_filter allow: [Seattle] rejected ${JSON.stringify(multi?.location)}`);
  }

  // ── fetch: normalization + redirect:error + trusted host ────────────
  let capturedUrl = null;
  let capturedOpts = null;
  const okJobs = await oc.fetch(
    { name: 'JPMC', careers_url: careers, max_pages: 1 },
    {
      transport: 'http',
      fetchText: async () => { throw new Error('fetchText should not be called'); },
      fetchJson: async (url, opts) => {
        capturedUrl = url; capturedOpts = opts;
        return { items: [{ TotalJobsCount: 1, requisitionList: [{ Id: '5', Title: 'Solo' }] }], hasMore: false };
      },
    },
  );
  if (capturedOpts?.redirect === 'error') pass('oraclecloud.fetch() passes redirect:"error"');
  else fail(`fetch opts.redirect = ${JSON.stringify(capturedOpts?.redirect)}`);

  if (capturedOpts?.headers?.['User-Agent'] && capturedOpts.headers.Accept === 'application/json') {
    pass('oraclecloud.fetch() sends browser UA + Accept: application/json');
  } else {
    fail(`fetch headers = ${JSON.stringify(capturedOpts?.headers)}`);
  }

  if (capturedUrl && hostOf(capturedUrl) === 'jpmc.fa.oraclecloud.com'
      && new URL(capturedUrl).pathname.startsWith('/hcmRestApi/')) {
    pass('oraclecloud.fetch() requests the trusted Oracle host');
  } else {
    fail(`fetch url = ${JSON.stringify(capturedUrl)}`);
  }

  if (okJobs.length === 1 && okJobs[0].title === 'Solo' && okJobs[0].url.endsWith('/job/5')) {
    pass('oraclecloud.fetch() normalizes to the Job shape');
  } else {
    fail(`fetch normalized = ${JSON.stringify(okJobs)}`);
  }

  // ── fetch: untrusted host throws BEFORE any network call ────────────
  // The provider derives its own URL from careers_url, so to exercise the
  // assertOracleUrl guard we can't easily inject a bad host through resolveSite
  // (it already rejects non-Oracle hosts). Instead assert the derive-failure
  // path: an undetectable entry throws the documented message.
  let fetchCalled = false;
  try {
    await oc.fetch(
      { name: 'BadCo', careers_url: 'https://example.com/careers' },
      { transport: 'http', fetchJson: async () => { fetchCalled = true; return {}; }, fetchText: async () => {} },
    );
    fail('oraclecloud.fetch() should throw for an undetectable entry');
  } catch (e) {
    if (/cannot derive API URL for BadCo/.test(e.message) && !fetchCalled) {
      pass('oraclecloud.fetch() throws "cannot derive API URL" before any fetch');
    } else {
      fail(`unexpected fetch error / fetchCalled=${fetchCalled}: ${e.message}`);
    }
  }

  // ── fetch: pagination (2 full pages, a short page, then the empty end) ──
  let pageReqs = 0;
  const paged = await oc.fetch(
    { name: 'PagedCo', careers_url: careers },
    {
      transport: 'http',
      sleep: async () => {},
      fetchText: async () => {},
      fetchJson: async (url) => {
        pageReqs++;
        const offset = parseInt(new URL(url).searchParams.get('offset') || '0', 10);
        if (offset === 0) {
          return { items: [{ TotalJobsCount: 450, requisitionList: Array.from({ length: 200 }, (_, i) => ({ Id: `A${i}`, Title: `Role ${i}` })) }], hasMore: true };
        }
        if (offset === 200) {
          return { items: [{ TotalJobsCount: 450, requisitionList: Array.from({ length: 200 }, (_, i) => ({ Id: `B${i}`, Title: `Role ${i}` })) }], hasMore: true };
        }
        if (offset === 400) {
          // a short page (50) is not the end while the tenant reports a total
          return { items: [{ TotalJobsCount: 450, requisitionList: Array.from({ length: 50 }, (_, i) => ({ Id: `C${i}`, Title: `Role ${i}` })) }], hasMore: true };
        }
        // offset 600: past the end, ORC serves an empty list → stop
        return { items: [{ TotalJobsCount: 450, requisitionList: [] }], hasMore: false };
      },
    },
  );
  if (pageReqs === 4 && paged.length === 450 && !paged.truncated) {
    pass('oraclecloud.fetch() paginates by offset and aggregates (3 pages → 450, ends on the empty 4th)');
  } else {
    fail(`pagination: pageReqs=${pageReqs}, total=${paged.length} (expected 4 / 450)`);
  }

  // ── fetch: hasMore:false is IGNORED (unreliable on JPMC — false on every
  //    page despite 7000+ jobs). Pagination is driven by list length + total,
  //    so a full page with hasMore:false must still advance. ────────────────
  let hasMoreReqs = 0;
  const keepGoing = await oc.fetch(
    { name: 'HasMoreCo', careers_url: careers },
    {
      transport: 'http',
      sleep: async () => {},
      fetchText: async () => {},
      fetchJson: async (url) => {
        hasMoreReqs++;
        const offset = parseInt(new URL(url).searchParams.get('offset') || '0', 10);
        // total 350: page 0 full (200), page 1 short (150), page 2 empty → the
        // walk reads all three, even though every response says hasMore:false.
        const len = offset === 0 ? 200 : offset === 200 ? 150 : 0;
        return { items: [{ TotalJobsCount: 350, requisitionList: Array.from({ length: len }, (_, i) => ({ Id: `H${offset}-${i}`, Title: `R${i}` })) }], hasMore: false };
      },
    },
  );
  if (hasMoreReqs === 3 && keepGoing.length === 350) {
    pass('oraclecloud.fetch() ignores unreliable hasMore:false and reads to the empty page');
  } else {
    fail(`hasMore-ignored: reqs=${hasMoreReqs}, total=${keepGoing.length} (expected 3 / 350)`);
  }

  // ── fetch: retry on a 429 then success (via injected ctx.sleep) ─────
  let attempts = 0;
  let slept = 0;
  const retried = await oc.fetch(
    { name: 'RetryCo', careers_url: careers, max_pages: 1 },
    {
      transport: 'http',
      sleep: async () => { slept++; },
      fetchText: async () => {},
      fetchJson: async () => {
        attempts++;
        if (attempts === 1) {
          const err = new Error('HTTP 429'); err.status = 429; throw err;
        }
        return { items: [{ TotalJobsCount: 1, requisitionList: [{ Id: '7', Title: 'Recovered' }] }], hasMore: false };
      },
    },
  );
  if (attempts === 2 && slept === 1 && retried.length === 1 && retried[0].title === 'Recovered') {
    pass('oraclecloud.fetch() retries a 429 and recovers (via injected ctx.sleep)');
  } else {
    fail(`retry: attempts=${attempts}, slept=${slept}, jobs=${JSON.stringify(retried)}`);
  }

  // ── a board sampled by the entry's max_pages says so (lib/board-truncation.mjs) ──
  {
    const cut = await oc.fetch(
      { name: 'Capped', careers_url: careers, max_pages: 2 },
      {
        transport: 'http',
        sleep: async () => {},
        fetchText: async () => {},
        fetchJson: async (url) => {
          const offset = Number(new URL(url).searchParams.get('offset') || 0);
          return { items: [{ TotalJobsCount: 1000, requisitionList: Array.from({ length: 200 }, (_, i) => ({ Id: String(offset + i), Title: `R${offset + i}` })) }], hasMore: true };
        },
      },
    );
    cut.length === 400 && cut.truncated?.reason === 'entry-limit' && cut.truncated?.fetched === 400 && cut.truncated?.total === 1000
      ? pass('oraclecloud.fetch() marks a board sampled by entry max_pages with jobs.truncated (entry-limit, 400 of 1000)')
      : fail(`oraclecloud page-cap flag: ${cut.length} jobs, truncated=${JSON.stringify(cut.truncated)}`);

    // ctx.maxPages is verify-portals' one-page liveness probe, not a scan: it
    // stops early by design, so it must not report the board as partial (same
    // convention as eightfold's probeLimited and apple's probing).
    let probeRequests = 0;
    const probe = await oc.fetch(
      { name: 'Probed', careers_url: careers, max_pages: 2 },
      {
        transport: 'http',
        maxPages: 1,
        sleep: async () => {},
        fetchText: async () => {},
        fetchJson: async (url) => {
          probeRequests++;
          const offset = Number(new URL(url).searchParams.get('offset') || 0);
          return { items: [{ TotalJobsCount: 1000, requisitionList: Array.from({ length: 200 }, (_, i) => ({ Id: String(offset + i), Title: `R${offset + i}` })) }], hasMore: true };
        },
      },
    );
    probeRequests === 1 && probe.length === 200 && !probe.truncated
      ? pass('oraclecloud.fetch() stops a ctx.maxPages liveness probe after one page, unflagged')
      : fail(`oraclecloud probe: ${probeRequests} requests, ${probe.length} jobs, truncated=${JSON.stringify(probe.truncated)}`);
  }

  // ── pagination: a SHORT page is not the end when a total says otherwise ──
  // American Express (egug pod, CX_1) reports TotalJobsCount 454 and serves
  // 200, 199, 54 — the middle page is one row short because ORC filters a row
  // server-side. The old `listLen < PAGE_SIZE` stop took that 199 as the end of
  // the board and returned 399 of 454, losing 12% of the postings.
  const amexPages = [200, 199, 54];
  let amexRequests = 0;
  const amexJobs = await oc.fetch(
    { name: 'Amex', careers_url: careers, max_pages: 10 },
    {
      transport: 'http',
      sleep: async () => {},
      fetchText: async () => { throw new Error('fetchText should not be called'); },
      fetchJson: async (url) => {
        const offset = Number(new URL(url).searchParams.get('offset') || 0);
        const rows = amexPages[amexRequests] ?? 0;
        amexRequests++;
        return { items: [{ TotalJobsCount: 454, requisitionList: Array.from({ length: rows }, (_, i) => ({ Id: String(offset + i), Title: `Role ${offset + i}` })) }], hasMore: false };
      },
    },
  );
  if (amexJobs.length === 453 && amexRequests === 4 && !amexJobs.truncated) {
    pass('oraclecloud.fetch() walks past a short middle page (453 rows; ends on the empty 4th request)');
  } else {
    fail(`short-page walk: got ${amexJobs.length} jobs in ${amexRequests} requests, expected 453 in 4`);
  }

  // The reported total is never an end rule (a stale or clamped count must not
  // decide the board's size): a board of exactly two full pages costs one
  // empty request past its end, and is not flagged.
  let pastTotalRequests = 0;
  const pastTotal = await oc.fetch(
    { name: 'Exact', careers_url: careers, max_pages: 10 },
    {
      transport: 'http',
      sleep: async () => {},
      fetchText: async () => {},
      fetchJson: async (url) => {
        const offset = Number(new URL(url).searchParams.get('offset') || 0);
        pastTotalRequests++;
        const rows = offset < 400 ? 200 : 0;
        return { items: [{ TotalJobsCount: 400, requisitionList: Array.from({ length: rows }, (_, i) => ({ Id: String(offset + i), Title: `R${offset + i}` })) }], hasMore: false };
      },
    },
  );
  if (pastTotal.truncated) fail(`a board read to its total was flagged truncated: ${JSON.stringify(pastTotal.truncated)}`);
  else pass('oraclecloud.fetch() leaves a board read to its total unflagged');
  if (pastTotalRequests === 3 && pastTotal.length === 400) {
    pass('oraclecloud.fetch() ends on the empty page past the reported total (3 requests)');
  } else {
    fail(`past-total stop: ${pastTotalRequests} requests, ${pastTotal.length} jobs, expected 3 and 400`);
  }

  // A tenant that reports NO total keeps the short-page stop — that is the
  // only end signal the source gives.
  let noTotalRequests = 0;
  const noTotal = await oc.fetch(
    { name: 'NoTotal', careers_url: careers, max_pages: 10 },
    {
      transport: 'http',
      sleep: async () => {},
      fetchText: async () => {},
      fetchJson: async (url) => {
        const offset = Number(new URL(url).searchParams.get('offset') || 0);
        const rows = noTotalRequests === 0 ? 200 : 12;
        noTotalRequests++;
        return { items: [{ requisitionList: Array.from({ length: rows }, (_, i) => ({ Id: String(offset + i), Title: `N${offset + i}` })) }], hasMore: false };
      },
    },
  );
  if (noTotalRequests === 2 && noTotal.length === 212) {
    pass('oraclecloud.fetch() still stops on a short page when the tenant reports no total');
  } else {
    fail(`no-total stop: ${noTotalRequests} requests, ${noTotal.length} jobs, expected 2 and 212`);
  }

  // An empty page ends the walk even when the total claims more (a tenant whose
  // count is stale must not drive the walk on).
  let emptyRequests = 0;
  const emptyStop = await oc.fetch(
    { name: 'StaleTotal', careers_url: careers, max_pages: 10 },
    {
      transport: 'http',
      sleep: async () => {},
      fetchText: async () => {},
      fetchJson: async (url) => {
        const offset = Number(new URL(url).searchParams.get('offset') || 0);
        const rows = emptyRequests === 0 ? 200 : 0;
        emptyRequests++;
        return { items: [{ TotalJobsCount: 9999, requisitionList: Array.from({ length: rows }, (_, i) => ({ Id: String(offset + i), Title: `S${offset + i}` })) }], hasMore: false };
      },
    },
  );
  if (emptyRequests === 2 && emptyStop.length === 200) {
    pass('oraclecloud.fetch() stops on an empty page even when the reported total is stale');
  } else {
    fail(`empty-page stop: ${emptyRequests} requests, ${emptyStop.length} jobs, expected 2 and 200`);
  }
  // ── pagination ends only on proof of the board's end (providers/_paginate.mjs) ──
  // The walk used to stop at 25 pages by default (JPMorgan Chase: 5000 of
  // 7118 read, silently), then at a 100-page ceiling. No count bounds it now.
  const pagedCtx = (total, counter, { reportTotal = true } = {}) => ({
    transport: 'http',
    sleep: async () => {},
    fetchText: async () => {},
    fetchJson: async (url) => {
      const offset = Number(new URL(url).searchParams.get('offset') || 0);
      counter.n++;
      const rows = Math.max(0, Math.min(200, total - offset));
      const list = Array.from({ length: rows }, (_, i) => ({ Id: String(offset + i), Title: `J${offset + i}` }));
      return { items: [reportTotal ? { TotalJobsCount: total, requisitionList: list } : { requisitionList: list }], hasMore: false };
    },
  });
  const captureWarn = async (fn) => {
    const lines = [];
    const orig = console.error;
    console.error = (...a) => { lines.push(a.join(' ')); };
    try { return { result: await fn(), lines }; } finally { console.error = orig; }
  };

  // JPMorgan Chase-sized board: read whole, ending on the empty page past it.
  const defCount = { n: 0 };
  const def = await captureWarn(() => oc.fetch({ name: 'JPMC', careers_url: careers }, pagedCtx(7118, defCount)));
  if (def.result.length === 7118 && defCount.n === 37 && def.lines.length === 0 && !def.result.truncated && !boardTruncation(def.result)) {
    pass('oraclecloud.fetch() reads a 7118-posting board whole (old default: 25 pages = 5000), 36 pages + the empty end');
  } else {
    fail(`7118 board: ${def.result.length} jobs in ${defCount.n} requests, warnings ${JSON.stringify(def.lines)}`);
  }

  // 50,000 postings: 10x the old default and 2.5x the old 100-page ceiling.
  const bigCount = { n: 0 };
  const big = await captureWarn(() => oc.fetch({ name: 'Huge', careers_url: careers }, pagedCtx(50000, bigCount)));
  if (big.result.length === 50000 && new Set(big.result.map((j) => j.url)).size === 50000 && bigCount.n === 251
      && big.lines.length === 0 && !boardTruncation(big.result)) {
    pass('oraclecloud.fetch() reads a 50,000-posting board whole (old ceiling: 20,000), 250 pages + the empty end');
  } else {
    fail(`50000 board: ${bigCount.n} requests, ${big.result.length} jobs, warnings ${JSON.stringify(big.lines)}, truncated ${JSON.stringify(boardTruncation(big.result))}`);
  }

  // No reported total: the short last page ends it (old default stopped at 25 pages).
  const ntdCount = { n: 0 };
  const ntd = await captureWarn(() => oc.fetch({ name: 'NoTotalBig', careers_url: careers }, pagedCtx(6123, ntdCount, { reportTotal: false })));
  if (ntd.result.length === 6123 && ntdCount.n === 31 && ntd.lines.length === 0 && !boardTruncation(ntd.result)) {
    pass('oraclecloud.fetch() with no reported total reads 6123 whole and ends on the short last page (31 requests)');
  } else {
    fail(`no-total big board: ${ntdCount.n} requests, ${ntd.result.length} jobs, ${JSON.stringify(ntd.lines)}`);
  }

  // An entry max_pages is an explicit sample: honoured, and reported (stderr + tags).
  const expCount = { n: 0 };
  const exp = await captureWarn(() => oc.fetch({ name: 'JPMC', careers_url: careers, max_pages: 25 }, pagedCtx(7118, expCount)));
  const expT = boardTruncation(exp.result);
  if (exp.result.length === 5000 && expCount.n === 25 && exp.lines.length === 1
      && /JPMC partly read \(entry-limit, 5000 of 7118\)/.test(exp.lines[0])
      && expT?.reason === 'entry-limit' && exp.result.oraclecloudTruncated === true) {
    pass('oraclecloud.fetch() honours an entry max_pages as a reported sample (entry-limit, 5000 of 7118)');
  } else {
    fail(`entry max_pages: ${exp.result.length} jobs in ${expCount.n} requests, warnings ${JSON.stringify(exp.lines)}, t=${JSON.stringify(expT)}`);
  }

  const mjCount = { n: 0 };
  const mj = await captureWarn(() => oc.fetch({ name: 'JPMC', careers_url: careers, max_jobs: 450 }, pagedCtx(7118, mjCount)));
  if (mj.result.length === 450 && mjCount.n === 3 && boardTruncation(mj.result)?.reason === 'entry-limit' && mj.lines.length === 1) {
    pass('oraclecloud.fetch() honours an entry max_jobs as a reported sample');
  } else {
    fail(`entry max_jobs: ${mj.result.length} jobs in ${mjCount.n} requests, ${JSON.stringify(mj.lines)}`);
  }

  // A max_pages the board ends before is no limit at all: whole board, silent.
  const optCount = { n: 0 };
  const opt = await captureWarn(() => oc.fetch({ name: 'JPMC', careers_url: careers, max_pages: 40 }, pagedCtx(7118, optCount)));
  if (opt.result.length === 7118 && optCount.n === 37 && opt.lines.length === 0 && !opt.result.oraclecloudTruncated) {
    pass('oraclecloud.fetch() with max_pages beyond the board reads it whole, with no warning');
  } else {
    fail(`roomy max_pages: ${opt.result.length} jobs in ${optCount.n} requests, warnings ${JSON.stringify(opt.lines)}`);
  }

  // A max_pages that lands exactly on the last row has not seen the end yet:
  // it is still a sample, and says so (the old code called it complete).
  const fitCount = { n: 0 };
  const fit = await captureWarn(() => oc.fetch({ name: 'Fit', careers_url: careers, max_pages: 2 }, pagedCtx(400, fitCount)));
  if (fit.result.length === 400 && fitCount.n === 2 && boardTruncation(fit.result)?.reason === 'entry-limit' && fit.lines.length === 1) {
    pass('oraclecloud.fetch() reports max_pages that stops before the proven end as entry-limit');
  } else {
    fail(`exact fit: ${fit.result.length} jobs in ${fitCount.n}, ${JSON.stringify(fit.lines)}`);
  }

  // No reported total and an entry limit: still reported, total unknown.
  const ntCount = { n: 0 };
  const nt = await captureWarn(() => oc.fetch({ name: 'NoTotalCap', careers_url: careers, max_pages: 2 }, pagedCtx(5000, ntCount, { reportTotal: false })));
  const ntT = boardTruncation(nt.result);
  if (nt.result.length === 400 && nt.lines.length === 1 && /NoTotalCap partly read \(entry-limit, 400 read\)/.test(nt.lines[0]) && ntT?.total === undefined) {
    pass('oraclecloud.fetch() reports an entry limit on a tenant with no total, total unknown');
  } else {
    fail(`no-total limit: ${nt.result.length} jobs, ${JSON.stringify(nt.lines)}, t=${JSON.stringify(ntT)}`);
  }

  // A page that keeps failing mid-walk is retried (3 retries: 4 attempts at
  // that offset), then the walk keeps the pages already read, reported partly
  // read — never a silently short board, and never thrown away
  // (PRRT_kwDOR50T8s7FbTD7, PRRT_kwDOR50T8s7FbWKz).
  {
    const base = pagedCtx(7118, { n: 0 });
    const offsets = [];
    const down = await captureWarn(() => oc.fetch({ name: 'Down', careers_url: careers }, {
      ...base,
      fetchJson: async (url) => {
        const offset = new URL(url).searchParams.get('offset');
        offsets.push(offset);
        if (offset === '400') throw Object.assign(new Error('HTTP 503'), { status: 503 });
        return base.fetchJson(url);
      },
    }));
    const t = boardTruncation(down.result);
    const at400 = offsets.filter((o) => o === '400').length;
    if (down.result.length === 400 && t?.reason === 'fetch-error' && at400 === 4 && /Down partly read \(fetch-error/.test(down.lines.join('\n'))) {
      pass('oraclecloud.fetch() retries a failing mid-walk page 4 times, then keeps the pages read, reported partial');
    } else {
      fail(`mid-walk failure: ${down.result.length} jobs, t=${JSON.stringify(t)}, attempts at 400=${at400}`);
    }
  }

  // A later page whose envelope has no requisitionList is a failed page, not
  // the board's end (PRRT_kwDOR50T8s7FbTDv).
  {
    const base = pagedCtx(7118, { n: 0 });
    const bad = await captureWarn(() => oc.fetch({ name: 'Bad', careers_url: careers }, {
      ...base,
      fetchJson: async (url) => (new URL(url).searchParams.get('offset') === '200' ? { items: [{}] } : base.fetchJson(url)),
    }));
    if (bad.result.length === 200 && boardTruncation(bad.result)?.reason === 'malformed-page') pass('oraclecloud.fetch() reports a malformed later envelope as a failed page (partial)');
    else fail(`malformed envelope: ${bad.result.length} jobs, t=${JSON.stringify(boardTruncation(bad.result))}`);
  }

  // A total reported on the first page only: a later short page is still not
  // the end (PRRT_kwDOR50T8s7FbTD1). Pages of 200, 199, 54.
  {
    const sizes = { 0: 200, 200: 199, 400: 54 };
    let calls = 0;
    const once = await captureWarn(() => oc.fetch({ name: 'Once', careers_url: careers }, {
      transport: 'http', sleep: async () => {}, fetchText: async () => {},
      fetchJson: async (url) => {
        calls++;
        const offset = Number(new URL(url).searchParams.get('offset') || 0);
        const n = sizes[offset] ?? 0;
        const list = Array.from({ length: n }, (_, i) => ({ Id: `o${offset + i}`, Title: `J${offset + i}` }));
        return { items: [offset === 0 ? { TotalJobsCount: 454, requisitionList: list } : { requisitionList: list }] };
      },
    }));
    if (once.result.length === 453 && calls === 4 && !boardTruncation(once.result)) pass('oraclecloud.fetch() remembers a total reported earlier in the walk: a short later page is not the end');
    else fail(`total once: ${once.result.length} jobs, ${calls} calls`);
  }

  // A health probe asks for one page via ctx.maxPages: honoured, and not reported as truncation.
  const probeCount = { n: 0 };
  const probeRun = await captureWarn(() => oc.fetch({ name: 'Probe', careers_url: careers }, { ...pagedCtx(7118, probeCount), maxPages: 1 }));
  if (probeCount.n === 1 && probeRun.result.length === 200 && probeRun.lines.length === 0 && !boardTruncation(probeRun.result)) {
    pass('oraclecloud.fetch() honours ctx.maxPages (health probe) and stays silent about that stop');
  } else {
    fail(`probe cap: ${probeCount.n} requests, ${probeRun.result.length} jobs, warnings ${JSON.stringify(probeRun.lines)}`);
  }

  // Entry limit equal to the probe bound: still a probe stop, still silent.
  const eqCount = { n: 0 };
  const eq = await captureWarn(() => oc.fetch({ name: 'Eq', careers_url: careers, max_pages: 1 }, { ...pagedCtx(7118, eqCount), maxPages: 1 }));
  if (eqCount.n === 1 && eq.lines.length === 0 && !eq.result.oraclecloudTruncated) {
    pass('oraclecloud.fetch() is silent when max_pages equals the probe bound');
  } else {
    fail(`equal bounds warned: ${JSON.stringify(eq.lines)}`);
  }

  // ── oracle_host: an exact, opt-in branded host (Dell) ──────────────
  {
    const dell = {
      name: 'Dell',
      api: 'https://enterpriseplatform.dell.com/hcmUI/CandidateExperience/en/sites/CX_1001/jobs',
      oracle_host: 'EnterprisePlatform.dell.com',
    };
    const site = resolveSite(dell);
    site?.host === 'enterpriseplatform.dell.com' && site?.siteNumber === 'CX_1001'
      ? pass('oraclecloud resolves a branded host named by oracle_host')
      : fail(`oracle_host resolve: ${JSON.stringify(site)}`);

    oc.detect(dell)?.url?.startsWith('https://enterpriseplatform.dell.com/hcmRestApi/')
      && oc.detect({ name: 'Dell', api: dell.api }) === null
      ? pass('oraclecloud.detect() claims a branded host only when oracle_host names it')
      : fail(`oracle_host detect: ${JSON.stringify(oc.detect(dell))}`);

    resolveSite({ name: 'Dell', api: dell.api }) === null
      ? pass('oraclecloud still refuses a branded host without oracle_host')
      : fail('branded host accepted without oracle_host');

    resolveSite({ ...dell, oracle_host: 'other.dell.com' }) === null
      ? pass('oraclecloud trusts only the exact oracle_host, not a sibling host')
      : fail('oracle_host matched a different host');

    resolveSite({ ...dell, oracle_host: '*.dell.com' }) === null
      && resolveSite({ ...dell, oracle_host: 'https://enterpriseplatform.dell.com' }) === null
      ? pass('oraclecloud rejects an oracle_host that is not one bare hostname')
      : fail('malformed oracle_host accepted');

    const calls = [];
    const jobs = await oc.fetch(dell, {
      fetchJson: async (url) => {
        calls.push(url);
        return { items: [{ TotalJobsCount: 1, requisitionList: [{ Id: '1', Title: 'Corporate Strategy Manager', PrimaryLocation: 'Round Rock, TX' }] }] };
      },
    });
    jobs.length === 1 && calls.every((u) => hostOf(u) === 'enterpriseplatform.dell.com')
      ? pass('oraclecloud fetches only from the pinned branded host')
      : fail(`branded fetch: ${jobs.length} jobs, hosts=${calls.map(hostOf).join(',')}`);
  }

} catch (e) {
  fail(`oraclecloud provider tests crashed: ${e.message}`);
}
