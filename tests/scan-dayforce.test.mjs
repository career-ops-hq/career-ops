// Fixture-based unit tests for the pure logic in scan-dayforce.mjs — input
// validation, URL building/host-pinning, pagination math, location joining,
// and JD header/body/footer concatenation — plus challenge detection and the
// retry decision, against stubbed pages and a stubbed browser launch.
//
// What this suite does NOT cover: the real Playwright-driven parts (page.goto
// bootstrapping Cloudflare cookies, page.request riding that session, the
// actual browser lifecycle). Mocking Playwright's
// APIRequestContext convincingly enough to exercise scanBoard()/main() would
// mostly test the mock, not the scanner — those paths are exercised by the
// live smoke test instead (see the task report, not this file).
import test from 'node:test';
import { seenJobKey } from '../scan.mjs';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  validateTenant,
  validateBoardCode,
  validateCulture,
  validateJobBoardId,
  validateJobPostingId,
  normalizeBoardEntry,
  assertDayforceUrl,
  buildBoardUrl,
  buildJobUrl,
  buildCsrfUrl,
  buildSearchUrl,
  buildDetailUrl,
  nextPaginationStart,
  joinLocations,
  buildJobDescriptionText,
  parseArgs,
  loadConfig,
  scanBoard,
  scanBoardWithRetry,
  foldBoardResult,
  detectChallenge,
  DayforceChallengeError,
  ALLOWED_HOST,
} from '../scan-dayforce.mjs';
import { describeSpawn, exitedNonZero } from './helpers/describe-spawn.mjs';

test('importing the scanner ignores the caller argv', () => {
  const moduleUrl = new URL('../scan-dayforce.mjs', import.meta.url).href;
  const result = spawnSync(
    process.execPath,
    ['--input-type=module', '--eval', `await import(${JSON.stringify(moduleUrl)})`, '--', '--tenant'],
    { encoding: 'utf8' },
  );
  assert.strictEqual(result.status, 0, describeSpawn(result));
  assert.strictEqual(result.stderr, '');
});

test('parseArgs reads CLI options only when explicitly called', () => {
  assert.deepStrictEqual(parseArgs([]), { dryRun: false, debug: false, singleTenant: null });
  assert.deepStrictEqual(
    parseArgs(['--dry-run', '--tenant', 'gnghcm', '--debug']),
    { dryRun: true, debug: true, singleTenant: 'gnghcm' },
  );
  assert.throws(() => parseArgs(['--tenant']), /--tenant requires a value/);
  assert.throws(() => parseArgs(['--tenant', '--debug']), /--tenant requires a value/);
});

test('parseArgs honors --tenant=value instead of scanning every board', () => {
  // indexOf('--tenant') cannot see the `=` form: the value was silently
  // dropped, singleTenant came back null, and the run scanned every board.
  assert.deepStrictEqual(parseArgs(['--tenant=gnghcm']), { dryRun: false, debug: false, singleTenant: 'gnghcm' });
  assert.deepStrictEqual(
    parseArgs(['--dry-run', '--tenant=roots', '--debug']),
    { dryRun: true, debug: true, singleTenant: 'roots' },
  );
  assert.throws(() => parseArgs(['--tenant=']), /--tenant requires a value/);
  assert.throws(() => parseArgs(['--tenant=--debug']), /--tenant requires a value/);
});

test('every --tenant is checked, so a bad later one is not hidden by the first', () => {
  for (const argv of [
    ['--tenant', 'a', '--tenant'],
    ['--tenant=a', '--tenant'],
    ['--tenant', 'a', '--tenant', '--debug'],
    ['--tenant=a', '--tenant='],
    ['--tenant=a', '--tenant=--debug'],
  ]) {
    assert.throws(() => parseArgs(argv), /--tenant requires a value/, argv.join(' '));
  }
  assert.throws(() => parseArgs(['--tenant', 'a', '--tenant=b']), /more than once with different values/);
  // The same tenant twice is harmless, and one flag still works in either form.
  assert.strictEqual(parseArgs(['--tenant', 'a', '--tenant=a']).singleTenant, 'a');
  assert.strictEqual(parseArgs(['--tenant', 'a', '--debug']).singleTenant, 'a');
});

test('the CLI accepts --tenant=value past flag validation', () => {
  // End to end: validateFlags runs before main(), and rejected every `=` form of a
  // flag it was not told takes a value. An empty value never reaches a scan, and
  // must be reported by parseArgs(), not as an unrecognized flag.
  const script = fileURLToPath(new URL('../scan-dayforce.mjs', import.meta.url));
  for (const arg of ['--tenant=', '--tenant=--debug']) {
    const result = spawnSync(process.execPath, [script, arg], { encoding: 'utf8' });
    assert.strictEqual(result.status, 1, describeSpawn(result));
    assert.doesNotMatch(result.stderr, /unrecognized flag/, describeSpawn(result));
    assert.match(result.stderr, /--tenant requires a value/, describeSpawn(result));
  }
  const unknown = spawnSync(process.execPath, [script, '--tenant=x', '--bogus'], { encoding: 'utf8' });
  assert.strictEqual(unknown.status, 1, describeSpawn(unknown));
  assert.match(unknown.stderr, /unrecognized flag\(s\): --bogus/, describeSpawn(unknown));
});

test('validateTenant/validateBoardCode — alphanumeric + _/- only', () => {
  assert.strictEqual(validateTenant('gnghcm'), true);
  assert.strictEqual(validateTenant('first-national'), true);
  assert.strictEqual(validateTenant('life_labs'), true);
  assert.strictEqual(validateTenant(''), false);
  assert.strictEqual(validateTenant('gng hcm'), false); // space
  assert.strictEqual(validateTenant('gng/hcm'), false); // path separator — SSRF-shaped
  assert.strictEqual(validateTenant('../etc'), false);
  assert.strictEqual(validateTenant(null), false);
  assert.strictEqual(validateTenant(123), false);

  assert.strictEqual(validateBoardCode('CANDIDATEPORTAL'), true);
  assert.strictEqual(validateBoardCode('candidate.portal'), false); // dot not allowed
  assert.strictEqual(validateBoardCode('a?b=c'), false);
});

test('validateCulture — xx-XX shape only', () => {
  assert.strictEqual(validateCulture('en-US'), true);
  assert.strictEqual(validateCulture('fr-CA'), true);
  assert.strictEqual(validateCulture('en-us'), false); // wrong case
  assert.strictEqual(validateCulture('en'), false);
  assert.strictEqual(validateCulture('english-US'), false);
  assert.strictEqual(validateCulture(''), false);
});

test('validateJobBoardId/validateJobPostingId — decimal integers only', () => {
  assert.strictEqual(validateJobBoardId('1'), true);
  assert.strictEqual(validateJobBoardId('42'), true);
  assert.strictEqual(validateJobBoardId('1a'), false);
  assert.strictEqual(validateJobBoardId('-1'), false);
  assert.strictEqual(validateJobBoardId(''), false);

  assert.strictEqual(validateJobPostingId('9001'), true);
  assert.strictEqual(validateJobPostingId(9001), true); // numbers coerce
  assert.strictEqual(validateJobPostingId('9001; DROP'), false);
  assert.strictEqual(validateJobPostingId(undefined), false);
});

test('normalizeBoardEntry — fills defaults, rejects malformed entries without throwing', () => {
  assert.deepStrictEqual(
    normalizeBoardEntry({ name: 'Give & Go Prepared Foods', tenant: 'gnghcm' }),
    { name: 'Give & Go Prepared Foods', tenant: 'gnghcm', board: 'CANDIDATEPORTAL', culture: 'en-US', jobBoardId: '1' }
  );
  assert.deepStrictEqual(
    normalizeBoardEntry({ name: 'Roots Canada', tenant: 'roots', board: 'CAREERS', culture: 'en-CA', jobBoardId: 2 }),
    { name: 'Roots Canada', tenant: 'roots', board: 'CAREERS', culture: 'en-CA', jobBoardId: '2' }
  );
  assert.strictEqual(normalizeBoardEntry({ tenant: 'gnghcm' }), null);
  assert.strictEqual(normalizeBoardEntry({ name: 'Company', tenant: 'bad tenant' }), null);
  assert.strictEqual(normalizeBoardEntry({ name: 'Company', tenant: 'ok', culture: 'not-a-culture' }), null);
  assert.strictEqual(normalizeBoardEntry({}), null);
  assert.strictEqual(normalizeBoardEntry(null), null);
  assert.strictEqual(normalizeBoardEntry('gnghcm'), null);
});

test('scanBoard applies all list-level description gates before detail fetch and emits the human company name', async () => {
  const rows = [
    { jobPostingId: 1, jobTitle: 'Keep &amp; Acquire', jobDescription: 'keep', postingLocations: [{ formattedAddress: 'Toronto, ON' }] },
    { jobPostingId: 2, jobTitle: 'Content blocked', jobDescription: 'blocked-content', postingLocations: [{ formattedAddress: 'Toronto, ON' }] },
    { jobPostingId: 3, jobTitle: 'Country blocked', jobDescription: 'blocked-country', postingLocations: [{ formattedAddress: 'Toronto, ON' }] },
    { jobPostingId: 4, jobTitle: 'Visa blocked', jobDescription: 'blocked-visa', postingLocations: [{ formattedAddress: 'Toronto, ON' }] },
  ];
  const detailIds = [];
  const response = (json, status = 200) => ({
    ok: () => status >= 200 && status < 300,
    status: () => status,
    json: async () => json,
  });
  const page = {
    goto: async () => {},
    url: () => 'https://jobs.dayforcehcm.com/en-US/tenant/CANDIDATEPORTAL',
    title: async () => 'Careers',
    locator: () => ({ count: async () => 0 }),
    request: {
      post: async (url, options) => {
        assert.strictEqual(options.maxRedirects, 0);
        return response({ jobPostings: rows, offset: 0, count: rows.length, maxCount: rows.length });
      },
      get: async (url, options) => {
        assert.strictEqual(options.maxRedirects, 0);
        if (String(url).endsWith('/api/auth/csrf')) return response({ csrfToken: 'token' });
        const id = String(url).split('/').at(-1);
        detailIds.push(id);
        return response({ jobTitle: 'Keep &amp; Acquire', jobPostingContent: { jobDescription: 'full detail' } });
      },
    },
  };
  const result = await scanBoard(
    page,
    { name: 'Human Company', tenant: 'tenant', board: 'CANDIDATEPORTAL', culture: 'en-US', jobBoardId: '1' },
    {
      titleFilter: () => true,
      locationFilter: () => true,
      contentFilter: (description) => description !== 'blocked-content',
      countryEligibilityFilter: (description) => description !== 'blocked-country',
      visaFilter: (description) => description !== 'blocked-visa',
      matchedTitleKeywords: () => [],
    },
  );

  assert.deepStrictEqual(detailIds, ['1']);
  assert.strictEqual(result.found.length, 1);
  assert.strictEqual(result.found[0].company, 'Human Company');
  assert.strictEqual(result.found[0].title, 'Keep & Acquire');
  assert.strictEqual(result.contentSkipped.length, 1);
  assert.strictEqual(result.countryEligibilitySkipped.length, 1);
  assert.strictEqual(result.visaSkipped.length, 1);
});

// ── Interactive challenge (No bypass, #4675) ─────────────────────────

const BOARD = { name: 'Human Company', tenant: 'tenant', board: 'CANDIDATEPORTAL', culture: 'en-US', jobBoardId: '1' };

/**
 * Stub page whose board URL settles on `title`, with `selectors` present as
 * plain elements and `widgets` as { selector: [{ visible, token }] } — a
 * captcha widget's visibility and the answer it has filled in, if any.
 * Records every API request so a test can assert none were made.
 */
function stubPage({ title = 'Careers', selectors = [], widgets = {}, searchStatus = 200 } = {}) {
  const requests = [];
  const response = (json, status = 200) => ({
    ok: () => status >= 200 && status < 300,
    status: () => status,
    json: async () => json,
  });
  return {
    requests,
    goto: async () => response(null),
    url: () => 'https://jobs.dayforcehcm.com/en-US/tenant/CANDIDATEPORTAL',
    title: async () => title,
    locator: (selector) => {
      const items = widgets[selector] ?? (selectors.includes(selector) ? [{ visible: true, token: '' }] : []);
      return {
        count: async () => items.length,
        nth: (i) => ({
          isVisible: async () => items[i].visible,
          evaluate: async () => items[i].token,
        }),
      };
    },
    request: {
      get: async (url) => {
        requests.push(['GET', url]);
        return response({ csrfToken: 'token' });
      },
      post: async (url) => {
        requests.push(['POST', url]);
        return response({ jobPostings: [], offset: 0, count: 0, maxCount: 0 }, searchStatus);
      },
    },
  };
}

/** Fake chromium.launch() that hands out `pages` in order and counts launches. */
function stubLaunch(pages) {
  const launch = async () => {
    launch.count++;
    const page = pages[Math.min(launch.count - 1, pages.length - 1)];
    return {
      newContext: async () => ({ newPage: async () => page, close: async () => {} }),
      close: async () => {},
    };
  };
  launch.count = 0;
  return launch;
}

test('detectChallenge — flags challenge titles and interstitial markup, passes a normal board', async () => {
  assert.strictEqual(await detectChallenge(stubPage()), null);
  assert.match(await detectChallenge(stubPage({ title: 'Just a moment...' })), /title "Just a moment\.\.\."/);
  assert.match(await detectChallenge(stubPage({ title: 'Attention Required! | Cloudflare' })), /title/);
  assert.match(await detectChallenge(stubPage({ selectors: ['#challenge-form'] })), /element #challenge-form/);
  assert.match(await detectChallenge(stubPage({ selectors: ['#challenge-stage'] })), /element #challenge-stage/);
});

test('detectChallenge — an embedded widget counts only while visible and unsolved', async () => {
  // Visible and waiting for an answer: that blocks the page.
  assert.match(
    await detectChallenge(stubPage({ widgets: { '.cf-turnstile': [{ visible: true, token: '' }] } })),
    /unsolved \.cf-turnstile widget/,
  );
  assert.match(
    await detectChallenge(stubPage({ widgets: { '.h-captcha': [{ visible: true, token: '' }] } })),
    /unsolved \.h-captcha widget/,
  );
  // Invisible / non-interactive Turnstile: not a challenge.
  assert.strictEqual(
    await detectChallenge(stubPage({ widgets: { '.cf-turnstile': [{ visible: false, token: '' }] } })),
    null,
  );
  // Already solved — the widget stays on the page with its token filled in.
  assert.strictEqual(
    await detectChallenge(stubPage({ widgets: { '.cf-turnstile': [{ visible: true, token: '0.abc123' }] } })),
    null,
  );
  assert.strictEqual(
    await detectChallenge(stubPage({ widgets: { '.h-captcha': [{ visible: true, token: 'P1_abc' }] } })),
    null,
  );
  // One solved widget doesn't hide a second, unsolved one.
  assert.match(
    await detectChallenge(stubPage({ widgets: { '.cf-turnstile': [
      { visible: true, token: '0.abc123' },
      { visible: true, token: '' },
    ] } })),
    /unsolved \.cf-turnstile widget/,
  );
});

test('scanBoard throws DayforceChallengeError on a challenge page and makes no API request', async () => {
  const page = stubPage({ title: 'Just a moment...', selectors: ['#challenge-form'] });
  await assert.rejects(
    () => scanBoard(page, BOARD),
    (err) => {
      assert.ok(err instanceof DayforceChallengeError);
      assert.strictEqual(err.name, 'DayforceChallengeError');
      assert.strictEqual(err.retriable, false);
      assert.strictEqual(err.tenant, 'tenant');
      assert.match(err.message, /tenant\/CANDIDATEPORTAL is behind an interactive challenge/);
      assert.match(err.message, /skipped, not retried/);
      return true;
    },
  );
  assert.deepStrictEqual(page.requests, [], 'never touches the CSRF/search API behind a challenge');
});

test('scanBoard reports a challenge even when goto times out waiting for networkidle', async () => {
  // A real challenge page keeps polling, so networkidle never fires.
  const timeout = new Error('page.goto: Timeout 30000ms exceeded.');
  const page = stubPage({ title: 'Just a moment...' });
  page.goto = async () => { throw timeout; };
  await assert.rejects(() => scanBoard(page, BOARD), DayforceChallengeError);
  assert.deepStrictEqual(page.requests, []);

  // A timeout on a page that is not a challenge keeps its original error.
  const plain = stubPage();
  plain.goto = async () => { throw timeout; };
  await assert.rejects(() => scanBoard(plain, BOARD), (err) => err === timeout);
});

test('scanBoardWithRetry — a challenge is reported once and never retried', async () => {
  const launch = stubLaunch([stubPage({ title: 'Just a moment...' })]);
  const { result, error } = await scanBoardWithRetry(BOARD, {}, { launch, retryDelayMs: 0 });
  assert.strictEqual(result, null);
  assert.ok(error instanceof DayforceChallengeError);
  assert.strictEqual(launch.count, 1);
});

test('scanBoardWithRetry — a plain 403 still gets one fresh-session retry', async () => {
  const launch = stubLaunch([stubPage({ searchStatus: 403 }), stubPage()]);
  const { result, error } = await scanBoardWithRetry(BOARD, {}, { launch, retryDelayMs: 0 });
  assert.strictEqual(error, null);
  assert.strictEqual(result.totalFound, 0);
  assert.strictEqual(launch.count, 2);
});

test('scanBoardWithRetry — a 403 on both attempts surfaces the generic error, not a challenge', async () => {
  const launch = stubLaunch([stubPage({ searchStatus: 403 })]);
  const { result, error } = await scanBoardWithRetry(BOARD, {}, { launch, retryDelayMs: 0 });
  assert.strictEqual(result, null);
  assert.ok(!(error instanceof DayforceChallengeError));
  assert.match(error.message, /search HTTP 403/);
  assert.strictEqual(launch.count, 2);
});

test('scanBoardWithRetry — a browser startup failure is returned for the board, not thrown', async () => {
  const boom = new Error('browserType.launch: Executable does not exist');
  const { result, error } = await scanBoardWithRetry(BOARD, {}, {
    launch: async () => { throw boom; },
    retryDelayMs: 0,
  });
  assert.strictEqual(result, null);
  assert.strictEqual(error, boom);
});

test('scanBoardWithRetry — closes the browser it opened when context setup fails', async () => {
  const boom = new Error('newContext failed');
  let browserClosed = false;
  const { result, error } = await scanBoardWithRetry(BOARD, {}, {
    launch: async () => ({
      newContext: async () => { throw boom; },
      close: async () => { browserClosed = true; },
    }),
    retryDelayMs: 0,
  });
  assert.strictEqual(result, null);
  assert.strictEqual(error, boom, 'the original error is kept');
  assert.strictEqual(browserClosed, true);
});

test('assertDayforceUrl — pins to https://jobs.dayforcehcm.com exactly', () => {
  assert.doesNotThrow(() => assertDayforceUrl(`https://${ALLOWED_HOST}/en-US/gnghcm/CANDIDATEPORTAL`));
  assert.throws(() => assertDayforceUrl('https://evil.example.com/en-US/gnghcm/CANDIDATEPORTAL'));
  assert.throws(() => assertDayforceUrl('https://jobs.dayforcehcm.com.evil.com/x'));
  assert.throws(() => assertDayforceUrl('http://jobs.dayforcehcm.com/x')); // must be https
});

test('URL builders produce the documented shapes and reject invalid interpolation targets indirectly via assertDayforceUrl', () => {
  assert.strictEqual(
    buildBoardUrl('en-US', 'gnghcm', 'CANDIDATEPORTAL'),
    'https://jobs.dayforcehcm.com/en-US/gnghcm/CANDIDATEPORTAL'
  );
  assert.strictEqual(
    buildJobUrl('en-US', 'gnghcm', 'CANDIDATEPORTAL', 12345),
    'https://jobs.dayforcehcm.com/en-US/gnghcm/CANDIDATEPORTAL/jobs/12345'
  );
  assert.strictEqual(buildCsrfUrl(), 'https://jobs.dayforcehcm.com/api/auth/csrf');
  assert.strictEqual(
    buildSearchUrl('gnghcm'),
    'https://jobs.dayforcehcm.com/api/geo/gnghcm/jobposting/search'
  );
  assert.strictEqual(
    buildDetailUrl('gnghcm', 'en-US', '1', '12345'),
    'https://jobs.dayforcehcm.com/api/geo/gnghcm/jobposting/gnghcm/en-US/1/12345'
  );
});

test('nextPaginationStart — advances by returned offset+count, stops correctly', () => {
  // Mid-board: more pages to go.
  assert.strictEqual(nextPaginationStart(0, 25, 60), 25);
  assert.strictEqual(nextPaginationStart(25, 25, 60), 50);
  // Exactly exhausted.
  assert.strictEqual(nextPaginationStart(50, 10, 60), null);
  // Short/empty page — stop even if maxCount claims more (server truth wins).
  assert.strictEqual(nextPaginationStart(50, 0, 60), null);
  // Single-page board.
  assert.strictEqual(nextPaginationStart(0, 12, 12), null);
  // Malformed numeric fields never produce an infinite loop.
  assert.strictEqual(nextPaginationStart(NaN, 25, 60), null);
  assert.strictEqual(nextPaginationStart(0, NaN, 60), null);
  assert.strictEqual(nextPaginationStart(0, 25, NaN), null);
});

test('joinLocations — prefers formattedAddress, falls back to city/state/country, joins multiple', () => {
  assert.strictEqual(joinLocations(undefined), '');
  assert.strictEqual(joinLocations([]), '');
  assert.strictEqual(
    joinLocations([{ formattedAddress: 'Toronto, ON, Canada' }]),
    'Toronto, ON, Canada'
  );
  assert.strictEqual(
    joinLocations([{ cityName: 'Toronto', stateCode: 'ON', isoCountryCode: 'CA' }]),
    'Toronto, ON, CA'
  );
  // Per-location empty fields (not just board-wide) are tolerated.
  assert.strictEqual(
    joinLocations([{ cityName: 'Remote' }]),
    'Remote'
  );
  assert.strictEqual(
    joinLocations([
      { formattedAddress: 'Toronto, ON, Canada' },
      { cityName: 'Vancouver', stateCode: 'BC', isoCountryCode: 'CA' },
    ]),
    'Toronto, ON, Canada | Vancouver, BC, CA'
  );
  // A location object with nothing usable drops out rather than emitting ''.
  assert.strictEqual(joinLocations([{}, { formattedAddress: 'Ottawa, ON' }]), 'Ottawa, ON');
});

test('buildJobDescriptionText — header/body/footer concatenation with any piece legitimately empty', () => {
  assert.strictEqual(buildJobDescriptionText(undefined), '');
  assert.strictEqual(buildJobDescriptionText({}), '');
  assert.strictEqual(
    buildJobDescriptionText({ jobDescriptionHeader: '', jobDescription: '<p>Body only</p>', jobDescriptionFooter: '' }),
    'Body only'
  );
  assert.strictEqual(
    buildJobDescriptionText({
      jobDescriptionHeader: '<h1>Header</h1>',
      jobDescription: '<p>Body &amp; more</p>',
      jobDescriptionFooter: '<p>Footer</p>',
    }),
    'Header Body & more Footer'
  );
  // Only footer present.
  assert.strictEqual(
    buildJobDescriptionText({ jobDescriptionFooter: 'Equal opportunity employer.' }),
    'Equal opportunity employer.'
  );
});

// ── Per-entry title_filter (#7244 for dayforce_boards) ───────────────

test('normalizeBoardEntry keeps an entry title_filter object and drops other shapes', () => {
  const filter = { positive: ['Project Coordinator'], negative: ['Director'] };
  assert.deepStrictEqual(
    normalizeBoardEntry({ name: 'Example Health', tenant: 'examplehealth', title_filter: filter }).title_filter,
    filter,
  );
  assert.strictEqual('title_filter' in normalizeBoardEntry({ name: 'Example Health', tenant: 'examplehealth' }), false);
  for (const bad of ['Project Coordinator', ['Project Coordinator'], null, 7]) {
    assert.strictEqual('title_filter' in normalizeBoardEntry({ name: 'Example Health', tenant: 'examplehealth', title_filter: bad }), false);
  }
});

test('loadConfig gives a board with its own title_filter its own title decision', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dayforce-entry-filter-'));
  const portals = join(dir, 'portals.yml');
  writeFileSync(portals, [
    'title_filter:',
    '  positive: ["Project Manager"]',
    '  negative: ["Associate"]',
    'dayforce_boards:',
    '  - name: Plain Co',
    '    tenant: plainco',
    '  - name: Example Health',
    '    tenant: examplehealth',
    '    title_filter:',
    '      positive: ["Project Coordinator", "Associate Project Manager"]',
    '      negative: ["Director"]',
    '  - name: Negatives Only Co',
    '    tenant: negonly',
    '    title_filter:',
    '      negative: ["Contract"]',
    '',
  ].join('\n'));
  // The scanner reads blacklist.md under the data root at import, so the load
  // runs in a child with its own root and never sees the developer's data.
  const probe = [
    "import { loadConfig } from " + JSON.stringify(new URL('../scan-dayforce.mjs', import.meta.url).href) + ";",
    "const { boards, filtersForBoard } = loadConfig(process.argv.at(-1));",
    "const by = Object.fromEntries(boards.map(b => [b.tenant, filtersForBoard(b)]));",
    "const titles = ['Project Manager', 'Project Coordinator', 'Associate Project Manager', 'Director, Project Coordinator', 'Contract Project Manager'];",
    "const out = {};",
    "for (const [t, f] of Object.entries(by)) out[t] = { gates: Object.fromEntries(titles.map(x => [x, f.titleGate(x)])), kw: f.matchedTitleKeywords('Project Coordinator') };",
    "console.log(JSON.stringify(out));",
  ].join('\n');
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', probe, portals], {
    encoding: 'utf8',
    env: { ...process.env, CAREER_OPS_ROOT: dir },
  });
  assert.ok(!exitedNonZero(r) && r.status === 0, describeSpawn(r, 'loadConfig probe'));
  const byTenant = JSON.parse(r.stdout.trim().split('\n').pop());
  const gate = (tenant, title) => byTenant[tenant].gates[title];

  assert.strictEqual(gate('plainco', 'Project Manager'), 'match');
  assert.strictEqual(gate('plainco', 'Project Coordinator'), 'reject');
  assert.strictEqual(gate('plainco', 'Associate Project Manager'), 'reject');

  assert.strictEqual(gate('examplehealth', 'Project Coordinator'), 'match');
  assert.strictEqual(gate('examplehealth', 'Associate Project Manager'), 'match');
  assert.strictEqual(gate('examplehealth', 'Project Manager'), 'reject');
  assert.strictEqual(gate('examplehealth', 'Director, Project Coordinator'), 'reject');
  assert.deepStrictEqual(byTenant.examplehealth.kw, ['Project Coordinator']);

  // An entry block with no positives keeps the global positives.
  assert.strictEqual(gate('negonly', 'Project Manager'), 'match');
  assert.strictEqual(gate('negonly', 'Contract Project Manager'), 'reject');
  assert.strictEqual(gate('negonly', 'Associate Project Manager'), 'match');
});

test('foldBoardResult: one board rejecting a posting never blocks a later board that accepts it', () => {
  const url = 'https://jobs.dayforcehcm.com/en-US/acme/CANDIDATEPORTAL/jobs/1';
  const empty = () => ({ titleSkipped: [], locationSkipped: [], contentSkipped: [], countryEligibilitySkipped: [], visaSkipped: [], found: [] });
  for (const kind of ['contentSkipped', 'titleSkipped']) {
    const acc = { seen: new Set(), titleSkipped: [], locationSkipped: [], contentSkipped: [], countryEligibilitySkipped: [], visaSkipped: [], dupeSkipped: [], newOffers: [] };
    foldBoardResult({ ...empty(), [kind]: [{ url, title: 'Platform Lead' }] }, 'Board A', acc);
    foldBoardResult({ ...empty(), found: [{ url, title: 'Platform Lead' }] }, 'Board B', acc);
    assert.strictEqual(acc.newOffers.length, 1, `${kind}: the accepting board's offer is admitted`);
    assert.strictEqual(acc.dupeSkipped.length, 0, `${kind}: the offer is not a duplicate`);
    assert.strictEqual(acc[kind].length, 0, `${kind}: an admitted posting is not also recorded as skipped`);
  }
});

test('foldBoardResult: a posting rejected by every board stays skipped, and two admissions still dedup', () => {
  const url = 'https://jobs.dayforcehcm.com/en-US/acme/CANDIDATEPORTAL/jobs/2';
  const empty = () => ({ titleSkipped: [], locationSkipped: [], contentSkipped: [], countryEligibilitySkipped: [], visaSkipped: [], found: [] });
  const acc = { seen: new Set(), titleSkipped: [], locationSkipped: [], contentSkipped: [], countryEligibilitySkipped: [], visaSkipped: [], dupeSkipped: [], newOffers: [] };
  foldBoardResult({ ...empty(), contentSkipped: [{ url }] }, 'Board A', acc);
  assert.strictEqual(acc.contentSkipped.length, 1);
  foldBoardResult({ ...empty(), found: [{ url: `${url}-b` }] }, 'Board A', acc);
  foldBoardResult({ ...empty(), found: [{ url: `${url}-b` }] }, 'Board B', acc);
  assert.strictEqual(acc.newOffers.length, 1);
  assert.strictEqual(acc.dupeSkipped.length, 1);
});

test('foldBoardResult: a later board skipping a posting an earlier board admitted records no skip', () => {
  const url = 'https://jobs.dayforcehcm.com/en-US/acme/CANDIDATEPORTAL/jobs/3';
  const other = 'https://jobs.dayforcehcm.com/en-US/acme/CANDIDATEPORTAL/jobs/4';
  const empty = () => ({ titleSkipped: [], locationSkipped: [], contentSkipped: [], countryEligibilitySkipped: [], visaSkipped: [], found: [] });
  for (const kind of ['titleSkipped', 'locationSkipped', 'contentSkipped', 'countryEligibilitySkipped', 'visaSkipped']) {
    const acc = { seen: new Set(), titleSkipped: [], locationSkipped: [], contentSkipped: [], countryEligibilitySkipped: [], visaSkipped: [], dupeSkipped: [], newOffers: [] };
    foldBoardResult({ ...empty(), found: [{ url, title: 'Platform Lead' }] }, 'Board A', acc);
    foldBoardResult({ ...empty(), [kind]: [{ url, title: 'Platform Lead' }, { url: other, title: 'Office Clerk' }] }, 'Board B', acc);
    assert.strictEqual(acc.newOffers.length, 1, `${kind}: the first board's offer stays admitted`);
    assert.deepStrictEqual(acc[kind].map((s) => s.url), [other], `${kind}: only the posting no board admitted is recorded as skipped`);
  }
});

test('foldBoardResult: a passing duplicate counts as admitted for skips from either board order', () => {
  const url = 'https://jobs.dayforcehcm.com/en-US/acme/CANDIDATEPORTAL/jobs/5';
  const empty = () => ({ titleSkipped: [], locationSkipped: [], contentSkipped: [], countryEligibilitySkipped: [], visaSkipped: [], found: [] });
  const fresh = () => ({ seen: new Set([seenJobKey(url)]), titleSkipped: [], locationSkipped: [], contentSkipped: [], countryEligibilitySkipped: [], visaSkipped: [], dupeSkipped: [], newOffers: [] });
  const later = fresh();
  foldBoardResult({ ...empty(), found: [{ url }] }, 'Board A', later);
  foldBoardResult({ ...empty(), titleSkipped: [{ url }] }, 'Board B', later);
  assert.strictEqual(later.dupeSkipped.length, 1);
  assert.strictEqual(later.titleSkipped.length, 0, 'a skip after a passing duplicate is not recorded');
  const earlier = fresh();
  foldBoardResult({ ...empty(), titleSkipped: [{ url }] }, 'Board A', earlier);
  foldBoardResult({ ...empty(), found: [{ url }] }, 'Board B', earlier);
  assert.strictEqual(earlier.titleSkipped.length, 0, 'a skip before a passing duplicate is removed');
});
