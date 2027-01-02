// tests/providers/joinup.test.mjs — direct provider-contract tests (PR #825).
// joinup.ch server-renders the newest jobs into the React Server Components
// payload of /jobs (self.__next_f.push script chunks), so the parser must fail
// CLOSED on a missing or unparseable payload: a silent zero would look like an
// empty board and quietly drop the source from every scan. Also covers
// hostname-anchored detection and redirect:'error'.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — joinup');

// Build a page the way Next writes it: the flight text is cut into chunks and
// each chunk is one JSON string literal inside a self.__next_f.push call.
const flightPage = (jobs, cut = 90) => {
  const flight = `1f:["$","$L29",null,{"state":{"queries":[{"state":{"data":{"json":{"pages":[${JSON.stringify(jobs)}],"pageParams":[null]}}}}]}}]\n`;
  const chunks = [];
  for (let i = 0; i < flight.length; i += cut) chunks.push(flight.slice(i, i + cut));
  return `<html><body>${chunks.map(c => `<script>self.__next_f.push([1,${JSON.stringify(c)}])</script>`).join('')}</body></html>`;
};
const ID = '2a141dbd-5b9a-4aec-8a9f-e34d5089b24d';

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/joinup.mjs')).href);
  const joinup = mod.default;

  if (joinup.id === 'joinup') pass('joinup.id is "joinup"');
  else fail(`joinup.id is ${JSON.stringify(joinup.id)}`);

  if (joinup.detect({ name: 'J', careers_url: 'https://joinup.ch/jobs' })?.url === 'https://joinup.ch/jobs'
      && joinup.detect({ name: 'J', careers_url: 'https://joinup.ch/browse/jobs' })?.url === 'https://joinup.ch/jobs') {
    pass('joinup.detect() claims a joinup.ch careers_url and fetches /jobs');
  } else {
    fail('joinup.detect() should claim joinup.ch and fetch https://joinup.ch/jobs');
  }

  // SSRF: path-spoofed / off-host careers_url must not be detected as joinup.
  if (joinup.detect({ name: 'Spoof', careers_url: 'https://evil.example/joinup.ch' }) === null
      && joinup.detect({ name: 'Other', careers_url: 'https://example.com/jobs' }) === null) {
    pass('joinup.detect() rejects path-spoofed / off-host URLs (SSRF)');
  } else {
    fail('joinup.detect() must only claim the joinup.ch hostname');
  }

  const job = { id: ID, title: 'Head of "Finance" [CH]', locationLabel: 'Zurich, Switzerland', workMode: 'hybrid', publishedAt: '2026-01-02T10:00:00.000Z', company: 'Acme', startupSlug: 'acme' };
  const bad = [{ id: 'not-a-uuid', title: 'Spoofed', company: 'X' }, { id: '60da212f-6a83-4ac9-bf3c-2277e7327a99', title: '  ', company: 'Y' }, 7, null];
  let opts = null;
  const jobs = await joinup.fetch({ name: 'J' }, {
    fetchText: async (url, o) => { opts = { url, ...o }; return flightPage([job, ...bad]); },
  });
  if (opts?.redirect === 'error' && opts.url === 'https://joinup.ch/jobs') pass('joinup.fetch() reads /jobs with redirect:"error"');
  else fail(`joinup.fetch() request = ${JSON.stringify(opts)}`);
  if (jobs.length === 1 && jobs[0].url === `https://joinup.ch/jobs/${ID}` && jobs[0].company === 'Acme' && jobs[0].title === 'Head of "Finance" [CH]') {
    pass('joinup.fetch() maps a payload job to a job and drops rows without a valid id or title');
  } else {
    fail(`joinup.fetch() rows = ${JSON.stringify(jobs)}`);
  }
  if (jobs[0]?.location === 'Zurich, Switzerland' && jobs[0]?.postedAt === Date.parse('2026-01-02T10:00:00.000Z')) {
    pass('joinup.fetch() maps locationLabel and an ISO publishedAt');
  } else {
    fail(`joinup.fetch() location/postedAt = ${JSON.stringify(jobs[0])}`);
  }

  // A job object cut across several script chunks is still read whole.
  const many = Array.from({ length: 5 }, (_, i) => ({ ...job, id: `00000000-0000-4000-8000-00000000000${i}`, title: `Role ${i}` }));
  const small = await joinup.fetch({ name: 'J' }, { fetchText: async () => flightPage(many, 37) });
  if (small.length === 5 && small[4].title === 'Role 4') pass('joinup.fetch() joins jobs split across payload chunks');
  else fail(`joinup.fetch() chunked rows = ${small.length}`);

  // A malformed payload chunk is an error, not silently dropped.
  let badChunkErr = null;
  try {
    await joinup.fetch({ name: 'J' }, { fetchText: async () => `${flightPage([job])}<script>self.__next_f.push([1,"bad \\q escape"])</script>` });
  } catch (err) { badChunkErr = err; }
  if (badChunkErr && /payload chunk/.test(badChunkErr.message)) pass('joinup.fetch() rejects a malformed payload chunk');
  else fail(`joinup.fetch() malformed chunk = ${badChunkErr?.message}`);

  // A full first page is reported as partial; a short page is not.
  const full = Array.from({ length: 20 }, (_, i) => ({ ...job, id: `00000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`, title: `Full ${i}` }));
  const fullRead = await joinup.fetch({ name: 'J' }, { fetchText: async () => flightPage(full, 1000) });
  if (fullRead.length === 20 && fullRead.truncated?.reason === 'first-page-only' && !small.truncated) {
    pass('joinup.fetch() marks a full first page as partial and a short page as complete');
  } else {
    fail(`joinup.fetch() truncation = ${JSON.stringify(fullRead.truncated)} / ${JSON.stringify(small.truncated)}`);
  }

  // The error prefix names the entry, falls back without one, and keeps "$" literal.
  for (const [name, expected] of [['A$&B', 'joinup: A$&B: '], [undefined, 'joinup: jobs page']]) {
    let msg = '';
    try { await joinup.fetch({ name }, { fetchText: async () => '<html></html>' }); } catch (e) { msg = e.message; }
    if (msg.startsWith(expected) && !msg.includes('undefined')) pass(`joinup.fetch() error prefix for ${name === undefined ? 'no name' : name}`);
    else fail(`joinup.fetch() error prefix = ${msg}`);
  }

  // Missing payload fails closed (throws, not silent zero).
  let threw = false;
  try {
    await joinup.fetch({ name: 'J' }, { fetchText: async () => '<html>no data here</html>' });
  } catch (e) { threw = /"pages"/.test(e.message); }
  if (threw) pass('joinup.fetch() throws on a page with no jobs payload (fails closed)');
  else fail('joinup.fetch() should throw when the payload is absent');

  // A jobs list that is cut off or not JSON must also fail closed.
  let cut = false;
  try {
    await joinup.fetch({ name: 'J' }, { fetchText: async () => `<script>self.__next_f.push([1,${JSON.stringify('x:{"pages":[[{"id":"a","title":')}])</script>` });
  } catch (e) { cut = /cut off/.test(e.message); }
  if (cut) pass('joinup.fetch() throws on a truncated jobs list (fails closed)');
  else fail('joinup.fetch() should throw on a truncated jobs list');

  let badJson = false;
  try {
    await joinup.fetch({ name: 'J' }, { fetchText: async () => `<script>self.__next_f.push([1,${JSON.stringify('x:{"pages":[[{oops,,}]]')}])</script>` });
  } catch (e) { badJson = /failed to parse/.test(e.message); }
  if (badJson) pass('joinup.fetch() throws on an unparseable jobs list (fails closed)');
  else fail('joinup.fetch() should throw when the jobs list is not JSON');

  // A structurally valid payload with no jobs is a genuinely empty board.
  const empty = await joinup.fetch({ name: 'J' }, { fetchText: async () => flightPage([]) });
  if (Array.isArray(empty) && empty.length === 0) pass('joinup.fetch() returns [] for an empty board');
  else fail(`joinup.fetch() empty board = ${JSON.stringify(empty)}`);
} catch (e) {
  fail(`joinup provider tests crashed: ${e.message}`);
}
