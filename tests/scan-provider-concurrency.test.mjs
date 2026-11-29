// tests/scan-provider-concurrency.test.mjs — a provider's account-wide limit
// becomes a per-provider fetch cap.
//
// scan.mjs fetches 10 sources at once (SCAN_CONCURRENCY) and buckets them by
// hostname, which cannot express a limit that belongs to the ACCOUNT: Apify
// counts concurrent Actor runs (5 on its lower tiers), so ten Apify entries in
// flight get HTTP 402 "concurrent-runs-limit-exceeded" on the surplus. Those
// entries then read as permanent failures even though nothing was wrong with
// them.
//
// portals.yml now carries the limit, in the user layer, because it is a
// property of the user's account:
//
//   provider_concurrency:
//     apify: 5
//
// The cap groups every entry of that provider into one pool, defaults to
// today's behaviour when absent, and can only narrow the global scan.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCAN = pathToFileURL(join(ROOT, 'scan.mjs')).href;
const {
  parallelFetch,
  companyFetchHost,
  companyFetchPoolOptions,
  resolveProviderConcurrency,
  SCAN_CONCURRENCY,
} = await import(SCAN);

const apify = { id: 'apify' };
const greenhouse = { id: 'greenhouse', detect: () => ({ url: 'https://boards-api.greenhouse.io/v1/boards/acme/jobs' }) };
const apifyTarget = (n) => ({ name: `Apify search ${n}`, provider: 'apify', _provider: apify });
const greenhouseTarget = (n) => ({ name: `Employer ${n}`, careers_url: `https://boards-api.greenhouse.io/v1/boards/acme${n}/jobs`, _provider: greenhouse });

test('a portals.yml provider_concurrency cap is read and clamped to the global scan cap', () => {
  // Fixed fixtures state the global limit they mean: the resolver's default is
  // SCAN_CONCURRENCY, which is whatever CAREER_OPS_SCAN_CONCURRENCY says.
  const configured = resolveProviderConcurrency({ provider_concurrency: { apify: 5 } }, { globalLimit: 10 });
  assert.equal(configured.get('apify'), 5);

  // A string number is what a hand-written YAML file often produces.
  assert.equal(resolveProviderConcurrency({ provider_concurrency: { apify: '3' } }, { globalLimit: 10 }).get('apify'), 3);

  // A cap can only narrow the scan: 50 is the global width, not 50.
  assert.equal(resolveProviderConcurrency({ provider_concurrency: { apify: 50 } }, { globalLimit: 10 }).get('apify'), 10);
  // The default ceiling is the real global width, whatever the environment says.
  assert.equal(
    resolveProviderConcurrency({ provider_concurrency: { apify: 80 } }, { globalLimit: SCAN_CONCURRENCY }).get('apify'),
    Math.min(80, SCAN_CONCURRENCY),
  );
});

test('an absent, misshapen or non-numeric cap leaves the scan as it was', () => {
  for (const config of [
    undefined,
    null,
    {},
    { provider_concurrency: [] },
    { provider_concurrency: 'apify' },
    { provider_concurrency: { apify: 0 } },
    { provider_concurrency: { apify: -2 } },
    { provider_concurrency: { apify: 2.5 } },
    { provider_concurrency: { apify: 'lots' } },
    { provider_concurrency: { apify: '' } },
    { provider_concurrency: { '': 5 } },
  ]) {
    assert.equal(resolveProviderConcurrency(config).size, 0, `config: ${JSON.stringify(config)}`);
  }
});

test('every entry of the capped provider shares one fetch pool', () => {
  const targets = [apifyTarget(1), apifyTarget(2), greenhouseTarget(1)];
  const limits = resolveProviderConcurrency({ provider_concurrency: { apify: 5 } }, { globalLimit: 10 });
  const pool = companyFetchPoolOptions(targets, 10, limits);

  // The bucket is the provider, not a hostname: Apify entries carry no
  // careers_url or api URL at all, so a hostname bucket would be empty and
  // every one of them would run at the global width.
  assert.equal(companyFetchHost(targets[0], limits), 'provider:apify');
  assert.equal(pool.hostOf(null, 0), 'provider:apify');
  assert.equal(pool.hostOf(null, 1), 'provider:apify');
  assert.equal(pool.hostLimit('provider:apify'), 5);
  // Another provider keeps its own hostname bucket and the plain host limit.
  assert.equal(pool.hostOf(null, 2), 'boards-api.greenhouse.io');
  assert.equal(pool.hostLimit('boards-api.greenhouse.io'), 10);
});

test('a capped provider never exceeds its slots, even with a wider global pool', async () => {
  const targets = [...Array.from({ length: 12 }, (_, i) => apifyTarget(i)), greenhouseTarget(1), greenhouseTarget(2)];
  const limits = resolveProviderConcurrency({ provider_concurrency: { apify: 5 } }, { globalLimit: 10 });
  const active = { apify: 0, other: 0 };
  const peak = { apify: 0, other: 0 };
  let overlapped = false;
  const tasks = targets.map((target) => async () => {
    const group = target._provider.id === 'apify' ? 'apify' : 'other';
    active[group] += 1;
    peak[group] = Math.max(peak[group], active[group]);
    overlapped ||= active.apify > 0 && active.other > 0;
    await new Promise((resolve) => setTimeout(resolve, 40));
    active[group] -= 1;
  });

  await parallelFetch(tasks, 10, () => {}, companyFetchPoolOptions(targets, 10, limits));

  assert.equal(peak.apify, 5, `apify peak ${peak.apify} must be the configured cap`);
  assert.ok(peak.other >= 2, `other providers must not be throttled: peak ${peak.other}`);
  assert.equal(overlapped, true);
});

test('without a cap the same entries fetch at the global width', async () => {
  const targets = Array.from({ length: 12 }, (_, i) => apifyTarget(i));
  let active = 0;
  let peak = 0;
  const tasks = targets.map(() => async () => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 40));
    active -= 1;
  });

  await parallelFetch(tasks, 10, () => {}, companyFetchPoolOptions(targets, 10));

  assert.equal(peak, 10);
});
