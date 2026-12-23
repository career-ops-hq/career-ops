// #6782 problems 3 and 4: `career-profile.mjs import` must end a section at a
// heading it does not recognize, and must split a skills line only on
// separators outside brackets, without gluing the **Category:** label to the
// first skill. Each case imports a small CV with every item approved and reads
// the saved profile back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as yaml from 'js-yaml';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CLI = join(ROOT, 'career-profile.mjs');

function importAll(cv) {
  const root = mkdtempSync(join(tmpdir(), 'career-profile-sections-'));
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
    return yaml.load(readFileSync(join(root, 'data', 'career-profile.yml'), 'utf8'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const texts = (items) => items.map((item) => item.text);
const labels = (entries) => entries.map((entry) => entry.label);

test('problem 4: a bracketed comma stays inside its skill', () => {
  const profile = importAll('## Skills\n\n- **Lab:** Measurement (oscilloscope, spectrum analyzer), BGA rework\n');
  assert.deepEqual(texts(profile.skills), ['Measurement (oscilloscope, spectrum analyzer)', 'BGA rework']);
});

test('problem 4: the Category label is not glued to the first skill, and has no double colon', () => {
  const profile = importAll('## Skills\n\n- **ML/AI:** PyTorch, TensorFlow\n- **Infra**: Kubernetes; Kafka | Redis\n');
  assert.deepEqual(texts(profile.skills), ['PyTorch', 'TensorFlow', 'Kubernetes', 'Kafka', 'Redis']);
});

test('problem 4: a bold skill with no label colon stays a skill', () => {
  const profile = importAll('## Skills\n\n- **Python**, Go\n- **SQL**\n');
  assert.deepEqual(texts(profile.skills), ['Python', 'Go', 'SQL']);
});

test('problem 4: square and curly brackets also keep their separators', () => {
  const profile = importAll('## Skills\n\n- Cloud [AWS, GCP], Tools {git, make}, Unclosed (a, b\n');
  assert.deepEqual(texts(profile.skills), ['Cloud [AWS, GCP]', 'Tools {git, make}', 'Unclosed (a, b']);
});

test('problem 4: other sections lose the doubled colon too', () => {
  const profile = importAll('## Summary\n\n**Focus:** data platforms\n');
  assert.deepEqual(texts(profile.summary), ['Focus: data platforms']);
});

test('problem 3: an unrecognized ## heading ends the section before it', () => {
  const profile = importAll([
    '## Experience', '', '### Acme -- Remote', '**Engineer**', '- Built things', '',
    '## Weitere Tätigkeiten', '', '- BSc Informatik', '',
    '## Skills', '', '- Go', '',
    '## Interests', '', '- Chess, sailing', '',
  ].join('\n'));
  assert.deepEqual(labels(profile.experiences), ['Acme -- Remote']);
  assert.deepEqual(texts(profile.skills), ['Go']);
  assert.deepEqual(profile.education, []);
});

test('problem 3: a ### heading under a section is still an entry of it', () => {
  const profile = importAll('## Projects\n\n### Alpha\n- one\n### Beta\n- two\n');
  assert.deepEqual(labels(profile.projects), ['Alpha', 'Beta']);
});

test('problem 3: Employment History and Work History open the experience section', () => {
  for (const heading of ['Employment History', 'Work History']) {
    const profile = importAll(`## ${heading}\n\n### Acme -- Remote\n- Built things\n`);
    assert.deepEqual(labels(profile.experiences), ['Acme -- Remote'], heading);
  }
});

test('problem 4: bold markers inside a labelled skill value are removed', () => {
  const profile = importAll('## Skills\n\n- **Languages:** **Python**, Go\n- **Tools**: **Docker**, **Git**\n');
  assert.deepEqual(texts(profile.skills), ['Python', 'Go', 'Docker', 'Git']);
});

test('problem 4: a proficiency-labelled skill keeps its name', () => {
  const profile = importAll('## Skills\n\n- **C++**: expert\n- **Go:** advanced, 3 years\n- **Rust**: intermediate, 2 yrs experience\n- **Tools**: Docker, Git\n');
  assert.deepEqual(texts(profile.skills), ['C++ (expert)', 'Go (advanced, 3 years)', 'Rust (intermediate, 2 yrs experience)', 'Docker', 'Git']);
});

test('problem 4: a category label over skills splits even when one is a level word', () => {
  const profile = importAll('## Skills\n\n- **Languages:** BASIC, Python\n- **Tools:** Strong, Docker\n- **Languages**: Expert\n- **Go**: advanced, Python\n');
  // The last line is a mixed list under a skill-looking label: Python is a skill, so the line splits and the label 'Go' is not kept.
  assert.deepEqual(texts(profile.skills), ['BASIC', 'Python', 'Strong', 'Docker', 'Expert', 'advanced']);
});

test('problem 4: only a real duration or experience note is a level detail', () => {
  const profile = importAll('## Skills\n\n- **Go**: advanced, 3D modeling\n- **Rust**: advanced, 5+ years\n- **Zig**: expert, 18 months\n');
  assert.deepEqual(texts(profile.skills), ['advanced', '3D modeling', 'Rust (advanced, 5+ years)', 'Zig (expert, 18 months)']);
});

test('problem 4: a bare "experience" word is a skill, a number plus duration is a detail', () => {
  const profile = importAll('## Skills\n\n- **Go**: advanced, Customer Experience\n- **Rust**: advanced, 3 years experience\n- **Zig**: expert, 5+ yrs of experience\n- **Nim**: advanced, 3-5 years\n');
  assert.deepEqual(texts(profile.skills), ['advanced', 'Customer Experience', 'Rust (advanced, 3 years experience)', 'Zig (expert, 5+ yrs of experience)', 'Nim (advanced, 3-5 years)']);
});

test('problem 4: decimal, worded and compound durations keep the skill name', () => {
  const profile = importAll('## Skills\n\n- **Rust**: advanced, 1.5 years\n- **Zig**: expert, 0.5 yrs\n- **Nim**: advanced, 2.5+ years\n- **Go**: expert, 1 yr 6 mo\n- **C**: advanced, six years\n- **Lua**: intermediate, over 5 years\n- **Ada**: advanced, ~3 years\n- **Perl**: expert, several years\n');
  assert.deepEqual(texts(profile.skills), [
    'Rust (advanced, 1.5 years)', 'Zig (expert, 0.5 yrs)', 'Nim (advanced, 2.5+ years)', 'Go (expert, 1 yr 6 mo)',
    'C (advanced, six years)', 'Lua (intermediate, over 5 years)', 'Ada (advanced, ~3 years)', 'Perl (expert, several years)',
  ]);
});

test('problem 4: a near-miss duration still splits', () => {
  const profile = importAll('## Skills\n\n- **Go**: advanced, 3D modeling\n- **Rust**: advanced, Years of Service\n- **Zig**: advanced, Year Planner\n');
  assert.deepEqual(texts(profile.skills), ['advanced', '3D modeling', 'Years of Service', 'Year Planner']);
});

test('a plain Category: label is dropped like a bold one', () => {
  const profile = importAll('## Skills\n\n- Languages: Python, SQL\n- Cloud: AWS\n- Rust: advanced, 3 years\n- Docs at https://example.com/a:b\n');
  assert.deepEqual(texts(profile.skills), ['Python', 'SQL', 'AWS', 'Rust (advanced, 3 years)', 'Docs at https://example.com/a:b']);
});

test('a period that ends a skills line is not part of the last skill', () => {
  const profile = importAll('## Skills\n\n- **Cloud:** AWS, GCP.\n- Python, Node.js.\n- Go, Rust...\n');
  assert.deepEqual(texts(profile.skills), ['AWS', 'GCP', 'Python', 'Node.js', 'Go', 'Rust...']);
});

test('a plain label is dropped only when a skill list follows it', () => {
  const profile = importAll('## Skills\n\n- Rust: 3 years\n- Tools: I mostly use Python for data work\n- Languages: Python, SQL, Go\n');
  assert.deepEqual(texts(profile.skills), ['Rust: 3 years', 'Tools: I mostly use Python for data work', 'Python', 'SQL', 'Go']);
});

test('a plain label stays on a first-person clause or a single item under a skill name', () => {
  const profile = importAll('## Skills\n\n- Tools: I use Python\n- English: C1\n- Rust: 3 Jahre\n- French: B1, German: B2\n- Cloud: AWS\n');
  assert.deepEqual(texts(profile.skills), ['Tools: I use Python', 'English: C1', 'Rust: 3 Jahre', 'French: B1', 'German: B2', 'AWS']);
});

test('a plain label is judged on the payload with bold markers off', () => {
  const profile = importAll('## Skills\n\n- Rust: **3 years**\n- Go: **advanced**, 3 years\n');
  assert.deepEqual(texts(profile.skills), ['Rust: 3 years', 'Go (advanced, 3 years)']);
});

test('nested and unmatched brackets in a skill item', () => {
  const profile = importAll('## Skills\n\n- Tools: x (y) z, w\n- Data: (a (b) c), d\n- Misc: (a (b), e\n');
  assert.deepEqual(texts(profile.skills), ['x (y) z', 'w', '(a (b) c)', 'd', '(a (b), e']);
});

test('a long item in a list under a category word keeps the label off', () => {
  const profile = importAll('## Skills\n\n- Methodologies: Agile, Scrum, Continuous Integration and Continuous Delivery\n');
  assert.deepEqual(texts(profile.skills), ['Agile', 'Scrum', 'Continuous Integration and Continuous Delivery']);
});

test('a skills line with many unmatched brackets imports in linear time', () => {
  const started = Date.now();
  const profile = importAll(`## Skills\n\n- Tools: ${'('.repeat(160000)}\n`);
  assert.equal(profile.skills.length, 1);
  assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`);
});
