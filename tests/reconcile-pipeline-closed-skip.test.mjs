// The batch runner records a posting it finds closed as `skipped` with no report.
// reconcile-pipeline waited for a report, so the row stayed in Pending and every
// later scan and pipeline run listed a dead posting again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NODE, ROOT, rmSync } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const url = (slug) => `https://jobs.example.test/${slug}`;

function reconcile(t, rows) {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-reconcile-closed-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['data', 'batch', 'reports']) mkdirSync(join(root, dir));
  const pipeline = join(root, 'data', 'pipeline.md');
  const state = join(root, 'batch', 'batch-state.tsv');
  writeFileSync(pipeline, `# Pipeline\n\n## Pending\n\n${rows.map(([slug]) => `- [ ] ${url(slug)} | Acme | Engineer\n`).join('')}\n## Processed\n\n`);
  writeFileSync(state, 'id\turl\tstatus\tstarted_at\tcompleted_at\treport_num\tscore\terror\tretries\n'
    + rows.map(([slug, status, num, error], i) => `${i + 1}\t${url(slug)}\t${status}\t2026-09-01\t2026-09-01\t${num}\t-\t${error}\t0\n`).join(''));
  const run = () => {
    const r = spawnSync(NODE, [join(ROOT, 'reconcile-pipeline.mjs'), '--pipeline', pipeline, '--state', state], {
      cwd: root, encoding: 'utf8', timeout: 15_000,
      env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: root, CAREER_OPS_TRACKER: '' },
    });
    assert.ifError(r.error);
    assert.equal(r.status, 0, describeSpawn(r, '\n'));
    return readFileSync(pipeline, 'utf8');
  };
  return { first: run(), second: run() };
}

test('a posting the batch found closed leaves Pending without a report', (t) => {
  const rows = ['liveness', 'fetch-jd', 'jd-rescue'].map((by) => [by, 'skipped', '-', `posting closed (${by}): expired`]);
  const { first, second } = reconcile(t, rows);
  for (const [slug] of rows) {
    assert.ok(first.includes(`- [x] SKIP | ${url(slug)} | Acme | Engineer | N/A | PDF ❌`), first);
  }
  assert.doesNotMatch(first, /- \[ \]/);
  assert.equal(second, first);
});

test('an offer nobody could read or whose report is missing stays Pending', (t) => {
  const { first } = reconcile(t, [
    ['unread', 'skipped', '-', 'no usable JD text (--thin-action skip) — needs-playwright'],
    ['no-report', 'skipped', '042', 'below-min-score'],
    ['completed', 'completed', '-', 'posting closed (liveness): expired'],
  ]);
  for (const slug of ['unread', 'no-report', 'completed']) assert.ok(first.includes(`- [ ] ${url(slug)} | Acme | Engineer`), first);
  assert.doesNotMatch(first, /- \[x\]/);
});

test('an explicit unconfirmed-agency skip leaves Pending without a report', (t) => {
  const { first, second } = reconcile(t, [['agency', 'skipped', '-', 'agency unconfirmed: user skipped']]);
  assert.ok(first.includes(`- [x] SKIP | ${url('agency')} | Acme | Engineer | N/A | PDF ❌`), first);
  assert.doesNotMatch(first, /- \[ \]/);
  assert.equal(second, first);
});

test('a skipped row without a recognized finished reason stays Pending', (t) => {
  const { first } = reconcile(t, [
    ['vague', 'skipped', '-', 'agency not confirmed'],
    ['dash', 'skipped', '-', '-'],
  ]);
  for (const slug of ['vague', 'dash']) assert.ok(first.includes(`- [ ] ${url(slug)} | Acme | Engineer`), first);
  assert.doesNotMatch(first, /- \[x\]/);
});
