// tests/providers/page-cap-truncation.test.mjs — a page cap is a short read.
//
// nofluffjobs, justjoin and tkms each walk pages until the feed runs out or a
// safety cap stops them, and each had the evidence of a short read in hand
// (`totalPages`, `meta.next.cursor`, `nextPage`) and threw it away. The board
// was then counted as scanned and logged `reachable` in the portal-health
// ledger, so missing postings looked like a complete read. lib/board-truncation
// reads the canonical `jobs.truncated` these now set.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — page-cap truncation');

try {
  const nfj = (await import(pathToFileURL(join(ROOT, 'providers/nofluffjobs.mjs')).href)).default;
  const jj = (await import(pathToFileURL(join(ROOT, 'providers/justjoin.mjs')).href)).default;
  const tkms = (await import(pathToFileURL(join(ROOT, 'providers/tkms.mjs')).href)).default;
  const { boardTruncation } = await import(pathToFileURL(join(ROOT, 'lib/board-truncation.mjs')).href);

  const posting = (n) => ({ title: `Job ${n}`, name: 'Acme', url: `acme-job-${n}`, reference: `ref-${n}` });

  // --- nofluffjobs: totalPages says how many pages the search has.
  {
    const pages = { 1: { postings: [posting(1), posting(2)], totalPages: 7 }, 2: { postings: [posting(3), posting(4)], totalPages: 7 } };
    const ctx = { fetchJson: async (url) => pages[new URL(url).searchParams.get('pageTo')] };
    const jobs = await nfj.fetch({ api: 'https://nofluffjobs.com/api/search/posting', max_pages: 2 }, ctx);
    const t = boardTruncation(jobs);
    if (t && t.reason === 'page-cap' && t.fetched === 4) {
      pass('nofluffjobs reports a page-cap short read when totalPages is still ahead');
    } else {
      fail(`nofluffjobs cap truncation = ${JSON.stringify(t)}`);
    }
  }
  {
    const pages = { 1: { postings: [posting(1)], totalPages: 1 } };
    const ctx = { fetchJson: async (url) => pages[new URL(url).searchParams.get('pageTo')] };
    const jobs = await nfj.fetch({ api: 'https://nofluffjobs.com/api/search/posting', max_pages: 5 }, ctx);
    if (boardTruncation(jobs) === null && jobs.length === 1) {
      pass('nofluffjobs stays quiet when the search ends inside the cap');
    } else {
      fail(`nofluffjobs natural end flagged = ${JSON.stringify(boardTruncation(jobs))}`);
    }
  }
  {
    const ctx = { fetchJson: async () => ({ postings: [posting(1)], totalPages: 9 }), maxPages: 1 };
    const jobs = await nfj.fetch({ api: 'https://nofluffjobs.com/api/search/posting' }, ctx);
    if (boardTruncation(jobs) === null) {
      pass('nofluffjobs does not report a cap a health probe chose itself');
    } else {
      fail(`nofluffjobs probe flagged = ${JSON.stringify(boardTruncation(jobs))}`);
    }
  }

  // --- justjoin: a cursor still pointing at more offers.
  {
    const offer = (n) => ({ slug: `acme-dev-${n}`, title: `Dev ${n}`, companyName: 'Acme', workplaceType: 'remote' });
    let call = 0;
    const ctx = {
      fetchJson: async () => {
        call += 1;
        return { data: [offer(call * 2 - 1), offer(call * 2)], meta: { next: { cursor: call * 2 } } };
      },
    };
    const jobs = await jj.fetch({ careers_url: 'https://justjoin.it/job-offers/all-locations', max_pages: 2 }, ctx);
    const t = boardTruncation(jobs);
    if (t && t.reason === 'page-cap' && t.fetched === 4) {
      pass('justjoin reports a page-cap short read when a next cursor remains');
    } else {
      fail(`justjoin cap truncation = ${JSON.stringify(t)}`);
    }
  }
  {
    const offer = (n) => ({ slug: `acme-dev-${n}`, title: `Dev ${n}`, companyName: 'Acme', workplaceType: 'remote' });
    let call = 0;
    const ctx = {
      fetchJson: async () => {
        call += 1;
        return { data: [offer(call)], meta: { next: call === 1 ? { cursor: 1 } : null } };
      },
    };
    const jobs = await jj.fetch({ careers_url: 'https://justjoin.it/job-offers/all-locations', max_pages: 5 }, ctx);
    if (boardTruncation(jobs) === null && jobs.length === 2) {
      pass('justjoin stays quiet when the cursor runs out inside the cap');
    } else {
      fail(`justjoin natural end flagged = ${JSON.stringify(boardTruncation(jobs))}`);
    }
  }
  {
    let call = 0;
    const ctx = {
      fetchJson: async () => { call += 1; return { data: [{ slug: `acme-dev-${call}`, title: `Dev ${call}`, companyName: 'Acme' }], meta: { next: { cursor: call } } }; },
      maxPages: 1,
    };
    const jobs = await jj.fetch({ careers_url: 'https://justjoin.it/job-offers/all-locations' }, ctx);
    if (boardTruncation(jobs) === null) pass('justjoin does not report a cap a health probe chose itself');
    else fail(`justjoin probe flagged = ${JSON.stringify(boardTruncation(jobs))}`);
  }

  // --- tkms: nextPage is null only on the real last page.
  {
    const entry = { name: 'TKMS', api: 'https://jobs.tkmsgroup.com/en', tkms: { subclient: 'tkms', locale: 'en' }, max_pages: 1 };
    const ctx = { fetchJson: async () => ({ jobs: [{ data: { id: '1', title: 'Engineer' } }], nextPage: 1, totalHits: 330 }) };
    const jobs = await tkms.fetch(entry, ctx);
    const t = boardTruncation(jobs);
    if (t && t.reason === 'page-cap' && t.fetched === 1) {
      pass('tkms reports a page-cap short read when nextPage is not null');
    } else {
      fail(`tkms cap truncation = ${JSON.stringify(t)}`);
    }
  }
  {
    const entry = { name: 'TKMS', api: 'https://jobs.tkmsgroup.com/en', tkms: { subclient: 'tkms', locale: 'en' }, max_pages: 5 };
    const ctx = { fetchJson: async () => ({ jobs: [{ data: { id: '1', title: 'Engineer' } }], nextPage: null, totalHits: 1 }) };
    const jobs = await tkms.fetch(entry, ctx);
    if (boardTruncation(jobs) === null && jobs.length === 1) pass('tkms stays quiet on the real last page');
    else fail(`tkms last page flagged = ${JSON.stringify(boardTruncation(jobs))}`);
  }
  {
    // Exactly MAX_JOBS postings on the real last page: the row loop stops on
    // the job cap, but nextPage is null, so nothing was left unread.
    const rows = Array.from({ length: 1000 }, (_, i) => ({ data: { id: String(i + 1), title: `Engineer ${i + 1}` } }));
    const entry = { name: 'TKMS', api: 'https://jobs.tkmsgroup.com/en', tkms: { subclient: 'tkms', locale: 'en' }, max_pages: 3 };
    const ctx = { fetchJson: async () => ({ jobs: rows, nextPage: null, totalHits: 1000 }) };
    const jobs = await tkms.fetch(entry, ctx);
    if (jobs.length === 1000 && boardTruncation(jobs) === null) pass('tkms does not flag a 1,000-posting board that ends on its last page');
    else fail(`tkms exactly-at-cap board: ${jobs.length} jobs, ${JSON.stringify(boardTruncation(jobs))}`);
  }
  {
    // 1,001 postings on a page of 1,001: the cap cuts the last page short, so
    // one posting was never read even though nextPage is null.
    const rows = Array.from({ length: 1001 }, (_, i) => ({ data: { id: String(i + 1), title: `Engineer ${i + 1}` } }));
    const entry = { name: 'TKMS', api: 'https://jobs.tkmsgroup.com/en', tkms: { subclient: 'tkms', locale: 'en' }, max_pages: 3 };
    const ctx = { fetchJson: async () => ({ jobs: rows, nextPage: null, totalHits: 1001 }) };
    const jobs = await tkms.fetch(entry, ctx);
    const t = boardTruncation(jobs);
    if (jobs.length === 1000 && t && t.reason === 'job-cap' && t.fetched === 1000) {
      pass('tkms marks a job-cap short read when the cap cuts the last page');
    } else {
      fail(`tkms 1,001-posting board: ${jobs.length} jobs, ${JSON.stringify(t)}`);
    }
  }
  {
    // 999 distinct postings, then a last page whose rows are one new posting and
    // one already seen: the cap stops on the duplicate, but nothing is left
    // unread, so the board is complete (CodeRabbit on #9891).
    let page = 0;
    const first = Array.from({ length: 999 }, (_, i) => ({ data: { id: String(i + 1), title: `Engineer ${i + 1}` } }));
    const last = [{ data: { id: '1000', title: 'Engineer 1000' } }, { data: { id: '1', title: 'Engineer 1' } }];
    const entry = { name: 'TKMS', api: 'https://jobs.tkmsgroup.com/en', tkms: { subclient: 'tkms', locale: 'en' }, max_pages: 5 };
    const ctx = { fetchJson: async () => (page++ === 0 ? { jobs: first, nextPage: 1, totalHits: 1000 } : { jobs: last, nextPage: null, totalHits: 1000 }) };
    const jobs = await tkms.fetch(entry, ctx);
    const t = boardTruncation(jobs);
    if (jobs.length === 1000 && t === null) pass('tkms does not mark a cap cut whose remaining rows were already read');
    else fail(`tkms duplicate-tail page: ${jobs.length} jobs, ${JSON.stringify(t)}`);
  }
  {
    const entry = { name: 'TKMS', api: 'https://jobs.tkmsgroup.com/en', tkms: { subclient: 'tkms', locale: 'en' } };
    const ctx = { fetchJson: async () => ({ jobs: [{ data: { id: '1', title: 'Engineer' } }], nextPage: 1, totalHits: 330 }), maxPages: 1 };
    const jobs = await tkms.fetch(entry, ctx);
    if (boardTruncation(jobs) === null) pass('tkms does not report a cap a health probe chose itself');
    else fail(`tkms probe flagged = ${JSON.stringify(boardTruncation(jobs))}`);
  }
} catch (e) {
  fail(`page-cap truncation tests crashed: ${e.message}`);
}
