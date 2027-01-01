// tests/location-filter-accents.test.mjs — location_filter must ignore accents
// on BOTH sides of the comparison, as title_filter already does.
//
// kariyer.net prints "İstanbul" and Lever boards print "Istanbul", so a config
// with one spelling silently lost the postings written with the other, and a
// `block` entry let them through. "ı", "ł" and "ø" have no combining mark to
// strip, so NFD alone does not cover them; the title filter had that gap too.
//
// Run:  node --test tests/location-filter-accents.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLocationFilter } from '../scan.mjs';
import { buildTitleFilter } from '../title-keywords.mjs';

// Two spellings of one place. Each is tried as the keyword against the other.
const SAME_PLACE = [
  ['Istanbul', 'İstanbul'],
  ['Istanbul', 'İSTANBUL'],
  ['Izmir', 'İzmir'],
  ['Diyarbakır', 'DİYARBAKIR'],
  ['Eskisehir', 'Eskişehir'],
  ['Türkiye', 'TÜRKİYE'],
  ['Turkey', 'Türkiye'],
  ['Turkey', 'TÜRKİYE'],
  ['Sao Paulo', 'São Paulo'],
  ['Malaga', 'Málaga'],
  ['Bogota', 'Bogotá'],
  ['Montreal', 'Montréal'],
  ['Lodz', 'Łódź'],
  ['Wroclaw', 'Wrocław'],
  ['Tromso', 'Tromsø'],
  ['Malmo', 'Malmö'],
  ['Giessen', 'Gießen'],
  ['Iasi', 'Iași'],
  ['Da Nang', 'Đà Nẵng'],
  ['Αθηνα', 'Αθήνα'],
  ['Montr\u00e9al', 'Montre\u0301al'],
];

for (const [a, b] of SAME_PLACE) {
  for (const [keyword, location] of [[a, b], [b, a]]) {
    test(`"${keyword}" names "${location}" in every tier`, () => {
      const elsewhere = ['Neverland'];
      assert.equal(buildLocationFilter({ allow: [keyword] })(location), true, 'allow');
      assert.equal(buildLocationFilter({ allow: [keyword] })(`${location}, Region (Hybrid)`), true, 'allow, inside a longer location');
      assert.equal(buildLocationFilter({ allow: elsewhere, always_allow: [keyword] })(location), true, 'always_allow');
      assert.equal(buildLocationFilter({ block: [keyword] })(location), false, 'block');
      assert.equal(buildLocationFilter({ block_hard: [keyword] })(location), false, 'block_hard');
    });
  }
}

test('exact: ignores accents and still compares the whole location', () => {
  const f = buildLocationFilter({ allow: ['exact:Istanbul'] });
  assert.equal(f('İstanbul'), true);
  assert.equal(f('İstanbul, Türkiye'), false);
});

test('a Workday URL without accents satisfies an accented keyword', () => {
  const f = buildLocationFilter({ allow: ['İzmir'] });
  assert.equal(f('2 Locations', 'https://acme.wd3.myworkdayjobs.com/careers/job/Izmir-Turkey/Engineer_R1'), true);
});

test('folding keeps whole-word matching', () => {
  assert.equal(buildLocationFilter({ allow: ['Van'] })('Vantaa'), false);
  assert.equal(buildLocationFilter({ allow: ['cafe'] })('Caféteria'), false);
  assert.equal(buildLocationFilter({ allow: ['al,'] })('Montréal, Quebec'), false);
});

test('voiced and unvoiced kana stay apart', () => {
  assert.equal(buildLocationFilter({ allow: ['ナコ'] })('ナゴヤ'), false);
  assert.equal(buildLocationFilter({ allow: ['ナゴヤ'] })('ナゴヤ市'), true);
});

test('a keyword of combining marks alone matches nothing', () => {
  assert.equal(buildLocationFilter({ allow: ['\u0301'] })('Paris'), false);
  assert.equal(buildLocationFilter({ block: ['\u0301'] })('Paris'), true);
});

test('two-letter codes are not folded', () => {
  // "Ål" is a town in Norway, not the USPS code for Alabama.
  const us = buildLocationFilter({ always_allow: ['United States'], block: ['Norway'] });
  assert.equal(us('Ål, Norway'), false);
  assert.equal(us('Norway, Ål'), false);
  assert.equal(us('Mobile, AL'), true);
  assert.equal(buildLocationFilter({ allow: ['IN'] })('İn Between'), false);
});

test('a generic Remote entry does not admit another country\'s accented city', () => {
  // The city table of the home-country check lists "wroclaw" and "kobenhavn".
  const f = buildLocationFilter({ allow: ['Remote', 'Germany'] });
  assert.equal(f('Remote - Wrocław'), false);
  assert.equal(f('Remote - København'), false);
  assert.equal(f('Remote - Deutschland'), true);
});

test('a generic remote entry is recognized in its decomposed spelling', () => {
  for (const form of ['NFC', 'NFD']) {
    const f = buildLocationFilter({ allow: ['Télétravail'.normalize(form), 'Germany'] });
    assert.equal(f('Télétravail - Poland'), false, form);
    assert.equal(f('Télétravail'), true, form);
  }
});

test('workplace_policy reads an onsite location without its accents', () => {
  const f = buildLocationFilter({
    allow: ['Lodz'],
    workplace_policy: { onsite_locations: ['Lodz'], remote_countries: ['Poland'] },
  });
  assert.equal(f('Łódź, Poland', '', 'Engineer', { workplaceType: 'onsite' }), true);
});

test('title_filter matches letters that have no combining mark', () => {
  for (const [keyword, title] of [
    ['Yazılım', 'YAZILIM MÜHENDİSİ'],
    ['yazilim', 'Yazılım Mühendisi'],
    ['Satış', 'SATIŞ UZMANI'],
    ['Główny', 'GLOWNY KSIEGOWY'],
    ['Laerer', 'Lærer'],
    ['Sjukskoterska', 'Sjuksköterska'],
  ]) {
    assert.equal(buildTitleFilter({ positive: [keyword] })(title), true, `${keyword} / ${title}`);
  }
  assert.equal(buildTitleFilter({ positive: [], negative: ['Kıdemli'] })('KIDEMLİ YAZILIM UZMANI'), false);
});
