// The company and role keys that find duplicates, in scripts other than Latin.
// Keys that kept only a-z were empty for these names, so different companies
// looked the same (#2429) and one role never matched itself (#2781).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { roleFuzzyMatch, roleTokens } from '../role-matcher.mjs';
import { normalizeCompany } from '../tracker-utils.mjs';

test('company keys are distinct in every script, and marks inside a word count', () => {
  const names = ['アクメ株式会社', 'グロベックス合同会社', 'Яндекс', '北京字节跳动', 'कंपनी', 'कपनी', 'क', 'का'];
  const keys = names.map(normalizeCompany);
  assert.ok(keys.every(Boolean), keys.join(', '));
  assert.equal(new Set(keys).size, names.length, keys.join(', '));
});

test('an unknown company has an empty key, and width and punctuation do not count', () => {
  // The cross-channel guard (#1596) relies on the empty key of a `?` row.
  assert.deepEqual(['?', '—'].map(normalizeCompany), ['', '']);
  assert.equal(normalizeCompany('ＡＣＭＥ'), normalizeCompany('ACME'));
  assert.deepEqual(['Acme Inc.', 'ACME, INC'].map(normalizeCompany), ['acmeinc', 'acmeinc']);
});

test('a role matches itself with other punctuation, and no other role, in Latin and Cyrillic', () => {
  for (const [a, b, same] of [
    ['Backend Engineer, Payments', 'Backend Engineer (Payments)', true],
    ['Бэкенд-разработчик, платежи', 'Бэкенд-разработчик (платежи)', true],
    ['Backend Engineer', 'Data Scientist', false],
    ['Бэкенд-разработчик', 'Аналитик данных', false],
  ]) assert.equal(roleFuzzyMatch(a, b), same, `${a} / ${b}`);
});

test('role words keep the marks that change them, and drop Latin accents (#2209)', () => {
  const key = (title) => roleTokens(title).join(' ');
  for (const title of ['Бэкенд-разработчик', 'सॉफ्टवेयर इंजीनियर']) assert.notEqual(key(title), '', title);
  assert.notEqual(key('कंपनी'), key('कपनी'));
  assert.notEqual(key('Йогурт'), key('Иогурт'));
  assert.equal(key('Sênior Backend Engineer'), key('Senior Backend Engineer'));
});
