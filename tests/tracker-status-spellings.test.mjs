// One status, one meaning, in every reader: templates/states.yml is the only list
// of spellings, and a Turkish capital must not hide one of them (#2704).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeStatus } from '../followup-cadence.mjs';
import { foldStatusInput, loadCanonicalStates } from '../tracker-utils.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SPELLINGS = loadCanonicalStates(join(ROOT, 'templates', 'states.yml'))
  .flatMap(({ id, label, aliases }) => [id, label, ...aliases].map((spelling) => [String(spelling), id]));
const CAREER_GO = join(ROOT, 'dashboard', 'internal', 'data', 'career.go');

test('the dashboard matches no status spelling that states.yml lacks', { skip: !existsSync(CAREER_GO) && 'no dashboard/ in this install' }, () => {
  const go = readFileSync(CAREER_GO, 'utf8');
  const start = go.indexOf('func NormalizeStatus');
  assert.notEqual(start, -1);
  const literals = [...go.slice(start, go.indexOf('\nfunc ', start + 1)).matchAll(/(?:s == |Contains\(s, )"([^"]+)"/g)].map((match) => match[1].toLowerCase());
  assert.ok(literals.length > 0, 'found no status literal in NormalizeStatus, so this checks nothing');
  const known = new Set(SPELLINGS.map(([spelling]) => spelling.toLowerCase()));
  assert.deepEqual(literals.filter((literal) => !known.has(literal)), []);
});

test('every spelling resolves as written, in capitals and in Turkish capitals', () => {
  for (const [spelling, id] of SPELLINGS) {
    for (const typed of [spelling, spelling.toUpperCase(), spelling.toLocaleUpperCase('tr')]) assert.equal(normalizeStatus(typed), id, typed);
  }
  for (const [typed, id] of [['TEKLİF', 'offer'], ['DEĞERLENDİRİLDİ', 'evaluated'], ['KABUL EDİLDİ', 'hired'], ['İŞE ALINDI', 'hired']]) {
    assert.equal(normalizeStatus(typed), id, typed);
  }
});

test('only the dot that lowercasing adds is dropped, not a dot or accent the user typed', () => {
  assert.equal(foldStatusInput('KABUL EDİLDİ'), foldStatusInput('kabul edildi'));
  for (const [typed, plain] of [['Żubr', 'Zubr'], ['Ėmė', 'Eme'], ['Ġenerali', 'Generali'], ['Škoda', 'Skoda'], ['Nestlé', 'Nestle']]) {
    assert.notEqual(foldStatusInput(typed), foldStatusInput(plain), typed);
  }
});
