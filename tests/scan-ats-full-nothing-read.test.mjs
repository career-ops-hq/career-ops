// A full sweep that could not download one company list, or that no board
// answered, read nothing, yet exited 0: the web scheduler recorded the outage as
// "success, 0 matching roles". It exits 2 now, as scan.mjs does when every
// target failed, and still exits 0 when at least one board answered. A sweep
// that DNS failures stopped before any board answered exits 2 as well.
//
// Run: node --test tests/scan-ats-full-nothing-read.test.mjs

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

// CAREER_OPS_CONNECTION_SCOPE=0 below sends every request through this fake.
// By name, a board answers ("up-*"), is a 404 ("gone-*") or a 429 ("busy-*"),
// redirects, which fetch refuses ("moved-*"), answers with JSON that is no board
// ("odd-*"), or answers its list but not the request with the descriptions
// ("half-*"). The resolver refuses to look up a "dns-*" board, which is what
// stops a sweep after 50 in a row. A Workday board answers its first
// page of two. The Y Combinator portfolio, when it is up, holds one company,
// which Ashby does not know. careers.example.com is a site of no known vendor.
// FAKE_LISTS serves a company list. FAKE_WORKABLE is
// the status Workable answers its feed request with. Every other address refuses
// the connection. Short retry waits run at once; longer timers keep their real
// delay.
const PRELOAD = `const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...args) => realSetTimeout(fn, ms < 2000 ? 0 : ms, ...args);
globalThis.fetch = async (url, init) => {
  if (String(url).includes('/up-')) return new Response(JSON.stringify({ jobs: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
  if (String(url).includes('/gone-')) return new Response('', { status: 404 });
  if (String(url).includes('/busy-')) return new Response('', { status: 429 });
  if (String(url).includes('/dns-')) throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('getaddrinfo EAI_AGAIN'), { code: 'EAI_AGAIN' }) });
  if (String(url).includes('/moved-')) throw Object.assign(new TypeError('fetch failed'), { cause: new Error('unexpected redirect') });
  const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  if (String(url).includes('/odd-')) return json({});
  if (String(url).includes('/half-') && !String(url).includes('content=true')) return json({ jobs: [{ title: 'Data Engineer', absolute_url: 'https://job-boards.greenhouse.io/half-1/jobs/1', updated_at: new Date().toISOString(), location: { name: 'Remote' } }] });
  if (process.env.FAKE_YC && String(url).startsWith('https://api.ycombinator.com/')) return json({ companies: [{ name: 'Example Seed', slug: 'example-seed' }], totalPages: 1 });
  if (process.env.FAKE_YC === 'ashby-404' && String(url).includes('ashbyhq.com')) return new Response('', { status: 404 });
  if (String(url).startsWith('https://careers.example.com/')) return new Response('<html>Jobs</html>', { status: 200, headers: { 'content-type': 'text/html' } });
  if (process.env.FAKE_LISTS && String(url).endsWith('_companies.json')) return json(['down-1']);
  if (process.env.FAKE_WORKABLE && String(url).startsWith('https://www.workable.com/')) return new Response(null, { status: Number(process.env.FAKE_WORKABLE) });
  if (String(url).includes('/wday/cxs/') && JSON.parse(init.body).offset === 0) {
    const jobPostings = Array.from({ length: 20 }, (_, i) => ({ title: 'Nurse ' + i, externalPath: '/job/Remote/Nurse_JR' + i, postedOn: 'Posted Today', locationsText: 'Remote' }));
    return new Response(JSON.stringify({ total: 40, jobPostings }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) });
};
`;

async function sweep({ lists = {}, args = ['--json'], ats = 'greenhouse,ashby', history = '', yc = '', freshLists = '', savedFeed = false, workable = '' }) {
  const dir = mkdtempSync(join(tmpdir(), 'co-full-nothing-read-'));
  try {
    const cache = join(dir, 'data', 'cache', 'ats-companies');
    mkdirSync(cache, { recursive: true });
    writeFileSync(join(dir, 'portals.yml'), 'title_filter:\n  positive:\n    - engineer\n');
    for (const [name, companies] of Object.entries(lists)) writeFileSync(join(cache, `${name}.json`), JSON.stringify(companies));
    if (savedFeed) {
      writeFileSync(join(cache, 'workable.xml.gz'), gzipSync(`<?xml version="1.0"?><source><publisher>Workable</publisher><job><title>Data Engineer</title><date>${new Date().toUTCString()}</date><url>https://apply.workable.com/j/A1</url><company>Example GmbH</company><city>Berlin</city><country>DE</country></job></source>`));
      writeFileSync(join(cache, 'workable.meta.json'), JSON.stringify({ lastModified: new Date().toUTCString() }));
    }
    if (history) writeFileSync(join(dir, 'data', 'scan-history.tsv'), `url\tfirst_seen\tportal\ttitle\tcompany\tstatus\n${[history].flat().map((url) => `${url}\t2026-11-20\tgreenhouse-api\tData Engineer\tExampleCo\tadded\n`).join('')}`);
    const preload = join(dir, 'preload.mjs');
    writeFileSync(preload, PRELOAD);
    const env = { ...process.env };
    for (const name of Object.keys(env)) if (name.toUpperCase().startsWith('CAREER_OPS_')) delete env[name];
    // Async, so the runs below go side by side: each waits seconds, not CPU.
    const child = spawn(process.execPath, ['--import', pathToFileURL(preload).href, join(ROOT, 'scan-ats-full.mjs'), ...(ats ? ['--ats', ats] : []), ...args], {
      cwd: ROOT,
      timeout: 120_000,
      env: { ...env, CAREER_OPS_ROOT: dir, CAREER_OPS_DNS_LOOKUPS_PER_MIN: '0', CAREER_OPS_HOST_PACING: '0', CAREER_OPS_CONNECTION_SCOPE: '0', FAKE_YC: yc, FAKE_LISTS: freshLists, FAKE_WORKABLE: workable },
    });
    const out = { stdout: '', stderr: '' };
    for (const name of ['stdout', 'stderr']) child[name].setEncoding('utf8').on('data', (chunk) => { out[name] += chunk; });
    return await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', (status, signal) => resolve({ status, signal, ...out }));
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const lastLine = (text) => text.trim().split('\n').at(-1);

describe('a sweep that read nothing', { concurrency: true }, () => {
  test('no company list could be downloaded: exit 2, the cause last on stderr, the JSON result still printed', async () => {
    const r = await sweep({});
    assert.equal(r.status, 2, describeSpawn(r));
    assert.match(lastLine(r.stderr), /^Error: no company list could be downloaded \(greenhouse, ashby\), so nothing was read\./);
    const json = JSON.parse(r.stdout);
    assert.deepEqual(json.datasetStatus, { greenhouse: 'empty', ashby: 'empty' });
    assert.equal(json.companiesScanned, 0);
  });

  test('without --json: exit 2, and no "Nothing new."', async () => {
    const r = await sweep({ args: [] });
    assert.equal(r.status, 2, describeSpawn(r));
    assert.match(lastLine(r.stderr), /^Error: no company list could be downloaded/);
    assert.doesNotMatch(r.stdout, /Nothing new/);
  });

  test('no board answered: exit 2', async () => {
    const r = await sweep({ lists: { greenhouse: ['down-1', 'down-2'], ashby: ['down-3'] } });
    assert.equal(r.status, 2, describeSpawn(r));
    assert.match(lastLine(r.stderr), /^Error: no board answered \(3 tried\), so nothing was read\./);
    // The breakdown by cause is still printed, and still in the JSON result.
    assert.match(r.stderr, /by cause: +3 connection\n/);
    assert.deepEqual(JSON.parse(r.stdout).unreachableByCause, { connection: 3 });
  });

  test('stopped by DNS failures before any board answered: exit 2 too, with the checkpoint kept', async () => {
    const outage = Array.from({ length: 60 }, (_, i) => `dns-${i}`);
    for (const args of [['--json'], []]) {
      const r = await sweep({ ats: 'greenhouse', lists: { greenhouse: outage }, args });
      assert.equal(r.status, 2, describeSpawn(r));
      assert.match(lastLine(r.stderr), /^Error: no board answered \(\d+ tried\) before DNS failures stopped the sweep, so nothing was read\./);
      if (args.length) assert.deepEqual([JSON.parse(r.stdout).stoppedByOutage, JSON.parse(r.stdout).outageCheckpointWritten], [true, true]);
      else assert.doesNotMatch(r.stdout, /Nothing new/);
    }
    // A board answered before the lookups failed: a stop the next run continues.
    const r = await sweep({ ats: 'greenhouse', lists: { greenhouse: ['up-1', ...outage] } });
    assert.equal(r.status, 0, describeSpawn(r));
    assert.equal(JSON.parse(r.stdout).stoppedByOutage, true);
    assert.doesNotMatch(r.stderr, /^Error:/m);
  });

  test('a reply to the company-list download is not a reply from a board', async () => {
    const r = await sweep({ ats: 'greenhouse', freshLists: '1' });
    assert.equal(r.status, 2, describeSpawn(r));
    assert.match(lastLine(r.stderr), /^Error: no board answered \(1 tried\), so nothing was read\./);
  });

  test('a saved Workable feed read while Workable is out of reach is no answer; its matches are kept', async () => {
    const withBoards = await sweep({ ats: 'greenhouse,workable', lists: { greenhouse: ['down-1', 'down-2'] }, savedFeed: true });
    assert.equal(withBoards.status, 2, describeSpawn(withBoards));
    assert.match(lastLine(withBoards.stderr), /^Error: no board answered \(2 tried\), so only the saved workable feed was read\./);
    const json = JSON.parse(withBoards.stdout);
    assert.deepEqual([json.datasetStatus.workable, json.companiesScanned, json.offers.length], ['stale', 3, 1]);
    const alone = await sweep({ ats: 'workable', savedFeed: true });
    assert.equal(alone.status, 2, describeSpawn(alone));
    assert.match(lastLine(alone.stderr), /^Error: no company list could be downloaded \(workable\), so only the saved workable feed was read\./);
    assert.match(alone.stderr, /workable: could not download the feed \(.+\); reading the saved copy/);
  });

  test('a Workable that refuses its feed answered, without a saved copy too', async () => {
    for (const lists of [{}, { greenhouse: ['down-1'] }]) {
      const r = await sweep({ ats: lists.greenhouse ? 'greenhouse,workable' : 'workable', lists, workable: '429' });
      assert.equal(r.status, 0, describeSpawn(r));
      assert.equal(JSON.parse(r.stdout).datasetStatus.workable, 'empty');
      assert.match(r.stderr, /workable: could not read .+429/);
    }
    // Out of reach and without a copy, it is a list that could not be downloaded.
    const down = await sweep({ ats: 'workable' });
    assert.equal(down.status, 2, describeSpawn(down));
    assert.match(lastLine(down.stderr), /^Error: no company list could be downloaded \(workable\), so nothing was read\./);
  });

  test('a Workable that answers is an answer, also when it refuses its feed or says it is unchanged', async () => {
    for (const [workable, status] of [['429', 'stale'], ['304', 'ok']]) {
      const r = await sweep({ ats: 'greenhouse,workable', lists: { greenhouse: ['down-1'] }, savedFeed: true, workable });
      assert.equal(r.status, 0, describeSpawn(r));
      assert.equal(JSON.parse(r.stdout).datasetStatus.workable, status);
    }
  });

  test('a history board that does not answer counts too', async () => {
    for (const [slug, status] of [['down-9', 2], ['gone-9', 0]]) {
      const r = await sweep({ ats: 'greenhouse', lists: { greenhouse: ['down-1'] }, history: `https://job-boards.greenhouse.io/${slug}/jobs/1`, args: ['--history-seeds', '--json'] });
      assert.equal(r.status, status, describeSpawn(r));
      assert.equal(JSON.parse(r.stdout).companiesScanned, 2);
    }
  });

  test('a reply to a host probe is not a reply from a board', async () => {
    const r = await sweep({ ats: 'greenhouse', lists: { greenhouse: ['down-1'] }, history: ['https://job-boards.greenhouse.io/down-9/jobs/1', 'https://careers.example.com/jobs/1'], args: ['--history-seeds', '--probe-unknown-hosts', '--json'] });
    assert.equal(r.status, 2, describeSpawn(r));
    assert.match(lastLine(r.stderr), /^Error: no board answered \(2 tried\)/);
  });

  test('one board that answers is enough for exit 0, with a 404, a 429 or a refused redirect too', async () => {
    for (const lists of [{ greenhouse: ['moved-1', 'down-1'] }, { greenhouse: ['up-1', 'down-2'], ashby: ['down-3'] }, { greenhouse: ['gone-1', 'down-1'] }, { greenhouse: ['busy-1'] }]) {
      const r = await sweep({ lists });
      assert.equal(r.status, 0, describeSpawn(r));
      assert.doesNotMatch(r.stderr, /^Error:/m);
    }
  });

  test('a reply the scanner cannot use is still a reply', async () => {
    // JSON that is no board, and a board that stops answering after its list.
    for (const slug of ['odd-1', 'half-1']) {
      const r = await sweep({ ats: 'greenhouse', lists: { greenhouse: [slug] } });
      assert.equal(r.status, 0, `${slug}\n${describeSpawn(r)}`);
      const json = JSON.parse(r.stdout);
      assert.deepEqual([json.companiesScanned, json.unreachableBoards], [1, 1], slug);
    }
  });

  test('a portfolio seed alone follows the same rule', async () => {
    const seeds = (yc) => sweep({ ats: '', args: ['--seeds', 'yc', '--json'], yc });
    const [noList, noBoard, oneReply] = await Promise.all([seeds(''), seeds('up'), seeds('ashby-404')]);
    assert.equal(noList.status, 2, describeSpawn(noList));
    assert.match(lastLine(noList.stderr), /^Error: no company list could be downloaded \(yc\), so nothing was read\./);
    // The portfolio came through, its one company did not.
    assert.equal(noBoard.status, 2, describeSpawn(noBoard));
    assert.match(lastLine(noBoard.stderr), /^Error: no board answered \(1 tried\)/);
    // Ashby's 404 is a reply, although Greenhouse then refused the connection.
    assert.equal(oneReply.status, 0, describeSpawn(oneReply));
  });

  test('a board read only in part was read: it counts as an error, and the sweep exits 0', async () => {
    const r = await sweep({ ats: 'workday', lists: { workday: ['acme|wd5|careers'] } });
    assert.equal(r.status, 0, describeSpawn(r));
    const json = JSON.parse(r.stdout);
    assert.deepEqual([json.companiesScanned, json.unreachableBoards], [1, 1]);
  });

  test('lists that were downloaded and hold no company: nothing failed, exit 0', async () => {
    const r = await sweep({ lists: { greenhouse: [], ashby: [] } });
    assert.equal(r.status, 0, describeSpawn(r));
  });
});
