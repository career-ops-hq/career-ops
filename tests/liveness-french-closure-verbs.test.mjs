// tests/liveness-french-closure-verbs.test.mjs: a French closure banner written
// as a full sentence, with its verb, is a closed posting.
//
// The French patterns in HARD_EXPIRED_PATTERNS knew the noun-adjective badges
// ("Offre expirée", "Offre déjà pourvue", "Candidatures closes") and "Cette offre
// n'est plus disponible", but not the same notices written as sentences: "Cette
// offre a expiré", "Le poste a été pourvu", "Les candidatures sont closes",
// "Cette annonce n'est plus en ligne". A closed page that keeps its "Postuler"
// button then read active, and one without it uncertain, so scan --verify never
// dropped it. The guards below keep a deadline still ahead and a posting still
// to fill live.
//
// Run:  node --test tests/liveness-french-closure-verbs.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyLiveness } from '../liveness-core.mjs';

const URL = 'https://carrieres.example.fr/offres/123';
const jd = 'Vous développerez des applications web en TypeScript et en React au sein de notre équipe produit. '.repeat(4);
const classify = (text) =>
  classifyLiveness({ status: 200, requestedUrl: URL, finalUrl: URL, bodyText: `${jd}\n${text}`, applyControls: ['Postuler'] });

test('a French closure sentence with its verb is expired', () => {
  for (const text of [
    'Cette offre a expiré.',
    'Cette offre d’emploi a expiré.',
    'Cette annonce a expiré.',
    'L’offre est expirée.',
    'Cette annonce n’est plus en ligne.',
    'Cette annonce n’est plus disponible.',
    'Cette offre n’est plus accessible.',
    'Le poste a été pourvu.',
    'Ce poste a déjà été pourvu.',
    'Cette offre a été pourvue.',
    'Le poste est déjà pourvu.',
    'Cette offre a été clôturée.',
    'Cette offre est clôturée.',
    'Les candidatures sont closes.',
    'Les candidatures sont désormais closes.',
    'Les candidatures sont clôturées.',
    'Le recrutement est terminé.',
  ]) {
    const r = classify(text);
    assert.equal(r.result, 'expired', `${text} → ${r.result} (${r.code})`);
  }
});

test('a deadline still ahead or a post still to fill stays live', () => {
  for (const text of [
    'Le poste est à pourvoir dès que possible.',
    'Poste à pourvoir immédiatement.',
    'Les candidatures seront closes le 15 janvier.',
    'Les candidatures sont closes le 15 janvier 2027 à minuit.',
    'L’offre expire le 31 janvier.',
    'Le recrutement est terminé lorsque le candidat a signé son contrat.',
    'Les candidatures sont closes dès que nous avons trouvé le bon profil.',
  ]) {
    const r = classify(text);
    assert.equal(r.result, 'active', `${text} → ${r.result} (${r.code})`);
  }
});

test('the French badges that already matched still do', () => {
  for (const text of ['Offre expirée', 'Offre déjà pourvue', 'Cette offre n’est plus disponible.', 'Candidatures closes']) {
    assert.equal(classify(text).result, 'expired', text);
  }
});
