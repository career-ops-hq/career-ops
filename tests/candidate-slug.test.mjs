import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { candidateFileSlug } from '../lib/candidate-slug.mjs';

test('candidateFileSlug folds accents and letters NFKD leaves whole', () => {
  assert.equal(candidateFileSlug('José Müller'), 'jose-muller');
  assert.equal(candidateFileSlug('Søren Łukasz'), 'soren-lukasz');
  assert.equal(candidateFileSlug('Nguyễn Văn An'), 'nguyen-van-an');
  assert.equal(candidateFileSlug('Jane Q. Smith'), 'jane-q-smith');
});
test('candidateFileSlug falls back when no Latin letter is left', () => {
  assert.equal(candidateFileSlug('李 雷'), 'candidate');
  assert.equal(candidateFileSlug(''), 'candidate');
  assert.equal(candidateFileSlug(undefined), 'candidate');
});
test('openai-tailor builds the CV file name through candidateFileSlug', () => {
  const src = readFileSync(new URL('../openai-tailor.mjs', import.meta.url), 'utf8');
  // main reads the name from profile.yml into rawName, so the fold is applied
  // there; the helper keeps the "candidate" fallback main had.
  assert.match(src, /const candidateName = candidateFileSlug\(rawName\)/);
});
