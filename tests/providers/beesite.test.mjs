// tests/providers/beesite.test.mjs — moved verbatim from test-all.mjs (#1440).
import { pass, fail, ROOT, captureConsoleErrors } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — beesite (milch \& zucker GJB search API)');
try {
  const beesiteModule = await import(pathToFileURL(join(ROOT, 'providers/beesite.mjs')).href);
  const beesite = beesiteModule.default;
  const { resolveConfig: beeConfig, buildSearchUrl, parseBeesiteDate, parseSearchResult } = beesiteModule;

  if (beesite.id === 'beesite') pass('beesite.id is "beesite"');
  else fail(`beesite.id is ${JSON.stringify(beesite.id)}`);

  // resolveConfig — host-anchored, config block passthrough.
  const bCfg = beeConfig({
    api: 'https://mercedes-benz-beesite-production-gjb.app.beesite.de',
    beesite: { languageCode: 'DE', searchCriteria: [{ CriterionName: 'PositionLocation.Country', CriterionValue: [329] }] },
  });
  if (bCfg && bCfg.searchApi === 'https://mercedes-benz-beesite-production-gjb.app.beesite.de/search' && bCfg.languageCode === 'DE' && bCfg.searchCriteria.length === 1) {
    pass('beesite.resolveConfig() parses host and passes the beesite config block through');
  } else {
    fail(`beesite.resolveConfig() wrong: ${JSON.stringify(bCfg)}`);
  }
  if (beesite.detect({ careers_url: 'https://evil.com/x.beesite.de' }) === null && beesite.detect({ careers_url: 'https://beesite.de.evil.com/x' }) === null) {
    pass('beesite.detect() rejects path- and suffix-spoofed hosts');
  } else {
    fail('beesite.detect() should reject spoofed hosts');
  }

  // buildSearchUrl — FirstItem lands in the encoded payload.
  const bUrl = buildSearchUrl(bCfg, 101);
  if (bUrl.startsWith(bCfg.searchApi + '?data=') && decodeURIComponent(bUrl).includes('"FirstItem":101') && decodeURIComponent(bUrl).includes('"CriterionValue":[329]')) {
    pass('beesite.buildSearchUrl() encodes FirstItem and the pinned criteria');
  } else {
    fail(`beesite.buildSearchUrl() wrong: ${bUrl.slice(0, 140)}`);
  }

  if (parseBeesiteDate('2026-07-04') === Date.UTC(2026, 6, 4) && parseBeesiteDate('junk') === undefined) pass('beesite.parseBeesiteDate() reads YYYY-MM-DD, rejects junk');
  else fail('beesite.parseBeesiteDate() wrong');

  // parseSearchResult — id/title/absolute-URL required, cities joined.
  const mkItem = (id, title, uri) => ({ MatchedObjectId: String(id), MatchedObjectDescriptor: { PositionID: `x${id}`, PositionTitle: title, PositionURI: uri, PositionLocation: [{ CityName: 'Bremen' }, { CityName: 'Berlin' }], PublicationStartDate: '2026-07-04' } });
  const beeJson = { SearchResult: { SearchResultCount: 2, SearchResultCountAll: 42, SearchResultItems: [
    mkItem(1, 'IT Architect', 'https://jobs.example.com/a-1'),
    { MatchedObjectId: '2', MatchedObjectDescriptor: { PositionTitle: 'No URI — dropped', PositionURI: '/relative' } },
  ] } };
  const { total: beeTotal, rows: beeRows } = parseSearchResult(beeJson);
  if (beeTotal === 42 && beeRows.length === 1 && beeRows[0].location === 'Bremen / Berlin' && beeRows[0].postedAt === Date.UTC(2026, 6, 4)) {
    pass('beesite.parseSearchResult() maps items, joins cities, drops non-absolute URIs');
  } else {
    fail(`beesite.parseSearchResult() wrong: total=${beeTotal} rows=${JSON.stringify(beeRows)}`);
  }

  // fetch — paginates by FirstItem until SearchResultCountAll, dedups.
  const beePage = (ids) => ({ SearchResult: { SearchResultCount: ids.length, SearchResultCountAll: 150, SearchResultItems: ids.map((i) => mkItem(i, `Job ${i}`, `https://jobs.example.com/j-${i}`)) } });
  const beePages = [beePage(Array.from({ length: 100 }, (_, i) => i + 1)), beePage([100, 101, 102])];
  let beeCalls = 0;
  const beeSeen = [];
  const beeCtx = { sleep: async () => {}, fetchJson: async (url) => { beeSeen.push(decodeURIComponent(url)); return beePages[beeCalls++] ?? beePage([]); } };
  const beeJobs = await beesite.fetch({ name: 'MB', api: 'https://x.app.beesite.de' }, beeCtx);
  if (beeJobs.length === 102 && beeCalls === 2 && beeSeen[1].includes('"FirstItem":101')) pass('beesite.fetch() paginates via FirstItem and dedups across pages');
  else fail(`beesite.fetch() returned ${beeJobs.length} jobs after ${beeCalls} calls`);

  // No page or job cap (old: 40 pages / 1,000 jobs): a 5,000-posting board is
  // read whole and ends on its short last page.
  const { boardTruncation } = await import(pathToFileURL(join(ROOT, 'lib/board-truncation.mjs')).href);
  const BIG = 5_050;
  const bigPage = (first) => ({ SearchResult: { SearchResultCount: 0, SearchResultCountAll: BIG, SearchResultItems: Array.from({ length: Math.max(0, Math.min(100, BIG - first + 1)) }, (_, i) => mkItem(first + i, `Job ${first + i}`, `https://jobs.example.com/j-${first + i}`)) } });
  const firstOf = (url) => JSON.parse(new URL(url).searchParams.get('data')).SearchParameters.FirstItem;
  let bigCalls = 0;
  const bigCtx = (over = {}) => ({ sleep: async () => {}, fetchJson: async (url) => { bigCalls++; return bigPage(firstOf(url)); }, ...over });
  const { result: bigJobs, errors: bigErr } = await captureConsoleErrors(() => beesite.fetch({ name: 'MB', api: 'https://x.app.beesite.de' }, bigCtx()));
  if (bigJobs.length === BIG && new Set(bigJobs.map((j) => j.url)).size === BIG && bigCalls === 51 && bigErr.length === 0 && !boardTruncation(bigJobs)) pass('beesite.fetch() reads a 5,050-posting board whole (51 requests, no cap)');
  else fail(`beesite big board: ${bigJobs.length} jobs, ${bigCalls} calls, t=${JSON.stringify(boardTruncation(bigJobs))}`);

  // A page whose rows were all rejected is progress, not "nothing new".
  bigCalls = 0;
  const holeCtx = { sleep: async () => {}, fetchJson: async (url) => { bigCalls++; const f = firstOf(url); if (f === 1) return { SearchResult: { SearchResultCountAll: 150, SearchResultItems: Array.from({ length: 100 }, (_, i) => ({ MatchedObjectId: `bad${i}`, MatchedObjectDescriptor: { PositionTitle: 'x', PositionURI: '/rel' } })) } }; return bigPage(f).SearchResult.SearchResultItems.length ? { SearchResult: { SearchResultCountAll: 150, SearchResultItems: Array.from({ length: 50 }, (_, i) => mkItem(f + i, `Job ${f + i}`, `https://jobs.example.com/j-${f + i}`)) } } : bigPage(f); } };
  const holes = await beesite.fetch({ name: 'MB', api: 'https://x.app.beesite.de' }, holeCtx);
  if (holes.length === 50 && bigCalls === 2) pass('beesite.fetch() walks past a page whose rows were all rejected');
  else fail(`beesite holes: ${holes.length} jobs, ${bigCalls} calls`);

  // A server ignoring FirstItem ends on the repeated page.
  bigCalls = 0;
  const loop = await beesite.fetch({ name: 'MB', api: 'https://x.app.beesite.de' }, { sleep: async () => {}, fetchJson: async () => { bigCalls++; return bigPage(1); } });
  if (loop.length === 100 && bigCalls === 2 && boardTruncation(loop)?.reason === 'repeated-page') pass('beesite.fetch() ends on a page of ids already seen, reported partial while the count says more remain');
  else fail(`beesite loop: ${loop.length} jobs, ${bigCalls} calls`);

  // Probe: one page, silent.
  bigCalls = 0;
  const { result: probe, errors: probeErr } = await captureConsoleErrors(() => beesite.fetch({ name: 'MB', api: 'https://x.app.beesite.de' }, bigCtx({ maxPages: 1 })));
  if (probe.length === 100 && bigCalls === 1 && !boardTruncation(probe) && probeErr.length === 0) pass('beesite.fetch() under a probe (ctx.maxPages: 1) reads one page, silent');
  else fail(`beesite probe: ${probe.length} jobs, ${bigCalls} calls`);

  // Entry max_pages / max_jobs: an explicit sample, reported entry-limit.
  bigCalls = 0;
  const { result: limited, errors: limErr } = await captureConsoleErrors(() => beesite.fetch({ name: 'MB', api: 'https://x.app.beesite.de', max_pages: 3 }, bigCtx()));
  if (limited.length === 300 && bigCalls === 3 && boardTruncation(limited)?.reason === 'entry-limit' && limErr.some((m) => /partly read/.test(String(m)))) pass('beesite.fetch() honours entry max_pages, reported entry-limit');
  else fail(`beesite max_pages: ${limited.length} jobs, ${bigCalls} calls, t=${JSON.stringify(boardTruncation(limited))}`);
  const { result: lj } = await captureConsoleErrors(() => beesite.fetch({ name: 'MB', api: 'https://x.app.beesite.de', max_jobs: 250 }, bigCtx()));
  if (lj.length === 250 && boardTruncation(lj)?.reason === 'entry-limit') pass('beesite.fetch() honours entry max_jobs (newest first), reported entry-limit');
  else fail(`beesite max_jobs: ${lj.length}, t=${JSON.stringify(boardTruncation(lj))}`);
  // A malformed MatchedObjectId drops that item only; the page's valid items
  // are kept (PRRT_kwDOR50T8s7FbQDH). A transient later-page 503 is retried by
  // the shared walk (PRRT_kwDOR50T8s7FbQDK); a page with no SearchResultItems
  // list is a failed page, not the end.
  {
    const bad = { MatchedObjectId: { toString: null } };
    const one = await beesite.fetch({ name: 'MB', api: 'https://x.app.beesite.de' }, { sleep: async () => {}, fetchJson: async () => ({ SearchResult: { SearchResultCountAll: 2, SearchResultItems: [bad, mkItem(1, 'Job 1', 'https://jobs.example.com/j-1')] } }) });
    if (one.length === 1 && !boardTruncation(one)) pass('beesite.fetch() skips an item with a malformed MatchedObjectId instead of throwing');
    else fail(`beesite malformed id: ${one.length}`);
    let n = 0;
    const retried = await beesite.fetch({ name: 'MB', api: 'https://x.app.beesite.de' }, { sleep: async () => {}, fetchJson: async (url) => {
      const f = firstOf(url);
      if (f > 1 && n++ === 0) throw Object.assign(new Error('HTTP 503'), { status: 503 });
      return f === 1 ? bigPage(1) : { SearchResult: { SearchResultCountAll: 100, SearchResultItems: [] } };
    } });
    if (retried.length === 100 && !boardTruncation(retried) && n === 2) pass('beesite.fetch() retries a transient later-page 503');
    else fail(`beesite retry: ${retried.length} n=${n} ${JSON.stringify(boardTruncation(retried))}`);
    const { result: bent } = await captureConsoleErrors(() => beesite.fetch({ name: 'MB', api: 'https://x.app.beesite.de' }, { sleep: async () => {}, fetchJson: async (url) => (firstOf(url) === 1 ? bigPage(1) : { SearchResult: { error: 'x' } }) }));
    if (bent.length === 100 && boardTruncation(bent)?.reason === 'malformed-page') pass('beesite.fetch() reports a later page without SearchResultItems as malformed-page, not the end');
    else fail(`beesite malformed page: ${bent.length} ${JSON.stringify(boardTruncation(bent))}`);
  }
} catch (e) {
  fail(`beesite provider tests crashed: ${e.message}`);
}
