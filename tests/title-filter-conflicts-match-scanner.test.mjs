// tests/title-filter-conflicts-match-scanner.test.mjs — the conflict check
// must use the same negative matcher and the same keyword folding as
// buildTitleFilter() (title-keywords.mjs).
//
// Two drifts made doctor.mjs miss a real conflict:
//   - a negative with an "unless" exception was compiled with compileKeyword()
//     as one literal string, while the scanner compiles it with
//     compileNegativeKeyword();
//   - entries were folded with foldAccents(lowercase(trim)) only, while the
//     scanner also collapses whitespace runs with foldTitle().
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTitleFilter } from '../title-keywords.mjs';
import { findTitleFilterConflicts } from '../lib/title-filter-conflicts.mjs';

test('a negative with an "unless" exception still vetoes and is reported', () => {
  const filter = {
    positive: ['Staff Engineer', 'Senior Engineer'],
    negative: ['engineer unless senior'],
  };
  // The scanner's own filter: the exception keeps "Senior Engineer",
  // while "Staff Engineer" is vetoed.
  assert.equal(buildTitleFilter(filter)('Staff Engineer'), false);
  assert.equal(buildTitleFilter(filter)('Senior Engineer'), true);

  const { conflicts } = findTitleFilterConflicts(filter);
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].positive, 'staff engineer');
  assert.equal(conflicts[0].negative, 'engineer unless senior');
});

test('the exception term keeps a positive reachable, so no conflict is reported', () => {
  const { conflicts } = findTitleFilterConflicts({
    positive: ['Senior Engineer'],
    negative: ['engineer unless senior'],
  });
  assert.deepEqual(conflicts, []);
});

test('a keyword whose spacing differs is compared the way the scanner folds it', () => {
  const filter = { positive: ['Product  Manager'], negative: ['product manager'] };
  assert.equal(buildTitleFilter(filter)('Product Manager'), false);
  const { conflicts } = findTitleFilterConflicts(filter);
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].positive, 'product manager');
});
