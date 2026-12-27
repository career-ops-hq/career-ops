// tests/macos-companion-files.test.mjs — `._<name>` files in the additions and
// reports folders.
//
// On a disk that cannot hold extended attributes, such as an exFAT stick,
// macOS keeps them in a `._<name>` file beside each file. merge-tracker took
// the companion of an addition for an addition, refused it and asked the user
// to fix it. verify-pipeline counted it as pending, and warned that the
// companion of a report has no archived job description.
import { pass, fail, rmSync, isolatedBatchStatePath, NODE, ROOT } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';
import assert from 'node:assert';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { checkJdArchive } from '../check-jd-archive.mjs';

const JD = 'We are looking for a Data Analyst to join our platform team and own the reporting service end to end.';
const REPORT = '002-beta-2026-12-02.md';
const ADDITION = 'num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\n'
  + `2\t2026-12-02\tBeta\tData Analyst\tEvaluated\t4.1/5\t❌\t[2](reports/${REPORT})\tok\n`;

const TRACKER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n'
  + '|---|------|---------|------|-------|--------|-----|--------|-------|\n'
  + `| 2 | 2026-12-02 | Beta | Data Analyst | 4.1/5 | Evaluated | ❌ | [2](../reports/${REPORT}) | ok |\n`;

/** The first bytes of every AppleDouble file. */
function companionOf(file) {
  const companion = join(dirname(file), `._${basename(file)}`);
  writeFileSync(companion, Buffer.from([0x00, 0x05, 0x16, 0x07]));
  return companion;
}

function ok(name, fn) {
  const root = mkdtempSync(join(tmpdir(), 'macos-companion-'));
  const at = {
    root,
    tracker: join(root, 'data', 'applications.md'),
    additions: join(root, 'batch', 'tracker-additions'),
    reports: join(root, 'reports'),
    jds: join(root, 'jds'),
  };
  try {
    for (const dir of [dirname(at.tracker), at.additions, at.reports, at.jds]) mkdirSync(dir, { recursive: true });
    fn(at);
    pass(name);
  } catch (e) {
    fail(`${name} — ${e.message}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function run(script, { root, additions }) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CAREER_OPS_')));
  const r = spawnSync(NODE, [join(ROOT, script)], {
    encoding: 'utf-8',
    timeout: 60_000,
    env: { ...env, CAREER_OPS_ROOT: root, CAREER_OPS_BATCH_STATE: isolatedBatchStatePath(additions) },
  });
  assert.strictEqual(r.status, 0, describeSpawn(r));
  return `${r.stdout}${r.stderr}`;
}

const writeReport = (at, name, body = `\n## Job Description (archived verbatim)\n\n${JD}\n`) => {
  const file = join(at.reports, name);
  writeFileSync(file, `# Evaluation: Beta — Data Analyst\n\n**Score:** 4.1/5\n**URL:** https://example.com/2\n**Legitimacy:** High\n${body}`);
  return file;
};

console.log('\nmacOS ._ companion files are neither additions nor reports');

ok('merge-tracker merges the addition and says nothing about its companion', (at) => {
  writeReport(at, REPORT);
  const addition = join(at.additions, '2-beta.tsv');
  writeFileSync(addition, ADDITION);
  const companion = companionOf(addition);

  const out = run('merge-tracker.mjs', at);
  assert.match(out, /Found 1 pending additions/);
  assert.match(out, /\+1 added, .*0 skipped/);
  assert.doesNotMatch(out, /\._/);
  assert.match(readFileSync(at.tracker, 'utf-8'), /^\| 2 \| 2026-12-02 \| Beta \|/m);
  const merged = join(at.additions, 'merged');
  assert.ok(existsSync(join(merged, '2-beta.tsv')));
  // On exFAT, macOS itself moves the companion along with the addition.
  assert.ok(existsSync(companion) || existsSync(join(merged, basename(companion))), 'the companion is not deleted');

  assert.match(run('merge-tracker.mjs', at), /No pending additions to merge/);
});

ok('merge-tracker creates no tracker and no merged/ folder for a companion alone', (at) => {
  companionOf(join(at.additions, '2-beta.tsv'));
  assert.match(run('merge-tracker.mjs', at), /No applications\.md found and no pending additions/);
  assert.ok(!existsSync(at.tracker));

  writeFileSync(at.tracker, TRACKER);
  assert.match(run('merge-tracker.mjs', at), /No pending additions to merge/);
  assert.strictEqual(readFileSync(at.tracker, 'utf-8'), TRACKER);
  assert.ok(!existsSync(join(at.additions, 'merged')));
});

ok('verify-pipeline counts the pending addition once and does not warn about companions', (at) => {
  writeFileSync(at.tracker, TRACKER);
  companionOf(writeReport(at, REPORT));
  const addition = join(at.additions, '3-gamma.tsv');
  writeFileSync(addition, ADDITION);
  companionOf(addition);

  const out = run('verify-pipeline.mjs', at);
  assert.match(out, /1 pending TSVs in tracker-additions/);
  assert.doesNotMatch(out, /\._/);
});

ok('checkJdArchive skips companions and still checks a hand-named report', (at) => {
  companionOf(writeReport(at, REPORT));
  companionOf(join(at.reports, '003-RESERVED.md'));
  companionOf(writeReport(at, 'hand-named-report.md', ''));

  const result = checkJdArchive(at.reports, at.jds);
  assert.strictEqual(result.reportsScanned, 2);
  assert.deepStrictEqual(result.findings.map((f) => f.file), ['hand-named-report.md']);
  assert.deepStrictEqual(result.warnings, []);
});
