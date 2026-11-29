// tests/apify-posted-at.test.mjs — the Apify provider maps an actor's posting
// date to job.postedAt.
//
// Without it every Apify entry was undated, and scan.mjs's filters treat an
// undated posting as "no data, keep it": `--since 3` / `--posted-after` and
// max_posting_age_days silently kept everything the actor returned, including
// postings weeks old. The Indeed actor (curious_coder/indeed-scraper) writes
// epoch ms in `pubDate`; other actors use their own key, hence field_map
// `posted_at`.
//
// The Apify API is replaced by a stub on globalThis.fetch (the plugin's client
// deliberately keeps its own fetch), and the contract checked here is the one
// scan.mjs's buildPostedDateFilter consumes: a finite epoch-ms number, or no
// postedAt at all.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import apify, { parsePostedAt } from '../plugins/apify/index.mjs';
import { buildPostedDateFilter } from '../scan.mjs';

// 2026-11-26T06:00:00Z — the value the Indeed actor returned for a live posting.
const FRESH_MS = 1_795_672_800_000;
const STALE_MS = 1_793_685_600_000; // 2026-11-03, 23 days earlier
const URL = 'https://jobs.example.test/1';

const realFetch = globalThis.fetch;
let items;

const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  items = [];
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.endsWith('/acts/owner~actor/runs')) return json({ data: { id: 'run-1' } });
    if (u.endsWith('/actor-runs/run-1')) return json({ data: { status: 'SUCCEEDED' } });
    if (u.endsWith('/actor-runs/run-1/dataset/items')) return json(items);
    throw new Error(`unexpected request in test: ${u}`);
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const ENTRY = { name: 'fixture', actor: 'owner/actor', field_map: { title: 'title', url: 'url' } };
const ctx = { env: { APIFY_TOKEN: 'test-token' }, dataRoot: process.cwd() };
const item = (extra) => ({ title: 'Data Engineer', url: URL, ...extra });
const onlyJob = async (entry = ENTRY) => {
  const jobs = await apify.provider.fetch(entry, ctx);
  assert.equal(jobs.length, 1);
  return jobs[0];
};

test('maps the Indeed actor pubDate (epoch ms) to job.postedAt', async () => {
  items = [item({ pubDate: FRESH_MS })];

  const job = await onlyJob();

  assert.equal(job.postedAt, FRESH_MS);
  // The contract scan.mjs filters against: a --since/--posted-after window
  // rejects the stale posting and keeps this one.
  const withinSince = buildPostedDateFilter('2026-11-26', null);
  assert.equal(withinSince(job.postedAt), true);
  assert.equal(withinSince(STALE_MS), false);
});

test('reads epoch seconds as seconds, not 1970', async () => {
  items = [item({ pubDate: FRESH_MS / 1000 })];

  const job = await onlyJob();

  assert.equal(job.postedAt, FRESH_MS);
});

test('reads an ISO date string', async () => {
  items = [item({ datePosted: '2026-11-26T06:00:00.000Z' })];

  const job = await onlyJob();

  assert.equal(job.postedAt, FRESH_MS);
});

test('an offset-free ISO date-time is read as UTC, not the scanner local zone', async () => {
  items = [item({ datePosted: '2026-11-26T00:30:00' })];

  const job = await onlyJob();

  // Local-zone parsing would make this 2026-11-25 in Asia/Tokyo and drop it.
  assert.equal(job.postedAt, Date.UTC(2026, 10, 26, 0, 30));
  assert.equal(buildPostedDateFilter('2026-11-26', null)(job.postedAt), true);
});

test('an explicit offset is kept as written', () => {
  assert.equal(parsePostedAt('2026-11-26T00:30:00-05:00'), Date.UTC(2026, 10, 26, 5, 30));
  assert.equal(parsePostedAt('2026-11-26T00:30:00+09:00'), Date.UTC(2026, 10, 25, 15, 30));
  assert.equal(parsePostedAt('2026-11-26T00:30:00Z'), Date.UTC(2026, 10, 26, 0, 30));
});

test('an impossible calendar date stays absent instead of normalizing', async () => {
  // Date.parse('2026-11-31') is Dec 1 and Date.parse('2026-02-30') is Mar 2.
  // A normalized date is a real date the filters then act on.
  for (const value of ['2026-11-31', '2026-02-30', '2025-02-29', '2026-11-31T10:00:00Z']) {
    items = [item({ datePosted: value })];
    const job = await onlyJob();
    assert.equal('postedAt' in job, false, `${value} must not become a real date`);
  }
  assert.equal(parsePostedAt('2024-02-29'), Date.UTC(2024, 1, 29));
});

test('field_map.posted_at overrides the default actor keys', async () => {
  // pubDate would say 2026-11-03; the entry says the actor's own key is the
  // real one. The entry wins.
  items = [item({ pubDate: STALE_MS, datePosted: FRESH_MS })];

  const job = await onlyJob({
    ...ENTRY,
    field_map: { ...ENTRY.field_map, posted_at: ['datePosted'] },
  });

  assert.equal(job.postedAt, FRESH_MS);
});

test('field_map.posted_at accepts an ordered fallback list', async () => {
  items = [item({ datePosted: FRESH_MS })];

  const job = await onlyJob({
    ...ENTRY,
    field_map: { ...ENTRY.field_map, posted_at: ['postedOn', 'datePosted'] },
  });

  assert.equal(job.postedAt, FRESH_MS);
});

test('an item with no date carries no postedAt at all', async () => {
  items = [item({})];

  const job = await onlyJob();

  assert.equal('postedAt' in job, false);
  // Undated stays undated: the filters pass what they cannot judge, exactly
  // as they did before this mapping existed.
  assert.equal(buildPostedDateFilter('2026-11-26', null)(job.postedAt), true);
});

test('an unparseable date stays absent instead of becoming a number', async () => {
  for (const value of ['30+ days ago', 'N/A', 'not-a-date', '', null, 0, -1, true]) {
    items = [item({ pubDate: value })];
    const job = await onlyJob();
    assert.equal('postedAt' in job, false, `value ${JSON.stringify(value)} must not produce a date`);
  }
});

test('parsePostedAt reads the shapes actors use and refuses the rest', () => {
  assert.equal(parsePostedAt(FRESH_MS), FRESH_MS);
  assert.equal(parsePostedAt(`${FRESH_MS}`), FRESH_MS);
  assert.equal(parsePostedAt(FRESH_MS / 1000), FRESH_MS);
  assert.equal(parsePostedAt('2026-11-26'), Date.parse('2026-11-26'));
  // A bare four-digit year is not a date, and neither is a counter or an ID.
  assert.equal(parsePostedAt('2026'), undefined);
  assert.equal(parsePostedAt(3), undefined);
  assert.equal(parsePostedAt({ at: FRESH_MS }), undefined);
  assert.equal(parsePostedAt([]), undefined);
});

test('an invalid posted_at field_map is rejected at fetch time', async () => {
  items = [item({ pubDate: FRESH_MS })];

  await assert.rejects(
    () => apify.provider.fetch({ ...ENTRY, field_map: { ...ENTRY.field_map, posted_at: [] } }, ctx),
    /posted_at/,
  );
});
