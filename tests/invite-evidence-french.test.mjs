// tests/invite-evidence-french.test.mjs — interview invites written in French.
//
// inviteEvidence() read English, German and Russian mail (#9887). A French invitation
// with its date and time in full scored 0. Fixtures use invented people and
// companies. The negatives matter as much: a receipt, a refusal, thanks for an
// interview already held and a cleaning job ("agent d'entretien") are no invite.
// Run: node --test tests/invite-evidence-french.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeInvite } from '../invite-match.mjs';
import { inviteEvidence, parseProposedTime, formatWallTime } from '../lib/invite-evidence.mjs';

const REF = new Date(2026, 11, 1, 9);
const read = (subject, text, from = 'rh@acme.example') => inviteEvidence({ subject, text, from, date: REF });
const when = (text, ref = REF) => formatWallTime(parseProposedTime(text, ref));

test('French dates and hours are read', () => {
  assert.equal(when('le 16 décembre 2026 à 14h30'), '2026-12-16T14:30');
  assert.equal(when('le mercredi 16 déc. 2026 à 9h'), '2026-12-16T09:00');
  assert.equal(when('le 1er février 2027 à 10 h 30'), '2027-02-01T10:30');
  assert.equal(when('le 16 févr. 2027 à 10 h'), '2027-02-16T10:00');
  assert.equal(when('le 5 janvier 2027 de 14h à 15h'), '2027-01-05T14:00');
  assert.equal(when('le 3 août 2026 à 9h', new Date(2026, 6, 1)), '2026-08-03T09:00');
  assert.equal(when('le 7 avril 2026 à 9h', new Date(2026, 2, 1)), '2026-04-07T09:00');
});

test('June and July, which share three letters in French, stay apart', () => {
  const spring = new Date(2026, 4, 20);
  assert.equal(when('le 16 juin 2026 à 10h', spring), '2026-06-16T10:00');
  assert.equal(when('le 16 juillet 2026 à 10h', spring), '2026-07-16T10:00');
  assert.equal(when('le 16 juil. 2026 à 10h', spring), '2026-07-16T10:00');
});

const INVITES = [
  ['Votre candidature', 'Nous ne pouvons pas vous recevoir mais nous vous proposons un entretien le 16 décembre 2026 à 10 h 30.', '2026-12-16T10:30'],
  ['Votre candidature chez Acme', "Bonjour,\nNous souhaitons vous rencontrer lors d'un entretien le mercredi 16 décembre à 14h.\nCordialement", '2026-12-16T14:00'],
  ['Votre candidature', "Merci pour votre candidature. Nous avons le plaisir de vous inviter à un entretien le 16 décembre 2026 à 14h30.", '2026-12-16T14:30'],
  ['Entretien téléphonique', 'Votre entretien est confirmé pour le 5 janvier 2027 à 9h30.', '2027-01-05T09:30'],
  ['Convocation à un entretien', 'Merci de vous présenter le 1er février 2027 à 10 h.', '2027-02-01T10:00'],
  ['Suite à votre candidature', 'Nous vous proposons un entretien en visio le 12/01/2027 à 11h00.', '2027-01-12T11:00'],
  ['Votre candidature', "Nous vous invitons à un entretien le 16 déc. à 14h. N'hésitez pas à nous contacter.", '2026-12-16T14:00'],
];
for (const [subject, text, time] of INVITES) {
  test(`invite: ${text.slice(0, 60).replace(/\n/g, ' ')}`, () => {
    const e = read(subject, text);
    assert.equal(e.invite, true, e.reasons.join('; '));
    assert.equal(e.when, time);
  });
}

test('an invitation without a date asks for availability', () => {
  const e = read('Votre candidature', 'Nous aimerions vous inviter à un premier échange. Quelles sont vos disponibilités ?', 'Claire Martin <claire.martin@acme.example>');
  assert.equal(e.invite, true, e.reasons.join('; '));
});

const CLAIRE = 'Claire Martin <claire.martin@acme.example>';
const NOT_INVITES = [
  ['receipt with a condition', 'Accusé de réception', 'Nous avons bien reçu votre candidature. Si votre profil correspond, nous vous inviterons à un entretien.'],
  ['promise of contact', 'Votre candidature', 'Nous vous contacterons pour un entretien si votre profil retient notre attention. Nos bureaux sont fermés du 24 décembre à 12h au 2 janvier.'],
  ['refusal', 'Votre candidature', 'Malheureusement, nous ne pouvons pas vous inviter à un entretien.'],
  ['refusal naming a time', 'Votre entretien', "Nous ne sommes pas en mesure de vous proposer un entretien le 16 décembre 2026 à 14h."],
  ['refusal with "ne pas" before the verb', 'Votre entretien', 'Nous avons décidé de ne pas vous proposer un entretien le 16 décembre 2026 à 14h.'],
  ['refusal answering an invitation subject', 'Re: Invitation à un entretien', 'Nous avons décidé de ne pas vous inviter à un entretien.'],
  ['thanks for an interview held', 'Votre entretien', 'Nous vous remercions pour votre entretien du 1er décembre 2026 à 14h. Votre dossier est en cours.'],
  ['application deadline', 'Votre candidature', "Date limite des candidatures : 16 décembre 2026 à 18h, avant tout entretien."],
  ['cleaning job', "Offre d'emploi", "Le poste d'agent d'entretien débute le 16 décembre 2026 à 6h."],
  ['upkeep work', 'Information', "L'entretien des locaux aura lieu le 16 décembre 2026 à 6h."],
  ['"merci" for an interview held', 'Votre entretien', 'Merci pour votre entretien du 1er décembre 2026 à 14h.'],
  ['minutes of the interview held', 'Votre entretien', 'Je vous remercie pour votre entretien et vous adresse le compte rendu de notre échange du 1er décembre 2026 à 14h.', CLAIRE],
  ['vehicle upkeep under a confirmation subject', 'Confirmation de votre entretien', "L'entretien de votre véhicule aura lieu le 16 décembre 2026 à 14h30."],
  ['vehicle upkeep', 'Information', "L'entretien de votre véhicule aura lieu le 16 décembre 2026 à 6h.", CLAIRE],
  ['thanks under a kept invitation subject', 'Re: Invitation à un entretien', 'Nous vous remercions pour votre entretien du 1er décembre 2026 à 14h.', CLAIRE],
  ['thanks under an invitation subject', 'Invitation à un entretien', 'Merci pour votre entretien du 1er décembre 2026 à 14h.', CLAIRE],
  ['thanks, with a reference line', 'Re: Invitation à un entretien', 'Merci pour votre entretien.\nRéférence : 01/12/2026 14:00', CLAIRE],
  ['a refusal that goes on after "mais"', 'Votre entretien', 'Nous ne vous proposons pas un entretien, mais nous gardons votre dossier.', CLAIRE],
  ['"si nous retenons"', 'Entretien', 'Si nous retenons votre candidature, nous vous proposerons un entretien le 16 décembre 2026 à 14h.'],
  ['"dans le cas où"', 'Entretien', 'Dans le cas où votre profil serait retenu, nous vous proposerons un entretien le 16 décembre 2026 à 14h.'],
  ['negated conjugated verb', 'Votre entretien', 'Nous ne vous proposons pas un entretien le 16 décembre 2026 à 14h.'],
  ['negated future verb', 'Re: Invitation à un entretien', 'Nous ne vous inviterons pas à un entretien.', CLAIRE],
];
for (const [name, subject, text, from] of NOT_INVITES) {
  test(`not an invite: ${name}`, () => {
    const e = read(subject, text, from);
    assert.equal(e.invite, false, e.reasons.join('; '));
    assert.equal(e.when, '');
  });
}

test('an invitation next to a refusal keeps its own time', () => {
  const e = read('Votre candidature', 'Nous ne pouvons pas vous recevoir dans nos bureaux. Nous vous proposons un entretien en visio le 16 décembre 2026 à 14h.');
  assert.equal(e.invite, true, e.reasons.join('; '));
  assert.equal(e.when, '2026-12-16T14:00');
});

const STILL_INVITES = [
  ['a second interview after thanks for the first', 'Votre candidature', 'Merci pour votre entretien du 1er décembre 2026 à 14h. Nous vous proposons un second entretien le 16 décembre 2026 à 10h.'],
  ['a follow-up to a phone interview', 'Votre entretien', 'Suite à votre entretien téléphonique, un second entretien aura lieu le 16 décembre 2026 à 10h.'],
  ['thanks, then a time under a convocation subject', 'Convocation à un entretien', 'Merci pour votre entretien du 1er décembre 2026 à 14h. Merci de vous présenter le 16 décembre 2026 à 10h.'],
  ['an unconditional future proposal', 'Entretien', 'Nous vous proposerons un entretien le 16 décembre 2026 à 10h.'],
  ['a recruitment interview', 'Votre candidature', 'Nous vous invitons à un entretien de recrutement le 16 décembre 2026 à 10h.'],
  ['thanks and a second interview in one sentence', 'Votre entretien', 'Merci pour votre entretien ; le second entretien aura lieu le 16 décembre 2026 à 10h.'],
  ['thanks and a second interview after a comma', 'Votre entretien', 'Merci pour votre entretien du 1er décembre 2026 à 14h, le second entretien aura lieu le 16 décembre 2026 à 10h.'],
  ['thanks "et vous propose"', 'Votre entretien', 'Je vous remercie pour votre entretien et vous propose un second entretien le 16 décembre 2026 à 10h.'],
  ['thanks "et je vous propose"', 'Votre entretien', 'Je vous remercie pour votre entretien et je vous propose un second entretien le 16 décembre 2026 à 10h.'],
  ['thanks "et j\'ai le plaisir"', 'Votre entretien', "Je vous remercie pour votre entretien et j'ai le plaisir de vous proposer un second entretien le 16 décembre 2026 à 10h."],
  ['a refused format, then the one offered', 'Votre candidature', 'Nous ne vous proposons pas un entretien sur place mais nous vous proposons un entretien en visio le 16 décembre 2026 à 10h.'],
];
for (const [name, subject, text] of STILL_INVITES) {
  test(`still an invite: ${name}`, () => {
    const e = read(subject, text);
    assert.equal(e.invite, true, e.reasons.join('; '));
    assert.equal(e.when, '2026-12-16T10:00');
  });
}

test('"Objet :" is read as the subject of a pasted email', () => {
  const day = new Date(Date.now() + 20 * 864e5);
  const pad = (n) => String(n).padStart(2, '0');
  const date = `${pad(day.getDate())}/${pad(day.getMonth() + 1)}/${day.getFullYear()}`;
  const { inviteEvidence: evidence } = analyzeInvite(`Objet : Convocation à un entretien\n\nMerci de vous présenter le ${date} à 10h00.`, []);
  assert.equal(evidence.invite, true, evidence.reasons.join('; '));
});

test('the minutes count wherever the space around "h" is', () => {
  for (const hour of ['10h30', '10 h 30', '10 h30', '10h 30']) {
    const evidence = inviteEvidence({ subject: 'Convocation à un entretien', text: `Votre entretien aura lieu le 16 décembre 2026 à ${hour}.`, date: new Date('2026-12-01T09:00:00') });
    assert.equal(evidence.when, '2026-12-16T10:30', hour);
  }
  const address = inviteEvidence({ subject: 'Convocation à un entretien', text: 'Votre entretien aura lieu le 16 décembre 2026 à 10h 30 rue de Rivoli.', date: new Date('2026-12-01T09:00:00') });
  assert.equal(address.when, '2026-12-16T10:00');
  for (const hour of ['10h30', '10:30']) {
    const attached = inviteEvidence({ subject: 'Convocation à un entretien', text: `Votre entretien aura lieu le 16 décembre 2026 à ${hour} rue de Rivoli.`, date: new Date('2026-12-01T09:00:00') });
    assert.equal(attached.when, '2026-12-16T10:30', hour);
  }
});

test('an upkeep appointment stays one across a comma or a line break', () => {
  for (const text of [
    "L'entretien de votre véhicule, prévu le 16 décembre 2026 à 14h30.",
    "L'entretien de votre véhicule\nle 16 décembre 2026 à 14h30.",
    "L'entretien de votre véhicule aura lieu\nle 16 décembre 2026 à 14h30.",
  ]) assert.equal(inviteEvidence({ subject: 'Confirmation de votre entretien', text, date: new Date('2026-12-01T09:00:00') }).invite, false, text);
});

test('an upkeep footer leaves the invitation alone', () => {
  const text = "Merci de vous présenter le 16 décembre 2026 à 10h.\n\nGarage Acme\nL'entretien de votre véhicule, notre métier.";
  const evidence = inviteEvidence({ subject: 'Convocation à un entretien', text, date: new Date('2026-12-01T09:00:00') });
  assert.equal(evidence.invite, true, evidence.reasons.join('; '));
  assert.equal(evidence.when, '2026-12-16T10:00');
});

test('after an interview held, only a date that expects the reader invites', () => {
  const read = (text) => inviteEvidence({ subject: 'Invitation à un entretien', text, date: new Date('2026-12-01T09:00:00') });
  assert.equal(read('Merci pour votre entretien. Notre bureau sera fermé le 16 décembre 2026 à 14h.').invite, false);
  for (const proposal of ['Merci de vous présenter le 16 décembre 2026 à 14h.', 'Nous vous attendons le 16 décembre 2026 à 14h.']) {
    const evidence = read(`Merci pour votre entretien. ${proposal}`);
    assert.equal(evidence.invite, true, proposal);
    assert.equal(evidence.when, '2026-12-16T14:00', proposal);
  }
});

test('after an interview held, an instruction to attend the next one invites', () => {
  const read = (text) => inviteEvidence({ subject: 'Invitation à un entretien', text: `Merci pour votre entretien. ${text}`, date: new Date('2026-12-01T09:00:00') });
  for (const instruction of [
    'Veuillez venir le 16 décembre 2026 à 14h dans nos bureaux.',
    'Rejoignez-nous le 16 décembre 2026 à 14h.',
    'Merci de venir le 16 décembre 2026 à 14h.',
    'Venez le 16 décembre 2026 à 14h dans nos bureaux.',
    'Présentez-vous à l’accueil le 16 décembre 2026 à 14h.',
    'Veuillez vous connecter le 16 décembre 2026 à 14h.',
    'Veuillez venir le 16 décembre 2026 à 14h dans nos bureaux ; nous vous recontacterons pour les détails.',
    'Veuillez venir le 16 décembre 2026 à 14h dans nos bureaux, nous vous recontacterons pour les détails.',
    'Veuillez venir le 16 décembre 2026 à 14h et nous reviendrons vers vous pour les détails.',
    'Notre bureau sera fermé le 10 décembre 2026 à 9h. Veuillez venir le 16 décembre 2026 à 14h dans nos bureaux.',
  ]) {
    const evidence = read(instruction);
    assert.equal(evidence.invite, true, instruction);
    assert.equal(evidence.when, '2026-12-16T14:00', instruction);
  }
  for (const notice of [
    'Nos bureaux seront fermés le 16 décembre 2026 à 14h.',
    'Veuillez noter que notre bureau sera fermé le 16 décembre 2026 à 14h.',
    'Veuillez ne pas venir le 16 décembre 2026 à 14h, nos bureaux seront fermés.',
    'Ne venez pas le 16 décembre 2026 à 14h, nos bureaux seront fermés.',
    'Rejoignez-nous sur LinkedIn avant le 16 décembre 2026 à 14h.',
    'Veuillez nous rejoindre sur LinkedIn avant le 16 décembre 2026 à 14h.',
    'Si nous retenons votre candidature, nous vous proposons un entretien le 16 décembre 2026 à 14h.',
  ]) assert.equal(read(notice).invite, false, notice);
});

test('one endless word stays fast', () => {
  const started = Date.now();
  inviteEvidence({ subject: 'Entretien', text: 'remerci'.repeat(10000), date: new Date('2026-12-01T09:00:00') });
  assert.ok(Date.now() - started < 1000);
});

test('a reminder is no refusal', () => {
  for (const text of [
    "N'oubliez pas que nous vous invitons à un entretien le 16 décembre 2026 à 14h.",
    'Ne tardez pas à confirmer car nous vous proposons un entretien le 16 décembre 2026 à 14h.',
    'Ne manquez pas de confirmer, nous vous invitons à un entretien le 16 décembre 2026 à 14h.',
    "Nous n'avons plus qu'à vous inviter à un entretien le 16 décembre 2026 à 14h.",
  ]) {
    const evidence = read('Invitation à un entretien', text);
    assert.equal(evidence.invite, true, text);
    assert.equal(evidence.when, '2026-12-16T14:00', text);
  }
  for (const text of [
    'Nous ne pouvons pas vous inviter à un entretien.',
    'Nous ne pouvons plus vous inviter à un entretien.',
    "N'oubliez pas que nous ne pouvons pas vous inviter à un entretien.",
  ]) assert.equal(read('Invitation à un entretien', text).invite, false, text);
});
