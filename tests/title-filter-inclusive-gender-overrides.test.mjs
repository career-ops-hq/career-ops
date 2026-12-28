// tests/title-filter-inclusive-gender-overrides.test.mjs — the inclusive and
// feminine rule has to hold on every path that matches a title keyword, not
// only on the global `title_filter` (#7433).
//
// There are three more places in scan.mjs that compile a positive keyword and
// fold the title themselves: a company's `title_filter_overrides.positive_extra`,
// the `by_title_keyword` scoping that reads back which positive matched, and the
// override wrapper's own title fold. They existed because each one learned
// folding separately (accents in #4458, whitespace in #5161), and a rule that
// lands in one of them and not the others is the drift title-keywords.mjs was
// extracted to end: a posting matches the global filter and then misses the
// company's extra list, or the reverse.
//
// Run:  node --test tests/title-filter-inclusive-gender-overrides.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTitleFilterOverrides,
  buildTitleFilterWithOverrides,
  matchedTitleKeywords,
} from '../scan.mjs';

const overridesFor = (companies, extra) =>
  buildTitleFilterOverrides([{ companies, positive_extra: extra }]);

test('a company positive_extra keyword reaches the feminine title', () => {
  const filter = buildTitleFilterWithOverrides(
    { positive: ['Chargé de projet'] },
    overridesFor(['gestev'], ['Chargé·e de projet']),
  );
  assert.equal(filter('Chargée de projets, événements', 'gestev'), true);
  assert.equal(filter('Coordonnatrice', 'gestev'), false);
});

test('a company positive_extra keyword reaches the plain title too', () => {
  const filter = buildTitleFilterWithOverrides(
    { positive: ['Analista'] },
    overridesFor(['acme'], ['Projektleiter:in']),
  );
  assert.equal(filter('Projektleiter Software', 'acme'), true);
  assert.equal(filter('Projektleiterin Software', 'acme'), true);
  assert.equal(filter('Softwareentwickler', 'acme'), false);
});

test('matchedTitleKeywords reports the keyword that matched a feminine title', () => {
  assert.deepEqual(
    matchedTitleKeywords('Chargée de projets', { positive: ['Chargé de projet'] }),
    ['Chargé de projet'],
  );
  assert.deepEqual(
    matchedTitleKeywords('Projektleiter*in', { positive: ['Projektleiter'] }),
    ['Projektleiter'],
  );
  assert.deepEqual(
    matchedTitleKeywords('Coordinadora de producción', { positive: ['Coordinador/a'] }),
    ['Coordinador/a'],
  );
});

test('a company with no override entry behaves exactly as before', () => {
  const filter = buildTitleFilterWithOverrides(
    { positive: ['Chargé de projet'] },
    overridesFor(['gestev'], ['Chargé·e de projet']),
  );
  assert.equal(filter('Chargée de projets', 'other-co'), true);
  assert.equal(filter('Product Manager', 'other-co'), false);
});
