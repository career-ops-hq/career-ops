// tests/career-ops-root-overrides.test.mjs: where career-ops looks for the
// user's files. CAREER_OPS_ROOT, then CAREER_OPS_DATA_DIR, then the
// .career-ops-data marker, then the checkout itself.
//
// The marker and default cases ask a copy of path-resolver.mjs. The resolver
// reads the marker beside itself, so asking this checkout would read (or, as an
// earlier test did, overwrite) the developer's own marker (#5113).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
// The child runs below start from the same clean environment.
for (const key of Object.keys(process.env)) if (key.toUpperCase().startsWith('CAREER_OPS_')) delete process.env[key];

function sandbox(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-root-')));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10 }));
  return dir;
}

test('the data root follows the variables, then the marker, then the code', async (t) => {
  const code = sandbox(t);
  copyFileSync(join(ROOT, 'path-resolver.mjs'), join(code, 'path-resolver.mjs'));
  const { getCareerOpsRoot } = await import(pathToFileURL(join(code, 'path-resolver.mjs')).href);
  const [root, dataDir, marker] = ['root', 'data-dir', 'marker'].map((name) => resolve(code, '..', `career-ops-${name}`));
  t.after(() => { delete process.env.CAREER_OPS_ROOT; delete process.env.CAREER_OPS_DATA_DIR; });

  for (const [name, env, markerText, expected] of [
    ['nothing set', {}, null, code],
    ['blank variables', { CAREER_OPS_ROOT: '', CAREER_OPS_DATA_DIR: ' ' }, null, code],
    ['CAREER_OPS_ROOT', { CAREER_OPS_ROOT: root }, null, root],
    ['CAREER_OPS_DATA_DIR', { CAREER_OPS_DATA_DIR: dataDir }, null, dataDir],
    ['both variables', { CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: dataDir }, null, root],
    ['the marker', {}, `${marker}\n`, marker],
    ['an empty marker', {}, '\n', code],
    ['a variable over the marker', { CAREER_OPS_DATA_DIR: dataDir }, marker, dataDir],
  ]) {
    delete process.env.CAREER_OPS_ROOT;
    delete process.env.CAREER_OPS_DATA_DIR;
    Object.assign(process.env, env);
    rmSync(join(code, '.career-ops-data'), { force: true });
    if (markerText !== null) writeFileSync(join(code, '.career-ops-data'), markerText);
    assert.equal(getCareerOpsRoot(), expected, name);
  }
});

test('a tracker is created at data/applications.md, even beside a flat one', async (t) => {
  const { resolveTrackerPathForWrite } = await import('../path-resolver.mjs');
  const dir = sandbox(t);
  writeFileSync(join(dir, 'applications.md'), '# Applications\n');
  assert.equal(resolveTrackerPathForWrite(dir), join(dir, 'data', 'applications.md'));
});

for (const variable of ['CAREER_OPS_ROOT', 'CAREER_OPS_DATA_DIR']) {
  test(`${variable} moves what doctor checks and what normalize-statuses rewrites`, (t) => {
    const dir = sandbox(t);
    const run = (script, ...args) => spawnSync(process.execPath, [join(ROOT, script), ...args], {
      cwd: ROOT, env: { ...process.env, [variable]: dir }, encoding: 'utf-8', timeout: 60_000,
    });

    // doctor exits non-zero when setup is incomplete; its JSON is the answer.
    const doctor = run('doctor.mjs', '--json');
    assert.match(doctor.stdout, /^\{/, describeSpawn(doctor));
    const state = JSON.parse(doctor.stdout);
    assert.equal(state.onboardingNeeded, true);
    assert.equal(state.data_root, dir);
    assert.ok(state.missing.includes('cv.md'), JSON.stringify(state.missing));

    const tracker = join(dir, 'data', 'applications.md');
    const row = (status) => `# Applications

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|---|---|---|---|---|---|---|---|
| 1 | 2026-07-01 | TestCo | Engineer | 4.0 | ${status} | ❌ | - | - |
`;
    mkdirSync(dirname(tracker));
    writeFileSync(tracker, row('**Applied**'));
    const normalized = run('normalize-statuses.mjs');
    assert.equal(normalized.status, 0, describeSpawn(normalized));
    assert.equal(readFileSync(tracker, 'utf-8'), row('Applied'));
  });
}
