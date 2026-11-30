import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nodeFloor } from '../lib/node-floor.mjs';

test('a pre-release at or below the stable floor does not pass', () => {
  for (const version of ['22.13.0-rc.1', 'v22.13.0-rc.1', '23.4.0-rc.1']) {
    const verdict = nodeFloor(version);
    assert.equal(verdict.pass, false, `${version} passed the floor`);
    assert.ok(verdict.fix?.length, `${version} offered no fix`);
  }
});

test('a pre-release whose numeric core clears the floor passes', () => {
  for (const version of ['22.13.1-rc.0', 'v22.13.1-rc.0', '23.4.1-rc.0']) {
    assert.equal(nodeFloor(version).pass, true, `${version} failed the floor`);
  }
});

test('the stable floor and later releases still pass', () => {
  assert.equal(nodeFloor('22.13.0').pass, true);
  assert.equal(nodeFloor('23.4.0').pass, true);
  assert.equal(nodeFloor('24.0.0').pass, true);
  assert.equal(nodeFloor('24.0.0-nightly').pass, true);
});
