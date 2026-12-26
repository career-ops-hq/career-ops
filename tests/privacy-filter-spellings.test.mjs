// The contact redaction finds the candidate's name and phone however Unicode
// spells them, and a hyphenated name no longer stops the run. A value it misses
// is sent to the hosted model although the profile asked for it to be redacted.
// Run: node --test tests/privacy-filter-spellings.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { PLACEHOLDERS, anonymizeContext, redactCandidatePII, restoreCandidatePII } from '../utils/privacy-filter.mjs';

const profile = (fields) => `candidate:\n${Object.entries(fields)
  .map(([key, value]) => `  ${key}: ${JSON.stringify(value)}`).join('\n')}\nprivacy:\n  redact_contact_info: true\n`;
const redactName = (fullName, text) => redactCandidatePII(text, profile({ full_name: fullName }));

test('a name is found with composed, decomposed or missing accents', () => {
  const name = 'Jos\u00e9 Garc\u00eda';
  for (const text of [name, name.normalize('NFD'), name.toUpperCase().normalize('NFD'), 'Jose Garcia']) {
    assert.equal(redactName(name, `CV of ${text}, Madrid`), `CV of ${PLACEHOLDERS.name}, Madrid`, JSON.stringify(text));
    assert.equal(redactName('Jose Garcia', text), PLACEHOLDERS.name, JSON.stringify(text));
  }
  assert.equal(redactName('\u0141ukasz \u017bak', 'Lukasz Zak'), PLACEHOLDERS.name);
  assert.equal(redactName('\uae40\ubbfc\uc900', '\uae40\ubbfc\uc900'.normalize('NFD')), PLACEHOLDERS.name);
});

test('a name is found with a typographic apostrophe or hyphen', () => {
  assert.equal(redactName("Siobh\u00e1n O'Brien", 'Siobh\u00e1n O\u2019Brien'), PLACEHOLDERS.name);
  assert.equal(redactName('Jean-Luc Picard', 'Jean\u2011Luc Picard'), PLACEHOLDERS.name);
});

test('a hyphenated name does not stop the run', () => {
  assert.equal(redactName('Jean-Luc Picard', 'Jean-Luc Picard, captain'), `${PLACEHOLDERS.name}, captain`);
  const ctx = { cv: '# Anna Smith-Jones', profile: profile({ full_name: 'Anna Smith-Jones' }), profileMode: '' };
  assert.equal(anonymizeContext(ctx).cv, `# ${PLACEHOLDERS.name}`);
  assert.equal(restoreCandidatePII(PLACEHOLDERS.name, ctx.profile), 'Anna Smith-Jones');
});

test('a phone number is found with the dashes and separators an editor writes', () => {
  const phone = profile({ phone: '+1 555 123 4567' });
  for (const text of [
    '+1 555-123-4567', '+1 555\u2011123\u20114567', '+1 555\u2013123\u20134567', '555/123/4567',
    '555\u00b7123\u00b74567', '+1\u00a0(555)\u00a0123\u20114567',
  ]) assert.equal(redactCandidatePII(`Tel: ${text}.`, phone), `Tel: ${PLACEHOLDERS.phone}.`, JSON.stringify(text));
});

test('text around a match and other people keep their characters', () => {
  const cv = `R\u00e9sum\u00e9 \u{1F600} \u2013 ${'Jos\u00e9 Garc\u00eda'.normalize('NFD')} \u2013 l\u2019\u00e9quipe \u201cZ\u00fcrich\u201d`;
  assert.equal(redactName('Jos\u00e9 Garc\u00eda', cv), `R\u00e9sum\u00e9 \u{1F600} \u2013 ${PLACEHOLDERS.name} \u2013 l\u2019\u00e9quipe \u201cZ\u00fcrich\u201d`);
  assert.equal(redactName('Jos\u00e9 Garc\u00eda', 'Jos\u00e9 Garc\u00edas'), 'Jos\u00e9 Garc\u00edas');
  // A vowel sign after the name makes it another word.
  assert.equal(redactName('\u0930\u093e\u092e', '\u0930\u093e\u092e\u093e'), '\u0930\u093e\u092e\u093e');
  assert.equal(redactCandidatePII('2015\u20132019, order 5551234567890', profile({ phone: '+1 555 123 4567' })), '2015\u20132019, order 5551234567890');
});

test('characters that show nothing neither hide a value nor count as a name', () => {
  // A soft hyphen, a grapheme joiner, a zero-width space, a joiner, a direction mark, a variation
  // selector and a byte order mark.
  for (const hidden of ['\u00ad', '\u034f', '\u200b', '\u200d', '\u200e', '\ufe0f', '\ufeff']) {
    const label = `U+${hidden.codePointAt(0).toString(16)}`;
    assert.equal(redactName('Jane Doe', `CV of Jane Doe${hidden}, Leeds`), `CV of ${PLACEHOLDERS.name}${hidden}, Leeds`, label);
    // As the only separator, from the next word or between the two names.
    assert.equal(redactName('Jane Doe', `CTO${hidden}Jane Doe${hidden}Leeds`), `CTO${hidden}${PLACEHOLDERS.name}${hidden}Leeds`, label);
    assert.equal(redactName('Jane Doe', `Jane${hidden}Doe`), PLACEHOLDERS.name, label);
    assert.equal(redactName(`Jane${hidden} Doe`, 'Jane Doe'), PLACEHOLDERS.name, label);
    // In the profile's name, inside a word or as the only separator.
    assert.equal(redactName(`Ja${hidden}ne Doe`, 'Jane Doe'), PLACEHOLDERS.name, label);
    assert.equal(redactName(`Jane${hidden}Doe`, 'Jane Doe'), PLACEHOLDERS.name, label);
    assert.equal(redactName('Jane Doe', `Ja${hidden}ne Doe`), PLACEHOLDERS.name, label);
    assert.equal(redactCandidatePII(`+1 555${hidden}123 4567`, profile({ phone: '+1 555 123 4567' })), PLACEHOLDERS.phone, label);
  }
  // Such a name has nothing to look for; it used to match between any two characters.
  assert.equal(redactName('\u200b\u200b\u200b', 'Tel: 555.'), 'Tel: 555.');
});
