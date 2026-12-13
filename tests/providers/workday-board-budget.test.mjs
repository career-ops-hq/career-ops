// tests/providers/workday-board-budget.test.mjs — what a Workday tenant does
// when it runs out of time.
//
// scan-ats-full.mjs aborts a board after 5 minutes (boardScope). A live sweep
// (2026-12-06) showed a clamped tenant (greystar, eiffage, circlek, hitachi)
// running past that: every slice and multi-location detail GET still queued
// then rejected at once and logged its own "This operation was aborted" line,
// ~270 of them in one run, and the board's postings were discarded with it.
// The provider now stops at the first sign of the abort and logs once, stops
// itself at a soft time budget a minute earlier so the partial board survives,
// and counts a detail 404 (posting taken down since the list read) quietly.
import { pass, fail, ROOT, captureConsoleErrors } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — workday board time budget and abort');

const workdayModule = await import(pathToFileURL(join(ROOT, 'providers/workday.mjs')).href);
const workday = workdayModule.default;
const { WORKDAY_SOFT_BUDGET_MS, facetAccountsForTotal, chooseSplitFacet } = workdayModule;
const { withAbortScope } = await import(pathToFileURL(join(ROOT, 'providers/_connection-scope.mjs')).href);

const ENTRY = { name: 'BudgetCo', careers_url: 'https://budgetco.wd1.myworkdayjobs.com/External' };

const placeholderPage = (n, offset = 0) => Array.from({ length: n }, (_, i) => ({
  title: `Job ${offset + i}`,
  externalPath: `/job/Somewhere/Job_R${offset + i}`,
  locationsText: '3 Locations',
  postedOn: 'Posted Today',
}));

const mkCtx = (fetchJson, extra = {}) => ({
  transport: 'http',
  fetchText: async () => { throw new Error('fetchText should not be called'); },
  fetchJson,
  sleep: async () => {},
  includeUndated: true,
  ...extra,
});

const isDetail = (url) => String(url).includes('/job/');

// ── facetAccountsForTotal ─────────────────────────────────────────────────
if (facetAccountsForTotal(1371, [
  { facetParameter: 'jobFamily', values: [{ id: 'a', count: 1000 }, { id: 'b', count: 371 }] },
  { facetParameter: 'Skills', values: [{ id: 's', count: 10664 }] },
])) {
  pass('facetAccountsForTotal() reads a board as honest when one facet sums to its total');
} else {
  fail('facetAccountsForTotal() missed jobFamily summing to the reported total');
}
if (!facetAccountsForTotal(2000, [
  { facetParameter: 'jobFamily', values: [{ id: 'a', count: 6564 }, { id: 'b', count: 1859 }] },
])) {
  pass('facetAccountsForTotal() leaves a clamped total (facets well above it) unexplained');
} else {
  fail('facetAccountsForTotal() explained away a clamped total');
}

// ── abort: one line, no cascade ───────────────────────────────────────────
{
  const controller = new AbortController();
  let detailCalls = 0;
  const { errors } = await captureConsoleErrors(() => withAbortScope(controller.signal, () => workday.fetch(ENTRY, mkCtx(async (url) => {
    if (isDetail(url)) {
      detailCalls++;
      // The watchdog fires during the first detail GET; the rest of the queue
      // would reject at once with the scope's abort.
      controller.abort();
      throw Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
    }
    return { total: 20, facets: [], jobPostings: placeholderPage(20) };
  })).catch((err) => err)));
  const abortLines = errors.filter((e) => String(e).includes('aborted'));
  const stopLines = errors.filter((e) => String(e).includes('stopped: the scan cancelled this board'));
  if (detailCalls === 1 && abortLines.length === 0 && stopLines.length === 1) {
    pass('workday.fetch() stops its detail loop at the board abort and logs one line, not one per queued request');
  } else {
    fail(`aborted board made ${detailCalls} detail calls and logged ${JSON.stringify(errors)}`);
  }
}

// ── soft time budget: return the partial board in time ────────────────────
{
  const realNow = Date.now;
  let clock = realNow();
  Date.now = () => clock;
  let detailCalls = 0;
  try {
    const { result: jobs, errors } = await captureConsoleErrors(() => workday.fetch(ENTRY, mkCtx(async (url) => {
      if (isDetail(url)) {
        detailCalls++;
        // Each detail GET "takes" a third of the budget.
        clock += Math.ceil(WORKDAY_SOFT_BUDGET_MS / 3);
        return { jobPostingInfo: { location: 'A', additionalLocations: ['B', 'C'] } };
      }
      return { total: 20, facets: [], jobPostings: placeholderPage(20) };
    })));
    const summary = errors.find((e) => String(e).includes('multi-location placeholder'));
    if (jobs.length === 20 && detailCalls === 3 && summary && String(summary).includes('time budget')) {
      pass('workday.fetch() stops detail requests at the soft time budget and still returns the board');
    } else {
      fail(`time-budgeted board returned ${jobs?.length} jobs after ${detailCalls} detail calls; summary ${JSON.stringify(summary)}`);
    }
  } finally {
    Date.now = realNow;
  }
}

// The deadline can cut off the LAST pending detail request, leaving nothing
// unattempted to count. A caller that quiets ctx.info must still be told.
{
  const quieted = [];
  const { errors } = await captureConsoleErrors(() => workday.fetch(ENTRY, mkCtx(async (url) => {
    if (isDetail(url)) throw Object.assign(new Error('deadline'), { deadlineExceeded: true });
    return { total: 1, facets: [], jobPostings: placeholderPage(1) };
  }, { info: (message) => quieted.push(message) })));
  const line = errors.find((e) => String(e).includes('multi-location placeholder'));
  if (line && String(line).startsWith('⚠️') && String(line).includes('time budget') && quieted.length === 0) {
    pass('a time budget that cuts off the last detail request still prints a warning');
  } else {
    fail(`last-request deadline: warned ${JSON.stringify(line)}, quieted ${JSON.stringify(quieted)}`);
  }
}

// ── 404 detail documents: counted, not logged one by one ──────────────────
{
  const { errors } = await captureConsoleErrors(() => workday.fetch(ENTRY, mkCtx(async (url) => {
    if (isDetail(url)) throw Object.assign(new Error('HTTP 404 Not Found'), { status: 404 });
    return { total: 3, facets: [], jobPostings: placeholderPage(3) };
  })));
  const perPosting = errors.filter((e) => String(e).includes('detail fetch failed'));
  const summary = errors.find((e) => String(e).includes('multi-location placeholder'));
  if (perPosting.length === 0 && summary && String(summary).includes('3 posting(s) no longer listed (404)')) {
    pass('workday.fetch() folds detail 404s into the summary line instead of a warning per posting');
  } else {
    fail(`404 detail documents logged ${JSON.stringify(errors)}`);
  }
}

// ── at the offset ceiling, no facet match proves the total ────────────────
{
  const facet = (facetParameter, counts) => ({ facetParameter, values: counts.map((count, i) => ({ id: `${facetParameter}${i}`, count })) });
  // A 2,010-posting board (near agreement), then a 2,700-posting board whose
  // timeType facet is partial and sums to exactly the clamped 2,000.
  if (!facetAccountsForTotal(2000, [facet('jobFamily', [1005, 1005])])
    && !facetAccountsForTotal(2000, [facet('timeType', [1500, 500]), facet('jobFamily', [1350, 1350])])) {
    pass('facetAccountsForTotal() never accepts a clamped total at the offset ceiling');
  } else {
    fail('facetAccountsForTotal() accepted a total sitting at the offset ceiling');
  }

  // Skills counts each posting once per skill, which drags the median above
  // the coverage of the facet that really partitions the 2,700 postings.
  const picked = chooseSplitFacet([facet('jobFamily', [1350, 1350]), facet('Skills', Array(6).fill(2000))]);
  if (picked?.facetParameter === 'jobFamily') {
    pass('chooseSplitFacet() keeps a complete partition beside a multi-valued facet');
  } else {
    fail(`chooseSplitFacet() picked ${picked?.facetParameter} over the complete partition`);
  }
}

// ── the soft budget is checked before each keyword query ──────────────────
{
  const realNow = Date.now;
  let clock = realNow();
  Date.now = () => clock;
  const queried = [];
  try {
    const { result: jobs } = await captureConsoleErrors(() => workday.fetch(
      { ...ENTRY, keywords: ['alpha', 'beta', 'gamma'] },
      mkCtx(async (url, opts) => {
        if (isDetail(url)) return { jobPostingInfo: { location: 'A' } };
        const body = JSON.parse(opts.body);
        queried.push(body.searchText);
        clock += WORKDAY_SOFT_BUDGET_MS; // the first keyword's one page spends the budget
        return { total: 1, facets: [], jobPostings: [{ title: `${body.searchText} job`, externalPath: `/job/X/${body.searchText}_R1`, locationsText: 'X', postedOn: 'Posted Today' }] };
      }),
    ));
    if (queried.length === 1 && jobs.length === 1 && jobs.workdayTruncated === workdayModule.WORKDAY_TRUNCATED_REASON.STRUCTURAL) {
      pass('workday.fetch() starts no further keyword query past the soft time budget and tags the partial board structural');
    } else {
      fail(`keyword queries past the budget: ${JSON.stringify(queried)}, ${jobs?.length} jobs, tag ${jobs?.workdayTruncated}`);
    }
  } finally {
    Date.now = realNow;
  }
}

// ── retries stop at a caller's deadline ───────────────────────────────────
{
  const { fetchJsonWithRetry } = await import(pathToFileURL(join(ROOT, 'providers/_http.mjs')).href);
  let attempts = 0;
  let slept = 0;
  const err = await fetchJsonWithRetry({
    fetchJson: async () => { attempts++; throw Object.assign(new Error('HTTP 503'), { status: 503 }); },
    sleep: async (ms) => { slept += ms; },
  }, 'https://x.example/api', {}, { retries: 3, baseDelayMs: 1000, maxDelayMs: 8000, deadlineAt: Date.now() + 200 }).catch((e) => e);
  if (attempts === 1 && slept === 0 && err?.deadlineExceeded === true) {
    pass('fetchJsonWithRetry() schedules no retry whose backoff would end past deadlineAt');
  } else {
    fail(`deadline retry made ${attempts} attempts, slept ${slept}ms, deadlineExceeded=${err?.deadlineExceeded}`);
  }
}

// ── a sleep that overruns its backoff does not start a late attempt ───────
{
  const { fetchJsonWithRetry } = await import(pathToFileURL(join(ROOT, 'providers/_http.mjs')).href);
  const realNow = Date.now;
  let clock = realNow();
  Date.now = () => clock;
  let attempts = 0;
  try {
    const err = await fetchJsonWithRetry({
      fetchJson: async () => { attempts++; throw Object.assign(new Error('HTTP 503'), { status: 503 }); },
      sleep: async () => { clock += 1000; }, // the backoff overruns by a second
    }, 'https://x.example/api', {}, { retries: 3, baseDelayMs: 10, maxDelayMs: 20, deadlineAt: clock + 30 }).catch((e) => e);
    if (attempts === 1 && err?.deadlineExceeded === true) {
      pass('fetchJsonWithRetry() rechecks deadlineAt after the backoff sleep');
    } else {
      fail(`overrun backoff made ${attempts} attempts, deadlineExceeded=${err?.deadlineExceeded}`);
    }
  } finally {
    Date.now = realNow;
  }
}
