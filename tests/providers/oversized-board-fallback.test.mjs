// Boards whose single response exceeds the body cap: Greenhouse falls back to the bare
// list, Lever pages with limit/skip. Network is stubbed through the provider ctx.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import greenhouse from '../../providers/greenhouse.mjs';
import lever from '../../providers/lever.mjs';

const tooLarge = () => Object.assign(new Error('HTTP body exceeded maxBytes'), { code: 'response_too_large' });

test('greenhouse falls back to the list without content=true when too large', async () => {
  const urls = [];
  const ctx = {
    fetchJson: async (url, opts) => {
      assert.equal(opts?.redirect, 'error');
      urls.push(url);
      if (new URL(url).searchParams.get('content') === 'true') throw tooLarge();
      return { jobs: [{ id: 1, title: 'Engineer', absolute_url: 'https://job-boards.greenhouse.io/x/jobs/1', location: { name: 'Remote' } }] };
    },
  };
  const out = await greenhouse.fetch({ name: 'X', careers_url: 'https://job-boards.greenhouse.io/x' }, ctx);
  assert.equal(out.length, 1);
  assert.equal(out[0].title, 'Engineer');
  assert.equal(new URL(urls.at(-1)).searchParams.has('content'), false);
});

test('greenhouse still rethrows other errors', async () => {
  const ctx = { fetchJson: async (_url, opts) => { assert.equal(opts?.redirect, 'error'); throw new Error('HTTP 500'); } };
  await assert.rejects(() => greenhouse.fetch({ name: 'X', careers_url: 'https://job-boards.greenhouse.io/x' }, ctx), /HTTP 500/);
});

const posting = (i) => ({ id: `id-${i}`, text: `Role ${i}`, hostedUrl: `https://jobs.lever.co/x/id-${i}`, categories: {} });

test('lever pages with limit/skip when the single response is too large', async () => {
  const total = 230;
  const calls = [];
  const ctx = {
    sleep: async () => {},
    fetchJson: async (url, opts) => {
      assert.equal(opts?.redirect, 'error');
      const u = new URL(url);
      if (!u.searchParams.has('limit')) throw tooLarge();
      const limit = Number(u.searchParams.get('limit')), skip = Number(u.searchParams.get('skip'));
      calls.push(skip);
      return Array.from({ length: Math.max(0, Math.min(limit, total - skip)) }, (_, k) => posting(skip + k));
    },
  };
  const out = await lever.fetch({ name: 'X', careers_url: 'https://jobs.lever.co/x' }, ctx);
  assert.equal(out.length, total);
  assert.deepEqual(calls, [0, 100, 200]);
});

test('lever refuses a page larger than the requested limit', async () => {
  const ctx = {
    sleep: async () => {},
    fetchJson: async (url, opts) => {
      assert.equal(opts?.redirect, 'error');
      if (!new URL(url).searchParams.has('limit')) throw tooLarge();
      return Array.from({ length: 101 }, (_, i) => posting(i));
    },
  };
  await assert.rejects(() => lever.fetch({ name: 'X', careers_url: 'https://jobs.lever.co/x' }, ctx), /limit=100/);
});

test('lever one-page probe requests a single bounded page and never the full response', async () => {
  const calls = [];
  const ctx = {
    maxPages: 1,
    sleep: async () => {},
    fetchJson: async (url, opts) => {
      assert.equal(opts?.redirect, 'error');
      calls.push(url);
      assert.ok(new URL(url).searchParams.has('limit'));
      return Array.from({ length: 100 }, (_, i) => posting(i));
    },
  };
  await lever.fetch({ name: 'X', careers_url: 'https://jobs.lever.co/x' }, ctx);
  assert.equal(calls.length, 1);
});

test('lever throws a descriptive error on a non-array page', async () => {
  const ctx = {
    sleep: async () => {},
    fetchJson: async (url, opts) => {
      assert.equal(opts?.redirect, 'error');
      if (!new URL(url).searchParams.has('limit')) throw tooLarge();
      return { error: 'nope' };
    },
  };
  await assert.rejects(() => lever.fetch({ name: 'X', careers_url: 'https://jobs.lever.co/x' }, ctx), /non-array page/);
});

// The paged walk ends only on proof of the board's end (providers/_paginate.mjs);
// it used to stop at 30 pages / 3,000 postings and warn.
test('lever reads a board past the old 30-page ceiling whole, with no warning', async () => {
  const run = async (total) => {
    const warns = [];
    const orig = console.warn;
    console.warn = (m) => warns.push(String(m));
    try {
      const ctx = {
        sleep: async () => {},
        fetchJson: async (url, opts) => {
          assert.equal(opts?.redirect, 'error');
          const u = new URL(url);
          if (!u.searchParams.has('limit')) throw tooLarge();
          const skip = Number(u.searchParams.get('skip'));
          return Array.from({ length: Math.max(0, Math.min(100, total - skip)) }, (_, k) => posting(skip + k));
        },
      };
      await lever.fetch({ name: 'X', careers_url: 'https://jobs.lever.co/x' }, ctx);
    } finally { console.warn = orig; }
    return warns;
  };
  assert.equal((await run(3500)).length, 0);
  assert.equal((await run(230)).length, 0);
});

const pagedCtx = (total, extra = {}) => ({
  sleep: async () => {},
  fetchJson: async (url, opts) => {
    assert.equal(opts?.redirect, 'error');
    const u = new URL(url);
    if (!u.searchParams.has('limit')) throw tooLarge();
    const skip = Number(u.searchParams.get('skip'));
    if (extra.failAtSkip === skip) throw Object.assign(new Error('HTTP 400'), { status: 400 });
    return Array.from({ length: Math.max(0, Math.min(100, total - skip)) }, (_, k) => posting(skip + k));
  },
  ...extra,
});

test('lever shrinks the page limit when a page exceeds the body cap and advances skip by accepted postings', async () => {
  const calls = [];
  const total = 130;
  const ctx = {
    sleep: async () => {},
    fetchJson: async (url, opts) => {
      assert.equal(opts?.redirect, 'error');
      const u = new URL(url);
      if (!u.searchParams.has('limit')) throw tooLarge();
      const limit = Number(u.searchParams.get('limit')), skip = Number(u.searchParams.get('skip'));
      calls.push([skip, limit]);
      if (limit > 50) throw tooLarge();
      return Array.from({ length: Math.max(0, Math.min(limit, total - skip)) }, (_, k) => posting(skip + k));
    },
  };
  const out = await lever.fetch({ name: 'X', careers_url: 'https://jobs.lever.co/x' }, ctx);
  assert.equal(out.length, total);
  assert.deepEqual(calls.slice(0, 3), [[0, 100], [0, 50], [50, 50]]);
  assert.equal(new Set(out.map(j => j.url)).size, total);
});

test('lever reads 3,500 postings whole and leaves short boards and probes unmarked', async () => {
  const entry = { name: 'X', careers_url: 'https://jobs.lever.co/x' };
  const big = await lever.fetch(entry, pagedCtx(3500));
  assert.equal(big.length, 3500);
  assert.equal(big.truncated, undefined);
  assert.equal((await lever.fetch(entry, pagedCtx(230))).truncated, undefined);
  const probe = await lever.fetch(entry, pagedCtx(3500, { maxPages: 1 }));
  assert.equal(probe.length, 100);
  assert.equal(probe.truncated, undefined);
});

test('lever keeps postings when a later page exhausts retries on a 429, with count, marker and warning', async () => {
  const warns = [];
  const warn = console.warn; console.warn = (m) => warns.push(String(m));
  const requests = [];
  try {
    const ctx = pagedCtx(500);
    const inner = ctx.fetchJson;
    ctx.fetchJson = async (url, opts) => {
      const u = new URL(url);
      if (u.searchParams.has('limit')) requests.push(Number(u.searchParams.get('skip')));
      if (u.searchParams.get('skip') === '200') throw Object.assign(new Error('HTTP 429'), { status: 429 });
      return inner(url, opts);
    };
    const out = await lever.fetch({ name: 'X', careers_url: 'https://jobs.lever.co/x' }, ctx);
    assert.equal(out.length, 200);
    assert.equal(out.truncated?.reason, 'fetch-error');
    // pages 0 and 100 once each, then the default policy: 1 attempt + 2 retries at skip=200
    assert.deepEqual(requests, [0, 100, 200, 200, 200]);
    assert.equal(warns.filter((m) => m.includes('keeping the 200 posting(s)')).length, 1);
    assert.equal(warns.filter((m) => m.includes('ceiling')).length, 0);
  } finally { console.warn = warn; }
});

test('lever keeps postings already read when a later page fails, flagged truncated', async () => {
  const warn = console.warn; console.warn = () => {};
  try {
    const out = await lever.fetch({ name: 'X', careers_url: 'https://jobs.lever.co/x' }, pagedCtx(500, { failAtSkip: 200 }));
    assert.equal(out.length, 200);
    assert.equal(out.truncated?.reason, 'fetch-error');
    // the first page failing still propagates
    await assert.rejects(() => lever.fetch({ name: 'X', careers_url: 'https://jobs.lever.co/x' }, pagedCtx(500, { failAtSkip: 0 })), /HTTP 400/);
  } finally { console.warn = warn; }
});

test('lever probe over an unreadably large first page throws instead of reading as empty', async () => {
  const ctx = {
    maxPages: 1,
    sleep: async () => {},
    fetchJson: async () => { throw tooLarge(); },
  };
  await assert.rejects(() => lever.fetch({ name: 'X', careers_url: 'https://jobs.lever.co/x' }, ctx), /exceeded maxBytes/);
});

test('lever lets a smaller page use the full per-response cap', async () => {
  // 200 postings of ~60 KiB: 100 per page is ~6 MB (over 4 MiB), 50 per page is ~3 MB.
  const BYTES = 60 * 1024;
  const posting = (i) => ({ id: `p${i}`, text: `T${i}`, hostedUrl: `https://jobs.lever.co/x/p${i}`, categories: {} });
  const seen = [];
  const ctx = {
    sleep: async () => {},
    fetchJson: async (url, opts) => {
      const u = new URL(url);
      if (!u.searchParams.has('limit')) throw tooLarge();
      const limit = Number(u.searchParams.get('limit'));
      const skip = Number(u.searchParams.get('skip'));
      seen.push([limit, opts.maxBytes]);
      if (limit * BYTES > opts.maxBytes) throw tooLarge();
      return Array.from({ length: Math.max(0, Math.min(limit, 200 - skip)) }, (_, i) => posting(skip + i));
    },
  };
  const out = await lever.fetch({ name: 'X', careers_url: 'https://jobs.lever.co/x' }, ctx);
  assert.equal(out.length, 200);
  assert.equal(seen[0][0], 100);
  assert.ok(seen.every(([, cap]) => cap === 4 * 1024 * 1024));
  assert.equal(out.truncated, undefined);
});

// The 64 MiB aggregate byte bound is gone: it cut a real board as surely as a
// page cap. A ~72 MB board of 300 KiB postings (pages shrink to 12) is read whole.
test('lever reads a board bigger than the old 64 MiB aggregate bound whole', async () => {
  const TOTAL = 240;
  const big = 'x'.repeat(300 * 1024);
  let served = 0;
  const ctx = {
    sleep: async () => {},
    fetchJson: async (url, opts) => {
      const u = new URL(url);
      if (!u.searchParams.has('limit')) throw tooLarge();
      const limit = Number(u.searchParams.get('limit')), skip = Number(u.searchParams.get('skip'));
      const page = Array.from({ length: Math.max(0, Math.min(limit, TOTAL - skip)) }, (_, i) => ({ id: `p${skip + i}`, text: 'T', hostedUrl: `https://jobs.lever.co/x/p${skip + i}`, categories: {}, descriptionPlain: big }));
      if (Buffer.byteLength(JSON.stringify(page), 'utf8') > opts.maxBytes) throw tooLarge();
      served += Buffer.byteLength(JSON.stringify(page), 'utf8');
      return page;
    },
  };
  const out = await lever.fetch({ name: 'X', careers_url: 'https://jobs.lever.co/x' }, ctx);
  assert.ok(served > 64 * 1024 * 1024);
  assert.equal(out.length, TOTAL);
  assert.equal(out.truncated, undefined);
});

test('lever shrink retries are part of one page: a 2-page probe reads two shrunk pages, silently', async () => {
  const warns = [];
  const warn = console.warn; console.warn = (m) => warns.push(String(m));
  const error = console.error; console.error = (m) => warns.push(String(m)); // reportWalks() writes here
  try {
    // Every page of 100 or 50 is too large; pages of 25 succeed full, so the
    // board never ends on its own and only the probe bound stops it.
    const ctx = {
      maxPages: 2,
      sleep: async () => {},
      fetchJson: async (url) => {
        const u = new URL(url);
        if (!u.searchParams.has('limit')) throw tooLarge();
        const limit = Number(u.searchParams.get('limit')), skip = Number(u.searchParams.get('skip'));
        if (limit > 25) throw tooLarge();
        return Array.from({ length: limit }, (_, k) => posting(skip + k));
      },
    };
    const out = await lever.fetch({ name: 'X', careers_url: 'https://jobs.lever.co/x' }, ctx);
    assert.equal(out.length, 50);
    assert.equal(out.truncated, undefined);
    assert.deepEqual(warns, []);
  } finally { console.warn = warn; console.error = error; }
});

test('lever probe that exhausts shrink retries with nothing read throws, quietly otherwise', async () => {
  const ctx = { maxPages: 1, sleep: async () => {}, fetchJson: async () => { throw tooLarge(); } };
  await assert.rejects(() => lever.fetch({ name: 'X', careers_url: 'https://jobs.lever.co/x' }, ctx), /exceeded maxBytes/);
});
