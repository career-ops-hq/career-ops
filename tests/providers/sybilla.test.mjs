// tests/providers/sybilla.test.mjs — offline contract coverage for the Sybilla
// Technologies single-company careers-page provider.
import { readFileSync } from 'fs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { pass, fail, ROOT } from '../helpers.mjs';

console.log('\nProvider — sybilla');

const fixture = (name) => readFileSync(join(ROOT, 'tests', 'fixtures', name), 'utf8');
const LIST_URL = 'https://sybillatechnologies.com/career/';
const ALLOWED = 'https://sybillatechnologies.com';

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/sybilla.mjs')).href);
  const sybilla = mod.default;

  if (sybilla.id === 'sybilla') pass('sybilla.id is "sybilla"');
  else fail(`sybilla.id is ${JSON.stringify(sybilla.id)}`);

  // ── detect() ──
  const board = { name: 'Sybilla Technologies', careers_url: LIST_URL };
  if (sybilla.detect(board)?.url === LIST_URL) pass('detect claims the Sybilla careers URL');
  else fail(`detect(board) = ${JSON.stringify(sybilla.detect(board))}`);

  for (const url of [
    'https://sybillatechnologies.com/',
    'https://sybillatechnologies.com/career?source=careers',
    'https://sybillatechnologies.com:443/career/',
  ]) {
    if (sybilla.detect({ name: 'Sybilla Technologies', careers_url: url })?.url === LIST_URL) pass(`detect accepts ${url}`);
    else fail(`detect rejected ${url}`);
  }

  for (const bad of [
    'http://sybillatechnologies.com/career/',
    'https://sybillatechnologies.com.evil.example/career/',
    'https://evil-sybilla.com/career/',
    'https://www.sybillatechnologies.evil.com/career/',
    'not a url', '', null, 42, undefined,
  ]) {
    let hit;
    try { hit = sybilla.detect({ name: 'Sybilla Technologies', careers_url: bad }); }
    catch (err) { fail(`detect threw on ${JSON.stringify(bad)}: ${err.message}`); continue; }
    if (hit === null) pass(`detect returns null for ${JSON.stringify(bad)}`);
    else fail(`detect claimed ${JSON.stringify(bad)}: ${JSON.stringify(hit)}`);
  }
  if (sybilla.detect(null) === null && sybilla.detect({}) === null) pass('detect returns null for a null / empty entry');
  else fail('detect claimed a null / empty entry');

  // ── list page parsing ──
  const jobs = mod.parseSybillaListing(fixture('sybilla-list.html'), 'Sybilla Technologies');
  if (jobs.length === 2) pass('list parser keeps the 2 postings');
  else fail(`list parser returned ${jobs.length}: ${JSON.stringify(jobs.map((j) => j.title))}`);

  const oe = jobs.find((j) => j.title === 'Optical Engineer');
  if (oe
      && oe.url === 'https://sybillatechnologies.com/career/optical-engineer/'
      && oe.company === 'Sybilla Technologies'
      && oe.location === 'Bydgoszcz, Poland (Remote / Hybrid)'
      && oe.listingIdentity?.ats_provider === 'sybilla'
      && oe.listingIdentity?.board_slug === 'sybilla'
      && oe.listingIdentity?.posting_id === 'optical-engineer') {
    pass('a posting reads title, url, company, location and a stable listingIdentity');
  } else fail(`optical engineer posting=${JSON.stringify(oe)}`);

  const ri = jobs.find((j) => j.title === 'Robotics Intern');
  if (ri && ri.listingIdentity?.posting_id === 'robotics-intern') pass('the second posting keeps its listingIdentity slug');
  else fail(`robotics intern posting=${JSON.stringify(ri)}`);

  // ── empty vs broken ──
  const empty = mod.parseSybillaListing('<html><body><a href="/">Home</a>sybillatechnologies.com — no /career/ anchors here</body></html>', 'Sybilla Technologies');
  if (Array.isArray(empty) && empty.length === 0) pass('host-marker page with no /career/ anchors → [] (empty board)');
  else fail(`empty board=${JSON.stringify(empty)}`);

  const brokenCases = [
    ['an empty body', '', /empty careers page/],
    ['a non-string body', undefined, /empty careers page/],
    ['a different host', '<a href="https://other.example/career/x/">Job</a>', /sybilla marker/],
    ['a title shorter than 3 chars is dropped', '<a href="https://sybillatechnologies.com/career/ab/">ab</a>', null],
  ];
  for (const [label, html, re] of brokenCases) {
    if (re === null) {
      const jobs2 = mod.parseSybillaListing(html, 'Sybilla Technologies');
      if (Array.isArray(jobs2) && jobs2.length === 0) pass(`${label} → []`);
      else fail(`${label}: got ${JSON.stringify(jobs2)}`);
      continue;
    }
    let message = '';
    try { mod.parseSybillaListing(html, 'Sybilla Technologies'); }
    catch (err) { message = err.message; }
    if (re.test(message)) pass(`${label} throws descriptively`);
    else fail(`${label}: got ${JSON.stringify(message)}`);
  }

  // seen.add after title validation: a dup URL with a bad title must not block
  // the same URL with a good title later.
  const dupHtml =
    '<html><body>' +
    '<a href="https://sybillatechnologies.com/career/ab/">ab</a>' +
    '<a href="https://sybillatechnologies.com/career/optical-engineer/"><h2>Optical Engineer</h2></a>' +
    '</body></html>';
  const dupJobs = mod.parseSybillaListing(dupHtml, 'Sybilla Technologies');
  if (dupJobs.length === 1 && dupJobs[0].title === 'Optical Engineer') pass('dup URL with bad title then good title keeps the good one');
  else fail(`dup URL case: ${JSON.stringify(dupJobs.map((j) => j.title))}`);

  // ── fetch(): default path ──
  const calls = [];
  const fetched = await sybilla.fetch(
    { name: 'Sybilla Technologies', careers_url: LIST_URL },
    { fetchText: async (url, opts) => { calls.push({ url, opts }); return fixture('sybilla-list.html'); } },
  );
  if (calls.length === 1 && calls[0].url === LIST_URL && calls[0].opts?.redirect === 'error'
      && fetched.length === 2 && fetched.every((job) => job.company === 'Sybilla Technologies')) {
    pass('default fetch is one redirect-blocked list request');
  } else fail(`default fetch calls=${JSON.stringify(calls)}, jobs=${fetched.length}`);

} catch (err) {
  fail(`sybilla threw: ${err.message}`);
}
