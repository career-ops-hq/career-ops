// tests/content-filter-rules.test.mjs — content_filter (#734): the keywords a
// description must and must not contain, and by_title_keyword (#1636), which sets
// other rules for the jobs a given title keyword matched. Prefixes and traits:
// tests/content-filter-word-prefix.test.mjs, tests/content-filter-traits.test.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildContentFilter, matchedTitleKeywords } from '../scan.mjs';

test('no content_filter lets every description through', () => {
  const filter = buildContentFilter(null);
  assert.equal(filter('any description'), true);
  assert.equal(filter(''), true);
});

test('a negative keyword rejects, and a positive one is required', () => {
  const filter = buildContentFilter({ positive: ['Rust'], negative: ['php'] });
  assert.equal(filter('We write everything in RUST'), true);
  assert.equal(filter('A Python and Go team'), false);
  assert.equal(filter('We build in PHP and Rust'), false);
});

test('a missing, blank or non-string description passes', () => {
  const filter = buildContentFilter({ positive: ['rust'], negative: ['php'] });
  for (const description of ['', '   ', undefined, null, 42]) {
    assert.equal(filter(description), true, String(description));
  }
});

test('with only negative keywords, everything else passes', () => {
  const filter = buildContentFilter({ negative: ['wordpress'] });
  assert.equal(filter('Modern TypeScript stack'), true);
  assert.equal(filter('WordPress maintenance'), false);
});

test('matchedTitleKeywords returns the positive keywords a title matched', () => {
  const titleFilter = { positive: ['AI Engineer', 'Instructional Designer'] };
  assert.deepEqual(matchedTitleKeywords('Senior AI Engineer', titleFilter), ['AI Engineer']);
  assert.deepEqual(matchedTitleKeywords('Instructional Designer II', titleFilter), ['Instructional Designer']);
  assert.deepEqual(matchedTitleKeywords('HR Coordinator', titleFilter), []);
});

test('by_title_keyword applies to the jobs its keyword matched and no others', () => {
  const filter = buildContentFilter({
    negative: ['wordpress'],
    by_title_keyword: { 'AI Engineer': { positive: ['gpt', 'llm'] } },
  });
  assert.equal(filter('Fine-tune LLM pipelines with GPT-4', ['AI Engineer']), true);
  assert.equal(filter('Build internal tools, no ML involved', ['AI Engineer']), false);
  assert.equal(filter('Designs onboarding curricula', ['Instructional Designer']), true);
  assert.equal(filter('WordPress plugin maintenance', ['Instructional Designer']), false);
});

test('a by_title_keyword written as a list is ignored', () => {
  const filter = buildContentFilter({ positive: ['rust'], by_title_keyword: ['not', 'an', 'object'] });
  // Read as a map, a list would have the keys "0", "1" and "2".
  for (const keyword of ['AI Engineer', '0']) {
    assert.equal(filter('We write everything in Rust', [keyword]), true, keyword);
    assert.equal(filter('A Python and Go team', [keyword]), false, keyword);
  }
});
