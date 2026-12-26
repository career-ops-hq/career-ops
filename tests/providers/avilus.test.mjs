// tests/providers/avilus.test.mjs — offline contract coverage for the AVILUS
// single-company careers-page provider.
import { readFileSync } from 'fs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { pass, fail, ROOT } from '../helpers.mjs';

console.log('\nProvider — avilus');

const fixture = (name) => readFileSync(join(ROOT, 'tests', 'fixtures', name), 'utf8');
const LIST_URL = 'https://www.avilus.com/career';
const ALLOWED = 'https://www.avilus.com';

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/avilus.mjs')).href);
  const avilus = mod.default;

  if (avilus.id === 'avilus') pass('avilus.id is "avilus"');
  else fail(`avilus.id is ${JSON.stringify(avilus.id)}`);

  // ── detect() ──
  const board = { name: 'AVILUS', careers_url: LIST_URL };
  if (avilus.detect(board)?.url === LIST_URL) pass('detect claims the AVILUS careers URL');
  else fail(`detect(board) = ${JSON.stringify(avilus.detect(board))}`);

  for (const url of [
    'https://www.avilus.com/',
    'https://www.avilus.com/career?source=careers',
    'https://www.avilus.com:443/career',
  ]) {
    if (avilus.detect({ name: 'AVILUS', careers_url: url })?.url === LIST_URL) pass(`detect accepts ${url}`);
    else fail(`detect rejected ${url}`);
  }

  for (const bad of [
    'http://www.avilus.com/career',
    'https://avilus.com.evil.example/career',
    'https://evil-avilus.com/career',
    'https://www.avilus.evil.com/career',
    'not a url', '', null, 42, undefined,
  ]) {
    let hit;
    try { hit = avilus.detect({ name: 'AVILUS', careers_url: bad }); }
    catch (err) { fail(`detect threw on ${JSON.stringify(bad)}: ${err.message}`); continue; }
    if (hit === null) pass(`detect returns null for ${JSON.stringify(bad)}`);
    else fail(`detect claimed ${JSON.stringify(bad)}: ${JSON.stringify(hit)}`);
  }
  if (avilus.detect(null) === null && avilus.detect({}) === null) pass('detect returns null for a null / empty entry');
  else fail('detect claimed a null / empty entry');

  // ── list page parsing ──
  const jobs = mod.parseAvilusListing(fixture('avilus-list.html'), 'AVILUS');
  if (jobs.length === 2) pass('list parser keeps the 2 postings');
  else fail(`list parser returned ${jobs.length}: ${JSON.stringify(jobs.map((j) => j.title))}`);

  const senior = jobs.find((j) => j.title === 'Senior Avionics Engineer');
  if (senior
      && senior.url === 'https://www.avilus.com/careers/senior-avionics-engineer'
      && senior.company === 'AVILUS'
      && senior.location === 'Munich'
      && senior.department === 'Avionics') {
    pass('a posting reads title, absolute url, company, location and department');
  } else fail(`senior posting=${JSON.stringify(senior)}`);

  const uav = jobs.find((j) => j.title === 'UAV Software Intern');
  if (uav && uav.department === 'Software') pass('the second posting keeps its department');
  else fail(`uav posting=${JSON.stringify(uav)}`);

  // ── empty vs broken ──
  const empty = mod.parseAvilusListing('<html><body><a href="/">Home</a>www.avilus.com — no /careers/ anchors here</body></html>', 'AVILUS');
  if (Array.isArray(empty) && empty.length === 0) pass('host-marker page with no /careers/ anchors → [] (empty board)');
  else fail(`empty board=${JSON.stringify(empty)}`);

  const brokenCases = [
    ['an empty body', '', /empty careers page/],
    ['a non-string body', undefined, /empty careers page/],
    ['a different host', '<a href="/careers/x"><h2>Job</h2></a>', /avilus\.com marker/],
  ];
  for (const [label, html, re] of brokenCases) {
    let message = '';
    try { mod.parseAvilusListing(html, 'AVILUS'); }
    catch (err) { message = err.message; }
    if (re.test(message)) pass(`${label} throws descriptively`);
    else fail(`${label}: got ${JSON.stringify(message)}`);
  }

  // ── fetch(): default path ──
  const calls = [];
  const fetched = await avilus.fetch(
    { name: 'AVILUS', careers_url: LIST_URL },
    { fetchText: async (url, opts) => { calls.push({ url, opts }); return fixture('avilus-list.html'); } },
  );
  if (calls.length === 1 && calls[0].url === LIST_URL && calls[0].opts?.redirect === 'error'
      && fetched.length === 2 && fetched.every((job) => job.company === 'AVILUS')) {
    pass('default fetch is one redirect-blocked list request');
  } else fail(`default fetch calls=${JSON.stringify(calls)}, jobs=${fetched.length}`);

} catch (err) {
  fail(`avilus threw: ${err.message}`);
}
