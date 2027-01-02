// Regression (#4385): reserve-report-num.mjs and merge-tracker.mjs disagreed
// on batch-state "failed" rows. reserve-report-num.mjs computed occupancy
// from report files and tracker rows only, so it re-issued a number that
// batch-state.tsv marks "failed" -- and merge-tracker.mjs's anti-fabrication
// guard then refuses to merge a tracker line for that exact number. The two
// scripts must agree: a number batch-state marks "failed" is not available.

import { strict as assert } from 'assert';
import { spawnSync } from 'child_process';
import fs, { existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'os';
import { join } from 'path';
import { reserveReportNumbers, releaseReportNumbers } from '../reserve-report-num.mjs';
import { ROOT, pass, fail } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

// The allocator and the merge both read these, and each fixture is its own root.
for (const key of Object.keys(process.env)) {
  if (key.startsWith('CAREER_OPS_')) delete process.env[key];
}

async function reserveIn(dir) {
  // Pass the fixture path explicitly so a CAREER_OPS_BATCH_STATE set in the
  // caller's environment cannot redirect these tests to another file.
  const nums = await reserveReportNumbers(1, {
    rootDir: dir,
    batchStateFile: join(dir, 'batch/batch-state.tsv'),
  });
  await releaseReportNumbers(nums, { rootDir: dir });
  return String(nums[0]).padStart(3, '0');
}

{
  const dir = mkdtempSync(join(tmpdir(), 'rrn-failed-'));
  try {
    mkdirSync(join(dir, 'reports'), { recursive: true });
    mkdirSync(join(dir, 'data'), { recursive: true });
    mkdirSync(join(dir, 'batch'), { recursive: true });
    writeFileSync(
      join(dir, 'data/applications.md'),
      '# Applications Tracker\n\n'
      + '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n'
      + '|---|---|---|---|---|---|---|---|---|\n'
    );
    // No report files or tracker rows occupy 001 -- only batch-state.tsv
    // marks it "failed" for a job that never produced a report.
    writeFileSync(
      join(dir, 'batch/batch-state.tsv'),
      'id\turl\tstatus\tstarted\tcompleted\treport_num\tscore\terror\tretries\n'
      + 'job-1\thttps://example.com/job\tfailed\t2026-09-01T00:00:00Z\t\t001\t\tsession limit\t1\n'
    );

    const got = await reserveIn(dir);
    if (got === '002') {
      pass(`reserve skips a batch-state "failed" number → ${got}`);
    } else {
      fail(`reserve re-issued a batch-state "failed" number: expected 002, got ${got}`);
    }
  } catch (err) {
    fail(`reserve-report-num failed-batch-state test threw: ${err.message.split('\n')[0]}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// A "failed" row with no report_num (still running / never claimed a slot)
// must not occupy anything.
{
  const dir = mkdtempSync(join(tmpdir(), 'rrn-failed-none-'));
  try {
    mkdirSync(join(dir, 'reports'), { recursive: true });
    mkdirSync(join(dir, 'data'), { recursive: true });
    mkdirSync(join(dir, 'batch'), { recursive: true });
    writeFileSync(
      join(dir, 'data/applications.md'),
      '# Applications Tracker\n\n'
      + '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n'
      + '|---|---|---|---|---|---|---|---|---|\n'
    );
    writeFileSync(
      join(dir, 'batch/batch-state.tsv'),
      'id\turl\tstatus\tstarted\tcompleted\treport_num\tscore\terror\tretries\n'
      + 'job-1\thttps://example.com/job\tfailed\t2026-09-01T00:00:00Z\t\t-\t\tsession limit\t1\n'
    );

    const got = await reserveIn(dir);
    assert.equal(got, '001');
    pass(`reserve ignores a batch-state "failed" row with no report_num → ${got}`);
  } catch (err) {
    fail(`reserve-report-num failed-no-num test threw: ${err.message.split('\n')[0]}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// A corrupt "failed" row must not poison occupancy: "12abc" is not a number
// and 9007199254740992 is not a safe integer. Both are ignored, so the next
// free slot is still 001.
{
  const dir = mkdtempSync(join(tmpdir(), 'rrn-failed-corrupt-'));
  try {
    mkdirSync(join(dir, 'reports'), { recursive: true });
    mkdirSync(join(dir, 'data'), { recursive: true });
    mkdirSync(join(dir, 'batch'), { recursive: true });
    writeFileSync(
      join(dir, 'data/applications.md'),
      '# Applications Tracker\n\n'
      + '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n'
      + '|---|---|---|---|---|---|---|---|---|\n'
    );
    writeFileSync(
      join(dir, 'batch/batch-state.tsv'),
      'id\turl\tstatus\tstarted\tcompleted\treport_num\tscore\terror\tretries\n'
      + 'job-1\thttps://example.com/a\tfailed\t2026-09-01T00:00:00Z\t\t12abc\t\tsession limit\t1\n'
      + 'job-2\thttps://example.com/b\tfailed\t2026-09-01T00:00:00Z\t\t9007199254740992\t\tsession limit\t1\n'
    );

    const got = await reserveIn(dir);
    assert.equal(got, '001');
    pass(`reserve ignores corrupt batch-state "failed" report numbers → ${got}`);
  } catch (err) {
    fail(`reserve-report-num failed-corrupt test threw: ${err.message.split('\n')[0]}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// An unfinished offer keeps its number once its sentinel is gone: the runner
// starts it again by moving every report and tracker row under that number to
// batch/logs/quarantine, whoever wrote them. A finished one is never started
// again, so its row alone holds nothing.
for (const [status, expected] of [
  ['processing', '002'],
  ['rate_limited', '002'],
  ['paused_rate_limit', '002'],
  ['completed', '001'],
]) {
  const dir = mkdtempSync(join(tmpdir(), 'rrn-unfinished-'));
  try {
    mkdirSync(join(dir, 'batch'), { recursive: true });
    writeFileSync(
      join(dir, 'batch/batch-state.tsv'),
      'id\turl\tstatus\tstarted\tcompleted\treport_num\tscore\terror\tretries\n'
      + `job-1\thttps://example.com/job\t${status}\t2026-09-01T00:00:00Z\t\t001\t\t-\t0\n`
    );

    const got = await reserveIn(dir);
    assert.equal(got, expected);
    pass(`reserve next to a batch-state "${status}" row holding 001 → ${got}`);
  } catch (err) {
    fail(`reserve-report-num "${status}" batch-state test: ${err.message.split('\n')[0]}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// A dealbreaker skip writes a SKIP tracker row and no report, so once its
// sentinel is collected as stale only that waiting row says the number is in
// use. The hold ends when the merge takes the row: the tracker row holds the
// number then, or nothing does because the skip folded into an existing row.
const SKIP_URL = 'https://example.com/job';
const SKIP_ROW = 'num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\turl\n'
  + `002\t2026-09-01\tFabrikam\tProduct Designer\tSKIP\tN/A\t❌\t-\tDealbreaker: "No on-site" vs "On site"\t${SKIP_URL}\n`;

function skippedOfferIn(dir, { id = 'job-1' } = {}) {
  mkdirSync(join(dir, 'data'), { recursive: true });
  mkdirSync(join(dir, 'batch', 'tracker-additions'), { recursive: true });
  writeFileSync(
    join(dir, 'data/applications.md'),
    '# Applications Tracker\n\n'
    + '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |\n'
    + '|---|---|---|---|---|---|---|---|---|---|\n'
    + `| 1 | 2026-08-01 | Fabrikam | Product Designer | 4.0/5 | Evaluated | ❌ | - | - | ${SKIP_URL} |\n`
  );
  writeFileSync(
    join(dir, 'batch/batch-state.tsv'),
    'id\turl\tstatus\tstarted\tcompleted\treport_num\tscore\terror\tretries\n'
    + `${id}\t${SKIP_URL}\tskipped\t2026-09-01T00:00:00Z\t2026-09-01T00:05:00Z\t002\t-\tdealbreaker: "No on-site"\t0\n`
  );
}

async function checkSkip(name, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'rrn-skipped-'));
  try {
    await fn(dir);
    pass(name);
  } catch (err) {
    fail(`${name}: ${err.message.split('\n')[0]}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

await checkSkip('reserve skips a skipped offer\'s number until the merge takes its row', async (dir) => {
  skippedOfferIn(dir);
  const waiting = join(dir, 'batch', 'tracker-additions', 'job-1.tsv');
  writeFileSync(waiting, SKIP_ROW);
  assert.equal(await reserveIn(dir), '003', 'the row still waits');

  // The real merge, so the hold and the merge agree on where a row waits.
  const env = { ...process.env, CAREER_OPS_ROOT: dir };
  const merge = spawnSync(process.execPath, [join(ROOT, 'merge-tracker.mjs')], { cwd: dir, encoding: 'utf8', env });
  assert.equal(merge.status, 0, describeSpawn(merge));
  assert.equal(existsSync(waiting), false, 'the merge took the row');
  assert.equal(await reserveIn(dir), '002', 'the skip folded into row 1, so nothing uses its number');
});

await checkSkip('reserve ignores a skipped offer that has no waiting row', async (dir) => {
  skippedOfferIn(dir);
  writeFileSync(join(dir, 'batch', 'tracker-additions', 'job-2.tsv'), SKIP_ROW);
  assert.equal(await reserveIn(dir), '002');
});

// A NUL makes the lookup throw on every platform, standing in for a folder
// that cannot be read.
await checkSkip('reserve keeps a skipped offer\'s number when its row cannot be looked up', async (dir) => {
  skippedOfferIn(dir, { id: 'job\0-1' });
  assert.equal(await reserveIn(dir), '003');
});

// An unreadable additions directory cannot be treated as empty: the pending row
// still holds its number, so reservation must fail instead of reissuing it.
{
  const dir = mkdtempSync(join(tmpdir(), 'rrn-additions-eacces-'));
  const additions = join(dir, 'batch', 'tracker-additions');
  const originalReaddirSync = fs.readdirSync;
  try {
    mkdirSync(additions, { recursive: true });
    writeFileSync(join(additions, '001-fabrikam.tsv'), 'pending\n');
    fs.readdirSync = function(path, ...args) {
      if (path === additions) {
        throw Object.assign(new Error(`EACCES: permission denied, scandir '${path}'`), { code: 'EACCES' });
      }
      return originalReaddirSync.call(this, path, ...args);
    };
    syncBuiltinESMExports();
    let error;
    try {
      await reserveIn(dir);
    } catch (err) {
      error = err;
    }
    if (error?.code === 'EACCES') {
      pass('reserve fails instead of reusing a number when tracker-additions cannot be read');
    } else {
      fail(`reserve treated an unreadable tracker-additions directory as empty: ${error?.message ?? 'reserved a number'}`);
    }
  } catch (err) {
    fail(`reserve-report-num unreadable-additions test threw: ${err.message.split('\n')[0]}`);
  } finally {
    fs.readdirSync = originalReaddirSync;
    syncBuiltinESMExports();
    rmSync(dir, { recursive: true, force: true });
  }
}

// A readable additions directory can still have a file whose lookup fails: a
// directory without search permission lets readdirSync succeed while each
// file's statSync throws EACCES. That pending row keeps its number, so
// reservation must fail instead of omitting it and reissuing the number.
{
  const dir = mkdtempSync(join(tmpdir(), 'rrn-additions-file-eacces-'));
  const additions = join(dir, 'batch', 'tracker-additions');
  const pending = join(additions, '001-fabrikam.tsv');
  const originalStatSync = fs.statSync;
  try {
    mkdirSync(additions, { recursive: true });
    writeFileSync(pending, 'pending\n');
    fs.statSync = function(path, ...args) {
      if (path === pending) {
        throw Object.assign(new Error(`EACCES: permission denied, stat '${path}'`), { code: 'EACCES' });
      }
      return originalStatSync.call(this, path, ...args);
    };
    syncBuiltinESMExports();
    let error;
    try {
      await reserveIn(dir);
    } catch (err) {
      error = err;
    }
    if (error?.code === 'EACCES') {
      pass('reserve fails instead of reusing a number when a tracker-addition file cannot be inspected');
    } else {
      fail(`reserve omitted a pending tracker addition whose stat failed: ${error?.message ?? 'reserved a number'}`);
    }
  } catch (err) {
    fail(`reserve-report-num unreadable-addition-file test threw: ${err.message.split('\n')[0]}`);
  } finally {
    fs.statSync = originalStatSync;
    syncBuiltinESMExports();
    rmSync(dir, { recursive: true, force: true });
  }
}
