// tests/providers/icims-redirects.test.mjs — a first-page 3xx is followed when
// the tenant moved to another iCIMS host, and reported as a 404 otherwise, so a
// dead tenant can retire instead of failing as a bare "fetch failed" forever.
import { join } from 'path';
import { pathToFileURL } from 'url';
import { pass, fail, ROOT } from '../helpers.mjs';

console.log('\nProvider — icims first-page redirects');

const mod = await import(pathToFileURL(join(ROOT, 'providers/icims.mjs')).href);
const icims = mod.default;
const { movedIcimsOrigin } = mod;

const PRIMARY = 'https://careers-acmefreight.icims.com';
const FALLBACK = 'https://acmefreight.icims.com';
const MOVED = 'https://uscareers-acmefreight.icims.com';
const card = (origin, id, title) => `<li class="iCIMS_JobCardItem"><div class="col-xs-12 title">
<a href="${origin}/jobs/${id}/role-${id}/job?in_iframe=1" class="iCIMS_Anchor"><h3>${title}</h3></a></div></li>`;
const page = (...cards) => `<ul class="iCIMS_JobsTable">${cards.join('')}</ul>`;
const httpError = (status, location) => Object.assign(new Error(`HTTP ${status}`), { status, location });
const redirect = (location, status = 301) => ({ redirect: location, status });

// boards maps an origin to its pages (array), or to redirect(...) for a 3xx on
// every page. An origin with no entry answers 404. A 3xx is only surfaced as a
// status when the call asked for redirect:'manual', as the real transport does;
// under redirect:'error' it is undici's bare TypeError.
function mkCtx(boards) {
  const calls = [];
  return {
    calls,
    transport: 'http',
    sleep: async () => {},
    fetchJson: async () => { throw new Error('fetchJson should not be called'); },
    fetchText: async (url, opts = {}) => {
      const u = new URL(url);
      const pr = Number(u.searchParams.get('pr'));
      calls.push(`${u.origin}#${pr}:${opts.redirect}`);
      const board = boards[u.origin];
      if (board === undefined) throw httpError(404);
      if (board.redirect) {
        if (opts.redirect === 'manual') throw httpError(board.status, board.redirect);
        throw new TypeError('fetch failed', { cause: new Error('unexpected redirect') });
      }
      return board[pr] ?? page();
    },
  };
}
const entry = {
  name: 'acmefreight',
  careers_url: `${PRIMARY}/jobs/search?ss=1&in_iframe=1`,
  fallback_urls: [`${FALLBACK}/jobs/search?ss=1&in_iframe=1`],
};

// movedIcimsOrigin: only another https *.icims.com host under /jobs counts.
{
  const cases = [
    [`${MOVED}/jobs/search?ss=1&pr=0&in_iframe=1`, MOVED],
    ['/jobs/search?ss=1', null], // same host
    [`${FALLBACK}/icims2/servlet/icims2?module=Root&action=index`, null],
    ['https://careers.example.com/jobs', null],
    ['http://uscareers-acmefreight.icims.com/jobs/search', null],
    ['https://evil.icims.com.example/jobs', null],
    ['', null],
    [null, null],
  ];
  const bad = cases.filter(([loc, want]) => movedIcimsOrigin(PRIMARY, loc) !== want);
  if (bad.length === 0) pass('movedIcimsOrigin accepts only another https *.icims.com /jobs host');
  else fail(`movedIcimsOrigin: ${JSON.stringify(bad.map(([l]) => [l, movedIcimsOrigin(PRIMARY, l)]))}`);
}

// A tenant that moved to another iCIMS host is scanned there.
{
  const ctx = mkCtx({
    [PRIMARY]: redirect(`${MOVED}/jobs/search?ss=1&pr=0&in_iframe=1`),
    [MOVED]: [page(card(MOVED, 7, 'Role G'))],
  });
  const jobs = await icims.fetch(entry, ctx);
  if (jobs.length === 1 && jobs[0].url === `${MOVED}/jobs/7/role-7/job`) pass('a moved tenant is followed to its new iCIMS host');
  else fail(`moved: jobs=${JSON.stringify(jobs)} calls=${ctx.calls.join(',')}`);
  if (ctx.calls[0] === `${PRIMARY}#0:manual` && ctx.calls.includes(`${MOVED}#1:error`)) pass('first page asks for redirect:manual, later pages keep redirect:error');
  else fail(`redirect modes: calls=${ctx.calls.join(',')}`);
}

// Dead tenant: primary 404, bare-host fallback 302s to its login root. The
// result is a 404, which dead-board tracking counts as a miss.
{
  const ctx = mkCtx({
    [PRIMARY]: undefined,
    [FALLBACK]: redirect(`${FALLBACK}/icims2/servlet/icims2?module=Root&action=index`, 302),
  });
  delete ctx[PRIMARY];
  try {
    await icims.fetch(entry, ctx);
    fail('fetch resolved for a dead tenant');
  } catch (err) {
    if (err.status === 404 && err.firstPage === true && /redirected \(302 ->/.test(err.message)) pass('login-root redirect on the fallback is reported as a first-page 404');
    else fail(`dead tenant: status=${err.status} firstPage=${err.firstPage} msg=${err.message}`);
  }
}

// A redirect off iCIMS is not followed: the request never leaves *.icims.com.
{
  const OFF = 'https://careers.acmefreight.com/jobs';
  const ctx = mkCtx({ [PRIMARY]: redirect(OFF) });
  try {
    await icims.fetch({ name: 'acmefreight', careers_url: `${PRIMARY}/jobs/search?ss=1` }, ctx);
    fail('fetch resolved for a board that left iCIMS');
  } catch (err) {
    if (err.status === 404 && ctx.calls.length === 1 && err.location === OFF) pass('a redirect off iCIMS is a 404 carrying the target, with no request off-host');
    else fail(`off-icims: status=${err.status} calls=${ctx.calls.join(',')} msg=${err.message}`);
  }
}

// Only one hop: a moved host that moves again is not followed, and is not a 404
// either, since the board may be live further on.
{
  const AGAIN = 'https://jobs-acmefreight.icims.com';
  const ctx = mkCtx({
    [PRIMARY]: redirect(`${MOVED}/jobs/search?ss=1`),
    [MOVED]: redirect(`${AGAIN}/jobs/search?ss=1`),
    [AGAIN]: [page(card(AGAIN, 1, 'Role A'))],
  });
  try {
    await icims.fetch({ name: 'acmefreight', careers_url: `${PRIMARY}/jobs/search?ss=1` }, ctx);
    fail('fetch followed a second redirect');
  } catch (err) {
    if (err.status === undefined && ctx.calls.join() === `${PRIMARY}#0:manual,${MOVED}#0:manual`) pass('a moved host is followed for one hop only');
    else fail(`hops: status=${err.status} calls=${ctx.calls.join(',')}`);
  }
}

// A later-page 3xx stays what it was: a refused redirect on a live board.
{
  const ctx = mkCtx({});
  let laterMode;
  ctx.fetchText = async (url, opts = {}) => {
    const pr = Number(new URL(url).searchParams.get('pr'));
    if (pr === 0) return page(card(PRIMARY, 1, 'Role A'));
    laterMode = opts.redirect;
    throw new TypeError('fetch failed', { cause: new Error('unexpected redirect') });
  };
  // Kept as a partial read of a live board: page 1 stands, the walk is marked.
  const orig = console.error;
  console.error = () => {};
  try {
    const jobs = await icims.fetch({ name: 'acmefreight', careers_url: `${PRIMARY}/jobs/search?ss=1` }, ctx);
    if (laterMode === 'error' && jobs.length === 1 && jobs.icimsTruncated === 'fetch-error') pass('a later-page redirect is not turned into a 404: page 1 kept, partial');
    else fail(`later page: mode=${laterMode} jobs=${jobs.length} truncated=${jobs.icimsTruncated}`);
  } catch (err) {
    fail(`later page threw: ${err.message}`);
  } finally {
    console.error = orig;
  }
}
