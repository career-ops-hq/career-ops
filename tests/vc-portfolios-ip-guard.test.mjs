// tests/vc-portfolios-ip-guard.test.mjs — the VC portfolio seed fetcher applies
// the shared literal-IP guard and refuses redirects.
//
// seeds/vc-portfolios.mjs used to build its own fetchWithTimeout on native
// fetch, with no redirect refusal and no blocked-address check. It now reuses
// providers/_ip-guard.mjs isBlockedAddress for a literal host and passes
// redirect: 'error'. It does NOT go through providers/_http.mjs, so a hostname
// still resolves through the platform resolver and there is no lookup-time
// guard on this path; the literal-IP check is the guard here. The targets are
// hardcoded today, so this is the seam that keeps the guard present if a seed
// source ever becomes configurable.
//
// The address is loopback, refused before any socket is opened, so no network
// is used.
//
// Run:  node --test tests/vc-portfolios-ip-guard.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchSeedPage } from '../seeds/vc-portfolios.mjs';

test('a loopback literal is refused by the shared transport guard', async () => {
  await assert.rejects(
    fetchSeedPage('http://127.0.0.1:9/'),
    /Refusing to connect|non-public address|blocked/i,
  );
});

test('a private IPv6 literal is refused by the shared transport guard', async () => {
  await assert.rejects(
    fetchSeedPage('http://[::ffff:127.0.0.1]:9/'),
    /Refusing to connect|non-public address|blocked/i,
  );
});