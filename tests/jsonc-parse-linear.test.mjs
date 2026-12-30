// tests/jsonc-parse-linear.test.mjs — stripJsoncSyntax() drops a trailing comma
// before a closing brace/bracket by rebuilding the whole output string
// (`out = out.slice(0, back) + out.slice(back + 1)`) on every closing brace,
// which is O(n^2) on a document with many trailing commas. doctor.mjs reads
// opencode.json(c) on every session start, so an untrusted repo carrying such a
// config could hang it (measured 87 s for 800 KB). Keep it linear.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripJsoncSyntax } from '../jsonc-parse.mjs';
import { startCpuTimer } from './helpers/cpu-time.mjs';

test('many trailing commas are stripped in linear time', () => {
  const text = '[' + '[1,],'.repeat(160000).slice(0, -1) + ']';
  const cpuMs = startCpuTimer();
  const out = stripJsoncSyntax(text);
  const ms = cpuMs();
  assert.ok(ms < 2000, `stripJsoncSyntax took ${ms}ms of CPU on 800 KB — quadratic`);
  assert.equal(out[0], '[');
  assert.equal(out.at(-1), ']');
});

test('a trailing comma is still removed before a closing brace', () => {
  assert.equal(stripJsoncSyntax('{"a": 1,}'), '{"a": 1}');
  assert.equal(stripJsoncSyntax('[1, 2,]'), '[1, 2]');
  assert.equal(stripJsoncSyntax('{"s": "a,}"}'), '{"s": "a,}"}');
});
