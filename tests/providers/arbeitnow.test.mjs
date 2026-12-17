// tests/providers/arbeitnow.test.mjs — moved verbatim from test-all.mjs (#1440).
import { pass, fail, ROOT, captureConsoleErrors } from '../helpers.mjs';
import { boardTruncation } from '../../lib/board-truncation.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — arbeitnow');

try {
  const arbeitnowModule = await import(pathToFileURL(join(ROOT, 'providers/arbeitnow.mjs')).href);
  const arbeitnow = arbeitnowModule.default;
  const { normalizeArbeitnowJob } = arbeitnowModule;

  if (arbeitnow.id === 'arbeitnow') pass('arbeitnow.id is "arbeitnow"');
  else fail(`arbeitnow.id is ${JSON.stringify(arbeitnow.id)}`);

  // normalizeArbeitnowJob — field mapping.
  const full = normalizeArbeitnowJob(
    { slug: 'staff-ai-engineer-acme-123', title: '  Staff AI Engineer  ', url: '  https://www.arbeitnow.com/jobs/x1  ', company_name: '  Acme Co  ', location: '  Berlin  ', remote: false, created_at: 1782693032 },
    'Fallback',
  );
  if (full && full.title === 'Staff AI Engineer' && full.url === 'https://www.arbeitnow.com/jobs/x1'
      && full.company === 'Acme Co' && full.location === 'Berlin' && full.postedAt === 1782693032000
      && full.externalId === 'staff-ai-engineer-acme-123') {
    pass('normalizeArbeitnowJob maps + trims title/url/company/location and converts created_at seconds → ms + slug → externalId');
  } else {
    fail(`normalizeArbeitnowJob full row = ${JSON.stringify(full)}`);
  }

  // remote:true appends "Remote" to the location.
  const remoteJob = normalizeArbeitnowJob({ title: 'R', url: 'https://www.arbeitnow.com/jobs/r', location: 'Munich', remote: true }, 'X');
  if (remoteJob?.location === 'Munich, Remote') pass('normalizeArbeitnowJob appends "Remote" when remote is true');
  else fail(`normalizeArbeitnowJob remote location = ${JSON.stringify(remoteJob?.location)}`);

  // remote-only (no base location) → "Remote".
  const remoteOnly = normalizeArbeitnowJob({ title: 'R', url: 'https://www.arbeitnow.com/jobs/r2', remote: true }, 'X');
  if (remoteOnly?.location === 'Remote') pass('normalizeArbeitnowJob yields "Remote" when remote is true and location is absent');
  else fail(`normalizeArbeitnowJob remote-only location = ${JSON.stringify(remoteOnly?.location)}`);

  // company fallbacks: entry name, then "Arbeitnow".
  const coFromEntry = normalizeArbeitnowJob({ title: 'T', url: 'https://www.arbeitnow.com/jobs/c1', company_name: '' }, 'Entry Name');
  const coDefault = normalizeArbeitnowJob({ title: 'T', url: 'https://www.arbeitnow.com/jobs/c2' });
  if (coFromEntry?.company === 'Entry Name' && coDefault?.company === 'Arbeitnow') {
    pass('normalizeArbeitnowJob falls back company → entry name → "Arbeitnow"');
  } else {
    fail(`normalizeArbeitnowJob company fallbacks = ${JSON.stringify({ a: coFromEntry?.company, b: coDefault?.company })}`);
  }

  // drops: empty title, missing url, non-https url, malformed url, non-object.
  const drops = [
    normalizeArbeitnowJob({ title: '', url: 'https://www.arbeitnow.com/jobs/d1' }),
    normalizeArbeitnowJob({ title: 'No URL' }),
    normalizeArbeitnowJob({ title: 'Insecure', url: 'http://www.arbeitnow.com/jobs/d3' }),
    normalizeArbeitnowJob({ title: 'Relative', url: '/jobs/d4' }),
    normalizeArbeitnowJob({ title: 'Off host', url: 'https://evil.example/jobs/d5' }), // host-lock: external https dropped
    normalizeArbeitnowJob(null),
  ];
  if (drops.every(r => r === null)) pass('normalizeArbeitnowJob drops empty-title / no-url / non-https / relative / off-host / non-object');
  else fail(`normalizeArbeitnowJob drops = ${JSON.stringify(drops)}`);

  // missing created_at → no postedAt key.
  const noDate = normalizeArbeitnowJob({ title: 'T', url: 'https://www.arbeitnow.com/jobs/nd' });
  if (noDate && !('postedAt' in noDate)) pass('normalizeArbeitnowJob omits postedAt when created_at is absent');
  else fail(`normalizeArbeitnowJob postedAt presence = ${JSON.stringify(noDate)}`);

  // externalId omitted when the feed carries no usable slug (absent / blank / non-string).
  const noSlug = normalizeArbeitnowJob({ title: 'T', url: 'https://www.arbeitnow.com/jobs/ns' });
  const blankSlug = normalizeArbeitnowJob({ title: 'T', url: 'https://www.arbeitnow.com/jobs/bs', slug: '   ' });
  const objSlug = normalizeArbeitnowJob({ title: 'T', url: 'https://www.arbeitnow.com/jobs/os', slug: {} });
  if (noSlug && !('externalId' in noSlug) && blankSlug && !('externalId' in blankSlug) && objSlug && !('externalId' in objSlug)) {
    pass('normalizeArbeitnowJob omits externalId when slug is absent / blank / non-string');
  } else {
    fail(`normalizeArbeitnowJob externalId presence = ${JSON.stringify({ noSlug, blankSlug, objSlug })}`);
  }

  // description: the list payload carries HTML markup, and content_filter /
  // country_eligibility_filter / visa_filter / the JD fingerprint all read the
  // plain text. Dropping it made every arbeitnow posting invisible to them.
  const withDesc = normalizeArbeitnowJob({
    title: 'T',
    url: 'https://www.arbeitnow.com/jobs/d1',
    description: '<p>You will write <strong>Python</strong> and FastAPI.</p>',
  });
  if (withDesc?.description === 'You will write Python and FastAPI.') {
    pass('normalizeArbeitnowJob strips HTML from description (so content_filter can match stack keywords)');
  } else {
    fail(`normalizeArbeitnowJob description = ${JSON.stringify(withDesc?.description)}`);
  }

  // Missing / empty / non-string description → key absent, so the filters read
  // "no signal" and pass the posting instead of rejecting it for a body they
  // never had.
  const descAbsent = [
    normalizeArbeitnowJob({ title: 'T', url: 'https://www.arbeitnow.com/jobs/d2' }),
    normalizeArbeitnowJob({ title: 'T', url: 'https://www.arbeitnow.com/jobs/d3', description: '' }),
    normalizeArbeitnowJob({ title: 'T', url: 'https://www.arbeitnow.com/jobs/d4', description: '   ' }),
    normalizeArbeitnowJob({ title: 'T', url: 'https://www.arbeitnow.com/jobs/d5', description: null }),
    normalizeArbeitnowJob({ title: 'T', url: 'https://www.arbeitnow.com/jobs/d6', description: 42 }),
    normalizeArbeitnowJob({ title: 'T', url: 'https://www.arbeitnow.com/jobs/d7', description: '<p></p>' }),
  ];
  if (descAbsent.every((r) => r && !('description' in r))) {
    pass('normalizeArbeitnowJob omits description when it is absent / empty / whitespace / non-string / markup-only');
  } else {
    fail(`normalizeArbeitnowJob description presence = ${JSON.stringify(descAbsent.map((r) => r?.description))}`);
  }

  // fetch(): pagination by self-built ?page=N, stop on a short page.
  const mk = (i) => ({ slug: `role-${i}`, title: `Role ${i}`, url: `https://www.arbeitnow.com/jobs/x${i}`, company_name: `Co ${i}`, location: 'Berlin', remote: false, created_at: 1782693032 + i });
  const page1 = Array.from({ length: 100 }, (_, i) => mk(i));            // full page → continue
  const page2 = [mk(100), mk(101), { title: '', url: 'https://www.arbeitnow.com/jobs/bad' }]; // short page (3 < 100) → stop; 1 drop
  const requested = [];
  const pagedFetch = async (url, opts) => {
    requested.push({ url, redirect: opts?.redirect });
    const u = new URL(url);
    const page = Number(u.searchParams.get('page'));
    // links.next deliberately points at a featured ?search= URL to prove we DON'T follow it.
    if (page === 1) return { data: page1, links: { next: 'https://www.arbeitnow.com/api/job-board-api?search=foo&page=2' }, meta: {} };
    if (page === 2) return { data: page2, links: { next: null }, meta: {} };
    return { data: [], links: {}, meta: {} };
  };

  const paged = await arbeitnow.fetch({ name: 'Arbeitnow' }, { fetchJson: pagedFetch });

  if (requested.length === 2
      && requested[0].url === 'https://www.arbeitnow.com/api/job-board-api?page=1'
      && requested[1].url === 'https://www.arbeitnow.com/api/job-board-api?page=2') {
    pass('arbeitnow.fetch() builds ?page=N URLs itself (ignores links.next) and stops after the short page');
  } else {
    fail(`arbeitnow.fetch() requested = ${JSON.stringify(requested.map(r => r.url))}`);
  }

  if (requested.every(r => r.redirect === 'error')) pass('arbeitnow.fetch() passes redirect:"error" on every page (SSRF guard)');
  else fail(`arbeitnow.fetch() redirect opts = ${JSON.stringify(requested.map(r => r.redirect))}`);

  if (paged.length === 102) pass('arbeitnow.fetch() aggregates valid jobs across pages (100 + 2, dropping the empty-title row)');
  else fail(`arbeitnow.fetch() returned ${paged.length} jobs (expected 102)`);

  // fetch() carries the feed slug through to externalId on every returned row.
  if (paged[0].externalId === 'role-0' && paged[101].externalId === 'role-101') {
    pass('arbeitnow.fetch() carries the feed slug through as externalId');
  } else {
    fail(`arbeitnow.fetch() externalId = ${JSON.stringify({ first: paged[0]?.externalId, last: paged[101]?.externalId })}`);
  }

  // Pagination ends only on proof of the board's end (providers/_paginate.mjs):
  // no page cap. The old default read 3 pages (300 postings) and capped an
  // entry max_pages at 50; a 6,000-posting board (60 pages) is read whole.
  const bigBoard = (TOTAL, calls) => async (url) => {
    calls.n++;
    const page = Number(new URL(url).searchParams.get('page'));
    const from = (page - 1) * 100;
    const n = Math.max(0, Math.min(100, TOTAL - from));
    return { data: Array.from({ length: n }, (_, i) => mk(from + i)) };
  };
  {
    let calls = { n: 0 };
    const { result: big, errors } = await captureConsoleErrors(() => arbeitnow.fetch({ name: 'Big' }, { fetchJson: bigBoard(6000, calls) }));
    if (big.length === 6000 && new Set(big.map((j) => j.url)).size === 6000 && calls.n === 61 && errors.length === 0 && !boardTruncation(big)) {
      pass('arbeitnow.fetch() reads a 6,000-posting board (20x the old 3-page default) whole, ending on the empty page past it');
    } else fail(`arbeitnow big board: ${big.length} jobs, ${calls.n} calls, errors=${JSON.stringify(errors)}, t=${JSON.stringify(boardTruncation(big))}`);

    // A server that ignores ?page= (returns page 1 forever) ends on the page of seen ids.
    calls = { n: 0 };
    const loop = await arbeitnow.fetch({ name: 'Loop' }, { fetchJson: async () => { calls.n++; return { data: Array.from({ length: 100 }, (_, i) => mk(i)) }; } });
    if (loop.length === 100 && calls.n === 2 && !boardTruncation(loop)) pass('arbeitnow.fetch() stops on a page of already-seen ids when the server ignores ?page=');
    else fail(`arbeitnow loop: ${loop.length} jobs, ${calls.n} calls`);

    // A health probe (ctx.maxPages: 1) reads one page, silently.
    calls = { n: 0 };
    const probe = await captureConsoleErrors(() => arbeitnow.fetch({ name: 'Probe' }, { fetchJson: bigBoard(6000, calls), maxPages: 1 }));
    if (probe.result.length === 100 && calls.n === 1 && probe.errors.length === 0 && !boardTruncation(probe.result)) pass('arbeitnow.fetch() probe (ctx.maxPages: 1) reads one page, unreported');
    else fail(`arbeitnow probe: ${probe.result.length} jobs, ${calls.n} calls, errors=${JSON.stringify(probe.errors)}`);

    // An entry max_pages is an explicit sample: honoured, and reported partial (entry-limit).
    calls = { n: 0 };
    const capRequested = [];
    const sample = await captureConsoleErrors(() => arbeitnow.fetch({ name: 'Sampled', max_pages: 1 }, { fetchJson: async (url) => { capRequested.push(url); return bigBoard(6000, calls)(url); } }));
    const t = boardTruncation(sample.result);
    if (sample.result.length === 100 && capRequested.length === 1 && capRequested[0] === 'https://www.arbeitnow.com/api/job-board-api?page=1'
        && t?.reason === 'entry-limit' && sample.errors.length === 1 && /Sampled partly read \(entry-limit/.test(sample.errors[0])) {
      pass('arbeitnow.fetch() entry max_pages is a reported partial read (entry-limit), never silent');
    } else fail(`arbeitnow entry max_pages: ${sample.result.length} jobs, requested=${JSON.stringify(capRequested)}, t=${JSON.stringify(t)}, errors=${JSON.stringify(sample.errors)}`);

    // A page of only dropped rows (no title) still counts as progress: the walk goes on.
    const dropRows = (from) => Array.from({ length: 100 }, (_, i) => ({ slug: `drop-${from + i}`, title: '', url: `https://www.arbeitnow.com/jobs/d${from + i}` }));
    const dropped = await arbeitnow.fetch({ name: 'Drops' }, { fetchJson: async (url) => {
      const page = Number(new URL(url).searchParams.get('page'));
      if (page === 1) return { data: dropRows(0) };
      if (page === 2) return { data: [mk(5000), mk(5001)] };
      return { data: [] };
    } });
    if (dropped.length === 2) pass('arbeitnow.fetch() a page of only dropped rows is progress, not the end of the board');
    else fail(`arbeitnow dropped-row page ended the walk: ${dropped.length} jobs`);
  }

  // unexpected API response → throws.
  let badThrew = false;
  try {
    await arbeitnow.fetch({ name: 'X' }, { fetchJson: async () => ({ wrong: true }) });
  } catch (e) {
    badThrew = /unexpected API response/.test(e.message);
  }
  if (badThrew) pass('arbeitnow.fetch() throws on unexpected API response shape');
  else fail('arbeitnow.fetch() should throw when the data array is absent');

  // A transient 503 on a later page is retried once by the shared walk, paced by
  // ctx.pageDelayMs, and the board is read whole (PRRT_kwDOR50T8s7FbQC7).
  {
    const mod = await import(pathToFileURL(join(ROOT, 'providers/arbeitnow.mjs')).href);
    const full = Array.from({ length: 100 }, (_, i) => ({ slug: `s-${i}`, title: `T${i}`, company_name: 'C', url: `https://www.arbeitnow.com/jobs/companies/c/s-${i}` }));
    let p2 = 0;
    const sleeps = [];
    const got = await mod.default.fetch({ name: 'A' }, {
      pageDelayMs: 7,
      sleep: async (ms) => { sleeps.push(ms); },
      fetchJson: async (url) => {
        if (url.endsWith('page=1')) return { data: full };
        if (p2++ === 0) throw Object.assign(new Error('HTTP 503'), { status: 503 });
        return { data: [] };
      },
    });
    if (got.length === 100 && !got.truncated && p2 === 2 && sleeps.includes(7)) pass('arbeitnow: a transient later-page 503 is retried and pages are paced (ctx.pageDelayMs)');
    else fail(`arbeitnow retry/pace: ${got.length} p2=${p2} sleeps=${JSON.stringify(sleeps)} ${JSON.stringify(got.truncated)}`);
  }
} catch (e) {
  fail(`arbeitnow provider tests crashed: ${e.message}`);
}
