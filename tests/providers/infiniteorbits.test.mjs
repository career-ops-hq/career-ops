// tests/providers/infiniteorbits.test.mjs — offline contract coverage for the
// Infinite Orbits single-company job-board provider.
import { readFileSync } from 'fs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { pass, fail, ROOT } from '../helpers.mjs';

console.log('\nProvider — infiniteorbits');

const fixture = (name) => readFileSync(join(ROOT, 'tests', 'fixtures', name), 'utf8');
const LIST_URL = 'https://jobs.infiniteorbits.io/jobs';
const ALLOWED = 'https://jobs.infiniteorbits.io';

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/infiniteorbits.mjs')).href);
  const infiniteorbits = mod.default;

  if (infiniteorbits.id === 'infiniteorbits') pass('infiniteorbits.id is "infiniteorbits"');
  else fail(`infiniteorbits.id is ${JSON.stringify(infiniteorbits.id)}`);

  // ── detect() ──
  const board = { name: 'Infinite Orbits', careers_url: LIST_URL };
  if (infiniteorbits.detect(board)?.url === LIST_URL) pass('detect claims the Infinite Orbits job board URL');
  else fail(`detect(board) = ${JSON.stringify(infiniteorbits.detect(board))}`);

  for (const url of [
    'https://jobs.infiniteorbits.io/',
    'https://jobs.infiniteorbits.io/jobs?source=careers',
    'https://jobs.infiniteorbits.io:443/jobs',
  ]) {
    if (infiniteorbits.detect({ name: 'Infinite Orbits', careers_url: url })?.url === LIST_URL) pass(`detect accepts ${url}`);
    else fail(`detect rejected ${url}`);
  }

  for (const bad of [
    'http://jobs.infiniteorbits.io/jobs',
    'https://infiniteorbits.io.evil.example/jobs',
    'https://evil-infiniteorbits.io/jobs',
    'https://jobs.infiniteorbits.evil.com/jobs',
    'not a url', '', null, 42, undefined,
  ]) {
    let hit;
    try { hit = infiniteorbits.detect({ name: 'Infinite Orbits', careers_url: bad }); }
    catch (err) { fail(`detect threw on ${JSON.stringify(bad)}: ${err.message}`); continue; }
    if (hit === null) pass(`detect returns null for ${JSON.stringify(bad)}`);
    else fail(`detect claimed ${JSON.stringify(bad)}: ${JSON.stringify(hit)}`);
  }
  if (infiniteorbits.detect(null) === null && infiniteorbits.detect({}) === null) pass('detect returns null for a null / empty entry');
  else fail('detect claimed a null / empty entry');

  // ── list page parsing ──
  const jobs = mod.parseInfiniteOrbitsListing(fixture('infiniteorbits-list.html'), 'Infinite Orbits');
  if (jobs.length === 2) pass('list parser keeps the 2 postings');
  else fail(`list parser returned ${jobs.length}: ${JSON.stringify(jobs.map((j) => j.title))}`);

  const slm = jobs.find((j) => j.title === 'Satellite Lifecycle Manager');
  if (slm
      && slm.url === 'https://jobs.infiniteorbits.io/jobs/satellite-lifecycle-manager'
      && slm.company === 'Infinite Orbits'
      && slm.location === 'Toulouse, France'
      && slm.listingIdentity?.ats_provider === 'infiniteorbits'
      && slm.listingIdentity?.board_slug === 'infiniteorbits'
      && slm.listingIdentity?.posting_id === 'satellite-lifecycle-manager') {
    pass('a posting reads title, url, company, location and a stable listingIdentity');
  } else fail(`slm posting=${JSON.stringify(slm)}`);

  const pe = jobs.find((j) => j.url.endsWith('/jobs/propulsion-engineer'));
  if (pe && pe.title === 'Propulsion Engineer') pass('a generic anchor text falls back to the URL slug title');
  else fail(`propulsion posting=${JSON.stringify(pe)}`);

  // ── empty vs broken ──
  const empty = mod.parseInfiniteOrbitsListing('<html><body><a href="/">Home</a>jobs.infiniteorbits.io — no /jobs/ anchors here</body></html>', 'Infinite Orbits');
  if (Array.isArray(empty) && empty.length === 0) pass('host-marker page with no /jobs/ anchors → [] (empty board)');
  else fail(`empty board=${JSON.stringify(empty)}`);

  const brokenCases = [
    ['an empty body', '', /empty job board page/],
    ['a non-string body', undefined, /empty job board page/],
    ['a different host', '<a href="https://other.example/jobs/x"><h1>Job</h1></a>', /infiniteorbits\.io marker/],
  ];
  for (const [label, html, re] of brokenCases) {
    let message = '';
    try { mod.parseInfiniteOrbitsListing(html, 'Infinite Orbits'); }
    catch (err) { message = err.message; }
    if (re.test(message)) pass(`${label} throws descriptively`);
    else fail(`${label}: got ${JSON.stringify(message)}`);
  }

  // decodeURIComponent guarded: a malformed %-encoded slug falls back to raw.
  const badEncHtml =
    '<html><body>jobs.infiniteorbits.io <a href="https://jobs.infiniteorbits.io/jobs/%XXinvalid"><h2>Bad Encoded</h2></a></body></html>';
  const badEncJobs = mod.parseInfiniteOrbitsListing(badEncHtml, 'Infinite Orbits');
  if (badEncJobs.length === 1 && badEncJobs[0].title === 'Bad Encoded') pass('malformed %-encoded slug falls back to raw slug title');
  else fail(`bad encoding case: ${JSON.stringify(badEncJobs.map((j) => j.title))}`);

  // /jobs/ posting links present but none matched regex → throw markup change.
  let badReMessage = '';
  try { mod.parseInfiniteOrbitsListing('<html><body>jobs.infiniteorbits.io <a href=https://jobs.infiniteorbits.io/jobs/test-slug>Job</a></body></html>', 'Infinite Orbits'); }
  catch (err) { badReMessage = err.message; }
  if (/markup change/.test(badReMessage)) pass('/jobs/ links present but none parsed throws markup-change error');
  else fail(`/jobs/ markup change case: got ${JSON.stringify(badReMessage)}`);

  // ── fetch(): default path ──
  const calls = [];
  const fetched = await infiniteorbits.fetch(
    { name: 'Infinite Orbits', careers_url: LIST_URL },
    { fetchText: async (url, opts) => { calls.push({ url, opts }); return fixture('infiniteorbits-list.html'); } },
  );
  if (calls.length === 1 && calls[0].url === LIST_URL && calls[0].opts?.redirect === 'error'
      && fetched.length === 2 && fetched.every((job) => job.company === 'Infinite Orbits')) {
    pass('default fetch is one redirect-blocked list request');
  } else fail(`default fetch calls=${JSON.stringify(calls)}, jobs=${fetched.length}`);

  // ── fetch(): opt-in detail enrichment ──
  const detailHtml = '<html><body><div class="job-description">We extend satellite life with in-orbit servicing and docking.</div></body></html>';
  const detailCalls = [];
  const enriched = await infiniteorbits.fetch(
    { name: 'Infinite Orbits', careers_url: LIST_URL, infiniteorbits: { fetchDetails: true, detailLimit: 25 } },
    {
      sleep: async () => {},
      fetchText: async (url, opts) => {
        if (url === LIST_URL) return fixture('infiniteorbits-list.html');
        detailCalls.push({ url, opts });
        return detailHtml;
      },
    },
  );
  if (detailCalls.length === 2
      && detailCalls.every((c) => c.url.startsWith('https://jobs.infiniteorbits.io/') && c.opts?.redirect === 'error')
      && enriched.length === 2
      && enriched.every((job) => job.description === 'We extend satellite life with in-orbit servicing and docking.')) {
    pass('opt-in detail enrichment reads each posting page and sets description');
  } else fail(`detail enrichment calls=${detailCalls.length}, jobs=${enriched.length}, descriptions=${JSON.stringify(enriched.map((j) => j.description))}`);

} catch (err) {
  fail(`infiniteorbits threw: ${err.message}`);
}
