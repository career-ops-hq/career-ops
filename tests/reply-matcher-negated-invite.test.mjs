/**
 * tests/reply-matcher-negated-invite.test.mjs — classifyReply() must not
 * suggest Interview for a reply that refuses the interview ("we have decided
 * not to invite you to interview") or puts it off to a future role. Its keyword
 * list matched "invite you to interview" inside the refusal, so reply-watch
 * proposed moving a rejected application to Interview. invite-match.mjs reads
 * the same refusals through lib/invite-evidence.mjs; this checks reply-matcher
 * reads them the same way, and that its French invitation patterns (#9645)
 * honour a French refusal.
 *
 * Run: node test-all.mjs --only reply-matcher-negated-invite
 */

import { classifyReply } from '../reply-matcher.mjs';
import { pass, fail } from './helpers.mjs';

console.log('\nreply-matcher.mjs — classifyReply and refused invitations');

const FROM = 'jobs@acme.example';

function expectNotInterview(label, cand) {
  const r = classifyReply({ from: FROM, subject: 'Your application', ...cand });
  if (r.type !== 'Interview' && r.suggestedTrackerUpdate !== 'Interview') pass(label);
  else fail(`${label}: got ${r.type} / ${r.suggestedTrackerUpdate} (${r.evidence.join(', ')})`);
}

function expectInterview(label, cand) {
  const r = classifyReply({ from: FROM, subject: 'Your application', ...cand });
  if (r.suggestedTrackerUpdate === 'Interview') pass(label);
  else fail(`${label}: got ${r.type} / ${r.suggestedTrackerUpdate} (${r.evidence.join(', ')})`);
}

// ── Refusals ───────────────────────────────────────────────────────────

expectNotInterview('a negated "invite you to interview" is not an Interview', {
  body_snippet: 'Thank you for your interest. We regret to inform you that we have decided not to invite you to interview for this role.',
});

expectNotInterview('a keyword later in the refused clause is refused with it', {
  body_snippet: 'After review, we are not able to invite you to a phone screen for the Data Analyst position.',
});

expectNotInterview('a reply that keeps the invitation subject does not outvote the body', {
  subject: 'Re: Interview invitation',
  body_snippet: 'Thank you for your patience. We have decided not to invite you to interview at this time.',
});

expectNotInterview('scheduling wording inside the refusal does not make it an Interview', {
  body_snippet: 'We have decided not to invite you to schedule a time with the hiring team.',
});

expectNotInterview('an invite put off to a future role is not an Interview', {
  body_snippet: 'We will keep your details on file and may invite you to interview in the future.',
});

{
  const r = classifyReply({ from: FROM, subject: 'Your application', body_snippet: 'We have decided not to invite you to complete the assessment for this role.' });
  if (r.type !== 'Need Action') pass('a refused action keyword does not make the reply a Need Action');
  else fail(`a refused action keyword does not make the reply a Need Action: got ${r.type} (${r.evidence.join(', ')})`);
}

// ── Invitations still read as invitations ──────────────────────────────

expectInterview('a refusal in the subject does not run on into an invitation in the body', {
  subject: 'We cannot invite you onsite',
  body_snippet: 'Video interview link to follow.',
});

expectInterview('a plain invitation is still an Interview', {
  body_snippet: 'We would like to invite you to interview with the team next week.',
});

expectInterview('an invitation in the subject with a neutral body is still an Interview', {
  subject: 'Interview invitation: Senior Frontend Developer',
  body_snippet: 'Please find the details below.',
});

expectInterview('a refusal for one role beside an invitation for another is an Interview', {
  body_snippet: 'We have decided not to invite you to interview for the Designer role. '
    + 'However, we would like to invite you to interview for the Product Designer role.',
});

expectInterview('a refused office visit beside a booking link is an Interview', {
  body_snippet: 'We cannot invite you to our office this month. Please book your video interview here: https://calendly.com/acme-recruiting/interview',
});

expectInterview('a request to pick an interview time still suggests Interview', {
  subject: 'Please pick a time to schedule our interview',
  body_snippet: '',
});

// ── French (#9645) ─────────────────────────────────────────────────────

expectNotInterview('a refused French invitation is not an Interview', {
  body_snippet: 'Après examen, nous ne pouvons pas vous proposer un entretien pour ce poste.',
});

expectNotInterview('a French refusal with "en mesure de" is not an Interview', {
  body_snippet: 'Nous ne sommes pas en mesure de vous convier à un entretien pour le moment.',
});

expectNotInterview('a French invitation put off to a future role is not an Interview', {
  body_snippet: 'Nous conservons votre CV et pourrions vous proposer un entretien pour un futur poste.',
});

expectNotInterview('a French reply that keeps the interview subject does not outvote the body', {
  subject: 'Re: Entretien téléphonique',
  body_snippet: 'Nous ne pouvons pas vous proposer un entretien téléphonique pour ce poste.',
});

expectInterview('a French refusal before "mais" does not cancel the invitation after it', {
  body_snippet: 'Nous ne pouvons pas rembourser vos frais de trajet, mais aimerions vous proposer un entretien jeudi.',
});

expectInterview('a French refusal for one role beside an invitation for another is an Interview', {
  body_snippet: 'Nous ne pouvons pas vous proposer un entretien pour ce poste. Nous aimerions vous proposer un entretien pour un autre poste.',
});

expectNotInterview('a contrast word inside a French negation does not split it', {
  body_snippet: 'Nous ne pouvons toutefois pas vous proposer un entretien pour ce poste.',
});

expectNotInterview('a comma inside a French refusal keeps the clause whole', {
  body_snippet: 'Nous ne pouvons pas, à ce stade, vous proposer un entretien.',
});

expectNotInterview('"il ne nous est pas possible de" refuses a French invitation', {
  body_snippet: 'Il ne nous est pas possible de vous proposer un entretien.',
});

expectNotInterview('an infinitive French refusal right before the invitation refuses it', {
  body_snippet: 'Nous regrettons de ne pas pouvoir vous proposer un entretien.',
});

expectNotInterview('a French conditional with a later cue before the invitation defers it', {
  body_snippet: 'Nous pourrions vous recontacter ultérieurement pour vous proposer un entretien.',
});

expectInterview('a French refusal in an earlier comma clause with its own subject leaves the invitation', {
  body_snippet: 'Nous ne pourrons pas vous rencontrer lundi, nous vous proposons donc un entretien téléphonique mardi.',
});

expectInterview('"ultérieurement" about the time, not the role, leaves a French invitation', {
  body_snippet: "Nous aimerions vous rencontrer et vous préciserons l'horaire ultérieurement.",
});

expectInterview('a French invitation for next week is an Interview', {
  body_snippet: 'Nous aimerions vous proposer un entretien la semaine prochaine.',
});

// French refusals in other common shapes.
for (const [label, body] of [
  ['a short aside after the French negation', 'Nous ne pouvons pas, nous le regrettons, vous proposer un entretien.'],
  ['a contrast word right after "pas"', 'Nous ne pouvons pas toutefois vous proposer un entretien.'],
  ['"il ne nous sera pas possible de"', 'Il ne nous sera pas possible de vous rencontrer.'],
  ['a refusal written as "je"', 'Je ne peux pas vous proposer un entretien pour ce poste.'],
  ['"au regret de ne pouvoir"', 'Nous sommes au regret de ne pouvoir vous proposer un entretien.'],
  ['"décidé de ne pas vous convier"', 'Nous avons décidé de ne pas vous convier à un entretien.'],
  ['a refusal carried on by ", ni"', 'Nous ne pouvons pas vous proposer un entretien, ni un échange téléphonique.'],
  ['an invitation put off to "un prochain recrutement"', 'Nous conservons votre CV et pourrons vous proposer un entretien lors d\'un prochain recrutement.'],
]) {
  expectNotInterview(`French refusal: ${label}`, { body_snippet: body });
}

// French invitations next to a refusal or a later cue that is not about them.
for (const [label, body] of [
  ['a comma clause with another subject', "Nous ne pouvons pas vous rencontrer lundi, l'équipe souhaite vous rencontrer mardi."],
  ['"aucune" earlier in the sentence', "Nous n'avons aucune disponibilité lundi et souhaitons vous rencontrer mardi."],
  ['"et" opening a new verb', 'Nous ne serons pas au bureau lundi et souhaitons donc vous rencontrer mardi.'],
  ['"ultérieurement" about the time', 'Nous allons vous proposer un entretien ultérieurement, dès le retour du manager.'],
  ['"et nous vous proposons" after a refused slot', 'Nous ne pourrons pas vous rencontrer lundi, et nous vous proposons un entretien mardi.'],
]) {
  expectInterview(`French invitation: ${label}`, { body_snippet: body });
}

// One long French sentence of refusals stays linear (it was quadratic).
{
  const started = Date.now();
  classifyReply({ from: FROM, subject: 'Votre candidature', body_snippet: 'nous ne pouvons pas vous rencontrer '.repeat(1600) });
  const ms = Date.now() - started;
  if (ms < 3000) pass(`a 57 KB French sentence of refusals classifies in ${ms} ms`);
  else fail(`a 57 KB French sentence of refusals took ${ms} ms`);
}

// So does one long sentence of live invitations (it was quadratic once).
{
  const started = Date.now();
  classifyReply({ from: FROM, subject: 'Votre candidature', body_snippet: `Bonjour, ${'vous rencontrer '.repeat(6000)}` });
  const ms = Date.now() - started;
  if (ms < 3000) pass(`a 90 KB French sentence of invitations classifies in ${ms} ms`);
  else fail(`a 90 KB French sentence of invitations took ${ms} ms`);
}

// A refusal has to govern the invitation; one elsewhere in the sentence does not.
for (const [label, body] of [
  ['"et vous proposons" after a refused visit', 'Nous ne pourrons pas vous recevoir dans nos locaux et vous proposons donc un entretien en visio.'],
  ['a colon after a refusal', 'Nous ne pouvons plus attendre : nous souhaitons vous rencontrer rapidement.'],
  ['"ultérieurement" about scheduling', "Nous pourrons convenir ultérieurement d'un horaire pour vous rencontrer."],
  ['an unrelated refusal earlier in the sentence', 'Nous ne pouvons pas nous engager sur le salaire avant de vous rencontrer.'],
  ['"fixer une date ultérieurement"', 'Nous pourrons fixer une date ultérieurement pour vous rencontrer, dites-nous vos disponibilités.'],
  ['"aucune raison de ne pas"', "Il n'y a aucune raison de ne pas vous rencontrer : seriez-vous libre jeudi ?"],
  ['"dommage de ne pas"', 'Votre profil nous intéresse et il serait dommage de ne pas vous rencontrer.'],
  ['"regrettable de ne pas"', 'Il serait regrettable de ne pas vous rencontrer.'],
  ['"une erreur de ne pas"', 'Ce serait une erreur de ne pas vous rencontrer.'],
  ['"dommage de ne pas pouvoir"', 'Il serait dommage de ne pas pouvoir vous rencontrer.'],
  ['"notre futur poste de" naming the role', 'Nous souhaitons vous proposer un entretien pour notre futur poste de directeur commercial basé à Lyon.'],
  ['"dans le futur" naming a place', 'Nous souhaitons vous rencontrer dans le futur siège de Lyon mardi à 10h.'],
]) {
  expectInterview(`French invitation: ${label}`, { body_snippet: body });
}

for (const [label, body] of [
  ['an aside after "en mesure"', 'Nous ne sommes pas en mesure, malheureusement, de vous rencontrer.'],
  ['a format phrase after the refused verb', 'Nous ne pouvons pas vous proposer un entretien téléphonique pour ce poste.'],
  ['"je ne vais pas pouvoir"', 'Je ne vais pas pouvoir vous proposer un entretien.'],
  ['a formal refusal without "pas"', 'Nous ne pouvons malheureusement vous proposer un entretien.'],
  ['a later recontact before a comma', 'Nous pourrions vous recontacter ultérieurement, pour vous proposer un entretien.'],
  ['"notre prochain recrutement"', 'Nous serions ravis de vous rencontrer dans le cadre de notre prochain recrutement.'],
]) {
  expectNotInterview(`French refusal: ${label}`, { body_snippet: body });
}

// A question in the subject still counts when the body refuses one slot.
expectInterview('French subject question beside a refused slot', {
  subject: 'Entretien reporté - seriez-vous disponible jeudi ?',
  body_snippet: 'Bonjour, nous ne pourrons pas vous rencontrer lundi comme prévu. Merci de nous indiquer vos disponibilités.',
});

expectInterview('French new subject with a question beside a refused slot', {
  subject: 'Proposition de rendez-vous : pouvez-vous être disponible jeudi ?',
  body_snippet: 'Bonjour, nous ne pourrons pas vous rencontrer lundi comme prévu. Merci de nous indiquer vos disponibilités.',
});
expectNotInterview('French kept "Re:" question subject over a refusal', {
  subject: 'Re: Seriez-vous disponible jeudi ?',
  body_snippet: 'Bonjour, finalement nous ne sommes plus en mesure de vous proposer un entretien.',
});

// A receipt that describes the process in the present tense stays a receipt.
for (const body of [
  'Votre candidature a bien été enregistrée. Après une première sélection, nous vous proposons un échange téléphonique avec un recruteur.',
  'Merci pour votre candidature. Après étude de votre dossier, nous vous proposons un entretien dans le cas où votre profil serait retenu.',
  'Merci pour votre candidature. Après une première sélection sur dossier, nous vous proposons un échange avec un recruteur.',
  'Nous ne pouvons pas vous proposer le poste, mais nous vous proposons un échange pour vous faire un retour.',
]) {
  expectNotInterview(`a French receipt describing the process is not an Interview: ${body.slice(0, 50)}…`, { body_snippet: body });
}

// A condition later in the same clause still governs a French invitation,
// however far it is from the match.
{
  const body = `Nous avons bien reçu votre candidature. Nous vous contacterons pour organiser un entretien ${'avec notre équipe et votre futur responsable '.repeat(10)}si votre profil correspond.`;
  expectNotInterview('French invitation under a condition far on in its clause', { from: 'rh@acme.fr', subject: 'Votre candidature', body_snippet: body });
}

expectNotInterview('French refusal: a format phrase after a refused "rencontrer"', {
  from: 'rh@acme.fr', subject: 'Votre candidature',
  body_snippet: 'Nous ne pouvons pas vous rencontrer en entretien téléphonique.',
});

// A body that negates an action word does not drop the subject's request.
{
  const r = classifyReply({ from: FROM, subject: 'Please complete the assessment', body_snippet: 'There is no deadline for this task.' });
  if (r.type === 'Need Action') pass('"no deadline" keeps the subject\'s assessment request');
  else fail(`"no deadline" keeps the subject's assessment request: got ${r.type} / ${r.suggestedTrackerUpdate}`);
}

// A caller's interview signal outranks French receipt wording.
{
  const r = classifyReply({ from: 'rh@acme.fr', subject: 'Votre candidature', signal: 'interview_invite',
    body_snippet: 'Votre candidature a bien été enregistrée. Nous ne pouvons pas vous rencontrer.' });
  if (r.suggestedTrackerUpdate === 'Interview') pass('an interview_invite signal outranks a French receipt');
  else fail(`an interview_invite signal outranks a French receipt: got ${r.type} / ${r.suggestedTrackerUpdate}`);
}

// A new slot after a refused one counts before the receipt and action checks.
expectInterview('French new slot after a receipt opener', {
  from: 'rh@acme.fr', subject: 'Votre candidature',
  body_snippet: 'Votre candidature a bien été enregistrée. Nous ne pourrons pas vous rencontrer lundi. Nous vous proposons un entretien mardi.',
});
expectInterview('French new slot beside a request', {
  from: 'rh@acme.fr', subject: 'Votre candidature',
  body_snippet: 'Nous ne pourrons pas vous rencontrer lundi. Nous vous proposons un entretien mardi. Merci de compléter ce formulaire.',
});

// A refusal ends before "and" + a wish with the same subject, and at "until".
expectInterview('a refused office visit beside "and would like to invite you to a video interview"', {
  body_snippet: 'We cannot invite you to our office and would like to invite you to a video interview.',
});
expectInterview('a refused office visit beside "and would like to extend an invitation to a video interview"', {
  body_snippet: 'We cannot invite you to our office and would like to extend an invitation to a video interview.',
});
{
  const r = classifyReply({ from: FROM, subject: 'Your application', body_snippet: 'We cannot schedule an interview until you complete the assessment.' });
  if (r.type === 'Need Action') pass('"until you complete the assessment" is still a request');
  else fail(`"until you complete the assessment" is still a request: got ${r.type} / ${r.suggestedTrackerUpdate}`);
}
// A prerequisite that names a screen keeps its request; the screen is not an invitation.
{
  const r = classifyReply({ from: FROM, subject: 'Your application', body_snippet: 'We cannot schedule an interview until you complete the assessment for the phone screen.' });
  if (r.type === 'Need Action' && r.suggestedTrackerUpdate !== 'Interview') pass('"until you complete the assessment for the phone screen" is still a request, not an Interview');
  else fail(`"until you complete the assessment for the phone screen": got ${r.type} / ${r.suggestedTrackerUpdate}`);
}
for (const body of [
  'We cannot invite you to our office and will not schedule an interview.',
  'We have decided not to invite you to interview and will keep your details on file.',
  // A wish that cancels, or a prerequisite about an interview or a meeting,
  // stays in the refusal with its date.
  'We cannot invite you to our office and would like to cancel your phone screen.',
  'We cannot invite you to interview until we have reviewed your phone screen.',
  'We cannot invite you to interview until after our internal meeting on 12 January 2027 at 10:00.',
]) {
  expectNotInterview(`a refusal that runs on to the end of its clause: ${body.slice(0, 50)}…`, { body_snippet: body });
}

// "Extend" and "offer" end a refusal only with an invitation or a meeting.
for (const wish of ['extend our apologies for cancelling your phone screen', 'offer our apologies for cancelling your phone screen', 'offer you feedback on your phone screen', 'extend our sincere thanks for your phone screen', 'offer you detailed phone screen feedback', 'have your phone screen cancelled']) {
  expectNotInterview(`a refusal with "and would like to ${wish}"`, {
    body_snippet: `We cannot invite you to our office and would like to ${wish}.`,
  });
}
for (const wish of ['extend a formal invitation to a video interview', 'offer you a video interview', 'offer you another time for a video interview', 'offer you a second video interview', 'offer you a 30-minute video interview', 'offer you a brief informal final round remote technical video interview', 'have a video interview with you', 'offer you a video interview including feedback']) {
  expectInterview(`a refused office visit beside "and would like to ${wish}"`, {
    body_snippet: `We cannot invite you to our office and would like to ${wish}.`,
  });
}
// A prerequisite the employer still has to work on asks for nothing; one that
// waits on the candidate is still a request.
for (const [until, action] of [
  ['we have reviewed your assessment for the phone screen', false],
  ['we\u2019ve reviewed your assessment', false],
  ['our hiring team has finished reviewing your assessment', false],
  ['your assessment for the phone screen has been reviewed', false],
  ['our review of your assessment is finished', false],
  ['the hiring manager has reviewed your assessment', false],
  ['our company has reviewed your assessment', false],
  ['your assessment (stage 1) has been reviewed', false],
  ['our team has reviewed all applicants\u2019 assessments', false],
  ['all candidates\u2019 assessments have been reviewed', false],
  ['the candidate has reviewed and completed the assessment', true],
  ['someone on the platform side has reviewed your assessment', false],
  ['the assessment is finished', true],
  ['your assessment is finished', true],
  ['we receive your completed assessment', true],
  ['your assessment has been completed', true],
  ['we have reviewed the assessment you still need to complete', true],
  ['the assessment for the phone screen is completed', true],
]) {
  const r = classifyReply({ from: FROM, subject: 'Your application', body_snippet: `We cannot schedule an interview until ${until}.` });
  const ok = action ? r.type === 'Need Action' && r.suggestedTrackerUpdate !== 'Interview' : r.type === 'Unknown' && r.suggestedTrackerUpdate === 'Needs Review';
  if (ok) pass(`"until ${until}" ${action ? 'is a request' : 'asks for nothing'}`);
  else fail(`"until ${until}": got ${r.type} / ${r.suggestedTrackerUpdate}`);
}

// A refused call drops a kept interview subject, not a request in the subject.
{
  const r = classifyReply({ from: FROM, subject: 'Please complete the assessment', body_snippet: 'We cannot set up a call at this time.' });
  if (r.type === 'Need Action') pass('a refused call keeps the subject\'s assessment request');
  else fail(`a refused call keeps the subject's assessment request: got ${r.type} / ${r.suggestedTrackerUpdate}`);
}
// Nor does it hide a task the same sentence makes a condition of the call.
for (const task of ['before you complete the online test', 'unless you complete the online test', 'without the completed online test', 'prior to the coding challenge',
  'before you complete the online test or until we have reviewed your results']) {
  const r = classifyReply({ from: FROM, subject: 'Your application', body_snippet: `We cannot set up a call ${task}.` });
  if (r.type === 'Need Action' && r.suggestedTrackerUpdate === 'Responded') pass(`a refused call keeps the task "${task}"`);
  else fail(`a refused call keeps the task "${task}": got ${r.type} / ${r.suggestedTrackerUpdate}`);
}
// The employer's own work is no task for the candidate.
for (const wait of ['we have reviewed your assessment', 'we have scored the assessment', 'the panel has reviewed your online test']) {
  const r = classifyReply({ from: FROM, subject: 'Your application', body_snippet: `We cannot set up a call until ${wait}.` });
  if (r.type === 'Unknown') pass(`a refused call "until ${wait}" asks for nothing`);
  else fail(`a refused call "until ${wait}" asks for nothing: got ${r.type} / ${r.suggestedTrackerUpdate}`);
}
// Nor does it hide an interview the email confirms, wherever its time stands.
for (const [subject, body] of [
  ['Interview', 'Your interview has been confirmed.\nWhen: 12 January 2027 at 10:00.\nWe cannot set up a call for the Data Analyst role.'],
  ['Interview', 'We cannot set up a call for the Data Analyst role.\nYour interview has been confirmed\nWhen: 12 January 2027 at 10:00'],
  ['Interview on 12 January 2027 at 10:00', 'Your interview is on 12 January 2027 at 10:00. We cannot set up a call for the Data Analyst role.'],
  ['Re: Interview on 12 January 2027 at 10:00', 'Your interview is confirmed for 12 January 2027 at 10:00.\n\nWe are unable to arrange a further call.'],
]) {
  const r = classifyReply({ from: FROM, subject, body_snippet: body, date: '2027-01-05T09:00:00Z' });
  if (r.type === 'Interview') pass(`a refused call keeps the confirmed interview: ${subject} / ${body.slice(0, 40)}`);
  else fail(`a refused call keeps the confirmed interview: ${subject} / ${body.slice(0, 40)}: got ${r.type} / ${r.suggestedTrackerUpdate}`);
}
expectNotInterview('a refused call under a kept "Re: Interview invitation"', {
  subject: 'Re: Interview invitation', body_snippet: 'We cannot set up a call at this time.',
});

// A French refusal drops a kept English subject from the English reading too.
for (const from of ['jobs@acme.example', 'Marie Dupont <marie@acme.example>']) {
  expectNotInterview(`French refusal under a kept "Re: Interview invitation" (from ${from})`, {
    from, subject: 'Re: Interview invitation', body_snippet: 'Nous ne pouvons pas vous rencontrer.',
  });
}
expectNotInterview('a meeting prerequisite under a kept "Re: Interview invitation"', {
  subject: 'Re: Interview invitation',
  body_snippet: 'We cannot invite you to interview until after our internal meeting on 12 January 2027 at 10:00.',
});
// ...but a caller's interview signal keeps the subject, and the English receipt
// wording does not turn it into an Auto-confirmation.
{
  const r = classifyReply({ from: 'Marie Dupont <marie@acme.example>', subject: 'Re: Interview invitation', signal: 'interview_invite',
    body_snippet: 'Thank you for applying. Nous ne pouvons pas vous rencontrer.' });
  if (r.suggestedTrackerUpdate === 'Interview') pass('an interview_invite signal outranks a French refusal after an English receipt');
  else fail(`an interview_invite signal outranks a French refusal after an English receipt: got ${r.type} / ${r.suggestedTrackerUpdate}`);
}
// The signal outranks English receipt wording too, as it does French; without
// the signal the receipt is still an Auto-confirmation.
{
  const withSignal = classifyReply({ from: FROM, subject: 'Your application', signal: 'interview_invite', body_snippet: 'Thank you for applying.' });
  const without = classifyReply({ from: FROM, subject: 'Your application', body_snippet: 'Thank you for applying.' });
  if (withSignal.suggestedTrackerUpdate === 'Interview' && without.type === 'Auto-confirmation') pass('an interview_invite signal outranks English receipt wording');
  else fail(`interview_invite signal over an English receipt: ${withSignal.type} / ${withSignal.suggestedTrackerUpdate}; without the signal ${without.type}`);
}
