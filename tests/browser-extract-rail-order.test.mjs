import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jdFailure, normalizeJd, landedPageFailure } from '../browser-extract.mjs';

const url = 'https://example.com/jobs/12345';

for (const banner of ['Job Expired', 'This job is no longer available.']) {
  test(`header closure before a related-job rail remains terminal: ${banner}`, () => {
    const result = normalizeJd({
      text: 'Staff Engineer\nSimilar jobs\nOther role',
      bodyText: `${banner}\nStaff Engineer\nSimilar jobs\nOther role`,
    }, url);
    assert.equal(jdFailure(result, 12000)?.code, 'unavailable');
  });
  test(`closure inside a related-job rail remains retryable: ${banner}`, () => {
    const result = normalizeJd({
      text: `Staff Engineer\nSimilar jobs\n${banner}`,
      bodyText: `Staff Engineer\nSimilar jobs\n${banner}`,
    }, url);
    assert.equal(jdFailure(result, 12000)?.code, 'empty_text');
  });
}

test('landed-page closure keeps the header ahead of the excerpt rail', () => {
  const result = normalizeJd({
    text: 'Similar jobs\nOther role',
    bodyText: 'This job is no longer available.\nSimilar jobs\nOther role',
  }, 'https://example.com/careers');
  assert.equal(landedPageFailure(url, result, 200)?.code, 'unavailable');
});

test('text-only extraction still recognizes closure without a body sample', () => {
  assert.equal(jdFailure({ url, text: 'Job Expired' }, 12000)?.code, 'unavailable');
});
