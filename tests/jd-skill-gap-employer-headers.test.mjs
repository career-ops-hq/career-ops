// tests/jd-skill-gap-employer-headers.test.mjs: the headings NVIDIA, Palantir,
// Databricks, Bloomberg and OpenAI put over their requirements must be
// recognized.
//
// None of them opened a block, so a posting from one of these employers gave
// "JD skills found: 0" and LOW CONFIDENCE (no-requirements-section), and
// prescore.mjs left its requirements signal unknown.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './helpers.mjs';

const { extractJdSkills, extractJdSkillsByClass } = await import(pathToFileURL(join(ROOT, 'jd-skill-gap.mjs')).href);

const BULLETS = '\n- Python\n- Kubernetes\n- Terraform\n';
const EXPECTED = ['Python', 'Kubernetes', 'Terraform'];

for (const heading of [
  'What we need to see:', 'What we need to see', '**What we need to see:**', '## What we need to see', '##What we need to see',
  'What We Require', '**What We Require**', '## What We Require ##',
  'What we look for:', '**What we look for:**',
  "You'll need to have:", 'You’ll need to have:', "You'll need to:", 'You will need to have:', 'You will need:',
  "What You'll Need", 'What you will need', 'What You Need:',
  'You might thrive in this role if you:', '**You might thrive in this role if:**',
  'You might thrive in this role if you have:', 'You Might Thrive If You', "You'll thrive in this role if you:",
  'You will thrive in this role if you:', 'You will thrive here:', "You'll thrive here if you:", 'You will thrive in this role',
]) {
  test(`"${heading}" opens a requirements block`, () => {
    const scan = extractJdSkillsByClass(`${heading}${BULLETS}`);
    assert.deepEqual(scan.required, EXPECTED);
    assert.deepEqual(scan.preferred, []);
  });
}

for (const heading of [
  'Ways to stand out from the crowd:', 'Ways to stand out from the crowd', '**Ways to stand out from the crowd**',
  '## Ways to stand out', '##Ways to stand out from the crowd', '##【Ways to stand out from the crowd】', "We'd love to see:", 'We’d love to see', 'We would love to see:',
]) {
  test(`"${heading}" opens a nice-to-have block`, () => {
    const scan = extractJdSkillsByClass(`${heading}${BULLETS}`);
    assert.deepEqual(scan.required, []);
    assert.deepEqual(scan.preferred, EXPECTED);
  });
}

// The same words also start ordinary sentences; those must not open a block.
for (const prose of [
  'What we require is patience and care.',
  'What we look for in a teammate is curiosity.',
  'What we need to see from you is a portfolio.',
  "You'll need to travel twice a year.",
  "What you'll need to know about our team",
  "We'd love to see your GitHub.",
  'Ways to stand out from the crowd are listed on our blog.',
  'You might thrive in a small team.',
  'You will thrive here from day one.',
  'You might thrive in this role if you know Kubernetes.',
]) {
  test(`the sentence "${prose}" does not open a block`, () => {
    assert.deepEqual(extractJdSkills(`${prose}${BULLETS}`), []);
  });
}

test('a sentence that starts like a heading keeps its skills', () => {
  for (const verb of ['might', 'will']) {
    const jd = `What We Require\n- Python\nYou ${verb} thrive in this role if you know Kubernetes.\n- Terraform\n`;
    assert.deepEqual(extractJdSkills(jd), EXPECTED, jd);
  }
});

test('"You will thrive here:" does not close the block before it', () => {
  assert.deepEqual(extractJdSkills('What We Require\n- Python\nYou will thrive here:\n- Kubernetes\n- Terraform\n'), EXPECTED);
});

test('a nice-to-have heading without a space after its hashes ends the required block', () => {
  const scan = extractJdSkillsByClass('What We Require\n- Python\n##Ways to stand out from the crowd\n- Kubernetes\n');
  assert.deepEqual(scan.required, ['Python']);
  assert.deepEqual(scan.preferred, ['Kubernetes']);
});

test('a duties heading that starts with "You will" still closes the block', () => {
  assert.deepEqual(extractJdSkills('What We Require\n- Python\nYou will:\n- Ship Terraform modules\n'), ['Python']);
});

// Palantir heads its nice-to-haves "What We Value". Other employers head their
// company values the same way, so it is left unread on purpose.
test('"What We Value" does not turn company values into skills', () => {
  assert.deepEqual(extractJdSkills('What We Value\n\n- Integrity\n- Ownership\n\nWhat We Require\n\n- Python\n'), ['Python']);
  // Right after the requirements, with no blank lines around it, it closes them.
  assert.deepEqual(extractJdSkills('What We Require\n- Python\nWhat We Value\n- Integrity\n- Ownership\n'), ['Python']);
});

test('a posting with duties, requirements and ways to stand out is read in full', () => {
  const scan = extractJdSkillsByClass([
    'Software Engineering Intern',
    '',
    "What you'll be doing:",
    '',
    '- Write Bash scripts for the lab',
    '',
    'What we need to see:',
    '',
    '- Hands-on experience with Python',
    '- Familiarity with Linux',
    '',
    'Ways to stand out from the crowd:',
    '',
    '- Background with Kubernetes',
    '',
    'Benefits',
    '',
    '- Lunch at the Terraform Cafe',
  ].join('\n'));
  assert.deepEqual(scan.required, ['Python', 'Linux']);
  assert.deepEqual(scan.preferred, ['Kubernetes']);
});
