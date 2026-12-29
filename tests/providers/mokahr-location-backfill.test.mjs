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
      if (jobId === 'error') throw new Error('HTTP 500');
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

test('mokahr stops detail backfill on HTTP 401/403/429, in-band code 401/403/429, or Cloudflare challenge', async () => {
  const cases = [
    { name: 'HTTP 401', fail: () => { throw Object.assign(new Error('HTTP 401'), { status: 401 }); } },
    { name: 'HTTP 403', fail: () => { throw Object.assign(new Error('HTTP 403'), { status: 403 }); } },
    { name: 'HTTP 429', fail: () => { throw Object.assign(new Error('HTTP 429'), { status: 429 }); } },
    { name: 'in-band code 401', fail: () => encrypted({ success: false, code: 401, msg: 'unauthorized' }) },
    { name: 'in-band code 403', fail: () => encrypted({ success: false, code: 403, msg: 'forbidden' }) },
    { name: 'in-band code 429', fail: () => encrypted({ success: false, code: 429, msg: 'rate limited' }) },
    {
      name: 'Cloudflare challenge',
      fail: () => { throw Object.assign(new Error('HTTP 503'), { status: 503, cfMitigated: 'challenge' }); },
    },
  ];

  for (const c of cases) {
    const requested = [];
    const jobs = await mokahr.fetch(ENTRY, {
      titleWanted,
      async sleep() {},
      async fetchJson(url, opts) {
        if (url.endsWith('/jobs/v2')) {
          return encrypted({
            success: true,
            data: {
              jobs: [
                { id: 'first', title: '数据岗' },
                { id: 'trip', title: '数据岗' },
                { id: 'after', title: '数据岗' },
              ],
            },
          });
        }
        const { jobId } = JSON.parse(opts.body);
        requested.push(jobId);
        if (jobId === 'trip') return c.fail();
        return encrypted({ success: true, data: { id: jobId, locations: [{ provinceName: '北京市', cityName: '海淀区' }] } });
      },
    });
    assert.deepEqual(requested, ['first', 'trip'], `${c.name} should stop before "after"`);
    assert.deepEqual(jobs.map((j) => j.location), ['北京市 海淀区', '', ''], c.name);
  }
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
