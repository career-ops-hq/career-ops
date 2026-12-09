// tests/providers/hiringthing.test.mjs — offline contract coverage for the
// HiringThing provider. Fictional board `acme-example` and postings only.
import { join } from 'path';
import { pathToFileURL } from 'url';
import { pass, fail, ROOT } from '../helpers.mjs';

console.log('\nProvider — hiringthing');

const HOST = 'acme-example.hiringthing.com';
const job = (id, title, loc = 'Springfield, IL', slug = 'role') =>
  `<div class="job-container" data-job-id="${id}"><div class="job-content-header"><div class="job-headline"><a class="mobile-apply-link" href="/job/${id}/${slug}"><h2>${title}</h2></a><div class="job-location-and-category"><div class="job-location"> ${loc} </div></div></div></div><div class="job-description">Teaser with <a href="/job/999/other">a link</a></div></div>`;
const page = (jobs) => `<!DOCTYPE html><html><head><link rel="stylesheet" href="https://assets.applicant-tracking.com/x.css"></head><body><div class="jobs-list-container" data-testid="careers-job-list">${jobs.join('')}</div></body></html>`;
const EMPTY = page([]);

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/hiringthing.mjs')).href);
  const provider = mod.default;
  if (provider.id === 'hiringthing') pass('hiringthing.id is "hiringthing"'); else fail(`wrong id ${provider.id}`);

  for (const url of [`https://${HOST}`, `https://${HOST}/`, `https://${HOST}/job/1/role`, `https://${HOST}:8443/?x=1`, 'https://ACME-Example.HiringThing.com/']) {
    const hit = provider.detect({ name: 'A', careers_url: url });
    if (hit?.url === `https://${HOST}/`) pass(`detect resolves ${url}`); else fail(`detect(${url}) = ${JSON.stringify(hit)}`);
  }
  if (provider.detect({ name: 'A', api: `https://${HOST}/`, careers_url: 'https://other.example/' })?.url === `https://${HOST}/`) pass('detect honours api: over careers_url'); else fail('api ignored');
  for (const bad of [`http://${HOST}/`, 'https://evil.example/', `https://${HOST}.evil.example/`, `https://${HOST}@evil.example/`, `https://user:pw@${HOST}/`, 'https://evil.example/acme-example.hiringthing.com', 'https://acme-example-hiringthing.com/', 'https://evilhiringthing.com/', 'https://hiringthing.com/', 'https://www.hiringthing.com/', 'https://careers.acme-example.com/', 'not a url', '', null, 7]) {
    let hit;
    try { hit = provider.detect({ name: 'X', careers_url: bad }); } catch { fail(`detect threw on ${String(bad)}`); continue; }
    if (hit === null) pass(`detect rejects ${String(bad)}`); else fail(`detect accepted ${String(bad)}`);
  }
  for (const entry of [null, undefined, {}, 'x']) {
    let hit;
    try { hit = provider.detect(entry); } catch { fail('detect threw on an empty entry'); continue; }
    if (hit === null) pass(`detect(${JSON.stringify(entry)}) returns null`); else fail('claimed an empty entry');
  }

  const jobs = mod.parseCareersPage(page([job(11, 'Line Cook &amp; Prep', 'Springfield, IL', 'line-cook'), job(12, 'Manager', 'Remote'), job(11, 'Duplicate'), job(13, '  ')]), HOST, 'Acme Example');
  if (jobs.length === 2) pass('keeps two postings; drops duplicate and blank-title postings'); else fail(`jobs=${JSON.stringify(jobs)}`);
  const [a, b] = jobs;
  if (a.title === 'Line Cook & Prep') pass('entities in the title are decoded'); else fail(`title=${a.title}`);
  if (a.url === `https://${HOST}/job/11/line-cook` && a.company === 'Acme Example' && a.location === 'Springfield, IL' && b.location === 'Remote' && !('description' in a) && !('postedAt' in a)) pass('url rebuilt on the board host; the description teaser is not used as a description'); else fail(`a=${JSON.stringify(a)}`);
  const fb = mod.parseCareersPage(page([job(31, 'No payload id').replace(' data-job-id="31"', '')]), HOST, 'A');
  if (JSON.stringify(jobs[0].listingIdentity) === JSON.stringify({ ats_provider: 'hiringthing', board_slug: 'acme-example', posting_id: '11' }) && fb.length === 1 && !('listingIdentity' in fb[0])) pass('listingIdentity from data-job-id; none for a link-derived fallback id'); else fail(`identity=${JSON.stringify(jobs[0].listingIdentity)} fb=${JSON.stringify(fb)}`);
  const odd = mod.parseCareersPage(page([job(21, 'Odd slug', 'X', 'a b?c')]), HOST, 'A');
  if (odd.length === 1 && odd[0].url === `https://${HOST}/job/21`) pass('a host-controlled slug with unsafe characters is not copied into the url'); else fail(`odd=${JSON.stringify(odd)}`);
  if (mod.parseCareersPage(EMPTY, HOST, 'A').length === 0) pass('a HiringThing page with no postings is an empty board'); else fail('empty board');
  for (const [label, v] of [['a foreign page', '<html>hello</html>'], ['links without containers', '<html><link href="https://assets.applicant-tracking.com/x.css"><a href="/job/5/x">x</a></html>'], ['a non-string', null]]) {
    try { mod.parseCareersPage(v, HOST, 'A'); fail(`${label} should throw`); } catch (e) { if (/^hiringthing:/.test(e.message)) pass(`${label} throws a descriptive error`); else fail(`${label}: ${e.message}`); }
  }

  const makeCtx = (html, over = {}) => {
    const calls = [];
    return { calls, sleep: async () => {}, fetchText: async (url, opts) => { calls.push({ url, opts }); return html; }, ...over };
  };
  const entry = { name: 'Acme Example', careers_url: `https://${HOST}/` };
  const ctx = makeCtx(page([job(11, 'A'), job(12, 'B')]));
  const out = await provider.fetch(entry, ctx);
  if (out.length === 2 && ctx.calls.length === 1 && ctx.calls[0].url === `https://${HOST}/`) pass('a scan is exactly one request (no detail pages)'); else fail(`calls=${JSON.stringify(ctx.calls.map((c) => c.url))}`);
  if (ctx.calls.every((c) => c.opts?.redirect === 'error')) pass('every request passes redirect:"error"'); else fail('redirect not error');
  const probe = makeCtx(page([job(11, 'A')]), { maxPages: 1 });
  await provider.fetch(entry, probe);
  if (probe.calls.length === 1) pass('probe: one request'); else fail('probe extra requests');
  class Sentinel extends Error {}
  try { await provider.fetch(entry, makeCtx('', { maxPages: 1, fetchText: async () => { throw new Sentinel('budget'); } })); fail('probe rejection swallowed'); } catch (e) { if (e instanceof Sentinel) pass('probe: a rejection propagates unwrapped'); else fail(`rewrapped: ${e.message}`); }
  if ((await provider.fetch(entry, makeCtx(EMPTY))).length === 0) pass('fetch returns [] for an empty board'); else fail('empty board');
  try { await provider.fetch(entry, makeCtx('<html>reshaped</html>')); fail('foreign page should throw'); } catch (e) { if (/hiringthing:/.test(e.message)) pass('fetch throws on a page that is not HiringThing markup'); else fail(e.message); }
  for (const bad of ['https://evil.example/', `http://${HOST}/`, 'https://www.hiringthing.com/']) {
    const g = makeCtx(EMPTY);
    try { await provider.fetch({ name: 'X', careers_url: bad }, g); fail(`fetch accepted ${bad}`); } catch { if (g.calls.length === 0) pass(`guard rejects ${bad} before any request`); else fail('request made'); }
  }
} catch (e) { fail(`hiringthing provider tests crashed: ${e.stack || e.message}`); }
