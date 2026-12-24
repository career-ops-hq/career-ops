// tests/plugin-engine-ssrf-guards.test.mjs — manifest host allowlist validation,
// IPv6/trailing-dot/zone-id normalization, and redirect/timer hardening in
// plugins/_net.mjs and plugins/_engine.mjs. All network calls are mocked offline.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildCtx, validateManifest } from '../plugins/_engine.mjs';
import { isLoopbackHost, normalizeHostEntry, resolveAndValidate } from '../plugins/_net.mjs';

function makeTempPluginDir(id = 'test-ssrf-plugin') {
  const parent = mkdtempSync(path.join(tmpdir(), 'career-ops-plugin-ssrf-'));
  const dir = path.join(parent, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'index.mjs'), 'export default {};\n', 'utf8');
  return { parent, dir, id };
}

function validManifest(id, overrides = {}) {
  return {
    id,
    apiVersion: 1,
    description: 'SSRF guard test plugin',
    humanInTheLoop: true,
    hooks: ['ingest'],
    allowedHosts: ['api.example.com'],
    ...overrides,
  };
}

test('normalizeHostEntry and isLoopbackHost handle brackets, zone IDs, and mapped IPv6 accurately', () => {
  assert.equal(normalizeHostEntry('[::1]'), '::1');
  assert.equal(normalizeHostEntry('0:0:0:0:0:0:0:1'), '::1');
  assert.equal(normalizeHostEntry('fe80::1%eth0'), 'fe80::1');
  assert.equal(normalizeHostEntry('API.Example.COM..'), 'api.example.com');

  assert.equal(isLoopbackHost('[::1]'), true);
  assert.equal(isLoopbackHost('0:0:0:0:0:0:0:1'), true);
  assert.equal(isLoopbackHost('::ffff:127.0.0.1'), true);
  assert.equal(isLoopbackHost('[0:0:0:0:0:ffff:127.255.0.1]'), true);
  assert.equal(isLoopbackHost('sub.localhost.'), true);
  // 0.127.0.1 mapped into IPv6 must NOT be treated as 127.0.0.0/8 loopback.
  assert.equal(isLoopbackHost('::ffff:7f:1'), false);
  assert.equal(isLoopbackHost('169.254.169.254'), false);
});

test('validateManifest rejects IPv6/internal/local/port/malformed allowedHosts entries', (t) => {
  const { parent, dir, id } = makeTempPluginDir();
  t.after(() => rmSync(parent, { recursive: true, force: true }));

  const rejectedWithoutLocalhost = [
    ['fe80::1'],
    ['[fe80::1]'],
    ['[::1]'],
    ['0:0:0:0:0:0:0:1'],
    ['[::ffff:127.0.0.1]'],
    ['metadata.google.internal.'],
    ['printer.local'],
    ['service.internal.'],
    ['sub.localhost'],
    ['localhost.'],
    ['api.example.com:8443'],
    ['[::1]:11434'],
    ['[::1].evil.com'],
    ['https://api.example.com'],
    ['fe80::1%eth0'],
    ['*.example.com'],
    [''],
  ];

  for (const allowedHosts of rejectedWithoutLocalhost) {
    assert.equal(
      validateManifest(validManifest(id, { allowedHosts }), dir, id),
      null,
      `expected reject for allowedHosts=${JSON.stringify(allowedHosts)}`,
    );
  }

  // With allowsLocalhost, genuine loopback variants are accepted while
  // ::ffff:7f:1 (0.127.0.1) and bracketed host:port remain rejected.
  assert.ok(validateManifest(validManifest(id, { allowedHosts: ['[::1]', 'sub.localhost'], allowsLocalhost: true }), dir, id));
  assert.equal(validateManifest(validManifest(id, { allowedHosts: ['[::ffff:7f:1]'], allowsLocalhost: true }), dir, id), null);
  assert.equal(validateManifest(validManifest(id, { allowedHosts: ['[::1]:11434'], allowsLocalhost: true }), dir, id), null);
});

test('resolveAndValidate blocks private IPv6, trailing-dot loopback, and .local/.internal without DNS', async () => {
  const boom = () => { throw new Error('lookup must not run'); };

  await assert.rejects(resolveAndValidate('fe80::1%eth0', { allowsLocalhost: true, lookup: boom }), /blocked/);
  await assert.rejects(resolveAndValidate('127.0.0.1.', { allowsLocalhost: false, lookup: boom }), /blocked/);
  await assert.rejects(resolveAndValidate('sub.localhost.', { allowsLocalhost: false, lookup: boom }), /blocked/);
  await assert.rejects(resolveAndValidate('db.internal.', { allowsLocalhost: true, lookup: boom }), /blocked/);
  await assert.rejects(resolveAndValidate('nas.local', { allowsLocalhost: true, lookup: boom }), /blocked/);

  assert.deepEqual(await resolveAndValidate('[::1]', { allowsLocalhost: true, lookup: boom }), ['::1']);
  assert.deepEqual(await resolveAndValidate('0:0:0:0:0:0:0:1', { allowsLocalhost: true, lookup: boom }), ['::1']);

  const subLoopbackLookup = async (h) => {
    assert.equal(h, 'sub.localhost.');
    return [{ address: '127.0.0.1', family: 4 }];
  };
  assert.deepEqual(await resolveAndValidate('sub.localhost.', { allowsLocalhost: true, lookup: subLoopbackLookup }), ['127.0.0.1']);
  await assert.rejects(
    resolveAndValidate('sub.localhost.', { allowsLocalhost: true, lookup: async () => [{ address: '10.0.0.5', family: 4 }] }),
    /blocked address/,
  );
  assert.deepEqual(
    await resolveAndValidate('localhost.', {
      allowsLocalhost: true,
      lookup: async (h) => {
        assert.equal(h, 'localhost.');
        return [{ address: '127.0.0.1', family: 4 }];
      },
    }),
    ['127.0.0.1'],
  );
  await assert.rejects(
    resolveAndValidate('localhost.', { allowsLocalhost: true, lookup: async () => [{ address: '10.0.0.5', family: 4 }] }),
    /blocked address/,
  );

  const seenLookups = [];
  const okLookup = async (h) => {
    seenLookups.push(h);
    return [{ address: '93.184.216.34', family: 4 }];
  };
  assert.deepEqual(await resolveAndValidate('api.example.com.', { lookup: okLookup }), ['93.184.216.34']);
  assert.deepEqual(seenLookups, ['api.example.com.']);
});

test('guardedFetch blocks creds, HTTPS->HTTP downgrades, strips creds across port redirects, and clamps large timeouts', async (t) => {
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });

  const normalizedManifest = {
    id: 'test-ssrf-plugin',
    apiVersion: 1,
    description: 'SSRF runtime guard test',
    hooks: ['ingest'],
    requiredEnv: [],
    optionalEnv: [],
    allowedHosts: ['API.EXAMPLE.COM.', 'LOCALHOST.'],
    allowsLocalhost: false,
    entry: 'index.mjs',
    skill: null,
    humanInTheLoop: true,
    jobPostings: false,
    dir: tmpdir(),
  };

  const ctx = buildCtx(normalizedManifest);
  await assert.rejects(
    ctx.fetch('https://user:pass@api.example.com/v1'),
    /embedded credentials/,
  );
  await assert.rejects(
    ctx.fetch('https://localhost./v1'),
    /requires allowsLocalhost/,
  );

  const localCtx = buildCtx({ ...normalizedManifest, allowsLocalhost: true });
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, headers: { ...init.headers }, signal: init.signal });
    if (calls.length === 1) {
      return new Response(null, {
        status: 302,
        headers: { location: 'https://localhost:9443/next' },
      });
    }
    return new Response('ok', { status: 200 });
  };

  const res = await localCtx.fetch('https://localhost:8443/start', {
    headers: {
      Authorization: 'Bearer secret',
      'Proxy-Authorization': 'Basic abc',
      Cookie: 'sid=xyz',
      'X-Trace': 'keep-me',
    },
  });
  assert.equal(await res.text(), 'ok');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].headers.Authorization, 'Bearer secret');
  assert.equal(calls[1].headers.Authorization, undefined);
  assert.equal(calls[1].headers['Proxy-Authorization'], undefined);
  assert.equal(calls[1].headers.Cookie, undefined);
  assert.equal(calls[1].headers['X-Trace'], 'keep-me');

  // Even with allowsLocalhost=true, HTTPS -> HTTP downgrade redirect is refused.
  globalThis.fetch = async () => new Response(null, {
    status: 302,
    headers: { location: 'http://localhost:11434/downgrade' },
  });
  await assert.rejects(
    localCtx.fetch('https://localhost:8443/start'),
    /HTTPS->HTTP downgrade redirect/,
  );

  // timeoutMs above MAX_TIMER_MS falls back to default instead of firing after 1 ms.
  let seenSignal;
  globalThis.fetch = async (_url, init) => {
    seenSignal = init.signal;
    await new Promise((r) => setTimeout(r, 40));
    return new Response('ok', { status: 200 });
  };
  const slowRes = await localCtx.fetch('https://localhost:8443/slow', { timeoutMs: 2_147_483_648 });
  assert.equal(await slowRes.text(), 'ok');
  assert.equal(seenSignal.aborted, false);
});
