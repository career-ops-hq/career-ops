// tests/ui-server-security-guards.test.mjs — offline CLI and host-validation
// regression tests for scripts/ui-server.mjs: strict --help ordering, IPv4/IPv6
// host validation, and port bounds rejection.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CLI = join(ROOT, 'scripts', 'ui-server.mjs');

function runUi(args) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: ROOT,
    encoding: 'utf-8',
    timeout: 15_000,
  });
}

test('ui-server accepts standalone --help/-h and rejects invalid trailing flags or values', () => {
  for (const okArgs of [['--help'], ['-h']]) {
    const res = runUi(okArgs);
    assert.equal(res.status, 0, `${okArgs.join(' ')}: ${res.stdout}${res.stderr}`);
    assert.match(res.stdout, /Usage: npm run ui/);
  }

  for (const badArgs of [
    ['--help', '--bogus'],
    ['-h', 'extra'],
    ['--help', '--port=0'],
    ['--help', '--host=999.999.999.999'],
    ['--port', '70000'],
    ['--port='],
    ['--host='],
  ]) {
    const res = runUi(badArgs);
    assert.equal(res.status, 1, `${badArgs.join(' ')} must exit 1: ${res.stdout}${res.stderr}`);
    assert.doesNotMatch(res.stdout, /Starting Career-ops Web Server/);
  }
});

test('ui-server rejects malformed IPv4, short dotted literals, and invalid IPv6 --host values', () => {
  for (const badHost of [
    '999.999.999.999',
    '127.0.1',
    '256.1.1.1',
    '[bad::ipv6::addr]',
    'bad::ipv6::addr',
    'fe80::1%eth0',
    '[fe80::1%eth0]',
    'host name',
    'evil.example&calc',
  ]) {
    const eqRes = runUi([`--host=${badHost}`]);
    assert.equal(eqRes.status, 1, `--host=${badHost} must exit 1`);
    assert.match(eqRes.stderr, /Invalid --host value/);

    const sepRes = runUi(['--host', badHost]);
    assert.equal(sepRes.status, 1, `--host ${badHost} must exit 1`);
    assert.match(sepRes.stderr, /Invalid --host value/);
  }

  // Valid IPv6 / IPv4 with --help should still parse cleanly and exit 0
  for (const goodHost of [
    '127.0.0.1',
    '::1',
    '[::1]',
    '2001:0db8:0:0:0:0:0:1',
    '[2001:0db8:0:0:0:0:0:1]',
    'localhost',
  ]) {
    const okRes = runUi(['--host', goodHost, '--help']);
    assert.equal(okRes.status, 0, `--host ${goodHost} --help failed: ${okRes.stderr}`);
  }
});
