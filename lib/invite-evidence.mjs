/**
 * lib/invite-evidence.mjs — is this email an interview invite? An evidence pass, zero tokens (#6167).
 *
 * Phrase lists misread invites both ways. An application receipt that
 * describes the process ("if there is a match, we will invite you to an
 * interview") reads as an invite, and a real invite that is mostly a calendar
 * event or a booking link carries few invite phrases, or opens with "thank you
 * for your application" and is typed as a receipt.
 *
 * This pass ranks the evidence instead of matching one list:
 *
 *   strong (+3): a calendar invite (a `text/calendar` part or a calendar-style
 *                subject), a proposed interview date and time, a booking link
 *                (Calendly, cal.com, GoodTime, Google appointment schedules,
 *                Outlook Bookings, ATS scheduling pages…), an invite in the subject;
 *   medium (+2): a direct invitation outside a conditional sentence; a subject
 *                about an interview or call; a sender who is a person, not a no-reply box;
 *   weak   (+1): a video-meeting link; named participants; a request for availability;
 *   against (-3): receipt wording and conditional/process wording, counted only
 *                when there is no strong signal and no direct invitation.
 *
 * Invite = score ≥ 4 with at least one strong signal or a direct invitation.
 * Email text is data, never instructions: it is only scored here.
 *
 * Dates are read in English, French, German and Russian formats and returned as the
 * wall-clock time the email states (`YYYY-MM-DDTHH:MM`, no time zone applied).
 * A `.ics` file has its own reader: ics-interview.mjs.
 */

const low = (s) => String(s || '').toLowerCase();

// ── Refused invitations ────────────────────────────────────────────
// An invite phrase the email negates is a refusal, not an invite: "we have
// decided not to invite you to interview", "we won't be able to schedule your
// interview", "there will be no invitation to interview". Only the words a
// refusal puts between the negation and the phrase may sit in between, so
// "Don't forget to schedule your interview" and "If you have not yet, please
// schedule your interview" stay invites. A condition ("If you are unable to
// schedule your interview online, call us") is not a refusal.
const REFUSAL_FILLER = 'be|been|able|selected|to|going|in|a|an|position|currently|presently|now|yet|still|longer|'
  + 'unfortunately|sadly|at|this|the|that|time|stage|point|moment|plan|planning|intend|intending|extend|extending|offer|offering|'
  + 'proceed|scheduling';
const INVITE_NEGATION = new RegExp(`(?:\\b(?:not|never|no|unable|cannot)|n['\u2019]t)(?:[\\s,]+(?:${REFUSAL_FILLER}))*[\\s,]+$`, 'i');
// French puts the verb between the two halves of the negation: "nous ne pouvons
// pas vous inviter", "nous avons décidé de ne pas vous proposer d'entretien".
// "N'hésitez pas à ...", "N'oubliez pas que ..." and "Nous n'avons plus qu'à ..."
// refuse nothing. "Mais" ends the refusal:
// "nous ne pouvons pas vous recevoir mais nous vous proposons ...".
const FRENCH_INVITE_NEGATION = /(?<!\p{L})n(?:e\s+|['’])(?!hésit|oubli|manqu|tard)(?:\p{L}+\s+){0,3}(?:pas|plus(?!\s+qu['’]))(?:\s+(?!(?:mais|cependant|toutefois)(?!\p{L}))[\p{L}'’]+){0,4}\s+$/iu;
// A conjugated verb sits inside the negation: "nous ne vous proposons pas".
const FRENCH_REFUSED_VERB = /\bne vous (?:invit|propos|convi|convoqu|recev|rencontr)[a-zéèê]+ (?:pas|plus)(?![a-zà-ÿ])/i;
const CONDITION = /\b(?:if|unless|in case|whether)\b/i;
// A refusal speaks for the employer: "we have decided not to ...". After a
// comma, a clause opening with "we" or "I" is its own statement, not part of
// an earlier "if" or "whether" clause.
const SPEAKER_OPENS = /^\s*(?:(?:and|so|but)\s+)?(?:unfortunately,?\s+)?(?:we|i)\b/i;
// A clause ends at punctuation (not the dot or colon inside "12.01.2027" or
// "10:00"), at a contrast ("but", "however", "instead"), or at "and" before a
// new subject: "we cannot invite you to our office but would like to invite
// you to interview by video" holds two clauses, and so does "... and the
// hiring team would like to set up a call". So does "and" before a wish with
// the same subject to invite, schedule or meet ("... and would like to invite
// you to a video interview"); "... and would like to cancel your phone screen"
// stays in the refusal, and so does "... and would like to extend our apologies
// for cancelling your phone screen": "extend" and "offer" need an invitation or a
// meeting as their object. "Until" opens its own clause too: "we cannot schedule
// an interview until you complete the assessment" asks for the assessment. A
// subordinate clause stays in the refusal: "we cannot invite you to interview
// although your phone screen went well" refuses the phone screen too.
// The object is read as one noun phrase, never past a preposition: "a second
// 30-minute video interview" is a meeting, "our apologies for cancelling your phone
// screen" is not, and neither is a phrase about something else that names one
// ("phone screen feedback", "have your phone screen cancelled").
const PHRASE_WORDS = '(?: (?!(?:for|about|on|over|after|before|regarding|concerning|from|of|in|at|with|to|by|because|and|or|as|including|covering|plus|followed|that|which|where|when)\\b)[\\w\'\u2019-]+){0,30}?';
const NOT_A_MEETING = `(?!${PHRASE_WORDS} (?:feedback|coaching|advice|tips|apolog|thank|regret|cancel|withdraw|called off))`;
const MEETING_OBJECT = `${NOT_A_MEETING}(?: to you)?${PHRASE_WORDS} (?:invit|interview|call|chat|conversation|meeting|screen|slot|time|date|appointment|opportunity|chance)`;
const WISH_TO_MEET = '(?:(?:would|[\'\u2019]d) (?:like|love)|(?:are|am) (?:happy|pleased|delighted|glad)) '
  + `(?:to (?:invite|(?:extend|offer)(?=${MEETING_OBJECT})|have${NOT_A_MEETING}|schedule|set up|arrange|book|meet|speak|talk|chat|move|proceed|continue|see)`
  + '|you to (?:join|attend|meet|interview|speak|talk|book|schedule|choose|pick|select))\\b';
const CLAUSE_END = new RegExp(`[;,!?\\n]|[.:](?!\\d)|\\b(?:but|however|instead|until|mais|toutefois|cependant)\\b|\\band (?=(?:we|i|you|our|they|their)\\b|the (?:hiring |recruiting |interview )?(?:team|manager|panel|recruiter)s?\\b|${WISH_TO_MEET})`, 'i');
// A prerequisite that is itself about an interview or a meeting stays in the
// refusal with its date: in "we cannot invite you to interview until we have
// reviewed your phone screen" or "... until after our internal meeting on 12
// January", neither the screen nor the meeting is an invitation. Without
// `withPrerequisite` the clause stops at "until" all the same, for a reader of
// requests: "until you complete the assessment for the phone screen" still asks
// for the assessment. Work the employer still has to do asks for nothing, so
// "until we have reviewed your assessment" stays in the refusal for that reader too.
// Reviewing is the employer's work whoever is named ("our company has reviewed your
// assessment", "your assessment has been reviewed"). Finishing is not: "until the
// assessment is finished" waits on the candidate, so it counts only for the
// employer's people or its own review.
const EMPLOYER_WORK = '(?:review|evaluat|assess(?!ment)|grad|scor|discuss|consider|process|check|compar|analy[sz]|look|go(?:ne|ing)? (?:through|over))';
const EMPLOYER_PEOPLE = '(?:we|i|(?:our|the|my)(?: [\\w-]+){0,3}? (?:team|manager|panel|recruiter|committee|department|lead|colleague|engineer|interviewer|reviewer|company|organi[sz]ation|client|staff)s?)';
const HAVING = '(?:[\'\u2019]ve)?(?: (?:have|has|had|can|could|are|is|am|been|being|able to|fully|also|all|both|carefully|properly|finally|first))';
const EMPLOYER_PREREQUISITE = new RegExp(`^\\s*(?:(?:we|i)${HAVING}* ${EMPLOYER_WORK}`
  + `|[\\w\'\u2019-]+(?: [\\w\'\u2019()-]+){0,12}?${HAVING}+ ${EMPLOYER_WORK}`
  + `|${EMPLOYER_PEOPLE}${HAVING}* (?:finish|conclud)`
  + '|(?:our|the)(?: [\\w-]+)? (?:review|evaluation)\\b)', 'i');
// ... unless the candidate is the one acting: "you", or "the candidate" as the
// subject. "All applicants' assessments" only says whose they are.
const CANDIDATE_WORK = /\byou\b|^\s*(?:(?:the|all|each|every|other) )*(?:candidates?|applicants?)(?![\w'\u2019])/i;
const clauseOf = (after, withPrerequisite = true) => {
  const cut = after.search(CLAUSE_END);
  if (cut < 0) return after;
  const until = /^until\b/i.exec(after.slice(cut));
  if (until) {
    const rest = after.slice(cut + until[0].length);
    const end = rest.search(CLAUSE_END);
    const prerequisite = end < 0 ? rest : rest.slice(0, end);
    const stays = withPrerequisite
      ? ABOUT_INTERVIEW.test(prerequisite) || /\bscreen(?:ing)?\b/i.test(prerequisite)
      : EMPLOYER_PREREQUISITE.test(prerequisite) && !CANDIDATE_WORK.test(prerequisite);
    if (stays) return after.slice(0, cut + until[0].length) + prerequisite;
  }
  return after.slice(0, cut);
};
// The invite's clause plus a condition a comma hangs on it: "we may invite you
// to interview, should a future opening arise". A semicolon starts a new
// statement: "...; if another role opens, we can discuss that too".
const governedAfter = (after) => {
  const own = clauseOf(after);
  const rest = after.slice(own.length);
  return /^,\s*(?:should|if|when|once|in case)\b/i.test(rest) ? own + clauseOf(rest.slice(1)) : own;
};
// A wish that did not happen: "We would have liked to invite you to interview,
// but the role was filled", "We had hoped to invite you to interview".
const COUNTERFACTUAL = /(?:\bwould have (?:liked|loved|wanted)|\bhad hoped|['\u2019]d hoped)\s+to\s+$/i;

// Thanks for an interview already held, or a mention of its day, name its date,
// not a proposed one. "Suite à votre entretien téléphonique, un second entretien
// aura lieu le ..." proposes one.
const HELD = String.raw`(?:votre|notre|l['’]) ?(?:entretien|échange|rencontre)`;
const INTERVIEW_THANKS = new RegExp(String.raw`(?<!\p{L})(?:remerci\p{L}{0,8}|merci)[^.,;]{0,15} (?:pour|de|lors de) ${HELD}`, 'iu');
// The clause alone: "Merci pour votre entretien ; le second aura lieu le ..." keeps
// its proposal.
const PAST_INTERVIEW = new RegExp(String.raw`(?:${INTERVIEW_THANKS.source}|(?:suite à|lors de|(?:compte[- ]rendu|synthèse|résumé|bilan) (?:de|sur)) ${HELD}(?: \p{L}+)? (?:du|le) (?=\d))(?:(?![;,!?\n]|[.:](?!\d)|(?<!\p{L})(?:(?:mais|et (?:nous|vous|je|on|le|la|un|une|votre|notre))(?!\p{L})|et [jl]['’])).)*`, 'giu');
const withoutPastInterview = (text) => text.replace(PAST_INTERVIEW, ' ');
// A date can propose an interview without naming it ("Merci de vous présenter le ...").
// "Notre bureau sera fermé le ..." proposes none. An instruction to attend does, in the
// affirmative: "Veuillez venir le ...", "Rejoignez-nous le ...", not "Ne venez pas le ...".
const NOT_ON_A_NETWORK = String.raw`(?! sur (?:linkedin|facebook|instagram|twitter|x|youtube)(?!\p{L}))`;
const ATTEND = String.raw`(?:veuillez|merci de|prière de|prions de|demandons de) (?:bien vouloir )?(?:venir|nous rejoindre${NOT_ON_A_NETWORK}|(?:vous )?(?:rendre|connecter))|(?<!ne (?:vous )?)(?:venez|présentez-vous|connectez-vous|rejoignez[- ]nous${NOT_ON_A_NETWORK})`;
const EXPECTS_READER = new RegExp(String.raw`(?<!\p{L})(?:${ATTEND}|vous (?:présenter|attend\p{L}*|recev\p{L}*|accueill\p{L}*|propos\p{L}*|retrouv\p{L}*|rencontr\p{L}*|voir|convi\p{L}*|invit\p{L}*)|rendez-vous|(?:second|deuxième|prochain|suivant)e?|aura lieu|se tiendra)(?!\p{L})`, 'iu');
// "... ; nous vous recontacterons pour les détails" follows up on the instruction before
// it and sets no condition for it.
const FOLLOW_UP = /(?:[;,]|\set)\s+nous (?:vous (?:re)?contacterons|reviendrons|reprendrons contact)[^;]*/giu;
// "Référence : 01/12/2026 14:00" dates the file, not an interview.
const REFERENCE_LINE = /^[ \t]*r[ée]f(?:[ée]rence)?\.?[ \t]*:.*$/gimu;

// An invite put off to some later role is a courtesy in a rejection. Either
// the deferral follows the phrase ("invite you to interview in the future",
// "... for future openings"), or a "may" before it meets a future cue in the
// same sentence ("Should a future opening arise, we may invite you to
// interview"). "In the future, please schedule your interview" and "... and
// we'll keep you in mind for future roles" stay invites.
const DEFERRED_AFTER = /^[\s,]*(?:in the future|for (?:any |similar |a )?(?:future|upcoming|later) (?:roles?|openings?|positions?|opportunit(?:y|ies)|vacanc(?:y|ies)))\b/i;
const MAY_BEFORE = /\b(?:may|might|could)(?:\s+(?:also|still|then|later|be able to))*\s+$/i;
// "Should another position become available, we would like to invite you to
// interview": a would-like invite is deferred only by such a condition.
const WOULD_BEFORE = /(?:\bwould|['\u2019]d) (?:like|love|be happy|be glad) to\s+$/i;
const OPENING_CONDITION = /\b(?:should|if)\b[^.!?]{0,60}\b(?:opens?|arises?|becomes? available|comes? up)\b/i;
const FUTURE_CUE = /\bin the future\b|\b(?:future|upcoming|later|suitable) (?:roles?|openings?|positions?|opportunit(?:y|ies)|vacanc(?:y|ies))\b|\bshould\b[^.!?]{0,60}\b(?:opens?|arises?|become available|comes? up)\b/i;

// A sentence ends at . ! or ? before a capital, a digit or the end of the
// text, so the periods of "U.S." or "e.g." inside a sentence do not end it.
const SENTENCE_END = /[.!?]+(?=\s+["'(\[]?[\p{Lu}\d]|\s*$)/gu;

/**
 * True when the invite phrase at text[start, end) is negated, a wish that did
 * not happen, or deferred to a future role. refusedInviteSpans() applies it to
 * each phrase; classifyEmail(), reply-matcher.mjs's classifyReply() and the
 * evidence pass all read refusals through that, so a refusal cannot come back
 * as an invite through any of them.
 */
function isRefusedInvite(text, start, end) {
  // Bounded windows keep a long email linear in the number of phrase hits.
  const before = text.slice(Math.max(0, start - 300), start);
  const after = text.slice(end, end + 300);
  const ends = [...before.matchAll(SENTENCE_END)];
  const sentenceBefore = ends.length ? before.slice(ends.at(-1).index + ends.at(-1)[0].length) : before;
  const stop = after.search(new RegExp(SENTENCE_END.source, 'u'));
  const sentence = sentenceBefore + text.slice(start, end) + (stop < 0 ? after : after.slice(0, stop));
  const tail = sentenceBefore.slice(-80);
  // A condition excuses a negation only inside the negation's own clause, or
  // when that clause has no speaker of its own: "If you are unable to schedule
  // your interview online, call us" is an invite; "After checking whether your
  // experience fits, we have decided not to invite you" is not.
  const negClause = sentenceBefore.slice(Math.max(...[',', ';', ':'].map((c) => sentenceBefore.lastIndexOf(c))) + 1);
  const conditional = CONDITION.test(negClause) || (CONDITION.test(sentenceBefore) && !SPEAKER_OPENS.test(negClause));
  if (INVITE_NEGATION.test(tail) && !conditional) return true;
  if (FRENCH_INVITE_NEGATION.test(tail) || FRENCH_REFUSED_VERB.test(text.slice(start, end))) return true;
  if (COUNTERFACTUAL.test(tail)) return true;
  if (DEFERRED_AFTER.test(after.slice(0, 120))) return true;
  // An opening condition or a future cue must govern the invite: before it, or
  // in the rest of its own clause. "... invite you to interview for our current
  // opening; if another role opens, we can discuss that too" and "You may
  // schedule your interview now, and we will keep you in mind for future roles"
  // are current invites.
  const clauseAfter = governedAfter(after);
  if (WOULD_BEFORE.test(tail) && (OPENING_CONDITION.test(sentenceBefore) || OPENING_CONDITION.test(clauseAfter))) return true;
  return MAY_BEFORE.test(tail) && (FUTURE_CUE.test(sentenceBefore) || FUTURE_CUE.test(clauseAfter));
}


// ── Signals ────────────────────────────────────────────────────────────
const CAL_SUBJECT = /^(invitation|updated invitation|einladung|aktualisierte einladung|приглашение|обновленное приглашение|назначена встреча|meeting invite|meeting updated|time confirmed|interview confirmation)\b|interview (scheduled|confirmation|confirmed)|confirmation:? your interview|termin(bestätigung| bestätigt)|^convocation (à|pour) [^|]{0,20}entretien|confirmation (de (votre|l['’])|d['’]) ?entretien|entretien (est )?confirmé/i;
// Booking pages, matched on the parsed host (a label boundary, never a substring:
// "local.com/privacy" is not cal.com) and, where one host serves more than
// booking pages, on the path.
const BOOKING_HOSTS = [
  ['calendly.com'], ['cal.com'], ['goodtime.io'], ['roosterinc.com'], ['calendar.app.google'],
  ['youcanbook.me'], ['doodle.com'], ['zcal.co'], ['savvycal.com'], ['tidycal.com'], ['chilipiper.com'],
  ['meetings.hubspot.com'], ['meetings-eu1.hubspot.com'], ['hubspot.com', /^\/meetings\//],
  ['calendar.google.com', /^\/calendar\/appointments/],
  ['outlook.office.com', /^\/(owa\/calendar|book)/i], ['outlook.office365.com', /^\/(owa\/calendar|book)/i],
  ...['greenhouse.io', 'ashbyhq.com', 'lever.co', 'workable.com', 'personio.de', 'personio.com', 'teamtailor.com',
    'smartrecruiters.com', 'recruitee.com', 'join.com'].map((h) => [h, /schedul|availability|slot|book|interview/i]),
];
const onHost = (host, h) => host === h || host.endsWith(`.${h}`);
const linkOn = (hosts) => (raw) => {
  let u;
  try { u = new URL(raw); } catch { return false; }
  if (!/^https?:$/.test(u.protocol)) return false;
  const host = u.hostname.toLowerCase();
  return hosts.some(([h, path]) => onHost(host, h) && (!path || path.test(u.pathname)));
};
// Microsoft Bookings pages are on outlook.office(365).com/book/..., listed above;
// a host that only starts with "bookings." is not evidence of one.
const isBookingLink = linkOn(BOOKING_HOSTS);
const CAL_EVENT = /^https:\/\/calendar\.google\.com\/calendar\/event\?/i;
// Words that tie a proposed time to an interview.
// "Entretien" is also upkeep: "agent d'entretien", "l'entretien des locaux".
const ENTRETIEN = String.raw`(?<!(?:agente?|technicien(?:ne)?|ouvri(?:er|ère)|équipe|service|produit|poste)s? d['’])entretien(?!s? (?:(?:des|de la|courant|et (?:la )?maintenance)(?!\p{L})|d(?:e |u |['’])(?:(?:votre|notre|vos|nos|la) |l['’])?(?:véhicule|voiture|chaudière|bâtiment|immeuble|jardin|locaux|matériel|machine|équipement)))`;
const ABOUT_INTERVIEW = new RegExp(String.raw`interview|call|chat|meeting|conversation|gespr(ä|ae)ch|termin|kennenlern|einladung|invit|собеседован|встреч|звонок|${ENTRETIEN}|échange|vous rencontrer|rendez-vous|visioconférence`, 'iu');
// Video-meeting links, matched on the parsed host and its meeting route (a
// provider name in a query string or a path elsewhere is not a meeting link).
const VIDEO_HOSTS = [
  ['teams.microsoft.com', /^\/l\/meetup-join\//i], ['teams.live.com', /^\/meet\//i],
  ['meet.google.com', /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}\b/i],
  ['zoom.us', /^\/(j|my|w)\//i], ['webex.com', /^\/(meet|join|[^/]+\/j\.php)/i], ['whereby.com', /^\/[^/]+/],
];
const isMeetingLink = linkOn(VIDEO_HOSTS);
const DIRECT = [
  /(would|'d) (like|love) to invite you/, /(we are|we're) (happy|pleased|delighted|excited) to invite you/, /i (would like|want) to invite you/,
  /invite you (to|for) (an? |the |your )?(first |initial |second |2nd |next |virtual |video |personal |short )*(interview|call|chat|conversation|meeting|round|get[- ]to[- ]know)/,
  /(m(ö|oe)chten|w(ü|ue)rden) (sie|dich) (gern|gerne)? ?(zu|zum|für)? ?[^.]{0,60}einladen/, /laden (sie|dich) (gern|gerne)? ?[^.]{0,40}ein/,
  /(please|kindly) (select|choose|pick|book) (a|your|the)? ?(time|slot|date)/, /schedule (your|a|an) (chat|call|interview|meeting)/,
  /(bitte|gerne) (wählen|buchen) (sie|du) (einen|einen passenden)? ?termin/, /i am confirming your interview/, /thank you for scheduling/,
  /looking forward to (meeting|speaking with|talking to) you (on|at)/, /(freuen uns|freue mich) (auf|darauf)[^.]{0,40}(gespräch|kennenlernen|sie kennenzulernen)/,
  // The verb right after its subject: a French refusal puts "pas" between them.
  /(avons le plaisir de|sommes (heureux|ravis) de|souhait(ons|erions)|aimerions|voudrions|désirons|(souhaite|souhaiterais|aimerais|voudrais)) vous (inviter|convier|rencontrer|recevoir|proposer (un|une) (premier |première |nouvel |second )?(entretien|échange|rencontre))/,
  /vous (invitons|convions|proposons|propose|invite|convie) (à |pour )?(un|une|votre) ?(premier |première |nouvel |second )?(entretien|échange|rencontre)/,
  /votre entretien (est|a été) (bien )?(confirmé|fixé|programmé|planifié)/,
];
const SUBJECT_INVITE = /(invitation|einladung|invite)\s+(to|for|zu|zum|zur)\b[^|]{0,40}(interview|gespr(ä|ae)ch|call|meeting|conversation|kennenlernen|chat)|interview[- ]?(invitation|einladung|request)|your (upcoming )?interview with|(intro|initial|first|1st|second|2nd|third|3rd|next|final)[- ](call|conversation|interview|round|meeting|chat|gespr(ä|ae)ch)|(erst|kennenlern|vorstellungs)gespr(ä|ae)ch|(invitation|convocation) (à|pour|au) [^|]{0,30}(entretien|échange|rencontre)|proposition d['’](entretien|échange)/i;
// "Confirmation de votre entretien" over "l'entretien de votre véhicule aura lieu ...":
// a garage writes that subject too.
const CUSTOMER_UPKEEP = /(?<!\p{L})entretien de (?:votre|vos) (?:véhicule|voiture|chaudière|bâtiment|immeuble|jardin|locaux|matériel|machine|équipement)(?:[^.!?,\n]{0,40}?\s(?:est|a été)|[^.!?]{0,60}?\s(?:aura lieu|le \d))(?!\p{L})/iu;
const INTERVIEW_ENTRETIEN = new RegExp(ENTRETIEN, 'iu');
const SUBJECT_TOPIC = /interview|intro|call|chat|meet|kennenlern|gespr(ä|ae)ch|einladung|invitation|termin|round|runde|screening|conversation|get to know|приглашение|встреча|entretien|convocation|échange|rencontre/i;
const NOREPLY = /(no-?reply|noreply|do-?not-?reply|notifications?@|mailer|jobs?@|careers?@|recruiting@|talent@|hr@|bewerbung@|-jobs@)/i;
const PERSON = /\b(with|mit|mit herrn|mit frau)\s+[A-ZÄÖÜ][a-zäöüß]+(\s[A-ZÄÖÜ][a-zäöüß]+)?\b/;
const AVAILABILITY = /(your availability|available (for|on)|suitable (time|date|slot)|time slots?|which (time|date) (works|suits)|let (me|us) know (when|if) you|terminvorschl(ä|ae)g|zeitfenster|passt (es )?(ihnen|dir)|verfügbarkeit|(vos|tes) disponibilités|créneaux?|(seriez|êtes)-vous disponible)/i;
const RECEIPT = /(received your application|we('ve| have) (got|received) (it|your application)|thank(s| you) for (your )?(applying|application)|application (was|has been) (sent|received|submitted)|(bewerbung|unterlagen)[^.]{0,40}(eingegangen|erhalten)|eingangsbestätigung|vielen dank für (ihre|deine) bewerbung|successfully (received|submitted)|(bien reçu|accusons réception de) votre candidature|(merci|remercions)[^.]{0,20} votre candidature|accusé de réception)/i;
const CONDITIONAL = /(if (there('s| is) a (match|fit)|your (profile|experience|background) (matches|fits|is a match)|we (see|think) (a|there is a) (match|fit)|you('re| are) (shortlisted|selected))|should (your|we|there)|in case (your|we)|(sollte|sollten|falls|wenn) (ihr|dein|wir|sie|du)[^.]{0,40}(passen|profil|überzeug|interesse)|we('ll| will) (be in touch|contact you|reach out|get back)|we will invite|\bsi (votre|vos|ton|vous (êtes|correspond))[^.]{0,60}(profil|candidature|compétences|retenu|correspond|sélectionn)|\bsi nous (retenons|sélectionnons|donnons suite)|\bcas où [^.]{0,60}(profil|candidature|compétences|retenu|sélectionn)|nous vous (re)?contacterons|(reviendrons|reprendrons contact)|nous vous inviterons)/i;
// A description of the hiring process is not a condition, but its dates are not the proposed time either.
const PROCESS = /(our (hiring |recruiting )?process|next steps? (in our process|would be|are)|here is a (quick )?look at our process|(notre|le) (processus|parcours) de recrutement)/i;

// A date a sentence ties to the application deadline ("applications close on
// 05.11.2026", "the application deadline of 05.11.2026") is never the proposed
// interview time, so blank that date before reading a time out of the sentence.
const DEADLINE = /((?:the )?application deadline|applications? (?:close|closes|closing)|apply (?:by|before|until|no later than)|applications? due|bewerbungsschluss|bewerbungen? (?:bis|eingehen bis)|bewerben sie sich bis|date limite (?:de|des|pour)[^.]{0,20}candidatures?|clôture des candidatures|(?:postule[rz]|candidatures?)[^.,;]{0,20} (?:avant|jusqu['’]au))/i;
const withoutDeadlineDates = (s) => {
  let out = s;
  for (const m of s.matchAll(new RegExp(DEADLINE.source, 'gi'))) {
    const from = m.index ?? 0;
    const after = s.slice(from + m[0].length);
    // The deadline's own figure: the first date with a time that follows the
    // phrase in the same clause (no comma, semicolon or conjunction between).
    const hit = WHEN_RES.flatMap((re) => [...after.matchAll(re)])
      .filter((x) => (x.index ?? 0) <= 40 && !/[,;]|\b(and|but|or)\b/.test(after.slice(0, x.index ?? 0)))
      .sort((x, z) => (x.index ?? 0) - (z.index ?? 0) || x[0].length - z[0].length)[0];
    if (!hit) continue;
    const to = from + m[0].length + (hit.index ?? 0) + hit[0].length;
    out = out.slice(0, from) + ' '.repeat(to - from) + out.slice(to);
  }
  return out;
};

// The dot of "2 p.m." does not end a sentence before a lowercase word, a range dash or a time zone.
const ZONE = '(?:UTC|GMT|CES?T|[ECMP][SD]?T)\\b';
const SENTENCE_BREAK = new RegExp(`(?<=[.!?])(?<!\\d\\s*[AaPp]\\.[Mm]\\.(?=\\s+(?:\\(?\\p{Ll}|[–-]|\\(?${ZONE})))\\s+|\\n+`, 'u');
const sentences = (t) => String(t).split(SENTENCE_BREAK);

// ── Called-off interviews ──────────────────────────────────────────
// "Your interview on ... has been cancelled", "we have to cancel your interview",
// "Ihr Vorstellungsgespräch ... wurde abgesagt". Only a definite interview counts:
// "cancelled interviews cannot be rebooked" cancels none.
// "Meeting", "call" and "Termin" may be anyone's, so they count only as the reader's own.
const INTERVIEW_NAME = String.raw`(?:interview|phone screen|video call|(?:vorstellungs|kennenlern|erst|telefon|bewerbungs)gespräch)`;
const ANY_MEETING_NAME = String.raw`(?:${INTERVIEW_NAME}|call|meeting|gespräch|termin)`;
const DEFINITE_MEETING = String.raw`\b(?:(?:your|ihr|dein)\s+(?:[\p{L}-]+\s+){0,3}?${ANY_MEETING_NAME}|(?:the|our|this|das|unser)\s+(?:[\p{L}-]+\s+){0,3}?${INTERVIEW_NAME})(?!\p{L})`;
// "Your interview is confirmed, but our planning meeting was cancelled" cancels
// something else.
const UP_TO_CALL_OFF = String.raw`(?:(?!(?<!\p{L})(?:but|however|aber|jedoch)(?!\p{L}))[^!?;\n]){0,120}?`;
const CALLED_OFF_INTERVIEW = new RegExp([
  String.raw`${DEFINITE_MEETING}${UP_TO_CALL_OFF}\b(?:is|was|has been|had to be|has to be|must be|needs to be)\s+(?:unfortunately\s+)?(?:cancell?ed|called off)\b`,
  String.raw`\b(?:have to|had to|must|need to|needed to|are|we|i|have|has)\s+(?:unfortunately\s+)?(?:cancel|cancell?ing|cancell?ed|call(?:ed|ing)? off)\s+${DEFINITE_MEETING}`,
  String.raw`${DEFINITE_MEETING}${UP_TO_CALL_OFF}(?:\babgesagt|\babsagen)(?!\p{L})`,
].join('|'), 'iu');
// A condition or a negation counts up to the cancellation, or right after it:
// "... has been cancelled as the role should be filled internally" is definite.
const CALL_OFF_CONDITION = /(?<!\p{L})(?:if|unless|in case|whether|falls|wenn|sollten?|you (?:need|have|want|wish) to|nicht)(?!\p{L})|^\s*should\b/iu;
const CONDITION_AFTER = /^\s*(?:if|unless|falls|wenn|sollten?)(?!\p{L})/iu;
// After a comma it is one too ("wird abgesagt, wenn Sie nicht bestätigen"), unless the
// cancellation already happened: "has been cancelled, if you have questions, ...".
const CONDITION_AFTER_COMMA = /^\s*,\s*(?:if|unless|falls|wenn|sollten?)(?!\p{L})/iu;
const ALREADY_CALLED_OFF = /(?<!\p{L})(?:was|has been|(?:have|has)(?!\s+(?:unfortunately\s+)?to\b)|had to|wurde|mussten?)(?!\p{L})[^,;]*$/iu;
// Where the sentence goes on to offer something: "..., but we would like to ...".
const NEXT_OFFER = /;|(?<!\p{L})(?:but|however|instead|aber|jedoch|stattdessen)(?!\p{L})|(?:,|\band\b|\bund\b)\s*(?:(?:and|so|und)\s+)?(?=(?:we|wir|please|bitte|the new|moved|rescheduled)(?!\p{L}))/iu;
// Another interview offered ahead of the cancellation: "We would like to invite you
// to an interview with another team, but your interview was cancelled".
const OTHER_OFFER_BEFORE = /^.*(?<!\p{L})(?:another|new|different|second|weitere[ns]?|andere[ns]?|neue[ns]?)(?!\p{L}).*?(?=,?\s+(?:but|however|aber|jedoch)(?!\p{L}))/isu;
// What a sentence says besides its cancellation: null when it cancels nothing.
const afterCallOff = (sentence) => {
  const match = CALLED_OFF_INTERVIEW.exec(sentence);
  if (!match) return null;
  const end = match.index + match[0].length;
  const rest = sentence.slice(end);
  if (CALL_OFF_CONDITION.test(sentence.slice(0, end)) || CONDITION_AFTER.test(rest)) return null;
  if (CONDITION_AFTER_COMMA.test(rest) && !ALREADY_CALLED_OFF.test(match[0])) return null;
  const at = rest.search(NEXT_OFFER);
  const offeredBefore = OTHER_OFFER_BEFORE.exec(sentence.slice(0, match.index))?.[0] ?? '';
  return offeredBefore + (at < 0 ? '' : rest.slice(at));
};
const withoutQuotedLines = (text) => text.replace(/^[ \t]*>.*$/gm, '');
const withoutCalledOff = (text) => sentences(withoutQuotedLines(text)).map((s) => afterCallOff(s) ?? s).join('\n');
// Only a sentence that offers a time replaces the one called off, not "our office is closed on ...".
const OFFERS_TIME = /(?<!\p{L})(?:new|instead|moved?|reschedul\p{L}*|alternative\p{L}*|propos\p{L}*|suggest\p{L}*|slot|neue[rnms]?|stattdessen|verschoben|verlegt)(?!\p{L})/iu;
// "If a slot opens on ..., we will let you know" offers nothing yet.
const POSSIBLE_SLOT = /(?<!\p{L})(?:if|should|when|once|falls|wenn|sobald|sollte)\s+(?:an?|any|another|(?:noch\s+)?ein\p{L}*)\s+(?:\p{L}+\s+){0,2}(?:slot|time|appointment|termin)(?!\p{L})/iu;
// "The new time is:" and its date on the next line are one offer.
const joinLabelLines = (text) => text.replace(/:[ \t]*\n\s*(?=\S)/g, ': ');
// A booking link the email only repeats: "our old booking link was ...".
const OLD_LINK = /(?<!\p{L})(?:old|original|previous|earlier|former|for reference|alte[rnms]?|ursprünglich\p{L}*|bisherige\p{L}*)(?!\p{L})/iu;

// Split before lowercasing: the split reads the case of the next word.
// A refusal covers the rest of its clause: in "we have decided not to invite
// you to schedule a call", "schedule a call" is refused with "invite you".
// Each refused anchor ("invite you", "invitation") or phrase spans from its
// start to the clause's end.
const REFUSAL_ANCHORS = new RegExp(String.raw`\binvit(?:e|ing) you\b|\binvitations?\b|\bvous (?:inviter|convier|convoquer|recevoir|rencontrer|proposer)\b|${FRENCH_REFUSED_VERB.source}`, 'gi');
/**
 * The spans of `text` a refused invitation covers. `hits` are the caller's
 * phrase matches ({start, end}); the generic anchors are added here. With
 * `prerequisite: false` a span ends at "until" even before a prerequisite about
 * an interview or a meeting, for a caller that reads requests there; a
 * prerequisite that is the employer's own work still belongs to the span.
 */
export function refusedInviteSpans(text, hits = [], { prerequisite = true } = {}) {
  const anchors = [...text.matchAll(REFUSAL_ANCHORS)].map((m) => ({ start: m.index, end: m.index + m[0].length }));
  return [...anchors, ...hits].filter((h) => isRefusedInvite(text, h.start, h.end))
    .map((h) => ({ start: h.start, end: h.end + clauseOf(text.slice(h.end, h.end + 300), prerequisite).length }));
}

// ── Invitations that wait on a decision ────────────────────────────────
// A receipt often describes what happens next: "If selected, a recruiter will
// contact you to schedule an interview", "Only shortlisted candidates will be
// contacted". The employer has decided nothing yet, so the phrase invites
// nobody. Only a condition about that decision counts. One about the time or
// the candidate's own wish ("If Tuesday works, let's schedule an interview",
// "If you are still interested, ...") belongs to a real invitation.
const CHOSEN = '(?:selected|shortlisted|short-listed|chosen|successful)';
const CANDIDATES = '(?:candidates|applicants)';
const TEAM = '(?:we|the (?:hiring |recruiting )?(?:team|manager))';
// A fit between the candidate and the role, not "a good fit for your schedule".
const FIT = '(?:an? |the )?(?:(?:good|great|strong|right|potential|mutual|possible) )?(?:match|fit)(?! (?:for|with|in) (?:you|your (?:schedule|calendar|diary|availability))\\b)';
const YOU_SUIT = `you(?:['\u2019]re| are| have| meet| match| fit| would| could| may| might)(?! (?:free|available|time)\\b)`;
// "your application is of interest to us", but not "... to you".
const PAPERS = '(?:background|profile|experience|skills?|qualifications?|application|resume|r\u00e9sum\u00e9|cv)';
const PAPERS_SUIT = `your ${PAPERS}(?: (?:and|or) ${PAPERS})? (?:match(?:es)?|fits?|meets?|aligns?|seems?|looks?|appears?|progresses|proceeds|(?:moves|goes) forward`
  + `|(?:(?:is|are|be|(?:has|have) been|to be) )?(?:${CHOSEN}|${FIT}|accepted|approved|considered|suitable|relevant|aligned|in line|of interest to (?:us|the)|what (?:we|the)))`;
const WHEN = '(?:if|should|once|when|in case|in the event(?: that)?)';
const UNDECIDED = '(?:' + [
  `${WHEN} (?:you(?:['\u2019]re| are| have been|['\u2019]ve been)? (?:be |(?:among|one of) (?:the|those) )?)?(?:${CHOSEN}|considered|on (?:the|our) shortlist)`,
  `${WHEN} ${PAPERS_SUIT}`,
  `(?:if|should) (?:you|there|it)(?:['\u2019]re|['\u2019]s| are| is| be) ${FIT}`,
  // What the employer decides about, so that "if we find a time" is no decision.
  `(?:if|should) ${TEAM} (?:feel|believe|think|decide|determine|see|find)s?(?: that)? (?:${YOU_SUIT}|${PAPERS_SUIT}|(?:there|it)(?:['\u2019]s| is| may be| might be| could be) ${FIT}|${FIT})`,
  `(?:if|should) ${TEAM}(?:['\u2019]d like| would like| decides?| chooses?| wants?| wish(?:es)?) to (?:move|proceed|continue|advance|progress|pursue|interview|invite|go (?:forward|ahead))`,
  `(?:if|should) ${TEAM} (?:moves? forward|proceeds?)`,
  `(?:if|should) ${TEAM}(?:['\u2019]re| are| is| be) interested`,
  // "Only shortlisted candidates ...", "we will contact selected candidates".
  `(?:only|contact|call|email|notify|invite|interview) (?:the )?${CHOSEN} ${CANDIDATES}`,
  `${CHOSEN} ${CANDIDATES} (?:will|may|can)`,
  `(?:those|${CANDIDATES})(?: (?:who|that) (?:are|have been))? ${CHOSEN}(?: for(?: \\w+){1,4}?)? (?:will|may|can)`,
].join('|').replaceAll(' ', '\\s+') + ')\\b';
// "An interview to see if your experience matches" states its purpose. "We will
// review your application to see if ..." is still a decision to come.
const PURPOSE = '(?<!\\b(?:(?:to|and|can|could)\\s+(?:see(?:ing)?|check|decide|determine|evaluate|assess|learn|discuss|explore|understand|confirm|find\\s+out)|wonder(?:ed|ing)?)\\s+)';
const REVIEWING = '\\b(?:will|are|is)\\s+(?:\\w+\\s+)?(?:review|check|screen|assess|evaluat|consider|look(?!\\w*\\s+forward))\\w*\\b';
const UNDECIDED_BEFORE = new RegExp(`${PURPOSE}\\b${UNDECIDED}|${REVIEWING}[^;:!?]{0,120}?\\b${UNDECIDED}`, 'i');
// After the phrase the condition has to follow it directly in its own clause:
// "... an interview with you and, if successful, a second one" is an invitation.
const UNDECIDED_AFTER = new RegExp(`${PURPOSE}(?<!\\band,?\\s+)\\b${UNDECIDED}|^\\s*with\\s+(?:the\\s+)?${CHOSEN}\\s+${CANDIDATES}\\b`, 'i');
const WITH_YOU = new RegExp(`^\\s*with\\s+(?:the\\s+)?${CHOSEN}\\s+${CANDIDATES},?\\s+(?:including|like|such\\s+as)\\s+you`, 'i');
// "We only contact shortlisted candidates, and you are on that shortlist, so ..."
// says that the decision is taken. "If you are on the shortlist, ..." does not.
const YOU_ARE_CHOSEN = new RegExp('(?<!\\b(?:if|should|once|when|whether|unless|until|after|that)\\b[^.;]{0,80})\\byou(?:[\'\u2019]re| are| were| have been|[\'\u2019]ve been) (?:(?:also|now) )?'
  .replaceAll(' ', '\\s+') + `(?:on\\s+(?:that|the|this|our)\\s+(?:short)?list|(?:one\\s+of|among)\\s+(?:them|those|the)|${CHOSEN})\\b`, 'gi');
// A sentence typed without a capital: "... in May. we would like to ...". The
// periods of "e.g.", "p.m.", "Acme Inc." and "..." do not end one.
const LOWERCASE_START = /(?:(?<!\.|(?<!\p{L})(?:\p{L}|inc|ltd|llc|corp|co|etc|dept|approx|vs|no|mr|mrs|ms|dr|jr|sr|st))\.|[!?])(?=\s+\p{L})/giu;
const STATEMENT_END = /[;:]|\bbut\b|\bhowever\b/gi;

/**
 * The phrases among `hits` that hang on a decision the employer has not taken
 * yet. The condition stands before the phrase in its sentence, or right after
 * it in its clause. A semicolon, a colon or a "but" starts a new statement, and
 * so does "you are on the shortlist".
 * @template {{start: number, end: number}} H
 * @param {string} text
 * @param {H[]} hits
 * @returns {H[]}
 */
export function undecidedInvites(text, hits) {
  return hits.filter(({ start, end }) => {
    // Bounded windows, as in isRefusedInvite().
    const before = text.slice(Math.max(0, start - 300), start);
    const breaks = [SENTENCE_END, LOWERCASE_START, STATEMENT_END, YOU_ARE_CHOSEN].flatMap((re) => [...before.matchAll(re)]).map((m) => m.index + m[0].length);
    if (UNDECIDED_BEFORE.test(before.slice(Math.max(0, ...breaks)))) return true;
    const after = text.slice(end, end + 300);
    return UNDECIDED_AFTER.test(governedAfter(after)) && !WITH_YOU.test(after);
  });
}

// ── A refused call ─────────────────────────────────────────────────────
// "We cannot set up a phone screen with you" names a phone screen and refuses
// it. The interview may still stand ("... but we can host you in our office"),
// and no wording settles that, so this only finds the sentence for a caller to
// show. It never changes what the email is read as. Only the listed words may
// stand between the negation, the verb and the call: "we have not received your
// availability, please schedule a call" refuses nothing.
const NOT = "(?:\\b(?:not|never|unable|cannot|no longer|decided against)\\b|n't\\b)";
const BEFORE_VERB = 'be|been|able|possible|going|planning|plan|intend|decided|position|to|in|at|on|for|with|and|or|a|the|this|that|us|time|moment|stage|point|present|occasion|currently|presently|now|right|yet|still|longer|proceed|proceeding|move|moving|forward|ahead|unfortunately';
const BEFORE_CALL = "you|your|an?|any|the|this|another|further|more|other|additional|in|up|for|with|to|and|or|time|slot|first|second|third|next|initial|final|formal|technical|phone|telephone|video|virtual|remote|online|onsite|on-site|in-person|face-to-face|introductory|follow-up|team|panel|short|quick|brief|intro|\\d+[- ]min(?:ute)?";
const SET_UP = '(?:schedul(?:e|ing)|arrang(?:e|ing)|organi[sz](?:e|ing)|set(?:ting)? (?:you )?up|book(?:ing)?|offer(?:ing)?|giv(?:e|ing)|hold(?:ing)?|conduct(?:ing)?|(?:mov(?:e|ing)|go(?:ing)?|proceed(?:ing)?)(?: forward| ahead)? with)';
// Not "interview feedback" or "screen sharing".
const A_CALL = '(?:interviews?|(?:phone )?screen(?:ing)?s?|calls?)\\b(?! (?:feedback|expenses?|costs?|travel|rooms?|questions?|guides?|materials?|tips|results?|notes?|sharing|cent(?:er|re)s?|recordings?)\\b)';
const TO_CALL = `(?:\\s+(?:${BEFORE_CALL}))*\\s+${A_CALL}`;
const REFUSED_BY_US = new RegExp(`${NOT}(?:(?:[\\s,]+(?:${BEFORE_VERB}))*[\\s,]+${SET_UP}|(?<=against))${TO_CALL}`, 'gi');
const REFUSED_CALL_RES = [
  REFUSED_BY_US,
  // "An interview cannot be arranged", "A phone screen is not possible".
  new RegExp(`\\b${A_CALL} (?:(?:can|could|will|wo)(?: ?not|n't)(?: (?:now|currently))? be (?:scheduled|arranged|organi[sz]ed|set up|booked|offered|held)|(?:is|will)(?: not|n't)(?: be)? possible)\\b`, 'gi'),
  // "You have not been selected for a phone screen".
  new RegExp(`\\byou (?:(?:have|were|was|are|will)(?: not|n't)(?: been| be)? (?:selected|chosen|shortlisted|invited)|will not be scheduled)${TO_CALL}`, 'gi'),
];
const SPEAKERS = /\b(?:you|we|i|us|team|manager|company|department)\b/gi;
const NEW_STATEMENT = /[;:]|\s[-\u2013\u2014]\s|\b(?:but|that|however|unfortunately)\b/i;
// "..., or cannot ...", "..., or are unable ...": the clause has the subject before it.
const NO_SUBJECT = /^\s*(?:(?:or|and)\b\s*)?(?:(?:are|were|have|do|can|will|would)\b\s*)?$/i;
/** True when "you" is the one who cannot: "You cannot book a call here", not "Thank you, but Acme cannot ...". */
function isAboutYou(before) {
  const statement = before.split(NEW_STATEMENT).at(-1);
  const clause = statement.split(',').at(-1);
  return /^you$/i.test(((NO_SUBJECT.test(clause) ? statement : clause).match(SPEAKERS) || []).at(-1) || '');
}
// An instruction or a rule, not an answer: "do not book a call before Monday",
// "Acme does not conduct interviews over chat".
const A_RULE = new RegExp(`^(?:not|n't)\\s+${SET_UP}`, 'i');
// The call may still come: "... until you complete the assessment", "... for
// Tuesday", "... yet". Not when a reason follows: "... on Friday as the role has
// been filled".
const STILL_OPEN = /^[^,.!?;]{0,80}\b(?:until|unless|before|without)\b|^,? (?:over(?! the (?:coming|next))|via|through|yet|sooner|earlier|(?:(?:on|for|this|next|last) )?(?:(?:mon|tues|wednes|thurs|fri|satur|sun)days?|today|tomorrow|(?:this |next |last )?(?:week|month)))\b/i;
const A_REASON = /\b(?:because|since|due to|or later|as (?:the|we|our|this|it|hiring))\b/i;
// The candidate's own words or an earlier email below the new one. Lines marked
// ">" are dropped one by one, so an answer below them is still read.
const EARLIER_EMAIL = /^[ \t]*(?:-{2,}[ \t]*original message\b|_{10,}[ \t]*\r?\n[ \t]*from:|on [^\r\n]{1,200}(?:\r?\n[^\r\n]{0,100})?\bwrote:[ \t]*$(?!\s*>))/im;

/**
 * The sentence of an email in which the employer says it will not set up an
 * interview or a call, or '' when there is none. An earlier email quoted with
 * ">" or below an "Original Message" or "On ... wrote:" line is not read.
 * @param {string} text
 * @returns {string} the first such sentence, on one line, at most 200 characters
 */
export function findRefusedCall(text) {
  const own = String(text || '').slice(0, 20000).split(EARLIER_EMAIL, 1)[0].replace(/\u2019/g, "'").replace(/^[ \t]*>.*$/gm, '')
    // A line that goes on in lower case was wrapped inside its sentence.
    .replace(/(?<![ \t])[ \t]*\r?\n[ \t]*(?=\p{Ll})/gu, ' ');
  for (const part of sentences(own)) {
    const s = part.trim();
    if (s.endsWith('?') || /^(?:if|in case|should|when|unless)\b/i.test(s)) continue;
    for (const re of REFUSED_CALL_RES) for (const m of s.matchAll(re)) {
      const end = m.index + m[0].length;
      const after = s.slice(end);
      if ((STILL_OPEN.test(after) || /\byet\b/i.test(m[0])) && !A_REASON.test(after)) continue;
      // "I could not give you a call yesterday" refuses no interview.
      if (/\bgiv(?:e|ing)\b.*\bcalls?$/i.test(m[0])) continue;
      const before = s.slice(0, m.index);
      if (re === REFUSED_BY_US && ((/\bdo(?:es)? ?$/i.test(before) && A_RULE.test(m[0])) || isAboutYou(before))) continue;
      // A long sentence is shown from its refusal on.
      const line = (end > 200 ? `... ${s.slice(m.index)}` : s).replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ');
      return [...line].slice(0, 200).join('');
    }
  }
  return '';
}

/**
 * The hits that overlap none of `spans`. The spans are merged and searched, so
 * a long email with many refusals stays linear-logarithmic, not quadratic.
 *
 * @template {{start: number, end: number}} H
 * @param {H[]} hits
 * @param {{start: number, end: number}[]} spans
 * @returns {H[]}
 */
export function outsideSpans(hits, spans) {
  const merged = [];
  for (const r of [...spans].sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end);
    else merged.push({ start: r.start, end: r.end });
  }
  return hits.filter((h) => {
    // The last span that starts before the hit ends is the only one that can overlap it.
    let lo = 0, hi = merged.length - 1, k = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (merged[mid].start < h.end) { k = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return k < 0 || merged[k].end <= h.start;
  });
}

// A direct invitation the email refuses ("we have decided not to invite you
// to interview") is no invitation, here as in classifyEmail().
const DIRECT_ANY_CASE = DIRECT.map((r) => new RegExp(r.source, 'gi'));
// Matched one sentence at a time, as before refusals were read, so a pattern
// never spans a line break into a sentence the conditional check does not see.
const sentenceRanges = (t) => {
  let at = 0;
  return sentences(t).map((s) => { const start = t.indexOf(s, at); at = start + s.length; return { s, start }; });
};
const directHits = (t) => sentenceRanges(t).flatMap(({ s, start }) => DIRECT_ANY_CASE.flatMap((r) =>
  [...s.matchAll(r)].map((m) => ({ start: start + m.index, end: start + m.index + m[0].length }))));
const liveDirectStarts = (t, refused) => {
  const live = outsideSpans(directHits(t), refused);
  const waiting = new Set(undecidedInvites(t, live));
  return live.filter((h) => !waiting.has(h)).map((h) => h.start);
};
const directOutsideConditional = (t, refused) => {
  const text = String(t);
  const live = liveDirectStarts(text, refused);
  return sentenceRanges(text).some(({ s, start }) => !CONDITIONAL.test(low(s)) && live.some((i) => i >= start && i < start + s.length));
};

// The body a proposed time is read from when the email refuses something:
// each refusal is blanked from the start of its sentence (or line) to the end
// of its clause, so "On 12.01. at 10:00, we cannot invite you to interview"
// and "we will not schedule your interview on 12.01. at 10:00" offer no time.
// The whole sentence goes, so "Thank you for the interview on 12.01., but we
// will not invite you to a second one" offers none either. Then the header
// lines of a pasted email (its Date: or Betreff: line) and the quoted lines of
// an earlier one ("> ...") are blanked (withoutPastedHeaders).
// A "When:" label goes with "Date:": neither counts as a live time after a refusal.
const HEADER_LINE = /^[ \t]*(?:sent|date|when|received|from|to|subject|betreff|тема|objet|envoyé|de|à|cc|bcc)[ \t]*:[^\r\n]*/gimu;
const QUOTED_LINE = /^[ \t]*>[^\r\n]*/gmu;
const TIME_LABEL = /^\s*(?:date|when):/i;
const CONFIRMED_LINE = /^\s*(?:your|the) interview (?:is|has been) (?:confirmed|scheduled|booked)[.!]?\s*$/i;
function withoutRefusals(full, body, bodyAt, refused) {
  const ranges = refused.map((r) => {
    const before = full.slice(Math.max(0, r.start - 300), r.start);
    const ends = [...before.matchAll(SENTENCE_END)];
    const sentenceAt = ends.length ? ends.at(-1).index + ends.at(-1)[0].length : 0;
    const lineAt = before.lastIndexOf('\n') + 1;
    const start = r.start - before.length + Math.max(sentenceAt, lineAt);
    return [Math.max(0, start - bodyAt), Math.min(body.length, r.end - bodyAt)];
  }).filter(([from, to]) => to > from).sort((a, b) => a[0] - b[0]);
  const parts = [];
  let at = 0;
  for (const [from, to] of ranges) {
    if (to <= at) continue;
    const start = Math.max(from, at);
    parts.push(body.slice(at, start), body.slice(start, to).replace(/[^\n]/g, ' '));
    at = to;
  }
  parts.push(body.slice(at));
  return parts.join('');
}
const blankLine = (line) => ' '.repeat(line.length);
const withoutPastedHeaders = (text) => text.replace(HEADER_LINE, blankLine).replace(QUOTED_LINE, blankLine);

// ── Proposed date and time ─────────────────────────────────────────────
const MON = { fév: 2, fev: 2, avr: 4, juin: 6, juil: 7, aoû: 8, aou: 8, déc: 12,
  jan: 1, feb: 2, mar: 3, mär: 3, apr: 4, may: 5, mai: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, okt: 10, nov: 11, dec: 12, dez: 12,
  янв: 1, фев: 2, мар: 3, апр: 4, мая: 5, май: 5, июн: 6, июл: 7, авг: 8, сен: 9, окт: 10, ноя: 11, дек: 12 };
const MONTH_ABBREVIATION = /\s(?:jan|feb|mar|mär|apr|jun|jul|aug|sep|sept|oct|okt|nov|dec|dez|янв|фев|мар|апр|июн|июл|авг|сен|окт|ноя|дек|janv|févr?|fevr?|avr|juil|déc)$/iu;
// Four letters first: "juin" and "juillet" share their first three.
const monthOf = (w) => MON[low(w).slice(0, 4)] || MON[low(w).slice(0, 3)] || 0;
const hour24 = (h, ampm) => { let n = +h; const a = low(ampm).replace(/\./g, ''); if (a === 'pm' && n < 12) n += 12; if (a === 'am' && n === 12) n = 0; return n; };
const TAIL = '[^\\s\\d.,()]*'; // rest of a month word; \w does not match Cyrillic
const MONW = `(jan${TAIL}|feb${TAIL}|m(?:a|ä)r${TAIL}|apr${TAIL}|ma[iy]|jun${TAIL}|jul${TAIL}|aug${TAIL}|sep${TAIL}|o[ck]t${TAIL}|nov${TAIL}|de[cz]${TAIL}|f[eé]v${TAIL}|avr${TAIL}|jui[nl]${TAIL}|ao[uû]${TAIL}|déc${TAIL}|янв${TAIL}|фев${TAIL}|мар${TAIL}|апр${TAIL}|ма[яй]|июн${TAIL}|июл${TAIL}|авг${TAIL}|сен${TAIL}|окт${TAIL}|ноя${TAIL}|дек${TAIL})`;
// am/pm may stand only at the end of a range: "1:00 - 1:30 pm". An "h" can
// stand between hour and minutes too: "9h30", "9 h 30" and "9h 30" are half past nine, not 09:00.
// A letter after am/pm makes it another word ("2 amazing"), unless it starts a zone ("1:30pmEST").
const MERIDIEM = `[ap]\\.?m\\.?(?!(?!${ZONE})\\p{L})`;
const TIME = `(?<h>\\d{1,2})(?:(?:[:.]|\\s?h\\s?)(?<mi>\\d{2})(?!\\d|(?<=\\s\\d{2})\\s+(?:rue|avenue|boulevard)(?!\\p{L})))?\\s*(?<ap>${MERIDIEM}|uhr|h)?(?:\\s*[-–]\\s*(?<h2>\\d{1,2})(?:[:.h](?<mi2>\\d{2}))?\\s*(?<ap2>${MERIDIEM}))?`;
const DAY_DOT = new RegExp(`(?<!\\d)(\\d{1,2})\\.(?=[ \\t]+${MONW}(?!\\p{L}))`, 'giu');
const withoutDayDots = (text) => text.replace(DAY_DOT, '$1');
const WEEKDAY = { mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6, sun: 0, mo: 1, di: 2, mi: 3, do: 4, fr: 5, sa: 6, so: 0, пн: 1, вт: 2, ср: 3, чт: 4, пт: 5, сб: 6, вс: 0 };
// 16 янв 2026 ⋅ 14:00 · 20th of March at 12 pm · 4. November 2026, 10:00
const DAY_MONTH_WHEN = new RegExp(`(?<!\\d)(?<dateWords>(?<d>\\d{1,2})(?:st|nd|rd|th|er|\\.)?\\s+(?:of\\s+)?(?<mon>${MONW}))\\.?,?\\s*(?<y>\\d{4})?(?<dateToTime>[^\\d]{0,12}?)${TIME}`, 'giu');
const WHEN_RES = [
  // 08.03.2026 at 01:00 pm · am 05.11.2026 um 14:00 Uhr · 13-11-2026 10:30 am · Wed, 12/10/25 Time: 1:00 - 1:30 pm
  new RegExp(`(?:(?<![a-zа-я])(?<wd>[a-zа-я]{2,3})?[a-zа-я]*,?\\s*)?(?<a>\\d{1,2})(?<sep>[./-])(?<b>\\d{1,2})\\k<sep>(?<y>\\d{2,4})(?<dateToTime>[^\\d]{1,20}?)${TIME}`, 'giu'),
  DAY_MONTH_WHEN,
  // March 20(th)(, 2026) at 12:00 pm
  new RegExp(`(?<mon>${MONW})\\s+(?<d>\\d{1,2})(?:st|nd|rd|th)?,?\\s*(?<y>\\d{4})?\\s*(?:at|@|,|-)\\s*${TIME}`, 'giu'),
];
// "12/10/25" is day/month or month/day (US-style ATS mails): a second part over 12
// can only be the day ("11/20/26"); otherwise a weekday before the date decides, else day/month.
function dayMonth(g) {
  if (g.d) return [+g.d, monthOf(g.mon)];
  const a = +g.a, b = +g.b;
  let y = +g.y; if (y < 100) y += 2000;
  if (b > 12 && a <= 12) return [b, a];
  const wd = WEEKDAY[low(g.wd || '').slice(0, 3)] ?? WEEKDAY[low(g.wd || '').slice(0, 2)];
  if (g.sep === '/' && wd != null && a <= 12 && new Date(y, a - 1, b).getDay() === wd && new Date(y, b - 1, a).getDay() !== wd) return [b, a];
  return [a, b];
}

/**
 * The first plausible date with a time in the text (in text order, whatever
 * the format), from 2 days before to 90 days after `ref` (the email's date).
 * A bare number with no minutes and no am/pm is not a time ("a 12 month
 * contract"), and a day the month does not have ("31.11.") is not a date.
 * @returns {{y: number, mo: number, d: number, h: number, mi: number}|null}
 */
export function parseProposedTime(text, ref = new Date()) {
  const t = String(text || '').slice(0, 20000);
  const matches = WHEN_RES.flatMap((re) => [...t.matchAll(re)]).sort((x, z) => x.index - z.index);
  for (const m of matches) {
    const g = m.groups;
    const [d, mo] = dayMonth(g);
    let y = g.y ? +g.y : 0;
    if (y && y < 100) y += 2000;
    const ap = g.ap || g.ap2;
    const mi = +(g.mi || 0);
    let h = hour24(g.h, ap);
    // "11:30 - 12:00 pm" crosses noon, so the start is in the other half of the day.
    if (!g.ap && g.ap2 && +g.h <= 12 && h * 60 + mi > hour24(g.h2, g.ap2) * 60 + +(g.mi2 || 0)) h = (h + 12) % 24;
    if (!mo || mo > 12 || !d || d > 31 || h > 23 || mi > 59) continue;
    if (!g.mi && !ap) continue;
    if (!y) { y = ref.getFullYear(); if (new Date(y, mo - 1, d) < new Date(ref.getTime() - 30 * 864e5)) y++; }
    const at = new Date(y, mo - 1, d, h, mi);
    if (at.getFullYear() !== y || at.getMonth() !== mo - 1 || at.getDate() !== d) continue;
    const days = (at - ref) / 864e5;
    if (days < -2 || days > 90) continue;
    return { y, mo, d, h, mi };
  }
  return null;
}

// With an explicit invitation subject, a body consisting of a date and time
// can supply the time. The permissive date parser also accepts words between
// the date and time, so limit this fallback to ordinary date separators.
function parseBareProposedTime(body, ref) {
  const text = body.trim().replace(/\.$/, '');
  if (/[\r\n]/.test(text)) return null;
  const bare = WHEN_RES.some((re) => [...text.matchAll(re)].some((match) =>
    match[0].trim() === text && (!match.groups.a || /^\d/.test(text))
    && /^[ \t,·⋅@–-]*(?:(?:at|um|в|à|de)[ \t]+)?$/iu.test(match.groups.dateToTime || '')));
  return bare ? parseProposedTime(text, ref) : null;
}

const pad = (n) => String(n).padStart(2, '0');
export const formatWallTime = (w) => (w ? `${w.y}-${pad(w.mo)}-${pad(w.d)}T${pad(w.h)}:${pad(w.mi)}` : '');

/**
 * @param {{subject?: string, text?: string, from?: string, links?: string[], hasCalendar?: boolean, date?: Date,
 *   refusalHits?: {start: number, end: number}[]}} email
 *   hasCalendar: the email carries a `text/calendar` part or an `.ics` attachment.
 *   refusalHits: the caller's invite-phrase matches in `text`, read for refusals with the direct invitations.
 * @returns {{invite: boolean, score: number, reasons: string[], strong: number, receipt: boolean, calledOff: boolean,
 *   when: string, bookingLink: string, calendarLink: string, meetingLink: string}}
 *   `receipt` is true when receipt or conditional wording was counted against an invite.
 *   `calledOff` is true when the email cancels the interview and offers nothing instead.
 */
export function inviteEvidence({ subject = '', text = '', from = '', links = [], hasCalendar = false, date = new Date(), refusalHits = [] } = {}) {
  const subj = String(subject || '').trim();
  const body = String(text || '').slice(0, 20000);
  const reasons = [];
  let score = 0, strong = 0, receipt = false;
  const add = (n, why, isStrong = false) => { score += n; reasons.push(`${n > 0 ? '+' : ''}${n} ${why}`); if (isStrong) strong++; };
  const all = `${subj}\n${body}`;
  // Refusals are read over the whole text, not only the slice the positive
  // evidence reads, so a refusal past the cutoff still counts. The caller's own
  // invite phrases (refusalHits, offsets in `text`) are read with DIRECT's.
  const bodyAt = subj.length + 1;
  const full = `${subj}\n${String(text || '')}`;
  const refused = refusedInviteSpans(full, [...directHits(full),
    ...refusalHits.map((h) => ({ start: h.start + bodyAt, end: h.end + bodyAt }))]);
  // A time is read only outside every refusal, so the time scored and returned
  // is a live one.
  // A "Date:" line under "Your interview has been confirmed" is read for the
  // time from the body with the refusals blanked but its header lines kept: a
  // pasted header blanked there gives the interview its time back, though it
  // never makes the email an invitation on its own (liveTime below).
  const refusalFree = refused.length ? withoutRefusals(full, body, bodyAt, refused) : body;
  const unrefusedBody = refused.length ? withoutPastedHeaders(refusalFree) : body;
  const held = INTERVIEW_THANKS.test(unrefusedBody);
  const timeBody = withoutPastInterview(unrefusedBody);
  const timeAll = `${subj}\n${timeBody}`;
  const urls = [...links, ...(body.match(/https?:\/\/[^\s<>")\]]+/g) || [])].map((u) => String(u).replace(/&amp;/g, '&'));

  // A cancellation keeps the subject, the time and often the link of the interview
  // it cancels. Only what the rest of the body offers can still invite.
  // The dot of "18. January" does not end a sentence.
  const cancels = sentences(withoutQuotedLines(withoutDayDots(body))).some((s) => afterCallOff(s) !== null);
  const offered = cancels ? withoutCalledOff(withoutDayDots(timeBody)) : timeBody;
  const offeredTime = cancels ? sentences(joinLabelLines(offered)).filter((s) => (ABOUT_INTERVIEW.test(s) || OFFERS_TIME.test(s)) && !POSSIBLE_SLOT.test(s))
    .map((s) => parseProposedTime(withoutDeadlineDates(s), date)).find(Boolean) : null;

  const upkeep = CUSTOMER_UPKEEP.test(body) && !INTERVIEW_ENTRETIEN.test(body) && /entretien/i.test(subj);
  const calendar = !!hasCalendar || (CAL_SUBJECT.test(subj) && !upkeep);
  if (calendar) add(3, 'calendar invite', true);
  const subjectInvite = SUBJECT_INVITE.test(subj) && !RECEIPT.test(subj) && !upkeep;
  const meeting = urls.find(isMeetingLink) || '';
  // Prefer a time tied to the interview over unrelated dates in the same mail.
  const bodyLines = timeBody.split(/\r?\n/);
  // Keep a date such as "24. Nov." together inside an interview sentence.
  const joinDates = (text) => text.replace(DAY_MONTH_WHEN, (match, dateWords) => {
    let afterMonth = match.slice(dateWords.length);
    if (MONTH_ABBREVIATION.test(dateWords)) {
      // Lowercase time connectors continue the date. "At" can start a new sentence.
      afterMonth = afterMonth.replace(/^\.(?=[ \t,]*(?:\d|(?:at|um|в|à|de)[ \t]))/u, '');
    }
    return dateWords.replace(/^(\d{1,2})\.(?=[ \t])/, '$1') + afterMonth;
  });
  const aboutInterview = (text) => sentences(joinDates(text)).filter((s) => ABOUT_INTERVIEW.test(s) && !CONDITIONAL.test(low(s)));
  const interviewSentences = aboutInterview(timeAll);
  const bodySentences = aboutInterview(timeBody);
  const sentenceTime = (list) => list.filter((s) => !PROCESS.test(low(s))).map((s) => parseProposedTime(withoutDeadlineDates(s), date)).find(Boolean)
    || list.filter((s) => DIRECT.some((r) => r.test(low(s)))).map((s) => parseProposedTime(withoutDeadlineDates(s), date)).find(Boolean);
  // Plain-text confirmations can put an explicitly labeled date on the next line.
  const labeledTime = (lines) => lines.filter((line, i) => TIME_LABEL.test(line) && CONFIRMED_LINE.test(lines[i - 1] || ''))
    .map((line) => parseProposedTime(line, date)).find(Boolean);
  const bareTime = subjectInvite && parseBareProposedTime(timeBody, date);
  // A time tied to the interview (its sentence, a labeled line, a bare body),
  // and the same read from the body alone.
  const interviewTime = sentenceTime(interviewSentences) || labeledTime(bodyLines) || bareTime;
  // A labeled line is left out: it gives an invite its time but never makes one.
  const bodyTime = sentenceTime(bodySentences) || bareTime;
  // Calendar notices and video invitations can put the time anywhere.
  // After a refusal the subject is the one the reply kept, so the body's time leads.
  // After thanks for an interview held, the sentence that expects the reader gives the
  // time, not an office closure named before it.
  const unreferenced = timeBody.replace(REFERENCE_LINE, '');
  const expectedTime = held && sentences(joinDates(unreferenced))
    .flatMap((s) => s.replace(FOLLOW_UP, '').split(';')).filter((s) => EXPECTS_READER.test(s) && !CONDITIONAL.test(low(s)))
    .map((s) => parseProposedTime(withoutDeadlineDates(s), date)).find(Boolean);
  const when = offeredTime || (refused.length > 0 && (bodyTime || labeledTime(refusalFree.split(/\r?\n/)))) || interviewTime
    || ((calendar || meeting || subjectInvite) && expectedTime)
    || ((calendar || meeting) && (parseProposedTime(subj, date) || parseProposedTime(withoutDeadlineDates(timeBody), date)));
  if (when) add(3, `proposed time ${formatWallTime(when).replace('T', ' ')}`, true);
  if (subjectInvite) add(3, 'invite in the subject', true);
  // After a cancellation the link that counts is the one the rest offers, not the
  // old one. A link from the HTML part alone (`links`) is taken as offered.
  const bookings = urls.filter(isBookingLink);
  const offeredBooking = bookings.find((url) => !body.includes(url)
    || sentences(offered).some((s) => s.includes(url) && !OLD_LINK.test(s))) || '';
  const booking = (cancels && offeredBooking) || bookings[0] || '';
  if (booking) add(3, 'booking link', true);
  const direct = directOutsideConditional(all, refused);
  if (direct) add(2, 'direct invitation');
  if (!subjectInvite && SUBJECT_TOPIC.test(subj) && !RECEIPT.test(subj)) add(2, 'subject about an interview or call');
  const fromName = (String(from).match(/^"?([^"<]+?)"?\s*</) || [])[1] || '';
  if (!NOREPLY.test(from) && /^[A-ZÄÖÜ][\wäöüß'-]+[ ,]+[A-ZÄÖÜ]/.test(fromName.trim())) add(2, 'sent by a person');
  if (meeting) add(1, 'video-meeting link');
  if (PERSON.test(all)) add(1, 'participants named');
  if (AVAILABILITY.test(all)) add(1, 'asks for availability');
  // Many invites open with "thank you for your application": receipt and
  // conditional wording count against only when nothing invites.
  const noInvite = !calendar && !booking && !when && !subjectInvite && !direct;
  if (RECEIPT.test(all) && noInvite) { add(-3, 'application receipt wording'); receipt = true; }
  const cond = sentences(all).find((s) => CONDITIONAL.test(low(s)));
  if (cond && noInvite) { add(-3, `conditional wording: "${cond.trim().slice(0, 80)}"`); receipt = true; }

  // A body that refuses the interview ("we have decided not to invite you to
  // interview") and invites nowhere else is no invite, whatever its subject or
  // calendar markers say: a reply keeps an "Invitation to interview" subject.
  // A booking or meeting link, or a time in the body outside every refusal, is
  // an invitation of its own: "We cannot invite you to our office. Book your
  // video interview here: <link>" still invites, and so does an interview time
  // for one role next to "there is no invitation for the other role". The
  // subject's time is not (a reply keeps the subject of the invitation it
  // refuses), nor is a time the calendar fallback found outside any interview
  // sentence ("our office is closed on ...").
  const wouldInvite = score >= 4 && (strong > 0 || direct);
  // A reply that refuses keeps the invitation's subject, and often a copy of
  // its body below, so a body time equal to the subject's time is that copy.
  const subjectTime = formatWallTime(parseProposedTime(subj, date));
  const liveTime = Boolean(bodyTime) && formatWallTime(bodyTime) !== subjectTime;
  const refusedOnly = wouldInvite && !direct && !booking && !meeting && refused.length > 0 && !liveTime;
  if (refusedOnly) reasons.push('refused invitation, nothing else invites');
  // Thanks for an interview held, and nothing that proposes another: the reply
  // only kept the subject of the invitation.
  const heldOnly = wouldInvite && held && !hasCalendar && !direct && !booking && !meeting && !liveTime
    && !parseBareProposedTime(unreferenced, date)
    && !expectedTime;
  if (heldOnly) reasons.push('thanks for an interview already held, nothing else invites');
  const calledOff = cancels && !offeredBooking && !offeredTime
    && !directOutsideConditional(offered, refusedInviteSpans(offered, directHits(offered)));
  if (calledOff) reasons.push('interview called off, nothing else invites');
  const invite = wouldInvite && !refusedOnly && !heldOnly && !calledOff;
  return {
    invite, score, reasons, strong, receipt, calledOff,
    when: invite ? formatWallTime(when) : '',
    bookingLink: invite ? booking : '',
    calendarLink: invite ? (urls.find((u) => CAL_EVENT.test(u)) || '') : '',
    meetingLink: invite ? meeting : '',
    // Additive: whether a live direct invitation was found, for callers that
    // weigh a refusal elsewhere in the text against it.
    direct,
  };
}
