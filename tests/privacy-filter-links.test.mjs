// A link in the CV still works after the contact redaction and its restore: only
// the part that names the person is replaced. "https://github.com/jane/tool" used
// to come back in the tailored CV as "github.com/candidatetool".
// Run: node --test tests/privacy-filter-links.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { redactCandidatePII, restoreCandidatePII } from '../utils/privacy-filter.mjs';

const profile = (fields) => `candidate:\n${Object.entries(fields)
  .map(([key, value]) => `  ${key}: ${JSON.stringify(value)}`).join('\n')}\n`;
// The spellings config/profile.example.yml shows, and the same links with a scheme.
const BARE = profile({
  linkedin: 'linkedin.com/in/janesmith', github: 'github.com/janesmith',
  portfolio_url: 'https://janesmith.dev', twitter: 'https://x.com/janesmith',
});
const SCHEME = profile({
  linkedin: 'https://www.linkedin.com/in/janesmith/', github: 'https://github.com/janesmith',
  portfolio_url: 'https://janesmith.dev/', twitter: 'https://twitter.com/janesmith',
});

test('a link comes back as it was written, and its path stays apart from the placeholder', () => {
  for (const [text, sent] of [
    ['[LinkedIn](https://linkedin.com/in/janesmith)', '[LinkedIn](https://linkedin.com/in/candidate)'],
    ['<a href="https://www.linkedin.com/in/janesmith/">in</a>', '<a href="https://www.linkedin.com/in/candidate/">in</a>'],
    ['[tool](https://github.com/janesmith/tool)', '[tool](https://github.com/candidate/tool)'],
    ['https://github.com/janesmith/tool/blob/main/README.md', 'https://github.com/candidate/tool/blob/main/README.md'],
    ['https://janesmith.dev/blog?page=2#top', 'https://candidate.example/blog?page=2#top'],
    ['https://blog.janesmith.dev/post', 'https://blog.candidate.example/post'],
    ['http://janesmith.dev.', 'http://candidate.example.'],
    ['hello@janesmith.dev', 'hello@candidate.example'],
    // Both hosts of an X profile are known, and each stays itself.
    ['https://twitter.com/janesmith/status/123', 'https://twitter.com/candidate/status/123'],
    ['https://www.x.com/janesmith', 'https://www.x.com/candidate'],
  ]) {
    for (const [label, prof] of [['bare', BARE], ['scheme', SCHEME]]) {
      assert.equal(redactCandidatePII(text, prof), sent, `${label}: ${text}`);
      assert.equal(restoreCandidatePII(sent, prof), text, `${label}: ${sent}`);
    }
  }
});

test('a placeholder with no scheme gets the configured URL', () => {
  // The model may write the address alone where the CV had a full link.
  assert.equal(restoreCandidatePII('<a href="candidate.example">', BARE), '<a href="https://janesmith.dev">');
  assert.equal(restoreCandidatePII('github.com/candidate/tool', SCHEME), 'https://github.com/janesmith/tool');
  assert.equal(restoreCandidatePII('github.com/candidate/tool', BARE), 'github.com/janesmith/tool');
});

test('a query that names the person is hidden and comes back', () => {
  const prof = profile({ portfolio_url: 'https://scholar.example/citations?user=janesmith' });
  const text = 'Papers: https://scholar.example/citations?user=janesmith.';
  assert.equal(redactCandidatePII(text, prof), 'Papers: https://candidate.example.');
  assert.equal(restoreCandidatePII('Papers: https://candidate.example.', prof), text);
  // The slash before the query is part of the address.
  const slash = profile({ portfolio_url: 'https://profiles.example/jane/?view=full' });
  for (const url of ['https://profiles.example/jane/?view=full', '[me](https://profiles.example/jane/?view=full)']) {
    assert.equal(restoreCandidatePII(redactCandidatePII(url, slash), slash), url);
  }
});

test('an X link configured as a portfolio does not take the twitter placeholder', () => {
  const prof = profile({ portfolio: 'https://x.com/janes_shop', twitter: 'https://x.com/janesmith' });
  const text = 'https://x.com/janes_shop and https://x.com/janesmith';
  assert.equal(redactCandidatePII(text, prof), 'https://candidate-portfolio.example and https://x.com/candidate');
  assert.equal(restoreCandidatePII(redactCandidatePII(text, prof), prof), text);
  // The other host of the shop link has its own placeholder, so it comes back too.
  const other = 'https://twitter.com/janes_shop and https://twitter.com/janesmith';
  assert.equal(redactCandidatePII(other, prof), 'https://candidate-alt-portfolio.example and https://twitter.com/candidate');
  assert.equal(restoreCandidatePII(redactCandidatePII(other, prof), prof), other);
});
