// tests/reply-matcher-french-replies.test.mjs: classifyReply() reads a reply
// written in French.
//
// Its keyword lists held English and Chinese only, so a French rejection ("nous
// ne donnerons pas suite à votre candidature"), receipt, interview invite or
// offer came out Unknown / Needs Review, and reply-watch proposed no tracker
// update. Two French receipt habits must not read as an answer: "sans réponse
// de notre part sous 15 jours, considérez que votre candidature n'a pas été
// retenue" and "si votre profil correspond, nous vous contacterons pour un
// entretien" describe what may happen later.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyReply } from '../reply-matcher.mjs';

const type = (subject, body) => classifyReply({ from: 'rh@acme.fr', subject, body_snippet: body }).type;

test('a French rejection is Rejected', () => {
  for (const body of [
    'Nous vous remercions pour votre candidature. Malheureusement, nous ne donnerons pas suite à votre candidature.',
    'Après étude de votre dossier, nous avons le regret de vous informer que votre profil n’a pas été retenu.',
    'Nous avons décidé de poursuivre avec d’autres candidats dont le profil correspond davantage.',
    'Nous ne pouvons pas donner une suite favorable à votre candidature.',
    'Le poste a été pourvu. Nous conservons votre CV.',
  ]) assert.equal(type('Votre candidature', body), 'Rejected', body);
});

test('a French receipt is an Auto-confirmation, even with its conditional wording', () => {
  for (const body of [
    'Nous avons bien reçu votre candidature et reviendrons vers vous rapidement.',
    'Votre candidature a bien été enregistrée. Sans réponse de notre part sous 15 jours, considérez que votre candidature n’a pas été retenue.',
    'Accusé de réception : si votre profil correspond à nos besoins, nous vous contacterons pour organiser un entretien.',
  ]) assert.equal(type('Confirmation de candidature', body), 'Auto-confirmation', body);
});

test('a French interview invite is an Interview', () => {
  for (const body of [
    'Nous souhaiterions vous rencontrer pour un entretien la semaine prochaine. Quelles sont vos disponibilités ?',
    'Nous avons bien reçu votre candidature et aimerions vous proposer un entretien téléphonique.',
    'Votre profil a retenu notre attention : seriez-vous disponible pour un échange téléphonique jeudi ?',
  ]) assert.equal(type('Votre candidature chez Acme', body), 'Interview', body);
});

test('a French assessment request or offer is read as one', () => {
  assert.equal(type('Étape suivante', 'Nous vous invitons à réaliser un test technique en ligne avant vendredi.'), 'Need Action');
  assert.equal(type('Proposition', 'Nous avons le plaisir de vous proposer le poste de développeur.'), 'Offer');
  assert.equal(type('Votre promesse d’embauche', 'Vous trouverez ci-joint votre promesse d’embauche.'), 'Offer');
});

test('a postponed French interview is not a rejection', () => {
  assert.notEqual(type('Entretien', 'Nous devons malheureusement reporter notre entretien à la semaine prochaine.'), 'Rejected');
});

test('English replies classify as before', () => {
  assert.equal(type('Your application', 'Unfortunately we decided not to move forward.'), 'Rejected');
  assert.equal(type('Application received', 'Thank you for applying. We received your application.'), 'Auto-confirmation');
  assert.equal(type('Interview', 'We would like to schedule an interview with you.'), 'Interview');
});
