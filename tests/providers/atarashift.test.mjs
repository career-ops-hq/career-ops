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

  const d2 = atarashift.detect({ careers_url: 'https://atarashift.com/jobs?lang=en' });
  if (d2?.url === 'https://atarashift.com/jobs?lang=en') pass('detect() claims atarashift.com URL');
  else fail(`detect URL failed: ${JSON.stringify(d2)}`);

  const d3 = atarashift.detect({ careers_url: 'https://example.com/jobs' });
  if (d3 === null) pass('detect() rejects non-atarashift URLs');
  else fail(`detect should return null for other hosts, got: ${JSON.stringify(d3)}`);

  // parseAtarashiftCards()
  const sampleHtml = `
    <a href="/jobs/11111111-2222-3333-4444-555555555555">
      <h3>Senior Frontend Engineer &amp; Architect</h3>
      <span>Acme Japan KK</span>
      <span>15/12/2026</span>
      <span>Tokyo, Japan</span>
      <span>¥8.0M - ¥12.0M</span>
      <span>Hybrid</span>
      <span>EN: Fluent</span>
      <span>JP: Conversational</span>
      <span>Visa: Sponsored</span>
    </a>
    <a href="/jobs/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee">
      <h3>Staff Platform Engineer</h3>
      <span>Beta Corp</span>
      <span>10/12/2026</span>
      <span>Remote</span>
    </a>
  `;
  const cards = parseAtarashiftCards(sampleHtml);
  if (cards.length === 2) pass('parseAtarashiftCards() extracts 2 cards');
  else fail(`parseAtarashiftCards() returned ${cards.length} cards`);

  if (
    cards[0]?.title === 'Senior Frontend Engineer & Architect' &&
    cards[0]?.company === 'Acme Japan KK' &&
    cards[0]?.location === 'Tokyo, Japan' &&
    cards[0]?.workplaceType === 'hybrid' &&
    cards[0]?.visaText === 'EN: Fluent | JP: Conversational | Visa: Sponsored' &&
    cards[0]?.postedAt === Date.UTC(2026, 11, 15)
  ) {
    pass('parseAtarashiftCards() normalizes title, company, location, workplaceType, visaText, and postedAt');
  } else {
    fail(`parseAtarashiftCards() row 0 mismatch: ${JSON.stringify(cards[0])}`);
  }

  // parseAtarashiftJsonLd()
  const detailHtml = `
    <html><head>
    <script type="application/ld+json">
      {"@type":"JobPosting","title":"Senior Frontend Engineer","datePosted":"2026-12-16T00:00:00Z","description":"<p>Build web apps in Tokyo.</p>","hiringOrganization":{"name":"Acme Japan KK"},"jobLocation":{"address":{"addressRegion":"Tokyo","addressCountry":"JP"}}}
    </script>
    </head></html>
  `;
  const ld = parseAtarashiftJsonLd(detailHtml);
  if (ld && ld.title === 'Senior Frontend Engineer') pass('parseAtarashiftJsonLd() extracts JobPosting JSON-LD');
  else fail(`parseAtarashiftJsonLd() failed: ${JSON.stringify(ld)}`);

  // fetch() with mock ctx + SSRF redirect guard check
  const calls = [];
  const jobs = await atarashift.fetch(
    { careers_url: 'https://atarashift.com/jobs' },
    {
      maxPages: 3,
      sleep: async () => {},
      fetchText: async (url, opts) => {
        calls.push({ url, opts });
        if (url.includes('page=1')) return sampleHtml;
        if (url.includes('page=2')) return '';
        if (url.includes('11111111-2222-3333-4444-555555555555')) return detailHtml;
        return '';
      },
    },
  );

  if (calls.every((c) => c.opts?.redirect === 'error')) {
    pass('fetch() passes redirect:"error" to fetchText (SSRF guard)');
  } else {
    fail(`fetch() missing redirect:"error" on some calls: ${JSON.stringify(calls)}`);
  }

  if (jobs.length === 2 && jobs[0].description === 'Build web apps in Tokyo.' && jobs[0].location === 'Tokyo, JP' && jobs[0].workplaceType === 'hybrid') {
    pass('fetch() enriches jobs with detail JSON-LD and normalized Job fields');
  } else {
    fail(`fetch() returned unexpected jobs: ${JSON.stringify(jobs)}`);
  }

  // Rejects untrusted URLs (SSRF check)
  let rejected = false;
  try {
    await atarashift.fetch({ careers_url: 'https://evil.example.com/jobs' }, { fetchText: async () => '' });
  } catch {
    rejected = true;
  }
  if (rejected) pass('fetch() rejects untrusted hostnames');
  else fail('fetch() did not reject untrusted hostname');
} catch (err) {
  fail(`atarashift test threw: ${err.stack || err.message}`);
}
