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
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pass, fail, ROOT, NODE, rmSync } from './helpers.mjs';

console.log('\nverify-pipeline — Check 19 runs verify-tracker-url-match.mjs');

const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |\n|---|------|---------|------|-------|--------|-----|--------|-------|-----|\n';

/** A row in one of the layouts the pipeline's own tracker read accepts (#9269). */
function row(layout, reportCell, url) {
  const cells = ['1', '2026-12-01', 'Acme', 'Backend Engineer', '4.2/5', 'Evaluated', '❌', reportCell, '', url];
  if (layout === 'tab') return `| ${cells.join('\t')} |` + '\n';
  const line = `| ${cells.join(' | ')} |\n`;
  return layout === 'indented' ? '  ' + line : line;
}

const reportBody = (url) => `# Evaluation: Acme — Backend Engineer\n\n**Date:** 2026-12-01\n**URL:** ${url}\n**Archetype:** Backend\n**Score:** 4.2/5\n**Legitimacy:** High Confidence\n**PDF:** pending\n\n## A) Role Summary\nx\n`;

function fixture(rowUrl, reportUrl, { layout = 'plain', link, outsideFile, reportMode } = {}) {
  const tmp = mkdtempSync(join(tmpdir(), 'co-vp-url-'));
  const reports = join(tmp, 'reports');
  mkdirSync(join(tmp, 'data'), { recursive: true });
  mkdirSync(reports, { recursive: true });
  mkdirSync(join(tmp, 'jds'), { recursive: true });
  const tracker = join(tmp, 'data', 'applications.md');
  const outside = outsideFile ? join(tmp, '..', outsideFile) : null;
  if (outside) writeFileSync(outside, reportBody(reportUrl), 'utf-8');
  const reportCell = link ?? '[001](reports/001-acme-2026-12-01.md)';
  writeFileSync(tracker, '# Applications Tracker\n\n' + HEADER + row(layout, reportCell, rowUrl), 'utf-8');
  const report = join(reports, '001-acme-2026-12-01.md');
  writeFileSync(report, reportBody(reportUrl), 'utf-8');
  if (reportMode !== undefined) chmodSync(report, reportMode);
  return { tmp, reports, tracker, jds: join(tmp, 'jds'), report, outside };
}

function runVp({ tmp, tracker, reports, jds }) {
  const env = {
    ...process.env,
    CAREER_OPS_ROOT: tmp,
    CAREER_OPS_TRACKER: tracker,
    CAREER_OPS_REPORTS: reports,
    CAREER_OPS_JDS: jds,
    // The developer's own portals file must not decide whether the fixture passes.
    CAREER_OPS_PORTALS: join(tmp, 'portals.yml'),
  };
  try {
    const out = execFileSync(NODE, [join(ROOT, 'verify-pipeline.mjs')], { cwd: ROOT, env, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 60_000 });
    return { out, status: 0 };
  } catch (err) {
    return { out: typeof err.stdout === 'string' ? err.stdout : '', status: err.status };
  }
}

const ROW_URL = 'https://job-boards.greenhouse.io/acme/jobs/1111111';
const OTHER_URL = 'https://job-boards.greenhouse.io/acme/jobs/2222222';
const FINDING = /#1 Acme — Backend Engineer: tracker URL and report 001-acme-2026-12-01\.md name different postings/;

try {
  {
    const f = fixture(ROW_URL, OTHER_URL);
    const { out, status } = runVp(f);
    if (FINDING.test(out) && /jobs\/1111111/.test(out) && /jobs\/2222222/.test(out)) {
      pass('a row URL naming another posting than its report is reported by Check 19');
    } else {
      fail(`expected the Check 19 finding, got:\n${out.split('\n').filter(l => /url|posting|#1/i.test(l)).join('\n')}`);
    }
    if (status === 1) pass('the mismatch fails verify-pipeline (exit 1)');
    else fail(`expected exit 1, got ${status}`);
    rmSync(f.tmp, { recursive: true, force: true });
  }

  for (const layout of ['indented', 'tab']) {
    const f = fixture(ROW_URL, OTHER_URL, { layout });
    const { out, status } = runVp(f);
    if (FINDING.test(out) && status === 1) {
      pass(`a row in the ${layout} layout is compared like a plain-pipe row (mismatch reported, exit 1)`);
    } else {
      fail(`the ${layout} row's mismatch was missed (status ${status}):\n${out.split('\n').filter(l => /url|posting|#1/i.test(l)).join('\n')}`);
    }
    rmSync(f.tmp, { recursive: true, force: true });
  }

  {
    const f = fixture(ROW_URL, ROW_URL);
    const { out, status } = runVp(f);
    if (/All 1 tracker row URL\(s\) agree with their report/.test(out) && !/different postings/.test(out) && status === 0) {
      pass('a row URL that matches its report passes Check 19 silently');
    } else {
      fail(`expected a clean pass, got status ${status}:\n${out.split('\n').filter(l => /url|agree|posting/i.test(l)).join('\n')}`);
    }
    rmSync(f.tmp, { recursive: true, force: true });
  }

  {
    // A Report cell link that resolves outside the workspace is never read, so
    // its header cannot surface and the row is a skipped comparison, not a match.
    const outsideFile = `co-vp-url-outside-${process.pid}-${Date.now()}.md`;
    const f = fixture(ROW_URL, OTHER_URL, { link: `[001](../../${outsideFile})`, outsideFile });
    const { out, status } = runVp(f);
    if (!/different postings/.test(out) && /1 comparison\(s\) skipped/.test(out) && status === 0) {
      pass('a report link outside the workspace is not read and counts as a skipped comparison');
    } else {
      fail(`expected a skipped comparison, got status ${status}:\n${out.split('\n').filter(l => /url|skipped|posting/i.test(l)).join('\n')}`);
    }
    rmSync(f.outside, { force: true });
    rmSync(f.tmp, { recursive: true, force: true });
  }

  if (process.platform !== 'win32') {
    // POSIX only: an unreadable report is a warning and a skipped row, and the
    // run still reaches its health summary.
    const f = fixture(ROW_URL, OTHER_URL, { reportMode: 0o000 });
    const { out, status } = runVp(f);
    const expected = /could not be read/.test(out) && /report-unreadable/.test(out) === false
      && /Pipeline Health:/.test(out) && /1 comparison\(s\) skipped/.test(out) && status === 0;
    if (expected) {
      pass('an unreadable report warns and is skipped — the summary is still printed');
    } else {
      fail(`expected a warning and a skipped row, got status ${status}:\n${out.split('\n').filter(l => /read|skipped|Health/i.test(l)).join('\n')}`);
    }
    chmodSync(f.report, 0o644);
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
