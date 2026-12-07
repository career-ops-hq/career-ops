// A queued task runs in the async context of the task that enqueued it, not of
// the task whose slot release started it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createKeyedLimiter } from '../providers/_http.mjs';
import { withAbortScope, currentAbortSignal } from '../providers/_connection-scope.mjs';

test('a queued task keeps the abort signal of the board that queued it', async () => {
  const limiter = createKeyedLimiter({ perKey: 1 });
  const a = new AbortController();
  const b = new AbortController();
  let seen;
  let release;
  const gate = new Promise((r) => { release = r; });
  const first = withAbortScope(a.signal, () => limiter.run('k', () => gate));
  const second = withAbortScope(b.signal, () => limiter.run('k', async () => { seen = currentAbortSignal(); }));
  a.abort();
  release();
  await Promise.all([first, second]);
  assert.equal(seen, b.signal);
});
