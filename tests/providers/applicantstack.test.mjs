// tests/providers/applicantstack.test.mjs — offline contract coverage for the
// ApplicantStack provider. Fictional board `acme-example` and postings only.
import { join } from 'path';
import { pathToFileURL } from 'url';
import { pass, fail, ROOT } from '../helpers.mjs';

console.log('\nProvider — applicantstack');

const HOST = 'acme-example.applicantstack.com';
const row = (id, title, loc = 'Springfield, IL', dept = 'Engineering', href) =>
  `<tr class="oddrow"><td class=""><a href="${href ?? `https://${HOST}/x/detail/${id}`}">${title}</a></td><td class="">${loc}</td><td class="">${dept}</td></tr>`;
const page = (rows, pager = '') => `<!DOCTYPE html><html><head><link href="https://${HOST}/links/x.css"></head><body><table id="data-table" class="displaytable"><thead><tr><th>Title</th><th>Location</th><th>Department</th></tr></thead><tbody>${rows.join('')}</tbody></table>${pager}</body></html>`;
const pager = (a, b, n) => `<div class="tablepager">Showing ${a} - ${b} of ${n}</div>`;
const PAGE1 = page([
  row('a1', 'Line Technician &amp; Lead', 'Springfield, IL', 'Ops &amp; Support'),
  row('a2', 'Planner'),
  row('a1', 'Duplicate'),
  row('', 'No link', 'X', 'Y', 'https://evil.example/x/detail/zz'),
  row('a3', '   '),
  row('a4', 'Off-host link', 'X', 'Y', 'https://evil.example/x/detail/a4'),
], pager(1, 6, 5));
const EMPTY = `<!DOCTYPE html><html><head><link href="https://${HOST}/links/x.css"></head><body><p>No openings at this time.</p></body></html>`;

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/applicantstack.mjs')).href);
  const provider = mod.default;
  if (provider.id === 'applicantstack') pass('applicantstack.id is "applicantstack"'); else fail(`wrong id ${provider.id}`);

  for (const url of [`https://${HOST}`, `https://${HOST}/`, `https://${HOST}/x/openings`, `https://${HOST}/x/detail/a1`, `https://${HOST}:8443/x/openings?pge=2`, 'https://ACME-Example.ApplicantStack.com/']) {
    const hit = provider.detect({ name: 'A', careers_url: url });
    if (hit?.url === `https://${HOST}/x/openings`) pass(`detect resolves ${url}`); else fail(`detect(${url}) = ${JSON.stringify(hit)}`);
  }
  if (provider.detect({ name: 'A', api: `https://${HOST}/x/openings`, careers_url: 'https://other.example/' })?.url === `https://${HOST}/x/openings`) pass('detect honours api: over careers_url'); else fail('api ignored');
  for (const bad of [`http://${HOST}/`, 'https://evil.example/', `https://${HOST}.evil.example/`, `https://${HOST}@evil.example/`, `https://user:pw@${HOST}/`, 'https://evil.example/acme-example.applicantstack.com/', 'https://acme-example-applicantstack.com/', 'https://evilapplicantstack.com/', 'https://applicantstack.com/', 'https://www.applicantstack.com/', 'not a url', '', null, 7]) {
    let hit;
    try { hit = provider.detect({ name: 'X', careers_url: bad }); } catch (e) { fail(`detect threw on ${String(bad)}`); continue; }
    if (hit === null) pass(`detect rejects ${String(bad)}`); else fail(`detect accepted ${String(bad)}`);
  }
  for (const entry of [null, undefined, {}, 'x']) {
    let hit;
    try { hit = provider.detect(entry); } catch { fail('detect threw on an empty entry'); continue; }
    if (hit === null) pass(`detect(${JSON.stringify(entry)}) returns null`); else fail('claimed an empty entry');
  }

  // parseOpeningsPage
  const p1 = mod.parseOpeningsPage(PAGE1, HOST, 'Acme Example');
  if (p1.jobs.length === 2 && p1.rawRows === 6 && p1.total === 5) pass('keeps two rows; drops duplicate, off-host link, missing link and blank title; reads the pager total');
  else fail(`p1=${JSON.stringify(p1)}`);
  const [j1, j2] = p1.jobs;
  if (j1.title === 'Line Technician & Lead' && j1.department === 'Ops & Support') pass('entities in title and department are decoded'); else fail(`j1=${JSON.stringify(j1)}`);
  if (j1.url === `https://${HOST}/x/detail/a1` && j1.company === 'Acme Example' && j1.location === 'Springfield, IL' && !('postedAt' in j2) && !('description' in j2)) pass('url rebuilt on the board host; no date or description invented'); else fail(`row=${JSON.stringify(j1)}`);
  if (mod.parseOpeningsPage(EMPTY, HOST, 'A').jobs.length === 0 && mod.parseOpeningsPage(page([]), HOST, 'A').jobs.length === 0) pass('a board page with no table, or an empty table, is an empty board'); else fail('empty board');
  for (const [label, html] of [['a foreign page', '<html><body>hello</body></html>'], ['a non-string', null], ['rows without detail links', page(['<tr><td>No link</td><td>X</td><td>Y</td></tr>'])]]) {
    try { mod.parseOpeningsPage(html, HOST, 'A'); fail(`${label} should throw`); } catch (e) {
      if (/^applicantstack:/.test(e.message)) pass(`${label} throws a descriptive error`); else fail(`${label}: ${e.message}`);
    }
  }

  // fetch
  const makeCtx = (pages, over = {}) => {
    const calls = []; const delays = [];
    return {
      calls, delays,
      sleep: async (ms) => { delays.push(ms); },
      fetchText: async (url, opts) => {
        calls.push({ url, opts });
        const n = Number(new URL(url).searchParams.get('pge') || 1);
        const v = pages[Math.min(n, pages.length) - 1];
        if (v instanceof Error) throw v;
        return v;
      },
      ...over,
    };
  };
  const entry = { name: 'Acme Example', careers_url: `https://${HOST}/x/openings` };
  const full = (start, n, total) => page(Array.from({ length: n }, (_, i) => row(`p${start + i}`, `Role ${start + i}`)), pager(start, start + n - 1, total));

  const one = makeCtx([full(1, 3, 3)]);
  const r1 = await provider.fetch(entry, one);
  if (r1.length === 3 && one.calls.length === 1 && one.calls[0].url === `https://${HOST}/x/openings` && !r1.truncated) pass('one page whose pager total is reached ends the walk');
  else fail(`calls=${JSON.stringify(one.calls.map((c) => c.url))}`);

  const two = makeCtx([full(1, 3, 5), full(4, 2, 5)]);
  const r2 = await provider.fetch(entry, two);
  if (r2.length === 5 && two.calls.length === 2 && two.calls[1].url === `https://${HOST}/x/openings?pge=2`) pass('walks ?pge=N until the pager total is reached'); else fail(`calls=${JSON.stringify(two.calls.map((c) => c.url))}`);
  if (two.delays.length === 1 && two.delays[0] === 5000) pass('honours the 5 s Crawl-delay between pages and none before page 1'); else fail(`delays=${JSON.stringify(two.delays)}`);
  if (two.calls.every((c) => c.opts?.redirect === 'error')) pass('every request passes redirect:"error"'); else fail('redirect not error');

  const clampPage = page([row('p1', 'Role 1'), row('p2', 'Role 2')]); // no pager: every page returns the same rows
  const clamp = makeCtx([clampPage]);
  const rc = await provider.fetch(entry, clamp);
  if (rc.length === 2 && clamp.calls.length === 2) pass('with no pager total, a page with nothing new ends the walk'); else fail(`clamp calls=${clamp.calls.length}`);

  // a repeated intermediate page must not end the walk while the pager total is not reached
  const rep = makeCtx([full(1, 2, 4), full(1, 2, 4), full(3, 2, 4)]);
  const rr = await provider.fetch(entry, rep);
  if (rr.length === 4 && rep.calls.length === 3 && !rr.truncated) pass('a repeated page followed by new postings is still read until the pager total'); else fail(`rep calls=${rep.calls.length} n=${rr.length}`);

  // detail links but the data-table id changed: markup change, not an empty board
  try { mod.parseOpeningsPage(`<html><link href="https://${HOST}/x.css"><body><table id="renamed"><tr><td><a href="/x/detail/a1">A</a></td></tr></table></body></html>`, HOST, 'A'); fail('renamed table should throw'); } catch (e) {
    if (/^applicantstack:.*markup changed/.test(e.message)) pass('detail links without the data-table throw'); else fail(e.message);
  }

  // page cap: DEFAULT_MAX_PAGES and max_pages, source keeps claiming more
  const endless = () => Array.from({ length: 130 }, (_, i) => full(i * 2 + 1, 2, 9999));
  const cap = makeCtx(endless());
  const rcap = await provider.fetch({ ...entry, max_pages: 3 }, cap);
  if (cap.calls.length === 3 && rcap.length === 6 && rcap.truncated?.reason === 'page-cap') pass('max_pages stops the walk and marks the board truncated (page-cap)'); else fail(`cap calls=${cap.calls.length} t=${JSON.stringify(rcap.truncated)}`);
  const dflt = makeCtx(endless());
  const warn = []; const realErr = console.error; console.error = (...a) => warn.push(a.join(' '));
  try { await provider.fetch(entry, dflt); } finally { console.error = realErr; }
  if (dflt.calls.length === 20 && warn.some((w) => /raise max_pages/.test(w))) pass('the module ceiling (20 pages) stops an endless source and warns'); else fail(`default calls=${dflt.calls.length}`);
  const huge = makeCtx(endless());
  await provider.fetch({ ...entry, max_pages: 100000 }, huge);
  if (huge.calls.length === 100) pass('a huge max_pages is clamped by MAX_PAGES_CAP (100)'); else fail(`huge calls=${huge.calls.length}`);

  // probe
  const probe = makeCtx(endless(), { maxPages: 1 });
  await provider.fetch(entry, probe);
  if (probe.calls.length === 1) pass('probe: exactly one list request'); else fail(`probe calls=${probe.calls.length}`);
  class Sentinel extends Error {}
  const pb = makeCtx([full(1, 3, 9)], { maxPages: 2, fetchText: async (url) => { if (url.includes('pge=2')) throw new Sentinel('budget'); return full(1, 3, 9); } });
  try { await provider.fetch(entry, pb); fail('probe rejection swallowed'); } catch (e) { if (e instanceof Sentinel) pass('probe: a rejection propagates unwrapped'); else fail(`rewrapped: ${e.message}`); }

  // failure on page 2 (real scan): keep page 1, mark fetch-error, no "raise max_pages" warning
  const w2 = []; console.error = (...a) => w2.push(a.join(' '));
  let rf;
  try { rf = await provider.fetch(entry, makeCtx([full(1, 3, 9), Object.assign(new Error('HTTP 503'), { status: 503 })], { fetchText: async (url) => { if (url.includes('pge=2')) throw Object.assign(new Error('HTTP 503'), { status: 503 }); return full(1, 3, 9); } })); } finally { console.error = realErr; }
  if (rf.length === 3 && rf.truncated?.reason === 'fetch-error' && !w2.some((w) => /raise max_pages/.test(w))) pass('a failing page 2 keeps page 1, marks fetch-error and does not blame max_pages'); else fail(`rf=${rf.length} ${JSON.stringify(rf.truncated)} ${JSON.stringify(w2)}`);
  try { await provider.fetch(entry, makeCtx([], { fetchText: async () => { throw Object.assign(new Error('HTTP 500'), { status: 500 }); } })); fail('page 1 failure should throw'); } catch { pass('a failing page 1 throws'); }

  // empty vs broken
  if ((await provider.fetch(entry, makeCtx([EMPTY]))).length === 0) pass('fetch returns [] for an empty board'); else fail('empty board');
  try { await provider.fetch(entry, makeCtx(['<html>reshaped</html>'])); fail('foreign page should throw'); } catch (e) { if (/applicantstack:/.test(e.message)) pass('fetch throws on a page that is not ApplicantStack markup'); else fail(e.message); }

  // guard before any request
  for (const bad of ['https://evil.example/x/openings', `http://${HOST}/`, 'https://www.applicantstack.com/']) {
    const g = makeCtx([EMPTY]);
    try { await provider.fetch({ name: 'X', careers_url: bad }, g); fail(`fetch accepted ${bad}`); } catch { if (g.calls.length === 0) pass(`guard rejects ${bad} before any request`); else fail('request made'); }
  }
} catch (e) { fail(`applicantstack provider tests crashed: ${e.stack || e.message}`); }
