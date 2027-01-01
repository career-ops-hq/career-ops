// tests/states-fr-aliases.test.mjs — French status spellings resolve through
// templates/states.yml, the way the Spanish and Turkish ones do.
//
// career-ops ships a French mode set (modes/fr/), whose README lexicon renders
// Interview as "Entretien". Without the aliases below, a tracker row written
// with a French status word was reported as non-canonical by verify-pipeline
// and normalize-statuses could not fix it: the fix it suggested mapped nothing,
// so a French tracker stayed stuck on words nobody could normalize.
//
// foldStatusInput() keeps accents (it is NFKC, never NFD — see tracker-utils),
// so the accented and accent-free spellings are both listed.
import { pass, fail, ROOT } from './helpers.mjs';
import assert from 'node:assert';
import { join } from 'node:path';
import { loadCanonicalStates, resolveCanonicalState } from '../tracker-utils.mjs';

const ok = (name, fn) => { try { fn(); pass(name); } catch (e) { fail(`${name} — ${e.message}`); } };

console.log('\nstates.yml — French status aliases');

// [spelling, canonical label]. Accented form first, then the accent-free one a
// keyboard without dead keys produces.
const ALIASES = [
  ['évalué', 'Evaluated'], ['évaluée', 'Evaluated'], ['evalue', 'Evaluated'], ['evaluee', 'Evaluated'],
  ['postulé', 'Applied'], ['postulée', 'Applied'], ['postule', 'Applied'], ['postulee', 'Applied'],
  ['candidature envoyée', 'Applied'], ['candidature envoyee', 'Applied'],
  ['répondu', 'Responded'], ['repondu', 'Responded'],
  ['test technique', 'Assessment'],
  ['entretien', 'Interview'],
  ['offre', 'Offer'],
  ['refusé', 'Rejected'], ['refusée', 'Rejected'], ['refuse', 'Rejected'], ['refusee', 'Rejected'],
  ['rejeté', 'Rejected'], ['rejetée', 'Rejected'], ['rejete', 'Rejected'], ['rejetee', 'Rejected'],
  ['abandonné', 'Discarded'], ['abandonnée', 'Discarded'], ['abandonne', 'Discarded'], ['abandonnee', 'Discarded'],
  ['ne pas postuler', 'SKIP'],
  ['embauché', 'Hired'], ['embauchée', 'Hired'], ['embauche', 'Hired'], ['embauchee', 'Hired'],
];

const states = loadCanonicalStates(join(ROOT, 'templates', 'states.yml'));

ok('every French spelling resolves to its canonical state', () => {
  for (const [text, label] of ALIASES) {
    assert.strictEqual(resolveCanonicalState(text, states), label, `"${text}"`);
  }
  // A capitalised row is what a user actually writes, and bold is what
  // AGENTS.md forbids in the status cell yet still turns up there.
  assert.strictEqual(resolveCanonicalState('Entretien', states), 'Interview', 'capitalised');
  assert.strictEqual(resolveCanonicalState('Refusé', states), 'Rejected', 'capitalised');
  assert.strictEqual(resolveCanonicalState('**Entretien**', states), 'Interview', 'bold is stripped');
  assert.strictEqual(resolveCanonicalState('entrevista', states), 'Interview', 'Spanish is unchanged');
  assert.strictEqual(resolveCanonicalState('mülakat', states), 'Interview', 'Turkish is unchanged');
  assert.strictEqual(resolveCanonicalState('entretiens', states), null, 'an unlisted French word is still unknown');
});

ok('no French spelling is listed under two states', () => {
  const seen = new Map();
  for (const s of states) {
    for (const a of s.aliases) {
      if (!ALIASES.some(([text]) => text === a)) continue;
      assert.ok(!seen.has(a), `"${a}" is under both ${seen.get(a)} and ${s.id}`);
      seen.set(a, s.id);
    }
  }
  assert.strictEqual(seen.size, ALIASES.length, 'the table above lists every French alias in states.yml');
});
