// tests/providers/telesat.test.mjs — offline contract coverage for the Telesat
// single-company careers-page provider.
import { readFileSync } from 'fs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { pass, fail, ROOT } from '../helpers.mjs';

console.log('\nProvider — telesat');

const fixture = (name) => readFileSync(join(ROOT, 'tests', 'fixtures', name), 'utf8');
const LIST_URL = 'https://www.telesat.com/careers/jobs/';
const ALLOWED = 'https://www.telesat.com';

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/telesat.mjs')).href);
  const telesat = mod.default;

  if (telesat.id === 'telesat') pass('telesat.id is "telesat"');
  else fail(`telesat.id is ${JSON.stringify(telesat.id)}`);

  // ── detect() ──
  const board = { name: 'Telesat', careers_url: LIST_URL };
  if (telesat.detect(board)?.url === LIST_URL) pass('detect claims the Telesat careers URL');
  else fail(`detect(board) = ${JSON.stringify(telesat.detect(board))}`);

  for (const url of [
    'https://www.telesat.com/',
    'https://www.telesat.com/careers/jobs?source=careers',
    'https://www.telesat.com:443/careers/jobs/',
  ]) {
    if (telesat.detect({ name: 'Telesat', careers_url: url })?.url === LIST_URL) pass(`detect accepts ${url}`);
    else fail(`detect rejected ${url}`);
  }

  for (const bad of [
    'http://www.telesat.com/careers/jobs/',
    'https://telesat.com.evil.example/careers/jobs/',
    'https://evil-telesat.com/careers/jobs/',
    'https://www.telesat.evil.com/careers/jobs/',
    'not a url', '', null, 42, undefined,
  ]) {
    let hit;
    try { hit = telesat.detect({ name: 'Telesat', careers_url: bad }); }
    catch (err) { fail(`detect threw on ${JSON.stringify(bad)}: ${err.message}`); continue; }
    if (hit === null) pass(`detect returns null for ${JSON.stringify(bad)}`);
    else fail(`detect claimed ${JSON.stringify(bad)}: ${JSON.stringify(hit)}`);
  }
  if (telesat.detect(null) === null && telesat.detect({}) === null) pass('detect returns null for a null / empty entry');
  else fail('detect claimed a null / empty entry');

  // ── list page parsing ──
  const jobs = mod.parseTelesatListing(fixture('telesat-list.html'), 'Telesat');
  if (jobs.length === 2) pass('list parser keeps the 2 postings');
  else fail(`list parser returned ${jobs.length}: ${JSON.stringify(jobs.map((j) => j.title))}`);

  const rf = jobs.find((j) => j.title === 'Senior RF Engineer');
  if (rf
      && rf.url === 'https://www.telesat.com/careers/jobs/1024'
      && rf.company === 'Telesat'
      && rf.location === 'Ottawa, Canada'
      && rf.department === 'RF Engineering'
      && rf.listingIdentity?.ats_provider === 'telesat'
      && rf.listingIdentity?.board_slug === 'telesat'
      && rf.listingIdentity?.posting_id === '1024') {
    pass('a posting reads title, absolute url, company, location, department and listingIdentity');
  } else fail(`rf posting=${JSON.stringify(rf)}`);

  const gsi = jobs.find((j) => j.title === 'Ground Systems Intern');
  if (gsi && gsi.location === 'Global / Canada' && gsi.department === 'Ground Segment') pass('the second posting keeps location and department');
  else fail(`gsi posting=${JSON.stringify(gsi)}`);

  // buildTelesatJobUrl rejects unsafe ids
  try { mod.buildTelesatJobUrl('../../etc/passwd'); fail('buildTelesatJobUrl accepted a path-traversal id'); }
  catch (err) { pass('buildTelesatJobUrl rejects an unsafe id'); }

  // ── empty vs broken ──
  const empty = mod.parseTelesatListing('<html><body><a href="/">Home</a>www.telesat.com — no /careers/jobs/ anchors here</body></html>', 'Telesat');
  if (Array.isArray(empty) && empty.length === 0) pass('real listing page with no /careers/jobs/ anchors → [] (empty board)');
  else fail(`empty board=${JSON.stringify(empty)}`);

  const brokenCases = [
    ['an empty body', '', /empty careers page/],
    ['a non-string body', undefined, /empty careers page/],
    ['a different host', '<a href="/careers/jobs/1"><span class="large">Job</span></a>', /telesat marker/],
  ];
  for (const [label, html, re] of brokenCases) {
    let message = '';
    try { mod.parseTelesatListing(html, 'Telesat'); }
    catch (err) { message = err.message; }
    if (re.test(message)) pass(`${label} throws descriptively`);
    else fail(`${label}: got ${JSON.stringify(message)}`);
  }

  // ── fetch(): default path ──
  const calls = [];
  const fetched = await telesat.fetch(
    { name: 'Telesat', careers_url: LIST_URL },
    { fetchText: async (url, opts) => { calls.push({ url, opts }); return fixture('telesat-list.html'); } },
  );
  if (calls.length === 1 && calls[0].url === LIST_URL && calls[0].opts?.redirect === 'error'
      && fetched.length === 2 && fetched.every((job) => job.company === 'Telesat')) {
    pass('default fetch is one redirect-blocked list request');
  } else fail(`default fetch calls=${JSON.stringify(calls)}, jobs=${fetched.length}`);

} catch (err) {
  fail(`telesat threw: ${err.message}`);
}
