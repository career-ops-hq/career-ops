// tests/shortlist-report-skip.test.mjs — shortlist.mjs drops roles whose
// evaluation report decided Skip, because rescore's formula cannot see the
// report's hard stops (travel, location, missing must-haves).
//
// Run:  node --test tests/shortlist-report-skip.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reportSkipped } from '../shortlist.mjs';

test('reportSkipped matches Skip in any case and ignores other decisions', () => {
  assert.equal(reportSkipped({ final_decision: 'Skip' }), true);
  assert.equal(reportSkipped({ final_decision: 'SKIP' }), true);
  assert.equal(reportSkipped({ final_decision: ' skip ' }), true);
  assert.equal(reportSkipped({ final_decision: 'Apply' }), false);
  assert.equal(reportSkipped({ final_decision: 'Research first' }), false);
  assert.equal(reportSkipped({ final_decision: null }), false);
  assert.equal(reportSkipped(undefined), false);
});
