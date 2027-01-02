// Regression: an ATS API rescue reports the same word count it checks against the floor.
// Run: node --test tests/jd-rescue-api-floor-words.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromKnownApi, runRescueChain } from '../batch/jd-rescue.mjs';
import { floorWordCount } from '../lib/jd-parse.mjs';

const fetchJd = async () => ({
  title: 'Senior Engineer',
  text: 'Location: Berlin\nType: Full time\n\nBuild reliable systems and lead reviews across the platform team.',
  header: 'Location: Berlin\nType: Full time',
  ats: 'greenhouse',
});

test('fromKnownApi counts the floor without the ATS header', async () => {
  const candidate = await fromKnownApi('https://example.com/job/1', fetchJd);
  // Title (2) + description (10) = 12; the 5 header words are left out.
  assert.equal(candidate.bodyWords, 12);
  assert.equal(floorWordCount(candidate), 12);
});

test('runRescueChain reports the same count it used for the floor check', async () => {
  const candidate = await fromKnownApi('https://example.com/job/1', fetchJd);
  const result = await runRescueChain([() => candidate], { minWords: 10, strippedWords: 0, thin: true });
  assert.equal(result.found, candidate);
  assert.equal(floorWordCount(result.found), candidate.bodyWords);
});

test('the page comparison counts the whole API text, not only the floor count', async () => {
  const headerWords = Array.from({ length: 30 }, (_, i) => "h" + i).join(' ');
  const bodyWords = Array.from({ length: 90 }, (_, i) => "b" + i).join(' ');
  const candidate = await fromKnownApi('https://example.com/job/1', async () => ({
    title: 'Senior Engineer',
    text: "Location: " + headerWords + "\n\n" + bodyWords,
    header: "Location: " + headerWords,
    ats: 'greenhouse',
  }));
  assert.equal(candidate.bodyWords, 92);
  assert.equal(floorWordCount(candidate), 92);
  const result = await runRescueChain([() => candidate], { minWords: 80, strippedWords: 100, thin: false });
  assert.equal(result.found, candidate);
});
