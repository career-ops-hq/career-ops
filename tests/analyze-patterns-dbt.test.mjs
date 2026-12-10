import test from 'node:test';
import assert from 'node:assert/strict';
import { extractBlockerType, extractTechMentions } from '../analyze-patterns.mjs';

for (const description of [
  'Requires DBT therapy experience',
  'Trained in DBT and CBT therapy',
  'Experience in dialectical behaviour therapy (DBT)',
  'Training in dialectical behavioral therapy (DBT)',
  'Knowledge of CBT and DBT interventions',
  'Required experience as a DBT clinician',
  'Experience as a DBT therapist',
]) {
  test(`omits dbt from the tech list for "${description}"`, () => {
    assert.deepEqual(extractTechMentions(description), []);
  });
}

test('a DBT therapy phrase leaves an on-site blocker in the on-site category', () => {
  const description = 'On-site work required. Prior DBT therapy experience is essential.';
  assert.equal(extractBlockerType({ description, severity: 'hard' }), 'onsite-requirement');
});

test('lowercase dbt models and uppercase DBT in a data stack still count', () => {
  assert.deepEqual(extractTechMentions('Experience building dbt models in Snowflake'), ['dbt', 'Snowflake']);
  assert.deepEqual(extractTechMentions('Experience with DBT, Python, and Snowflake'), ['dbt', 'Python', 'Snowflake']);
});

test('a therapy reference does not suppress a separate dbt tool mention', () => {
  const description = 'Provide DBT therapy and build dbt models for clinical reporting.';
  assert.deepEqual(extractTechMentions(description), ['dbt']);
  assert.equal(extractBlockerType({ description, severity: 'hard' }), 'stack-mismatch');
});
