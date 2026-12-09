import { test } from 'node:test';
import assert from 'node:assert/strict';
import { failureExcerpt } from '../lib/failure-excerpt.mjs';

const TAP_FAILURE = String.raw`TAP version 13
# Subtest: d fails
not ok 1 - d fails
  ---
  duration_ms: 0.854
  type: 'test'
  location: 'C:\\repo\\tests\\d-runner-fail.test.mjs:3:1'
  failureType: 'testCodeFailure'
  error: |-
    Expected values to be strictly equal:

    1 !== 2

  code: 'ERR_ASSERTION'
  name: 'AssertionError'
  expected: 2
  actual: 1
  operator: 'strictEqual'
  stack: |-
    TestContext.<anonymous> (file:///C:/repo/tests/d-runner-fail.test.mjs:3:32)
    Test.runInAsyncScope (node:async_hooks:214:14)
    Test.run (node:internal/test_runner/test:1047:25)
    Test.start (node:internal/test_runner/test:944:17)
    startSubtestAfterBootstrap (node:internal/test_runner/harness:296:17)
  ...
1..1
# tests 1
# suites 0
# pass 0
# fail 1
# cancelled 0
# skipped 0
# todo 0
# duration_ms 67.8509
`;

test('CRLF TAP output keeps the error code and the first stack frame', () => {
  const out = failureExcerpt(TAP_FAILURE.replace(/\n/g, '\r\n')).join('\n');
  assert.match(out, /code: 'ERR_ASSERTION'/);
  assert.match(out, /TestContext\.<anonymous>/);
});

test('CRLF lines are emitted without a trailing carriage return', () => {
  const out = failureExcerpt(TAP_FAILURE.replace(/\n/g, '\r\n'));
  assert.ok(out.every((line) => !line.includes('\r')), JSON.stringify(out));
});
