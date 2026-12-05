// tests/liveness-reissued-id-redirect.test.mjs — a redirect that reissues the
// posting under a new id scheme is still the posting.
//
// A board moved its postings from /careers/{uuid} to /careers/{number}/{slug}
// and redirects the old address (measured 2026-12-04 on a live posting with a
// Submit Application button). The requested id was gone from the final URL, so
// the redirect guard read the posting as uncertain/redirected_off_posting.
// The guard keeps its job for every other redirect: to a listing page, to
// another host, and to another posting of the same id kind.
import { pass, fail } from './helpers.mjs';
import { classifyLiveness } from '../liveness-core.mjs';

console.log('\nliveness-core — reissued posting ids');

const UUID = 'd409026e-8311-4cc0-8e9f-43926f42aa97';
const bodyText = 'Forward Deployed Engineer. '.repeat(30);
const applyControls = ['SUBMIT APPLICATION'];
const verdict = (requestedUrl, finalUrl) => classifyLiveness({ status: 200, requestedUrl, finalUrl, bodyText, applyControls });

const cases = [
  [`https://ats.example.ai/careers/${UUID}?src=LinkedIn`, 'https://ats.example.ai/careers/10069/forward-deployed-engineer?src=LinkedIn',
    'apply_control_visible', 'a UUID reissued as a number in the same segment'],
  ['https://jobs.example.com/careers/1234567', `https://jobs.example.com/careers/${UUID}`,
    'apply_control_visible', 'a number reissued as a UUID'],
  [`https://ats.example.ai/careers/${UUID}`, 'https://ats.example.ai/careers',
    'redirected_off_posting', 'a redirect to the listing page'],
  [`https://ats.example.ai/careers/${UUID}`, 'https://ats.example.ai/careers/search?page=10069',
    'redirected_off_posting', 'a number in another segment'],
  [`https://ats.example.ai/careers/${UUID}`, 'https://other.example.ai/careers/10069/role',
    'redirected_off_posting', 'a redirect to another host'],
  [`https://ats.example.ai/careers/${UUID}`, 'https://ats.example.ai/jobs/10069/role',
    'redirected_off_posting', 'a different path before the id'],
  ['https://jobs.example.com/careers/1234567', 'https://jobs.example.com/careers/7654321',
    'redirected_off_posting', 'another posting of the same id kind'],
  [`https://ats.example.ai/careers/${UUID}`, 'https://ats.example.ai/careers/10069/login',
    'sign_in_required', 'a reissued id that lands on a sign-in path'],
  [`https://ats.example.ai/careers/${UUID}`, 'https://ats.example.ai/careers/10069/engineer?returnUrl=/login',
    'apply_control_visible', 'a reissued id with a sign-in return address in the query'],
  [`https://ats.example.ai/careers/${UUID}`, 'https://ats.example.ai/careers/10069/#/login',
    'sign_in_required', 'a reissued id that lands on a hash-routed sign-in page'],
  [`https://ats.example.ai/careers/${UUID}`, 'https://ats.example.ai/careers/10069/engineer#/apply?next=/login',
    'apply_control_visible', 'a reissued id with a hash route whose query names a sign-in'],
  [`https://ats.example.ai/careers/${UUID}`, 'https://ats.example.ai/careers/10069/#!/login',
    'sign_in_required', 'a reissued id that lands on a hashbang sign-in route'],
];
for (const [from, to, code, label] of cases) {
  const got = verdict(from, to);
  if (got.code === code) pass(`${label} → ${code}`);
  else fail(`${label}: ${JSON.stringify(got)} (want ${code})`);
}

// A reissued redirect whose page asks the reader to sign in is the board's
// sign-in, even with an Apply-shaped button; the same text on a posting that
// was not redirected does not change its verdict.
const signInBody = 'Please sign in to continue. ' + bodyText;
const signInVerdict = classifyLiveness({
  status: 200,
  requestedUrl: `https://ats.example.ai/careers/${UUID}`,
  finalUrl: 'https://ats.example.ai/careers/10069/engineer?returnUrl=/login',
  bodyText: signInBody,
  applyControls: ['Apply with LinkedIn'],
});
if (signInVerdict.code === 'sign_in_required') pass('a reissued redirect to a page asking to sign in → sign_in_required');
else fail(`reissued redirect with sign-in text: ${JSON.stringify(signInVerdict)}`);
const directVerdict = classifyLiveness({
  status: 200,
  requestedUrl: 'https://ats.example.ai/careers/10069/engineer',
  finalUrl: 'https://ats.example.ai/careers/10069/engineer',
  bodyText: signInBody,
  applyControls: ['Apply with LinkedIn'],
});
if (directVerdict.code === 'apply_control_visible') pass('the same sign-in text on a posting read without a redirect stays active');
else fail(`no redirect, sign-in text: ${JSON.stringify(directVerdict)}`);

// A past deadline still closes the posting on such a page.
const deadlineVerdict = classifyLiveness({
  status: 200,
  requestedUrl: `https://ats.example.ai/careers/${UUID}`,
  finalUrl: 'https://ats.example.ai/careers/10069/engineer?returnUrl=/login',
  bodyText: 'Please sign in to continue.\nHết hạn nộp\n01/01/2020\n' + bodyText,
  applyControls: ['Apply with LinkedIn'],
  now: new Date('2026-12-05T00:00:00Z'),
});
if (deadlineVerdict.code === 'deadline_passed') pass('a reissued sign-in page with a past deadline → deadline_passed');
else fail(`reissued sign-in page with a past deadline: ${JSON.stringify(deadlineVerdict)}`);
