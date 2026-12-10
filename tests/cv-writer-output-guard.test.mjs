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
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
function outsidePath(name) {
  return join(tmpdir(), '..', `cv-writer-outside-${Date.now()}-${Math.random().toString(36).slice(2)}`, name);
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
  const run = (script, ...args) => spawnSync(process.execPath, [join(ROOT, script), ...args], {
    cwd: dir,
    env,
    encoding: 'utf8',
    timeout: 30000,
  });
  return { dir, run };
}

test('build-cv-html refuses an HTML output outside the workspace and temp', () => {
  const { run } = workspace();
  const target = outsidePath('cv.html');
  const r = run('build-cv-html.mjs', 'in.json', target);
  assert.equal(r.status, 1, describeSpawn(r));
  assert.match(r.stderr, /Refusing to write the CV outside the tracker workspace/i);
  assert.equal(existsSync(target), false);
});

test('build-cv-html refuses a --markdown output outside the workspace and temp', () => {
  const { run } = workspace();
  const target = outsidePath('cv.md');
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

test('build-cv-html writes a preview into the OS temp dir', () => {
  const { run } = workspace();
  const dir = makeDir('cv-writer-temp-');
  const target = join(dir, 'cv.html');
  const r = run('build-cv-html.mjs', 'in.json', target);
  assert.equal(r.status, 0, describeSpawn(r));
  assert.equal(existsSync(target), true);
});

test('build-cv-latex refuses an output outside the workspace and temp', () => {
  const { run } = workspace();
  const target = outsidePath('cv.tex');
  const r = run('build-cv-latex.mjs', 'in.json', target);
  assert.equal(r.status, 1, describeSpawn(r));
  assert.match(r.stderr, /Refusing to write the CV outside the tracker workspace/i);
  assert.equal(existsSync(target), false);
});

test('generate-latex refuses a PDF output outside the workspace and temp', () => {
  const { run } = workspace();
  const target = outsidePath('cv.pdf');
  const r = run('generate-latex.mjs', 'in.tex', target);
  assert.equal(r.status, 1, describeSpawn(r));
  assert.match(r.stderr, /Refusing to write the CV outside the tracker workspace/i);
  assert.equal(existsSync(target), false);
});