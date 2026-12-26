// tests/jobvite-posted-at-timezone.test.mjs — Jobvite's feed date is M/D/YYYY.
// Date.parse() reads that as local midnight, so east of UTC the posting date
// landed one day early (2026-12-01 became 2026-11-30 under Asia/Kolkata).
// toEpochMs() now reads M/D/YYYY as a UTC calendar date (#9991).
//
// Run:  node --test tests/jobvite-posted-at-timezone.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseJobviteXml } from '../providers/jobvite.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const XML = '<result><job><title>Eng</title><detail-url>https://jobs.jobvite.com/x/job/o1</detail-url><date>12/1/2026</date></job></result>';

test('parseJobviteXml reads M/D/YYYY as UTC midnight', () => {
  const [job] = parseJobviteXml(XML, 'X');
  assert.equal(job.postedAt, Date.UTC(2026, 11, 1));
  assert.equal(new Date(job.postedAt).toISOString().slice(0, 10), '2026-12-01');
});

test('the posting date is the same under a non-UTC timezone east of GMT', () => {
  const script = `
    const { parseJobviteXml } = await import(${JSON.stringify(new URL('../providers/jobvite.mjs', import.meta.url).href)});
    const xml = ${JSON.stringify(XML)};
    const [job] = parseJobviteXml(xml, 'X');
    console.log(new Date(job.postedAt).toISOString().slice(0, 10));
  `;
  for (const tz of ['Asia/Kolkata', 'Pacific/Auckland', 'UTC']) {
    const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: ROOT,
      env: { ...process.env, TZ: tz },
      encoding: 'utf8',
    });
    assert.equal(res.status, 0, `${tz}: ${res.stderr}`);
    assert.equal(res.stdout.trim(), '2026-12-01', tz);
  }
});

test('an invalid calendar date is dropped, not rolled over', () => {
  const xml = '<result><job><title>Eng</title><detail-url>https://jobs.jobvite.com/x/job/o2</detail-url><date>2/30/2026</date></job></result>';
  const [job] = parseJobviteXml(xml, 'X');
  assert.equal(job.postedAt, undefined);
});
