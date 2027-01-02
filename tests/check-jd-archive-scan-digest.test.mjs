// tests/check-jd-archive-scan-digest.test.mjs — `scan-ats-full.mjs --md-out
// reports` names its digest only by the date. It is not a report and has no
// posting to archive, so the check must not ask for one. Any other name,
// including one that only starts with a date or a year, is still checked.
import { strict as assert } from 'assert';
import { spawnSync } from 'child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { checkJdArchive } from '../check-jd-archive.mjs';
import { pass, fail, ROOT, NODE } from './helpers.mjs';

const root = mkdtempSync(join(tmpdir(), 'check-jd-archive-digest-'));
const reportsDir = join(root, 'reports');
const jdsDir = join(root, 'jds');
const trackerPath = join(root, 'applications.md');

const DIGEST = '# Scan digest 2026-11-01\n\n- Example Co: Analyst\n';
const REPORT = '# Evaluation: Example Co — Analyst\n\n**URL:** https://example.com\n';

const runCli = () => spawnSync(NODE, [
  join(ROOT, 'check-jd-archive.mjs'),
  '--reports-dir', reportsDir, '--jds-dir', jdsDir, '--no-tracker',
], { cwd: ROOT, encoding: 'utf-8', timeout: 60_000 });

try {
  mkdirSync(reportsDir, { recursive: true });
  mkdirSync(jdsDir, { recursive: true });
  writeFileSync(join(reportsDir, '2026-11-01.md'), DIGEST);
  writeFileSync(trackerPath, [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|------|---------|------|-------|--------|-----|--------|-------|',
  ].join('\n'));

  const digestOnly = checkJdArchive(reportsDir, jdsDir, { trackerPath });
  assert.deepEqual(digestOnly, { reportsScanned: 0, findings: [], warnings: [] });
  pass('a scan digest named only by its date is not counted or reported');

  const clean = runCli();
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  pass('the command exits 0 when reports/ holds only a scan digest');

  const checked = [
    '001-example-co-2026-11-01.md',
    '2026-11-01-example-co.md',
    '2026-example-co-2026-11-01.md',
    '2026-example-co.md',
    '2026.md',
  ];
  for (const name of checked) writeFileSync(join(reportsDir, name), REPORT);

  const mixed = checkJdArchive(reportsDir, jdsDir);
  assert.equal(mixed.reportsScanned, checked.length);
  assert.deepEqual(mixed.findings.map((finding) => finding.file).sort(), [...checked].sort());
  pass('every other file name beside the digest is still checked');

  const failing = runCli();
  assert.equal(failing.status, 1, failing.stdout + failing.stderr);
  pass('the command still exits 1 for a report without its job description');
} catch (error) {
  fail(error.stack || error.message);
} finally {
  rmSync(root, { recursive: true, force: true });
}
