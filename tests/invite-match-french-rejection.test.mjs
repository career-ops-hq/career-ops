// tests/invite-match-french-rejection.test.mjs — a rejection written in French.
//
// reply-matcher.mjs read "votre candidature n'a pas été retenue" as a rejection while
// invite-match.mjs called the same email unknown, and found no company in "votre
// candidature chez Acme", so --apply had no row to update.
// Run: node --test tests/invite-match-french-rejection.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyEmail, extractCompany } from '../invite-match.mjs';

test('a French rejection is a strong rejection', () => {
  for (const text of [
    "Nous avons le regret de vous informer que votre candidature n'a pas été retenue.",
    'Malheureusement, nous ne donnerons pas suite à votre candidature.',
    'Nous avons décidé de poursuivre avec d’autres candidats.',
    "Nous n'avons pas retenu votre candidature.",
    "Nous n'avons pas encore finalisé le recrutement, mais nous ne pouvons pas vous adresser une proposition d'embauche.",
    "À cette date, votre profil n'a pas été retenu.",
    "À cette date votre candidature n'a pas été retenue.",
    "Après le rendez-vous du 5 janvier votre profil n'a pas été retenu.",
    "Votre candidature reçue à cette date n'a pas été retenue.",
    "Votre candidature reçue avant la date limite n'a pas été retenue.",
    'Nous ne sommes pas en mesure de vous adresser une proposition d’embauche.',
  ]) {
    const { classification, phraseStrength, matchedPhrases } = classifyEmail(text);
    assert.equal(classification, 'rejection', text);
    assert.equal(phraseStrength, 'strong', text);
    assert.ok(matchedPhrases.length > 0, text);
  }
});

test('a filled position alone is too weak to write a status', () => {
  const { classification, phraseStrength } = classifyEmail('Le poste a été pourvu.');
  assert.equal(classification, 'rejection');
  assert.equal(phraseStrength, 'weak');
});

test('a receipt, a condition or an invitation is no rejection', () => {
  for (const text of [
    'Nous avons bien reçu votre candidature.',
    'Nous n’avons pas retenu de date pour notre entretien. Seriez-vous disponible jeudi ?',
    "Nous n'avons pas encore retenu le créneau de votre entretien.",
    "Nous n'avons pas retenu votre créneau. Seriez-vous disponible jeudi ?",
    "La date proposée n'a pas été retenue. Seriez-vous disponible jeudi ?",
    "La date que vous avez proposée n'a pas été retenue.",
    "Nous n'avons pas retenu de nouvelle date.",
    "Nous n'avons pas retenu de nouveau créneau.",
    "Le créneau que vous nous aviez proposé pour notre entretien n'a pas été retenu.",
    "Merci pour votre candidature, mais la date proposée n'a pas été retenue.",
    'Sans réponse de notre part sous 15 jours, considérez que votre candidature n’a pas été retenue.',
    'Nous ne manquerons pas de donner suite à votre candidature.',
    'Nous avons le plaisir de vous inviter à un entretien.',
    "Nous ne pouvons pas encore vous adresser une proposition d'embauche. Votre dossier est en cours d'étude.",
    "Nous ne pouvons pas, pour le moment, vous adresser une proposition d'embauche.",
    "Pour l'instant, nous ne pouvons pas vous adresser une proposition d'embauche.",
    "Si nous ne pouvons pas vous adresser une proposition d'embauche, nous vous en informerons.",
  ]) assert.notEqual(classifyEmail(text).classification, 'rejection', text);
});

test('the company is read after "candidature chez"', () => {
  for (const [text, company] of [
    ['Objet : Votre candidature chez Acme\n\nBonjour,', 'Acme'],
    ["Votre candidature chez Acme n'a pas été retenue.", 'Acme'],
    ['Votre candidature au poste de comptable chez Acme Conseil a été étudiée.', 'Acme Conseil'],
    ['Merci pour votre candidature chez Acme, nous avons le regret de vous écrire.', 'Acme'],
    ['Merci pour votre candidature au sein de Crédit Exemple et nous revenons vers vous.', 'Crédit Exemple'],
    ['Votre candidature chez Acme pour le poste de comptable.', 'Acme'],
    ["Merci pour votre candidature chez Acme et l'intérêt que vous portez à notre entreprise.", 'Acme'],
    ["Merci pour votre candidature chez Acme et pour l'intérêt porté.", 'Acme'],
    ['Votre candidature chez Acme que nous avons étudiée.', 'Acme'],
    ['Votre candidature chez Acme pour Tous n’a pas été retenue.', 'Acme pour Tous'],
    ['Votre candidature chez Acme et les Fils n’a pas été retenue.', 'Acme et les Fils'],
    ["Votre candidature chez Acme et l'Atelier n'a pas été retenue.", "Acme et l'Atelier"],
    ['Votre candidature chez Acme et les échanges qui ont suivi.', 'Acme'],
    ['Votre candidature chez Dupont et Fils est en cours.', 'Dupont et Fils'],
  ]) assert.equal(extractCompany(text), company, text);
  for (const text of ['Votre candidature chez nous a été étudiée.', 'Votre candidature est en cours.']) assert.equal(extractCompany(text), null, text);
});

test('a long hostile text stays fast', () => {
  const started = performance.now();
  for (const unit of ['candidature ', 'candidature chez A ', 'candidature chez ', 'ne donnerons pas ']) {
    const text = unit.repeat(8000);
    extractCompany(text);
    classifyEmail(text);
  }
  assert.ok(performance.now() - started < 3000);
});
