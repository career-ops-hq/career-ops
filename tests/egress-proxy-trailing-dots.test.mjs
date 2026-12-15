import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeHost, vetDestination } from '../lib/egress-proxy.mjs';

test('normalizeHost strips every trailing root dot', () => {
  assert.equal(normalizeHost('LOCALHOST..'), 'localhost');
  assert.equal(normalizeHost('Example.COM...'), 'example.com');
  assert.equal(normalizeHost('[::1]..'), '::1');
});

test('a private-use name with repeated trailing dots is refused before lookup', async () => {
  let resolved = false;
  const resolve = async () => { resolved = true; return ['93.184.216.34']; };
  const verdict = await vetDestination('localhost..', { resolve, allowUnresolved: true });
  assert.equal(verdict.ok, false);
  assert.equal(resolved, false);
});
