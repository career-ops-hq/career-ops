// tests/scan-flag-forms.test.mjs — scan.mjs must read --flag=value, not only
// --flag value, and must reject a flag passed with no operand.
//
// `args.indexOf('--posted-after')` returns -1 for `--posted-after=2026-07-28`,
// so the bound resolved to null — indistinguishable from the flag never having
// been passed. The run then scanned with NO date bound and reported a clean
// result, which is the failure mode lib/cli-flags.mjs was written to end
// (#2401/#2402/#2498, and 37055d7d which fixed five other scripts).
//
// The sharpest symptom is that the typo guard stops guarding: scan.mjs
// validates these dates and exits 1 on a malformed one precisely "since a
// silently-ignored bound would look like 'no jobs matched' instead of an
// error" — but with the = form the value never reached the validator, so a
// typo'd bound was silently ignored, the exact outcome the guard exists to
// prevent.
//
// parseArgs() decides all of this, so the tests call it. One run of the script
// shows main() prints the refusal and exits. It pins CAREER_OPS_PORTALS at a
// path that does not exist, so it cannot reach the network or write scan state.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';
import { parseArgs } from '../scan.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const NO_PORTALS = join(tmpdir(), 'career-ops-no-such-portals.yml');

const parse = (...args) => parseArgs(['node', 'scan.mjs', ...args]);

for (const [flag, option] of [['--posted-after', 'effectiveAfter'], ['--posted-before', 'postedBefore']]) {
  const malformed = { error: `Error: ${flag} expects YYYY-MM-DD, got "not-a-date"` };

  test(`${flag}=BAD is validated, not silently ignored`, () => {
    assert.deepEqual(parse(`${flag}=not-a-date`), malformed);
  });

  test(`${flag} BAD (space form) still validated`, () => {
    assert.deepEqual(parse(flag, 'not-a-date'), malformed);
  });

  test(`${flag} refuses a day that does not exist`, () => {
    assert.deepEqual(parse(flag, '2026-02-30'), { error: `Error: ${flag} expects YYYY-MM-DD, got "2026-02-30"` });
  });

  test(`${flag} VALID becomes the bound, in both forms`, () => {
    assert.equal(parse(`${flag}=2026-07-28`)[option], '2026-07-28');
    assert.equal(parse(flag, '2026-07-28')[option], '2026-07-28');
  });

  test(`${flag} with no operand is rejected, not treated as absent`, () => {
    const missing = { error: `Error: ${flag} requires a value` };
    assert.deepEqual(parse(flag), missing);
    assert.deepEqual(parse(`${flag}=`), missing);
  });
}

test('--company reaches the filter in both forms (regression for the = form)', () => {
  // A bare indexOf missed this too, silently scanning every tracked company.
  assert.equal(parse('--company=Acme').filterCompanyRaw, 'Acme');
  assert.equal(parse('--company', 'Acme').filterCompanyRaw, 'Acme');
});

test('--company with no operand is rejected', () => {
  assert.deepEqual(parse('--company'), { error: 'Error: --company requires a value' });
});

test('the command prints the refusal and exits 1, before it reads portals.yml', () => {
  const r = spawnSync(process.execPath, [join(ROOT, 'scan.mjs'), '--posted-after=not-a-date'], {
    cwd: ROOT,
    encoding: 'utf-8',
    timeout: 30_000,
    env: { ...process.env, CAREER_OPS_PORTALS: NO_PORTALS },
  });
  assert.equal(r.status, 1, describeSpawn(r, 'a malformed bound must fail the run'));
  assert.match(r.stderr, /--posted-after expects YYYY-MM-DD, got "not-a-date"/);
  assert.doesNotMatch(r.stderr, /portals\.yml not found/);
});
