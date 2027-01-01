// tests/browser-extract-linkedin-wall.test.mjs — browser-extract.mjs refuses
// LinkedIn's sign-in wall in jd mode instead of emitting it as the JD.
//
// Logged out, linkedin.com/jobs/view/<id> is sometimes the guest posting page
// and sometimes a wall: a redirect to /authwall (which keeps the posting only
// inside its sessionRedirect parameter, so leftPosting() reads it as the
// posting), or an HTTP 429 followed by a redirect to the home page, which no
// liveness sign-in pattern matches. Both pages clear the length floor, so jd
// mode exited 0 with the wall as `{ url, title, text }`, and the batch runner
// (--thin-action browser-extract) spawned a worker on it. LinkedIn shows a
// posting only on a URL that carries its id, so jd mode now fails with
// `sign_in_required` when a LinkedIn posting was read from any other page.
//
// The CLI runs against a fake `playwright` (a module hook, as in
// tests/browser-extract-navigation.test.mjs). goto() answers with the
// response the case sets (its URL is where any server redirect ended), the
// page reports its document as Navigation Timing does, and a client-side
// redirect lands during the hydration wait. No case opens a browser, the
// network, or a socket.
import { pass, fail, rmSync, ROOT, NODE } from './helpers.mjs';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { linkedInWallFailure } from '../browser-extract.mjs';

console.log('\nbrowser-extract.mjs — LinkedIn\'s sign-in wall is not a JD');

const dir = mkdtempSync(join(tmpdir(), 'browser-extract-linkedin-wall-'));
const fake = join(dir, 'fake-playwright.mjs');
writeFileSync(fake, `
const page = JSON.parse(process.env.FAKE_PAGE);
let url = page.responseUrl;
let doc = { url: page.responseUrl, status: page.status, type: 'navigate', timeOrigin: 1000 };
let landed = false;
const tab = {
  goto: async () => {
    // history.replaceState() after load: the address changes, the document does not.
    if (page.replaceStateTo) url = page.replaceStateTo;
    return { status: () => page.status, url: () => page.responseUrl };
  },
  waitForTimeout: async () => {
    // A client-side redirect that lands during the hydration wait.
    if (page.landedUrl && !landed) {
      landed = true;
      url = page.landedUrl;
      doc = { url: page.landedUrl, status: page.landedStatus, type: 'navigate', timeOrigin: 2000 };
    }
  },
  url: () => url,
  evaluate: async (fn) => {
    // The time-origin read right after goto(); readDom() is the one that reads text.
    if (!String(fn).includes('innerText')) return doc.timeOrigin;
    return { ...page.raw, document: page.noNavigationTiming ? null : doc };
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
  if (specifier === 'playwright' || specifier === './lib/hardened-chromium.mjs') return { url: FAKE, shortCircuit: true };
  return nextResolve(specifier, context);
}
`);
const register = join(dir, 'register.mjs');
writeFileSync(register, `import { register } from 'node:module';
import net from 'node:net';
register(${JSON.stringify(pathToFileURL(hooks).href)});
net.Server.prototype.listen = function listen() { throw new Error('browser-extract linkedin wall test: a socket was opened'); };
`);

const POSTING = 'https://www.linkedin.com/jobs/view/1234567890';
const AUTHWALL = `https://www.linkedin.com/authwall?trk=public_jobs&sessionRedirect=${encodeURIComponent(POSTING)}`;
const HOME = 'https://www.linkedin.com/';
// Sign-up and home-page chrome, well past the 200-character floor.
const AUTHWALL_BODY = `Join LinkedIn\n\nEmail\nPassword (6+ characters)\n\nBy clicking Agree & Join, you agree to the User Agreement, Privacy Policy, and Cookie Policy.\n\nAgree & Join\nAlready on LinkedIn? Sign in\n\n${'Make the most of your professional life with people you know and trust. '.repeat(4)}`;
const HOME_BODY = `Welcome to your professional community\nSign in with email\n\nNew to LinkedIn? Join now\n\n${'Explore top content, find the right job or internship for you, and connect with your network. '.repeat(5)}`;
const JD_BODY = `Senior Platform Engineer\n\n${'You will own the infrastructure that runs our payments platform, from provisioning to deployment. '.repeat(5)}`;

const dom = (title, body, pageTitle = title) => ({ title, text: body, anchors: [], jsonLdDescription: '', jsonLdTitle: '', bodyText: body, pageTitle });

function extract({ url = POSTING, responseUrl = url, status = 200, landedUrl = null, landedStatus = 200, raw, replaceStateTo = null, noNavigationTiming = false }) {
  const r = spawnSync(NODE, ['--import', pathToFileURL(register).href, join(ROOT, 'browser-extract.mjs'), url], {
    cwd: dir, encoding: 'utf8', timeout: 60000,
    env: { ...process.env, FAKE_PAGE: JSON.stringify({ responseUrl, status, landedUrl, landedStatus, raw, replaceStateTo, noNavigationTiming }) },
  });
  let error = null;
  try { error = JSON.parse(r.stderr.split('\n').find((l) => l.startsWith('{')) || 'null'); } catch { /* not JSON */ }
  let emitted = null;
  try { emitted = r.status === 0 ? JSON.parse(r.stdout) : null; } catch { /* not JSON */ }
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, emitted, error };
}

const describe = (r) => `exit ${r.status}, stdout ${JSON.stringify(r.stdout.slice(0, 160))}, error ${JSON.stringify(r.error)}, stderr ${JSON.stringify(r.stderr.slice(0, 200))}`;
const check = (name, ok, r) => (ok ? pass(name) : fail(`${name}: ${describe(r)}`));

try {
  // ── the CLI ──
  {
    const r = extract({ responseUrl: AUTHWALL, raw: dom('Join LinkedIn', AUTHWALL_BODY, 'Sign Up | LinkedIn') });
    check('a LinkedIn posting that redirects to /authwall fails with sign_in_required instead of emitting the wall',
      r.status === 1 && r.stdout === '' && r.error?.code === 'sign_in_required' && r.error.url === AUTHWALL, r);
  }
  {
    const r = extract({ status: 429, landedUrl: HOME, raw: dom('Welcome to your professional community', HOME_BODY, 'LinkedIn: Log In or Sign Up') });
    check('a LinkedIn posting answered with a 429 and sent to the home page fails with sign_in_required',
      r.status === 1 && r.stdout === '' && r.error?.code === 'sign_in_required' && r.error.url === HOME, r);
  }
  {
    const slugged = 'https://www.linkedin.com/jobs/view/senior-platform-engineer-at-acme-1234567890';
    const r = extract({ responseUrl: slugged, raw: dom('Senior Platform Engineer', JD_BODY, 'Senior Platform Engineer at Acme | LinkedIn') });
    check('the guest posting page, redirected to its slug form, is still emitted as the JD',
      r.status === 0 && r.emitted?.text?.includes('payments platform') && r.emitted.url === slugged, r);
  }
  {
    const regional = 'https://uk.linkedin.com/jobs/view/1234567890';
    const r = extract({ url: regional, responseUrl: POSTING, raw: dom('Senior Platform Engineer', JD_BODY) });
    check('a regional LinkedIn posting served from www under the same id is emitted',
      r.status === 0 && r.emitted?.text?.includes('payments platform'), r);
  }
  {
    // Judged by the URL the document was loaded from, not the address it shows.
    const r = extract({ replaceStateTo: 'https://www.linkedin.com/jobs/', raw: dom('Senior Platform Engineer', JD_BODY) });
    check('the posting page that rewrites its address with replaceState() is still emitted',
      r.status === 0 && r.emitted?.text?.includes('payments platform'), r);
  }
  {
    // Without a Navigation Timing entry, the page's address is what is judged.
    const r = extract({ status: 429, landedUrl: HOME, noNavigationTiming: true, raw: dom('Welcome to your professional community', HOME_BODY) });
    check('without Navigation Timing, a landing on the home page is still refused by the page address',
      r.status === 1 && r.stdout === '' && r.error?.code === 'sign_in_required', r);
  }
  {
    const r = extract({ noNavigationTiming: true, raw: dom('Senior Platform Engineer', JD_BODY) });
    check('without Navigation Timing, the posting page itself is still emitted',
      r.status === 0 && r.emitted?.text?.includes('payments platform'), r);
  }
  {
    // Only LinkedIn postings are judged this way: another site's page with
    // the same words keeps the existing rules.
    const other = 'https://careers.example.com/jobs/1234567890';
    const r = extract({ url: other, raw: dom('Join us', AUTHWALL_BODY) });
    check('a non-LinkedIn page is not judged by the LinkedIn rule',
      r.status === 0 && r.error === null, r);
  }

  // ── the pure helper ──
  const wall = (requested, read) => linkedInWallFailure(requested, read);
  if (wall(POSTING, POSTING) === null) pass('the posting\'s own page is not a wall');
  else fail('the posting\'s own page was refused');
  if (wall(POSTING, 'https://www.linkedin.com/jobs/search/?currentJobId=1234567890') === null) {
    pass('a search page that shows the same posting (currentJobId) is not a wall');
  } else fail('a currentJobId page for the same posting was refused');
  if (wall('https://www.linkedin.com/comm/jobs/view/1234567890', POSTING) === null) {
    pass('an email link (/comm/jobs/view) that lands on the posting is not a wall');
  } else fail('a /comm/ link that landed on the posting was refused');
  if (wall(POSTING, 'https://www.linkedin.com/jobs/view/9876543210')?.code === 'sign_in_required') {
    pass('a page for another posting is refused');
  } else fail('a page for another posting was accepted');
  if (wall(POSTING, 'https://www.linkedin.com/login?session_redirect=%2Fjobs%2Fview%2F1234567890')?.code === 'sign_in_required') {
    pass('the login page is refused even though its redirect parameter names the posting');
  } else fail('the login page was accepted');
  if (wall('https://linkedin.com.evil.example/jobs/view/1234567890', 'https://linkedin.com.evil.example/') === null) {
    pass('a look-alike host is not treated as LinkedIn');
  } else fail('a look-alike host was treated as LinkedIn');
  if (wall('https://www.linkedin.com./jobs/view/1234567890', AUTHWALL)?.code === 'sign_in_required'
    && wall(POSTING, 'https://www.linkedin.com./jobs/view/1234567890') === null) {
    pass('a trailing-dot LinkedIn host is still LinkedIn, on either side');
  } else fail('a trailing-dot LinkedIn host was mishandled');
  if (wall('not a url', HOME) === null) pass('an unparseable requested URL yields no verdict');
  else fail('an unparseable requested URL yielded a verdict');
} catch (e) {
  fail(`browser-extract linkedin wall test crashed: ${e.message}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
