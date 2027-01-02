// tests/sponsor-check-spaced-initials.test.mjs — initials written with or without
// spaces find the same register rows.
//
// "JD Sports" did not offer "J D Sports Fashion PLC" and listed unrelated companies
// instead, because containment compared word by word (#10930).
// Run: node --test tests/sponsor-check-spaced-initials.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRegisterIndex, lookupSponsor, parseRegister } from '../sponsor-check.mjs';

const NAMES = ['J D Sports Fashion PLC', 'AS SPORTS LTD', 'The Sports Consultancy Ltd', 'JPMorgan Chase Bank, National Association', 'Morgan Group Associates Ltd', 'Morgan & Morgan Ltd', 'Morgan JP X Ltd', 'A.G. Barr PLC'];
const csv = ['Organisation Name,Town/City,County,Type & Rating,Route',
  ...NAMES.map((name) => `${JSON.stringify(name)},London,,Worker (A rating),Skilled Worker`)].join('\n');
const index = buildRegisterIndex(parseRegister(csv).organisations);
const look = (query) => lookupSponsor(index, query);

test('the row that opens with the query comes first, whatever the spacing', () => {
  for (const [query, name] of [
    ['JD Sports', 'J D Sports Fashion PLC'],
    ['J D Sports', 'J D Sports Fashion PLC'],
    ['JD Sports Ltd', 'J D Sports Fashion PLC'],
    ['JP Morgan', 'JPMorgan Chase Bank, National Association'],
    ['J.P. Morgan', 'JPMorgan Chase Bank, National Association'],
    ['JPMorgan', 'JPMorgan Chase Bank, National Association'],
  ]) {
    const result = look(query);
    assert.equal(result.verdict, 'ambiguous', query);
    assert.equal(result.candidates[0]?.name, name, query);
    assert.equal(result.candidates[0].relation, 'register-name-is-longer', query);
  }
});

test('the words have to end where a word of the register name ends', () => {
  for (const query of ['JD Sport', 'JP Morgans']) {
    assert.deepEqual(look(query).candidates.filter(({ name }) => name.startsWith('J')), [], query);
  }
});

test('a name equal once the spaces are gone is still a match', () => {
  assert.equal(look('AG Barr').verdict, 'licensed');
});

test('a row that lacks a filler word of the query is labelled so', () => {
  const row = look('JD Sports Consulting').candidates.find(({ name }) => name === 'J D Sports Fashion PLC');
  assert.equal(row?.relation, 'register-name-lacks-a-filler-word');
});
