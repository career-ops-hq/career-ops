// tests/providers/tiktok.test.mjs: tiktok provider contract.
// tests/fixtures/tiktok-job-posts.json is a trimmed copy of a real search page
// (two postings, their text cut short), captured 2026-12-05.
import { pass, fail, ROOT } from '../helpers.mjs';
import { readFileSync } from 'fs';
import { join } from 'path';
import { pathToFileURL } from 'url';
const { boardTruncation } = await import(pathToFileURL(join(ROOT, 'lib/board-truncation.mjs')).href);

console.log('\nProvider: tiktok (lifeattiktok.com search API)');

const SITE = 'https://lifeattiktok.com/';
const ENDPOINT = 'https://api.lifeattiktok.com/api/v1/public/supplier/search/job/posts';
const fixture = () => JSON.parse(readFileSync(join(ROOT, 'tests', 'fixtures', 'tiktok-job-posts.json'), 'utf8'));

const post = (id, title) => ({
  id,
  code: `A${id}`,
  title,
  description: 'What you will do.',
  requirement: 'Minimum Qualifications:\n- A degree.',
  recruit_type: { id: '101', name: null, en_name: 'Regular', i18n_name: 'Regular' },
  city_info: { code: 'CT_1', en_name: 'Exampleville', parent: { code: 'CN_1', en_name: 'Exampleland', parent: null } },
});

/** A board of `total` postings, served `limit` at a time by offset. */
function boardCtx(total, calls, extra = {}) {
  return {
    transport: 'http',
    sleep: async () => {},
    fetchText: async () => { throw new Error('fetchText must not be called'); },
    fetchJson: async (url, opts) => {
      calls.push({ url, opts });
      const { limit, offset } = JSON.parse(opts.body);
      const n = Math.max(0, Math.min(limit, total - offset));
      const list = Array.from({ length: n }, (_, i) => post(String(7000000000000000000n + BigInt(offset + i)), `Role ${offset + i}`));
      return { code: 0, message: 'ok', data: { job_post_list: list, count: total } };
    },
    ...extra,
  };
}

async function quiet(fn) {
  const lines = [];
  const orig = console.error;
  console.error = (...a) => { lines.push(a.join(' ')); };
  try { return { result: await fn(), lines }; } finally { console.error = orig; }
}

try {
  const mod = await import(pathToFileURL(join(ROOT, 'providers/tiktok.mjs')).href);
  const provider = mod.default;

  if (provider.id === 'tiktok') pass('tiktok.id is "tiktok"');
  else fail(`tiktok.id is ${JSON.stringify(provider.id)}`);

  // ── detect() ──
  const hits = ['https://lifeattiktok.com/', 'https://lifeattiktok.com/search?keyword=data', 'https://careers.tiktok.com/position']
    .map((u) => provider.detect({ name: 'Acme', careers_url: u })?.url);
  if (hits.every((u) => u === ENDPOINT)) pass('tiktok.detect() claims lifeattiktok.com and careers.tiktok.com URLs');
  else fail(`tiktok.detect() hits = ${JSON.stringify(hits)}`);
  if (provider.detect({ name: 'Acme', provider: 'tiktok' })?.url === ENDPOINT) pass('tiktok.detect() honors an explicit provider: tiktok');
  else fail('tiktok.detect() ignored provider: tiktok');
  const rejects = [
    'https://evil.example.com/lifeattiktok.com/',
    'https://lifeattiktok.com.evil.example.com/',
    'https://www.tiktok.com/@acme',
    'http://lifeattiktok.com/',
    'not a url',
  ].map((u) => provider.detect({ name: 'Acme', careers_url: u }));
  const junk = [null, 7, undefined, {}].map((v) => provider.detect({ name: 'Acme', careers_url: v }));
  if ([...rejects, ...junk].every((r) => r === null)) pass('tiktok.detect() rejects other hosts, path spoofs, http, malformed and non-string URLs without throwing');
  else fail(`tiktok.detect() rejects: ${JSON.stringify([...rejects, ...junk])}`);

  // ── fetch(): normalization of the real response shape, request shape ──
  const calls = [];
  const rows = await provider.fetch({ name: 'Acme', careers_url: SITE }, {
    transport: 'http',
    sleep: async () => {},
    fetchJson: async (url, opts) => { calls.push({ url, opts }); return fixture(); },
  });
  const [regular, intern] = rows;
  if (rows.length === 2
      && regular.title === 'TikTok Shop – Brand Campaign Manager'
      && regular.url === 'https://lifeattiktok.com/search/7711870212988291333'
      && regular.company === 'Acme'
      && regular.location === 'Seattle, Washington, United States of America'
      && JSON.stringify(regular.locations) === JSON.stringify(['Seattle, Washington, United States of America'])
      && regular.externalId === '7711870212988291333'
      && !('employmentType' in regular) && !('postedAt' in regular) && !('salary' in regular)) {
    pass('tiktok.fetch() normalizes a real posting (posting URL, city chain, no date or salary)');
  } else {
    fail(`tiktok.fetch() regular = ${JSON.stringify(regular)}`);
  }
  if (regular && regular.description.startsWith('The US Operations team')
      && regular.description.includes('\n\nQualifications\nMinimum Qualifications:')) {
    pass('tiktok.fetch() joins the description and the qualifications under their own heading');
  } else {
    fail(`tiktok.fetch() description = ${JSON.stringify(regular?.description)}`);
  }
  if (intern && intern.location === 'Singapore' && intern.employmentType === 'internship') {
    pass('tiktok.fetch() names a repeated place once and reads recruit_type Intern as an internship');
  } else {
    fail(`tiktok.fetch() intern = ${JSON.stringify(intern)}`);
  }
  const req = calls[0];
  const sent = req ? JSON.parse(req.opts.body) : null;
  if (calls.length === 1 && req.url === ENDPOINT && req.opts.redirect === 'error' && req.opts.method === 'POST'
      && req.opts.headers['website-path'] === 'tiktok'
      && sent.keyword === '' && sent.limit === 100 && sent.offset === 0) {
    pass('tiktok.fetch() POSTs the whole-board search with redirect:"error" and website-path: tiktok');
  } else {
    fail(`tiktok.fetch() request = ${JSON.stringify(req)}`);
  }

  // listingIdentity: the exact triple, and the same posting at a second URL is already seen.
  const { isOfferSeen, markOfferSeen, listingIdentityToken } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);
  const id = regular?.listingIdentity;
  if (id?.ats_provider === 'tiktok' && id?.board_slug === 'tiktok' && id?.posting_id === '7711870212988291333' && Object.keys(id).length === 3) {
    pass('tiktok.fetch() returns the tiktok/tiktok/<id> listingIdentity');
  } else {
    fail(`tiktok listingIdentity = ${JSON.stringify(id)}`);
  }
  const seen = new Set();
  markOfferSeen(regular, seen);
  const sameElsewhere = { ...regular, url: 'https://lifeattiktok.com/position/7711870212988291333/detail' };
  if (isOfferSeen(sameElsewhere, seen)) pass('the same TikTok posting at another URL is already seen');
  else fail('the same TikTok posting at another URL was not recognised');
  if (listingIdentityToken(intern) !== listingIdentityToken(regular) && !isOfferSeen(intern, seen)) pass('a different posting id is a different listing');
  else fail('a different posting id collided');

  // ── rows: skipped, encoded, padded ──
  const odd = await provider.fetch({ name: 'Acme', careers_url: SITE }, {
    sleep: async () => {},
    fetchJson: async () => ({ code: 0, data: { count: 7, job_post_list: [
      post('', 'No id'),
      post('7100', ''),
      null,
      post('..', 'Dot dot'),
      post('\uD800bad', 'Bad'),
      post(' 7200 ', 'Padded'),
      { ...post('a b/1', 'Spaced'), city_info: null, recruit_type: null, description: '', requirement: '' },
    ] } }),
  });
  const byTitle = Object.fromEntries(odd.map((r) => [r.title, r]));
  if (odd.length === 2 && byTitle.Padded && byTitle.Spaced) pass('tiktok.fetch() drops rows without a title or a usable id and keeps the rest of the page');
  else fail(`tiktok.fetch() odd rows = ${JSON.stringify(odd.map((r) => r.title))}`);
  if (byTitle.Spaced?.url === 'https://lifeattiktok.com/search/a%20b%2F1') pass('tiktok posting URLs go through safeEncodeURIComponent');
  else fail(`encoded url = ${byTitle.Spaced?.url}`);
  if (byTitle.Padded && !('listingIdentity' in byTitle.Padded)) pass('tiktok.fetch() keeps a padded-id row for URL dedup but omits its listingIdentity');
  else fail(`padded row = ${JSON.stringify(byTitle.Padded)}`);
  const bare = byTitle.Spaced;
  if (bare && bare.location === '' && !('locations' in bare) && !('description' in bare) && !('employmentType' in bare)) {
    pass('tiktok.fetch() omits locations, description and employmentType when the row has none');
  } else {
    fail(`bare row = ${JSON.stringify(bare)}`);
  }

  // ── empty vs broken ──
  const empty = await provider.fetch({ name: 'Acme', careers_url: SITE }, {
    sleep: async () => {}, fetchJson: async () => ({ code: 0, message: 'ok', data: { job_post_list: [], count: 0 } }),
  });
  if (Array.isArray(empty) && empty.length === 0 && !empty.truncated) pass('tiktok.fetch() returns [] for a present-and-empty job_post_list');
  else fail(`empty board = ${JSON.stringify(empty)}`);
  let brokenThrew = 0;
  const broken = [null, 'invalid request', 7, [], {}, { code: 0 }, { code: 0, data: {} }, { code: 0, data: { job_post_list: null } },
    { code: 0, data: { job_post_list: {} } }, { code: 1001, message: 'invalid website path', data: null }];
  for (const body of broken) {
    try {
      await provider.fetch({ name: 'Acme', careers_url: SITE }, { sleep: async () => {}, fetchJson: async () => body });
    } catch (e) {
      if (/^tiktok: /.test(e.message)) brokenThrew++;
    }
  }
  if (brokenThrew === broken.length) pass('tiktok.fetch() throws a named error for a non-object, a missing or wrong-typed list and a non-zero code');
  else fail(`tiktok broken shapes: ${brokenThrew}/${broken.length} threw`);

  // ── pagination ──
  const fullCalls = [];
  const full = await quiet(() => provider.fetch({ name: 'Acme', careers_url: SITE }, boardCtx(3444, fullCalls)));
  if (full.result.length === 3444 && fullCalls.length === 35 && !full.result.truncated && full.lines.length === 0
      && fullCalls.every((c, i) => c.opts.redirect === 'error' && JSON.parse(c.opts.body).offset === i * 100)) {
    pass('tiktok.fetch() reads a 3,444-posting board to its short last page, untruncated, redirect:"error" on every page');
  } else {
    fail(`full board: ${full.result.length} postings in ${fullCalls.length} calls, lines ${JSON.stringify(full.lines)}`);
  }
  const exactCalls = [];
  const exact = await quiet(() => provider.fetch({ name: 'Acme', careers_url: SITE }, boardCtx(300, exactCalls)));
  if (exact.result.length === 300 && exactCalls.length === 4 && !exact.result.truncated) pass('tiktok.fetch() ends an exact-multiple board on its empty page');
  else fail(`exact board: ${exact.result.length} in ${exactCalls.length} calls`);
  // No page cap (old: 60 pages by default, 200 at most): a 50,000-posting board (8x the old
  // default, 2.5x the old ceiling) is read whole and ends on its exact-multiple empty page.
  const bigCalls = [];
  const big = await quiet(() => provider.fetch({ name: 'Acme', careers_url: SITE }, boardCtx(50000, bigCalls)));
  if (bigCalls.length === 501 && big.result.length === 50000 && new Set(big.result.map((j) => j.url)).size === 50000
      && !boardTruncation(big.result) && big.lines.length === 0) {
    pass('tiktok.fetch() reads a 50,000-posting board whole (old cap 60 pages / max 200), no warning');
  } else {
    fail(`big board: ${bigCalls.length} calls, ${big.result.length} postings, ${JSON.stringify(big.result.truncated)}, ${JSON.stringify(big.lines)}`);
  }
  // A board that ends exactly on the entry's max_pages is still reported entry-limit:
  // without one more request "exactly full" cannot be told from "more".
  const atCapCalls = [];
  const atCap = await quiet(() => provider.fetch({ name: 'Acme', careers_url: SITE, max_pages: 3 }, boardCtx(300, atCapCalls)));
  if (atCapCalls.length === 3 && atCap.result.length === 300 && boardTruncation(atCap.result)?.reason === 'entry-limit' && atCap.lines.length === 1) {
    pass('tiktok.fetch() reports a board read to the entry max_pages as entry-limit');
  } else {
    fail(`board ending at the limit: ${atCapCalls.length} calls, ${JSON.stringify(atCap.result.truncated)}, ${JSON.stringify(atCap.lines)}`);
  }
  const limCalls = [];
  const lim = await quiet(() => provider.fetch({ name: 'Acme', careers_url: SITE, max_pages: 5 }, boardCtx(50000, limCalls)));
  const limT = boardTruncation(lim.result);
  if (limCalls.length === 5 && lim.result.length === 500 && limT?.reason === 'entry-limit' && limT?.total === 50000
      && lim.lines.length === 1 && /Acme partly read \(entry-limit, 500 of 50000/.test(lim.lines[0])) {
    pass('tiktok entry max_pages is an explicit sample, reported partial (entry-limit) with the board count');
  } else fail(`entry limit: ${limCalls.length} calls, ${JSON.stringify(limT)}, ${JSON.stringify(lim.lines)}`);
  // A count that understates the board never ends the walk early.
  const underCtx = boardCtx(450, []);
  const realFetch = underCtx.fetchJson;
  underCtx.fetchJson = async (url, opts) => { const r = await realFetch(url, opts); r.data.count = 200; return r; };
  const under = await quiet(() => provider.fetch({ name: 'Acme', careers_url: SITE }, underCtx));
  if (under.result.length === 450 && !under.result.truncated) pass('tiktok.fetch() never treats count as the end of the board');
  else fail(`understated count: ${under.result.length} postings`);

  // ── probe ──
  const probeCalls = [];
  const probe = await quiet(() => provider.fetch({ name: 'Acme', careers_url: SITE }, boardCtx(3444, probeCalls, { maxPages: 1 })));
  if (probeCalls.length === 1 && probe.result.length === 100 && !probe.result.truncated && probe.lines.length === 0) {
    pass('tiktok.fetch() reads exactly one page under ctx.maxPages: 1, silently');
  } else {
    fail(`probe: ${probeCalls.length} calls, ${JSON.stringify(probe.lines)}`);
  }
  class ProbeStop extends Error {}
  let stop = null;
  try {
    await provider.fetch({ name: 'Acme', careers_url: SITE }, { maxPages: 1, sleep: async () => {}, fetchJson: async () => { throw new ProbeStop('budget'); } });
  } catch (e) { stop = e; }
  if (stop instanceof ProbeStop) pass('tiktok.fetch() propagates a ctx.fetchJson rejection unwrapped during a probe');
  else fail(`probe rejection = ${stop}`);

  // ── transient failure ──
  let attempts = 0;
  const flaky = boardCtx(3444, []);
  const okFetch = flaky.fetchJson;
  flaky.fetchJson = async (url, opts) => {
    if (JSON.parse(opts.body).offset === 200) { attempts++; throw Object.assign(new Error('HTTP 503'), { status: 503 }); }
    return okFetch(url, opts);
  };
  const flakyRun = await quiet(() => provider.fetch({ name: 'Acme', careers_url: SITE }, flaky));
  if (attempts > 1 && flakyRun.result.length === 200 && flakyRun.result.truncated?.reason === 'fetch-error'
      && flakyRun.lines.some((l) => /truncated at page 3 \(200 jobs\): HTTP 503/.test(l)) && !flakyRun.lines.some((l) => l.includes('max_pages'))) {
    pass('tiktok.fetch() retries a 503 mid-walk, then keeps the pages read, marks the board fetch-error and does not blame max_pages');
  } else {
    fail(`mid-walk 503: attempts=${attempts}, ${flakyRun.result.length} postings, ${JSON.stringify(flakyRun.result.truncated)}, lines=${JSON.stringify(flakyRun.lines)}`);
  }
  // Rows with a blank id are not all "the same row": distinct rows on two
  // full pages keep the walk going (PRRT_kwDOR50T8s7FbUn8).
  {
    const calls = [];
    const blank = await provider.fetch({ name: 'Acme', careers_url: SITE }, {
      sleep: async () => {},
      fetchJson: async (url, opts) => {
        const { offset } = JSON.parse(opts.body);
        calls.push(offset);
        const n = offset < 200 ? 100 : 3;
        return { code: 0, data: { count: 0, job_post_list: Array.from({ length: n }, (_, i) => ({ ...post(String(8000000000000000000n + BigInt(offset + i)), `Blank ${offset + i}`), id: '' })) } };
      },
    });
    if (calls.join(',') === '0,100,200' && !blank.truncated) pass('tiktok.fetch() keeps walking past full pages of blank-id rows');
    else fail(`blank ids: offsets ${calls.join(',')} truncated=${JSON.stringify(blank.truncated)}`);
  }
  let firstErr = null;
  try {
    await provider.fetch({ name: 'Acme', careers_url: SITE }, {
      sleep: async () => {}, fetchJson: async () => { throw Object.assign(new Error('HTTP 400'), { status: 400 }); },
    });
  } catch (e) { firstErr = e; }
  if (firstErr && /HTTP 400/.test(firstErr.message)) pass('tiktok.fetch() fails the entry when the first page fails');
  else fail(`first-page failure = ${firstErr}`);
} catch (e) {
  fail(`tiktok provider tests crashed: ${e.stack || e.message}`);
}
