// tests/providers/ibm.test.mjs — moved from test-all.mjs (#1440); pagination
// cases follow providers/ADDING_A_PROVIDER.md section 2.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — ibm');

try {
  const ibmModule = await import(pathToFileURL(join(ROOT, 'providers/ibm.mjs')).href);
  const ibm = ibmModule.default;
  const { parseIbmResponse, buildPostFilter } = ibmModule;

  if (ibm.id === 'ibm') pass('ibm.id is "ibm"');
  else fail(`ibm.id is ${JSON.stringify(ibm.id)}`);

  // buildPostFilter — empty config yields no filter terms
  if (buildPostFilter({}).bool.must.length === 0) pass('buildPostFilter({}) → no must terms');
  else fail(`buildPostFilter({}) = ${JSON.stringify(buildPostFilter({}))}`);

  // buildPostFilter — country + categories produce the expected facet terms
  const pf = buildPostFilter({ country: 'Germany', categories: ['Software Engineering', 'Data & Analytics'] });
  const countryTerm = pf.bool.must.find(m => m.term && m.term.field_keyword_05);
  const catTerm = pf.bool.must.find(m => m.bool && m.bool.should);
  if (countryTerm?.term.field_keyword_05 === 'Germany' && catTerm?.bool.should.length === 2) {
    pass('buildPostFilter maps country → field_keyword_05 and categories → field_keyword_08 should[]');
  } else {
    fail(`buildPostFilter facets = ${JSON.stringify(pf)}`);
  }

  // buildPostFilter — sanitizes empty/non-string category entries
  const sanitized = buildPostFilter({ categories: ['Valid', '', '   ', 42, null] });
  const sanitizedShould = sanitized.bool.must.find(m => m.bool && m.bool.should)?.bool.should;
  if (sanitizedShould?.length === 1 && sanitizedShould[0].term.field_keyword_08 === 'Valid') {
    pass('buildPostFilter drops empty/non-string category entries');
  } else {
    fail(`buildPostFilter sanitization = ${JSON.stringify(sanitizedShould)}`);
  }

   // parseIbmResponse — happy path, location assembled from keyword_19 · keyword_17
  const sample = {
    hits: {
      hits: [
        { _source: { title: 'ML Engineer', url: 'https://ibm.com/careers/1', field_keyword_19: 'Berlin, Germany', field_keyword_17: 'Hybrid', dcdate: '2026-10-05' } },
        { _source: { title: 'Data Scientist', url: 'https://ibm.com/careers/2', field_keyword_19: 'Remote', dcdate: 'n/a' } },
        { _source: { title: 'Impossible Date', url: 'https://ibm.com/careers/2b', dcdate: '2026-02-30' } },
      ],
    },
  };
  const jobs = parseIbmResponse(sample);
  if (jobs.length === 3 && jobs[0].company === 'IBM') pass('parseIbmResponse extracts 3 jobs with company "IBM"');
  else fail(`parseIbmResponse returned ${JSON.stringify(jobs)}`);

  if (jobs[0].location === 'Berlin, Germany · Hybrid') pass('parseIbmResponse joins location · work mode');
  else fail(`row 0 location = ${JSON.stringify(jobs[0]?.location)}`);

  if (jobs[1].location === 'Remote') pass('parseIbmResponse omits the separator when work mode is absent');
  else fail(`row 1 location = ${JSON.stringify(jobs[1]?.location)}`);

  // parseIbmResponse — the filed country is added only where the city names none
  const withCountry = parseIbmResponse({
    hits: {
      hits: [
        { _source: { title: 'A', url: 'https://ibm.com/careers/c1', field_keyword_19: 'Multiple Cities', field_keyword_17: 'Remote', field_keyword_05: 'United Kingdom' } },
        { _source: { title: 'B', url: 'https://ibm.com/careers/c2', field_keyword_19: 'London, GB', field_keyword_17: 'Hybrid', field_keyword_05: 'United Kingdom' } },
        { _source: { title: 'C', url: 'https://ibm.com/careers/c3', field_keyword_19: 'Berlin, Germany', field_keyword_05: 'Germany' } },
        { _source: { title: 'D', url: 'https://ibm.com/careers/c4', field_keyword_17: 'Remote', field_keyword_05: 'Ireland' } },
      ],
    },
  }).map((j) => j.location);
  const expectedWithCountry = ['Multiple Cities, United Kingdom · Remote', 'London, GB · Hybrid', 'Berlin, Germany', 'Ireland · Remote'];
  if (JSON.stringify(withCountry) === JSON.stringify(expectedWithCountry)) pass('parseIbmResponse adds the filed country only when the city names none');
  else fail(`country locations = ${JSON.stringify(withCountry)}`);

  if (jobs[0].postedAt === Date.UTC(2026, 9, 5) && !('postedAt' in jobs[1])) pass('parseIbmResponse reads dcdate into postedAt and skips an unparseable one');
  else fail(`postedAt = ${JSON.stringify(jobs.map((j) => j.postedAt))}`);

  if (!('postedAt' in jobs[2])) pass('parseIbmResponse skips an impossible calendar date like 2026-02-30');
  else fail(`impossible date postedAt = ${JSON.stringify(jobs[2]?.postedAt)}`);
  // parseIbmResponse — drops title-less, url-less, and non-http(s) entries
  const dirty = parseIbmResponse({
    hits: {
      hits: [
        { _source: { title: '', url: 'https://ibm.com/careers/3' } },
        { _source: { title: 'No URL' } },
        { _source: { title: 'Bad scheme', url: 'ftp://ibm.com/careers/4' } },
        { _source: { title: 'Good', url: 'https://ibm.com/careers/5' } },
      ],
    },
  });
  if (dirty.length === 1 && dirty[0].title === 'Good') pass('parseIbmResponse drops title-less, url-less, and non-http(s) entries');
  else fail(`parseIbmResponse dirty = ${JSON.stringify(dirty)}`);

  // parseIbmResponse — throws on unexpected shape (endpoint drift surfaces loudly)
  let drifted = false;
  try { parseIbmResponse({ results: [] }); } catch { drifted = true; }
  if (drifted) pass('parseIbmResponse throws when hits.hits[] is missing');
  else fail('parseIbmResponse should throw on unexpected API response shape');

  // fetch() — paginates until a short page, via mock ctx
  let calls = 0;
  const mockCtx = {
    fetchJson: async (url, opts) => {
      calls++;
      if (url !== 'https://www-api.ibm.com/search/api/v2') throw new Error(`unexpected url ${url}`);
      if (opts?.method !== 'POST') throw new Error('Expected POST');
      if (!JSON.parse(opts.body)._source.includes('dcdate')) throw new Error('dcdate not requested');
      // Page 1: a full page (30 hits) → keep paging; page 2: short page → stop.
      const n = calls === 1 ? 30 : 2;
      const hits = Array.from({ length: n }, (_, i) => ({
        _source: { title: `Role ${calls}-${i}`, url: `https://ibm.com/careers/${calls}-${i}` },
      }));
      return { hits: { hits } };
    },
  };
  let sleeps = 0;
  mockCtx.sleep = async () => { sleeps++; };
  const fetched = await ibm.fetch({ name: 'IBM', ibm: { country: 'Germany' } }, mockCtx);
  if (calls === 2 && fetched.length === 32) pass('ibm.fetch() paginates and stops on the first short page');
  else fail(`ibm.fetch() made ${calls} calls, returned ${fetched.length} jobs`);
  if (sleeps === 1) pass('ibm.fetch() pauses between pages, not before the first');
  else fail(`ibm.fetch() slept ${sleeps} times for 2 pages`);

  // A board that never returns a short page. `fail` makes the given 0-based
  // calls throw, with `status` set as ctx.fetchJson's HTTP errors carry it.
  const fullBoard = ({ failOn = {}, maxPages, size = Infinity } = {}) => {
    const state = { calls: 0, ctx: null };
    state.ctx = {
      sleep: async () => {},
      fetchJson: async (url, opts) => {
        const n = state.calls++;
        if (failOn[n] !== undefined) {
          const err = new Error(`HTTP ${failOn[n]}`);
          /** @type {any} */ (err).status = failOn[n];
          throw err;
        }
        const from = JSON.parse(opts.body).from;
        const rows = Math.max(0, Math.min(30, size - from));
        return { hits: { total: { value: size === Infinity ? 10000 : size, relation: 'eq' }, hits: Array.from({ length: rows }, (_, i) => ({ _id: `id${from + i}`, _source: { title: `Role ${from + i}`, url: `https://ibm.com/careers/${from + i}` } })) } };
      },
    };
    if (maxPages !== undefined) state.ctx.maxPages = maxPages;
    return state;
  };
  const captureStderr = async (fn) => {
    const orig = console.error;
    const lines = [];
    console.error = (...a) => { lines.push(a.join(' ')); };
    try { return { result: await fn(), lines }; } finally { console.error = orig; }
  };

  // Pagination ends only on proof of the board's end (providers/_paginate.mjs),
  // never on a page count. The old default stopped every board at 20 pages
  // (600 postings) and marked it page-cap.
  if (ibmModule.resolveMaxPages === undefined) pass('ibm exports no page-cap resolver (resolveMaxPages is gone)');
  else fail('ibm still exports resolveMaxPages');

  // (a) A 5,000-posting board (8x the old 600 cap) is read whole: 167 pages,
  // the last one short, no warning, not marked partial.
  const big = fullBoard({ size: 5000 });
  const bigRun = await captureStderr(() => ibm.fetch({ name: 'IBM' }, big.ctx));
  if (big.calls === 167 && bigRun.result.length === 5000 && new Set(bigRun.result.map((j) => j.url)).size === 5000
    && bigRun.lines.length === 0 && bigRun.result.truncated === undefined) {
    pass('ibm reads a 5,000-posting board whole (167 requests, ends on the short last page), unmarked');
  } else {
    fail(`big board: ${big.calls} calls, ${bigRun.result.length} jobs, truncated=${JSON.stringify(bigRun.result.truncated)}, stderr ${JSON.stringify(bigRun.lines)}`);
  }
  // An exact multiple of the page size ends on the empty page after it.
  const exact = fullBoard({ size: 900 });
  const exactRun = await captureStderr(() => ibm.fetch({ name: 'IBM' }, exact.ctx));
  if (exact.calls === 31 && exactRun.result.length === 900 && exactRun.lines.length === 0 && exactRun.result.truncated === undefined) {
    pass('ibm ends an exact-multiple board on its empty page, unmarked');
  } else {
    fail(`exact board: ${exact.calls} calls, ${exactRun.result.length} jobs, stderr ${JSON.stringify(exactRun.lines)}`);
  }
  // A server that ignores `from` (same page forever) ends on the page of seen ids.
  let loopCalls = 0;
  const loopRun = await captureStderr(() => ibm.fetch({ name: 'IBM' }, { sleep: async () => {}, fetchJson: async () => {
    loopCalls++;
    return { hits: { hits: Array.from({ length: 30 }, (_, i) => ({ _id: `L${i}`, _source: { title: `L${i}`, url: `https://ibm.com/careers/L${i}` } })) } };
  } }));
  if (loopCalls === 2 && loopRun.result.length === 30 && loopRun.lines.length === 0) pass('ibm stops when a page repeats only already-seen ids');
  else fail(`loop board: ${loopCalls} calls, ${loopRun.result.length} jobs`);
  // Every request asks for the _id total order: the UI's _score/pageviews sort
  // overlaps pages (live, 2026-12-15: 600 rows, 506 distinct postings).
  const sorts = [];
  await ibm.fetch({ name: 'IBM' }, { sleep: async () => {}, fetchJson: async (_u, opts) => { sorts.push(JSON.stringify(JSON.parse(opts.body).sort)); return { hits: { hits: [] } }; } });
  if (sorts.length === 1 && sorts[0] === JSON.stringify([{ _id: 'asc' }])) pass('ibm requests the stable _id sort');
  else fail(`ibm sort = ${JSON.stringify(sorts)}`);

  // (b) The liveness probe: exactly one list request, no truncation warning.
  const probe = fullBoard({ maxPages: 1 });
  const probed = await captureStderr(() => ibm.fetch({ name: 'IBM' }, probe.ctx));
  if (probe.calls === 1 && probed.result.length === 30 && probed.lines.length === 0 && probed.result.truncated === undefined) pass('ctx.maxPages: 1 makes exactly one list request and warns nothing');
  else fail(`probe made ${probe.calls} calls, ${probed.result.length} jobs, stderr ${JSON.stringify(probed.lines)}`);

  // max_pages: 1 on the entry: the probe's one page is also the entry's last.
  // It is still a probe, so nothing warns and nothing is marked (#7180).
  const probeAtCap = fullBoard({ maxPages: 1 });
  const probedAtCap = await captureStderr(() => ibm.fetch({ name: 'IBM', max_pages: 1 }, probeAtCap.ctx));
  if (probeAtCap.calls === 1 && probedAtCap.result.length === 30 && probedAtCap.lines.length === 0 && probedAtCap.result.truncated === undefined) {
    pass('a probe on a max_pages: 1 entry warns nothing and leaves the board unmarked');
  } else {
    fail(`probe at max_pages: 1 made ${probeAtCap.calls} calls, truncated=${JSON.stringify(probedAtCap.result.truncated)}, stderr ${JSON.stringify(probedAtCap.lines)}`);
  }

  // (c) An entry's own max_pages is an explicit sample: honoured, and reported
  // as a partial read (entry-limit), never a silent one.
  const capped = fullBoard({ size: 5000 });
  const cappedRun = await captureStderr(() => ibm.fetch({ name: 'IBM', max_pages: 3 }, capped.ctx));
  if (capped.calls === 3 && cappedRun.result.length === 90 && cappedRun.result.truncated?.reason === 'entry-limit'
    && cappedRun.result.truncated.fetched === 90 && cappedRun.result.truncated.total === 5000
    && cappedRun.lines.length === 1 && /IBM partly read \(entry-limit, 90 of 5000\)/.test(cappedRun.lines[0])) {
    pass('an entry max_pages is a reported entry-limit partial read (90 of 5000)');
  } else {
    fail(`entry limit: ${capped.calls} calls, ${cappedRun.result.length} jobs, truncated=${JSON.stringify(cappedRun.result.truncated)}, stderr ${JSON.stringify(cappedRun.lines)}`);
  }
  // A board that ends on a short page within max_pages is complete.
  const shortAtCap = fullBoard({ size: 35 });
  const shortRun = await captureStderr(() => ibm.fetch({ name: 'IBM', max_pages: 2 }, shortAtCap.ctx));
  if (shortAtCap.calls === 2 && shortRun.result.length === 35 && shortRun.lines.length === 0 && shortRun.result.truncated === undefined) pass('a short page within max_pages is a complete board, unmarked');
  else fail(`short-at-limit made ${shortAtCap.calls} calls, stderr ${JSON.stringify(shortRun.lines)}`);

  // A transient 503 is retried, not fatal.
  const flaky = fullBoard({ failOn: { 0: 503 } });
  const flakyRun = await captureStderr(() => ibm.fetch({ name: 'IBM', max_pages: 1 }, flaky.ctx));
  if (flaky.calls === 2 && flakyRun.result.length === 30) pass('a 503 on a page is retried');
  else fail(`flaky run made ${flaky.calls} calls, returned ${flakyRun.result.length} jobs`);

  // A later page that keeps failing keeps the earlier pages and says why.
  const brokenLater = fullBoard({ failOn: { 1: 404 }, size: 5000 });
  const laterRun = await captureStderr(() => ibm.fetch({ name: 'IBM' }, brokenLater.ctx));
  if (laterRun.result.length === 30 && laterRun.lines.some((l) => l.includes('page 2 failed')) && laterRun.lines.some((l) => /partly read \(fetch-error/.test(l)) && !laterRun.lines.some((l) => l.includes('max_pages'))) {
    pass('a failed later page keeps earlier pages and warns without blaming max_pages');
  } else {
    fail(`later-failure run returned ${laterRun.result.length} jobs, stderr ${JSON.stringify(laterRun.lines)}`);
  }
  if (laterRun.result.truncated?.reason === 'fetch-error' && laterRun.result.truncated.fetched === 30) pass('a failed later page marks the board partial');
  else fail(`later-failure run: truncated = ${JSON.stringify(laterRun.result.truncated)}`);

  // A failed first page throws: an empty list would read as "no postings".
  let firstThrew = false;
  try { await ibm.fetch({ name: 'IBM' }, fullBoard({ failOn: { 0: 404 } }).ctx); } catch { firstThrew = true; }
  if (firstThrew) pass('a failed first page throws instead of returning []');
  else fail('a failed first page returned a result');

  // Under a probe cap, a rejection reaches the caller unwrapped.
  class ProbeStop extends Error {}
  const sentinel = new ProbeStop('budget');
  let caught = null;
  try {
    await ibm.fetch({ name: 'IBM' }, { maxPages: 2, sleep: async () => {}, fetchJson: async (_u, opts) => {
      if (JSON.parse(opts.body).from > 0) throw sentinel;
      return { hits: { hits: Array.from({ length: 30 }, (_, i) => ({ _source: { title: `P${i}`, url: `https://ibm.com/careers/p${i}` } })) } };
    } });
  } catch (err) { caught = err; }
  if (caught === sentinel) pass('under ctx.maxPages a page rejection propagates unwrapped');
  else fail(`probe rejection came back as ${caught === null ? 'no error' : caught?.message}`);

} catch (e) {
  fail(`ibm provider tests crashed: ${e.message}`);
}

