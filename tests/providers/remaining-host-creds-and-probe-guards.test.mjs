// tests/providers/remaining-host-creds-and-probe-guards.test.mjs — regression
// guards across unclaimed providers: safe null/primitive detect(), embedded
// credential and custom-port rejection, trailing-dot FQDN normalization,
// probe/integer pagination bounds, and malformed row/URL safety.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const load = (name) => import(pathToFileURL(join(ROOT, '..', 'providers', name)).href);

const amazonMod = await load('amazon.mjs');
const bamboohrMod = await load('bamboohr.mjs');
const collageMod = await load('collage.mjs');
const comeetMod = await load('comeet.mjs');
const feishuMod = await load('feishu-jobs.mjs');
const glintsMod = await load('glints.mjs');
const jobstreetMod = await load('jobstreet.mjs');
const meituanMod = await load('meituan.mjs');
const pinpointMod = await load('pinpoint.mjs');
const taleoMod = await load('taleo.mjs');
const tencentMod = await load('tencent.mjs');

test('all 11 providers return null cleanly from detect(null) and detect(primitive)', () => {
  for (const mod of [
    amazonMod, bamboohrMod, collageMod, comeetMod, feishuMod,
    glintsMod, jobstreetMod, meituanMod, pinpointMod, taleoMod, tencentMod,
  ]) {
    for (const badEntry of [null, undefined, 'https://example.com', 42]) {
      assert.equal(mod.default.detect(badEntry), null, `${mod.default.id}.detect(${JSON.stringify(badEntry)})`);
    }
  }
});

test('provider URL guards reject embedded credentials and unexpected ports, while normalizing trailing dots', async () => {
  assert.equal(amazonMod.default.detect({ careers_url: 'https://u:p@www.amazon.jobs/en/search' }), null);
  assert.equal(amazonMod.default.detect({ careers_url: 'https://www.amazon.jobs:8443/en/search' }), null);
  assert.ok(amazonMod.default.detect({ careers_url: 'https://www.amazon.jobs./en/search' }));

  assert.equal(bamboohrMod.default.detect({ careers_url: 'https://u:p@acme.bamboohr.com/careers' }), null);
  assert.deepEqual(
    bamboohrMod.default.detect({ careers_url: 'https://acme.bamboohr.com:8443/careers' }),
    { url: 'https://acme.bamboohr.com/careers/list' },
  );
  assert.deepEqual(
    bamboohrMod.default.detect({ careers_url: 'https://acme.bamboohr.com./careers' }),
    { url: 'https://acme.bamboohr.com/careers/list' },
  );

  assert.equal(collageMod.default.detect({ api: 'https://u:p@api.collage.co/v1/positions/acme' }), null);
  assert.equal(collageMod.default.detect({ careers_url: 'https://secure.collage.co:8443/jobs/acme' }), null);
  assert.deepEqual(
    collageMod.default.detect({ careers_url: 'https://secure.collage.co./jobs/acme' }),
    { url: 'https://api.collage.co/v1/positions/acme' },
  );

  assert.equal(comeetMod.default.detect({ api: 'https://u:p@www.comeet.co/careers-api/2.0/company/c/positions?token=s' }), null);
  assert.equal(comeetMod.default.detect({ api: 'https://www.comeet.co:8443/careers-api/2.0/company/c/positions?token=s' }), null);
  assert.deepEqual(
    comeetMod.default.detect({ api: 'https://www.comeet.co./careers-api/2.0/company/c/positions?token=s' }),
    { url: 'https://www.comeet.co/careers-api/2.0/company/c/positions?token=REDACTED' },
  );

  assert.equal(feishuMod.default.detect({ careers_url: 'https://u:p@jobs.bytedance.com' }), null);
  assert.deepEqual(
    feishuMod.default.detect({ careers_url: 'https://jobs.bytedance.com:8443/experienced' }),
    { url: 'https://jobs.bytedance.com' },
  );
  assert.deepEqual(
    feishuMod.default.detect({ careers_url: 'https://tenant.jobs.feishu.cn:8443/index' }),
    { url: 'https://tenant.jobs.feishu.cn' },
  );
  assert.deepEqual(
    feishuMod.default.detect({ careers_url: 'https://jobs.bytedance.com./experienced' }),
    { url: 'https://jobs.bytedance.com' },
  );

  assert.equal(meituanMod.default.detect({ careers_url: 'https://u:p@zhaopin.meituan.com/web/social' }), null);
  assert.equal(meituanMod.default.detect({ careers_url: 'https://zhaopin.meituan.com:8443/web/social' }), null);
  assert.ok(meituanMod.default.detect({ careers_url: 'https://zhaopin.meituan.com./web/social' }));

  assert.equal(pinpointMod.default.detect({ careers_url: 'https://u:p@acme.pinpointhq.com' }), null);
  assert.deepEqual(
    pinpointMod.default.detect({ careers_url: 'https://acme.pinpointhq.com:8443' }),
    { url: 'https://acme.pinpointhq.com/postings.json' },
  );
  assert.deepEqual(
    pinpointMod.default.detect({ careers_url: 'https://acme.pinpointhq.com.' }),
    { url: 'https://acme.pinpointhq.com/postings.json' },
  );

  assert.equal(taleoMod.default.detect({ careers_url: 'https://u:p@acme.taleo.net/careersection/ext/jobsearch.ftl' }), null);
  assert.equal(taleoMod.default.detect({ careers_url: 'https://acme.taleo.net:8443/careersection/ext/jobsearch.ftl' }), null);
  assert.deepEqual(
    taleoMod.default.detect({ careers_url: 'https://acme.taleo.net./careersection/ext/jobsearch.ftl' }),
    { url: 'https://acme.taleo.net/careersection/ext/jobsearch.ftl' },
  );

  assert.equal(tencentMod.default.detect({ careers_url: 'https://u:p@careers.tencent.com/search.html' }), null);
  assert.equal(tencentMod.default.detect({ careers_url: 'https://careers.tencent.com:8443/search.html' }), null);
  assert.ok(tencentMod.default.detect({ careers_url: 'https://careers.tencent.com./search.html' }));

  await assert.rejects(
    () => glintsMod.default.fetch({ name: 'Glints', api: 'https://u:p@glints.com/api/v2-alc/graphql' }, { fetchJson: async () => ({}) }),
    /credentials/,
  );
  await assert.rejects(
    () => jobstreetMod.default.fetch({ name: 'JS', api: 'https://id.jobstreet.com:8443/api/jobsearch/v5/search' }, { fetchJson: async () => ({}) }),
    /unexpected port/,
  );
});

test('glints honors ctx.maxPages probe budget and canonical entry.max_pages', async () => {
  const seenPages = [];
  const makePage = (n) => ({
    data: {
      searchJobsV3: {
        jobsInPage: [{ id: `id-${n}`, title: `Role ${n}` }],
        hasMore: true,
      },
    },
  });
  const jobs = await glintsMod.default.fetch(
    { name: 'Glints', max_pages: 5, pageSize: 1 },
    {
      maxPages: 1,
      sleep: async () => {},
      fetchJson: async (_u, opts) => {
        const p = JSON.parse(opts.body).variables.data.page;
        seenPages.push(p);
        return makePage(p);
      },
    },
  );
  assert.deepEqual(seenPages, [1]);
  assert.equal(jobs.length, 1);
  assert.equal(jobs.truncated, undefined);

  seenPages.length = 0;
  const origError = console.error;
  const warnings = [];
  console.error = (m) => warnings.push(String(m));
  let cappedJobs;
  try {
    cappedJobs = await glintsMod.default.fetch(
      { name: 'Glints', max_pages: 2, pageSize: 1 },
      {
        sleep: async () => {},
        fetchJson: async (_u, opts) => {
          const p = JSON.parse(opts.body).variables.data.page;
          seenPages.push(p);
          return makePage(p);
        },
      },
    );
  } finally {
    console.error = origError;
  }
  assert.deepEqual(seenPages, [1, 2]);
  // An entry max_pages is an explicit sample: reported, never framed as a cap to raise.
  assert.equal(cappedJobs.truncated?.reason, 'entry-limit');
  assert.ok(warnings.some(w => w.includes('partly read (entry-limit')));
  assert.ok(!warnings.some(w => w.includes('raise max_pages')));
});

test('amazon rejects off-domain or protocol-relative job_path URLs and fractional ctx.maxPages', async () => {
  let calls = 0;
  const jobs = await amazonMod.default.fetch(
    { name: 'Amazon' },
    {
      maxPages: 0.5,
      fetchJson: async () => {
        calls += 1;
        return {
          jobs: calls === 1 ? [
            { title: 'Phish', job_path: 'https://evil.example/steal' },
            { title: 'ProtoRel', job_path: '//evil.example/steal' },
            { title: 'Creds', job_path: 'https://user:pass@www.amazon.jobs/en/jobs/1/ok' },
            { title: 'Valid', job_path: '/en/jobs/2/valid' },
          ] : [],
        };
      },
    },
  );
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Valid');
});

test('meituan and tencent handle null/malformed rows, unsafe PostURL, and fractional pagination bounds', async () => {
  const mt = meituanMod.parseMeituanResponse({
    data: {
      page: { totalCount: 2 },
      list: [null, 'bad', { jobUnionId: '1', name: 'Engineer' }],
    },
  }, '美团');
  assert.equal(mt.jobs.length, 1);
  assert.equal(mt.jobs[0].title, 'Engineer');

  let mtCalls = 0;
  const mtJobs = await meituanMod.default.fetch(
    { name: '美团', careers_url: 'https://zhaopin.meituan.com/web/social', max_pages: 0.5 },
    {
      maxPages: 0.5,
      sleep: async () => {},
      fetchJson: async () => {
        mtCalls += 1;
        return { data: { page: { totalCount: 1 }, list: [{ jobUnionId: '9', name: 'ML Eng' }] } };
      },
    },
  );
  assert.equal(mtCalls, 1);
  assert.equal(mtJobs.length, 1);

  const tc = tencentMod.parseTencentResponse({
    Data: {
      Count: 3,
      Posts: [
        null,
        { RecruitPostName: 'XSS', PostURL: 'javascript:alert(1)' },
        { RecruitPostName: 'PoisonId', PostURL: 'javascript:void(0)', PostId: { toString: null } },
        { RecruitPostName: 'Surrogate', PostId: 'bad\uD800id' },
        { RecruitPostName: 'Creds', PostURL: 'https://u:p@careers.tencent.com/jobdesc.html?postId=1' },
        { RecruitPostName: 'Valid', PostId: '42' },
      ],
    },
  }, '腾讯');
  assert.equal(tc.jobs.length, 1);
  assert.equal(tc.jobs[0].url, 'https://careers.tencent.com/jobdesc.html?postId=42');

  let skipPageCalls = 0;
  const skippedPageJobs = await tencentMod.default.fetch(
    { name: '腾讯', careers_url: 'https://careers.tencent.com/search.html' },
    {
      sleep: async () => {},
      fetchJson: async () => {
        skipPageCalls += 1;
        if (skipPageCalls === 1) {
          return {
            Data: {
              Count: 101,
              Posts: Array.from({ length: 100 }, () => ({ RecruitPostName: '   ', PostId: 'bad' })),
            },
          };
        }
        return { Data: { Count: 101, Posts: [{ RecruitPostName: 'Page2 Role', PostId: '101' }] } };
      },
    },
  );
  assert.equal(skipPageCalls, 2);
  assert.equal(skippedPageJobs.length, 1);
  assert.equal(skippedPageJobs[0].title, 'Page2 Role');

  let tcCalls = 0;
  const tcJobs = await tencentMod.default.fetch(
    { name: '腾讯', careers_url: 'https://careers.tencent.com/search.html', max_pages: 0.5 },
    {
      maxPages: 0.5,
      sleep: async () => {},
      fetchJson: async () => {
        tcCalls += 1;
        return { Data: { Count: 1, Posts: [{ RecruitPostName: 'AI Eng', PostId: '77' }] } };
      },
    },
  );
  assert.equal(tcCalls, 1);
  assert.equal(tcJobs.length, 1);
});

test('collage, comeet, pinpoint, and bamboohr drop null/credentialed items cleanly', () => {
  assert.equal(
    collageMod.parseCollageResponse([null, ['arr'], { title: 'Ok', url: 'https://u:p@secure.collage.co/x' }], 'Co').length,
    0,
  );
  assert.equal(
    comeetMod.parseComeetResponse([
      null,
      { name: 'BadUrl', url_active_page: 'https://u:p@www.comeet.co/x', location: 'Remote' },
      { name: 'Good', url_active_page: 'https://www.comeet.co/jobs/ok', location: { name: 'TLV', is_remote: true } },
    ], 'Co').length,
    1,
  );
  assert.equal(
    pinpointMod.parsePinpointResponse({
      data: [null, { title: 'Cred', url: 'https://u:p@acme.pinpointhq.com/en/postings/1' }],
    }, 'Co').length,
    0,
  );
  assert.equal(
    bamboohrMod.parseBambooHRResponse({
      result: [null, { id: '1', jobOpeningName: { bad: true } }],
    }, 'Co', 'https://acme.bamboohr.com').length,
    0,
  );
});
