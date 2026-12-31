// tests/archive-posting-non-content.test.mjs — archiveUrl() refuses to save a
// non-content capture (login wall / 404 shell / paywall / JS-required /
// bot-challenge) rather than silently reporting success (#4526) — while a
// real, long posting that merely CARRIES one of those phrases incidentally
// (a sidebar sign-in nudge next to a full JD) is still archived normally,
// since the marker check is gated on the page being short overall.
//
// check-jd-archive.mjs's detectNonContentMarker() already recognizes these
// shapes, but only at AUDIT time — well after a bad capture is already sitting
// in jds/. This exercises the REAL archiveUrl() (no mocking of the detection
// logic itself), driven through a fake Playwright browser/context/page rather
// than a real one: archive-posting.mjs has no dedicated test suite of its own
// anywhere in this repo, precisely because it does real network navigation
// through a real headless browser, and a unit test that launched Chromium
// against a live URL would be flaky, slow, and network-dependent for no
// benefit. The fake page satisfies exactly the Playwright surface
// archiveUrl() calls (goto/url/title/$eval/waitForTimeout/evaluate/pdf) so the
// REAL function logic runs end to end; only the browser layer underneath it
// is faked. CAREER_OPS_ROOT is set to a temp dir BEFORE import, so JDS_DIR
// resolves there instead of the real project's jds/.
//
// Run:  node --test tests/archive-posting-non-content.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'career-ops-archive-nc-'));
process.env.CAREER_OPS_ROOT = tmp;

const { archiveUrl } = await import('../archive-posting.mjs');

function fixturePdf(text) {
  const escaped = text.replace(/[^\x20-\x7e]/g, ' ').replace(/[\\()]/g, '\\$&');
  const lines = escaped.match(/.{1,80}(?:\s|$)|\S{1,80}/g) ?? [''];
  const stream = `BT /F1 10 Tf 12 TL 30 750 Td ${lines.map((line, i) => `${i ? 'T* ' : ''}(${line.trim()}) Tj`).join('\n')} ET`;
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const [i, value] of objects.entries()) { offsets.push(Buffer.byteLength(pdf)); pdf += `${i + 1} 0 obj\n${value}\nendobj\n`; }
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(n => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Root 1 0 R /Size 6 >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(pdf);
}

function makeFakeBrowser({ bodyText, pdfText = bodyText, title = 'Backend Engineer | Acme', h1 = 'Backend Engineer', httpStatus = 200, evaluateRejects = false }) {
  let pdfCalled = false;
  const page = {
    _landedUrl: null,
    async goto(url) { page._landedUrl = url; return { status: () => httpStatus }; },
    url() { return page._landedUrl; },
    async waitForTimeout() {},
    async title() { return title; },
    async $eval(selector) {
      if (selector !== 'h1') throw new Error(`fake page has no selector ${selector}`);
      if (h1 == null) throw new Error('no h1 in fixture');
      return h1;
    },
    // Real Playwright serializes and runs the passed function IN the page.
    // The fake can't execute page-context code, so it just returns the
    // controlled fixture text — testing archiveUrl()'s reaction to the
    // extracted text is the point here, not Playwright's own extraction.
    // evaluateRejects simulates a real extraction failure (the page
    // navigating away, a detached frame, etc.) so the test verifies that
    // archiveUrl() fails closed instead of archiving uninspected content.
    async evaluate() {
      if (evaluateRejects) throw new Error('fake: page.evaluate() failed (simulated extraction failure)');
      return bodyText;
    },
    async emulateMedia({ media }) { assert.equal(media, 'screen'); },
    async pdf() { pdfCalled = true; return fixturePdf(pdfText); },
  };
  const context = {
    async newPage() { return page; },
    async close() {},
    // installEgressGuard() registers a route handler on every real Playwright
    // context; the fake only needs to accept the call, since the guard's own
    // logic (rejectPrivateOrInvalid / validateUrlSecurity) is exercised on the
    // real navigation URL passed to archiveUrl(), not through this handler.
    async route() {},
  };
  const browser = { async newContext() { return context; } };
  return { browser, pdfCalled: () => pdfCalled };
}

const jdsFiles = () => (existsSync(join(tmp, 'jds')) ? readdirSync(join(tmp, 'jds')) : []);

test('a login-wall page is refused, not archived', async () => {
  const { browser, pdfCalled } = makeFakeBrowser({ bodyText: 'Sign in to view this job. Join LinkedIn to see who you know at Acme.' });
  await assert.rejects(
    () => archiveUrl(browser, 'https://boards.greenhouse.io/acme/jobs/1', {}),
    /refusing to archive.*sign-in\/login wall/i,
  );
  assert.equal(pdfCalled(), false, 'a login-wall page must never reach page.pdf()');
  assert.deepEqual(jdsFiles(), [], 'nothing was written to jds/');
});

test('a 404 shell is refused, not archived', async () => {
  const { browser, pdfCalled } = makeFakeBrowser({ bodyText: '404 Not Found — this job posting is no longer available.' });
  await assert.rejects(
    () => archiveUrl(browser, 'https://boards.greenhouse.io/acme/jobs/2', {}),
    /refusing to archive.*404/i,
  );
  assert.equal(pdfCalled(), false);
});

test('an empty rendered page is refused before metadata fallbacks can archive it', async () => {
  const { browser, pdfCalled } = makeFakeBrowser({ bodyText: '   \n\t  ' });
  await assert.rejects(
    () => archiveUrl(browser, 'https://boards.greenhouse.io/acme/jobs/empty', {}),
    /refusing to archive.*no visible text/i,
  );
  assert.equal(pdfCalled(), false, 'an empty page must never reach page.pdf()');
});

test('an HTTP 404 with an unrecognized shell is refused before PDF generation', async () => {
  const { browser, pdfCalled } = makeFakeBrowser({
    bodyText: 'This page is unavailable.',
    httpStatus: 404,
  });
  await assert.rejects(
    () => archiveUrl(browser, 'https://boards.greenhouse.io/acme/jobs/missing', {}),
    /refusing to archive.*HTTP 404/i,
  );
  assert.equal(pdfCalled(), false, 'an unrecognized 404 shell must never reach page.pdf()');
});

test('a real posting is archived normally (control)', async () => {
  const { browser, pdfCalled } = makeFakeBrowser({
    bodyText: 'We are looking for a Senior Backend Engineer to join our platform team and own the checkout service end to end. Requirements: 5+ years experience.',
  });
  const result = await archiveUrl(browser, 'https://boards.greenhouse.io/acme/jobs/3', {});
  assert.equal(pdfCalled(), true, 'a real posting must still be captured');
  assert.match(result.filename, /\.pdf$/);
  assert.ok(jdsFiles().includes(result.filename), 'the file was actually written to jds/');
});

// Akamai denial captured from a live posting; the employer URL and reference
// are replaced, while the error wording and title-in-URL failure are retained.
const ACCESS_DENIED_BODY = `Access Denied
You don't have permission to access "https://careers.acme.example/jobs/backend-engineer" on this server.
Reference #18.redacted
https://errors.edgesuite.net/18.redacted`;

for (const httpStatus of [403, 200]) {
  test(`an Akamai Access Denied page with HTTP ${httpStatus} is refused before rendering`, async () => {
    const before = jdsFiles();
    const { browser, pdfCalled } = makeFakeBrowser({
      bodyText: ACCESS_DENIED_BODY, title: 'Access Denied', h1: 'Access Denied', httpStatus,
    });
    await assert.rejects(
      () => archiveUrl(browser, 'https://careers.acme.example/jobs/backend-engineer', { role: 'Backend Engineer' }),
      /refusing to archive.*access.denied/i,
    );
    assert.equal(pdfCalled(), false);
    assert.deepEqual(jdsFiles(), before, 'a denial must not create a capture');
  });
}

test('a real posting discussing access-denied errors is still archived', async () => {
  const bodyText = 'Backend Engineer at Acme. Investigate Access Denied errors and improve permission checks in production services. Requirements: software development, incident diagnosis, and reliable service delivery.';
  const { browser, pdfCalled } = makeFakeBrowser({ bodyText });
  const result = await archiveUrl(browser, 'https://careers.acme.example/jobs/security', { role: 'Backend Engineer' });
  assert.equal(pdfCalled(), true);
  assert.ok(jdsFiles().includes(result.filename));
});

test('a real posting that names the edgesuite error host is still archived', async () => {
  const bodyText = 'Backend Engineer at Acme. You will debug CDN failures that surface as errors.edgesuite.net pages and improve edge caching. Requirements: software development, incident diagnosis, and reliable service delivery.';
  const { browser, pdfCalled } = makeFakeBrowser({ bodyText });
  const result = await archiveUrl(browser, 'https://careers.acme.example/jobs/cdn', { role: 'Backend Engineer' });
  assert.equal(pdfCalled(), true);
  assert.ok(jdsFiles().includes(result.filename));
});

test('a real posting with its own Reference # and the edgesuite host is still archived', async () => {
  const bodyText = 'Backend Engineer. Reference #12345. Monitor errors.edgesuite.net responses and keep edge caching healthy. Requirements: software development, incident diagnosis, and reliable service delivery.';
  const { browser, pdfCalled } = makeFakeBrowser({ bodyText });
  const result = await archiveUrl(browser, 'https://careers.acme.example/jobs/ref', { role: 'Backend Engineer' });
  assert.equal(pdfCalled(), true);
  assert.ok(jdsFiles().includes(result.filename));
});

test('a real posting whose Reference # differs from the edgesuite URL token is still archived', async () => {
  const bodyText = 'Backend Engineer. Reference #12345 https://errors.edgesuite.net/18.abc describes the CDN failures you will debug. Requirements: software development, incident diagnosis, and reliable service delivery.';
  const { browser, pdfCalled } = makeFakeBrowser({ bodyText });
  const result = await archiveUrl(browser, 'https://careers.acme.example/jobs/ref-mismatch', { role: 'Backend Engineer' });
  assert.equal(pdfCalled(), true);
  assert.ok(jdsFiles().includes(result.filename));
});

test('a Workday service interruption is refused before rendering', async () => {
  const { browser, pdfCalled } = makeFakeBrowser({ bodyText: 'English Workday is currently unavailable. We are experiencing a service interruption. Your service will be restored as quickly as possible.' });
  await assert.rejects(() => archiveUrl(browser, 'https://boards.greenhouse.io/acme/jobs/outage', {}), /refusing to archive.*service interruption/i);
  assert.equal(pdfCalled(), false);
});

test('a different posting is refused before rendering when a title was supplied', async () => {
  const { browser, pdfCalled } = makeFakeBrowser({ bodyText: 'Backend Engineer at Acme. Build production services, ship reliable software, and support the platform team.' });
  await assert.rejects(() => archiveUrl(browser, 'https://boards.greenhouse.io/acme/jobs/wrong-role', { role: 'Data Scientist' }), /expected job title/i);
  assert.equal(pdfCalled(), false);
});

test('visible posting text cannot make an empty generated PDF acceptable', async () => {
  const { browser } = makeFakeBrowser({ bodyText: 'Backend Engineer at Acme. We need an experienced engineer to build reliable services and support a distributed platform team. Requirements include production operations and software delivery.', pdfText: '' });
  await assert.rejects(() => archiveUrl(browser, 'https://boards.greenhouse.io/acme/jobs/blank-pdf', {}), /refusing to archive.*PDF.*text/i);
});

test('the generated PDF must retain the posting text seen by Playwright', async () => {
  const { browser } = makeFakeBrowser({ bodyText: 'Backend Engineer at Acme. We need an experienced engineer to build reliable services and support a distributed platform team. Requirements include production operations and software delivery.', pdfText: 'Workday is currently unavailable. We are experiencing a service interruption.' });
  await assert.rejects(() => archiveUrl(browser, 'https://boards.greenhouse.io/acme/jobs/wrong-pdf', {}), /refusing to archive.*PDF/i);
});

test('a real extraction FAILURE (page.evaluate rejects) fails CLOSED — refuses to archive blind', async () => {
  // Fail closed, not open: a rejected evaluate() means the page's actual
  // content is UNKNOWN, not confirmed empty. Coercing that to '' (as an
  // earlier version of this code did) let a page that genuinely couldn't be
  // inspected reach page.pdf() anyway — the exact capture-time gap this
  // whole check exists to close. The error must propagate.
  const { browser, pdfCalled } = makeFakeBrowser({ bodyText: 'unused — evaluate() rejects before returning it', evaluateRejects: true });
  await assert.rejects(
    () => archiveUrl(browser, 'https://boards.greenhouse.io/acme/jobs/4', {}),
    /page\.evaluate\(\) failed/,
  );
  assert.equal(pdfCalled(), false, 'an extraction failure must not reach page.pdf()');
});

test('a bot-challenge (Cloudflare-style) page is refused, not archived', async () => {
  const { browser, pdfCalled } = makeFakeBrowser({ bodyText: 'Checking your browser before accessing acme.com. This process is automatic. Cloudflare Ray ID: 8f2a1b3c4d5e' });
  await assert.rejects(
    () => archiveUrl(browser, 'https://boards.greenhouse.io/acme/jobs/5', {}),
    /refusing to archive.*bot-verification\/challenge/i,
  );
  assert.equal(pdfCalled(), false);
});

test('a bot-challenge page phrased "Verify that you are human" is refused, not archived', async () => {
  // Regression for the "that"-less bot-challenge regex: a real, common
  // Cloudflare-style challenge phrasing inserts "that" between "verify" and
  // "you are human" ("Verify that you are human"), which the original
  // verify(?:ing)? you are (?:a )?human branch did not match.
  const { browser, pdfCalled } = makeFakeBrowser({ bodyText: 'Verify that you are human by completing the action below.' });
  await assert.rejects(
    () => archiveUrl(browser, 'https://boards.greenhouse.io/acme/jobs/7', {}),
    /refusing to archive.*bot-verification\/challenge/i,
  );
  assert.equal(pdfCalled(), false, 'a "Verify that you are human" challenge page must never reach page.pdf()');
});

test('a bot-challenge page phrased "CAPTCHA verification required to continue" is refused, not archived', async () => {
  // A second real challenge phrasing that names the CAPTCHA mechanism
  // directly, matched on the specific phrase (not the bare word "captcha")
  // so a real posting that merely mentions CAPTCHA as a technology (a
  // security-engineering role's requirements, say) is never mistaken for one.
  const { browser, pdfCalled } = makeFakeBrowser({ bodyText: 'CAPTCHA verification required to continue.' });
  await assert.rejects(
    () => archiveUrl(browser, 'https://boards.greenhouse.io/acme/jobs/8', {}),
    /refusing to archive.*bot-verification\/challenge/i,
  );
  assert.equal(pdfCalled(), false, 'a CAPTCHA-challenge page must never reach page.pdf()');
});

test('a PerimeterX/HUMAN denial page is refused, not archived', async () => {
  // A blocked fetch of a retail or ATS page comes back with this page, which
  // clears the length gate on chrome alone (#8755 is the same shape for
  // Akamai). The automation clause is what makes it the page and not prose.
  const bodyText = 'Access to this page has been denied because we believe you are using automation tools to browse this website. '
    + 'This may happen as a result of javascript being disabled or blocked by an extension. Please make sure cookies are enabled. Reference ID: 6f2c1a30-9d2b-11ee-8c90-0242ac120002';
  const { browser, pdfCalled } = makeFakeBrowser({ bodyText, title: 'Access to this page has been denied', h1: null });
  await assert.rejects(
    () => archiveUrl(browser, 'https://careers.acme.example/jobs/px', {}),
    /refusing to archive.*PerimeterX/i,
  );
  assert.equal(pdfCalled(), false, 'a denial page must never reach page.pdf()');
});

test('an Imperva/Incapsula denial is refused, not archived', async () => {
  const bodyText = 'Request unsuccessful. Incapsula incident ID: 1234-5678901234567890-987654321. '
    + 'The request could not be satisfied because the site owner has restricted access from your location or network.';
  const { browser, pdfCalled } = makeFakeBrowser({ bodyText, title: 'Request unsuccessful', h1: null });
  await assert.rejects(
    () => archiveUrl(browser, 'https://careers.acme.example/jobs/imperva', {}),
    /refusing to archive.*Imperva/i,
  );
  assert.equal(pdfCalled(), false);
});

test('a Sucuri firewall denial is refused, not archived', async () => {
  const bodyText = 'Sucuri WebSite Firewall - Access Denied. You are not allowed to access the requested page. '
    + 'If you are the site owner, log in to the dashboard for more information about this request.';
  const { browser, pdfCalled } = makeFakeBrowser({ bodyText, title: 'Sucuri WebSite Firewall - Access Denied', h1: null });
  await assert.rejects(
    () => archiveUrl(browser, 'https://careers.acme.example/jobs/sucuri', {}),
    /refusing to archive.*Sucuri/i,
  );
  assert.equal(pdfCalled(), false);
});

test('a DataDome interstitial is refused, not archived', async () => {
  const bodyText = 'Please enable JS and disable any ad blocker. This page is protected by DataDome. '
    + 'Solve the captcha to continue to the site.';
  const { browser, pdfCalled } = makeFakeBrowser({ bodyText, title: 'acme.com', h1: null });
  await assert.rejects(
    () => archiveUrl(browser, 'https://careers.acme.example/jobs/datadome', {}),
    /refusing to archive.*bot-verification\/challenge/i,
  );
  assert.equal(pdfCalled(), false);
});

test('an anti-automation "unusual traffic" page is refused, not archived', async () => {
  const bodyText = "Our systems have detected unusual traffic from your computer network. "
    + "This page checks to see if it's really you sending the requests, and not a robot.";
  const { browser, pdfCalled } = makeFakeBrowser({ bodyText, title: 'Sorry...', h1: null });
  await assert.rejects(
    () => archiveUrl(browser, 'https://careers.acme.example/jobs/unusual', {}),
    /refusing to archive.*bot-verification\/challenge/i,
  );
  assert.equal(pdfCalled(), false);
});

test('Cloudflare\'s "Enable JavaScript and cookies to continue" shell is refused, not archived', async () => {
  // The same sentence the liveness phrase list matches; the archive gate only
  // knew "please enable javascript", so this shell cleared the length gate.
  const bodyText = 'Enable JavaScript and cookies to continue. This process is automatic. '
    + 'Your browser will redirect to your requested content shortly.';
  const { browser, pdfCalled } = makeFakeBrowser({ bodyText, title: 'acme.com', h1: null });
  await assert.rejects(
    () => archiveUrl(browser, 'https://boards.greenhouse.io/acme/jobs/10', {}),
    /refusing to archive.*JavaScript/i,
  );
  assert.equal(pdfCalled(), false);
});

test('a PerimeterX denial whose two clauses are on separate lines is refused at audit time', async () => {
  // The real page puts the automation clause on the line after the denial, and
  // the audit path keeps line breaks, so the pattern has to span them; a
  // single-line fixture would pass without ever proving that.
  const { detectJdSectionMarker } = await import('../check-jd-archive.mjs');
  const report = '# Acme - Backend Engineer\n\n## Job Description\n\n'
    + 'Access to this page has been denied\nWe believe you are using automation tools to browse this website.\n'
    + 'Reference ID: 6f2c1a30-9d2b-11ee-8c90-0242ac120002\n\n## Notes\n\nNone.\n';
  assert.equal(detectJdSectionMarker(report)?.category, 'access-denied');
});

test('a real posting that names the bot-wall vendors is still archived (false-positive guard)', async () => {
  // Short on purpose, so this exercises the marker regexes rather than the
  // length gate: naming a vendor must not be enough to refuse a posting.
  const bodyText = 'Backend Engineer at Acme. Our edge stack runs behind Cloudflare, DataDome, Imperva and the Sucuri Website Firewall; '
    + 'you will tune bot mitigation rules and review Access Denied errors. Requirements: production operations and software delivery.';
  assert.ok(bodyText.length <= 600, 'fixture must stay short enough to exercise the marker regex, not the length gate');
  const { browser, pdfCalled } = makeFakeBrowser({ bodyText });
  const result = await archiveUrl(browser, 'https://careers.acme.example/jobs/vendors', { role: 'Backend Engineer' });
  assert.equal(pdfCalled(), true, 'a posting that names a bot-wall vendor must not be refused');
  assert.ok(jdsFiles().includes(result.filename));
});

test('a real posting mentioning CAPTCHA as a technology is NOT mistaken for a challenge page (false-positive guard)', async () => {
  // Deliberately kept SHORT (<= NON_CONTENT_PAGE_MAX_CHARS) so this actually
  // exercises detectNonContentMarker()'s own regex specificity — a longer
  // fixture would pass only because it skips the marker check entirely via
  // the length gate, proving nothing about the regex itself. The separate
  // "mixed content" test below covers the length-gate behavior.
  const shortJd = 'Requirements: experience implementing CAPTCHA verification for login flows.';
  assert.ok(shortJd.length <= 600, 'fixture must stay short enough to exercise the marker regex, not the length gate');
  const { browser, pdfCalled } = makeFakeBrowser({ bodyText: shortJd });
  await archiveUrl(browser, 'https://boards.greenhouse.io/acme/jobs/9', {});
  assert.equal(pdfCalled(), true, 'a real JD mentioning CAPTCHA as a topic must not be refused');
});

test('a real posting that ALSO carries an incidental "sign in" prompt is still archived (mixed content)', async () => {
  // The marker check is length-gated specifically so a real, long JD with a
  // small sidebar/footer sign-in nudge next to it doesn't get refused — only
  // a page that IS essentially the wall (short, all-marker) should be.
  const longJd = 'We are looking for a Senior Backend Engineer to join our platform team and own the checkout service end to end. '
    + 'Requirements: 5+ years of experience with distributed systems, strong knowledge of payment processing, and a track record of shipping reliable services at scale. '
    + 'You will collaborate with product, design, and other engineering teams to define and deliver features that directly impact millions of customers every day. '
    + 'We offer competitive compensation, comprehensive benefits, and a hybrid work environment. Apply today to join our growing team. '.repeat(3);
  const bodyText = `${longJd}\n\nSign in to view this job.`;
  assert.ok(bodyText.length > 600, 'fixture must actually exercise the long-page path, not accidentally stay short');
  const { browser, pdfCalled } = makeFakeBrowser({ bodyText });
  const result = await archiveUrl(browser, 'https://boards.greenhouse.io/acme/jobs/6', {});
  assert.equal(pdfCalled(), true, 'a real, long posting must not be refused just because it incidentally carries a sign-in prompt');
  assert.match(result.filename, /\.pdf$/);
});

// A live Cloudflare managed challenge (#6713): HTTP 403, title "Just a
// moment...", and a site-branded body that is longer than
// NON_CONTENT_PAGE_MAX_CHARS and carries none of the challenge phrases, so the
// body check never fires. The rendered title is what identifies it. Text is a
// real employer-site interstitial with the ray id, IP and token removed.
const CHALLENGE_BODY = 'Humans only\n\n'
  + 'Acme has been built on the contributions of real employees and job seekers. We use advanced security systems to keep our site safe and prevent misuse or unauthorized access.\n\n'
  + 'In rare cases, security protections may mistakenly block legitimate activity from real users. If you have been mistakenly blocked from accessing our site, please review our Help Center article for troubleshooting steps.\n\n'
  + 'Ray ID: 0000000000000000\nTimestamp: 2026-11-09T04:11:42.866Z\nYour IP address: 192.0.2.1\nCloudflare Location: XX\n'
  + 'Requested URL: https://careers.acme.example/jobs/7?__cf_chl_rt_tk=redacted-token-redacted-token-redacted-token-redacted-token-redacted-token-redacted-token-redacted-token-redacted-token-redacted-token';

test('a Cloudflare challenge page ("Just a moment...", HTTP 403) is refused even when its body is long', async () => {
  assert.ok(CHALLENGE_BODY.length > 600, 'fixture must take the long-page path that skips the body markers');
  const { browser, pdfCalled } = makeFakeBrowser({ bodyText: CHALLENGE_BODY, title: 'Just a moment...', h1: 'Humans only', httpStatus: 403 });
  await assert.rejects(
    () => archiveUrl(browser, 'https://careers.acme.example/jobs/7', {}),
    /refusing to archive: HTTP 403 Cloudflare challenge page/i,
  );
  assert.equal(pdfCalled(), false, 'a challenge page must never reach page.pdf()');
});

test('a Cloudflare block page ("Attention Required! | Cloudflare", HTTP 403) is refused', async () => {
  const { browser, pdfCalled } = makeFakeBrowser({
    bodyText: 'Sorry, you have been blocked. You are unable to access careers.acme.example.',
    title: 'Attention Required! | Cloudflare',
    h1: 'Sorry, you have been blocked',
    httpStatus: 403,
  });
  await assert.rejects(
    () => archiveUrl(browser, 'https://careers.acme.example/jobs/8', {}),
    /refusing to archive: HTTP 403 Cloudflare/i,
  );
  assert.equal(pdfCalled(), false);
});

test('a 403 whose challenge solved and rendered the posting is still archived', async () => {
  // The first response is the challenge, but the browser passed it and the
  // page that settled is the real posting, so its title is the posting's.
  const bodyText = 'We are looking for a Senior Backend Engineer to join our platform team and own the checkout service end to end. Requirements: 5+ years experience.';
  const { browser, pdfCalled } = makeFakeBrowser({ bodyText, httpStatus: 403 });
  const result = await archiveUrl(browser, 'https://careers.acme.example/jobs/9', {});
  assert.equal(pdfCalled(), true);
  assert.match(result.filename, /\.pdf$/);
});

test('a 200 page titled "Just a moment..." is not treated as a challenge', async () => {
  // Cloudflare serves its interstitial with a 403 or 503. A site whose own
  // loading title is "Just a moment..." on a 200 keeps the existing checks.
  const bodyText = 'We are looking for a Senior Backend Engineer to join our platform team and own the checkout service end to end. Requirements: 5+ years experience.';
  const { browser, pdfCalled } = makeFakeBrowser({ bodyText, title: 'Just a moment...', httpStatus: 200 });
  await archiveUrl(browser, 'https://careers.acme.example/jobs/10', { company: 'Acme', role: 'backend-engineer' });
  assert.equal(pdfCalled(), true);
});

process.on('exit', () => rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }));
