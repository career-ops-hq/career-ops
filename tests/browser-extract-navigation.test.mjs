// tests/browser-extract-navigation.test.mjs — browser-extract.mjs and a
// posting page that navigates on its own after it loads.
//
// careers.ibm.com sends a closed posting to /closedjob about two seconds after
// DOMContentLoaded, which is when readDom() runs. When the redirect lands
// mid-read, page.evaluate() rejects with "Execution context was destroyed,
// most likely because of a navigation", and the extraction failed as
// navigation_error on every run. When it lands just before, the closure page
// (long enough to clear the 200-character floor) was emitted as the JD.
//
// Now a mid-read navigation is read again, once, on the page it landed on, and
// a page the posting navigated to on its own is judged as itself, whichever
// side of the read the navigation fell:
//   - a closure page the posting LEFT for (new path, job id gone) fails as
//     `unavailable` whatever its length; a page that stays on the posting
//     (same path, or the id kept) keeps jdFailure()'s rules;
//   - a Cloudflare challenge is judged by the status of the document read;
//   - Chromium's own error page (a navigation the network refused) is a
//     retryable navigation_error, not an unsupported URL.
//
// The CLI runs against a fake `playwright` (a module hook, as in
// tests/browser-extract-challenge.test.mjs). goto() reports the posting's
// response to page.on('response') listeners and then 'framenavigated', as
// Playwright does before goto resolves, and returns that same object. A
// navigation that never replaces the page (`nonCommitting`) reports only a
// response. A navigation moves page.url() to `landedUrl` and reports the
// landed document's response: during the hydration wait (`hydrationNavigation`)
// or by rejecting the first `navigations` evaluate() calls. No case opens a
// browser or the network.
import { pass, fail, rmSync, ROOT, NODE } from './helpers.mjs';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

console.log('\nbrowser-extract.mjs — a page that navigates on its own after it loads');

const dir = mkdtempSync(join(tmpdir(), 'browser-extract-navigation-'));
const fake = join(dir, 'fake-playwright.mjs');
writeFileSync(fake, `
const page = JSON.parse(process.env.FAKE_PAGE);
let url = page.url;
let calls = 0;
let hydrated = false;
const listeners = { response: [], framenavigated: [], domcontentloaded: [] };
const mainFrame = { url: () => url };
// Chromium's order for a new document: its response, 'framenavigated' to it,
// any replaceState() rewrite, then 'domcontentloaded'. A same-document
// navigation fires 'framenavigated' alone.
const navigated = () => { for (const fn of listeners.framenavigated) fn(mainFrame); };
const loaded = () => { for (const fn of listeners.domcontentloaded) fn(); };
const respond = (status, responseUrl) => {
  const r = {
    status: () => status,
    url: () => responseUrl,
    request: () => ({ isNavigationRequest: () => true }),
    frame: () => { if (page.frameThrows) throw new Error('Service Worker requests do not have an associated frame.'); return mainFrame; },
  };
  for (const fn of listeners.response) fn(r);
  return r;
};
const land = () => {
  respond(page.landedStatus, page.landedUrl);
  url = page.landedUrl;
  navigated();
  // The landed page rewrites its own URL with history.replaceState(): a
  // same-document navigation, with no response of its own.
  if (page.replaceStateTo) { url = page.replaceStateTo; navigated(); }
  loaded();
};
const tab = {
  on: (event, fn) => { if (listeners[event]) listeners[event].push(fn); },
  mainFrame: () => mainFrame,
  // Playwright's goto() returns the same Response object it reported.
  goto: async () => {
    const own = respond(page.status, page.url);
    navigated();
    loaded();
    // A script redirect that commits before DOMContentLoaded: goto() resolves
    // on the landed page but still returns the posting's response.
    if (page.redirectBeforeGotoResolves) land();
    if (page.nonCommitting) {
      respond(page.nonCommitting.status, page.nonCommitting.url || page.url);
      // Then a same-document navigation (a hash change): the frame navigates,
      // but the document it shows is still the posting's.
      url = page.url + '#apply';
      navigated();
    }
    return own;
  },
  waitForTimeout: async () => {
    if (page.hydrationNavigation && !hydrated) { hydrated = true; land(); }
  },
  url: () => url,
  evaluate: async () => {
    calls += 1;
    process.stderr.write('evaluate#' + calls + '\\n');
    if (calls <= page.navigations) {
      land();
      throw new Error(page.error || 'page.evaluate: Execution context was destroyed, most likely because of a navigation');
    }
    return page.raw;
  },
};
export const chromium = {
  launch: async () => ({
    newContext: async () => ({ route: async () => {}, newPage: async () => tab }),
    close: async () => {},
  }),
};
`);
const hooks = join(dir, 'hooks.mjs');
writeFileSync(hooks, `
const FAKE = ${JSON.stringify(pathToFileURL(fake).href)};
export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'playwright') return { url: FAKE, shortCircuit: true };
  return nextResolve(specifier, context);
}
`);
const register = join(dir, 'register.mjs');
writeFileSync(register, `import { register } from 'node:module';\nregister(${JSON.stringify(pathToFileURL(hooks).href)});\n`);

const URL_ = 'https://careers.example.com/careers/JobDetail?jobId=12345';
const CLOSED_URL = 'https://careers.example.com/en_US/closedjob';
const LANDED_JD_URL = 'https://careers.example.com/en_US/careers/JobDetail?jobId=12345';
// Long enough to clear the 200-character floor, as IBM's closure page does:
// only the landed-page check can tell it is not a JD.
const CLOSED_BODY = `Sorry, this job is closed and we are no longer accepting applications.\n\n${'Stay connected by joining our talent network to hear about roles that match your interests. '.repeat(4)}`;
// Under the 200-character floor, so jdFailure() classifies it.
const SHORT_CLOSED_BODY = 'Sorry, this job is closed and we are no longer accepting applications.';
const JD_BODY = `Senior Platform Engineer\n\n${'You will own the infrastructure that runs our payments platform, from provisioning to deployment. '.repeat(5)}`;
// A sentence liveness-core reads as a closure statement (expired_body), inside
// a live JD: only "the page stayed on the posting" keeps it from being refused.
const QUOTING_BODY = `${JD_BODY}\nOur 2025 graduate programme is no longer accepting applications; this role is separate and open now.`;
const CHALLENGE_BODY = `Humans only\n\n${'Please wait while we check that your browser can reach careers.example.com securely. '.repeat(9)}`;

function dom(title, body, pageTitle = title) {
  return { title, text: body, anchors: [], jsonLdDescription: '', jsonLdTitle: '', bodyText: body, pageTitle };
}

function extract({
  url = URL_, status = 200, navigations = 0, hydrationNavigation = false, landedUrl = CLOSED_URL, landedStatus = 200,
  raw = dom('Let\'s connect!', CLOSED_BODY), error, frameThrows = false, nonCommitting = null, args = [],
  redirectBeforeGotoResolves = false, replaceStateTo = null,
}) {
  const r = spawnSync(NODE, ['--import', pathToFileURL(register).href, join(ROOT, 'browser-extract.mjs'), url, ...args], {
    cwd: dir, encoding: 'utf8', timeout: 60000,
    env: {
      ...process.env,
      FAKE_PAGE: JSON.stringify({
        url, status, landedUrl, landedStatus, navigations, hydrationNavigation, error, raw, frameThrows, nonCommitting,
        redirectBeforeGotoResolves, replaceStateTo,
      }),
    },
  });
  // The error is the JSON line; newer Node versions add a deprecation warning
  // for module.register() after it.
  let parsedError = null;
  try { parsedError = JSON.parse(r.stderr.split('\n').find((l) => l.startsWith('{')) || 'null'); } catch { /* not JSON */ }
  const evaluates = r.stderr.split('\n').filter((l) => l.startsWith('evaluate#')).length;
  let emitted = null;
  try { emitted = r.status === 0 ? JSON.parse(r.stdout) : null; } catch { /* not JSON */ }
  return { status: r.status, stdout: r.stdout, emitted, error: parsedError, evaluates };
}

const describe = (r) => `exit ${r.status}, evaluates ${r.evaluates}, stdout ${JSON.stringify(r.stdout.slice(0, 160))}, error ${JSON.stringify(r.error)}`;
const check = (name, ok, r) => (ok ? pass(name) : fail(`${name}: ${describe(r)}`));

try {
  // ── a closure page the posting left for ──
  {
    const r = extract({ navigations: 1 });
    check('a closure redirect that lands mid-read fails as unavailable, though the page clears the length floor',
      r.status === 1 && r.stdout === '' && r.error?.code === 'unavailable' && r.error.url === CLOSED_URL && r.evaluates === 2, r);
  }
  {
    const r = extract({ hydrationNavigation: true });
    check('a closure redirect that lands before the read (during the hydration wait) fails as unavailable too',
      r.status === 1 && r.stdout === '' && r.error?.code === 'unavailable' && r.evaluates === 1, r);
  }

  {
    const r = extract({ redirectBeforeGotoResolves: true });
    check('a closure redirect that commits before goto() resolves is judged from goto()\'s own response URL',
      r.status === 1 && r.error?.code === 'unavailable' && r.evaluates === 1, r);
  }
  {
    const r = extract({ hydrationNavigation: true, replaceStateTo: `${CLOSED_URL}?locale=en` });
    check('a closure page that rewrites its URL with replaceState() is still judged',
      r.status === 1 && r.error?.code === 'unavailable', r);
  }
  {
    // The landed document's own status reaches the liveness check: a 503
    // closure-worded page is uncertain (access blocked), not a verdict.
    const r = extract({ navigations: 1, landedStatus: 503 });
    check('a landed 503 page with closure text is not made terminal',
      r.error?.code !== 'unavailable' && r.status === 0, r);
  }
  {
    // A SHORT closure statement (under the 200-character floor) reaches
    // jdFailure(), which must also see the landed 503: uncertain, so a
    // retryable empty_text, not a terminal unavailable.
    const r = extract({ navigations: 1, landedStatus: 503, raw: dom('Closed', SHORT_CLOSED_BODY) });
    check('a landed 503 page with a short closure statement stays retryable (empty_text)',
      r.status === 1 && r.error?.code === 'empty_text', r);
  }
  {
    const r = extract({ navigations: 1, raw: dom('Closed', SHORT_CLOSED_BODY) });
    check('the same short closure page served as a 200 is unavailable',
      r.status === 1 && r.error?.code === 'unavailable', r);
  }
  {
    // No navigation: the posting's own page keeps jdFailure()'s body-only
    // judgement, as on main, whatever its status.
    const r = extract({ status: 503, raw: dom('Closed', SHORT_CLOSED_BODY) });
    check('a posting page that never navigates is judged as before (503 with a closure statement: unavailable)',
      r.status === 1 && r.error?.code === 'unavailable' && r.evaluates === 1, r);
  }
  {
    // A landed 404 or 410 is gone, whatever its text says.
    const r = extract({ navigations: 1, landedStatus: 404, raw: dom('Page not found', `We could not find that page.\n\n${'Browse our open roles or search by team, location and level to find your next role. '.repeat(4)}`) });
    check('a landed 404 page the posting left for fails as unavailable',
      r.status === 1 && r.error?.code === 'unavailable' && /HTTP 404/.test(r.error.error), r);
  }
  {
    // Left the posting (new path, id gone) but no closure statement on the
    // page: not enough for a terminal verdict, so it is emitted as main does.
    const r = extract({ navigations: 1, raw: dom('Senior Platform Engineer', JD_BODY) });
    check('a page that left the posting without saying it closed is emitted, not refused',
      r.emitted?.url === CLOSED_URL && r.emitted.text.includes('payments platform'), r);
  }

  {
    // A weak expiry signal ("Job expired", liveness-core's expired_body_soft)
    // is reachable when the landed URL keeps a utm_* digit run the classifier
    // reads as the id. Too weak for a terminal verdict: emitted, as on main.
    const soft = `Job expired.\n\n${'Stay connected by joining our talent network to hear about roles that match your interests. '.repeat(4)}`;
    const r = extract({
      url: 'https://jobs.example.com/job/12345?utm_campaign=20261128', navigations: 1,
      landedUrl: 'https://jobs.example.com/closed?utm_campaign=20261128', raw: dom('Careers', soft),
    });
    check('a weak expiry signal on a page the posting left for is not made terminal',
      r.emitted?.url === 'https://jobs.example.com/closed?utm_campaign=20261128', r);
  }

  // ── a navigation that stays on the posting ──
  {
    const r = extract({ navigations: 1, landedUrl: LANDED_JD_URL, raw: dom('Senior Platform Engineer', JD_BODY) });
    check('a posting that navigates to its own page mid-read is read again there and emitted under the landed URL',
      r.emitted?.url === LANDED_JD_URL && r.emitted.text.includes('payments platform') && r.evaluates === 2, r);
  }
  {
    const r = extract({ navigations: 1, landedUrl: LANDED_JD_URL, raw: dom('Senior Platform Engineer', QUOTING_BODY) });
    check('a navigation that keeps the job id is not reclassified by a closure phrase in the JD',
      r.emitted?.url === LANDED_JD_URL, r);
  }
  {
    // A new path (a locale prefix) that also drops a tracking parameter: the
    // utm value is a long digit run that would otherwise be read as the job id
    // and look "lost", refusing this live JD over its closure phrase.
    const tracked = 'https://jobs.example.com/job/4821/senior-engineer?utm_campaign=20261128';
    const landed = 'https://jobs.example.com/en/job/4821/senior-engineer';
    const r = extract({ url: tracked, navigations: 1, landedUrl: landed, raw: dom('Senior Platform Engineer', QUOTING_BODY) });
    check('a redirect that drops a utm_* value is not read as losing the job id',
      r.emitted?.url === landed, r);
  }

  {
    // A tracking value is the longest digit run in the URL; the posting's own
    // id (12345) survives the locale redirect, so this is still the posting.
    const clicked = 'https://jobs.example.com/job/12345?gclid=Cj0KCQ99999999';
    const landed = 'https://jobs.example.com/en/job/12345';
    const r = extract({ url: clicked, navigations: 1, landedUrl: landed, raw: dom('Senior Platform Engineer', QUOTING_BODY) });
    check('a redirect that drops an ad-click id but keeps the posting id stays on the posting',
      r.emitted?.url === landed, r);
  }

  // ── which document's status ──
  {
    const r = extract({ navigations: 1, landedUrl: LANDED_JD_URL, landedStatus: 403, raw: dom('Humans only', CHALLENGE_BODY, 'Just a moment...') });
    check('a Cloudflare challenge the page navigates to is judged by its own HTTP status, not the first response',
      r.status === 1 && r.stdout === '' && r.error?.code === 'bot_challenge' && r.evaluates === 2, r);
  }
  {
    // The challenge document rewrites its own URL: still its status, not goto()'s.
    const r = extract({
      navigations: 1, landedUrl: LANDED_JD_URL, landedStatus: 403, replaceStateTo: `${LANDED_JD_URL}&locale=en`,
      raw: dom('Humans only', CHALLENGE_BODY, 'Just a moment...'),
    });
    check('a challenge page that rewrites its URL with replaceState() keeps its own HTTP status',
      r.status === 1 && r.error?.code === 'bot_challenge', r);
  }
  {
    // A navigation response that never replaced the page (a 204, a download)
    // is not the document read, so its 403 does not make this 200 page a
    // refused challenge, even after a later hash change makes the frame
    // navigate.
    const r = extract({ nonCommitting: { status: 403, url: 'https://careers.example.com/download/12345.pdf' }, raw: dom('Senior Platform Engineer', JD_BODY, 'Just a moment...') });
    check('a navigation response for another URL does not lend its status to the page read',
      r.emitted?.url === `${URL_}#apply`, r);
  }
  {
    // The same, with the response that never committed served at the
    // posting's own URL: the hash change matches it by URL, but it never
    // reached 'domcontentloaded', so the committed 200 document stands.
    const r = extract({ nonCommitting: { status: 403 }, raw: dom('Senior Platform Engineer', JD_BODY, 'Just a moment...') });
    check('a non-committing response at the posting URL, then a hash change, does not replace the committed document',
      r.emitted?.url === `${URL_}#apply`, r);
  }
  {
    // frame() throws for a service worker's request; the listener must not crash the run.
    const r = extract({ navigations: 1, landedUrl: LANDED_JD_URL, raw: dom('Senior Platform Engineer', JD_BODY), frameThrows: true });
    check('a response whose frame() throws is ignored by the status listener',
      r.emitted?.text?.includes('payments platform'), r);
  }

  // ── listing mode ──
  {
    const raw = { ...dom('Open roles', 'Open roles'), anchors: [{ label: 'Senior Platform Engineer', href: 'jobs/67890' }] };
    const r = extract({ navigations: 1, landedUrl: 'https://careers.example.com/en_US/search/', raw, args: ['--mode', 'listing'] });
    check('listing mode reads the landed page and resolves its links against the landed URL',
      r.emitted?.url === 'https://careers.example.com/en_US/search/' && r.emitted.jobs[0]?.url === 'https://careers.example.com/en_US/search/jobs/67890', r);
  }

  // ── failures ──
  {
    const r = extract({ navigations: 5 });
    check('a page that is still navigating on the second read fails as navigation_error after one retry',
      r.status === 1 && r.stdout === '' && r.error?.code === 'navigation_error' && r.evaluates === 2, r);
  }
  {
    // A navigation the network refused, or the route guard aborted, commits
    // Chromium's error page.
    const r = extract({ navigations: 1, landedUrl: 'chrome-error://chromewebdata/' });
    check('a navigation that lands on Chromium\'s error page is a retryable navigation_error, read no further',
      r.status === 1 && r.stdout === '' && r.error?.code === 'navigation_error' && r.evaluates === 1, r);
  }
  {
    const r = extract({ navigations: 1, landedUrl: 'http://127.0.0.1:8080/admin' });
    check('a landed URL the private-URL guard rejects is refused before it is read',
      r.status === 1 && r.stdout === '' && /^blocked final URL/.test(r.error?.error ?? '') && r.evaluates === 1, r);
  }
  {
    const r = extract({ navigations: 1, error: 'page.evaluate: Target page, context or browser has been closed' });
    check('any other page.evaluate() failure is not retried',
      r.status === 1 && r.stdout === '' && r.error?.code === 'navigation_error' && r.evaluates === 1, r);
  }

  // ── the pure helpers ──
  const mod = await import(pathToFileURL(join(ROOT, 'browser-extract.mjs')).href);
  const { leftPosting, sameDocumentUrl } = mod;
  const leftCases = [
    [URL_, CLOSED_URL, true, 'a new path without the id'],
    [URL_, LANDED_JD_URL, false, 'a new path that keeps the id'],
    [URL_, `${URL_}&lang=en`, false, 'the same path'],
    ['https://jobs.example.com/job/4821?utm_source=x&utm_campaign=20261128', 'https://jobs.example.com/closed', false, 'no id once utm_* is set aside'],
    // Another tracking value with a long digit run is read as the id, so only
    // "the path did not change" keeps a reload that strips it on the posting.
    ['https://jobs.example.com/job/4821?gclid=Cj0KCQ12345678', 'https://jobs.example.com/job/4821', false, 'a reload that strips another tracking parameter'],
    ['https://jobs.example.com/job/4821?gclid=Cj0KCQ12345678', 'https://jobs.example.com/en/job/4821', false, 'a new path that drops a gclid'],
    ['https://jobs.example.com/job/12345?ref=99999999', 'https://jobs.example.com/en/job/12345', false, 'a new path that keeps one of several id-shaped tokens'],
    ['https://jobs.example.com/job/12345?ref=99999999', 'https://jobs.example.com/closed', true, 'a new path that keeps none of them'],
    ['https://careers.example.com/jobs/senior-engineer', 'https://careers.example.com/closed', false, 'a posting URL with no id'],
    ['not a url', CLOSED_URL, false, 'an unparsable URL'],
  ];
  const wrong = leftCases.filter(([a, b, want]) => leftPosting(a, b) !== want);
  wrong.length === 0
    ? pass('leftPosting() needs a new path and the posting\'s id gone from the URL')
    : fail(`leftPosting(): ${wrong.map(([, , , why]) => why).join('; ')}`);
  sameDocumentUrl(`${URL_}#apply`, URL_) && !sameDocumentUrl(URL_, LANDED_JD_URL) && !sameDocumentUrl('nope', URL_)
    ? pass('sameDocumentUrl() ignores only the fragment')
    : fail('sameDocumentUrl() compared wrongly');
} catch (e) {
  fail(`browser-extract navigation test crashed: ${e.message}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
