import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyChromiumLaunchError } from '../lib/chromium-launch-error.mjs';

test('ANSI-wrapped launch failure reports a clean detail without the launch prefix', () => {
  const message = '\u001b[2mbrowserType.launch: Timeout 180000ms exceeded.\u001b[22m\nCall log:';
  assert.deepEqual(classifyChromiumLaunchError(new Error(message)), {
    kind: 'launch-failed',
    detail: 'Timeout 180000ms exceeded.',
  });
});

test('ANSI-wrapped browser stderr still identifies a missing library', () => {
  const message = [
    'browserType.launch: Target page, context or browser has been closed',
    'Browser logs:',
    '\u001b[2m[pid=7][err] chrome: error while loading shared libraries: libnss3.so: cannot open shared object file\u001b[22m',
  ].join('\n');
  assert.deepEqual(classifyChromiumLaunchError(new Error(message)), {
    kind: 'missing-libraries',
    libraries: ['libnss3.so'],
  });
});
