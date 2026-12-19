// tests/verify-pipeline-url-match.test.mjs — Check 19 (a tracker row's URL
// cell names the same posting as the report it links, #6061), end to end
// through the real verify-pipeline.mjs process.
//
// verify-tracker-url-match.mjs shipped with #6061, but nothing called it:
// verify-pipeline's Check 3 only proves the report FILE exists, and Check 9
// compares URLs between reports. A row whose URL cell names posting A while
// its report documents posting B passed the health check, "0 errors". Check 19
// runs verify-tracker-url-match's own runCheck() with the same severity as the
// script (a mismatch is an error — the script exits 1 on any).
import { execFileSync } from 'child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pass, fail, ROOT, NODE, rmSync } from './helpers.mjs';

console.log('\nverify-pipeline — Check 19 runs verify-tracker-url-match.mjs');

const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |\n|---|------|---------|------|-------|--------|-----|--------|-------|-----|\n';

function fixture(rowUrl, reportUrl) {
  const tmp = mkdtempSync(join(tmpdir(), 'co-vp-url-'));
  const reports = join(tmp, 'reports');
  mkdirSync(join(tmp, 'data'), { recursive: true });
  mkdirSync(reports, { recursive: true });
  mkdirSync(join(tmp, 'jds'), { recursive: true });
  const tracker = join(tmp, 'data', 'applications.md');
  writeFileSync(tracker, '# Applications Tracker\n\n' + HEADER
    + `| 1 | 2026-12-01 | Acme | Backend Engineer | 4.2/5 | Evaluated | ❌ | [001](reports/001-acme-2026-12-01.md) | | ${rowUrl} |\n`, 'utf-8');
  writeFileSync(join(reports, '001-acme-2026-12-01.md'),
    `# Evaluation: Acme — Backend Engineer\n\n**Date:** 2026-12-01\n**URL:** ${reportUrl}\n**Archetype:** Backend\n**Score:** 4.2/5\n**Legitimacy:** High Confidence\n**PDF:** pending\n\n## A) Role Summary\nx\n`, 'utf-8');
  return { tmp, reports, tracker, jds: join(tmp, 'jds') };
}

function runVp({ tmp, tracker, reports, jds }) {
  const env = {
    ...process.env,
    CAREER_OPS_ROOT: tmp,
    CAREER_OPS_TRACKER: tracker,
    CAREER_OPS_REPORTS: reports,
    CAREER_OPS_JDS: jds,
  };
  try {
    const out = execFileSync(NODE, [join(ROOT, 'verify-pipeline.mjs')], { cwd: ROOT, env, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 60_000 });
    return { out, status: 0 };
  } catch (err) {
    return { out: typeof err.stdout === 'string' ? err.stdout : '', status: err.status };
  }
}

try {
  {
    const f = fixture('https://job-boards.greenhouse.io/acme/jobs/1111111', 'https://job-boards.greenhouse.io/acme/jobs/2222222');
    const { out, status } = runVp(f);
    if (/#1 Acme — Backend Engineer: tracker URL and report 001-acme-2026-12-01\.md name different postings/.test(out)
      && /jobs\/1111111/.test(out) && /jobs\/2222222/.test(out)) {
      pass('a row URL naming another posting than its report is reported by Check 19');
    } else {
      fail(`expected the Check 19 finding, got:\n${out.split('\n').filter(l => /url|posting|#1/i.test(l)).join('\n')}`);
    }
    if (status === 1) pass('the mismatch fails verify-pipeline (exit 1)');
    else fail(`expected exit 1, got ${status}`);
    rmSync(f.tmp, { recursive: true, force: true });
  }

  {
    const url = 'https://job-boards.greenhouse.io/acme/jobs/1111111';
    const f = fixture(url, url);
    const { out, status } = runVp(f);
    if (/All 1 tracker row\(s\) with a report URL agree with their report/.test(out) && !/different postings/.test(out) && status === 0) {
      pass('a row URL that matches its report passes Check 19 silently');
    } else {
      fail(`expected a clean pass, got status ${status}:\n${out.split('\n').filter(l => /url|agree|posting/i.test(l)).join('\n')}`);
    }
    rmSync(f.tmp, { recursive: true, force: true });
  }

  {
    const tmp = mkdtempSync(join(tmpdir(), 'co-vp-url-'));
    mkdirSync(join(tmp, 'data'), { recursive: true });
    mkdirSync(join(tmp, 'reports'), { recursive: true });
    mkdirSync(join(tmp, 'jds'), { recursive: true });
    const tracker = join(tmp, 'data', 'applications.md');
    writeFileSync(tracker, '# Applications Tracker\n\n' + HEADER, 'utf-8');
    const { out } = runVp({ tmp, tracker, reports: join(tmp, 'reports'), jds: join(tmp, 'jds') });
    if (/No tracker row with a report URL to compare against its report URL/.test(out)) {
      pass('a tracker with no rows says there is nothing to compare');
    } else {
      fail(`expected the empty-tracker message, got:\n${out.split('\n').filter(l => /URL/i.test(l)).join('\n')}`);
    }
    rmSync(tmp, { recursive: true, force: true });
  }
} catch (err) {
  fail(`test threw: ${err.stack || err}`);
}
