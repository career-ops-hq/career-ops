// tests/scan-standalone-exit.test.mjs — a standalone scanner whose every
// target fails exits 2, like scan.mjs (#5720).
//
// The scanners used to exit 0 (SEEK exited 1), so cron or the web scheduler
// recorded an outage as a clean run with nothing new. tests/scan-exit.test.mjs
// covers the shared rule. This runs each scanner's real main() against a site
// that never answers, so a scanner that stops calling the rule fails here.
//
// Offline: fetch() is stubbed, and `playwright` resolves to a browser whose
// pages never load.
//
// Run:  node --test tests/scan-standalone-exit.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const FAKE_BROWSER = new URL('./helpers/fake-playwright-register.mjs', import.meta.url).href;
const NO_FETCH = `data:text/javascript,${encodeURIComponent('globalThis.fetch = async () => new Response("gone", { status: 404 });')}`;

const PAGE_REFUSED = 'net::ERR_CONNECTION_REFUSED (fake page)';

// `reason` is the failure the stub causes. Without it, a scanner that trips over
// the stub itself would pass as a board that could not be read.
const SCANNERS = {
  'scan-dayforce.mjs': {
    portals: 'dayforce_boards:\n  - name: Example Co\n    tenant: exampleco\n    board: CANDIDATEPORTAL\n    culture: en-US\n',
    unit: 'Dayforce board',
    reason: `exampleco: ${PAGE_REFUSED}`,
  },
  'scan-interamt.mjs': { portals: 'interamt_searches:\n  - was: Informatik\n', unit: 'Interamt search', reason: `"Informatik": ${PAGE_REFUSED}` },
  'scan-seek.mjs': { portals: 'seek_searches:\n  - keyword: developer\n', unit: 'SEEK search', reason: 'developer-jobs: HTTP 404' },
  'scan-topdev.mjs': { portals: 'topdev_searches:\n  - keyword: backend\n', unit: 'TopDev search', reason: `"backend" page 1: ${PAGE_REFUSED}` },
};

/** Runs a scanner's CLI with `portals` as its portals.yml and nothing of the developer's. */
function scan(t, script, portals, flag) {
  const dir = mkdtempSync(join(tmpdir(), 'co-standalone-exit-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10 }));
  mkdirSync(join(dir, 'data'));
  writeFileSync(join(dir, 'portals.yml'), portals);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('CAREER_OPS_')));
  return spawnSync(process.execPath, ['--import', FAKE_BROWSER, '--import', NO_FETCH, join(ROOT, script), flag], {
    cwd: dir, env: { ...env, CAREER_OPS_ROOT: dir }, encoding: 'utf-8', timeout: 60_000,
  });
}

for (const [script, { portals, unit, reason }] of Object.entries(SCANNERS)) {
  test(`${script} exits 2 when no target could be read`, (t) => {
    const r = scan(t, script, portals, '--dry-run');
    assert.equal(r.status, 2, describeSpawn(r));
    assert.match(r.stderr, new RegExp(`Error: every ${unit} failed \\(1 of 1\\)`));
    assert.ok(`${r.stdout}${r.stderr}`.includes(reason), describeSpawn(r));
  });

  test(`${script} --help documents exit 2`, (t) => {
    const r = scan(t, script, portals, '--help');
    assert.equal(r.status, 0, describeSpawn(r));
    assert.match(r.stdout, /Exit status: 0 when the scan ran, 1 on a configuration or fatal error, 2 when every/);
  });
}
