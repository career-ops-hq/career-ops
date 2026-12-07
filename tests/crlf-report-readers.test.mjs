// tests/crlf-report-readers.test.mjs: reports and outcome journals saved with
// CRLF endings (a Windows editor, or git autocrlf) must read like the same
// file with LF endings.
//
// Three readers matched with `.` across a line end. `.` stops at a CR, so on a
// CRLF file the Gap table (upskill, analyze-patterns) and the Verbatim Feedback
// quote (calibrate) were silently not found: skill gaps and blocker counts came
// back empty and feedback disappeared from the calibration report, with no error.
//
// Run:  node --test tests/crlf-report-readers.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseOutcomeJournal } from '../calibrate.mjs';
import { parseReportGaps } from '../upskill.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const crlf = (text) => text.replace(/\n/g, '\r\n');

const JOURNAL = [
  '# Outcome journal', '',
  '## Entry: 2026-01-01',
  '- **Outcome Type**: interview_progress',
  '- **Verbatim Feedback**:',
  '> Strong screen.',
  '> Next round Friday.',
  '- **Notes**: n', '',
  '## Entry: 2026-01-09',
  '- **Outcome Type**: rejected',
  '- **Verbatim Feedback**:',
  '> Went with an internal candidate.',
  '',
  '> (blank line above ends the quote)',
  '- **Notes**: n', '',
].join('\n');

test('calibrate reads the same journal under LF and CRLF', () => {
  const lf = parseOutcomeJournal(JOURNAL);
  assert.equal(lf.latestType, 'rejected');
  assert.deepEqual(lf.feedback.slice(0, 2), ['Strong screen. Next round Friday.', 'Went with an internal candidate.']);
  assert.deepEqual(parseOutcomeJournal(crlf(JOURNAL)), lf);
});

test('calibrate: a CRLF journal with an LF entry appended after it reads both entries', () => {
  const mixed = crlf(JOURNAL.split('## Entry: 2026-01-09')[0]) + '## Entry: 2026-01-09' + JOURNAL.split('## Entry: 2026-01-09')[1];
  const got = parseOutcomeJournal(mixed);
  assert.equal(got.latestType, 'rejected');
  assert.equal(got.feedback[0], 'Strong screen. Next round Friday.');
  assert.equal(got.feedback[1], 'Went with an internal candidate.');
});

test('calibrate: the None recorded marker is still not feedback under CRLF', () => {
  const text = '## Entry: 2026-01-01\n- **Outcome Type**: no_response\n- **Verbatim Feedback**:\n> None recorded\n- **Notes**: n\n';
  assert.deepEqual(parseOutcomeJournal(crlf(text)).feedback, []);
});

const REPORT = [
  '# Evaluation: Acme', '',
  '**Score:** 4.0/5', '',
  '## Gaps', '',
  '| Gap | Severity | Mitigation |',
  '|-----|----------|------------|',
  '| Kubernetes operators | high | learn |',
  '| Terraform | medium | read |', '',
  '| Other | table |',
  '|-------|-------|',
  '| Not a gap | x |', '',
  '## Next', '', 'text', '',
].join('\n');

test('upskill reads the Gap table of a CRLF report, and stops at the blank line', () => {
  const lf = parseReportGaps(REPORT);
  assert.equal(lf.gapText, 'Kubernetes operators\nTerraform');
  assert.deepEqual(parseReportGaps(crlf(REPORT)), lf);
});

test('upskill: lone CR endings and non-string input do not throw', () => {
  assert.equal(parseReportGaps(REPORT.replace(/\n/g, '\r')).gapText, 'Kubernetes operators\nTerraform');
  assert.equal(parseReportGaps(undefined).gapText, '');
});

function analyze(eol) {
  const work = mkdtempSync(join(tmpdir(), 'co-crlf-'));
  try {
    mkdirSync(join(work, 'data'), { recursive: true });
    mkdirSync(join(work, 'reports'), { recursive: true });
    const rows = [];
    for (let n = 1; n <= 6; n++) {
      const file = `00${n}-co${n}-2026-01-01.md`;
      writeFileSync(join(work, 'reports', file), [
        `# Evaluation: Co${n}`, '', '**Score:** 3.6/5', '', '## Gaps', '',
        '| Gap | Severity | Mitigation |', '|-----|----------|------------|',
        '| Requires Kubernetes operators | high | learn |', '', '## Next', '', 'x', '',
      ].join(eol));
      rows.push(`| ${n} | 2026-01-01 | Co${n} | Engineer | 3.6/5 | Rejected | ❌ | [${n}](reports/${file}) | f |`);
    }
    writeFileSync(join(work, 'data', 'applications.md'), [
      '# Applications Tracker', '',
      '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
      '|---|------|---------|------|-------|--------|-----|--------|-------|',
      ...rows, '',
    ].join('\n'));
    return JSON.parse(execFileSync(process.execPath, [join(ROOT, 'analyze-patterns.mjs'), '--min-threshold', '1'], {
      encoding: 'utf-8',
      timeout: 60000,
      env: { ...process.env, CAREER_OPS_TRACKER: '', CAREER_OPS_ROOT: '', CAREER_OPS_DATA_DIR: work },
    }));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

test('analyze-patterns counts the gaps of CRLF reports like LF ones', () => {
  const lf = analyze('\n');
  assert.deepEqual(lf.blockerAnalysis, [{ blocker: 'stack-mismatch', frequency: 6, percentage: 100 }]);
  const crlfResult = analyze('\r\n');
  assert.deepEqual(crlfResult.blockerAnalysis, lf.blockerAnalysis);
  assert.deepEqual(crlfResult.techStackGaps, lf.techStackGaps);
  assert.equal(crlfResult.blockerBase, lf.blockerBase);
});

test('calibrate: trailing spaces or tabs after the feedback label still find the quote', () => {
  const journal = (pad) => `## Entry: 2026-01-09\n- **Outcome Type**: rejected${pad}\n- **Verbatim Feedback**:${pad}\n> too junior${pad}\n- **Notes**: n${pad}\n`;
  const want = parseOutcomeJournal(journal(''));
  assert.deepEqual(want.feedback, ['too junior']);
  assert.deepEqual(parseOutcomeJournal(journal('  ')), want);
  assert.deepEqual(parseOutcomeJournal(journal('\t')), want);
  assert.deepEqual(parseOutcomeJournal(crlf(journal('  '))), want);
});
