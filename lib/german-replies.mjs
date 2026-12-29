/**
 * lib/german-replies.mjs — rejections and receipts written in German, for
 * classifyReply() in reply-matcher.mjs.
 *
 * A wrong "Rejected" can close a live application, so a phrase counts only when it
 * is about the reader's own application ("Ihre Bewerbung", not "Bewerbungen per
 * E-Mail können nicht berücksichtigt werden") and states a fact, not a condition
 * ("wenn Sie bis Freitag nichts von uns hören, ..."). Interview invitations in
 * German are read by lib/invite-evidence.mjs.
 */

// How much of one sentence is read. A real one is shorter; the bound keeps a
// hostile text linear.
const SENTENCE_LIMIT = 600;

// "Auch wenn Ihr Profil überzeugt, ..." concedes a point and decides all the same.
const CONDITION_WORD = String.raw`(?<!\bauch )\b(?:wenn|falls|sofern|sobald|sollten?|ohne (?:rueckmeldung|antwort|nachricht)|bis dahin)\b`;
const CONDITION = new RegExp(CONDITION_WORD);
// Right after the phrase it governs it too: "... nicht berücksichtigen, wenn Unterlagen
// fehlen". "..., würden uns aber freuen, wenn Sie sich erneut bewerben" does not.
const CONDITION_NEXT = new RegExp(`^[^,]*?(?:, )?${CONDITION_WORD}`);
const CANDIDATE = String.raw`(?:(?:mit)?bewerber\w*|bewerbung(?:en)?|kandidat\w*|profile?|person(?:en)?)`;
// "Bitte haben Sie Verständnis dafür, ..." addresses the reader and rejects nothing.
const YOU_OR_YOURS = String.raw`\b(?:(?:ihre?n?|deine?n?) (?:\w+ )?(?:bewerbung|kandidatur|profil|unterlagen|bewerbungsunterlagen)|(?:wir|ich|konnten|konntest) (?:sie|dich|du))\b`;
// A word in between that does not turn the phrase around: "noch nicht für einen
// anderen Bewerber entschieden", "Ihnen keine Absage erteilen".
const FILLER = String.raw`(?!(?:nicht|noch|nie|keine?[nrs]?)\b)\w+ `;
// "Wir müssen Ihnen das Gespräch am Montag leider absagen" calls off a meeting.
const NOT_A_MEETING = String.raw`(?!\w*(?:gespraech|termin|interview|treffen|call|nicht)\w*\b)`;

const REJECTION = [
  // "für einen anderen Bewerber entschieden", "für eine andere Kandidatin entschieden"
  String.raw`(?<!\bnicht )\bfuer (?:(?:einen?|zwei|mehrere) )?(?:andere[nrs]?|weitere[nr]?|interne[nr]?) (?:\w+ )?${CANDIDATE} (?:${FILLER}){0,4}?entschieden\b`,
  String.raw`(?<!\bnicht )\bfuer (?:einen?|eine[nr]?) mitbewerber\w* (?:${FILLER}){0,4}?entschieden\b`,
  String.raw`(?<!\bnicht )\bfuer (?:jemand(?:en)? anderen?|jemand anderes) (?:${FILLER}){0,3}?entschieden\b`,
  String.raw`\bentschieden,? (?:den|das|die) (?:\w+ )?(?:prozess|verfahren|auswahlverfahren|auswahlprozess|weg) mit anderen ${CANDIDATE}`,
  String.raw`(?<!\bnicht )\bgegen (?:ihre|deine) bewerbung entschieden\b`,
  // "können wir Ihre Bewerbung nicht weiter berücksichtigen"
  String.raw`${YOU_OR_YOURS}(?:(?!\bbewerbungen\b)[^,:]){0,100}? nicht (?:\w+ ){0,2}?(?:beruecksichtig\w+|in betracht|weiterverfolgen|weiter verfolgen|in die (?:engere|naechste) (?:auswahl|wahl|runde))\b`,
  // "müssen wir Ihnen leider absagen", "Ihnen eine Absage erteilen"
  String.raw`\b(?:ihnen|dir) (?:${NOT_A_MEETING}${FILLER}){0,5}?(?:absagen (?:muessen|zu muessen)|(?:eine )?absage (?:erteilen|geben|schicken|senden))\b`,
  String.raw`\b(?:muessen|muss) (?:(?:wir|ich) )?(?:ihnen|dir) (?:${NOT_A_MEETING}${FILLER}){0,5}?absagen\b`,
  String.raw`\babsage (?:auf|zu|bezueglich) (?:ihre[r]?|deine[r]?) (?:\w+ )?bewerbung\b`,
  // "keine positive Rückmeldung geben", "kein Angebot machen"
  String.raw`\b(?:ihnen|dir) (?:${FILLER}){0,4}?keine positive (?:antwort|rueckmeldung|nachricht|mitteilung)\b`,
  String.raw`\bkeine positive (?:antwort|rueckmeldung|nachricht|mitteilung) fuer (?:sie|dich)\b`,
  String.raw`\b(?:ihnen|dir) (?:${FILLER}){0,3}?kein (?:\w+ )?(?:\w*angebot) (?:\w+ )?(?:machen|unterbreiten)\b`,
  // "Die Stelle ist inzwischen besetzt", "wurde intern vergeben"
  String.raw`\b(?:stelle|position) (?:\w+ ){0,6}?(?:ist|wurde) (?:(?!nicht\b|noch\b)\w+ ){0,3}?(?:besetzt|vergeben)\b(?! werden)`,
].map((source) => new RegExp(source));

const RECEIPT = [
  String.raw`\b(?:ihre|deine) (?:\w+ ){0,3}?bewerbung(?:sunterlagen)? (?:(?!nicht\b)\S+ ){0,10}?(?:erhalten|eingegangen)\b`,
  String.raw`\b(?:eingang|erhalt) (?:ihrer|deiner) (?:\w+ )?bewerbung(?:sunterlagen)?\b`,
  String.raw`\beingangsbestaetigung\b`,
  String.raw`\b(?:automatische|automatisch generierte) (?:antwort|nachricht|e-?mail)\b`,
].map((source) => new RegExp(source));

/** Lower case, with the umlauts and ß written out, as many senders type them. */
const foldGerman = (text) => text.normalize('NFC').toLowerCase()
  .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').replace(/\s+/g, ' ');

// The dot of "z. B.", "Dr." or "am 5. Januar" ends no sentence.
const SENTENCE_END = /[!;]|(?<=\?)|(?<!\b(?:\p{L}|dr|hr|fr|prof|nr|ca|ggf|bzw|evtl|inkl)|\d)\./u;
const germanSentences = (text) => foldGerman(text).split(SENTENCE_END);

/**
 * The German rejection wording in `text`, one phrase per pattern.
 * @param {string} text
 * @returns {string[]}
 */
export function germanRejections(text) {
  // A question decides nothing: "Haben Sie sich für ein anderes Profil entschieden?"
  const sentences = germanSentences(text).filter((sentence) => !sentence.endsWith('?'));
  const stated = (pattern, sentence) => {
    const match = pattern.exec(sentence.slice(0, SENTENCE_LIMIT));
    if (!match || CONDITION.test(sentence.slice(0, match.index))) return undefined;
    const after = sentence.slice(match.index + match[0].length);
    return CONDITION.test(match[0]) || CONDITION_NEXT.test(after) ? undefined : match[0];
  };
  return REJECTION.flatMap((pattern) => sentences.map((sentence) => stated(pattern, sentence)).find(Boolean) ?? []);
}

/**
 * The German receipt wording in `text`, one phrase per pattern.
 * @param {string} text
 * @returns {string[]}
 */
export function germanReceipts(text) {
  const sentences = germanSentences(text);
  return RECEIPT.flatMap((pattern) => sentences.map((sentence) => pattern.exec(sentence.slice(0, SENTENCE_LIMIT))?.[0]).find(Boolean) ?? []);
}
