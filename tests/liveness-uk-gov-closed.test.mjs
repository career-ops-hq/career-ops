// tests/liveness-uk-gov-closed.test.mjs — closed adverts on two UK public-sector
// job sites read as expired.
//
// Apply for a public appointment (GOV.UK) and NHS Jobs keep a closed advert's
// whole page up under a banner, and neither banner matched a closure pattern.
// Both pages also carry controls that read as Apply on a closed advert: the
// service's name, "Apply for a public appointment", and a "How to apply"
// accordion button on every role page; an attachment named "HOW TO APPLY.pdf"
// on some NHS adverts. Measured 2026-12-07: 5 of 5 closed public appointments
// read active, and of 4 closed NHS Jobs adverts one read active and three
// uncertain.
//
// The first half calls classifyLiveness directly. The second serves trimmed
// copies of both sites' pages (tests/fixtures/uk-gov-*.html) to
// checkUrlLiveness in Chromium, so the page walk that finds those controls runs
// too. That half is skipped with a warning where Chromium cannot launch (a
// failure under `test-all.mjs --needs browser`, which the tool-suites CI job
// runs). The pages are served by a route registered after the liveness guard's,
// which makes it run first: nothing is resolved or fetched.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pass, fail, toolUnavailable, ROOT } from './helpers.mjs';
import { classifyLiveness } from '../liveness-core.mjs';
import { checkUrlLiveness, installLivenessRouteGuard, newLivenessPage } from '../liveness-browser.mjs';

console.log('\nliveness — closed Public Appointments and NHS Jobs adverts');

const PA_CLOSED_URL = 'https://apply-for-public-appointment.service.gov.uk/roles/1234';
const PA_OPEN_URL = 'https://apply-for-public-appointment.service.gov.uk/roles/1235';
const NHS_CLOSED_URL = 'https://www.jobs.nhs.uk/candidate/jobadvert/C1234-25-0001';
const NHS_OPEN_URL = 'https://www.jobs.nhs.uk/candidate/jobadvert/C1234-26-00002';

// The controls the page walk reads on each page, as it reported them on the
// live sites (labels joined with their aria-label, as extractApplyControls does).
const PA_CHROME = ['Skip to main content', 'Apply for a public appointment', 'Back', 'How to apply , Show How to apply , Show this section'];
const NHS_ATTACHMENTS = ['Skip to main content', 'Role Profile.pdf (PDF, 154 KB)', 'HOW TO APPLY.pdf (PDF, 193 KB)'];

const ROLE_COPY = 'The board sets the strategy, holds the executive to account and oversees governance, risk and the use of public money. '.repeat(3);
const PA_BANNER = 'Important\nYou can’t apply for this appointment\nThe application deadline has passed or the appointment has been closed for applications.';

const classify = (url, bodyText, applyControls) =>
  classifyLiveness({ status: 200, requestedUrl: url, finalUrl: url, bodyText, applyControls });

function expect(label, verdict, result, code) {
  if (verdict.result === result && verdict.code === code) pass(`${label} -> ${result}/${code}`);
  else fail(`${label}: got ${verdict.result}/${verdict.code}, expected ${result}/${code} (${verdict.reason})`);
}

// -- Apply for a public appointment ------------------------------------------

expect('closed public appointment, banner and the service\'s chrome',
  classify(PA_CLOSED_URL, `Apply for a public appointment\nBack\n${PA_BANNER}\nAppointment details\n${ROLE_COPY}`, PA_CHROME),
  'expired', 'expired_body');

// Each sentence of the banner decides it on its own, so a change to one of
// them still leaves the other.
expect('closed public appointment, the heading over the deadline sentence',
  classify(PA_CLOSED_URL, `Important\nYou cannot apply for this appointment\nThe application deadline has passed.\n${ROLE_COPY}`, PA_CHROME),
  'expired', 'expired_body');
expect('closed public appointment, the explanation alone',
  classify(PA_CLOSED_URL, `Important\nThe appointment has been closed for applications.\n${ROLE_COPY}`, PA_CHROME),
  'expired', 'expired_body');

// An open role: the service's chrome, the real Apply button, and copy that
// shares the banner's words. Eligibility copy may say who can't apply, and
// the guidance says what happens after the deadline.
const PA_OPEN_BODY = [
  'Apply for a public appointment', 'Appointment details', 'Example Standards Agency - Chair',
  'Application deadline\t11pm on 11 January 2027', 'Apply for this appointment', ROLE_COPY,
  'You can’t apply for this appointment if you are currently employed by the agency or its sponsor department.',
  'We cannot accept applications submitted after the closing date.',
].join('\n');
expect('open public appointment with eligibility copy',
  classify(PA_OPEN_URL, PA_OPEN_BODY, [...PA_CHROME, 'Apply for this appointment']), 'active', 'apply_control_visible');
// The eligibility sentence is not a banner even with no Apply control to
// outvote it.
expect('eligibility copy with no Apply control',
  classify(PA_OPEN_URL, PA_OPEN_BODY, []), 'uncertain', 'no_apply_control');

// -- NHS Jobs -----------------------------------------------------------------

const NHS_CLOSED_BODY = `Example NHS Foundation Trust\nNon-Executive Director\nInformation:\nThis job is now closed\nJob summary\n${ROLE_COPY}`;
expect('closed NHS Jobs advert with a "HOW TO APPLY.pdf" attachment (read active before)',
  classify(NHS_CLOSED_URL, NHS_CLOSED_BODY, NHS_ATTACHMENTS), 'expired', 'expired_body');
expect('closed NHS Jobs advert with no Apply control (read uncertain before)',
  classify(NHS_CLOSED_URL, NHS_CLOSED_BODY, ['Skip to main content']), 'expired', 'expired_body');

expect('open NHS Jobs advert',
  classify(NHS_OPEN_URL,
    `Example NHS Foundation Trust\nHead of People Advisory\nThe closing date is 17 December 2026\nApply for this job\n${ROLE_COPY}\n` +
    'This vacancy may close early if we receive a high number of applications, so please apply as soon as you can.',
    ['Skip to main content', 'Apply for this job', 'Job Description.pdf (PDF, 388 KB)']),
  'active', 'apply_control_visible');

// The compound-adjective guard holds with "now" too.
expect('"this role is now closed-loop" prose',
  classify(NHS_OPEN_URL, `This role is now closed-loop: the team owns the service end to end. ${ROLE_COPY}`, ['Apply for this job']),
  'active', 'apply_control_visible');

// A posting closed to one group of applicants and open to another is not
// closed, with or without "now" and whichever group it names (#8730 review).
// With its Apply control it reads active; without one it stays uncertain.
for (const sentence of [
  'This role is now closed to external applicants; internal candidates can still apply.',
  'This role is now closed to internal candidates. External candidates can still apply.',
  'This role is closed to external applicants; internal candidates can still apply.',
  'This role is closed to internal candidates. External candidates can still apply.',
]) {
  expect(`"${sentence}" with an Apply control`,
    classify(NHS_OPEN_URL, `${sentence}\n${ROLE_COPY}`, ['Apply for this job']), 'active', 'apply_control_visible');
  expect(`"${sentence}" with no Apply control`,
    classify(NHS_OPEN_URL, `${sentence}\n${ROLE_COPY}`, []), 'uncertain', 'no_apply_control');
}

// Closed to every applicant is still a closure, over an Apply control.
for (const sentence of [
  'This job is now closed to new applicants.',
  'This job is now closed to applications.',
  'This job is closed to new applicants.',
]) {
  expect(`"${sentence}"`,
    classify(NHS_CLOSED_URL, `${sentence}\n${ROLE_COPY}`, ['Apply for this job']), 'expired', 'expired_body');
}

// -- The same pages in Chromium -----------------------------------------------

const fixture = (name) => readFileSync(join(ROOT, 'tests', 'fixtures', `uk-gov-${name}.html`), 'utf-8');

let browser;
try {
  const { chromium } = await import('playwright');
  try {
    browser = await chromium.launch({ headless: true });
  } catch (e) {
    toolUnavailable('browser', `UK public-sector page checks skipped: Chromium cannot launch (${e.message.split('\n')[0]})`);
  }
  if (browser) {
    const check = async (url, html) => {
      const page = await newLivenessPage(browser);
      try {
        await installLivenessRouteGuard(page);
        await page.route((u) => u.href === url, (route) => route.fulfill({ contentType: 'text/html', body: html }));
        return await checkUrlLiveness(page, url);
      } finally {
        await page.context().close();
      }
    };

    const paClosed = fixture('public-appointment-closed');
    const nhsClosed = fixture('nhs-jobs-closed');
    // The closed pages with their banners cut out: what the walk reads on them
    // is an Apply control, so only the banner can tell they are closed.
    const paBannerless = paClosed.replace(/<div class="govuk-notification-banner"[\s\S]*?<\/p>\s*<\/div>\s*<\/div>/, '');
    const nhsBannerless = nhsClosed.replace(/<div class="nhsuk-inset-text nhs-closed-job-inset">[\s\S]*?<\/div>/, '');

    const [paClosedV, paOpenV, nhsClosedV, nhsOpenV, paBannerlessV, nhsBannerlessV] = await Promise.all([
      check(PA_CLOSED_URL, paClosed),
      check(PA_OPEN_URL, fixture('public-appointment-open')),
      check(NHS_CLOSED_URL, nhsClosed),
      check(NHS_OPEN_URL, fixture('nhs-jobs-open')),
      check(PA_CLOSED_URL, paBannerless),
      check(NHS_CLOSED_URL, nhsBannerless),
    ]);

    expect('Chromium: closed public appointment page', paClosedV, 'expired', 'expired_body');
    expect('Chromium: open public appointment page', paOpenV, 'active', 'apply_control_visible');
    expect('Chromium: closed NHS Jobs advert page', nhsClosedV, 'expired', 'expired_body');
    expect('Chromium: open NHS Jobs advert page', nhsOpenV, 'active', 'apply_control_visible');

    if (paBannerless === paClosed || nhsBannerless === nhsClosed) {
      fail('the banner-free copies of the closed fixtures still carry their banners: the cut patterns no longer match the fixtures');
    } else {
      expect('Chromium: closed public appointment page without its banner (its chrome reads as Apply)', paBannerlessV, 'active', 'apply_control_visible');
      expect('Chromium: closed NHS Jobs advert without its banner ("HOW TO APPLY.pdf" reads as Apply)', nhsBannerlessV, 'active', 'apply_control_visible');
    }
  }
} catch (e) {
  fail(`UK public-sector page checks crashed: ${e.message}`);
} finally {
  await browser?.close();
}
