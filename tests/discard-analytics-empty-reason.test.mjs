// tests/discard-analytics-empty-reason.test.mjs — an empty or blank --reason is
// a usage error, not "no filter".
//
// `--reason ""` (what a shell variable that expanded to nothing passes) was read
// as no --reason at all, so the summary covered every reason rather than the
// one asked for, at exit 0. `--reason "   "` matched no entry and reported
// "No matching entries", also at exit 0. `--reason=` was already refused, and
// `--log ""` is refused the same way (discard-analytics-empty-log.test.mjs).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const root = mkdtempSync(join(tmpdir(), 'discard-analytics-reason-'));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));
mkdirSync(join(root, 'data'));
writeFileSync(join(root, 'data', 'discard.log'), [
  '2026-11-20T10:00:00Z\thttps://example.com/title-job\ttitle_mismatch',
  '2026-11-21T10:00:00Z\t7\thttps://example.com/score-job\tbelow-min-score',
  '',
].join('\n'));

function run(...args) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toUpperCase().startsWith('CAREER_OPS_')) delete env[key];
  env.CAREER_OPS_ROOT = root;
  const r = spawnSync(process.execPath, [join(ROOT, 'discard-analytics.mjs'), ...args], { cwd: root, encoding: 'utf-8', env, timeout: 60_000 });
  assert.equal(r.error, undefined, describeSpawn(r));
  return r;
}

test('an empty or blank --reason exits 1 instead of summarizing every reason', () => {
  for (const args of [['--reason', ''], ['--reason', '   '], ['--reason=']]) {
    const r = run(...args);
    assert.equal(r.status, 1, `${JSON.stringify(args)}\n${describeSpawn(r)}`);
    assert.match(r.stderr, /--reason requires a value/);
    assert.doesNotMatch(r.stdout, /title_mismatch|below-min-score|No matching entries/);
  }
});

test('control: a named --reason keeps that reason only, and no --reason keeps every reason', () => {
  const named = run('--reason', 'below-min');
  assert.equal(named.status, 0, describeSpawn(named));
  assert.match(named.stdout, /below-min-score/);
  assert.doesNotMatch(named.stdout, /title_mismatch/);
  const all = run();
  assert.equal(all.status, 0, describeSpawn(all));
  assert.match(all.stdout, /title_mismatch/);
  assert.match(all.stdout, /below-min-score/);
});
