// tests/providers/hireclick.test.mjs — provider-contract tests for providers/hireclick.mjs.
// Fictional fixtures in the shape a HireClick board answers (checked live 2026-12-09).
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — hireclick');

const check = (cond, msg) => (cond ? pass(msg) : fail(msg));
const GUID = '9B27CA21-4D06-4051-9221-6E805C00E333';
const BOARD = `<html><form><input type="hidden" name="ctl00$x$hdnOrgGuid" id="hdnOrgGuid" value="${GUID}" /></form></html>`;
const listing = (rows) => JSON.stringify({ Settings: {}, JobList: rows });
const job = (n, over = {}) => ({ JobTitle: `Line Cook ${n}`, JobURL: `https://acme.hireclick.com/jb/line-cook-${n}/view/${n}`, JobCity: 'Springfield', JobDescriptionShort: 'teaser', ...over });
const ENTRY = { name: 'ExampleCo', careers_url: 'https://acme.hireclick.com' };
/** A two-step ctx: the board page, then the list (a JSON string holding JSON, as the live endpoint answers). */
const mk = (rows, log = [], board = BOARD) => ({
  sleep: async (ms) => { log.push({ sleep: ms }); },
  fetchText: async (url, opts) => { log.push({ url, opts }); return board; },
  fetchJson: async (url, opts) => { log.push({ url, opts }); return typeof rows === 'function' ? rows() : listing(rows); },
});

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/hireclick.mjs')).href);
  const p = mod.default;
  const { parseHireClickJobs } = mod;

  check(p.id === 'hireclick', 'hireclick.id is "hireclick"');

  check(p.detect({ careers_url: 'https://acme.hireclick.com/jobboard/jobboard.aspx' })?.url === 'https://acme.hireclick.com/jobboard/jobboard.aspx', 'detect() claims <tenant>.hireclick.com');
  check(p.detect({ api: 'https://acme-two.hireclick.com', careers_url: 'https://example.com' })?.url === 'https://acme-two.hireclick.com/jobboard/jobboard.aspx', 'detect() honours api:');
  for (const [label, e] of [
    ['other host', { careers_url: 'https://example.com/jobboard' }],
    ['suffix-spoofed host', { careers_url: 'https://acme.hireclick.com.evil.example/' }],
    ['path-spoofed host', { careers_url: 'https://evil.example/acme.hireclick.com/' }],
    ['apex host', { careers_url: 'https://hireclick.com/' }],
    ['non-https', { careers_url: 'http://acme.hireclick.com/' }],
    ['credentials', { careers_url: 'https://u:p@acme.hireclick.com/' }],
    ['malformed url', { careers_url: '::' }],
    ['null url', { careers_url: null }],
    ['number url', { careers_url: 7 }],
    ['missing entry', undefined],
  ]) check(p.detect(e) === null, `detect() returns null for ${label}`);

  // normalization, redirect:'error', crawl-delay
  const log = [];
  const rows = [
    job(1, { JobTitle: 'Server &amp; Host' }),
    job(2, { JobTitle: 'AplicaciÃ³n General' }),
    job(3, { JobURL: 'https://evil.example/jb/x/view/3' }),
    job(4, { JobURL: '/jb/relative/view/4' }),
    job(5, { JobTitle: '' }),
    job(6, { JobURL: null }),
  ];
  const jobs = await p.fetch(ENTRY, mk(rows, log));
  check(jobs.length === 3, `fetch keeps rows with a title and a tenant-host url (got ${jobs.length})`);
  check(jobs[0].title === 'Server & Host' && jobs[0].location === 'Springfield' && jobs[0].company === 'ExampleCo', 'row is normalized and the title entity decoded');
  check(jobs[1].title === 'Aplicación General', 'a UTF-8 title that arrives read as Latin-1 is repaired');
  check(jobs[2].url === 'https://acme.hireclick.com/jb/relative/view/4', 'a relative posting url is resolved against the tenant host');
  const reqs = log.filter((l) => l.url);
  check(reqs.length === 2 && reqs.every((r) => r.opts?.redirect === 'error'), 'both requests pass redirect: "error"');
  check(reqs[1].url === `https://acme.hireclick.com/api/Controllers/JobBoard/GetSettingsAndJobs?orgGUID=${GUID}`, 'the list is read with the GUID taken from the board page');
  check(log.some((l) => l.sleep === 10_000), 'the 10 s Crawl-delay is honoured between the two requests');
  const mixed = parseHireClickJobs({ JobList: [job(7, { JobTitle: 'MÃ¼nchen – Team' })] }, 'acme.hireclick.com', 'X');
  check(mixed[0].title === 'München – Team', 'only the mojibake sequence is repaired; an en dash elsewhere in the title is preserved');
  check(parseHireClickJobs({ JobList: [job(8, { JobTitle: 'Café – Ã©' })] }, 'acme.hireclick.com', 'X')[0].title === 'Café – é', 'clean accents stay, garbled ones are fixed');
  {
    const slog = [];
    let n = 0;
    const flaky = { ...mk(rows, slog), fetchJson: async () => { n++; if (n === 1) throw Object.assign(new Error('HTTP 503'), { status: 503 }); return listing(rows); } };
    await p.fetch(ENTRY, flaky);
    const waits = slog.filter((l) => l.sleep !== undefined).map((l) => l.sleep);
    check(n === 2 && waits.length >= 2 && waits.every((w) => w >= 10_000), `a retried request also waits the 10 s Crawl-delay (waits ${JSON.stringify(waits)})`);
  }
  {
    // a short Retry-After (1 s) must not undercut the 10 s Crawl-delay
    const slog = [];
    let n = 0;
    const limited = { ...mk(rows, slog), fetchJson: async () => { n++; if (n === 1) throw Object.assign(new Error('HTTP 503'), { status: 503, retryAfter: '1' }); return listing(rows); } };
    await p.fetch(ENTRY, limited);
    const waits = slog.filter((l) => l.sleep !== undefined).map((l) => l.sleep);
    check(n === 2 && waits.length >= 2 && waits.every((w) => w >= 10_000), `Retry-After: 1 is lifted to the 10 s Crawl-delay (waits ${JSON.stringify(waits)})`);
  }
  check(jobs.every((j) => j.listingIdentity === undefined && j.description === undefined), 'no listingIdentity (the id is only in the url) and no teaser description');

  // guard: nothing fetched for a bad entry
  {
    let n = 0;
    let err = null;
    const guard = { sleep: async () => {}, fetchText: async () => { n++; return ''; }, fetchJson: async () => { n++; return ''; } };
    try { await p.fetch({ name: 'X', careers_url: 'https://evil.example/' }, guard); } catch (e) { err = e; }
    check(err && n === 0, 'a foreign host throws before any request');
  }

  // empty vs broken
  check((await p.fetch(ENTRY, mk([]))).length === 0, 'present-and-empty JobList is an empty board');
  check((await p.fetch(ENTRY, mk(() => ({ Settings: {}, JobList: [] })))).length === 0, 'an already-parsed object body is accepted too');
  for (const [label, body] of [['{}', '{}'], ['JobList null', '{"JobList":null}'], ['JobList object', '{"JobList":{}}'], ['non-JSON string', 'oops'], ['null', null], ['a number', 7]]) {
    let err = null;
    try { await p.fetch(ENTRY, mk(() => body)); } catch (e) { err = e; }
    check(err && /^hireclick: unexpected response for ExampleCo/.test(err.message), `a list body of ${label} throws a descriptive error`);
  }
  for (const [label, html] of [['a page without the input', '<html>nothing</html>'], ['a malformed GUID', BOARD.replace(GUID, 'not-a-guid')]]) {
    let err = null;
    try { await p.fetch(ENTRY, mk([], [], html)); } catch (e) { err = e; }
    check(err && /no organisation GUID/.test(err.message), `${label} throws a descriptive error`);
  }
  let bad = null;
  try { parseHireClickJobs({ Settings: {} }, 'acme.hireclick.com', 'X'); } catch (e) { bad = e; }
  check(bad && bad.message.includes('got: [Settings]'), 'the error names the keys it got');

  // a transport error is not swallowed while probing
  const boom = new Error('HTTP 503');
  boom.status = 503;
  let seenErr = null;
  try { await p.fetch(ENTRY, { sleep: async () => {}, maxPages: 1, fetchText: async () => BOARD, fetchJson: async () => { throw boom; } }); } catch (e) { seenErr = e; }
  check(seenErr === boom, 'a ctx.fetchJson rejection propagates unwrapped while ctx.maxPages is set');
} catch (e) {
  fail(`hireclick provider tests crashed: ${e.message}`);
}
