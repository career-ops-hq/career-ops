import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalize, extractSkills } from '../skill-extract.mjs';
import { classifySkillGaps } from '../jd-skill-gap.mjs';

const cv = (spelling) => `## Skills\n\n- ${spelling}\n`;

test('PySpark canonicalizes to Spark', () => {
  assert.equal(canonicalize('PySpark'), 'Spark');
  assert.equal(canonicalize('pyspark'), 'Spark');
});

test('a CV skills line with PySpark yields Spark', () => {
  const skills = extractSkills('Python, SQL, PySpark, dbt, Databricks');
  assert.ok(skills.has('Spark'));
  assert.ok(!skills.has('PySpark'));
});

test('CV "PySpark" satisfies JD "Spark", and the reverse', () => {
  assert.deepEqual(classifySkillGaps(['Spark'], cv('PySpark')).gap, []);
  assert.deepEqual(classifySkillGaps(['PySpark'], cv('Spark')).gap, []);
});

test('Spark inside PySpark is still bounded: "Sparkle" is not Spark', () => {
  assert.equal(extractSkills('- Sparkle design system').has('Spark'), false);
});
