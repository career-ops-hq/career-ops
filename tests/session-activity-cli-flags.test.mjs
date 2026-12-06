// tests/session-activity-cli-flags.test.mjs — the session-activity CLI reads
// --label, --token and --ttl-ms in both flag spellings, and refuses a value it
// cannot use.
//
// The CLI looked each flag up with indexOf(), which never matches
// `--flag=value`. `release <key> --token=<token>` threw "Claim ownership token
// is required" with the token on the command line, and `--label=…` and
// `--ttl-ms=…` were dropped without a word. A --ttl-ms that was not a number
// became NaN, and a NaN TTL never expires a claim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, NODE } from './helpers.mjs';

function withActivityDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'session-activity-cli-'));
  // Only the temp directory: an inherited CAREER_OPS_* setting would point the
  // CLI at the developer's own data root or activity directory.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CAREER_OPS_')));
  const run = (...args) => {
    const r = spawnSync(NODE, [join(ROOT, 'session-activity.mjs'), ...args], {
      cwd: dir, encoding: 'utf-8', timeout: 30000,
      env: { ...env, CAREER_OPS_ROOT: dir, CAREER_OPS_ACTIVITY_DIR: join(dir, 'active') },
    });
    let json = null;
    try { json = JSON.parse(r.stdout); } catch { /* not JSON */ }
    return { ...r, json };
  };
  // Backdate every sentinel, as a claim made `minutes` ago.
  const age = (minutes) => {
    const when = new Date(Date.now() - minutes * 60_000);
    for (const name of readdirSync(join(dir, 'active'))) utimesSync(join(dir, 'active', name), when, when);
  };
  const sentinels = () => (existsSync(join(dir, 'active')) ? readdirSync(join(dir, 'active')).length : 0);
  try {
    return fn({ run, age, sentinels });
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
  }
}

test('claim --label=<text> records the label', () => {
  withActivityDir(({ run }) => {
    const r = run('claim', 'report:42', '--label=evaluating Acme');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.json?.owner?.label, 'evaluating Acme', r.stdout);
  });
});

test('release --token=<token> releases the claim', () => {
  withActivityDir(({ run }) => {
    const claim = run('claim', 'report:42');
    assert.equal(claim.status, 0, claim.stderr);
    const r = run('release', 'report:42', `--token=${claim.json.token}`);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.json, { released: true });
    assert.equal(run('check', 'report:42').json?.active, false);
  });
});

test('check --ttl-ms=<n> applies that TTL, as the space spelling does', () => {
  withActivityDir(({ run, age }) => {
    assert.equal(run('claim', 'report:42').status, 0);
    age(5);
    // Five minutes old: past a one-minute TTL, inside the 30-minute default.
    assert.equal(run('check', 'report:42', '--ttl-ms', '60000').json?.active, false, 'control: the space spelling');
    assert.equal(run('check', 'report:42', '--ttl-ms=60000').json?.active, false, 'the = spelling fell back to the default TTL');
    assert.equal(run('check', 'report:42').json?.active, true, 'control: the default TTL');
  });
});

test('an empty, missing or unusable value is refused before anything is claimed or removed', () => {
  withActivityDir(({ run, age, sentinels }) => {
    for (const [args, message] of [
      [['claim', 'report:42', '--label', ''], /--label requires a value/],
      [['claim', 'report:42', '--label='], /--label requires a value/],
      [['claim', 'report:42', '--label', '--ttl-ms', '60000'], /--label requires a value/],
      [['release', 'report:42', '--token'], /--token requires a value/],
      [['release', 'report:42', '--token='], /--token requires a value/],
      [['claim', 'report:42', '--ttl-ms'], /--ttl-ms requires a value/],
      [['claim', 'report:42', '--ttl-ms=60000', '--ttl-ms'], /--ttl-ms requires a value/],
      [['claim', 'report:42', '--ttl-ms', 'abc'], /--ttl-ms must be a positive whole number/],
      [['claim', 'report:42', '--ttl-ms=0'], /--ttl-ms must be a positive whole number/],
      [['claim', 'report:42', '--ttl-ms', '-5'], /--ttl-ms must be a positive whole number/],
      [['claim', 'report:42', '--ttl-ms', '1.5'], /--ttl-ms must be a positive whole number/],
    ]) {
      const r = run(...args);
      assert.equal(r.status, 1, `${JSON.stringify(args)}: exit ${r.status}\n${r.stdout}${r.stderr}`);
      assert.match(r.stderr, message, JSON.stringify(args));
      assert.doesNotMatch(r.stderr, /\n\s+at /, `${JSON.stringify(args)} printed a stack trace`);
    }
    assert.equal(sentinels(), 0, 'a refused claim wrote a sentinel');

    // A TTL that cannot be read must not keep an hours-old claim alive.
    assert.equal(run('claim', 'report:42').status, 0);
    age(6 * 60);
    for (const args of [['check', 'report:42', '--ttl-ms', 'abc'], ['gc', '--ttl-ms']]) {
      const r = run(...args);
      assert.equal(r.status, 1, `${JSON.stringify(args)}: exit ${r.status}\n${r.stdout}`);
    }
    assert.equal(sentinels(), 1, 'a refused gc removed a sentinel');
    assert.deepEqual(run('gc').json, { removed: 1 }, 'control: gc with the default TTL removes the old claim');
  });
});
