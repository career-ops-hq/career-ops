// tests/providers/_http.test.mjs — direct coverage for the shared HTTP layer
// (providers/_http.mjs).
import { pass, fail, ROOT } from '../helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nProvider — _http retry helpers');

const { isRetryableError, isRefusedRedirectError, fetchJsonWithRetry, fetchResponse, fetchResponseWithRetry, makeHttpCtx, sleep } =
  await import(pathToFileURL(join(ROOT, 'providers/_http.mjs')).href);

// isRetryableError() — status-based classification.
if (isRetryableError({ status: 429 }) === true) pass('isRetryableError(429) is true');
else fail('isRetryableError(429) should be true');

if (isRetryableError({ status: 500 }) === true && isRetryableError({ status: 503 }) === true) {
  pass('isRetryableError(5xx) is true');
} else {
  fail('isRetryableError(5xx) should be true');
}

if (isRetryableError({ status: 400 }) === false && isRetryableError({ status: 404 }) === false) {
  pass('isRetryableError(other 4xx) is false');
} else {
  fail('isRetryableError(other 4xx) should be false');
}

if (isRetryableError(new Error('network down')) === true) {
  pass('isRetryableError(generic no-status network error) is true');
} else {
  fail('isRetryableError(generic no-status network error) should be true');
}

// A redirect refused by the mandatory SSRF guard — redirect:'error' meeting a
// 3xx (#1440) — arrives as a bare TypeError with no .status, indistinguishable
// by shape from a timeout or a DNS failure; only err.cause.message tells them
// apart. It's deterministic, so it must NOT be retried — unlike the plain
// network error just above.
//
// undici's message for that case is pinned as REDIRECT_REFUSAL_CAUSE_MESSAGE in
// providers/_http.mjs. Hardcoded here rather than imported — pinning it catches
// a typo/drift in the production constant instead of comparing it to itself, so
// a Node/undici bump that changes the wording fails loudly here instead of
// silently reverting to over-retrying.
const UNEXPECTED_REDIRECT_CAUSE_MESSAGE = 'unexpected redirect';
const redirectRefusal = Object.assign(new TypeError('fetch failed'), {
  cause: { message: UNEXPECTED_REDIRECT_CAUSE_MESSAGE },
});
if (isRetryableError(redirectRefusal) === false) {
  pass('isRetryableError(refused redirect) is false');
} else {
  fail('isRetryableError(refused redirect) should be false — it will never succeed on retry');
}

// Node <18.5 reports cause===undefined for a refused redirect too — falls
// through to the old (retryable) classification.
const oldNodeShape = Object.assign(new TypeError('fetch failed'), { cause: undefined });
if (isRetryableError(oldNodeShape) === true) {
  pass('isRetryableError(cause===undefined, old-Node fallback) is true');
} else {
  fail('isRetryableError(cause===undefined) should fall back to retryable');
}

// A non-TypeError error carrying the same cause.message by coincidence must
// NOT be treated as a redirect refusal — only fetch()'s own TypeError shape
// is trusted, since the message string alone isn't a reliable signal.
const nonTypeErrorLookalike = Object.assign(new Error('boom'), {
  cause: { message: UNEXPECTED_REDIRECT_CAUSE_MESSAGE },
});
if (isRetryableError(nonTypeErrorLookalike) === true) {
  pass('isRetryableError(non-TypeError with matching cause.message) is true');
} else {
  fail('isRetryableError(non-TypeError with matching cause.message) should stay retryable');
}

// isRefusedRedirectError() — the same verdict, now reachable by name so a
// second consumer (discover-ats.mjs, which reports it to a human) cannot drift
// from the retry layer's answer. Asserted directly rather than only through
// isRetryableError: a caller that needs "is this a refused redirect" gets a
// wrong answer from "is this retryable" for every 4xx, which is not a redirect
// and is equally non-retryable.
if (isRefusedRedirectError(redirectRefusal) === true) {
  pass('isRefusedRedirectError(refused redirect) is true');
} else {
  fail('isRefusedRedirectError(refused redirect) should be true');
}

if (isRefusedRedirectError(nonTypeErrorLookalike) === false) {
  pass('isRefusedRedirectError(non-TypeError with matching cause.message) is false');
} else {
  fail('isRefusedRedirectError(non-TypeError with matching cause.message) should be false');
}

if (isRefusedRedirectError(oldNodeShape) === false) {
  pass('isRefusedRedirectError(cause===undefined, old-Node fallback) is false');
} else {
  fail('isRefusedRedirectError(cause===undefined) should be false — nothing identifies it');
}

// The discriminating pair: a 404 is non-retryable but is NOT a refused
// redirect. Without this, a predicate that simply returned !isRetryableError()
// would pass every assertion above.
if (isRefusedRedirectError({ status: 404 }) === false && isRetryableError({ status: 404 }) === false) {
  pass('isRefusedRedirectError(404) is false while isRetryableError(404) is also false');
} else {
  fail('isRefusedRedirectError must not fire on a 404 — non-retryable is a wider set than refused-redirect');
}

// A plain transport failure (timeout/DNS) has the TypeError shape and no
// status, and must not be mistaken for a redirect.
const transportFailure = Object.assign(new TypeError('fetch failed'), {
  cause: { message: 'getaddrinfo ENOTFOUND example.invalid' },
});
if (isRefusedRedirectError(transportFailure) === false) {
  pass('isRefusedRedirectError(DNS-shaped TypeError) is false');
} else {
  fail('isRefusedRedirectError(DNS-shaped TypeError) should be false');
}

// End-to-end: fetchJsonWithRetry must call ctx.fetchJson exactly once on a
// redirect-refusal error, not retries+1 times.
{
  let calls = 0;
  const ctx = {
    fetchJson: async () => { calls++; throw redirectRefusal; },
    sleep: async () => {},
  };
  try {
    await fetchJsonWithRetry(ctx, 'https://example.com/jobs', {});
    fail('fetchJsonWithRetry should rethrow on a redirect refusal');
  } catch (e) {
    if (calls === 1 && e === redirectRefusal) {
      pass('fetchJsonWithRetry calls ctx.fetchJson exactly once on a redirect refusal (no wasted retries)');
    } else {
      fail(`fetchJsonWithRetry redirect refusal: calls=${calls}, error=${e?.message}`);
    }
  }
}

// ── fetchResponse() ─────────────────────────────────────────────────────────
// Regression: fetchResponse() previously called the internal fetchWithTimeout
// WITHOUT its required `consume` callback, so every call threw
// "consume is not a function". It had no callers, so nothing caught it until
// csod.mjs needed Set-Cookie off the bootstrap response. These tests pin the
// contract it is meant to provide.
{
  const realFetch = globalThis.fetch;
  const stub = (body, init) => { globalThis.fetch = async () => new Response(body, init); };
  try {
    // Repeated Set-Cookie must survive — this is the whole reason the helper
    // exists, and a naive header copy collapses them into one comma-joined value.
    const headers = new Headers();
    headers.append('set-cookie', 'ASP.NET_SessionId=abc; path=/; HttpOnly');
    headers.append('set-cookie', 'tenant=kln; Secure');
    stub('{"token":"tok"}', { status: 200, headers });
    const res = await fetchResponse('https://example.com/home');
    const cookies = res.headers.getSetCookie();
    if (cookies.length === 2 && cookies[0].startsWith('ASP.NET_SessionId=abc')) {
      pass('fetchResponse() preserves repeated Set-Cookie headers');
    } else {
      fail(`fetchResponse() set-cookie wrong: ${JSON.stringify(cookies)}`);
    }
    if (await res.text() === '{"token":"tok"}') pass('fetchResponse() body is still readable by the caller');
    else fail('fetchResponse() body should be readable');

    // A null-body status must not blow up the Response reconstruction.
    stub(null, { status: 204 });
    const empty = await fetchResponse('https://example.com/empty');
    if (empty.status === 204) pass('fetchResponse() handles null-body statuses (204) without throwing');
    else fail(`fetchResponse() 204 wrong: status=${empty.status}`);

    // Stateful providers must be able to inspect a manual redirect and
    // validate Location themselves. This exercises the production makeHttpCtx
    // path rather than a provider-local fake that returns 302 directly.
    stub(null, { status: 302, headers: { location: '/session/bootstrap', 'set-cookie': 'PSJSESSIONID=abc' } });
    const redirected = await makeHttpCtx().fetchResponse('https://example.com/start', { redirect: 'manual' });
    if (redirected.status === 302 && redirected.headers.get('location') === '/session/bootstrap') {
      pass("makeHttpCtx().fetchResponse exposes redirect:'manual' responses for validated provider hop handling");
    } else {
      fail(`makeHttpCtx().fetchResponse manual redirect wrong: status=${redirected.status} location=${redirected.headers.get('location')}`);
    }
  } catch (e) {
    fail(`fetchResponse() threw: ${e.message}`);
  } finally {
    globalThis.fetch = realFetch;
  }
}

// redirect:'manual' — a 3xx is a non-ok response, not a followed hop and not a
// thrown TypeError, so the error carries the status AND the Location. jobvite
// and telegram-channel branch on exactly this shape (an empty board vs a
// retired tenant; a private channel vs a network fault), and until now it was
// only ever exercised through their mocks.
{
  const realFetch = globalThis.fetch;
  try {
    const { fetchText } = await import(pathToFileURL(join(ROOT, 'providers/_http.mjs')).href);
    globalThis.fetch = async () => new Response('', { status: 302, statusText: 'Found', headers: { location: 'https://t.me/gophersjob' } });
    let err = null;
    try { await fetchText('https://t.me/s/gophersjob', { redirect: 'manual' }); } catch (e) { err = e; }
    if (err && err.status === 302 && err.location === 'https://t.me/gophersjob' && /HTTP 302/.test(err.message)) {
      pass('fetchText(redirect:"manual") turns a 3xx into an error carrying status + location');
    } else {
      fail(`manual-redirect error shape wrong: ${JSON.stringify({ message: err?.message, status: err?.status, location: err?.location })}`);
    }
    if (err && isRetryableError(err) === false) pass('a manual-redirect 3xx is not retried');
    else fail('a manual-redirect 3xx must not be retryable');
    const { fetchTextWithRetry } = await import(pathToFileURL(join(ROOT, 'providers/_http.mjs')).href);
    let requests = 0;
    const ctx = { fetchText: async (u, o) => { requests++; return fetchText(u, o); }, sleep: async () => {} };
    let viaRetry = null;
    try { await fetchTextWithRetry(ctx, 'https://t.me/s/gophersjob', { redirect: 'manual' }); } catch (e) { viaRetry = e; }
    if (requests === 1 && viaRetry?.status === 302 && viaRetry.location === 'https://t.me/gophersjob') pass('fetchTextWithRetry makes exactly one request for a 3xx and rethrows it with status + location');
    else fail(`fetchTextWithRetry on a 3xx: requests=${requests}, err=${JSON.stringify({ status: viaRetry?.status, location: viaRetry?.location })}`);
  } catch (e) {
    fail(`manual-redirect test threw: ${e.message}`);
  } finally {
    globalThis.fetch = realFetch;
  }
}

// A Cloudflare managed challenge served as 429 (#7182, seen live on every
// Workday tenant from one egress): the error names the challenge, keeps the
// header, and is not retried. A plain 429 with no cf-mitigated header is still
// a rate limit and still retried.
{
  const realFetch = globalThis.fetch;
  const { fetchJson, isCloudflareChallenge } = await import(pathToFileURL(join(ROOT, 'providers/_http.mjs')).href);
  const challengePage = '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={cType:\'managed\'}</script></body></html>';
  try {
    let requests = 0;
    globalThis.fetch = async () => {
      requests++;
      return new Response(challengePage, { status: 429, statusText: 'Too Many Requests', headers: { server: 'cloudflare', 'cf-mitigated': 'challenge', 'content-type': 'text/html' } });
    };
    const ctx = { fetchJson: (u, o) => fetchJson(u, o), sleep: async () => {} };
    let err = null;
    try { await fetchJsonWithRetry(ctx, 'https://acme.wd1.myworkdayjobs.com/wday/cxs/acme/acme/jobs', { method: 'POST', body: '{}' }, { retries: 3 }); } catch (e) { err = e; }
    if (err?.status === 429 && err.cfMitigated === 'challenge' && isCloudflareChallenge(err)) {
      pass('a challenged 429 carries status 429 and cf-mitigated on the error');
    } else {
      fail(`challenged 429 error shape wrong: ${JSON.stringify({ status: err?.status, cfMitigated: err?.cfMitigated })}`);
    }
    if (err?.message === 'HTTP 429 Too Many Requests (Cloudflare challenge, cf-mitigated: challenge)') {
      pass('a challenged 429 names the Cloudflare challenge in its message');
    } else {
      fail(`challenged 429 message: ${JSON.stringify(err?.message)}`);
    }
    if (requests === 1 && err?.attempts === 1) pass('a challenged 429 is not retried (1 request, not retries + 1)');
    else fail(`a challenged 429 was retried: requests=${requests}, attempts=${err?.attempts}`);

    requests = 0;
    globalThis.fetch = async () => {
      requests++;
      return new Response('slow down', { status: 429, statusText: 'Too Many Requests' });
    };
    err = null;
    try { await fetchJsonWithRetry(ctx, 'https://example.test/api', {}, { retries: 2 }); } catch (e) { err = e; }
    if (requests === 3 && err?.message === 'HTTP 429 Too Many Requests' && err.cfMitigated === null) {
      pass('a plain 429 with no cf-mitigated header is still retried, with the message unchanged');
    } else {
      fail(`plain 429: requests=${requests}, message=${JSON.stringify(err?.message)}, cfMitigated=${JSON.stringify(err?.cfMitigated)}`);
    }
  } catch (e) {
    fail(`Cloudflare challenge test threw: ${e.message}`);
  } finally {
    globalThis.fetch = realFetch;
  }

  if ([429, 503, undefined].every((status) => isRetryableError({ status, code: 'bot_challenge' }) === false)) pass('isRetryableError() is false for a CAPTCHA page the browser met, whatever its status');
  else fail('isRetryableError() would retry a bot_challenge');
  if (isRetryableError({ status: 503, cfMitigated: 'challenge' }) === false) pass('isRetryableError(challenged 503) is false');
  else fail('isRetryableError(challenged 503) should be false: a retry gets the same challenge');
}

// The default redirect policy is the SSRF guard's second half (#4079): the
// ip guard checks the host that was asked for, and only redirect:'error'
// stops a 3xx from pointing the follow-up request somewhere else. It has to
// be the default, not something every provider remembers to pass.
{
  const { fetchText, fetchJson } = await import(pathToFileURL(join(ROOT, 'providers/_http.mjs')).href);
  const realFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), redirect: init?.redirect });
    return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    await fetchText('https://example.test/list');
    await fetchJson('https://example.test/api');
    await fetchText('https://example.test/legacy', { redirect: 'follow' });
  } finally {
    globalThis.fetch = realFetch;
  }
  if (seen.length === 3 && seen[0].redirect === 'error' && seen[1].redirect === 'error') {
    pass("fetchText/fetchJson default to redirect:'error'");
  } else {
    fail(`fetchText/fetchJson should default to redirect:'error' — got ${JSON.stringify(seen)}`);
  }
  if (seen[2]?.redirect === 'follow') pass("an explicit redirect option still passes through");
  else fail(`explicit redirect:'follow' should pass through — got ${JSON.stringify(seen[2])}`);
}

// ── sleep() ─────────────────────────────────────────────────────────────────
// The ctx-aware delay every provider's inter-page pacing now routes through.
// Exercised indirectly by each provider's "paces between pages" assertion, but
// those only see the ctx.sleep branch; the setTimeout fallback and the
// bad-clock guard have no other coverage.
{
  // No ctx at all — the setTimeout fallback path must still resolve.
  try {
    await sleep(0);
    pass('sleep(0) with no ctx resolves via the setTimeout fallback');
  } catch (e) {
    fail(`sleep(0) with no ctx threw: ${e.message}`);
  }

  // A ctx clock is called with exactly the ms value and nothing else.
  {
    /** @type {any[]} */
    let args = null;
    await sleep(42, { sleep: (...a) => { args = a; return Promise.resolve(); } });
    if (args && args.length === 1 && args[0] === 42) {
      pass('sleep(ms, ctx) forwards ms to ctx.sleep and passes no other argument');
    } else {
      fail(`sleep() called ctx.sleep with ${JSON.stringify(args)}`);
    }
  }

  // A ctx whose `sleep` is not a function is ignored — fall back, don't throw.
  try {
    await sleep(0, { sleep: 'not-a-fn' });
    pass('sleep() ignores a non-function ctx.sleep and takes the fallback');
  } catch (e) {
    fail(`sleep() with a non-function ctx.sleep threw: ${e.message}`);
  }
}

// ── fetchResponseWithRetry() ────────────────────────────────────────────────
// Same policy as fetchJsonWithRetry, over ctx.fetchResponse instead of
// ctx.fetchJson — added for peoplesoft.mjs, which needs Set-Cookie off a
// retried request, not just the parsed body.
{
  let calls = 0;
  const okResponse = new Response('<html></html>', { status: 200 });
  const ctx = {
    fetchResponse: async () => {
      calls++;
      if (calls < 3) {
        const err = new Error('HTTP 503 Service Unavailable');
        err.status = 503;
        throw err;
      }
      return okResponse;
    },
    sleep: async () => {},
  };
  const res = await fetchResponseWithRetry(ctx, 'https://example.com/psc/x', {}, { retries: 3, baseDelayMs: 1, maxDelayMs: 10 });
  if (res === okResponse && calls === 3) {
    pass('fetchResponseWithRetry() retries a 5xx and returns the eventual successful Response');
  } else {
    fail(`fetchResponseWithRetry() retry: calls=${calls}, res===okResponse=${res === okResponse}`);
  }
}

{
  // A non-retryable status (403) must not be retried at all.
  let calls = 0;
  const ctx = {
    fetchResponse: async () => {
      calls++;
      const err = new Error('HTTP 403 Forbidden');
      err.status = 403;
      throw err;
    },
    sleep: async () => {},
  };
  try {
    await fetchResponseWithRetry(ctx, 'https://example.com/psc/x', {}, { retries: 3, baseDelayMs: 1, maxDelayMs: 10 });
    fail('fetchResponseWithRetry() should rethrow on a 403');
  } catch (e) {
    if (calls === 1 && e?.status === 403) {
      pass('fetchResponseWithRetry() does not retry a 403 (non-transient)');
    } else {
      fail(`fetchResponseWithRetry() 403 handling wrong: calls=${calls}, status=${e?.status}`);
    }
  }
}

// A request that already spent its whole timeout fails the same way on a
// retry, and the retry spends that budget again. One hung board was measured
// at three full timeouts (about 94s for Ashby's 30s budget). Fast transport
// errors leave timedOut unset and still retry. A 429 keeps its status, so the
// flag must not hide it.
{
  const spent = Object.assign(new Error('This operation was aborted'), { name: 'AbortError', timedOut: true });
  if (isRetryableError(spent) === false) {
    pass('isRetryableError(timer already spent) is false');
  } else {
    fail('isRetryableError(timer already spent) should be false');
  }
  if (isRetryableError({ status: 429, timedOut: true }) === true) {
    pass('isRetryableError(429) stays true even if timedOut is also set');
  } else {
    fail('isRetryableError(429) should stay true when timedOut is set');
  }
}

{
  let calls = 0;
  const ctx = {
    fetchJson: async () => { calls++; throw new Error('socket reset'); },
    sleep: async () => {},
  };
  try {
    await fetchJsonWithRetry(ctx, 'https://example.com/jobs', {}, { retries: 2, baseDelayMs: 1, maxDelayMs: 5 });
    fail('fetchJsonWithRetry should rethrow a fast transport error after retries');
  } catch (e) {
    if (calls === 3 && e?.timedOut !== true) {
      pass('fetchJsonWithRetry still retries a fast transport error that did not spend the timeout');
    } else {
      fail(`fast transport retry: calls=${calls}, timedOut=${e?.timedOut}`);
    }
  }
}

{
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (_url, opts) => {
    calls++;
    await new Promise((resolve, reject) => {
      const signal = opts?.signal;
      if (!signal) {
        reject(new Error('missing abort signal'));
        return;
      }
      if (signal.aborted) {
        reject(Object.assign(new DOMException('This operation was aborted', 'AbortError')));
        return;
      }
      const onAbort = () => {
        reject(Object.assign(new DOMException('This operation was aborted', 'AbortError')));
      };
      signal.addEventListener('abort', onAbort, { once: true });
    });
  };
  const t0 = Date.now();
  try {
    await fetchJsonWithRetry(
      makeHttpCtx(),
      'https://example.com/jobs',
      { timeoutMs: 200 },
      { retries: 2, baseDelayMs: 20, maxDelayMs: 40 },
    );
    fail('fetchJsonWithRetry should throw when the server never answers');
  } catch (e) {
    const ms = Date.now() - t0;
    // One attempt. A retry would be calls=3 and about 3x the timeout.
    if (calls === 1 && e?.timedOut === true && ms < 1000) {
      pass('fetchJsonWithRetry does not retry a request that already spent its timeout');
    } else {
      fail(`spent-timeout retry: calls=${calls}, timedOut=${e?.timedOut}, ms=${ms}, name=${e?.name}`);
    }
  } finally {
    globalThis.fetch = realFetch;
  }
}

// rateLimit budget: a 429 spends its own retries; a 5xx keeps the base budget.
{
  const { createKeyedLimiter } = await import(pathToFileURL(join(ROOT, 'providers/_http.mjs')).href);
  const policy = { retries: 1, baseDelayMs: 1, maxDelayMs: 10, rateLimit: { retries: 4, baseDelayMs: 100, maxDelayMs: 1000 } };
  let calls = 0;
  const sleeps = [];
  const ctx = {
    fetchJson: async () => {
      calls++;
      if (calls <= 4) { const err = new Error('HTTP 429'); err.status = 429; throw err; }
      return { ok: true };
    },
    sleep: async (ms) => { sleeps.push(ms); },
  };
  const out = await fetchJsonWithRetry(ctx, 'https://x.test/', {}, policy);
  if (out?.ok && calls === 5 && sleeps.length === 4 && sleeps[0] >= 100 && sleeps[3] >= 750) {
    pass('a 429 uses the rateLimit budget and backoff, beyond the base retries');
  } else {
    fail(`rateLimit budget: calls=${calls}, sleeps=${JSON.stringify(sleeps)}`);
  }

  calls = 0;
  const ctx5xx = { fetchJson: async () => { calls++; const err = new Error('HTTP 503'); err.status = 503; throw err; }, sleep: async () => {} };
  try {
    await fetchJsonWithRetry(ctx5xx, 'https://x.test/', {}, policy);
    fail('a persistent 503 should rethrow');
  } catch (e) {
    if (calls === 2 && e.attempts === 2) pass('a 5xx keeps the base retry budget when rateLimit is set');
    else fail(`5xx budget with rateLimit: calls=${calls}, attempts=${e.attempts}`);
  }

  // retryBudget: a shared { spentMs, maxMs } stops retrying once the next sleep would overspend it.
  {
    calls = 0;
    const slept = [];
    const budget = { spentMs: 0, maxMs: 250 };
    const ctxBudget = { fetchJson: async () => { calls++; const err = new Error('HTTP 429'); err.status = 429; err.retryAfter = '0.1'; throw err; }, sleep: async (ms) => { slept.push(ms); } };
    try {
      await fetchJsonWithRetry(ctxBudget, 'https://x.test/', {}, { ...policy, retryBudget: budget });
      fail('an exhausted retry budget should rethrow');
    } catch (e) {
      if (calls === 3 && slept.length === 2 && e.retryBudgetExhausted === true && budget.spentMs === 200) {
        pass('retryBudget stops retries once the next sleep would exceed it and flags the error');
      } else {
        fail(`retryBudget: calls=${calls}, sleeps=${JSON.stringify(slept)}, spent=${budget.spentMs}, flag=${e.retryBudgetExhausted}`);
      }
    }
  }

  calls = 0;
  const ctxCap = { fetchJson: async () => { calls++; const err = new Error('HTTP 429'); err.status = 429; throw err; }, sleep: async () => {} };
  try {
    await fetchJsonWithRetry(ctxCap, 'https://x.test/', {}, { ...policy, maxAttempts: 2 });
    fail('maxAttempts should end the ladder');
  } catch {
    if (calls === 2) pass('maxAttempts caps every attempt, rate-limited ones included');
    else fail(`maxAttempts: ${calls} attempts, expected 2`);
  }

  calls = 0;
  const sleepsRA = [];
  const ctxRA = {
    fetchJson: async () => { calls++; if (calls === 1) { const err = new Error('429'); err.status = 429; err.retryAfter = '7'; throw err; } return {}; },
    sleep: async (ms) => { sleepsRA.push(ms); },
  };
  await fetchJsonWithRetry(ctxRA, 'https://x.test/', {}, policy);
  // Retry-After 7 s clamps to rateLimit.maxDelayMs * 2 = 2 s here.
  if (sleepsRA[0] === 2000) pass('a 429 Retry-After is clamped to rateLimit.maxDelayMs * 2');
  else fail(`Retry-After with rateLimit: slept ${JSON.stringify(sleepsRA)}`);

  // createKeyedLimiter: per-key and total limits, FIFO, slot freed on rejection.
  const limiter = createKeyedLimiter({ perKey: 1, total: 2 });
  const log = [];
  let peakA = 0;
  let peakAll = 0;
  const task = (key, id, ms, boom = false) => limiter.run(key, async () => {
    peakA = Math.max(peakA, limiter.active('a'));
    peakAll = Math.max(peakAll, limiter.active());
    log.push(`start ${id}`);
    await new Promise((r) => setTimeout(r, ms));
    log.push(`end ${id}`);
    if (boom) throw new Error('boom');
    return id;
  });
  const results = await Promise.allSettled([task('a', 1, 10, true), task('a', 2, 5), task('b', 3, 5), task('c', 4, 5)]);
  if (peakA === 1 && peakAll === 2 && results[0].status === 'rejected' && results[1].value === 2
    && log.indexOf('start 2') > log.indexOf('end 1')) {
    pass('createKeyedLimiter enforces per-key and total limits and frees a slot on rejection');
  } else {
    fail(`createKeyedLimiter: peakA=${peakA} peakAll=${peakAll} log=${log.join(',')}`);
  }
}
