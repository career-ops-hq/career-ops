import test from 'node:test';
import assert from 'node:assert/strict';
import { extractBlockerType, extractTechMentions, parseMachineSummary } from '../analyze-patterns.mjs';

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

test('a wrapped clinical name from a hard stop leaves the on-site blocker intact', () => {
  const summary = parseMachineSummary([
    '## Machine Summary',
    '',
    '```yaml',
    'hard_stops:',
    '  - |-',
    '    On-site work required. Dialectical',
    '    Behavior Therapy (DBT)',
    '```',
  ].join('\n'));
  const [description] = summary.hard_stops;
  assert.match(description, /Dialectical\nBehavior/);
  assert.deepEqual(extractTechMentions(description), []);
  assert.equal(extractBlockerType({ description, severity: 'hard' }), 'onsite-requirement');
});

test('omits dbt when the clinical expansion after it wraps', () => {
  assert.deepEqual(extractTechMentions('Experience in DBT (Dialectical\r\nBehaviour Therapy)'), []);
});

test('keeps dbt next to a clinical dataset name when the phrase describes building models', () => {
  const description = 'On-site work required. Must build dbt therapy outcome models';
  assert.deepEqual(extractTechMentions(description), ['dbt']);
  assert.equal(extractBlockerType({ description, severity: 'hard' }), 'stack-mismatch');
});

test('the model context stays within the same phrase', () => {
  assert.deepEqual(extractTechMentions('Requires DBT therapy outcome models'), []);
  assert.deepEqual(extractTechMentions('Build DBT therapy skills and models for client work'), []);
});

test('a line break just inside the parentheses still reads as the clinical name', () => {
  for (const description of [
    'On-site work required. DBT (\nDialectical Behavior Therapy)',
    'On-site work required. Dialectical Behavior Therapy (\nDBT)',
  ]) {
    assert.deepEqual(extractTechMentions(description), []);
    assert.equal(extractBlockerType({ description, severity: 'hard' }), 'onsite-requirement');
  }
});

test('a "based on models" clause is not a model being built', () => {
  const description = 'On-site work required. Develop DBT interventions based on models of emotional regulation.';
  assert.deepEqual(extractTechMentions(description), []);
  assert.equal(extractBlockerType({ description, severity: 'hard' }), 'onsite-requirement');
});

test('a line break between DBT and the clinical word still reads as therapy', () => {
  const description = 'On-site work required. Prior DBT\ntherapy experience.';
  assert.deepEqual(extractTechMentions(description), []);
  assert.equal(extractBlockerType({ description, severity: 'hard' }), 'onsite-requirement');
});

test('a wrapped model-building phrase still counts dbt as the data tool', () => {
  for (const description of [
    'On-site work required. Must build dbt\ntherapy outcome models',
    'On-site work required. Must build\ndbt therapy\noutcome models',
  ]) {
    assert.deepEqual(extractTechMentions(description), ['dbt']);
    assert.equal(extractBlockerType({ description, severity: 'hard' }), 'stack-mismatch');
  }
});
