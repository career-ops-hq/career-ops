// tests/plugins/gmail-linkedin-links.test.mjs — a LinkedIn alert email links its
// own pages next to the jobs: alert settings, unsubscribe, a saved search, the
// feed. Each of them took the role in the subject as its title, passed
// title_filter with it, and was queued as a job (#10456).
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import gmail from '../../plugins/gmail/index.mjs';
import { admitPluginJobs } from '../../plugins.mjs';

const LINKEDIN = 'https://www.linkedin.com';
const JOBS = [
  `${LINKEDIN}/comm/jobs/view/4000000001/?trackingId=a&refId=b`,
  `${LINKEDIN}/comm/jobs/view/4000000002/?trackingId=c&refId=d`,
];
const html = `
  <a href="${LINKEDIN}/comm/feed/?trk=eml-header">LinkedIn</a>
  <a href="${LINKEDIN}/comm/in/jordan-sample?trk=eml-profile">Jordan Sample</a>
  <a href="${JOBS[0].replace('&', '&amp;')}">Operations Manager</a>
  <a href="${JOBS[1].replace('&', '&amp;')}">Operations Manager, West</a>
  <a href="${LINKEDIN}/comm/jobs/search?keywords=operations&amp;savedSearchId=1">See all jobs</a>
  <a href="${LINKEDIN}/comm/jobs/alerts?trk=eml-manage">Manage alerts</a>
  <a href="${LINKEDIN}/comm/premium/products/?trk=eml-upsell">Try Premium</a>
  <a href="${LINKEDIN}/comm/messaging/?trk=eml-messages">Messages</a>
  <a href="${LINKEDIN}/comm/psettings/email-unsubscribe?midToken=x">Unsubscribe</a>
  <a href="${LINKEDIN}/help/linkedin/answer/4788?trk=eml-help">Help</a>`;

let root;
const originalCwd = process.cwd();
const originalPipeline = process.env.CAREER_OPS_PIPELINE;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'gmail-linkedin-links-'));
  process.chdir(root);
  delete process.env.CAREER_OPS_PIPELINE;
});
afterEach(() => {
  process.chdir(originalCwd);
  if (originalPipeline === undefined) delete process.env.CAREER_OPS_PIPELINE;
  else process.env.CAREER_OPS_PIPELINE = originalPipeline;
  rmSync(root, { recursive: true, force: true });
});

const ingest = (subject, config) => gmail.ingest({
  dataRoot: root, dryRun: true, settings: {}, log() {},
  env: { GMAIL_CLIENT_ID: 'fixture', GMAIL_CLIENT_SECRET: 'fixture', GMAIL_REFRESH_TOKEN: 'fixture' },
  admitJobs: jobs => admitPluginJobs(jobs, {
    id: 'gmail', jobPostings: true, config, gateOptions: { seen: new Set(), blacklist: new Map() },
  }).jobs,
  fetch: async url => ({ ok: true, json: async () => (
    url.includes('oauth2') ? { access_token: 'fixture' }
      : url.includes('messages?') ? { messages: [{ id: 'alert' }] }
        : { payload: {
          mimeType: 'text/html',
          headers: [
            { name: 'Subject', value: subject },
            { name: 'Authentication-Results', value: 'mx.google.com; dmarc=pass header.from=linkedin.com' },
          ],
          body: { data: Buffer.from(html).toString('base64url') },
        } }) }),
});

for (const [subject, config] of [
  // The role in the subject titles every link, so title_filter passes them all.
  ['Acme Corp is hiring an Operations Manager', { title_filter: { positive: ['operations manager'] } }],
  // With no role there, each link is titled with its own text ("Manage alerts").
  ['Your job alert for operations manager', {}],
]) {
  test(`"${subject}" admits the two jobs and none of the other links`, async () => {
    const jobs = await ingest(subject, config);
    assert.deepEqual(jobs.map(job => job.url), JOBS);
  });
}
