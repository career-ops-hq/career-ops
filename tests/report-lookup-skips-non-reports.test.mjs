// tests/report-lookup-skips-non-reports.test.mjs — a lookup by report number
// finds the report, not another file whose name starts with the same digits.
//
// `scan-ats-full.mjs --md-out reports` writes `2026-11-01.md` into reports/, and
// reserve-report-num.mjs keeps `042-RESERVED.md` beside a report until the
// reservation is released. Both sort before most reports, so a lookup that takes
// leading digits as the report number read the digest as report 2026: the number
// looked shared, or the digest itself was opened and linked.
//
// Run:  node --test tests/report-lookup-skips-non-reports.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { locateApplyReport } from '../apply-scope.mjs';
import { findReportName, findReportNames } from '../lib/output-names.mjs';
import { reportUrlForNumbers } from '../tracker-parse.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const POSTING = 'https://jobs.example.test/4521';
const REPORT = `# Acme\n\n**URL:** ${POSTING}\n**Score:** 4.2/5\n`;
// The shape scan-ats-full.mjs writes: links, no **URL:** line, no score.
const DIGEST = '# Reverse ATS Scan — 2026-11-01\n> 1 jobs | since 7d | no liveness check\n\n- [Analyst @ Other](https://jobs.example.test/9) — Remote | example | 2026-11-01\n';

const DIGEST_CASE = { num: 2026, report: '2026-acme-2026-11-20.md', other: '2026-11-01.md', text: DIGEST };
const RESERVED_CASE = { num: 42, report: '042-acme-2026-11-20.md', other: '042-RESERVED.md', text: '' };

function dataRoot(t, files) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-report-lookup-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['data', 'batch', 'reports']) mkdirSync(join(root, dir));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, 'reports', name), text);
  return root;
}

const applyIo = { exists: existsSync, list: (dir) => readdirSync(dir) };

for (const { num, report, other, text } of [DIGEST_CASE, RESERVED_CASE]) {
  test(`report ${num} beside ${other}: every lookup finds the report`, (t) => {
    const root = dataRoot(t, { [other]: text, [report]: REPORT });
    // Sorted, so the file that is not a report comes first on every platform.
    const names = [other, report];

    assert.deepEqual(findReportNames(num, names), [report]);
    assert.equal(findReportName(num, names), report);

    const located = locateApplyReport(root, String(num), applyIo);
    assert.equal(located.ok, true, JSON.stringify(located));
    assert.equal(basename(located.path), report);

    assert.equal(reportUrlForNumbers([num], join(root, 'reports'), () => true), POSTING);
  });

  test(`report ${num} beside ${other}: reconcile-pipeline links the report and its score`, (t) => {
    const root = dataRoot(t, { [other]: text, [report]: REPORT });
    const pipeline = join(root, 'data', 'pipeline.md');
    const state = join(root, 'batch', 'batch-state.tsv');
    writeFileSync(pipeline, `# Pipeline\n\n## Pending\n\n- [ ] ${POSTING} | Acme | Engineer\n\n## Processed\n\n`);
    writeFileSync(state,
      `id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries\n1\t${POSTING}\tcompleted\t2026-11-20\t2026-11-20\t${num}\t-\t\t0\n`);
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CAREER_OPS_')));

    const result = spawnSync(process.execPath, [join(ROOT, 'reconcile-pipeline.mjs'), '--pipeline', pipeline, '--state', state], {
      cwd: root,
      env: { ...env, CAREER_OPS_ROOT: root },
      encoding: 'utf8',
      timeout: 30_000,
    });

    assert.equal(result.status, 0, describeSpawn(result, '\n'));
    const rows = readFileSync(pipeline, 'utf8').split('\n').filter((line) => line.startsWith('- [x]'));
    assert.equal(rows.length, 1);
    assert.ok(rows[0].includes(`(../reports/${report})`), rows[0]);
    assert.ok(rows[0].includes('| 4.2/5 |'), rows[0]);
  });
}

test('a number that only a scan digest starts with names no report', (t) => {
  const root = dataRoot(t, { '2026-11-01.md': DIGEST });
  assert.equal(findReportName(2026, ['2026-11-01.md']), null);
  assert.deepEqual(locateApplyReport(root, '2026', applyIo), { ok: false, reason: 'missing' });
});

// tracker-parse.mjs imports only Node built-ins, so it spells the rule out
// itself. This keeps its copy in step with findReportNames().
test('reportUrlForNumbers and findReportNames agree on what a report is', (t) => {
  const names = [
    '2026-acme-2026-11-20.md', '2026-acme.md', '2026-11-01-acme.md', '2026-11-acme-2026-11-20.md',
    '2026-11-01.md', '2026-RESERVED.md', '2026-reserved.md', '2026-reserved-inc-2026-11-20.md',
    '2026-acme-2026-11-20.md.bak', '20260-acme-2026-11-20.md', '02026-acme-2026-11-20.md',
    '02026-11-01.md', '2026-11-01.MD', '2026-acme-2026-11-20.MD', '2026.md', 'acme-2026.md',
  ];
  for (const name of names) {
    const root = dataRoot(t, { [name]: REPORT });
    const found = reportUrlForNumbers([2026], join(root, 'reports'), () => true) === POSTING;
    assert.equal(found, findReportNames(2026, [name]).length === 1, name);
  }
});
