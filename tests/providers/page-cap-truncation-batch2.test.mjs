// tests/providers/page-cap-truncation-batch2.test.mjs — a page cap is a short read (2).
//
// beesite and rheinmetall each stop their page walk at a request-count safety
// cap and said nothing when they did, so a board cut short was counted as
// scanned and logged `reachable` in the portal-health ledger. Each now sets the
// canonical `jobs.truncated = { reason, fetched }` when the walk ends at the cap
// rather than at the end of the results. tests/providers/page-cap-truncation
// covers the first three providers with the same fix.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — page-cap truncation (batch 2)');

try {
  const beesite = (await import(pathToFileURL(join(ROOT, 'providers/beesite.mjs')).href)).default;
  const rheinmetall = (await import(pathToFileURL(join(ROOT, 'providers/rheinmetall.mjs')).href)).default;
  const { boardTruncation } = await import(pathToFileURL(join(ROOT, 'lib/board-truncation.mjs')).href);

  // --- beesite: SearchResultCountAll says how many postings the board has.
  const mkItem = (id, title, uri) => ({ MatchedObjectId: String(id), MatchedObjectDescriptor: { PositionID: `x${id}`, PositionTitle: title, PositionURI: uri, PositionLocation: [{ CityName: 'Bremen' }], PublicationStartDate: '2026-07-04' } });
  const beePage = (ids, all) => ({ SearchResult: { SearchResultCount: ids.length, SearchResultCountAll: all, SearchResultItems: ids.map((i) => mkItem(i, `Job ${i}`, `https://jobs.example.com/j-${i}`)) } });
  {
    const ctx = { sleep: async () => {}, fetchJson: async () => beePage(Array.from({ length: 100 }, (_, i) => i + 1), 400) };
    const jobs = await beesite.fetch({ name: 'MB', api: 'https://x.app.beesite.de', max_pages: 1 }, ctx);
    const t = boardTruncation(jobs);
    if (t && t.reason === 'page-cap' && t.fetched === 100) pass('beesite reports a page-cap short read when the board has more postings');
    else fail(`beesite cap truncation = ${JSON.stringify(t)}`);
  }
  {
    // Exactly MAX_JOBS postings: the walk stops on the job cap and the board
    // has nothing left, so it was read whole.
    let calls = 0;
    const ctx = { sleep: async () => {}, fetchJson: async () => {
      calls += 1;
      const ids = Array.from({ length: 100 }, (_, i) => (calls - 1) * 100 + i + 1);
      return beePage(ids, 1000);
    } };
    const jobs = await beesite.fetch({ name: 'MB', api: 'https://x.app.beesite.de' }, ctx);
    if (jobs.length === 1000 && boardTruncation(jobs) === null) pass('beesite does not flag a 1,000-posting board read whole at the 1,000 job cap');
    else fail(`beesite exactly-at-cap board: ${jobs.length} jobs, ${JSON.stringify(boardTruncation(jobs))}`);
  }
  {
    const ctx = { sleep: async () => {}, fetchJson: async () => beePage([1, 2], 2) };
    const jobs = await beesite.fetch({ name: 'MB', api: 'https://x.app.beesite.de' }, ctx);
    if (boardTruncation(jobs) === null && jobs.length === 2) pass('beesite stays quiet when the board ends inside the cap');
    else fail(`beesite natural end flagged = ${JSON.stringify(boardTruncation(jobs))}`);
  }
  {
    const ctx = { sleep: async () => {}, fetchJson: async () => beePage(Array.from({ length: 100 }, (_, i) => i + 1), 400), maxPages: 1 };
    const jobs = await beesite.fetch({ name: 'MB', api: 'https://x.app.beesite.de' }, ctx);
    if (boardTruncation(jobs) === null) pass('beesite does not report a cap a health probe chose itself');
    else fail(`beesite probe flagged = ${JSON.stringify(boardTruncation(jobs))}`);
  }

  // --- rheinmetall: ?page=N is clamped past the end, so a repeated page is the
  // real end of the list and the cap is the silent cut.
  const card = (id, title, org) => '<div class="flex gap-0.5 group">'
    + `<a href="/en/job/slug_${id}/${id}" target="_blank">img</a>`
    + `<div><a href="/en/job/slug_${id}/${id}"><div class="text-sm font-bold md:text-xl mb-2">${title}</div></a>`
    + `<div class="flex flex-wrap mr-6"> ${org} </div></div>`
    + `<a href="/en/job/slug_${id}/${id}">arrow</a>`
    + '</div>';
  {
    let calls = 0;
    const ctx = { sleep: async () => {}, fetchText: async () => { calls += 1; return `<html>${card(String(calls), `Role ${calls}`, 'Rheinmetall AG | Kassel')}</html>`; } };
    const jobs = await rheinmetall.fetch({ name: 'Rheinmetall', api: 'https://www.rheinmetall.com/en/career/vacancies', max_pages: 1 }, ctx);
    const t = boardTruncation(jobs);
    if (t && t.reason === 'page-cap' && t.fetched === 1) pass('rheinmetall reports a page-cap short read when the walk stops at the cap');
    else fail(`rheinmetall cap truncation = ${JSON.stringify(t)}`);
  }
  {
    const page = `<html>${card('111', 'Fertigungssteuerer', 'Rheinmetall Landsysteme GmbH | Kassel')}</html>`;
    const ctx = { sleep: async () => {}, fetchText: async () => page };
    const jobs = await rheinmetall.fetch({ name: 'Rheinmetall', api: 'https://www.rheinmetall.com/en/career/vacancies' }, ctx);
    if (boardTruncation(jobs) === null && jobs.length === 1) pass('rheinmetall stays quiet when the server clamps to the last page');
    else fail(`rheinmetall clamp flagged = ${JSON.stringify(boardTruncation(jobs))}`);
  }
} catch (e) {
  fail(`page-cap truncation batch 2 tests crashed: ${e.message}`);
}
