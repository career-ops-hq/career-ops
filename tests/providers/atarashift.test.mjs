// tests/providers/atarashift.test.mjs — unit tests for providers/atarashift.mjs (no network).
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — atarashift');

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/atarashift.mjs')).href);
  const atarashift = mod.default;
  const { parseAtarashiftCards, parseAtarashiftJsonLd } = mod;

  if (atarashift.id === 'atarashift') pass('atarashift.id is "atarashift"');
  else fail(`atarashift.id is ${JSON.stringify(atarashift.id)}`);

  // detect() contract
  const d1 = atarashift.detect({ provider: 'atarashift' });
  if (d1?.url === 'https://atarashift.com/jobs') pass('detect() resolves explicit provider: "atarashift"');
  else fail(`detect explicit failed: ${JSON.stringify(d1)}`);

  const d2 = atarashift.detect({ api: 'https://atarashift.com/jobs?lang=en' });
  if (d2?.url === 'https://atarashift.com/jobs?lang=en') pass('detect() claims api-only atarashift.com URL');
  else fail(`detect api-only failed: ${JSON.stringify(d2)}`);

  const d3 = atarashift.detect({ careers_url: 'https://example.com/jobs' });
  if (d3 === null) pass('detect() rejects non-atarashift URLs');
  else fail(`detect should return null for other hosts, got: ${JSON.stringify(d3)}`);

  // parseAtarashiftCards() — company named "Remote Labs" with "Onsite" badge must resolve to "onsite"
  const sampleHtml = `
    <a href="/jobs/11111111-2222-3333-4444-555555555555">
      <h3>Senior Frontend Engineer &amp; Architect</h3>
      <span>Remote Labs KK</span>
      <span>15/12/2026</span>
      <span>Tokyo, Japan</span>
      <span>¥8.0M - ¥12.0M</span>
      <span>On-site</span>
      <span>EN: Fluent</span>
      <span>JP: Conversational</span>
      <span>Visa: Sponsored</span>
    </a>
    <a href="/jobs/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee">
      <h3>Staff Platform Engineer</h3>
      <span>Beta Corp</span>
      <span>10/12/2026</span>
      <span>Tokyo</span>
    </a>
  `;
  const cards = parseAtarashiftCards(sampleHtml);
  if (cards.length === 2) pass('parseAtarashiftCards() extracts 2 cards');
  else fail(`parseAtarashiftCards() returned ${cards.length} cards`);

  if (
    cards[0]?.title === 'Senior Frontend Engineer & Architect' &&
    cards[0]?.company === 'Remote Labs KK' &&
    cards[0]?.location === 'Tokyo, Japan' &&
    cards[0]?.workplaceType === 'onsite' &&
    cards[0]?.visaText === 'EN: Fluent | JP: Conversational | Visa: Sponsored' &&
    cards[0]?.postedAt === Date.UTC(2026, 11, 15) &&
    cards[1]?.workplaceType === ''
  ) {
    pass('parseAtarashiftCards() reads workplaceType only from dedicated badge segments');
  } else {
    fail(`parseAtarashiftCards() mismatch: ${JSON.stringify(cards)}`);
  }

  // parseAtarashiftJsonLd()
  const detailHtml = `
    <html><head>
    <script type="application/ld+json">
      {"@type":"JobPosting","title":"Senior Frontend Engineer","datePosted":"2026-12-16T00:00:00Z","description":"<p>${'A'.repeat(4500)}</p>","hiringOrganization":{"name":"Remote Labs KK"},"jobLocation":{"address":{"addressRegion":"Tokyo","addressCountry":"JP"}}}
    </script>
    </head></html>
  `;
  const ld = parseAtarashiftJsonLd(detailHtml);
  if (ld && ld.title === 'Senior Frontend Engineer') pass('parseAtarashiftJsonLd() extracts JobPosting JSON-LD');
  else fail(`parseAtarashiftJsonLd() failed: ${JSON.stringify(ld)}`);

  // Default entry (no fetchDetails) skips detail calls; api-only URL is respected
  const listOnlyCalls = [];
  const listOnlyJobs = await atarashift.fetch(
    { api: 'https://atarashift.com/jobs?lang=en' },
    {
      sleep: async () => {},
      fetchText: async (url, opts) => {
        listOnlyCalls.push({ url, opts });
        if (url.includes('page=1')) return sampleHtml;
        return '';
      },
    },
  );
  if (
    listOnlyCalls.length === 2 &&
    listOnlyCalls[0].url.includes('lang=en') &&
    listOnlyCalls.every((c) => c.opts?.redirect === 'error') &&
    listOnlyJobs.length === 2 &&
    !listOnlyJobs[0].description
  ) {
    pass('fetch() uses entry.api, skips detail requests without opt-in, and passes redirect:"error"');
  } else {
    fail(`list-only fetch mismatch: calls=${JSON.stringify(listOnlyCalls)}, jobs=${JSON.stringify(listOnlyJobs)}`);
  }

  // Opted-in detail enrichment outside probe preserves >4000 char description
  const enrichedCalls = [];
  const enrichedJobs = await atarashift.fetch(
    { careers_url: 'https://atarashift.com/jobs', atarashift: { fetchDetails: true } },
    {
      sleep: async () => {},
      fetchText: async (url, opts) => {
        enrichedCalls.push({ url, opts });
        if (url.includes('page=1')) return sampleHtml;
        if (url.includes('page=2')) return '';
        if (url.includes('11111111-2222-3333-4444-555555555555')) return detailHtml;
        return '';
      },
    },
  );
  if (
    enrichedCalls.every((c) => c.opts?.redirect === 'error') &&
    enrichedJobs[0]?.description?.length === 4500 &&
    enrichedJobs[0]?.location === 'Tokyo, JP'
  ) {
    pass('fetch() enriches opted-in entries outside probe without truncating long descriptions');
  } else {
    fail(`enriched fetch mismatch: len=${enrichedJobs[0]?.description?.length}, loc=${enrichedJobs[0]?.location}`);
  }

  // Page cap marks results as truncated
  const cappedJobs = await atarashift.fetch(
    { careers_url: 'https://atarashift.com/jobs', max_pages: 1 },
    {
      sleep: async () => {},
      fetchText: async () => sampleHtml,
    },
  );
  if (cappedJobs.truncated?.reason === 'page-cap') {
    pass('fetch() marks returned jobs truncated when page cap stops pagination');
  } else {
    fail(`fetch() did not mark page-cap truncation: ${JSON.stringify({ truncated: cappedJobs.truncated })}`);
  }

  // Markup change on page 1 throws instead of returning []
  let markupThrew = false;
  try {
    await atarashift.fetch(
      { careers_url: 'https://atarashift.com/jobs' },
      {
        sleep: async () => {},
        fetchText: async () => '<a href="/jobs/11111111-2222-3333-4444-555555555555"><h2>Changed</h2></a>',
      },
    );
  } catch (err) {
    markupThrew = /markup may have changed/i.test(err.message);
  }
  if (markupThrew) pass('fetch() throws on page 1 when posting links exist but 0 cards parse');
  else fail('fetch() did not throw on broken page-1 markup');

  // Rejects untrusted hostnames BEFORE making any request
  const evilCalls = [];
  let rejectedMsg = '';
  try {
    await atarashift.fetch(
      { careers_url: 'https://evil.example.com/jobs' },
      {
        fetchText: async (url) => {
          evilCalls.push(url);
          return '';
        },
      },
    );
  } catch (err) {
    rejectedMsg = err.message;
  }
  if (evilCalls.length === 0 && /untrusted hostname/i.test(rejectedMsg)) {
    pass('fetch() rejects untrusted hostnames with zero network calls');
  } else {
    fail(`untrusted hostname test failed: calls=${evilCalls.length}, msg=${rejectedMsg}`);
  }

  const portCalls = [];
  let portRejected = false;
  try {
    await atarashift.fetch(
      { careers_url: 'https://atarashift.com:8080/jobs' },
      { fetchText: async (url) => { portCalls.push(url); return ''; } },
    );
  } catch (err) {
    portRejected = /non-default port/i.test(err.message);
  }
  if (portRejected && portCalls.length === 0) {
    pass('fetch() rejects non-default port on trusted host with zero network calls');
  } else {
    fail(`non-default port test failed: rejected=${portRejected}, calls=${portCalls.length}`);
  }

  // detect() matches https (including explicit :443) and rejects plain http or non-default port
  const detHttps = atarashift.detect({ careers_url: 'https://atarashift.com/jobs' });
  const det443 = atarashift.detect({ careers_url: 'https://atarashift.com:443/jobs' });
  const detHttp = atarashift.detect({ careers_url: 'http://atarashift.com/jobs' });
  const det8080 = atarashift.detect({ careers_url: 'https://atarashift.com:8080/jobs' });
  if (detHttps && det443 && detHttp === null && det8080 === null) {
    pass('detect() accepts https (and :443) and rejects http and non-default ports');
  } else {
    fail(`detect() mismatch: https=${!!detHttps}, 443=${!!det443}, http=${!!detHttp}, 8080=${!!det8080}`);
  }

  // External listing uses https source_url while http source_url and Direct Track keep AtaraShift URL
  const extUuid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const httpUuid = 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff';
  const intUuid = '11111111-2222-3333-4444-555555555555';
  const extSourceUrl = 'https://careers.example-employer.com/jobs/42';
  const httpSourceUrl = 'http://careers.example-employer.com/jobs/99';
  const mixedHtml = `
    <a href="/jobs/${extUuid}"><h3>External Role</h3><span>Employer Corp</span><span>01/12/2026</span><span>Tokyo</span></a>
    <a href="/jobs/${httpUuid}"><h3>Http External Role</h3><span>Http Corp</span><span>01/12/2026</span><span>Tokyo</span></a>
    <a href="/jobs/${intUuid}"><h3>Internal Role</h3><span>Direct Corp</span><span>02/12/2026</span><span>Osaka</span></a>
    <script>self.__next_f.push([1,"{\\"id\\":\\"${extUuid}\\",\\"is_internal\\":false,\\"source_url\\":\\"${extSourceUrl}\\",\\"created_at\\":\\"2026-12-01\\"},{\\"id\\":\\"${httpUuid}\\",\\"is_internal\\":false,\\"source_url\\":\\"${httpSourceUrl}\\",\\"created_at\\":\\"2026-12-01\\"},{\\"id\\":\\"${intUuid}\\",\\"is_internal\\":true,\\"source_url\\":null,\\"created_at\\":\\"2026-12-02\\"}"])</script>
  `;
  const mixedJobs = await atarashift.fetch(
    { careers_url: 'https://atarashift.com/jobs' },
    {
      sleep: async () => {},
      fetchText: async (url) => (url.includes('page=1') ? mixedHtml : ''),
    },
  );
  const extJob = mixedJobs.find((j) => j.title === 'External Role');
  const httpJob = mixedJobs.find((j) => j.title === 'Http External Role');
  const intJob = mixedJobs.find((j) => j.title === 'Internal Role');
  if (
    extJob?.url === extSourceUrl &&
    httpJob?.url === `https://atarashift.com/jobs/${httpUuid}` &&
    intJob?.url === `https://atarashift.com/jobs/${intUuid}`
  ) {
    pass('fetch() uses https source_url for external listings and falls back to AtaraShift URL for http or Direct Track');
  } else {
    fail(`external/internal URL mismatch: ext=${extJob?.url}, http=${httpJob?.url}, int=${intJob?.url}`);
  }

  // Root URL normalizes to /jobs, epoch 0 postedAt is preserved, and sleep runs after failed detail fetch
  const rootCalls = [];
  const sleepCalls = [];
  const rootHtml = `
    <a href="/jobs/11111111-2222-3333-4444-555555555555">
      <h3>Epoch Zero Role</h3>
      <span>Acme KK</span>
      <span>01/01/1970</span>
      <span>Tokyo</span>
    </a>
  `;
  const rootJobs = await atarashift.fetch(
    { api: 'https://atarashift.com', atarashift: { fetchDetails: true } },
    {
      sleep: async (ms) => { sleepCalls.push(ms); },
      fetchText: async (url) => {
        rootCalls.push(url);
        if (url.includes('/jobs?page=1')) return rootHtml;
        if (url.includes('/jobs?page=2')) return '';
        if (url.includes('11111111-2222-3333-4444-555555555555')) throw new Error('detail failed');
        return '';
      },
    },
  );
  if (
    rootCalls[0] === 'https://atarashift.com/jobs?page=1' &&
    rootJobs[0]?.postedAt === 0 &&
    sleepCalls.includes(100)
  ) {
    pass('fetch() normalizes root URL to /jobs, preserves epoch 0 postedAt, and paces after failed detail fetch');
  } else {
    fail(`root/epoch0/sleep mismatch: calls=${JSON.stringify(rootCalls)}, postedAt=${rootJobs[0]?.postedAt}, sleeps=${JSON.stringify(sleepCalls)}`);
  }
} catch (err) {
  fail(`atarashift test threw: ${err.stack || err.message}`);
}
