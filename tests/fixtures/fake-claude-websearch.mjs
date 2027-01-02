#!/usr/bin/env node
// Stand-in for `claude -p` in tests/websearch-queries.test.mjs: records each
// call and returns fixed postings in the --output-format json envelope. The
// LinkedIn, Indeed and Glassdoor hits must be dropped: those hosts are
// aggregators. The careers.other.example hit must survive.
import { appendFileSync } from 'fs';
if (process.env.CO_TEST_CLAUDE_MARKER) appendFileSync(process.env.CO_TEST_CLAUDE_MARKER, 'run\n');
if (process.env.CO_TEST_CLAUDE_FAIL) {
  process.stderr.write(`${process.env.CO_TEST_CLAUDE_FAIL}\n`);
  process.exit(1);
}
const hits = [
  { title: 'Director, Platform Engineering', url: 'https://jobs.lever.co/acmeco/platform-director-fixture', company: 'Acme Co', location: 'Remote' },
  { title: 'Platform Engineer', url: 'https://careers.other.example/jobs/platform-fixture', company: 'Other Co', location: 'Remote' },
  { title: 'Platform Manager', url: 'https://www.linkedin.com/jobs/view/4100000001', company: 'Linked Co', location: 'Remote' },
  { title: 'Platform Lead', url: 'https://www.indeed.com/viewjob?jk=fixture0001', company: 'Indeed Co', location: 'Remote' },
  { title: 'Platform Director', url: 'https://www.glassdoor.com/job-listing/platform-director-fixture', company: 'Glass Co', location: 'Remote' },
];
// A query naming "retitled" reports the Lever posting under a title the
// filter rejects, as a second search wording the same page differently would.
if (process.argv.some((a) => a.includes('retitled'))) hits[0] = { ...hits[0], title: 'Director, Engineering' };
if (process.env.CO_TEST_CLAUDE_URL) hits[0] = { ...hits[0], url: process.env.CO_TEST_CLAUDE_URL };
process.stdout.write(JSON.stringify({
  type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.01,
  result: JSON.stringify(hits),
}));
