// tests/verify-pipeline-url-match.test.mjs: Check 19 (row URL matches its
// linked report, #6061) end to end, through the real verify-pipeline.mjs
// process.
//
// verify-tracker-url-match.mjs already caught a tracker row whose URL cell
// names a different posting than its linked report's `**URL:**` header, and
// exits 1 on its own. But nothing ran it: verify-pipeline.mjs reported the
// same tracker as clean. This asserts the finding now reaches the user's
// terminal from `node verify-pipeline.mjs`, as an error with exit 1 (the
// standalone script's own exit code), and that the cases the script skips
// (an aggregator URL, a row with no URL) stay silent.
//
// CAREER_OPS_REPORTS / CAREER_OPS_JDS mirror tests/verify-pipeline-jd-archive.test.mjs;
// CAREER_OPS_ROOT stays the checkout so STATES_FILE resolves. Report links
// resolve against the tracker's own directory, as in Check 3.
import { spawnSync } from 'child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pass, fail, ROOT, NODE, rmSync } from './helpers.mjs';

console.log('\nverify-pipeline: Check 19 surfaces verify-tracker-url-match.mjs mismatches');

const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |\n|---|------|---------|------|-------|--------|-----|--------|-------|-----|\n';
const ROW_URL = 'https://job-boards.greenhouse.io/acme/jobs/1111111';
const OTHER_URL = 'https://job-boards.greenhouse.io/acme/jobs/2222222';
const MISMATCH_TEXT = 'row URL names a different posting than its linked report';

function fixture(rowUrl, reportUrl) {
  const tmp = mkdtempSync(join(tmpdir(), 'co-vp-url-'));
  const reports = join(tmp, 'reports');
  const jds = join(tmp, 'jds');
  mkdirSync(reports, { recursive: true });
  mkdirSync(jds, { recursive: true });
  const tracker = join(tmp, 'applications.md');
  writeFileSync(tracker, `# Applications Tracker\n\n${HEADER}| 1 | 2026-12-01 | Acme | Backend Engineer | 4.2/5 | Evaluated | ❌ | [001](reports/001-acme-2026-12-01.md) | | ${rowUrl} |\n`, 'utf-8');
  writeFileSync(join(reports, '001-acme-2026-12-01.md'), `# Evaluation: Acme - Backend Engineer\n\n**Date:** 2026-12-01\n**URL:** ${reportUrl}\n**Score:** 4.2/5\n\n## A) Role Summary\nx\n`, 'utf-8');
  return { tmp, reports, jds, tracker };
}

function runVp({ tracker, reports, jds }) {
  const env = { ...process.env, CAREER_OPS_TRACKER: tracker, CAREER_OPS_REPORTS: reports, CAREER_OPS_JDS: jds };
  const r = spawnSync(NODE, [join(ROOT, 'verify-pipeline.mjs')], { cwd: ROOT, env, encoding: 'utf-8', timeout: 60_000 });
  return { out: r.stdout || '', status: r.status };
}

try {
  {
    const f = fixture(ROW_URL, OTHER_URL);
    const { out, status } = runVp(f);
    const line = out.split('\n').find(l => l.includes(MISMATCH_TEXT));
    if (line && line.startsWith('❌') && line.includes('#1') && line.includes(ROW_URL) && line.includes(OTHER_URL) && line.includes('001-acme-2026-12-01.md')) {
      pass('a row whose URL names a different employer posting than its report header is reported as an error, with both URLs and the report file');
    } else {
      fail(`expected a ❌ Check 19 line naming #1, both URLs and the report file, got:\n${out.split('\n').filter(l => /url|posting|#1/i.test(l)).join('\n')}`);
    }
    if (/open both and correct the row URL cell or the report header/.test(out)) {
      pass('the mismatch carries the fix hint verify-tracker-url-match.mjs already prints');
    } else {
      fail('expected the "open both and correct the row URL cell or the report header" fix hint');
    }
    if (status === 1) {
      pass('verify-pipeline exits 1 on a row/report URL mismatch, like verify-tracker-url-match.mjs on its own');
    } else {
      fail(`expected exit 1, got ${status}`);
    }
    rmSync(f.tmp, { recursive: true, force: true });
  }

  {
    const f = fixture(ROW_URL, `${ROW_URL}?utm_source=x`);
    const { out } = runVp(f);
    if (!out.includes(MISMATCH_TEXT) && /No row URL disagrees with its linked report \(1 row\(s\) checked\)/.test(out)) {
      pass('a row whose URL is the same posting as its report header passes Check 19');
    } else {
      fail(`expected a clean Check 19 pass, got:\n${out.split('\n').filter(l => /url|posting/i.test(l)).join('\n')}`);
    }
    rmSync(f.tmp, { recursive: true, force: true });
  }

  {
    const f = fixture('https://www.linkedin.com/jobs/view/12345', OTHER_URL);
    const { out } = runVp(f);
    if (!out.includes(MISMATCH_TEXT)) {
      pass('an aggregator row URL against an employer report URL is skipped, not flagged');
    } else {
      fail(`an aggregator URL must not be flagged, got:\n${out.split('\n').filter(l => l.includes(MISMATCH_TEXT)).join('\n')}`);
    }
    rmSync(f.tmp, { recursive: true, force: true });
  }

  {
    const f = fixture('', OTHER_URL);
    const { out } = runVp(f);
    if (!out.includes(MISMATCH_TEXT) && /No rows with both a URL and a report link, nothing to compare/.test(out)) {
      pass('a row with no URL is skipped, not flagged');
    } else {
      fail(`a row with no URL must not be flagged, got:\n${out.split('\n').filter(l => /url|posting|compare/i.test(l)).join('\n')}`);
    }
    rmSync(f.tmp, { recursive: true, force: true });
  }
} catch (err) {
  fail(`verify-pipeline Check 19 tests could not run: ${err.message}`);
}
