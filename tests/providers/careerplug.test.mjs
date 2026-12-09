// tests/providers/careerplug.test.mjs — offline contract coverage for the
// CareerPlug provider. Fictional board `acme-example` and postings only.
import { join } from 'path';
import { pathToFileURL } from 'url';
import { pass, fail, ROOT } from '../helpers.mjs';

console.log('\nProvider — careerplug');

const HOST = 'acme-example.careerplug.com';
const card = (id, title, loc = 'IL-Springfield-62701') =>
  `<div style="background-color: ;"><a aria-label="${title} in X" href="/jobs/${id}"><div class="row"><div class="job-title col-sm-7"><span class="name">${title}</span></div><div class="job-location col-md-3"> <div> <span class='job-row-title hidden-md hidden-lg'>Location:</span> ${loc} </div> </div><div class="job-type col-md-2"><div>Full Time</div></div></div></a></div>`;
const page = (cards) => `<!DOCTYPE html><html class="microsite jobs" id="cp-html"><body><div id="job_table">${cards.join('')}</div><a href="/jobs?locale=en-US">All</a><a href="/jobs/new?x=1">Not a posting</a></body></html>`;
const EMPTY = page([]);

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/careerplug.mjs')).href);
  const provider = mod.default;
  if (provider.id === 'careerplug') pass('careerplug.id is "careerplug"'); else fail(`wrong id ${provider.id}`);

  for (const url of [`https://${HOST}`, `https://${HOST}/jobs`, `https://${HOST}/jobs/3678060`, `https://${HOST}:8443/jobs?page=2`, 'https://ACME-Example.CareerPlug.com/']) {
    const hit = provider.detect({ name: 'A', careers_url: url });
    if (hit?.url === `https://${HOST}/jobs`) pass(`detect resolves ${url}`); else fail(`detect(${url}) = ${JSON.stringify(hit)}`);
  }
  if (provider.detect({ name: 'A', api: `https://${HOST}/jobs`, careers_url: 'https://other.example/' })?.url === `https://${HOST}/jobs`) pass('detect honours api: over careers_url'); else fail('api ignored');
  for (const bad of [`http://${HOST}/`, 'https://evil.example/', `https://${HOST}.evil.example/`, `https://${HOST}@evil.example/`, `https://user:pw@${HOST}/`, 'https://evil.example/acme-example.careerplug.com', 'https://acme-example-careerplug.com/', 'https://evilcareerplug.com/', 'https://careerplug.com/', 'https://www.careerplug.com/', 'not a url', '', null, 7]) {
    let hit;
    try { hit = provider.detect({ name: 'X', careers_url: bad }); } catch { fail(`detect threw on ${String(bad)}`); continue; }
    if (hit === null) pass(`detect rejects ${String(bad)}`); else fail(`detect accepted ${String(bad)}`);
  }
  for (const entry of [null, undefined, {}, 'x']) {
    let hit;
    try { hit = provider.detect(entry); } catch { fail('detect threw on an empty entry'); continue; }
    if (hit === null) pass(`detect(${JSON.stringify(entry)}) returns null`); else fail('claimed an empty entry');
  }

  // parseJobsPage
  const html = page([card(11, 'Line Cook &amp; Prep'), card(12, 'Manager', 'NJ-Fords-08863'), card(11, 'Duplicate'), card(13, '  ')]);
  const p = mod.parseJobsPage(html, HOST, 'Acme Example');
  if (p.jobs.length === 2 && p.rawLinks === 4) pass('keeps two cards; drops duplicate and blank-title cards; ignores /jobs/new and /jobs?locale links'); else fail(`p=${JSON.stringify(p)}`);
  const [a, b] = p.jobs;
  if (a.title === 'Line Cook & Prep') pass('entities in the title are decoded'); else fail(`title=${a.title}`);
  if (a.url === `https://${HOST}/jobs/11` && a.company === 'Acme Example' && a.location === 'IL-Springfield-62701' && b.location === 'NJ-Fords-08863' && !('postedAt' in a)) pass('url rebuilt on the board host; location read from the card; no date invented'); else fail(`a=${JSON.stringify(a)}`);
  if (mod.parseJobsPage(EMPTY, HOST, 'A').jobs.length === 0) pass('a CareerPlug page with no posting links is empty'); else fail('empty page');
  for (const [label, v] of [['a foreign page', '<html>hello</html>'], ['links without cards', `<html id="cp-html"><a href="/jobs/5"><div>no name span</div></a></html>`], ['a non-string', undefined]]) {
    try { mod.parseJobsPage(v, HOST, 'A'); fail(`${label} should throw`); } catch (e) { if (/^careerplug:/.test(e.message)) pass(`${label} throws a descriptive error`); else fail(`${label}: ${e.message}`); }
  }

  // fetch
  const pages = (n, per = 2) => Array.from({ length: n }, (_, k) => page(Array.from({ length: per }, (_, i) => card(1000 + k * per + i, `Role ${k * per + i}`))));
  const makeCtx = (list, over = {}) => {
    const calls = []; const delays = [];
    return {
      calls, delays,
      sleep: async (ms) => { delays.push(ms); },
      fetchText: async (url, opts) => {
        calls.push({ url, opts });
        const n = Number(new URL(url).searchParams.get('page') || 1);
        return n <= list.length ? list[n - 1] : EMPTY;
      },
      ...over,
    };
  };
  const entry = { name: 'Acme Example', careers_url: `https://${HOST}/jobs` };

  const c1 = makeCtx(pages(2));
  const r1 = await provider.fetch(entry, c1);
  if (r1.length === 4 && c1.calls.length === 3 && c1.calls[0].url === `https://${HOST}/jobs` && c1.calls[1].url === `https://${HOST}/jobs?page=2` && !r1.truncated) pass('walks ?page=N until an empty page ends the board'); else fail(`calls=${JSON.stringify(c1.calls.map((c) => c.url))}`);
  if (c1.delays.length === 2 && c1.calls.every((c) => c.opts?.redirect === 'error')) pass('pages after the first are paced; every request passes redirect:"error"'); else fail(`delays=${c1.delays.length}`);
  const repeatPage = page([card(1, 'A'), card(2, 'B')]);
  const rep = makeCtx([]);
  rep.fetchText = async (url, opts) => { rep.calls.push({ url, opts }); return repeatPage; }; // a source that clamps ?page=N to page 1
  const rr = await provider.fetch(entry, rep);
  if (rr.length === 2 && rep.calls.length === 2 && rr.truncated?.reason === 'repeated-page') pass('a repeated page (nothing new) stops the walk and marks the read incomplete'); else fail(`repeat calls=${rep.calls.length} t=${JSON.stringify(rr.truncated)}`);
  const pj = mod.parseJobsPage(page([card(1, 'A')]), HOST, 'A').jobs[0];
  if (pj.employmentType === 'full_time') pass('the job-type element maps to employmentType'); else fail(`employmentType=${pj.employmentType}`);
  if (!('employmentType' in mod.parseJobsPage(page([card(2, 'B').replace(/<div class="job-type[\s\S]*?<\/div><\/div>/, '')]), HOST, 'A').jobs[0])) pass('no employmentType when the card has no job-type'); else fail('invented type');
  const t0 = Date.now();
  const bomb = `<html id="cp-html"><body>${'<a href="/x'.repeat(60000)}`;
  let bombOut; try { bombOut = mod.parseJobsPage(bomb, HOST, 'A'); } catch (e) { bombOut = e; }
  if (Date.now() - t0 < 2000 && !(bombOut instanceof Error) && bombOut.jobs.length === 0) pass('a body of unclosed anchor openings is scanned in linear time'); else fail(`bomb took ${Date.now() - t0}ms`);
  const t1 = Date.now();
  const bomb2 = `<html id="cp-html"><body>${'<a href="/x'.repeat(60000)}>${card(5, 'Real')}`;
  let bomb2Out; try { bomb2Out = mod.parseJobsPage(bomb2, HOST, 'A'); } catch (e) { bomb2Out = e; }
  if (Date.now() - t1 < 2000 && !(bomb2Out instanceof Error) && bomb2Out.jobs.length === 1) pass('many unclosed openings followed by one ">" are scanned once, and the real card after it still parses'); else fail(`bomb2 took ${Date.now() - t1}ms ${bomb2Out?.message ?? ''}`);
  const upper = mod.parseJobsPage(`<html id="cp-html"><body><A HREF="/jobs/7"><span class="name">Q</span></A><A class="x" href='/jobs/8'><span class="name">R</span></a></body></html>`, HOST, 'A');
  if (upper.jobs.length === 2 && upper.jobs[1].url === `https://${HOST}/jobs/8`) pass('uppercase and mixed-case anchor tags are read'); else fail(`upper=${JSON.stringify(upper)}`);
  const single = mod.parseJobsPage(`<html id="cp-html"><body><a class="x" href='/jobs/7'><span class="name">Q</span></a></body></html>`, HOST, 'A');
  if (single.jobs.length === 1 && single.jobs[0].url === `https://${HOST}/jobs/7`) pass('single-quoted href on a card is read'); else fail('single quote');

  const endless = makeCtx(pages(300));
  const warn = []; const realErr = console.error; console.error = (...a) => warn.push(a.join(' '));
  let capped;
  try { capped = await provider.fetch({ ...entry, max_pages: 3 }, endless); } finally { console.error = realErr; }
  if (endless.calls.length === 3 && capped.truncated?.reason === 'page-cap' && warn.some((w) => /raise max_pages/.test(w))) pass('max_pages stops the walk, marks page-cap and warns'); else fail(`calls=${endless.calls.length} t=${JSON.stringify(capped.truncated)}`);
  const dflt = makeCtx(pages(300));
  console.error = () => {};
  try { await provider.fetch(entry, dflt); } finally { console.error = realErr; }
  if (dflt.calls.length === 50) pass('the module ceiling (50 pages) stops an endless source'); else fail(`default calls=${dflt.calls.length}`);
  const huge = makeCtx(pages(300));
  console.error = () => {};
  try { await provider.fetch({ ...entry, max_pages: 100000 }, huge); } finally { console.error = realErr; }
  if (huge.calls.length === 200) pass('a huge max_pages is clamped by MAX_PAGES_CAP (200)'); else fail(`huge calls=${huge.calls.length}`);

  // probe
  const probe = makeCtx(pages(5), { maxPages: 1 });
  await provider.fetch(entry, probe);
  if (probe.calls.length === 1) pass('probe: exactly one list request'); else fail(`probe calls=${probe.calls.length}`);
  class Sentinel extends Error {}
  try { await provider.fetch(entry, makeCtx(pages(5), { maxPages: 2, fetchText: async (url) => { if (url.includes('page=2')) throw new Sentinel('budget'); return pages(1)[0]; } })); fail('probe rejection swallowed'); } catch (e) { if (e instanceof Sentinel) pass('probe: a rejection propagates unwrapped'); else fail(`rewrapped: ${e.message}`); }

  // failure on page 2
  const w2 = []; console.error = (...a) => w2.push(a.join(' '));
  let rf;
  try { rf = await provider.fetch(entry, makeCtx([], { fetchText: async (url) => { if (url.includes('page=2')) throw Object.assign(new Error('HTTP 503'), { status: 503 }); return pages(1)[0]; } })); } finally { console.error = realErr; }
  if (rf.length === 2 && rf.truncated?.reason === 'fetch-error' && !w2.some((w) => /raise max_pages/.test(w))) pass('a failing page 2 keeps page 1, marks fetch-error and does not blame max_pages'); else fail(`rf=${rf.length} ${JSON.stringify(rf.truncated)}`);
  try { await provider.fetch(entry, makeCtx([], { fetchText: async () => { throw Object.assign(new Error('HTTP 500'), { status: 500 }); } })); fail('page 1 failure should throw'); } catch { pass('a failing page 1 throws'); }

  // empty vs broken
  if ((await provider.fetch(entry, makeCtx([EMPTY]))).length === 0) pass('fetch returns [] for an empty board'); else fail('empty board');
  try { await provider.fetch(entry, makeCtx(['<html>reshaped</html>'])); fail('foreign page should throw'); } catch (e) { if (/careerplug:/.test(e.message)) pass('fetch throws on a page that is not CareerPlug markup'); else fail(e.message); }

  for (const bad of ['https://evil.example/jobs', `http://${HOST}/jobs`, 'https://www.careerplug.com/']) {
    const g = makeCtx([EMPTY]);
    try { await provider.fetch({ name: 'X', careers_url: bad }, g); fail(`fetch accepted ${bad}`); } catch { if (g.calls.length === 0) pass(`guard rejects ${bad} before any request`); else fail('request made'); }
  }
} catch (e) { fail(`careerplug provider tests crashed: ${e.stack || e.message}`); }
