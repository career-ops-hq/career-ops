// tests/jd-skill-gap-skills-subheadings.test.mjs — "### Languages" under
// "## Skills" is part of the skills section.
//
// Any heading closed the section, so a CV that groups its skills under
// sub-headings had an empty one: every skill was reported as "mentioned in
// resume prose", and the summary said no skills section was recognized.
//
// Run: node --test tests/jd-skill-gap-skills-subheadings.test.mjs

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifySkillGaps } from '../jd-skill-gap.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const tmp = mkdtempSync(join(tmpdir(), 'career-ops-skills-subheadings-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

const EXPERIENCE = '## Experience\n\n### Acme -- Remote\n\n**Engineer**\n2020-2024\n\n- Ran Terraform in production\n\n';
const JD_SKILLS = ['Python', 'Kubernetes', 'Kafka', 'Terraform', 'Rust'];

test('skills under sub-headings count as listed skills', () => {
  const cv = `# Jane Example\n\n${EXPERIENCE}## Skills\n\n### Languages\n\nPython, C++\n\n### Infrastructure\n\nKubernetes\n\n#### Messaging\n\nKafka\n`;
  assert.deepEqual(classifySkillGaps(JD_SKILLS, cv), {
    existing: ['Python', 'Kubernetes', 'Kafka'],
    supportedByResume: ['Terraform'],
    gap: ['Rust'],
  });
});

test('a sub-heading that names the skill itself counts', () => {
  const cv = `# Jane Example\n\n## Skills\n\n### Python\n\nFive years\n\n### Kubernetes\n\nThree years\n`;
  assert.deepEqual(classifySkillGaps(['Python', 'Kubernetes'], cv).existing, ['Python', 'Kubernetes']);
});

test('a heading at the same or a higher level still ends the section', () => {
  const cv = `# Jane Example\n\n## Skills\n\n### Languages\n\nPython\n\n${EXPERIENCE}## Projects\n\n### Pipeline\n\nBuilt with Kafka\n`;
  const result = classifySkillGaps(JD_SKILLS, cv);
  assert.deepEqual(result.existing, ['Python']);
  assert.deepEqual(result.supportedByResume, ['Kafka', 'Terraform']);
});

test('a skills heading inside a skills section does not end it early', () => {
  const cv = '## Skills\n\n### Technical Skills\n\nPython\n\n### Infrastructure\n\nKubernetes\n\n## Education\n\nKafka University\n';
  const result = classifySkillGaps(['Python', 'Kubernetes', 'Kafka'], cv);
  assert.deepEqual(result.existing, ['Python', 'Kubernetes']);
  assert.deepEqual(result.supportedByResume, ['Kafka']);
});

test('a job entry under a mixed heading stays resume prose', () => {
  const cv = '## Skills and Experience\n\nPython\n\n### Acme -- Remote\n\n**Engineer**\n2020-2024\n\n- Ran Kubernetes\n\n### Globex -- Berlin\n\n- Ran Kafka\n';
  const result = classifySkillGaps(['Python', 'Kubernetes', 'Kafka'], cv);
  assert.deepEqual(result.existing, ['Python']);
  assert.deepEqual(result.supportedByResume, ['Kubernetes', 'Kafka']);
});

test('a job entry below level 3 under a mixed heading stays resume prose', () => {
  const cv = '## Skills and Experience\n\nPython\n\n#### Acme -- Remote\n\n- Ran Kubernetes\n';
  const result = classifySkillGaps(['Python', 'Kubernetes'], cv);
  assert.deepEqual(result.existing, ['Python']);
  assert.deepEqual(result.supportedByResume, ['Kubernetes']);
});

test('a job entry that says "Skills" does not keep its own sub-headings in the section', () => {
  const cv = '## Skills and Experience\n\nPython\n\n### Skills Alliance -- Remote\n\n#### Platform\n\n- Ran Kubernetes\n';
  const result = classifySkillGaps(['Python', 'Kubernetes'], cv);
  assert.deepEqual(result.existing, ['Python']);
  assert.deepEqual(result.supportedByResume, ['Kubernetes']);
});

test('a skills heading with a dash still lists its skills', () => {
  assert.deepEqual(classifySkillGaps(['Kubernetes'], '## Skills\n\n### Skills — Backend\n\nKubernetes\n').existing, ['Kubernetes']);
  assert.deepEqual(classifySkillGaps(['Python'], '## Skills — Technical\n\n### Languages\n\nPython\n').existing, ['Python']);
});

test('a deeper heading that names another CV section ends the skills section', () => {
  for (const heading of [
    'Experience', '**Experience**', 'Employment History', 'Projects', 'Berufserfahrung', 'Experiencia Laboral',
    'Projects:', '**Projects:**', 'Projects ###', 'Education:', 'Certifications:',
  ]) {
    const cv = `# Jane Example\n\n## Skills\n\nPython\n\n### ${heading}\n\nRan Kubernetes\n\n### Notes\n\nRan Kafka\n`;
    const result = classifySkillGaps(['Python', 'Kubernetes', 'Kafka'], cv);
    assert.deepEqual(result.existing, ['Python'], heading);
    assert.deepEqual(result.supportedByResume, ['Kubernetes', 'Kafka'], heading);
  }
});

test('a sub-heading that does not name a group of skills ends the section', () => {
  for (const heading of [
    'Projects (selected)', '1. Projects', 'Education & Training', 'Certifications and Licenses',
    '教育背景：', '项目：', 'Notes', 'Volunteering', 'Kubernetes Migration Project',
    'Projects & C++', 'C++ Projects', 'Tools & Certifications', 'R&D', 'Other Projects', 'Experience & Tools',
  ]) {
    const result = classifySkillGaps(['Python', 'Kubernetes'], `## Skills\n\nPython\n\n### ${heading}\n\nKubernetes\n`);
    assert.deepEqual(result.existing, ['Python'], heading);
    assert.deepEqual(result.supportedByResume, ['Kubernetes'], heading);
  }
});

test('a group of skills may be named in parts', () => {
  for (const heading of ['Cloud & DevOps', 'Frontend / Backend', 'Languages (proficient)', 'Python & Go', 'Languages and Frameworks', '**Databases**', 'CI/CD']) {
    const result = classifySkillGaps(['Python', 'Kubernetes'], `## Skills\n\nPython\n\n### ${heading}\n\nKubernetes\n`);
    assert.deepEqual(result.existing, ['Python', 'Kubernetes'], heading);
  }
});

test('a skill with "/" or "+" in its name stays whole', () => {
  for (const heading of [
    'C++', 'C/C++', 'C++ & Go', 'Python, C++', 'CI/CD & Cloud', 'DevOps / CI/CD', 'DevOps/CI/CD',
    'Python/Go', 'Python+Go', 'C# / .NET', 'UI/UX',
  ]) {
    const result = classifySkillGaps(['Python', 'Kubernetes'], `## Skills\n\nPython\n\n### ${heading}\n\nKubernetes\n`);
    assert.deepEqual(result.existing, ['Python', 'Kubernetes'], heading);
  }
});

test('a heading that is a skill with "/" or "+" in its name lists that skill', () => {
  assert.deepEqual(classifySkillGaps(['C++', 'Kubernetes'], '## Skills\n\n### C++\n\nKubernetes\n').existing, ['C++', 'Kubernetes']);
  assert.deepEqual(classifySkillGaps(['CI/CD', 'Kubernetes'], '## Skills\n\n### CI/CD\n\nKubernetes\n').existing, ['CI/CD', 'Kubernetes']);
});

test('a number that is not a list number is left on the heading', () => {
  const result = classifySkillGaps(['Python', 'Kubernetes'], '## Skills\n\nPython\n\n### 10.5 Python\n\nKubernetes\n');
  assert.deepEqual(result.existing, ['Python']);
});

test('a group may be qualified, numbered or marked', () => {
  for (const heading of [
    'CI/CD Tools', 'Cloud Platforms', 'Cloud Platforms (AWS, GCP)', 'Other Tools', 'Spoken Languages',
    'Python Libraries', 'Proficient', 'Familiar with', '1. Languages', '🛠️ Tools', 'Languages: Python, Go',
    '1. 🛠️ Tools', '🛠️ 1. Tools', '💪🏽 Languages', '👩‍💻 Languages', '.NET',
  ]) {
    const result = classifySkillGaps(['Python', 'Kubernetes'], `## Skills\n\nPython\n\n### ${heading}\n\nKubernetes\n`);
    assert.deepEqual(result.existing, ['Python', 'Kubernetes'], heading);
  }
});

test('a name-and-title line with "Skills" in it does not swallow the CV', () => {
  const cv = `# Jane Example, Soft Skills Trainer\n\n${EXPERIENCE}`;
  const result = classifySkillGaps(['Terraform'], cv);
  assert.deepEqual(result.supportedByResume, ['Terraform']);
});

test('the summary no longer says the skills section is missing', () => {
  writeFileSync(join(tmp, 'cv.md'), `# Jane Example\n\n${EXPERIENCE}## Skills\n\n### Languages\n\nPython\n`);
  writeFileSync(join(tmp, 'jd.txt'), 'Requirements:\n- Python\n- Rust\n');
  const result = spawnSync(process.execPath, [join(ROOT, 'jd-skill-gap.mjs'), join(tmp, 'jd.txt'), '--summary'], {
    cwd: ROOT,
    encoding: 'utf-8',
    timeout: 60_000,
    env: { ...process.env, CAREER_OPS_ROOT: tmp, CAREER_OPS_DATA_DIR: '' },
  });
  assert.equal(result.status, 0, describeSpawn(result));
  assert.match(result.stdout, /Already in Skills section:\s+Python/);
  assert.doesNotMatch(result.stdout, /No skills section recognized/);
});
