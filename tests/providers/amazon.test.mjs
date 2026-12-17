// tests/providers/amazon.test.mjs — moved verbatim from test-all.mjs (#1440).
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — amazon (amazon.jobs search.json)');

try {
  const amazon = (await import(pathToFileURL(join(ROOT, 'providers/amazon.mjs')).href)).default;

  if (amazon.id === 'amazon') pass('amazon.id is "amazon"');
  else fail(`amazon.id is ${JSON.stringify(amazon.id)}`);

  // detect() — host match, not path-spoof, https + non-string safe
  if (amazon.detect({ name: 'X', careers_url: 'https://www.amazon.jobs/en/search' })) pass('amazon.detect() claims an amazon.jobs URL');
  else fail('amazon.detect() should claim amazon.jobs');
  if (amazon.detect({ name: 'X', careers_url: 'https://evil.example/www.amazon.jobs/x' }) === null) pass('amazon.detect() rejects a path-spoofed URL');
  else fail('amazon.detect() must reject path-spoofed URLs');
  if (amazon.detect({ name: 'X', careers_url: 42 }) === null) pass('amazon.detect() returns null for non-string careers_url');
  else fail('amazon.detect() should return null for non-string careers_url');

  // fetch() with a mock ctx — captures the request URL (to assert facet
  // bracket-encoding) and returns a canned page, exercising the real mapping.
  const calls = [];
  const page1 = {
    jobs: [
      { title: '  Automation Engineer  ', job_path: '/en/jobs/111/automation-engineer', normalized_location: 'Erfurt, Thuringia, DEU', posted_date: 'July  1, 2026', updated_time: '10 minutes', company_name: 'Amazon' },
      { title: 'SDE', job_path: 'https://www.amazon.jobs/en/jobs/222/sde', location: 'Berlin, DEU', posted_date: 'June 29, 2026' },
      { title: 'No Path', normalized_location: 'X' }, // dropped — no job_path
    ],
  };
  const mockCtx = {
    transport: 'http',
    async fetchJson(url) { calls.push(url); return calls.length === 1 ? page1 : { jobs: [] }; },
    async fetchText() { return ''; },
  };
  const jobs = await amazon.fetch({ name: 'Amazon', amazon: { normalized_country_code: ['DEU'], base_query: 'engineer' } }, mockCtx);

  if (jobs.length === 2) pass('amazon.fetch maps valid jobs, drops job_path-less entries');
  else fail(`amazon.fetch returned ${jobs.length} jobs, expected 2`);
  if (calls[0] && calls[0].includes('normalized_country_code%5B%5D=DEU')) pass('amazon.fetch bracket-encodes array facets (normalized_country_code[]=DEU)');
  else fail(`amazon.fetch facet encoding wrong: ${calls[0]}`);
  if (calls[0] && calls[0].includes('result_limit=100')) pass('amazon.fetch requests result_limit=100');
  else fail('amazon.fetch should set result_limit=100');
  const j1 = jobs.find((j) => j.url.includes('/111/'));
  if (j1 && j1.title === 'Automation Engineer') pass('amazon.fetch trims the title');
  else fail(`amazon.fetch title wrong: ${JSON.stringify(j1 && j1.title)}`);
  if (j1 && j1.url === 'https://www.amazon.jobs/en/jobs/111/automation-engineer') pass('amazon.fetch builds an absolute URL from job_path');
  else fail(`amazon.fetch url wrong: ${JSON.stringify(j1 && j1.url)}`);
  if (j1 && j1.postedAt === Date.parse('July 1, 2026')) pass('amazon.fetch parses posted_date (ignores relative updated_time)');
  else fail(`amazon.fetch postedAt wrong: ${JSON.stringify(j1 && j1.postedAt)}`);
  const j2 = jobs.find((j) => j.url.includes('/222/'));
  if (j2 && j2.url === 'https://www.amazon.jobs/en/jobs/222/sde') pass('amazon.fetch keeps an already-absolute job_path');
  else fail(`amazon.fetch absolute url wrong: ${JSON.stringify(j2 && j2.url)}`);
  if (j2 && j2.location === 'Berlin, DEU') pass('amazon.fetch falls back to location when there is no locations array');
  else fail(`amazon.fetch fallback location wrong: ${JSON.stringify(j2 && j2.location)}`);

  // A multi-city req names one city in normalized_location; the rest are only
  // in `locations`, an array of JSON-encoded strings.
  const loc = (city, raw) => JSON.stringify({ normalizedLocation: city, location: raw });
  const multiPage = {
    jobs: [{
      title: 'Solutions Architect',
      job_path: '/en/jobs/333/solutions-architect',
      normalized_location: 'Seattle, Washington, USA',
      locations: [
        loc('Seattle, Washington, USA', 'US, WA, Seattle'), loc('Arlington, Virginia, USA', 'US, VA, Arlington'), '{not json',
        // A non-string normalizedLocation falls back to the raw spelling, and
        // the same city's later normalized entry is not listed a second time.
        JSON.stringify({ normalizedLocation: 123, location: 'US, CO, Denver' }),
        loc('Denver, Colorado, USA', 'US, CO, Denver'),
        // No usable string in either field: skipped.
        JSON.stringify({ normalizedLocation: null, location: 42 }),
      ],
    }, {
      // No normalized_location: the primary is the raw spelling, which must
      // still dedupe against the same city's normalized entry.
      title: 'Account Manager',
      job_path: '/en/jobs/444/account-manager',
      location: 'US, VA, Arlington',
      locations: [loc('Arlington, Virginia, USA', 'US, VA, Arlington'), loc('Herndon, Virginia, USA', 'US, VA, Herndon')],
    }],
  };
  let multiCalls = 0;
  const multiJobs = await amazon.fetch({ name: 'Amazon' }, {
    transport: 'http',
    async fetchJson(_url, opts) {
      if (opts?.redirect !== 'error') throw new Error(`fetchJson without redirect:'error': ${JSON.stringify(opts)}`);
      multiCalls++;
      return multiCalls === 1 ? multiPage : { jobs: [] };
    },
    async fetchText() { return ''; },
  });
  const j3 = multiJobs[0];
  if (j3 && j3.location === 'Seattle, Washington, USA · Arlington, Virginia, USA · US, CO, Denver') pass('amazon.fetch lists every city of a multi-city req, primary first, deduped, malformed and non-string entries handled');
  else fail(`amazon.fetch multi-city location wrong: ${JSON.stringify(j3 && j3.location)}`);
  const j4 = multiJobs[1];
  if (j4 && j4.location === 'US, VA, Arlington · Herndon, Virginia, USA') pass('amazon.fetch dedupes a raw-spelled primary against its normalized entry');
  else fail(`amazon.fetch raw-primary dedupe wrong: ${JSON.stringify(j4 && j4.location)}`);

  // The CA+NY board (3,171 postings, 2026-11-07) is read in full and ends on
  // its short last page.
  const HITS = 3171;
  let hitCalls = 0;
  const big = await amazon.fetch({ name: 'Amazon', amazon: { normalized_country_code: ['USA'] } }, {
    transport: 'http',
    async fetchJson(url) {
      hitCalls++;
      const off = Number(new URL(url).searchParams.get('offset') || 0);
      const n = Math.max(0, Math.min(100, HITS - off));
      return { hits: HITS, jobs: Array.from({ length: n }, (_, i) => ({ title: `R${off + i}`, job_path: `/en/jobs/${off + i}/r` })) };
    },
    async fetchText() { return ''; },
  });
  if (big.length === HITS && hitCalls === Math.ceil(HITS / 100) && !big.truncated) pass('amazon.fetch reads a 3,171-posting board past the old 20-page default, untruncated');
  else fail(`amazon hits-bounded walk: ${big.length} jobs in ${hitCalls} calls, truncated=${JSON.stringify(big.truncated)}`);

  // Shared fake board for the cap cases below.
  const board = (hits, counter, withHits = true) => ({
    transport: 'http',
    async fetchJson(url) {
      counter.n++;
      const off = Number(new URL(url).searchParams.get('offset') || 0);
      const n = Math.max(0, Math.min(100, hits - off));
      const jobs = Array.from({ length: n }, (_, i) => ({ title: `R${off + i}`, job_path: `/en/jobs/${off + i}/r` }));
      return withHits ? { hits, jobs } : { jobs };
    },
    async fetchText() { return ''; },
  });
  const quiet = async (fn) => {
    const lines = []; const orig = console.error;
    console.error = (...a) => { lines.push(a.join(' ')); };
    try { return { result: await fn(), lines }; } finally { console.error = orig; }
  };

  // Pagination ends only on proof of the board's end (providers/_paginate.mjs).
  // The old walk stopped at a 20-page default (no hits) or a 100-page ceiling.
  // (a) No `hits` in the response: a 5,000-posting board (old default: 2,000)
  // is read whole, ending on its empty page.
  const noHitsN = { n: 0 };
  const noHits = await quiet(() => amazon.fetch({ name: 'NoHits', amazon: {} }, board(5000, noHitsN, false)));
  if (noHitsN.n === 51 && noHits.result.length === 5000 && new Set(noHits.result.map((j) => j.url)).size === 5000
      && !noHits.result.truncated && noHits.lines.length === 0)
    pass('amazon.fetch reads a 5,000-posting board with no hits whole (51 requests), unmarked');
  else fail(`amazon no-hits board: ${noHitsN.n} calls, ${noHits.result.length} jobs, ${JSON.stringify(noHits.result.truncated)}, ${JSON.stringify(noHits.lines)}`);

  // `hits` understates the board (2,000 reported, 2,500 real): hits is never
  // an end, so the walk reads on to the short last page.
  const underN = { n: 0 };
  const underCtx = board(2500, underN);
  const realFetch = underCtx.fetchJson;
  underCtx.fetchJson = async (url) => ({ ...(await realFetch(url)), hits: 2000 });
  const under = await quiet(() => amazon.fetch({ name: 'Under', amazon: {} }, underCtx));
  if (underN.n === 26 && under.result.length === 2500 && !under.result.truncated && under.lines.length === 0)
    pass('amazon.fetch never treats an understated hits as the end: reads on to the empty page after the last full one');
  else fail(`amazon understated hits: ${underN.n} calls, ${under.result.length} jobs, ${JSON.stringify(under.result.truncated)}, ${JSON.stringify(under.lines)}`);

  // The API's own 10,000-result window (live 2026-12-15: offset 10000 answers
  // in-band "Cannot return more than 10000 results at once"). A 25,000-posting
  // query keeps the 10,000 it was served and is reported partial, naming the window.
  const windowN = { n: 0 };
  const windowCtx = board(25000, windowN);
  const inWindow = windowCtx.fetchJson;
  windowCtx.fetchJson = async (url) => {
    const off = Number(new URL(url).searchParams.get('offset') || 0);
    if (off >= 10000) { windowN.n++; return { error: 'Cannot return more than 10000 results at once', hits: 0, jobs: null }; }
    return inWindow(url);
  };
  const windowed = await quiet(() => amazon.fetch({ name: 'Huge', amazon: {} }, windowCtx));
  if (windowN.n === 101 && windowed.result.length === 10000 && windowed.result.truncated?.reason === 'source-window'
      && windowed.result.truncated?.total === 25000 && windowed.lines.some((l) => /result window/.test(l) && /narrow this entry/.test(l))
      && windowed.lines.some((l) => /Huge partly read \(source-window, 10000 of 25000\)/.test(l)))
    pass('amazon.fetch keeps the 10,000 a result-window refusal allows and reports the board partial');
  else fail(`amazon result window: ${windowN.n} calls, ${windowed.result.length} jobs, ${JSON.stringify(windowed.result.truncated)}, ${JSON.stringify(windowed.lines)}`);

  // (c) An entry's max_pages is an explicit sample: honoured and reported (entry-limit).
  const limN = { n: 0 };
  const lim = await quiet(() => amazon.fetch({ name: 'Sampled', amazon: {}, max_pages: 3 }, board(5000, limN)));
  if (limN.n === 3 && lim.result.length === 300 && lim.result.truncated?.reason === 'entry-limit' && lim.result.truncated?.total === 5000
      && lim.lines.length === 1 && /Sampled partly read \(entry-limit, 300 of 5000\)/.test(lim.lines[0]))
    pass('amazon entry max_pages is a reported entry-limit partial read, never a silent one');
  else fail(`amazon entry limit: ${limN.n} calls, ${lim.result.length} jobs, ${JSON.stringify(lim.result.truncated)}, ${JSON.stringify(lim.lines)}`);

  // A server that ignores offset (same page forever) ends on the page of seen postings.
  const loopN = { n: 0 };
  const loop = await quiet(() => amazon.fetch({ name: 'Loop', amazon: {} }, { transport: 'http', async fetchJson() { loopN.n++; return { hits: 9000, jobs: Array.from({ length: 100 }, (_, i) => ({ title: `L${i}`, job_path: `/en/jobs/${i}/l` })) }; }, async fetchText() { return ''; } }));
  if (loopN.n === 2 && loop.result.length === 100 && loop.result.truncated?.reason === 'repeated-page') pass('amazon.fetch stops when a page repeats only already-seen postings, reported partial while hits says more remain');
  else fail(`amazon loop: ${loopN.n} calls, ${loop.result.length} jobs`);

  // A board that is an exact multiple of the page size ends on an observed empty page, untruncated.
  const exactN = { n: 0 };
  const exact = await quiet(() => amazon.fetch({ name: 'Exact', amazon: {} }, board(3000, exactN)));
  if (exactN.n === 31 && exact.result.length === 3000 && !exact.result.truncated && exact.lines.length === 0)
    pass('amazon.fetch reads an exact-multiple board to its empty page, untruncated');
  else fail(`amazon exact multiple: ${exactN.n} calls, ${exact.result.length} jobs, ${JSON.stringify(exact.lines)}`);

  // A health probe (ctx.maxPages = 1) reads one page and is not a truncation.
  const probeN = { n: 0 };
  const probe = await quiet(() => amazon.fetch({ name: 'Probe', amazon: {} }, { ...board(3171, probeN), maxPages: 1 }));
  if (probeN.n === 1 && probe.result.length === 100 && !probe.result.truncated && probe.lines.length === 0)
    pass('amazon.fetch honours ctx.maxPages for a probe, silently');
  else fail(`amazon probe: ${probeN.n} calls, ${probe.result.length} jobs, ${JSON.stringify(probe.lines)}`);

  // amazon.jobs refuses a request in-band: HTTP 200, an `error` string and
  // `jobs: null` (the shape measured live for an out-of-range result_limit).
  // That is not an empty board, so it must not read as "no open roles".
  const refused = { error: 'Result limit cannot be greater than 100, Cannot return more than 10000 results', hits: 0, facets: {}, content: {}, jobs: null };
  const fetchWith = async (pages) => {
    let n = 0;
    try {
      const result = await quiet(() => amazon.fetch({ name: 'Amazon', amazon: {} }, { transport: 'http', async fetchJson() { return pages[Math.min(n++, pages.length - 1)]; }, async fetchText() { return ''; } }));
      return { jobs: result.result };
    } catch (err) {
      return { error: err.message };
    }
  };
  const inBand = await fetchWith([refused]);
  if (inBand.error?.includes('unexpected response for Amazon') && inBand.error.includes('Result limit cannot be greater than 100')) pass('amazon.fetch throws on an in-band error response instead of reading it as an empty board');
  else fail(`amazon in-band error: ${JSON.stringify(inBand)}`);
  const notBoard = await fetchWith([{ message: 'Service Unavailable' }]);
  if (notBoard.error?.includes('expected jobs[], got: [message]')) pass('amazon.fetch throws on a response with no jobs list, naming its keys');
  else fail(`amazon non-board response: ${JSON.stringify(notBoard)}`);
  const emptyBoard = await fetchWith([{ error: null, hits: 0, facets: {}, content: {}, jobs: [] }]);
  if (Array.isArray(emptyBoard.jobs) && emptyBoard.jobs.length === 0 && !emptyBoard.error) pass('amazon.fetch still reads jobs: [] as an empty board');
  else fail(`amazon empty board: ${JSON.stringify(emptyBoard)}`);
  const fullPage = { error: null, hits: 300, jobs: Array.from({ length: 100 }, (_, i) => ({ title: `Role ${i}`, job_path: `/en/jobs/${900000 + i}/role` })) };
  const laterRefused = await fetchWith([fullPage, refused]);
  // A later page refused in-band (outside the result window) is a failed page:
  // what was read is kept and the board is reported partial (fetch-error).
  if (laterRefused.jobs?.length === 100 && laterRefused.jobs.truncated?.reason === 'fetch-error') pass('amazon.fetch keeps what was read when a later page is refused in-band, reported partial (fetch-error)');
  else fail(`amazon later in-band error: ${JSON.stringify(laterRefused).slice(0, 200)}`);
} catch (e) {
  fail(`amazon provider tests crashed: ${e.message}`);
}

