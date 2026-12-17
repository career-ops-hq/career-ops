// tests/providers/smartrecruiters-page-cap.test.mjs — a SmartRecruiters walk
// ends only on proof of the board's end, never on a page count.
//
// The walk used to stop at 50 pages (5,000 postings) unless the entry raised
// max_pages, up to a 300-page ceiling: Bosch listed 5,104 on 2026-11-10, so a
// fixed count, not the board, decided where the read stopped. The walk now goes
// through providers/_paginate.mjs: it ends on a short or empty page, or a page
// of ids already seen. totalFound is only reported, never an end rule. An entry's max_pages/max_jobs
// is an explicit sample and is reported as a partial read.
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — smartrecruiters page cap');

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/smartrecruiters.mjs')).href);
  const sr = mod.default;
  const { boardTruncation } = await import(pathToFileURL(join(ROOT, 'lib/board-truncation.mjs')).href);

  /** A board of `total` postings, served 100 a page as the API pages it. */
  function board(total, { reportTotal = true, maxPages } = {}) {
    const offsets = [];
    const ctx = {
      ...(maxPages ? { maxPages } : {}),
      // The walk pauses between pages; a board of 100 pages must not take 25 s here.
      sleep: async () => {},
      fetchJson: async (url) => {
        const offset = Number(new URL(url).searchParams.get('offset'));
        offsets.push(offset);
        const n = Math.max(0, Math.min(100, total - offset));
        const content = Array.from({ length: n }, (_, i) => ({ id: `J${offset + i}`, name: `Role ${offset + i}` }));
        return reportTotal ? { totalFound: total, content } : { content };
      },
    };
    return { ctx, offsets };
  }

  /** fetch() with console.error captured. */
  async function walk(entry, ctx) {
    const errors = [];
    const original = console.error;
    console.error = (...args) => errors.push(args.join(' '));
    try {
      return { jobs: await sr.fetch(entry, ctx), errors };
    } finally {
      console.error = original;
    }
  }

  const bosch = { name: 'Bosch', careers_url: 'https://careers.smartrecruiters.com/BoschGroup' };

  {
    // 25,125 postings: five times the old 50-page default, and past the old
    // 300-page ceiling's neighbourhood. Read whole, ending on the reported total.
    const { ctx, offsets } = board(25125);
    const { jobs, errors } = await walk(bosch, ctx);
    if (jobs.length === 25125 && new Set(jobs.map((j) => j.url)).size === 25125 && offsets.length === 252
        && boardTruncation(jobs) === null && errors.length === 0) {
      pass('a 25,125-posting board (old cap: 5,000) is read whole in 252 requests, not marked');
    } else {
      fail(`25125-posting board: ${jobs.length} jobs in ${offsets.length} requests, truncation ${JSON.stringify(boardTruncation(jobs))}, errors ${JSON.stringify(errors)}`);
    }
  }

  {
    // 40,000 postings: past the old 300-page hard ceiling too.
    const { ctx, offsets } = board(40000);
    const { jobs, errors } = await walk(bosch, ctx);
    if (jobs.length === 40000 && offsets.length === 401 && boardTruncation(jobs) === null && errors.length === 0) {
      pass('a 40,000-posting board (old hard ceiling: 30,000) is read whole; 400 full pages, then the empty page ends it (401 requests)');
    } else {
      fail(`40000-posting board: ${jobs.length} jobs in ${offsets.length} requests, truncation ${JSON.stringify(boardTruncation(jobs))}`);
    }
  }

  {
    // No totalFound: the same short last page ends it.
    const { ctx, offsets } = board(5104, { reportTotal: false });
    const { jobs, errors } = await walk(bosch, ctx);
    if (jobs.length === 5104 && offsets.length === 52 && boardTruncation(jobs) === null && errors.length === 0) {
      pass('with no totalFound, the walk ends on the short last page, whole board');
    } else {
      fail(`no totalFound: ${jobs.length} jobs in ${offsets.length} requests, truncation ${JSON.stringify(boardTruncation(jobs))}`);
    }
  }

  {
    // No totalFound and a board of exactly whole pages: the empty page ends it.
    const { ctx, offsets } = board(5000, { reportTotal: false });
    const { jobs } = await walk(bosch, ctx);
    if (jobs.length === 5000 && offsets.length === 51 && boardTruncation(jobs) === null) {
      pass('with no totalFound and full pages, the empty page ends the walk');
    } else {
      fail(`5000 no total: ${jobs.length} jobs in ${offsets.length} requests`);
    }
  }

  {
    // A server that ignores the offset and repeats page one: ends on no new ids.
    const offsets = [];
    const ctx = {
      sleep: async () => {},
      fetchJson: async (url) => {
        offsets.push(Number(new URL(url).searchParams.get('offset')));
        return { content: Array.from({ length: 100 }, (_, i) => ({ id: `J${i}`, name: `Role ${i}` })) };
      },
    };
    const { jobs } = await walk(bosch, ctx);
    if (jobs.length === 100 && offsets.length === 2 && boardTruncation(jobs) === null) {
      pass('a server that ignores the offset ends the walk on a page of already-seen ids');
    } else {
      fail(`offset ignored: ${jobs.length} jobs in ${offsets.length} requests`);
    }
  }

  {
    const { ctx, offsets } = board(5104);
    const { jobs, errors } = await walk({ ...bosch, max_pages: 3 }, ctx);
    const t = boardTruncation(jobs);
    if (jobs.length === 300 && offsets.length === 3 && t?.reason === 'entry-limit' && t.total === 5104
        && errors.length === 1 && /Bosch partly read \(entry-limit, 300 of 5104\)/.test(errors[0])) {
      pass('an entry max_pages is an explicit sample, reported as entry-limit (300 of 5104)');
    } else {
      fail(`entry max_pages: ${jobs.length} jobs in ${offsets.length} requests, truncation ${JSON.stringify(t)}, errors ${JSON.stringify(errors)}`);
    }
  }

  {
    const { ctx } = board(5104);
    const { jobs, errors } = await walk({ ...bosch, max_jobs: 250 }, ctx);
    if (jobs.length === 250 && boardTruncation(jobs)?.reason === 'entry-limit' && errors.length === 1) {
      pass('an entry max_jobs is an explicit sample, reported as entry-limit');
    } else {
      fail(`entry max_jobs: ${jobs.length} jobs, truncation ${JSON.stringify(boardTruncation(jobs))}, errors ${JSON.stringify(errors)}`);
    }
  }

  {
    const { ctx, offsets } = board(5104, { maxPages: 1 });
    const { jobs, errors } = await walk(bosch, ctx);
    if (jobs.length === 100 && offsets.length === 1 && boardTruncation(jobs) === null && errors.length === 0) {
      pass('a one-page health probe (ctx.maxPages) reads one page and is not reported as a truncation');
    } else {
      fail(`probe: ${offsets.length} requests, truncation ${JSON.stringify(boardTruncation(jobs))}, errors ${JSON.stringify(errors)}`);
    }
  }

  // Pages are spaced and a transient failure is retried (#6799 review): a big
  // board must not send hundreds of back-to-back requests to the public API.
  {
    const sleeps = [];
    const { ctx, offsets } = board(250);
    const { jobs } = await walk(bosch, { ...ctx, sleep: async (ms) => { sleeps.push(ms); } });
    if (jobs.length === 250 && offsets.length === 3 && sleeps.length === 2 && sleeps.every((ms) => ms === 250)) {
      pass('the walk pauses 250 ms between pages, and not before the first');
    } else {
      fail(`pacing: ${jobs.length} jobs, ${offsets.length} requests, sleeps ${JSON.stringify(sleeps)}`);
    }
  }

  {
    const { ctx, offsets } = board(250);
    let failed = false;
    const flaky = {
      ...ctx,
      fetchJson: async (url) => {
        if (!failed && new URL(url).searchParams.get('offset') === '100') {
          failed = true;
          throw Object.assign(new Error('HTTP 503'), { status: 503 });
        }
        return ctx.fetchJson(url);
      },
    };
    const { jobs, errors } = await walk(bosch, flaky);
    if (jobs.length === 250 && offsets.length === 3 && errors.length === 0 && boardTruncation(jobs) === null) {
      pass('a page that fails once with a 503 is retried, and the walk reads the whole board');
    } else {
      fail(`retry: ${jobs.length} jobs, ${offsets.length} answered requests, errors ${JSON.stringify(errors)}`);
    }
  }

  {
    const { ctx } = board(5104);
    let attempts = 0;
    const down = {
      ...ctx,
      fetchJson: async (url) => {
        if (new URL(url).searchParams.get('offset') === '100') {
          attempts++;
          throw Object.assign(new Error('HTTP 503'), { status: 503 });
        }
        return ctx.fetchJson(url);
      },
    };
    let thrown = null;
    let kept = null;
    const errors = [];
    const original = console.error;
    console.error = (...args) => errors.push(args.join(' '));
    try {
      kept = await sr.fetch(bosch, down);
    } catch (e) {
      thrown = e;
    } finally {
      console.error = original;
    }
    // The pages already read are kept and the board is reported partly read
    // (providers/_paginate.mjs), never returned as whole and never discarded.
    if (thrown === null && kept?.length === 100 && attempts === 4 && boardTruncation(kept)?.reason === 'fetch-error'
      && errors.some((e) => /partly read \(fetch-error/.test(e))) {
      pass('a page that keeps failing after 3 retries keeps the pages read, reported partly read (fetch-error)');
    } else {
      fail(`exhaustion: thrown ${JSON.stringify(thrown && { message: thrown.message, status: thrown.status })}, kept ${kept?.length}, attempts ${attempts}, errors ${JSON.stringify(errors)}`);
    }
  }

} catch (e) {
  fail(`smartrecruiters page-cap test crashed: ${e.message}`);
}
