// tests/providers/gomspace.test.mjs — offline contract coverage for the GomSpace
// single-company open-positions provider (HR-On ATS postings).
import { readFileSync } from 'fs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { pass, fail, ROOT } from '../helpers.mjs';

console.log('\nProvider — gomspace');

const fixture = (name) => readFileSync(join(ROOT, 'tests', 'fixtures', name), 'utf8');
const LIST_URL = 'https://gomspace.com/open-positions/';
const ALLOWED_LISTING = 'https://gomspace.com';

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/gomspace.mjs')).href);
  const gomspace = mod.default;

  if (gomspace.id === 'gomspace') pass('gomspace.id is "gomspace"');
  else fail(`gomspace.id is ${JSON.stringify(gomspace.id)}`);

  // ── detect() ──
  const board = { name: 'GomSpace', careers_url: LIST_URL };
  if (gomspace.detect(board)?.url === LIST_URL) pass('detect claims the GomSpace open-positions URL');
  else fail(`detect(board) = ${JSON.stringify(gomspace.detect(board))}`);

  for (const url of [
    'https://gomspace.com/',
    'https://gomspace.com/open-positions?source=careers',
    'https://gomspace.com:443/open-positions/',
  ]) {
    if (gomspace.detect({ name: 'GomSpace', careers_url: url })?.url === LIST_URL) pass(`detect accepts ${url}`);
    else fail(`detect rejected ${url}`);
  }

  for (const bad of [
    'http://gomspace.com/open-positions/',
    'https://gomspace.com.evil.example/open-positions/',
    'https://evil-gomspace.com/open-positions/',
    'https://www.gomspace.evil.com/open-positions/',
    'not a url', '', null, 42, undefined,
  ]) {
    let hit;
    try { hit = gomspace.detect({ name: 'GomSpace', careers_url: bad }); }
    catch (err) { fail(`detect threw on ${JSON.stringify(bad)}: ${err.message}`); continue; }
    if (hit === null) pass(`detect returns null for ${JSON.stringify(bad)}`);
    else fail(`detect claimed ${JSON.stringify(bad)}: ${JSON.stringify(hit)}`);
  }
  if (gomspace.detect(null) === null && gomspace.detect({}) === null) pass('detect returns null for a null / empty entry');
  else fail('detect claimed a null / empty entry');

  // ── list page parsing ──
  const jobs = mod.parseGomspaceListing(fixture('gomspace-list.html'), 'GomSpace');
  if (jobs.length === 3) pass('list parser keeps the 3 postings');
  else fail(`list parser returned ${jobs.length}: ${JSON.stringify(jobs.map((j) => j.title))}`);

  const rf = jobs.find((j) => j.title === 'Senior RF Engineer (Aalborg)');
  if (rf
      && rf.url === 'https://gomspace.hr-on.com/show-job/12345'
      && rf.company === 'GomSpace'
      && rf.location === 'Aalborg, Denmark'
      && rf.department === 'Nanosatellite Systems'
      && rf.listingIdentity?.ats_provider === 'gomspace'
      && rf.listingIdentity?.board_slug === 'gomspace'
      && rf.listingIdentity?.posting_id === '12345') {
    pass('a posting reads title, HR-On url, company, location, department and listingIdentity');
  } else fail(`rf posting=${JSON.stringify(rf)}`);

  const sw = jobs.find((j) => j.title === 'Software Intern (Luxembourg)');
  if (sw && sw.location === 'Luxembourg') pass('a Luxembourg title resolves to Luxembourg');
  else fail(`sw posting=${JSON.stringify(sw)}`);

  const sys = jobs.find((j) => j.title === 'Systems Engineer (DK/LU)');
  if (sys && sys.location === 'Denmark / Luxembourg') pass('a DK/LU title resolves to Denmark / Luxembourg');
  else fail(`sys posting=${JSON.stringify(sys)}`);

  // the SEE prefix is stripped
  if (jobs.every((job) => !/^SEE\s/i.test(job.title))) pass('all titles have the SEE prefix stripped');
  else fail('a title kept the SEE prefix');

  // assertGomspaceUrl rejects the wrong host for detail URLs
  try { mod.assertGomspaceUrl('https://gomspace.hr-on.com/show-job/1', 'detail'); pass('assertGomspaceUrl accepts a detail host URL'); }
  catch (err) { fail(`assertGomspaceUrl rejected a valid detail URL: ${err.message}`); }
  try { mod.assertGomspaceUrl('https://gomspace.evil.com/x', 'detail'); fail('assertGomspaceUrl accepted a foreign detail host'); }
  catch (err) { pass('assertGomspaceUrl rejects a foreign detail host'); }

  // ── empty vs broken ──
  const empty = mod.parseGomspaceListing('<html><body><a href="/">Home</a>gomspace.com — no hr-on anchors here</body></html>', 'GomSpace');
  if (Array.isArray(empty) && empty.length === 0) pass('real listing page with no hr-on anchors → [] (empty board)');
  else fail(`empty board=${JSON.stringify(empty)}`);

  const brokenCases = [
    ['an empty body', '', /empty open-positions page/],
    ['a non-string body', undefined, /empty open-positions page/],
    ['a different host', '<a href="https://other.example/show-job/1">Job</a>', /gomspace marker/],
  ];
  for (const [label, html, re] of brokenCases) {
    let message = '';
    try { mod.parseGomspaceListing(html, 'GomSpace'); }
    catch (err) { message = err.message; }
    if (re.test(message)) pass(`${label} throws descriptively`);
    else fail(`${label}: got ${JSON.stringify(message)}`);
  }

  // seen.add after title validation: a dup URL with a bad title must not block
  // the same URL with a good title later.
  const dupHtml =
    '<html><body>' +
    '<a href="https://gomspace.hr-on.com/show-job/12345"></a>' +
    '<a href="https://gomspace.hr-on.com/show-job/12345"><h2>Senior RF Engineer</h2></a>' +
    '</body></html>';
  const dupJobs = mod.parseGomspaceListing(dupHtml, 'GomSpace');
  if (dupJobs.length === 1 && dupJobs[0].title === 'Senior RF Engineer') pass('dup URL with bad title then good title keeps the good one');
  else fail(`dup URL case: ${JSON.stringify(dupJobs.map((j) => j.title))}`);

  // hr-on posting links present but none matched regex → throw markup change.
  let badReMessage = '';
  try { mod.parseGomspaceListing('<html><body>gomspace.com <a href=https://gomspace.hr-on.com/show-job/1>Job</a></body></html>', 'GomSpace'); }
  catch (err) { badReMessage = err.message; }
  if (/markup change/.test(badReMessage)) pass('hr-on links present but none parsed throws markup-change error');
  else fail(`hr-on markup change case: got ${JSON.stringify(badReMessage)}`);

  // ── fetch(): default path ──
  const calls = [];
  const fetched = await gomspace.fetch(
    { name: 'GomSpace', careers_url: LIST_URL },
    { fetchText: async (url, opts) => { calls.push({ url, opts }); return fixture('gomspace-list.html'); } },
  );
  if (calls.length === 1 && calls[0].url === LIST_URL && calls[0].opts?.redirect === 'error'
      && fetched.length === 3 && fetched.every((job) => job.company === 'GomSpace')) {
    pass('default fetch is one redirect-blocked list request');
  } else fail(`default fetch calls=${JSON.stringify(calls)}, jobs=${fetched.length}`);

} catch (err) {
  fail(`gomspace threw: ${err.message}`);
}
