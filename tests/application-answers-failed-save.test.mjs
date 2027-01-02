// tests/application-answers-failed-save.test.mjs — a save that fails or is
// killed leaves the report as it was.
//
// The save used to overwrite the report in place. That empties the file before
// writing it, so a full disk or a crash left the evaluation and the archived
// job description cut short or gone.
//
// Run:  node --test tests/application-answers-failed-save.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { NODE, ROOT, rmSync } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const REPORT = '007-northwind-2026-01-05.md';
const ORIGINAL = `# Evaluation: Northwind — Platform Engineer

**Score:** 4.2/5

## Job Description (archived verbatim)

${'A fictional posting. '.repeat(200)}
`;
const WINDOWS = process.platform === 'win32';
const ROOT_USER = process.getuid?.() === 0;

// Preloaded into the command: the first write that carries the report's text
// stores half of it, then the disk is full or the process dies.
const HOOK = `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const write = fs.writeFileSync;
fs.writeFileSync = (file, data, options) => {
  if (!String(data).startsWith('# Evaluation')) return write(file, data, options);
  write(file, String(data).slice(0, String(data).length / 2), options);
  if (process.env.TEST_WRITE === 'kill') process.kill(process.pid, 'SIGKILL');
  throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
};
syncBuiltinESMExports();
`;

// Preloaded into the command: the installed packages are missing.
const NO_PACKAGES = `import { registerHooks } from 'node:module';
registerHooks({ resolve(specifier, context, next) {
  if (!/^(\\.|\\/|node:|file:|data:)/.test(specifier) && !process.getBuiltinModule(specifier)) {
    throw Object.assign(new Error("Cannot find package '" + specifier + "'"), { code: 'ERR_MODULE_NOT_FOUND' });
  }
  return next(specifier, context);
} });
`;

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'cops-answers-save-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'reports'));
  const report = join(root, 'reports', REPORT);
  writeFileSync(report, ORIGINAL);
  writeFileSync(join(root, 'hook.mjs'), HOOK);
  writeFileSync(join(root, 'answers.json'), JSON.stringify({ date: '2026-01-10', freeText: [{ question: 'Why us?', answer: 'I like maps.' }] }));
  const save = (write, path = report) => spawnSync(NODE, [
    ...(write ? ['--import', pathToFileURL(join(root, 'hook.mjs')).href] : []),
    join(ROOT, 'application-answers.mjs'), '--report', path, '--input', join(root, 'answers.json'),
  ], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, TEST_WRITE: write ?? '' } });
  return { root, report, save };
}

test('a full disk fails the save and leaves the report as it was', (t) => {
  const { root, report, save } = workspace(t);
  const run = save('full');
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stderr, /ENOSPC/);
  assert.equal(readFileSync(report, 'utf8'), ORIGINAL);
  assert.deepEqual(readdirSync(join(root, 'reports')), [REPORT], 'no temporary file or lock is left');
  assert.equal(save().status, 0);
  assert.match(readFileSync(report, 'utf8'), /I like maps\./);
});

test('a save killed halfway leaves the report as it was', (t) => {
  const { root, report, save } = workspace(t);
  const run = save('kill');
  // Its own kill, not the timeout: that one ends it with SIGTERM. Windows has no
  // signals, and reports the kill as exit code 1.
  if (WINDOWS) assert.equal(run.status, 1, describeSpawn(run, 'the killed save'));
  else assert.equal(run.signal, 'SIGKILL', describeSpawn(run, 'the killed save'));
  assert.equal(run.stderr, '');
  assert.equal(readFileSync(report, 'utf8'), ORIGINAL);
  // The half that was written is in the temporary copy.
  const half = readdirSync(join(root, 'reports')).filter((name) => name.endsWith('.tmp'));
  assert.equal(half.length, 1);
  assert.ok(ORIGINAL.startsWith(readFileSync(join(root, 'reports', half[0]), 'utf8').slice(0, 1000)));
});

test('a saved report keeps its permissions', { skip: WINDOWS && 'no mode bits on Windows' }, (t) => {
  const { report, save } = workspace(t);
  chmodSync(report, 0o600);
  assert.equal(save().status, 0);
  assert.equal(statSync(report).mode & 0o777, 0o600);
});

test('a read-only report is refused, as before', { skip: (WINDOWS || ROOT_USER) && 'mode bits do not deny the write here' }, (t) => {
  const { report, save } = workspace(t);
  chmodSync(report, 0o444);
  assert.equal(save().status, 1);
  assert.equal(readFileSync(report, 'utf8'), ORIGINAL);
});

test('a report that is a link stays one', (t) => {
  const { root, report, save } = workspace(t);
  const link = join(root, 'linked.md');
  try { symlinkSync(report, link); } catch (err) { t.skip(`no symlinks here: ${err.code}`); return; }
  assert.equal(save(null, link).status, 0);
  assert.ok(lstatSync(link).isSymbolicLink());
  assert.match(readFileSync(report, 'utf8'), /I like maps\./);
});

test('without the installed packages answers are still read, and a save says what is missing', (t) => {
  const { root, report } = workspace(t);
  const hook = join(root, 'no-packages.mjs');
  writeFileSync(hook, NO_PACKAGES);
  const command = (...args) => spawnSync(NODE, [
    '--import', pathToFileURL(hook).href, join(ROOT, 'application-answers.mjs'), '--report', report, ...args,
  ], { encoding: 'utf8', timeout: 60_000 });
  for (const flag of ['--read', '--read-draft']) {
    const read = command(flag);
    assert.equal(read.status, 0, describeSpawn(read, flag));
  }
  const run = command('--input', join(root, 'answers.json'));
  assert.equal(run.status, 1, describeSpawn(run, 'the save'));
  assert.match(run.stderr, /saving answers needs the career-ops packages: run npm install in /);
  assert.equal(readFileSync(report, 'utf8'), ORIGINAL);
  assert.deepEqual(readdirSync(join(root, 'reports')), [REPORT]);
});
