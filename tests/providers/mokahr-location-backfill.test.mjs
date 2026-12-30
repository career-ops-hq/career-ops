// tests/providers/mokahr-location-backfill.test.mjs — tests for MokaHR
// missing-location detail backfill via /api/outer/ats-apply/website/job.
//
// Run: node --test tests/providers/mokahr-location-backfill.test.mjs

import assert from 'node:assert/strict';
import test from 'node:test';
import { createCipheriv } from 'node:crypto';
import mokahr from '../../providers/mokahr.mjs';

const ENTRY = {
  name: 'Example Labs',
  careers_url: 'https://app.mokahr.com/campus-recruitment/example/123',
};
const R1_ENTRY = {
  name: 'Example Pay',
  careers_url: 'https://hire-r1.mokahr.com/social-recruitment/example-pay/456',
};
const titleWanted = (title) => title.includes('数据');

function encrypted(payload) {
  const necromancer = '0123456789abcdef';
  const cipher = createCipheriv('aes-128-cbc', necromancer, 'de7c21ed8d6f50fe');
  const data = Buffer.concat([cipher.update(JSON.stringify(payload)), cipher.final()]).toString('base64');
  return { necromancer, data };
}

test('mokahr backfills only titleWanted matches with missing or blank locations and validates data.id', async () => {
  const events = [];
  const jobs = await mokahr.fetch(ENTRY, {
    titleWanted,
    async sleep(ms) { events.push(ms); },
    async fetchJson(url, opts) {
      assert.equal(opts.method, 'POST');
      assert.equal(opts.redirect, 'error');
      if (url.endsWith('/jobs/v2')) {
        return encrypted({
          success: true,
          data: {
            jobs: [
              { id: 'known', title: '数据岗', locations: [{ provinceName: '上海市', cityName: '静安区' }] },
              { id: 'skip', title: '机械岗', locations: [] },
              { id: 'detail/1', title: '数据岗', locations: [{ cityName: '   ' }] },
              { id: 'error', title: '数据岗' },
              { id: 'mismatch', title: '数据岗' },
              { id: 'dedup-loc', title: '数据岗', locations: [] },
            ],
          },
        });
      }
      assert.equal(url, 'https://app.mokahr.com/api/outer/ats-apply/website/job');
      const { jobId, ...scope } = JSON.parse(opts.body);
      assert.deepEqual(scope, { siteId: '123', orgId: 'example', locale: 'zh-CN' });
      events.push(jobId);
      if (jobId === 'error') throw Object.assign(new Error('HTTP 404'), { status: 404 });
      if (jobId === 'mismatch') {
        return encrypted({ success: true, data: { id: 'unrelated', locations: [{ provinceName: '湖北', cityName: '武汉市' }] } });
      }
      if (jobId === 'dedup-loc') {
        return encrypted({
          success: true,
          data: {
            id: jobId,
            locations: [
              { provinceName: '广东省', cityName: '深圳市' },
              { provinceName: '广东省', cityName: '深圳市' },
            ],
          },
        });
      }
      return encrypted({ success: true, data: { id: jobId, locations: [{ provinceName: '湖北', cityName: '武汉市' }] } });
    },
  });

  assert.deepEqual(events, [1000, 'detail/1', 1000, 'error', 1000, 'mismatch', 1000, 'dedup-loc']);
  assert.deepEqual(jobs.map((j) => j.location), ['上海市 静安区', '', '湖北 武汉市', '', '', '广东省 深圳市']);
});

test('mokahr caps missing-location detail requests at 30 and paces each by 1000ms', async () => {
  const events = [];
  const listJobs = Array.from({ length: 35 }, (_, i) => ({
    id: `job-${i}`,
    title: `数据工程师 ${i}`,
    locations: [],
  }));

  const jobs = await mokahr.fetch(R1_ENTRY, {
    titleWanted,
    async sleep(ms) { events.push(ms); },
    async fetchJson(url, opts) {
      if (url.endsWith('/jobs/v2')) {
        return { success: true, data: { jobs: listJobs } };
      }
      assert.equal(url, 'https://hire-r1.mokahr.com/api/outer/ats-apply/website/job');
      const { jobId, siteId, orgId, locale } = JSON.parse(opts.body);
      assert.equal(siteId, '456');
      assert.equal(orgId, 'example-pay');
      assert.equal(locale, 'zh-CN');
      events.push(jobId);
      return { success: true, data: { id: jobId, locations: [{ provinceName: '新加坡', cityName: 'Singapore' }] } };
    },
  });

  assert.equal(jobs.length, 35);
  assert.deepEqual(
    events,
    Array.from({ length: 30 }, (_, i) => [1000, `job-${i}`]).flat(),
  );
  assert.ok(jobs.slice(0, 30).every((j) => j.location === '新加坡 Singapore'));
  assert.ok(jobs.slice(30).every((j) => j.location === ''));
});

test('mokahr stops detail backfill without retrying on HTTP 401/403/429, encrypted or plaintext stop codes, or Cloudflare challenge', async () => {
  const cases = [
    { name: 'HTTP 401', entry: ENTRY, list: (jobs) => encrypted({ success: true, data: { jobs } }), ok: (data) => encrypted({ success: true, data }), fail: () => { throw Object.assign(new Error('HTTP 401'), { status: 401 }); } },
    { name: 'HTTP 403', entry: ENTRY, list: (jobs) => encrypted({ success: true, data: { jobs } }), ok: (data) => encrypted({ success: true, data }), fail: () => { throw Object.assign(new Error('HTTP 403'), { status: 403 }); } },
    { name: 'HTTP 429', entry: ENTRY, list: (jobs) => encrypted({ success: true, data: { jobs } }), ok: (data) => encrypted({ success: true, data }), fail: () => { throw Object.assign(new Error('HTTP 429'), { status: 429 }); } },
    { name: 'encrypted in-band code 401', entry: ENTRY, list: (jobs) => encrypted({ success: true, data: { jobs } }), ok: (data) => encrypted({ success: true, data }), fail: () => encrypted({ success: false, code: 401, msg: 'unauthorized' }) },
    { name: 'encrypted in-band code 403', entry: ENTRY, list: (jobs) => encrypted({ success: true, data: { jobs } }), ok: (data) => encrypted({ success: true, data }), fail: () => encrypted({ success: false, code: 403, msg: 'forbidden' }) },
    { name: 'encrypted in-band code 429', entry: ENTRY, list: (jobs) => encrypted({ success: true, data: { jobs } }), ok: (data) => encrypted({ success: true, data }), fail: () => encrypted({ success: false, code: 429, msg: 'rate limited' }) },
    { name: 'plaintext code 401 with data:null', entry: R1_ENTRY, list: (jobs) => ({ success: true, data: { jobs } }), ok: (data) => ({ success: true, data }), fail: () => ({ success: false, code: 401, data: null }) },
    { name: 'plaintext code 403 without data', entry: R1_ENTRY, list: (jobs) => ({ success: true, data: { jobs } }), ok: (data) => ({ success: true, data }), fail: () => ({ success: false, code: 403, msg: 'forbidden' }) },
    { name: 'plaintext code 429 with data:null', entry: R1_ENTRY, list: (jobs) => ({ success: true, data: { jobs } }), ok: (data) => ({ success: true, data }), fail: () => ({ success: false, code: 429, data: null }) },
    { name: 'plaintext string code 429 with array data', entry: R1_ENTRY, list: (jobs) => ({ success: true, data: { jobs } }), ok: (data) => ({ success: true, data }), fail: () => ({ success: false, code: '429', data: [] }) },
    {
      name: 'Cloudflare challenge',
      entry: ENTRY,
      list: (jobs) => encrypted({ success: true, data: { jobs } }),
      ok: (data) => encrypted({ success: true, data }),
      fail: () => { throw Object.assign(new Error('HTTP 503'), { status: 503, cfMitigated: 'challenge' }); },
    },
  ];

  for (const c of cases) {
    const requested = [];
    const jobs = await mokahr.fetch(c.entry, {
      titleWanted,
      async sleep() {},
      async fetchJson(url, opts) {
        if (url.endsWith('/jobs/v2')) {
          return c.list([
            { id: 'first', title: '数据岗' },
            { id: 'trip', title: '数据岗' },
            { id: 'after', title: '数据岗' },
          ]);
        }
        const { jobId } = JSON.parse(opts.body);
        requested.push(jobId);
        if (jobId === 'trip') return c.fail();
        return c.ok({ id: jobId, locations: [{ provinceName: '北京市', cityName: '海淀区' }] });
      },
    });
    assert.deepEqual(requested, ['first', 'trip'], `${c.name} should stop immediately without retrying or requesting "after"`);
    assert.deepEqual(jobs.map((j) => j.location), ['北京市 海淀区', '', ''], c.name);
  }
});

test('mokahr retries transient HTTP 503 on detail backfill and fails soft after exhaustion', async () => {
  const attempts = new Map();
  const jobs = await mokahr.fetch(ENTRY, {
    titleWanted,
    async sleep() {},
    async fetchJson(url, opts) {
      if (url.endsWith('/jobs/v2')) {
        return encrypted({
          success: true,
          data: {
            jobs: [
              { id: 'flaky', title: '数据岗' },
              { id: 'always-503', title: '数据岗' },
              { id: 'after-exhausted', title: '数据岗' },
            ],
          },
        });
      }
      const { jobId } = JSON.parse(opts.body);
      const count = (attempts.get(jobId) ?? 0) + 1;
      attempts.set(jobId, count);
      if (jobId === 'flaky' && count === 1) {
        throw Object.assign(new Error('HTTP 503'), { status: 503 });
      }
      if (jobId === 'always-503') {
        throw Object.assign(new Error('HTTP 503'), { status: 503 });
      }
      return encrypted({ success: true, data: { id: jobId, locations: [{ provinceName: '浙江省', cityName: '杭州市' }] } });
    },
  });

  assert.deepEqual(Object.fromEntries(attempts), { flaky: 2, 'always-503': 3, 'after-exhausted': 1 });
  assert.deepEqual(jobs.map((j) => j.location), ['浙江省 杭州市', '', '浙江省 杭州市']);
});

test('mokahr keeps detail retry attempts within the 30-request budget', async () => {
  const listJobs = Array.from({ length: 32 }, (_, i) => ({
    id: `job-${i}`,
    title: `数据工程师 ${i}`,
    locations: [],
  }));
  const detailCalls = [];
  const jobs = await mokahr.fetch(R1_ENTRY, {
    titleWanted,
    async sleep() {},
    async fetchJson(url, opts) {
      if (url.endsWith('/jobs/v2')) {
        return { success: true, data: { jobs: listJobs } };
      }
      const { jobId } = JSON.parse(opts.body);
      detailCalls.push(jobId);
      // Spend 29 requests on job-0..job-28, leaving remaining=1 for job-29:
      // a 503 on job-29 must not retry past the 30-request cap.
      if (jobId === 'job-29') {
        throw Object.assign(new Error('HTTP 503'), { status: 503 });
      }
      return { success: true, data: { id: jobId, locations: [{ provinceName: '北京市', cityName: '朝阳区' }] } };
    },
  });

  assert.equal(detailCalls.length, 30);
  assert.equal(detailCalls.filter((id) => id === 'job-29').length, 1);
  assert.equal(detailCalls.includes('job-30'), false);
  assert.ok(jobs.slice(0, 29).every((j) => j.location === '北京市 朝阳区'));
  assert.ok(jobs.slice(29).every((j) => j.location === ''));
});

test('mokahr skips detail backfill when pagination exhausts max_pages, but runs on short final pages at the cap boundary', async () => {
  const makePage = (count, prefix = 'j') => Array.from({ length: count }, (_, i) => ({
    id: `${prefix}-${i}`,
    title: `数据岗 ${i}`,
    locations: [],
  }));

  // 1. entry.max_pages = 1 with a full 50-row page -> incomplete -> skip backfill
  let detailCalls = 0;
  const fullCapped = await mokahr.fetch({ ...ENTRY, max_pages: 1 }, {
    titleWanted,
    async sleep() {},
    async fetchJson(url) {
      if (url.endsWith('/website/job')) detailCalls++;
      return encrypted({ success: true, data: { jobs: makePage(50, 'full') } });
    },
  });
  assert.equal(fullCapped.length, 50);
  assert.equal(detailCalls, 0);

  // 2. entry.max_pages = 1 with a short 49-row page at cap boundary -> complete -> backfill runs
  detailCalls = 0;
  const shortAtCap = await mokahr.fetch({ ...ENTRY, max_pages: 1 }, {
    titleWanted,
    async sleep() {},
    async fetchJson(url, opts) {
      if (url.endsWith('/website/job')) {
        detailCalls++;
        const { jobId } = JSON.parse(opts.body);
        return encrypted({ success: true, data: { id: jobId, locations: [{ provinceName: '上海市', cityName: '徐汇区' }] } });
      }
      return encrypted({ success: true, data: { jobs: makePage(49, 'short') } });
    },
  });
  assert.equal(shortAtCap.length, 49);
  assert.equal(detailCalls, 30);
  assert.ok(shortAtCap.slice(0, 30).every((j) => j.location === '上海市 徐汇区'));

  // 3. Multiple keywords where one keyword exhausts max_pages and another ends short -> skip backfill
  detailCalls = 0;
  await mokahr.fetch({ ...ENTRY, keywords: ['数据', 'AI'], max_pages: 1 }, {
    titleWanted,
    async sleep() {},
    async fetchJson(url, opts) {
      if (url.endsWith('/website/job')) detailCalls++;
      const { keyword } = JSON.parse(opts.body);
      return encrypted({
        success: true,
        data: { jobs: keyword === '数据' ? makePage(50, 'kw1') : makePage(3, 'kw2') },
      });
    },
  });
  assert.equal(detailCalls, 0);

  // 4. entry.max_pages = 2 where page 1 is full (50) and page 2 is empty (0) -> complete -> backfill runs
  detailCalls = 0;
  await mokahr.fetch({ ...ENTRY, max_pages: 2 }, {
    titleWanted,
    async sleep() {},
    async fetchJson(url, opts) {
      if (url.endsWith('/website/job')) {
        detailCalls++;
        const { jobId } = JSON.parse(opts.body);
        return encrypted({ success: true, data: { id: jobId, locations: [{ provinceName: '江苏省', cityName: '南京市' }] } });
      }
      const { offset } = JSON.parse(opts.body);
      return encrypted({
        success: true,
        data: { jobs: offset === 0 ? makePage(50, 'p1') : [] },
      });
    },
  });
  assert.equal(detailCalls, 30);

  // 5. entry.max_pages = 1 with 49 valid rows + 1 malformed row (raw page length 50) -> incomplete -> skip backfill
  detailCalls = 0;
  await mokahr.fetch({ ...ENTRY, max_pages: 1 }, {
    titleWanted,
    async sleep() {},
    async fetchJson(url) {
      if (url.endsWith('/website/job')) detailCalls++;
      return encrypted({
        success: true,
        data: { jobs: [...makePage(49, 'ok'), { id: 'no-title' }] },
      });
    },
  });
  assert.equal(detailCalls, 0);
});

test('mokahr skips detail backfill without titleWanted, during ctx.maxPages probes, or on partial list reads', async () => {
  // 1. No titleWanted
  let detailCalls = 0;
  await mokahr.fetch(ENTRY, {
    async sleep() {},
    async fetchJson(url) {
      if (url.endsWith('/website/job')) detailCalls++;
      return encrypted({ success: true, data: { jobs: [{ id: 'a', title: '数据岗' }] } });
    },
  });
  assert.equal(detailCalls, 0);

  // 2. Probe (ctx.maxPages = 1)
  detailCalls = 0;
  await mokahr.fetch(ENTRY, {
    maxPages: 1,
    titleWanted,
    async sleep() {},
    async fetchJson(url) {
      if (url.endsWith('/website/job')) detailCalls++;
      return encrypted({ success: true, data: { jobs: [{ id: 'a', title: '数据岗' }] } });
    },
  });
  assert.equal(detailCalls, 0);

  // 3. Partial list read (second keyword fails)
  detailCalls = 0;
  const origError = console.error;
  console.error = () => {};
  let partialJobs;
  try {
    partialJobs = await mokahr.fetch(
      { ...ENTRY, keywords: ['数据', 'AI'] },
      {
        titleWanted,
        async sleep() {},
        async fetchJson(url, opts) {
          if (url.endsWith('/website/job')) detailCalls++;
          const body = JSON.parse(opts.body);
          if (body.keyword === 'AI') throw new Error('HTTP 503');
          return encrypted({ success: true, data: { jobs: [{ id: 'a', title: '数据岗' }] } });
        },
      },
    );
  } finally {
    console.error = origError;
  }
  assert.equal(detailCalls, 0);
  assert.equal(partialJobs.truncated?.reason, 'fetch-error');
});

test('mokahr backfills location across duplicate URLs from multiple keywords without extra detail fetch', async () => {
  let detailCalls = 0;
  const jobs = await mokahr.fetch(
    { ...ENTRY, keywords: ['数据', '分析'] },
    {
      titleWanted,
      async sleep() {},
      async fetchJson(url, opts) {
        if (url.endsWith('/website/job')) detailCalls++;
        const { keyword } = JSON.parse(opts.body);
        return encrypted({
          success: true,
          data: {
            jobs: [
              keyword === '数据'
                ? { id: 'shared', title: '数据分析师', locations: [] }
                : { id: 'shared', title: '数据分析师', locations: [{ provinceName: '上海市', cityName: '浦东新区' }] },
            ],
          },
        });
      },
    },
  );

  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].location, '上海市 浦东新区');
  assert.equal(detailCalls, 0);
});
