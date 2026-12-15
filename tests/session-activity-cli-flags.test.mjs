// tests/session-activity-cli-flags.test.mjs — CLI argument validation for
// session-activity.mjs. The module contract is covered by
// session-activity.test.mjs; these tests cover the argv layer, where three
// silent-input defects lived:
//
//   - an unknown flag (`claim key --labl x`) was silently ignored and the
//     claim went through without the label the caller asked for;
//   - a value flag followed by another flag (`claim key --label --ttl-ms 500`)
//     silently stored "--ttl-ms" AS the label and dropped the TTL;
//   - a non-numeric TTL (`claim key --ttl-ms abc`) made `Number(raw)` NaN,
//     and NaN in the staleness comparison `Date.now() - mtime > ttlMs` is
//     never true, so the mistyped command silently produced claims that
//     never expire; a zero or negative TTL did the opposite, making every
//     claim instantly stale.
//
// The CLI writes sentinels, so every spawn runs with CAREER_OPS_ACTIVITY_DIR
// pointed at a per-test tmp dir and never touches the repo's .career-ops-locks/.
//
// Run:  node --test tests/session-activity-cli-flags.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'session-activity.mjs');

function runCli(args, activityDir) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    timeout: 20_000,
    env: { ...process.env, CAREER_OPS_ACTIVITY_DIR: activityDir },
  });
}

function withSandbox(fn) {
  const activityDir = mkdtempSync(join(tmpdir(), 'session-activity-cli-'));
  try {
    fn((...args) => runCli(args, activityDir));
  } finally {
    rmSync(activityDir, { recursive: true, force: true, maxRetries: 10 });
  }
}

test('an unrecognized flag is rejected instead of silently ignored', () => {
  withSandbox((run) => {
    const r = run('claim', 'report:042', '--labl', 'typo');
    assert.equal(r.status, 1, describeSpawn(r));
    assert.match(r.stderr, /--labl/);
  });
});

test('a value flag followed by another flag is a usage error, not a swallowed operand', () => {
  withSandbox((run) => {
    // Before the fix this exited 0 and stored the label "--ttl-ms".
    const r = run('claim', 'report:042', '--label', '--ttl-ms', '500');
    assert.equal(r.status, 1, describeSpawn(r));
    assert.match(r.stderr, /--label requires a value/);
  });
});

test('a value flag at end of argv is a usage error', () => {
  withSandbox((run) => {
    const r = run('release', 'report:042', '--token');
    assert.equal(r.status, 1, describeSpawn(r));
    assert.match(r.stderr, /--token requires a value/);
  });
});

test('an empty --ttl-ms= is a usage error, not NaN', () => {
  withSandbox((run) => {
    const r = run('claim', 'report:042', '--ttl-ms=');
    assert.equal(r.status, 1, describeSpawn(r));
    assert.match(r.stderr, /--ttl-ms requires a value/);
  });
});

test('a non-numeric --ttl-ms is rejected instead of silently disabling expiry', () => {
  withSandbox((run) => {
    const r = run('claim', 'report:042', '--ttl-ms', 'abc');
    assert.equal(r.status, 1, describeSpawn(r));
    assert.match(r.stderr, /--ttl-ms/);
    assert.match(r.stderr, /positive number/);
  });
});

test('a zero or negative --ttl-ms is rejected instead of making every claim instantly stale', () => {
  withSandbox((run) => {
    for (const bad of ['0', '-5']) {
      const r = run('claim', 'report:042', '--ttl-ms', bad);
      assert.equal(r.status, 1, `ttl ${bad}: ${describeSpawn(r)}`);
      assert.match(r.stderr, /positive number/);
    }
  });
});

test('an extra positional argument is rejected instead of silently ignored', () => {
  withSandbox((run) => {
    const r = run('check', 'report:042', 'leftover');
    assert.equal(r.status, 1, describeSpawn(r));
    assert.match(r.stderr, /unexpected argument "leftover"/);
  });
});

test('gc rejects a positional argument too', () => {
  withSandbox((run) => {
    const r = run('gc', 'leftover');
    assert.equal(r.status, 1, describeSpawn(r));
    assert.match(r.stderr, /unexpected argument "leftover"/);
  });
});

test('a well-formed claim still succeeds, with the label and TTL applied', () => {
  withSandbox((run) => {
    const r = run('claim', 'report:042', '--label', 'evening session', '--ttl-ms=60000');
    assert.equal(r.status, 0, describeSpawn(r));
    const result = JSON.parse(r.stdout);
    assert.equal(result.claimed, true);
    assert.equal(result.owner.label, 'evening session');

    const check = run('check', 'report:042', '--ttl-ms', '60000');
    assert.equal(check.status, 0, describeSpawn(check));
    assert.equal(JSON.parse(check.stdout).active, true);
  });
});

test('--help still prints usage and exits 0', () => {
  withSandbox((run) => {
    const r = run('--help');
    assert.equal(r.status, 0, describeSpawn(r));
    assert.match(r.stdout, /Usage: node session-activity\.mjs/);
  });
});

test('an unknown command still fails', () => {
  withSandbox((run) => {
    const r = run('frobnicate');
    assert.equal(r.status, 1, describeSpawn(r));
    assert.match(r.stderr, /unknown command "frobnicate"/);
  });
});
