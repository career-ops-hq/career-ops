// tests/openrouter-fetch-api-path.test.mjs — openrouter-runner's ATS API path
// returns what fetch-jd.mjs would: the posting title ahead of the text, with the
// text fetched under the runner's own 16,000-char cap.
//
// The normalizers keep `title` apart from `text`, and a description need not
// repeat it, so the runner dropped the title from the model input and the
// archive. fetchJdViaKnownApi also defaults to a 12,000-char cap, so the
// runner's 16,000 slice never reached the last 4,000 chars of a long posting.
//
// Run:  node --test tests/openrouter-fetch-api-path.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchJobPage } from '../openrouter-runner.mjs';
import { normalizeSmartRecruitersJob, normalizeWorkdayJob } from '../browser-extract.mjs';
import { setHostResolver } from '../liveness-browser.mjs';

const URL_ = 'https://boards.greenhouse.io/acme/jobs/48213';

const TEXT = [
  'You will own the internal deploy pipeline across three regions, review infrastructure changes,',
  'and mentor two engineers. We are looking for five or more years of experience running',
  'production systems on Kubernetes, solid Go or Rust, and a habit of writing things down.',
  'The role is remote within Europe and reports to the Head of Infrastructure. Apply now.',
].join(' ');

test('the API title leads the returned content', async () => {
  const content = await fetchJobPage(URL_, {
    fetchApi: async () => ({ url: URL_, title: 'Senior Platform Engineer', text: TEXT, ats: 'greenhouse' }),
  });
  assert.equal(content, `Senior Platform Engineer\n\n${TEXT}`);
});

test('a posting without a title returns the text alone', async () => {
  const content = await fetchJobPage(URL_, {
    fetchApi: async () => ({ url: URL_, title: '', text: TEXT, ats: 'greenhouse' }),
  });
  assert.equal(content, TEXT);
});

test('the API fetcher is asked for the runner cap, and the result stays within it', async () => {
  let askedFor;
  const long = (TEXT + ' ').repeat(200); // far over 16,000
  const content = await fetchJobPage(URL_, {
    fetchApi: async (_url, cap) => {
      askedFor = cap;
      return { url: URL_, title: 'Senior Platform Engineer', text: long, ats: 'greenhouse' };
    },
  });
  assert.equal(askedFor, 16_000);
  assert.equal(content.length, 16_000);
  assert.ok(content.startsWith('Senior Platform Engineer\n\n'));
});

// A closed posting keeps its closure: the ATS text carries "Applications
// closed", and the runner stops on that verdict instead of reading the page,
// which would lose it. fetch is stubbed to fail, and the URLs are .invalid hosts,
// so with the fix missing the page read fails fast and no real site is reached.
const CLOSED_JD = (TEXT + ' ').repeat(12);

async function rejectsClosed(url, apiResult) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (u) => { throw new Error(`unexpected network call: ${u}`); };
  try {
    await assert.rejects(
      fetchJobPage(url, { fetchApi: async () => apiResult }),
      /No job description to evaluate at .*expired/,
    );
  } finally {
    globalThis.fetch = realFetch;
  }
}

test('a closed Workday posting is rejected instead of read in the browser', async () => {
  const url = 'https://workday.example.invalid/Careers/job/Engineer_R1';
  const wd = normalizeWorkdayJob({ jobPostingInfo: { title: 'Engineer', jobDescription: `<p>${CLOSED_JD}</p>`, canApply: false } }, url);
  await rejectsClosed(url, { ...wd, ats: 'workday' });
});

test('an inactive SmartRecruiters posting is rejected instead of read in the browser', async () => {
  const url = 'https://smartrecruiters.example.invalid/acme/744000151772990-engineer';
  const sr = normalizeSmartRecruitersJob({
    name: 'Engineer',
    active: false,
    jobAd: { sections: { jobDescription: { title: 'Job Description', text: `<p>${CLOSED_JD}</p>` } } },
  }, url);
  await rejectsClosed(url, { ...sr, ats: 'smartrecruiters' });
});

// CodeRabbit on #8956: the plain-fetch path flattened the page before the
// liveness check, so a vendor name in one block and a denial word in the next
// landed on the same line and a live posting read as a DataDome wall. The check
// now sees the page with its line structure, and the text handed back is still
// flattened.
const PADDING = 'This page is protected by security software. If you are a visitor of this '
  + 'website, please complete the verification below to continue. Your support ID is 12345678 '
  + 'and the incident was logged automatically for the site owner to review later today.';
const ADJACENT_LINES_HTML = `<html><body>
<p>Our edge stack: DataDome</p>
<p>Access Denied error investigation is part of the on-call rotation.</p>
<p>${PADDING} ${PADDING}</p>
<p>Apply for this job</p>
</body></html>`;
const WALL_HTML = `<html><body>
<p>Access Denied. This page is protected by DataDome.</p>
<p>${PADDING} ${PADDING}</p>
</body></html>`;

async function fetchedPage(html) {
  const url = 'https://jobs.example.invalid/acme/1234';
  const realFetch = globalThis.fetch;
  const hadNoPlaywright = process.env.CAREER_OPS_NO_PLAYWRIGHT;
  process.env.CAREER_OPS_NO_PLAYWRIGHT = '1';
  // The plain path runs the egress guard on the URL before it fetches, and the
  // guard resolves the host: the synthetic name only passed because the real
  // resolver returned nothing for it, which made the test depend on the
  // machine's DNS. Stub the resolver with a public address so the guard's
  // verdict is the same everywhere (CodeRabbit on #8956).
  const restoreResolver = setHostResolver(async () => ['93.184.216.34']);
  globalThis.fetch = async () => new Response(html, { status: 200, headers: { 'content-type': 'text/html' } });
  try {
    return await fetchJobPage(url, { fetchApi: async () => null });
  } finally {
    globalThis.fetch = realFetch;
    restoreResolver();
    if (hadNoPlaywright === undefined) delete process.env.CAREER_OPS_NO_PLAYWRIGHT;
    else process.env.CAREER_OPS_NO_PLAYWRIGHT = hadNoPlaywright;
  }
}

test('the plain-fetch path keeps the lines the liveness check needs', async () => {
  const content = await fetchedPage(ADJACENT_LINES_HTML);
  assert.match(content, /Access Denied error investigation is part of the on-call rotation\./);
  assert.equal(content.includes('\n'), false, 'the returned text is flattened');
});

// CodeRabbit on #8956: a source line break inside one paragraph is not the
// page's own line structure, so it must not split a denial from its vendor name.
test('a source line break inside a paragraph does not hide the wall', async () => {
  const wrapped = `<html><body><p>Access Denied.
This page is protected by DataDome.</p><p>${PADDING} ${PADDING}</p></body></html>`;
  await assert.rejects(fetchedPage(wrapped), /no job description \(bot_challenge/);
});

// CodeRabbit on #8956: a closer that carries whitespace is still a closer. Left
// unmatched, the block stayed open and the rest of the page's source newlines
// became breaks, which split a Sucuri wall across two lines and hid it.
test('a closing pre tag with whitespace still ends the block', async () => {
  const html = `<html><body><pre>notice</pre ><p>Sucuri Website Firewall
- Access Denied</p><p>${PADDING} ${PADDING}</p></body></html>`;
  await assert.rejects(fetchedPage(html), /no job description \(bot_challenge/);
});

// The same closer wrapped at the end of a source line: "</pre" + LF + ">".
test('a closing pre tag wrapped onto its own line still ends the block', async () => {
  const html = `<html><body><pre>notice</pre
><p>Sucuri Website Firewall
- Access Denied</p><p>${PADDING} ${PADDING}</p></body></html>`;
  await assert.rejects(fetchedPage(html), /no job description \(bot_challenge/);
});

test('a DataDome wall whose denial is on the vendor line is still caught', async () => {
  await assert.rejects(fetchedPage(WALL_HTML), /no job description \(bot_challenge/);
});

// CodeRabbit on #8956: the runner's plain-fetch text now keeps rendered line
// breaks, so the normalisation has to tell the page's own breaks from the
// source's wrapping. A <pre> block is rendered with its line breaks, a <br> can
// carry attributes and is still a break, and a clause broken by one of those
// breaks is still one sentence.
const PRE_POSTING_HTML = `<html><body><pre>We use DataDome
Investigate Access Denied errors</pre><p>${PADDING} ${PADDING}</p><p>Apply for this job</p></body></html>`;

test('a <pre> block that names DataDome is a posting, not a wall', async () => {
  const content = await fetchedPage(PRE_POSTING_HTML);
  assert.match(content, /We use DataDome/);
});

const BR_ATTR_POSTING_HTML = '<html><body><p>We use DataDome<br class="line">'
  + 'Verification of identity is required to apply</p>'
  + `<p>${PADDING} ${PADDING}</p><p>Apply for this job</p></body></html>`;

test('a <br> with attributes is a line break, so the posting stays a posting', async () => {
  const content = await fetchedPage(BR_ATTR_POSTING_HTML);
  assert.match(content, /We use DataDome Verification of identity/);
});

const BR_WALL_HTML = `<html><body><p>Access Denied.<br>This page is protected by DataDome.</p>`
  + `<p>${PADDING} ${PADDING}</p></body></html>`;

test('a DataDome wall split by a <br> is still caught', async () => {
  await assert.rejects(fetchedPage(BR_WALL_HTML), /no job description \(bot_challenge/);
});

const UNTIL_BR_HTML = '<html><body><p>Senior Platform Engineer. Applications are accepted until'
  + `<br>the position has been filled.</p><p>${PADDING} ${PADDING}</p><p>Apply for this job</p></body></html>`;

test('a clause broken by a <br> does not read as a closure', async () => {
  const content = await fetchedPage(UNTIL_BR_HTML);
  assert.match(content, /accepted until the position has been filled/);
});

// CodeRabbit on #8956: a lazy <pre>...</pre> match rescans the rest of the body
// from every unclosed opener. 64,000 openers is 384 KB, well inside the
// transport's 10 MiB limit; the single-pass scan is milliseconds, the lazy match
// took seconds on this input.
test('a body full of unclosed <pre> openers is scanned once, not from every opener', async () => {
  const html = '<pre>'.repeat(64_000) + 'Senior Platform Engineer. Apply for this job.';
  const started = performance.now();
  await fetchedPage(html).catch(() => {});
  const ms = performance.now() - started;
  assert.ok(ms < 1_500, `normalizing 64,000 unclosed <pre> openers took ${Math.round(ms)}ms`);
});
