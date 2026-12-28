// role-matcher.mjs: which pairs of titles are one opening. merge-tracker folds
// a matching pair into one row, so a wrong match loses a requisition and a
// missed one adds a duplicate row (#947).
//
// The narrower rules have their own suites: levels, short acronyms, digit codes,
// sibling qualifiers, seniority abbreviations, pipes and whitespace.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { roleFuzzyMatch, roleTokens } from '../role-matcher.mjs';

const MTS = 'Member of Technical Staff';

const DIFFERENT = [
  ['short acronyms name the team', 'Staff Software Engineer, API', 'Staff Software Engineer, SDK'],
  ['a product area against a dropped acronym', 'Product Manager - Marketplace', 'Product Manager - AI'],
  ['"product" and "manager" alone do not identify an opening', 'Product manager, ai', 'Product manager, ml'],
  ['a specialty suffix on one side (#1881)', 'Senior Analytics Engineer', 'Senior Analytics Engineer, People Analytics'],
  ['a slashed acronym as the only qualifier (#2165)', 'Senior Software Engineer, Infrastructure', 'Senior Software Engineer, Infrastructure (CI/CD)'],
  ['junior on one side (#2009)', 'Junior Product Manager, TeamName', 'Product Manager, TeamName'],
  ['entry level on one side (#2009)', 'Entry Level Data Engineer', 'Data Engineer'],
  ['a shared "Member of Technical Staff" prefix', `${MTS}, Connector Platform`, `${MTS}, Backend Platform`],
  ['the same prefix with one-word suffixes', `${MTS}, Connector`, `${MTS}, Backend`],
  ['"technical" outside that prefix', 'Technical Writer, API Docs', 'Technical Writer, Onboarding Guides'],
  ['one shared word', 'Payments Lead', 'Payments'],
  ['two shared words out of five', `${MTS}, Payments Backend`, `${MTS}, Payments Platform`],
  // "Sênior" once split into "s" and "nior". Every accented title shared "nior".
  ['accented titles with different specialties (#2207)', 'Software Engineer Node.js Sênior', 'Software Engineer Flutter Sênior'],
  ['accented senior and junior (#2207)', 'Engenheiro de Dados Sênior', 'Engenheiro de Dados Júnior'],
  ['accented specialty suffixes (#2207)', 'Ingeniero de Software Sênior, Búsqueda', 'Ingeniero de Software Sênior, Pagos'],
  ['accented junior on one side (#2207)', 'Júnior Product Manager, Marketplace', 'Product Manager, Marketplace'],
];

const SAME = [
  ['a shared short acronym', 'Staff Software Engineer, API', 'Staff Software Engineer, API Platform'],
  ['the same junior level on both sides (#2009)', 'Associate Product Manager, TeamName', 'Associate Product Manager - TeamName'],
  ['a "(Repost)" note', 'Learning Development Designer III', 'Learning Development Designer III (Repost)'],
  ['the same slashed acronym, punctuated differently', 'Senior Software Engineer, Infrastructure (CI/CD)', 'Senior Software Engineer, Infrastructure CI/CD'],
  ['an exact title with almost no tokens', MTS, MTS],
  ['a short "Member of Technical Staff" title, punctuated differently', `${MTS}, Connector`, `${MTS} - Connector`],
  ['"technical" counts toward a repost', 'Senior Technical Recruiter, EMEA', 'Technical Recruiter, EMEA'],
  ['an accent on one side (#2207)', 'Engenheiro de Software Sênior, Pagamentos', 'Engenheiro de Software Senior, Pagamentos'],
  ['accented senior on one side (#2207)', 'Sênior Product Manager, Marketplace', 'Product Manager, Marketplace'],
];

for (const [expected, pairs] of [[false, DIFFERENT], [true, SAME]]) {
  for (const [rule, a, b] of pairs) {
    test(`${expected ? 'one opening' : 'two openings'}: ${rule}`, () => {
      assert.equal(roleFuzzyMatch(a, b), expected, `"${a}" vs "${b}"`);
      assert.equal(roleFuzzyMatch(b, a), expected, `"${b}" vs "${a}"`);
    });
  }
}

test('an accented title has the tokens of its plain spelling (#2207)', () => {
  assert.deepEqual(roleTokens('Software Engineer Node.js Sênior'), ['software', 'engineer', 'node']);
  assert.deepEqual(roleTokens('Software Engineer Node.js Senior'), ['software', 'engineer', 'node']);
});

test('folding accents leaves a separator between two words (#2207)', () => {
  assert.deepEqual(roleTokens('Backend Engineer·Payments'), ['backend', 'engineer', 'payments']);
});
