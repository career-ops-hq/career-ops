import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRIPT = join(ROOT, 'import-tracker.mjs');
const SAMPLE_CSV = 'Company,Role,Status\nAcme Example,Security Engineer,Applied\n';
const TRACKER_HEADER = '# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n';

function makeRoot({ tracker = '# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'import-tracker-sec-'));
  mkdirSync(join(root, 'data'), { recursive: true });
  mkdirSync(join(root, 'reports'), { recursive: true });
  const csvPath = join(root, 'export.csv');
  writeFileSync(csvPath, SAMPLE_CSV);
  const trackerPath = join(root, 'data', 'applications.md');
  if (tracker !== null) {
    writeFileSync(trackerPath, tracker);
  }
  return { root, csvPath, trackerPath };
}

function runCli(args, root) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('CAREER_OPS_')),
  );
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: ROOT,
    env: { ...env, CAREER_OPS_ROOT: root },
    encoding: 'utf-8',
  });
}

function trySymlink(target, linkPath) {
  try {
    symlinkSync(target, linkPath);
    return true;
  } catch (err) {
    if (process.platform === 'win32' && (err.code === 'EPERM' || err.code === 'EACCES')) {
      return false;
    }
    throw err;
  }
}

test('import-tracker --help prints usage and exits 0', () => {
  const r = spawnSync(process.execPath, [SCRIPT, '--help'], { cwd: ROOT, encoding: 'utf-8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Usage: node import-tracker\.mjs/);
});

test('import-tracker rejects unrecognized flags before reading CSV', () => {
  const fx = makeRoot();
  try {
    const r = runCli([fx.csvPath, '--bogus'], fx.root);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /unrecognized flag/i);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('import-tracker rejects excess positional arguments', () => {
  const fx = makeRoot();
  const second = join(fx.root, 'second.csv');
  writeFileSync(second, SAMPLE_CSV);
  try {
    const r = runCli([fx.csvPath, second, '--confirm'], fx.root);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /unexpected extra argument/i);
    assert.doesNotMatch(readFileSync(fx.trackerPath, 'utf-8'), /Acme Example/);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('import-tracker rejects blank/whitespace CSV operand', () => {
  const fx = makeRoot();
  try {
    const r = runCli(['   '], fx.root);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /name the CSV file/i);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('import-tracker refuses directory as CSV input', () => {
  const fx = makeRoot();
  const dirInput = join(fx.root, 'not-a-file.csv');
  mkdirSync(dirInput);
  try {
    const r = runCli([dirInput], fx.root);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /not a regular file/i);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('import-tracker refuses symlinked CSV input without reading target', (t) => {
  const fx = makeRoot();
  const secretTarget = join(fx.root, 'secret.csv');
  const symlinkInput = join(fx.root, 'link.csv');
  writeFileSync(secretTarget, 'Company,Role,Status\nSecret Corp,Director,Applied\n');
  try {
    if (!trySymlink(secretTarget, symlinkInput)) { t.skip('symlink creation requires elevated privilege on Windows'); return; }
    const r = runCli([symlinkInput], fx.root);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /refusing symlink input file/i);
    assert.doesNotMatch(r.stdout, /Secret Corp/);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('import-tracker follows an existing symlink tracker on read', (t) => {
  const fx = makeRoot({ tracker: null });
  const target = join(fx.root, 'linked', 'applications.md');
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, TRACKER_HEADER);
  try {
    if (!trySymlink(target, fx.trackerPath)) { t.skip('symlink creation requires elevated privilege on Windows'); return; }
    const r = runCli([fx.csvPath], fx.root);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Acme Example/);
    assert.doesNotMatch(r.stderr, /Refusing symlink tracker/i);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('import-tracker --confirm writes through an existing symlink tracker', (t) => {
  const fx = makeRoot({ tracker: null });
  const target = join(fx.root, 'linked', 'applications.md');
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, TRACKER_HEADER);
  try {
    if (!trySymlink(target, fx.trackerPath)) { t.skip('symlink creation requires elevated privilege on Windows'); return; }
    const r = runCli([fx.csvPath, '--confirm'], fx.root);
    assert.equal(r.status, 0, r.stderr);
    assert.match(readFileSync(target, 'utf-8'), /Acme Example/);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('import-tracker refuses broken symlink tracker before creating file', (t) => {
  const fx = makeRoot({ tracker: null });
  const missingTarget = join(fx.root, 'dangling-target.md');
  try {
    if (!trySymlink(missingTarget, fx.trackerPath)) { t.skip('symlink creation requires elevated privilege on Windows'); return; }
    const r = runCli([fx.csvPath, '--confirm'], fx.root);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Refusing symlink tracker/i);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('import-tracker reads the legacy applications.md when the data link is broken', (t) => {
  const fx = makeRoot({ tracker: null });
  const missingTarget = join(fx.root, 'dangling-target.md');
  writeFileSync(join(fx.root, 'applications.md'), TRACKER_HEADER);
  try {
    if (!trySymlink(missingTarget, fx.trackerPath)) { t.skip('symlink creation requires elevated privilege on Windows'); return; }
    const r = runCli([fx.csvPath], fx.root);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Acme Example/);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('import-tracker refuses directory at tracker path cleanly', () => {
  const fx = makeRoot({ tracker: null });
  mkdirSync(fx.trackerPath, { recursive: true });
  try {
    const r = runCli([fx.csvPath], fx.root);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Tracker path is not a regular file/i);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});
