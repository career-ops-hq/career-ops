// tests/ats-api-closure.test.mjs — an ATS API's own "closed" flag reaches every
// caller as a closure, never as a JD.
//
// The tier-1 API normalizers used to write the flag into the JD text as a
// line ("Applications closed (canApply: false)") and return it as a live
// JD, so fetch-jd.mjs printed it and exited 0, where a closed page exits 3
// with CLOSED_POSTING. Each flag below now comes back as closedPosting():
// `closed: true`, `evidence`, and no text.
//
// Run:  node --test tests/ats-api-closure.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { describeSpawn } from './helpers/describe-spawn.mjs';
import { fetchJdViaKnownApi } from '../browser-extract.mjs';
import { fromKnownApi } from '../batch/jd-rescue.mjs';
import { classifyLiveness } from '../liveness-core.mjs';
import { gateUrlJdResult } from '../keyword-match.mjs';
import { fetchJdText } from '../jd-years.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const fixture = (name) => readFileSync(join(ROOT, 'tests', 'fixtures', name), 'utf8');
const JD = `<p>${'Own the planning process and partner with finance leaders across the business. '.repeat(10)}</p>`;

// One closed posting per flag: the posting URL, the URL fragment its API
// request carries, the API's answer, and the evidence fetch-jd prints.
const CASES = [
  {
    flag: 'Workday canApply: false',
    url: 'https://acme.wd5.myworkdayjobs.com/External/job/Austin-TX/Planning-Lead_R1',
    api: '/wday/cxs/',
    type: 'application/json',
    body: JSON.stringify({ jobPostingInfo: { title: 'Planning Lead', jobDescription: JD, canApply: false } }),
  },
  {
    flag: 'SmartRecruiters active: false',
    url: 'https://jobs.smartrecruiters.com/Acme/744000012345678-planning-lead',
    api: 'api.smartrecruiters.com',
    type: 'application/json',
    body: JSON.stringify({ name: 'Planning Lead', active: false, jobAd: { sections: { jobDescription: { text: JD } } } }),
  },
  {
    flag: 'Zoho Recruit shows the posting as filled',
    url: 'https://exampleco.zohorecruit.com/jobs/Careers/100000000009803001/Customer-Service-Representative',
    api: 'zohorecruit.com/jobs/Careers/100000000009803001',
    type: 'text/html',
    body: fixture('zoho-recruit-detail-locked.html'),
  },
  {
    flag: 'UKG OpportunityIsClosed: true',
    url: 'https://recruiting2.ultipro.com/EXA1000EXCO/JobBoard/0c8a6f9e-2b1d-4e57-9a3c-5d7f1e2b4c60/OpportunityDetail?opportunityId=5e0c2b9a-7f41-4d2e-8b6a-1c9d3e7f2a10',
    api: 'recruiting2.ultipro.com',
    type: 'text/html',
    body: fixture('ultipro-detail-closed.html'),
  },
  // No flag at all: the API's own description says the role is closed. The
  // dispatcher judges that text once, so every caller gets the same closure.
  {
    flag: 'closure text in the greenhouse API description: expired_body',
    url: 'https://job-boards.greenhouse.io/acme/jobs/4000123',
    api: 'boards-api.greenhouse.io',
    type: 'application/json',
    body: JSON.stringify({ id: 4000123, title: 'Planning Lead', content: '<p>This role is closed.</p>' }),
  },
  // `jobAd` is optional in SmartRecruiters' PostingDetails: the flag alone closes it.
  {
    flag: 'SmartRecruiters active: false',
    noText: true,
    url: 'https://jobs.smartrecruiters.com/Acme/744000012345679-planning-lead',
    api: 'api.smartrecruiters.com',
    type: 'application/json',
    body: JSON.stringify({ name: 'Planning Lead', active: false }),
  },
];

// Serve the case's answer for its API request and fail anything else, so a
// fallback to the page shows up as a miss, not a pass.
const stub = (c) => async (u) => String(u).includes(c.api)
  ? new Response(c.body, { headers: { 'content-type': c.type } })
  : new Response('', { status: 500 });

async function withFetch(fetcher, run) {
  const previous = globalThis.fetch;
  globalThis.fetch = fetcher;
  try { return await run(); } finally { globalThis.fetch = previous; }
}

function runCli(c, script, args) {
  const dir = mkdtempSync(join(tmpdir(), 'ats-api-closure-'));
  try {
    const preload = join(dir, 'preload.mjs');
    writeFileSync(preload, `import { setHostResolver } from ${JSON.stringify(pathToFileURL(join(ROOT, 'liveness-browser.mjs')).href)};
setHostResolver(async () => ['93.184.216.34']);
const c = ${JSON.stringify(c)};
globalThis.fetch = async (u) => String(u).includes(c.api)
  ? new Response(c.body, { headers: { 'content-type': c.type } })
  : new Response('', { status: 500 });`);
    return spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, join(ROOT, script), ...args],
      { cwd: ROOT, encoding: 'utf8', timeout: 30000, env: { ...process.env, CAREER_OPS_NO_DNS_CACHE: '', NODE_USE_ENV_PROXY: '' } });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

for (const c of CASES) {
  test(`${c.flag}: the dispatcher returns a closure with no JD text`, async () => {
    const result = await withFetch(stub(c), () => fetchJdViaKnownApi(c.url));
    assert.equal(result?.closed, true, JSON.stringify(result));
    assert.equal(result.evidence, c.flag);
    assert.equal(result.text, '');
    assert.equal(result.closedPostingText.length > 0, !c.noText, 'the served JD, if any, is kept for the archive');
  });

  test(`${c.flag}: jd-rescue stops on the closure instead of rescuing another text`, async () => {
    assert.deepEqual(await withFetch(stub(c), () => fromKnownApi(c.url)), { closed: true, evidence: c.flag });
  });

  test(`${c.flag}: fetch-jd.mjs exits 3 with CLOSED_POSTING`, () => {
    const run = runCli(c, 'fetch-jd.mjs', [c.url]);
    assert.equal(run.status, 3, describeSpawn(run));
    assert.equal(run.stdout, `CLOSED_POSTING ${c.flag}`);
  });

  test(`${c.flag}: browser-extract.mjs jd mode fails as unavailable without a browser`, () => {
    const run = runCli(c, 'browser-extract.mjs', [c.url, '--mode', 'jd']);
    assert.equal(run.status, 1, describeSpawn(run));
    assert.equal(run.stdout, '');
    assert.deepEqual(JSON.parse(run.stderr.trim()), { error: c.flag, code: 'unavailable', url: c.url });
  });

  test(`${c.flag}: jd-years reads it as closed, not as a JD`, async () => {
    await withFetch(stub(c), () => assert.rejects(fetchJdText(c.url), new RegExp(`says the posting is closed \\(${c.flag}\\)`)));
  });
}

// A live description can match liveness-core's weaker `expired` verdicts, which
// are about page layout, not this posting. It stays a JD for every reader.
test('a live API description that matches the listing-page heuristic is still a JD', async () => {
  const c = {
    url: 'https://job-boards.greenhouse.io/acme/jobs/4000124',
    api: 'boards-api.greenhouse.io',
    type: 'application/json',
    body: JSON.stringify({ id: 4000124, title: 'Search Engineer', content: `<p>Build the search UI that displays 3 jobs found. ${'You will own ranking and relevance. '.repeat(20)}</p>` }),
  };
  const result = await withFetch(stub(c), () => fetchJdViaKnownApi(c.url));
  assert.equal(classifyLiveness({ status: 200, requestedUrl: c.url, finalUrl: c.url, bodyText: result.text || result.closedPostingText }).code, 'listing_page', 'the case must hit the heuristic');
  assert.equal(result.closed, undefined, result.evidence);
  assert.match(result.text, /3 jobs found/);
  assert.match(await withFetch(stub(c), () => fetchJdText(c.url)), /3 jobs found/);
  const run = runCli(c, 'fetch-jd.mjs', [c.url]);
  assert.equal(run.status, 0, describeSpawn(run));
  assert.match(run.stdout, /3 jobs found/);
});

test('keyword-match reports an API closure as unavailable, not as thin text', () => {
  const gated = gateUrlJdResult(CASES[0].url, { url: CASES[0].url, title: 'X', text: '', closed: true, evidence: CASES[0].flag, ats: 'workday' });
  assert.equal(gated.ok, false);
  assert.equal(gated.code, 'unavailable');
  assert.match(gated.message, /Workday canApply: false/);
});

// The guard for the class: no normalizer writes a closure into the JD text it
// returns. It reads the meta lines browser-extract.mjs builds; it would not
// catch a new ATS whose closed flag nobody maps at all.
test('no JD normalizer writes a closure line into its text', () => {
  const source = readFileSync(join(ROOT, 'browser-extract.mjs'), 'utf8');
  const closureLines = [...source.matchAll(/meta\.push\(([^;]*)\);/g)]
    .map((m) => m[1])
    .filter((arg) => /closed|filled|inactive|no longer|expired/i.test(arg));
  assert.deepEqual(closureLines, [], 'return closedPosting() instead of a text line');
});
