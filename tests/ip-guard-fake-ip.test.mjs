// tests/ip-guard-fake-ip.test.mjs — CAREER_OPS_ALLOW_FAKE_IP opt-in (#9469).
//
// Clash/Mihomo and sing-box in Fake-IP TUN mode resolve every external host
// into 198.18.0.0/15 (RFC 2544 benchmarking), which providers/_ip-guard.mjs
// blocks as non-public. The approved design (issue #9469) is an explicit,
// off-by-default switch that allows ONLY that /15; RFC 1918, loopback,
// link-local, CGNAT and the IPv6 private ranges stay refused with it on.
//
// Run:  node --test tests/ip-guard-fake-ip.test.mjs

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const spec = (rel) => pathToFileURL(join(ROOT, rel)).href;

const { isBlockedAddress, allowFakeIpTun, fakeIpTunNotice, FAKE_IP_TUN_NOTICE } =
  await import(spec('providers/_ip-guard.mjs'));

const ENV = 'CAREER_OPS_ALLOW_FAKE_IP';
const saved = process.env[ENV];

afterEach(() => {
  if (saved === undefined) delete process.env[ENV];
  else process.env[ENV] = saved;
});

function setSwitch(value) {
  if (value === undefined) delete process.env[ENV];
  else process.env[ENV] = value;
}

const FAKE_IP = ['198.18.0.1', '198.19.255.254'];
const STILL_PRIVATE = [
  '10.0.0.1', '172.16.0.1', '192.168.1.1', '127.0.0.1',
  '169.254.1.1', '100.64.0.1', '::1', 'fc00::1', 'fe80::1',
];

test('switch off: every address, Fake-IP range included, is refused', () => {
  for (const value of [undefined, '0', 'true', '', 'yes', '1 ']) {
    setSwitch(value);
    assert.equal(allowFakeIpTun(), false, `switch ${JSON.stringify(value)} must not enable the opt-in`);
    for (const address of [...FAKE_IP, ...STILL_PRIVATE]) {
      assert.equal(isBlockedAddress(address), true, `${JSON.stringify(value)}: ${address} must stay blocked`);
    }
  }
});

test('switch on: only 198.18.0.0/15 is allowed', () => {
  setSwitch('1');
  assert.equal(allowFakeIpTun(), true);
  for (const address of FAKE_IP) {
    assert.equal(isBlockedAddress(address), false, `${address} should be allowed with the opt-in`);
  }
  // The whole /15 is the opt-in, edges included.
  for (const address of ['198.18.0.0', '198.19.255.255']) {
    assert.equal(isBlockedAddress(address), false, `${address} is inside 198.18.0.0/15`);
  }
  for (const address of STILL_PRIVATE) {
    assert.equal(isBlockedAddress(address), true, `${address} must stay blocked with the opt-in on`);
  }
  // Ordinary public space is unaffected either way.
  assert.equal(isBlockedAddress('8.8.8.8'), false);
  assert.equal(isBlockedAddress('2606:4700::1111'), false);
});

test('the startup notice appears only when the switch is on', () => {
  setSwitch(undefined);
  assert.equal(fakeIpTunNotice(), null);
  setSwitch('0');
  assert.equal(fakeIpTunNotice(), null);
  setSwitch('1');
  assert.equal(fakeIpTunNotice(), '[ip-guard] Fake-IP TUN range 198.18.0.0/15 allowed via CAREER_OPS_ALLOW_FAKE_IP=1');
  assert.equal(fakeIpTunNotice(), FAKE_IP_TUN_NOTICE);
});

test('loading the guard with the switch on prints the notice on stderr', () => {
  const run = (env) => spawnSync(process.execPath, ['-e', "import('./providers/_ip-guard.mjs')"], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    encoding: 'utf8',
  });
  const on = run({ [ENV]: '1' });
  assert.equal(on.status, 0, on.stderr);
  assert.match(on.stderr, /^\[ip-guard\] Fake-IP TUN range 198\.18\.0\.0\/15 allowed via CAREER_OPS_ALLOW_FAKE_IP=1$/m);
  assert.equal(on.stdout, '', 'the notice must not touch stdout (--json receipts read it)');
  const off = run({ [ENV]: '' });
  assert.equal(off.status, 0, off.stderr);
  assert.equal(off.stderr.includes('[ip-guard]'), false);
});
