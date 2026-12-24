// tests/providers/appone.test.mjs — offline contract coverage for the AppOne
// provider. Fictional board `acme-example` and fictional postings only.
import { join } from 'path';
import { pathToFileURL } from 'url';
import { pass, fail, ROOT } from '../helpers.mjs';

console.log('\nProvider — appone');

const API = 'https://jobs.appone.com/api/portal/v1/companyjobposts/acme-example';
const body = () => ({
  companyName: 'Acme Example',
  jobPosts: [
    { jobPostUrl: 'https://evil.example/x', jobPostId: 'aaaa1111', jobTitle: 'Line Technician &amp; Lead', jobType: 'Full Time', location: 'Springfield, IL', datePosted: '2026-10-30T18:42:16.3046972Z' },
    { jobPostId: 'bbbb2222', jobTitle: 'Planner', location: 'Remote', datePosted: 'not a date' },
    { jobPostId: 'aaaa1111', jobTitle: 'Duplicate id' },
    { jobPostId: 'cccc3333', jobTitle: '   ' },
    { jobTitle: 'No id' },
    { jobPostId: '\uD800bad', jobTitle: 'Lone surrogate id' },
    { jobPostId: ' padded ', jobTitle: 'Padded id' },
    null,
  ],
});

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/appone.mjs')).href);
  const provider = mod.default;

  if (provider.id === 'appone') pass('appone.id is "appone"'); else fail(`wrong id ${provider.id}`);

  // detect
  for (const url of ['https://jobs.appone.com/acme-example', 'https://jobs.appone.com/acme-example/', 'https://jobs.appone.com:8443/acme-example?x=1', 'https://JOBS.appone.com/acme-example']) {
    const hit = provider.detect({ name: 'Acme', careers_url: url });
    if (hit?.url === 'https://jobs.appone.com/acme-example') pass(`detect resolves ${url}`);
    else fail(`detect(${url}) = ${JSON.stringify(hit)}`);
  }
  if (provider.detect({ name: 'A', api: 'https://jobs.appone.com/acme-example', careers_url: 'https://other.example/' })?.url === 'https://jobs.appone.com/acme-example') pass('detect honours api: over careers_url');
  else fail('detect ignored api:');
  for (const bad of ['http://jobs.appone.com/acme-example', 'https://evil.example/acme-example', 'https://jobs.appone.com.evil.example/acme-example', 'https://jobs.appone.com@evil.example/acme-example', 'https://user:pw@jobs.appone.com/acme-example', 'https://apply.appone.com/job/aaaa1111', 'https://www.appone.com/', 'https://jobs.appone.com/', 'https://jobs.appone.com/api/portal/v1/companyjobposts/x', 'https://jobs.appone.com/job/abc', 'not a url', '', null, 7]) {
    let hit;
    try { hit = provider.detect({ name: 'X', careers_url: bad }); } catch (e) { fail(`detect threw on ${String(bad)}: ${e.message}`); continue; }
    if (hit === null) pass(`detect rejects ${String(bad)}`); else fail(`detect accepted ${String(bad)}`);
  }
  for (const entry of [null, undefined, {}, 'x']) {
    let hit;
    try { hit = provider.detect(entry); } catch (e) { fail(`detect(${JSON.stringify(entry)}) threw`); continue; }
    if (hit === null) pass(`detect(${JSON.stringify(entry)}) returns null`); else fail('detect claimed an empty entry');
  }

  // parse
  const jobs = mod.parseAppOneResponse(body(), 'acme-example', 'Acme Example');
  if (jobs.length === 3 && jobs.map((j) => j.url.split('/').pop()).join() === 'aaaa1111,bbbb2222,padded') pass('keeps three postings; drops duplicate, blank title, missing id, lone-surrogate id and null rows');
  else fail(`rows: ${JSON.stringify(jobs.map((j) => j.url))}`);
  const [a, b] = jobs;
  if (a.title === 'Line Technician & Lead') pass('entities in the title are decoded'); else fail(`title=${a.title}`);
  if (a.url === 'https://apply.appone.com/job/aaaa1111' && a.company === 'Acme Example' && a.location === 'Springfield, IL' && a.postedAt === Date.parse('2026-10-30T18:42:16.3046972Z')) pass('url is rebuilt from the id (the payload URL is not trusted); location and postedAt set');
  else fail(`a=${JSON.stringify(a)}`);
  if (!('postedAt' in b)) pass('an unparseable date leaves postedAt off'); else fail('NaN date leaked');
  if (JSON.stringify(a.listingIdentity) === JSON.stringify({ ats_provider: 'appone', board_slug: 'acme-example', posting_id: 'aaaa1111' })) pass('listingIdentity is the provider id, board slug and payload id');
  else fail(`identity=${JSON.stringify(a.listingIdentity)}`);
  if (jobs[0].employmentType === 'full_time' && !('employmentType' in jobs[1])) pass('jobType maps to employmentType; absent when the row has none'); else fail(`employmentType=${jobs[0].employmentType}/${jobs[1].employmentType}`);
  const padded = mod.parseAppOneResponse({ jobPosts: [{ jobPostId: ' padded ', jobTitle: 'P' }] }, 'b', 'A');
  if (padded.length === 1 && !('listingIdentity' in padded[0])) pass('a padded id is kept as a row but carries no listingIdentity'); else fail('padded id identity');

  // empty vs broken
  if (mod.parseAppOneResponse({ companyName: 'A', jobPosts: [] }, 'b', 'A').length === 0) pass('a present-and-empty jobPosts is an empty board'); else fail('empty board');
  for (const [label, v] of [['empty object', {}], ['jobPosts null', { jobPosts: null }], ['jobPosts object', { jobPosts: {} }], ['other key', { jobs: [] }], ['string', ''], ['null', null], ['number', 5]]) {
    try { mod.parseAppOneResponse(v, 'b', 'A'); fail(`${label} should throw`); } catch (e) {
      if (/^appone: unexpected response/.test(e.message)) pass(`${label} throws a descriptive error`); else fail(`${label}: ${e.message}`);
    }
  }

  // fetch
  const makeCtx = (over = {}) => {
    const calls = [];
    return { calls, sleep: async () => {}, fetchJson: async (url, opts) => { calls.push({ url, opts }); return body(); }, ...over };
  };
  const entry = { name: 'Acme Example', careers_url: 'https://jobs.appone.com/acme-example' };
  const ctx = makeCtx();
  const out = await provider.fetch(entry, ctx);
  if (out.length === 3 && ctx.calls.length === 1 && ctx.calls[0].url === API) pass('a scan is exactly one request to the board endpoint'); else fail(`calls=${JSON.stringify(ctx.calls)}`);
  if (ctx.calls.every((c) => c.opts?.redirect === 'error')) pass('every request passes redirect:"error"'); else fail('redirect not error');

  const probe = makeCtx({ maxPages: 1 });
  await provider.fetch(entry, probe);
  if (probe.calls.length === 1) pass('probe: one request'); else fail('probe made extra requests');
  class Sentinel extends Error {}
  try { await provider.fetch(entry, makeCtx({ maxPages: 1, fetchJson: async () => { throw new Sentinel('budget'); } })); fail('probe rejection swallowed'); } catch (e) {
    if (e instanceof Sentinel) pass('probe: a rejection propagates unwrapped'); else fail(`rewrapped: ${e.message}`);
  }
  try { await provider.fetch(entry, makeCtx({ fetchJson: async () => ({}) })); fail('broken envelope should throw'); } catch (e) {
    if (/unexpected response/.test(e.message)) pass('fetch throws on a broken envelope'); else fail(e.message);
  }
  if ((await provider.fetch(entry, makeCtx({ fetchJson: async () => ({ jobPosts: [] }) }))).length === 0) pass('fetch returns [] for an empty board'); else fail('empty board');

  // guard before any request
  for (const bad of ['https://evil.example/acme-example', 'http://jobs.appone.com/acme-example', 'https://jobs.appone.com/']) {
    const g = makeCtx();
    try { await provider.fetch({ name: 'X', careers_url: bad }, g); fail(`fetch accepted ${bad}`); } catch {
      if (g.calls.length === 0) pass(`guard rejects ${bad} before any request`); else fail(`request made for ${bad}`);
    }
  }
} catch (e) { fail(`appone provider tests crashed: ${e.stack || e.message}`); }
