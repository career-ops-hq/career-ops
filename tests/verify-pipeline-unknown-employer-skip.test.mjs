// tests/verify-pipeline-unknown-employer-skip.test.mjs — Check 11 must accept
// the SKIP row an explicit unconfirmed-agency skip writes (#4359, #10741).
//
// The rule writes status SKIP, note `agency was not confirmed` and no Via value
// (no agency name is written). Agency postings often don't name the end
// employer, so Company is `?` — which Check 11 otherwise rejects as an unknown
// employer with no Via channel. The row is merged through the real
// merge-tracker.mjs (which fills an empty Via cell with `—`), then
// verify-pipeline.mjs runs on the result:
//   1. merged SKIP row (`?`, no agency name written, note `agency was not confirmed`) → passes
//   2. control — the same row as Applied → still an error
//   3. control — a SKIP `?` row with no Via but another note → still an error
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NODE, ROOT, rmSync } from './helpers.mjs';

const HEADER =
  '# Applications Tracker\n\n' +
  '| # | Date | Company | Via | Role | Score | Status | PDF | Report | Notes |\n' +
  '|---|------|---------|-----|------|-------|--------|-----|--------|-------|\n';

// One ordinary row, so the skip row is merged into a populated tracker.
const BASE = HEADER + '| 1 | 2026-09-02 | ExampleCorp | — | Engineer | 3.8/5 | Applied | ❌ | — | — |\n';

const TSV_HEADER = 'num\tdate\tcompany\tvia\trole\tstatus\tscore\tpdf\treport\tnotes\turl';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'co-vp-unknown-employer-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const additions = join(root, 'batch', 'tracker-additions');
  const reports = join(root, 'reports');
  mkdirSync(additions, { recursive: true });
  mkdirSync(reports, { recursive: true });
  const tracker = join(root, 'applications.md');
  writeFileSync(tracker, BASE, 'utf8');
  const env = {
    ...process.env,
    CAREER_OPS_ROOT: root,
    CAREER_OPS_DATA_DIR: root,
    CAREER_OPS_TRACKER: tracker,
    CAREER_OPS_ADDITIONS: additions,
    CAREER_OPS_REPORTS: reports,
  };
  const merge = () => {
    const r = spawnSync(NODE, [join(ROOT, 'merge-tracker.mjs')], { cwd: root, env, encoding: 'utf8', timeout: 60_000 });
    assert.ifError(r.error);
    assert.equal(r.status, 0, `merge-tracker failed:\n${r.stdout}\n${r.stderr}`);
  };
  const verify = () => spawnSync(NODE, [join(ROOT, 'verify-pipeline.mjs'), '--no-hints'], { cwd: root, env, encoding: 'utf8', timeout: 60_000 });
  const addTsv = (row, { location = false } = {}) =>
    writeFileSync(join(additions, '1.tsv'), `${TSV_HEADER}${location ? '\tlocation' : ''}\n${row}\n`, 'utf8');
  return { tracker, merge, verify, addTsv };
}

const row = (over = {}) => {
  const { location, ...rest } = over;
  const f = {
    num: '2',
    date: '2026-01-01',
    company: '?',
    via: '', // no Via value in the TSV; merge-tracker writes `—` into the tracker
    role: 'Staff Engineer',
    status: 'SKIP',
    score: 'N/A',
    pdf: '❌',
    report: '-',
    notes: 'agency was not confirmed',
    url: 'https://jobs.example.test/agency-skip',
    ...rest,
  };
  const cells = [f.num, f.date, f.company, f.via, f.role, f.status, f.score, f.pdf, f.report, f.notes, f.url];
  if (location !== undefined) cells.push(location);
  return cells.join('\t');
};

test('a merged unconfirmed-agency SKIP row with Company ? and no Via passes verification', (t) => {
  const fx = fixture(t);
  fx.addTsv(row());
  fx.merge();
  const merged = readFileSync(fx.tracker, 'utf8');
  assert.ok(
    merged.includes('| 2 | 2026-01-01 | ? | — | Staff Engineer | N/A | SKIP | ❌ | - | agency was not confirmed |'),
    `the merged SKIP row was not written as expected:\n${merged}`,
  );
  const r = fx.verify();
  const out = `${r.stdout}\n${r.stderr}`;
  assert.equal(r.status, 0, `verify-pipeline failed on the accepted skip row:\n${out}`);
  assert.match(out, /Via channels consistent/);
  assert.doesNotMatch(out, /unknown employer/);
});

test('control: a non-SKIP ? row with no Via still fails, even with the skip note', (t) => {
  const fx = fixture(t);
  fx.addTsv(row({ status: 'Applied' }));
  fx.merge();
  const r = fx.verify();
  const out = `${r.stdout}\n${r.stderr}`;
  assert.equal(r.status, 1, `verify-pipeline should have failed the non-SKIP ? row:\n${out}`);
  assert.match(out, /#2: unknown employer \(\?\) with no Via channel/);
});

test('control: a SKIP ? row with no Via but a different note still fails', (t) => {
  const fx = fixture(t);
  fx.addTsv(row({ notes: 'no longer open' }));
  fx.merge();
  const r = fx.verify();
  const out = `${r.stdout}\n${r.stderr}`;
  assert.equal(r.status, 1, `verify-pipeline should have failed the SKIP row with another note:\n${out}`);
  assert.match(out, /#2: unknown employer \(\?\) with no Via channel/);
});

test('a SKIP row with a TSV location and no tracker Location column passes verification', (t) => {
  const fx = fixture(t);
  fx.addTsv(row({ location: 'Remote' }), { location: true });
  fx.merge();
  const merged = readFileSync(fx.tracker, 'utf8');
  assert.ok(
    merged.includes('| 2 | 2026-01-01 | ? | — | Staff Engineer | N/A | SKIP | ❌ | - | agency was not confirmed; Location: Remote |'),
    `the merged SKIP row was not written as expected:\n${merged}`,
  );
  const r = fx.verify();
  const out = `${r.stdout}\n${r.stderr}`;
  assert.equal(r.status, 0, `verify-pipeline failed on the location-carrying skip row:\n${out}`);
  assert.doesNotMatch(out, /unknown employer/);
});
