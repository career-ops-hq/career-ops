// tests/scan-interamt-sweep-date-floor.test.mjs — a partial Interamt sweep
// never advances the next run's date floor.
//
// scan-interamt.mjs flushes scan-history rows after EACH keyword so a kill
// mid-sweep keeps what it already found (#7608). But loadLastScanDate() used
// to derive the next run's "already scanned through" floor from the max
// first_seen date among interamt rows on disk. A run that dies after keyword
// 1 of N already has today's date on those rows, so the next run's floor
// silently jumped to today even though keywords 2..N were never searched —
// postings under those keywords published before today would be skipped as
// stale. The fix: the floor now lives in a dedicated marker written only
// once a run has attempted every configured keyword; a partial run never
// reaches that write, so the floor stays where the last full sweep left it.
//
// Runs in a child process: scan-interamt.mjs reads getCareerOpsRoot() and
// SCAN_HISTORY_PATH at import time, and other suites in the same process may
// already have those baked in from a different fixture root.
import { pass, fail, NODE, ROOT } from './helpers.mjs';
import { execFileSync, spawnSync } from 'child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { tmpdir } from 'os';

console.log('\nscan-interamt sweep-date floor — a partial sweep does not advance it');

const root = mkdtempSync(join(tmpdir(), 'career-ops-interamt-sweep-'));
mkdirSync(join(root, 'data'), { recursive: true });

const LAST_SWEEP = '2026-11-20';
const PARTIAL_RUN_DATE = '2026-11-23';

writeFileSync(join(root, 'data', 'interamt-sweep-state.json'), JSON.stringify({ lastCompleteSweep: LAST_SWEEP }) + '\n');

// Scan-history row a crashed run (dead after keyword 1) would have flushed
// before dying — dated the day it ran, not the last complete sweep.
writeFileSync(join(root, 'data', 'scan-history.tsv'), [
  'url\tfirst_seen\tportal\ttitle\tcompany\tstatus',
  `https://interamt.de/koop/app/stelle?id=1\t${PARTIAL_RUN_DATE}\tinteramt\tReferent\tStadt\tadded`,
  '',
].join('\n'));

const probeSource = `
  const scan = await import(process.argv.at(-1));
  process.stdout.write(JSON.stringify({ lastScanDate: scan.loadLastScanDate()?.toISOString().slice(0, 10) ?? null }));
`;

try {
  const env = { ...process.env, CAREER_OPS_ROOT: root };
  for (const name of ['CAREER_OPS_DATA_DIR', 'CAREER_OPS_SCAN_HISTORY']) delete env[name];
  const out = JSON.parse(execFileSync(NODE, [
    '--input-type=module', '-e', probeSource,
    pathToFileURL(join(ROOT, 'scan-interamt.mjs')).href,
  ], { env, encoding: 'utf8' }));

  if (out.lastScanDate === LAST_SWEEP) {
    pass(`a scan-history row from a partial run (dated ${PARTIAL_RUN_DATE}) does not move the floor past the last complete sweep (${LAST_SWEEP})`);
  } else {
    fail(`expected the floor to stay at ${LAST_SWEEP}, got ${out.lastScanDate}`);
  }

  // Now simulate a full sweep finishing: the marker should advance, and take
  // over from row-scanning entirely.
  const fullSweepSource = `
    const scan = await import(process.argv.at(-1));
    scan.recordSweepComplete('${PARTIAL_RUN_DATE}');
    process.stdout.write(JSON.stringify({ lastScanDate: scan.loadLastScanDate()?.toISOString().slice(0, 10) ?? null }));
  `;
  const out2 = JSON.parse(execFileSync(NODE, [
    '--input-type=module', '-e', fullSweepSource,
    pathToFileURL(join(ROOT, 'scan-interamt.mjs')).href,
  ], { env, encoding: 'utf8' }));

  if (out2.lastScanDate === PARTIAL_RUN_DATE) {
    pass(`recordSweepComplete() advances the floor once a run finishes every keyword`);
  } else {
    fail(`expected the floor to advance to ${PARTIAL_RUN_DATE} after a full sweep, got ${out2.lastScanDate}`);
  }

  // A --keyword run only ever searches one keyword, never the full
  // configured list, so shouldAdvanceSweepMarker() must refuse it even
  // outside --dry-run.
  const keywordRunSource = `
    const scan = await import(process.argv.at(-1));
    process.stdout.write(JSON.stringify({
      fullSweep: scan.shouldAdvanceSweepMarker({ dryRun: false, singleKeyword: null }),
      keywordRun: scan.shouldAdvanceSweepMarker({ dryRun: false, singleKeyword: 'Softwareentwickler' }),
      dryRun: scan.shouldAdvanceSweepMarker({ dryRun: true, singleKeyword: null }),
    }));
  `;
  const out3 = JSON.parse(execFileSync(NODE, [
    '--input-type=module', '-e', keywordRunSource,
    pathToFileURL(join(ROOT, 'scan-interamt.mjs')).href,
  ], { env, encoding: 'utf8' }));

  if (out3.fullSweep === true && out3.keywordRun === false && out3.dryRun === false) {
    pass(`shouldAdvanceSweepMarker() advances only on a full, non-dry-run sweep (--keyword: ${out3.keywordRun}, --dry-run: ${out3.dryRun})`);
  } else {
    fail(`expected {fullSweep:true, keywordRun:false, dryRun:false}, got ${JSON.stringify(out3)}`);
  }

  // A sweep in which a keyword's search threw attempted that keyword but
  // never read it, so the gate must refuse it too.
  const failedRunSource = `
    const scan = await import(process.argv.at(-1));
    process.stdout.write(JSON.stringify({
      oneFailed: scan.shouldAdvanceSweepMarker({ dryRun: false, singleKeyword: null, failed: 1 }),
      noneFailed: scan.shouldAdvanceSweepMarker({ dryRun: false, singleKeyword: null, failed: 0 }),
    }));
  `;
  const out4 = JSON.parse(execFileSync(NODE, [
    '--input-type=module', '-e', failedRunSource,
    pathToFileURL(join(ROOT, 'scan-interamt.mjs')).href,
  ], { env, encoding: 'utf8' }));

  if (out4.oneFailed === false && out4.noneFailed === true) {
    pass('shouldAdvanceSweepMarker() refuses a sweep in which a keyword search failed');
  } else {
    fail(`expected {oneFailed:false, noneFailed:true}, got ${JSON.stringify(out4)}`);
  }
} catch (err) {
  fail(`scan-interamt-sweep-date-floor probe crashed: ${err.message}`);
}

// End to end: a full run whose every keyword search fails (Interamt down,
// DNS failure) exits non-zero and leaves the marker where it was. A loader
// hook stands a fake browser in for lib/hardened-chromium.mjs whose goto()
// rejects the way a network outage does; the scanner code runs unmodified.
try {
  const e2eRoot = mkdtempSync(join(tmpdir(), 'career-ops-interamt-failed-sweep-'));
  mkdirSync(join(e2eRoot, 'data'), { recursive: true });
  writeFileSync(join(e2eRoot, 'portals.yml'), 'interamt_searches:\n  - was: Informatiker\n  - was: Softwareentwickler\n');
  const markerPath = join(e2eRoot, 'data', 'interamt-sweep-state.json');
  writeFileSync(markerPath, JSON.stringify({ lastCompleteSweep: LAST_SWEEP }) + '\n');

  const stubDir = mkdtempSync(join(tmpdir(), 'career-ops-interamt-stub-'));
  const fake = join(stubDir, 'fake-chromium.mjs');
  writeFileSync(fake, `
export const chromium = {
  async launch() {
    return {
      async newContext() {
        return {
          async newPage() {
            return {
              async goto(url) { throw new Error('net::ERR_NAME_NOT_RESOLVED at ' + url); },
              locator() { return { first() { return this; }, async isVisible() { return false; } }; },
            };
          },
          async close() {},
        };
      },
      async close() {},
    };
  },
};
`);
  const hooks = join(stubDir, 'hooks.mjs');
  writeFileSync(hooks, `
const FAKE = ${JSON.stringify(pathToFileURL(fake).href)};
export async function resolve(specifier, context, nextResolve) {
  if (specifier === './lib/hardened-chromium.mjs') return { url: FAKE, shortCircuit: true };
  return nextResolve(specifier, context);
}
`);
  const register = join(stubDir, 'register.mjs');
  writeFileSync(register, `import { register } from 'node:module';
register(${JSON.stringify(pathToFileURL(hooks).href)});
`);

  const env = { ...process.env, CAREER_OPS_ROOT: e2eRoot };
  for (const name of ['CAREER_OPS_DATA_DIR', 'CAREER_OPS_SCAN_HISTORY', 'CAREER_OPS_TRACKER', 'CAREER_OPS_PROFILE']) delete env[name];
  const r = spawnSync(NODE, [
    '--no-deprecation', '--import', pathToFileURL(register).href, join(ROOT, 'scan-interamt.mjs'),
  ], { cwd: e2eRoot, env, encoding: 'utf8', timeout: 60000 });

  const marker = JSON.parse(readFileSync(markerPath, 'utf8'));
  if (r.status !== 0 && marker.lastCompleteSweep === LAST_SWEEP) {
    pass(`a run whose keyword searches all failed exits ${r.status} and leaves the floor at ${LAST_SWEEP}`);
  } else {
    fail(`expected a non-zero exit and the floor at ${LAST_SWEEP}, got exit ${r.status} and ${marker.lastCompleteSweep}\n${r.stdout}\n${r.stderr}`);
  }
} catch (err) {
  fail(`scan-interamt failed-sweep run crashed: ${err.message}`);
}
