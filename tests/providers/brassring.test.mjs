// tests/providers/brassring.test.mjs — BrassRing / Infinite Talent Talent Gateway.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — brassring (Infinite Talent Talent Gateway / TGnewUI)');
try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/brassring.mjs')).href);
  const brassring = mod.default;
  const {
    resolveConfig,
    readHiddenInput,
    sliceFirstJsonObject,
    parsePreLoadJson,
    resolveLocationFields,
    parseBrassRingDate,
    rowFields,
    mapJob,
    rowsOf,
    createCookieJar,
    updateCookieJar,
    cookieHeader,
  } = mod;

  if (brassring.id === 'brassring') pass('brassring.id is "brassring"');
  else fail(`brassring.id is ${JSON.stringify(brassring.id)}`);

  // ── detect / resolveConfig ────────────────────────────────────────────
  // The signal is the /TGnewUI/ PATH, not the host: every tenant is branded.
  const tenantUrl =
    'https://jobs.exampleco.com/TGnewUI/Search/home/HomeWithPreLoad?partnerid=25008&siteid=5012&PageType=searchResults';
  const cfg = resolveConfig({ careers_url: tenantUrl });
  if (
    cfg &&
    cfg.origin === 'https://jobs.exampleco.com' &&
    cfg.ajaxUrl === 'https://jobs.exampleco.com/TgNewUI/Search/Ajax/ProcessSortAndShowMoreJobs' &&
    cfg.docsPerPage === 200 &&
    cfg.sortType === 'LastUpdated'
  ) {
    pass('brassring.resolveConfig() derives origin, AJAX url and defaults from a TGnewUI url');
  } else {
    fail(`brassring.resolveConfig() wrong: ${JSON.stringify(cfg)}`);
  }

  // The app spells the segment TGnewUI in page urls and TgNewUI in its own
  // routes, so detection must be case-insensitive.
  if (
    brassring.detect({ careers_url: 'https://careers.example.com/tgnewui/Search/home/X' }) &&
    brassring.detect({ careers_url: 'https://careers.example.com/TGNEWUI/Search/home/X' })
  ) {
    pass('brassring.detect() matches the TGnewUI path segment in any casing');
  } else {
    fail('brassring.detect() should be case-insensitive on the path segment');
  }

  if (
    brassring.detect({ careers_url: 'https://jobs.exampleco.com/other/Search' }) === null &&
    brassring.detect({ careers_url: 'https://example.com/' }) === null &&
    brassring.detect({ careers_url: 'ftp://jobs.exampleco.com/TGnewUI/Search' }) === null &&
    brassring.detect({ careers_url: 'not a url' }) === null
  ) {
    pass('brassring.detect() rejects non-TGnewUI paths, bad protocols and junk');
  } else {
    fail('brassring.detect() should reject non-TGnewUI urls');
  }

  // A host that merely mentions tgnewui in the QUERY, not the path, is not a
  // Talent Gateway — the entry must not be claimed away from another provider.
  if (brassring.detect({ careers_url: 'https://example.com/jobs?ref=/TGnewUI/' }) === null) {
    pass('brassring.detect() ignores a TGnewUI string outside the path');
  } else {
    fail('brassring.detect() must only match the path');
  }

  const capped = resolveConfig({ careers_url: tenantUrl, brassring: { docsPerPage: 99999 } });
  const floored = resolveConfig({ careers_url: tenantUrl, brassring: { docsPerPage: -5 } });
  if (capped.docsPerPage === 500 && floored.docsPerPage === 200) {
    pass('brassring.resolveConfig() clamps docsPerPage and ignores nonsense values');
  } else {
    fail(`docsPerPage clamping wrong: ${capped.docsPerPage}/${floored.docsPerPage}`);
  }

  // ── readHiddenInput ──────────────────────────────────────────────────
  // Regression guard: the Talent Gateway identifies its state fields by `id`
  // but emits ASP.NET's anti-forgery field by `name` ONLY. Matching on `id`
  // alone loses the CSRF token, and fetch() then silently returns just the
  // inline first page (50 of 602 postings on ExampleCo) instead of the whole board.
  const html = [
    '<input id="partnerId" type="hidden" value="25008" />',
    '<input type="hidden" value="5012" id="siteId" />',
    '<input name="__RequestVerificationToken" type="hidden" value="tok-123" />',
    '<input id="CookieValue" type="hidden" value="sess&amp;val" />',
  ].join('\n');
  if (readHiddenInput(html, 'partnerId') === '25008') pass('readHiddenInput() reads a value after id');
  else fail(`readHiddenInput(partnerId) = ${readHiddenInput(html, 'partnerId')}`);
  if (readHiddenInput(html, 'siteId') === '5012') pass('readHiddenInput() reads a value BEFORE id');
  else fail(`readHiddenInput(siteId) = ${readHiddenInput(html, 'siteId')}`);
  if (readHiddenInput(html, '__RequestVerificationToken') === 'tok-123') {
    pass('readHiddenInput() matches on name= when there is no id= (CSRF token)');
  } else {
    fail('readHiddenInput() must match name= — the CSRF field carries no id');
  }
  if (readHiddenInput(html, 'CookieValue') === 'sess&val') pass('readHiddenInput() decodes entities');
  else fail(`readHiddenInput(CookieValue) = ${readHiddenInput(html, 'CookieValue')}`);
  if (readHiddenInput(html, 'nope') === null) pass('readHiddenInput() returns null for an absent field');
  else fail('readHiddenInput() should return null when absent');

  // ── sliceFirstJsonObject ─────────────────────────────────────────────
  // preLoadJSON's attribute does not end where its JSON object ends, so the
  // parser balances braces instead of slicing to the closing quote.
  if (sliceFirstJsonObject('xx{"a":1}yy') === '{"a":1}') pass('sliceFirstJsonObject() slices a flat object');
  else fail('sliceFirstJsonObject() flat object wrong');
  if (sliceFirstJsonObject('{"a":{"b":[{"c":2}]}}trailing') === '{"a":{"b":[{"c":2}]}}') {
    pass('sliceFirstJsonObject() balances nesting and ignores trailing content');
  } else {
    fail('sliceFirstJsonObject() nesting wrong');
  }
  // A brace inside a string, and an escaped quote, must not confuse the scan.
  if (sliceFirstJsonObject('{"a":"}{","b":"x\\"}y"}z') === '{"a":"}{","b":"x\\"}y"}') {
    pass('sliceFirstJsonObject() ignores braces in strings and escaped quotes');
  } else {
    fail(`sliceFirstJsonObject() string handling wrong: ${sliceFirstJsonObject('{"a":"}{","b":"x\\"}y"}z')}`);
  }
  if (sliceFirstJsonObject('{"a":1') === null && sliceFirstJsonObject('no braces') === null) {
    pass('sliceFirstJsonObject() returns null on a truncated or absent object');
  } else {
    fail('sliceFirstJsonObject() should return null when the object never closes');
  }

  // ── parsePreLoadJson ─────────────────────────────────────────────────
  const esc = (obj) => JSON.stringify(obj).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  const mkPage = (obj, extra = '') =>
    `<html><body>${extra}<input id="preLoadJSON" type="hidden" value="${esc(obj)}" /></body></html>`;

  const parsed = parsePreLoadJson(mkPage({ TotalCount: 7, searchResultsResponse: { JobsCount: 7 } }));
  if (parsed.TotalCount === 7) pass('parsePreLoadJson() decodes and parses the bootstrap payload');
  else fail(`parsePreLoadJson() wrong: ${JSON.stringify(parsed)}`);

  // THE correctness requirement: a page with no preLoadJSON is a blocked or
  // broken page, never an empty board. Reporting zero would delete a whole
  // employer from the scan silently.
  let threw = false;
  try {
    parsePreLoadJson('<html><body>Access denied</body></html>', 'ExampleCo');
  } catch (e) {
    threw = /preLoadJSON/.test(e.message) && /not an empty board/.test(e.message);
  }
  if (threw) pass('parsePreLoadJson() THROWS on a page with no preLoadJSON (never "0 postings")');
  else fail('parsePreLoadJson() must throw when the bootstrap payload is missing');

  // ── resolveLocationFields ────────────────────────────────────────────
  // Which FORMTEXT* field holds the location is tenant configuration, named in
  // SmartSearchJSONValue — hardcoding formtext23 would only ever fit ExampleCo.
  const locFields = resolveLocationFields({
    SmartSearchJSONValue: JSON.stringify({ LocationCustomSolrFields: 'FORMTEXT2,FORMTEXT23,Location' }),
  });
  if (
    locFields[0] === 'formtext2' &&
    locFields[1] === 'formtext23' &&
    locFields[locFields.length - 1] === 'location'
  ) {
    pass('resolveLocationFields() reads the tenant field list, generic "location" last');
  } else {
    fail(`resolveLocationFields() wrong: ${JSON.stringify(locFields)}`);
  }
  if (
    JSON.stringify(resolveLocationFields({})) === '["location"]' &&
    JSON.stringify(resolveLocationFields({ SmartSearchJSONValue: 'not json' })) === '["location"]'
  ) {
    pass('resolveLocationFields() falls back to ["location"] on missing/invalid config');
  } else {
    fail('resolveLocationFields() fallback wrong');
  }

  // ── parseBrassRingDate ───────────────────────────────────────────────
  if (
    parseBrassRingDate('18-Nov-2026') === Date.UTC(2026, 10, 18) &&
    parseBrassRingDate('1-Jan-2025') === Date.UTC(2025, 0, 1)
  ) {
    pass('parseBrassRingDate() reads D-Mon-YYYY as UTC');
  } else {
    fail(`parseBrassRingDate() wrong: ${parseBrassRingDate('18-Nov-2026')}`);
  }
  // A wrong date is worse than none: max_posting_age_days acts on it.
  if (
    parseBrassRingDate('2026-11-18') === undefined &&
    parseBrassRingDate('18-Nou-2026') === undefined &&
    parseBrassRingDate('99-Nov-2026') === undefined &&
    parseBrassRingDate(null) === undefined
  ) {
    pass('parseBrassRingDate() returns undefined for unrecognized or localized shapes');
  } else {
    fail('parseBrassRingDate() should reject anything it cannot read confidently');
  }

  // ── rowFields / rowsOf / mapJob ──────────────────────────────────────
  const mkRow = (over = {}) => ({
    Link: 'https://jobs.exampleco.com/TGnewUI/Search/home/HomeWithPreLoad?partnerid=25008&siteid=5049&PageType=JobDetails&jobid=352302',
    Questions: [
      { QId: 1, QuestionName: 'reqid', Value: '352302' },
      { QId: 1, QuestionName: 'jobtitle', Value: 'Client Manager &amp; Advisor' },
      { QId: 1, QuestionName: 'formtext23', Value: 'Suisse - Suisse romande' },
      { QId: 1, QuestionName: 'lastupdated', Value: '18-Nov-2026' },
      { QId: 1, QuestionName: 'jobdescription', Value: 'A truncated snippet of the posting…' },
    ],
    ...over,
  });

  const f = rowFields(mkRow());
  if (f.jobtitle === 'Client Manager &amp; Advisor' && f.reqid === '352302') {
    pass('rowFields() flattens the Questions array into a lower-cased field map');
  } else {
    fail(`rowFields() wrong: ${JSON.stringify(f)}`);
  }

  const job = mapJob(mkRow(), 'ExampleCo', ['formtext23', 'location']);
  if (
    job &&
    job.title === 'Client Manager & Advisor' &&
    job.company === 'ExampleCo' &&
    job.location === 'Suisse - Suisse romande' &&
    job.externalId === '352302' &&
    job.postedAt === Date.UTC(2026, 10, 18) &&
    /siteid=5049/.test(job.url)
  ) {
    pass('mapJob() maps title/location/externalId/postedAt and keeps the row\'s own siteid');
  } else {
    fail(`mapJob() wrong: ${JSON.stringify(job)}`);
  }

  // `jobdescription` is a server-side snippet (measured 429–2801 chars against
  // full JDs that run longer). scan.mjs's content_filter reads any description
  // as the complete JD, so passing a snippet through would silently drop every
  // posting whose required keyword fell past the cut.
  if (job.description === undefined) {
    pass('mapJob() does NOT set description from the jobdescription snippet');
  } else {
    fail('mapJob() must not report the truncated snippet as a description');
  }

  // requisitionId is the EMPLOYER's req (ExampleCo: 308232BR, in BrassRing's AutoReq,
  // which search rows do not carry). reqid is the POSTING id — it is what
  // jobid= in the row's Link holds — so it must never land in requisitionId.
  if (job.requisitionId === undefined) {
    pass('mapJob() leaves requisitionId unset rather than filling it with the posting id');
  } else {
    fail(`mapJob() must not set requisitionId from reqid (got ${job.requisitionId})`);
  }

  if (
    mapJob(mkRow({ Questions: [] }), 'ExampleCo', ['location']) === null &&
    mapJob(mkRow({ Link: '' }), 'ExampleCo', ['location']) === null &&
    mapJob(mkRow({ Link: 'javascript:alert(1)' }), 'ExampleCo', ['location']) === null
  ) {
    pass('mapJob() rejects rows with no title, no link, or a non-http link');
  } else {
    fail('mapJob() should reject unusable rows');
  }

  // Tenant field order decides which field wins when several are populated.
  const multi = mapJob(
    mkRow({
      Questions: [
        { QuestionName: 'jobtitle', Value: 'Engineer' },
        { QuestionName: 'formtext2', Value: 'EMEA' },
        { QuestionName: 'formtext23', Value: 'Switzerland - Zürich' },
      ],
    }),
    'ExampleCo',
    ['formtext2', 'formtext23', 'location'],
  );
  if (multi.location === 'EMEA') pass('mapJob() honours the tenant location field order');
  else fail(`mapJob() location order wrong: ${multi.location}`);

  if (rowsOf({ Jobs: { Job: [1, 2] } }).length === 2 && rowsOf({}).length === 0 && rowsOf(null).length === 0) {
    pass('rowsOf() reads Jobs.Job and tolerates a missing container');
  } else {
    fail('rowsOf() wrong');
  }

  // ── cookie jar ───────────────────────────────────────────────────────
  const jar = createCookieJar();
  updateCookieJar(jar, ['a=1; Path=/; HttpOnly', 'b=2; Secure', 'malformed', '=novalue']);
  if (cookieHeader(jar) === 'a=1; b=2') pass('cookie jar keeps valid pairs and drops malformed ones');
  else fail(`cookieHeader() = ${cookieHeader(jar)}`);

  // ── fetch ────────────────────────────────────────────────────────────
  const mkRes = (body, cookies = []) => ({
    headers: { getSetCookie: () => cookies },
    text: async () => body,
  });
  const pageRow = (id) => ({
    Link: `https://jobs.exampleco.com/TGnewUI/x?jobid=${id}`,
    Questions: [
      { QuestionName: 'jobtitle', Value: `Job ${id}` },
      { QuestionName: 'formtext23', Value: 'Switzerland - Zürich' },
      { QuestionName: 'reqid', Value: String(id) },
    ],
  });
  const bootstrap = {
    TotalCount: 450,
    SmartSearchJSONValue: JSON.stringify({
      LocationCustomSolrFields: 'FORMTEXT23,Location',
      KeywordCustomSolrFields: 'JobTitle',
    }),
    searchResultsResponse: { Jobs: { Job: [pageRow(1)] } },
  };
  const tokens = [
    '<input id="partnerId" type="hidden" value="25008" />',
    '<input id="siteId" type="hidden" value="5012" />',
    '<input id="linkId" type="hidden" value="15231" />',
    '<input id="CookieValue" type="hidden" value="sess" />',
    '<input name="__RequestVerificationToken" type="hidden" value="tok" />',
  ].join('');

  const posts = [];
  const ctx = {
    sleep: async () => {},
    fetchResponse: async (url, opts) => {
      if (opts?.method === 'POST') {
        const body = JSON.parse(opts.body);
        posts.push({ url, body, headers: opts.headers });
        const start = (body.pageNumber - 1) * body.DocsPerPage + 1;
        if (start > 450) return mkRes(JSON.stringify({ JobsCount: 450, Jobs: { Job: [] } }));
        const rows = [];
        for (let i = start; i < Math.min(start + body.DocsPerPage, 451); i++) rows.push(pageRow(i));
        return mkRes(JSON.stringify({ JobsCount: 450, Jobs: { Job: rows } }));
      }
      return mkRes(mkPage(bootstrap, tokens), ['sid=abc; Path=/']);
    },
  };
  const jobs = await brassring.fetch({ name: 'ExampleCo', careers_url: tenantUrl }, ctx);
  if (jobs.length === 450 && posts.length === 3) {
    pass('brassring.fetch() pages the AJAX endpoint and dedups the inline first page (450 in 3 POSTs)');
  } else {
    fail(`brassring.fetch() returned ${jobs.length} jobs after ${posts.length} POSTs`);
  }
  if (posts[0].headers.RFT === 'tok' && /sid=abc/.test(posts[0].headers.cookie || '')) {
    pass('brassring.fetch() sends the CSRF token and carries the session cookie');
  } else {
    fail(`brassring.fetch() auth headers wrong: ${JSON.stringify(posts[0].headers)}`);
  }
  if (posts[0].body.DocsPerPage === 200 && posts[1].body.pageNumber === 2) {
    pass('brassring.fetch() advances pageNumber with a stable DocsPerPage');
  } else {
    fail(`brassring.fetch() paging payload wrong: ${JSON.stringify(posts.map((p) => p.body.pageNumber))}`);
  }

  // No CSRF token: the inline first page is still real data, so return it
  // rather than failing the whole employer.
  const noTokJobs = await brassring.fetch(
    { name: 'ExampleCo', careers_url: tenantUrl },
    { sleep: async () => {}, fetchResponse: async () => mkRes(mkPage(bootstrap), []) },
  );
  if (noTokJobs.length === 1) pass('brassring.fetch() falls back to the inline page when the CSRF token is absent');
  else fail(`brassring.fetch() without a token returned ${noTokJobs.length}`);

  // A tenant whose paging ignores pageNumber would otherwise loop to the cap.
  let repeats = 0;
  const stuckJobs = await brassring.fetch(
    { name: 'ExampleCo', careers_url: tenantUrl },
    {
      sleep: async () => {},
      fetchResponse: async (url, opts) => {
        if (opts?.method === 'POST') {
          repeats++;
          return mkRes(JSON.stringify({ JobsCount: 450, Jobs: { Job: [pageRow(1)] } }));
        }
        return mkRes(mkPage(bootstrap, tokens), []);
      },
    },
  );
  if (stuckJobs.length === 1 && repeats === 1) {
    pass('brassring.fetch() stops when a page yields no new postings (repeated-page guard)');
  } else {
    fail(`repeated-page guard wrong: ${stuckJobs.length} jobs after ${repeats} POSTs`);
  }

  // A genuine zero stays a zero.
  const emptyJobs = await brassring.fetch(
    { name: 'ExampleCo', careers_url: tenantUrl },
    {
      sleep: async () => {},
      fetchResponse: async () =>
        mkRes(mkPage({ TotalCount: 0, searchResultsResponse: { Jobs: { Job: [] } } }, tokens), []),
    },
  );
  if (emptyJobs.length === 0) pass('brassring.fetch() returns [] for a well-formed empty board');
  else fail(`empty board returned ${emptyJobs.length}`);

  // A blocked page must surface as an error, not as an empty board.
  let fetchThrew = false;
  try {
    await brassring.fetch(
      { name: 'ExampleCo', careers_url: tenantUrl },
      { sleep: async () => {}, fetchResponse: async () => mkRes('<html>Access Denied</html>', []) },
    );
  } catch {
    fetchThrew = true;
  }
  if (fetchThrew) pass('brassring.fetch() propagates a blocked/challenge page as an error');
  else fail('brassring.fetch() must not report a blocked page as an empty board');
} catch (e) {
  fail(`brassring provider tests crashed: ${e.message}`);
}
