// A bot wall served with HTTP 200 must not be emitted as the JD.
//
// challengeFailure() refused Cloudflare interstitials by page title, and only on
// an HTTP error. Every other vendor serves its wall with 200, and a denial body
// over MIN_JD_TEXT_CHARS clears jdFailure()'s length floor, so the wall was
// emitted as the posting. It is judged by the shared liveness classifier now, so
// this pins both directions: the walls are refused, and a real posting is not.

import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const { challengeFailure } = await import(pathToFileURL(join(ROOT, 'browser-extract.mjs')).href);

const URL_ = 'https://acme.example/jobs/senior-backend-engineer';

const PADDING = 'This page is protected by security software. If you are a visitor of this website, '
  + 'please complete the verification below to continue. Your support ID is 12345678 and the '
  + 'incident was logged automatically for the site owner to review later today.';

const WALLS = {
  'PerimeterX / HUMAN': 'Access to this page has been denied because we believe you are using '
    + 'automation tools to browse this website. Reference ID: 6f2c1a30-9b2e-11ef-8f1a-0242ac120002',
  'Imperva / Incapsula': 'Request unsuccessful. Incapsula incident ID: '
    + '1234-5678901234567890-987654321',
  'DataDome': 'Please enable JS and disable any ad blocker. This page is protected by DataDome.',
  'Sucuri': 'Sucuri WebSite Firewall - Access Denied. You are not allowed to access the '
    + 'requested page.',
  'Cloudflare managed challenge': 'Just a moment... Checking your browser before accessing '
    + 'acme.example. Cloudflare Ray ID: 8f2a1b3c',
};

for (const [vendor, wall] of Object.entries(WALLS)) {
  test(`${vendor}: a wall served with HTTP 200 is refused, not emitted as the JD`, () => {
    const failure = challengeFailure({
      status: 200,
      pageTitle: 'Access denied',
      url: URL_,
      bodyText: `${wall} ${PADDING} ${PADDING}`,
    });
    assert.ok(failure, 'expected a failure');
    assert.equal(failure.code, 'bot_challenge');
    assert.match(failure.error, /not the posting/);
  });
}

test('a real posting over the length floor is still emitted', () => {
  const jd = 'We are looking for a Senior Backend Engineer to join our platform team. You will own '
    + 'services in Node and Go, work with Postgres and Kafka, and help shape our on-call practice. '
    + 'You will review code, mentor two engineers, and partner with product on the roadmap for the '
    + 'billing surface. Five or more years of backend experience required, plus strong written '
    + 'communication and a bias toward small, reversible changes.';
  assert.equal(challengeFailure({ status: 200, pageTitle: 'Senior Backend Engineer', url: URL_, bodyText: jd }), null);
});

test('a posting that names a bot-protection vendor is still emitted', () => {
  const jd = 'DataDome is hiring a Senior Backend Engineer to scale our bot protection platform. '
    + 'You will work on the detection pipeline that separates real users from automation, and on '
    + 'the challenge pages our customers see. We benchmark against PerimeterX, Imperva and Sucuri, '
    + 'and our systems flag unusual traffic from a computer network in real time.';
  assert.equal(challengeFailure({ status: 200, pageTitle: 'Senior Backend Engineer', url: URL_, bodyText: jd }), null);
});

test('an HTTP 403 with a non-Cloudflare title keeps its old result', () => {
  assert.equal(challengeFailure({ status: 403, pageTitle: 'Access denied', url: URL_, bodyText: `${WALLS.Sucuri} ${PADDING}` }), null);
});

test('an HTTP 403 with a Cloudflare title is still refused by title', () => {
  const failure = challengeFailure({ status: 403, pageTitle: 'Attention Required! | Cloudflare', url: URL_ });
  assert.equal(failure?.code, 'bot_challenge');
  assert.match(failure.error, /HTTP 403 Cloudflare/);
});

test('an empty body with a 200 status is not a wall', () => {
  assert.equal(challengeFailure({ status: 200, pageTitle: 'Senior Backend Engineer', url: URL_, bodyText: '' }), null);
});
