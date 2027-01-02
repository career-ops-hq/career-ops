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

// A page cap above the ceiling still reads 30 pages: the entry setting narrows
// the walk, it cannot widen it past the absolute ceiling.
{
  const card = (n) => `<li class="iCIMS_JobCardItem"><a href="${ORIGIN}/jobs/${n}/role-${n}/job"><h3>Role ${n}</h3></a></li>`;
  let calls = 0;
  const all = await icims.fetch(
    { name: 'acmefreight', careers_url: `${ORIGIN}/jobs/search`, max_pages: 5000 },
    { fetchText: async (url) => { calls += 1; return `<ul>${card(calls)}</ul>`; }, sleep: async () => {} },
  );
  if (calls === 30) pass('max_pages above the ceiling reads 30 pages');
  else fail(`max_pages: 5000 made ${calls} requests (expected 30)`);
  if (all.length === 30 && all.icimsTruncated === true) pass('a walk stopped by the ceiling says it was truncated');
  else fail(`ceiling walk: ${all.length} jobs, icimsTruncated=${all.icimsTruncated}`);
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

// A board deeper than the page cap is flagged instead of silently truncated:
// every page holds distinct jobs, so neither natural stop condition fires.
{
  mkCtx.calls = [];
  const deep = {};
  for (let i = 0; i < 60; i++) deep[i] = page(mkCard(100 + i, `Role ${i}`));
  const ctx = mkCtx(deep);
  const jobs = await icims.fetch({ name: 'bigtenant', careers_url: `${ORIGIN}/jobs/search?ss=1` }, ctx);
  if (jobs.icimsTruncated === true && jobs.length === mkCtx.calls.length) {
    pass(`fetch flags truncation at the page cap (${mkCtx.calls.length} pages)`);
  } else {
    fail(`icimsTruncated=${jobs.icimsTruncated} jobs=${jobs.length} pages=${mkCtx.calls.length}`);
  }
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
// Several places are all kept, so a US filter sees Austin behind Toronto. The text
// keeps the code, and the codes of addressCountry are given on their own.
{
  const at = (city, region, country) => `{"address":{"addressLocality":"${city}","addressRegion":"${region}","addressCountry":"${country}"}}`;
  const detail = `<script type="application/ld+json">{"@type":"JobPosting","jobLocation":[${at('Toronto', 'ON', 'CA')},${at('Berlin', 'BE', 'DE')},${at('Austin', 'TX', 'US')},${at('Toronto', 'ON', 'CA')}]}</script>`;
  const job = { title: 'X', url: `${ORIGIN}/jobs/1234/x/job`, company: 'acmefreight', location: '' };
  await icims.enrichDate(job, { fetchText: async () => detail });
  if (job.location === 'Toronto, ON, Canada; Berlin, BE, DE; Austin, TX, United States' && job.locationCountryCodes?.join() === 'DE,US' && job.country === undefined) pass('enrichDate keeps every place once, and gives their ISO codes except CA (California)');
  else fail(`location: ${job.location}, codes: ${job.locationCountryCodes}, country: ${job.country}`);
  const one = { title: 'X', url: `${ORIGIN}/jobs/1235/x/job`, company: 'acmefreight', location: '' };
  await icims.enrichDate(one, { fetchText: async () => `<script type="application/ld+json">{"@type":"JobPosting","jobLocation":[${at('Berlin', 'BE', 'de')},${at('Munich', 'BY', 'DE')}]}</script>` });
  if (one.location === 'Berlin, BE, DE; Munich, BY, DE' && one.locationCountryCodes?.join() === 'DE') pass('enrichDate gives a shared country code once');
  else fail(`location: ${one.location}, codes: ${one.locationCountryCodes}`);
  for (const [address, location, codes] of [
    [at('Atlanta', 'Georgia', 'UNAVAILABLE'), 'Atlanta, Georgia', ''],
    [at('Tbilisi', 'TB', 'GE'), 'Tbilisi, TB, GE', ''],
    [at('Lebanon', 'UNAVAILABLE', 'UNAVAILABLE'), 'Lebanon', ''],
    [at('Wilmington', 'DE', 'UNAVAILABLE'), 'Wilmington, DE', ''],
    [at('Central', 'UNAVAILABLE', 'HK'), 'Central, HK', 'HK'],
    [at('Lae', 'UNAVAILABLE', 'PG'), 'Lae, PG', 'PG'],
    [at('Ankara', 'UNAVAILABLE', 'TR'), 'Ankara, TR', 'TR'],
  ]) {
    const place = { title: 'X', url: `${ORIGIN}/jobs/1236/x/job`, company: 'acmefreight', location: '' };
    await icims.enrichDate(place, { fetchText: async () => `<script type="application/ld+json">{"@type":"JobPosting","jobLocation":[${address}]}</script>` });
    if (place.location === location && place.locationCountryCodes?.join() === codes) pass(`enrichDate takes a country only from addressCountry: ${location}`);
    else fail(`location: ${place.location}, codes: ${place.locationCountryCodes}`);
  }
  const remembered = icims.locationCountryCodes('Berlin, BE, DE; Haifa, IL; Ottawa, ON, CAN; Pune, India; Atlanta, GA, United States');
  if (remembered.join() === 'DE,IL,IN,US') pass('a remembered place gives the country it ends in');
  else fail(`codes: ${remembered}`);
  if (icims.locationCountryCodes('Atlanta, Georgia').length === 0) pass('a remembered "Georgia" is the US state');
  else fail(`codes: ${icims.locationCountryCodes('Atlanta, Georgia')}`);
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
