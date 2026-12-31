// Host-family pacing (providers/_host-pacing.mjs) and the deferred retry of
// rate-limited boards (lib/deferred-board-retry.mjs).
//
// 2026-11-19/20: two full scans each had 83-84 of 91 Workday boards answer
// `429 cf-mitigated: challenge` within ~30 s, because ten Workday tenants on
// ten different hostnames shared one Cloudflare edge and per-hostname limits
// never saw the sum. Every board that was challenged was then dropped for the
// run. These tests pin the two structural fixes, offline.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  configureHostPacing, createPacer, hostFamily, pacerForHost, resetHostPacing, hostPacingStats,
} from '../../providers/_host-pacing.mjs';
import { fetchJson } from '../../providers/_http.mjs';
import {
  isRateLimitedError, rateLimitedItem, resolveRateLimitRetry, retryRateLimitedBoards,
} from '../../lib/deferred-board-retry.mjs';

function fakeClock() {
  let t = 1_000_000;
  const slept = [];
  return {
    now: () => t,
    sleep: async (ms) => { slept.push(ms); t += ms; },
    advance: (ms) => { t += ms; },
    slept,
  };
}

function challengeError(retryAfter = null) {
  const err = new Error('HTTP 429 (Cloudflare challenge, cf-mitigated: challenge)');
  err.status = 429;
  err.cfMitigated = 'challenge';
  err.retryAfter = retryAfter;
  return err;
}

test('every Workday tenant host maps to one family; other hosts are not paced', () => {
  assert.equal(hostFamily('visa.wd5.myworkdayjobs.com'), 'workday');
  assert.equal(hostFamily('ms.wd5.myworkdayjobs.com'), 'workday');
  assert.equal(hostFamily('wd3.myworkdaysite.com'), 'workday');
  assert.equal(hostFamily('myworkdayjobs.com.evil.example'), null);
  assert.equal(hostFamily('api.lever.co'), null);
});

test('only the Greenhouse board API host is in the greenhouse family', () => {
  assert.equal(hostFamily('boards-api.greenhouse.io'), 'greenhouse');
  assert.equal(hostFamily('BOARDS-API.greenhouse.io'), 'greenhouse');
  assert.equal(hostFamily('job-boards.greenhouse.io'), null);
  assert.equal(hostFamily('boards-api.greenhouse.io.evil.example'), null);
});

test('paceHost records its wait on the pace meter of the current scope, and only there', async () => {
  const { createPaceMeter, paceMeterWaitedMs, withAbortScope } = await import('../../providers/_connection-scope.mjs');
  const { paceHost } = await import('../../providers/_host-pacing.mjs');
  configureHostPacing({ workday: { requests_per_minute: 600 } }); // 100 ms, real clock
  try {
    const meter = createPaceMeter();
    const other = createPaceMeter();
    const signal = new AbortController().signal;
    await withAbortScope(signal, () => paceHost('visa.wd5.myworkdayjobs.com'), other); // first slot: no wait
    let midWait = 0;
    await withAbortScope(signal, async () => {
      const waiting = paceHost('adobe.wd5.myworkdayjobs.com'); // ~100 ms
      await new Promise((r) => setTimeout(r, 50));
      midWait = paceMeterWaitedMs(meter);
      await waiting;
      // Two overlapping waits of one board count once: ~100 ms more, not ~300.
      await Promise.all([paceHost('visa.wd5.myworkdayjobs.com'), paceHost('visa.wd5.myworkdayjobs.com')]);
      await paceHost('api.lever.co'); // not paced
    }, meter);
    assert.ok(midWait >= 40, `a wait in progress is visible (${midWait} ms)`);
    assert.ok(meter.waitedMs >= 280 && meter.waitedMs < 450, `waited ${meter.waitedMs} ms`);
    assert.equal(meter.active, 0);
    // A leaked wait is 100 ms or more; an unpaced call can take 20 ms on a busy runner.
    assert.ok(other.waitedMs < 80, `the other scope saw no wait (${other.waitedMs} ms)`);
    await paceHost('visa.wd5.myworkdayjobs.com'); // no scope: nothing to record, no throw
  } finally {
    resetHostPacing();
  }
});

test('pacing is off until configured', () => {
  resetHostPacing();
  assert.equal(pacerForHost('visa.wd5.myworkdayjobs.com'), null);
});

test('the pacing interval is honored ACROSS two Workday hosts (one shared budget)', async () => {
  // Time stands still while the reservations are taken, as it does when
  // concurrent requests arrive in one tick.
  const t0 = 1_000_000;
  configureHostPacing({ workday: { requests_per_minute: 600 } }, { now: () => t0, sleep: async () => {} }); // 100 ms
  try {
    const a = pacerForHost('visa.wd5.myworkdayjobs.com');
    const b = pacerForHost('adobe.wd5.myworkdayjobs.com');
    assert.equal(a, b, 'two tenants share one pacer');
    assert.notEqual(pacerForHost('boards-api.greenhouse.io'), a, 'another family has its own budget');
    // Three concurrent reservations from two hosts queue 100 ms apart.
    const waits = await Promise.all([a.acquire(), b.acquire(), a.acquire()]);
    assert.deepEqual(waits, [0, 100, 200]);
    assert.equal(hostPacingStats().workday.requests, 3);
  } finally {
    resetHostPacing();
  }
});

test('fetchJson to two Workday hosts is spaced by the family interval (stub transport)', async () => {
  configureHostPacing({ workday: { requests_per_minute: 1200 } }); // 50 ms, real clock
  const realFetch = globalThis.fetch;
  const starts = [];
  globalThis.fetch = async (url) => {
    starts.push({ host: new URL(String(url)).hostname, at: performance.now() });
    return new Response('{"total":0,"jobPostings":[]}', { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    await Promise.all([
      fetchJson('https://visa.wd5.myworkdayjobs.com/wday/cxs/visa/Visa/jobs'),
      fetchJson('https://adobe.wd5.myworkdayjobs.com/wday/cxs/adobe/ext/jobs'),
      fetchJson('https://visa.wd5.myworkdayjobs.com/wday/cxs/visa/Visa/jobs'),
      fetchJson('https://adobe.wd5.myworkdayjobs.com/wday/cxs/adobe/ext/jobs'),
    ]);
    assert.equal(starts.length, 4);
    assert.deepEqual(new Set(starts.map((s) => s.host)).size, 2);
    const sorted = starts.map((s) => s.at).sort((x, y) => x - y);
    // A timer that fires late shrinks one gap and stretches the next, so check
    // the span of the four starts, not each gap: 3 gaps of 50 ms, 100 ms floor.
    const span = sorted[sorted.length - 1] - sorted[0];
    assert.ok(span >= 100, `four starts spanned ${span} ms, expected ~150`);
  } finally {
    globalThis.fetch = realFetch;
    resetHostPacing();
  }
});

test('a challenge anywhere in the family slows the whole family and holds it for Retry-After', async () => {
  const clock = fakeClock();
  const pacer = createPacer({ requestsPerMinute: 60, ...clock }); // 1000 ms base
  await pacer.acquire();
  pacer.onRateLimited(45_000);
  assert.equal(pacer.intervalMs, 2000, 'interval doubled');
  const waited = await pacer.acquire();
  assert.ok(waited >= 45_000, `held for Retry-After, waited ${waited}`);
  pacer.onRateLimited(null);
  assert.equal(pacer.intervalMs, 4000);
  pacer.onRateLimited(null); // lands inside the hold: ignored, no stacking
  assert.equal(pacer.intervalMs, 4000, 'a signal inside an active hold does not stack');
  clock.advance(31_000);
  pacer.onRateLimited(null);
  clock.advance(31_000);
  pacer.onRateLimited(null);
  assert.equal(pacer.intervalMs, 8000, 'backoff is bounded at 8x base');
  for (let i = 0; i < 20; i++) pacer.onSuccess();
  assert.equal(pacer.intervalMs, 4000, 'a run of successes halves it back');
});

test('a request queued before a challenge waits out the hold that lands while it sleeps', async () => {
  const clock = fakeClock();
  let pacer;
  let fired = false;
  const sleep = async (ms) => {
    // Request A's 429 arrives halfway through request B's wait.
    if (!fired) {
      fired = true;
      clock.advance(500);
      pacer.onRateLimited(30_000);
      clock.advance(ms - 500);
      return;
    }
    clock.advance(ms);
  };
  pacer = createPacer({ requestsPerMinute: 60, now: clock.now, sleep }); // 1000 ms base
  const start = clock.now();
  await pacer.acquire(); // A: slot 0
  await pacer.acquire(); // B: slot 1000, hold set at 500 for 30 s
  assert.ok(clock.now() >= start + 500 + 30_000, `B started at +${clock.now() - start} ms, inside the hold`);
});

test('an aborted signal ends a queued wait instead of re-queueing past the hold', async () => {
  const clock = fakeClock();
  const controller = new AbortController();
  let pacer;
  const sleep = async (ms) => {
    pacer.onRateLimited(30_000);
    controller.abort();
    clock.advance(ms);
  };
  pacer = createPacer({ requestsPerMinute: 60, now: clock.now, sleep });
  await pacer.acquire();
  const waited = await pacer.acquire(controller.signal);
  assert.equal(waited, 1000, 'one wait, then the abort ends it');
});

test('fetchJson feeds a Cloudflare challenge back into the family pacer', async () => {
  configureHostPacing({ workday: { requests_per_minute: 6000 } });
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('<html>challenge</html>', {
    status: 429, headers: { 'cf-mitigated': 'challenge', 'retry-after': '0' },
  });
  try {
    await assert.rejects(fetchJson('https://visa.wd5.myworkdayjobs.com/wday/cxs/visa/Visa/jobs'), (err) => isRateLimitedError(err));
    const st = hostPacingStats().workday;
    assert.equal(st.rateLimited, 1);
    assert.equal(st.intervalMs, 20, 'interval doubled from 10 ms');
  } finally {
    globalThis.fetch = realFetch;
    resetHostPacing();
  }
});

test('Workday pacing is opt-in; a bad Workday rate warns and leaves it unpaced', () => {
  const warnings = [];
  assert.equal(configureHostPacing({}, { warn: (m) => warnings.push(m) }).workday, undefined);
  assert.equal(pacerForHost('visa.wd5.myworkdayjobs.com'), null);
  const rates = configureHostPacing({ workday: { requests_per_minute: 0 } }, { warn: (m) => warnings.push(m) });
  assert.equal(rates.workday, undefined);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /NOT paced/);
  resetHostPacing();
});

test('defaultSleep waits past the setTimeout range in steps instead of firing after 1 ms', async () => {
  const { defaultSleep, MAX_TIMER_MS } = await import('../../providers/_host-pacing.mjs');
  const delays = [];
  const fakeTimer = (fn, ms) => { delays.push(ms); return setImmediate(fn); };
  await defaultSleep(MAX_TIMER_MS * 2 + 5, null, fakeTimer);
  assert.deepEqual(delays, [MAX_TIMER_MS, MAX_TIMER_MS, 5]);
  const ac = new AbortController();
  const pending = defaultSleep(MAX_TIMER_MS * 3, ac.signal, (fn, ms) => setTimeout(fn, 10_000));
  ac.abort();
  await pending; // resolves on abort
});

test('a very low positive rate is accepted; one whose interval is not finite warns', () => {
  const warnings = [];
  try {
    assert.deepEqual(configureHostPacing({ workday: { requests_per_minute: 0.001 } }).workday, 0.001);
    const rates = configureHostPacing({ greenhouse: { requests_per_minute: 1e-305 } }, { warn: (m) => warnings.push(m) });
    assert.equal(rates.greenhouse, 360);
    assert.equal(warnings.length, 1);
  } finally {
    resetHostPacing();
  }
});

test('a request already waiting when a later Retry-After extends the hold waits until the new end', async () => {
  let t = 1_000_000;
  const timers = [];
  // Each sleep stays pending until the test releases it, advancing the clock to its end.
  const sleep = (ms) => new Promise((resolve) => timers.push({ until: t + ms, resolve }));
  const release = () => { const timer = timers.shift(); t = Math.max(t, timer.until); timer.resolve(); };
  const pacer = createPacer({ requestsPerMinute: 600, now: () => t, sleep }); // 100 ms
  pacer.onRateLimited(null); // 30 s hold
  const interval = pacer.intervalMs;
  let waited = null;
  pacer.acquire().then((w) => { waited = w; });
  await Promise.resolve();
  assert.equal(timers.length, 1, 'the request sleeps toward the first hold end');
  t += 1_000;
  pacer.onRateLimited(60_000); // the hold now ends at 61 s
  assert.equal(pacer.intervalMs, interval, 'no second slow-down');
  release(); // the first sleep ends at 30 s
  await new Promise((r) => setImmediate(r));
  assert.equal(waited, null, 'still waiting after the first hold end');
  assert.equal(timers.length, 1, 'and sleeping again toward the new end');
  release();
  await new Promise((r) => setImmediate(r));
  assert.equal(waited, 61_000, 'admitted at the extended deadline');
});

test('a later Retry-After that lands during a hold moves the end of the hold out, without slowing the family again', async () => {
  const clock = fakeClock();
  const pacer = createPacer({ requestsPerMinute: 600, now: clock.now, sleep: clock.sleep }); // 100 ms
  pacer.onRateLimited(null); // 30 s hold, interval 200 ms
  const interval = pacer.intervalMs;
  clock.advance(1_000);
  pacer.onRateLimited(60_000); // ends 61 s from the first signal, later than 30 s
  assert.equal(pacer.intervalMs, interval, 'no second slow-down');
  clock.advance(1_000);
  pacer.onRateLimited(5_000); // ends before the current hold: ignored
  const waited = await pacer.acquire();
  assert.equal(waited, 59_000, 'the queued request waits until the later deadline');
});

test('only: paces the named families and leaves the others unpaced', () => {
  try {
    const rates = configureHostPacing({ workday: { requests_per_minute: 60 }, greenhouse: { requests_per_minute: 120 } }, { only: ['greenhouse'] });
    assert.deepEqual(rates, { greenhouse: 120 });
    assert.equal(pacerForHost('visa.wd5.myworkdayjobs.com'), null);
    assert.notEqual(pacerForHost('boards-api.greenhouse.io'), null);
  } finally {
    resetHostPacing();
  }
});

test('Greenhouse is paced at its default rate unless portals.yml sets one', () => {
  const warnings = [];
  try {
    assert.deepEqual(configureHostPacing({}, { warn: (m) => warnings.push(m) }), { greenhouse: 360 });
    assert.deepEqual(configureHostPacing(null), { greenhouse: 360 });
    assert.deepEqual(configureHostPacing({ greenhouse: { requests_per_minute: 120 } }), { greenhouse: 120 });
    assert.equal(warnings.length, 0);
    assert.deepEqual(configureHostPacing({ greenhouse: { requests_per_minute: 'fast' } }, { warn: (m) => warnings.push(m) }), { greenhouse: 360 });
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /greenhouse uses its default of 360\/min/);
  } finally {
    resetHostPacing();
  }
});

test('fetchJson feeds a Greenhouse 403 back into the family pacer, a 404 not', async () => {
  configureHostPacing({ greenhouse: { requests_per_minute: 6000 } }, { now: () => 0, sleep: async () => {} }); // 10 ms
  const realFetch = globalThis.fetch;
  let status = 403;
  globalThis.fetch = async () => new Response('{"error":"Rate limit exceeded."}', {
    status, headers: { 'content-type': 'application/json' },
  });
  try {
    await assert.rejects(fetchJson('https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true'));
    assert.equal(hostPacingStats().greenhouse.rateLimited, 1, '403 counts for this family');
    status = 404;
    await assert.rejects(fetchJson('https://boards-api.greenhouse.io/v1/boards/gone/jobs?content=true'));
    assert.equal(hostPacingStats().greenhouse.rateLimited, 1, '404 does not');
  } finally {
    globalThis.fetch = realFetch;
    resetHostPacing();
  }
});

test('a 403 from a Workday host is not a rate limit', async () => {
  configureHostPacing({ workday: { requests_per_minute: 6000 } });
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('forbidden', { status: 403 });
  try {
    await assert.rejects(fetchJson('https://visa.wd5.myworkdayjobs.com/wday/cxs/visa/Visa/jobs'));
    assert.equal(hostPacingStats().workday.rateLimited, 0);
  } finally {
    globalThis.fetch = realFetch;
    resetHostPacing();
  }
});

test('isRateLimitedError: 429 and challenges yes, 403/404/5xx no', () => {
  assert.ok(isRateLimitedError(challengeError()));
  assert.ok(isRateLimitedError({ status: 429 }));
  assert.ok(isRateLimitedError({ status: 403, cfMitigated: 'challenge' }));
  assert.ok(!isRateLimitedError({ status: 403 }));
  assert.ok(!isRateLimitedError({ status: 404 }));
  assert.ok(!isRateLimitedError({ status: 503 }));
});

test('resolveRateLimitRetry validates per key', () => {
  const warnings = [];
  const p = resolveRateLimitRetry({ rounds: 2, base_delay_s: -1, concurrency: 1.5 }, (m) => warnings.push(m));
  assert.deepEqual(p, { rounds: 2, base_delay_s: 60, max_delay_s: 300, concurrency: 2 });
  assert.equal(warnings.length, 2);
  assert.equal(resolveRateLimitRetry({ rounds: 0 }).rounds, 0);
});

// A tiny stand-in for scan.mjs's task + recordError: a board that fails on a
// rate signal pushes itself back onto the queue, exactly as recordError does.
function harness(behaviour, clock) {
  const queue = [];
  const failed = new Map();
  const recovered = new Set();
  const attempts = new Map();
  const runBoard = async (company) => {
    const n = (attempts.get(company.name) || 0) + 1;
    attempts.set(company.name, n);
    const outcome = behaviour[company.name](n);
    if (outcome === 'ok') return;
    failed.set(company.name, outcome.message);
    queue.push(rateLimitedItem(company, outcome, clock.now()));
  };
  return { queue, failed, recovered, attempts, runBoard };
}

test('a challenged board is re-queued, retried after the backoff, and recovered', async () => {
  const clock = fakeClock();
  const h = harness({
    Visa: (n) => (n === 1 ? challengeError() : 'ok'),
    Adobe: () => 'ok',
  }, clock);
  // The sweep.
  await h.runBoard({ name: 'Visa' });
  await h.runBoard({ name: 'Adobe' });
  assert.equal(h.queue.length, 1);
  clock.advance(20_000); // the rest of the sweep took 20 s
  const { rounds, retried } = await retryRateLimitedBoards({
    queue: h.queue,
    runBoard: async (company) => {
      await h.runBoard(company);
      if (!h.failed.has(company.name)) h.recovered.add(company.name);
    },
    beforeRetry: ({ company }) => h.failed.delete(company.name),
    now: clock.now,
    sleep: clock.sleep,
  });
  assert.equal(rounds, 1);
  assert.deepEqual([...retried].map((c) => c.name), ['Visa']);
  assert.deepEqual(clock.slept, [40_000], 'waited the 60 s backoff measured from the failure, minus the 20 s already spent');
  assert.deepEqual([...h.recovered], ['Visa']);
  assert.equal(h.failed.size, 0);
  assert.equal(h.queue.length, 0);
});

test('a permanently challenged board lands in the failed list after the retry budget', async () => {
  const clock = fakeClock();
  const h = harness({ Sunrun: () => challengeError('120') }, clock);
  await h.runBoard({ name: 'Sunrun' });
  const lines = [];
  const { rounds } = await retryRateLimitedBoards({
    queue: h.queue,
    runBoard: (company) => h.runBoard(company),
    beforeRetry: ({ company }) => h.failed.delete(company.name),
    now: clock.now,
    sleep: clock.sleep,
    log: (l) => lines.push(l),
  });
  assert.equal(rounds, 1, 'a round that reads nothing ends the retries');
  assert.equal(h.attempts.get('Sunrun'), 2, 'one sweep attempt + one retry round');
  assert.ok(h.failed.has('Sunrun'), 'still failed, so the caller reports it');
  assert.equal(h.queue.length, 1, 'left on the queue after the last round');
  // Retry-After 120 s wins over the 60 s first backoff.
  assert.deepEqual(clock.slept, [120_000]);
  assert.match(lines[0], /retry round 1 of 3.*Sunrun/);
  assert.match(lines[1], /read none of 1 .*stopping/);
});

test('a round that recovers some boards leads to another round; the rest end failed', async () => {
  const clock = fakeClock();
  const h = harness({
    A: (n) => (n < 2 ? challengeError() : 'ok'), // recovers in round 1
    B: () => challengeError(),                   // never
  }, clock);
  await h.runBoard({ name: 'A' });
  await h.runBoard({ name: 'B' });
  const recovered = new Set();
  const { rounds } = await retryRateLimitedBoards({
    queue: h.queue,
    runBoard: async (c) => { await h.runBoard(c); if (!h.failed.has(c.name)) recovered.add(c.name); },
    beforeRetry: ({ company }) => h.failed.delete(company.name),
    now: clock.now,
    sleep: clock.sleep,
  });
  assert.equal(rounds, 2, 'round 1 read A, so round 2 ran; round 2 read nothing, so it stopped');
  assert.deepEqual([...recovered], ['A']);
  assert.deepEqual([...h.failed.keys()], ['B']);
  assert.equal(h.attempts.get('B'), 3, 'one sweep attempt + 2 retry rounds');
  assert.deepEqual(clock.slept, [60_000, 120_000], 'backoff doubles per round');
});

test('rounds: 0 never retries', async () => {
  const clock = fakeClock();
  const h = harness({ Visa: () => challengeError() }, clock);
  await h.runBoard({ name: 'Visa' });
  const { rounds } = await retryRateLimitedBoards({
    queue: h.queue, runBoard: h.runBoard, policy: resolveRateLimitRetry({ rounds: 0 }), now: clock.now, sleep: clock.sleep,
  });
  assert.equal(rounds, 0);
  assert.equal(h.attempts.get('Visa'), 1);
});
