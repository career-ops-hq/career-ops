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

function runThrottledSweep(status) {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-rate-limit-stop-'));
  writeFileSync(join(dir, 'portals.yml'), 'title_filter:\n  positive:\n    - engineer\n', 'utf8');
  mkdirSync(join(dir, 'data', 'cache', 'ats-companies'), { recursive: true });
  writeFileSync(
    join(dir, 'data', 'cache', 'ats-companies', 'greenhouse.json'),
    JSON.stringify(Array.from({ length: 30 }, (_, i) => `throttled-co-${i}`)),
    'utf8',
  );
  const preload = join(dir, 'preload.mjs');
  writeFileSync(preload, `globalThis.fetch = async () => new Response('{}', {
  status: ${status},
  headers: { 'content-type': 'application/json' },
});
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
    CAREER_OPS_DNS_LOOKUPS_PER_MIN: '0',
    CAREER_OPS_CONNECTION_SCOPE: '0',
  };
  delete env.CAREER_OPS_TRUST_PROXY_EGRESS;
  const result = spawnSync(process.execPath, [
    '--import', pathToFileURL(preload).href,
    join(ROOT, 'scan-ats-full.mjs'),
    '--ats', 'greenhouse', '--json',
  ], { cwd: ROOT, env, encoding: 'utf8', timeout: 30_000 });
  return {
    result,
    checkpointPath: join(dir, CHECKPOINT_REL),
    readCheckpoint: () => JSON.parse(readFileSync(join(dir, CHECKPOINT_REL), 'utf8')),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

for (const status of [429, 403]) {
  test(`sustained HTTP ${status} stops Greenhouse and writes a resume checkpoint`, () => {
    const { result, checkpointPath, readCheckpoint, cleanup } = runThrottledSweep(status);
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
    } finally {
      cleanup();
    }
  });
}
