// tests/url-key-rippling.test.mjs: a language or "/embed" in front of a Rippling board does
// not make its posting another one.
//
// Run:  node --test tests/url-key-rippling.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { canonicalJobKey, postingUrlRelation } from '../url-key.mjs';

const ID = '47622fd7-7d19-4eaf-a3f2-60c5007512bd';
const at = (path) => `https://ats.rippling.com/${path}`;
const posting = at(`acme/jobs/${ID}`);

test('a language, /embed and /apply are spellings of one posting', () => {
  for (const path of [
    `acme/jobs/${ID}/apply`,
    `en-GB/acme/jobs/${ID}`,
    `embed/acme/jobs/${ID}`,
    `en-GB/embed/acme/jobs/${ID}`,
    `en-GB/acme/jobs/${ID}/apply`,
    `en-GB/embed/acme/jobs/${ID}/apply/`,
  ]) {
    assert.equal(postingUrlRelation(posting, at(path)), 'same', path);
    assert.equal(canonicalJobKey(at(path)), canonicalJobKey(posting), path);
  }
});

test('another board or another id stays another posting', () => {
  for (const path of [
    `other/jobs/${ID}`,
    `en-GB/other/jobs/${ID}`,
    'en-GB/acme/jobs/00000000-7d19-4eaf-a3f2-60c5007512bd',
  ]) {
    assert.equal(postingUrlRelation(posting, at(path)), 'distinct', path);
  }
});

test('a board whose name looks like a language or is "embed" keeps its name', () => {
  for (const board of ['ab-cd', 'embed']) {
    assert.equal(canonicalJobKey(at(`${board}/jobs/${ID}`)), at(`${board}/jobs/${ID}`), board);
  }
});
