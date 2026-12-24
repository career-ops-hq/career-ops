import test from 'node:test';
import assert from 'node:assert/strict';

import gem, { parseRestResponse as parseGemRest } from '../../providers/gem.mjs';
import csod, { resolveConfig as csodResolveConfig, parseRequisitions } from '../../providers/csod.mjs';
import phenom, { resolveConfig as phenomResolveConfig, parseRefineSearch } from '../../providers/phenom.mjs';
import successfactors, { parseCsbJobs, parseTiles, resolveConfig as sfResolveConfig } from '../../providers/successfactors.mjs';
import { boardTruncation } from '../../lib/board-truncation.mjs';

test('gem: resolveBoardId enforces https and rejects credentials/ports/null entry', () => {
  assert.equal(gem.detect(null), null);
  assert.equal(gem.detect({ careers_url: 'http://jobs.gem.com/acme' }), null);
  assert.equal(gem.detect({ careers_url: 'https://user:pass@jobs.gem.com/acme' }), null);
  assert.equal(gem.detect({ careers_url: 'https://jobs.gem.com:8443/acme' }), null);
  assert.equal(gem.detect({ api: 'https://user:pw@api.gem.com/job_board/v0/acme/job_posts/' }), null);
  assert.equal(gem.detect({ api: 'https://api.gem.com:8443/job_board/v0/acme/job_posts/' }), null);
  assert.deepEqual(gem.detect({ careers_url: '  https://jobs.gem.com/acme  ' }), {
    url: 'https://jobs.gem.com/api/public/graphql/batch?board=acme',
  });
});

test('gem: GraphQL fetch skips null/whitespace rows and safe-encodes extId; REST rejects credentials/ports', async () => {
  const rest = parseGemRest([
    { title: 'Creds', absolute_url: 'https://u:p@jobs.gem.com/acme/1' },
    { title: 'Port', absolute_url: 'https://jobs.gem.com:8443/acme/2' },
    { title: 'Valid', absolute_url: 'https://jobs.gem.com/acme/3' },
  ], 'Acme');
  assert.equal(rest.length, 1);
  assert.equal(rest[0].url, 'https://jobs.gem.com/acme/3');

  let call = 0;
  const jobs = await gem.fetch(
    { name: 'Acme', careers_url: 'https://jobs.gem.com/acme' },
    {
      fetchJson: async () => {
        call++;
        if (call === 1) {
          return [{
            data: {
              oatsExternalJobPostings: {
                jobPostings: [
                  null,
                  { extId: '   ', title: 'Blank extId' },
                  { extId: 'bad\uD800id', title: 'Surrogate extId' },
                  { extId: 'ok-1', title: '   ' },
                  { extId: 'a/b', title: '  Platform Engineer  ', locations: [] },
                ],
              },
            },
          }];
        }
        return [{
          data: {
            oatsExternalJobPosting: {
              extId: 'a/b',
              firstPublishedTsSec: 1700000000,
              descriptionHtml: '<p>Build things</p>',
            },
          },
        }];
      },
    },
  );
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].title, 'Platform Engineer');
  assert.equal(jobs[0].url, 'https://jobs.gem.com/acme/a%2Fb');
  assert.equal(jobs[0].postedAt, 1700000000 * 1000);
});

test('csod: rejects credentials/ports, skips blank api override, encodes requisitionId, and marks truncation', async () => {
  assert.equal(csod.detect(null), null);
  assert.equal(csodResolveConfig(null), null);
  assert.equal(csodResolveConfig({ api: 'https://user:pass@acme.csod.com/ux/ats/careersite/4/home' }), null);
  assert.equal(csodResolveConfig({ api: 'https://acme.csod.com:8443/ux/ats/careersite/4/home' }), null);

  const fallbackCfg = csodResolveConfig({
    api: '   ',
    careers_url: '  https://acme.csod.com/ux/ats/careersite/4/home?c=acme  ',
  });
  assert.equal(fallbackCfg?.origin, 'https://acme.csod.com');

  const reqs = parseRequisitions({
    data: {
      requisitions: [
        { requisitionId: '   ', displayJobTitle: 'Whitespace Id' },
        { requisitionId: 'bad\uD800', displayJobTitle: 'Surrogate Id' },
        { requisitionId: 'REQ 1/2', displayJobTitle: 'Staff Engineer' },
      ],
    },
  }, { origin: 'https://acme.csod.com', siteId: 4, corpName: 'acme' });
  assert.equal(reqs.length, 1);
  assert.equal(reqs[0].url, 'https://acme.csod.com/ux/ats/careersite/4/home/requisition/REQ%201%2F2?c=acme');

  // Probe respects ctx.maxPages=1 without marking truncated, and NaN totalCount does not break loop.
  let probeCalls = 0;
  const probeJobs = await csod.fetch(
    { name: 'Acme', api: 'https://acme.csod.com/ux/ats/careersite/4/home?c=acme' },
    {
      maxPages: 1,
      sleep: async () => {},
      fetchText: async () => '{"token":"tok"}',
      fetchJson: async () => {
        probeCalls++;
        return {
          data: {
            totalCount: Number.NaN,
            requisitions: Array.from({ length: 25 }, (_, i) => ({
              requisitionId: i + 1,
              displayJobTitle: `Role ${i + 1}`,
            })),
          },
        };
      },
    },
  );
  assert.equal(probeCalls, 1);
  assert.equal(probeJobs.length, 25);
  assert.equal(boardTruncation(probeJobs), null);

  // An entry max_pages is an explicit sample: honoured, and marked as a partial read (entry-limit).
  let cappedCalls = 0;
  const cappedJobs = await csod.fetch(
    { name: 'Acme', api: 'https://acme.csod.com/ux/ats/careersite/4/home?c=acme', max_pages: 1 },
    {
      sleep: async () => {},
      fetchText: async () => '{"token":"tok"}',
      fetchJson: async () => {
        cappedCalls++;
        return {
          data: {
            totalCount: 100,
            requisitions: Array.from({ length: 25 }, (_, i) => ({
              requisitionId: i + 1,
              displayJobTitle: `Role ${i + 1}`,
            })),
          },
        };
      },
    },
  );
  assert.equal(cappedCalls, 1);
  assert.deepEqual(boardTruncation(cappedJobs), {
    reason: 'entry-limit',
    fetched: 25,
    total: 100,
    source: 'truncated',
  });
});

test('phenom: guards blank/credentials config, urlPrefix="/", whitespace jobId, NaN totalHits, and cap/truncation metadata', async () => {
  assert.equal(phenomResolveConfig(null), null);
  assert.equal(phenomResolveConfig({ api: 'https://user:pw@careers.example.com' }), null);
  assert.equal(phenomResolveConfig({ api: 'https://careers.example.com:8443' }), null);

  const cfg = phenomResolveConfig({
    api: '   ',
    careers_url: 'https://careers.example.com/jobs',
    phenom: { urlPrefix: '/', lang: '   ', country: '' },
  });
  assert.equal(cfg?.urlPrefix, 'global/en');
  assert.equal(cfg?.lang, 'en_global');
  assert.equal(cfg?.country, 'global');

  const parsed = parseRefineSearch({
    refineSearch: {
      totalHits: Number.NaN,
      data: {
        jobs: [
          { jobId: '   ', title: 'Blank Id' },
          { jobId: 'J-1', title: 'Engineer' },
        ],
      },
    },
  }, { origin: 'https://careers.example.com', urlPrefix: 'global/en' });
  assert.equal(parsed.total, null);
  assert.equal(parsed.rows.length, 1);

  const origErr = console.error;
  console.error = () => {};
  try {
    const capped = await phenom.fetch(
      { name: 'PhenomCo', careers_url: 'https://careers.example.com', max_pages: 1 },
      {
        // no ctx.maxPages: a probe never reports an entry limit (#7180)
        sleep: async () => {},
        fetchJson: async () => ({
          refineSearch: {
            totalHits: 250,
            data: {
              jobs: Array.from({ length: 100 }, (_, i) => ({
                jobId: `id-${i}`,
                title: `Role ${i}`,
              })),
            },
          },
        }),
      },
    );
    assert.equal(capped.phenomTruncated, undefined);
    assert.deepEqual(boardTruncation(capped), {
      reason: 'entry-limit',
      fetched: 100,
      total: 250,
      source: 'truncated',
    });
  } finally {
    console.error = origErr;
  }
});

test('successfactors: tightens detect() host checks, parseTiles/parseCsbJobs sanitization, and canonical cap truncation', async () => {
  assert.equal(successfactors.detect(null), null);
  assert.equal(successfactors.detect({ careers_url: 'http://acme.successfactors.eu/careers' }), null);
  assert.equal(successfactors.detect({ careers_url: 'https://evil.example/successfactors.com/jobs' }), null);
  assert.equal(successfactors.detect({ careers_url: 'https://successfactors.eu.evil.example/jobs' }), null);
  assert.equal(successfactors.detect({ careers_url: 'https://user:pw@acme.successfactors.eu/careers' }), null);
  assert.equal(successfactors.detect({ careers_url: 'https://acme.successfactors.eu:8443/careers' }), null);
  assert.deepEqual(successfactors.detect({
    api: '   ',
    careers_url: '  https://acme.jobs2web.com/search/  ',
  }), { url: 'https://acme.jobs2web.com/search/' });
  assert.equal(sfResolveConfig({ api: '   ', careers_url: 'https://jobs.zf.com' })?.base, 'https://jobs.zf.com');

  const tiles = parseTiles(`
    <li class="job-tile job-id-1" data-url="javascript:alert(1)"><a class="jobTitle-link" href="#">Bad Scheme</a></li>
    <li class="job-tile job-id-2" data-url="//evil.example/job/2"><a class="jobTitle-link" href="#">Protocol Relative</a></li>
    <li class="job-tile job-id-3" data-url="   "><a class="jobTitle-link" href="#">Blank URL</a></li>
    <li class="job-tile job-id-4" data-url="/job/Berlin-Engineer/4/"><a class="jobTitle-link" href="#">Engineer</a></li>
  `, 'https://jobs.example.com');
  assert.equal(tiles.length, 1);
  assert.equal(tiles[0].url, 'https://jobs.example.com/job/Berlin-Engineer/4/');

  const csbJobs = parseCsbJobs({
    jobSearchResult: [
      { response: { id: '1', unifiedStandardTitle: 'Role', unifiedUrlTitle: '   ' } },
      { response: { id: '2', unifiedStandardTitle: 'Role 2', unifiedUrlTitle: 'Ops / Eng' } },
    ],
  }, { origin: 'https://jobs.example.com' }, 'en_US');
  assert.equal(csbJobs[0].url, 'https://jobs.example.com/job/job/1-en_US');
  assert.equal(csbJobs[1].url, 'https://jobs.example.com/job/Ops-Eng/2-en_US');

  const origErr = console.error;
  console.error = () => {};
  try {
    const rmkCapped = await successfactors.fetch(
      { name: 'RmkCo', careers_url: 'https://jobs.rmkco.example', max_jobs: 2 },
      {
        fetchText: async () => Array.from({ length: 5 }, (_, i) => (
          `<li class="job-tile job-id-${i}"><a data-url="/job/x/${i}/" class="jobTitle-link" href="#">Role ${i}</a></li>`
        )).join(''),
      },
    );
    assert.equal(rmkCapped.length, 2);
    assert.deepEqual(boardTruncation(rmkCapped), {
      reason: 'entry-limit',
      fetched: 2,
      source: 'truncated',
    });

    const csbCapped = await successfactors.fetch(
      { name: 'CsbCo', careers_url: 'https://jobs.csbco.example', sfVariant: 'csb', max_pages: 1 },
      {
        fetchText: async () => '<a href="/search/?locale=en_US">en</a>',
        fetchJson: async () => ({
          totalJobs: 50,
          jobSearchResult: Array.from({ length: 10 }, (_, i) => ({
            response: { id: String(i), unifiedStandardTitle: `Role ${i}`, unifiedUrlTitle: `Role-${i}` },
          })),
        }),
      },
    );
    assert.deepEqual(boardTruncation(csbCapped), {
      reason: 'entry-limit',
      fetched: 10,
      total: 50,
      source: 'truncated',
    });
  } finally {
    console.error = origErr;
  }
});

test('phenom: a full page whose rows are all dropped does not end pagination while the total says more remain', async () => {
  const origErr = console.error;
  console.error = () => {};
  try {
    const calls = [];
    const jobs = await phenom.fetch(
      { name: 'PhenomCo', careers_url: 'https://careers.example.com', max_pages: 5 },
      {
        maxPages: 5,
        sleep: async () => {},
        fetchJson: async (_url, init) => {
          const from = JSON.parse(init.body).from;
          calls.push(from);
          const list = from === 0
            ? Array.from({ length: 100 }, (_, i) => ({ jobId: '   ', title: `Blank ${i}` }))
            : [{ jobId: 'J-101', title: 'Valid Engineer' }];
          return { refineSearch: { totalHits: 101, data: { jobs: list } } };
        },
      },
    );
    assert.deepEqual(calls, [0, 100]);
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].title, 'Valid Engineer');
    assert.equal(parseRefineSearch({ refineSearch: { data: { jobs: [{ jobId: ' ', title: 'x' }] } } }, { origin: 'https://c.example', urlPrefix: 'p' }).rawCount, 1);
  } finally {
    console.error = origErr;
  }
});

test('successfactors: dot-segment slugs fall back to "job"', () => {
  const urls = ['..', ' .. ', '.', '%2e%2e', '%2E.', 'a.b'].map((unifiedUrlTitle, i) => parseCsbJobs({
    jobSearchResult: [{ response: { id: String(i), unifiedStandardTitle: 'Role', unifiedUrlTitle } }],
  }, { origin: 'https://jobs.example.com' }, 'en_US')[0].url);
  assert.deepEqual(urls, [
    'https://jobs.example.com/job/job/0-en_US',
    'https://jobs.example.com/job/job/1-en_US',
    'https://jobs.example.com/job/job/2-en_US',
    'https://jobs.example.com/job/job/3-en_US',
    'https://jobs.example.com/job/job/4-en_US',
    'https://jobs.example.com/job/a.b/5-en_US',
  ]);
});

test('successfactors RMK: a board that ends inside max_jobs is complete; a limit that cuts it is a reported entry-limit', async () => {
  const origErr = console.error;
  console.error = () => {};
  const tile = (i) => `<li class="job-tile job-id-${i}"><a data-url="/job/x/${i}/" class="jobTitle-link" href="#">Role ${i}</a></li>`;
  const run = async (sizes, maxJobs) => {
    let page = 0;
    return successfactors.fetch(
      { name: 'RmkCo', careers_url: 'https://jobs.rmkco.example', max_jobs: maxJobs },
      {
        fetchText: async () => {
          const start = sizes.slice(0, page).reduce((a, b) => a + b, 0);
          const n = sizes[page++] ?? 0;
          return Array.from({ length: n }, (_, i) => tile(start + i)).join('');
        },
      },
    );
  };
  try {
    const within = await run([5, 2], 8);
    assert.equal(within.length, 7);
    assert.equal(boardTruncation(within), null);
    const sliced = await run([5, 4], 7);
    assert.equal(sliced.length, 7);
    assert.equal(boardTruncation(sliced)?.reason, 'entry-limit');
    // The RMK fragment carries no total, so a board that exactly fills the
    // limit cannot be told from one with more: it is reported, never silent.
    const fullBoundary = await run([5, 5, 5], 10);
    assert.equal(fullBoundary.length, 10);
    assert.equal(boardTruncation(fullBoundary)?.reason, 'entry-limit');
  } finally {
    console.error = origErr;
  }
});

test('successfactors CSB: postings an unstable sort hid from the first sweep are read by the second, unmarked', async () => {
  const origErr = console.error;
  console.error = () => {};
  try {
    let call = 0;
    const rows = (ids) => ids.map((i) => ({ response: { id: String(i), unifiedStandardTitle: `Role ${i}`, unifiedUrlTitle: `Role-${i}` } }));
    const range = (a, b) => Array.from({ length: b - a }, (_, i) => a + i);
    const jobs = await successfactors.fetch(
      { name: 'CsbCo', careers_url: 'https://jobs.csbco.example', sfVariant: 'csb' },
      {
        fetchText: async () => '<a href="/search/?locale=en_US">en</a>',
        fetchJson: async (_u, o) => {
          const sweep = call++ < 3 ? 1 : 2;
          const pn = JSON.parse(o.body).pageNumber;
          // Sweep 1: page 1 repeats half of page 0 (the reshuffle), so ids 15-19 are never served.
          const pages = sweep === 1 ? [range(0, 10), [...range(0, 5), ...range(10, 15)], []] : [range(0, 10), range(10, 20), []];
          return { totalJobs: 20, jobSearchResult: rows(pages[pn] ?? []) };
        },
      },
    );
    assert.equal(jobs.length, 20);
    assert.equal(boardTruncation(jobs), null);
  } finally {
    console.error = origErr;
  }
});

test('phenom: a short source page ends pagination even without a total, a full page of dropped rows does not', async () => {
  const origErr = console.error;
  console.error = () => {};
  try {
    const run = async (pageSizes, withTotal) => {
      const calls = [];
      const jobs = await phenom.fetch(
        { name: 'PhenomCo', careers_url: 'https://careers.example.com', max_pages: 5 },
        {
          maxPages: 5,
          sleep: async () => {},
          fetchJson: async (_url, init) => {
            const from = JSON.parse(init.body).from;
            const page = from / 100;
            calls.push(from);
            const n = pageSizes[page] ?? 0;
            const jobs = Array.from({ length: n }, (_, i) => ({ jobId: `p${page}-${i}`, title: `Role ${page}-${i}` }));
            return { refineSearch: { ...(withTotal ? { totalHits: 500 } : {}), data: { jobs } } };
          },
        },
      );
      return { calls, count: jobs.length };
    };
    // No total: a short second page is the last one, no third request.
    assert.deepEqual(await run([100, 40], false), { calls: [0, 100], count: 140 });
    // An inflated total does not keep the walk going past a short page.
    assert.deepEqual(await run([100, 7], true), { calls: [0, 100], count: 107 });
    // Full pages keep going.
    assert.deepEqual(await run([100, 100, 3], false), { calls: [0, 100, 200], count: 203 });
  } finally {
    console.error = origErr;
  }
});
