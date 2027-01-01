// `career-profile.mjs import` reads a section heading written with a trailing
// colon (`## Experience:`, `## Skills：`) as the section it names, as
// lib/cv-markdown.mjs's isExperienceHeading() does for the other cv.md readers.
// Before, every such section was unrecognized and the import found nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as yaml from 'js-yaml';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CLI = join(ROOT, 'career-profile.mjs');

function importAll(cv) {
  const root = mkdtempSync(join(tmpdir(), 'career-profile-colon-'));
  try {
    mkdirSync(join(root, 'data'), { recursive: true });
    writeFileSync(join(root, 'cv.md'), cv);
    const result = spawnSync(process.execPath, [CLI, 'import', 'cv.md', '--review'], {
      cwd: ROOT,
      env: { ...process.env, CAREER_OPS_ROOT: root },
      encoding: 'utf8', input: 'y\n'.repeat(200), timeout: 10000,
    });
    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.status, 0, describeSpawn(result));
    const saved = join(root, 'data', 'career-profile.yml');
    assert.ok(existsSync(saved), `no profile was saved:\n${result.stdout}`);
    return yaml.load(readFileSync(saved, 'utf8'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const texts = (items) => items.map((item) => item.text);

const cv = (colon) => [
  '# Jane Doe', '',
  `## Summary${colon}`, 'Backend engineer.', '',
  `## Experience${colon}`, '',
  '### Acme - Remote', '**Engineer**', '2020-2024', '- Built a billing API', '',
  `## Projects${colon}`, '',
  '### Ledger', '- Open-source double-entry tool', '',
  `## Education${colon}`, '- BS Computer Science, State University (2019)', '',
  `## Skills${colon}`, '- Python, Go', '',
  `## Certifications${colon}`, '- AWS Solutions Architect', '',
].join('\n');

const sections = (profile) => ({
  summary: texts(profile.summary ?? []),
  experiences: (profile.experiences ?? []).map((entry) => entry.label),
  projects: (profile.projects ?? []).map((entry) => entry.label),
  education: (profile.education ?? []).length,
  skills: texts(profile.skills ?? []),
  certifications: texts(profile.certifications ?? []),
});

test('section headings with a trailing colon import like plain ones', () => {
  const plain = sections(importAll(cv('')));
  assert.deepEqual(plain.experiences, ['Acme - Remote']);
  assert.deepEqual(plain.skills, ['Python', 'Go']);
  for (const colon of [':', ' :', '\uFF1A']) {
    assert.deepEqual(sections(importAll(cv(colon))), plain, JSON.stringify(colon));
  }
});

test('a colon inside a heading still does not name a section', () => {
  const profile = importAll([
    '# Jane Doe', '',
    '## Summary', 'Backend engineer.', '',
    '## Experience: Skills', '',
    '### Acme - Remote', '- Built a billing API', '',
  ].join('\n'));
  assert.deepEqual(profile.experiences ?? [], []);
  assert.deepEqual(profile.skills ?? [], []);
});
