// tests/providers/fake-ip-opt-in.test.mjs
// Verifies CAREER_OPS_ALLOW_FAKE_IP=1 opt-in for Fake-IP TUN proxies (#9469):
//   - off by default (198.18.0.0/15 blocked unless env var is strictly '1')
//   - when set to '1', ONLY 198.18.0.0/15 (and IPv4-mapped/transition forms carrying it) is allowed
//   - every other private, loopback, link-local, metadata, CGNAT, multicast, reserved,
//     and IPv6 special-purpose range stays refused while the switch is on
//   - doctor.mjs --json surfaces a warning only when the switch is enabled
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const { FAKE_IP_ENV, isFakeIpAllowed, isBlockedAddress } = await import(
  pathToFileURL(join(ROOT, 'providers', '_ip-guard.mjs')).href
);

function withEnv(value, fn) {
  const had = Object.prototype.hasOwnProperty.call(process.env, FAKE_IP_ENV);
  const prev = process.env[FAKE_IP_ENV];
  if (value === undefined) delete process.env[FAKE_IP_ENV];
  else process.env[FAKE_IP_ENV] = value;
  try {
    return fn();
  } finally {
    if (had) process.env[FAKE_IP_ENV] = prev;
    else delete process.env[FAKE_IP_ENV];
  }
}

const FAKE_IP_ADDRESSES = [
  '198.18.0.0',
  '198.18.0.1',
  '198.18.128.42',
  '198.19.255.254',
  '198.19.255.255',
  '::ffff:198.18.0.1',
  '64:ff9b::198.18.0.1',
];

const STILL_BLOCKED_ADDRESSES = [
  // RFC 1918
  '10.0.0.1',
  '10.255.255.254',
  '172.16.0.1',
  '172.31.255.254',
  '192.168.0.1',
  '192.168.255.254',
  // Loopback & "this network"
  '0.0.0.0',
  '0.1.2.3',
  '127.0.0.1',
  '127.255.255.254',
  // CGNAT & link-local / cloud metadata
  '100.64.0.1',
  '100.127.255.254',
  '169.254.0.1',
  '169.254.169.254',
  // Protocol / multicast / reserved
  '192.0.0.1',
  '192.0.0.88',
  '224.0.0.1',
  '240.0.0.1',
  '255.255.255.255',
  // IPv6 private / special-purpose
  '::',
  '::1',
  'fc00::1',
  'fd12:3456::1',
  'fe80::1',
  'fec0::1',
  'ff02::1',
  '100::1',
  '2001:2::1',
  // IPv6 transition prefixes carrying private IPv4
  '::ffff:127.0.0.1',
  '::ffff:10.0.0.1',
  '::ffff:169.254.169.254',
  '::ffff:192.168.1.1',
  '64:ff9b::7f00:1',
  '64:ff9b::a9fe:a9fe',
  '2002:7f00:1::',
  '2002:a9fe:a9fe::',
];

test('198.18.0.0/15 is blocked by default and for non-"1" values', () => {
  for (const val of [undefined, '', '0', 'false', 'true', 'yes', 'on', ' 1']) {
    withEnv(val, () => {
      assert.equal(isFakeIpAllowed(), false, `${FAKE_IP_ENV}=${JSON.stringify(val)} must stay off`);
      for (const ip of FAKE_IP_ADDRESSES) {
        assert.equal(isBlockedAddress(ip), true, `${ip} must be blocked when ${FAKE_IP_ENV}=${JSON.stringify(val)}`);
      }
    });
  }
});

test('CAREER_OPS_ALLOW_FAKE_IP=1 allows only 198.18.0.0/15 and keeps every other private range blocked', () => {
  withEnv('1', () => {
    assert.equal(isFakeIpAllowed(), true);
    for (const ip of FAKE_IP_ADDRESSES) {
      assert.equal(isBlockedAddress(ip), false, `${ip} should be allowed when ${FAKE_IP_ENV}=1`);
    }
    for (const ip of ['198.17.255.255', '198.20.0.0']) {
      assert.equal(isBlockedAddress(ip), false, `${ip} is outside /15 and remains public`);
    }
    for (const ip of STILL_BLOCKED_ADDRESSES) {
      assert.equal(isBlockedAddress(ip), true, `${ip} must remain blocked even when ${FAKE_IP_ENV}=1`);
    }
  });
});

test('doctor.mjs --json reports a warning only when CAREER_OPS_ALLOW_FAKE_IP=1', () => {
  const dir = mkdtempSync(join(tmpdir(), 'co-fake-ip-doc-'));
  try {
    const runDoctor = (extraEnv) => {
      const env = { ...process.env, CAREER_OPS_DOCTOR_SKIP_BROWSER: '1' };
      delete env[FAKE_IP_ENV];
      Object.assign(env, extraEnv);
      const out = execFileSync(process.execPath, [join(ROOT, 'doctor.mjs'), '--json', '--target', dir], {
        env,
        encoding: 'utf8',
      });
      return JSON.parse(out);
    };

    const off = runDoctor({});
    assert.equal(off.warnings.some((w) => w.includes(FAKE_IP_ENV)), false, 'no warning when off');

    const on = runDoctor({ [FAKE_IP_ENV]: '1' });
    assert.equal(on.warnings.some((w) => w.includes(FAKE_IP_ENV) && w.includes('198.18.0.0/15')), true, 'warning shown when on');

    // .env-only with explicit --cli claude (resolveActiveCli returns before loading .env)
    writeFileSync(join(dir, '.env'), `${FAKE_IP_ENV}=1\n`, 'utf8');
    const envOnlyOut = execFileSync(
      process.execPath,
      [join(ROOT, 'doctor.mjs'), '--json', '--target', dir, '--cli', 'claude'],
      { env: (() => { const e = { ...process.env, CAREER_OPS_DOCTOR_SKIP_BROWSER: '1' }; delete e[FAKE_IP_ENV]; return e; })(), encoding: 'utf8' },
    );
    const envOnly = JSON.parse(envOnlyOut);
    assert.equal(envOnly.warnings.some((w) => w.includes(FAKE_IP_ENV) && w.includes('198.18.0.0/15')), true, 'warning shown when set only in .env with --cli claude');

    // Shell env takes precedence over .env
    const overriddenOut = execFileSync(
      process.execPath,
      [join(ROOT, 'doctor.mjs'), '--json', '--target', dir, '--cli', 'claude'],
      { env: { ...process.env, CAREER_OPS_DOCTOR_SKIP_BROWSER: '1', [FAKE_IP_ENV]: '0' }, encoding: 'utf8' },
    );
    const overridden = JSON.parse(overriddenOut);
    assert.equal(overridden.warnings.some((w) => w.includes(FAKE_IP_ENV)), false, 'shell =0 overrides .env =1');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
