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
