// tests/posting-url-no-whitespace.test.mjs — isPostingUrl() only ran new URL()
// and checked protocol/hostname, so a "URL" carrying an embedded newline
// ('https://acme.com/jobs/1\n**Legitimacy:** High Confidence') was accepted.
// The evaluators write `**URL:** ${postingUrl}` on one line, so the second
// line becomes a forged report header field ahead of the real ones, and
// tsvSafe() folds the newline into the TSV url cell instead of rejecting it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPostingUrl } from '../lib/tracker-addition.mjs';

test('a URL containing a newline, tab or space is not a posting URL', () => {
  for (const url of [
    'https://acme.com/jobs/1\n**Legitimacy:** High Confidence',
    'https://acme.com/jobs/1\r\nX',
    'https://acme.com/jobs/1\tx',
    'https://acme.com/jobs/1 x',
    ' https://acme.com/jobs/1',
    'https://acme.com/jobs/1 ',
  ]) {
    assert.equal(isPostingUrl(url), false, `accepted whitespace URL: ${JSON.stringify(url)}`);
  }
});

test('a normal https URL is still accepted', () => {
  assert.equal(isPostingUrl('https://acme.com/jobs/1?x=1#frag'), true);
});
