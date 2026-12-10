import test from 'node:test';
import assert from 'node:assert/strict';
import { extractBlockerType, extractTechMentions } from '../analyze-patterns.mjs';

for (const description of [
  'Requires DBT therapy experience',
  'Trained in DBT and CBT therapy',
  'Experience in dialectical behaviour therapy (DBT)',
  'Training in dialectical behavioral therapy (DBT)',
  'Experience in DBT (Dialectical Behavior Therapy)',
  'Training in DBT (dialectical behavioural therapy)',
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

test('an expanded DBT label leaves the on-site classification intact', () => {
  const description = 'On-site work required. Experience in DBT (Dialectical Behavior Therapy) is essential.';
  assert.equal(extractBlockerType({ description, severity: 'hard' }), 'onsite-requirement');
});

test('lowercase dbt models and uppercase DBT in a data stack still count', () => {
  assert.deepEqual(extractTechMentions('Experience building dbt models in Snowflake'), ['dbt', 'Snowflake']);
  assert.deepEqual(extractTechMentions('Experience with DBT, Python, and Snowflake'), ['dbt', 'Python', 'Snowflake']);
});

test('bare DBT and the data tool expansion still count', () => {
  assert.deepEqual(extractTechMentions('DBT experience'), ['dbt']);
  assert.deepEqual(extractTechMentions('Experience with DBT (data build tool)'), ['dbt']);
});

test('a therapy reference does not suppress a separate dbt tool mention', () => {
  for (const description of [
    'Provide DBT therapy and build dbt models for clinical reporting.',
    'Provide DBT (Dialectical Behavior Therapy) and build dbt models for clinical reporting.',
  ]) {
    assert.deepEqual(extractTechMentions(description), ['dbt'], description);
    assert.equal(extractBlockerType({ description, severity: 'hard' }), 'stack-mismatch');
  }
});
