import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { ROOT } from './helpers.mjs';

for (const reason of ['page-cap', 'fetch-error', 'descriptions-omitted', null]) {
  test(`sequential retry reports inventory completeness: ${reason}`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'retry-truncation-'));
    try {
      mkdirSync(join(dir, 'data/cache/ats-companies'), { recursive: true });
      writeFileSync(join(dir, 'data/cache/ats-companies/workday.json'), JSON.stringify(['fixture|wd5|Careers', 'healthy|wd5|Careers']));
      writeFileSync(join(dir, 'portals.yml'), 'title_filter:\n  positive: [manager]\ndomain_filter: [blockchain]\n');
      writeFileSync(join(dir, 'launch.mjs'), `
import workday, { WORKDAY_TRUNCATED_REASON } from ${JSON.stringify(pathToFileURL(join(ROOT, 'providers/workday.mjs')).href)};
let calls = 0;
workday.fetch = async (entry) => {
  // A second board that always answers in full, so the sweep never counts as
  // one that reached nothing, whatever the first board returns.
  if (entry.name === 'healthy') return [{ title: 'Blockchain Manager', url: 'https://healthy.wd5.myworkdayjobs.com/Careers/job/manager', location: 'Remote', date: new Date().toISOString() }];
  const jobs = [{ title: 'Office Manager', url: 'https://fixture.wd5.myworkdayjobs.com/Careers/job/office', location: 'Remote', date: new Date().toISOString() }];
  if (++calls === 1) jobs.workdayTruncated = WORKDAY_TRUNCATED_REASON.TRANSIENT;
  else if (${JSON.stringify(reason)}) jobs.truncated = { reason: ${JSON.stringify(reason)} };
  return jobs;
};
workday.enrichDate = async () => {};
workday.enrichLocation = async () => {};
globalThis.fetch = async () => { throw new Error('unexpected network request'); };
process.argv[1] = ${JSON.stringify(join(ROOT, 'scan-ats-full.mjs'))};
await import(${JSON.stringify(pathToFileURL(join(ROOT, 'scan-ats-full.mjs')).href)});
`);
      const result = spawnSync(process.execPath, [join(dir, 'launch.mjs'), '--ats', 'workday', '--dry-run', '--json'], {
        cwd: ROOT, encoding: 'utf8', timeout: 15000,
        env: { ...process.env, CAREER_OPS_ROOT: dir, CAREER_OPS_DATA_DIR: '', CAREER_OPS_HOST_PACING: '0', CAREER_OPS_DNS_LOOKUPS_PER_MIN: '0' },
      });
      assert.equal(result.status, 0, result.stderr);
      const summary = JSON.parse(result.stdout);
      const incomplete = reason !== null && reason !== 'descriptions-omitted';
      assert.equal(summary.unreachableBoards, incomplete ? 1 : 0);
      assert.equal(summary.domainGatedBoards, incomplete ? 0 : 1);
      if (incomplete) assert.equal(summary.unreachableByCause.truncated, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
