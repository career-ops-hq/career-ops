import assert from 'node:assert/strict';
import { pass, fail, results } from '../helpers.mjs';
import himalayas from '../../providers/himalayas.mjs';

async function check(name, run) {
  try {
    await run();
    pass(name);
  } catch (error) {
    fail(`${name}: ${error.message}`);
  }
}

const entry = { name: 'Fixture', provider: 'himalayas' };
const job = (id) => ({ title: `Engineer ${id}`, applicationLink: `https://himalayas.app/companies/fixture/jobs/${id}` });

await check('Himalayas follows opaque nextCursor and includes jobs beyond the first 20', async () => {
  const cursor = 'token+/=&?https://other.example/';
  const calls = [];
  const delays = [];
  const jobs = await himalayas.fetch(entry, {
    sleep: async (ms) => { delays.push(ms); },
    fetchJson: async (url, options) => {
      calls.push({ url: new URL(url), options });
      return calls.length === 1
        ? { jobs: Array.from({ length: 20 }, (_, i) => job(i)), nextCursor: cursor, totalCount: 21 }
        : { jobs: [job(20)], totalCount: 21 };
    },
  });
  assert.equal(calls.length, 2);
  assert.equal(jobs.length, 21);
  assert.equal(jobs.at(-1).title, 'Engineer 20');
  assert.equal(jobs.truncated, undefined, 'a board read to its last cursor stays unmarked');
  assert.deepEqual(delays, [200]);
  for (const { url, options } of calls) {
    assert.equal(url.origin, 'https://himalayas.app');
    assert.equal(url.pathname, '/jobs/api');
    assert.equal(url.searchParams.get('limit'), '20');
    assert.equal(options.redirect, 'error');
  }
  assert.equal(calls[1].url.searchParams.get('cursor'), cursor);
});

await check('Himalayas follows cursor after short or entirely filtered pages', async () => {
  let calls = 0;
  const jobs = await himalayas.fetch(entry, {
    sleep: async () => {},
    fetchJson: async () => ++calls === 1
      ? { jobs: [null, { title: 'Missing URL' }], nextCursor: 'second' }
      : { jobs: [job(2)] },
  });
  assert.equal(calls, 2);
  assert.equal(jobs[0].title, 'Engineer 2');
});

await check('Himalayas honors the health probe page cap without requesting more pages', async () => {
  let calls = 0;
  const jobs = await himalayas.fetch(entry, {
    maxPages: 1,
    fetchJson: async () => { calls++; return { jobs: [job(1)], nextCursor: 'second' }; },
  });
  assert.equal(calls, 1);
  assert.equal(jobs.length, 1);
  assert.equal(jobs.truncated, undefined, 'the probe reads one page by design and stays unmarked');
});

await check('Himalayas health probe does not retry a status-less failure', async () => {
  // A plain Error has no status, so isRetryableError() treats it as retryable.
  // The probe must still make exactly one call and rethrow that same error
  // (providers/magneto.mjs's health-probe check).
  const probeErr = new Error('budget');
  let calls = 0;
  await assert.rejects(himalayas.fetch(entry, {
    maxPages: 1,
    sleep: async () => {},
    fetchJson: async () => { calls++; throw probeErr; },
  }), (err) => err === probeErr);
  assert.equal(calls, 1);
});

await check('Himalayas has no page cap: a 6,000-posting feed (300 cursors, 6x the old 50-page ceiling) is read whole', async () => {
  // The old walk stopped at 10 pages by default and 50 at most.
  const originalError = console.error;
  const warnings = [];
  console.error = (message) => { warnings.push(message); };
  try {
    const TOTAL = 6000;
    let calls = 0;
    const jobs = await himalayas.fetch(entry, {
      sleep: async () => {},
      fetchJson: async (url) => {
        calls++;
        const page = Number(new URL(url).searchParams.get('cursor') ?? 0);
        const rows = Array.from({ length: 20 }, (_, i) => job(page * 20 + i));
        return (page + 1) * 20 < TOTAL ? { jobs: rows, nextCursor: String(page + 1) } : { jobs: rows };
      },
    });
    assert.equal(jobs.length, TOTAL);
    assert.equal(new Set(jobs.map((j) => j.url)).size, TOTAL);
    assert.equal(calls, TOTAL / 20);
    assert.equal(jobs.truncated, undefined);
    assert.deepEqual(warnings, []);
  } finally {
    console.error = originalError;
  }
});

await check('Himalayas reports an entry max_pages as a partial read (entry-limit), never silently', async () => {
  const originalError = console.error;
  const warnings = [];
  console.error = (message) => { warnings.push(message); };
  try {
    let calls = 0;
    const jobs = await himalayas.fetch({ ...entry, max_pages: 2 }, {
      sleep: async () => {},
      fetchJson: async () => { calls++; return { jobs: [job(calls)], nextCursor: `page-${calls}` }; },
    });
    assert.equal(calls, 2);
    assert.equal(jobs.length, 2);
    assert.deepEqual(jobs.truncated, { fetched: 2, reason: 'entry-limit' });
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /Fixture partly read \(entry-limit/);
  } finally {
    console.error = originalError;
  }
});

// A later page that fails keeps the pages already read, marked partial
// (fetch-error), and says so on stderr; it is never a silent whole board and
// never a lost board.
async function partialRead(ctx, config = entry) {
  const originalError = console.error;
  const warnings = [];
  console.error = (message) => { warnings.push(message); };
  try {
    const jobs = await himalayas.fetch(config, ctx);
    return { jobs, warnings };
  } finally {
    console.error = originalError;
  }
}

await check('Himalayas rejects repeated cursor cycles before repeating a page', async () => {
  let calls = 0;
  const { jobs, warnings } = await partialRead({
    sleep: async () => {},
    fetchJson: async () => { calls++; return { jobs: [job(calls)], nextCursor: 'same' }; },
  });
  assert.equal(calls, 2);
  assert.deepEqual(jobs.map(({ title }) => title), ['Engineer 1']);
  assert.equal(jobs.truncated?.reason, 'fetch-error');
  assert.equal(warnings.length, 1);
});

await check('Himalayas rejects a malformed continuation token', async () => {
  await assert.rejects(himalayas.fetch(entry, {
    fetchJson: async () => ({ jobs: [job(1)], nextCursor: { url: 'https://other.example/' } }),
  }), /nextCursor/);
});

await check('Himalayas still rejects malformed later pages', async () => {
  let calls = 0;
  const { jobs } = await partialRead({
    sleep: async () => {},
    fetchJson: async () => ++calls === 1 ? { jobs: [job(1)], nextCursor: 'second' } : { error: 'broken' },
  });
  assert.equal(jobs.length, 1);
  assert.equal(jobs.truncated?.reason, 'fetch-error', 'a malformed later page is a failed page, never the end of the board');
});

for (const status of [429, 503, undefined]) {
  await check(`Himalayas retries a transient later-page failure (${status ?? 'transport'})`, async () => {
    const calls = [];
    const delays = [];
    const error = Object.assign(new Error('temporary failure'), { status });
    const jobs = await himalayas.fetch(entry, {
      sleep: async (ms) => { delays.push(ms); },
      fetchJson: async (url, options) => {
        calls.push({ url, options });
        if (calls.length === 1) return { jobs: [job(1)], nextCursor: 'second' };
        if (calls.length === 2) throw error;
        return { jobs: [job(2)] };
      },
    });
    assert.deepEqual(jobs.map(({ title }) => title), ['Engineer 1', 'Engineer 2']);
    assert.equal(calls.length, 3);
    assert.deepEqual(calls[2], calls[1]);
    assert.equal(new URL(calls[2].url).searchParams.get('cursor'), 'second');
    assert.equal(delays[0], 200);
    assert.equal(delays.length, 2);
    assert.ok(delays[1] >= 500 && delays[1] <= 8000);
  });
}

for (const [status, attempts] of [[404, 1], [503, 3]]) {
  await check(`Himalayas keeps page 1 when a later page fails HTTP ${status} after ${attempts} attempt(s), reported partial`, async () => {
    let calls = 0;
    const error = Object.assign(new Error('page unavailable'), { status });
    const { jobs, warnings } = await partialRead({
      sleep: async () => {},
      fetchJson: async () => {
        if (++calls === 1) return { jobs: [job(1)], nextCursor: 'second' };
        throw error;
      },
    });
    assert.equal(calls, 1 + attempts);
    assert.deepEqual(jobs.map(({ title }) => title), ['Engineer 1']);
    assert.equal(jobs.truncated?.reason, 'fetch-error');
    assert.match(warnings[0] ?? '', /Fixture partly read \(fetch-error/);
  });
}

await check('Himalayas search keeps the pages already read when a later page fails, reported partial', async () => {
  const urls = [];
  const { jobs, warnings } = await partialRead({
    sleep: async () => {},
    fetchJson: async (url) => {
      urls.push(new URL(url));
      if (urls.length === 1) return { jobs: Array.from({ length: 20 }, (_, i) => job(i + 1)), totalCount: 60 };
      throw Object.assign(new Error('page unavailable'), { status: 404 });
    },
  }, { ...entry, q: 'engineer' });
  assert.deepEqual(urls.map((u) => [u.pathname, u.searchParams.get('page')]), [['/jobs/api/search', null], ['/jobs/api/search', '2']]);
  assert.equal(jobs.length, 20);
  assert.equal(jobs.truncated?.reason, 'fetch-error');
  assert.match(warnings.join('\n'), /Fixture partly read \(fetch-error/);
});

await check('Himalayas follows a nextCursor carried by an empty page instead of ending the feed there', async () => {
  let calls = 0;
  const jobs = await himalayas.fetch(entry, {
    sleep: async () => {},
    fetchJson: async () => {
      calls++;
      if (calls === 1) return { jobs: [job(1)], nextCursor: 'two' };
      if (calls === 2) return { jobs: [], nextCursor: 'three' };
      return { jobs: [job(3)] };
    },
  });
  assert.equal(calls, 3);
  assert.deepEqual(jobs.map(({ title }) => title), ['Engineer 1', 'Engineer 3']);
  assert.equal(jobs.truncated, undefined);
});

await check('Himalayas tracks progress by guid: jobs sharing one applicationLink do not end the walk', async () => {
  let calls = 0;
  const shared = (id) => ({ title: `Engineer ${id}`, applicationLink: 'https://apply.example.com/shared', guid: `https://himalayas.app/companies/fixture/jobs/${id}` });
  const jobs = await himalayas.fetch(entry, {
    sleep: async () => {},
    fetchJson: async () => {
      calls++;
      if (calls === 1) return { jobs: [shared(1)], nextCursor: 'two' };
      if (calls === 2) return { jobs: [shared(2)], nextCursor: 'three' };
      return { jobs: [shared(3)] };
    },
  });
  assert.equal(calls, 3, 'every page of new guids is read');
  assert.equal(jobs.truncated, undefined);
});

if (results().failed) process.exitCode = 1;
