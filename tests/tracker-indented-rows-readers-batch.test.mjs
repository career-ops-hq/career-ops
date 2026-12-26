// tests/tracker-indented-rows-readers-batch.test.mjs — an indented tracker is a
// tracker for every report reader, not just for verify-pipeline and close-stale.
//
// set-status and merge-tracker preserve an indented layout (#9269), and those
// two readers were fixed for it. The report readers called parseTrackerRow
// without the same allowance, so on the same file they saw no rows: a search
// answered "no matches", the funnel reported nothing, closing-soon found no
// deadlines, and the company history, calibration, hired-share, interview-term,
// LinkedIn-join and pattern readers all read an empty tracker.
//
// Run: node --test tests/tracker-indented-rows-readers-batch.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { loadTrackerRows as calibrateRows } from '../calibrate.mjs';
import { loadTrackerRows as companyHistoryRows } from '../company-history.mjs';
import { trackerLivenessTargets } from '../liveness-core.mjs';
import { computeClosingSoon } from '../closing-soon.mjs';
import { hiredRows } from '../hired-share.mjs';
import { classifyRows } from '../interview-jd-terms.mjs';
import { parseTrackerTargets } from '../linkedin-join.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |';
const SEPARATOR = '|---|---|---|---|---|---|---|---|---|---|';
const row = (n, company, role, status = 'Applied') =>
  `| ${n} | 2026-12-0${n} | ${company} | ${role} | 4.2/5 | ${status} | yes | [${n}](reports/${n}-${company.toLowerCase()}.md) | note${n} | https://x.test/${n} |`;

const flush = [HEADER, SEPARATOR, row(1, 'Acme', 'Eng'), row(2, 'Beta', 'Dev')].join('\n');
const indented = flush.split('\n').map((line) => `  ${line}`).join('\n');

const tmp = mkdtempSync(join(tmpdir(), 'co-indented-readers-'));

test('calibrate reads the same rows from an indented tracker', () => {
  const flushFile = join(tmp, 'flush.md');
  const indentedFile = join(tmp, 'indented.md');
  writeFileSync(flushFile, flush);
  writeFileSync(indentedFile, indented);
  const shape = (rows) => rows.map((r) => [r.num, r.company, r.score, r.status]);
  assert.deepEqual(shape(calibrateRows(indentedFile)), shape(calibrateRows(flushFile)));
  assert.equal(calibrateRows(indentedFile).length, 2);
});

// company-history resolves the tracker through CAREER_OPS_TRACKER before it
// falls back to the root it was given, so a shell that sets the variable sent
// this test to someone else's tracker. Cleared for the call, put back after.
const withoutTrackerOverride = (fn) => {
  const saved = process.env.CAREER_OPS_TRACKER;
  delete process.env.CAREER_OPS_TRACKER;
  try {
    return fn();
  } finally {
    if (saved === undefined) delete process.env.CAREER_OPS_TRACKER;
    else process.env.CAREER_OPS_TRACKER = saved;
  }
};

test('company-history reads the same rows from an indented tracker', () => {
  const shape = (root) => {
    const { rows, loaded } = withoutTrackerOverride(() => companyHistoryRows(root));
    assert.equal(loaded, true);
    return rows.map((r) => [r.num, r.company, r.role, r.status]);
  };
  const a = join(tmp, 'h-flush');
  const b = join(tmp, 'h-indented');
  mkdirSync(join(a, 'data'), { recursive: true });
  mkdirSync(join(b, 'data'), { recursive: true });
  writeFileSync(join(a, 'data', 'applications.md'), flush);
  writeFileSync(join(b, 'data', 'applications.md'), indented);
  assert.deepEqual(shape(b), shape(a));
  assert.equal(shape(b).length, 2);
});

test('doctor reads a fully indented tracker instead of stopping at no header', () => {
  // doctor.mjs runs its onboarding pass at import time, so this one runs as a
  // child process on a fixture checkout, like the analyze-patterns case.
  const script = fileURLToPath(new URL('../doctor.mjs', import.meta.url));
  const root = join(tmp, 'doctor-indented');
  mkdirSync(join(root, 'data'), { recursive: true });
  writeFileSync(join(root, 'data', 'applications.md'), indented);
  const res = spawnSync(process.execPath, [script, '--check-data', '--json', '--target', root], {
    encoding: 'utf-8',
    timeout: 60000,
    env: { ...process.env, CAREER_OPS_TRACKER: '' },
  });
  const out = JSON.parse(res.stdout);
  assert.equal(out.tracker.hasHeader, true, 'the indented header is recognised');
  assert.equal(out.tracker.rows, 2, 'both rows are counted');
  assert.equal(out.tracker.malformedRows.length, 0, 'the header is not read as a malformed row');
});

test('liveness targets see the same rows in an indented tracker', () => {
  const count = (text) => {
    const { targets, noUrl } = trackerLivenessTargets(text, { statuses: ['applied'] });
    return targets.length + noUrl.length;
  };
  assert.equal(count(indented), count(flush));
  assert.equal(count(indented), 2);
});

test('closing-soon checks the same rows in an indented tracker', () => {
  const today = new Date('2026-12-05T00:00:00Z');
  const checked = (md) => computeClosingSoon(md, { today, statuses: new Set(['applied']), jdsDir: null }).rowsChecked;
  assert.equal(checked(indented), checked(flush));
  assert.equal(checked(indented), 2);
});

test('hired-share reads the same hired rows from an indented tracker', () => {
  const hiredFlush = [HEADER, SEPARATOR, row(1, 'Acme', 'Eng', 'Hired'), row(2, 'Beta', 'Dev', 'Hired')].join('\n');
  const hiredIndented = hiredFlush.split('\n').map((line) => `  ${line}`).join('\n');
  assert.deepEqual(
    hiredRows(hiredIndented).map((r) => r.company),
    hiredRows(hiredFlush).map((r) => r.company),
  );
  assert.equal(hiredRows(hiredIndented).length, 2);
});

test('interview-jd-terms classifies the same rows from an indented tracker', () => {
  const nums = (content) => {
    const { positives, baseline } = classifyRows(content);
    return [...positives, ...baseline].map((e) => e.num).sort((a, b) => a - b);
  };
  assert.deepEqual(nums(indented), [1, 2]);
  assert.deepEqual(nums(indented), nums(flush));
});

test('linkedin-join targets the same companies from an indented tracker', () => {
  const companies = (content) => parseTrackerTargets(content).targets.map((t) => t.company).sort();
  assert.deepEqual(companies(indented), ['Acme', 'Beta']);
  assert.deepEqual(companies(indented), companies(flush));
});

test('analyze-patterns reads an indented tracker instead of reporting an empty one', () => {
  // analyze-patterns resolves its tracker at import time, so this one runs as a
  // child process against a fixture tracker rather than through an import.
  const script = fileURLToPath(new URL('../analyze-patterns.mjs', import.meta.url));
  const run = (trackerPath) => {
    const res = spawnSync(process.execPath, [script, '--min-threshold', '1'], {
      encoding: 'utf-8',
      timeout: 60000,
      env: { ...process.env, CAREER_OPS_TRACKER: trackerPath },
    });
    assert.equal(res.status, 0, `analyze-patterns exited ${res.status}: ${res.stderr}`);
    return JSON.parse(res.stdout);
  };

  const flushFile = join(tmp, 'ap-flush.md');
  const indentedFile = join(tmp, 'ap-indented.md');
  writeFileSync(flushFile, flush);
  writeFileSync(indentedFile, indented);

  const flushResult = run(flushFile);
  const indentedResult = run(indentedFile);

  assert.notEqual(flushResult.noData, true, 'the flush tracker produced no applications');
  assert.notEqual(indentedResult.noData, true, 'the indented tracker read as an empty tracker');
  assert.deepEqual(
    indentedResult.archetypeBreakdown ?? [],
    flushResult.archetypeBreakdown ?? [],
  );
});

test('cleanup', () => {
  rmSync(tmp, { recursive: true, force: true });
});

// check-jd-archive reads the tracker through three call sites, all of which took
// the parser without the indentation allowance: a health check on an indented
// tracker reported every application as having no archived JD, because it saw no
// rows at all. This is a second reader from the batch, so the fix is asserted
// beyond the first script that happened to get a case.
test('check-jd-archive reads an indented tracker', async () => {
  const { findUnarchivedApplications, mapTrackerCaptureLinks } = await import('../check-jd-archive.mjs');
  const root = mkdtempSync(join(tmpdir(), 'co-indented-jdarchive-'));
  try {
    const reports = join(root, 'reports');
    const jds = join(root, 'jds');
    mkdirSync(reports);
    mkdirSync(jds);
    const flushFile = join(root, 'flush.md');
    const indentedFile = join(root, 'indented.md');
    writeFileSync(flushFile, flush);
    writeFileSync(indentedFile, indented);

    const unarchived = (file) => findUnarchivedApplications(file, reports, jds).map((f) => [f.row, f.company]);
    assert.deepEqual(unarchived(indentedFile), unarchived(flushFile));
    assert.equal(unarchived(indentedFile).length, 2, 'both applications are read from an indented tracker');

  } finally { rmSync(root, { recursive: true, force: true }); }
});

// doctor --check-data composes the row count and the Report link inspection, so
// teaching one of them a layout and not the other gives a healthy verdict on a
// tracker full of dead links: the row count saw the rows, the inspection read a
// pipe-only file with no rows in it, and the dead-link list stayed empty.
const deadRow = (n) => `| ${n} | 2026-12-0${n} | Co${n} | Dev | 4.2/5 | Evaluated | yes | [${n}](../reports/999-dead-${n}.md) | note${n} | https://x.test/${n} |`;
const trackerIn = {
  flush: [HEADER, SEPARATOR, deadRow(1), deadRow(2)].join('\n'),
  indented: [HEADER, SEPARATOR, deadRow(1), deadRow(2)].map((line) => `  ${line}`).join('\n'),
  tabbed: [HEADER, SEPARATOR, deadRow(1), deadRow(2)].map((line) => line.replace(/ \| /g, '\t')).join('\n'),
};

test('doctor --check-data inspects Report links in every layout it counts rows in', () => {
  for (const [layout, tracker] of Object.entries(trackerIn)) {
    const root = mkdtempSync(join(tmpdir(), `co-doctor-${layout}-`));
    mkdirSync(join(root, 'data'), { recursive: true });
    mkdirSync(join(root, 'reports'), { recursive: true });
    writeFileSync(join(root, 'data/applications.md'), `${tracker}\n`);
    try {
      const r = spawnSync(process.execPath, [join(ROOT, 'doctor.mjs'), '--check-data', '--json'], {
        cwd: ROOT,
        encoding: 'utf-8',
        timeout: 60_000,
        env: {
          ...process.env,
          CAREER_OPS_ROOT: root,
          CAREER_OPS_DATA_DIR: '',
          CAREER_OPS_TRACKER: '',
          CAREER_OPS_PROFILE: '',
        },
      });
      const out = JSON.parse(r.stdout);
      assert.equal(out.tracker.rows, 2, `${layout}: the row count must see the rows`);
      assert.equal(out.ok, false, `${layout}: two dead links cannot pass`);
      assert.equal(out.reportLinks.dead.length, 2, `${layout}: both dead links must be inspected`);
      assert.equal(r.status, 1, `${layout}: a dead link is a hard failure`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});
