// tests/providers/jobylon.test.mjs — providers/jobylon.mjs (Jobylon embed widget).
//
// Run:  node --test tests/providers/jobylon.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import jobylon, { boardFromUrl, parseJobylonDate, parseJobylonEmbed } from '../../providers/jobylon.mjs';

const WIDGET = 'https://cdn.jobylon.com/jobs/companies/4242/embed/v2/';
const FETCHED = `${WIDGET}?target=jobylon-jobs-widget`;
const entry = { name: 'ExampleCo', api: WIDGET };

/** One job object as the widget page writes it (JavaScript literal, \u escapes, blank lines). */
function jobLiteral(over = {}) {
  const j = {
    id: '100001', url: '/jobs/100001-exampleco-planner/', title: 'Planner \\u0026 Coordinator', company: 'ExampleCo',
    locations_text: 'Exampletown', departments: ["'Operations'", "'Night shift'"], employment_type: 'Full time',
    published_date: '2 december 2026', is_internal: 'false', ...over,
  };
  return `
            {
                id: '${j.id}',
                url: '${j.url}',
                title: '${j.title}',
                company: '${j.company}',
                company_id: '4242',
                klass: {
                    'job-id-${j.id}': true,
                    'internal': false,
                },
                layers: {
                },
                    locations: [
                            'Exampletown',
                    ],
                    locations_text: '${j.locations_text}',
                        departments: [
                                ${j.departments.join(',\n                                ')},
                        ],
                employment_type: '${j.employment_type}',
                summary: 'None',
                published_date: '${j.published_date}',
                is_internal: ${j.is_internal}
            },`;
}

const page = (...jobs) => `<html><body><script>
        JBL.embed_v2['jobs'] = [
${jobs.join('\n')}
        ];
        JBL.embed_v2['other'] = [];
</script></body></html>`;

/** A ctx whose fetchText answers `html` (or throws it) and records calls. */
function makeCtx(html, extra = {}) {
  const calls = [];
  return {
    calls,
    sleep: async () => {},
    async fetchText(url, opts) { calls.push({ url, opts }); if (html instanceof Error) throw html; return html; },
    ...extra,
  };
}

test('provider id', () => {
  assert.equal(jobylon.id, 'jobylon');
});

test('detect() claims the widget link, an emp.jobylon.com company link and a group link', () => {
  assert.deepEqual(jobylon.detect(entry), { url: WIDGET });
  assert.deepEqual(jobylon.detect({ name: 'A', careers_url: 'https://cdn.jobylon.com/jobs/companies/4242/embed/v2/?target=x&page_size=10' }), { url: WIDGET });
  assert.deepEqual(jobylon.detect({ name: 'A', careers_url: 'https://emp.jobylon.com/companies/4242/' }), { url: WIDGET });
  assert.deepEqual(jobylon.detect({ name: 'A', careers_url: 'https://emp.jobylon.com/companies/4242/jobs/' }), { url: WIDGET });
  assert.deepEqual(jobylon.detect({ name: 'A', careers_url: 'https://EMP.jobylon.com/company-groups/77' }), { url: 'https://cdn.jobylon.com/jobs/company-groups/77/embed/v2/' });
});

test('detect() rejects other hosts, http, spoofing, bad ids and junk, without throwing', () => {
  const none = [
    { name: 'X', careers_url: 'https://careers.example.com/companies/4242/' },
    { name: 'X', careers_url: 'http://cdn.jobylon.com/jobs/companies/4242/embed/v2/' },
    { name: 'X', careers_url: 'https://cdn.jobylon.com.evil.example/jobs/companies/4242/embed/v2/' },
    { name: 'X', careers_url: 'https://evil.example/cdn.jobylon.com/jobs/companies/4242/embed/v2/' },
    { name: 'X', careers_url: 'https://user:pw@cdn.jobylon.com/jobs/companies/4242/embed/v2/' },
    { name: 'X', careers_url: 'https://cdn.jobylon.com/jobs/companies/abc/embed/v2/' },
    { name: 'X', careers_url: 'https://cdn.jobylon.com/jobs/companies/0/embed/v2/' },
    { name: 'X', careers_url: 'https://cdn.jobylon.com/jobs/companies/4242/other/' },
    { name: 'X', careers_url: 'https://emp.jobylon.com/jobs/100001-exampleco-planner/' },
    { name: 'X', careers_url: 'https://emp.jobylon.com/companies/' },
    { name: 'X', careers_url: 'not a url' },
    { name: 'X', careers_url: null },
    { name: 'X', careers_url: 7 },
    { name: 'X' },
    null,
    undefined,
  ];
  for (const e of none) assert.equal(jobylon.detect(e), null, JSON.stringify(e));
  assert.equal(boardFromUrl(undefined), null);
});

test('fetch() reads the widget page once with redirect: error and maps the jobs', async () => {
  const ctx = makeCtx(page(jobLiteral(), jobLiteral({ id: '100002', url: '/jobs/100002-exampleco-welder/', title: 'Welder', company: '', departments: [] })));
  const jobs = await jobylon.fetch(entry, ctx);
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].url, FETCHED);
  assert.equal(ctx.calls[0].opts.redirect, 'error');
  assert.equal(jobs.length, 2);
  assert.equal(jobs[0].title, 'Planner & Coordinator', 'the \\u0026 escape is decoded');
  assert.equal(jobs[0].url, 'https://emp.jobylon.com/jobs/100001-exampleco-planner/');
  assert.equal(jobs[0].company, 'ExampleCo');
  assert.equal(jobs[0].location, 'Exampletown');
  assert.equal(jobs[0].department, 'Operations | Night shift');
  assert.equal(jobs[0].postedAt, Date.UTC(2026, 11, 2));
  assert.equal(jobs[1].company, 'ExampleCo', 'an empty company falls back to the entry name');
  assert.equal('department' in jobs[1], false);
  assert.equal(jobs.truncated, undefined);
});

test('an HTML entity left in a title or department is decoded', () => {
  const { jobs } = parseJobylonEmbed(page(jobLiteral({ title: 'Fish &amp; Chips Cook', departments: ["'Kitchen &amp; Bar'"] })), 'companies/4242');
  assert.equal(jobs[0].title, 'Fish & Chips Cook');
  assert.equal(jobs[0].department, 'Kitchen & Bar');
});

test('internal postings, rows without a title or a posting path, and duplicates are dropped', async () => {
  const html = page(
    jobLiteral({ id: '1', url: '/jobs/1-internal/', is_internal: 'true' }),
    jobLiteral({ id: '2', url: '/jobs/2-no-title/', title: '' }),
    jobLiteral({ id: '3', url: 'https://evil.example/jobs/3/' }),
    jobLiteral({ id: '4', url: '/other/4/' }),
    jobLiteral({ id: '5', url: '/jobs/5-a/../../x' }),
    jobLiteral({ id: '6', url: '/jobs/6-kept/', title: 'Kept' }),
    jobLiteral({ id: '6', url: '/jobs/6-kept/', title: 'Kept twice' }),
  );
  const jobs = await jobylon.fetch(entry, makeCtx(html));
  assert.deepEqual(jobs.map((j) => j.title), ['Kept']);
});

test('a present, empty list is an empty board; a page without the list, or with unreadable objects, throws', async () => {
  assert.deepEqual(await jobylon.fetch(entry, makeCtx(page())), []);
  await assert.rejects(jobylon.fetch(entry, makeCtx('<html><body>Oops</body></html>')), /no job list .*for companies\/4242/);
  await assert.rejects(jobylon.fetch(entry, makeCtx('')), /no job list/);
  const broken = "<script>JBL.embed_v2['jobs'] = [\n  { identifier: 1, title: 'Planner', link: '/jobs/1/' },\n];</script>";
  await assert.rejects(jobylon.fetch(entry, makeCtx(broken)), /none could be read/);
});

test('the board is checked before any request', async () => {
  const ctx = makeCtx(page());
  await assert.rejects(jobylon.fetch({ name: 'A', careers_url: 'https://careers.example.com/jobs' }, ctx), /no Jobylon widget/);
  await assert.rejects(jobylon.fetch({ name: 'A', api: 'https://evil.example/jobs/companies/1/embed/v2/' }, ctx), /no Jobylon widget/);
  assert.equal(ctx.calls.length, 0);
});

// The widget server has no paging parameter (measured 2026-12-16: page_size and
// page are ignored), so the one page is the whole board, however long it is.
test('a 3,000-posting widget page is read whole in one request, never marked partial', async () => {
  const { boardTruncation } = await import('../../lib/board-truncation.mjs');
  const many = Array.from({ length: 3000 }, (_, i) => jobLiteral({ id: String(i + 1), url: `/jobs/${i + 1}-j/`, title: `Job ${i + 1}` }));
  const ctx = makeCtx(page(...many));
  const err = console.error;
  const warn = console.warn;
  const said = [];
  console.error = (m) => said.push(m);
  console.warn = (m) => said.push(m);
  try {
    const jobs = await jobylon.fetch(entry, ctx);
    assert.equal(jobs.length, 3000);
    assert.equal(new Set(jobs.map((j) => j.url)).size, 3000);
    assert.equal(boardTruncation(jobs), null);
  } finally { console.error = err; console.warn = warn; }
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].url, FETCHED);
  assert.deepEqual(said, []);
});

test('a probe (ctx.maxPages: 1) and an entry max_pages make the same single request, unmarked', async () => {
  const { boardTruncation } = await import('../../lib/board-truncation.mjs');
  const many = Array.from({ length: 1200 }, (_, i) => jobLiteral({ id: String(i + 1), url: `/jobs/${i + 1}-j/`, title: `Job ${i + 1}` }));
  const probe = makeCtx(page(...many), { maxPages: 1 });
  const probed = await jobylon.fetch(entry, probe);
  assert.equal(probe.calls.length, 1);
  assert.equal(probed.length, 1200);
  assert.equal(boardTruncation(probed), null);
  // One request is the whole board: there is no second page for max_pages to withhold.
  const limited = makeCtx(page(...many));
  const jobs = await jobylon.fetch({ ...entry, max_pages: 1 }, limited);
  assert.equal(limited.calls.length, 1);
  assert.equal(jobs.length, 1200);
  assert.equal(boardTruncation(jobs), null);
});

test('parseJobylonDate(): English, Swedish and German month names; junk is undefined', () => {
  assert.equal(parseJobylonDate('2 december 2026'), Date.UTC(2026, 11, 2));
  assert.equal(parseJobylonDate('31 augusti 2026'), Date.UTC(2026, 7, 31));
  assert.equal(parseJobylonDate('3. März 2026'), Date.UTC(2026, 2, 3));
  assert.equal(parseJobylonDate('31 february 2026'), undefined);
  assert.equal(parseJobylonDate('soon'), undefined);
  assert.equal(parseJobylonDate(''), undefined);
  assert.equal(parseJobylonDate(null), undefined);
});

test('listingIdentity: provider / board / payload id; absent when the id is unusable', () => {
  const { jobs } = parseJobylonEmbed(page(
    jobLiteral(),
    jobLiteral({ id: '0', url: '/jobs/0-x/' }),
    jobLiteral({ id: 'abc', url: '/jobs/abc-x/' }),
  ), 'companies/4242');
  assert.deepEqual(jobs[0].listingIdentity, { ats_provider: 'jobylon', board_slug: 'companies/4242', posting_id: '100001' });
  assert.equal(jobs.length, 3);
  for (const j of jobs.slice(1)) assert.equal('listingIdentity' in j, false);
});

test('listingIdentity: the same posting at a second URL is already seen (scan.mjs dedup)', async () => {
  const { isOfferSeen, markOfferSeen } = await import('../../scan.mjs');
  const [row] = parseJobylonEmbed(page(jobLiteral()), 'companies/4242').jobs;
  const [moved] = parseJobylonEmbed(page(jobLiteral({ url: '/jobs/100001-exampleco-planner-renamed/' })), 'companies/4242').jobs;
  assert.notEqual(row.url, moved.url);
  const seen = new Set();
  markOfferSeen(row, seen);
  assert.equal(isOfferSeen(moved, seen), true);
});

test('probe: ctx.maxPages issues one request, and a rejection propagates unwrapped', async () => {
  const ctx = makeCtx(page(jobLiteral()), { maxPages: 1 });
  await jobylon.fetch(entry, ctx);
  assert.equal(ctx.calls.length, 1);
  const boom = Object.assign(new Error('budget reached'), { name: 'ProbePageBudgetReached', status: 599 });
  await assert.rejects(jobylon.fetch(entry, makeCtx(boom, { maxPages: 1 })), (e) => e === boom);
});

test('employment_type maps to employmentType; a non-array container throws; an internal-only board is empty', async () => {
  const jobs = await jobylon.fetch(entry, makeCtx(page(jobLiteral(), jobLiteral({ id: '100002', url: '/jobs/100002-x/', employment_type: 'Something odd' }))));
  assert.equal(jobs[0].employmentType, 'full_time');
  assert.equal('employmentType' in jobs[1], false);
  await assert.rejects(jobylon.fetch(entry, makeCtx("<script>JBL.embed_v2['jobs'] = null;</script>")), /not an array assignment/);
  await assert.rejects(jobylon.fetch(entry, makeCtx("<script>JBL.embed_v2['jobs'] = [\n</script>")), /never closed/);
  assert.deepEqual(await jobylon.fetch(entry, makeCtx("<script>JBL.embed_v2['jobs'] = [];</script>")), []);
  assert.deepEqual(await jobylon.fetch(entry, makeCtx(page(jobLiteral({ id: '1', url: '/jobs/1-internal/', is_internal: 'true' })))), []);
});
