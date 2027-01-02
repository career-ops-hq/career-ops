// tests/cv-writer-output-guard.test.mjs — CV writers confine output to the
// tracker workspace or the OS temp dir.
//
// generate-pdf.mjs and img-to-pdf.mjs refuse a destination outside the tracker
// workspace. build-cv-html.mjs, build-cv-latex.mjs and generate-latex.mjs write
// the same kind of artifact but also render ephemeral previews into os.tmpdir()
// (the web template-gallery route does, via renderTemplatePreview), so their
// boundary is the workspace plus temp. This holds all three to that boundary.
//
// Run: node --test tests/cv-writer-output-guard.test.mjs

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ROOT } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const PAYLOAD = {
  lang: 'en',
  candidate: { name: 'Test Candidate', title: 'Senior Engineer', email: 'test@example.com', location: 'Remote' },
  summary: 'Builds things.',
  competencies: ['Testing'],
  experience: [{ company: 'Acme Corp', role: 'Senior Engineer', location: 'Remote', dates: '2021 – Present', bullets: ['Shipped things.'] }],
  projects: [],
  education: [{ title: 'BSc', org: 'Test University', year: '2015' }],
  certifications: [],
  awards: [],
  skills: [{ category: 'Tools', items: ['Node.js'] }],
};

const TEX = '% minimal\n\\documentclass{article}\n\\begin{document}\nHello\n\\end{document}\n';

const dirs = [];
after(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

function makeDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

// A destination outside the workspace AND outside the OS temp dir: the only
// paths these writers still refuse. Derived from tmpdir()'s parent, not from the
// checkout's location, so a checkout that happens to live under tmpdir (CI) does
// not turn this into a permitted destination.
// The refusal sandbox: a sibling of this workspace's temp root, NOT under
// tmpdir() itself. The writers accept the workspace plus the OS temp dir,
// so a refusal target must sit outside BOTH. Sibling-ing it next to the
// child's temp root (instead of deriving it from tmpdir()'s parent) keeps
// that true even in the TMPDIR=/ corner, where tmpdir() is / and nothing
// is outside it: the sibling is still outside the child's temp root.
function outsidePath(workspaceDir, name) {
  const parent = dirname(workspaceDir);
  return join(parent, `cv-writer-outside-${Date.now()}-${Math.random().toString(36).slice(2)}`, name);
}

// The child's dedicated temp root, passed as TMPDIR so the OS-temp half of
// the boundary is exactly this folder and nothing above it.
function childTempRoot(workspaceDir) {
  const dir = mkdtempSync(join(dirname(workspaceDir), 'cv-writer-childtmp-'));
  dirs.push(dir);
  return dir;
}

// The run's own folder is the data root, so the tracker workspace is `dir`.
function workspace() {
  const dir = makeDir('cv-writer-guard-');
  mkdirSync(join(dir, 'output'));
  writeFileSync(join(dir, 'in.json'), JSON.stringify(PAYLOAD));
  writeFileSync(join(dir, 'in.tex'), TEX);
  const env = { ...process.env };
  // Inherited overrides would point the run at the developer's own files, and
  // environment names are case-insensitive on Windows.
  for (const key of Object.keys(env)) if (key.toUpperCase().startsWith('CAREER_OPS_')) delete env[key];
  env.CAREER_OPS_ROOT = dir;
  // Pin the child's temp root so the permitted temp destination is exactly
  // this folder in every case (see outsidePath).
  const childTmp = childTempRoot(dir);
  env.TMPDIR = childTmp;
  env.TMP = childTmp;
  env.TEMP = childTmp;
  env.tmp = childTmp;
  env.temp = childTmp;
  env.tmpdir = childTmp;
  const run = (script, ...args) => spawnSync(process.execPath, [join(ROOT, script), ...args], {
    cwd: dir,
    env,
    encoding: 'utf8',
    timeout: 30000,
  });
  return { dir, run, childTmp };
}

test('build-cv-html refuses an HTML output outside the workspace and temp', () => {
  const { dir, run } = workspace();
  const target = outsidePath(dir, 'cv.html');
  const r = run('build-cv-html.mjs', 'in.json', target);
  assert.equal(r.status, 1, describeSpawn(r));
  assert.match(r.stderr, /Refusing to write the CV outside the tracker workspace/i);
  assert.equal(existsSync(target), false);
});

test('build-cv-html refuses a --markdown output outside the workspace and temp', () => {
  const { dir, run } = workspace();
  const target = outsidePath(dir, 'cv.md');
  const r = run('build-cv-html.mjs', 'in.json', '--markdown', target);
  assert.equal(r.status, 1, describeSpawn(r));
  assert.match(r.stderr, /Refusing to write the CV outside the tracker workspace/i);
  assert.equal(existsSync(target), false);
});

test('build-cv-html still writes an output inside the workspace', () => {
  const { dir, run } = workspace();
  const r = run('build-cv-html.mjs', 'in.json', 'output/cv.html');
  assert.equal(r.status, 0, describeSpawn(r));
  assert.equal(existsSync(join(dir, 'output', 'cv.html')), true);
});

const skipLinks = process.platform === 'win32' && 'symlinks need extra rights on Windows';

// macOS spells one temp folder /var/... and /private/var/...: a link to the
// workspace stands in for that on every platform.
test('an output named through a link to the workspace is inside it', { skip: skipLinks }, () => {
  const { dir, run } = workspace();
  const alias = `${dir}-alias`;
  symlinkSync(dir, alias);
  dirs.push(alias);
  const r = run('build-cv-html.mjs', 'in.json', join(alias, 'output', 'cv.html'));
  assert.equal(r.status, 0, describeSpawn(r));
  assert.equal(existsSync(join(dir, 'output', 'cv.html')), true);
});

test('a link inside the workspace that leads outside is refused', { skip: skipLinks }, () => {
  const { dir, run } = workspace();
  const outside = dirname(outsidePath(dir, 'cv.html'));
  mkdirSync(outside);
  dirs.push(outside);
  symlinkSync(outside, join(dir, 'output', 'out'));
  const r = run('build-cv-html.mjs', 'in.json', join('output', 'out', 'cv.html'));
  assert.equal(r.status, 1, describeSpawn(r));
  assert.match(r.stderr, /Refusing to write the CV outside the tracker workspace/i);
  assert.equal(existsSync(join(outside, 'cv.html')), false);
});

test('build-cv-html writes a preview into the OS temp dir', () => {
  const { run, childTmp } = workspace();
  const target = join(childTmp, 'cv.html');
  const r = run('build-cv-html.mjs', 'in.json', target);
  assert.equal(r.status, 0, describeSpawn(r));
  assert.equal(existsSync(target), true);
});
test('build-cv-latex refuses an output outside the workspace and temp', () => {
  const { dir, run } = workspace();
  const target = outsidePath(dir, 'cv.tex');
  const r = run('build-cv-latex.mjs', 'in.json', target);
  assert.equal(r.status, 1, describeSpawn(r));
  assert.match(r.stderr, /Refusing to write the CV outside the tracker workspace/i);
  assert.equal(existsSync(target), false);
});

test('generate-latex refuses a PDF output outside the workspace and temp', () => {
  const { dir, run } = workspace();
  const target = outsidePath(dir, 'cv.pdf');
  const r = run('generate-latex.mjs', 'in.tex', target);
  assert.equal(r.status, 1, describeSpawn(r));
  assert.match(r.stderr, /Refusing to write the CV outside the tracker workspace/i);
  assert.equal(existsSync(target), false);
});