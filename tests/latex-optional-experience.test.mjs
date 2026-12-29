// tests/latex-optional-experience.test.mjs: a CV with no Work Experience passes
// generate-latex.mjs's validation.
//
// #2504 made Work Experience optional: build-cv-latex.mjs drops the section, header
// included, when a payload has no experience (students, career changers). The
// validation still required four \section{} blocks, so such a CV, with Education,
// Projects and Skills, was reported invalid and never compiled.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, NODE } from './helpers.mjs';
import { validateLatexContent } from '../generate-latex.mjs';

const payload = {
  name: 'Alex Example',
  email: { url: 'alex@example.com', display: 'alex@example.com' },
  education: [{ institution: 'Example University', location: 'Springfield', degree: 'MSc Computer Science', dates: '2024 - 2026' }],
  experience: [],
  projects: [{ name: 'example-scanner', context: 'Python', dates: '2025', bullets: ['Built a scanner that finds 90% of seeded bugs.'] }],
  skills: [{ category: 'Languages', items: 'Python, C' }],
};

function build(data) {
  const dir = mkdtempSync(join(tmpdir(), 'latex-no-exp-'));
  try {
    const input = join(dir, 'cv.json');
    const output = join(dir, 'cv.tex');
    writeFileSync(input, JSON.stringify(data));
    const run = spawnSync(NODE, [join(ROOT, 'build-cv-latex.mjs'), input, output], { encoding: 'utf8', env: { ...process.env, CAREER_OPS_ROOT: dir } });
    assert.equal(run.status, 0, run.stderr);
    return readFileSync(output, 'utf8');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const sectionIssues = (tex) => validateLatexContent(tex, false).issues.filter((i) => i.includes('\\section{}'));

test('a CV with no experience builds without a Work Experience section', () => {
  const tex = build(payload);
  assert.equal((tex.match(/\\section\{/g) || []).length, 3);
  assert.doesNotMatch(tex, /\\section\{Work Experience\}/);
});

test('it passes the section check', () => {
  assert.deepEqual(sectionIssues(build(payload)), []);
});

test('a CV with experience still has and passes four sections', () => {
  const tex = build({ ...payload, experience: [{ company: 'Example Labs', role: 'Developer', location: 'Remote', dates: '2024', bullets: ['Shipped a service.'] }] });
  assert.equal((tex.match(/\\section\{/g) || []).length, 4);
  assert.deepEqual(sectionIssues(tex), []);
});

test('a document with fewer sections is still refused', () => {
  const two = '\\begin{document}\\section{Education}x\\section{Skills}y\\end{document}';
  assert.equal(sectionIssues(two).length, 1);
  assert.match(sectionIssues(two)[0], /found 2/);
});
