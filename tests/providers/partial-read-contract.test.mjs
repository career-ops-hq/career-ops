// tests/providers/partial-read-contract.test.mjs: what a board read may and may
// not claim, checked across providers against providers/_paginate.mjs.
//
//   1. A later page that cannot be read is a partial read that keeps the pages
//      before it. It is never the board's end, and never costs the whole board.
//   2. Two different postings never share a progress key, and a row with no
//      identity never stands for another.
//   3. A source that loops over pages it already served ends the walk.
//   4. max_jobs is one sample per entry, and a sample never hides a failure.
//
// Offline. Run: node --test tests/providers/partial-read-contract.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ROOT } from '../helpers.mjs';
import { boardTruncation } from '../../lib/board-truncation.mjs';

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

test('aldi-nord: a merge of locales does not report one locale\'s total', async () => {
  const row = (n) => ({ postingId: String(n), techId: 'T', title: `Role ${n}`, applicationUrl: `https://apply.example.com/${n}`, locations: [], slugTitle: `role-${n}` });
  const provider = await load('aldi-nord');
  const { jobs } = await quiet(() => provider.fetch({ name: 'ALDI', careers_url: 'https://www.aldi.be/nl/jobs.html' }, ctxOf({
    fetchJson: async (_u, o) => {
      const { page, locale } = JSON.parse(o.body);
      const cut = locale === 'fr-BE';
      if (cut && page > 1) throw new Error('HTTP 500');
      return { total: cut ? 50 : 5, hasNextPage: cut, page, locale, results: range(cut ? 10 : 5, cut ? 100 : 1).map(row) };
    },
  })));
  assert.equal(jobs.length, 15);
  assert.equal(reasonOf(jobs), 'fetch-error');
  assert.equal(jobs.truncated.total, undefined);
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
