import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalize, extractSkills } from '../skill-extract.mjs';
import { classifySkillGaps, extractJdSkills } from '../jd-skill-gap.mjs';

const jd = (line) => `## Requirements\n- ${line}\n`;

test('a spaced framework name resolves to the same skill as the dotted one', () => {
  for (const [text, skill] of [
    ['Next JS', 'Next.js'],
    ['Node JS', 'Node.js'],
    ['React JS', 'React'],
    ['Vue JS', 'Vue.js'],
    ['Vue 3', 'Vue.js'],
  ]) {
    assert.deepEqual([...extractSkills(text)], [skill], text);
  }
});

test('a hyphenated or spaced spelling of Hugging Face and MLOps is one skill', () => {
  assert.deepEqual([...extractSkills('Hugging-Face')], ['Hugging Face']);
  assert.deepEqual([...extractSkills('ML Ops, ML-Ops')], ['MLOps']);
  assert.equal(canonicalize('ml ops'), 'MLOps');
  assert.equal(canonicalize('hugging-face'), 'Hugging Face');
});

test('a token does not match across a line break', () => {
  assert.deepEqual([...extractSkills('Product\nMarketing')], []);
  assert.deepEqual([...extractSkills('Next\nJS')], []);
  assert.deepEqual([...extractSkills('Next  JS')], ['Next.js']);
});

test('Scikit Learn with a space is the same skill as scikit-learn', () => {
  assert.deepEqual([...extractSkills('Scikit Learn')], ['scikit-learn']);
  assert.deepEqual([...extractSkills('scikit-learn')], ['scikit-learn']);
  assert.equal(canonicalize('Scikit Learn'), 'scikit-learn');
  assert.equal(canonicalize('scikit learn'), 'scikit-learn');
});

test('the fused PowerBI spelling is the same skill as Power BI', () => {
  assert.deepEqual([...extractSkills('PowerBI')], ['Power BI']);
  assert.deepEqual([...extractSkills('Power BI')], ['Power BI']);
  assert.equal(canonicalize('PowerBI'), 'Power BI');
  assert.equal(canonicalize('powerbi'), 'Power BI');
});

test('doubled whitespace in a spelling variant still canonicalizes', () => {
  assert.equal(canonicalize('Next  JS'), 'Next.js');
  assert.equal(canonicalize('Hugging  Face'), 'Hugging Face');
});

test('a doubled space inside a posting still reads the skill', () => {
  assert.deepEqual([...extractSkills('Next  JS')], ['Next.js']);
  assert.deepEqual([...extractSkills('5 years of Hugging  Face and Power  BI')], ['Hugging Face', 'Power BI']);
  assert.deepEqual([...extractSkills('Next\tJS')], ['Next.js']);
  assert.deepEqual(extractJdSkills(jd('Experience with Next  JS and ML  Ops')), ['Next  JS', 'ML  Ops']);
});

test('ASP.NET is its own skill and does not become .NET', () => {
  assert.deepEqual([...extractSkills('ASP.NET Core')], ['ASP.NET']);
  assert.deepEqual([...extractSkills('.NET 8')], ['.NET']);
});

test('words that only contain "vue" are not the framework', () => {
  assert.equal(extractSkills('Avenue, review, Vuelta, revue').size, 0);
});

test('jd-skill-gap keeps a spaced framework name whole', () => {
  assert.deepEqual(extractJdSkills(jd('Experience with Next JS and Node JS')), ['Next JS', 'Node JS']);
});

test('jd-skill-gap keeps a hyphenated known skill whole instead of two fragments', () => {
  assert.deepEqual(extractJdSkills(jd('Hugging-Face and ML-Ops')), ['Hugging-Face', 'ML-Ops']);
  assert.deepEqual(extractJdSkills(jd('Six-Sigma and PMI-ACP')), ['Six-Sigma', 'PMI-ACP']);
});

test('hyphenated prose words that are not skills are still split as before', () => {
  assert.deepEqual(extractJdSkills(jd('Full-Stack and Cross-Functional work')), ['Full', 'Stack', 'Cross', 'Functional']);
});

test('a CV that writes the dotted or fused spelling covers the spaced JD spelling', () => {
  const skills = extractJdSkills(jd('Next JS, Node JS, Hugging-Face, ML Ops, Vue'));
  const r = classifySkillGaps(skills, '# Skills\nNext.js, Node.js, Hugging Face, MLOps, Vue.js\n');
  assert.deepEqual(r.gap, []);
  assert.equal(r.existing.length, 5);
});

test('a CV that writes Six Sigma and PMI ACP covers the hyphenated JD spelling', () => {
  const skills = extractJdSkills(jd('Six-Sigma, PMI-ACP'));
  assert.deepEqual(classifySkillGaps(skills, '# Skills\nSix Sigma, PMI ACP\n').gap, []);
});

test('a missing skill is still a gap under the new spellings', () => {
  const skills = extractJdSkills(jd('Next JS, ML Ops'));
  assert.deepEqual(classifySkillGaps(skills, '# Skills\nPython\n').gap.sort(), ['ML Ops', 'Next JS']);
});

test('a bare Vue is a skill, the French noun "vue" is not', () => {
  for (const text of ['Experience with Vue and React', 'Skills: Vue, Nuxt', 'Vue 3', "D\u00e9veloppement d'applications Vue en production", 'Vue en dev', 'exp\u00e9rience de Vue 3', 'applications en Vue']) {
    assert.ok(extractSkills(text).has('Vue.js'), text);
  }
  for (const text of ['une vue d ensemble', "Vue d'ensemble des projets", 'vue sur la mer', "Une vue d\u2019ensemble du produit", 'une vue en plong\u00e9e', 'point de vue technique', 'une vue claire', 'Une bonne vue technique des projets']) {
    assert.ok(!extractSkills(text).has('Vue.js'), text);
  }
});

test('classifySkillGaps: a French CV line "applications Vue en production" covers a Vue JD', () => {
  const skills = extractJdSkills(jd('Vue'));
  const r = classifySkillGaps(skills, '## Experience\nDéveloppement d’applications Vue en production.\n');
  assert.deepEqual(r.gap, []);
});
