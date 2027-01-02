// career-ops index: the provider (request, parsing, paging, 429, failures)
// and lib/career-ops-index.mjs (switch, one-time consent, filters, state,
// debug, doctor). Hermetic: every request goes to a stub, none to the network.
// Fixture cards are made up (Acme, ExampleCo), shaped like the server's short cards.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs, { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

import provider, {
  INDEX_ARGUMENT_KEYS, INDEX_ENDPOINT, INDEX_ENTRY_MARK, INDEX_MAX_PAGES_PER_SEARCH, INDEX_MAX_REQUESTS, INDEX_PAGE_SIZE,
  INDEX_BUSY_RETRY_MS, INDEX_SCHEDULED_SPREAD_MS, INDEX_STATUS_URL, assertIndexUrl, buildIndexRequest, cardToJob, describeIndexFailure, indexFailureKind, indexStartDelayMs,
  parseSearchResponse, placeHintField,
} from '../../providers/career-ops-index.mjs';
import {
  INDEX_CHAT_QUESTION, INDEX_CONSENT_QUESTION, INDEX_DEFAULT, INDEX_OFF_LINE, INDEX_ON_LINE, INDEX_UNASKED_ALONE_LINE, INDEX_UNASKED_LINE,
  askIndexConsent, buildIndexSearches, canAskOnTerminal, indexAnswerLine, parseConsentFlag,
  checkIndexServer, decideIndexUse, formatIndexDebug, indexUnavailableLine, keywordToQuery, parseConsentAnswer,
  indexStatePath, readIndexState, resolveFirstSeenSince, resolveIndexSetting, settleIndexUse, writeIndexState, INDEX_MAX_SEARCHES,
  indexActiveSearchKeys, indexContinuesPhrase, indexRotationPatch, indexSearchKey, indexNextStartAt, mergeIndexProgress, nextIndexProgress, planIndexResume,
  indexRecheckJobs, nextIndexRecheck, parseIndexRecheck, loadIndexRecheck, saveIndexRecheck, INDEX_RECHECK_DAYS,
  indexSentReceipt, indexSentLine, indexValueLine, locationFilterNamesPlaces,
  INDEX_PER_COMPANY_DEFAULT, chooseIndexStandIns, createIndexCompanyCap, indexStandInCandidates, formatIndexHeld, joinIndexLocations, resolveIndexPerCompany,
  INDEX_HELD_FILE, formatIndexHeldList, loadIndexHeld, mergeIndexHeld, parseIndexHeld, saveIndexHeld, serializeIndexHeld,
  takeIndexHeld, tidyIndexLocation,
  INDEX_NEW_COMPANIES_SHOWN, formatIndexNewCompanies, indexNewCompanies, indexOfferNote, indexPartialLine, indexReadContinues, indexUnsearchedLine, isRemoteWithoutCountry,
} from '../../lib/career-ops-index.mjs';
import { normalizeCompanyName } from '../../invite-match.mjs';
import { withPipelineLock } from '../../pipeline-lock.mjs';
import { buildCompanyCanonicalizer, buildLocationFilter, buildRegionMatcher, isOfferSeen, markOfferSeen } from '../../scan.mjs';

// The state file's lock reads its timing from these.
for (const name of Object.keys(process.env)) if (name.toUpperCase().startsWith('CAREER_OPS_PIPELINE_LOCK_')) delete process.env[name];

const SINCE = '2026-11-24T00:00:00Z';
const BUILT = '2026-12-01T00:51:18Z';

function card(n, extra = {}) {
  return {
    id: `jc_${String(n).padStart(24, '0')}`,
    title: `Platform Engineer ${n}`,
    employer: { name: 'Acme' },
    locations: ['Madrid, Spain'],
    url: `https://jobs.example.com/acme/${n}`,
    first_seen_at: '2026-11-30T10:00:00Z',
    ...extra,
  };
}

function answer(results, { next = null, builtAt = BUILT, extra = {} } = {}) {
  const structured = { notice: 'third-party data', results, total: results.length, catalog: { built_at: builtAt, contracts: { index: '1.0' } }, next_step: 'x', ...extra };
  if (next) structured.next_cursor = next;
  return { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'notice' }, { type: 'text', text: JSON.stringify(structured) }], structuredContent: structured, isError: false } };
}

function fullPage(start) {
  return Array.from({ length: INDEX_PAGE_SIZE }, (_, i) => card(start + i));
}

/** A ctx whose fetchJson answers from `respond(call)`; records every call. */
function stubCtx(respond) {
  const calls = [];
  const sleeps = [];
  return {
    calls,
    sleeps,
    ctx: {
      sleep: async (ms) => { sleeps.push(ms); },
      fetchJson: async (url, opts) => {
        const body = JSON.parse(opts.body);
        calls.push({ url, opts, body });
        return respond({ url, opts, body, n: calls.length });
      },
    },
  };
}

const entry = (searches = [{ query: 'engineer*', first_seen_since: SINCE, limit: 50 }]) => ({
  name: 'career-ops index', [INDEX_ENTRY_MARK]: true, indexSearches: searches,
});

const httpError = (status, retryAfter = null) => Object.assign(new Error(`HTTP ${status}`), { status, retryAfter });

// ── provider ────────────────────────────────────────────────────────

test('provider id, and detect() never claims a portals.yml entry', () => {
  assert.equal(provider.id, 'career-ops-index');
  assert.equal(provider.detect({ careers_url: INDEX_ENDPOINT }), null);
  assert.equal(provider.detect(null), null);
});

test('a hand-written job_boards entry is refused before any request', async () => {
  const { ctx, calls } = stubCtx(() => answer([]));
  await assert.rejects(provider.fetch({ name: 'x', provider: 'career-ops-index' }, ctx), /index: on/);
  assert.equal(calls.length, 0);
});

test('the URL guard accepts only the fixed https host', () => {
  assert.equal(assertIndexUrl(INDEX_ENDPOINT), INDEX_ENDPOINT);
  assert.throws(() => assertIndexUrl('http://mcp.career-ops.org/mcp'), /non-https/);
  assert.throws(() => assertIndexUrl('https://mcp.career-ops.org.evil.example/mcp'), /host/);
  assert.throws(() => assertIndexUrl('https://evil.example/mcp'), /host/);
  assert.throws(() => assertIndexUrl('https://mcp.career-ops.org:8443/mcp'), /port/);
  assert.throws(() => assertIndexUrl('not a url'));
});

test('buildIndexRequest: POST, the three protocol headers, and only allowed argument keys', () => {
  const req = buildIndexRequest({ query: 'engineer*', first_seen_since: SINCE, limit: 50 }, 7);
  assert.equal(req.method, 'POST');
  assert.equal(req.url, INDEX_ENDPOINT);
  assert.equal(req.headers['Content-Type'], 'application/json');
  assert.equal(req.headers['MCP-Protocol-Version'], '2025-06-18');
  const body = JSON.parse(req.body);
  assert.deepEqual(body, { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'search_postings', arguments: { query: 'engineer*', first_seen_since: SINCE, limit: 50 } } });
  assert.throws(() => buildIndexRequest({ cv: 'my whole CV' }), /not allowed/);
  assert.throws(() => buildIndexRequest({ context: 'I am 34 and live in Madrid' }), /not allowed/);
});

test('buildIndexSearches sends only filters from the search config, never profile or CV fields', () => {
  const config = {
    title_filter: { positive: ['AI Engineer', 'word:Intern', 'AI Engineer'], negative: ['Junior'] },
    workplace_filter: { allow: ['remote', 'hybrid'], include_unknown: false },
    employment_type_filter: { allow: ['full_time'], include_unknown: false },
    location_filter: { allow: ['Spain', 'Remote'] },
    salary_filter: { min: 90000, currency: 'EUR' },
    // Fields that must never travel, even if someone put them here.
    candidate: { full_name: 'Jane Doe', email: 'jane@example.com' },
    cv: 'whole CV text',
  };
  const { searches } = buildIndexSearches(config, { firstSeenSince: SINCE });
  assert.equal(searches.length, 2, 'duplicates collapse');
  for (const s of searches) {
    assert.deepEqual(Object.keys(s).sort(), ['candidate_country', 'employment_type', 'first_seen_since', 'limit', 'query', 'workplace']);
    for (const key of Object.keys(s)) assert.ok(INDEX_ARGUMENT_KEYS.includes(key));
    assert.deepEqual(s.workplace, ['remote', 'hybrid']);
    assert.deepEqual(s.employment_type, ['full_time']);
    assert.equal(s.candidate_country, 'ES');
    assert.equal(s.first_seen_since, SINCE);
  }
  assert.deepEqual(searches.map((s) => s.query), ['AI Engineer*', 'Intern']);
  const sent = JSON.stringify(searches);
  for (const secret of ['Jane', 'jane@', 'whole CV', 'Junior', '90000']) assert.ok(!sent.includes(secret), secret);
});

test('buildIndexSearches leaves out a filter the server would apply more strictly than the scan', () => {
  const { searches } = buildIndexSearches({
    title_filter: { positive: ['Engineer'] },
    workplace_filter: { allow: ['remote'] }, // include_unknown defaults to true
    employment_type_filter: { allow: ['contract'], include_unknown: true },
    location_filter: { allow: ['Madrid'] }, // a city, not one country
  }, { firstSeenSince: SINCE });
  assert.deepEqual(searches, [{ query: 'Engineer*', first_seen_since: SINCE, limit: 50 }]);
  assert.ok(!('countries' in searches[0]));
  // No usable keyword: one search over the filters alone.
  assert.deepEqual(buildIndexSearches({}, { firstSeenSince: SINCE }).searches, [{ first_seen_since: SINCE, limit: 50 }]);
});

test('keywordToQuery maps title_filter syntax to whole words and prefixes', () => {
  assert.equal(keywordToQuery('Product Manager'), 'Product* Manager*');
  assert.equal(keywordToQuery('word:Intern'), 'Intern');
  assert.equal(keywordToQuery('stem:smart contract'), 'smart* contract*');
  assert.equal(keywordToQuery('Director + Engineering'), 'Director* Engineering*');
  assert.equal(keywordToQuery('AI'), 'AI');
  assert.equal(keywordToQuery('C++'), 'C++');
  assert.equal(keywordToQuery('a b c d e f g h i j k'), null);
  assert.equal(keywordToQuery(42), null);
});

test('keywordToQuery adds * only after two or more characters since the last punctuation', () => {
  // The server rejects `FP&A*`: only `A` comes after the `&`.
  assert.equal(keywordToQuery('Director FP&A'), 'Director* FP&A');
  assert.equal(keywordToQuery('FP&A Director'), 'FP&A Director*');
  assert.equal(keywordToQuery('R&D-X'), 'R&D-X');
  assert.equal(keywordToQuery('E-Commerce'), 'E-Commerce*');
  assert.equal(keywordToQuery('Node.js'), 'Node.js*');
});

test('parseSearchResponse reads structuredContent and tolerates new fields', () => {
  const json = answer([card(1, { brand_new_field: { x: 1 } })], { extra: { summary: { by: {} }, left_out: { workplace: 3 }, something_new: true } });
  json.result.extra_result_field = 'ok';
  json.unknown_top_level = 1;
  const parsed = parseSearchResponse(json);
  assert.equal(parsed.results.length, 1);
  assert.equal(parsed.builtAt, BUILT);
  assert.equal(parsed.nextCursor, null);
});

test('parseSearchResponse falls back to the JSON text block, and throws on errors and wrong shapes', () => {
  const json = answer([card(1)], { next: 'c1' });
  delete json.result.structuredContent;
  assert.equal(parseSearchResponse(json).nextCursor, 'c1');
  assert.throws(() => parseSearchResponse({ jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'bad args' } }), /-32602: bad args/);
  assert.throws(() => parseSearchResponse({ jsonrpc: '2.0', id: 1, result: { isError: true, structuredContent: { error: 'cursor belongs to another search', next_step: 'x' } } }), /cursor belongs/);
  assert.throws(() => parseSearchResponse({ jsonrpc: '2.0', id: 1, result: { structuredContent: { items: [] } } }), /expected results\[\], got: \[items\]/);
  assert.throws(() => parseSearchResponse('<html>'), /unexpected response/);
  assert.throws(() => parseSearchResponse({ jsonrpc: '2.0' }), /expected result/);
  // Present and empty is an empty answer, not an error.
  assert.deepEqual(parseSearchResponse(answer([])).results, []);
});

test('cardToJob maps a card and drops a malformed one', () => {
  const job = cardToJob(card(3, {
    countries: ['ES'], workplace: 'hybrid', employment_type: 'full_time', posted_on: '2026-11-28',
    salary: { currency: 'eur', period: 'year', min: 60000, max: 80000 }, locations: ['Madrid, Spain', 'Remote'],
  }));
  assert.equal(job.title, 'Platform Engineer 3');
  assert.equal(job.company, 'Acme');
  assert.equal(job.url, 'https://jobs.example.com/acme/3');
  assert.equal(job.location, 'Madrid, Spain; Remote');
  assert.equal(job.country, 'ES');
  assert.equal(job.workplaceType, 'hybrid');
  assert.equal(job.employmentType, 'full_time');
  assert.equal(job.postedAt, Date.parse('2026-11-28'));
  assert.equal(job.firstSeenAt, undefined, 'a posting date wins: no first-seen day');
  const undated = cardToJob(card(10, { first_seen_at: '2026-12-10T08:00:00Z' }));
  assert.equal(undated.postedAt, undefined, 'the first-seen day is never a posting date');
  assert.equal(undated.firstSeenAt, Date.parse('2026-12-10T08:00:00Z'));
  assert.equal(cardToJob(card(11, { first_seen_at: 'soon' })).firstSeenAt, undefined);
  assert.deepEqual(job.salary, { min: 60000, max: 80000, currency: 'EUR', period: 'year', posted: { min: 60000, max: 80000 } });
  assert.deepEqual(job.listingIdentity, { ats_provider: 'career-ops-index', board_slug: 'catalog', posting_id: 'jc_000000000000000000000003' });
  assert.equal(cardToJob(card(4, { salary: { currency: 'EUR', period: 'hour', min: 20 } })).salary, undefined);
  assert.equal(cardToJob(card(5, { title: '' })), null);
  assert.equal(cardToJob(card(6, { url: 'javascript:alert(1)' })), null);
  assert.equal(cardToJob(card(7, { listed: false })), null);
  assert.equal(cardToJob(card(8, { id: ' padded ' })).listingIdentity, undefined);
  assert.equal(cardToJob(null), null);
});

test('one posting at a second URL is already seen through its card id', () => {
  const seen = new Set();
  markOfferSeen(cardToJob(card(9)), seen);
  const moved = cardToJob(card(9, { url: 'https://careers.example.org/other-path/999' }));
  assert.ok(isOfferSeen(moved, seen));
});

test('fetch follows the cursor, sends POST with redirect:error every time, and paces requests', async () => {
  const { ctx, calls, sleeps } = stubCtx(({ n }) => (n === 1 ? answer(fullPage(0), { next: 'c2' }) : answer([card(900), card(901)])));
  const jobs = await provider.fetch(entry(), ctx);
  assert.equal(jobs.length, INDEX_PAGE_SIZE + 2);
  assert.equal(calls.length, 2);
  for (const c of calls) {
    assert.equal(c.url, INDEX_ENDPOINT);
    assert.equal(c.opts.method, 'POST');
    assert.equal(c.opts.redirect, 'error');
    assert.equal(c.opts.headers['Content-Type'], 'application/json');
  }
  assert.equal(calls[0].body.params.arguments.cursor, undefined);
  assert.equal(calls[1].body.params.arguments.cursor, 'c2');
  assert.equal(calls[1].body.params.arguments.query, 'engineer*', 'later pages keep the same arguments');
  assert.equal(sleeps.length, 1, 'one gap, before the second request only');
  assert.deepEqual(jobs.indexRead, { builtAt: BUILT, stop: 'complete', reason: null, requests: 2, sent: 1, answered: 1, searches: [{ done: true, cursor: null }] });
  assert.ok(!Object.keys(jobs).includes('indexRead'));
});

test('the page ceiling holds when the server keeps handing out cursors', async () => {
  let page = 0;
  const { ctx, calls } = stubCtx(() => answer(fullPage(++page * 100), { next: `c${page}` }));
  const jobs = await provider.fetch(entry(), ctx);
  assert.equal(calls.length, INDEX_MAX_PAGES_PER_SEARCH);
  assert.equal(jobs.indexRead.stop, 'page-cap');
});

test('the request ceiling holds over many searches', async () => {
  let page = 0;
  const searches = Array.from({ length: 10 }, (_, i) => ({ query: `word${i}`, first_seen_since: SINCE, limit: 50 }));
  const { ctx, calls } = stubCtx(() => answer(fullPage(++page * 100), { next: `c${page}` }));
  const jobs = await provider.fetch(entry(searches), ctx);
  assert.equal(calls.length, INDEX_MAX_REQUESTS);
  assert.equal(jobs.indexRead.stop, 'request-cap');
});

test('a probe (ctx.maxPages: 1) makes exactly one request and sees errors unwrapped', async () => {
  const { ctx, calls } = stubCtx(() => answer(fullPage(0), { next: 'c2' }));
  await provider.fetch(entry(), { ...ctx, maxPages: 1 });
  assert.equal(calls.length, 1);
  const boom = new Error('budget');
  const failing = stubCtx(() => { throw boom; });
  await assert.rejects(provider.fetch(entry(), { ...failing.ctx, maxPages: 1 }), (err) => err === boom);
});

test('429 with a short Retry-After waits that long and retries once', async () => {
  const { ctx, calls, sleeps } = stubCtx(({ n }) => {
    if (n === 1) throw httpError(429, '3');
    return answer([card(1)]);
  });
  const jobs = await provider.fetch(entry(), ctx);
  assert.equal(jobs.length, 1);
  assert.equal(calls.length, 2);
  assert.deepEqual(sleeps, [3000]);
});

test('429 with a long Retry-After (the daily cap) gives up at once', async () => {
  const { ctx, calls, sleeps } = stubCtx(() => { throw httpError(429, '43200'); });
  await assert.rejects(provider.fetch(entry(), ctx), (err) => err.indexReason === 'rate limited, retry after 43200 s');
  assert.equal(calls.length, 1);
  assert.deepEqual(sleeps, []);
});

test('a failure after some pages keeps them and says why it stopped', async () => {
  const { ctx } = stubCtx(({ n }) => {
    if (n === 1) return answer(fullPage(0), { next: 'c2' });
    throw httpError(429, '600');
  });
  const jobs = await provider.fetch(entry(), ctx);
  assert.equal(jobs.length, INDEX_PAGE_SIZE);
  assert.equal(jobs.indexRead.stop, 'rate-limited');
  assert.match(jobs.indexRead.reason, /rate limited/);
});

test('server down: a 5xx with no Retry-After ends the read at once, for the caller to report', async () => {
  const { ctx, calls, sleeps } = stubCtx(() => { throw httpError(503); });
  await assert.rejects(provider.fetch(entry(), ctx), /HTTP 503/);
  assert.equal(calls.length, 1, 'no quick retry on a 5xx');
  assert.deepEqual(sleeps, []);
  const malformed = stubCtx(() => ({ hello: 'world' }));
  await assert.rejects(provider.fetch(entry(), malformed.ctx), /unexpected response/);
  assert.equal(indexUnavailableLine('timed out'), '⚠️  career-ops Map: not reachable (timed out); this scan used your other sources.');
  assert.equal(indexUnavailableLine('HTTP 503', 'answered'), '⚠️  career-ops Map: not available right now (HTTP 503); this scan used your other sources.');
  assert.equal(indexUnavailableLine('paused for now', 'paused'), '⚠️  career-ops Map: paused for now; this scan used your other sources.');
  // "not reachable" only when no reply came back.
  assert.equal(indexFailureKind(Object.assign(new Error('x'), { status: 429 })), 'busy');
  assert.equal(indexFailureKind(Object.assign(new Error('career-ops index: Something else.'), { indexRefused: true })), 'answered');
  assert.equal(indexFailureKind(new Error('career-ops index: server error -32000: busy')), 'answered');
  assert.equal(indexFailureKind(new SyntaxError('Unexpected token')), 'answered');
  assert.equal(indexFailureKind(Object.assign(new Error('career-ops index: paused'), { indexStop: 'paused' })), 'paused');
  assert.equal(indexFailureKind(new TypeError('fetch failed')), 'unreached');
  assert.equal(indexFailureKind(Object.assign(new Error('timed out'), { timedOut: true })), 'unreached');
  assert.equal(indexPartialLine('HTTP 500', 3), '⚠️  career-ops Map: stopped early (HTTP 500); kept the 3 offer(s) it had read.');
  for (const line of [indexUnavailableLine('x'), indexUnavailableLine('x', 'busy'), indexUnavailableLine('x', 'answered'), indexUnavailableLine('x', 'paused')]) {
    assert.doesNotMatch(line, /portals|career-ops index/, line);
  }
});

test('a busy Map says when to try again, in minutes or hours rounded up, and never in seconds', () => {
  const nothing = (retryAfter) => indexUnavailableLine('rate limited, retry after 600 s', 'busy', { retryAfter });
  const head = '⚠️  career-ops Map: busy right now; this scan used your other sources. Try again in';
  for (const [value, wait] of [
    ['600', 'about 10 minutes'], [600, 'about 10 minutes'], ['601', 'about 11 minutes'], ['45', 'about 1 minute'], ['60', 'about 1 minute'],
    ['3600', 'about 60 minutes'], ['3601', 'about 2 hours'], ['10800', 'about 3 hours'], ['43200', 'about 12 hours'],
    [undefined, 'a few minutes'], [null, 'a few minutes'], ['', 'a few minutes'], ['0', 'a few minutes'], ['-5', 'a few minutes'],
    ['soon', 'a few minutes'], ['Thu, 17 Dec 2026 20:00:00 GMT', 'a few minutes'],
  ]) assert.equal(nothing(value), `${head} ${wait}.`, String(value));

  const kept = (found, opts) => indexPartialLine('rate limited, retry after 600 s', found, { busy: true, ...opts });
  assert.equal(kept(3, { continues: true }), '⚠️  career-ops Map: busy right now; kept the 3 offers it had read. The next scan will look for the rest.');
  assert.equal(kept(1, { continues: true }), '⚠️  career-ops Map: busy right now; kept the 1 offer it had read. The next scan will look for the rest.');
  assert.equal(kept(3), '⚠️  career-ops Map: busy right now; kept the 3 offers it had read.');
  assert.equal(kept(0, { retryAfter: '600' }), `${head} about 10 minutes.`, 'nothing read, though the Map answered');
});

test('with the Map as the only source, the line says so instead of naming others', () => {
  const only = ' It is your only source, so this scan found nothing new.';
  const line = (reason, kind, retryAfter) => indexUnavailableLine(reason, kind, { retryAfter, onlySource: true });
  assert.equal(line('busy right now', 'busy'), `⚠️  career-ops Map: busy right now.${only} Try again in a few minutes.`);
  assert.equal(line('x', 'busy', '600'), `⚠️  career-ops Map: busy right now.${only} Try again in about 10 minutes.`);
  assert.equal(line('x', 'busy', '10800'), `⚠️  career-ops Map: busy right now.${only} Try again in about 3 hours.`);
  assert.equal(line('paused for now', 'paused'), `⚠️  career-ops Map: paused for now.${only}`);
  assert.equal(line('HTTP 503', 'answered'), `⚠️  career-ops Map: not available right now (HTTP 503).${only}`);
  assert.equal(line('timed out', 'unreached'), `⚠️  career-ops Map: not reachable (timed out).${only}`);
  const none = (opts) => indexPartialLine('busy right now', 0, { busy: true, onlySource: true, ...opts });
  assert.equal(none({}), line('busy right now', 'busy'));
  // Offers --verify set aside before can still come in on this scan: then it did find something.
  assert.doesNotMatch(none({ foundNew: true }), /nothing new/);
  assert.match(indexPartialLine('x', 3, { busy: true, onlySource: true }), /kept the 3 offers it had read\.$/);
});

test('the next scan continues only when every search kept its place in the stored state', () => {
  const now = Date.parse('2026-12-02T00:00:00Z');
  const planned = ['a', 'b', 'c'].map((query) => ({ query, first_seen_since: SINCE, limit: 50 }));
  const resumed = [null, null, { cursor: 'c-stored' }];
  const outcome = [{ done: true, cursor: null }, { done: false, cursor: 'b-2' }, { done: false, cursor: 'c-stored' }];
  const save = (o) => nextIndexProgress(planned, o, BUILT, null);
  const continues = (o, stored) => indexReadContinues(planned, resumed, o, BUILT, stored, now);
  assert.equal(continues(outcome, save(outcome)), true);
  assert.equal(continues([outcome[0], { done: false, cursor: null }, outcome[2]], save([outcome[0], { done: false, cursor: null }, outcome[2]])), true, 'a search not reached starts at its own bound');
  assert.equal(continues(outcome, null), false, 'nothing stored');
  assert.equal(continues(outcome, {}), false);
  const lost = [outcome[0], outcome[1], { done: false, cursor: null }];
  assert.equal(continues(lost, save(lost)), false, 'the Map refused the stored cursor and was busy before giving another');
  const stored = save(outcome);
  delete stored[indexSearchKey(planned[1])].cursor;
  assert.equal(continues(outcome, stored), false, 'a cursor that did not survive the file');
  assert.equal(indexReadContinues(planned, resumed, outcome, BUILT, save(outcome), Date.parse('2026-11-30T00:00:00Z')), false, 'a catalog dated after this clock: the bound is not trusted');
});

test('a 5xx with a short Retry-After waits that long and retries once; a long one gives up', async () => {
  const short = stubCtx(({ n }) => {
    if (n === 1) throw httpError(503, '4');
    return answer([card(1)]);
  });
  const jobs = await provider.fetch(entry(), short.ctx);
  assert.equal(jobs.length, 1);
  assert.equal(short.calls.length, 2);
  assert.deepEqual(short.sleeps, [4000]);
  const twice = stubCtx(() => { throw httpError(503, '4'); });
  await assert.rejects(provider.fetch(entry(), twice.ctx), (err) => err.indexReason === 'HTTP 503, retry after 4 s');
  assert.equal(twice.calls.length, 2, 'one retry, not two');
  const long = stubCtx(() => { throw httpError(502, '120'); });
  await assert.rejects(provider.fetch(entry(), long.ctx), (err) => err.indexReason === 'HTTP 502, retry after 120 s');
  assert.equal(long.calls.length, 1);
  assert.deepEqual(long.sleeps, []);
});

test('a 5xx after some pages keeps them and says why it stopped', async () => {
  const { ctx, calls } = stubCtx(({ n }) => {
    if (n === 1) return answer(fullPage(0), { next: 'c2' });
    throw httpError(500);
  });
  const jobs = await provider.fetch(entry(), ctx);
  assert.equal(calls.length, 2);
  assert.equal(jobs.length, INDEX_PAGE_SIZE);
  assert.equal(jobs.indexRead.stop, 'fetch-error');
  assert.equal(jobs.indexRead.reason, 'HTTP 500');
});

test('an isError tool result ends the whole read at once: no retry, no later search, what was read is kept', async () => {
  const refused = { jsonrpc: '2.0', id: 1, result: { isError: true, content: [{ type: 'text', text: 'x' }], structuredContent: { error: 'This search is not valid.' } } };
  const searches = [{ query: 'a', first_seen_since: SINCE, limit: 50 }, { query: 'b', first_seen_since: SINCE, limit: 50 }];
  const { ctx, calls, sleeps } = stubCtx(({ n }) => (n === 1 ? answer([card(1)]) : refused));
  const jobs = await provider.fetch(entry(searches), ctx);
  assert.equal(calls.length, 2, 'the second search is refused and nothing follows it');
  assert.equal(jobs.length, 1);
  assert.equal(jobs.indexRead.stop, 'fetch-error');
  assert.equal(jobs.indexRead.reason, 'This search is not valid.');
  assert.deepEqual(sleeps, [1100], 'only the pacing gap: no retry wait');
  const first = stubCtx(() => refused);
  await assert.rejects(provider.fetch(entry(searches), first.ctx), /not valid/);
  assert.equal(first.calls.length, 1);
});

// The server's answer when its catalog is busy: HTTP 200, isError, no Retry-After.
const BUSY = { jsonrpc: '2.0', id: 1, result: { isError: true, content: [{ type: 'text', text: 'x' }], structuredContent: { error: 'The catalog is not available right now.', next_step: 'Try again in a minute.' } } };

test('a busy answer (isError) gets one retry per scan, after a wait, with the same request', async () => {
  const searches = ['a', 'b'].map((query) => ({ query, first_seen_since: SINCE, limit: 50 }));
  const { ctx, calls, sleeps } = stubCtx(({ n }) => (n === 2 ? BUSY : answer([card(n)])));
  const jobs = await provider.fetch({ ...entry(searches), indexResume: [null, { cursor: 'b-stored', builtAt: BUILT }] }, ctx);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls.slice(1).map((c) => c.body.params.arguments.cursor), ['b-stored', 'b-stored'], 'a busy answer does not drop the cursor');
  assert.deepEqual(sleeps, [1100, INDEX_BUSY_RETRY_MS, 1100]);
  assert.equal(jobs.length, 2);
  assert.equal(jobs.indexRead.stop, 'complete');
});

test('a Map that stays busy ends the read: no search counts as empty, no cursor and no bound moves', async () => {
  const searches = ['a', 'b', 'c'].map((query) => ({ query, first_seen_since: SINCE, limit: 50 }));
  const indexResume = [null, { cursor: 'b-stored', builtAt: BUILT }, { cursor: 'c-stored', builtAt: BUILT }];
  const { ctx, calls } = stubCtx(({ n }) => (n === 1 ? answer(fullPage(0), { next: 'a-2' }) : BUSY));
  const jobs = await provider.fetch({ ...entry(searches), indexResume }, ctx);
  assert.equal(calls.length, 3, 'one retry, not two');
  assert.equal(jobs.length, INDEX_PAGE_SIZE);
  assert.equal(jobs.indexRead.stop, 'busy');
  assert.equal(jobs.indexRead.reason, 'busy right now');
  assert.deepEqual(jobs.indexRead.searches, ['a-2', 'b-stored', 'c-stored'].map((cursor) => ({ done: false, cursor })));
  const saved = nextIndexProgress(searches, jobs.indexRead.searches, jobs.indexRead.builtAt, null);
  assert.ok(Object.values(saved).every((s) => s.since === SINCE));
  // Nothing read at all: the caller gets the failure, and stores nothing.
  const down = stubCtx(() => BUSY);
  await assert.rejects(provider.fetch(entry(searches), down.ctx), (err) => indexFailureKind(err) === 'busy' && describeIndexFailure(err) === 'busy right now');
  assert.equal(down.calls.length, 2);
  // A probe sees the answer as it came.
  const probe = stubCtx(() => BUSY);
  await assert.rejects(provider.fetch(entry(searches), { ...probe.ctx, maxPages: 1 }), /not available right now/);
  assert.equal(probe.calls.length, 1);
});

test('the retry of a busy answer stays inside the request ceiling', async () => {
  const searches = Array.from({ length: INDEX_MAX_REQUESTS }, (_, i) => ({ query: `word${i}`, first_seen_since: SINCE, limit: 50 }));
  for (const busyAt of [2, INDEX_MAX_REQUESTS]) {
    const { ctx, calls } = stubCtx(({ n }) => (n === busyAt ? BUSY : answer([card(n)])));
    const jobs = await provider.fetch(entry(searches), ctx);
    assert.equal(calls.length, INDEX_MAX_REQUESTS);
    assert.deepEqual(jobs.indexRead.searches.at(-1), { done: false, cursor: null }, 'the search left out is not called read');
    assert.equal(jobs.indexRead.stop, busyAt === 2 ? 'request-cap' : 'busy');
  }
});

test('a paused Map ends the read in one request and says so, without the shape error', async () => {
  // The server's off switch: HTTP 200, no isError, structuredContent { paused: true }, no postings.
  const next = 'This server is paused. Do not call it again in this run; carry on with your other sources.';
  const paused = { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: next }], structuredContent: { paused: true, since: '2026-12-16T08:00:00Z', next_step: next } } };
  const searches = [{ query: 'a', first_seen_since: SINCE, limit: 50 }, { query: 'b', first_seen_since: SINCE, limit: 50 }];
  const first = stubCtx(() => paused);
  await assert.rejects(provider.fetch(entry(searches), first.ctx), (err) => describeIndexFailure(err) === 'paused for now');
  assert.equal(first.calls.length, 1, 'nothing after the pause');
  const later = stubCtx(({ n }) => (n === 1 ? answer([card(1)]) : paused));
  const jobs = await provider.fetch(entry(searches), later.ctx);
  assert.equal(later.calls.length, 2);
  assert.equal(jobs.length, 1, 'what was read before the pause is kept');
  assert.equal(jobs.indexRead.stop, 'paused');
  assert.equal(jobs.indexRead.reason, 'paused for now');
});

test('a failure with no response is still retried once, a second apart', async () => {
  const { ctx, calls, sleeps } = stubCtx(({ n }) => {
    if (n === 1) throw new TypeError('fetch failed');
    return answer([card(1)]);
  });
  const jobs = await provider.fetch(entry(), ctx);
  assert.equal(jobs.length, 1);
  assert.equal(calls.length, 2);
  assert.deepEqual(sleeps, [1000]);
});

test('indexStartDelayMs: a spread only for a scan the scheduled-scan worker started', () => {
  assert.equal(indexStartDelayMs({ env: {}, random: () => 0.5 }), 0, 'a scan run by hand never waits');
  assert.equal(indexStartDelayMs({ env: { CAREER_OPS_SCAN_TRIGGER: 'manual' }, random: () => 0.5 }), 0);
  const scheduled = { CAREER_OPS_SCAN_TRIGGER: 'schedule' };
  assert.equal(indexStartDelayMs({ env: scheduled, random: () => 0 }), 0);
  assert.equal(indexStartDelayMs({ env: scheduled, random: () => 0.5 }), INDEX_SCHEDULED_SPREAD_MS / 2);
  assert.ok(indexStartDelayMs({ env: scheduled, random: () => 0.999999 }) < INDEX_SCHEDULED_SPREAD_MS);
  assert.equal(INDEX_SCHEDULED_SPREAD_MS, 10 * 60_000);
  // The worker's time limit: the wait takes at most half of it.
  const fiveMinutes = { ...scheduled, CAREER_OPS_SCAN_TIMEOUT_MS: String(5 * 60_000) };
  assert.ok(indexStartDelayMs({ env: fiveMinutes, random: () => 0.999999 }) < 2.5 * 60_000);
  assert.equal(indexStartDelayMs({ env: fiveMinutes, random: () => 0.5 }), 75_000);
  const long = { ...scheduled, CAREER_OPS_SCAN_TIMEOUT_MS: String(25 * 60_000) };
  assert.equal(indexStartDelayMs({ env: long, random: () => 0.5 }), INDEX_SCHEDULED_SPREAD_MS / 2, 'a long limit keeps the full spread');
  assert.equal(indexStartDelayMs({ env: { ...scheduled, CAREER_OPS_SCAN_TIMEOUT_MS: 'soon' }, random: () => 0.5 }), INDEX_SCHEDULED_SPREAD_MS / 2);
});

test('fetch waits until indexNotBefore before its first request, and not at all without it', async () => {
  const { ctx, calls, sleeps } = stubCtx(() => answer([card(1)]));
  const order = [];
  const tracked = { ...ctx, sleep: async (ms) => { order.push('sleep'); sleeps.push(ms); },
    fetchJson: async (url, opts) => { order.push('request'); return ctx.fetchJson(url, opts); } };
  await provider.fetch({ ...entry(), indexNotBefore: Date.now() + 5_000 }, tracked);
  assert.deepEqual(order, ['sleep', 'request']);
  assert.ok(sleeps[0] > 4_000 && sleeps[0] <= 5_000, `waited ${sleeps[0]} ms`);
  assert.equal(calls.length, 1);
  const past = stubCtx(() => answer([card(1)]));
  await provider.fetch({ ...entry(), indexNotBefore: Date.now() - 1_000 }, past.ctx);
  assert.deepEqual(past.sleeps, [], 'a time already passed does not wait');
});

// ── switch and consent ──────────────────────────────────────────────

test('the default lives in one constant and is ask', () => {
  assert.equal(INDEX_DEFAULT, 'ask');
  assert.deepEqual(resolveIndexSetting({}), { setting: 'ask', explicit: false, warning: null });
  assert.equal(resolveIndexSetting({ index: 'on' }).setting, 'on');
  assert.equal(resolveIndexSetting({ index: 'ASK' }).setting, 'ask');
  assert.equal(resolveIndexSetting({ index: true }).setting, 'on');
  assert.equal(resolveIndexSetting({ index: false }).setting, 'off');
  const bad = resolveIndexSetting({ index: 'maybe' });
  assert.equal(bad.setting, 'off');
  assert.match(bad.warning, /on, off or ask/);
});

test('decideIndexUse: the config wins over the stored answer; ask asks only with a terminal and no answer', () => {
  assert.deepEqual(decideIndexUse({ setting: 'on', stored: 'no', interactive: false }).use, true);
  assert.deepEqual(decideIndexUse({ setting: 'off', stored: 'yes', interactive: true }).use, false);
  assert.equal(decideIndexUse({ setting: 'off', stored: null, interactive: true }).ask, false);
  assert.equal(decideIndexUse({ setting: 'ask', stored: 'yes', interactive: false }).use, true);
  assert.equal(decideIndexUse({ setting: 'ask', stored: 'no', interactive: true }).use, false);
  assert.deepEqual(decideIndexUse({ setting: 'ask', stored: null, interactive: true }), { use: false, ask: true, why: 'ask' });
  const noTty = decideIndexUse({ setting: 'ask', stored: null, interactive: false });
  assert.equal(noTty.use, false);
  assert.equal(noTty.ask, false);
});

test('the three lines are word for word and use the same name as the question', () => {
  assert.equal(INDEX_ON_LINE, 'career-ops Map on. To turn it off, run `node scan.mjs --index-consent no` or set `index: off` in portals.yml.');
  assert.equal(INDEX_OFF_LINE, 'career-ops Map off. To turn it on later, tell your agent "use the career-ops Map" or run `node scan.mjs --index-consent yes`.');
  assert.equal(INDEX_UNASKED_LINE, 'career-ops Map: not asked (no terminal), so this scan searched your other sources. To search it too, run `node scan.mjs --index-consent yes`; `node scan.mjs --index-consent no` stops this line.');
  assert.equal(INDEX_UNASKED_ALONE_LINE, 'career-ops Map: not asked (no terminal), so this scan searched only the companies you track. To search it too, run `node scan.mjs --index-consent yes`; `node scan.mjs --index-consent no` stops this line.');
  assert.equal(indexAnswerLine('yes'), INDEX_ON_LINE);
  assert.equal(indexAnswerLine('no'), INDEX_OFF_LINE);
  for (const line of [INDEX_CONSENT_QUESTION, INDEX_ON_LINE, INDEX_OFF_LINE, INDEX_UNASKED_LINE]) {
    assert.match(line, /career-ops Map/);
    assert.doesNotMatch(line, /shared map|career-ops index/i);
  }
});

test('modes/scan.md and AGENTS.md ask the same question, with no default, before any yes', () => {
  assert.equal(INDEX_CONSENT_QUESTION, `${INDEX_CHAT_QUESTION} [Y/n] `, 'the chat question is the terminal one without [Y/n]');
  const doc = (name) => readFileSync(new URL(`../../${name}`, import.meta.url), 'utf-8');
  for (const name of ['modes/scan.md', 'AGENTS.md']) {
    const text = doc(name);
    assert.ok(text.includes(`"${INDEX_CHAT_QUESTION}"`), `${name} asks the question`);
    assert.match(text, /naming the Map is not a yes/i, name);
    assert.ok(text.includes('Never call the career-ops Map server yourself (curl, fetch, any HTTP client).'), name);
    assert.doesNotMatch(text, /\d[\d,]* (more )?(employers|job boards)/, `${name} gives no figure: an installed copy would keep a stale one`);
  }
  const mode = doc('modes/scan.md');
  // AGENTS.md shares a 32 KiB budget with web/AGENTS.md, so who calls the server is said here only.
  assert.ok(mode.includes('In career-ops, only `scan.mjs` searches it and `doctor.mjs` checks its status, both only after the user\'s yes.'));
  assert.ok(mode.includes(`word for word: "${INDEX_CHAT_QUESTION}"`));
  assert.ok(mode.includes('never answer for the user'));
  assert.ok(mode.includes('"use the career-ops Map"'));
  assert.ok(mode.includes('`node scan.mjs --index-consent yes`'));
  assert.ok(mode.includes('`node scan.mjs --index-consent no`'));
  assert.ok(mode.includes('it adds jobs from the job boards on the career-ops Map'));
});

test('no text the Map prints or asks has an em dash', () => {
  for (const line of [INDEX_CHAT_QUESTION, INDEX_CONSENT_QUESTION, INDEX_ON_LINE, INDEX_OFF_LINE, INDEX_UNASKED_LINE]) {
    assert.doesNotMatch(line, /\u2014/);
  }
});

test('--index-consent takes yes or no only', () => {
  assert.deepEqual(parseConsentFlag('yes'), { answer: 'yes' });
  assert.deepEqual(parseConsentFlag(' NO '), { answer: 'no' });
  for (const bad of ['y', 'n', '', 'true', undefined]) assert.ok('error' in parseConsentFlag(bad), String(bad));
});

test('the question is word for word, and Enter is yes', () => {
  assert.equal(INDEX_CONSENT_QUESTION, 'Search the career-ops Map too? Only your search filters are sent, never your CV. [Y/n] ');
  assert.equal(parseConsentAnswer(''), 'yes');
  assert.equal(parseConsentAnswer('  '), 'yes');
  assert.equal(parseConsentAnswer('Y'), 'yes');
  assert.equal(parseConsentAnswer('yes'), 'yes');
  assert.equal(parseConsentAnswer('n'), 'no');
  assert.equal(parseConsentAnswer('No'), 'no');
  assert.equal(parseConsentAnswer('whatever'), 'no');
});

async function ask(typed) {
  const input = new PassThrough();
  const output = new PassThrough();
  let shown = '';
  output.on('data', (d) => { shown += d; });
  const pending = askIndexConsent({ input, output });
  if (typed === null) input.end(); else input.write(typed);
  return { answer: await pending, shown };
}

test('askIndexConsent: prints the question, reads one line; closed input is a no', async () => {
  assert.deepEqual(await ask('\n'), { answer: 'yes', shown: INDEX_CONSENT_QUESTION });
  assert.equal((await ask('y\n')).answer, 'yes');
  assert.equal((await ask('n\n')).answer, 'no');
  assert.equal((await ask(null)).answer, 'no');
});

function dataRoot() {
  return mkdtempSync(join(tmpdir(), 'co-index-state-'));
}

test('settleIndexUse asks once, stores yes, and does not ask again', async () => {
  const root = dataRoot();
  try {
    let asked = 0;
    const askYes = async () => { asked++; return 'yes'; };
    const first = await settleIndexUse({ setting: 'ask', dataRoot: root, interactive: true, ask: askYes });
    assert.deepEqual(first, { use: true, asked: true, why: 'you said yes' });
    assert.equal(readIndexState(root).consent, 'yes');
    const second = await settleIndexUse({ setting: 'ask', dataRoot: root, interactive: true, ask: askYes });
    assert.equal(second.use, true);
    assert.equal(second.asked, false);
    assert.equal(asked, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('settleIndexUse stores no, and a no is never asked again', async () => {
  const root = dataRoot();
  try {
    let asked = 0;
    const askNo = async () => { asked++; return 'no'; };
    assert.equal((await settleIndexUse({ setting: 'ask', dataRoot: root, interactive: true, ask: askNo })).use, false);
    assert.equal((await settleIndexUse({ setting: 'ask', dataRoot: root, interactive: true, ask: askNo })).use, false);
    assert.equal(asked, 1);
    assert.equal(readIndexState(root).consent, 'no');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('settleIndexUse with Enter (the prompt default) is a yes', async () => {
  const root = dataRoot();
  try {
    const input = new PassThrough();
    const output = new PassThrough();
    output.resume();
    const pending = settleIndexUse({ setting: 'ask', dataRoot: root, interactive: true, ask: () => askIndexConsent({ input, output }) });
    input.write('\n');
    assert.equal((await pending).use, true);
    assert.equal(readIndexState(root).consent, 'yes');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('canAskOnTerminal: stdin, stdout and stderr all on a terminal, no --json, no CI', () => {
  const tty = { isTTY: true };
  const all = { stdin: tty, stdout: tty, stderr: tty, env: {} };
  assert.equal(canAskOnTerminal(all), true);
  // The question goes to stderr: sent to a file, nobody reads it.
  assert.equal(canAskOnTerminal({ ...all, stderr: {} }), false);
  assert.equal(canAskOnTerminal({ ...all, stdout: {} }), false);
  assert.equal(canAskOnTerminal({ ...all, stdin: {} }), false);
  assert.equal(canAskOnTerminal({ ...all, json: true }), false);
  assert.equal(canAskOnTerminal({ ...all, env: { CI: 'true' } }), false);
});

test('describeIndexFailure never passes control characters on to the terminal', () => {
  const line = describeIndexFailure(new Error('career-ops index: bad\u001b[2J\u0007 news\r\nover\u009b1m here'));
  assert.equal(line, 'bad [2J news over 1m here');
  assert.equal(describeIndexFailure(new Error('\u001b\u0007')), 'unknown error');
});

test('settleIndexUse without a terminal neither asks, sends nor stores', async () => {
  const root = dataRoot();
  try {
    const result = await settleIndexUse({ setting: 'ask', dataRoot: root, interactive: false, ask: async () => assert.fail('asked') });
    assert.equal(result.use, false);
    assert.ok(!existsSync(join(root, 'data', '.career-ops-index.json')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('settleIndexUse: on/off in the config win over the stored answer, and the default asks once on a terminal', async () => {
  const root = dataRoot();
  try {
    const never = async () => assert.fail('asked');
    await writeIndexState(root, { consent: 'yes' });
    assert.equal((await settleIndexUse({ setting: 'off', dataRoot: root, interactive: true, ask: never })).use, false);
    await writeIndexState(root, { consent: 'no' });
    assert.equal((await settleIndexUse({ setting: 'on', dataRoot: root, interactive: true, ask: never })).use, true);
    const fresh = dataRoot();
    try {
      const { setting } = resolveIndexSetting({});
      assert.equal((await settleIndexUse({ setting, dataRoot: fresh, interactive: false, ask: never })).use, false, 'no terminal: never asks');
      let asked = 0;
      const yes = async () => { asked += 1; return 'yes'; };
      assert.equal((await settleIndexUse({ setting, dataRoot: fresh, interactive: true, ask: yes })).use, true);
      assert.equal((await settleIndexUse({ setting, dataRoot: fresh, interactive: true, ask: never })).use, true, 'the stored yes, not asked again');
      assert.equal(asked, 1);
    } finally {
      rmSync(fresh, { recursive: true, force: true });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('settleIndexUse under --dry-run asks but stores nothing', async () => {
  const root = dataRoot();
  try {
    assert.equal((await settleIndexUse({ setting: 'ask', dataRoot: root, interactive: true, dryRun: true, ask: async () => 'yes' })).use, true);
    assert.equal(readIndexState(root).consent, null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('state file: merged writes, broken file read as empty, watermark drives first_seen_since', async () => {
  const root = dataRoot();
  try {
    await writeIndexState(root, { consent: 'yes', consentAt: '2026-12-01T10:00:00.000Z' });
    await writeIndexState(root, { lastBuiltAt: BUILT });
    const raw = JSON.parse(readFileSync(join(root, 'data', '.career-ops-index.json'), 'utf-8'));
    assert.deepEqual(raw, { consent: 'yes', consent_at: '2026-12-01T10:00:00.000Z', last_catalog_built_at: BUILT });
    assert.equal(resolveFirstSeenSince(readIndexState(root).lastBuiltAt, Date.parse('2026-12-02T00:00:00Z')), BUILT);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  const now = Date.parse('2026-12-01T12:00:00Z');
  assert.equal(resolveFirstSeenSince(null, now), '2026-11-24T12:00:00Z');
  assert.equal(resolveFirstSeenSince('2027-01-01T00:00:00Z', now), '2026-11-24T12:00:00Z', 'a future watermark is ignored');
});

test('state file: a save never replaces a file it cannot read; a missing or empty one it does', async () => {
  const root = dataRoot();
  const file = indexStatePath(root);
  const save = () => writeIndexState(root, { searches: { k: { since: BUILT } } });
  const refused = (why) => (err) => err.message.startsWith(`${file} ${why}, so it was left as it is. Fix or delete it (`);
  try {
    await writeIndexState(root, { consent: 'no' });
    const cutShort = readFileSync(file, 'utf-8').trim().slice(0, -1);
    for (const [text, why] of [[cutShort, 'is not valid JSON'], ['["no"]', 'is not a JSON object'], ['null', 'is not a JSON object']]) {
      writeFileSync(file, text);
      assert.equal(readIndexState(root).consent, null, 'an unreadable answer is no answer');
      await assert.rejects(save(), refused(why));
      await assert.rejects(writeIndexState(root, { consent: 'yes' }), refused(why));
      assert.equal(readFileSync(file, 'utf-8'), text);
      assert.deepEqual(readdirSync(join(root, 'data')), ['.career-ops-index.json'], 'no lock or temporary file left');
    }
    // An answer typed at the question counts for this scan, and is not called saved.
    const typed = await settleIndexUse({ setting: 'ask', dataRoot: root, interactive: true, ask: async () => 'yes' });
    assert.equal(typed.use, true);
    assert.ok(refused('is not a JSON object')({ message: typed.saveError }), typed.saveError);

    for (const text of ['', '\n']) {
      writeFileSync(file, text);
      await save();
      assert.deepEqual(readIndexState(root).searches, { k: { since: BUILT } });
    }

    // Some Windows editors start a file with a byte order mark.
    writeFileSync(file, '\uFEFF{"consent":"no"}');
    await save();
    assert.equal(readIndexState(root).consent, 'no');

    rmSync(file);
    mkdirSync(file);
    assert.equal(readIndexState(root).consent, null);
    await assert.rejects(save(), /\.career-ops-index\.json could not be read \(E[A-Z]+\), so it was left as it is\. Check that it is a file you can open, then try again$/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('state file: a no is saved over a file that cannot be read, and that file is kept', async () => {
  const yes = `{"consent":"yes","last_catalog_built_at":"${BUILT}"`;
  for (const say of [
    async (root) => writeIndexState(root, { consent: 'no' }),
    async (root) => (await settleIndexUse({ setting: 'ask', dataRoot: root, interactive: true, ask: async () => 'no' })).setAside,
  ]) {
    const root = dataRoot();
    const file = indexStatePath(root);
    try {
      mkdirSync(join(root, 'data'), { recursive: true });
      writeFileSync(file, yes);
      const kept = await say(root);
      assert.equal(readIndexState(root).consent, 'no');
      assert.ok(kept?.startsWith(`${file}.bak-`), String(kept));
      assert.equal(readFileSync(kept, 'utf-8'), yes);
      assert.equal(readdirSync(join(root, 'data')).length, 2, 'the new file and the kept one, no lock or temporary file');
      assert.equal(await writeIndexState(root, { consent: 'no' }), null, 'nothing to keep the next time');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('state file: a no is refused when the unreadable file cannot be kept or replaced, and nothing is moved', async (t) => {
  const yes = '{"consent":"yes"';
  const NOW = 1_800_000_000_000;
  const root = dataRoot();
  const file = indexStatePath(root);
  const data = join(root, 'data');
  const sayNo = () => writeIndexState(root, { consent: 'no' });
  // One node:fs call fails for the state file; the module's own import sees it.
  const failing = async (name, isIt, code, run) => {
    const real = fs[name];
    const mocked = t.mock.method(fs, name, (...args) => {
      if (!isIt(...args)) return real(...args);
      assert.equal(readFileSync(file, 'utf-8'), yes, 'the state file is there all along');
      throw Object.assign(new Error(`${code}: made up`), { code });
    });
    syncBuiltinESMExports();
    try { await run(); } finally { mocked.mock.restore(); syncBuiltinESMExports(); }
  };
  try {
    // A folder in the file's place, with something in it.
    mkdirSync(file, { recursive: true });
    writeFileSync(join(file, 'mine.txt'), 'mine');
    await assert.rejects(sayNo(), /could not be read \(\w+\), so it was left as it is\. Check that it is a file you can open/);
    assert.equal(readFileSync(join(file, 'mine.txt'), 'utf-8'), 'mine');
    assert.deepEqual(readdirSync(data), ['.career-ops-index.json']);
    rmSync(file, { recursive: true });

    writeFileSync(file, yes);
    // A disk without hard links.
    await failing('linkSync', (from) => from === file, 'ENOTSUP', () => assert.rejects(sayNo(), /is not valid JSON, so it was left as it is/));
    assert.deepEqual(readdirSync(data), ['.career-ops-index.json']);
    assert.equal(readFileSync(file, 'utf-8'), yes);

    // The new file cannot be put in place.
    const refusedRename = () => failing('renameSync', (_, to) => to === file, 'EIO', () => assert.rejects(sayNo(), /EIO/));
    // Removing the second name fails too, as on Windows while a program holds the file: still the first error.
    await failing('rmSync', (name) => String(name).includes('.bak-'), 'EPERM', refusedRename);
    for (const name of readdirSync(data)) if (name.includes('.bak-')) rmSync(join(data, name));
    await refusedRename();
    assert.equal(readFileSync(file, 'utf-8'), yes);
    assert.ok(!readdirSync(data).some((name) => name.includes('.bak-')), 'no second name left');

    // An earlier kept file already has the name.
    const earlier = `${file}.bak-${NOW}`;
    writeFileSync(earlier, 'earlier');
    const clock = t.mock.method(Date, 'now', () => NOW);
    await assert.rejects(sayNo(), /is not valid JSON, so it was left as it is/);
    clock.mock.restore();
    assert.equal(readFileSync(earlier, 'utf-8'), 'earlier');
    assert.equal(readFileSync(file, 'utf-8'), yes);

    assert.equal(readFileSync(await sayNo(), 'utf-8'), yes, 'and the next try goes through');
    assert.equal(readIndexState(root).consent, 'no');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('state file: a no it may not read is still there after a save', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
  const root = dataRoot();
  const file = indexStatePath(root);
  try {
    await writeIndexState(root, { consent: 'no' });
    chmodSync(file, 0o000);
    await assert.rejects(writeIndexState(root, { lastBuiltAt: BUILT }), /could not be read \(EACCES\)/);
    chmodSync(file, 0o600);
    assert.equal(readIndexState(root).consent, 'no');
    // The other way round: a yes nobody can read now must not outlast a no.
    await writeIndexState(root, { consent: 'yes' });
    chmodSync(file, 0o000);
    const kept = await writeIndexState(root, { consent: 'no' });
    assert.equal(readIndexState(root).consent, 'no');
    chmodSync(kept, 0o600);
    assert.equal(JSON.parse(readFileSync(kept, 'utf-8')).consent, 'yes');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('state file: writes wait for its lock and keep what was saved meanwhile; null writes nothing', async () => {
  const root = dataRoot();
  try {
    await writeIndexState(root, () => null);
    assert.ok(!existsSync(indexStatePath(root)));
    await writeIndexState(root, { consent: 'yes' });
    const search = (query) => ({ [indexSearchKey({ query })]: { since: BUILT } });
    const waiting = [];
    await withPipelineLock(indexStatePath(root), () => {
      waiting.push(
        writeIndexState(root, { lastBuiltAt: BUILT }),
        writeIndexState(root, ({ searches }) => ({ searches: { ...searches, ...search('b*') } })),
      );
      assert.deepEqual(JSON.parse(readFileSync(indexStatePath(root), 'utf-8')), { consent: 'yes' }, 'nothing written while the lock is held');
      writeFileSync(indexStatePath(root), JSON.stringify({ consent: 'no', searches: { [indexSearchKey({ query: 'a*' })]: { since: BUILT } } }));
    });
    await Promise.all(waiting);
    assert.deepEqual(readIndexState(root), { consent: 'no', consentAt: null, lastBuiltAt: BUILT, rotationStartAt: 0, rotationGeneration: 0, searches: { ...search('a*'), ...search('b*') } });
    assert.deepEqual(readdirSync(join(root, 'data')), ['.career-ops-index.json'], 'no lock or temporary file left');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── debug and doctor ────────────────────────────────────────────────

test('formatIndexDebug prints URL, headers and body of each first page', () => {
  const plan = buildIndexSearches({ title_filter: { positive: ['Engineer', 'Designer'] } }, { firstSeenSince: SINCE });
  const out = formatIndexDebug({ setting: 'off', decision: decideIndexUse({ setting: 'off', interactive: true }), ...plan });
  assert.match(out, /nothing is sent\. index = off/);
  assert.equal(out.match(/^POST https:\/\/mcp\.career-ops\.org\/mcp$/gm).length, 2);
  assert.match(out, /^MCP-Protocol-Version: 2025-06-18$/m);
  assert.match(out, /^Content-Type: application\/json$/m);
  assert.ok(out.includes(JSON.stringify(JSON.parse(buildIndexRequest(plan.searches[0], 1).body))));
});

test('doctor: off and ask-without-yes say so and never call the server', async () => {
  const never = async () => assert.fail('called the server');
  assert.deepEqual(await checkIndexServer({ setting: 'off', fetchJson: never }), { pass: true, label: 'career-ops index: off (server not checked)' });
  assert.match((await checkIndexServer({ setting: 'ask', stored: null, fetchJson: never })).label, /ask, not answered yet/);
  assert.match((await checkIndexServer({ setting: 'ask', stored: 'no', fetchJson: never })).label, /answered no/);
});

test('doctor: on checks /status with a short timeout, OK or a warning', async () => {
  const calls = [];
  const ok = await checkIndexServer({
    setting: 'on',
    fetchJson: async (url, opts) => { calls.push({ url, opts }); return { available: true, catalog: { built_at: BUILT }, new_field: 1 }; },
  });
  assert.deepEqual(ok, { pass: true, label: `career-ops index: on, server OK (catalog built ${BUILT})` });
  assert.equal(calls[0].url, INDEX_STATUS_URL);
  assert.equal(calls[0].opts.redirect, 'error');
  assert.ok(calls[0].opts.timeoutMs <= 5000);
  const down = await checkIndexServer({ setting: 'on', fetchJson: async () => { throw httpError(502); } });
  assert.equal(down.warn, true);
  assert.equal(down.label, 'career-ops index: on, server not reachable (HTTP 502); scans search only the companies you track');
  const yes = await checkIndexServer({ setting: 'ask', stored: 'yes', fetchJson: async () => ({ catalog: {} }) });
  assert.equal(yes.label, 'career-ops index: on, server OK');
});

test('buildIndexSearches sends up to one search per request, in the user\'s order', () => {
  assert.equal(INDEX_MAX_SEARCHES, INDEX_MAX_REQUESTS, 'every search sent can get its first page');
  const positives = ['AI', 'ML', ...Array.from({ length: 30 }, (_, i) => `Role${String(i).padStart(2, '0')} Lead`)];
  const { searches, notSent } = buildIndexSearches({ title_filter: { positive: positives } }, { firstSeenSince: SINCE });
  assert.equal(searches.length, INDEX_MAX_SEARCHES);
  assert.deepEqual(searches.slice(0, 3).map((s) => s.query), ['AI', 'ML', 'Role00* Lead*'], 'the head of the list is sent');
  assert.deepEqual(notSent, positives.slice(INDEX_MAX_SEARCHES), 'the tail is what is left out, and it is named');
});

test('the walk reads the first page of every search before any second page', async () => {
  const searches = ['a1', 'b2', 'c3'].map((query) => ({ query, first_seen_since: SINCE, limit: 50 }));
  let page = 0;
  const { ctx, calls } = stubCtx(({ body }) => {
    const second = Boolean(body.params.arguments.cursor);
    return answer(fullPage(++page * 100), second ? {} : { next: `${body.params.arguments.query}-2` });
  });
  const jobs = await provider.fetch(entry(searches), ctx);
  assert.deepEqual(calls.map((c) => `${c.body.params.arguments.query}${c.body.params.arguments.cursor ? '+' : ''}`),
    ['a1', 'b2', 'c3', 'a1+', 'b2+', 'c3+']);
  assert.equal(calls[3].body.params.arguments.cursor, 'a1-2');
  assert.equal(jobs.indexRead.requests, 6);
  assert.equal(jobs.indexRead.stop, 'complete');
});

test('with as many searches as requests, the ceiling cuts deep pages, never a first page', async () => {
  const searches = Array.from({ length: INDEX_MAX_REQUESTS }, (_, i) => ({ query: `word${i}`, first_seen_since: SINCE, limit: 50 }));
  let page = 0;
  const { ctx, calls } = stubCtx(() => answer(fullPage(++page * 100), { next: `c${page}` }));
  const jobs = await provider.fetch(entry(searches), ctx);
  assert.equal(calls.length, INDEX_MAX_REQUESTS);
  assert.deepEqual(calls.map((c) => c.body.params.arguments.query), searches.map((s) => s.query));
  assert.ok(calls.every((c) => c.body.params.arguments.cursor === undefined));
  assert.equal(jobs.indexRead.stop, 'request-cap');
});

// ── a read cut short goes on next scan (Major 2 of #9285) ─────────────

const CURSOR_REFUSED = { jsonrpc: '2.0', id: 1, result: { isError: true, content: [{ type: 'text', text: 'x' }], structuredContent: { error: 'This `cursor` belongs to another search, or the catalog was rebuilt since it was given.', field: 'cursor' } } };

test('a 429 in the middle of a full scan keeps what was read, and the next scan goes on from each cursor', async () => {
  const searches = Array.from({ length: INDEX_MAX_REQUESTS }, (_, i) => ({ query: `word${i}`, first_seen_since: SINCE, limit: 50 }));
  const stopAt = INDEX_MAX_REQUESTS / 2;
  const { ctx, calls, sleeps } = stubCtx(({ n }) => {
    if (n === stopAt) throw httpError(429, '45');
    return answer(fullPage(n * 100), { next: `c${n}` });
  });
  // The last search came with a cursor from an earlier scan, and this one never reaches it.
  const indexResume = searches.map((_, i) => (i === searches.length - 1 ? { cursor: 'stored', builtAt: BUILT } : null));
  const jobs = await provider.fetch({ ...entry(searches), indexResume }, ctx);
  assert.equal(calls.length, stopAt, 'nothing is sent after the 429');
  assert.ok(sleeps.every((ms) => ms === 1100), 'a wait of 45 s is not waited');
  assert.equal(jobs.length, (stopAt - 1) * INDEX_PAGE_SIZE);
  assert.equal(jobs.indexRead.stop, 'rate-limited');
  assert.equal(jobs.indexRead.reason, 'rate limited, retry after 45 s');
  const saved = nextIndexProgress(searches, jobs.indexRead.searches, jobs.indexRead.builtAt, null);
  const { searches: again, resume } = planIndexResume(searches, saved, Date.parse('2026-12-02T00:00:00Z'));
  assert.deepEqual(resume.map((r) => r?.cursor ?? null),
    searches.map((_, i) => (i < stopAt - 1 ? `c${i + 1}` : i === searches.length - 1 ? 'stored' : null)));
  assert.ok(again.every((s) => s.first_seen_since === SINCE), 'no bound moved: nothing unread is skipped');
});

test('fetch starts a search from its stored cursor, and says where each search stands', async () => {
  const searches = [{ query: 'a', first_seen_since: SINCE, limit: 50 }, { query: 'b', first_seen_since: SINCE, limit: 50 }];
  const { ctx, calls } = stubCtx(({ body }) => (body.params.arguments.query === 'a' ? answer([card(1)]) : answer(fullPage(200), { next: 'b-next' })));
  const jobs = await provider.fetch({ ...entry(searches), indexResume: [{ cursor: 'a-stored', builtAt: BUILT }, null] }, ctx);
  assert.equal(calls[0].body.params.arguments.cursor, 'a-stored');
  assert.equal(calls[1].body.params.arguments.cursor, undefined);
  assert.deepEqual(jobs.indexRead.searches.slice(0, 1), [{ done: true, cursor: null }]);
  assert.equal(jobs.indexRead.searches[1].done, false, 'the page cap cut b short');
  assert.ok(jobs.indexRead.searches[1].cursor, 'and b keeps a cursor to go on from');
});

test('a stored cursor the Map no longer takes: the search starts again from its bound, once', async () => {
  const { ctx, calls } = stubCtx(({ body }) => (body.params.arguments.cursor ? CURSOR_REFUSED : answer([card(1)])));
  const jobs = await provider.fetch({ ...entry(), indexResume: [{ cursor: 'stale', builtAt: BUILT }] }, ctx);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].body.params.arguments.cursor, 'stale');
  assert.equal(calls[1].body.params.arguments.cursor, undefined);
  assert.equal(jobs.length, 1);
  assert.equal(jobs.indexRead.stop, 'complete');
  assert.deepEqual(jobs.indexRead.searches, [{ done: true, cursor: null }]);
  // Any refusal of a resumed cursor, whatever its wording, starts over once.
  const odd = { jsonrpc: '2.0', id: 1, result: { isError: true, content: [{ type: 'text', text: 'x' }], structuredContent: { error: 'Something new went wrong.' } } };
  const other = stubCtx(({ body }) => (body.params.arguments.cursor ? odd : answer([card(1)])));
  const again = await provider.fetch({ ...entry(), indexResume: [{ cursor: 'stale', builtAt: BUILT }] }, other.ctx);
  assert.equal(other.calls.length, 2);
  assert.deepEqual(again.indexRead.searches, [{ done: true, cursor: null }]);
  // A cursor the read itself got and the Map refuses is an error like any other.
  const fresh = stubCtx(({ n }) => (n === 1 ? answer(fullPage(0), { next: 'c2' }) : CURSOR_REFUSED));
  const cut = await provider.fetch(entry(), fresh.ctx);
  assert.equal(cut.indexRead.stop, 'fetch-error');
  assert.deepEqual(cut.indexRead.searches, [{ done: false, cursor: 'c2' }]);
});

test('per-search progress: plan from where each search stands, then move only what was read to its end', () => {
  const now = Date.parse('2026-12-15T12:00:00Z');
  const a = { query: 'a*', first_seen_since: 'X', limit: 50 };
  const b = { query: 'b*', workplace: 'remote', first_seen_since: 'X', limit: 50 };
  const c = { query: 'c*', first_seen_since: 'X', limit: 50 };
  assert.equal(indexSearchKey({ ...a, first_seen_since: 'Y', limit: 10, cursor: 'z' }), indexSearchKey(a));
  assert.notEqual(indexSearchKey(a), indexSearchKey({ ...a, workplace: 'remote' }));
  // No per-search record (state from 2.0.0): the plan's own bound, nothing to resume.
  assert.deepEqual(planIndexResume([a], null, now), { searches: [a], resume: [null] });
  const progress = {
    [indexSearchKey(a)]: { since: '2026-11-20T01:45:00Z' },
    [indexSearchKey(b)]: { since: '2026-12-14T01:45:00Z', cursor: 'b-c', cursorBuiltAt: '2026-12-15T01:45:00Z' },
  };
  const plan = planIndexResume([a, b, c], progress, now);
  assert.deepEqual(plan.searches.map((s) => s.first_seen_since), ['2026-11-20T01:45:00Z', '2026-12-14T01:45:00Z', '2026-12-08T12:00:00Z'],
    'an old bound stands; a search the state does not know starts a week back');
  assert.deepEqual(plan.resume, [null, { cursor: 'b-c', builtAt: '2026-12-15T01:45:00Z' }, null]);
  assert.equal(planIndexResume([a], { [indexSearchKey(a)]: { since: '2027-01-01T00:00:00Z' } }, now).searches[0].first_seen_since, '2026-12-08T12:00:00Z', 'a future bound is not trusted');
  const built = '2026-12-15T01:45:00Z';
  const next = nextIndexProgress(plan.searches, [{ done: true, cursor: null }, { done: false, cursor: 'b-d' }, { done: false, cursor: null }], built, progress);
  assert.deepEqual(next, {
    [indexSearchKey(a)]: { since: built },
    [indexSearchKey(b)]: { since: '2026-12-14T01:45:00Z', cursor: 'b-d', cursorBuiltAt: built },
    [indexSearchKey(c)]: { since: '2026-12-08T12:00:00Z' },
  });
  assert.deepEqual(nextIndexProgress([a], [], null, progress), { [indexSearchKey(a)]: progress[indexSearchKey(a)] }, 'no catalog time: nothing moves');
  assert.ok(!(indexSearchKey({ query: 'gone' }) in next), 'searches no longer planned are dropped');
});

test('per-search progress survives the state file and broken values are dropped', async () => {
  const root = mkdtempSync(join(tmpdir(), 'co-progress-'));
  try {
    const key = indexSearchKey({ query: 'a*' });
    await writeIndexState(root, { lastBuiltAt: BUILT, searches: { [key]: { since: BUILT, cursor: 'k', cursorBuiltAt: BUILT } } });
    assert.deepEqual(readIndexState(root).searches, { [key]: { since: BUILT, cursor: 'k', cursorBuiltAt: BUILT } });
    writeFileSync(join(root, 'data', '.career-ops-index.json'), JSON.stringify({ searches: { [key]: { since: 'soon', cursor: 'k' }, other: 'x' } }));
    assert.deepEqual(readIndexState(root).searches, { [key]: { since: null } }, 'a cursor without its catalog is dropped');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Map offers --verify set aside: offered again, keep their first day, go after the window', () => {
  const stored = [
    { company: 'A', title: 'Engineer', url: 'https://a.example/1', location: '', held_on: '2026-12-10' },
    { company: 'B', title: 'Engineer', url: 'https://b.example/2', location: 'Bern', held_on: '2026-11-20' },
  ];
  assert.deepEqual(indexRecheckJobs(stored, [{ url: 'https://a.example/1' }]),
    [{ title: 'Engineer', url: 'https://b.example/2', company: 'B', location: 'Bern' }], 'a URL the read brought is not added twice');
  assert.equal(INDEX_RECHECK_DAYS, 14);
  const next = nextIndexRecheck(stored, [
    { company: 'A', title: 'Engineer', url: 'https://a.example/1', location: '' },
    { company: 'B', title: 'Engineer', url: 'https://b.example/2', location: 'Bern' },
    { company: 'C', title: 'Engineer', url: 'https://c.example/3', location: '' },
    { company: 'D', title: 'Engineer', url: 'not-a-url', location: '' },
  ], '2026-12-15');
  assert.deepEqual(next.map((r) => [r.url, r.held_on]), [
    ['https://a.example/1', '2026-12-10'],
    ['https://c.example/3', '2026-12-15'],
  ], 'A keeps its first day, B is past the window, C is new, a non-http URL is dropped');
  assert.deepEqual(nextIndexRecheck(stored, [], '2026-12-15'), [], 'nothing undecided now: the list empties');
  assert.deepEqual(parseIndexRecheck('nope\n{"url":"https://x.example/1"}\n{"url":"https://x.example/2","held_on":"2026-12-01","title":7}\n'),
    [{ company: '', title: '', url: 'https://x.example/2', location: '', held_on: '2026-12-01' }], 'broken lines and rows without a day are skipped');
});

test('an offer offered again keeps its employment and workplace type, so those filters judge it as before', () => {
  const offer = { company: 'A', title: 'Engineer', url: 'https://a.example/1', location: '', employmentType: 'contract', workplaceType: 'onsite' };
  const [row] = nextIndexRecheck([], [offer], '2026-12-15');
  assert.deepEqual(row, { ...offer, held_on: '2026-12-15' });
  const root = mkdtempSync(join(tmpdir(), 'co-recheck-types-'));
  try {
    saveIndexRecheck(root, [row, { company: 'B', title: 'Engineer', url: 'https://b.example/2', location: '', held_on: '2026-12-15', workplaceType: '' }]);
    const back = loadIndexRecheck(root);
    assert.deepEqual(back[0], row);
    assert.equal('workplaceType' in back[1], false, 'an empty type is not stored');
    assert.deepEqual(indexRecheckJobs(back, []).map((j) => [j.employmentType, j.workplaceType]), [['contract', 'onsite'], [undefined, undefined]]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the privacy receipt counts the searches sent and names only the filters that went', () => {
  assert.equal(indexSentReceipt(0, { query: 'x' }), null, 'nothing sent: no receipt');
  assert.equal(indexSentReceipt(undefined, undefined), null);
  assert.deepEqual(indexSentReceipt(24, { query: 'x', first_seen_since: '2026-12-01' }), { searches: 24, filters: [] });
  const all = indexSentReceipt(3, { query: 'x', workplace: ['remote'], employment_type: ['full_time'], candidate_country: 'ES' });
  assert.deepEqual(all, { searches: 3, filters: ['workplace', 'job type', 'country'] });
  assert.equal(indexSentLine(all), 'Sent to the Map: 3 searches by job title, each with the date to search from, plus your workplace, job type and country filters. Your CV is never sent to the Map.');
  assert.equal(indexSentLine({ searches: 1, filters: ['country'] }), 'Sent to the Map: 1 search by job title, each with the date to search from, plus your country filter. Your CV is never sent to the Map.');
});

test('the not-searched line: only keywords past the limit, in the file\'s order, with counts that add up', () => {
  const words = (n) => Array.from({ length: n }, (_, i) => `Role${String(n - i).padStart(2, '0')} Lead`);
  const config = (positive) => ({ title_filter: { positive } });
  const line = (positive, othersUseAll = true) => indexUnsearchedLine(config(positive), { othersUseAll });
  const max = INDEX_MAX_SEARCHES;
  const six = words(max + 6);
  assert.equal(line(six), `Searched ${max} of your ${max + 6} title keywords on the Map. Run the scan again to cover 6 more keywords. Not searched on the Map: 6 of your ${max + 6} title keywords this scan ("Role06 Lead", "Role05 Lead", "Role04 Lead" and 3 more). The Map takes up to ${max} per scan, and the next scan starts at "Role06 Lead". Your other sources still use all ${max + 6}.`);
  assert.equal(line(words(max + 1)), `Searched ${max} of your ${max + 1} title keywords on the Map. Run the scan again to cover 1 more keyword. Not searched on the Map: 1 of your ${max + 1} title keywords this scan ("Role01 Lead"). The Map takes up to ${max} per scan, and the next scan starts at "Role01 Lead". Your other sources still use all ${max + 1}.`);
  assert.match(line(words(max + 3)), /\("Role03 Lead", "Role02 Lead", "Role01 Lead"\)/, 'three are all named');
  assert.doesNotMatch(line(six, false), /other sources/);
  assert.equal(line(words(max)), null);
  assert.equal(line([]), null);
  assert.equal(indexUnsearchedLine(undefined, { othersUseAll: true }), null);

  // One that cannot be a search and a repeat count in neither number.
  const invalid = Array.from({ length: 11 }, (_, i) => `w${i}`).join(' ');
  assert.equal(line([invalid, words(max)[0], ...words(max)]), null);
  assert.equal(line([invalid, six[0], ...six]), line(six));
  // What is sent is the start of the list, in the file's order; notSent keeps its shape.
  const built = buildIndexSearches(config([invalid, ...six]), { firstSeenSince: SINCE });
  assert.deepEqual(built.searches.map((s) => s.query), six.slice(0, max).map(keywordToQuery));
  assert.deepEqual(built.notSent, [invalid, ...six.slice(max)]);
});

test('the value line counts the Map offers and the companies your portals do not list', () => {
  const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  assert.equal(indexValueLine([], ['Acme'], norm), null);
  const offers = [{ company: 'Acme' }, { company: 'ACME' }, { company: 'Beta GmbH' }, { company: 'Gamma' }];
  assert.equal(indexValueLine(offers, ['Acme'], norm), "The career-ops Map found 4 of these new offers, from 3 companies (2 you weren't tracking).");
  assert.equal(indexValueLine([{ company: 'Gamma' }], ['Acme'], norm), "The career-ops Map found 1 of these new offers, from 1 company you weren't tracking.");
  // With a filter that names where the user can work, offers with no place are counted apart.
  const mixed = [{ company: 'Gamma', location: 'Berlin' }, { company: 'Gamma', location: '' }, { company: 'Delta' }];
  assert.equal(indexValueLine(mixed, ['Acme'], norm, { placeFilter: true }), "The career-ops Map found 3 of these new offers, from 2 companies you weren't tracking. 1 matches where you can work; the Map has no location for 2 more.");
  assert.equal(indexValueLine(mixed, ['Acme'], norm), "The career-ops Map found 3 of these new offers, from 2 companies you weren't tracking.", 'no filter, no split');
  assert.equal(indexValueLine([{ company: 'Gamma' }], ['Acme'], norm, { placeFilter: true }), "The career-ops Map found 1 of these new offers, from 1 company you weren't tracking. The Map has no location for any of them.");
  assert.equal(indexValueLine([{ company: 'Gamma', location: 'Bern' }], ['Acme'], norm, { placeFilter: true }), "The career-ops Map found 1 of these new offers, from 1 company you weren't tracking.", 'all placed, no split');
  assert.equal(locationFilterNamesPlaces({ allow: ['Berlin'] }), true);
  assert.equal(locationFilterNamesPlaces({ always_allow: ['Germany'], allow: [] }), true);
  assert.equal(locationFilterNamesPlaces({ block: ['Paris'] }), false, 'a block list alone names no place to work');
  assert.equal(locationFilterNamesPlaces({ allow: ['  '] }), false);
  assert.equal(locationFilterNamesPlaces(undefined), false);
});

test('indexNewCompanies names the companies the value line counts as not tracked, most offers first', () => {
  const canon = buildCompanyCanonicalizer({ EY: ['Ernst & Young'] });
  const key = (name) => normalizeCompanyName(canon(name));
  const offers = ['Zeta', 'Docker', 'GitLab Inc.', 'Ernst & Young', 'Docker', '  ', undefined, 'Alpaca'].map((company) => ({ company }));
  const list = indexNewCompanies(offers, ['GitLab', 'EY'], key);
  assert.deepEqual(list, [{ company: 'Docker', offers: 2 }, { company: 'Zeta', offers: 1 }, { company: 'Alpaca', offers: 1 }],
    'a tracked company under its legal form or an alias is not new, a blank one is not a company, ties keep arrival order');
  assert.match(indexValueLine(offers, ['GitLab', 'EY'], key), new RegExp(`\\(${list.length} you weren't tracking\\)`), 'the count and the names agree');
  assert.deepEqual(indexNewCompanies([], ['x'], key), []);
});

test('formatIndexNewCompanies names the first companies, counts the rest and gives the command', () => {
  assert.deepEqual(formatIndexNewCompanies([]), []);
  const list = Array.from({ length: INDEX_NEW_COMPANIES_SHOWN + 2 }, (_, i) => ({ company: `C${i}`, offers: 1 }));
  const [head, how] = formatIndexNewCompanies(list);
  assert.ok(head.startsWith('career-ops Map: not in your portals: C0 (1), C1 (1)'), head);
  assert.ok(head.endsWith(', and 2 more companies.'), head);
  assert.ok(!head.includes(`C${INDEX_NEW_COMPANIES_SHOWN}`));
  assert.match(how, /node discover-new-companies\.mjs --added-only --min-rows 1 --summary/);
  assert.equal(formatIndexNewCompanies([{ company: 'Docker', offers: 1 }])[0], 'career-ops Map: not in your portals: Docker (1).');
});

test('remote without a country, and the note a kept Map offer carries', () => {
  for (const loc of ['Remote', 'Remote, Remote', 'Anywhere', 'Remote · Worldwide', 'Fully remote']) assert.ok(isRemoteWithoutCountry({ location: loc }), loc);
  for (const loc of ['', 'Remote, Spain', 'Madrid', 'Remote - EMEA', 'Bogotá']) assert.ok(!isRemoteWithoutCountry({ location: loc }), loc);
  assert.ok(!isRemoteWithoutCountry({ location: 'Remote', country: 'ES' }), 'a stated country counts');
  // Paylocity: "N/A" is a blank, never a country, and never remote on its own.
  for (const loc of ['Remote Worker - N/A', 'Remote Worker - N/A, Remote', 'Remote, N/A']) assert.ok(isRemoteWithoutCountry({ location: loc }), loc);
  for (const loc of ['N/A', 'Madrid - N/A', 'Remote Worker - N/A, Spain']) assert.ok(!isRemoteWithoutCountry({ location: loc }), loc);
  const seen = Date.parse('2026-12-10T08:00:00Z');
  for (const loc of ['Remote Worker - N/A', 'Remote Worker - N/A, Remote']) {
    assert.equal(indexOfferNote({ location: loc, postedAt: seen }, { placeFilter: true }), 'remote, no country stated', loc);
  }
  assert.equal(indexOfferNote({ location: 'Remote, Spain', postedAt: seen }, { placeFilter: true }), '', 'a named country: no remote mark');
  assert.equal(indexOfferNote({ location: 'Remote', firstSeenAt: seen }, { placeFilter: true }), 'remote, no country stated; first seen by the Map 2026-12-10');
  assert.equal(indexOfferNote({ location: 'Remote', firstSeenAt: seen }, { placeFilter: false }), 'first seen by the Map 2026-12-10', 'no place asked, no remote mark');
  assert.equal(indexOfferNote({ location: 'Remote', postedAt: seen, firstSeenAt: seen }, { placeFilter: false }), '', 'a posting date: no first-seen note');
  assert.doesNotMatch(indexOfferNote({ firstSeenAt: seen }, { placeFilter: true }), /posted|published/i);
});

test('a card with no place: its remote regions, never as its location, else a hint from headquarters or the site\'s country', () => {
  const regions = cardToJob(card(20, { locations: [], remote_regions: ['EMEA', ' ', 'Europe'], hq_country: 'DE' }));
  assert.equal(regions.location, '');
  assert.equal(regions.locations, undefined);
  assert.deepEqual(regions.remoteRegions, ['EMEA', 'Europe']);
  assert.equal(regions.placeHint, undefined, 'what the posting says wins over a guess');
  assert.equal(cardToJob(card(25, { locations: ['Madrid'], remote_regions: ['Europe'] })).remoteRegions, undefined, 'a stated place decides alone');
  const hq = cardToJob(card(21, { locations: [], hq_country: 'de', url: 'https://acme.io/jobs/21' }));
  assert.equal(hq.location, '');
  assert.deepEqual([hq.placeHint, hq.placeHintFrom], ['Germany', 'hq']);
  const site = cardToJob(card(22, { locations: [], url: 'https://careers.nus.edu.sg/job/22' }));
  assert.deepEqual([site.placeHint, site.placeHintFrom], ['Singapore', 'site']);
  assert.equal(cardToJob(card(23, { locations: ['Madrid'], url: 'https://careers.nus.edu.sg/job/23' })).placeHint, undefined, 'a stated place needs no hint');
  for (const url of ['https://acme.io/j', 'https://acme.ai/j', 'https://acme.co/j', 'https://acme.eu/j', 'https://jobs.example.com/j']) assert.deepEqual(placeHintField({}, url), {}, url);
  assert.deepEqual(placeHintField({}, 'https://jobs.acme.co.uk/1'), { placeHint: 'United Kingdom', placeHintFrom: 'site' });
  assert.deepEqual(placeHintField({ hq_country: 'not a code' }, 'https://x.test/1'), {});
});

test('remote regions: confirmed only when one is the user\'s place, and no filter drops the offer on them', () => {
  const job = (regions) => cardToJob(card(26, { locations: [], remote_regions: regions }));
  const names = (filter, regions) => buildRegionMatcher(filter)(regions);
  assert.equal(names({ allow: ['Spain'] }, ['Europe']), false);
  assert.equal(names({ allow: ['Spain', 'Remote'] }, ['Europe']), false, 'a remote word is not a place');
  assert.equal(names({ allow: ['Spain'] }, ['Worldwide']), false);
  assert.equal(names({ always_allow: ['Spain'] }, ['Europe']), false);
  assert.equal(names({ always_allow: ['Spain'] }, ['Portugal', 'Spain']), true);
  assert.equal(names({ allow: ['Spain', 'Europe'] }, ['Europe']), true);
  assert.equal(names({ block: ['Europe'] }, ['Europe']), false, 'no place named');
  assert.equal(names(undefined, ['Europe']), false);
  assert.equal(names({ allow: ['Spain'] }, undefined), false);

  const europe = job(['Europe']);
  for (const f of [{ allow: ['Spain'] }, { block: ['Europe'] }, { block_hard: ['Europe'] }, { allow: ['Spain'], block: ['Europe'] }]) {
    assert.equal(buildLocationFilter(f)(europe.location, europe.url, europe.title, europe), true, JSON.stringify(f));
  }
  assert.equal(indexOfferNote({ ...europe, firstSeenAt: undefined }, { placeFilter: true }), 'place not confirmed: remote, open to Europe');
  assert.equal(indexOfferNote({ ...europe, firstSeenAt: undefined, regionNamesPlace: true }, { placeFilter: true }), 'remote, open to Europe');
  assert.equal(indexOfferNote({ ...europe, firstSeenAt: undefined }, { placeFilter: false }), 'remote, open to Europe', 'no place asked, nothing to confirm');
  assert.match(indexValueLine([{ company: 'A', ...europe }], [], (s) => s, { placeFilter: true }), /The Map has no location for any of them\./);

  // Set aside by --verify, or held past the limit, and read again: still no
  // location, so the filter has nothing to drop it on.
  const [row] = nextIndexRecheck([], [europe], '2026-12-17');
  const [again] = indexRecheckJobs([row], []);
  assert.equal(buildLocationFilter({ allow: ['Spain'], block: ['Europe'] })(again.location, again.url, again.title, again), true);
  assert.equal(mergeIndexHeld([], [europe], '2026-12-17')[0].location, '');
});

test('a board on its vendor\'s domain says nothing about where the employer is', () => {
  for (const url of ['https://acme.jobs.personio.de/job/1', 'https://acme.breezy.hr/p/1', 'https://recruiting.ultipro.ca/acme/1']) assert.deepEqual(placeHintField({}, url), {}, url);
  assert.deepEqual(placeHintField({ hq_country: 'ES' }, 'https://acme.jobs.personio.de/job/1'), { placeHint: 'Spain', placeHintFrom: 'hq' });
});

test('a card with no place: the city its SuccessFactors posting URL starts with, before headquarters and the site', () => {
  const url = 'https://jobs.acme.com/job/Kuala-Lumpur-Platform-Engineer-Kual-60000/62125244/';
  const job = cardToJob(card(27, { title: 'Platform Engineer', locations: [], hq_country: 'DE', url }));
  assert.equal(job.location, '', 'a hint is never the location');
  assert.equal(job.locations, undefined);
  assert.deepEqual([job.placeHint, job.placeHintFrom], ['Kuala Lumpur', 'url'], 'where the role is, not where the employer is');
  assert.deepEqual(placeHintField({ title: 'Platform Engineer' }, 'https://jobs.acme.ca/Acme/job/Toronto-Platform-Engineer-ON/608743717/'), { placeHint: 'Toronto', placeHintFrom: 'url' });
  assert.deepEqual(placeHintField({ title: 'IT' }, 'https://jobs.acme.com/job/Detroit-IT/123/'), { placeHint: 'Detroit', placeHintFrom: 'url' }, 'whole words only');
  assert.equal(cardToJob(card(28, { title: 'Platform Engineer', locations: ['Madrid'], url })).placeHint, undefined, 'a stated place needs no hint');
  assert.equal(cardToJob(card(29, { title: 'Platform Engineer', locations: [], remote_regions: ['Europe'], url })).placeHint, undefined, 'what the posting says wins over a guess');
  // No city in front of the title: the next hint decides.
  assert.deepEqual(placeHintField({ title: 'Platform Engineer', hq_country: 'DE' }, 'https://jobs.acme.com/job/Platform-Engineer/1455107400/'), { placeHint: 'Germany', placeHintFrom: 'hq' });
});

test('a posting URL that is not a SuccessFactors one, or whose prefix cannot be a place, gives no city', () => {
  for (const [title, url] of [
    // The text before the title is the employer, or part of the title.
    ['Customer Success Manager', 'https://jobs.example.com/job/acme-customer-success-manager/'],
    ['Customer Success Manager', 'https://builtin.com/job/enterprise-customer-success-manager/11033439'],
    ['Platform Engineer', 'https://jobs.acme.com/job/Senior-Platform-Engineer/2384-en_GB'],
    ['Platform Engineer', 'https://acme.breezy.hr/job/Berlin-Platform-Engineer/1455107400/'],
    // The prefix is third-party text that goes into pipeline.md.
    ['Platform Engineer', 'https://jobs.acme.com/job/One-Two-Three-Four-Five-Six-Platform-Engineer/1455107400/'],
    ['Platform Engineer', `https://jobs.acme.com/job/${'a'.repeat(61)}-Platform-Engineer/1455107400/`],
    ['Platform Engineer', 'https://jobs.acme.com/job/8004-Platform-Engineer/1455107400/'],
  ]) assert.deepEqual(placeHintField({ title }, url), {}, url);
});

test('an inferred place marks the offer and never drops it', () => {
  const job = cardToJob(card(24, { locations: [], url: 'https://careers.nus.edu.sg/job/24' }));
  for (const filter of [buildLocationFilter({ allow: ['Spain'] }), buildLocationFilter({ block: ['Singapore'] })]) {
    assert.equal(filter(job.location, job.url, job.title, job), true, 'a guess does not drop');
  }
  assert.equal(buildLocationFilter({ allow: ['Spain'] })('Singapore', 'https://x.test/1', 'ML Engineer', { placeHint: 'Spain' }), false, 'a stated place still decides');
  const seen = Date.parse('2026-12-10T08:00:00Z');
  assert.equal(indexOfferNote({ ...job, firstSeenAt: seen }, { placeFilter: true }),
    'place inferred: Singapore, from the career site; first seen by the Map 2026-12-10');
  assert.equal(indexOfferNote({ location: '', placeHint: 'Germany', placeHintFrom: 'hq' }, { placeFilter: false }), "place inferred: Germany, from the employer's headquarters");
  assert.equal(indexOfferNote({ ...job, location: 'Bern', firstSeenAt: undefined }, { placeFilter: true }), '', 'a copy brought a place: no guess');

  const city = cardToJob(card(30, { title: 'Platform Engineer', locations: [], url: 'https://jobs.acme.com/job/Austin-Platform-Engineer-TX-78701/1455107400/' }));
  // "Austin" alone names no country, so a country filter would drop this US role if the city counted as its location.
  for (const filter of [buildLocationFilter({ allow: ['United States'] }), buildLocationFilter({ block: ['Austin'] })]) {
    assert.equal(filter(city.location, city.url, city.title, city), true, 'a city from the URL does not drop');
  }
  assert.equal(indexOfferNote({ ...city, firstSeenAt: undefined }, { placeFilter: true }), "place inferred: Austin, from the posting's URL");
});

test('the recheck list survives the file, and no rows left means no file', () => {
  const root = mkdtempSync(join(tmpdir(), 'co-recheck-'));
  try {
    const rows = [{ company: 'A', title: 'Engineer', url: 'https://a.example/1', location: 'Bern', held_on: '2026-12-10' }];
    saveIndexRecheck(root, rows);
    assert.deepEqual(loadIndexRecheck(root), rows);
    saveIndexRecheck(root, []);
    assert.equal(existsSync(join(root, 'data', '.career-ops-map-recheck.jsonl')), false);
    assert.deepEqual(loadIndexRecheck(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('resolveIndexPerCompany: a positive whole number, else the default with a warning', () => {
  assert.deepEqual(resolveIndexPerCompany({}), { limit: INDEX_PER_COMPANY_DEFAULT, warning: null });
  assert.deepEqual(resolveIndexPerCompany({ index_per_company: 12 }), { limit: 12, warning: null });
  for (const bad of [0, -3, 2.5, 'ten', true]) {
    const r = resolveIndexPerCompany({ index_per_company: bad });
    assert.equal(r.limit, INDEX_PER_COMPANY_DEFAULT);
    assert.match(r.warning, /index_per_company/);
  }
});

test('createIndexCompanyCap joins copies of a role, keeps the first N per employer and counts the rest', () => {
  const cap = createIndexCompanyCap(2, buildCompanyCanonicalizer({ EY: ['Ernst & Young'] }));
  const admit = (company, title, location) => {
    const job = { company, title, location };
    const v = cap.check(job);
    if (v.kind === 'new') cap.keep(v, job);
    return [v.kind, job];
  };
  const [, first] = admit('EY', 'AI Engineer', 'Madrid, Spain');
  assert.equal(admit('Ernst & Young', 'ai  engineer', 'Lisbon, Portugal')[0], 'copy', 'same role at the same employer, by alias and spacing');
  assert.equal(first.location, 'Madrid, Spain; Lisbon, Portugal');
  assert.equal(admit('EY', 'AI Engineer', 'Madrid, Spain')[0], 'copy');
  assert.equal(first.location, 'Madrid, Spain; Lisbon, Portugal', 'no repeated place');
  assert.equal(admit('EY', 'Data Scientist', '')[0], 'new');
  assert.equal(admit('EY', 'MLOps Engineer', '')[0], 'held', 'third distinct role past a limit of 2');
  assert.equal(admit('EY', 'Agent Engineer', '')[0], 'held');
  assert.equal(admit('Docker', 'AI Engineer', '')[0], 'new', 'the limit is per employer');
  assert.equal(admit('', 'AI Engineer', '')[0], 'new', 'no employer, no cap');
  assert.equal(admit('', 'AI Engineer', '')[0], 'new');
  assert.deepEqual(cap.held(), [{ company: 'EY', offers: 2 }]);
});

test('joinIndexLocations and formatIndexHeld', () => {
  assert.equal(joinIndexLocations('', 'Berlin'), 'Berlin');
  assert.equal(joinIndexLocations('Berlin; Paris', 'paris; Rome'), 'Berlin; Paris; Rome');
  assert.deepEqual(formatIndexHeld([], 5), []);
  const [head, how, more] = formatIndexHeld([{ company: 'EY', offers: 28 }, { company: 'HCLTech', offers: 19 }], 5);
  assert.equal(head, 'career-ops Map: kept 5 new offers per company; 47 more saved in data/career-ops-map-held.jsonl: EY (28), HCLTech (19).');
  assert.match(how, /--index-held-add all/);
  assert.match(more, /index_per_company in portals\.yml/);
  assert.match(formatIndexHeld([{ company: 'EY', offers: 1 }], 5, { saved: false })[0], /1 more would be saved in/);
});

test('held offers: parse skips broken lines, merge keeps one row per URL, take by alias or all', () => {
  const stored = parseIndexHeld([
    JSON.stringify({ company: 'EY', title: 'AI Engineer', url: 'https://x.test/1', location: 'Madrid', held_on: '2026-12-01' }),
    'not json',
    JSON.stringify({ company: 'EY', title: 'No URL' }),
    JSON.stringify({ company: 'EY', title: 'Bad scheme', url: 'javascript:alert(1)' }),
    '',
  ].join('\n'));
  assert.equal(stored.length, 1);
  const merged = mergeIndexHeld(stored, [
    { company: 'EY', title: 'AI Engineer (again)', url: 'https://x.test/1', location: 'Madrid' },
    { company: 'Docker', title: 'ML Engineer', url: 'https://x.test/2', location: '', extra: 'dropped' },
  ], '2026-12-15');
  assert.deepEqual(merged.map((r) => [r.url, r.title, r.held_on]), [
    ['https://x.test/1', 'AI Engineer (again)', '2026-12-15'],
    ['https://x.test/2', 'ML Engineer', '2026-12-15'],
  ]);
  assert.deepEqual(Object.keys(parseIndexHeld(serializeIndexHeld(merged))[1]), ['company', 'title', 'url', 'location', 'held_on']);
  const canon = buildCompanyCanonicalizer({ EY: ['Ernst & Young'] });
  const byAlias = takeIndexHeld(merged, 'Ernst & Young', canon);
  assert.deepEqual([byAlias.take.length, byAlias.keep.length], [1, 1]);
  assert.deepEqual([takeIndexHeld(merged, 'ALL', canon).take.length, takeIndexHeld(merged, 'Nobody', canon).take.length], [2, 0]);
  assert.match(formatIndexHeldList(merged).join('\n'), /^2 held offers .*\n\nDocker \(1\)\n  ML Engineer \| https:\/\/x\.test\/2 \| held 2026-12-15\n\nEY \(1\)/);
  assert.deepEqual(formatIndexHeldList([]), ['No held offers in data/career-ops-map-held.jsonl.']);
});

test('held offers: saved under the data root, written whole, removed when none are left', () => {
  const root = mkdtempSync(join(tmpdir(), 'co-held-'));
  try {
    saveIndexHeld(root, [{ company: 'EY', title: 'AI', url: 'https://x.test/1', location: '', held_on: '2026-12-15' }]);
    assert.equal(loadIndexHeld(root).length, 1);
    saveIndexHeld(root, []);
    assert.equal(existsSync(join(root, INDEX_HELD_FILE)), false);
    assert.deepEqual(loadIndexHeld(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('tidyIndexLocation: pipe-joined places read as text, other places untouched', () => {
  assert.equal(tidyIndexLocation('Bern|Bern|BE|Schweiz|CHE; Homeoffice|Schweiz|CHE'), 'Bern, BE, Schweiz, CHE; Homeoffice, Schweiz, CHE');
  assert.equal(tidyIndexLocation('Madrid, Spain'), 'Madrid, Spain');
  assert.equal(tidyIndexLocation(undefined), undefined);
});

test('--verify: a kept Map offer found dead hands over to its first live copy', () => {
  const cap = createIndexCompanyCap(5, buildCompanyCanonicalizer({}));
  const job = (url, location) => ({ company: 'BigCo', title: 'ML Engineer', url, location });
  const first = job('https://jobs.example.com/ml-de', 'Berlin, DEU');
  const verdict = cap.check(first);
  const kept = { ...first, source: 'career-ops-index-api', tracked: false, careersUrlDomain: null };
  cap.keep(verdict, kept);
  const sameUrl = job('https://jobs.example.com/ml-de', 'Berlin, DEU');
  const ch = job('https://jobs.example.com/ml-ch', 'Bern, CHE');
  const at = job('https://jobs.example.com/ml-at', 'Wien, AUT');
  assert.equal(cap.joinCopy(sameUrl), true);
  assert.equal(cap.joinCopy(ch), true);
  assert.equal(cap.check(at).kind, 'copy');
  assert.deepEqual(cap.copiesOf(kept).map((c) => c.url), [ch.url, at.url], 'the same URL is no stand-in');
  // Verification accepted the kept offer: nothing to replace.
  assert.deepEqual(indexStandInCandidates([kept], new Set([kept]), (o) => cap.copiesOf(o)), []);
  // It found the kept one dead: its copies stand in, with its joined places and source.
  const candidates = indexStandInCandidates([kept], new Set(), (o) => cap.copiesOf(o));
  assert.deepEqual(candidates.map((c) => c.standIn.url), [ch.url, at.url]);
  assert.equal(candidates[0].standIn.source, 'career-ops-index-api');
  assert.equal(candidates[0].standIn.location, kept.location);
  // The first live one wins; a dead first copy passes the turn to the next.
  assert.deepEqual(chooseIndexStandIns(candidates, new Set(candidates.map((c) => c.standIn))).map((c) => c.standIn.url), [ch.url]);
  assert.deepEqual(chooseIndexStandIns(candidates, new Set([candidates[1].standIn])).map((c) => c.standIn.url), [at.url]);
  assert.deepEqual(chooseIndexStandIns(candidates, new Set()), []);
});

// ── title keywords turn over between scans (#10440) ───────────────────

const rotationConfig = (n) => ({ title_filter: { positive: Array.from({ length: n }, (_, i) => `Keyword${String(i + 1).padStart(2, '0')}`) } });
const rotatedQueries = (from, count, total) => Array.from({ length: count }, (_, i) => `Keyword${String(((from + i) % total) + 1).padStart(2, '0')}*`);
const rotatedKeys = (from, count, total) => rotatedQueries(from, count, total).map((q) => q.replace(/\*$/, ''));

test('consecutive scans turn through the whole keyword list, so the tail is searched too', () => {
  const config = rotationConfig(30);
  const first = buildIndexSearches(config, { firstSeenSince: SINCE });
  assert.deepEqual(first.searches.map((s) => s.query), rotatedQueries(0, INDEX_MAX_SEARCHES, 30));
  assert.deepEqual(first.notSent, ['Keyword25', 'Keyword26', 'Keyword27', 'Keyword28', 'Keyword29', 'Keyword30']);
  assert.equal(first.nextStartAt, INDEX_MAX_SEARCHES);

  const second = buildIndexSearches(config, { firstSeenSince: SINCE, startAt: first.nextStartAt });
  assert.deepEqual(second.searches.map((s) => s.query), [...rotatedQueries(24, 6, 30), ...rotatedQueries(0, INDEX_MAX_SEARCHES - 6, 30)]);
  assert.deepEqual(second.notSent, ['Keyword19', 'Keyword20', 'Keyword21', 'Keyword22', 'Keyword23', 'Keyword24']);

  // Every keyword is searched once the scans keep coming, none twice before that.
  const seen = new Set(first.searches.map((s) => s.query));
  let plan = second;
  for (let i = 0; i < 3; i += 1) {
    for (const s of plan.searches) seen.add(s.query);
    plan = buildIndexSearches(config, { firstSeenSince: SINCE, startAt: plan.nextStartAt });
  }
  assert.equal(seen.size, 30, 'all 30 keywords searched across consecutive scans');
});

test('a scan that resumes keeps the window it planned, and a start past the end wraps', () => {
  const config = rotationConfig(30);
  const at24 = buildIndexSearches(config, { firstSeenSince: SINCE, startAt: 24 });
  const again = buildIndexSearches(config, { firstSeenSince: SINCE, startAt: 24 });
  assert.deepEqual(again.searches, at24.searches, 'same position, same window');
  assert.equal(again.nextStartAt, at24.nextStartAt);
  const wrapped = buildIndexSearches(config, { firstSeenSince: SINCE, startAt: 30 });
  assert.deepEqual(wrapped.searches.map((s) => s.query), rotatedQueries(0, INDEX_MAX_SEARCHES, 30), 'a start at the end is the top of the list');
  const past = buildIndexSearches(config, { firstSeenSince: SINCE, startAt: 55 });
  assert.deepEqual(past.searches.map((s) => s.query), rotatedQueries(25, INDEX_MAX_SEARCHES, 30), 'a start past the end wraps');
});

test('a list that fits the Map is sent whole, with nothing left over and no position to keep', () => {
  const plan = buildIndexSearches(rotationConfig(10), { firstSeenSince: SINCE });
  assert.deepEqual(plan.searches.map((s) => s.query), rotatedQueries(0, 10, 10));
  assert.deepEqual(plan.notSent, []);
  assert.equal(plan.nextStartAt, 0);
  assert.equal(indexUnsearchedLine(rotationConfig(10), { othersUseAll: true }), null);
});

test('a window that wraps keeps the user\'s own order, with no keyword twice', () => {
  const plan = buildIndexSearches(rotationConfig(30), { firstSeenSince: SINCE, startAt: 20 });
  const queries = plan.searches.map((s) => s.query);
  assert.equal(queries.length, INDEX_MAX_SEARCHES);
  assert.equal(new Set(queries).size, INDEX_MAX_SEARCHES, 'no keyword repeated inside one scan');
  assert.deepEqual(queries, [...rotatedQueries(20, 10, 30), ...rotatedQueries(0, 14, 30)], 'to the end, then from the top');
  assert.deepEqual(plan.notSent, rotatedKeys(14, 6, 30));
  assert.equal(plan.nextStartAt, 14);
});

test('a rotated window reaches the Map one request per search, in the window\'s order', async () => {
  const plan = buildIndexSearches(rotationConfig(30), { firstSeenSince: SINCE, startAt: 24 });
  let page = 0;
  const { ctx, calls } = stubCtx(() => answer(fullPage(++page * 100), { next: `c${page}` }));
  const jobs = await provider.fetch(entry(plan.searches), ctx);
  assert.equal(calls.length, plan.searches.length);
  assert.deepEqual(calls.map((c) => c.body.params.arguments.query), plan.searches.map((s) => s.query));
  assert.equal(jobs.indexRead.requests, plan.searches.length);
});

test('the position is saved with the searches and read back, and the top of the list keeps no field', async () => {
  const root = mkdtempSync(join(tmpdir(), 'co-rotation-'));
  try {
    await writeIndexState(root, { lastBuiltAt: BUILT, rotationStartAt: 24, rotationGeneration: 1 });
    assert.equal(readIndexState(root).rotationStartAt, 24);
    assert.equal(readIndexState(root).rotationGeneration, 1);
    assert.equal(JSON.parse(readFileSync(join(root, 'data', '.career-ops-index.json'), 'utf-8')).rotation_start_at, 24);
    // Position 0 is a full turn of the list: it is saved like any other.
    await writeIndexState(root, { rotationStartAt: 0, rotationGeneration: 2 });
    assert.equal(readIndexState(root).rotationStartAt, 0);
    assert.equal(readIndexState(root).rotationGeneration, 2);
    assert.equal(JSON.parse(readFileSync(join(root, 'data', '.career-ops-index.json'), 'utf-8')).rotation_start_at, 0);
    assert.equal(readIndexState(mkdtempSync(join(tmpdir(), 'co-rotation-empty-'))).rotationStartAt, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a list that fits is sent from the top, even after a longer list left a position', () => {
  const plan = buildIndexSearches(rotationConfig(10), { firstSeenSince: SINCE, startAt: 24 });
  assert.deepEqual(plan.searches.map((s) => s.query), rotatedQueries(0, 10, 10), 'the user\'s order, from the first keyword');
  assert.equal(plan.startAt, 0);
  assert.equal(plan.nextStartAt, 0, 'no position kept for a list that fits');
});

test('a keyword the rotation left out keeps its bound and cursor, and the window moves', () => {
  const config = rotationConfig(30);
  const first = buildIndexSearches(config, { firstSeenSince: SINCE });
  const second = buildIndexSearches(config, { firstSeenSince: SINCE, startAt: first.nextStartAt });
  // Keyword25 is in the next window, so this scan leaves it out.
  const deferredKey = indexSearchKey(second.searches[0]);
  const sentKey = indexSearchKey(first.searches[0]);
  const stored = {
    [deferredKey]: { since: '2026-11-01T00:00:00Z', cursor: 'c-deferred', cursorBuiltAt: '2026-11-01T00:00:00Z' },
    [sentKey]: { since: SINCE, cursor: 'c-sent', cursorBuiltAt: BUILT },
  };
  const results = first.searches.map(() => ({ done: true, cursor: null }));
  const saved = mergeIndexProgress(first.searches, results, BUILT, stored);
  assert.deepEqual(saved[deferredKey], stored[deferredKey], 'the keyword this scan left out goes on from where it stood');
  assert.deepEqual(saved[sentKey], { since: BUILT }, 'a search this scan read to its end moves to the catalog time');
  assert.equal(Object.keys(saved).length, first.searches.length + 1, 'the window, plus the one it left out');
});

test('the next scan starts past the keywords this read answered, never past ones it did not ask about', () => {
  const plan = buildIndexSearches(rotationConfig(30), { firstSeenSince: SINCE, startAt: 24 });
  assert.equal(plan.total, 30);
  assert.equal(indexNextStartAt(plan, plan.searches.length), plan.nextStartAt, 'a full read turns the whole window');
  assert.equal(indexNextStartAt(plan, 3), 27, 'an early stop leaves the rest for the next scan');
  assert.equal(indexNextStartAt(plan, 0), 24, 'nothing answered keeps the position');
  assert.equal(indexNextStartAt(plan, undefined), plan.nextStartAt, 'no count from the provider: turn as planned');
});

test('the not-searched line says a dry run saves nothing', () => {
  const line = indexUnsearchedLine(rotationConfig(30), { othersUseAll: true, saves: false });
  assert.match(line, /The next scan repeats the same keywords/);
  assert.match(line, /the next scan would start at "Keyword01"/);
  const rotated = indexUnsearchedLine(rotationConfig(30), { othersUseAll: false, saves: false, startAt: 24, answered: 1 });
  assert.match(rotated, /would cover 23 more keywords/);
  assert.match(rotated, /would start at "Keyword25"/);
  assert.match(line, /\(a dry run saves nothing\)/);
  assert.doesNotMatch(indexUnsearchedLine(rotationConfig(30), { othersUseAll: true }), /would start/);
});

test('every active keyword keeps its place in the state file, and a removed one gives it up', async () => {
  const config = rotationConfig(216);
  const plan = buildIndexSearches(config, { firstSeenSince: SINCE });
  const active = indexActiveSearchKeys(config, { firstSeenSince: SINCE });
  assert.equal(active.size, 216);
  const stored = {};
  for (const key of active) stored[key] = { since: BUILT };
  const removedKey = JSON.stringify([['query', 'Removed*']]);
  stored[removedKey] = { since: BUILT };
  const saved = mergeIndexProgress(plan.searches, plan.searches.map(() => ({ done: true, cursor: null })), BUILT, stored, { active });
  assert.equal(Object.keys(saved).length, 216, 'no active keyword lost, the removed one gone');
  assert.ok(!(removedKey in saved));
  const root = mkdtempSync(join(tmpdir(), 'co-rotation-cap-'));
  try {
    await writeIndexState(root, { searches: saved });
    assert.equal(Object.keys(readIndexState(root).searches).length, 216, 'all of them survive the file');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('after an early stop the not-searched line counts what was never asked about, and names the real next start', () => {
  const line = indexUnsearchedLine(rotationConfig(30), { othersUseAll: true, answered: 1 });
  assert.match(line, /Searched 1 of your 30 title keywords on the Map. Run the scan again to cover 24 more keywords/);
  assert.match(line, /29 of your 30 title keywords this scan/, 'the 23 never asked about count too');
  assert.match(line, /the next scan starts at "Keyword02"/);
  const none = indexUnsearchedLine(rotationConfig(30), { othersUseAll: true, answered: 0 });
  assert.match(none, /30 of your 30 title keywords this scan/);
  assert.match(none, /the next scan starts at "Keyword01"/);
});

test('a search left with more to read says whether the next scan or a later one resumes it', () => {
  assert.equal(indexContinuesPhrase({ continues: true, resumesNext: true }), '; the next scan goes on from where it stopped');
  assert.equal(indexContinuesPhrase({ continues: true, resumesNext: false }), '; a later scan goes on from where it stopped');
  assert.equal(indexContinuesPhrase({ continues: false, resumesNext: true }), '', 'nothing saved: no claim');
});

test('the not-searched line reports the start the caller saved, not the one it planned', () => {
  const config = rotationConfig(30);
  const saved = indexUnsearchedLine(config, { othersUseAll: true, nextStartAt: 24 });
  assert.match(saved, /the next scan starts at "Keyword25"/);
  const retained = indexUnsearchedLine(config, { othersUseAll: true, nextStartAt: 0 });
  assert.match(retained, /repeats the same keywords/);
  assert.match(retained, /the next scan starts at "Keyword01"/, 'a write that failed keeps the saved position');
});

test('a list that fits the Map keeps no position, whatever the read answered', () => {
  const plan = buildIndexSearches(rotationConfig(10), { firstSeenSince: SINCE });
  assert.equal(indexNextStartAt(plan, 3), 0, 'a fitting list starts at the top every scan');
  assert.equal(indexNextStartAt(plan, 10), 0);
  const long = buildIndexSearches(rotationConfig(30), { firstSeenSince: SINCE });
  assert.equal(indexNextStartAt(long, 3), 3, 'a longer list turns as far as the read got');
});

test('the rotation is only saved over the state this scan read, even when a turn brought it back', () => {
  const saved = { rotationStartAt: 0, rotationGeneration: 4 };
  assert.deepEqual(indexRotationPatch({ saved, current: { rotationStartAt: 0, rotationGeneration: 4 }, nextStart: 24 }),
    { rotationStartAt: 24, rotationGeneration: 5 });
  // Two other scans moved it and a full turn put the position back at 0: the
  // count tells them apart, so this scan does not save over them.
  assert.deepEqual(indexRotationPatch({ saved, current: { rotationStartAt: 0, rotationGeneration: 6 }, nextStart: 24 }), {});
  // A shorter list normalizes the position: the count still matches.
  assert.deepEqual(indexRotationPatch({ saved: { rotationStartAt: 48, rotationGeneration: 2 }, current: { rotationStartAt: 48, rotationGeneration: 2 }, nextStart: 12 }),
    { rotationStartAt: 12, rotationGeneration: 3 });
  assert.deepEqual(indexRotationPatch({ saved, current: { rotationStartAt: 24, rotationGeneration: 4 }, nextStart: 0, total: 48 }),
    { rotationStartAt: 0, rotationGeneration: 5 }, 'a full turn back to the top is a position like any other');
  assert.deepEqual(indexRotationPatch({ saved, current: { rotationStartAt: 0, rotationGeneration: 4 }, nextStart: 0, total: 10 }), {}, 'a list that fits keeps no position');
});

test('three scans of a 48-keyword list turn through it: 24, then the top, then 24 again', async () => {
  const config = rotationConfig(48);
  const root = mkdtempSync(join(tmpdir(), 'co-rotation-roundtrip-'));
  try {
    const positions = [];
    for (let i = 0; i < 3; i += 1) {
      const state = readIndexState(root);
      const plan = buildIndexSearches(config, { firstSeenSince: SINCE, startAt: state.rotationStartAt });
      assert.equal(plan.searches[0].query, rotatedQueries(state.rotationStartAt, 1, 48)[0], `scan ${i + 1} starts where the last one stopped`);
      const results = plan.searches.map(() => ({ done: true, cursor: null }));
      await writeIndexState(root, (current) => ({
        searches: mergeIndexProgress(plan.searches, results, BUILT, current.searches, { active: indexActiveSearchKeys(config, { firstSeenSince: SINCE }) }),
        ...indexRotationPatch({ saved: state, current, nextStart: indexNextStartAt(plan, plan.searches.length), total: plan.total }),
      }));
      positions.push(readIndexState(root).rotationStartAt);
    }
    assert.deepEqual(positions, [24, 0, 24], 'the saved position turns, and the top of the list is saved');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
