// Non-Cloudflare anti-bot walls must read as a challenge, not as content.
//
// classifyLiveness() only recognises Cloudflare-flavoured interstitials. Every
// other vendor's denial page falls through to the content heuristics, and which
// one it lands on depends only on how much chrome the vendor prints around the
// denial:
//
//   short denial body  -> insufficient_content ("likely nav/footer only")
//   long denial body   -> no_apply_control  ("content present but no apply control")
//
// Neither is a challenge code, so two consumers mis-handle the page:
//
//   liveness-browser.mjs isChallengeResult() gates the headed-browser retry on
//   bot_challenge/access_blocked, so the escape hatch that clears a Cloudflare
//   wall never runs for a PerimeterX or Imperva wall.
//
//   openrouter-runner.mjs UNREADABLE_PAGE_CODES (bot_challenge,
//   redirected_off_posting, sign_in_required) decides whether a page is too
//   unreadable to judge, so a long denial page is handed to the model as if it
//   were the posting body.
//
// The same class of page is already refused on the archive side
// (check-jd-archive.mjs NON_CONTENT_MARKERS, see #8939); this covers the
// liveness side, which decides a posting's status and gates the retry.

import test from 'node:test';
import assert from 'node:assert/strict';

import { classifyLiveness } from '../liveness-core.mjs';
import { isChallengeResult } from '../liveness-browser.mjs';

const POSTING_URL = 'https://acme.example/jobs/senior-backend-engineer';

// A denial body padded with the boilerplate these vendors print around it, so the
// page is comfortably over MIN_CONTENT_CHARS. Without the challenge check this is
// the shape that reads as `no_apply_control` instead of a wall.
const PADDING = 'This page is protected by security software. If you are a visitor of this '
  + 'website, please complete the verification below to continue. Your support ID is 12345678 '
  + 'and the incident was logged automatically for the site owner to review later today.';

const DENIAL_PAGES = {
  'PerimeterX / HUMAN': 'Access to this page has been denied because we believe you are using '
    + 'automation tools to browse this website. Reference ID: 6f2c1a30-9b2e-11ef-8f1a-0242ac120002',
  'Imperva / Incapsula': 'Request unsuccessful. Incapsula incident ID: '
    + '1234-5678901234567890-987654321',
  'DataDome': 'Please enable JS and disable any ad blocker. This page is protected by DataDome.',
  'Sucuri': 'Sucuri WebSite Firewall - Access Denied. You are not allowed to access the '
    + 'requested page.',
  'anti-automation access denied': 'Our systems have detected unusual traffic from your computer '
    + 'network. This page checks to see if it is really you sending the requests, and not a robot.',
};

const classify = (bodyText, extra = {}) => classifyLiveness({
  status: 200,
  requestedUrl: POSTING_URL,
  finalUrl: POSTING_URL,
  bodyText,
  applyControls: [],
  expectedTitle: 'Senior Backend Engineer',
  ...extra,
});

for (const [vendor, denial] of Object.entries(DENIAL_PAGES)) {
  test(`${vendor}: a short denial page is a bot challenge, not missing content`, () => {
    const verdict = classify(denial);
    assert.equal(verdict.result, 'uncertain');
    assert.equal(verdict.code, 'bot_challenge', `got ${verdict.code}: ${verdict.reason}`);
  });

  test(`${vendor}: a long denial page is a bot challenge, not a posting with no apply control`, () => {
    const verdict = classify(`${denial} ${PADDING} ${PADDING}`);
    assert.equal(verdict.result, 'uncertain');
    assert.equal(verdict.code, 'bot_challenge', `got ${verdict.code}: ${verdict.reason}`);
  });

  test(`${vendor}: the challenge code reaches the headed-browser retry`, () => {
    assert.equal(isChallengeResult(classify(`${denial} ${PADDING}`)), true);
  });
}

// The vendor names themselves are ordinary words in this industry: a posting
// hosted BY a bot-protection company talks about its own product. Naming a vendor
// is not a wall; the interstitial phrasing is what makes it one.
test('a real posting that names a bot-protection vendor is still a live posting', () => {
  const body = 'DataDome is hiring a Senior Backend Engineer to scale our bot protection '
    + 'platform. You will work on the detection pipeline that separates real users from '
    + 'automation, and on the challenge pages our customers see. We also benchmark against '
    + 'PerimeterX, Imperva and Sucuri. Our systems detect unusual traffic from a computer '
    + 'network and score it in real time.';
  const verdict = classifyLiveness({
    status: 200,
    requestedUrl: POSTING_URL,
    finalUrl: POSTING_URL,
    bodyText: body,
    applyControls: ['Apply for this job'],
    expectedTitle: 'Senior Backend Engineer',
  });
  assert.equal(verdict.result, 'active', `got ${verdict.code}: ${verdict.reason}`);
});

test('a long denial page with no apply control is never closure evidence', () => {
  const verdict = classify(`${DENIAL_PAGES['Imperva / Incapsula']} ${PADDING}`);
  assert.notEqual(verdict.result, 'expired');
  assert.equal(isChallengeResult(verdict), true);
});

// CodeRabbit on #8956: the Sucuri pattern matched the product name alone, and the
// challenge check runs before the apply control, so a live posting that lists the
// product as a skill read as a wall. The denial wording has to be there too.
test('a live posting that lists Sucuri Website Firewall as a skill stays active', () => {
  const body = 'Senior Backend Engineer. You will operate our edge security stack: Akamai, '
    + 'Sucuri Website Firewall, and our own rate limiters. Experience with Sucuri Website '
    + 'Firewall in production is a plus. We offer a competitive salary and remote work.';
  const verdict = classifyLiveness({
    status: 200,
    requestedUrl: POSTING_URL,
    finalUrl: POSTING_URL,
    bodyText: body,
    applyControls: ['Apply for this job'],
    expectedTitle: 'Senior Backend Engineer',
  });
  assert.equal(verdict.result, 'active', `got ${verdict.code}: ${verdict.reason}`);
});

// CodeRabbit follow-up on #8956: the pattern has to require a denial of access, not any
// blocked-request wording on the same line as the product name.
test('a posting that mentions blocked requests behind Sucuri stays active', () => {
  const body = 'Site Reliability Engineer. You will triage requests blocked by our edge, '
    + 'which runs Sucuri Website Firewall - blocked traffic is logged and reviewed daily. '
    + 'We offer a competitive salary and remote work.';
  const verdict = classifyLiveness({
    status: 200,
    requestedUrl: POSTING_URL,
    finalUrl: POSTING_URL,
    bodyText: body,
    applyControls: ['Apply for this job'],
    expectedTitle: 'Site Reliability Engineer',
  });
  assert.equal(verdict.result, 'active', `got ${verdict.code}: ${verdict.reason}`);
});

test('the Sucuri block page itself is still a challenge', () => {
  const verdict = classify('Sucuri WebSite Firewall - Access Denied. You are not allowed to '
    + 'access the requested page.');
  assert.equal(verdict.code, 'bot_challenge');
});

// CodeRabbit on #8956: the DataDome pattern matched the attribution alone, so a
// posting that says it maintains sites protected by DataDome read as a wall.
test('a posting that maintains sites protected by DataDome stays active', () => {
  const body = 'Senior Backend Engineer. We build and maintain websites protected by DataDome '
    + 'for retail customers across Europe. You will own the integration, the incident '
    + 'runbook and the on-call rotation for the edge tier.';
  const verdict = classifyLiveness({
    status: 200,
    requestedUrl: POSTING_URL,
    finalUrl: POSTING_URL,
    bodyText: body,
    applyControls: ['Apply for this job'],
    expectedTitle: 'Senior Backend Engineer',
  });
  assert.equal(verdict.result, 'active', `got ${verdict.code}: ${verdict.reason}`);
});

test('the DataDome interstitial itself is still a challenge', () => {
  assert.equal(classify(DENIAL_PAGES['DataDome']).code, 'bot_challenge');
  assert.equal(classify('Access Denied. This page is protected by DataDome.').code, 'bot_challenge');
});

// CodeRabbit follow-up on #8956: the Sucuri pattern is matched on the flattened body,
// where the newline is already a space, so a posting that names the product on one
// line and a denial word on the next read as a wall.
test('a Sucuri product line with a denial word on the next line stays active', () => {
  const body = 'Our edge stack: Sucuri Website Firewall\n'
    + 'Access Denied error investigation is part of the on-call rotation.\n'
    + 'Apply for this job';
  const verdict = classifyLiveness({
    status: 200,
    requestedUrl: POSTING_URL,
    finalUrl: POSTING_URL,
    bodyText: body,
    applyControls: ['Apply for this job'],
    expectedTitle: '',
  });
  assert.equal(verdict.result, 'active', `got ${verdict.code}: ${verdict.reason}`);
});
// CodeRabbit follow-up on #8956: the two DataDome patterns are matched on the
// flattened body, where the newline is already a space, so an attribution on one
// line and a denial word on the next read as a wall. They are line-scoped now,
// the same way the Sucuri pattern is.
test('a DataDome attribution with a denial word on the next line stays active', () => {
  const body = 'Our edge stack: DataDome\n'
    + 'Access Denied error investigation is part of the on-call rotation.\n'
    + 'Apply for this job';
  const verdict = classifyLiveness({
    status: 200,
    requestedUrl: POSTING_URL,
    finalUrl: POSTING_URL,
    bodyText: body,
    applyControls: ['Apply for this job'],
    expectedTitle: '',
  });
  assert.equal(verdict.result, 'active', `got ${verdict.code}: ${verdict.reason}`);
});

// The same follow-up: on a line-preserved body, the bare word "human" made a
// posting that mentions DataDome and its own Human Resources team a wall.
test('a DataDome line that only mentions Human Resources stays active', () => {
  const body = 'We build and maintain websites protected by DataDome\n'
    + 'Human Resources\n'
    + 'Apply for this job';
  const verdict = classifyLiveness({
    status: 200,
    requestedUrl: POSTING_URL,
    finalUrl: POSTING_URL,
    bodyText: body,
    applyControls: ['Apply for this job'],
    expectedTitle: '',
  });
  assert.equal(verdict.result, 'active', `got ${verdict.code}: ${verdict.reason}`);
});

// CodeRabbit on #8956: "blocked" beside the vendor name is incident-response
// prose on a live posting, not a denial of the visitor's access.
test('a posting that triages requests blocked by DataDome stays active', () => {
  const body = 'Senior Backend Engineer. You will triage requests blocked by DataDome, own the '
    + 'incident runbook and keep the edge tier healthy for our retail customers.\n'
    + 'Apply for this job';
  const verdict = classifyLiveness({
    status: 200,
    requestedUrl: POSTING_URL,
    finalUrl: POSTING_URL,
    bodyText: body,
    applyControls: ['Apply for this job'],
    expectedTitle: '',
  });
  assert.equal(verdict.result, 'active', `got ${verdict.code}: ${verdict.reason}`);
});

test('the visitor-denial wordings still read as the DataDome wall', () => {
  for (const body of [
    'Access Denied. This page is protected by DataDome.',
    'Your access has been denied. This page is protected by DataDome.',
    'You have been blocked. This page is protected by DataDome.',
    'Please enable JS and disable any ad blocker. This page is protected by DataDome.',
  ]) {
    assert.equal(classify(body).code, 'bot_challenge', body);
  }
});

// CodeRabbit on #8956: the interstitial can put its two sentences on separate
// lines (a <br> or a block end between them), and the runner now keeps rendered
// line breaks. The attribution line on its own is distinctive, so it pairs with
// a denial on the line above without matching a posting that merely names the
// vendor.
test('a DataDome interstitial split over two lines is still a challenge', () => {
  assert.equal(classify('Access Denied.\nThis page is protected by DataDome.').code, 'bot_challenge');
  assert.equal(
    classify(`Access Denied.\nThis page is protected by DataDome.\n${PADDING} ${PADDING}`).code,
    'bot_challenge',
  );
});

test('a posting with a denial line above a DataDome mention stays active', () => {
  const body = 'Senior Backend Engineer. Access Denied errors are logged and reviewed.\n'
    + 'Our edge stack: DataDome\n'
    + 'Apply for this job';
  const verdict = classifyLiveness({
    status: 200,
    requestedUrl: POSTING_URL,
    finalUrl: POSTING_URL,
    bodyText: body,
    applyControls: ['Apply for this job'],
    expectedTitle: 'Senior Backend Engineer',
  });
  assert.equal(verdict.result, 'active', `got ${verdict.code}: ${verdict.reason}`);
});
