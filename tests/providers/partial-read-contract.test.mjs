// tests/providers/partial-read-contract.test.mjs: what a board read may and may
// not claim, checked across providers against providers/_paginate.mjs.
//
//   1. A later page that cannot be read is a partial read that keeps the pages
//      before it. It is never the board's end, and never costs the whole board.
//   2. Two different postings never share a progress key, and a row with no
//      identity never stands for another.
//   3. A source that loops over pages it already served ends the walk.
//   4. max_jobs is one sample per entry, and a sample never hides a failure.
//   5. The walk owns the requests it starts: a stalled page never costs the
//      pages already read, nothing is left running, and a cancelled board has
//      no result, not even a partial one.
//
// Offline. Run: node --test tests/providers/partial-read-contract.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { ROOT } from '../helpers.mjs';
import { boardTruncation } from '../../lib/board-truncation.mjs';
import { isWholeElement, paginate, rowFingerprint } from '../../providers/_paginate.mjs';
import { currentAbortSignal, readBoard, withAbortScope } from '../../providers/_connection-scope.mjs';
import { boardScope } from '../../scan-ats-full.mjs';
import { makeHttpCtx, sleep, withRetry } from '../../providers/_http.mjs';

const load = async (id) => (await import(`../../providers/${id}.mjs`)).default;
const range = (n, from = 0) => Array.from({ length: n }, (_, i) => from + i);
const quiet = async (fn) => {
  const saved = [console.error, console.warn];
  const lines = [];
  console.error = console.warn = (...a) => lines.push(a.join(' '));
  try { return { jobs: await fn(), lines }; } finally { [console.error, console.warn] = saved; }
};
const reasonOf = (jobs) => boardTruncation(jobs)?.reason;
const ctxOf = (over) => ({ transport: 'http', sleep: async () => {}, ...over });

// ── 1. an unreadable later page ──

test('a contentless later page is a failed page, a contentless first page an empty board', async (t) => {
  const sources = {
    kalibrr: {
      entry: { name: 'K', provider: 'kalibrr', pageSize: 2 },
      page: () => ({ count: 9, jobs: [1, 2].map((id) => ({ id, name: `Role ${id}`, slug: `r-${id}`, company: { code: 'acme' }, company_name: 'Acme' })) }),
      rows: 2,
    },
    schoolspring: {
      entry: { name: 'S', careers_url: 'https://acme.schoolspring.com' },
      page: () => ({ success: true, value: { jobsList: range(100, 1).map((jobId) => ({ jobId, title: `T${jobId}`, employer: 'Acme', location: 'X' })) } }),
    },
  };
  for (const [id, { entry, page }] of Object.entries(sources)) {
    await t.test(id, async () => {
      const provider = await load(id);
      let n = 0;
      const { jobs } = await quiet(() => provider.fetch(entry, ctxOf({ fetchJson: async () => (n++ === 0 ? page() : {}) })));
      assert.ok(n > 1, 'the first page must lead to a second');
      assert.ok(jobs.length > 0);
      assert.equal(reasonOf(jobs), 'malformed-page');
      const { jobs: none } = await quiet(() => provider.fetch(entry, ctxOf({ fetchJson: async () => ({}) })));
      assert.deepEqual([none.length, reasonOf(none)], [0, undefined]);
    });
  }
});

test('techinasia: a contentless later page is a failed page', async () => {
  const html = '<script src="//static.techinasia.com/assets/v5/app.a8ccb8ea.js" defer></script>';
  const js = 'var d={algolia:{apiKey:"b528008a75dc1c4402bfe0d8db8b3f8e",appId:"219WX3MPV4",jobPostingIndex:"job_postings"}};';
  let n = 0;
  const { jobs } = await quiet(async () => (await load('techinasia')).fetch({ name: 'T', provider: 'techinasia' }, ctxOf({
    fetchText: async (u) => (u.includes('/jobs/search') ? html : js),
    fetchJson: async () => (n++ === 0
      ? { results: [{ hits: range(1000).map((i) => ({ objectID: `o${i}`, id: `o${i}`, title: `Role ${i}`, company: { name: 'Acme' } })), nbHits: 1500, page: 0, nbPages: 2 }] }
      : {}),
  })));
  assert.equal(n, 2);
  assert.equal(reasonOf(jobs), 'malformed-page');
});

test('candidateportal: a later page without data[] is named malformed-page', async () => {
  const landing = { data: [{ id: 7, guid: 'x', name: 'Acme' }] };
  const { PAGE_SIZE } = await import('../../providers/candidateportal.mjs');
  const vacancy = (i) => ({ guid: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, id: i, jobTitle: `Role ${i}`, company: { id: 7, name: 'Acme', companyDomain: 'acme', language: 'en' } });
  const { jobs } = await quiet(async () => (await load('candidateportal')).fetch({ name: 'Acme', careers_url: 'https://acme.uhigher.com/en/jobs' }, ctxOf({
    fetchJson: async (u) => {
      if (u.includes('company_landing_page')) return landing;
      return new URL(u).searchParams.get('page') === '1' ? { data: range(PAGE_SIZE).map(vacancy), total: 999 } : { oops: 1 };
    },
  })));
  assert.equal(jobs.length, PAGE_SIZE);
  assert.equal(reasonOf(jobs), 'malformed-page');
});

test('icims: posting links with no job cards are a changed page, on any page', async () => {
  const icims = await load('icims');
  const entry = { name: 'Acme', careers_url: 'https://careers-acmefreight.icims.com' };
  const fixture = readFileSync(join(ROOT, 'tests/fixtures/icims-search-page.html'), 'utf-8');
  const drift = '<div class="NewCard"><a href="https://careers-acmefreight.icims.com/jobs/77/analyst/job">Analyst</a></div>';
  const { jobs } = await quiet(() => icims.fetch(entry, ctxOf({ fetchText: async (u) => (/[?&]pr=0\b/.test(u) ? fixture : drift) })));
  assert.equal(jobs.length, 2);
  assert.equal(reasonOf(jobs), 'malformed-page');
  await quiet(() => assert.rejects(() => icims.fetch(entry, ctxOf({ fetchText: async () => drift })), /markup changed/));
});

test('avature: posting links with no cards on a later page are a changed page, not the end', async () => {
  const card = (i) => `<article class="article article--result"><h3 class="article__header__text__title"><a class="link" href="https://acme.avature.net/careers/JobDetail/Role-${i}/${i}">Role ${i}</a></h3></article>`;
  const drift = '<div class="list-controls"></div><div class="new-results"><a href="https://acme.avature.net/careers/JobDetail/Role-99/99">Role 99</a></div>';
  let n = 0;
  const { jobs } = await quiet(async () => (await load('avature')).fetch({ name: 'Acme', careers_url: 'https://acme.avature.net/careers/SearchJobs', offset_param: 'jobOffset' }, ctxOf({
    fetchText: async () => (n++ === 0 ? `<div class="results">${range(12, 1).map(card).join('')}</div>` : drift),
  })));
  assert.ok(jobs.length >= 10);
  assert.equal(reasonOf(jobs), 'malformed-page');
});

test('successfactors CSB: answers without a record list are an outage, not an empty board', async () => {
  const sf = await load('successfactors');
  await quiet(() => assert.rejects(() => sf.fetch({ name: 'Acme', careers_url: 'https://careers.acme.example.com', sfVariant: 'csb' }, ctxOf({
    fetchText: async () => '<html></html>',
    fetchJson: async () => ({ error: 'maintenance' }),
  }))));
});

// ── 2. progress keys ──

test('remotli: a posting whose slug equals another posting\'s id is not a duplicate', async () => {
  const jobs = [{ jobs: { id: '42', title: 'First', slug: 'first', status: 'active', company: 'A' }, companies: {} },
    { jobs: { title: 'Second', slug: '42', status: 'active', company: 'B' }, companies: {} }];
  const { jobs: out } = await quiet(async () => (await load('remotli')).fetch({ name: 'R', careers_url: 'https://remotli.ch/' }, ctxOf({ fetchJson: async () => ({ jobs, pagination: { total: 2 } }) })));
  assert.deepEqual(out.map((j) => j.title), ['First', 'Second']);
});

test('rippling: a page of rows with no identity does not make the next one a repeat', async () => {
  const bare = (page) => range(1000).map((i) => ({ department: { name: `d${page}-${i}` } }));
  const { jobs } = await quiet(async () => (await load('rippling')).fetch({ name: 'Acme', careers_url: 'https://ats.rippling.com/acme/jobs' }, ctxOf({
    fetchJson: async (u) => {
      const page = Number(new URL(u).searchParams.get('page'));
      return { items: page < 2 ? bare(page) : [{ id: 'x', name: 'Analyst', url: 'https://ats.rippling.com/acme/jobs/x', locations: [] }], page, pageSize: 1000 };
    },
  })));
  assert.deepEqual(jobs.map((j) => j.title), ['Analyst']);
});

test('radancy: a link every card carries is not the card\'s id', async () => {
  const { resultCards } = await import('../../providers/radancy.mjs');
  const card = (i) => `<li class="search-results-list__item"><a href="/saved-jobs">Save</a><a class="search-results-list__job-link" href="/job/berlin/role/1/${i}">Role ${i}</a></li>`;
  assert.deepEqual(resultCards(card(1) + card(2)).map((c) => c.id), ['/job/berlin/role/1/1', '/job/berlin/role/1/2']);
  const noLink = '<li class="search-results-list__item"><a href="/saved-jobs">Save</a></li>';
  assert.deepEqual(resultCards(noLink + card(3)).map((c) => c.id), [null, '/job/berlin/role/1/3']);
  assert.deepEqual(resultCards('<li class="search-results-list__item" data-job-id="9"><b>x</b></li>').map((c) => c.id), ['9']);
});

test('applicantstack: an encoded detail link is the same posting as its decoded form', async () => {
  const row = (href) => `<tr><td><a href="${href}">Cook</a></td><td>Berlin</td></tr>`;
  const page = (rows) => `<html><head><link href="https://acme.applicantstack.com/links/x.css"></head><body><table id="data-table" class="displaytable"><thead><tr><th>Title</th><th>Location</th></tr></thead><tbody>${rows.join('')}</tbody></table></body></html>`;
  let n = 0;
  const pages = [page([row('/x/detail/a2abc')]), page([row('/x/detail/a2&#97;bc')])];
  const { jobs } = await quiet(async () => (await load('applicantstack')).fetch({ name: 'Acme', careers_url: 'https://acme.applicantstack.com/x/openings' }, ctxOf({ fetchText: async () => pages[Math.min(n++, 1)] })));
  assert.equal(jobs.length, 1);
  assert.equal(n, 2);
});

test('consider: a titleless copy does not shadow the complete posting', async () => {
  const url = 'https://jobs.lever.co/acme/1';
  const { jobs } = await quiet(async () => (await load('consider')).fetch({ name: 'VC', consider_board: 'vc', careers_url: 'https://jobs.acmevc.example/jobs' }, ctxOf({
    _acquireHandshake: async () => ({ cookie: '', csrfToken: '' }),
    fetchJson: async () => ({ jobs: [{ url, companyName: 'Acme' }, { url, title: 'Analyst', companyName: 'Acme' }], total: 2 }),
  })));
  assert.deepEqual(jobs.map((j) => j.title), ['Analyst']);
});

// ── 3. loops ──

test('polymer: a re-served page is partial while the source still counts more postings', async () => {
  const rows = [{ id: 1, title: 'A', job_post_url: 'https://jobs.polymer.co/acme/1' }];
  const { jobs } = await quiet(async () => (await load('polymer')).fetch({ name: 'Acme', careers_url: 'https://jobs.polymer.co/acme' }, ctxOf({
    fetchJson: async (u) => ({ items: rows, meta: { page: Number(new URL(u).searchParams.get('page')), is_last: false, is_first: false, count: 50, pages: 50, total: 50 } }),
  })));
  assert.equal(jobs.length, 1);
  assert.equal(reasonOf(jobs), 'repeated-page');
});

test('odoo: a server looping over pages its pager still links past ends as partial', async () => {
  const page = (i, next) => `<html><body><div class="o_website_hr_recruitment_jobs_list"><div class="oe_website_jobs"><div class="card"><a href="/jobs/r-${i}" class="text-reset"><div class="card-body"><h3>Role ${i}</h3></div></a></div></div><ul class="pagination"><li><a class="page-link" href="/jobs/page/${next}">${next}</a></li></ul></div></body></html>`;
  let n = 0;
  const { jobs } = await quiet(async () => (await load('odoo')).fetch({ name: 'Acme', careers_url: 'https://acme.odoo.com/jobs' }, ctxOf({
    fetchText: async () => { if (++n > 20) throw new Error('still walking'); return page(n % 2, n + 1); },
  })));
  assert.equal(jobs.length, 2);
  assert.equal(reasonOf(jobs), 'repeated-page');
  assert.ok(n < 20);
});

test('bizneo: a board alternating two pages ends', async () => {
  const card = (i) => `<a class="job-card" href="https://empleo.acme.example.com/jobs/r-${i}"><div class="content"><div class="info"><div class="title">Role ${i}</div><div class="details"></div></div></div></a>`;
  const page = (i) => `<html><body class="career-site headhunter_jobs index"><div id="job-board" class="job-board"><div class="job-collection list">${card(i)}</div></div></body></html>`;
  let n = 0;
  const { jobs } = await quiet(async () => (await load('bizneo')).fetch({ name: 'Acme', careers_url: 'https://empleo.acme.example.com/jobs', provider: 'bizneo' }, ctxOf({
    fetchText: async () => { if (++n > 20) throw new Error('still walking'); return page(n % 2); },
  })));
  assert.equal(jobs.length, 2);
  assert.equal(n, 3);
});

test('himalayas: an empty page with a cursor counts toward max_pages', async () => {
  let n = 0;
  const { jobs } = await quiet(async () => (await load('himalayas')).fetch({ name: 'H', provider: 'himalayas', max_pages: 3 }, ctxOf({
    fetchJson: async () => {
      if (++n > 20) throw new Error('still walking');
      return { jobs: n === 1 ? [{ guid: 'g1', title: 'A', companyName: 'Acme', applicationLink: 'https://himalayas.app/a' }] : [], nextCursor: `c${n}` };
    },
  })));
  assert.equal(n, 3);
  assert.equal(jobs.length, 1);
  assert.equal(reasonOf(jobs), 'entry-limit');
});

// ── 4. samples and failures ──

const wdEntry = (over = {}) => ({ name: 'Acme', careers_url: 'https://acme.wd1.myworkdayjobs.com/acme', ...over });
const wdRows = (tag, offset, n = 20) => range(n, offset).map((i) => ({ title: `${tag} ${i}`, externalPath: `/job/x/${tag}-${i}`, postedOn: 'Posted Today' }));

test('workday: max_jobs is one sample across keywords, and overlap does not use it up', async () => {
  const workday = await load('workday');
  const asked = [];
  const ctx = ctxOf({
    fetchJson: async (_u, o) => {
      const { searchText, offset } = JSON.parse(o.body);
      asked.push(searchText);
      return { total: 100, facets: [], jobPostings: offset < 100 ? wdRows(searchText, offset) : [] };
    },
  });
  const { jobs } = await quiet(() => workday.fetch(wdEntry({ keywords: ['a', 'b', 'c'], max_jobs: 30 }), ctx));
  assert.equal(jobs.length, 30);
  assert.equal(reasonOf(jobs), 'entry-limit');
  assert.ok(!asked.includes('b') && !asked.includes('c'), 'a filled sample starts no further keyword');
  const shared = ctxOf({
    fetchJson: async (_u, o) => {
      const { searchText, offset } = JSON.parse(o.body);
      return { total: 20, facets: [], jobPostings: offset ? [] : [...wdRows('same', 0, 10), ...wdRows(searchText, 0, 10)] };
    },
  });
  const { jobs: overlap } = await quiet(() => workday.fetch(wdEntry({ keywords: ['a', 'b'], max_jobs: 30 }), shared));
  assert.equal(overlap.length, 30);
});

const clamped = (slice) => async (_u, o) => {
  const { appliedFacets, offset } = JSON.parse(o.body);
  const key = Object.values(appliedFacets ?? {}).flat().join();
  if (key) return slice(key, offset);
  return {
    total: 2000,
    facets: [{ facetParameter: 'jobFamily', values: [{ id: 'a', count: 1500 }, { id: 'b', count: 1200 }] }],
    jobPostings: offset < 2000 ? wdRows('root', offset) : wdRows('root', offset - 2000),
  };
};

test('workday: max_jobs is one sample across facet slices', async () => {
  const workday = await load('workday');
  const { jobs } = await quiet(() => workday.fetch(wdEntry({ max_jobs: 2050 }), ctxOf({
    fetchJson: clamped((key, offset) => ({ total: 200, facets: [], jobPostings: offset < 200 ? wdRows(key, offset) : [] })),
  })));
  assert.equal(jobs.length, 2050);
  assert.equal(reasonOf(jobs), 'entry-limit');
});

test('workday: a failed facet slice is reported as the failed read it is', async () => {
  const workday = await load('workday');
  const { jobs } = await quiet(() => workday.fetch(wdEntry(), ctxOf({
    fetchJson: clamped((key, offset) => {
      if (key === 'b') throw Object.assign(new Error('HTTP 500'), { status: 500 });
      return { total: 20, facets: [], jobPostings: offset ? [] : wdRows(key, 0) };
    }),
  })));
  assert.ok(jobs.length >= 2020);
  assert.equal(jobs.truncated?.reason, 'fetch-error');
  assert.equal(jobs.workdayTruncated, 'transient');
});

test('lever: each paged posting is mapped as it arrives, not held raw to the end', async () => {
  const lever = await load('lever');
  let mapped = 0;
  const atRequest = [];
  const posting = (i) => ({ id: `p${i}`, text: 'T', hostedUrl: `https://jobs.lever.co/x/p${i}`, get categories() { mapped++; return {}; } });
  const { jobs } = await quiet(() => lever.fetch({ name: 'X', careers_url: 'https://jobs.lever.co/x' }, ctxOf({
    fetchJson: async (u) => {
      const q = new URL(u).searchParams;
      if (!q.has('limit')) throw Object.assign(new Error('exceeded maxBytes'), { code: 'response_too_large' });
      atRequest.push(mapped);
      const skip = Number(q.get('skip'));
      return range(Math.max(0, Math.min(100, 150 - skip)), skip).map(posting);
    },
  })));
  assert.equal(jobs.length, 150);
  assert.ok(atRequest[1] > 0, 'page 1 is mapped before page 2 is requested');
});

test('workday: the printed line names the failed slice, never the sample, and is never missing', async () => {
  const workday = await load('workday');
  const ctx = () => ctxOf({
    fetchJson: clamped((key, offset) => {
      if (key === 'b') throw Object.assign(new Error('HTTP 500'), { status: 500 });
      return { total: 20, facets: [], jobPostings: offset ? [] : wdRows(key, 0) };
    }),
  });
  for (const limits of [{}, { max_pages: 5 }]) {
    const { jobs, lines } = await quiet(() => workday.fetch(wdEntry(limits), ctx()));
    const partly = lines.filter((l) => /partly read/.test(l));
    assert.equal(reasonOf(jobs), 'fetch-error');
    assert.equal(partly.length, 1, lines.join('\n'));
    assert.match(partly[0], /partly read \(fetch-error/);
  }
});

test('workday: the printed line names the time budget, not the sample before it', async () => {
  const now = Date.now;
  let ahead = 0;
  Date.now = () => now() + ahead;
  try {
    const { jobs, lines } = await quiet(async () => (await load('workday')).fetch({
      name: 'A', careers_url: 'https://acme.wd1.myworkdayjobs.com/acme', keywords: ['a', 'b', 'c'], max_pages: 1,
    }, ctxOf({
      fetchText: async () => '',
      fetchJson: async (_u, o) => {
        const { searchText: k, offset } = JSON.parse(o.body);
        if (k === 'b') ahead = 250_000;
        return { total: 100, facets: [], jobPostings: range(20, offset).map((i) => ({ title: `${k}${i}`, externalPath: `/job/x/${k}-${i}`, postedOn: 'Posted Today' })) };
      },
    })));
    assert.equal(reasonOf(jobs), 'time-budget');
    assert.deepEqual(lines.filter((l) => /partly read/.test(l)).map((l) => /partly read \(([^,)]*)/.exec(l)?.[1]), ['time-budget']);
  } finally {
    Date.now = now;
  }
});

test('no provider changes the mark after reportWalks has printed its line', () => {
  const dir = join(ROOT, 'providers');
  // A mark returned at once is on a path of its own, where reportWalks did not run.
  const late = readdirSync(dir).filter((f) => f.endsWith('.mjs') && !f.startsWith('_')).filter((f) => {
    const src = readFileSync(join(dir, f), 'utf8');
    const first = src.indexOf('reportWalks(');
    return first !== -1 && src.slice(first).split('\n').some((l) => /\bmarkTruncated\(/.test(l) && !/\breturn markTruncated\(/.test(l));
  });
  assert.deepEqual(late, [], 'pass the cause to reportWalks instead');
});

test('workday: a sample filled part-way through the last slice is reported as a sample', async () => {
  const workday = await load('workday');
  const ctx = ctxOf({ fetchJson: clamped((key, offset) => ({ total: 100, facets: [], jobPostings: offset < 100 ? wdRows(key, offset) : [] })) });
  const { jobs, lines } = await quiet(() => workday.fetch(wdEntry({ max_jobs: 2150 }), ctx));
  assert.equal(jobs.length, 2150);
  assert.equal(reasonOf(jobs), 'entry-limit');
  assert.equal(jobs.boardRead, undefined);
  assert.equal(lines.filter((l) => /partly read \(entry-limit/.test(l)).length, 1, lines.join('\n'));
});

// ── 2b. keys and repeats ──

const byId = (r) => r?.id;
const page = (rows, next, over = {}) => ({ rows, items: rows, next, ...over });

test('a source id equal to another row\'s fingerprint is not that row', async () => {
  const bare = { title: 'no id' };
  const pages = [page([bare], 1), page([{ id: rowFingerprint(bare) }], 2), page([{ id: 'late' }], null)];
  const walk = await paginate({}, {}, { start: 0, idOf: byId, rowId: byId, fetchPage: async (o) => pages[o] });
  assert.equal(walk.items.length, 3);
  assert.equal(walk.truncated, null);
});

test('adp-myjobs: a reqId spelled like the repeat marker is still a posting', async () => {
  const row = (id) => ({ reqId: id, publishedJobTitle: `T ${id}` });
  const full = range(200).map((i) => row(`r${i}`));
  // The second page repeats the first ($skip=200), the third holds one posting
  // whose id reads like that repeat's marker, and the last posting comes after it.
  const pages = { 0: full, 200: full, 400: [row('repeat-at:200')], 401: [row('late')] };
  const { jobs } = await quiet(async () => (await load('adp-myjobs')).fetch({ name: 'A', careers_url: 'https://myjobs.adp.com/acme/cx' }, ctxOf({
    fetchJson: async (url) => {
      const skip = new URL(url).searchParams.get('$skip');
      return skip === null ? { orgoid: '0F18AC8F6B800272' } : { count: 402, jobRequisitions: pages[skip] ?? [] };
    },
  })));
  assert.ok(jobs.some((j) => j.title === 'T late'), `${jobs.length} jobs`);
});

// A row with no id: each provider's walk must not take its text for one. Full
// first page, the same page again, then a posting the walk never reached.
const li = (i) => `<item><title>T${i}</title><link>https://x.teamtailor.com/jobs/${i}</link></item>`;
const idless = {
  teamtailor: [{ name: 'T', careers_url: 'https://x.teamtailor.com/jobs' }, () => ({ fetchText: async () => `<rss><channel>${range(99).map(li).join('')}<item><title>x</title></item></channel></rss>` })],
  rippling: [{ name: 'R', careers_url: 'https://ats.rippling.com/acme/jobs' }, () => ({ fetchText: async () => '', fetchJson: async (url) => ({ items: [...range(Number(new URL(url).searchParams.get('pageSize') || 50) - 1).map((i) => ({ id: `i${i}`, name: `T${i}`, url: `https://ats.rippling.com/acme/jobs/${i}`, locations: [] })), { name: 'x' }] }) })],
};
for (const [id, [entry, over]] of Object.entries(idless)) {
  test(`${id}: a row without an id leaves a repeated page unproven`, async () => {
    const { jobs } = await quiet(async () => (await load(id)).fetch(entry, ctxOf(over())));
    assert.ok(jobs.length > 0);
    assert.equal(reasonOf(jobs), 'repeated-page');
  });
}

test('no provider mixes ids and fingerprints in keys of its own', () => {
  const dir = join(ROOT, 'providers');
  const own = readdirSync(dir).filter((f) => f.endsWith('.mjs') && f !== '_paginate.mjs' && /\browFingerprint\(/.test(readFileSync(join(dir, f), 'utf8')));
  assert.deepEqual(own, [], 'use rowKey(id, row) from _paginate.mjs');
});

test('repeated rows without ids do not prove the end, whatever the total says', async () => {
  const bad = range(5).map(() => ({ title: 'x' }));
  for (const total of [null, 1]) {
    const walk = await paginate({}, {}, { start: 0, idOf: byId, rowId: byId, fetchPage: async (o) => ({ rows: bad, items: [], next: o + 1, total }) });
    assert.equal(walk.truncated?.reason, 'repeated-page');
  }
  const ids = [{ id: 'a' }, { id: 'b' }];
  const same = await paginate({}, {}, { start: 0, idOf: byId, rowId: byId, fetchPage: async (o) => page(ids, o + 1) });
  assert.equal(same.truncated, null, 'a repeat is proven when every row has an id');
});

test('one row with an id does not vouch for the rows without one', async () => {
  const pages = [page([{ id: 'pin' }, { title: 'x' }], 1), page([{ id: 'pin' }, { title: 'x' }], 2), page([{ id: 'new' }], null)];
  const walk = await paginate({}, {}, { start: 0, idOf: byId, rowId: byId, fetchPage: async (o) => pages[o] });
  assert.equal(walk.truncated?.reason, 'repeated-page');
});

test('apple: repeated pages of rows without ids are partial when Apple reports no total', async () => {
  const apple = await load('apple');
  const rows = range(20).map(() => ({ postingTitle: 'Role' }));
  const html = `<script>window.__staticRouterHydrationData = JSON.parse(${JSON.stringify(JSON.stringify({ loaderData: { search: { searchResults: rows } } }))});</script>`;
  const { jobs } = await quiet(() => apple.fetch({ name: 'Apple', careers_url: 'https://jobs.apple.com/en-us/search', apple: { queries: ['x'] } }, ctxOf({ fetchText: async () => html })));
  assert.equal(reasonOf(jobs), 'repeated-page');
});

// ── 1b. a feed cut off part-way ──

test('isWholeElement: only a closed element counts, and CDATA or comments are not structure', () => {
  for (const xml of ['<a><hits></hits></a>', '<a><hits/></a>', '<hits n="1">x</hits>']) assert.equal(isWholeElement(xml, 'hits'), true, xml);
  for (const xml of [null, '', 'Unavailable', '<a><hits><Hit>', '<a><hits', '<hitsX></hitsX>', '</hits><hits>', '<hits><![CDATA[</hits>]]>', '<hits><![CDATA[</hits>', '<hits><!-- </hits> -->']) assert.equal(isWholeElement(xml, 'hits'), false, String(xml));
});

test('isWholeElement: a row that never closes makes the page unreadable', () => {
  assert.equal(isWholeElement('<c><item>a</item><item/><item x="1">b</item></c>', 'c', 'item'), true);
  assert.equal(isWholeElement('<c><items><item><![CDATA[<item>]]></item></items></c>', 'c', 'item'), true);
  assert.equal(isWholeElement('<c><item>a<item>b</item></c>', 'c', 'item'), false);
});

test('every feed page check names its row element', () => {
  const dir = join(ROOT, 'providers');
  const calls = readdirSync(dir).filter((f) => f.endsWith('.mjs') && f !== '_paginate.mjs')
    .flatMap((f) => [...readFileSync(join(dir, f), 'utf8').matchAll(/isWholeElement\(([^)]*)\)/g)].map((m) => [f, m[1]]));
  assert.ok(calls.length >= 4);
  assert.deepEqual(calls.filter(([, args]) => args.split(',').length !== 3), []);
});

const cutOff = [
  ['dassault', { name: 'D' }, (n, end) => `<Answer><hits>${range(n).map((i) => `<Hit><metas>${[['content_title', `T${i}`], ['content_cta_1_url', `https://www.3ds.com/careers/jobs/t-${i}`], ['card_id', `c${i}`]].map(([k, v]) => `<Meta name="${k}"><MetaString name="value">${v}</MetaString></Meta>`).join('')}</metas></Hit>`).join('')}${end ? '</hits></Answer>' : '<Hit>'}`, 10],
  ['wp-job-manager', { name: 'W', careers_url: 'https://jobs.example.com/' }, (n, end) => `<rss><channel>${range(n).map((i) => `<item><title>T${i}</title><link>https://jobs.example.com/job/${i}/</link><guid>g${i}</guid></item>`).join('')}${end ? '</channel></rss>' : '<item><title>'}`, 100],
  ['jobbankca', { name: 'J', jobbankca: { keywords: ['x'] } }, (n, end) => `<feed>${range(n).map((i) => `<entry><title>T${i}</title><id>e${i}</id><link href="https://www.jobbank.gc.ca/jobsearch/jobposting/${1000 + i}"/></entry>`).join('')}${end ? '</feed>' : '<entry><title>'}`, 100],
];
for (const [id, entry, feed, size] of cutOff) {
  test(`${id}: a body cut off part-way is a failed page, never a short last page`, async () => {
    const provider = await load(id);
    await assert.rejects(quiet(() => provider.fetch(entry, ctxOf({ fetchText: async () => feed(0, false) }))));
    let calls = 0;
    const { jobs } = await quiet(() => provider.fetch(entry, ctxOf({ fetchText: async () => (calls++ === 0 ? feed(size, true) : feed(3, false)) })));
    assert.equal(jobs.length, size);
    assert.equal(reasonOf(jobs), 'malformed-page');
    // Closed as a whole, but one row inside is not: it would swallow the next one.
    const torn = feed(size, true).replace(/<\/(?:Hit|item|entry)>/, '');
    await assert.rejects(quiet(() => provider.fetch(entry, ctxOf({ fetchText: async () => torn }))));
  });
}

// ── 5. the walk owns its requests ──

const never = () => new Promise(() => {});
const inScope = (ms, fn, signal = new AbortController().signal) => withAbortScope(signal, fn, { deadlineAt: Date.now() + ms });
const watched = (work, ms) => {
  let timer;
  return Promise.race([work, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('the watchdog discarded the board')), ms); })]).finally(() => clearTimeout(timer));
};

test('a page that stalls after a fast one costs only itself', async () => {
  const walk = await watched(inScope(1000, () => paginate({}, {}, {
    start: 0, idOf: byId, rowId: byId, fetchPage: async (o) => (o ? never() : page([{ id: 'a' }, { id: 'b' }], 1)),
  })), 1000);
  assert.deepEqual(walk.items.map(byId), ['a', 'b']);
  assert.equal(walk.truncated?.reason, 'deadline');
});

test('a pause longer than the time left costs only the page after it', async () => {
  const walk = await watched(inScope(1000, () => paginate({ sleep: never }, {}, {
    start: 0, idOf: byId, rowId: byId, delayMs: 60_000, fetchPage: async (o) => page([{ id: `p${o}` }], o + 1),
  })), 1000);
  assert.equal(walk.items.length, 1);
  assert.equal(walk.truncated?.reason, 'deadline');
});

test('several walks of one board share one stop time, so a second stall loses nothing either', async () => {
  const asked = [];
  const walks = await watched(inScope(1000, async () => {
    const out = [];
    for (const q of ['one', 'two', 'three']) {
      out.push(await paginate({}, {}, {
        start: 0, idOf: byId, rowId: byId, fetchPage: async (o) => { asked.push(q + o); return o ? never() : page([{ id: q }], 1); },
      }).catch((e) => e));
    }
    return out;
  }), 1000);
  assert.equal(walks[0].truncated?.reason, 'deadline');
  assert.equal(walks[1].walkReason, 'deadline');
  assert.deepEqual(asked, ['one0', 'one1'], 'no request is sent once the board is out of time');
});

// The limit holds for the whole read, not only inside a walk.
const reading = (ms, fn) => watched(inScope(ms, () => readBoard(fn)), ms);

test('jobbankca: its own pauses between searches cannot lose the searches already read', async () => {
  let n = 0;
  const provider = await load('jobbankca');
  const keywords = range(12).map((i) => `k${i}`);
  const { jobs, lines } = await quiet(() => reading(1000, () => provider.fetch({ name: 'J', jobbankca: { keywords } }, {
    sleep: (ms) => new Promise((r) => setTimeout(r, ms / 20)),
    fetchText: async () => `<feed><entry><title>T</title><id>e${++n}</id><link href="https://www.jobbank.gc.ca/jobsearch/jobposting/${1000 + n}"/></entry></feed>`,
  })));
  assert.ok(jobs.length > 0 && jobs.length < keywords.length, String(jobs.length));
  assert.equal(jobs.length, n, 'every search that was sent is kept');
  assert.equal(reasonOf(jobs), 'deadline');
  assert.ok(lines.some((l) => /partly read \(deadline/.test(l)), lines.join('\n'));
});

test('a request outside any walk is cut off at the read limit, and none is sent after it', async () => {
  const savedFetch = globalThis.fetch;
  const sent = [];
  globalThis.fetch = /** @type {any} */ ((url, { signal }) => {
    sent.push(String(url));
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  });
  try {
    const ctx = makeHttpCtx();
    const errors = await reading(1000, async () => {
      const out = [];
      for (const i of range(3)) out.push(await ctx.fetchText(`https://example.com/detail/${i}`).catch((e) => e));
      return out;
    });
    assert.deepEqual(errors.map((e) => e.walkReason), ['deadline', 'deadline', 'deadline']);
    assert.equal(sent.length, 1);
  } finally {
    globalThis.fetch = savedFetch;
  }
});

test('a retry outside any walk does not wait past the read limit', async () => {
  let calls = 0;
  const err = await reading(1000, () => withRetry(async () => { calls++; throw Object.assign(new Error('HTTP 503'), { status: 503 }); }, {}, { baseDelayMs: 60_000, maxDelayMs: 60_000 }).catch((e) => e));
  assert.equal(calls, 1);
  assert.equal(err.deadlineExceeded, true);
});

test('work after the read is not held to the read limit, and a board with no deadline has none', async () => {
  await inScope(200, async () => {
    await watched(readBoard(async () => sleep(60_000, { sleep: never })), 1000);
    const from = Date.now();
    await sleep(15);
    assert.ok(Date.now() - from >= 14, 'a pause after the read runs in full');
  });
  assert.equal(await readBoard(async () => { await sleep(1); return 'read'; }), 'read');
});

test('a cancelled board throws; it is never a partial read', async () => {
  const board = new AbortController();
  await assert.rejects(inScope(60_000, () => paginate({}, {}, {
    start: 0, idOf: byId, rowId: byId, fetchPage: async (o) => {
      if (o) { board.abort(); throw new Error('aborted'); }
      return page([{ id: 'a' }], 1);
    },
  }), board.signal), /aborted/);
});

test('readBoard: a provider that swallows the cancel still has no answer to give', async () => {
  const board = new AbortController();
  const swallows = async () => { board.abort(new Error('board cancelled')); return [{ title: 'kept' }]; };
  await assert.rejects(inScope(60_000, () => readBoard(swallows), board.signal), /board cancelled/);
  assert.deepEqual(await inScope(60_000, () => readBoard(async () => ['ok'])), ['ok']);
  assert.deepEqual(await readBoard(async () => ['no scope']), ['no scope']);
});

test('boardScope: nothing after the read runs for a board that timed out', async () => {
  for (const singleHost of [true, false]) {
    let processed = false;
    let read;
    await assert.rejects(boardScope({ singleHost }, 'slow', 40, (signal) => {
      read = (async () => {
        await readBoard(async () => {
          await new Promise((r) => signal.addEventListener('abort', r, { once: true }));
          return [{ title: 'partial' }]; // the provider caught the cancel
        });
        processed = true;
      })();
      return read;
    }), /timed out/);
    await assert.rejects(read);
    assert.equal(processed, false);
  }
});

test('the sweep reads every board through readBoard', () => {
  const files = readdirSync(ROOT).filter((f) => f.endsWith('.mjs') && /\bwith(?:Connection|Abort)Scope\(/.test(readFileSync(join(ROOT, f), 'utf8')));
  assert.ok(files.includes('scan-ats-full.mjs'));
  for (const f of files) {
    const calls = readFileSync(join(ROOT, f), 'utf8').split('\n').filter((l) => /provider\.fetch(?:Listing)?\(/.test(l) && !/^\s*(?:\/\/|\*)/.test(l));
    assert.ok(calls.length > 0, f);
    assert.deepEqual(calls.filter((l) => !/readBoard\(\(\) => /.test(l)), [], `${f}: a cancelled board's answer would be used`);
  }
});

test('jobbankca: a cancel during a later search is not one failed search', async () => {
  const jobbankca = await load('jobbankca');
  const board = new AbortController();
  let n = 0;
  const ctx = ctxOf({ fetchText: async () => {
    if (++n === 1) return '<feed><entry><title>T</title><id>1</id><link href="https://www.jobbank.gc.ca/jobsearch/jobposting/1"/></entry></feed>';
    board.abort(new Error('board cancelled'));
    throw new Error('aborted');
  } });
  const entry = { name: 'J', jobbankca: { keywords: ['a', 'b', 'c'] } };
  await assert.rejects(quiet(() => inScope(60_000, () => readBoard(() => jobbankca.fetch(entry, ctx)), board.signal)), /board cancelled/);
  assert.equal(n, 2, 'no request is sent after the cancel');
});

test('eightfold: a cancel during either 429 wait throws', async () => {
  const eightfold = await load('eightfold');
  for (const retryAfter of ['1', '7']) { // waited out inside fetchJsonWithRetry, and by the walk
    for (const extra of [{}, { eightfold: { queries: ['a', 'b'] } }]) {
      const board = new AbortController();
      let waiting = 0;
      const ctx = {
        transport: 'http',
        sleep: (ms) => { if (ms < 900 || waiting === 0) return Promise.resolve(); setTimeout(() => board.abort(), 0); return never(); },
        fetchJson: async (url) => {
          const start = Number(new URL(url).searchParams.get('start') || 0);
          if (start > 0) { waiting++; throw Object.assign(new Error('HTTP 429'), { status: 429, body: '{}', retryAfter }); }
          return { count: 30, positions: range(10).map((i) => ({ id: i, name: `T${i}`, canonicalPositionUrl: `https://acme.eightfold.ai/careers/job/${i}` })) };
        },
      };
      await assert.rejects(quiet(() => watched(inScope(60_000, () => readBoard(() => eightfold.fetch({ name: 'E', careers_url: 'https://acme.eightfold.ai/careers', ...extra }, ctx)), board.signal), 3000)), (/** @type {any} */ err) => err.name === 'AbortError' || err.status === 429);
    }
  }
});

test('a walk that throws outside a page request leaves none of its requests running', async () => {
  let running = 0;
  const fetchPage = async (o) => {
    if (!o) return page([{ id: 'a' }], 10, { total: 9 });
    const signal = currentAbortSignal();
    running++;
    return new Promise((_, reject) => {
      const stop = () => { running--; reject(signal.reason); };
      if (signal.aborted) stop(); else signal.addEventListener('abort', stop, { once: true });
    });
  };
  const step = (o) => { if (o >= 20) throw new Error('step broke'); return o + 10; };
  await assert.rejects(paginate({}, {}, { start: 0, idOf: byId, rowId: byId, fetchPage, parallel: { width: 3, step } }), /step broke/);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(running, 0);
});

test('a finished walk leaves none of its prefetched requests running, and none can be sent later', async () => {
  const savedFetch = globalThis.fetch;
  let open = 0;
  let sent = 0;
  // Stands in for the network under the project's own HTTP code; like fetch, it
  // rejects when its signal aborts.
  globalThis.fetch = /** @type {any} */ (async (url, { signal }) => {
    signal.throwIfAborted();
    sent++;
    if (/o=(0|10)$/.test(String(url))) return new Response('{}', { headers: { 'content-type': 'application/json' } });
    open++;
    return new Promise((_, reject) => signal.addEventListener('abort', () => { open--; reject(signal.reason); }, { once: true }));
  });
  try {
    const ctx = makeHttpCtx();
    /** @type {(v?: unknown) => void} */
    let release = () => {};
    const gate = new Promise((r) => { release = r; });
    /** @type {Promise<any>[]} */
    const stubborn = [];
    const fetchPage = async (o) => {
      if (o === 40) { // ignores the cancel, then tries to send a request
        const work = gate.then(() => ctx.fetchJson(`https://example.com/?o=${o}`));
        stubborn.push(work.then(() => 'sent', () => 'refused'));
        return work;
      }
      await ctx.fetchJson(`https://example.com/?o=${o}`);
      return o ? page([{ id: 'last' }], null) : page(range(10).map((i) => ({ id: `r${i}` })), 10, { total: 100 });
    };
    const walk = await inScope(2000, () => paginate({}, {}, { start: 0, idOf: byId, rowId: byId, fetchPage, parallel: { width: 4, step: (o) => o + 10 } }));
    assert.equal(walk.end, 'last-page');
    assert.equal(walk.items.length, 11);
    assert.equal(open, 0, 'every request on the network was cancelled before the walk returned');
    const before = sent;
    release();
    assert.deepEqual(await Promise.all(stubborn), ['refused']);
    assert.equal(sent, before);
    assert.equal(currentAbortSignal(), null);
  } finally {
    globalThis.fetch = savedFetch;
  }
});
