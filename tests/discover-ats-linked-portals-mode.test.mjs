// tests/discover-ats-linked-portals-mode.test.mjs — writing through a linked
// portals.yml keeps the target's own mode.
//
// `writeFileSync(tmp, next, { mode })` is masked by the process umask, so a
// 0664 portals.yml came back as 0644 after --write renamed the temp file over
// it. The mode is now set explicitly before the rename.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, lstatSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, NODE } from './helpers.mjs';

const initial = 'tracked_companies:\n  - name: Existing\n    careers_url: https://jobs.lever.co/existing\njob_boards: []\n';

test('--write through a linked portals.yml keeps the target mode', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-linked-portals-mode-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10 }));
  const target = join(dir, 'real-portals.yml');
  const link = join(dir, 'portals.yml');
  writeFileSync(target, initial);
  chmodSync(target, 0o664);
  try {
    symlinkSync(target, link);
  } catch (err) {
    if (process.platform === 'win32' && (err.code === 'EPERM' || err.code === 'EACCES')) {
      t.skip('symlink creation requires elevated privilege on Windows');
      return;
    }
    throw err;
  }
  const preload = join(dir, 'preload.mjs');
  // Only the Greenhouse answer is stubbed, so no request leaves the machine.
  writeFileSync(preload, `
    import greenhouse from ${JSON.stringify(pathToFileURL(join(ROOT, 'providers/greenhouse.mjs')).href)};
    greenhouse.fetch = async () => [{ title: 'Engineer', url: 'https://example.test/job' }];
  `);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CAREER_OPS_')));
  const r = spawnSync(NODE, ['--import', pathToFileURL(preload).href,
    join(ROOT, 'discover-ats.mjs'), 'Alpha', '--vendors', 'gh', '--write'], {
    cwd: dir, encoding: 'utf-8', timeout: 30000,
    env: { ...env, CAREER_OPS_ROOT: dir, CAREER_OPS_PORTALS: link },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(readFileSync(target, 'utf8'), /- name: Alpha/, 'the linked file was not written');
  // The link itself must stay a link to that file.
  assert.equal(lstatSync(link).isSymbolicLink(), true);
  if (process.platform !== 'win32') {
    assert.equal(statSync(target).mode & 0o777, 0o664, 'the linked file lost its own mode');
  }
});

test('--write follows a linked portals.yml that resolves outside the workspace', (t) => {
  // The user layer is often linked to a private repo outside the workspace, and
  // that is supported on purpose: a workspace boundary here stopped --write for
  // exactly the people who link the file (santifer on #8673). The write follows
  // the link, so the file behind it changes and the link stays a link.
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-linked-portals-escape-'));
  const outside = mkdtempSync(join(tmpdir(), 'career-ops-linked-portals-target-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
    rmSync(outside, { recursive: true, force: true, maxRetries: 10 });
  });
  const target = join(outside, 'real-portals.yml');
  const link = join(dir, 'portals.yml');
  writeFileSync(target, initial);
  try {
    symlinkSync(target, link);
  } catch (err) {
    if (process.platform === 'win32' && (err.code === 'EPERM' || err.code === 'EACCES')) {
      t.skip('symlink creation requires elevated privilege on Windows');
      return;
    }
    throw err;
  }
  const preload = join(dir, 'preload.mjs');
  writeFileSync(preload, `
    import greenhouse from ${JSON.stringify(pathToFileURL(join(ROOT, 'providers/greenhouse.mjs')).href)};
    greenhouse.fetch = async () => [{ title: 'Engineer', url: 'https://example.test/job' }];
  `);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CAREER_OPS_')));
  const r = spawnSync(NODE, ['--import', pathToFileURL(preload).href,
    join(ROOT, 'discover-ats.mjs'), 'Alpha', '--vendors', 'gh', '--write'], {
    cwd: dir, encoding: 'utf-8', timeout: 30000,
    env: { ...env, CAREER_OPS_ROOT: dir, CAREER_OPS_PORTALS: link },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout + r.stderr, /--write skipped/);
  assert.match(readFileSync(target, 'utf8'), /- name: Alpha/, 'the file behind the link was not written');
  assert.equal(lstatSync(link).isSymbolicLink(), true, 'the link was replaced by a regular file');
});

test('--write leaves a read-only portals.yml alone', (t) => {
  if (process.platform === 'win32') {
    t.skip('a read-only mode is not enforced the same way on Windows');
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-readonly-portals-'));
  t.after(() => {
    chmodSync(join(dir, 'portals.yml'), 0o644);
    rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
  });
  const portals = join(dir, 'portals.yml');
  writeFileSync(portals, initial);
  chmodSync(portals, 0o444);
  const preload = join(dir, 'preload.mjs');
  writeFileSync(preload, `
    import greenhouse from ${JSON.stringify(pathToFileURL(join(ROOT, 'providers/greenhouse.mjs')).href)};
    greenhouse.fetch = async () => [{ title: 'Engineer', url: 'https://example.test/job' }];
  `);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CAREER_OPS_')));
  const r = spawnSync(NODE, ['--import', pathToFileURL(preload).href,
    join(ROOT, 'discover-ats.mjs'), 'Alpha', '--vendors', 'gh', '--write'], {
    cwd: dir, encoding: 'utf-8', timeout: 30000,
    env: { ...env, CAREER_OPS_ROOT: dir, CAREER_OPS_PORTALS: portals },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout + r.stderr, /--write skipped/);
  assert.equal(readFileSync(portals, 'utf8'), initial, 'a read-only portals.yml was written');
});

test('--write to a plain portals.yml still writes in place', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-plain-portals-write-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10 }));
  const portals = join(dir, 'portals.yml');
  writeFileSync(portals, initial);
  const preload = join(dir, 'preload.mjs');
  writeFileSync(preload, `
    import greenhouse from ${JSON.stringify(pathToFileURL(join(ROOT, 'providers/greenhouse.mjs')).href)};
    greenhouse.fetch = async () => [{ title: 'Engineer', url: 'https://example.test/job' }];
  `);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CAREER_OPS_')));
  const r = spawnSync(NODE, ['--import', pathToFileURL(preload).href,
    join(ROOT, 'discover-ats.mjs'), 'Alpha', '--vendors', 'gh', '--write'], {
    cwd: dir, encoding: 'utf-8', timeout: 30000,
    env: { ...env, CAREER_OPS_ROOT: dir, CAREER_OPS_PORTALS: portals },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout + r.stderr, /--write skipped/);
  assert.match(readFileSync(portals, 'utf8'), /- name: Alpha/);
  assert.equal(lstatSync(portals).isSymbolicLink(), false, 'the plain file became a link');
});
