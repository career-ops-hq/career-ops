// `career-profile.mjs import` reads a cv.md converted from Word with Pandoc
// (the shape lib/cv-markdown.mjs documents, #4879) and section headings in
// another language, as the other cv.md readers do. Each case imports a small
// CV with every item approved and reads the saved profile back.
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
const EXAMPLE_CV = join(ROOT, 'examples', 'cv-example.md');

function importAll(cv) {
  const root = mkdtempSync(join(tmpdir(), 'career-profile-pandoc-'));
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
const shape = (entries) => entries.map((entry) => ({ label: entry.label, facts: texts(entry.facts) }));

// Pandoc's output for a Word CV: a hard break (`\`) after the title, and `--`
// in the dates, which a plain cv.md uses too.
const pandocCv = (h2) => [
  '# Jane Doe', '',
  h2('Professional Experience'), '',
  '### **Acme Health, Inc.** --- New York, NY', '',
  '**Senior Director, Platform Engineering**\\',
  '**09/2021 -- Present**', '',
  '-   Designed a fraud detection pipeline', '',
  h2('Skills'), '',
  '-   Python, Go', '',
].join('\n');

const HEADING_FORMS = {
  smallcaps: (name) => `## **[${name}]{.smallcaps}**`,
  'attribute block': (name) => `## ${name} {#${name.toLowerCase().replace(/ /g, '-')}}`,
  bold: (name) => `## **${name}**`,
};

for (const [form, h2] of Object.entries(HEADING_FORMS)) {
  test(`a Pandoc ${form} heading opens its section`, () => {
    const profile = importAll(pandocCv(h2));
    assert.equal(profile.experiences.length, 1);
    assert.deepEqual(texts(profile.experiences[0].facts), [
      'Senior Director, Platform Engineering', '09/2021 -- Present', 'Designed a fraud detection pipeline',
    ]);
    assert.deepEqual(texts(profile.skills), ['Python', 'Go']);
  });
}

test('a hard break after a bold title is not imported as "Title: \\"', () => {
  const profile = importAll(pandocCv((name) => `## ${name}`));
  assert.deepEqual(texts(profile.experiences[0].facts), [
    'Senior Director, Platform Engineering', '09/2021 -- Present', 'Designed a fraud detection pipeline',
  ]);
});

test('a body span that wraps the hashes is text, not a heading that ends the section', () => {
  // `[## Honors]{.smallcaps}` shows the text "## Honors". Read as a level-two
  // heading, it closed Experience and the bullet below it was lost.
  const cv = pandocCv((name) => `## ${name}`)
    .replace('-   Designed a fraud detection pipeline', '[## Honors]{.smallcaps}\n\n-   Designed a fraud detection pipeline');
  const profile = importAll(cv);
  assert.equal(profile.experiences.length, 1);
  assert.ok(texts(profile.experiences[0].facts).includes('Designed a fraud detection pipeline'), JSON.stringify(profile.experiences[0].facts));
  assert.deepEqual(texts(profile.skills), ['Python', 'Go']);
});

test('German section headings open experience, education and skills', () => {
  const profile = importAll([
    '## Berufserfahrung', '', '### Acme GmbH -- Berlin', '**Hardware Engineer**', '- Designed power supply boards', '',
    '## Ausbildung', '', '- BSc Informatik, TU Berlin (2016)', '',
    '## Kenntnisse', '', '- Python, Go', '',
    '## Interessen', '', '- Chess', '',
  ].join('\n'));
  assert.deepEqual(shape(profile.experiences), [
    { label: 'Acme GmbH -- Berlin', facts: ['Hardware Engineer', 'Designed power supply boards'] },
  ]);
  assert.deepEqual(shape(profile.education), [{ label: 'BSc Informatik, TU Berlin (2016)', facts: [] }]);
  // The table reads Interessen as interests, which has no collection here, so
  // it still ends Skills.
  assert.deepEqual(texts(profile.skills), ['Python', 'Go']);
});

test('a plain cv.md keeps its `--` text and the ids built from it', () => {
  // What main gives examples/cv-example.md. A saved selection names facts by
  // these ids, so Pandoc's dashes must not be applied to a plain cv.md.
  const profile = importAll(readFileSync(EXAMPLE_CV, 'utf8'));
  const pairs = (items) => items.map((item) => [item.id, item.label ?? item.text]);
  assert.deepEqual(pairs(profile.experiences), [
    ['experiences-722743c0bc00', 'TechFin Corp -- Austin, TX'],
    ['experiences-c96cae14d22e', 'DataStartup Inc -- Remote'],
  ]);
  assert.deepEqual(pairs(profile.experiences[0].facts), [
    ['experiences-553f47e73465', 'Senior ML Engineer / ML Platform Lead'],
    ['experiences-07cafd25d14a', '2020-2024'],
    ['experiences-1f69de5331c3', 'Led ML platform team (3 engineers), built internal MLOps tooling: model registry, A/B testing framework, feature store'],
    ['experiences-b79b241513b6', 'Designed real-time fraud detection pipeline: Kafka → feature computation → model inference → decision engine. 99.7% precision at 50ms p99'],
    ['experiences-a525360fae50', 'Built recommendation engine for lending products: collaborative filtering + LLM reranking. 18% conversion uplift'],
    ['experiences-21262886d774', 'Reduced model deployment time from 2 weeks to 4 hours with CI/CD pipeline (GitHub Actions + SageMaker)'],
    ['experiences-30c00de2bacb', 'Established model monitoring: drift detection, performance dashboards (Grafana), automated retraining triggers'],
  ]);
  assert.deepEqual(pairs(profile.experiences[1].facts), [
    ['experiences-4a4b57862127', 'ML Engineer'],
    ['experiences-ffe955ef6da7', '2018-2020'],
    ['experiences-70b85d0eb318', 'Built NLP pipeline for document classification (BERT fine-tuning, 94% accuracy on legal docs)'],
    ['experiences-c50061251ef2', 'Implemented search ranking with learning-to-rank models'],
    ['experiences-f83e4cb2127e', 'Set up experiment tracking with MLflow and model versioning'],
  ]);
  assert.deepEqual(pairs(profile.projects), [
    ['projects-5c63388045a0', 'FraudShield: (Open Source) -- Real-time fraud detection framework. Kafka Streams + feature store + model serving. 500+ GitHub stars'],
    ['projects-bfea90cdfc3f', 'LLM Eval Toolkit: (Open Source) -- Evaluation framework for LLM applications. Supports custom metrics, regression testing, CI integration'],
  ]);
});
