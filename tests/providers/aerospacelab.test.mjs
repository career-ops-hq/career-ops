// tests/providers/aerospacelab.test.mjs — offline contract coverage for the
// Aerospacelab single-company careers-page provider.
import { readFileSync } from 'fs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { pass, fail, ROOT } from '../helpers.mjs';

console.log('\nProvider — aerospacelab');

const fixture = (name) => readFileSync(join(ROOT, 'tests', 'fixtures', name), 'utf8');
const LIST_URL = 'https://www.aerospacelab.com/jobs';
const ALLOWED = 'https://www.aerospacelab.com';

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/aerospacelab.mjs')).href);
  const aerospacelab = mod.default;

  if (aerospacelab.id === 'aerospacelab') pass('aerospacelab.id is "aerospacelab"');
  else fail(`aerospacelab.id is ${JSON.stringify(aerospacelab.id)}`);

  // ── detect() ──
  const board = { name: 'Aerospacelab', careers_url: LIST_URL };
  if (aerospacelab.detect(board)?.url === LIST_URL) pass('detect claims the Aerospacelab careers URL');
  else fail(`detect(board) = ${JSON.stringify(aerospacelab.detect(board))}`);

  for (const url of [
    'https://www.aerospacelab.com/',
    'https://www.aerospacelab.com/jobs?source=careers',
    'https://www.aerospacelab.com:443/jobs',
  ]) {
    if (aerospacelab.detect({ name: 'Aerospacelab', careers_url: url })?.url === LIST_URL) pass(`detect accepts ${url}`);
    else fail(`detect rejected ${url}`);
  }

  for (const bad of [
    'http://www.aerospacelab.com/jobs',
    'https://aerospacelab.com.evil.example/jobs',
    'https://evil-aerospacelab.com/jobs',
    'https://www.aerospacelab.evil.com/jobs',
    'not a url', '', null, 42, undefined,
  ]) {
    let hit;
    try { hit = aerospacelab.detect({ name: 'Aerospacelab', careers_url: bad }); }
    catch (err) { fail(`detect threw on ${JSON.stringify(bad)}: ${err.message}`); continue; }
    if (hit === null) pass(`detect returns null for ${JSON.stringify(bad)}`);
    else fail(`detect claimed ${JSON.stringify(bad)}: ${JSON.stringify(hit)}`);
  }
  if (aerospacelab.detect(null) === null && aerospacelab.detect({}) === null) pass('detect returns null for a null / empty entry');
  else fail('detect claimed a null / empty entry');

  // ── list page parsing ──
  const jobs = mod.parseAerospacelabListing(fixture('aerospacelab-list.html'), 'Aerospacelab');
  if (jobs.length === 2) pass('list parser keeps the 2 postings');
  else fail(`list parser returned ${jobs.length}: ${JSON.stringify(jobs.map((j) => j.title))}`);

  const sat = jobs.find((j) => j.title === 'Satellite Operations Engineer');
  if (sat
      && sat.url === 'https://www.aerospacelab.com/jobs/detail/satellite-operations-engineer'
      && sat.company === 'Aerospacelab'
      && sat.location === 'Mont-Saint-Guibert, Belgium') {
    pass('a posting reads title, absolute url, company and location');
  } else fail(`sat posting=${JSON.stringify(sat)}`);

  const rf = jobs.find((j) => j.title === 'RF Design Intern');
  if (rf && rf.location === 'Mont-Saint-Guibert, Belgium') pass('the second posting keeps its location');
  else fail(`rf posting=${JSON.stringify(rf)}`);

  // ── empty vs broken ──
  const empty = mod.parseAerospacelabListing('<html><body><a href="/">Home</a>www.aerospacelab.com — no detail anchors here</body></html>', 'Aerospacelab');
  if (Array.isArray(empty) && empty.length === 0) pass('real listing page with no /jobs/detail/ anchors → [] (empty board)');
  else fail(`empty board=${JSON.stringify(empty)}`);

  const brokenCases = [
    ['an empty body', '', /empty careers page/],
    ['a non-string body', undefined, /empty careers page/],
    ['a different host', '<a href="/jobs/detail/x"><h3 class="x_wd_jobs_title">Job</h3></a>', /aerospacelab marker/],
  ];
  for (const [label, html, re] of brokenCases) {
    let message = '';
    try { mod.parseAerospacelabListing(html, 'Aerospacelab'); }
    catch (err) { message = err.message; }
    if (re.test(message)) pass(`${label} throws descriptively`);
    else fail(`${label}: got ${JSON.stringify(message)}`);
  }

  // Detail anchors exist but none parse (title class missing): markup change → throw.
  let brokenMessage = '';
  try {
    mod.parseAerospacelabListing('<html><body>www.aerospacelab.com <a href="/jobs/detail/x">Anchor without title</a></body></html>', 'Aerospacelab');
  }
  catch (err) { brokenMessage = err.message; }
  if (/markup change/.test(brokenMessage)) pass('detail links present but nothing parsed throws markup-change error');
  else fail(`markup change case: got ${JSON.stringify(brokenMessage)}`);

  // ── fetch(): default path ──
  const calls = [];
  const fetched = await aerospacelab.fetch(
    { name: 'Aerospacelab', careers_url: LIST_URL },
    { fetchText: async (url, opts) => { calls.push({ url, opts }); return fixture('aerospacelab-list.html'); } },
  );
  if (calls.length === 1 && calls[0].url === LIST_URL && calls[0].opts?.redirect === 'error'
      && fetched.length === 2 && fetched.every((job) => job.company === 'Aerospacelab')) {
    pass('default fetch is one redirect-blocked list request');
  } else fail(`default fetch calls=${JSON.stringify(calls)}, jobs=${fetched.length}`);

} catch (err) {
  fail(`aerospacelab threw: ${err.message}`);
}
