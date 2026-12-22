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

test('an abbreviation that ends a sentence still ends it when a new sentence follows', () => {
  assert.equal(measure('I moved to the U.S. I relocated in 2019.').sentences, 2);
  assert.equal(measure('I moved to the U.S. He stayed.').sentences, 2);
  assert.equal(measure('We met on 5th St. Then we left.').sentences, 2);
  assert.equal(measure('I met Martin Luther King Jr. He spoke well.').sentences, 2);
  // a name after the abbreviation is still one sentence
  assert.equal(measure('I served in the U.S. Army for four years.').sentences, 1);
  assert.equal(measure('I visited St. Louis last year.').sentences, 1);
});

test('the measurements version moves with the rules, so an older profile is not reused', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { loadProfile, PROFILE_VERSION } = await import('../writing-profile.mjs');
  assert.ok(PROFILE_VERSION >= 2);
  const root = mkdtempSync(join(tmpdir(), 'wp-ver-'));
  mkdirSync(join(root, 'data'));
  const { staleProfile } = await import('../writing-profile.mjs');
  assert.equal(staleProfile(root), false);
  writeFileSync(join(root, 'data', 'writing-profile.json'), JSON.stringify({ version: 1, sample_count: 3 }));
  assert.equal(loadProfile(root), null);
  assert.equal(staleProfile(root), true);
  writeFileSync(join(root, 'data', 'writing-profile.json'), JSON.stringify({ version: PROFILE_VERSION, sample_count: 3 }));
  assert.equal(loadProfile(root).sample_count, 3);
  assert.equal(staleProfile(root), false);
  // A profile from a NEWER version is not stale: rebuilding would downgrade it.
  const { newerProfile } = await import('../writing-profile.mjs');
  writeFileSync(join(root, 'data', 'writing-profile.json'), JSON.stringify({ version: PROFILE_VERSION + 1, sample_count: 3 }));
  assert.equal(loadProfile(root), null);
  assert.equal(staleProfile(root), false);
  assert.equal(newerProfile(root), true);
  writeFileSync(join(root, 'data', 'writing-profile.json'), JSON.stringify({ version: 1, sample_count: 3 }));
  assert.equal(newerProfile(root), false);
});

test('a decimal-comma figure is one word, a comma list stays separate', () => {
  // Costs, 2,50, EUR
  assert.equal(measure('Costs 2,50 EUR.').words, 3);
  // Der, Preis, ist, 1234,56, EUR, hoch
  assert.equal(measure('Der Preis ist 1234,56 EUR hoch.').words, 6);
  // a comma list without spaces is not a decimal figure: I, scored, 3, 4, 5, overall, today
  assert.equal(measure('I scored 3,4,5 overall today.').words, 7);
  // a single fraction digit stays two words, as before
  assert.equal(measure('Costs 1.250,50 EUR and 1,2 here.').words, 7);
});

test('adjacent decimals joined by a comma are separate words, grouped figures stay one', () => {
  // I, grew, 3.5, 4.5, and, more, things, here, ok
  assert.equal(measure('I grew 3.5,4.5 and more things here. ok').words, 9);
  assert.equal(measure('Costs 1,250,000 and 3.5 and 100,000.50 here.').words, 7);
  assert.equal(measure('Costs 1.250,50 EUR and 1,2 here.').words, 7);
  assert.equal(measure('Version 1.2.3 shipped to 4,000 users in 3.5 weeks.').words, 9);
});
