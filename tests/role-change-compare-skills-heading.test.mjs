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

test('a paired heading in a list item does not replace the inherited section', () => {
  const result = compareDescriptions(
    '## Responsibilities\n- Skills and Qualifications\n- Prepare reports\n',
    '## Responsibilities\n- Skills and Qualifications\n- Prepare weekly reports\n',
  );
  assert.equal(result.changes.length, 1);
  assert.deepEqual(result.changes[0].categories, ['Responsibilities']);
});
