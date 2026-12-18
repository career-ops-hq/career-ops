// tests/providers/cailabs.test.mjs — offline contract coverage for the CAI Labs
// single-company careers-page provider. Fixtures are trimmed copies of the live
// page shape with fictional content.
import { readFileSync } from 'fs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { pass, fail, ROOT } from '../helpers.mjs';

console.log('\nProvider — cailabs');

const fixture = (name) => readFileSync(join(ROOT, 'tests', 'fixtures', name), 'utf8');
const LIST_URL = 'https://www.cailabs.com/fr/nos-offres-demploi/';
const ALLOWED = 'https://www.cailabs.com';

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/cailabs.mjs')).href);
  const cailabs = mod.default;

  if (cailabs.id === 'cailabs') pass('cailabs.id is "cailabs"');
  else fail(`cailabs.id is ${JSON.stringify(cailabs.id)}`);

  // ── detect() ──
  const board = { name: 'CAI Labs', careers_url: LIST_URL };
  if (cailabs.detect(board)?.url === LIST_URL) pass('detect claims the CAI Labs careers URL');
  else fail(`detect(board) = ${JSON.stringify(cailabs.detect(board))}`);

  for (const url of [
    'https://www.cailabs.com/',
    'https://www.cailabs.com/fr/nos-offres-demploi/?source=careers',
    'https://www.cailabs.com:443/fr/nos-offres-demploi/',
  ]) {
    if (cailabs.detect({ name: 'CAI Labs', careers_url: url })?.url === LIST_URL) pass(`detect accepts ${url}`);
    else fail(`detect rejected ${url}`);
  }

  for (const bad of [
    'http://www.cailabs.com/fr/nos-offres-demploi/',
    'https://cailabs.com.evil.example/fr/nos-offres-demploi/',
    'https://evil-cailabs.com/fr/nos-offres-demploi/',
    'https://www.cailabs.evil.com/fr/nos-offres-demploi/',
    'not a url', '', null, 42, undefined,
  ]) {
    let hit;
    try { hit = cailabs.detect({ name: 'CAI Labs', careers_url: bad }); }
    catch (err) { fail(`detect threw on ${JSON.stringify(bad)}: ${err.message}`); continue; }
    if (hit === null) pass(`detect returns null for ${JSON.stringify(bad)}`);
    else fail(`detect claimed ${JSON.stringify(bad)}: ${JSON.stringify(hit)}`);
  }
  if (cailabs.detect(null) === null && cailabs.detect({}) === null) pass('detect returns null for a null / empty entry');
  else fail('detect claimed a null / empty entry');

  // ── list page parsing ──
  const jobs = mod.parseCailabsListing(fixture('cailabs-list.html'), 'CAI Labs');
  if (jobs.length === 2) pass('list parser keeps the 2 postings');
  else fail(`list parser returned ${jobs.length}: ${JSON.stringify(jobs.map((j) => j.title))}`);

  const senior = jobs.find((j) => j.title === 'Senior Photonics Engineer');
  if (senior
      && senior.url === 'https://www.cailabs.com/fr/offre/senior-photonics-engineer'
      && senior.company === 'CAI Labs'
      && senior.location === 'Munich, Germany'
      && senior.department === 'Photonics / Laser Comms') {
    pass('a posting reads title, absolute url, company, location and department');
  } else fail(`senior posting=${JSON.stringify(senior)}`);

  const intern = jobs.find((j) => j.title === 'Laser Communications Intern');
  if (intern && intern.location === 'Paris, France') pass('location is read from the address span');
  else fail(`intern posting=${JSON.stringify(intern)}`);

  // ── empty vs broken ──
  const empty = mod.parseCailabsListing('<html><body><a href="/">Home</a>www.cailabs.com — no articles here</body></html>', 'CAI Labs');
  if (Array.isArray(empty) && empty.length === 0) pass('real listing page with no <article> → [] (empty board)');
  else fail(`empty board=${JSON.stringify(empty)}`);

  const brokenCases = [
    ['an empty body', '', /empty careers page/],
    ['a non-string body', undefined, /empty careers page/],
    ['a different host', '<article><h3>Job</h3><a href="/x">Apply</a></article>', /cailabs\.com marker/],
  ];
  for (const [label, html, re] of brokenCases) {
    let message = '';
    try { mod.parseCailabsListing(html, 'CAI Labs'); }
    catch (err) { message = err.message; }
    if (re.test(message)) pass(`${label} throws descriptively`);
    else fail(`${label}: got ${JSON.stringify(message)}`);
  }

  // ── fetch(): default path (no detail enrichment) ──
  const calls = [];
  const fetched = await cailabs.fetch(
    { name: 'CAI Labs', careers_url: LIST_URL },
    { fetchText: async (url, opts) => { calls.push({ url, opts }); return fixture('cailabs-list.html'); } },
  );
  if (calls.length === 1 && calls[0].url === LIST_URL && calls[0].opts?.redirect === 'error'
      && fetched.length === 2 && fetched.every((job) => job.company === 'CAI Labs' && !job.description)) {
    pass('default fetch is one redirect-blocked list request, no detail fetches');
  } else fail(`default fetch calls=${JSON.stringify(calls)}, jobs=${fetched.length}`);

  // ── fetch(): opt-in detail enrichment ──
  const detailHtml = '<html><body><div class="rich-text">We build photonic laser-comm terminals for LEO constellations.</div></body></html>';
  const detailCalls = [];
  const enriched = await cailabs.fetch(
    { name: 'CAI Labs', careers_url: LIST_URL, cailabs: { fetchDetails: true, detailLimit: 25 } },
    {
      sleep: async () => {},
      fetchText: async (url, opts) => {
        if (url === LIST_URL) return fixture('cailabs-list.html');
        detailCalls.push({ url, opts });
        return detailHtml;
      },
    },
  );
  if (detailCalls.length === 2
      && detailCalls.every((c) => c.url.startsWith('https://www.cailabs.com/') && c.opts?.redirect === 'error')
      && enriched.length === 2
      && enriched.every((job) => job.description === 'We build photonic laser-comm terminals for LEO constellations.')) {
    pass('opt-in detail enrichment reads each posting page and sets description');
  } else fail(`detail enrichment calls=${detailCalls.length}, jobs=${enriched.length}, descriptions=${JSON.stringify(enriched.map((j) => j.description))}`);

} catch (err) {
  fail(`cailabs threw: ${err.message}`);
}
