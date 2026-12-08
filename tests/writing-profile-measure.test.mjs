// writing-profile.mjs measure(): abbreviations, figures and the pronoun "I".
// Run: node --test tests/writing-profile-measure.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { measure } from '../writing-profile.mjs';

test('a period after a title, initials or e.g. does not end a sentence', () => {
  assert.equal(measure('I worked with Dr. Smith at Acme. Then I moved on.').sentences, 2);
  assert.equal(measure('I served in the U.S. Army for four years. Then I left.').sentences, 2);
  assert.equal(measure('Mr. Lee asked about St. Louis. I answered.').sentences, 2);
  assert.equal(measure('I led a team (e.g. Alpha). Then I left.').sentences, 2);
  assert.equal(measure('I met Prof. Ada Lovelace vs. Mr. Babbage. Then it ended.').sentences, 2);
});

test('a month abbreviation before a year does not end a sentence', () => {
  const m = measure('In Jan. 2023, I joined Acme. Then I left in Mar. 2024. See Fig. 3 for details.');
  assert.equal(m.sentences, 3);
});

test('real sentence ends are still found', () => {
  assert.equal(measure('I use tools (e.g. Python) daily. I said no. Then I left.').sentences, 3);
  assert.equal(measure('We hired Dr. Ng. She started in May. It went well.').sentences, 3);
});

test('a figure with a decimal point or thousands commas is one word', () => {
  const m = measure('I grew revenue to $1,250,000 in 3.5 years. It worked.');
  assert.equal(m.words, 10);
  assert.equal(m.sentences, 2);
});

test('the letter I inside I/O, I.T., I-9 or AI/ML is not first person', () => {
  assert.equal(measure('I/O performance and I.T. support, A/B tests, I-9 form, AI/ML work.').firstPersonPer100, 0);
  // 4 pronouns in 10 words
  assert.equal(measure("I built it. I'm proud. I’ve shipped. I think so.").firstPersonPer100, 40);
});
