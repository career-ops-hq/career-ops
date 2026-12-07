// tests/scan-ats-full-rate-limit-stop.test.mjs — sustained Greenhouse
// throttling must stop the directory sweep and leave a resumable checkpoint
// instead of converting every remaining live board into an unreachable one.
//
// Run: node --test tests/scan-ats-full-rate-limit-stop.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CHECKPOINT_REL = join('data', 'cache', 'ats-full-checkpoint.json');

function runSweep({ preloadBody, companies = 30, args = [] }) {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-rate-limit-stop-'));
  writeFileSync(join(dir, 'portals.yml'), 'title_filter:\n  positive:\n    - engineer\n', 'utf8');
  mkdirSync(join(dir, 'data', 'cache', 'ats-companies'), { recursive: true });
  writeFileSync(
    join(dir, 'data', 'cache', 'ats-companies', 'greenhouse.json'),
    JSON.stringify(companies),
    'utf8',
  );
  const preload = join(dir, 'preload.mjs');
  writeFileSync(preload, preloadBody, 'utf8');
  const env = {
    ...process.env,
    CAREER_OPS_ROOT: dir,
    CAREER_OPS_DATA_DIR: '',
    CAREER_OPS_PROFILE: '',
    CAREER_OPS_PORTALS: '',
    CAREER_OPS_PIPELINE: '',
    CAREER_OPS_SCAN_HISTORY: '',
    CAREER_OPS_TRACKER: '',
    CAREER_OPS_DNS_LOOKUPS_PER_MIN: '0',
    CAREER_OPS_CONNECTION_SCOPE: '0',
  };
  delete env.CAREER_OPS_TRUST_PROXY_EGRESS;
  const result = spawnSync(process.execPath, [
    '--import', pathToFileURL(preload).href,
    join(ROOT, 'scan-ats-full.mjs'),
    '--ats', 'greenhouse', '--json', ...args,
  ], { cwd: ROOT, env, encoding: 'utf8', timeout: 30_000 });
  return {
    result,
    checkpointPath: join(dir, CHECKPOINT_REL),
    readCheckpoint: () => JSON.parse(readFileSync(join(dir, CHECKPOINT_REL), 'utf8')),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function throttledPreload(status) {
  return `globalThis.fetch = async () => new Response('{}', {
  status: ${status},
  headers: { 'content-type': 'application/json' },
});
`;
}

for (const status of [429, 403]) {
  test(`sustained HTTP ${status} stops Greenhouse and writes a resume checkpoint`, () => {
    const companies = Array.from({ length: 30 }, (_, i) => `throttled-co-${i}`);
    const { result, checkpointPath, readCheckpoint, cleanup } = runSweep({ preloadBody: throttledPreload(status), companies });
    try {
      assert.equal(result.status, 0, result.stderr);
      const summary = JSON.parse(result.stdout);
      assert.equal(summary.stoppedByOutage, true, JSON.stringify(summary));
      assert.equal(summary.outageCheckpointWritten, true, JSON.stringify(summary));
      assert.equal(summary.rateLimitedBoards > 0, true, JSON.stringify(summary));
      assert.equal(existsSync(checkpointPath), true);
      const checkpoint = readCheckpoint();
      assert.equal(checkpoint.current?.name, 'greenhouse');
      assert.equal(Number.isInteger(checkpoint.current?.resumeAt), true);
      assert.equal(checkpoint.current.resumeAt > 0 && checkpoint.current.resumeAt < 30, true);
      assert.match(result.stderr, /throttling this client/i);
      // The resume line names the throttle, not the DNS-outage stop's resolver.
      assert.match(result.stderr, /Rerun with --resume once the host stops throttling/);
      assert.doesNotMatch(result.stderr, /resolver recovers/);
    } finally {
      cleanup();
    }
  });
}

test('a successful listing that cannot match resets the sustained-throttle run', () => {
  const companies = Array.from({ length: 12 }, (_, i) => (
    i % 3 === 2 ? `ok-co-${i}` : `fail-co-${i}`
  ));
  const preloadBody = `const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json' },
});
globalThis.fetch = async (url) => {
  const slug = String(url).match(/boards\\/([^/]+)\\/jobs/)?.[1] || '';
  if (slug.startsWith('ok-co-')) {
    return json({ jobs: [{ title: 'Sales Lead', absolute_url: 'https://example.com/sales', first_published: new Date().toISOString() }] });
  }
  return json({}, 429);
};
`;
  const { result, cleanup } = runSweep({ preloadBody, companies });
  try {
    assert.equal(result.status, 0, result.stderr);
    const summary = JSON.parse(result.stdout);
    assert.equal(summary.stoppedByOutage, false, JSON.stringify(summary));
    assert.equal(summary.companiesScanned, 12, JSON.stringify(summary));
    assert.equal(summary.rateLimitedBoards, 8, JSON.stringify(summary));
  } finally {
    cleanup();
  }
});

test('a stopped directory sweep does not continue into VC seed scanning', () => {
  const companies = Array.from({ length: 30 }, (_, i) => `throttled-co-${i}`);
  const { result, cleanup } = runSweep({ preloadBody: throttledPreload(429), companies, args: ['--seeds', 'yc'] });
  try {
    assert.equal(result.status, 0, result.stderr);
    const summary = JSON.parse(result.stdout);
    assert.equal(summary.stoppedByOutage, true, JSON.stringify(summary));
    assert.doesNotMatch(result.stderr, /Y Combinator Portfolio/);
  } finally {
    cleanup();
  }
});

test('VC seed scanning still runs after a normally completed directory sweep', () => {
  const companies = Array.from({ length: 3 }, (_, i) => `ok-co-${i}`);
  const preloadBody = `const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json' },
});
globalThis.fetch = async (url) => {
  const href = String(url);
  if (href.includes('api.ycombinator.com')) return json({ companies: [], page: 1, totalPages: 1 });
  return json({ jobs: [{ title: 'Sales Lead', absolute_url: 'https://example.com/sales', first_published: new Date().toISOString() }] });
};
`;
  const { result, cleanup } = runSweep({ preloadBody, companies, args: ['--seeds', 'yc'] });
  try {
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /Y Combinator Portfolio/);
  } finally {
    cleanup();
  }});
