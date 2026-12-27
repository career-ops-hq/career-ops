// tests/plugins-apify-and-notion-guards.test.mjs — offline security regression
// tests for plugins/apify/_apify.mjs and plugins/notion/_notion.mjs: API path
// traversal injection rejection, token/timeout validation, and non-JSON error handling.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasToken, normalizeActorId, normalizeRunId, runActor } from '../plugins/apify/_apify.mjs';
import { createNotionClient, normalizeNotionId } from '../plugins/notion/_notion.mjs';

test('apify rejects malformed runId path traversal, whitespace/CRLF tokens, and oversized timeouts', async (t) => {
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });

  assert.equal(hasToken(''), false);
  assert.equal(hasToken('   '), false);
  assert.equal(hasToken('tok\r\nen'), false);
  assert.equal(hasToken('real-token'), true);

  assert.equal(normalizeActorId('owner/actor'), 'owner~actor');
  assert.equal(normalizeRunId('run-123_abc'), 'run-123_abc');
  for (const badRunId of ['../me', 'run/1', 'run?x=1', 'run#frag', 'a..b', '']) {
    assert.throws(() => normalizeRunId(badRunId), /invalid runId/);
  }

  await assert.rejects(
    runActor('owner/actor', {}, { token: '   ' }),
    /APIFY_TOKEN not set/,
  );
  await assert.rejects(
    runActor('owner/actor', {}, { token: 'tok', timeoutMs: 2_147_483_648 }),
    /invalid timeoutMs/,
  );

  let polls = 0;
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('/runs')) {
      return new Response(JSON.stringify({ data: { id: '../users/me?admin=1' } }), { status: 200 });
    }
    polls += 1;
    return new Response('{}', { status: 200 });
  };
  await assert.rejects(runActor('owner/actor', {}, { token: 'valid-token' }), /invalid runId/);
  assert.equal(polls, 0, 'malicious runId must be rejected before polling /actor-runs');
});

test('notion rejects unsafe IDs/paths, encodes cursors, blocks prototype keys, and handles HTML error responses', async () => {
  assert.throws(() => createNotionClient({ token: '  ', parent: 'abc' }), /NOTION_ACCESS_TOKEN/);
  assert.throws(() => createNotionClient({ token: 'bad\ntok', parent: 'abc' }), /NOTION_ACCESS_TOKEN/);

  for (const badId of ['../users/me', 'id?x=1', 'id#frag', 'db/1', '']) {
    assert.throws(() => normalizeNotionId(badId), /Notion invalid/);
  }

  const client = createNotionClient({
    token: 'secret-notion-token',
    parent: 'parent-1234',
    fetch: async (url) => {
      if (String(url).includes('502-page')) {
        return new Response('<html>Bad Gateway</html>', { status: 502 });
      }
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    },
  });

  await assert.rejects(client.api('../users', 'GET'), /unsafe API path/);
  await assert.rejects(client.api('https://evil.example/steal', 'GET'), /unsafe API path/);
  await assert.rejects(client.api('pages/502-page', 'GET'), /-> 502:/);
  await assert.rejects(client.queryDB('../other'), /Notion invalid dataSourceId/);

  const badClient = createNotionClient({
    token: 'secret-notion-token',
    parent: '../users/me',
    fetch: async () => { throw new Error('must not fetch'); },
  });
  await assert.rejects(badClient.resolveDBs(), /Notion invalid parent page id/);

  // Cursor encoding + prototype-safe map
  const pageUrls = [];
  let pageCall = 0;
  const pageClient = createNotionClient({
    token: 'secret-notion-token',
    parent: 'parent-1234',
    fetch: async (url) => {
      const u = String(url);
      pageUrls.push(u);
      if (u.includes('children')) {
        pageCall += 1;
        return new Response(JSON.stringify({
          results: pageCall === 1 ? [{ id: 'db-1', type: 'child_database', child_database: { title: '__proto__' } }] : [],
          has_more: pageCall === 1,
          next_cursor: pageCall === 1 ? 'a&b=c' : null,
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ data_sources: [{ id: 'ds-1' }] }), { status: 200 });
    },
  });
  const dbs = await pageClient.resolveDBs();
  assert.equal(Object.getPrototypeOf(dbs), null);
  assert.equal(dbs['__proto__'], 'ds-1');
  assert.ok(pageUrls.some((u) => u.includes('start_cursor=a%26b%3Dc')));

  // Malformed queryDB / resolveDBs results (first or later page) must throw rather than silently truncate
  let malformedPage = 0;
  const malformedQueryClient = createNotionClient({
    token: 'secret-notion-token',
    parent: 'parent-1234',
    fetch: async (url) => {
      if (String(url).includes('/query')) {
        malformedPage += 1;
        return new Response(JSON.stringify(
          malformedPage === 1
            ? { results: [{ id: 'row-1' }], has_more: true, next_cursor: 'p2' }
            : {},
        ), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    },
  });
  await assert.rejects(malformedQueryClient.queryDB('ds-1'), /missing results array/);
  await assert.rejects(malformedQueryClient.resolveDBs(), /missing results array/);
  assert.deepEqual(await client.queryDB('ds-1'), []);
});
