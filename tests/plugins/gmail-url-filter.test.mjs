// tests/plugins/gmail-url-filter.test.mjs — isCleanUrl() in the gmail plugin
// matches tracker words as a whole hostname word or a whole path segment, never
// as a substring of the URL. A substring match dropped real postings whose
// company slug, job slug or query string happened to contain "click", "track"
// or "newsletter".
import { pass, fail } from '../helpers.mjs';
import { isCleanUrl } from '../../plugins/gmail/_helpers.mjs';

console.log('\ngmail — isCleanUrl() matches tracker words as whole words, not substrings');
try {
  // Each of these is a posting a substring match on the whole URL dropped: the
  // tracker word sits inside a company slug, a job slug, or a query param.
  for (const url of [
    'https://boards.greenhouse.io/clickhouse/jobs/123',
    'https://jobs.lever.co/clickup/xyz',
    'https://jobs.ashbyhq.com/trackman/abc',
    'https://jobs.lever.co/acme/fast-track-engineer',
    'https://boards.greenhouse.io/acme/jobs/4012345?gh_src=newsletter',
    'https://clickup.wd5.myworkdayjobs.com/en-US/careers/job/123',
    'https://jobs.lever.co/acme/123?utm_medium=click&utm_source=subscribe',
    'https://jobs.lever.co/acme/openpixel-engineer',
    'https://www.jobagent.ch/mail/job/0000000a01/0000b002?lang=fr-ch',
    'https://example.com/?gh_jid=4012345',
    // A hash-routed board names the posting in the fragment of a root URL.
    'https://careers.example.com/#/jobs/123',
    'https://careers.example.com/#/job/123/',
    'https://careers.example.com/#!/jobs/123?lang=fr',
    'https://careers.example.com/?utm_source=alert#/jobs/123',
    // LinkedIn: every shape lib/linkedin-url.mjs reads a job id from.
    'https://www.linkedin.com/comm/jobs/view/4000000001/?trackingId=x',
    'https://www.linkedin.com/jobs/view/staff-engineer-at-acme-4000000001',
    'https://uk.linkedin.com/jobs/view/4000000001',
    'https://www.linkedin.com/jobs/collections/recommended/?currentJobId=4000000001',
    // A job page whose id that parser cannot read is still a job page.
    'https://www.linkedin.com/comm/jobs/view/staff-engineer-4000000001',
    // Not LinkedIn: the host only ends with the same letters.
    'https://careers.notlinkedin.com/openings/staff-engineer',
  ]) {
    if (isCleanUrl(url)) pass(`keeps a posting: ${url}`);
    else fail(`dropped a real posting: ${url}`);
  }
  for (const url of [
    'https://click.mail.example.com/abc',
    'https://email-tracking.example.com/o/abc',
    'https://u123.ct.sendgrid.net/ls/click?upn=abc',
    'https://example.us1.list-manage.com/track/click?u=1&id=2',
    'https://example.com/track/open?id=1',
    'https://example.com/unsubscribe?token=abc',
    'https://example.com/email/unsubscribe.php?u=1',
    'https://example.com/newsletter',
    'https://example.com/opt-out',
    'https://example.com/openpixel?recipient=abc',
    'https://example.com/%55nsubscribe?token=abc',
    'https://ad.doubleclick.net/ddm/trackclk/abc',
    'https://www.linkedin.com/help/linkedin/answer/123',
    'https://www.linkedin.com/legal/privacy-policy',
    'https://www.linkedin.com/settings/',
    // A LinkedIn link that names no job: alert and email settings, a saved
    // search, the feed, a member or company page.
    'https://www.linkedin.com/comm/jobs/alerts?trk=eml-manage',
    'https://www.linkedin.com/comm/psettings/email-unsubscribe?midToken=x',
    'https://www.linkedin.com/comm/jobs/search?keywords=operations&savedSearchId=1',
    'https://www.linkedin.com/comm/feed/',
    'https://www.linkedin.com/in/jordan-sample',
    'https://www.linkedin.com/company/acme/jobs/',
    'https://www.linkedin.com/jobs/view/',
    'https://github.com/login?return_to=x',
    // x28 / jobagent.ch alert footer: the recipient's alert-delete, profile and homepage links.
    'https://www.jobagent.ch/user/subscriptions/search/delete?id=abc&lang=fr-ch',
    'https://www.jobagent.ch/mail/profile/0000c003?lang=fr-ch#content',
    'https://www.jobagent.ch/?utm_medium=email&utm_source=jobchannel',
    'https://www.jobagent.ch/',
    'https://www.jobagent.ch/?utm_medium=email&lang=fr-ch',
    // A root URL whose fragment is not a posting route is still the homepage.
    'https://www.jobagent.ch/#content',
    'https://careers.example.com/#/jobs',
  ]) {
    if (!isCleanUrl(url)) pass(`still drops: ${url}`);
    else fail(`tracker or non-posting URL kept: ${url}`);
  }
} catch (err) {
  fail(`isCleanUrl tests crashed: ${err && err.message}`);
}
