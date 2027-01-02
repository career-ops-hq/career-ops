// tests/plugin-provider-merge.test.mjs — scan.mjs calls mergeProviderPlugins() on
// every run. With no config/plugins.yml it must change nothing. A plugin that is
// switched on never replaces a core provider and never matches a company by itself.
// Also what a plugin gets in ctx, and where ctx.fetch refuses to go.

import { after, afterEach, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildCtx, mergeProviderPlugins } from '../plugins/_engine.mjs';

const ENV = ['DEMO_MERGE_TOKEN', 'DEMO_FROM_DOTENV'];
const root = mkdtempSync(join(tmpdir(), 'co-plugin-merge-'));
const realFetch = globalThis.fetch;
const realWarn = console.warn;
before(() => { console.warn = () => {}; });
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const name of ENV) delete process.env[name];
});
after(() => { console.warn = realWarn; rmSync(root, { recursive: true, force: true }); });

let count = 0;
/** Merge into `providers` from a new project with one provider plugin. No `enabled`, no plugins.yml. */
async function merge({ enabled, providers = new Map() } = {}) {
  const project = join(root, String(count++));
  const dir = join(project, 'plugins', 'demo');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    id: 'demo', apiVersion: 1, description: 'demo provider', hooks: ['provider'],
    requiredEnv: ['DEMO_MERGE_TOKEN'], allowedHosts: ['api.example.com'], humanInTheLoop: true,
  }));
  writeFileSync(join(dir, 'index.mjs'), `export default { provider: {
    id: 'demo',
    detect: () => ({ url: 'https://api.example.com' }),
    fetch: async (entry, ctx) => [{ title: entry.name, token: ctx.env.DEMO_MERGE_TOKEN }],
  } };`);
  writeFileSync(join(project, '.env'), 'DEMO_FROM_DOTENV=loaded\n');
  if (enabled !== undefined) {
    mkdirSync(join(project, 'config'));
    writeFileSync(join(project, 'config', 'plugins.yml'), `plugins:\n  demo: { enabled: ${enabled} }\n`);
  }
  await mergeProviderPlugins(providers, { root: project });
  return providers;
}

// First, because the engine reads .env once per process.
test('without config/plugins.yml, or with the plugin switched off, nothing is merged and .env is not read', async () => {
  const core = { id: 'greenhouse' };
  const providers = await merge({ providers: new Map([['greenhouse', core]]) });
  assert.deepEqual([...providers], [['greenhouse', core]]);
  assert.deepEqual([...await merge({ enabled: false })], [], 'listed but switched off');
  assert.equal(process.env.DEMO_FROM_DOTENV, undefined);
});

test('a plugin whose key is missing fails with the name of the key', async () => {
  const stub = (await merge({ enabled: true })).get('demo');
  assert.equal(stub.detect({ name: 'Acme' }), null);
  await assert.rejects(stub.fetch({ name: 'Acme' }), /inactive: missing env DEMO_MERGE_TOKEN/);
});

test('a plugin with its key runs, but never picks a company by itself', async () => {
  process.env.DEMO_MERGE_TOKEN = 'token';
  const provider = (await merge({ enabled: true })).get('demo');
  assert.deepEqual(await provider.fetch({ name: 'Acme' }), [{ title: 'Acme', token: 'token' }]);
  assert.equal(provider.detect({ name: 'Acme' }), null);
});

test('a core provider keeps its id', async () => {
  process.env.DEMO_MERGE_TOKEN = 'token';
  const core = { id: 'demo' };
  const providers = await merge({ enabled: true, providers: new Map([['demo', core]]) });
  assert.equal(providers.get('demo'), core);
});

// Public IP literals as hosts, so nothing here needs DNS.
const CTX = {
  id: 'demo', requiredEnv: ['DEMO_MERGE_TOKEN'], optionalEnv: [],
  allowedHosts: ['93.184.216.34', '93.184.216.35'], allowsLocalhost: false,
};

test('ctx holds the declared keys and the settings, and a plugin cannot change them', () => {
  process.env.DEMO_MERGE_TOKEN = 'token';
  process.env.DEMO_FROM_DOTENV = 'not declared';
  const { env, settings } = buildCtx(CTX, { settings: { label: 'X' } });
  assert.deepEqual(env, { DEMO_MERGE_TOKEN: 'token' });
  assert.deepEqual(settings, { label: 'X' });
  assert.ok(Object.isFrozen(env));
  assert.ok(Object.isFrozen(settings));
});

test('ctx.fetch checks the first URL and every redirect', async () => {
  const redirect = (location) => new Response(null, { status: 302, headers: { location } });
  const requests = [];
  globalThis.fetch = async (url, { headers }) => {
    requests.push({ url, headers });
    if (url.endsWith('/start')) return redirect('https://93.184.216.35/final');
    if (url.endsWith('/unlisted')) return redirect('https://8.8.8.8/x');
    if (url.endsWith('/private')) return redirect('https://10.0.0.1/x');
    return Response.json({ ok: 1 });
  };
  const { fetch } = buildCtx({ ...CTX, allowedHosts: [...CTX.allowedHosts, '10.0.0.1'] });

  await assert.rejects(fetch('http://93.184.216.34/x'), /must use HTTPS/);
  await assert.rejects(fetch('https://8.8.8.8/x'), /not in allowedHosts/);
  await assert.rejects(fetch('https://10.0.0.1/x'), /blocked \(private/, 'listing a private host does not open it');
  assert.deepEqual(requests, []);

  const headers = { Authorization: 'Bearer secret', Accept: 'application/json' };
  const response = await fetch('https://93.184.216.34/start', { headers });
  assert.deepEqual(await response.json(), { ok: 1 });
  assert.deepEqual(requests, [
    { url: 'https://93.184.216.34/start', headers },
    { url: 'https://93.184.216.35/final', headers: { Accept: 'application/json' } },
  ]);

  requests.length = 0;
  await assert.rejects(fetch('https://93.184.216.34/unlisted'), /not in allowedHosts/);
  await assert.rejects(fetch('https://93.184.216.34/private'), /blocked \(private/);
  assert.deepEqual(requests.map(({ url }) => url), ['https://93.184.216.34/unlisted', 'https://93.184.216.34/private']);
});
