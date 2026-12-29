// tests/scan-ats-full-seed-rate-limits.test.mjs — seed passes scan the same
// Greenhouse boards as the directory sweep, so a board that exhausts its
// rate-limit retries must be included in the summary's rate-limited count in
// both seed modes.
//
// Run: node --test tests/scan-ats-full-seed-rate-limits.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const { runHistorySeedScan, runSeedScan } = await import(pathToFileURL(join(ROOT, 'scan-ats-full.mjs')).href);
const { SEED_SOURCES } = await import(pathToFileURL(join(ROOT, 'seeds/vc-portfolios.mjs')).href);
const { default: greenhouse } = await import(pathToFileURL(join(ROOT, 'providers/greenhouse.mjs')).href);

function ctxAlwaysRefusing(status) {
  const calls = [];
  return {
    calls,
    ctx: {
      fetchJson: async (url) => {
        calls.push(url);
        throw Object.assign(new Error(`HTTP ${status}`), { status });
      },
      sleep: async () => {},
    },
  };
}

const seedOpts = () => ({
  limit: 10,
  shuffle: false,
  sinceDays: 3,
  includeUndated: false,
  titleFilter: null,
  locationFilter: null,
  contentFilter: null,
  titleFilterConfig: null,
  blacklist: [],
  verbose: false,
  json: false,
});

test('--seeds counts a Greenhouse board that exhausts rate-limit retries', async () => {
  const originalFetch = SEED_SOURCES.yc.fetch;
  SEED_SOURCES.yc.fetch = async () => [{
    name: 'Acme',
    slug: 'acme',
    url: '',
    ats: 'greenhouse',
    ats_id: 'acme',
    source: 'yc',
  }];
  try {
    const { ctx, calls } = ctxAlwaysRefusing(403);
    const result = await runSeedScan('yc', seedOpts(), ctx, new Set(), 'Y Combinator Portfolio', undefined, []);

    assert.equal(result.errors, 1);
    assert.equal(result.rateLimitedBoards, 1);
    assert.equal(calls.length, 3);
  } finally {
    SEED_SOURCES.yc.fetch = originalFetch;
  }
});

test('--history-seeds counts a Greenhouse board that exhausts rate-limit retries', async () => {
  const { ctx, calls } = ctxAlwaysRefusing(403);
  const seeds = [{
    vendor: 'greenhouse',
    company: 'Acme',
    careersUrl: 'https://job-boards.greenhouse.io/acme',
  }];

  const result = await runHistorySeedScan(
    seeds,
    new Map([['greenhouse', greenhouse]]),
    { atsExplicit: false, ats: [], skipVendors: [], limit: 10, shuffle: false, companyTimeoutMs: 10_000, verbose: false },
    ctx,
    async () => {},
  );

  assert.equal(result.total, 1);
  assert.equal(result.errors, 1);
  assert.equal(result.rateLimitedBoards, 1);
  assert.equal(calls.length, 3);
});

function runCliSeedScan(args, { historySeed = false, preloadBody = '' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-seed-rate-limit-'));
  try {
    writeFileSync(join(dir, 'portals.yml'), 'title_filter:\n  positive:\n    - engineer\n', 'utf8');
    mkdirSync(join(dir, 'data', 'cache', 'ats-companies'), { recursive: true });
    writeFileSync(join(dir, 'data', 'cache', 'ats-companies', 'greenhouse.json'), '[]', 'utf8');
    if (historySeed) {
      const rows = [
        'https://job-boards.greenhouse.io/acme/jobs/1\t2026-09-01\tgreenhouse\tEngineer\tAcme\tadded\tRemote',
      ];
      if (historySeed === 'two') {
        rows.push('https://job-boards.greenhouse.io/beta/jobs/2\t2026-09-01\tgreenhouse\tEngineer\tBeta\tadded\tRemote');
      }
      writeFileSync(
        join(dir, 'data', 'scan-history.tsv'),
        'url\tfirst_seen\tportal\ttitle\tcompany\tstatus\tlocation\n'
          + rows.map((row) => row + '\n').join(''),
        'utf8',
      );
    }
    const preload = join(dir, 'preload.mjs');
    writeFileSync(preload, `globalThis.fetch = async (input) => {
  const href = typeof input === 'string' ? input : input.url;
  const json = (status, body = {}) => new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
  if (href.includes('api.ycombinator.com')) {
    return json(200, {
      companies: [{ name: 'Acme', slug: 'acme', website: 'https://acme.example' }],
      page: 1,
      totalPages: 1,
      nextPage: null,
    });
  }
  if (href.includes('ashby')) return json(404);
  if (href.includes('greenhouse')) return json(403);
  return json(404);
};
${preloadBody}
`, 'utf8');
    const env = {
      ...process.env,
      CAREER_OPS_ROOT: dir,
      CAREER_OPS_DATA_DIR: '',
      CAREER_OPS_PROFILE: '',
      CAREER_OPS_PORTALS: '',
      CAREER_OPS_PIPELINE: '',
      CAREER_OPS_SCAN_HISTORY: '',
      CAREER_OPS_TRACKER: '',
      CAREER_OPS_DNS_LOOKUPS_PER_MIN: '0', CAREER_OPS_HOST_PACING: '0',
      // The fetch stub must see history-seed requests too; a private undici
      // connection scope would bypass globalThis.fetch.
      CAREER_OPS_CONNECTION_SCOPE: '0',
    };
    delete env.CAREER_OPS_TRUST_PROXY_EGRESS;
    return spawnSync(process.execPath, [
      '--import', pathToFileURL(preload).href,
      join(ROOT, 'scan-ats-full.mjs'),
      '--json', '--dry-run', ...args,
    ], { cwd: ROOT, env, encoding: 'utf8', timeout: 30_000 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('--seeds includes an exhausted Greenhouse rate limit in the final JSON total', () => {
  const result = runCliSeedScan(['--seeds', 'yc']);
  assert.equal(result.status, 0, result.stderr);
  const summary = JSON.parse(result.stdout);
  assert.equal(summary.unreachableBoards, 1);
  assert.equal(summary.rateLimitedBoards, 1);
});

test('--history-seeds includes an exhausted Greenhouse rate limit in the final JSON total', () => {
  const result = runCliSeedScan(['--ats', 'greenhouse', '--history-seeds'], { historySeed: true });
  assert.equal(result.status, 0, result.stderr);
  const summary = JSON.parse(result.stdout);
  assert.equal(summary.unreachableBoards, 1, JSON.stringify(summary));
  assert.equal(summary.rateLimitedBoards, 1, JSON.stringify(summary));
});

test('--history-seeds publishes a rate-limited failure to the SIGTERM partial JSON', () => {
  const result = runCliSeedScan(['--ats', 'greenhouse', '--history-seeds', '--verbose'], {
    historySeed: 'two',
    preloadBody: `const error = console.error;
console.error = (...args) => {
  error(...args);
  if (String(args[0]).includes('greenhouse-history/Acme')) setImmediate(() => process.emit('SIGTERM'));
};
globalThis.fetch = async (input) => {
  const href = typeof input === 'string' ? input : input.url;
  const json = (status, body = {}) => new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
  if (href.includes('/boards/acme/')) return json(403);
  if (href.includes('/boards/beta/')) return new Promise(() => {});
  return json(404);
};`,
  });
  assert.equal(result.status, 0, result.stderr);
  const summary = JSON.parse(result.stdout);
  assert.equal(summary.stoppedEarly, true);
  assert.equal(summary.companiesScanned, 1, JSON.stringify(summary));
  assert.equal(summary.rateLimitedBoards, 1, JSON.stringify(summary));
});

test('--seeds publishes a rate-limited failure to the SIGTERM partial JSON', () => {
  const result = runCliSeedScan(['--seeds', 'yc', '--verbose'], {
    preloadBody: `const error = console.error;
console.error = (...args) => {
  error(...args);
  if (String(args[0]).includes('yc/Acme')) setImmediate(() => process.emit('SIGTERM'));
};
globalThis.fetch = async (input) => {
  const href = typeof input === 'string' ? input : input.url;
  const json = (status, body = {}) => new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
  if (href.includes('api.ycombinator.com')) {
    return json(200, {
      companies: [
        { name: 'Acme', slug: 'acme', website: 'https://acme.example' },
        { name: 'Beta', slug: 'beta', website: 'https://beta.example' },
      ],
      page: 1,
      totalPages: 1,
      nextPage: null,
    });
  }
  if (href.includes('ashby')) return json(404);
  if (href.includes('/boards/acme/')) return json(403);
  if (href.includes('/boards/beta/')) return new Promise(() => {});
  return json(404);
};`,
  });
  assert.equal(result.status, 0, result.stderr);
  const summary = JSON.parse(result.stdout);
  assert.equal(summary.stoppedEarly, true);
  assert.equal(summary.companiesScanned, 1, JSON.stringify(summary));
  assert.equal(summary.rateLimitedBoards, 1, JSON.stringify(summary));
});
