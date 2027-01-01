// tests/verify-portals-peopleadmin-probe.test.mjs — the portal health check
// follows the provider the scan routes an entry to. With `provider: peopleadmin`,
// a stale Greenhouse `api` and a PeopleAdmin tenant `careers_url`, scan.mjs reads
// PeopleAdmin; the probe must read PeopleAdmin too instead of returning the old
// Greenhouse board's status (#10817).
//
// Run:  node --test tests/verify-portals-peopleadmin-probe.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyCompanies } from '../verify-portals.mjs';
import peopleadmin from '../providers/peopleadmin.mjs';

const HOST = 'exampleuniversity.peopleadmin.com';
const FEED_URL = `https://${HOST}/postings/all_jobs.atom`;
const FEED = `<?xml version="1.0" encoding="UTF-8"?>
<feed xml:lang="en-US" xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>https://${HOST}/postings/1234</id>
    <published>2026-12-18T14:25:23-05:00</published>
    <link rel="alternate" type="text/html" href="https://${HOST}/postings/1234"/>
    <title>Research &amp; Data Analyst</title>
    <content>&lt;div&gt;Duties of the posting.&lt;/div&gt;</content>
    <author><name>Science - 1234</name></author>
  </entry>
</feed>
`;

test('provider: peopleadmin with a stale Greenhouse api probes the PeopleAdmin feed', async () => {
  const calls = [];
  const fetchJson = async (url) => {
    calls.push({ kind: 'json', url });
    throw new Error(`unexpected JSON request to ${url}`);
  };
  const fetchText = async (url) => {
    calls.push({ kind: 'text', url });
    return FEED;
  };
  const providers = new Map([['peopleadmin', peopleadmin]]);
  const [row] = await verifyCompanies(
    [{
      name: 'Example University',
      provider: 'peopleadmin',
      api: 'https://boards-api.greenhouse.io/v1/boards/acme/jobs',
      careers_url: `https://${HOST}/postings/search`,
    }],
    { fetchJson, fetchText, providers, httpCtx: { fetchJson, fetchText } },
  );
  assert.equal(row.status, 'live');
  assert.equal(row.provider, 'peopleadmin');
  assert.equal(row.jobCount, 1);
  assert.deepEqual(calls, [{ kind: 'text', url: FEED_URL }]);
});
