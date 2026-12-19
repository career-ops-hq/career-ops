// tests/salary-gap-location-file.test.mjs — --posting-location-file must not
// become an arbitrary local-file read.
//
// The flag exists so a JD-controlled location never enters shell syntax
// (#4696, CWE-78): the agent decodes the posting location into a temp file
// under the data root and hands this script the path. The reader itself
// accepted ANY path though — a directory (raw EISDIR crash), a symlink, or a
// file outside the data root. This pins the containment: regular files only,
// resolved inside the data root, non-empty content required.
//
// Run: node --test tests/salary-gap-location-file.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const SCRIPT = join(ROOT, 'salary-gap.mjs');

function relocationArgs(locationFile) {
  return [
    '--relocation', '--gross', '60000',
    '--posting-location-file', locationFile,
    '--home-location', 'Midland, ON',
    '--currency', 'CAD',
  ];
}

function runSalaryGap(root, args) {
  mkdirSync(join(root, 'tmp'), { recursive: true });
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      ...process.env,
      CAREER_OPS_ROOT: root,
      CAREER_OPS_TRACKER: '',
      TMP: join(root, 'tmp'),
      TEMP: join(root, 'tmp'),
      TMPDIR: join(root, 'tmp'),
    },
  });
}

function setupRoot() {
  const root = mkdtempSync(join(tmpdir(), 'co-salary-gap-locfile-'));
  mkdirSync(join(root, 'data'), { recursive: true });
  mkdirSync(join(root, 'config'), { recursive: true });
  writeFileSync(join(root, 'config', 'profile.yml'), 'name: Jane Doe\n');
  return root;
}

test('--posting-location-file reads a regular file inside the data root', () => {
  const root = setupRoot();
  try {
    const locFile = join(root, 'data', 'posting-location.txt');
    writeFileSync(locFile, 'Halifax, NS\n');
    const res = runSalaryGap(root, relocationArgs(locFile));
    assert.equal(res.status, 0, describeSpawn(res));
    const out = JSON.parse(res.stdout);
    assert.equal(out.inputs.postingLocation, 'Halifax, NS');
    assert.equal(out.inputs.destCode, 'CA-NS');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('--posting-location-file refuses a directory instead of crashing on EISDIR', () => {
  const root = setupRoot();
  try {
    const dirPath = join(root, 'data', 'locdir');
    mkdirSync(dirPath, { recursive: true });
    const res = runSalaryGap(root, relocationArgs(dirPath));
    assert.equal(res.status, 1, describeSpawn(res));
    assert.match(res.stderr, /not a regular file|inside the data root/i);
    assert.doesNotMatch(res.stderr, /EISDIR/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('--posting-location-file accepts a system temp file (the documented agent flow)', () => {
  const root = setupRoot();
  // The agent decodes the JD location into a temp file the OS handed it; that
  // is the path the modes document, so it must keep working. runSalaryGap pins
  // the child's TMP/TEMP/TMPDIR to <root>/tmp, so the file has to live there
  // for os.tmpdir() to see it — which is exactly the root the check allows.
  mkdirSync(join(root, 'tmp'), { recursive: true });
  const dir = mkdtempSync(join(root, 'tmp', 'co-salary-gap-temp-'));
  try {
    const locFile = join(dir, 'location.txt');
    writeFileSync(locFile, 'Halifax, NS\n');
    const res = runSalaryGap(root, relocationArgs(locFile));
    assert.equal(res.status, 0, describeSpawn(res));
    assert.equal(JSON.parse(res.stdout).inputs.destCode, 'CA-NS');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('--posting-location-file refuses a path outside the data root and temp dir', () => {
  const root = setupRoot();
  // Under the writable temp dir, but outside both roots the child accepts:
  // runSalaryGap pins the child's TMP/TEMP/TMPDIR to <root>/tmp, so a sibling
  // of <root> under os.tmpdir() is not in either allowed root. (dirname of
  // tmpdir() is / on Linux, where a normal user cannot create a directory.)
  const outside = mkdtempSync(join(tmpdir(), 'co-salary-gap-outside-'));
  try {
    const locFile = join(outside, 'location.txt');
    writeFileSync(locFile, 'Halifax, NS\n');
    const res = runSalaryGap(root, relocationArgs(locFile));
    assert.equal(res.status, 1, describeSpawn(res));
    assert.match(res.stderr, /outside the data root and the system temp directory/i);
    assert.doesNotMatch(res.stdout, /CA-NS/);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test('--posting-location-file refuses a symlink escaping the data root', (t) => {
  const root = setupRoot();
  const outside = mkdtempSync(join(tmpdir(), 'co-salary-gap-outside-'));
  try {
    const target = join(outside, 'location.txt');
    writeFileSync(target, 'Halifax, NS\n');
    const link = join(root, 'data', 'location-link.txt');
    try {
      symlinkSync(target, link);
    } catch (err) {
      if (err?.code === 'EPERM' || err?.code === 'EACCES') {
        t.skip('symlink creation requires privileges on this host');
        return;
      }
      throw err;
    }
    const res = runSalaryGap(root, relocationArgs(link));
    assert.equal(res.status, 1, describeSpawn(res));
    // Either rule may be the one that fires: an lstat of a symlink reports
    // "not a regular file" on some platforms, and the canonical containment
    // check reports the escape on others. Both are a refusal; a successful
    // read is the only wrong outcome.
    assert.match(res.stderr, /data root|symlink|not a regular file/i);
    assert.doesNotMatch(res.stdout, /CA-NS/);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test('--posting-location-file refuses an empty file', () => {
  const root = setupRoot();
  try {
    const locFile = join(root, 'data', 'empty-location.txt');
    writeFileSync(locFile, '   \n');
    const res = runSalaryGap(root, relocationArgs(locFile));
    assert.equal(res.status, 1, describeSpawn(res));
    assert.match(res.stderr, /empty/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
