// tests/title-keywords-gender-inclusive.test.mjs — issue #7433.
// A title_filter keyword in the masculine stem must also match French
// gender-inclusive and feminine spellings of the same title, without
// collapsing ordinary nouns (e.g. musée) into false positives.
import { pass, fail, ROOT } from './helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\ntitle-keywords — gender inclusive (FR)');

try {
  const mod = await import(pathToFileURL(join(ROOT, 'title-keywords.mjs')).href);

  // Use the real pipeline: buildTitleFilter folds and compiles the keyword the
  // same way the scanner does.
  const filter = mod.buildTitleFilter({ positive: ['Chargé de projet'] });

  const cases = [
    // [title, shouldMatch]
    ['Chargé de projet', true],
    ['Chargé de projets', true],          // plural
    ['Chargé·e de projets', true],        // interpunct inclusive
    ['Chargé·es de projets', true],       // interpunct inclusive plural
    ['Chargé(e) de projet', true],        // parenthesized inclusive
    ['Chargé(e)s de projet', true],       // parenthesized inclusive plural
    ['Chargée de projets', true],         // feminine
    ['Chargées de projets', true],        // feminine plural
    ['Chargé de projet senior', true],    // suffix
    ['Directeur des ventes', false],      // unrelated
    ['Chargé de mission', false],         // different noun
  ];

  let passCount = 0;
  for (const [title, shouldMatch] of cases) {
    const got = filter(title);
    if (got === shouldMatch) {
      passCount++;
      pass(`"${title}" -> ${got}`);
    } else {
      fail(`"${title}" -> ${got}, expected ${shouldMatch}`);
    }
  }

  if (passCount === cases.length) pass('all gender-inclusive cases match as expected');
  else fail(`${passCount}/${cases.length} cases passed`);

  // The inclusive keyword spelling also works through the real pipeline.
  const inclFilter = mod.buildTitleFilter({ positive: ['Chargé·e de projets'] });
  if (inclFilter('Chargé de projets')) {
    pass('inclusive keyword spelling matches the plain stem title');
  } else {
    fail('inclusive keyword should match plain stem title');
  }

  // Regression: a negative "musée" must NOT collapse to "muse" and start
  // matching the "muse" inside "amusement" (review finding 2).
  const negMuseum = mod.buildTitleFilter({ negative: ['musée'] });
  if (negMuseum('Responsable de parc d\'amusement') === true) {
    pass('negative "musée" does not collapse and reject "amusement"');
  } else {
    fail('negative "musée" must not match inside "amusement"');
  }
  if (negMuseum('Directeur du musée') === false) {
    pass('negative "musée" still rejects the real word');
  } else {
    fail('negative "musée" should reject "musée" itself');
  }

  // NFC/NFD equivalence (review finding 1): NFD title must match.
  const nfdTitle = 'Charge\u0301e de projet'; // NFD form of "Chargée"
  if (filter(nfdTitle)) {
    pass('NFD title matches the same gender form');
  } else {
    fail(`NFD title should match, got ${filter(nfdTitle)}`);
  }

  // Prefixed matcher (word:) also accepts the inclusive marker (finding 3).
  const wordFilter = mod.buildTitleFilter({ positive: ['word:chargé de projet'] });
  if (wordFilter('Chargé·e de projet')) {
    pass('word: prefixed matcher accepts the inclusive marker');
  } else {
    fail('word: prefixed matcher must accept "Chargé·e"');
  }

  // A keyword that collapses to empty after marker removal must not match
  // everything (review finding 4): a negative "(e)" must not reject all titles.
  const emptyNeg = mod.buildTitleFilter({ negative: ['(e)'] });
  if (emptyNeg('Software Engineer') === true) {
    pass('a marker-only keyword "(e)" no longer rejects every title');
  } else {
    fail('marker-only "(e)" must not reject unrelated titles');
  }

  // Unrelated interpunct separators must be left intact (review round 3):
  // "Engineering·Sales" must keep matching the negative "word:sales".
  const salesNeg = mod.buildTitleFilter({ negative: ['word:sales'] });
  if (salesNeg('Engineering·Sales') === false) {
    pass('interpunct separator "Engineering·Sales" keeps the boundary matcher working');
  } else {
    fail('"Engineering·Sales" must still be rejected by negative word:sales');
  }

  // Prefixed content-filter keywords also strip gender markers (review round 3):
  // word:charge(e) should match the stripped description "charge" (content
  // matching is lowercase-substring with no accent folding by design, so the
  // keyword is accent-free). Exercise the content-filter entrypoint
  // (compileContentKeyword) directly, not buildTitleFilter, so recurrence of
  // the content-path failure is detected (review round 4).
  const contentWord = mod.compileContentKeyword('word:charge(e)');
  const contentStem = mod.compileContentKeyword('stem:charge(e)');
  const foldedDesc = mod.foldContentText('Chargé(e) de projet');
  if (contentWord(foldedDesc) && contentStem(foldedDesc)) {
    pass('content-filter word:/stem: keywords strip the marker and match');
  } else {
    fail('content-filter word:/stem:charge(e) must match "Chargé(e) de projet"');
  }

  // A marker before a hyphenated term must be preserved (review round 4):
  // "Responsable·e-commerce" keeps the "e-commerce" boundary so a negative
  // word:e-commerce still rejects it.
  const ecommerceNeg = mod.buildTitleFilter({ negative: ['word:e-commerce'] });
  if (ecommerceNeg('Responsable·e-commerce') === false) {
    pass('"·e-commerce" is preserved and still rejected by negative word:e-commerce');
  } else {
    fail('"Responsable·e-commerce" must still be rejected by negative word:e-commerce');
  }

  // A content keyword that collapses to empty must not match everything
  // (review round 5): compileContentKeyword('(e)') must reject all descriptions.
  const emptyContent = mod.compileContentKeyword('(e)');
  if (emptyContent('Software Engineer description') === false) {
    pass('compileContentKeyword("(e)") no longer matches every description');
  } else {
    fail('compileContentKeyword("(e)") must not match unrelated descriptions');
  }
} catch (e) {
  fail(`gender-inclusive tests crashed: ${e?.stack || e}`);
}
