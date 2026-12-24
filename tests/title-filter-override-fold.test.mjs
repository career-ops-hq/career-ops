// tests/title-filter-override-fold.test.mjs — a per-company positive_extra
// keyword folds a title the way title_filter.positive does: case, accents and
// whitespace runs (#4458, #5161).

import { pass, fail } from './helpers.mjs';
import { buildTitleFilter } from '../title-keywords.mjs';
import { buildTitleFilterOverrides, buildTitleFilterWithOverrides } from '../scan.mjs';

console.log('\ntitle filter overrides — positive_extra folds like title_filter.positive');

const KEYWORDS = ['Program Coordinator', 'Técnico de Producción'];
const overrides = buildTitleFilterOverrides([{ companies: ['example-college'], positive_extra: KEYWORDS }]);
const withExtra = buildTitleFilterWithOverrides({ positive: ['Engineer'], negative: ['Intern'] }, overrides);
const positiveFilter = buildTitleFilter({ positive: KEYWORDS });

const titles = [
  ['Program Coordinator', 'plain'],
  ['Program\u00a0Coordinator', 'no-break space'],
  ['Program  Coordinator', 'doubled space'],
  ['TECNICO DE PRODUCCION', 'uppercase without accents'],
  ['Te\u0301cnico de Produccio\u0301n', 'decomposed accents'],
];
for (const [title, label] of titles) {
  if (!positiveFilter(title)) fail(`baseline: title_filter.positive should match the ${label} title`);
  else if (withExtra(title, 'example-college')) pass(`positive_extra matches the ${label} title, as title_filter.positive does`);
  else fail(`positive_extra missed the ${label} title that title_filter.positive matches: ${JSON.stringify(title)}`);
}

// A keyword written with a no-break space or accents in portals.yml still matches.
const writtenOddly = buildTitleFilterWithOverrides(
  { positive: ['Engineer'] },
  buildTitleFilterOverrides([{ companies: ['example-college'], positive_extra: ['Program\u00a0Coordinator', 'PRODUCCIÓN'] }]),
);
if (writtenOddly('Program Coordinator', 'example-college') && writtenOddly('Tecnico de produccion', 'example-college')) {
  pass('positive_extra folds the keyword as written in portals.yml');
} else {
  fail('positive_extra did not fold a keyword written with a no-break space or accents');
}

// `word:`/`stem:` prefixes and AND-groups fold too (compilePositiveKeyword).
const extraOnly = (keyword) => buildTitleFilterWithOverrides(
  { positive: ['zzzz-no-match'] },
  buildTitleFilterOverrides([{ companies: ['example-college'], positive_extra: [keyword] }]),
);
for (const [keyword, title] of [
  ['word:Técnico', 'TECNICO DE PRODUCCION'],
  ['stem:Técnic', 'TECNICOS DE PRODUCCION'],
  ['Program Coordinator + Remote', 'Remote Program\u00a0Coordinator'],
]) {
  const same = extraOnly(keyword)(title, 'example-college') === buildTitleFilter({ positive: [keyword] })(title);
  if (same && extraOnly(keyword)(title, 'example-college')) pass(`positive_extra ${JSON.stringify(keyword)} matches ${JSON.stringify(title)}, as title_filter.positive does`);
  else fail(`positive_extra ${JSON.stringify(keyword)} disagrees with title_filter.positive on ${JSON.stringify(title)}`);
}

// A short keyword that is all letters once folded ("Té" -> "te") gets the
// acronym word-boundary rule, exactly as it does in title_filter.positive.
const short = extraOnly('Té');
const shortGlobal = buildTitleFilter({ positive: ['Té'] });
if (short('Te Lead', 'example-college') === shortGlobal('Te Lead') && short('Team Lead', 'example-college') === shortGlobal('Team Lead')) {
  pass('a short accented positive_extra keyword is anchored like title_filter.positive');
} else {
  fail('a short accented positive_extra keyword is anchored differently from title_filter.positive');
}
if (short('Te Lead', 'example-college') === true && short('Team Lead', 'example-college') === false) {
  pass('a short accented positive_extra keyword matches "Te Lead" as a word and not inside "Team Lead"');
} else {
  fail(`a short accented positive_extra keyword: "Te Lead"=${short('Te Lead', 'example-college')} (want true), "Team Lead"=${short('Team Lead', 'example-college')} (want false)`);
}

// Unchanged: other companies get no extra net, and a global negative still vetoes.
if (!withExtra('Program\u00a0Coordinator', 'other-co')) pass('positive_extra stays scoped to its companies');
else fail('positive_extra leaked to a company that is not listed');
if (!withExtra('Program\u00a0Coordinator Intern', 'example-college')) pass('a global negative still vetoes a folded positive_extra match');
else fail('a global negative did not veto a folded positive_extra match');
