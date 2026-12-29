// tests/tracker-behind-folder-link.test.mjs — data/applications.md is a link
// whose text goes through a linked folder and up again
// (`bridge/../data/applications.md`). An editor and the dashboard open the file
// beside the folder that `bridge` links to. The tracker commands dropped
// `bridge/..` as text, so they read and changed another tracker, or put a
// separate file in place of the link.
import { pass, fail, warn, NODE } from './helpers.mjs';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalizeTrackerPath } from '../path-resolver.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const tracker = (company, status = 'Evaluated') => [
  '# Applications Tracker',
  '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
  `| 1 | 2026-12-01 | ${company} | Dev | 4.1/5 | ${status} | ❌ | — | note |`,
  '',
].join('\n');

function inFolder(fn) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'tracker-folder-link-')));
  try {
    return fn(base);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

/** `fn` returns why it could not test anything here, or nothing. */
const ok = (name, fn) => {
  try {
    const skipped = inFolder(fn);
    if (skipped) warn(`${name} — skipped: ${skipped}`);
    else pass(name);
  } catch (e) { fail(`${name} — ${e.message}`); }
};
// Windows drops `..` as text when it opens a link, so there the link opens the
// file that its text names.
const okPosix = (name, fn) => ok(name, process.platform === 'win32'
  ? () => 'Windows opens this link differently'
  : fn);

/** ws/data/applications.md opens physical/data/applications.md; by its text it is data/applications.md. */
function layout(base) {
  for (const dir of ['ws/data', 'ws/reports', 'physical/inner', 'physical/data', 'data']) {
    mkdirSync(join(base, dir), { recursive: true });
  }
  symlinkSync('physical/inner', join(base, 'bridge'));
  const link = join(base, 'ws', 'data', 'applications.md');
  symlinkSync('../../bridge/../data/applications.md', link);
  const opened = join(base, 'physical', 'data', 'applications.md');
  writeFileSync(opened, tracker('Acme'));
  return { root: join(base, 'ws'), link, opened, byText: join(base, 'data', 'applications.md') };
}

function setStatus(root) {
  // A copy: with --jobs 1 the suites after this one share process.env.
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.toUpperCase().startsWith('CAREER_OPS_')) delete env[name];
  return spawnSync(NODE, [join(ROOT, 'set-status.mjs'), '1', 'Interview', '--detach-jd-archive', '--json'], {
    cwd: root, env: { ...env, CAREER_OPS_ROOT: root }, encoding: 'utf8',
  });
}

okPosix('set-status changes the tracker the link opens, not the one its text names', (base) => {
  const { root, opened, byText } = layout(base);
  writeFileSync(byText, tracker('Other'));
  const run = setStatus(root);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(readFileSync(byText, 'utf8'), tracker('Other'));
  assert.equal(readFileSync(opened, 'utf8'), tracker('Acme', 'Interview'));
});

okPosix('set-status keeps the link when nothing is at the place its text names', (base) => {
  const { root, link, opened, byText } = layout(base);
  const run = setStatus(root);
  assert.equal(run.status, 0, run.stderr);
  assert.ok(lstatSync(link).isSymbolicLink(), 'the link was replaced by a file');
  assert.equal(readFileSync(opened, 'utf8'), tracker('Acme', 'Interview'));
  assert.ok(!existsSync(byText));
});

okPosix('a linked data folder with such a text is followed too', (base) => {
  const { opened } = layout(base);
  mkdirSync(join(base, 'other'));
  symlinkSync('../bridge/../data', join(base, 'other', 'data'));
  const typed = join(base, 'other', 'data', 'applications.md');
  assert.equal(canonicalizeTrackerPath(typed), opened);
  // The first merge takes its lock before the tracker is there.
  rmSync(opened);
  assert.equal(canonicalizeTrackerPath(typed), opened);
});

okPosix('a link that opens nothing keeps its own path', (base) => {
  const { link, opened, byText } = layout(base);
  rmSync(opened);
  writeFileSync(byText, tracker('Other'));
  assert.equal(canonicalizeTrackerPath(link), link);
});

okPosix('links in a circle keep their own path', (base) => {
  symlinkSync('b.md', join(base, 'a.md'));
  symlinkSync('a.md', join(base, 'b.md'));
  assert.equal(canonicalizeTrackerPath(join(base, 'a.md')), join(base, 'a.md'));
});

// The lock name is a hash of the path, so an ordinary one must not change.
ok('a plain tracker and a linked folder keep the path realpathSync gives', (base) => {
  mkdirSync(join(base, 'Real', 'data'), { recursive: true });
  const file = join(base, 'Real', 'data', 'applications.md');
  writeFileSync(file, tracker('Acme'));
  symlinkSync(join(base, 'Real'), join(base, 'linked'), 'junction');
  assert.equal(canonicalizeTrackerPath(file), realpathSync(file));
  assert.equal(canonicalizeTrackerPath(join(base, 'linked', 'data', 'applications.md')), realpathSync(file));
});

// On a disk where Real and real are one folder, the dashboard keeps the
// spelling it was given, so this has to as well.
ok('upper and lower case stay as written', (base) => {
  mkdirSync(join(base, 'Real'));
  writeFileSync(join(base, 'Real', 'applications.md'), tracker('Acme'));
  const typed = join(base, 'real', 'applications.md');
  if (!existsSync(typed)) return 'this disk tells upper and lower case apart';
  assert.equal(canonicalizeTrackerPath(typed), typed);
});
