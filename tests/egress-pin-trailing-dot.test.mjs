// tests/egress-pin-trailing-dot.test.mjs — the curl --resolve pin must name the
// host curl is actually given. vetDestination() normalises the hostname (strips
// the trailing FQDN dot), and egressPin() built the pin from that normalised
// host, so for https://example.com./job the pin says example.com:443:... while
// curl's --resolve matches the URL's hostname literally (example.com.) and
// ignores the pin, falling back to its own DNS lookup (re-opening the rebinding
// window the pin exists to close).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { egressPin } from '../lib/egress-pin.mjs';

// A fixed public answer so the test never touches the network.
const PUBLIC = ['93.184.216.34'];

test('a trailing-dot FQDN URL is pinned to the hostname curl is given', async () => {
  const verdict = await egressPin('https://example.com./job', { resolve: async () => PUBLIC });
  assert.equal(verdict.exit, 0, JSON.stringify(verdict));
  const host = verdict.pin.split(':')[0];
  // curl matches --resolve entries against the URL's hostname verbatim, which
  // for this URL keeps its trailing dot.
  assert.equal(host, 'example.com.');
});

test('a plain hostname keeps its existing pin shape', async () => {
  const verdict = await egressPin('https://example.com/job', { resolve: async () => PUBLIC });
  assert.equal(verdict.exit, 0, JSON.stringify(verdict));
  assert.equal(verdict.pin, 'example.com:443:93.184.216.34');
});
