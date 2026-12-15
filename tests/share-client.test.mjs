// @ts-check
/**
 * The share client against a local server that follows the contract (product-ops spec,
 * 2026-12-15): a 200 with a mix of statuses, paused, 404, 429, 5xx, an answer that is not
 * the contract, and a server that never answers. Only canonical board addresses leave.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SHARE_ENDPOINT, boardsToSend, shareBoards, shareReceipt } from '../lib/share-client.mjs';

/**
 * A server on 127.0.0.1 that answers with `reply(boards)` and records every body it got.
 * @param {(boards: string[]) => {status?: number, body?: any, hang?: boolean}} reply
 */
async function withServer(reply, fn) {
  /** @type {any[]} */
  const bodies = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      bodies.push({ method: req.method, type: req.headers['content-type'], body });
      const r = reply(body.boards ?? []);
      if (r.hang) return; // never answers
      res.writeHead(r.status ?? 200, { 'content-type': 'application/json' });
      res.end(typeof r.body === 'string' ? r.body : JSON.stringify(r.body ?? {}));
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(undefined)));
  const { port } = /** @type {any} */ (server.address());
  try {
    return await fn(`http://127.0.0.1:${port}/api/v1/companies`, bodies);
  } finally {
    server.closeAllConnections?.();
    await new Promise((ok) => server.close(() => ok(undefined)));
  }
}

const A = 'https://jobs.lever.co/acme';
const B = 'https://job-boards.greenhouse.io/bigco';
const C = 'https://jobs.ashbyhq.com/cee';

test('the endpoint is career-ops.org, outside /map/', () => {
  assert.equal(SHARE_ENDPOINT, 'https://career-ops.org/api/v1/companies');
});

test('only canonical board addresses are sent: posting links fold to their board, the rest is dropped', () => {
  assert.deepEqual(boardsToSend([
    'https://jobs.lever.co/acme/1234-abcd',
    'https://jobs.lever.co/acme',
    '# a comment',
    'https://www.linkedin.com/jobs/view/1',
    'not a url',
    'https://job-boards.greenhouse.io/bigco',
  ]), [B, A]);
});

test('a 200 with every status: counted per status, one POST with {boards} only', async () => {
  await withServer((boards) => ({ body: { results: boards.map((b, i) => ({ board: b, status: ['saved', 'known', 'unreadable'][i % 3], ...(i === 1 ? { name: 'BigCo' } : {}) })), saved: 1 } }), async (endpoint, bodies) => {
    const r = await shareBoards([A, B, C], { endpoint });
    assert.deepEqual(r, { endpoint, sent: 3, counts: { saved: 1, known: 1, unreadable: 1, not_accepted: 0 }, ok: true });
    assert.equal(bodies.length, 1);
    assert.equal(bodies[0].method, 'POST');
    assert.equal(bodies[0].type, 'application/json');
    assert.deepEqual(Object.keys(bodies[0].body), ['boards']);
    assert.deepEqual(shareReceipt(r, { listPath: 'data/share-companies.txt' }), [`Sent 3 board addresses to ${new URL(endpoint).host}: 1 saved for review, 1 already known, 1 not taken.`]);
  });
});

test('more than 200 boards go in batches of 200', async () => {
  const many = Array.from({ length: 450 }, (_, i) => `https://jobs.lever.co/co${String(i).padStart(3, '0')}`);
  await withServer((boards) => ({ body: { results: boards.map((b) => ({ board: b, status: 'saved' })) } }), async (endpoint, bodies) => {
    const r = await shareBoards(many, { endpoint });
    assert.deepEqual(bodies.map((b) => b.body.boards.length), [200, 200, 50]);
    assert.equal(r.counts.saved, 450);
  });
});

for (const [label, reply, reason] of /** @type {const} */ ([
  ['paused', { body: { paused: true } }, 'paused'],
  ['404', { status: 404, body: 'not found' }, 'HTTP 404'],
  ['429', { status: 429, body: {} }, 'HTTP 429'],
  ['500', { status: 500, body: 'boom' }, 'HTTP 500'],
  ['not JSON', { body: '<html>' }, 'the answer was not JSON'],
  ['a board it was not sent', { body: { results: [{ board: 'https://jobs.lever.co/other', status: 'saved' }] } }, 'the answer did not follow the contract'],
  ['an unknown status', { body: { results: [{ board: 'https://jobs.lever.co/acme', status: 'maybe' }] } }, 'the answer did not follow the contract'],
  ['no result for the board', { body: { results: [] } }, 'the answer did not follow the contract'],
  ['the same board twice', { body: { results: [{ board: 'https://jobs.lever.co/acme', status: 'saved' }, { board: 'https://jobs.lever.co/acme', status: 'saved' }] } }, 'the answer did not follow the contract'],
])) {
  test(`${label}: nothing counted, not sent, and the receipt points to the local list and the pull request`, async () => {
    await withServer(() => reply, async (endpoint) => {
      const r = await shareBoards([A], { endpoint });
      assert.equal(r.ok, false);
      assert.equal(r.sent, 0);
      assert.equal(r.reason, reason);
      const [line] = shareReceipt(r, { listPath: 'data/share-companies.txt' });
      assert.match(line, /^Not sent \(127\.0\.0\.1:\d+: /);
      assert.match(line, /data\/share-companies\.txt.*employers\/README\.md#share-a-company-you-know/);
    });
  });
}

test('a server that never answers is given up after the timeout, without a retry', async () => {
  await withServer(() => ({ hang: true }), async (endpoint, bodies) => {
    const t0 = Date.now();
    const r = await shareBoards([A], { endpoint, timeoutMs: 300 });
    assert.ok(Date.now() - t0 < 3000);
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'no answer in 0.3 s');
    assert.equal(bodies.length, 1);
  });
});

test('nothing listening: not reachable, and it does not throw', async () => {
  const r = await shareBoards([A], { endpoint: 'http://127.0.0.1:9/api/v1/companies' });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'not reachable');
});

test('employers-gap --send: reads the list, sends the boards, prints the receipt; a failure exits 0', async () => {
  const root = mkdtempSync(join(tmpdir(), 'co-send-'));
  mkdirSync(join(root, 'data'));
  writeFileSync(join(root, 'data', 'share-companies.txt'), `${A}/123\n${B}\n`);
  const script = fileURLToPath(new URL('../employers-gap.mjs', import.meta.url));
  /** @param {string} endpoint */
  const run = (endpoint) => new Promise((ok) => {
    const child = spawn(process.execPath, [script, '--send', 'data/share-companies.txt'], { env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: '', CAREER_OPS_SHARE_ENDPOINT: endpoint } });
    let out = '';
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { out += c; });
    child.on('close', (status) => ok({ status, out }));
  });
  try {
    await withServer((boards) => ({ body: { results: boards.map((b) => ({ board: b, status: 'saved' })) } }), async (endpoint, bodies) => {
      const r = /** @type {any} */ (await run(endpoint));
      assert.equal(r.status, 0, r.out);
      assert.deepEqual(bodies[0].body, { boards: [B, A] });
      assert.match(r.out, /Sent 2 board addresses to 127\.0\.0\.1:\d+: 2 saved for review, 0 already known, 0 not taken\./);
    });
    const down = /** @type {any} */ (await run('http://127.0.0.1:9/api/v1/companies'));
    assert.equal(down.status, 0, down.out);
    assert.match(down.out, /^Not sent \(127\.0\.0\.1:9: not reachable\)\./m);
    assert.equal(readFileSync(join(root, 'data', 'share-companies.txt'), 'utf8'), `${A}/123\n${B}\n`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
