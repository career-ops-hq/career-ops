// lib/read-jd.mjs and prefetch-jds.mjs: pass 1 without a browser, pass 2 with
// one for what pass 1 missed. fetch, DNS and the browser are stubbed.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeCdpContext } from './helpers/fake-cdp.mjs';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// Set in the caller's shell, either makes the page fetch miss before the stub.
delete process.env.CAREER_OPS_NO_DNS_CACHE;
delete process.env.NODE_USE_ENV_PROXY;
// This one sends provider requests past the stub, to the caller's own proxy.
delete process.env.CAREER_OPS_TRUST_PROXY_EGRESS;
const { setHostResolver } = await import('../liveness-browser.mjs');
setHostResolver(async () => ['93.184.216.34']);
const { readJdPlain, readJdsInBrowser, worthBrowser } = await import('../lib/read-jd.mjs');
const { resolveBrowserRetry } = await import('../lib/deferred-board-retry.mjs');
const { createBrowserSession } = await import('../lib/browser-session.mjs');
const { prefetch } = await import('../prefetch-jds.mjs');
const { findCaptureForUrl } = await import('../jd-capture.mjs');

// A lane's own inbox, set in the developer's shell, must not receive the fixtures' rows.
delete process.env.CAREER_OPS_PIPELINE;

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const JD = `Responsibilities\n${'You will design, build and run the services behind our payments platform. '.repeat(12)}`;
const html = (body, status = 200, headers = {}) => new Response(body, { status, headers: { 'content-type': 'text/html', ...headers } });
const SHELL = '<html><body><div id="root"></div></body></html>';
const posting = (text, extra = '') => `<html><body><script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', title: 'Engineer', description: `<p>${text}</p>` })}</script><main>${extra}</main></body></html>`;

/** Stub fetch by URL substring; a value may be a function of the call count. */
function stubFetch(routes) {
  const calls = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    const key = Object.keys(routes).find((k) => url.includes(k));
    if (!key) return html('', 500);
    return routes[key](calls.filter((c) => c.includes(key)).length);
  };
  return calls;
}

/**
 * A browser session over fake pages. `sites` maps a URL substring to a function
 * of the visit number, returning { status, title, at: [[ms, text], ...], ld, frames }.
 */
function fakeBrowser(sites) {
  const seen = { launches: 0, visits: [], requests: [], closed: 0 };
  let clock = 0;
  let current = {};
  let url = 'about:blank';
  let onResponse = () => {};
  const serve = (status, headers = {}) => {
    const at = url;
    const response = { status: () => status, url: () => at, headers: () => headers, request: () => ({ isNavigationRequest: () => true }), frame: () => page };
    onResponse(response);
    return response;
  };
  const page = {
    url: () => url,
    goto: async (target) => {
      url = target;
      clock = 0;
      seen.visits.push(target);
      const key = Object.keys(sites).find((k) => target.includes(k));
      current = sites[key](seen.visits.filter((v) => v.includes(key)).length);
      if (current.landsOn) url = current.landsOn;
      return serve(current.status ?? 200, current.headers);
    },
    waitForTimeout: async (ms) => { clock += ms; },
    mainFrame: () => page,
    on: (_event, fn) => { onResponse = fn; },
    off: () => { onResponse = () => {}; },
    frames: () => (current.frames ?? []).map((address) => ({ url: () => address })),
    context: fakeCdpContext(async (fn, request) => { if (request === undefined) return page.evaluate(fn); seen.requests.push(request); return { retryAfter: null, cfMitigated: null, ...current.api }; }),
    evaluate: async (fn) => {
      if (String(fn).length < 60) return 1000; // performance.timeOrigin
      if (current.navigatesAt !== undefined && clock >= current.navigatesAt && clock <= 10_000) throw new Error('Execution context was destroyed, most likely because of a navigation');
      if (current.duringRead) serve(200, current.duringRead);
      const text = (current.at ?? []).filter(([ms]) => ms <= clock).at(-1)?.[1] ?? '';
      return { title: 'Engineer', text, anchors: [], jsonLdDescription: '', jsonLdTitle: '', bodyText: text, pageTitle: current.title ?? 'Engineer', href: current.shownAt, jobPostings: current.jobPostings, document: { url, status: current.status ?? 200, type: 'navigate', timeOrigin: 1000 } };
    },
  };
  const session = createBrowserSession({
    paceMs: 0,
    loadChromium: async () => ({ launch: async () => { seen.launches++; return { newContext: async () => ({ newPage: async () => page }), close: async () => { seen.closed++; } }; } }),
  });
  return { session, seen };
}

async function inBrowser(urls, sites, raw, options = {}) {
  const { session, seen } = fakeBrowser(sites);
  const results = {};
  let clock = 0;
  const slept = [];
  await readJdsInBrowser(urls.map((url) => ({ url })), {
    session, policy: resolveBrowserRetry(raw), now: () => clock, ...options,
    sleep: async (ms) => { if (ms) slept.push(ms); clock += ms; },
    onResult: ({ url }, read) => { assert.equal(results[url], undefined, 'one result per posting'); results[url] = read; },
  });
  return { results, seen, slept };
}

const A = 'https://careers.alpha.example/jobs/100001';
const B = 'https://careers.alpha.example/jobs/100002';
const C = 'https://careers.gamma.example/jobs/100003';
const readable = () => ({ at: [[0, JD]] });
const refusedPage = () => ({ status: 429, title: 'Too Many Requests', at: [[0, 'Slow down']] });

// ── pass 1 ──────────────────────────────────────────────────────────────────

test('pass 1: a challenged Workday API is reported as that, and the browser is still tried', async () => {
  const calls = stubFetch({ 'myworkdayjobs.com': () => html('', 429, { 'cf-mitigated': 'challenge' }) });
  const read = await readJdPlain('https://acme.wd5.myworkdayjobs.com/en-US/Jobs/job/Pune/Engineer_R-1');
  assert.equal(read.code, 'bot_challenge');
  assert.equal(worthBrowser(read), true);
  assert.match(calls[0], /\/wday\/cxs\//);
});

test('pass 1: closed, ambiguous, client-rendered and LinkedIn', async () => {
  stubFetch({
    '/closed': () => html('', 404),
    '/list': () => html(posting(JD).replace('</script>', `</script><script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', title: 'Other', description: JD })}</script>`)),
    '/shell': () => html(SHELL),
  });
  assert.equal((await readJdPlain('https://careers.alpha.example/closed')).code, 'closed');
  assert.equal((await readJdPlain('https://careers.alpha.example/list')).code, 'ambiguous');
  assert.equal((await readJdPlain('https://careers.alpha.example/shell')).code, 'unreadable');
  const calls = stubFetch({});
  assert.equal((await readJdPlain('https://www.linkedin.com/jobs/view/1')).code, 'linkedin');
  assert.equal((await readJdPlain('http://127.0.0.1/jobs/1')).ok, false);
  assert.deepEqual(calls, []);
});

test('pass 1: a page that declares another job behind the same leading number is not saved', async () => {
  const at = (slug) => `https://careers.alpha.example/jobs/${slug}`;
  const read = (asked, named) => {
    stubFetch({ alpha: () => html(`<script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', title: 'Engineer', description: JD, url: at(named) })}</script>`) });
    return readJdPlain(at(asked));
  };
  assert.equal((await read('10000-engineer-100003', '10000-engineer-100004')).code, 'ambiguous');
  assert.equal((await read('10000-engineer-100003', '10000-engineer-100003')).ok, true);
  assert.equal((await read('100001-iso-27001-auditor', '100001-iso-27001-consultant')).ok, true);
});

test('pass 1: bare page text needs a job section, so a page of menus is left to the browser', async () => {
  const menu = 'Home Products Pricing Customers Careers Press Contact '.repeat(20);
  stubFetch({ '/menu': () => html(`<main>${menu}</main>`), '/job': () => html(`<main><h2>Responsibilities</h2><p>${JD}</p></main>`) });
  assert.equal((await readJdPlain('https://careers.alpha.example/menu')).code, 'unreadable');
  assert.equal((await readJdPlain('https://careers.alpha.example/job')).ok, true);
});

test('Eightfold: read on its own host and on the employer\'s, and only for the requested position', async () => {
  const job = (id) => () => new Response(JSON.stringify({ id, name: 'Engineer', location: 'Pune', job_description: `<p>${JD}</p>` }), { status: 200 });
  for (const url of ['https://acme.eightfold.ai/careers/job/790320281979', 'https://acme.eightfold.ai/careers?pid=790320281979&domain=acme.com', 'https://jobs.acme.example/careers/job/790320281979-engineer']) {
    const calls = stubFetch({ '/api/apply/v2/jobs/790320281979': job(790320281979) });
    const read = await readJdPlain(url);
    assert.equal(read.method, 'api:eightfold', url);
    assert.match(read.text, /^Location: Pune/);
    assert.equal(calls.length, 1);
  }
  stubFetch({ '/api/apply/v2/jobs/': job(1), '/careers/job/': () => html(SHELL) });
  assert.equal((await readJdPlain('https://jobs.acme.example/careers/job/790320281979')).ok, false, 'another position is not this JD');
  stubFetch({ '/api/apply/v2/jobs/': () => html('<html>not found</html>'), '/careers/job/': () => html(posting(JD)) });
  assert.equal((await readJdPlain('https://lookalike.example/careers/job/790320281979')).method, 'page:ld+json', 'a site with the same path is read as a page');
});

test('a partial JobPosting gets the sections the page shows; a complete one is unchanged', async () => {
  const intro = `${'We are looking for an engineer to join the platform team in our Hyderabad office. '.repeat(8)}Come and build it with us.`;
  const duties = 'You will own the core services that every other team depends upon each day. '.repeat(6);
  const page = `<p>${intro}</p><ul><li>Home</li><li>Our People</li></ul><h2>What you'll do day-to-day</h2><p>${duties}</p><p>Home</p><h3>Related jobs</h3><p>${'Analyst in London. '.repeat(20)}</p>`;
  stubFetch({ '/partial': () => html(posting(intro, `<p>Home</p>${page}`)), '/complete': () => html(posting(`${JD}`, `<p>${JD}</p><h3>Related jobs</h3><h4>Requirements</h4><p>${duties}</p>`)) });
  const partial = await readJdPlain('https://careers.alpha.example/partial');
  assert.match(partial.text, /What you'll do day-to-day\nYou will own the core services/);
  assert.doesNotMatch(partial.text, /Analyst in London|\nHome/);
  const complete = await readJdPlain('https://careers.alpha.example/complete');
  const oneLine = (text) => text.replace(/\s+/g, ' ').trim();
  assert.equal(oneLine(complete.text), oneLine(`# Engineer ${JD}`), 'nothing from the related job is added');
  const { withMissingSections } = await import('../lib/jd-page-fetch.mjs');
  assert.equal(withMissingSections(intro, `<main><p>${intro}</p></main>`), intro);
  const repeated = `<main><p>${intro.slice(-200)}</p><h2>About this role</h2><p>${intro}</p></main>`;
  assert.equal(withMissingSections(intro, repeated), intro, 'a summary that repeats the ending does not double the JD');
  const card = `<main><p>${intro}</p><h2>Requirements</h2><p>${duties}</p><h3>Related jobs</h3><p>${intro.slice(-200)}</p></main>`;
  assert.match(withMissingSections(intro, card), /\n\nRequirements\nYou will own/, 'a related job that repeats the ending does not hide the sections');
  assert.equal(withMissingSections(intro, '<main><h2>Requirements</h2><p>unrelated</p></main>'), intro, 'no overlap, nothing added');
  const mentions = `You will meet their requirements. ${intro}`;
  const after = (text) => `<main><p>${text}</p><h2>Requirements</h2><p>${duties}</p></main>`;
  assert.match(withMissingSections(mentions, after(mentions)), /\n\nRequirements\nYou will own/, 'a word in a sentence is not the section');
  const has = `Requirements\n${intro}`;
  assert.equal(withMissingSections(has, after(intro)), has, 'a section already there is not added twice');
});

// ── pass 2 ──────────────────────────────────────────────────────────────────

test('a client-rendered page is read once its text has arrived and stopped growing', async () => {
  const half = JD.slice(0, 500);
  const { results } = await inBrowser([A], { alpha: () => ({ at: [[0, ''], [3500, half], [5500, JD]] }) });
  assert.equal(results[A].ok, true);
  assert.ok(results[A].text.length > half.length + 100, 'the half-rendered page is not taken for the JD');
});

test('a page that navigates away on the last poll is read where it lands, not as it was', async () => {
  const growing = Array.from({ length: 20 }, (_, i) => [i * 500, JD.slice(0, 400 + i * 20)]);
  const { results } = await inBrowser([A], { alpha: () => ({ at: [...growing, [10_500, 'This job is no longer available']], navigatesAt: 10_000 }) });
  assert.equal(results[A].code, 'closed', JSON.stringify(results[A]));
});

test('429 first, then a client-rendered JD: read on the retry', async () => {
  const { results, slept, seen } = await inBrowser([A], { alpha: (n) => (n === 1 ? refusedPage() : { at: [[0, ''], [3000, JD]] }) });
  assert.equal(results[A].ok, true);
  assert.deepEqual(slept, [30_000]);
  assert.equal(seen.visits.length, 2);
});

test('a description still growing when the wait ends is not saved, one that settles is', async () => {
  const text = (n) => `${JD}\n${'You will review designs with the team. '.repeat(n)}`;
  const grows = (until) => Array.from({ length: until * 2 }, (_, i) => [1000 + i * 500, text(i)]);
  const never = await inBrowser([A], { alpha: () => ({ at: [[0, ''], ...grows(30)] }) }, { retries: 1 });
  assert.equal(never.results[A].code, 'empty_text');
  assert.match(never.results[A].reason, /still growing/);
  assert.equal(never.seen.visits.length, 2, 'worth another try');
  const settles = await inBrowser([A], { alpha: () => ({ at: [[0, ''], ...grows(4)] }) });
  assert.equal(settles.results[A].ok, true, JSON.stringify(settles.results[A]));
  const late = await inBrowser([A], { alpha: () => ({ at: [[0, ''], [9000, JD]] }) });
  assert.equal(late.results[A].ok, true, 'all there after 9 seconds, and it stays so');
  // A clock changes the text without adding to the description.
  const clock = Array.from({ length: 40 }, (_, i) => [i * 500, `${JD}\n${i} s ago`]);
  assert.equal((await inBrowser([A], { alpha: () => ({ at: clock }) })).results[A].ok, true);
  // An error page, or another posting, is still reported as that.
  assert.equal((await inBrowser([A], { alpha: () => ({ status: 503, at: [[0, ''], ...grows(30)] }) }, { retries: 0 })).results[A].code, 'http_error');
  assert.equal((await inBrowser([A], { alpha: () => ({ landsOn: B, at: [[0, ''], ...grows(30)] }) }, { retries: 0 })).results[A].code, 'moved');
});

test('a short API description is not kept for a page that was still growing', async () => {
  const url = 'https://acme.wd5.myworkdayjobs.com/en-US/Jobs/job/Pune/Engineer_R-1';
  const api = { status: 200, ok: true, body: JSON.stringify({ jobPostingInfo: { title: 'Engineer', jobDescription: '<p>Short blurb about the role.</p>' } }) };
  const at = Array.from({ length: 60 }, (_, i) => [1000 + i * 500, `${JD}\n${'You will review designs with the team. '.repeat(i)}`]);
  const { results } = await inBrowser([url], { acme: () => ({ api, at: [[0, ''], ...at] }) }, { retries: 0 });
  assert.equal(results[url].ok, false, JSON.stringify(results[url]));
  assert.match(results[url].reason, /still growing/);
});

test('429 every time: four tries, then rate_limited; the other posting on the site is still read', async () => {
  const { results, seen } = await inBrowser([A, B], { 100001: refusedPage, 100002: readable });
  assert.equal(results[A].code, 'rate_limited');
  assert.equal(results[B].ok, true);
  assert.equal(seen.visits.filter((v) => v === A).length, 4);
  assert.equal(seen.visits.filter((v) => v === B).length, 1);
  assert.equal(seen.launches, 1);
});

test('a Cloudflare challenge in the browser is not retried, even with status 429: on a page or from the API', async () => {
  const url = 'https://acme.wd5.myworkdayjobs.com/en-US/Jobs/job/Pune/Engineer_R-1';
  const { results, seen, slept } = await inBrowser([A, url], {
    alpha: () => ({ status: 429, title: 'Just a moment...', at: [[0, 'Checking']] }),
    myworkdayjobs: () => ({ api: { status: 429, ok: false, cfMitigated: 'challenge', body: '' } }),
  });
  assert.equal(results[A].code, 'bot_challenge');
  assert.equal(results[url].code, 'bot_challenge');
  assert.equal(seen.visits.length, 2);
  assert.deepEqual(slept, []);
});

test('a plain 429 from the Workday API is waited out and tried again', async () => {
  const url = 'https://acme.wd5.myworkdayjobs.com/en-US/Jobs/job/Pune/Engineer_R-1';
  const { results, seen } = await inBrowser([url], { myworkdayjobs: () => ({ api: { status: 429, ok: false, body: '' } }) });
  assert.equal(results[url].code, 'rate_limited');
  assert.equal(seen.requests.length, 4);
});

test('a CAPTCHA is not retried, and the site\'s other posting is still tried', async () => {
  const captcha = () => ({ status: 429, title: 'Access to this page has been denied', at: [[0, 'Press & Hold to confirm you are a human']] });
  const { results, seen, slept } = await inBrowser([A, B], { 100001: captcha, 100002: readable });
  assert.equal(results[A].code, 'bot_challenge');
  assert.equal(results[B].ok, true);
  assert.equal(seen.visits.length, 2);
  assert.deepEqual(slept, []);
});

test('a long CAPTCHA page that answers 200 is not a JD; a posting whose form has such a check is', async () => {
  const wall = `Before we continue. Press & Hold to confirm you are a human and not a bot. ${'Reference and support details for this visit follow below here. '.repeat(15)}`;
  const { results, seen } = await inBrowser([A, C], { 100001: () => ({ at: [[0, wall]] }), 100003: () => ({ at: [[0, `${JD}\nPlease verify that you are human before you apply`]] }) });
  assert.equal(results[A].code, 'bot_challenge');
  assert.equal(seen.visits.filter((v) => v === A).length, 1);
  assert.equal(results[C].ok, true, JSON.stringify(results[C]));
});

test('pageOnly reads the page and does not ask the ATS API again', async () => {
  const url = 'https://acme.wd5.myworkdayjobs.com/en-US/Jobs/job/Pune/Engineer_R-1';
  const { results, seen } = await inBrowser([url], { myworkdayjobs: readable }, undefined, { pageOnly: true });
  assert.equal(results[url].method, 'browser:page');
  assert.deepEqual(seen.requests, []);
});

test('a server error is http_error, a page that never fills is empty_text', async () => {
  const { results } = await inBrowser([A, C], { 100001: () => ({ status: 503, at: [[0, 'Service Unavailable']] }), 100003: () => ({ at: [[0, 'Loading']] }) }, { retries: 0 });
  assert.equal(results[A].code, 'http_error');
  assert.match(results[A].reason, /503/);
  assert.equal(results[C].code, 'empty_text');
});

test('a long error page is not taken for the JD, and the posting is tried again', async () => {
  const maintenance = 'We are improving our careers site and will be back shortly, thank you for waiting. '.repeat(12);
  const { results, seen } = await inBrowser([A, C], { 100001: (n) => (n === 1 ? { status: 503, at: [[0, maintenance]] } : readable()), 100003: () => ({ status: 503, at: [[0, maintenance]] }) });
  assert.equal(results[A].ok, true);
  assert.equal(results[C].code, 'http_error');
  assert.equal(seen.visits.filter((v) => v === C).length, 4);
});

test('a closure notice on a 429 or 5xx page is tried again; on any other page it is final', async () => {
  const notice = 'This job is no longer available';
  for (const [status, code] of [[429, 'rate_limited'], [500, 'http_error'], [502, 'http_error'], [503, 'http_error'], [599, 'http_error']]) {
    const down = await inBrowser([A], { alpha: () => ({ status, at: [[0, notice]] }) });
    assert.deepEqual([down.results[A].code, down.results[A].status, down.seen.visits.length], [code, status, 4], `HTTP ${status}`);
    const back = await inBrowser([A], { alpha: (n) => (n === 1 ? { status, at: [[0, notice]] } : readable()) });
    assert.deepEqual([back.results[A].ok, back.seen.visits.length], [true, 2], `HTTP ${status}, then the JD`);
    const gone = await inBrowser([A], { alpha: (n) => ({ status: n === 1 ? status : 200, at: [[0, notice]] }) });
    assert.deepEqual([gone.results[A].code, gone.seen.visits.length], ['closed', 2], `HTTP ${status}, then closed`);
  }
  for (const status of [200, 404, 410]) {
    const { results, seen } = await inBrowser([A], { alpha: () => ({ status, at: [[0, notice]] }) });
    assert.deepEqual([results[A].code, seen.visits.length], ['closed', 1], `HTTP ${status}`);
  }
  // Wherever the site sent the posting, an outage there says nothing final.
  for (const landsOn of ['https://careers.alpha.example/maintenance', 'https://status.alpha.example/', B]) {
    for (const [status, code] of [[429, 'rate_limited'], [503, 'http_error']]) {
      const down = await inBrowser([A], { alpha: () => ({ status, landsOn, at: [[0, notice]] }) });
      assert.deepEqual([down.results[A].code, down.results[A].status, down.seen.visits.length], [code, status, 4], `HTTP ${status} at ${landsOn}`);
      const back = await inBrowser([A], { alpha: (n) => (n === 1 ? { status, landsOn, at: [[0, notice]] } : readable()) });
      assert.deepEqual([back.results[A].ok, back.seen.visits.length], [true, 2], `HTTP ${status} at ${landsOn}, then the JD`);
    }
    for (const status of [200, 404, 410]) {
      const { results, seen } = await inBrowser([A], { alpha: () => ({ status, landsOn, at: [[0, notice]] }) });
      assert.deepEqual([results[A].code, seen.visits.length], ['moved', 1], `HTTP ${status} at ${landsOn}`);
    }
  }
  // What only a person can pass stays final on an outage's status.
  const captcha = await inBrowser([A], { alpha: () => ({ status: 503, at: [[0, 'Please verify that you are human to continue']] }) });
  assert.deepEqual([captcha.results[A].code, captcha.seen.visits.length], ['bot_challenge', 1]);
});

test('an employer segment that shares the job\'s first number is not compared with the job', async () => {
  const { staysOnPosting } = await import('../browser-extract.mjs');
  const [owner, job, other] = ['10000-company-11111', '10000-engineer-22222', '10000-engineer-33333'];
  const at = (path) => `https://jobs.example/${path}`;
  for (const [from, to, stays] of [
    [`${owner}/jobs/${job}`, `${owner}/jobs/${job}?lang=en`, true], [`${owner}/jobs/${job}`, `en/${owner}/jobs/${job}`, true],
    [`${owner}/jobs/${job}`, `jobs/${job}`, true], [`jobs/${job}`, `${owner}/jobs/${job}`, true],
    [`${owner}/jobs/${job}`, `${owner}/jobs/10000-engineer`, true],
    [`${owner}/${job}`, `${owner}/${job}?lang=en`, true], [`${owner}/${job}`, `en/${job}`, true], [`${job}/jobs`, `${job}/jobs?lang=en`, true],
    [`jobs/${job}/apply`, `jobs/${job}`, true],
    [`${owner}/jobs/${job}`, `${owner}/jobs/${other}`, false], [`${owner}/${job}`, `${owner}/${other}`, false], [`${job}/jobs`, `${other}/jobs`, false],
    [`jobs/${job}`, `${job}/jobs/${other}`, false], [`jobs/${job}`, `jobs/${job}/similar/${other}`, false],
    [`jobs/${job}`, `jobs/${other}/company-10000`, false], [`jobs/${job}/company-10000`, `jobs/${other}/company-10000`, false],
    [`#/jobs/${job}`, `#/jobs/${other}`, false],
    // An employer labelled behind /jobs/ is not the job; what a label names alone may be.
    [`jobs/company/${owner}/${job}`, `company/${owner}/jobs/${job}`, true], [`company/${owner}/jobs/${job}`, `jobs/company/${owner}/${job}`, true],
    [`jobs/company/${owner}/${job}`, `jobs/${job}`, true], [`jobs/company/${owner}/${job}`, `company/${owner}/jobs/${other}`, false],
    [`jobs/company/${owner}/${job}`, `jobs/company/${owner}/${other}`, false], [`jobs/location/${job}`, `jobs/location/${other}`, false],
    // Another number beside it does not make it the employer's.
    [`jobs/location/${job}/20000`, `jobs/location/${other}/20000`, false], [`jobs/location/${job}/20000`, `jobs/${other}/20000`, false],
    [`jobs/${job}/20000`, `jobs/location/${other}/20000`, false], [`jobs/location/${job}/20000`, `jobs/location/${job}/20000?lang=en`, true],
    // A label may come twice: each segment is compared with its own counterpart.
    [`location/10000-region-11111/jobs/location/10000-city-44444/${job}`, `location/10000-region-11111/jobs/location/10000-city-44444/${job}?lang=en`, true],
    [`location/10000-region-11111/jobs/location/10000-city-44444/${job}`, `jobs/location/10000-city-44444/${job}`, true],
    [`location/10000-region-11111/jobs/location/${job}`, `location/10000-region-11111/jobs/location/${other}`, false],
    [`location/10000-region-11111/jobs/location/10000-city-44444/${job}`, `location/10000-region-11111/jobs/location/10000-city-44444/${other}`, false],
    [`jobs/location/${job}/10000-pune-44444`, `jobs/location/${other}/10000-pune-44444`, false],
    // A segment the landing adds behind the job does not hide that the job changed.
    ['jobs/10000-engineer-100003', 'jobs/10000-engineer-100004/company/20000-company-33333', false],
    ['jobs/10000-engineer-100003', 'jobs/10000-engineer-100003/company/20000-company-33333', true],
    ['10000-engineer-100003', '10000-engineer-100004/company/20000-company-33333', false],
    ['jobs/10000-engineer-100003/company/20000-company-33333', 'jobs/10000-engineer-100004', false],
    ['jobs/10000-engineer-100003/company/20000-company-33333', 'jobs/10000-engineer-100003', false], // drops an id it named
    [`jobs/${job}`, `jobs/${other}/similar/${job}`, false], [job, `jobs/${other}/similar/${job}`, false], [`jobs/${job}/similar/${other}`, `jobs/${other}`, false],
    [`${owner}/${job}`, owner, false], [`${owner}/${job}`, `${owner}/jobs/${job}`, true], [`${owner}/${job}`, `${owner}/jobs/${other}`, false],
    [`jobs/${job}`, `${owner}/${job}`, true], [`jobs/10000-pune-44444/${job}`, `jobs/10000-pune-44444/${job}?lang=en`, true], [`jobs/10000-pune-44444/${job}`, `jobs/10000-pune-44444/${other}`, false],
  ]) assert.equal(staysOnPosting(at(from), at(to)), stays, `${from} -> ${to}`);
  const url = at(`${owner}/jobs/${job}`);
  const landing = async (landsOn) => (await inBrowser([url], { 'jobs.example': () => ({ landsOn, at: [[0, JD]] }) })).results[url];
  assert.equal((await landing(`${url}?lang=en`)).ok, true);
  assert.equal((await landing(at(`${owner}/jobs/${other}`))).code, 'moved');
  assert.equal((await landing(at(`jobs/${other}/company/20000-company-33333`))).code, 'moved');
});

test('a 404 page is not tried again', async () => {
  const { results, seen } = await inBrowser([A], { alpha: () => ({ status: 404, at: [[0, 'Oops']] }) });
  assert.equal(results[A].code, 'http_error');
  assert.equal(seen.visits.length, 1);
});

test('a JD inside a Greenhouse iframe is read from Greenhouse', async () => {
  const calls = stubFetch({ 'boards-api.greenhouse.io/v1/boards/acme/jobs/123': () => new Response(JSON.stringify({ id: 123, title: 'Quant Engineer', content: `<p>${JD}</p>`, absolute_url: C, location: { name: 'New York' } }), { status: 200 }) });
  const { results } = await inBrowser([C], { gamma: () => ({ at: [[0, 'Apply below']], frames: ['about:blank', 'https://job-boards.greenhouse.io/embed/job_app?for=acme&token=123'] }) });
  assert.equal(results[C].ok, true, JSON.stringify(results[C]));
  assert.equal(results[C].title, 'Quant Engineer');
  assert.equal(calls.length, 1);
});

test('a framed Greenhouse JD keeps the header its reader wrote, for the word floor', async () => {
  const { readPostingPage } = await import('../browser-extract.mjs');
  stubFetch({ 'boards-api.greenhouse.io/v1/boards/acme/jobs/123': () => new Response(JSON.stringify({ id: 123, title: 'Quant Engineer', content: `<p>${JD}</p>`, absolute_url: C, location: { name: 'New York' } }), { status: 200 }) });
  const { session } = fakeBrowser({ gamma: () => ({ at: [[0, 'Apply below']], frames: ['https://job-boards.greenhouse.io/embed/job_app?for=acme&token=123'] }) });
  const { result } = await session.withPage(C, (page) => readPostingPage(page, C));
  assert.equal(result.header, 'Location: New York');
  assert.ok(result.text.startsWith(`${result.header}\n\n`));
});

test('a closed posting that frames another Greenhouse job is closed, not that job', async () => {
  const calls = stubFetch({ 'boards-api.greenhouse.io': () => new Response(JSON.stringify({ id: 123, title: 'Another job', content: `<p>${JD}</p>`, location: { name: 'New York' } }), { status: 200 }) });
  const { results } = await inBrowser([C], { gamma: () => ({ at: [[0, 'This job is no longer available']], frames: ['https://job-boards.greenhouse.io/embed/job_app?for=acme&token=123'] }) });
  assert.equal(results[C].code, 'closed', JSON.stringify(results[C]));
  assert.equal(calls.length, 0);
});

test('a framed Greenhouse job does not speak for an error page, and pageOnly does not ask for it', async () => {
  const calls = stubFetch({ 'boards-api.greenhouse.io': () => new Response(JSON.stringify({ id: 123, title: 'Framed', content: `<p>${JD}</p>`, location: { name: 'New York' } }), { status: 200 }) });
  const frames = ['https://job-boards.greenhouse.io/embed/job_app?for=acme&token=123'];
  const error = await inBrowser([C], { gamma: () => ({ status: 404, at: [[0, 'Oops']], frames }) });
  assert.equal(error.results[C].code, 'http_error');
  const page = await inBrowser([C], { gamma: () => ({ at: [[0, 'Apply below']], frames }) }, { retries: 0 }, { pageOnly: true });
  assert.equal(page.results[C].code, 'empty_text');
  assert.deepEqual(calls, []);
});

test('a Cloudflare challenge served with HTTP 200 is a challenge, not a JD', async () => {
  const { results, seen } = await inBrowser([A], { alpha: () => ({ title: 'Just a moment...', at: [[0, JD]] }) });
  assert.equal(results[A].code, 'bot_challenge');
  assert.equal(seen.visits.length, 1);
});

test('a page the site sent elsewhere is moved, whatever job it frames', async () => {
  const calls = stubFetch({ 'boards-api.greenhouse.io': () => new Response('{}', { status: 404 }) });
  const { results } = await inBrowser([C], { gamma: () => ({ landsOn: 'https://careers.gamma.example/jobs/999999', at: [[0, JD]], frames: ['https://job-boards.greenhouse.io/embed/job_app?for=acme&token=123'] }) });
  assert.equal(results[C].code, 'moved', JSON.stringify(results[C]));
  assert.deepEqual(calls, []);
});

test('the challenge header of a page is enough, and a plain 403 is still retried', async () => {
  const walled = await inBrowser([A], { alpha: () => ({ status: 403, title: 'Acme', headers: { 'cf-mitigated': 'challenge' }, at: [[0, 'Hold on']] }) });
  assert.equal(walled.results[A].code, 'bot_challenge');
  assert.equal(walled.seen.visits.length, 1);
  const plain = await inBrowser([A], { alpha: () => ({ status: 403, title: 'Acme', at: [[0, 'Hold on']] }) }, { retries: 1 });
  assert.equal(plain.results[A].code, 'http_error');
  assert.equal(plain.seen.visits.length, 2);
});

test('another posting under the same path is not saved, nor the job it frames', async () => {
  const calls = stubFetch({ 'boards-api.greenhouse.io': () => new Response('{}', { status: 404 }) });
  const url = 'https://careers.gamma.example/job?id=42&utm_source=x';
  const at = (landsOn, text) => inBrowser([url], { gamma: () => ({ landsOn, at: [[0, text]], frames: text === JD ? [] : ['https://job-boards.greenhouse.io/embed/job_app?for=acme&token=123'] }) }, { retries: 0 });
  const other = 'https://careers.gamma.example/job?id=43';
  assert.equal((await at(other, JD)).results[url].code, 'moved');
  assert.equal((await at(other, 'Apply below')).results[url].ok, false);
  assert.deepEqual(calls, [], 'the frame is not asked for');
  assert.equal((await at('https://careers.gamma.example/job?lang=en&id=42', JD)).results[url].ok, true, 'tracking and language may change');
});

test('a short API description gives way to a fuller page, and is kept when there is none', async () => {
  const url = 'https://job-boards.greenhouse.io/acme/jobs/1234567';
  const api = (content) => () => new Response(JSON.stringify({ id: 1234567, title: 'Engineer', content, location: { name: 'Pune' } }), { status: 200 });
  const stub = `<p>${'Build and run the billing platform with our team in Pune. '.repeat(5)}</p>`;
  stubFetch({ 'boards-api.greenhouse.io': api(stub), 'job-boards.greenhouse.io': () => html(posting(JD)) });
  assert.match((await readJdPlain(url)).method, /^page:/);
  for (const page of [() => html('', 500), () => html('<p>Menu</p>')]) {
    stubFetch({ 'boards-api.greenhouse.io': api(stub), 'job-boards.greenhouse.io': page });
    assert.equal((await readJdPlain(url)).method, 'api:greenhouse');
  }
  const calls = stubFetch({ 'boards-api.greenhouse.io': api(`<p>${JD}</p>`) });
  assert.equal((await readJdPlain(url, { textCap: 300 })).method, 'api:greenhouse');
  assert.equal(calls.length, 1, 'a text the cap cut short is no stub');

  const job = 'https://acme.wd5.myworkdayjobs.com/en-US/Jobs/job/Pune/Engineer_R-1';
  const info = { status: 200, ok: true, body: JSON.stringify({ jobPostingInfo: { title: 'Engineer', jobDescription: stub } }) };
  const fuller = await inBrowser([job], { acme: () => ({ api: info, at: [[0, JD]] }) });
  assert.equal(fuller.results[job].method, 'browser:page');
  const none = await inBrowser([job], { acme: () => ({ api: info, at: [[0, 'Menu']] }) });
  assert.equal(none.results[job].method, 'browser:workday');

  // The API was asked for this posting by its id, so records of other jobs on the page do not cast doubt on its text.
  const records = [1, 2].map((id) => ({ '@type': 'JobPosting', title: `Job ${id}`, description: `<p>${JD}</p>` }));
  stubFetch({ 'boards-api.greenhouse.io': api(stub), 'job-boards.greenhouse.io': () => html(`<script type="application/ld+json">${JSON.stringify(records)}</script>`) });
  assert.equal((await readJdPlain(url)).method, 'api:greenhouse');
  const several = await inBrowser([job], { acme: () => ({ api: info, jobPostings: records, at: [[0, JD]] }) }, { retries: 0 });
  assert.equal(several.results[job].method, 'browser:workday');
  assert.equal((await inBrowser([job], { acme: () => ({ jobPostings: records, at: [[0, JD]] }) }, { retries: 0 }, { pageOnly: true })).results[job].code, 'ambiguous', 'without the API text the page is ambiguous');
});

test('a response that arrives while the page is read does not speak for it', async () => {
  // Read again and again until it settles, as for a JD that is saved ...
  const { results } = await inBrowser([A], { alpha: () => ({ at: [[0, JD]], duringRead: { 'cf-mitigated': 'challenge' } }) }, { retries: 0 });
  assert.equal(results[A].ok, true, JSON.stringify(results[A]));
  // ... and read once.
  const { readPostingPage } = await import('../browser-extract.mjs');
  const { session } = fakeBrowser({ alpha: () => ({ at: [[0, JD]], duringRead: { 'cf-mitigated': 'challenge' } }) });
  const once = await session.withPage(A, (page) => readPostingPage(page, A));
  assert.equal(once.failure, undefined, JSON.stringify(once.failure));
});

test('posting identity: escapes, siblings and expired-page addresses', async () => {
  const { closesPosting, namesAnotherPosting } = await import('../browser-extract.mjs');
  const at = (rest) => `https://jobs.example/${rest}`;
  for (const [from, to, names, opens] of [
    ['careers?jobId=%31%32%33%34%35%36', 'careers?jobId=%31%32%33%34%35%36', false, false],
    ['careers?jobId=%31%32%33%34%35%36', 'careers?jobId=123456&utm_source=x', false, false],
    ['careers?jobId=%31%32%33%34%35%36', 'careers?jobId=%31%32%33%34%35%37', true, true],
    ['job/%31%32%33%34%35%36', 'en/job/123456', false, false],
    ['careers?pid=100001', 'careers?pid=999999', true, true],
    ['jobs/100001', 'jobs/999999', true, true],
    ['jobs/100001', 'jobs/1000010', true, true],
    ['jobs/100001', 'en/jobs/100001-platform-engineer', false, false],
    ['jobs/100001', 'closedjob', true, false],
    ['jobs/100001', 'closedjob?utm_id=7654321', true, false],
  ]) {
    assert.equal(namesAnotherPosting(at(from), at(to)), names, `${from} -> ${to}`);
    assert.equal(closesPosting(at(from), at(to)), !opens, `${from} -> ${to}`);
  }
});

test('text is kept only from a page shown to be this posting', async () => {
  const { closesPosting, staysOnPosting } = await import('../browser-extract.mjs');
  const slug = 'https://careers.gamma.example/jobs/quant-engineer';
  const uuid = '3f0c1d5e-1111-4222-8333-444444444444';
  for (const [from, to, stays] of [
    [slug, `${slug}/?utm_source=x`, true],
    [slug, slug.replace('careers.', 'www.careers.').replace('/jobs', '/en-US/jobs'), true],
    [slug, `${slug}?lang=en`, true],
    [slug, 'https://careers.gamma.example/jobs/quant-engineer-new-york', false],
    [slug, 'https://careers.gamma.example/jobs', false],
    [slug, 'https://jobs.delta.example/jobs/quant-engineer', false],
    [slug, 'https://jobs.delta.example/jobs/100009', false],
    ['https://boards.greenhouse.io/gamma/jobs/8411390', 'https://careers.gamma.example/open?gh_jid=8411390', true],
    [`https://jobs.gamma.example/${uuid}`, `https://jobs.gamma.example/role/${uuid.toUpperCase()}/quant`, true],
    [`${C}?ref=777777`, 'https://careers.gamma.example/en/jobs/100003/quant', true],
    ['https://jobs.example/company-12345/jobs/100001', 'https://jobs.example/company-12345/jobs/100002', false],
    ['https://jobs.example/company-12345/jobs?jobId=100001', 'https://jobs.example/company-12345/jobs', false],
    ['https://jobs.example/job?id=42', 'https://jobs.example/en/job?id=42', true],
    ['https://jobs.example/job?id=42', 'https://other.example/job?id=42', false],
    ['https://jobs.example/job?id=42', 'https://jobs.example/jobs/42', true],
    ['https://jobs.example/job?id=42', 'https://jobs.example/en/jobs/42-engineer', true],
    ['https://jobs.example/job?id=42', 'https://jobs.example/jobs/421', false],
    ['https://jobs.example/job?id=42', 'https://jobs.example/jobs?page=42', false],
    ['https://jobs.example/job?id=42', 'https://other.example/jobs/42', false],
    [C, 'https://careers.gamma.example/jobs/999999?ref=100003', false],
    [C, 'https://careers.gamma.example/login?next=/jobs/100003', false],
    [C, 'https://careers.gamma.example/open?gh_jid=100003', true],
    [C, 'https://careers.gamma.example/jobs/999999/100003', false],
    [C, 'https://careers.gamma.example/jobs/100003/similar/999999', false],
    ['https://careers.gamma.example/jobs?jobId=100003', 'https://careers.gamma.example/jobs/999999?jobId=100003', false],
    [C, 'https://careers.gamma.example/jobs/100003?gh_jid=8411390', true],
    // A number in the title.
    [C, 'https://careers.gamma.example/jobs/100003-iso-27001-auditor', true],
    ['https://careers.gamma.example/jobs/100003-iso-27001-auditor', 'https://careers.gamma.example/en/jobs/100003', true],
    ['https://careers.gamma.example/jobs/100003-iso-27001-auditor', 'https://careers.gamma.example/jobs/999999-iso-27001-auditor', false],
    [C, 'https://careers.gamma.example/jobs/r999999-engineer-100003', false],
    // A shared number in front, and another id behind it.
    ...[['10000-engineer-100003', '10000-engineer-100004', false], ['10000-engineer-r100003', '10000-engineer-r100004', false],
      ['10000-engineer-100003', '10000-engineer-100003', true], ['10000-engineer-100003', '10000-engineer-100003-remote', true],
      ['100001-iso-27001-auditor', '100001-iso-27001-consultant', true], ['100001-iso-27001-auditor', '100001-security-auditor', true],
      ['engineer-100003', '100003-iso-27001-auditor', true], [`${uuid}-10001`, `${uuid}-10002`, true],
    ].map(([asked, landed, stays]) => [`https://careers.gamma.example/jobs/${asked}`, `https://careers.gamma.example/en/jobs/${landed}`, stays]),
    // A number that is the site's own, not a job's.
    [C, 'https://careers.gamma.example/company-12345/jobs/100003', true],
    [C, 'https://careers.gamma.example/en/12345/jobs/100003-engineer', true],
    [C, 'https://careers.gamma.example/12345-gamma/job/pune/engineer_r-100003', true],
    [C, 'https://careers.gamma.example/company/12345/100003', true],
    [C, 'https://careers.gamma.example/jobs/company-12345/100003', true],
    ['https://careers.gamma.example/jobs?jobId=100003', 'https://careers.gamma.example/company-12345/jobs/100003', true],
    ['https://careers.gamma.example/job?id=42', 'https://careers.gamma.example/12345/jobs/42-engineer', true],
    [C, 'https://careers.gamma.example/company-12345/jobs/999999', false],
    [C, 'https://careers.gamma.example/company-12345/jobs/999999/100003', false],
    [C, 'https://careers.gamma.example/jobs/999999/jobs/100003', false],
    [C, 'https://careers.gamma.example/100003/999999/jobs', false],
    [C, 'https://careers.gamma.example/999999/100003', false],
    [C, 'https://careers.gamma.example/jobs/%39%39%39%39%39%39/100003', false],
    ['https://jobs.example/careers#/jobs/100001', 'https://jobs.example/careers#/jobs/999999', false],
    ['https://jobs.example/careers#/jobs/100001', 'https://jobs.example/en/careers#/jobs/999999', false],
    ['https://jobs.example/careers#/jobs/100001', 'https://jobs.example/en/careers#!/jobs/100001/engineer', true],
    ['https://jobs.example/careers#/jobs/engineer', 'https://jobs.example/careers#/en-US/jobs/engineer', true],
    ['https://jobs.example/careers#/jobs/london', 'https://jobs.example/careers#/jobs/paris', false],
    ['https://jobs.example/careers#/job?id=42', 'https://jobs.example/careers#/job?id=43', false],
    [C, 'https://careers.delta.example/jobs/100003', false],
    [C, 'https://jobs.gamma.example/en/jobs/100003', false],
    ['https://acme.board.example/jobs/100003', 'https://beta.board.example/jobs/100003', false],
    ['https://jobs.github.io/jobs/100003', 'https://careers.github.io/jobs/100003', false],
    [`https://jobs.gamma.example/${uuid}`, `https://jobs.delta.example/${uuid}`, false],
    ['https://boards.greenhouse.io/gamma/jobs/8411390', 'https://job-boards.greenhouse.io/gamma/jobs/8411390', true],
    ['https://boards.greenhouse.io/gamma/jobs/8411390', 'https://job-boards.greenhouse.io/delta/jobs/8411390', false],
    ['https://boards.greenhouse.io/gamma/jobs/8411390', 'https://careers.delta.example/jobs/8411390', false],
    ['https://jobs.example/careers?career_job_req_id=123456', 'https://jobs.example/en/position/123456', true],
    ['https://jobs.example/careers?career_job_req_id=123456', 'https://jobs.example/en/position/999999?next=123456', false],
    [slug, `${slug}#section-100009`, true],
    [C, `${C}#apply`, true],
  ]) assert.equal(staysOnPosting(from, to), stays, `${from} -> ${to}`);
  for (const [to, closes] of [
    ['https://careers.gamma.example/closedjob', true], ['https://careers.gamma.example/en/job-not-found.html', true],
    ['https://careers.gamma.example/jobs?error=true', true], [slug.replace('/jobs', '/en/jobs'), true],
    ['https://jobs.delta.example/jobs/100009', false], ['https://jobs.delta.example/jobs/analyst', false],
    ['https://careers.gamma.example/jobs/closed-loop-engineer', false], ['https://careers.gamma.example/closed/100009', false],
    ['https://careers.gamma.example/closed/jobs/analyst', false], ['https://careers.gamma.example/closed/jobs/qa', false], ['https://careers.gamma.example/jobs/analyst/closed', false],
    ['https://careers.gamma.example/jobs/analyst?error=true', false], [`${slug}/closed`, true],
    ['https://careers.gamma.example/en/careers/jobs/closed', true], ['https://careers.gamma.example/404', true],
  ]) assert.equal(closesPosting(slug, to), closes, to);
  const go = async (landsOn, text) => (await inBrowser([slug], { gamma: () => ({ landsOn, at: [[0, text]] }) }, { retries: 0 })).results[slug];
  const other = 'https://jobs.delta.example/jobs/100009';
  assert.equal((await go(other, JD)).code, 'moved');
  assert.equal((await go(other, 'This job is no longer available')).code, 'moved', 'nor does it close this one');
  assert.equal((await go('https://jobs.delta.example/jobs/analyst', 'This job is no longer available')).code, 'moved', 'also when only its slug names it');
  assert.equal((await go(slug.replace('/jobs', '/en/jobs'), JD)).ok, true);
});

test('the text is judged by the address it was read at, not the one asked for before', async () => {
  const app = 'https://careers.gamma.example/#/jobs/100003';
  const at = async (shownAt) => (await inBrowser([app], { gamma: () => ({ shownAt, at: [[0, JD]] }) }, { retries: 0 })).results[app];
  assert.equal((await at(app)).ok, true);
  assert.equal((await at('https://careers.gamma.example/#/jobs/999999')).code, 'moved');
});

test('a page that routes itself to another id has moved; one that tidies its address has not', async () => {
  const app = 'https://careers.gamma.example/jobs?jobId=100003';
  const at = async (shownAt, text = JD) => (await inBrowser([app], { gamma: () => ({ shownAt, at: [[0, text]] }) }, { retries: 0 })).results[app];
  for (const to of ['https://careers.gamma.example/jobs?jobId=999999', 'https://careers.gamma.example/jobs/999999', 'https://careers.gamma.example/jobs/999999?jobId=100003']) {
    assert.equal((await at(to)).code, 'moved', to);
    assert.equal((await at(to, 'This job is no longer available')).code, 'moved', to);
  }
  for (const to of ['https://careers.gamma.example/jobs/quant-engineer', 'https://careers.gamma.example/jobs/100003', 'https://careers.gamma.example/company-12345/jobs/100003', `${app}&tab=about`]) assert.equal((await at(to)).ok, true, to);
});

test('a rendered page whose JobPosting records name several jobs, or another one, is ambiguous', async () => {
  const record = (id, description = JD) => ({ title: 'Engineer', description, url: `https://careers.gamma.example/jobs/${id}` });
  const read = async (jobPostings, text = JD) => (await inBrowser([C], { gamma: () => ({ jobPostings, at: [[0, text]] }) }, { retries: 0 })).results[C];
  assert.equal((await read([record(100003), record(999999, `${JD} more`)])).code, 'ambiguous');
  assert.equal((await read([record(999999)])).code, 'ambiguous');
  assert.equal((await read([record(999999)], 'This job is no longer available')).code, 'ambiguous');
  assert.equal((await read([record(100003), record(100003)])).ok, true, 'one job, given twice');
  // On a server's error page neither the closure text nor the records are final.
  const outage = { status: 503, jobPostings: [record(100003), record(999999)], at: [[0, 'This job is no longer available']] };
  const down = (await inBrowser([C], { gamma: () => outage }, { retries: 0 })).results[C];
  assert.deepEqual([down.code, down.status], ['http_error', 503]);
  const back = (await inBrowser([C], { gamma: (n) => (n === 1 ? outage : readable()) }, { retries: 1 })).results[C];
  assert.equal(back.ok, true, 'read on the next try');
  const { postingsAreAmbiguous } = await import('../lib/jd-page-fetch.mjs');
  const short = 'https://careers.gamma.example/jobs?id=42';
  for (const [url, id, ambiguous] of [[C, '100003-engineer', false], [C, 'engineer-100003', false], [C, '1000031-engineer', true], [C, '999999-engineer-100003', true], [C, 'r999999-engineer-100003', true], [C, '100003-iso-27001-auditor', false], [C, 'iso-27001-auditor-100003', true],
    ...[['engineer-100003', '100003-engineer', false], ['100003-engineer', 'engineer-100003', false], ['engineer-100003', '100003-iso-27001-auditor', false],
      ['engineer-100003', 'r999999-engineer-100003', true], ['engineer-100003', '999999-engineer-100003', true], ['engineer-100003', 'engineer-999999', true],
      ['iso-27001-auditor', '100003-iso-27001-auditor', true], ['iso-27001-auditor', 'iso-27001-consultant', true], ['engineer-42', '42-engineer', true],
      // A shared number in front, and another id behind it; a number in one title only is no other id.
      ['10000-engineer-100003', '10000-engineer-100004', true], ['10000-engineer-r100003', '10000-engineer-r100004', true], ['10000-engineer-100003', '10000-engineer-100003-remote', false],
      ['100001-iso-27001-auditor', '100001-iso-27001-consultant', false], ['100001-iso-27001-auditor', '100001-security-auditor', false], ['100001-iso-27001-auditor', '100002-iso-27001-auditor', true],
      ['10000', '10000-engineer-100004', false], ['10000', '100004-engineer-10000', true],
      ['00000000-1111-4222-8333-444444444444', '00000000-1111-4222-8333-555555555555', true]].map(([asked, named, ambiguous]) => [`https://careers.gamma.example/jobs/${asked}`, named, ambiguous]),
    [C, '24-7-support-100003', false], [short, '42-engineer', false], [short, '421-engineer', true], [short, 'level-42', true], ['https://careers.gamma.example/jobs/42', '42-engineering/jobs/43', true],
    [short, '42-engineer#jobposting-1', false], [short, '43-engineer#jobposting-42', true], ['https://careers.gamma.example/#/jobs/42', '#/jobs/42-engineer', false], ['https://careers.gamma.example/#/jobs/42', '#/jobs/43-engineer', true],
    ['https://careers.gamma.example/jobs#?jobId=42', '42-engineer', false], ['https://careers.gamma.example/jobs/2024', '/2024-engineering/jobs/2044', true]]) {
    assert.equal(postingsAreAmbiguous([record(id)], url), ambiguous, `${id} for ${url}`);
  }
});

test("a rendered 429's Retry-After sets the wait on a host without a pacer", async () => {
  const { slept } = await inBrowser([A], { alpha: (visit) => (visit === 1 ? { ...refusedPage(), headers: { 'retry-after': '240' } } : readable()) });
  assert.deepEqual(slept, [240_000]);
});

test('a page that answers 429 or a challenge holds its paced host family', async () => {
  const { readPostingPage } = await import('../browser-extract.mjs');
  const { configureHostPacing, hostPacingStats, resetHostPacing } = await import('../providers/_host-pacing.mjs');
  const job = 'https://acme.wd5.myworkdayjobs.com/en-US/Jobs/job/Pune/Engineer_R-100001';
  const other = 'https://careers.gamma.example/x';
  try {
    for (const [page, signals] of [[refusedPage(), 1], [{ status: 403, headers: { 'cf-mitigated': 'challenge' }, at: [[0, 'Hold on']] }, 1], [{ at: [[0, 'Press & hold to confirm you are a human (and not a bot).']] }, 1], [{ ...refusedPage(), landsOn: other }, 0], [readable(), 0]]) {
      let clock = 0;
      configureHostPacing({ workday: { requests_per_minute: 60 } }, { now: () => clock, sleep: async (ms) => { clock += ms; } });
      const { session } = fakeBrowser({ acme: () => page });
      await session.withPage(job, (tab, report) => readPostingPage(tab, job, { onAnswer: report }));
      assert.equal(hostPacingStats().workday.rateLimited, signals, JSON.stringify(page).slice(0, 80));
    }
  } finally {
    resetHostPacing();
  }
});

test('a closed sibling does not close this posting; an expired-page address does', async () => {
  const go = async (landsOn) => (await inBrowser([A], { alpha: () => ({ landsOn, at: [[0, 'This job is no longer available']] }) }, { retries: 0 })).results[A].code;
  assert.equal(await go('https://careers.alpha.example/jobs/999999'), 'moved');
  assert.equal(await go('https://careers.alpha.example/closedjob'), 'closed');
});

test('a blocked page is reported instead of saving the short API description', async () => {
  const job = 'https://acme.wd5.myworkdayjobs.com/en-US/Jobs/job/Pune/Engineer_R-100001';
  const text = `<p>${'Build and run the billing platform with our team in Pune. '.repeat(5)}</p>`;
  const info = { status: 200, ok: true, body: JSON.stringify({ jobPostingInfo: { title: 'Engineer', jobDescription: text } }) };
  const read = async (page) => (await inBrowser([job], { acme: (visit) => ({ api: info, ...(visit > 1 ? page : {}) }) }, { retries: 0 })).results[job];
  assert.equal((await read({ status: 403, headers: { 'cf-mitigated': 'challenge' }, at: [[0, 'Hold on']] })).code, 'bot_challenge');
  assert.equal((await read({ landsOn: 'https://acme.wd5.myworkdayjobs.com/en-US/Jobs/job/Pune/Other_R-999999', at: [[0, JD]] })).code, 'moved');
  assert.equal((await read({ landsOn: 'https://acme.wd5.myworkdayjobs.com/en-US/Jobs/job/Pune/Other_R-999999', at: [[0, 'Menu']] })).code, 'moved', 'also without a JD on it');
  assert.equal((await read({ status: 500, at: [[0, 'Oops']] })).ok, true, 'another failure keeps it');
  const url = 'https://job-boards.greenhouse.io/acme/jobs/1234567';
  for (const status of [403, 200]) {
    stubFetch({ 'boards-api.greenhouse.io': () => new Response(JSON.stringify({ id: 1234567, title: 'Engineer', content: text, location: { name: 'Pune' } }), { status: 200 }), 'job-boards.greenhouse.io': () => html(posting(JD), status, { 'cf-mitigated': 'challenge' }) });
    const plain = await readJdPlain(url);
    assert.equal(plain.code, 'bot_challenge', `HTTP ${status}`);
    assert.equal(worthBrowser(plain), true);
  }
});

test('pass 1: a denial page served as HTTP 200 is a challenge, not a JD', async () => {
  const denial = `<h2>What you can do</h2><p>${'Contact support with the reference number shown below. '.repeat(20)}</p>`;
  const url = 'https://careers.alpha.example/job';
  stubFetch({ '/job': () => html(`<title>Access to this page has been denied</title><main>${denial}</main>`) });
  const captcha = await readJdPlain(url);
  assert.equal(captcha.code, 'bot_challenge');
  assert.equal(worthBrowser(captcha), false, 'only a person can pass it');
  stubFetch({ '/job': () => html(`<title>Just a moment...</title><main>${denial}</main>`) });
  const cloudflare = await readJdPlain(url);
  assert.equal(cloudflare.code, 'bot_challenge');
  assert.equal(worthBrowser(cloudflare), true, 'a browser may simply open it');
  stubFetch({ '/job': () => html(posting(JD, '<form>Please verify that you are human before you apply</form>')) });
  assert.equal((await readJdPlain(url)).ok, true, 'a posting whose form has such a check');
});

test('markup: a CAPTCHA outranks the Cloudflare title, and a heading is found beside other blocks', async () => {
  const { htmlChallenge } = await import('../lib/challenge-page.mjs');
  const check = 'Please verify that you are human to continue';
  assert.equal(htmlChallenge(`<title>Just a moment...</title><main>${check}</main>`), 'captcha');
  assert.equal(htmlChallenge('<title>Just a moment...</title><main>Checking</main>'), 'cloudflare');
  for (const page of [
    `<title>Engineer</title><main><h1>Responsibilities</h1><p>Build it.</p><form>${check}</form></main>`,
    `<head><title>Engineer</title></head><body><nav>Home</nav><h2 class="x">Responsibilities</h2><form>${check}</form></body>`,
    `<title>Engineer</title><span>Apply</span><div>Requirements</div><form>${check}</form>`,
  ]) assert.equal(htmlChallenge(page), null, page);
  assert.equal(htmlChallenge('<main>Please verify<div>that you are human to continue</div></main>'), 'captcha', 'a phrase split over two blocks');
  assert.equal(htmlChallenge(`<title>Requirements</title><main>${check}</main>`), 'captcha', 'the title is not a section');
  const body = `<main><h1>Responsibilities</h1><p>${'You will build and run payment services. '.repeat(20)}</p><form>${check}</form></main>`;
  stubFetch({ '/job': () => html(`<title>Engineer</title>${body}`) });
  assert.equal((await readJdPlain('https://careers.alpha.example/job')).ok, true);
});

test('prefetch: a read that would not count as a JD is a recorded miss, not a saved file', async () => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'prefetch-jds-bullets-'));
  try {
    mkdirSync(join(dataRoot, 'data'));
    const jds = join(dataRoot, 'jds');
    const pipelinePath = join(dataRoot, 'data', 'pipeline.md');
    const url = 'https://job-boards.greenhouse.io/acme/jobs/1234567';
    writeFileSync(pipelinePath, `# Pipeline\n\n## Pending\n\n- [ ] ${url} | Acme | Engineer\n`);
    const content = `<ul>${'<li>Go and Kubernetes and Postgres</li>'.repeat(30)}</ul>`;
    stubFetch({ 'boards-api.greenhouse.io': () => new Response(JSON.stringify({ id: 1234567, title: 'Engineer', content, location: { name: 'Pune' } }), { status: 200 }) });
    const options = { dataRoot, pipelinePath, portalsPath: join(dataRoot, 'portals.yml') };
    for (let run = 0; run < 2; run++) {
      const r = await prefetch({ ...options, browser: false });
      assert.deepEqual([r.saved.length, r.already, r.failed.map((f) => f.code)], [0, 0, ['empty_text']], `run ${run}`);
    }
    assert.equal(findCaptureForUrl(jds, url), null);
    assert.equal(Object.keys(JSON.parse(readFileSync(join(dataRoot, 'data', 'cache', 'prefetch-jds.json'), 'utf-8'))).length, 1, 'the try is recorded');
    const { session, seen } = fakeBrowser({ greenhouse: () => ({ at: [[0, JD]] }) });
    const r = await prefetch({ ...options, browserOptions: { session } });
    assert.equal(seen.visits.length, 1, JSON.stringify(r));
    assert.equal(r.saved.length, 1, 'the page showed the whole posting');
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
  }
});

test('prefetch: a posting Cloudflare challenged on plain HTTP gets one browser try, whatever that try meets', async () => {
  const rows = [`- [ ] ${A} | Alpha | Engineer`, `- [ ] ${C} | Gamma | Engineer`, `- [ ] ${site(1)} | Company 1 | Engineer`];
  const challenges = [
    () => html('Hold on', 429, { 'cf-mitigated': 'challenge' }),
    () => html('<title>Just a moment...</title><main>Checking</main>', 403),
    () => html('<title>Just a moment...</title><main>Checking</main>'),
  ];
  for (const [i, alpha] of challenges.entries()) {
    const r = await runPrefetch(rows, { routes: { alpha, gamma: () => html('', 429), site1: () => html(posting(JD)) }, sites: { alpha: refusedPage, gamma: refusedPage } });
    const visits = (url) => r.seen.visits.filter((v) => v === url).length;
    assert.deepEqual([visits(A), visits(C)], [1, 4], `challenge ${i}: a plain 429 keeps its tries`);
    assert.deepEqual(r.first.failed.map((f) => [f.url, f.code]).sort(), [[A, 'rate_limited'], [C, 'rate_limited']]);
  }
  const read = await runPrefetch(rows.slice(0, 1), { routes: { alpha: challenges[0] }, sites: { alpha: readable } });
  assert.deepEqual(read.first.saved.map((s) => s.url), [A]);
});

test('pass 1: a CAPTCHA in an error page or an API answer is not sent to the browser', async () => {
  const check = '<title>Acme</title><main>Please verify that you are human to continue</main>';
  const page = 'https://careers.alpha.example/job';
  for (const status of [403, 429, 503]) {
    stubFetch({ '/job': () => html(check, status) });
    const read = await readJdPlain(page);
    assert.deepEqual([read.code, read.status, worthBrowser(read)], ['bot_challenge', status, false]);
  }
  stubFetch({ '/job': () => html('Too many requests', 429) });
  const refused = await readJdPlain(page);
  assert.deepEqual([refused.code, worthBrowser(refused)], ['rate_limited', true]);
  stubFetch({ '/job': () => html('<title>Just a moment...</title><main>Checking</main>', 403, { 'cf-mitigated': 'challenge' }) });
  const cloudflare = await readJdPlain(page);
  assert.deepEqual([cloudflare.code, worthBrowser(cloudflare)], ['bot_challenge', true]);
  // Longer than what is read of an error page, and never ending.
  stubFetch({ '/job': () => html(new ReadableStream({ pull(c) { c.enqueue(new TextEncoder().encode(`${check}${' '.repeat(100_000)}`)); } }), 403) });
  assert.equal(worthBrowser(await readJdPlain(page)), false);
  const url = 'https://acme.wd5.myworkdayjobs.com/en-US/Jobs/job/Pune/Engineer_R-1';
  for (const status of [403, 200]) {
    stubFetch({ '/wday/cxs/': () => html(check, status), myworkdayjobs: () => html('<title>Just a moment...</title><main>Checking</main>') });
    const read = await readJdPlain(url);
    assert.deepEqual([read.code, worthBrowser(read)], ['bot_challenge', false], `API HTTP ${status}, then a Cloudflare page`);
  }
});

test('a framed Greenhouse job counts only when it is this posting', async () => {
  const { framedJobIsPosting } = await import('../browser-extract.mjs');
  const is = (postingUrl, job) => framedJobIsPosting({ postingUrl, id: '8411390', job: { title: 'Quant Engineer', ...job } });
  const pretty = 'https://careers.gamma.example/jobs/quant-engineer';
  assert.equal(is('https://careers.gamma.example/job/?gh_jid=8411390', {}), true);
  assert.equal(is('https://careers.gamma.example/job/?gh_jid=84113901', {}), false, 'whole ids');
  for (const url of ['https://careers.gamma.example/jobs/quant?ref=8411390', 'https://careers.gamma.example/8411390/jobs/other', 'https://jobs.lever.co/gamma/3f0c1d5e-0000-4000-8000-000000000000?gh_jid=8411390']) {
    assert.equal(is(url, {}), false, `the number is there for another reason: ${url}`);
  }
  assert.equal(is(pretty, { absolute_url: `${pretty}/?utm_source=x` }), true);
  assert.equal(is(`${pretty}?utm_campaign=y#apply`, { absolute_url: pretty.replace('careers.', 'www.careers.') }), true);
  for (const absolute_url of [undefined, '', `${pretty}-new-york`, 'https://careers.gamma.example/jobs/100009', 'https://job-boards.greenhouse.io/gamma/jobs/8411390']) {
    assert.equal(is(pretty, { absolute_url }), false, `published at ${absolute_url}`);
  }
  const route = (n) => `https://careers.gamma.example/careers#/jobs/${n}`;
  assert.deepEqual([is(route(1), { absolute_url: route(1) }), is(route(1), { absolute_url: route(2) })], [true, false], 'a single-page route');
  // Another job in the frame neither lends its text nor closes this posting.
  const frames = ['https://job-boards.greenhouse.io/embed/job_app?for=acme&token=123'];
  for (const content of [`<p>${JD}</p>`, '<p>This role is closed. We are no longer accepting applications.</p>']) {
    stubFetch({ 'boards-api.greenhouse.io': () => new Response(JSON.stringify({ id: 123, title: 'Open application', content, location: { name: 'New York' } }), { status: 200 }) });
    const { results } = await inBrowser([C], { gamma: () => ({ title: 'Quant Engineer', at: [[0, 'Apply below']], frames }) }, { retries: 0 });
    assert.equal(results[C].code, 'empty_text', JSON.stringify(results[C]));
    const own = await inBrowser([C], { gamma: () => ({ title: 'Quant Engineer', at: [[0, JD]], frames }) }, { retries: 0 });
    assert.equal(own.results[C].ok, true);
    assert.notEqual(own.results[C].title, 'Open application');
  }
  // Nor does one under the same title: a sibling's page, or Greenhouse's own.
  const london = 'https://careers.gamma.example/jobs/quant-engineer-london';
  for (const absolute_url of ['https://careers.gamma.example/jobs/quant-engineer-new-york', 'https://job-boards.greenhouse.io/acme/jobs/123']) {
    for (const content of [`<p>${JD}</p>`, '<p>This role is closed. We are no longer accepting applications.</p>']) {
      const calls = stubFetch({ 'boards-api.greenhouse.io': () => new Response(JSON.stringify({ id: 123, title: 'Quant Engineer', content, absolute_url, location: { name: 'New York' } }), { status: 200 }) });
      const { results } = await inBrowser([london], { gamma: () => ({ title: 'Quant Engineer', at: [[0, 'Apply below']], frames }) }, { retries: 0 });
      assert.equal(results[london].code, 'empty_text', `${absolute_url}: ${JSON.stringify(results[london])}`);
      assert.equal(calls.length, 1);
    }
  }
});

test('a 429 page whose body is a CAPTCHA is not retried', async () => {
  const { results, seen } = await inBrowser([A], { alpha: () => ({ status: 429, title: 'Acme careers', at: [[0, 'Please verify that you are human to continue']] }) });
  assert.equal(results[A].code, 'bot_challenge');
  assert.equal(seen.visits.length, 1);
});

test('a Greenhouse iframe with almost no text is not a JD', async () => {
  stubFetch({ 'boards-api.greenhouse.io/v1/boards/acme/jobs/123': () => new Response(JSON.stringify({ id: 123, title: 'Engineer', content: '<p>Build it.</p>', absolute_url: C, location: { name: 'New York' } }), { status: 200 }) });
  const { readPostingPage } = await import('../browser-extract.mjs');
  const { session } = fakeBrowser({ gamma: () => ({ at: [[0, 'Apply below']], frames: ['https://job-boards.greenhouse.io/embed/job_app?for=acme&token=123'] }) });
  const read = await session.withPage(C, (page) => readPostingPage(page, C));
  assert.equal(read.failure?.code, 'empty_text', JSON.stringify(read));
});

test('a refused Workday posting is read from its API inside the browser', async () => {
  const url = 'https://acme.wd5.myworkdayjobs.com/en-US/Jobs/job/Pune/Engineer_R-1';
  const { results, seen } = await inBrowser([url], { myworkdayjobs: () => ({ api: { status: 200, ok: true, body: JSON.stringify({ jobPostingInfo: { title: 'Engineer', jobDescription: `<p>${JD}</p>`, canApply: true } }) } }) });
  assert.equal(results[url].method, 'browser:workday');
  assert.equal(seen.requests[0].redirect, 'error', 'a redirect could answer for another posting');
  assert.deepEqual(seen.visits, [url]);
});

test('LinkedIn and private addresses never open the browser', async () => {
  const linkedin = 'https://www.linkedin.com/jobs/view/1';
  const { results, seen } = await inBrowser([linkedin, 'http://127.0.0.1/x'], {});
  assert.equal(results[linkedin].code, 'linkedin');
  assert.equal(results['http://127.0.0.1/x'].ok, false);
  assert.equal(seen.launches, 0);
});

test('a site that does not allow automated access is never asked, by HTTP or in the browser', async () => {
  const sites = ['https://www.finn.no/job/ad/100001', 'https://www.elempleo.com/co/ofertas-trabajo/x-100001', 'https://candidate.webcruiter.com/nb-no/cv/advert/100001'];
  const calls = stubFetch({ 'careers.alpha.example': () => new Response(null, { status: 302, headers: { location: sites[0] } }) });
  const { results, seen } = await inBrowser(sites, {});
  for (const url of sites) {
    const plain = await readJdPlain(url);
    assert.equal(plain.code, 'automation_refused');
    assert.match(plain.reason, /does not allow automated access: paste the JD/);
    assert.equal(worthBrowser(plain), false);
    assert.equal(results[url].code, 'automation_refused');
  }
  assert.equal(seen.launches, 0);
  assert.deepEqual(calls, []);
  const sent = await readJdPlain(A);
  assert.equal(sent.code, 'automation_refused', 'also behind a redirect');
  assert.equal(worthBrowser(sent), false);
  assert.equal(calls.length, 1, 'the redirect is not followed');
  // Nor through the ATS API, which an Eightfold-shaped path would reach on any host.
  const { fetchJdViaKnownApi } = await import('../browser-extract.mjs');
  const failures = [];
  assert.equal(await fetchJdViaKnownApi('https://www.finn.no/careers?pid=100001', undefined, undefined, { onFailure: (err) => failures.push(err.code) }), null);
  assert.deepEqual([failures, calls.length], [['automation_refused'], 1]);
});

test('a page that leads to a site without automated access outweighs an API error and a short API text', async () => {
  const url = 'https://job-boards.greenhouse.io/acme/jobs/1234567';
  const away = () => new Response(null, { status: 302, headers: { location: 'https://www.finn.no/job/ad/100001' } });
  const stub = () => new Response(JSON.stringify({ id: 1234567, title: 'Engineer', content: `<p>${'Build and run the billing platform with our team in Pune. '.repeat(5)}</p>`, location: { name: 'Pune' } }), { status: 200 });
  stubFetch({ 'boards-api.greenhouse.io': stub, 'job-boards.greenhouse.io': away });
  assert.equal((await readJdPlain(url)).code, 'automation_refused');
  const job = 'https://acme.wd5.myworkdayjobs.com/en-US/Jobs/job/Pune/Engineer_R-1';
  for (const [api, code] of [[() => html('', 429), 'automation_refused'], [() => html('Hold on', 429, { 'cf-mitigated': 'challenge' }), 'automation_refused'], [() => html('<main>Please verify that you are human to continue</main>', 403), 'bot_challenge']]) {
    stubFetch({ '/wday/cxs/': api, myworkdayjobs: away });
    const read = await readJdPlain(job);
    assert.deepEqual([read.code, worthBrowser(read)], [code, false]);
  }
});

test('Chromium that does not start is one setup problem: every posting says so, without waits', async () => {
  const results = [];
  const slept = [];
  let launches = 0;
  await readJdsInBrowser([{ url: A }, { url: C }], {
    session: createBrowserSession({ paceMs: 0, loadChromium: async () => { launches++; throw new Error('Executable does not exist'); } }),
    sleep: async (ms) => { slept.push(ms); }, now: () => 0,
    onResult: (_job, read) => { results.push(read.code); },
  });
  assert.deepEqual(results, ['no_browser', 'no_browser']);
  assert.equal(launches, 1);
  assert.deepEqual(slept.filter(Boolean), []);
});

// ── prefetch-jds.mjs ────────────────────────────────────────────────────────

async function runPrefetch(rows, { routes, sites = {}, ...options }) {
  const dataRoot = mkdtempSync(join(tmpdir(), 'prefetch-jds-'));
  try {
    mkdirSync(join(dataRoot, 'data'));
    const pipelinePath = join(dataRoot, 'data', 'pipeline.md');
    const text = `# Pipeline\n\n## Pending\n\n${rows.join('\n')}\n\n## Processed\n`;
    writeFileSync(pipelinePath, text);
    stubFetch(routes);
    const { session, seen } = fakeBrowser(sites);
    const args = { dataRoot, pipelinePath, portalsPath: join(dataRoot, 'portals.yml'), browserOptions: { session, now: () => 0, sleep: async () => {} }, ...options };
    const first = await prefetch(args);
    const second = await prefetch({ ...args, browser: false });
    assert.equal(readFileSync(pipelinePath, 'utf-8'), text, 'the pipeline is never changed');
    const files = readdirSync(join(dataRoot, 'jds'), { withFileTypes: true }).map((f) => f.name);
    const found = (url) => findCaptureForUrl(join(dataRoot, 'jds'), url);
    const body = (url) => readFileSync(found(url).path, 'utf-8');
    return { first, second, files, seen, bodyOf: Object.fromEntries(first.saved.map((s) => [s.url, body(s.url)])) };
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
  }
}

const site = (n) => `https://careers.site${n}.example/jobs/20000${n}`;

test('prefetch: the browser starts once, after every plain read, and opens only what failed', async () => {
  const rows = [1, 2, 3, 4, 5].map((n) => `- [ ] ${site(n)} | Company ${n} | Engineer ${n} | Pune`);
  const r = await runPrefetch([...rows, rows[0], '- [x] https://careers.done.example/jobs/9 | Done | Done'], {
    routes: { site2: () => html(SHELL), site4: () => html('', 429), site: () => html(posting(JD)) },
    sites: { site2: readable, site4: () => ({ status: 503, at: [[0, 'busy']] }) },
  });
  assert.equal(r.seen.launches, 1);
  assert.deepEqual([...new Set(r.seen.visits)], [site(2), site(4)]);
  assert.deepEqual(r.first.saved.map((s) => [s.url, s.pass]), [[site(1), 1], [site(3), 1], [site(5), 1], [site(2), 2]]);
  assert.deepEqual(r.first.failed.map((f) => [f.url, f.code]), [[site(4), 'http_error']]);
  assert.equal(r.files.length, 4, 'one file per posting');
  assert.match(r.bodyOf[site(1)], /- \*\*URL:\*\* https:\/\/careers\.site1\.example[\s\S]*Untrusted external content[\s\S]*payments platform/);
  assert.equal(r.second.already, 4, 'a saved JD is not read again');
});

test('prefetch: no browser when everything was read, with --no-browser, and past the limit', async () => {
  const rows = [1, 2, 3].map((n) => `- [ ] ${site(n)} | Company ${n} | Engineer`);
  const all = await runPrefetch(rows, { routes: { site: () => html(posting(JD)) } });
  assert.equal(all.seen.launches, 0);
  assert.equal(all.first.saved.length, 3);
  const plain = await runPrefetch(rows, { routes: { site1: () => html(posting(JD)), site: () => html(SHELL) }, browser: false });
  assert.equal(plain.seen.launches, 0);
  assert.deepEqual(plain.first.failed.map((f) => f.code), ['unreadable', 'unreadable']);
  const limited = await runPrefetch(rows, { routes: { site: () => html(posting(JD)) }, limit: 2 });
  assert.equal(limited.first.saved.length, 2);
  assert.equal(limited.first.left, 1);
});

test('prefetch: postings that keep failing do not hold up the ones behind them', async () => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'prefetch-jds-order-'));
  try {
    mkdirSync(join(dataRoot, 'data'));
    const pipelinePath = join(dataRoot, 'data', 'pipeline.md');
    writeFileSync(pipelinePath, `# Pipeline\n\n## Pending\n\n${[1, 2, 3, 4].map((n) => `- [ ] ${site(n)} | Company ${n} | Engineer`).join('\n')}\n`);
    stubFetch({ site4: () => html(posting(JD)), site: () => html(SHELL) });
    const run = async (at) => {
      const r = await prefetch({ dataRoot, pipelinePath, portalsPath: join(dataRoot, 'portals.yml'), browser: false, limit: 2, clock: () => at });
      return [...r.saved, ...r.failed].map((f) => f.url).sort();
    };
    assert.deepEqual(await run(1), [site(1), site(2)]);
    assert.deepEqual(await run(2), [site(3), site(4)]);
    assert.deepEqual(await run(3), [site(1), site(2)], 'the failed ones come round again, oldest first');
    assert.doesNotMatch(readFileSync(join(dataRoot, 'data', 'cache', 'prefetch-jds.json'), 'utf-8'), /example/);
    writeFileSync(join(dataRoot, 'data', 'cache', 'prefetch-jds.json'), 'broken');
    assert.deepEqual(await run(4), [site(1), site(2)]);
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
  }
});

test('prefetch: a JD that cannot be written is reported, and the others are still saved', async () => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'prefetch-jds-write-'));
  try {
    mkdirSync(join(dataRoot, 'data'));
    const pipelinePath = join(dataRoot, 'data', 'pipeline.md');
    writeFileSync(pipelinePath, `# Pipeline\n\n## Pending\n\n${[1, 2].map((n) => `- [ ] ${site(n)} | Company ${n} | Engineer`).join('\n')}\n`);
    // A folder where the first posting's file goes makes that one write fail.
    const { captureName, today } = await import('../capture-jd.mjs');
    mkdirSync(join(dataRoot, 'jds', captureName({ company: 'Company 1', role: 'Engineer', url: site(1), date: today() })), { recursive: true });
    stubFetch({ site: () => html(posting(JD)) });
    const r = await prefetch({ dataRoot, pipelinePath, portalsPath: join(dataRoot, 'portals.yml'), browser: false });
    assert.deepEqual(r.failed.map((f) => [f.url, f.code]), [[site(1), 'save_failed']]);
    assert.deepEqual(r.saved.map((f) => f.url), [site(2)]);
    assert.ok(existsSync(join(dataRoot, 'jds', r.saved[0].file)));
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
  }
});

test('prefetch: a copy saved meanwhile is kept, and a URL the lookup refuses is reported', async () => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'prefetch-jds-race-'));
  try {
    mkdirSync(join(dataRoot, 'data'));
    const pipelinePath = join(dataRoot, 'data', 'pipeline.md');
    const odd = 'https://careers.odd.example/jobs/100%zz';
    writeFileSync(pipelinePath, `# Pipeline\n\n## Pending\n\n- [ ] ${site(1)} | Company 1 | Engineer\n- [ ] ${odd} | Odd | Engineer\n`);
    const { saveJd } = await import('../prefetch-jds.mjs');
    const jds = join(dataRoot, 'jds');
    const calls = stubFetch({ site: async () => { await saveJd(jds, { url: site(1), company: 'Other label', role: 'Engineer' }, { text: 'The first copy.' }); return html(posting(JD)); } });
    const r = await prefetch({ dataRoot, pipelinePath, portalsPath: join(dataRoot, 'portals.yml'), browser: false });
    assert.equal(r.already, 1);
    assert.deepEqual(r.saved, []);
    assert.match(readFileSync(findCaptureForUrl(jds, site(1)).path, 'utf-8'), /The first copy\./);
    assert.deepEqual(r.failed.map((f) => [f.url, f.code]), [[odd, 'invalid_url']]);
    assert.equal(calls.some((c) => c.includes('odd')), false);
    await assert.rejects(saveJd(jds, { url: odd, company: 'Odd', role: 'Engineer' }, { text: JD }), /url must be/);
    const names = await Promise.all(['A', 'B', 'C'].map((company) => saveJd(jds, { url: site(2), company, role: 'Engineer' }, { text: JD })));
    assert.equal(names.filter(Boolean).length, 1, 'writers at the same moment leave one copy');
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
  }
});

test('prefetch: a run stopped during a wait has noted the try, and a cut-off PDF is no capture', async () => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'prefetch-jds-stopped-'));
  try {
    mkdirSync(join(dataRoot, 'data'));
    mkdirSync(join(dataRoot, 'jds'));
    const pipelinePath = join(dataRoot, 'data', 'pipeline.md');
    writeFileSync(pipelinePath, `# Pipeline\n\n## Pending\n\n- [ ] ${A} | Alpha | Engineer\n`);
    const { captureName } = await import('../capture-jd.mjs');
    const pdf = join(dataRoot, 'jds', captureName({ company: 'Alpha', role: 'Engineer', url: A, date: '2026-01-01' }).replace(/\.md$/, '.pdf'));
    writeFileSync(pdf, '%PDF-1.4 cut');
    stubFetch({ alpha: () => html('', 429) });
    const { session } = fakeBrowser({ alpha: refusedPage });
    const run = () => prefetch({ dataRoot, pipelinePath, portalsPath: join(dataRoot, 'portals.yml'), browserOptions: { session, sleep: async (ms) => { if (ms) throw new Error('stopped'); } } });
    await assert.rejects(run(), /stopped/);
    assert.equal(Object.keys(JSON.parse(readFileSync(join(dataRoot, 'data', 'cache', 'prefetch-jds.json'), 'utf-8'))).length, 1);
    writeFileSync(pdf, '%PDF-1.4 whole\n%%EOF\n');
    assert.equal((await run()).already, 1);
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
  }
});

test('prefetch: an empty or chrome-only capture is read again and left in place', async () => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'prefetch-jds-chrome-'));
  try {
    mkdirSync(join(dataRoot, 'data'));
    const jds = join(dataRoot, 'jds');
    mkdirSync(jds);
    const pipelinePath = join(dataRoot, 'data', 'pipeline.md');
    writeFileSync(pipelinePath, `# Pipeline\n\n## Pending\n\n${[1, 2, 3].map((n) => `- [ ] ${site(n)} | Company ${n} | Engineer`).join('\n')}\n`);
    const { captureBody, captureName, today } = await import('../capture-jd.mjs');
    const put = (n, ext, text) => {
      const name = captureName({ company: `Company ${n}`, role: 'Engineer', url: site(n), date: today() }).replace(/\.md$/, ext);
      writeFileSync(join(jds, name), text);
      return name;
    };
    const header = (n, text) => captureBody({ url: site(n), company: `Company ${n}`, role: 'Engineer', date: today(), text });
    const empty = put(1, '.md', header(1, ''));
    put(2, '.html', '<nav>Home Careers Contact</nav><p>We use cookies to improve this site.</p><footer>\u00a9 2026 Acme Inc.</footer>');
    put(3, '.md', header(3, 'A short JD saved by hand.'));
    stubFetch({ site: () => html(posting(JD)) });
    const run = () => prefetch({ dataRoot, pipelinePath, portalsPath: join(dataRoot, 'portals.yml'), browser: false });
    const r = await run();
    assert.deepEqual(r.saved.map((s) => s.url), [site(1), site(2)]);
    assert.equal(r.already, 1);
    assert.equal(readFileSync(join(jds, empty), 'utf-8'), header(1, ''), 'the old file is not overwritten');
    for (const { url, file } of r.saved) assert.ok(findCaptureForUrl(jds, url).candidates.includes(file), 'the lookup finds the fresh copy');
    const again = await run();
    assert.deepEqual([again.saved.length, again.already], [0, 3]);
    const { saveJd } = await import('../prefetch-jds.mjs');
    const job = { url: site(4), company: 'Company 4', role: 'Engineer' };
    await assert.rejects(saveJd(jds, job, { text: 'Home Careers' }), /no job section/);
    await assert.rejects(saveJd(jds, job, { text: 'Priv\u0000acy policy.\n'.repeat(75) }), /no job section/, 'judged as it is written');
    assert.equal(findCaptureForUrl(jds, job.url), null, 'nothing is written that the next run would not count');
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
  }
});

test('prefetch: a posting cut short is not saved, and an old cut capture is read again', async () => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'prefetch-jds-cut-'));
  try {
    mkdirSync(join(dataRoot, 'data'));
    const jds = join(dataRoot, 'jds');
    mkdirSync(jds);
    const pipelinePath = join(dataRoot, 'data', 'pipeline.md');
    writeFileSync(pipelinePath, `# Pipeline\n\n## Pending\n\n${[1, 2].map((n) => `- [ ] ${site(n)} | Company ${n} | Engineer`).join('\n')}\n`);
    const { captureBody, captureName } = await import('../capture-jd.mjs');
    const { capJdText } = await import('../lib/jd-page-fetch.mjs');
    const labels = { company: 'Company 2', role: 'Engineer', url: site(2), date: '2026-01-01' };
    writeFileSync(join(jds, captureName(labels)), captureBody({ ...labels, text: capJdText(JD, 300) }));
    const calls = stubFetch({ [site(1)]: () => html(posting(JD.repeat(30))), [site(2)]: () => html(posting(JD)) });
    const { session, seen } = fakeBrowser({});
    const r = await prefetch({ dataRoot, pipelinePath, portalsPath: join(dataRoot, 'portals.yml'), browserOptions: { session } });
    assert.deepEqual(r.failed.map((f) => [f.url, f.code]), [[site(1), 'truncated']]);
    assert.deepEqual([r.saved.map((s) => s.url), r.already], [[site(2)], 0]);
    assert.equal(findCaptureForUrl(jds, site(1)), null, 'nothing holds its place');
    assert.equal(calls.length, 2);
    assert.equal(seen.launches, 0);
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
  }
});

test('prefetch: what counts as a saved JD', async () => {
  const { holdsJdText } = await import('../lib/capture-readiness.mjs');
  const no = ['', '  \n', 'Home Products Pricing Careers Contact '.repeat(20), 'Home\nCareers\nWe use cookies to improve this site. Accept all', 'Sign in to view this job. Join LinkedIn to see who you know at Acme.', 'Page not found. Try our home page.', '## Careers\n- Home\n- Contact'];
  const yes = [JD, 'By hand.', 'Requirements\n- Go\n- Kubernetes', '## Responsibilities\n- Build APIs', '**Requirements:**\n- Go', '### **What you will do**\n- Build APIs', `Sign in to save this job.\n${JD}`, '\u30a8\u30f3\u30b8\u30cb\u30a2\u3092\u52df\u96c6\u3057\u307e\u3059\u3002'];
  for (const text of no) assert.equal(holdsJdText(text), false, text);
  for (const text of yes) assert.equal(holdsJdText(text), true, text);
});

test('a capture with a NUL character is no capture, and its text is saved without it', async () => {
  const jds = mkdtempSync(join(tmpdir(), 'capture-nul-'));
  try {
    const { captureName } = await import('../capture-jd.mjs');
    const { hasCapture, findReadableCapture } = await import('../lib/capture-readiness.mjs');
    const { saveJd } = await import('../prefetch-jds.mjs');
    const text = 'Responsibi\u0000lities\n- Build APIs';
    for (const ext of ['.md', '.html']) {
      writeFileSync(join(jds, captureName({ company: 'Alpha', role: 'Engineer', url: A, date: '2026-01-01' }).replace(/\.md$/, ext)), text);
    }
    assert.equal(hasCapture(jds, A), false);
    const file = await saveJd(jds, { url: A, company: 'Alpha', role: 'Engineer' }, { text });
    assert.match(readFileSync(join(jds, file), 'utf-8'), /^Responsibilities$/m);
    assert.equal(hasCapture(jds, A), true);
    assert.equal(findReadableCapture(jds, A).filename, file);
  } finally {
    rmSync(jds, { recursive: true, force: true });
  }
});

test('capture-jd --find prints a readable copy before an empty one', async () => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'capture-find-'));
  try {
    const { spawnSync } = await import('node:child_process');
    const { captureName } = await import('../capture-jd.mjs');
    const jds = join(dataRoot, 'jds');
    mkdirSync(jds);
    const stem = captureName({ company: 'Alpha', role: 'Engineer', url: A, date: '2026-01-01' }).replace(/\.md$/, '');
    const find = (...flags) => spawnSync(process.execPath, [join(import.meta.dirname, '..', 'capture-jd.mjs'), '--find', A, ...flags], { encoding: 'utf8', timeout: 20000, env: { ...process.env, CAREER_OPS_ROOT: dataRoot } }).stdout.trim();
    writeFileSync(join(jds, `${stem}.md`), '');
    assert.equal(find(), join(jds, `${stem}.md`), 'the only one there is');
    writeFileSync(join(jds, `${stem}.html`), `<p>${JD}</p>`);
    assert.equal(find(), join(jds, `${stem}.html`));
    assert.deepEqual(JSON.parse(find('--json')).candidates, [`${stem}.html`, `${stem}.md`]);
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
  }
});

test('a JD captured by hand and an automatic one take turns', async () => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'capture-turns-'));
  try {
    const { captureJd, withCaptureLock } = await import('../capture-jd.mjs');
    const { saveJd } = await import('../prefetch-jds.mjs');
    const jds = join(dataRoot, 'jds');
    let release;
    const held = withCaptureLock(jds, () => new Promise((done) => { release = done; }));
    while (!release) await new Promise((done) => setImmediate(done));
    let done = false;
    const byHand = captureJd({ url: A, company: 'Alpha', role: 'Engineer', text: 'By hand.', dataRoot }).then((r) => { done = true; return r; });
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(done, false, 'waits for the writer that holds the lock');
    release();
    await held;
    assert.equal((await byHand).ok, true);
    assert.equal(await saveJd(jds, { url: A, company: 'Other', role: 'Engineer' }, { text: JD }), null);
    assert.match(readFileSync(findCaptureForUrl(jds, A).path, 'utf-8'), /By hand\./);
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
  }
});

test('prefetch: a page that breaks the reader is reported, and the next posting is still read', async () => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'prefetch-jds-broken-'));
  try {
    mkdirSync(join(dataRoot, 'data'));
    const pipelinePath = join(dataRoot, 'data', 'pipeline.md');
    writeFileSync(pipelinePath, `# Pipeline\n\n## Pending\n\n- [ ] ${A} | Alpha | Engineer\n- [ ] ${C} | Gamma | Engineer\n`);
    const deep = `${'{"a":'.repeat(20_000)}1${'}'.repeat(20_000)}`;
    stubFetch({ alpha: () => html(`<script type="application/ld+json">{"@type":"JobPosting","title":${deep},"description":"${JD.replace(/\n/g, ' ')}"}</script>`), gamma: () => html(posting(JD)) });
    const r = await prefetch({ dataRoot, pipelinePath, portalsPath: join(dataRoot, 'portals.yml'), browser: false });
    assert.deepEqual(r.failed.map((f) => [f.url, f.code]), [[A, 'unreadable']]);
    assert.match(r.failed[0].reason, /could not be parsed/);
    assert.deepEqual(r.saved.map((f) => f.url), [C]);
  } finally {
    rmSync(dataRoot, { recursive: true, force: true });
  }
});
