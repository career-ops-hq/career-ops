// A changed bullet under a paired JD heading such as "Skills and
// Qualifications" must be categorized as a skills change even when the bullet
// itself carries no skill keyword.
//
// Run:  node --test tests/role-change-compare-skills-heading.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareDescriptions } from '../lib/role-change-compare.mjs';

test('a change under "Skills and Qualifications" is categorized as a skills change', () => {
  const result = compareDescriptions(
    '## Skills and Qualifications\nExcel, Tableau\n',
    '## Skills and Qualifications\nExcel, Tableau, Power BI\n',
  );
  assert.equal(result.changes.length, 1);
  assert.deepEqual(result.changes[0].categories, ['Skills and qualifications']);
});

test('a change under "Experience and Skills" is categorized like the reversed pairing', () => {
  const result = compareDescriptions(
    '## Experience and Skills\nExcel, Tableau\n',
    '## Experience and Skills\nExcel, Tableau, Power BI\n',
  );
  assert.equal(result.changes.length, 1);
  assert.deepEqual(result.changes[0].categories, ['Required experience', 'Skills and qualifications']);
});

test('a change under "Qualifications and Experience" is categorized as skills and experience', () => {
  const result = compareDescriptions(
    '## Qualifications and Experience\nExcel, Tableau\n',
    '## Qualifications and Experience\nExcel, Tableau, Power BI\n',
  );
  assert.equal(result.changes.length, 1);
  assert.deepEqual(result.changes[0].categories, ['Required experience', 'Skills and qualifications']);
});

test('a change under "Requirements & Experience" is categorized as skills and experience', () => {
  const result = compareDescriptions(
    '## Requirements & Experience\nExcel, Tableau\n',
    '## Requirements & Experience\nExcel, Tableau, Power BI\n',
  );
  assert.equal(result.changes.length, 1);
  assert.deepEqual(result.changes[0].categories, ['Required experience', 'Skills and qualifications']);
});

test('a change under "Experience, Qualifications" is categorized as skills and experience', () => {
  const result = compareDescriptions(
    '## Experience, Qualifications\nExcel, Tableau\n',
    '## Experience, Qualifications\nExcel, Tableau, Power BI\n',
  );
  assert.equal(result.changes.length, 1);
  assert.deepEqual(result.changes[0].categories, ['Required experience', 'Skills and qualifications']);
});

test('a paired heading in a list item does not replace the inherited section', () => {
  const result = compareDescriptions(
    '## Responsibilities\n- Skills and Qualifications\n- Prepare reports\n',
    '## Responsibilities\n- Skills and Qualifications\n- Prepare weekly reports\n',
  );
  assert.equal(result.changes.length, 1);
  assert.deepEqual(result.changes[0].categories, ['Responsibilities']);
});

test('a change under "Skills and Requirement" is categorized as a skills change', () => {
  const result = compareDescriptions(
    '## Skills and Requirement\nExcel, Tableau\n',
    '## Skills and Requirement\nExcel, Tableau, Power BI\n',
  );
  assert.equal(result.changes.length, 1);
  assert.deepEqual(result.changes[0].categories, ['Skills and qualifications']);
});

test('a change under "Requirement and Experience" is categorized as skills and experience', () => {
  const result = compareDescriptions(
    '## Requirement and Experience\nExcel, Tableau\n',
    '## Requirement and Experience\nExcel, Tableau, Power BI\n',
  );
  assert.equal(result.changes.length, 1);
  assert.deepEqual(result.changes[0].categories, ['Required experience', 'Skills and qualifications']);
});

test('a parent list item heading with a nested bullet keeps its section', () => {
  const result = compareDescriptions(
    '- Responsibilities\n  - Excel, Tableau\n',
    '- Responsibilities\n  - Excel, Tableau, Power BI\n',
  );
  assert.equal(result.changes.length, 1);
  assert.deepEqual(result.changes[0].categories, ['Responsibilities']);
});

test('a flat bulleted heading keeps its section for following flat bullets', () => {
  const responsibilities = compareDescriptions(
    '• Responsibilities\n• Prepare reports\n',
    '• Responsibilities\n• Prepare weekly reports\n',
  );
  assert.equal(responsibilities.changes.length, 1);
  assert.deepEqual(responsibilities.changes[0].categories, ['Responsibilities']);

  const skills = compareDescriptions(
    '- Skills\n- Excel\n',
    '- Skills\n- Excel, Power BI\n',
  );
  assert.equal(skills.changes.length, 1);
  assert.deepEqual(skills.changes[0].categories, ['Skills and qualifications']);
});

test('nested bullets under a paired parent list item keep its skills section', () => {
  const result = compareDescriptions(
    '## Responsibilities\n- Skills and Qualifications\n  - Excel, Tableau\n',
    '## Responsibilities\n- Skills and Qualifications\n  - Excel, Tableau, Power BI\n',
  );
  assert.equal(result.changes.length, 1);
  assert.deepEqual(result.changes[0].categories, ['Skills and qualifications']);
});

test('a sibling after a nested paired heading restores the enclosing section', () => {
  const result = compareDescriptions(
    '## Responsibilities\n- Skills and Qualifications\n  - Excel, Tableau\n- Prepare reports\n',
    '## Responsibilities\n- Skills and Qualifications\n  - Excel, Tableau\n- Prepare weekly reports\n',
  );
  assert.equal(result.changes.length, 1);
  assert.deepEqual(result.changes[0].categories, ['Responsibilities']);
});

test('an empty Markdown heading clears the section for following bullets', () => {
  const result = compareDescriptions(
    '## Skills\n- Excel\n## \n- Free lunch.\n',
    '## Skills\n- Excel\n## \n- Free breakfast.\n',
  );
  assert.equal(result.changes.length, 1);
  assert.deepEqual(result.changes[0].categories, ['Other text changes']);
});

test('an ordinary blank line keeps the inherited section', () => {
  const result = compareDescriptions(
    '## Skills\n- Excel\n\n- Free lunch.\n',
    '## Skills\n- Excel\n\n- Free breakfast.\n',
  );
  assert.equal(result.changes.length, 1);
  assert.deepEqual(result.changes[0].categories, ['Skills and qualifications']);
});

test('a numbered-list child under a paired parent list item activates its skills section', () => {
  const result = compareDescriptions(
    '## Responsibilities\n- Skills and Qualifications\n  1. Excel, Tableau\n',
    '## Responsibilities\n- Skills and Qualifications\n  1. Excel, Tableau, Power BI\n',
  );
  assert.equal(result.changes.length, 1);
  assert.deepEqual(result.changes[0].categories, ['Skills and qualifications']);
});

test('a child after a nested single-name heading returns to the paired section', () => {
  const result = compareDescriptions(
    '## Responsibilities\n- Skills and Qualifications\n  - Location\n    - Bengaluru\n  - Excel, Tableau\n',
    '## Responsibilities\n- Skills and Qualifications\n  - Location\n    - Bengaluru\n  - Excel, Tableau, Power BI\n',
  );
  assert.equal(result.changes.length, 1);
  assert.deepEqual(result.changes[0].categories, ['Skills and qualifications']);
});

test('an indented flat bullet heading keeps its section for same-indent peers', () => {
  const result = compareDescriptions(
    '  - Skills\n  - Excel, Tableau\n',
    '  - Skills\n  - Excel, Tableau, Power BI\n',
  );
  assert.equal(result.changes.length, 1);
  assert.deepEqual(result.changes[0].categories, ['Skills and qualifications']);
});

test('a sibling after a nested single-name bullet heading restores the enclosing section', () => {
  const result = compareDescriptions(
    '## Responsibilities\n- Skills\n  - Excel, Tableau\n- Prepare reports\n',
    '## Responsibilities\n- Skills\n  - Excel, Tableau\n- Prepare weekly reports\n',
  );
  assert.equal(result.changes.length, 1);
  assert.deepEqual(result.changes[0].categories, ['Responsibilities']);
});

test('a flat nested single-name heading restores the enclosing section when indentation decreases', () => {
  const result = compareDescriptions(
    '## Responsibilities\n- Skills and Qualifications\n  - Hiring\n    - Location\n    - Paris\n  - Excel, Tableau\n',
    '## Responsibilities\n- Skills and Qualifications\n  - Hiring\n    - Location\n    - Paris\n  - Excel, Tableau, Power BI\n',
  );
  assert.equal(result.changes.length, 1);
  assert.deepEqual(result.changes[0].categories, ['Skills and qualifications']);
});

test('a same-indent peer under a nested single-name heading keeps that section', () => {
  const result = compareDescriptions(
    '## Responsibilities\n- Skills and Qualifications\n  - Hiring\n    - Location\n    - Paris\n  - Excel, Tableau\n',
    '## Responsibilities\n- Skills and Qualifications\n  - Hiring\n    - Location\n    - Paris, France\n  - Excel, Tableau\n',
  );
  assert.equal(result.changes.length, 1);
  assert.deepEqual(result.changes[0].categories, ['Location']);
});

test('a numbered-list heading scopes its nested children to its section', () => {
  const result = compareDescriptions(
    '## Responsibilities\n1. Skills\n   - Excel, Tableau\n',
    '## Responsibilities\n1. Skills\n   - Excel, Tableau, Power BI\n',
  );
  assert.equal(result.changes.length, 1);
  assert.deepEqual(result.changes[0].categories, ['Skills and qualifications']);
});

test('a numbered paired heading scopes its nested children to its section', () => {
  const result = compareDescriptions(
    '## Responsibilities\n1. Skills and Qualifications\n   - Excel, Tableau\n',
    '## Responsibilities\n1. Skills and Qualifications\n   - Excel, Tableau, Power BI\n',
  );
  assert.equal(result.changes.length, 1);
  assert.deepEqual(result.changes[0].categories, ['Skills and qualifications']);
});

test('an ordinary numbered list item keeps the inherited section', () => {
  const result = compareDescriptions(
    '## Responsibilities\n1. Prepare reports\n',
    '## Responsibilities\n1. Prepare weekly reports\n',
  );
  assert.equal(result.changes.length, 1);
  assert.deepEqual(result.changes[0].categories, ['Responsibilities']);
});
