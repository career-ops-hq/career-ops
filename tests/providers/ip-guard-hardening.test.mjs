// tests/providers/ip-guard-hardening.test.mjs — regression tests for IPv6
// ISATAP, Teredo, site-local, discard, benchmarking, group-bitmask checks,
// sinkhole equivalence, and normalized proxy/target lookup comparison.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isBlockedAddress,
  isSinkholeAddress,
  isTrustedProxyLookup,
  providerFetchContext,
} from '../../providers/_ip-guard.mjs';
import { isBlockedIp } from '../../plugins/_net.mjs';

test('isBlockedAddress blocks ISATAP, Teredo private/metadata, site-local, discard, and benchmarking IPv6 ranges', () => {
  const blocked = [
    // Deprecated IPv6 site-local fec0::/10 (RFC 3879)
    'fec0::1',
    'fed0:abcd::1',
    'feff::1',
    // Discard-only 100::/64 (RFC 6666)
    '100::1',
    '0100:0:0:0::1',
    // Benchmarking 2001:2::/48 (RFC 5180)
    '2001:2::1',
    '2001:0002:0000:ffff::1',
    // ISATAP (RFC 5214) embedding private / loopback / metadata IPv4 or under private IPv6 prefixes
    '2001:4860:4860::5efe:127.0.0.1',
    '2001:4860:4860::200:5efe:169.254.169.254',
    '2606:4700::5efe:7f00:1',
    'fd00::5efe:8.8.8.8',
    'fe80::5efe:8.8.8.8',
    // Teredo (RFC 4380) carrying loopback / metadata server or XOR-inverted client IPv4
    '2001:0:7f00:1:0:0:f7f7:f7f7', // server 127.0.0.1
    '2001:0:808:808:0:0:80ff:fffe', // client ~0x80ff:fffe -> 127.0.0.1
    '2001:0:808:808:0:0:5601:5601', // client ~0x5601:5601 -> 169.254.169.254
  ];
  for (const ip of blocked) {
    assert.equal(isBlockedAddress(ip), true, `isBlockedAddress(${ip}) must be true`);
    assert.equal(isBlockedIp(ip), true, `isBlockedIp(${ip}) must agree`);
  }
});

test('isBlockedAddress preserves public ISATAP/Teredo and fixes false positives on sub-fc00 prefixes', () => {
  const allowed = [
    '2606:4700::5efe:8.8.8.8', // ISATAP carrying public IPv4 8.8.8.8
    '2001:0:808:808:0:0:f7f7:f7f7', // Teredo carrying public 8.8.8.8 server & ~8.8.8.8 client
    'fc::1', // 00fc::1 is outside fc00::/7
    'fd::1', // 00fd::1 is outside fc00::/7
    'ff::1', // 00ff::1 is outside ff00::/8
  ];
  for (const ip of allowed) {
    assert.equal(isBlockedAddress(ip), false, `isBlockedAddress(${ip}) must be false`);
    assert.equal(isBlockedIp(ip), false, `isBlockedIp(${ip}) must agree`);
  }
});

test('isSinkholeAddress treats alternative unspecified spellings consistently', () => {
  assert.equal(isSinkholeAddress('::0:0'), true);
  assert.equal(isSinkholeAddress('0:0:0:0:0:0:0:0'), true);
  assert.equal(isSinkholeAddress('192.0.0.88'), true);
  assert.equal(isSinkholeAddress('8.8.8.8'), false);
});

test('isTrustedProxyLookup normalizes case, brackets, and trailing dots before exempting proxy lookups', async () => {
  await providerFetchContext.run(
    { url: 'https://proxy.corp/x', proxyHost: 'PROXY.CORP', targetHost: 'proxy.corp.' },
    async () => {
      // targetHost equals proxyHost after dot/case normalization -> NOT exempted as proxy lookup.
      assert.equal(isTrustedProxyLookup('proxy.corp'), false);
    },
  );

  await providerFetchContext.run(
    { url: 'https://api.example.com/jobs', proxyHost: 'proxy.corp.', targetHost: 'api.example.com' },
    async () => {
      assert.equal(isTrustedProxyLookup('PROXY.CORP'), true);
      assert.equal(isTrustedProxyLookup('api.example.com'), false);
    },
  );
});
