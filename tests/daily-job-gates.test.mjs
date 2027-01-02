import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assessCandidateEligibility, buildCandidateEligibilityFilter, buildRollingPostingDateFilter } from '../lib/daily-job-gates.mjs';

const NOW = Date.parse('2027-01-02T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const dateFilter = buildRollingPostingDateFilter({ enabled: true, max_age_hours: 96 }, NOW);
const candidate = {
  enabled: true,
  degree: 'B.Tech Computer Science and Engineering',
  graduation_year: 2026,
  full_time_experience_years: 0,
};
const eligibilityFilter = buildCandidateEligibilityFilter(candidate);
const fullPass = 'B.Tech in Computer Science and Engineering graduates from the 2026 batch are eligible. Freshers with 0 years of full-time professional experience may apply.';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

test('rolling posting-date filter accepts the exact 96-hour boundary and newer timestamps', () => {
  assert.equal(dateFilter({ postedAt: NOW - 96 * 60 * 60 * 1000 }), true);
  assert.equal(dateFilter({ postedAt: NOW - 95 * 60 * 60 * 1000 }), true);
  assert.equal(dateFilter({ postedAt: NOW }), true);
});

test('rolling posting-date filter rejects timestamps older than 96 hours, future dates, and missing or unclear dates', () => {
  assert.equal(dateFilter({ postedAt: NOW - 96 * 60 * 60 * 1000 - 1 }), false);
  assert.equal(dateFilter({ postedAt: NOW + 1 }), false);
  assert.equal(dateFilter({}), false);
  assert.equal(dateFilter({ postedAt: '2027-01-01T12:00:00Z' }), false);
  assert.equal(dateFilter({ postedAt: '2027-01-01' }), false);
  assert.equal(dateFilter({ minAgeDays: 5 }), false);
});

test('posting-date filter validates its configured hour window', () => {
  assert.throws(() => buildRollingPostingDateFilter({ enabled: true, max_age_hours: 0 }, NOW), /positive integer/);
  assert.throws(() => buildRollingPostingDateFilter({ enabled: true, max_age_hours: 'four' }, NOW), /positive integer/);
});

test('candidate eligibility accepts only explicit B.Tech CSE, 2026 batch, and zero-experience language', () => {
  const result = assessCandidateEligibility({ description: fullPass }, candidate);
  assert.deepEqual(result.checks, { degree: true, graduation_year: true, zero_full_time_experience: true });
  assert.equal(result.eligible, true);
  assert.equal(eligibilityFilter({ description: 'B.Tech/B.E. CSE graduates (2026 batch); freshers welcome.' }), true);
});

test('candidate eligibility rejects a different or unclear degree', () => {
  for (const description of [
    'B.Tech in Electrical Engineering graduates from the 2026 batch; freshers welcome.',
    'Computer Science and Engineering graduates from the 2026 batch; freshers welcome.',
    'B.Tech CSE is not eligible. 2026 graduates with no experience may apply.',
    'B.Tech CSE candidates are not eligible for this opening. 2026 batch freshers may apply.',
    '',
  ]) assert.equal(eligibilityFilter({ description }), false, description || 'empty description');
});

test('candidate eligibility rejects a different or unstated graduating batch', () => {
  assert.equal(eligibilityFilter({ description: 'B.Tech CSE graduates from the 2025 batch; freshers welcome.' }), false);
  assert.equal(eligibilityFilter({ description: 'B.Tech CSE graduates; freshers welcome.' }), false);
  assert.equal(eligibilityFilter({ description: 'B.Tech CSE graduates from the 2026 batch are not considered; freshers welcome.' }), false);
});

test('candidate eligibility rejects unstated fresher status and mandatory paid experience', () => {
  assert.equal(eligibilityFilter({ description: 'B.Tech CSE graduates from the 2026 batch.' }), false);
  assert.equal(eligibilityFilter({ description: 'B.Tech CSE graduates from the 2026 batch. Minimum of 2 years of professional experience required.' }), false);
  assert.equal(eligibilityFilter({ description: 'B.Tech CSE graduates from the 2026 batch. 1+ years of experience required.' }), false);
  assert.equal(eligibilityFilter({ description: 'B.Tech CSE graduates from the 2026 batch. No freshers accepted.' }), false);
});

test('eligibility text can come from a provider eligibility field and is combined with the description', () => {
  assert.equal(eligibilityFilter({
    description: 'B.Tech in Computer Science and Engineering graduates are eligible.',
    eligibilityText: '2026 batch only. No full-time experience required.',
  }), true);
  assert.equal(eligibilityFilter({ description: 'B.Tech CSE graduates from the 2026 batch.' }), false);
});

test('eligibility configuration rejects invalid candidate facts', () => {
  assert.throws(() => buildCandidateEligibilityFilter({ enabled: true, degree: 'B.Tech CSE', graduation_year: 2026, full_time_experience_years: 1 }), /full_time_experience_years: 0/);
});

test('scan admits only a fresh listing with all three explicit eligibility statements', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-daily-gates-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'), { recursive: true });
  writeFileSync(join(root, 'data', 'applications.md'), '# Applications Tracker\n');
  const portals = join(root, 'portals.yml');
  writeFileSync(portals, `index: off\ntitle_filter:\n  positive: [QA]\nposting_date_filter:\n  enabled: true\n  max_age_hours: 96\ncandidate_eligibility_filter:\n  enabled: true\n  degree: "B.Tech Computer Science and Engineering"\n  graduation_year: 2026\n  full_time_experience_years: 0\ntracked_companies:\n  - name: Daily Gate Fixture\n    careers_url: https://boards.example.test/careers\n    parser:\n      command: node\n      script: ${join(ROOT, 'tests', 'fixtures', 'daily-job-board.mjs').replace(/\\/g, '/')}\n`);
  const env = { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_PORTALS: portals, CAREER_OPS_HOST_PACING: '0' };
  for (const key of ['CAREER_OPS_DATA_DIR', 'CAREER_OPS_PROFILE', 'CAREER_OPS_PIPELINE', 'CAREER_OPS_SCAN_HISTORY', 'CAREER_OPS_TRACKER']) delete env[key];
  const output = execFileSync(process.execPath, [join(ROOT, 'scan.mjs')], { cwd: root, env, encoding: 'utf8', timeout: 30_000 });
  const pipelinePath = join(root, 'data', 'pipeline.md');
  const pipeline = existsSync(pipelinePath) ? readFileSync(pipelinePath, 'utf8') : '';
  assert.match(output, /Filtered by strict posting date: 2 removed/);
  assert.match(output, /Filtered by candidate eligibility: 3 removed/);
  const scannerSource = readFileSync(join(ROOT, 'scan.mjs'), 'utf8');
  assert.match(scannerSource, /if \(movedPlace\) movedOffers\.push\(\['skipped_candidate_eligibility'/);
  const receiptOutput = execFileSync(process.execPath, [join(ROOT, 'scan.mjs'), '--json'], { cwd: root, env, encoding: 'utf8', timeout: 30_000 });
  const receipt = JSON.parse(receiptOutput);
  assert.equal(receipt.version, 'careerops.scan.receipt@1');
  assert.equal(receipt.scanned, 1);
  assert.equal(receipt.filtered, 5);
  assert.match(pipeline, /https:\/\/boards\.example\.test\/jobs\/eligible/);
  for (const rejected of ['old', 'undated', 'degree', 'batch', 'experience']) {
    assert.doesNotMatch(pipeline, new RegExp(`/jobs/${rejected}(?:\\s|\\)|$)`));
  }
});
