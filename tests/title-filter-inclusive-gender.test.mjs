// tests/title-filter-inclusive-gender.test.mjs — a title keyword must match the
// inclusive and feminine spellings of the same role (#7433).
//
// `title_filter` matches a keyword as a substring, so "Chargé de projet" caught
// the plural ("Chargé de projets", a suffix) and nothing else. In Quebec and
// France employers write titles in the inclusive form, so a correctly
// configured filter silently dropped most of that market: the postings were
// counted as `filtered_title`, the same counter as a genuinely irrelevant
// title, and nothing in the run summary pointed at the cause. The same
// convention exists in Spanish (Coordinador/a), Portuguese (Gestor(a)) and
// German (Projektleiter:in, Projektleiter*in).
//
// Two separate spellings are covered here:
//   - inclusive markers, which are orthography and nothing else (·e, (e), /a,
//     :in, *in, (m/w/d)): stripped from BOTH the keyword and the title;
//   - feminine endings, which are a different word form (Chargé/Chargée,
//     Directeur/Directrice, Vendeur/Vendeuse): allowed on the keyword side, so
//     a keyword written in the masculine form reaches the feminine posting.
//
// Run:  node --test tests/title-filter-inclusive-gender.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTitleFilter, compileKeyword, foldTitleFilterText, stripInclusiveMarkers } from '../title-keywords.mjs';

const matches = (positive, title, negative = []) =>
  buildTitleFilter({ positive, negative })(title);

test('#7433: the five French spellings of one title all match', () => {
  const positive = ['Chargé de projet'];
  for (const title of [
    'Chargé de projet',
    'Chargé de projets',
    'Chargé·e de projets',
    'Chargé(e) de projet',
    'Chargée de projets',
  ]) {
    assert.equal(matches(positive, title), true, title);
  }
});

test('a keyword written in the inclusive form matches the plain title', () => {
  assert.equal(matches(['Chargé·e de projet'], 'Chargé de projet'), true);
  assert.equal(matches(['Chargé(e) de projet'], 'Chargée de projets'), true);
  assert.equal(matches(['Projektleiter:in'], 'Projektleiter Software'), true);
  assert.equal(matches(['Coordinador/a'], 'Coordinador de producción'), true);
});

test('German inclusive markers, with and without a paren', () => {
  for (const title of [
    'Projektleiter:in',
    'Projektleiter*in',
    'Projektleiter (m/w/d)',
    'Projektleiterin',
  ]) {
    assert.equal(matches(['Projektleiter'], title), true, title);
  }
});

test('Spanish and Portuguese gendered forms', () => {
  assert.equal(matches(['Coordinador'], 'Coordinadora de producción'), true);
  assert.equal(matches(['Coordinador/a'], 'Coordinadora de producción'), true);
  assert.equal(matches(['Gestor'], 'Gestor(a) de tráfego'), true);
  assert.equal(matches(['Gestor'], 'Gestora de tráfego'), true);
  assert.equal(matches(['Analista'], 'Analista de calidad'), true);
});

test('the regular French feminine pairs', () => {
  const pairs = [
    ['Directeur financier', 'Directrice financière'],
    ['Vendeur', 'Vendeuse de produits'],
    ['Infirmier', 'Infirmière diplômée'],
    ['Auteur', 'Auteure du rapport'],
    ['Curieux', 'Curieuse de tout'],
    ['Sportif', 'Sportive accomplie'],
    ['Animateur', 'Animatrice de communauté'],
    ['Employé', 'Employée polyvalente'],
    ['Chargé', 'Chargée de mission'],
  ];
  for (const [keyword, title] of pairs) {
    assert.equal(matches([keyword], title), true, `${keyword} -> ${title}`);
  }
});

test('a negative entry vetoes the feminine form too', () => {
  assert.equal(matches(['Commercial'], 'Vendeuse de produits', ['Vendeur']), false);
  assert.equal(matches(['Chargé de projet'], 'Chargée de projets', ['stagiaire']), true);
});

test('the inclusive marker is stripped inside an AND-group and an unless clause', () => {
  assert.equal(matches(['Chargé·e + projet'], 'Chargée de projets'), true);
  // `unless` is a negative-side clause, and it keeps its contract there: the
  // entry vetoes the feminine form too, and lifts the veto on its exception.
  const negative = ['Chargé de projet unless stagiaire'];
  assert.equal(matches(['Chargé'], 'Chargée de projets', negative), false);
  assert.equal(matches(['Chargé'], 'Chargée de projet stagiaire', negative), true);
});

test('no new reach: a feminine rule does not invent a different word', () => {
  assert.equal(matches(['Ingénieur'], 'Ingénierie logicielle'), false);
  assert.equal(matches(['Directeur'], 'Direction générale'), false);
  assert.equal(matches(['Vendeur'], 'Vendeuse'), true);
});

test('plain English keywords behave exactly as before', () => {
  assert.equal(matches(['Product Manager'], 'Senior Product Manager'), true);
  assert.equal(matches(['Product Manager'], 'Product Owner'), false);
  assert.equal(matches(['Product Manager'], 'Product Manager, Platform', ['intern']), true);
  assert.equal(matches(['engineer'], 'Engineering Manager'), true);
  assert.equal(matches(['.NET'], 'Senior .NET Developer'), true);
  assert.equal(matches(['L&D'], 'L&D Partner'), true);
});

test('a keyword that is only an inclusive marker folds away instead of matching', () => {
  // An entry that folds to nothing is dropped by normalizeKeywords, the same
  // way a blank keyword always has been, so it cannot match every title by
  // accident and cannot veto one either.
  assert.equal(stripInclusiveMarkers('·e').trim(), '');
  assert.equal(stripInclusiveMarkers('(m/w/d)').trim(), '');
  assert.equal(matches(['·e', 'Chargé'], 'Chargée de projets'), true);
  assert.equal(matches(['Chargé', '(m/w/d)'], 'Product Manager'), false);
});

test('#10390 review: the plural inclusive marker `·e·s` is one marker', () => {
  // `Chargé·e·s` is `Chargé·e` plus a plural `·s`. Stripping only `·e` left the
  // `·s` in the folded title, so the positive `Chargé de projet` matched
  // `Chargé·e de projets` and missed `Chargé·e·s de projets`.
  assert.equal(matches(['Chargé de projet'], 'Chargé·e·s de projets'), true);
  assert.equal(matches(['Directeur financier'], 'Directeur·rice·s financiers'), true);
});

test('#10390 review: a prefixed keyword reaches the feminine forms', () => {
  // `word:` and `stem:` returned before the feminine variants were built, so
  // `word:Directeur` rejected "Directrice financière" that a bare `Directeur`
  // matched. The boundary the prefix asks for still applies to every form.
  assert.equal(matches(['word:Directeur'], 'Directrice financière'), true);
  assert.equal(matches(['stem:Directeur'], 'Directrice financière'), true);
  assert.equal(matches(['word:Directeur'], 'Directeur financier'), true);
  // The plural is a LONGER word, and `word:` keeps rejecting it: that is the
  // whole difference between `word:` and `stem:` ("agent, and nothing longer"
  // vs "a word that starts with agent"), and it is why `stem:agent` exists.
  assert.equal(matches(['word:Directeur'], 'Directeurs financiers'), false);
  assert.equal(matches(['stem:Directeur'], 'Directeurs financiers'), true);
});

// ── Review round: the shapes the first cut got wrong ─────────────────
test('a slash marker needs a word in front of it, so I/O keeps its second half', () => {
  assert.equal(stripInclusiveMarkers(foldTitleFilterText('I/O')), 'i/o');
  assert.equal(matches(['I/O'], 'Software Engineer'), false);
  assert.equal(matches(['I/O'], 'I/O Engineer'), true);
  assert.equal(matches(['Coordinador/a'], 'Coordinador de producción'), true);
});

test('a word: or stem: prefix survives the marker stripping', () => {
  assert.equal(foldTitleFilterText('stem:in'), 'stem:in');
  assert.equal(foldTitleFilterText('word:in'), 'word:in');
  // The prefix still means what it means: a whole word, not a word start.
  assert.equal(matches(['word:in'], 'International Partnerships Manager'), false);
  assert.equal(matches(['stem:in'], 'International Partnerships Manager'), true);
});

test('a positive list that folds away matches nothing instead of everything', () => {
  assert.equal(matches(['·e'], 'Chargé de projet'), false);
  assert.equal(matches(['(m/w/d)'], 'Projektleiter'), false);
  assert.equal(matches(['·e', 'Chargé'], 'Chargée de projets'), true);
});

test('a derived feminine form is bounded, so chief does not veto achievement', () => {
  assert.equal(matches(['Analyst'], 'Achievement Analyst', ['chief']), true);
  assert.equal(matches(['Analyst'], 'Chief of Staff, Analyst', ['chief']), false);
  assert.equal(matches(['Analyst'], 'Leave Analyst', ['leaf']), true);
  assert.equal(matches(['Sportif'], 'Sportive accomplie'), true);
});

test('auteur reaches auteure as well as autrice', () => {
  assert.equal(matches(['Auteur'], 'Auteure du rapport'), true);
  assert.equal(matches(['Auteur'], 'Autrice du rapport'), true);
});

test('the domain filter does not grow feminine forms', () => {
  assert.equal(compileKeyword('word:directeur', { feminine: false })('directrice financiere'), false);
  assert.equal(compileKeyword('word:directeur', { feminine: true })('directrice financiere'), true);
});
