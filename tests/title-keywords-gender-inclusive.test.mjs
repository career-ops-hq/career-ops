// tests/title-keywords-gender-inclusive.test.mjs — issue #7433.
// A title_filter keyword in the masculine stem must also match French
// gender-inclusive and feminine spellings of the same title.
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
    ['Chargé(e) de projet', true],        // parenthesized inclusive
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
} catch (e) {
  fail(`gender-inclusive tests crashed: ${e?.stack || e}`);
}
