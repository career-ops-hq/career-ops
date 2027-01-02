// tests/role-dedup-normalize-linear.test.mjs — normalizeRoleForDedup() runs on
// every scanned offer (companyRoleDedupKey) and on every history/tracker row.
// Its trailed-suffix regex `^(.*)\s*[-–—,]\s+([^,|–—]+)\s*$` backtracks over a
// long whitespace run at every separator candidate: a board title of
// 'engineer' + ' '.repeat(32000) + '- remote' took ~4.7 s. Clamp the title
// before the suffix loop so one hostile title cannot stall a scan.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRoleForDedup } from '../scan.mjs';
import { startCpuTimer } from './helpers/cpu-time.mjs';

test('a long whitespace-padded title is normalised in linear time', () => {
  const hostile = 'engineer' + ' '.repeat(32000) + '- remote';
  const cpuMs = startCpuTimer();
  const out = normalizeRoleForDedup(hostile);
  const ms = cpuMs();
  assert.ok(ms < 1500, `normalizeRoleForDedup took ${ms}ms of CPU — quadratic`);
  assert.equal(typeof out, 'string');
});

test('whitespace padding does not push a qualifier out of the key', () => {
  const padded = 'Engineer' + ' '.repeat(400) + '- Platform';
  assert.equal(normalizeRoleForDedup(padded), normalizeRoleForDedup('Engineer - Platform'));
  assert.notEqual(normalizeRoleForDedup(padded), normalizeRoleForDedup('Engineer'));
  const frontend = 'Engineer' + ' '.repeat(400) + '- Frontend';
  assert.notEqual(normalizeRoleForDedup(padded), normalizeRoleForDedup(frontend));
});

test('ordinary titles are still normalised the same', () => {
  assert.equal(normalizeRoleForDedup('Senior Engineer (Remote)'), 'senior engineer');
  assert.equal(normalizeRoleForDedup('Engineer - Berlin'), 'engineer');
});
