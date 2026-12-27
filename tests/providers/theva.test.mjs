// tests/providers/theva.test.mjs — offline contract coverage for the THEVA
// single-company careers-page provider (PDF postings).
import { readFileSync } from 'fs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { pass, fail, ROOT } from '../helpers.mjs';

console.log('\nProvider — theva');

const fixture = (name) => readFileSync(join(ROOT, 'tests', 'fixtures', name), 'utf8');
const LIST_URL = 'https://www.theva.de/karriere/';
const ALLOWED = 'https://www.theva.de';

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/theva.mjs')).href);
  const theva = mod.default;

  if (theva.id === 'theva') pass('theva.id is "theva"');
  else fail(`theva.id is ${JSON.stringify(theva.id)}`);

  // ── detect() ──
  const board = { name: 'THEVA', careers_url: LIST_URL };
  if (theva.detect(board)?.url === LIST_URL) pass('detect claims the THEVA careers URL');
  else fail(`detect(board) = ${JSON.stringify(theva.detect(board))}`);

  for (const url of [
    'https://www.theva.de/',
    'https://www.theva.de/karriere?source=careers',
    'https://www.theva.de:443/karriere/',
  ]) {
    if (theva.detect({ name: 'THEVA', careers_url: url })?.url === LIST_URL) pass(`detect accepts ${url}`);
    else fail(`detect rejected ${url}`);
  }

  for (const bad of [
    'http://www.theva.de/karriere/',
    'https://theva.de.evil.example/karriere/',
    'https://evil-theva.de/karriere/',
    'https://www.theva.evil.de/karriere/',
    'not a url', '', null, 42, undefined,
  ]) {
    let hit;
    try { hit = theva.detect({ name: 'THEVA', careers_url: bad }); }
    catch (err) { fail(`detect threw on ${JSON.stringify(bad)}: ${err.message}`); continue; }
    if (hit === null) pass(`detect returns null for ${JSON.stringify(bad)}`);
    else fail(`detect claimed ${JSON.stringify(bad)}: ${JSON.stringify(hit)}`);
  }
  if (theva.detect(null) === null && theva.detect({}) === null) pass('detect returns null for a null / empty entry');
  else fail('detect claimed a null / empty entry');

  // ── list page parsing ──
  const jobs = mod.parseThevaListing(fixture('theva-list.html'), 'THEVA');
  if (jobs.length === 2) pass('list parser keeps the 2 job PDFs and drops Datenschutz / Impressum');
  else fail(`list parser returned ${jobs.length}: ${JSON.stringify(jobs.map((j) => j.title))}`);

  const hts = jobs.find((j) => j.title === 'HTS Process Engineer');
  if (hts
      && hts.url === 'https://www.theva.de/wp-content/uploads/2026/01/Job_HTS_Engineer.pdf'
      && hts.company === 'THEVA'
      && hts.location === 'Ismaning / Munich, Germany'
      && hts.department === 'High-Temperature Superconductors (HTS)') {
    pass('a posting reads title, absolute PDF url, company, location and department');
  } else fail(`hts posting=${JSON.stringify(hts)}`);

  // no listingIdentity on PDF postings
  if (jobs.every((job) => !('listingIdentity' in job))) pass('PDF postings carry no listingIdentity');
  else fail(`a PDF posting has listingIdentity: ${JSON.stringify(jobs.find((j) => j.listingIdentity))}`);

  // assertThevaUrl rejects non-PDF and foreign hosts
  try { mod.assertThevaUrl('https://www.theva.de/page.html'); fail('assertThevaUrl accepted a non-PDF URL'); }
  catch (err) { pass('assertThevaUrl rejects a non-PDF URL'); }
  try { mod.assertThevaUrl('https://www.theva.evil.de/file.pdf'); fail('assertThevaUrl accepted a foreign host'); }
  catch (err) { pass('assertThevaUrl rejects a foreign host'); }

  // ── empty vs broken ──
  const empty = mod.parseThevaListing('<html><body><a href="/">Home</a>www.theva.de — no PDF links here</body></html>', 'THEVA');
  if (Array.isArray(empty) && empty.length === 0) pass('real listing page with no PDF links → [] (empty board)');
  else fail(`empty board=${JSON.stringify(empty)}`);

  const brokenCases = [
    ['an empty body', '', /empty careers page/],
    ['a non-string body', undefined, /empty careers page/],
    ['a different host', '<a href="https://other.example/file.pdf">Job</a>', /theva marker/],
  ];
  for (const [label, html, re] of brokenCases) {
    let message = '';
    try { mod.parseThevaListing(html, 'THEVA'); }
    catch (err) { message = err.message; }
    if (re.test(message)) pass(`${label} throws descriptively`);
    else fail(`${label}: got ${JSON.stringify(message)}`);
  }

  // assertThevaUrl failure skips the row instead of throwing out of the loop.
  const mixedHtml =
    '<html><body>theva.de ' +
    '<a href="https://www.theva.de/wp-content/uploads/2024/01/job-a.pdf">Job A</a>' +
    '<a href="https://www.theva.de/wp-content/uploads/2024/02/job-b.pdf">Job B</a>' +
    '</body></html>';
  const mixedJobs = mod.parseThevaListing(mixedHtml, 'THEVA');
  if (mixedJobs.length === 2
      && mixedJobs.every((j) => j.url.startsWith('https://www.theva.de/'))) pass('two valid PDFs parsed, no exception from assertThevaUrl');
  else fail(`mixed PDF case: ${JSON.stringify(mixedJobs.map((j) => j.title))}`);

  // ── fetch(): default path ──
  const calls = [];
  const fetched = await theva.fetch(
    { name: 'THEVA', careers_url: LIST_URL },
    { fetchText: async (url, opts) => { calls.push({ url, opts }); return fixture('theva-list.html'); } },
  );
  if (calls.length === 1 && calls[0].url === LIST_URL && calls[0].opts?.redirect === 'error'
      && fetched.length === 2 && fetched.every((job) => job.company === 'THEVA' && !job.description)) {
    pass('default fetch is one redirect-blocked list request, no descriptions');
  } else fail(`default fetch calls=${JSON.stringify(calls)}, jobs=${fetched.length}`);

} catch (err) {
  fail(`theva threw: ${err.message}`);
}
