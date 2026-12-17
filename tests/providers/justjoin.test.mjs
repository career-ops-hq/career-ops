// tests/providers/justjoin.test.mjs — moved verbatim from test-all.mjs (#1440).
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { boardTruncation } from '../../lib/board-truncation.mjs';

console.log('\nProvider — justjoin');

try {
  const justjoinModule = await import(pathToFileURL(join(ROOT, 'providers/justjoin.mjs')).href);
  const jj = justjoinModule.default;
  const { parseJustJoinResponse } = justjoinModule;

  if (jj.id === 'justjoin') pass('justjoin.id is "justjoin"');
  else fail(`justjoin.id is ${JSON.stringify(jj.id)}`);

  if (jj.detect({ name: 'JustJoin', careers_url: 'https://justjoin.it/job-offers/all-locations' })?.url) {
    pass('justjoin.detect() matches job-offers URL');
  } else {
    fail('justjoin.detect() should match justjoin.it job-offers URL');
  }

  if (jj.detect({ name: 'X', careers_url: 'https://evil.example/justjoin.it/job-offers' }) === null) {
    pass('justjoin.detect() rejects path-spoofed URLs');
  } else {
    fail('justjoin.detect() must reject path-spoofed URLs');
  }

  if (jj.detect({ name: 'X', api: 'https://justjoin.it/api/candidate-api/offers/count' }) === null) {
    pass('justjoin.detect() rejects non-offers API paths');
  } else {
    fail('justjoin.detect() must reject non-offers API paths');
  }

  const fakeResponse = {
    data: [
      {
        slug: 'acme-senior-dev-warsaw-javascript',
        title: 'Senior Developer',
        companyName: 'Acme',
        workplaceType: 'remote',
        locations: [{ city: 'Warszawa' }],
        publishedAt: '2026-06-12T10:00:00.000Z',
      },
      { slug: '', title: 'Missing Slug', companyName: 'Broken' },
      null,
    ],
    meta: { next: { cursor: null } },
  };

  const parsed = parseJustJoinResponse(fakeResponse);
  if (parsed.length === 1) pass('justjoin parser filters malformed rows');
  else fail(`justjoin parser returned ${parsed.length} rows, expected 1`);

  if (parsed[0].title === 'Senior Developer' && parsed[0].url === 'https://justjoin.it/job-offer/acme-senior-dev-warsaw-javascript') {
    pass('justjoin parser maps title and URL');
  } else {
    fail(`justjoin parser mapped title/url incorrectly: ${JSON.stringify(parsed[0])}`);
  }

  if (parsed[0].company === 'Acme' && parsed[0].location === 'remote, Warszawa' && typeof parsed[0].postedAt === 'number') {
    pass('justjoin parser maps company, location, and postedAt');
  } else {
    fail(`justjoin parser mapped fields incorrectly: ${JSON.stringify(parsed[0])}`);
  }

  const dated = parseJustJoinResponse({
    data: [
      { slug: 'acme-refreshed', title: 'Refreshed', publishedAt: '2026-06-12T10:00:00.000Z', lastPublishedAt: '2026-05-20T08:00:00.000Z' },
      { slug: 'acme-legacy', title: 'Legacy', publishedAt: '2026-06-12T10:00:00.000Z' },
      { slug: 'acme-bad-last', title: 'Bad Last', publishedAt: '2026-06-12T10:00:00.000Z', lastPublishedAt: 'not a date' },
      { slug: 'acme-undated', title: 'Undated' },
    ],
  });
  const refreshedAt = Date.parse('2026-05-20T08:00:00.000Z');
  const bumpedAt = Date.parse('2026-06-12T10:00:00.000Z');
  if (dated[0].postedAt === refreshedAt) pass('justjoin parser dates a refreshed offer by lastPublishedAt, not the refresh date');
  else fail(`justjoin parser should prefer lastPublishedAt, got ${dated[0].postedAt}`);
  if (dated[1].postedAt === bumpedAt && dated[2].postedAt === bumpedAt) pass('justjoin parser falls back to publishedAt when lastPublishedAt is missing or invalid');
  else fail(`justjoin parser fallback wrong: ${dated[1].postedAt} / ${dated[2].postedAt}`);
  if (dated[3].postedAt === undefined) pass('justjoin parser leaves postedAt undefined when the offer carries no date');
  else fail(`justjoin parser should leave postedAt undefined, got ${dated[3].postedAt}`);

  let capturedUrl = '';
  let capturedOpts = null;
  const fetched = await jj.fetch(
    { name: 'JustJoin', careers_url: 'https://justjoin.it/job-offers/all-locations', max_pages: 1 },
    {
      transport: 'http',
      fetchJson: async (url, opts) => {
        capturedUrl = url;
        capturedOpts = opts;
        return fakeResponse;
      },
      fetchText: async () => '',
    },
  );
  if (fetched.length === 1 && capturedUrl.startsWith('https://justjoin.it/api/candidate-api/offers?')) {
    pass('justjoin.fetch() uses candidate API endpoint');
  } else {
    fail(`justjoin.fetch() endpoint/result wrong: ${capturedUrl} ${JSON.stringify(fetched)}`);
  }

  if (capturedOpts && capturedOpts.redirect === 'error') pass('justjoin.fetch() passes redirect:"error"');
  else fail(`justjoin.fetch() should pass redirect:"error", got ${JSON.stringify(capturedOpts)}`);

  // Pagination ends only on proof of the board's end (providers/_paginate.mjs):
  // the old code stopped at MAX_PAGES = 50 pages (5,000 offers) silently.
  {
    const warns = [];
    const origErr = console.error;
    console.error = (...a) => warns.push(a.join(' '));
    // A cursor board of TOTAL offers, PAGE per page; `next` is null past the end.
    const board = (TOTAL, calls, { PAGE = 100, ignoreCursor = false } = {}) => ({
      transport: 'http',
      fetchText: async () => '',
      fetchJson: async (url) => {
        calls.n++;
        let from = Number(new URL(url).searchParams.get('from'));
        if (ignoreCursor) from = 0;
        const n = Math.max(0, Math.min(PAGE, TOTAL - from));
        const data = Array.from({ length: n }, (_, i) => ({ slug: `o-${from + i}`, title: `Role ${from + i}` }));
        return { data, meta: { next: { cursor: from + n < TOTAL ? from + n : null } } };
      },
    });
    const e = (extra = {}) => ({ name: 'JJ', careers_url: 'https://justjoin.it/job-offers/all-locations', ...extra });
    try {
      let calls = { n: 0 };
      let jobs = await jj.fetch(e(), board(15000, calls));
      if (jobs.length === 15000 && new Set(jobs.map((j) => j.url)).size === 15000 && calls.n === 150 && warns.length === 0 && !boardTruncation(jobs)) pass('justjoin reads a 15,000-offer board whole (3x the old 50-page cap), ending on the null cursor');
      else fail(`justjoin big board wrong: ${jobs.length} jobs, ${calls.n} calls, warns=${JSON.stringify(warns)}`);

      warns.length = 0; calls = { n: 0 };
      jobs = await jj.fetch(e(), board(1000, calls, { ignoreCursor: true }));
      if (jobs.length === 100 && calls.n === 2 && !boardTruncation(jobs)) pass('justjoin stops on a page of already-seen offers when the API ignores the cursor');
      else fail(`justjoin ignored-cursor wrong: ${jobs.length} jobs, ${calls.n} calls`);

      warns.length = 0; calls = { n: 0 };
      jobs = await jj.fetch(e(), { ...board(15000, calls), maxPages: 1 });
      if (jobs.length === 100 && calls.n === 1 && warns.length === 0 && !boardTruncation(jobs)) pass('justjoin health probe (ctx.maxPages: 1) reads one page, silently');
      else fail(`justjoin probe wrong: ${jobs.length} jobs, ${calls.n} calls, warns=${JSON.stringify(warns)}`);

      warns.length = 0; calls = { n: 0 };
      jobs = await jj.fetch(e({ max_pages: 3 }), board(15000, calls));
      const t = boardTruncation(jobs);
      if (jobs.length === 300 && calls.n === 3 && t?.reason === 'entry-limit' && warns.length === 1 && /JJ partly read \(entry-limit/.test(warns[0])) pass('justjoin entry max_pages is a reported partial read (entry-limit)');
      else fail(`justjoin entry limit wrong: ${jobs.length} jobs, ${calls.n} calls, t=${JSON.stringify(t)}, warns=${JSON.stringify(warns)}`);

      // A page whose offers all lack slugs is not an empty page: the cursor is followed.
      warns.length = 0; calls = { n: 0 };
      const noSlug = {
        transport: 'http',
        fetchJson: async (url) => {
          calls.n++;
          const from = Number(new URL(url).searchParams.get('from'));
          if (from === 0) return { data: [{ slug: 'a', title: 'A' }], meta: { next: { cursor: 1 } } };
          if (from === 1) return { data: [{ title: 'No slug 1' }, { title: 'No slug 2' }], meta: { next: { cursor: 3 } } };
          return { data: [{ slug: 'b', title: 'B' }], meta: { next: { cursor: null } } };
        },
      };
      jobs = await jj.fetch(e(), noSlug);
      if (calls.n === 3 && jobs.length === 2 && !boardTruncation(jobs)) pass('justjoin follows the cursor past a page whose offers all lack slugs');
      else fail(`justjoin slug-less page: ${calls.n} calls, ${jobs.length} jobs, t=${JSON.stringify(boardTruncation(jobs))}`);

      // Pages after the first are paced (ctx.pageDelayMs) and a transient failure is retried.
      warns.length = 0; calls = { n: 0 };
      const slept = [];
      let failedOnce = false;
      const flaky = { ...board(300, calls), pageDelayMs: 250, sleep: async (ms) => { slept.push(ms); } };
      const inner = flaky.fetchJson;
      flaky.fetchJson = async (url) => {
        if (!failedOnce && new URL(url).searchParams.get('from') === '100') { failedOnce = true; calls.n++; throw Object.assign(new Error('HTTP 503'), { status: 503 }); }
        return inner(url);
      };
      jobs = await jj.fetch(e(), flaky);
      if (jobs.length === 300 && !boardTruncation(jobs) && slept.filter((ms) => ms === 250).length === 2) pass('justjoin pages are paced and a transient page failure is retried');
      else fail(`justjoin pacing/retry: ${jobs.length} jobs, slept=${JSON.stringify(slept)}, t=${JSON.stringify(boardTruncation(jobs))}`);
    } finally {
      console.error = origErr;
    }
  }

  let ssrfRejected = false;
  try {
    await jj.fetch(
      { name: 'Evil', careers_url: 'https://evil.example/job-offers/all-locations' },
      {
        transport: 'http',
        fetchJson: async () => { throw new Error('SSRF! should not reach here'); },
        fetchText: async () => '',
      },
    );
  } catch (e) {
    if (e.message.includes('trusted justjoin.it')) ssrfRejected = true;
  }
  if (ssrfRejected) pass('justjoin.fetch() rejects untrusted host');
  else fail('justjoin.fetch() should reject untrusted host');

  let badShape = false;
  try {
    parseJustJoinResponse({ jobs: [] });
  } catch (e) {
    if (e.message.includes('unexpected API response')) badShape = true;
  }
  if (badShape) pass('justjoin parser throws on bad response shape');
  else fail('justjoin parser should throw on bad response shape');
} catch (e) {
  fail(`justjoin provider tests crashed: ${e.message}`);
}
