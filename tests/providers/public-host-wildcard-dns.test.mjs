// tests/providers/public-host-wildcard-dns.test.mjs — isPublicNamedHost() is the
// host guard used by branded-host providers (bizneo, concludis, rexx) to refuse
// a careers_url on a private machine. It only rejects a hostname that is wholly
// an IPv4 literal, so a wildcard-DNS name that encodes a private address
// (127.0.0.1.nip.io, 169.254.169.254.nip.io, 10.0.0.1.nip.io, a.0x7f000001.nip.io)
// passed as a public name; the only remaining control is the lookup-time DNS
// guard, which CAREER_OPS_NO_DNS_CACHE=1 turns off.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPublicNamedHost } from '../../providers/_public-host.mjs';
import { resolveListUrl as rexxResolveListUrl } from '../../providers/rexx.mjs';

test('wildcard-DNS names that encode a private/loopback/metadata address are rejected', () => {
  for (const host of [
    '127.0.0.1.nip.io',
    '169.254.169.254.nip.io',
    '10.0.0.1.nip.io',
    '192.168.1.1.nip.io',
    '172.16.0.1.nip.io',
    'a.0x7f000001.nip.io',
    'localhost.nip.io',
    'metadata.google.internal.nip.io',
    '127-0-0-1.nip.io',
    '10-0-0-1.nip.io',
    '169-254-169-254.nip.io',
    'app-127-0-0-1.nip.io',
    'service-10-0-0-1.nip.io',
  ]) {
    assert.equal(isPublicNamedHost(host), false, `${host} should not be a public named host`);
  }
});

test('ordinary public DNS names are still accepted', () => {
  for (const host of ['jobs.example.com', 'example.com', '1.example.com', 'local.example.com', 'jobs.1234.com', '1234.example.com', 'jobs-1234.example.com']) {
    assert.equal(isPublicNamedHost(host), true, `${host} should be a public named host`);
  }
});

test('rexx resolves its list URL through the shared host guard', () => {
  assert.equal(rexxResolveListUrl({ careers_url: 'https://127.0.0.1.nip.io/' }), null);
  assert.equal(rexxResolveListUrl({ careers_url: 'https://127-0-0-1.nip.io/' }), null);
});
