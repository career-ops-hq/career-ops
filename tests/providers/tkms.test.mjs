// tests/providers/tkms.test.mjs — TKMS filter/query JSON API.
import { pass, fail, ROOT, captureConsoleErrors } from '../helpers.mjs';
import { boardTruncation } from '../../lib/board-truncation.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — tkms (filter/query JSON API)');
try {
  const tkmsModule = await import(pathToFileURL(join(ROOT, 'providers/tkms.mjs')).href);
  const tkms = tkmsModule.default;
  const { resolveConfig: tkConfig, slugify: tkSlug, parseTkmsDate, tkmsLocation, parseQuery } = tkmsModule;

  if (tkms.id === 'tkms') pass('tkms.id is "tkms"');
  else fail(`tkms.id is ${JSON.stringify(tkms.id)}`);

  const tkCfg = tkConfig({ api: 'https://jobs.tkmsgroup.com/en', tkms: { subclient: 'tkms', locale: 'en' } });
  if (tkCfg && tkCfg.queryApi === 'https://jobs.tkmsgroup.com/api/filter/query' && tkCfg.subclient === 'tkms' && tkCfg.locale === 'en') {
    pass('tkms.resolveConfig() parses host, subclient, locale');
  } else {
    fail(`tkms.resolveConfig() wrong: ${JSON.stringify(tkCfg)}`);
  }
  if (tkms.detect({ careers_url: 'https://evil.com/x.jobs.tkmsgroup.com' }) === null && tkms.detect({ careers_url: 'https://jobs.tkmsgroup.com.evil.com/x' }) === null) {
    pass('tkms.detect() rejects spoofed hosts');
  } else {
    fail('tkms.detect() should reject spoofed hosts');
  }

  // resolveConfig — HTTPS-only. The API fetch uses redirect: 'error', so a
  // plain-HTTP origin would both send the request in cleartext and hard-fail
  // on any HTTPS redirect; reject it up front instead.
  if (tkConfig({ api: 'http://jobs.tkmsgroup.com/en' }) === null) pass('tkms.resolveConfig() rejects a plain-HTTP origin');
  else fail('tkms.resolveConfig() should reject http:');

  if (tkSlug('Systemingenieur IT (m/w/d)') === 'Systemingenieur-IT-m-w-d') pass('tkms.slugify() builds a clean slug');
  else fail(`tkms.slugify() wrong: ${tkSlug('Systemingenieur IT (m/w/d)')}`);

  if (parseTkmsDate({ postingDate_timestamp: 1783029600 }) === 1783029600000) pass('tkms.parseTkmsDate() prefers the epoch-seconds timestamp');
  else fail('tkms.parseTkmsDate() timestamp wrong');
  if (parseTkmsDate({ postingDate: '2026-07-02T22:00:00' }) === Date.parse('2026-07-02T22:00:00Z')) pass('tkms.parseTkmsDate() falls back to the ISO stamp (as UTC)');
  else fail('tkms.parseTkmsDate() ISO fallback wrong');

  if (tkmsLocation({ locations: [{ cityState: 'Kiel, Schleswig-Holstein' }, { cityState: 'Emden, Lower Saxony' }] }) === 'Kiel, Schleswig-Holstein / Emden, Lower Saxony') pass('tkms.tkmsLocation() joins the locations array');
  else fail('tkms.tkmsLocation() array join wrong');
  if (tkmsLocation({ city: 'Kiel', country: 'Germany' }) === 'Kiel, Germany') pass('tkms.tkmsLocation() falls back to flat city/country');
  else fail('tkms.tkmsLocation() flat fallback wrong');

  // parseQuery — id/title required; URL from origin+locale+slug+id, with the
  // locale and id path segments percent-encoded.
  const tkJson = { totalHits: 330, nextPage: 1, jobs: [
    { data: { id: '964694', title: 'Schiffbauer (m/w/d)', city: 'Kiel', country: 'Germany', postingDate_timestamp: 1783029600, locations: [{ cityState: 'Kiel, Schleswig-Holstein' }] } },
    { data: { id: '', title: 'No id' } },
    { data: { id: '5', title: '' } },
    { data: { id: '12/34', title: 'Slash Id' } },
  ] };
  const { total: tkTotal, nextPage: tkNext, rows: tkRows } = parseQuery(tkJson, { origin: 'https://jobs.tkmsgroup.com', locale: 'en' });
  if (tkTotal === 330 && tkNext === 1 && tkRows.length === 2) pass('tkms.parseQuery() reads total/nextPage and drops id/title-less records');
  else fail(`tkms.parseQuery() wrong: total=${tkTotal} next=${tkNext} rows=${tkRows.length}`);
  if (tkRows[0]?.url === 'https://jobs.tkmsgroup.com/en/job/Schiffbauer-m-w-d/964694') pass('tkms.parseQuery() builds {origin}/{locale}/job/{slug}/{id}');
  else fail(`tkms.parseQuery() url wrong: ${JSON.stringify(tkRows[0]?.url)}`);
  if (tkRows[1]?.url === 'https://jobs.tkmsgroup.com/en/job/Slash-Id/12%2F34') pass('tkms.parseQuery() percent-encodes an id path segment');
  else fail(`tkms.parseQuery() encoding wrong: ${JSON.stringify(tkRows[1]?.url)}`);

  // The configured locale is a trusted portals.yml segment. A structural
  // character in it is percent-encoded so the URL stays well-formed (not
  // spliced in raw); a lone surrogate — a genuine config error — throws out of
  // parseQuery loudly rather than silently dropping every posting one by one.
  const tkLocaleJson = { totalHits: 1, nextPage: null, jobs: [{ data: { id: '1', title: 'Job' } }] };
  const { rows: tkOddLocale } = parseQuery(tkLocaleJson, { origin: 'https://jobs.tkmsgroup.com', locale: 'x/y' });
  if (tkOddLocale[0]?.url === 'https://jobs.tkmsgroup.com/x%2Fy/job/Job/1') pass('tkms.parseQuery() percent-encodes a structural char in the configured locale');
  else fail(`tkms.parseQuery() locale encoding wrong: ${JSON.stringify(tkOddLocale[0]?.url)}`);
  let tkThrew = false;
  try { parseQuery(tkLocaleJson, { origin: 'https://jobs.tkmsgroup.com', locale: 'e\uD800n' }); } catch { tkThrew = true; }
  if (tkThrew) pass('tkms.parseQuery() throws on a lone-surrogate configured locale (loud config error, not a silent empty page)');
  else fail('tkms.parseQuery() should throw on a lone-surrogate configured locale');

  // fetch — paginates by page until nextPage===null, dedups, sends subclient.
  const tkPage = (ids, next) => ({ totalHits: 40, nextPage: next, jobs: ids.map((i) => ({ data: { id: String(i), title: `Job ${i}`, city: 'Kiel', country: 'Germany' } })) });
  const tkPages = [tkPage([1, 2], 1), tkPage([2, 3], null)];
  let tkCalls = 0;
  let tkSawSub = null;
  const tkCtx = { sleep: async () => {}, fetchJson: async (url, opts) => { const b = JSON.parse(opts.body); tkSawSub = b.subclient; if (b.page !== tkCalls) throw new Error('bad page'); return tkPages[tkCalls++] ?? tkPage([], null); } };
  const tkJobs = await tkms.fetch({ name: 'TKMS', api: 'https://jobs.tkmsgroup.com/en' }, tkCtx);
  if (tkJobs.length === 3 && tkCalls === 2 && tkSawSub === 'tkms') pass('tkms.fetch() paginates via page/nextPage, dedups, sends subclient');
  else fail(`tkms.fetch() returned ${tkJobs.length} jobs after ${tkCalls} calls (sub=${tkSawSub})`);

  // Pagination ends only on proof of the board's end (providers/_paginate.mjs).
  // The old caps were 60 pages / 1,000 postings; a 5,000-posting board (250
  // pages of 20) is read whole and ends on nextPage === null.
  const tkBig = (TOTAL, calls) => ({ sleep: async () => {}, fetchJson: async (_u, opts) => {
    calls.n++;
    const { page } = JSON.parse(opts.body);
    const from = page * 20;
    const n = Math.max(0, Math.min(20, TOTAL - from));
    const last = from + n >= TOTAL;
    return { totalHits: TOTAL, nextPage: last ? null : page + 1, jobs: Array.from({ length: n }, (_, i) => ({ data: { id: String(from + i), title: `Job ${from + i}`, city: 'Kiel' } })) };
  } });
  {
    let calls = { n: 0 };
    const big = await captureConsoleErrors(() => tkms.fetch({ name: 'Big', api: 'https://jobs.tkmsgroup.com/en' }, tkBig(5000, calls)));
    if (big.result.length === 5000 && new Set(big.result.map((j) => j.url)).size === 5000 && calls.n === 250 && big.errors.length === 0 && !boardTruncation(big.result) && !('id' in big.result[0])) {
      pass('tkms.fetch() reads a 5,000-posting board (5x the old 1,000-job cap) whole, ending on nextPage === null');
    } else fail(`tkms big board: ${big.result.length} jobs, ${calls.n} calls, errors=${JSON.stringify(big.errors)}`);

    calls = { n: 0 };
    const probe = await captureConsoleErrors(() => tkms.fetch({ name: 'Probe', api: 'https://jobs.tkmsgroup.com/en' }, { ...tkBig(5000, calls), maxPages: 1 }));
    if (probe.result.length === 20 && calls.n === 1 && probe.errors.length === 0 && !boardTruncation(probe.result)) pass('tkms.fetch() probe (ctx.maxPages: 1) reads one page, unreported');
    else fail(`tkms probe: ${probe.result.length} jobs, ${calls.n} calls, errors=${JSON.stringify(probe.errors)}`);

    calls = { n: 0 };
    const sample = await captureConsoleErrors(() => tkms.fetch({ name: 'Sampled', api: 'https://jobs.tkmsgroup.com/en', max_pages: 3 }, tkBig(5000, calls)));
    const t = boardTruncation(sample.result);
    if (sample.result.length === 60 && calls.n === 3 && t?.reason === 'entry-limit' && sample.errors.length === 1 && /Sampled partly read \(entry-limit/.test(sample.errors[0])) {
      pass('tkms.fetch() entry max_pages is a reported partial read (entry-limit), never silent');
    } else fail(`tkms entry max_pages: ${sample.result.length} jobs, ${calls.n} calls, t=${JSON.stringify(t)}, errors=${JSON.stringify(sample.errors)}`);

    // A page of only id-less records is progress, not the end of the board.
    calls = { n: 0 };
    const skipped = await tkms.fetch({ name: 'Skip', api: 'https://jobs.tkmsgroup.com/en' }, { sleep: async () => {}, fetchJson: async () => {
      calls.n++;
      if (calls.n === 1) return { nextPage: 1, jobs: Array.from({ length: 20 }, (_, i) => ({ data: { id: `x${i}`, title: '' } })) };
      return { nextPage: null, jobs: [{ data: { id: '9', title: 'Real' } }] };
    } });
    if (skipped.length === 1 && calls.n === 2) pass('tkms.fetch() a page of only skipped records does not end the walk');
    else fail(`tkms skipped page: ${skipped.length} jobs, ${calls.n} calls`);

    // A later response without a `jobs` array is a page that could not be
    // read: reported partial (malformed-page), never the board's end.
    calls = { n: 0 };
    const noEnv = await captureConsoleErrors(() => tkms.fetch({ name: 'NoEnv', api: 'https://jobs.tkmsgroup.com/en' }, { sleep: async () => {}, fetchJson: async () => {
      calls.n++;
      if (calls.n === 1) return { nextPage: 1, jobs: [{ data: { id: '1', title: 'One' } }] };
      return { error: 'maintenance' };
    } }));
    if (noEnv.result.length === 1 && boardTruncation(noEnv.result)?.reason === 'malformed-page') pass('tkms.fetch() a later page with no jobs array is a reported partial read, not the end');
    else fail(`tkms missing envelope: ${noEnv.result.length} jobs, t=${JSON.stringify(boardTruncation(noEnv.result))}`);

    // An object id is no id: it costs that record, never the page (no throw).
    const objId = await tkms.fetch({ name: 'Obj', api: 'https://jobs.tkmsgroup.com/en' }, { sleep: async () => {}, fetchJson: async () => ({ nextPage: null, jobs: [{ data: { id: { toString: null }, title: 'Bad' } }, { data: { id: '2', title: 'Good' } }] }) });
    if (objId.length === 1 && objId[0].title === 'Good') pass('tkms.fetch() skips a record whose id is an object instead of failing the page');
    else fail(`tkms object id: ${JSON.stringify(objId)}`);
  }
} catch (e) {
  fail(`tkms provider tests crashed: ${e.message}`);
}
