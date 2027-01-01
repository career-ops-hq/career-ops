// tests/upskill-known-skills-link-targets.test.mjs — upskill reads a markdown
// link in cv.md by its text, not its target, when it builds the known skills.
//
// "[FraudShield](https://github.com/jane/kafka-terraform-operator)" made Kafka
// and Terraform known skills through the URL alone, so a JD asking for them put
// both under "Excluded (already in cv.md/profile)" instead of listing them as
// gaps. jd-skill-gap and keyword-match already read link text only (#6663,
// #6664) through collapseMarkdownLinks() from verify-cv-facts.mjs.
//
// Run:  node --test tests/upskill-known-skills-link-targets.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const { knownSkillsText, extractSkills } = await import(pathToFileURL(join(ROOT, 'upskill.mjs')).href);

const cv = (projects) => [
  '# Jane Doe', '', '## Projects', '', projects, '', '## Skills', '', '- Python, Go', '',
].join('\n');

const INLINE = cv('- [FraudShield](https://github.com/jane/kafka-terraform-operator) -- fraud detection in Python');

const known = (cvText) => extractSkills(knownSkillsText(cvText, ''));

test('a skill named only in an inline link target is not known', () => {
  const skills = known(INLINE);
  assert.equal(skills.has('Kafka'), false);
  assert.equal(skills.has('Terraform'), false);
  assert.equal(skills.has('Python'), true);
});

test('a skill named only in a reference link definition is not known', () => {
  const skills = known(cv([
    '- [FraudShield][fs] -- fraud detection in Python',
    '',
    '[fs]: https://github.com/jane/kafka-terraform-operator',
  ].join('\n')));
  assert.equal(skills.has('Kafka'), false);
  assert.equal(skills.has('Terraform'), false);
  assert.equal(skills.has('Python'), true);
});

test('bracketed skills with no reference definition still count', () => {
  const skills = known(cv('- Skills: [Python] [SQL] [AWS]'));
  assert.equal(skills.has('SQL'), true);
  assert.equal(skills.has('AWS'), true);
});

test('a line shaped like a link definition that no link uses still counts', () => {
  const skills = known(cv('[Databases]: Postgres\n\n[Streaming]: Kafka'));
  assert.equal(skills.has('Kafka'), true);
});

test('a skill in the link text still counts', () => {
  const skills = known(cv('- [Kafka and Terraform operator](https://github.com/jane/fraudshield) -- fraud detection'));
  assert.equal(skills.has('Kafka'), true);
  assert.equal(skills.has('Terraform'), true);
});

test('upskill --url-text lists a skill named only in a link target as a gap', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'co-upskill-links-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'cv.md'), INLINE);
  writeFileSync(join(root, 'jd.txt'), 'Senior Backend Engineer. Requirements: Python, Kafka and Terraform.\n');
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toUpperCase().startsWith('CAREER_OPS_')) delete env[key];
  env.CAREER_OPS_ROOT = root;
  const r = spawnSync(process.execPath, [join(ROOT, 'upskill.mjs'), '--url-text', join(root, 'jd.txt')], {
    cwd: root, encoding: 'utf-8', env, timeout: 60_000,
  });
  assert.equal(r.status, 0, describeSpawn(r));
  const out = JSON.parse(r.stdout);
  assert.deepEqual(out.gaps.map((g) => g.skill), ['Kafka', 'Terraform']);
  assert.deepEqual(out.excludedAsKnown.map((g) => g.skill), ['Python']);
});
