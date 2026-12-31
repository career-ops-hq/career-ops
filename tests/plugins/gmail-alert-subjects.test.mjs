// tests/plugins/gmail-alert-subjects.test.mjs — regression tests for #10456:
// parseRoleAtCompany() handles LinkedIn ("<Company> is hiring a <Role>") and
// Indeed ("<Role> @ <Company>") alert subjects, and gmail.ingest() logs a drop
// summary when admission filters out clean URLs instead of failing silently.
import { pass, fail, ROOT } from '../helpers.mjs';
import { pathToFileURL } from 'node:url';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseRoleAtCompany } from '../../plugins/gmail/_helpers.mjs';

const gmail = (await import(pathToFileURL(join(ROOT, 'plugins/gmail/index.mjs')).href)).default;
const b64 = (s) => Buffer.from(s, 'utf-8').toString('base64url');
const DMARC_PASS = {
  name: 'Authentication-Results',
  value: 'mx.google.com; dmarc=pass (p=REJECT) header.from=linkedin.com',
};

console.log('\ngmail — parseRoleAtCompany() parses LinkedIn, Indeed, and generic alert subjects');
try {
  const cases = [
    [
      'Gordian is hiring a Vice President, Operations Procurement – West…',
      { role: 'Vice President, Operations Procurement – West', company: 'Gordian' },
      'LinkedIn "is hiring a" with en-dash and trailing ellipsis',
    ],
    [
      'Zeiders Enterprises, Inc. is hiring a Regional Lead…',
      { role: 'Regional Lead', company: 'Zeiders Enterprises, Inc.' },
      'LinkedIn "is hiring a" with punctuation in company name',
    ],
    [
      'Acme Corp is hiring an Engineering Manager...',
      { role: 'Engineering Manager', company: 'Acme Corp' },
      'LinkedIn "is hiring an" with ASCII ellipsis',
    ],
    [
      'Acme is hiring Staff Software Engineers',
      { role: 'Staff Software Engineers', company: 'Acme' },
      'LinkedIn "is hiring" without article',
    ],
    [
      'Acme is hiring: Principal Architect',
      { role: 'Principal Architect', company: 'Acme' },
      'LinkedIn "is hiring:" with colon',
    ],
    [
      'New match: Acme is hiring a Backend Engineer | LinkedIn',
      { role: 'Backend Engineer', company: 'Acme' },
      'prefixed and pipe-suffixed LinkedIn alert',
    ],
    [
      'Senior Engineering Manager @ Indeed',
      { role: 'Senior Engineering Manager', company: 'Indeed' },
      'Indeed "{Role} @ {Company}" format',
    ],
    [
      'Job alert: Staff Platform Engineer @ Example Co - Remote',
      { role: 'Staff Platform Engineer', company: 'Example Co' },
      'prefixed and dash-suffixed Indeed alert',
    ],
    [
      'Principal Engineer at Stripe',
      { role: 'Principal Engineer', company: 'Stripe' },
      'classic "{Role} at {Company}" format still works',
    ],
    [
      'Engineer @ At Home',
      { role: 'Engineer', company: 'At Home' },
      'spaced "@" wins over "at" inside company name',
    ],
    [
      'Our client is hiring a Senior Engineer at Acme',
      { role: 'Senior Engineer', company: 'Acme' },
      'recruiter-led "is hiring ... at {Company}" preserves explicit company',
    ],
    [
      'Our client is hiring a Work at Home Advisor @ Acme',
      { role: 'Work at Home Advisor', company: 'Acme' },
      'recruiter-led "is hiring ... @ {Company}" prefers spaced "@" over earlier "at"',
    ],
    [
      'Acme is hiring: a Vice President',
      { role: 'Vice President', company: 'Acme' },
      'LinkedIn "is hiring: a" strips both colon and article',
    ],
  ];

  for (const [subject, expected, label] of cases) {
    const got = parseRoleAtCompany(subject);
    if (got && got.role === expected.role && got.company === expected.company) {
      pass(`parses ${label}`);
    } else {
      fail(`expected ${JSON.stringify(expected)} for ${label}, got ${JSON.stringify(got)}`);
    }
  }

  for (const [subject, label] of [
    ['Your Glassdoor and Indeed profiles are now synced', 'non-job notification email'],
    ['Acme is hiring', 'trailing "is hiring" with no role'],
    ['Acme is hiring a ', '"is hiring a" with no role'],
    ['Acme is hiring an...', '"is hiring an..." with no role'],
    ['Contact jobs@linkedin.com for help', 'email address without spaces around @'],
    ['', 'empty subject'],
    [null, 'null subject'],
    [`${'A'.repeat(100)} is hiring a Director`, 'company exceeding 100-char guard'],
    [`Acme is hiring a ${'B'.repeat(100)}`, 'role exceeding 100-char guard'],
  ]) {
    const got = parseRoleAtCompany(subject);
    if (got === null) pass(`returns null for ${label}`);
    else fail(`expected null for ${label}, got ${JSON.stringify(got)}`);
  }
} catch (err) {
  fail(`parseRoleAtCompany tests crashed: ${err && err.message}`);
}

console.log('\ngmail — ingest() admits LinkedIn/Indeed alert subjects and logs admission drops');
try {
  const runIngest = async (messagesById, admitJobs) => {
    const logs = [];
    const sandbox = mkdtempSync(join(tmpdir(), 'gmail-subjects-'));
    mkdirSync(join(sandbox, 'data'));
    writeFileSync(join(sandbox, 'data', 'gmail-state.json'), '{"processed_message_ids":[]}\n', 'utf-8');
    const prevPipeline = process.env.CAREER_OPS_PIPELINE;
    process.env.CAREER_OPS_PIPELINE = join(sandbox, 'data', 'pipeline.md');
    try {
      const jobs = await gmail.ingest({
        dataRoot: sandbox,
        dryRun: true,
        env: { GMAIL_CLIENT_ID: 'x', GMAIL_CLIENT_SECRET: 'y', GMAIL_REFRESH_TOKEN: 'z' },
        settings: {},
        log: (line) => logs.push(line),
        admitJobs,
        fetch: async (url) => {
          if (url.includes('oauth2')) return { ok: true, json: async () => ({ access_token: 'fake' }) };
          if (url.includes('messages?')) {
            return { ok: true, json: async () => ({ messages: Object.keys(messagesById).map(id => ({ id })) }) };
          }
          const hit = Object.keys(messagesById).find(id => url.includes(`messages/${id}?`));
          if (hit) return { ok: true, json: async () => messagesById[hit] };
          return { ok: true, json: async () => ({}) };
        },
      });
      return { jobs, logs };
    } finally {
      if (prevPipeline === undefined) delete process.env.CAREER_OPS_PIPELINE;
      else process.env.CAREER_OPS_PIPELINE = prevPipeline;
      rmSync(sandbox, { recursive: true, force: true });
    }
  };

  const makeMsg = (id, subject, bodyText) => ({
    id,
    payload: {
      mimeType: 'text/plain',
      headers: [{ name: 'Subject', value: subject }, DMARC_PASS],
      body: { data: b64(bodyText) },
    },
  });

  // Positive title filter resembling a real leadership filter (rejects "Job lead (email)").
  const leadershipFilter = (candidates) =>
    candidates.filter(c => /\b(vice president|regional lead|engineering manager)\b/i.test(c.title));

  // 1. LinkedIn + Indeed alert subjects are parsed and admitted under a strict title filter.
  const { jobs: admittedJobs, logs: admittedLogs } = await runIngest({
    'li-1': makeMsg(
      'li-1',
      'Gordian is hiring a Vice President, Operations Procurement – West…',
      'View job: https://www.linkedin.com/comm/jobs/view/4000000001',
    ),
    'in-1': makeMsg(
      'in-1',
      'Senior Engineering Manager @ Indeed',
      'Apply: https://www.indeed.com/rc/clk?jk=abcdef1234567890',
    ),
  }, leadershipFilter);

  if (admittedJobs.length === 2) pass('admits both LinkedIn and Indeed alert leads under a strict title filter');
  else fail(`expected 2 admitted jobs, got ${admittedJobs.length}: ${JSON.stringify(admittedJobs)}`);

  if (admittedJobs[0]?.title === 'Vice President, Operations Procurement – West' && admittedJobs[0]?.company === 'Gordian') {
    pass('preserves parsed role and company for LinkedIn alert');
  } else {
    fail(`unexpected LinkedIn job shape: ${JSON.stringify(admittedJobs[0])}`);
  }

  if (admittedJobs[1]?.title === 'Senior Engineering Manager' && admittedJobs[1]?.company === 'Indeed') {
    pass('preserves parsed role and company for Indeed alert');
  } else {
    fail(`unexpected Indeed job shape: ${JSON.stringify(admittedJobs[1])}`);
  }

  if (!admittedLogs.some(l => l.includes('filtered out'))) {
    pass('does not log a drop summary when all clean URLs are admitted');
  } else {
    fail(`unexpected drop summary log: ${JSON.stringify(admittedLogs)}`);
  }

  // 2. Unrecognized subject rejected by title filter logs a clear drop summary with fallback note.
  const { jobs: droppedFallback, logs: fallbackLogs } = await runIngest({
    'unknown-1': makeMsg(
      'unknown-1',
      'Your daily job recommendations',
      'View: https://boards.greenhouse.io/acme/jobs/12345',
    ),
  }, leadershipFilter);

  if (droppedFallback.length === 0) pass('unrecognized subject still respects admission filter');
  else fail(`expected 0 jobs for unrecognized subject, got ${droppedFallback.length}`);

  const fallbackSummary = fallbackLogs.find(l => l.includes('filtered out 1'));
  if (fallbackSummary && fallbackSummary.includes('fallback title "Job lead (email)"')) {
    pass('logs drop summary explaining fallback-title rejection');
  } else {
    fail(`expected fallback-title drop summary in logs, got ${JSON.stringify(fallbackLogs)}`);
  }

  // 3. Recognized subject rejected by title filter logs drop summary WITHOUT fallback note.
  const { jobs: droppedKnown, logs: knownLogs } = await runIngest({
    'known-1': makeMsg(
      'known-1',
      'Acme is hiring a Junior Support Associate',
      'View: https://boards.greenhouse.io/acme/jobs/99999',
    ),
  }, leadershipFilter);

  if (droppedKnown.length === 0) pass('recognized non-matching role is rejected by admission');
  else fail(`expected 0 jobs for non-matching role, got ${droppedKnown.length}`);

  const knownSummary = knownLogs.find(l => l.includes('filtered out 1'));
  if (knownSummary && !knownSummary.includes('fallback title')) {
    pass('logs drop summary without fallback note when subject role was parsed');
  } else {
    fail(`expected clean drop summary without fallback note, got ${JSON.stringify(knownLogs)}`);
  }
} catch (err) {
  fail(`ingest alert-subject tests crashed: ${err && err.message}`);
}
