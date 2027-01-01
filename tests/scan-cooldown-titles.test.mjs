// tests/scan-cooldown-titles.test.mjs — re_apply_windows titles match the way
// title_filter.positive does.
//
// buildCooldownFilter() matched `applied_to` roles and `cross_role_bucket`
// words as raw lowercase substrings. A two-letter bucket word held back
// unrelated roles for the whole window ("all_PM_roles" hid "Equipment
// Specialist", "all_AI_roles" hid "Retail Account Manager"), and a board's
// spelling of a role applied to ("Senior\u00a0Software Engineer", "INGENIEUR
// LOGICIEL") slipped past the cooldown. The title filter already folds case,
// accents and spacing and reads a two- or three-letter keyword as a whole
// word; the cooldown now does the same.
//
// Run: node test-all.mjs --only scan-cooldown-titles
import { pass, fail, ROOT } from './helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nscan.mjs — cooldown titles match like the title filter');

const { buildCooldownFilter } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);
const TODAY = '2026-06-15';
const window = (fields) => ({ Acme: { same_role_days: 180, last_apply_date: '2026-06-01', ...fields } });
const skipped = (fields, title) => buildCooldownFilter(window(fields), TODAY)({ company: 'Acme', title }).skip;

function expect(label, fields, title, want) {
  const got = skipped(fields, title);
  if (got === want) pass(label);
  else fail(`${label}: ${JSON.stringify(fields)} on ${JSON.stringify(title)} skip=${got}, want ${want}`);
}

// A short bucket word is a whole word, not part of another one.
for (const [bucket, title] of [
  ['all_PM_roles', 'Equipment Specialist'],
  ['all_PM_roles', 'Business Development Representative'],
  ['all_AI_roles', 'Retail Account Manager'],
  ['all_AI_roles', 'Email Marketing Lead'],
  ['all_AI_roles', 'Training Coordinator'],
]) {
  expect(`${bucket} does not hold back "${title}"`, { cross_role_bucket: bucket }, title, false);
}
for (const [bucket, title] of [
  ['all_PM_roles', 'Senior PM, Payments'],
  ['all_AI_roles', 'AI Engineer'],
  ['all_AI_roles', 'Staff Engineer (AI)'],
  ['all_EM_roles', 'Engineering Manager'],
  ['all_EM_roles', 'EM, Platform'],
  ['all_data_roles', 'Senior Data Scientist'],
  ['all_data_roles', 'Big-Data Engineer'],
]) {
  expect(`${bucket} still holds back "${title}"`, { cross_role_bucket: bucket }, title, true);
}

// A short applied_to role is a whole word too.
expect('applied_to "PM" does not hold back "Equipment Specialist"', { applied_to: ['PM'] }, 'Equipment Specialist', false);
expect('applied_to "PM" still holds back "PM, Growth"', { applied_to: ['PM'] }, 'PM, Growth', true);
expect('applied_to "PM" is a whole word: "TPM" is another role', { applied_to: ['PM'] }, 'Senior TPM', false);
expect('all_ops_roles is a whole word: "DevOps Engineer" is not held back', { cross_role_bucket: 'all_ops_roles' }, 'DevOps Engineer', false);

// A board's spelling of a role applied to is still that role.
for (const title of [
  'Senior\u00a0Software Engineer',
  'Senior  Software  Engineer',
  'SENIOR SOFTWARE ENGINEER',
  'Lead Senior Software Engineer',
]) {
  expect(`applied_to holds back ${JSON.stringify(title)}`, { applied_to: ['Senior Software Engineer'] }, title, true);
}
for (const title of ['INGENIEUR LOGICIEL', 'Inge\u0301nieur Logiciel', 'Ingénieur Logiciel']) {
  expect(`an accented applied_to role holds back ${JSON.stringify(title)}`, { applied_to: ['Ingénieur Logiciel'] }, title, true);
}
expect('applied_to does not hold back another role', { applied_to: ['Senior Software Engineer'] }, 'Staff QA Engineer', false);

// A blank entry matches nothing (as a substring it matched every title), and a
// bucket of generic words matches nothing, as before.
expect('a blank applied_to entry holds back nothing', { applied_to: ['', '   '] }, 'Office Manager', false);
expect('a bucket of generic words holds back nothing', { cross_role_bucket: 'all_roles' }, 'Office Manager', false);

// Compiling the windows up front tolerates a window that is not an object.
try {
  const filter = buildCooldownFilter({ Acme: null, Other: { same_role_days: 180, last_apply_date: '2026-06-01', applied_to: ['Analyst'] } }, TODAY);
  if (filter({ company: 'Other', title: 'Analyst' }).skip === true) pass('a null window beside a valid one still builds the filter');
  else fail('a null window beside a valid one: the valid window no longer applies');
} catch (e) {
  fail(`a null window beside a valid one threw: ${e.message}`);
}
