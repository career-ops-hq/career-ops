// tests/cv-latex-comments-fact-gate.test.mjs -- TeX comments are not printed
// text, so the final-text gate a custom template runs before the .tex is
// published must not read them. A template's own `% old line: grew revenue 45%
// to $3.2M in 2017` comment blocked the build while main built the same CV;
// an escaped `\%` is printed text and still reaches the gate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { stripTexComments } from '../lib/tex-macros.mjs';

const CV = `# Jane Doe
## Experience
### Acme Corp — Remote
**Senior Software Engineer**
2019 – 2024
- Led a team of 4 engineers.
- Cut onboarding time 30% for new hires.
## Education
BS Computer Science, State University (2015)
`;
const PAYLOAD = {
  name: 'Jane Doe', contact_line: 'Remote',
  experience: [{ company: 'Acme Corp', role: 'Senior Software Engineer', dates: '2019 – 2024',
    bullets: ['Led a team of 4 engineers.', 'Cut onboarding time 30% for new hires.'] }],
  education: [{ degree: 'BS Computer Science', institution: 'State University', dates: '2015' }],
  skills: [{ category: 'Languages', items: 'Python, Go' }],
};

function buildWithTemplate(t, body) {
  const root = mkdtempSync(join(tmpdir(), 'latex-comment-gate-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'cv.md'), CV);
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'config', 'cv-facts.json'), '{}');
  mkdirSync(join(root, 'data', 'templates'), { recursive: true });
  writeFileSync(join(root, 'data', 'templates', 'cv-template.custom.tex'),
    `\\documentclass{article}\n\\begin{document}\n${body}\n{{NAME}}\n{{EXPERIENCE}}\n\\end{document}\n`);
  const input = join(root, 'input.json'), output = join(root, 'cv.tex');
  writeFileSync(input, JSON.stringify(PAYLOAD));
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('../build-cv-latex.mjs', import.meta.url)), input, output, '--template=custom'], {
    encoding: 'utf8', env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: '', CAREER_OPS_PROFILE: join(root, 'config', 'profile.yml') },
  });
  return { ...result, output, report: result.stdout.trim() ? JSON.parse(result.stdout) : null };
}

test('stripTexComments drops a TeX comment and keeps an escaped percent', () => {
  assert.equal(stripTexComments('a 45\\% gain % old line: 99% and \\resumeAwardHeading\nnext'), 'a 45\\% gain \nnext');
});

test('stripTexComments treats a percent after a line break as a comment', () => {
  assert.equal(stripTexComments('line\\\\% hidden 60% gain\nkept'), 'line\\\\\nkept');
});

test('stripTexComments keeps the inside of verbatim as printed text', () => {
  assert.equal(stripTexComments('\\verb|50%| % gone'), '\\verb|50%| ');
});

test('a TeX comment in a custom template is not sent to the fact check', t => {
  const result = buildWithTemplate(t, '% old line: grew revenue 45% to $3.2M in 2017');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.report.factCheck.verdict, 'pass');
  assert.ok(existsSync(result.output));
  assert.match(readFileSync(result.output, 'utf8'), /% old line: grew revenue 45%/);
});

test('an escaped percent in template text still reaches the fact check', t => {
  const result = buildWithTemplate(t, 'Grew revenue 45\\% to $3.2M in 2017');
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(result.report.factCheck.verdict, 'block');
  assert.match(result.report.factCheck.reason, /metric-like claims absent from sources/);
  assert.match(result.report.factCheck.reason, /45%/);
  assert.equal(existsSync(result.output), false);
});
