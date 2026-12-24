// tests/providers/icims.test.mjs
import { readFileSync } from 'node:fs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { pass, fail, ROOT } from '../helpers.mjs';

console.log('\nProvider — icims');

const mod = await import(pathToFileURL(join(ROOT, 'providers/icims.mjs')).href);
const icims = mod.default;
const { parseIcimsSearchPage } = mod;

const ORIGIN = 'https://careers-acmefreight.icims.com';
const fixture = readFileSync(join(ROOT, 'tests/fixtures/icims-search-page.html'), 'utf-8');

if (icims.id === 'icims') pass('icims.id is "icims"');
else fail(`icims.id is ${JSON.stringify(icims.id)}`);

// detect(): any *.icims.com https careers_url resolves to the search URL.
{
  const hit = icims.detect({ name: 'Acme', careers_url: `${ORIGIN}/jobs/search?ss=1&in_iframe=1` });
  if (hit && hit.url === `${ORIGIN}/jobs/search?ss=1&pr=0&in_iframe=1`) pass('icims.detect() resolves portal search URL');
  else fail(`icims.detect() returned ${JSON.stringify(hit)}`);

  if (icims.detect({ name: 'X', careers_url: 'https://example.com/jobs' }) === null) pass('icims.detect() null for non-icims URL');
  else fail('icims.detect() accepted a non-icims URL');

  if (icims.detect({ name: 'X', careers_url: 'http://careers-a.icims.com/jobs' }) === null) pass('icims.detect() rejects plain http');
  else fail('icims.detect() accepted http URL');
}

// parseIcimsSearchPage(): two same-origin cards parsed; foreign-host card dropped.
{
  const jobs = parseIcimsSearchPage(fixture, ORIGIN, 'acmefreight');
  if (jobs.length === 2) pass('parses 2 same-origin job cards (foreign-host card dropped)');
  else fail(`expected 2 jobs, got ${jobs.length}: ${JSON.stringify(jobs.map(j => j.url))}`);

  const [dir, fork] = jobs;
  if (dir.title === 'Director, Revenue Operations & Strategy') pass('title extracted with entities decoded');
  else fail(`title: ${JSON.stringify(dir.title)}`);
  if (dir.url === `${ORIGIN}/jobs/1234/director%2c-revenue-operations/job`) pass('url extracted with query stripped');
  else fail(`url: ${dir.url}`);
  if (dir.location === 'US-NJ-Edison') pass('location extracted');
  else fail(`location: ${JSON.stringify(dir.location)}`);
  if (dir.company === 'acmefreight') pass('company passed through');
  else fail(`company: ${dir.company}`);
  if (dir.postedAt === undefined) pass('no postedAt on list-page jobs (enrichDate supplies it later)');
  else fail(`unexpected postedAt: ${dir.postedAt}`);
  if (fork.location === 'US-CA-Fontana' && fork.title === 'Forklift Operator') pass('second card parsed');
  else fail(`second card: ${JSON.stringify(fork)}`);
}

// Relative posting hrefs must resolve against the origin, not be dropped.
{
  const relCard = `<li class="iCIMS_JobCardItem"><div class="col-xs-12 title">
    <a href="/jobs/7777/relative-role/job?in_iframe=1" class="iCIMS_Anchor"><h3 >Relative Role</h3></a></div></li>`;
  const jobs = parseIcimsSearchPage(`<ul>${relCard}</ul>`, ORIGIN, 'acmefreight');
  if (jobs.length === 1 && jobs[0].url === `${ORIGIN}/jobs/7777/relative-role/job`) pass('relative href resolved against origin');
  else fail(`relative href: ${JSON.stringify(jobs.map(j => j.url))}`);

  // A relative href is still origin-checked once resolved — a protocol-relative
  // link to another host must not sneak past.
  const offHost = `<li class="iCIMS_JobCardItem"><div class="col-xs-12 title">
    <a href="//evil.example.com/jobs/8888/x/job" class="iCIMS_Anchor"><h3 >Off Host</h3></a></div></li>`;
  if (parseIcimsSearchPage(`<ul>${offHost}</ul>`, ORIGIN, 'acmefreight').length === 0) pass('resolved off-host href still dropped');
  else fail('off-host protocol-relative href was not dropped');
}

// Empty/garbage input → [] not a throw.
{
  if (parseIcimsSearchPage('', ORIGIN, 'x').length === 0 && parseIcimsSearchPage('<html>no cards</html>', ORIGIN, 'x').length === 0) {
    pass('empty/garbage HTML parses to []');
  } else {
    fail('garbage HTML did not parse to []');
  }
}

// ── fetch(): pagination ─────────────────────────────────────────────
const mkCard = (id, title) => `
<li class="iCIMS_JobCardItem"><div class="row">
<div class="col-xs-6 header left"><span class="sr-only field-label">Location</span><span >US-TX-Austin</span></div>
<div class="col-xs-12 title"><a href="${ORIGIN}/jobs/${id}/${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}/job?in_iframe=1" class="iCIMS_Anchor"><h3 >${title}</h3></a></div>
</div></li>`;
const page = (...cards) => `<ul class="iCIMS_JobsTable">${cards.join('')}</ul>`;

const mkCtx = (pages) => ({
  transport: 'http',
  sleep: async () => {},
  fetchJson: async () => { throw new Error('fetchJson should not be called'); },
  fetchText: async (url) => {
    const pr = Number(new URL(url).searchParams.get('pr'));
    mkCtx.calls.push(pr);
    return pages[pr] ?? page(); // out-of-range → empty page
  },
});

// Multi-page tenant: stops on the first empty page.
{
  mkCtx.calls = [];
  const ctx = mkCtx([page(mkCard(1, 'Role A'), mkCard(2, 'Role B')), page(mkCard(3, 'Role C'))]);
  const jobs = await icims.fetch({ name: 'acmefreight', careers_url: `${ORIGIN}/jobs/search?ss=1` }, ctx);
  if (jobs.length === 3 && mkCtx.calls.join(',') === '0,1,2') pass('fetch paginates and stops on empty page');
  else fail(`jobs=${jobs.length} calls=${mkCtx.calls.join(',')}`);
}

// Tenant that repeats the last page for out-of-range pr: repeat-content stop.
{
  mkCtx.calls = [];
  const repeating = page(mkCard(9, 'Sticky Role'));
  const ctx = mkCtx({ 0: page(mkCard(1, 'First')), 1: repeating, 2: repeating, 3: repeating });
  const jobs = await icims.fetch({ name: 'acmefreight', careers_url: `${ORIGIN}/jobs/search?ss=1` }, ctx);
  if (jobs.length === 2 && mkCtx.calls.length === 3) pass('fetch stops when a page repeats the previous first URL');
  else fail(`jobs=${jobs.length} calls=${mkCtx.calls.length}`);
}

// A board that ends naturally is NOT flagged — the flag must mean "capped",
// not "finished", or the run summary cries wolf on every healthy tenant.
{
  mkCtx.calls = [];
  const ctx = mkCtx([page(mkCard(1, 'Role A')), page(mkCard(2, 'Role B'))]);
  const jobs = await icims.fetch({ name: 'acmefreight', careers_url: `${ORIGIN}/jobs/search?ss=1` }, ctx);
  if (jobs.icimsTruncated === undefined) pass('complete board carries no truncation flag');
  else fail(`complete board flagged truncated (${jobs.length} jobs)`);
}

// Pagination ends only on proof (providers/_paginate.mjs). The old 30-page cap
// (~600 postings) cut every bigger tenant. A 5,000-posting tenant of 20-card
// pages (250 pages, 8x the old cap) is read whole.
{
  const { boardTruncation } = await import(pathToFileURL(join(ROOT, 'lib/board-truncation.mjs')).href);
  const warns = [];
  const origErr = console.error;
  console.error = (...a) => warns.push(a.join(' '));
  const bigCtx = (TOTAL, calls, extra = {}) => ({
    transport: 'http',
    sleep: async () => {},
    fetchText: async (url) => {
      const pr = Number(new URL(url).searchParams.get('pr'));
      calls.push(pr);
      const from = pr * 20;
      const n = Math.max(0, Math.min(20, TOTAL - from));
      return page(...Array.from({ length: n }, (_, i) => mkCard(1000 + from + i, `Role ${from + i}`)));
    },
    ...extra,
  });
  try {
    let calls = [];
    let jobs = await icims.fetch({ name: 'bigtenant', careers_url: `${ORIGIN}/jobs/search?ss=1` }, bigCtx(5000, calls));
    // 250 full pages + the empty page that proves the end.
    if (jobs.length === 5000 && new Set(jobs.map((j) => j.url)).size === 5000 && calls.length === 251 && warns.length === 0 && !boardTruncation(jobs) && jobs.icimsTruncated === undefined) pass('fetch reads a 5,000-posting tenant (250 pages, 8x the old 30-page cap) whole, no warning');
    else fail(`big tenant wrong: ${jobs.length} jobs, ${calls.length} pages, warns=${JSON.stringify(warns)}, t=${JSON.stringify(boardTruncation(jobs))}`);

    calls = []; warns.length = 0;
    jobs = await icims.fetch({ name: 'probe', careers_url: `${ORIGIN}/jobs/search?ss=1` }, bigCtx(5000, calls, { maxPages: 1 }));
    if (jobs.length === 20 && calls.length === 1 && warns.length === 0 && !boardTruncation(jobs)) pass('probe (ctx.maxPages: 1) reads one page, silently');
    else fail(`probe wrong: ${jobs.length} jobs, ${calls.length} pages, warns=${JSON.stringify(warns)}`);

    calls = []; warns.length = 0;
    jobs = await icims.fetch({ name: 'sampled', careers_url: `${ORIGIN}/jobs/search?ss=1`, max_pages: 3 }, bigCtx(5000, calls));
    const t = boardTruncation(jobs);
    if (jobs.length === 60 && calls.length === 3 && t?.reason === 'entry-limit' && jobs.icimsTruncated === 'entry-limit' && warns.length === 1 && /sampled partly read \(entry-limit/.test(warns[0])) pass('entry max_pages is a reported partial read (entry-limit, also on the icimsTruncated tag scan-ats-full reads)');
    else fail(`entry limit wrong: ${jobs.length} jobs, ${calls.length} pages, t=${JSON.stringify(t)}, warns=${JSON.stringify(warns)}`);

    // A page whose cards are all dropped by the parser (no title) is not the end.
    calls = []; warns.length = 0;
    const untitled = (id) => `<li class="iCIMS_JobCardItem"><a href="${ORIGIN}/jobs/${id}/x/job" class="iCIMS_Anchor"><h3> </h3></a></li>`;
    jobs = await icims.fetch({ name: 'gappy', careers_url: `${ORIGIN}/jobs/search?ss=1` }, {
      transport: 'http', sleep: async () => {},
      fetchText: async (url) => {
        const pr = Number(new URL(url).searchParams.get('pr'));
        calls.push(pr);
        return [page(mkCard(1, 'A')), page(untitled(2)), page(mkCard(3, 'C'))][pr] ?? page();
      },
    });
    if (jobs.length === 2 && calls.join(',') === '0,1,2,3') pass('a page of only parser-dropped cards does not end the walk');
    else fail(`dropped-card page ended the walk: ${jobs.length} jobs, pages ${calls.join(',')}`);
  } finally { console.error = origErr; }
}

// ── enrichDate(): detail-page JSON-LD ───────────────────────────────
{
  const job = { title: 'X', url: `${ORIGIN}/jobs/1234/x/job`, company: 'acmefreight', location: 'US' };
  const detail = `<html><script type="application/ld+json">{"@type":"JobPosting","datePosted":"2026-07-20","title":"X"}</script></html>`;
  await icims.enrichDate(job, { fetchText: async () => detail });
  if (job.postedAt === Date.parse('2026-07-20')) pass('enrichDate sets postedAt from JSON-LD datePosted');
  else fail(`postedAt: ${job.postedAt}`);
}
{
  const job = { title: 'X', url: `${ORIGIN}/jobs/1234/x/job`, company: 'acmefreight', location: 'US' };
  await icims.enrichDate(job, { fetchText: async () => '<html>no ldjson</html>' });
  if (job.postedAt === undefined) pass('enrichDate leaves job undated when JSON-LD missing');
  else fail(`postedAt unexpectedly set: ${job.postedAt}`);
}
// @graph document: JobPosting node nested under @graph is still found.
{
  const job = { title: 'X', url: `${ORIGIN}/jobs/1234/x/job`, company: 'acmefreight', location: 'US' };
  const detail = `<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebPage"},{"@type":"JobPosting","datePosted":"2026-07-18"}]}</script>`;
  await icims.enrichDate(job, { fetchText: async () => detail });
  if (job.postedAt === Date.parse('2026-07-18')) pass('enrichDate reads datePosted from an @graph JobPosting node');
  else fail(`@graph postedAt: ${job.postedAt}`);
}
// Array-form JSON-LD: pick the JobPosting element, skip the non-JobPosting one.
{
  const job = { title: 'X', url: `${ORIGIN}/jobs/1234/x/job`, company: 'acmefreight', location: 'US' };
  const detail = `<script type="application/ld+json">[{"@type":"Organization","datePosted":"2026-01-01"},{"@type":"JobPosting","datePosted":"2026-07-19"}]</script>`;
  await icims.enrichDate(job, { fetchText: async () => detail });
  if (job.postedAt === Date.parse('2026-07-19')) pass('enrichDate picks the JobPosting node from an array');
  else fail(`array postedAt: ${job.postedAt}`);
}
{
  const job = { title: 'X', url: `${ORIGIN}/jobs/1234/x/job`, company: 'acmefreight', location: 'US' };
  await icims.enrichDate(job, { fetchText: async () => '<script type="application/ld+json">{broken json</script>' });
  if (job.postedAt === undefined) pass('enrichDate tolerates malformed JSON-LD without throwing');
  else fail(`postedAt unexpectedly set: ${job.postedAt}`);
}
{
  const job = { title: 'X', url: `${ORIGIN}/jobs/1234/x/job`, company: 'acmefreight', location: 'US' };
  const detail = `<script type="application/ld+json">{"@type":"JobPosting","datePosted":"2026-07-20","validThrough":"2026-11-11T23:59:59"}</script>`;
  await icims.enrichDate(job, { fetchText: async () => detail });
  if (job.postedAt === Date.parse('2026-07-20') && job.closesAt === '2026-11-11') {
    pass('enrichDate copies a real validThrough day to closesAt');
  } else {
    fail(`postedAt=${job.postedAt} closesAt=${JSON.stringify(job.closesAt)}`);
  }
}
{
  const job = { title: 'X', url: `${ORIGIN}/jobs/1234/x/job`, company: 'acmefreight', location: 'US' };
  const detail = `<script type="application/ld+json">{"@type":"JobPosting","datePosted":"2026-07-20","validThrough":"2026-02-31"}</script>`;
  await icims.enrichDate(job, { fetchText: async () => detail });
  if (job.postedAt === Date.parse('2026-07-20') && !('closesAt' in job)) {
    pass('enrichDate leaves closesAt unset when validThrough is not a calendar day');
  } else {
    fail(`postedAt=${job.postedAt} closesAt=${JSON.stringify(job.closesAt)}`);
  }
}
{
  const job = { title: 'X', url: `${ORIGIN}/jobs/1234/x/job`, company: 'acmefreight', location: 'US' };
  const detail = `<script type="application/ld+json">[{"@type":"Organization","validThrough":"2026-01-01"},{"@type":"JobPosting","datePosted":"2026-07-19"}]</script>`;
  await icims.enrichDate(job, { fetchText: async () => detail });
  if (job.postedAt === Date.parse('2026-07-19') && !('closesAt' in job)) {
    pass('enrichDate does not borrow a close day from a sibling node');
  } else {
    fail(`postedAt=${job.postedAt} closesAt=${JSON.stringify(job.closesAt)}`);
  }
}
{
  const job = { title: 'X', url: `${ORIGIN}/jobs/1234/x/job`, company: 'acmefreight', location: 'US' };
  const detail = `<script type="application/ld+json">[{"@type":"JobPosting","datePosted":"2026-07-19"},{"@type":"JobPosting","validThrough":"2026-01-02"}]</script>`;
  await icims.enrichDate(job, { fetchText: async () => detail });
  if (job.postedAt === Date.parse('2026-07-19') && !('closesAt' in job)) {
    pass('enrichDate does not borrow a close day from a later JobPosting');
  } else {
    fail(`postedAt=${job.postedAt} closesAt=${JSON.stringify(job.closesAt)}`);
  }
}
{
  const job = { title: 'X', url: `${ORIGIN}/jobs/1234/x/job`, company: 'acmefreight', location: 'US' };
  const detail = `<script type="application/ld+json">{"validThrough":"2026-08-08","datePosted":"2026-07-17"}</script>`;
  await icims.enrichDate(job, { fetchText: async () => detail });
  if (job.postedAt === Date.parse('2026-07-17') && job.closesAt === '2026-08-08') {
    pass('enrichDate reads validThrough from an untyped JSON-LD object');
  } else {
    fail(`postedAt=${job.postedAt} closesAt=${JSON.stringify(job.closesAt)}`);
  }
}

// ── attribute ordering must not change what we extract ──────────────
// Tenants theme their portals, so `field-label` is one token in a class list,
// not reliably the last one. A matcher anchored on `field-label">` reads an
// empty location off a card that plainly has one, and an empty location fails
// location_filter — the posting is dropped with no error to explain it.
{
  const locCard = (cls) => `<li class="iCIMS_JobCardItem"><div class="row">
    <div class="col-xs-6 header left"><span class="${cls}">Location</span><span >US-TX-Austin</span></div>
    <div class="col-xs-12 title"><a href="${ORIGIN}/jobs/4242/themed-role/job" class="iCIMS_Anchor"><h3 >Themed Role</h3></a></div>
  </div></li>`;
  for (const cls of ['field-label', 'sr-only field-label', 'field-label sr-only', 'a field-label b']) {
    const [j] = parseIcimsSearchPage(locCard(cls), ORIGIN, 'acmefreight');
    if (j && j.location === 'US-TX-Austin') pass(`location extracted with class="${cls}"`);
    else fail(`class="${cls}" → location ${JSON.stringify(j?.location)}`);
  }
}

// Some tenants suffix the label ("Location : Country") and put the value in
// the next span, including a leading newline. A second "Location : Location"
// field lives in a <dt> with its value in a later <dd>, not the next span.
// The header value is the one a scan should show. "Locations" is a different
// word and must not win.
{
  const card = `<li class="iCIMS_JobCardItem"><div class="row">
    <div class="col-xs-6 header left"><span class="sr-only field-label">Location : Country</span><span >
Oslo</span></div>
    <div class="col-xs-12 title"><a href="${ORIGIN}/jobs/5151/bridge-engineer/job" class="iCIMS_Anchor"><h3>Bridge Engineer</h3></a></div>
    <div class="col-xs-12 additionalFields">
      <dt class="iCIMS_JobHeaderField"><span class="sr-only field-label">Location : Location</span></dt>
      <dd class="iCIMS_JobHeaderData"><span >OSL-</span></dd>
    </div>
  </div></li>`;
  const [j] = parseIcimsSearchPage(`<ul>${card}</ul>`, ORIGIN, 'acmefreight');
  if (j && j.title === 'Bridge Engineer' && j.location === 'Oslo') pass('suffixed Location label yields the next span, not the later dd');
  else fail(`suffix label → ${JSON.stringify(j && { title: j.title, location: j.location })}`);
}
{
  const card = `<li class="iCIMS_JobCardItem"><div class="row">
    <div class="col-xs-6 header left"><span class="field-label">Locations</span><span >Not A Place</span></div>
    <div class="col-xs-6 header left"><span class="field-label">Location : City</span><span >Bend, OR</span></div>
    <div class="col-xs-12 title"><a href="${ORIGIN}/jobs/5152/city-role/job" class="iCIMS_Anchor"><h3>City Role</h3></a></div>
  </div></li>`;
  const [j] = parseIcimsSearchPage(`<ul>${card}</ul>`, ORIGIN, 'acmefreight');
  if (j && j.location === 'Bend, OR') pass('Locations does not satisfy a label that starts with Location');
  else fail(`Locations label → ${JSON.stringify(j?.location)}`);
}

// Same failure mode on the detail page. A tenant running Content-Security-
// Policy emits a nonce on every inline script, which pushes `type` off the
// front of the tag. If the matcher requires `type` first, enrichment finds no
// date, every posting on that board stays undated, the undated policy drops
// them, and a working board is indistinguishable from an empty one.
{
  const ld = '{"@type":"JobPosting","datePosted":"2026-07-17"}';
  const variants = {
    'a nonce before type': `<script nonce="r4nd0m" type="application/ld+json">${ld}</script>`,
    'an attribute after type': `<script type="application/ld+json" id="jobposting">${ld}</script>`,
    'a single-quoted type': `<script type='application/ld+json'>${ld}</script>`,
    'extra whitespace': `<script  type="application/ld+json" >${ld}</script>`,
  };
  for (const [label, detail] of Object.entries(variants)) {
    const job = { title: 'X', url: `${ORIGIN}/jobs/1234/x/job`, company: 'acmefreight', location: 'US' };
    await icims.enrichDate(job, { fetchText: async () => detail });
    if (job.postedAt === Date.parse('2026-07-17')) pass(`enrichDate reads JSON-LD with ${label}`);
    else fail(`JSON-LD with ${label}: postedAt ${job.postedAt}`);
  }
}

// Location enrichment. Several tenants render the search card with no location
// span, so the list-page location arrives empty. An empty location cannot match
// a location_filter block term, so a US-only board reaches the results with no
// country attached — measured 2026-08-13, all six iCIMS matches in a sweep were
// US postings that arrived that way. The detail page already being fetched for
// the date also carries jobLocation.address.
{
  const detail = `<script type="application/ld+json">{"@type":"JobPosting","datePosted":"2026-07-17","jobLocation":[{"@type":"Place","address":{"@type":"PostalAddress","addressCountry":"US","addressLocality":"Annapolis Junction","addressRegion":"MD","postalCode":"UNAVAILABLE"}}]}</script>`;
  const job = { title: 'X', url: `${ORIGIN}/jobs/1234/x/job`, company: 'acmefreight', location: '' };
  await icims.enrichDate(job, { fetchText: async () => detail });
  // Spelled out, not "US": location_filter matches the words written in
  // portals.yml, where the block term is "United States".
  if (job.location === 'Annapolis Junction, MD, United States') pass('enrichDate fills an empty location from jobLocation');
  else fail(`location: ${job.location}`);
}
{
  const detail = `<script type="application/ld+json">{"@type":"JobPosting","jobLocation":{"@type":"Place","address":{"@type":"PostalAddress","addressCountry":"CA","addressLocality":"Toronto","addressRegion":"ON"}}}</script>`;
  const job = { title: 'X', url: `${ORIGIN}/jobs/1234/x/job`, company: 'acmefreight', location: 'N/A' };
  await icims.enrichDate(job, { fetchText: async () => detail });
  if (job.location === 'Toronto, ON, Canada') pass('enrichDate replaces an N/A location, single jobLocation object');
  else fail(`location: ${job.location}`);
}
// iCIMS writes the literal string UNAVAILABLE into address fields it has no
// value for; joining it unchecked yields "UNAVAILABLE, MD, United States".
{
  const detail = `<script type="application/ld+json">{"@type":"JobPosting","jobLocation":{"address":{"addressCountry":"US","addressLocality":"UNAVAILABLE","addressRegion":"MD"}}}</script>`;
  const job = { title: 'X', url: `${ORIGIN}/jobs/1234/x/job`, company: 'acmefreight', location: '' };
  await icims.enrichDate(job, { fetchText: async () => detail });
  if (job.location === 'MD, United States') pass('enrichDate drops UNAVAILABLE address parts');
  else fail(`location: ${job.location}`);
}
// Regression for #3727: the first jobLocation entry is entirely UNAVAILABLE
// and the real address lives in a later entry. Reading only jobLocation[0]
// returned no location at all even though a usable one was in the array.
{
  const detail = `<script type="application/ld+json">{"@type":"JobPosting","jobLocation":[{"address":{"addressCountry":"UNAVAILABLE"}},{"address":{"addressLocality":"Toronto","addressRegion":"ON","addressCountry":"CA"}}]}</script>`;
  const job = { title: 'X', url: `${ORIGIN}/jobs/1234/x/job`, company: 'acmefreight', location: '' };
  await icims.enrichDate(job, { fetchText: async () => detail });
  if (job.location === 'Toronto, ON, Canada') pass('enrichDate walks past an all-UNAVAILABLE jobLocation entry to a later one');
  else fail(`location: ${job.location}`);
}
// Single-entry jobLocation behavior is unchanged.
{
  const detail = `<script type="application/ld+json">{"@type":"JobPosting","jobLocation":[{"address":{"addressLocality":"Denver","addressRegion":"CO","addressCountry":"US"}}]}</script>`;
  const job = { title: 'X', url: `${ORIGIN}/jobs/1234/x/job`, company: 'acmefreight', location: '' };
  await icims.enrichDate(job, { fetchText: async () => detail });
  if (job.location === 'Denver, CO, United States') pass('enrichDate still handles a single jobLocation entry');
  else fail(`location: ${job.location}`);
}
// A location the list page did supply is authoritative: enrichment never
// overwrites it.
{
  const detail = `<script type="application/ld+json">{"@type":"JobPosting","jobLocation":{"address":{"addressCountry":"US","addressLocality":"Phoenix","addressRegion":"AZ"}}}</script>`;
  const job = { title: 'X', url: `${ORIGIN}/jobs/1234/x/job`, company: 'acmefreight', location: 'Mississauga, ON' };
  await icims.enrichDate(job, { fetchText: async () => detail });
  if (job.location === 'Mississauga, ON') pass('enrichDate leaves a populated location untouched');
  else fail(`location overwritten: ${job.location}`);
}
// No jobLocation at all: the job keeps whatever it had, enrichment stays silent.
{
  const detail = `<script type="application/ld+json">{"@type":"JobPosting","datePosted":"2026-07-17"}</script>`;
  const job = { title: 'X', url: `${ORIGIN}/jobs/1234/x/job`, company: 'acmefreight', location: '' };
  await icims.enrichDate(job, { fetchText: async () => detail });
  if (job.location === '') pass('enrichDate leaves location empty when jobLocation is absent');
  else fail(`location: ${job.location}`);
}
