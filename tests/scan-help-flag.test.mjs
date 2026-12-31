// tests/scan-help-flag.test.mjs — scan.mjs must not run a live scan on
// --help or on an unrecognized flag (#2270).
//
// Before this fix, `node scan.mjs --help` never looked at --help at all: it
// fell straight through argument parsing into a full live scan, reading
// portals.yml, hitting every configured ATS, and appending to
// pipeline.md/scan-history.tsv — the exact "unrecognized/mistyped flag
// silently falls through to live behavior" failure class already fixed
// (identically) in scan-ats-full.mjs (#1633/#1635), reply-watch.mjs
// (#2743/#2745) and dedup-tracker.mjs (#2744/#2746), now shared via
// lib/cli-flags.mjs's validateFlags() (#2775).
//
// parseArgs() prints usage or refuses the flag, so most tests call it. Two runs
// of the script show main() parses before it does anything else. They pin
// CAREER_OPS_PORTALS at a path that does not exist: a run that got past the
// flags would stop at "portals.yml not found" rather than scan.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';
import { captureExit } from './helpers/capture-exit.mjs';
import { parseArgs } from '../scan.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const NO_PORTALS = join(tmpdir(), 'career-ops-no-such-portals.yml');
const PORTALS_NOT_FOUND = /portals\.yml not found/i;

function runScan(...args) {
  const r = spawnSync(process.execPath, [join(ROOT, 'scan.mjs'), ...args], {
    cwd: ROOT,
    encoding: 'utf-8',
    timeout: 30_000,
    env: { ...process.env, CAREER_OPS_PORTALS: NO_PORTALS },
  });
  assert.equal(r.error, undefined, `scan.mjs failed to spawn: ${r.error?.message}`);
  assert.equal(r.signal, null, `scan.mjs was killed by ${r.signal} (timeout?)`);
  return { ...r, all: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

const parse = (...args) => captureExit(() => parseArgs(['node', 'scan.mjs', ...args]));

test('--help and -h print usage and exit 0', () => {
  for (const flag of ['--help', '-h']) {
    const r = parse(flag);
    assert.equal(r.status, 0, flag);
    assert.match(r.stdout, /Usage:/);
    assert.match(r.stdout, /node scan\.mjs/);
  }
});

test('an unrecognized flag errors and exits 1, listing the valid ones', () => {
  const r = parse('--bogus-flag');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /unrecognized flag\(s\): --bogus-flag/);
  assert.match(r.stderr, /Valid flags:/);
});

test('--help plus an unrecognized flag still errors (unrecognized check runs before --help)', () => {
  const r = parse('--help', '--bogus-flag');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /unrecognized flag\(s\): --bogus-flag/);
  assert.equal(r.stdout, '', '--help must not print while an unrecognized flag is present');
});

test('a mistyped known flag (--dryrun for --dry-run) is rejected, not silently ignored', () => {
  const r = parse('--dryrun');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /unrecognized flag\(s\): --dryrun/);
});

test('no flags at all is a plain scan, with every option off', () => {
  assert.deepEqual(parse().value, {
    dryRun: false, jsonMode: false, verify: false, headedFallback: false, throttleBaseMs: 0,
    rediscover: false, includeBlacklisted: false, filterCompanyRaw: null, postedBefore: null, effectiveAfter: null, saveJd: false,
  });
});

test('each switch sets its own option', () => {
  for (const [flag, option] of [
    ['--dry-run', 'dryRun'], ['--json', 'jsonMode'], ['--verify', 'verify'], ['--headed-fallback', 'headedFallback'],
    ['--rediscover-404', 'rediscover'], ['--include-blacklisted', 'includeBlacklisted'], ['--include-blocklisted', 'includeBlacklisted'], ['--save-jd', 'saveJd'],
  ]) {
    const { value } = parse(flag);
    assert.deepEqual(Object.keys(value).filter((k) => value[k] === true), [option], flag);
  }
});

test('--since 7 sets the lower bound', () => {
  assert.match(parse('--since', '7').value.effectiveAfter, /^\d{4}-\d{2}-\d{2}$/);
});

test('--since -5 is refused for its value, not misread as an unrecognized flag', () => {
  assert.deepEqual(parse('--since', '-5').value, { error: 'Error: --since expects a positive number of days, got "-5"' });
});

test('the command exits 0 on --help, before it reads portals.yml', () => {
  const r = runScan('--help');
  assert.equal(r.status, 0, describeSpawn(r, `expected exit 0, got ${r.status}`));
  assert.match(r.stdout, /Usage:/);
  assert.doesNotMatch(r.all, PORTALS_NOT_FOUND, '--help must exit before any scan logic runs');
});

test('the command with no flags goes on to read portals.yml', () => {
  const r = runScan();
  assert.equal(r.status, 1, describeSpawn(r, `expected exit 1, got ${r.status}`));
  assert.match(r.all, PORTALS_NOT_FOUND);
});
