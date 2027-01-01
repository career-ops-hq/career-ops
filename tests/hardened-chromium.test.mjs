// tests/hardened-chromium.test.mjs — lib/hardened-chromium.mjs is the
// `chromium` every launch that loads third-party pages imports. Its one job:
// launch() and launchPersistentContext() must route through the egress proxy
// options (lib/egress-proxy.mjs `egressLaunchOptions`), and every other
// property must pass through to Playwright's chromium untouched (bound, so
// destructured calls keep their receiver).
//
// Until now only the proxy itself was tested (tests/egress-proxy*.test.mjs);
// nothing pinned that the hardened wrapper actually applies it on BOTH entry
// points. A regression that dropped the proxy option from one launch path
// would re-open the redirect-hop SSRF hole the module exists to close.
//
// No browser is launched and no network is touched: a copy of the real
// module source with the 'playwright' specifier rewritten to a fake module
// (same directory, so its './egress-proxy.mjs' import still resolves to the
// real proxy logic) is written to a temp dir and imported from there. The
// browser is still declared as required: the module under test is the launch
// wrapper itself, so a path that ends up needing Playwright's real chromium
// should be selected by `test-all.mjs --needs browser` rather than silently
// skipping, and required-tools-declared.test.mjs matches on the source.
//
// Run: node --test tests/hardened-chromium.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { toolRequired } from './required-tools.mjs';
import { toolUnavailable } from './helpers.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const LIB_DIR = join(ROOT, 'lib');

// Keep the declaration in code, not in a comment: required-tools-declared
// reads the source with comments stripped. The suite itself never launches a
// browser, but the module under test is the launch wrapper, so declaring the
// tool is what selects this suite in the tool-suites job instead of leaving
// it on no CI job at all (tests/required-tools.mjs, #5758).
if (!toolRequired('browser')) {
  toolUnavailable('browser', 'hardened-chromium wrapper tests declared for the browser job; the fake seam needs no real browser');
}

const calls = { launch: [], launchPersistentContext: [] };
globalThis.__hardenedChromiumCalls = calls;

let chromium;
let loadError = null;
let scratchDir = null;
try {
  scratchDir = mkdtempSync(join(tmpdir(), 'co-hardened-chromium-'));
  // A sibling fake satisfies the rewritten 'playwright' specifier; the calls
  // registry rides on globalThis because the copied module cannot import the
  // test's locals.
  writeFileSync(join(scratchDir, 'fake-playwright.mjs'), `
    export const chromium = {
      __marker: 'fake-playwright-chromium',
      version: '0.0.0-fake',
      async launch(options) {
        globalThis.__hardenedChromiumCalls.launch.push(options);
        return { launchedWith: options };
      },
      async launchPersistentContext(userDataDir, options) {
        globalThis.__hardenedChromiumCalls.launchPersistentContext.push({ userDataDir, options });
        return { launchedWith: options, userDataDir };
      },
      // Reads its own receiver on purpose: a destructured call must still
      // receive the fake target, which only a bound pass-through gives it.
      connect(options) { return { connectedWith: options, receiver: this }; },
    };
  `);
  const source = readFileSync(join(LIB_DIR, 'hardened-chromium.mjs'), 'utf8');
  const egressUrl = pathToFileURL(join(LIB_DIR, 'egress-proxy.mjs')).href;
  const fakeUrl = pathToFileURL(join(scratchDir, 'fake-playwright.mjs')).href;
  const rewritten = source
    .replace(/from\s+'playwright'/, `from ${JSON.stringify(fakeUrl)}`)
    .replace(/from\s+'\.\/egress-proxy\.mjs'/, `from ${JSON.stringify(egressUrl)}`);
  assert.notEqual(rewritten, source, 'the specifier rewrite must actually happen');
  const copyPath = join(scratchDir, 'hardened-chromium-under-test.mjs');
  writeFileSync(copyPath, rewritten);
  ({ chromium } = await import(pathToFileURL(copyPath).href));
} catch (err) {
  loadError = err;
}

test('hardened-chromium loads with a substituted playwright seam', () => {
  assert.equal(loadError, null, loadError?.stack);
  assert.ok(chromium, 'the module must export a chromium object');
});

test('launch() sends options through the egress proxy and returns the browser', async (t) => {
  if (!chromium) return t.skip('module did not load');
  calls.launch.length = 0;
  const browser = await chromium.launch({ headless: true });
  assert.equal(calls.launch.length, 1, 'the underlying launch must be called exactly once');
  const seen = calls.launch[0];
  assert.equal(seen.headless, true, 'caller options survive the proxy rewrite');
  assert.ok(
    typeof seen.proxy?.server === 'string' && seen.proxy.server.length > 0,
    `a proxy server must be injected, got ${JSON.stringify(seen.proxy)}`,
  );
  assert.equal(browser.launchedWith, seen, "the caller gets back the browser the proxy-wrapped launch produced");
});

test('launchPersistentContext() sends options through the egress proxy too', async (t) => {
  if (!chromium) return t.skip('module did not load');
  calls.launchPersistentContext.length = 0;
  const ctx = await chromium.launchPersistentContext('/tmp/profile', { headless: false });
  assert.equal(calls.launchPersistentContext.length, 1);
  const seen = calls.launchPersistentContext[0];
  assert.equal(seen.userDataDir, '/tmp/profile', 'the user data dir passes through untouched');
  assert.equal(seen.options.headless, false, 'caller options survive');
  assert.ok(
    typeof seen.options.proxy?.server === 'string' && seen.options.proxy.server.length > 0,
    'persistent launches must be proxied exactly like one-shot launches',
  );
  assert.equal(ctx.userDataDir, '/tmp/profile');
});

test('unguarded properties pass through bound to the target', async (t) => {
  if (!chromium) return t.skip('module did not load');
  assert.equal(chromium.__marker, 'fake-playwright-chromium');
  assert.equal(chromium.version, '0.0.0-fake');
  const { connect } = chromium;
  const out = connect({ wsEndpoint: 'ws://127.0.0.1:1' });
  assert.equal(out.connectedWith.wsEndpoint, 'ws://127.0.0.1:1', 'a destructured method keeps its receiver');
  // The proxy binds to the raw Playwright target, not to itself; the marker
  // proves the receiver is that fake target rather than undefined.
  assert.equal(out.receiver?.__marker, 'fake-playwright-chromium', 'the receiver must be the fake target, not undefined');
});

test.after(() => {
  if (scratchDir) rmSync(scratchDir, { recursive: true, force: true });
  delete globalThis.__hardenedChromiumCalls;
});
