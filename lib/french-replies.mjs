/**
 * lib/french-replies.mjs — rejections, receipts, invitations and offers written in
 * French, for classifyReply() in reply-matcher.mjs and classifyEmail() in
 * invite-match.mjs. It reads text only: no file, no profile.
 */

// French replies. The keyword lists hold English and Chinese only, so a
// French rejection, receipt, invite or offer came out Unknown. These patterns
// run on folded text: lower case, accents stripped, typographic apostrophes
// made ASCII, so "n’a pas été retenue" meets "n'a pas ete retenue".
//
// French receipts routinely describe what MAY happen later: "sans réponse de
// notre part sous 15 jours, considérez que votre candidature n'a pas été
// retenue", "si votre profil correspond, nous vous contacterons pour un
// entretien". FRENCH_CONDITIONAL marks that wording. It covers only the
// sentence it sits in: a rejection or invitation phrase in the same sentence
// does not count, one in another sentence still does.
const FRENCH_CONDITIONAL = /\bsi (?:votre|vous|nous)\b|\bs'il\b|\bsans (?:reponse|retour|nouvelles) de (?:notre|ma) part\b|\bconsider(?:ez|er) que\b|\blorsque\b|\bdes que\b/;
export const FRENCH_REJECTION = [
  // A refusal verb, never a promise: "ne donnerons pas suite", "ne donnerons
  // plus suite", "ne pouvons malheureusement pas donner une suite favorable",
  // "ne sommes pas en mesure de donner suite". One word may stand before "pas".
  // "Nous ne manquerons pas de donner suite" promises an answer.
  /\b(?:ne |n')(?:donnerons|donnons|pouvons|pourrons|allons|souhaitons|sommes) (?:\S+ )?(?:pas|plus) (?:en mesure de )?(?:donner )?(?:de |une )?suite\b/,
  /\bde ne pas donner (?:de |une )?suite\b/,
  // "n'a pas été retenu(e)", "n'avons pas retenu votre candidature". A date or a slot
  // that was not chosen refuses nobody: "n'avons pas retenu de date", "la date
  // proposée n'a pas été retenue". In "votre candidature reçue à cette date n'a pas été
  // retenue" the date only describes the application.
  /(?<!(?<!\b(?:candidature|profil|dossier|cv)\b[^.!?,;\n]{0,80}\b(?:a|au|aux|avant|apres|depuis|des|pour) (?:(?:la|le|les|cette|ce|ces|une?|votre|notre) )?)\b(?:dates?|creneaux?|horaires?|rendez-vous) (?:(?!(?:candidature|profil|dossier|cv)\b)[^\s,]+ ){0,10}n'(?:a|ont) )\bpas (?:ete )?retenue?s?\b(?! (?:d'|l')?(?:(?:de|la|le|les|ce|cet|cette|votre|vos|notre|un|une|aucune?) )?(?:(?:nouve(?:au|lle)s?|autres?|premiere?s?|seconde?s?|deuxieme|prochaine?s?) )?(?:dates?|creneaux?|horaires?|rendez-vous)\b)/,
  /\bpoursuivre (?:\S+ ){0,4}avec (?:d'autres|un autre|une autre) (?:candidat|profil)/,
  /\ble poste (?:a ete|est desormais|est deja) pourvu/,
];
export const FRENCH_OFFER = [
  /\b(?:promesse|proposition) d'embauche\b/,
  /\blettre d'offre\b/,
  /\bproposition de contrat\b/,
  /\bplaisir de vous proposer (?:le|ce) poste\b/,
];
// An offer phrase after a refusal earlier in its sentence is a refused offer:
// "nous ne sommes pas en mesure de vous adresser une proposition d'embauche".
// The negated verb has to be one that refuses ("pouvons", "sommes", "allons"):
// "n'hésitez pas à consulter" and "n'oubliez pas de signer" carry the offer.
const FRENCH_NEGATION = /\b(?:ne |n')(?:pouvons|pourrons|sommes|serons|allons|souhaitons|envisageons|ferons|adresserons|proposerons|transmettrons|donnerons|donnons) (?:\S+ )?(?:pas|plus)\b|\baucune\b/;
export const FRENCH_AUTO = [
  /\bbien recu votre candidature\b/,
  /\baccuse de reception\b/,
  /\breponse automatique\b/,
  /\bvotre candidature a bien ete (?:recue|enregistree|transmise|prise en compte)\b/,
  /\bconfirmation de (?:votre )?candidature\b/,
  // The conditional receipt on its own: no answer within N days means no.
  /\bsans (?:reponse|retour|nouvelles) de (?:notre|ma) part\b[^.!?;]*\bconsider(?:ez|er) que votre candidature\b/,
];
export const FRENCH_ACTION = [
  /\btest technique\b/,
  /\bcas pratique\b/,
  /\b(?:evaluation|questionnaire) en ligne\b/,
  /\bmerci de (?:remplir|completer)\b/,
];
// An invitation: these say an interview is offered, set or confirmed, so they
// outrank receipt wording in the same message.
export const FRENCH_INVITATION = [
  /\bvous rencontrer\b/,
  /\b(?:convier|inviter|convoquer) a un (?:premier )?entretien\b/,
  /\bvous proposer un (?:premier )?(?:entretien|echange)\b/,
  /\b(?:planifier|organiser|fixer|programmer) un (?:premier )?entretien\b/,
  /\bvotre (?:premier )?entretien (?:\S+ ){0,2}(?:est|a ete) (?:confirme|planifie|fixe|programme)\b/,
  /\b(?:seriez|etes)-vous disponible\b/,
];
// The format of an interview. In a receipt it describes the process ("notre
// processus comprend un entretien téléphonique"), so it is interview evidence
// only once no receipt wording has claimed the message.
export const FRENCH_INTERVIEW_FORMAT = [
  /\bentretien (?:telephonique|en visio|video|en presentiel)\b/,
  /\bechange telephonique\b/,
];

export function foldFrench(text) {
  return text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[‘’ʼ`]/g, "'").replace(/\s+/g, ' ');
}

// A sentence ends at ! ? ; or a full stop. A dot after a single letter or a
// title ("M. Dupont", "Mme", "Dr", "S.A.") ends nothing.
const FRENCH_SENTENCE_END_RE = /[!?;]|(?<!(?:^|[\s(])(?:mme|mlle|mm|mr|dr|pr|me|st|ste|cf|ex|\p{L}))\./gu;

// The sentence around text[start, end), the part of it before the match, and
// the part after it up to the next comma: a condition there ("un entretien si
// votre profil correspond") governs the match, one after a comma ("un
// entretien jeudi, et nous vous recontacterons si...") starts its own clause.
// `ends` is the list of sentence-end offsets in `text`; frenchMatches() finds
// them once per text, so a long reply with many matches is not rescanned.
// `window`, when given, caps how far after the match the sentence is read
// (`clauseAfter`); liveFrenchInvite() reads only the end of `prefix`. So one
// very long sentence of refusals costs the same as a short one.
// The first value in a sorted list that is at least `at`, or Infinity.
function firstFrom(sorted, at) {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < at) lo = mid + 1;
    else hi = mid;
  }
  return lo < sorted.length ? sorted[lo] : Infinity;
}

function frenchSentence(text, start, end, ends = [...text.matchAll(FRENCH_SENTENCE_END_RE)].map((m) => m.index), window = Infinity, marks = null) {
  let lo = 0;
  let hi = ends.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ends[mid] < start) lo = mid + 1;
    else hi = mid;
  }
  const from = lo > 0 ? ends[lo - 1] + 1 : 0;
  while (lo < ends.length && ends[lo] < end) lo++;
  const sentenceEnd = lo < ends.length ? ends[lo] : text.length;
  const to = Math.min(sentenceEnd, end + window);
  const rest = text.slice(end, to);
  const comma = rest.indexOf(',');
  const ctx = {
    sentence: text.slice(from, to),
    prefix: text.slice(from, start),
    clauseAfter: comma === -1 ? rest : rest.slice(0, comma),
  };
  // `window` shortens clauseAfter, not the clause: a condition further on in
  // it ("un entretien avec ... si votre profil correspond") still governs the
  // match. `marks` holds the commas and conditions of `text`, found once.
  if (marks) {
    const clauseEnd = Math.min(firstFrom(marks.commas, end), sentenceEnd);
    ctx.conditionAfter = firstFrom(marks.conditions, end) < clauseEnd;
  }
  return ctx;
}

// The first match of each pattern that passes `keep`, as matched text.
export function frenchMatches(patterns, folded, keep = () => true, window = Infinity) {
  const hits = [];
  let ends = null;
  let marks = null;
  for (const re of patterns) {
    for (const m of folded.matchAll(new RegExp(re.source, `${re.flags}g`))) {
      ends ??= [...folded.matchAll(FRENCH_SENTENCE_END_RE)].map((e) => e.index);
      if (window !== Infinity) {
        marks ??= {
          commas: [...folded.matchAll(/,/g)].map((e) => e.index),
          conditions: [...folded.matchAll(new RegExp(FRENCH_CONDITIONAL.source, 'g'))].map((e) => e.index),
        };
      }
      if (keep(frenchSentence(folded, m.index, m.index + m[0].length, ends, window, marks))) {
        hits.push(m[0]);
        break;
      }
    }
  }
  return hits;
}

export const outsideCondition = ({ prefix, clauseAfter, conditionAfter }) => !FRENCH_CONDITIONAL.test(prefix)
  && !(conditionAfter ?? FRENCH_CONDITIONAL.test(clauseAfter));
export const affirmed = ({ prefix }) => !FRENCH_NEGATION.test(prefix);
export const negated = ({ prefix }) => FRENCH_NEGATION.test(prefix);
// An offer refused only for now: "nous ne pouvons pas encore vous adresser ...", "pour le
// moment, nous ne pouvons pas ...". The words have to go with that refusal: "nous n'avons
// pas encore finalisé le recrutement, mais nous ne pouvons pas ..." is final.
const FRENCH_FOR_NOW = /\b(?:pas|plus) encore\b|\bpour (?:le moment|l'instant)\b|\ba ce stade\b|\bactuellement\b/;
const refusedForNow = ({ prefix, clauseAfter }) => FRENCH_FOR_NOW.test(
  `${prefix.split(/\b(?:mais|cependant|toutefois)\b/).at(-1)} ${clauseAfter}`);

/**
 * The French rejection wording in `text`, folded, one phrase per pattern. Shared, so
 * reply-matcher.mjs and invite-match.mjs read the same email the same way.
 * @param {string} text
 * @returns {string[]}
 */
export function frenchRejections(text) {
  const folded = foldFrench(text);
  return [
    ...frenchMatches(FRENCH_REJECTION, folded, outsideCondition),
    ...frenchMatches(FRENCH_OFFER, folded, (ctx) => negated(ctx) && outsideCondition(ctx) && !refusedForNow(ctx)),
  ];
}
