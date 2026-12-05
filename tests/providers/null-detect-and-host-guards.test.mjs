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
