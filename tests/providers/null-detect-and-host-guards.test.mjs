import { test } from 'node:test';
import assert from 'node:assert/strict';
import alibaba, { parseAlibabaResponse } from '../../providers/alibaba.mjs';
import atlassian from '../../providers/atlassian.mjs';
import avature, { parseArticles as parseAvatureArticles } from '../../providers/avature.mjs';
import beesite, { parseSearchResult as parseBeesiteResult, resolveConfig as resolveBeesiteConfig } from '../../providers/beesite.mjs';
import breezy, { parseBreezyResponse } from '../../providers/breezy.mjs';
import dassault, { parseHits as parseDassaultHits } from '../../providers/dassault.mjs';
import garena from '../../providers/garena.mjs';
import mokahr from '../../providers/mokahr.mjs';
import tkms, { resolveConfig as resolveTkmsConfig } from '../../providers/tkms.mjs';

const PROVIDERS = [alibaba, atlassian, avature, beesite, breezy, dassault, garena, mokahr, tkms];

test('all hardened providers return null safely when detect() receives null, undefined, or primitives', () => {
  for (const provider of PROVIDERS) {
    for (const bad of [null, undefined, 'https://example.com', 42, true]) {
      assert.doesNotThrow(() => {
        assert.equal(provider.detect(bad), null, `${provider.id}.detect(${JSON.stringify(bad)}) should return null`);
      });
    }
  }
  assert.equal(resolveBeesiteConfig(null), null);
  assert.equal(resolveTkmsConfig(null), null);
});

test('providers reject embedded URL credentials and non-HTTP(S) schemes in detect()', () => {
  assert.equal(alibaba.detect({ careers_url: 'https://user:pass@talent.alibaba.com/off-campus/position-list' }), null);
  assert.equal(atlassian.detect({ careers_url: 'http://www.atlassian.com/company/careers' }), null);
  assert.equal(atlassian.detect({ careers_url: 'https://user@www.atlassian.com/company/careers' }), null);
  assert.equal(avature.detect({ careers_url: 'ftp://acme.avature.net/careers/SearchJobs' }), null);
  assert.equal(avature.detect({ careers_url: 'https://user@acme.avature.net/careers/SearchJobs' }), null);
  assert.equal(beesite.detect({ careers_url: 'https://user@x.app.beesite.de/' }), null);
  assert.equal(breezy.detect({ careers_url: 'https://user:pass@acme.breezy.hr/' }), null);
  assert.equal(dassault.detect({ careers_url: 'ftp://www.3ds.com/careers/jobs' }), null);
  assert.equal(dassault.detect({ careers_url: 'https://user@www.3ds.com/careers/jobs' }), null);
  assert.equal(garena.detect({ careers_url: 'http://careers.garena.com/global' }), null);
  assert.equal(garena.detect({ careers_url: 'https://user@careers.garena.com/global' }), null);
  assert.equal(mokahr.detect({ careers_url: 'https://user@app.mokahr.com/apply/acme/123' }), null);
  assert.equal(tkms.detect({ careers_url: 'https://user@jobs.tkmsgroup.com/en' }), null);
});

test('providers normalize trailing dots on allowed hostnames in detect() and resolveConfig()', () => {
  assert.ok(alibaba.detect({ careers_url: 'https://talent.alibaba.com./off-campus/position-list' }));
  assert.ok(atlassian.detect({ careers_url: 'https://www.atlassian.com./company/careers' }));
  assert.ok(avature.detect({ careers_url: 'https://acme.avature.net./careers/SearchJobs' }));
  const bee = resolveBeesiteConfig({ api: 'https://x.app.beesite.de./' });
  assert.equal(bee?.searchApi, 'https://x.app.beesite.de/search');
  assert.deepEqual(breezy.detect({ careers_url: 'https://acme.breezy.hr./' }), { url: 'https://acme.breezy.hr/json' });
  assert.ok(dassault.detect({ careers_url: 'https://www.3ds.com./careers/jobs' }));
  assert.ok(garena.detect({ careers_url: 'https://careers.garena.com./global' }));
  assert.ok(mokahr.detect({ careers_url: 'https://app.mokahr.com./apply/acme/123' }));
  const tk = resolveTkmsConfig({ api: 'https://jobs.tkmsgroup.com./en' });
  assert.equal(tk?.origin, 'https://jobs.tkmsgroup.com');
});

test('alibaba, avature, beesite, breezy, and dassault drop malformed or credential-bearing items without crashing', () => {
  const ali = parseAlibabaResponse({ content: { totalCount: 2, datas: [null, { id: 1, name: 'Valid Role' }] } }, 'Alibaba');
  assert.equal(ali.jobs.length, 1);
  assert.equal(ali.jobs[0].title, 'Valid Role');

  const av = parseAvatureArticles(
    '<article class="article article--result"><a class="link" href="https://user@acme.avature.net/careers/JobDetail/X/1">Userinfo</a></article>' +
    '<article class="article article--result"><a class="link" href="https://[bad/careers/JobDetail/Y/2">BadURL</a></article>' +
    '<article class="article article--result"><a class="link" href="https://acme.avature.net/careers/JobDetail/Ok/3">Ok Role</a></article>',
    'https://acme.avature.net',
  );
  assert.deepEqual(av.map((r) => r.title), ['Ok Role']);

  const bee = parseBeesiteResult({
    SearchResult: {
      SearchResultCount: 2,
      SearchResultCountAll: 2,
      SearchResultItems: [
        { MatchedObjectId: '1', MatchedObjectDescriptor: { PositionTitle: 'Bad', PositionURI: 'https://not a valid host/1' } },
        { MatchedObjectId: '2', MatchedObjectDescriptor: { PositionTitle: 'Userinfo', PositionURI: 'https://u@jobs.example.com/2' } },
        { MatchedObjectId: '3', MatchedObjectDescriptor: { PositionTitle: 'Good', PositionURI: 'https://jobs.example.com/3' } },
      ],
    },
  });
  assert.deepEqual(bee.rows.map((r) => r.title), ['Good']);

  const brz = parseBreezyResponse([
    { name: 'Userinfo', url: 'https://u@acme.breezy.hr/p/1' },
    { name: 'ArrayDate', url: 'https://acme.breezy.hr/p/2', published_date: [2026] },
  ], 'Acme');
  assert.equal(brz.length, 1);
  assert.equal(brz[0].title, 'ArrayDate');
  assert.equal('postedAt' in brz[0], false);

  const das = parseDassaultHits(
    '<Answer><hits>' +
    '<Hit><Meta name="content_title"><MetaString name="value">FTP</MetaString></Meta><Meta name="content_cta_1_url"><MetaString name="value">ftp://www.3ds.com/1</MetaString></Meta><Meta name="card_id"><MetaString name="value">1</MetaString></Meta></Hit>' +
    '<Hit><Meta name="content_title"><MetaString name="value">Userinfo</MetaString></Meta><Meta name="content_cta_1_url"><MetaString name="value">https://u@www.3ds.com/2</MetaString></Meta><Meta name="card_id"><MetaString name="value">2</MetaString></Meta></Hit>' +
    '<Hit><Meta name="content_title"><MetaString name="value">TrailingDot</MetaString></Meta><Meta name="content_cta_1_url"><MetaString name="value">https://www.3ds.com./jobs/3</MetaString></Meta><Meta name="card_id"><MetaString name="value">3</MetaString></Meta></Hit>' +
    '</hits></Answer>',
    'Dassault',
  );
  assert.deepEqual(das.map((h) => h.title), ['TrailingDot']);
});

test('beesite, dassault, and tkms respect ctx.maxPages health probes', async () => {
  let beeCalls = 0;
  await beesite.fetch(
    { name: 'MB', api: 'https://x.app.beesite.de' },
    {
      maxPages: 1,
      sleep: async () => {},
      fetchJson: async () => {
        beeCalls += 1;
        return {
          SearchResult: {
            SearchResultCount: 100,
            SearchResultCountAll: 500,
            SearchResultItems: [{ MatchedObjectId: String(beeCalls), MatchedObjectDescriptor: { PositionTitle: 'Role', PositionURI: 'https://jobs.example.com/1' } }],
          },
        };
      },
    },
  );
  assert.equal(beeCalls, 1);

  let dasCalls = 0;
  await dassault.fetch(
    { name: 'Dassault' },
    {
      maxPages: 1,
      fetchText: async () => {
        dasCalls += 1;
        return `<Answer><hits><Hit><Meta name="content_title"><MetaString name="value">Role ${dasCalls}</MetaString></Meta><Meta name="content_cta_1_url"><MetaString name="value">https://www.3ds.com/jobs/${dasCalls}</MetaString></Meta><Meta name="card_id"><MetaString name="value">${dasCalls}</MetaString></Meta></Hit></hits></Answer>`;
      },
    },
  );
  assert.equal(dasCalls, 1);

  let tkCalls = 0;
  await tkms.fetch(
    { name: 'TKMS', api: 'https://jobs.tkmsgroup.com/en' },
    {
      maxPages: 1,
      sleep: async () => {},
      fetchJson: async () => {
        tkCalls += 1;
        return {
          totalHits: 100,
          nextPage: 1,
          jobs: [{ data: { id: String(tkCalls), title: `Role ${tkCalls}`, city: 'Kiel', country: 'Germany' } }],
        };
      },
    },
  );
  assert.equal(tkCalls, 1);
});

test('beesite resolves only the validated hostname: input scheme and port are dropped', () => {
  assert.equal(resolveBeesiteConfig({ api: 'https://x.app.beesite.de:8443/foo' })?.searchApi, 'https://x.app.beesite.de/search');
  assert.equal(resolveBeesiteConfig({ api: 'http://x.app.beesite.de/foo' })?.searchApi, 'https://x.app.beesite.de/search');
  assert.equal(resolveBeesiteConfig({ api: 'https://x.app.beesite.de./' })?.searchApi, 'https://x.app.beesite.de/search');
});

test('beesite stores the validated absolute URL, not the raw string', () => {
  const r = parseBeesiteResult({
    SearchResult: {
      SearchResultCountAll: 1,
      SearchResultItems: [{ MatchedObjectId: '3', MatchedObjectDescriptor: { PositionTitle: 'Good', PositionURI: ' https:jobs.example.com/3 ' } }],
    },
  });
  assert.deepEqual(r.rows.map((x) => x.url), ['https://jobs.example.com/3']);
  assert.equal(r.rawCount, 1);
});

test('fetch() rejects an untrusted host before any request is made', async () => {
  let calls = 0;
  const ctx = { sleep: async () => {}, fetchJson: async () => { calls += 1; return {}; }, fetchText: async () => { calls += 1; return ''; } };
  await assert.rejects(tkms.fetch({ name: 'X', api: 'https://jobs.evil.example/en' }, ctx));
  await assert.rejects(beesite.fetch({ name: 'X', api: 'https://x.evil.example/' }, ctx));
  await assert.rejects(tkms.fetch({ name: 'X', api: 'https://user@jobs.tkmsgroup.com/en' }, ctx));
  assert.equal(calls, 0, 'the host guard must run before ctx.fetchJson / ctx.fetchText');
  // A valid host still fetches.
  await tkms.fetch({ name: 'X', api: 'https://jobs.tkmsgroup.com/en' }, { ...ctx, fetchJson: async () => { calls += 1; return { jobs: [], totalHits: 0 }; } });
  assert.equal(calls, 1);
});

test('a page of rejected rows does not end pagination (alibaba, beesite, dassault)', async () => {
  // alibaba: 100 null rows, then one valid row; totalCount 101.
  const aliPages = [
    { content: { totalCount: 101, datas: Array.from({ length: 100 }, () => null) } },
    { content: { totalCount: 101, datas: [{ id: 7, name: 'Valid Role' }] } },
  ];
  let aliCalls = 0;
  const aliJobs = await alibaba.fetch(
    { name: 'Alibaba', careers_url: 'https://talent.alibaba.com/off-campus/position-list', keywords: ['AI'] },
    { sleep: async () => {}, fetchJson: async () => aliPages[aliCalls++] },
  );
  assert.equal(aliCalls, 2);
  assert.deepEqual(aliJobs.map((j) => j.title), ['Valid Role']);

  // beesite: 100 credential-bearing items, then a valid one; total 101.
  const beeItem = (id, uri) => ({ MatchedObjectId: String(id), MatchedObjectDescriptor: { PositionTitle: `Role ${id}`, PositionURI: uri } });
  const beePages = [
    { SearchResult: { SearchResultCountAll: 101, SearchResultItems: Array.from({ length: 100 }, (_, i) => beeItem(i, 'https://u@jobs.example.com/x')) } },
    { SearchResult: { SearchResultCountAll: 101, SearchResultItems: [beeItem(500, 'https://jobs.example.com/500')] } },
  ];
  let beeCalls = 0;
  const beeJobs = await beesite.fetch(
    { name: 'MB', api: 'https://x.app.beesite.de' },
    { sleep: async () => {}, fetchJson: async () => beePages[beeCalls++] },
  );
  assert.equal(beeCalls, 2);
  assert.deepEqual(beeJobs.map((j) => j.url), ['https://jobs.example.com/500']);

  // dassault: a page whose hits are all rejected, then a valid page, then an empty one.
  const hit = (n, url) => `<Hit><Meta name="content_title"><MetaString name="value">Role ${n}</MetaString></Meta><Meta name="content_cta_1_url"><MetaString name="value">${url}</MetaString></Meta><Meta name="card_id"><MetaString name="value">${n}</MetaString></Meta></Hit>`;
  const dasPages = [
    `<Answer><hits>${hit(1, 'https://u@www.3ds.com/1')}${hit(2, 'ftp://www.3ds.com/2')}</hits></Answer>`,
    `<Answer><hits>${hit(3, 'https://www.3ds.com/jobs/3')}</hits></Answer>`,
    '<Answer><hits></hits></Answer>',
  ];
  let dasCalls = 0;
  const dasJobs = await dassault.fetch({ name: 'Dassault' }, { fetchText: async () => dasPages[dasCalls++] });
  assert.equal(dasCalls, 3);
  assert.deepEqual(dasJobs.map((j) => j.title), ['Role 3']);
});

test('avature: cards whose links were all rejected are skipped, not read as a markup failure', async () => {
  const card = (href) => `<article class="article article--result"><a class="link" href="${href}">Role</a></article>`;
  const rejectedOnly = `<html><body><div class="list">${card('https://u@acme.avature.net/careers/JobDetail/X/1')}${card('https://acme.avature.net/careers/JobDetail/Y/2').replace('https://acme', 'ftp://acme')}</div></body></html>`;
  const ctx = { sleep: async () => {}, fetchText: async () => rejectedOnly };
  const jobs = await avature.fetch({ name: 'Acme', careers_url: 'https://acme.avature.net/careers/SearchJobs' }, ctx);
  assert.deepEqual(jobs, []);
  // A page with JobDetail links but no card the selector recognises is still a markup failure.
  const broken = '<html><body><div class="jobs"><a href="/careers/JobDetail/Z/9">Role</a></div></body></html>';
  await assert.rejects(avature.fetch({ name: 'Acme', careers_url: 'https://acme.avature.net/careers/SearchJobs' }, { sleep: async () => {}, fetchText: async () => broken }));
});

test('a fractional ctx.maxPages below one still makes one request (tkms, beesite, dassault)', async () => {
  let tk = 0;
  await tkms.fetch({ name: 'T', api: 'https://jobs.tkmsgroup.com/en' }, { maxPages: 0.5, sleep: async () => {}, fetchJson: async () => { tk += 1; return { jobs: [], totalHits: 0 }; } });
  assert.equal(tk, 1);
  let bee = 0;
  await beesite.fetch({ name: 'B', api: 'https://x.app.beesite.de' }, { maxPages: 0.5, sleep: async () => {}, fetchJson: async () => { bee += 1; return { SearchResult: { SearchResultItems: [] } }; } });
  assert.equal(bee, 1);
  let das = 0;
  await dassault.fetch({ name: 'D' }, { maxPages: 0.5, fetchText: async () => { das += 1; return '<Answer><hits></hits></Answer>'; } });
  assert.equal(das, 1);
});

test('tkms resolves only the validated hostname: an input port is dropped', () => {
  assert.equal(resolveTkmsConfig({ api: 'https://jobs.tkmsgroup.com:8443/en' })?.origin, 'https://jobs.tkmsgroup.com');
  assert.equal(resolveTkmsConfig({ api: 'https://jobs.tkmsgroup.com:8443/en' })?.queryApi, 'https://jobs.tkmsgroup.com/api/filter/query');
});

test('alibaba rejects a response without the documented envelope instead of paging to the cap', async () => {
  let calls = 0;
  await assert.rejects(
    alibaba.fetch(
      { name: 'Alibaba', careers_url: 'https://talent.alibaba.com/off-campus/position-list', keywords: ['AI'] },
      { sleep: async () => {}, fetchJson: async () => { calls += 1; return {}; } },
    ),
    /documented envelope/,
  );
  assert.equal(calls, 1);
  // datas: [] stays the normal empty page.
  let emptyCalls = 0;
  const jobs = await alibaba.fetch(
    { name: 'Alibaba', careers_url: 'https://talent.alibaba.com/off-campus/position-list', keywords: ['AI'] },
    { sleep: async () => {}, fetchJson: async () => { emptyCalls += 1; return { success: true, content: { totalCount: 0, datas: [] } }; } },
  );
  assert.equal(jobs.length, 0);
  assert.equal(emptyCalls, 1);
});

test('avature: repeated rejected cards still trigger the offset fallback', async () => {
  const card = (href) => `<article class="article article--result"><a class="link" href="${href}">Role</a></article>`;
  const wrap = (cards) => `<html><body><div class="list-controls"></div>${cards}</body></html>`;
  const bad = (n) => card(`https://u@acme.avature.net/careers/JobDetail/Bad/${n}`);
  const rejectedPage = wrap([1, 2, 3, 4, 5, 6].map(bad).join(''));
  const validPage = wrap(card('https://acme.avature.net/careers/JobDetail/Good/77'));
  const urls = [];
  const fetchText = async (url) => {
    urls.push(url);
    const u = new URL(url);
    if (u.searchParams.has('offset')) return validPage;
    return rejectedPage; // jobOffset is inert: every page repeats the same rejected cards
  };
  const jobs = await avature.fetch(
    { name: 'Acme', careers_url: 'https://acme.avature.net/careers/SearchJobs' },
    { sleep: async () => {}, fetchText },
  );
  assert.deepEqual(jobs.map((j) => j.url), ['https://acme.avature.net/careers/JobDetail/Good/77']);
  assert.ok(urls.some((u) => new URL(u).searchParams.has('offset')), 'the fallback key was tried');
});

test('avature: a repeated accepted article with fresh rejected cards is progress, not a stall', async () => {
  const card = (href) => `<article class="article article--result"><a class="link" href="${href}">Role</a></article>`;
  const wrap = (cards) => `<html><body><div class="list-controls"></div>${cards}</body></html>`;
  const bad = (n) => card(`https://u@acme.avature.net/careers/JobDetail/Bad/${n}`);
  const good = (n) => card(`https://acme.avature.net/careers/JobDetail/Good/${n}`);
  const pages = [
    wrap(good(1) + [1, 2, 3, 4, 5].map(bad).join('')),
    wrap(good(1) + [6, 7, 8, 9, 10].map(bad).join('')), // repeated accepted card, five new rejected ones
    wrap(good(2)),
  ];
  const seenPages = [];
  const fetchText = async (url) => {
    const u = new URL(url);
    const offset = Number(u.searchParams.get('jobOffset') ?? u.searchParams.get('offset') ?? 0);
    const page = offset / 6;
    seenPages.push([...u.searchParams.keys()].filter((k) => /offset/i.test(k)).join() + ':' + page);
    return pages[page] ?? wrap('');
  };
  const jobs = await avature.fetch(
    { name: 'Acme', careers_url: 'https://acme.avature.net/careers/SearchJobs' },
    { sleep: async () => {}, fetchText },
  );
  assert.deepEqual(jobs.map((j) => j.url).sort(), [
    'https://acme.avature.net/careers/JobDetail/Good/1',
    'https://acme.avature.net/careers/JobDetail/Good/2',
  ]);
});
