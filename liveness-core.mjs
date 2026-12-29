import { resolveColumns, parseTrackerRow, linkedReportNumbers, reportUrlForNumbers, stripStatusDecoration, statusTextAfterDate } from './tracker-parse.mjs';
import { parseScanHistoryLine, scanHistoryDataLines } from './lib/scan-history-columns.mjs';
import { pipelineEntries, pipelineSection } from './lib/pipeline-md.mjs';
import { applyInboxSkip, postingUrl } from './lib/inbox-skip.mjs';
import { isTelegramPostPermalink } from './lib/telegram-url.mjs';

// Portals write closure banners with typographic punctuation and accents:
// WTTJ renders "Cette offre n’est plus disponible." with U+2019, not ASCII "'".
// A pattern spelled with a plain apostrophe silently never matches, so a clearly
// expired posting fell through to `no_apply_control` → uncertain → never filtered.
// Normalize once at the entry point and spell every pattern below in the
// normalized alphabet: ASCII quotes, no diacritics, collapsed whitespace.
//
// keepLineBreaks collapses a run of whitespace that held a line break to "\n"
// instead of " ". Every run becomes one character either way, so the two forms
// of a text line up index for index.
function normalizeForMatch(text = '', { keepLineBreaks = false } = {}) {
  if (typeof text !== 'string') return '';
  return text
    .replace(/[‘’ʼ′´`]/g, "'")
    .replace(/[“”″]/g, '"')
    .normalize('NFD')
    // U+0300-U+036F are the Latin diacritics; ゙ (U+3099) and ゚ (U+309A) are
    // the kana dakuten/handakuten NFD splits off a voiced kana, and the
    // Japanese closure patterns are spelled in the unvoiced base kana.
    .replace(/[̀-゙゚ͯ]/g, '')
    // A run of two or more line breaks is a paragraph break, and a notice under
    // one stands on its own line; collapsing it to a single break made it read
    // as a wrapped sentence (#9675 review).
    .replace(/\s+/g, (run) => (keepLineBreaks ? (run.replace(/[^\n]/g, '').length > 1 ? '\n\n' : (run.includes('\n') ? '\n' : ' ')) : ' '));
}

// What follows a present-tense French closure word when it announces a
// deadline rather than a closure: a date ("le 15 janvier", ": 15/01/2027", "en
// mars 2027", "demain", "à partir du 31") or a condition ("dès que", "lorsque",
// "une fois", "si"), after an optional comma, colon or semicolon. Spelled as
// normalizeForMatch() leaves the text: accent-free, with an ASCII apostrophe.
const FRENCH_DEADLINE_WORDS = 'le|au|a|des|en|dans|avant|jusqu|lorsqu|lorsque|quand|apres|si|demain|apres-demain|ce soir|d\'ici|fin|debut|mi'
  + '|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche'
  + '|janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre';
const FRENCH_NOT_DEADLINE = String.raw`(?!\s*[,:;]?\s*(?:\d|(?:${FRENCH_DEADLINE_WORDS})\b|une fois))`;

// Every year from 2000 up to the one before the current year, for the Japanese
// earlier-cycle guard below.
const JA_EARLIER_YEARS = Array.from({ length: Math.max(0, new Date().getFullYear() - 2000) }, (_, k) => 2000 + k).join('|');

// A Japanese closure notice can name its cycle by year. The current year is a
// closure; any other year is an earlier cycle, however far back it sits, so the
// guard below rejects every four-digit year and the current one is matched
// separately (#8339).
const JA_CURRENT_YEAR = new Date().getFullYear();
// A notice about an earlier cycle is history, not this posting's closure, so a
// year in front of it rules the notice out. Only years before this one are
// earlier: "2027年の募集は終了しました" states that the cycle this page
// advertises has ended, so it stays a closure (#8339).
const JA_PAST_YEARS = (() => {
  const years = [];
  for (let year = 1900; year < JA_CURRENT_YEAR; year++) years.push(String(year));
  return years.join('|');
})();
// The notice itself, shared by the earlier-cycle guard and the current-year
// pattern: not a question (しましたか？), not a conditional (しましたら), and
// しましたから… / しましたが… stay closures, since normalizeForMatch() turns が
// into か and a bare か cannot be told from が.
const JA_CLOSURE_BODY = '(?:この|本)?(?:求人|募集|ホシション)は?(?:既に|すてに)?(?:掲載を|募集を)?(?:終了|受付終了)(?:しました|いたしました|となりました)(?!ら|か[?？]|[?？])';

// ── English closure subject ──────────────────────────────────────────
// The noun a closure sentence names the posting by: "this job", "this
// posting", "the job listing", "that vacancy". Boards use all of them, so the
// subject is one grammar and every closure predicate reads it, instead of each
// pattern spelling out the two or three nouns it happened to meet.
const CLOSURE_NOUN = String.raw`(?:job|position|role|posting|listing|opening|vacancy|advert(?:isement)?|requisition|req)`;
const CLOSURE_SUBJECT = String.raw`\b(?:this|the|that)\s+${CLOSURE_NOUN}(?:\s+(?:posting|listing|advert(?:isement)?|opening|vacancy))?(?:\s+you(?:'re| are)?\s+(?:looking|searching)\s+for)?`;
// A notice can open with the noun and no determiner ("Posting no longer
// available."). That form counts only at the start of a line, where a notice
// stands on its own: mid-sentence the same noun belongs to another subject
// ("The former posting has expired", "Ensure each purchase requisition is
// closed after delivery"), and reading those closed a live posting. Only the
// nouns a notice uses as its own subject, so "requisition" and "req" keep the
// determiner.
const CLOSURE_BARE_NOUN = String.raw`(?:posting|listing|advert(?:isement)?|vacancy)`;
// "closed from 1 January", "removed from Indeed": a channel or date qualifier,
// not the posting's own closure. "expired on <date>" still matches, and a dated
// closure is read by CLOSED_ON_DATE_PATTERNS below.
const CLOSURE_CHANNEL_GUARD = String.raw`(?!\s+(?:from|on|via|through)\b)`;
// Live copy about where the role sits: "no longer available in your region",
// "not available for remote work in the EU", "offered remotely".
const CLOSURE_SCOPE_GUARD = String.raw`(?!\s+in\s+(?!this\s+(?:role|job|position)\b))(?!\s+(?:on|via|through|near|remotely|on[- ]?site|hybrid|in[- ]?office|in[- ]person)\b)(?!\s+at\s+(?!this\s+time\b))`;
// Live copy about who may apply: "closed to external candidates", "no longer
// available to applicants based in the EU", "not available for agencies". A
// group the guard's own allow-list names ("to new applicants") stays a closure.
const CLOSURE_GROUP_GUARD = String.raw`(?!\s+to\b(?!\s+(?:new\s+|all\s+|further\s+)?(?:applicants?|applications?|candidates?|submissions?|anyone|everyone|the\s+public)\b(?!\s+(?:outside|in|from|who|based|residing|living|located|within|except|other|without|that|with|currently|not)\b)))(?!\s+for\b(?!\s+(?:new\s+|all\s+|further\s+)?(?:applicants?|applications?|candidates?|submissions?|anyone|everyone|the\s+public)\b(?!\s+(?:outside|in|from|who|based|residing|living|located|within|except|other|without|that|with|currently|not)\b)))`;
// The tail every "no longer ..." closure shares. "accepting applications" takes
// its object with it so the channel guard sees the "via LinkedIn Easy Apply"
// that makes that sentence live copy, and "taking on ad hoc duties" never
// matches at all.
const CLOSURE_TAIL = String.raw`(?:(?:available|active|open)${CLOSURE_SCOPE_GUARD}${CLOSURE_GROUP_GUARD}|offered(?!\s+in\s+(?!this\s+(?:role|job|position)\b))(?!\s+(?:remotely|on[- ]?site|hybrid|full[- ]?time|part[- ]?time|at\s+this|on|via|through|by)\b)|(?:posted|listed|advertised)(?!\s+(?:on|via|through|by)\b)|vacant|hiring|exists?|(?:accepting|taking)\s+(?:new\s+)?(?:(?:job\s+)?applications?|applicants?|candidates?|submissions?)\b(?!\s+(?:(?:via|through|by|using|outside)\b(?!\s+(?:any|all|every|each)\b)|from\b(?!\s+(?:new\s+|all\s+|further\s+)?(?:candidates?|applicants?|anyone|everyone|the\s+public)\b)))|being\s+(?:accepted|considered|advertised)(?!\s+(?:on|via|through|by)\b))`;
// A completed hire can say who filled the role ("filled with an internal
// candidate", "filled with a highly experienced internal candidate"), and that
// closes the posting. Live copy describes the work instead ("filled with
// opportunities for candidates to learn", "filled with opportunities, and
// candidates will learn from mentors"), so the head of the phrase is what
// settles it. Reading the words after "filled with" as one short noun phrase,
// instead of counting a window of lookaheads, keeps a comma-and-conjunction
// list from reaching a person noun that opens the next clause (#9675
// follow-up, santifer's ask).
const FILLED_WITH_DETERMINERS = new Set([
  'a', 'an', 'the', 'another', 'one', 'our', 'their', 'his', 'her', 'this', 'its',
  'my', 'your', 'these', 'those', 'some', 'any',
]);
// A word that ends the noun phrase: a preposition, a relative, a conjunction or
// a clause opener never sits between a modifier and the noun it modifies.
const FILLED_WITH_PHRASE_STOPS = new Set([
  'for', 'of', 'to', 'in', 'on', 'with', 'at', 'from', 'by', 'who', 'which', 'that',
  'about', 'and', 'or', 'but', 'nor', 'so', 'yet', 'as', 'per', 'via', 'through',
  'where', 'whose', 'whom', 'when', 'while', 'if', 'because',
]);
const FILLED_WITH_PERSON = /^(?:candidates?|applicants?|hires?)$/i;
// The same reach the lookahead window had: four modifiers between the determiner
// and the person noun.
const FILLED_WITH_MODIFIER_LIMIT = 4;
const FILLED_WITH_LEAD = /\s+with\b\s*/iy;
// A token runs to the next space. A dash inside it is read separately: the
// phrase ends there, unless the word against it is the person who filled the
// role ("candidate—thank you for your interest").
const FILLED_WITH_TOKEN = /\S+/g;
const FILLED_WITH_DASH = /[\u2014\u2013]/;
const FILLED_WITH_PARENTHETICAL_PLURAL = /\(s\)/gi;
const FILLED_WITH_BOUNDARY = /[.!?;:\u2026]/;
// A sentence stop glued to the next word (".Candidates", which a page writes when
// the stop sits in its own element) ends the phrase before that word.
const FILLED_WITH_LEADING_BOUNDARY = /^[.!?;:\u2026]/;
const FILLED_WITH_COMMA = /,$/;
const FILLED_WITH_MATCH = /\bfilled\b/gi;
// A token's punctuation is trimmed from both ends by walking in from each side.
// A suffix regex retries the punctuation run from every position inside it, so a
// token that ends in a long run of it costs the square of its length (#9738
// review).
const FILLED_WORD_CHAR = /[\p{L}\p{N}]/u;

/**
 * @param {string} raw
 * @returns {string} The token without its leading and trailing punctuation.
 */
function trimWordEdges(raw) {
  let start = 0;
  let end = raw.length;
  while (start < end && !FILLED_WORD_CHAR.test(raw[start])) start += 1;
  while (end > start && !FILLED_WORD_CHAR.test(raw[end - 1])) end -= 1;
  return raw.slice(start, end);
}
// A determiner, four modifiers, the person noun and room for stray punctuation
// tokens. The scan stops there, so a page full of descriptions is read in
// linear time instead of tokenizing the rest of the page at every match.
const FILLED_WITH_TOKEN_LIMIT = 12;

/**
 * Whether "filled" opens a description of what the role holds rather than the
 * person who took it.
 *
 * @param {string} text - The text the pattern ran over.
 * @param {number} start - The index immediately after "filled".
 * @returns {boolean}
 */
function filledWithDescribesWork(text, start) {
  FILLED_WITH_LEAD.lastIndex = start;
  const lead = FILLED_WITH_LEAD.exec(text);
  // "has been filled." states the closure itself; only "filled with ..." can be
  // a description of the work.
  if (!lead) return false;
  FILLED_WITH_TOKEN.lastIndex = FILLED_WITH_LEAD.lastIndex;
  let modifiers = 0;
  let first = true;
  // A determiner opens a noun phrase, so a conjunction inside it coordinates two
  // modifiers ("an experienced and qualified candidate") instead of starting a
  // clause. Without one, "and" joins two statements ("great benefits and
  // candidates will learn").
  let openedByDeterminer = false;
  let previousEndedClause = false;
  // One conjunction can join two modifiers ("an experienced and qualified
  // candidate"). A second one in the same phrase opens a new clause ("an
  // exciting and varied workload and candidates will learn").
  let coordinations = 0;
  for (let read = 0; read < FILLED_WITH_TOKEN_LIMIT; read += 1) {
    const token = FILLED_WITH_TOKEN.exec(text);
    if (!token) break;
    const raw = token[0];
    const dash = FILLED_WITH_DASH.exec(raw);
    const head = dash ? raw.slice(0, dash.index) : raw;
    const word = trimWordEdges(
      head.replace(FILLED_WITH_PARENTHETICAL_PLURAL, ''),
    ).toLowerCase();
    // A token that is only punctuation ends the phrase when it can end a
    // sentence ("challenges . Candidates", which a page writes when the stop
    // sits in its own element).
    if (!word) {
      if (dash || FILLED_WITH_BOUNDARY.test(raw)) return true;
      continue;
    }
    if (first && FILLED_WITH_DETERMINERS.has(word)) {
      first = false;
      openedByDeterminer = true;
      continue;
    }
    first = false;
    // A stop at the front of the token closed the sentence it belongs to, so the
    // word after it opens a new one, whatever it is.
    if (FILLED_WITH_LEADING_BOUNDARY.test(raw)) return true;
    if (FILLED_WITH_PERSON.test(word)) return false;
    // The dash opens a new clause, so a person noun after it is not the filler.
    if (dash) return true;
    if (FILLED_WITH_PHRASE_STOPS.has(word)) {
      const coordinatesModifiers = (word === 'and' || word === 'or')
        && openedByDeterminer && !previousEndedClause && coordinations === 0;
      if (!coordinatesModifiers) return true;
      coordinations += 1;
      continue;
    }
    // A sentence or clause ends the phrase: the next sentence's person noun is
    // not what filled this role.
    if (FILLED_WITH_BOUNDARY.test(raw)) return true;
    previousEndedClause = FILLED_WITH_COMMA.test(raw);
    modifiers += 1;
    if (modifiers > FILLED_WITH_MODIFIER_LIMIT) return true;
  }
  return true;
}

/**
 * Whether a closure match reads as a description of the role's contents rather
 * than a statement that the role was filled.
 *
 * @param {string} text - The text the pattern ran over.
 * @param {RegExpExecArray} match - A match from that text.
 * @returns {boolean}
 */
function readsFilledWithDescription(text, match) {
  // The predicate the pattern actually matched is the last "filled" in the
  // match: a wide pattern can start at an earlier job noun and span a
  // descriptive "filled with ..." before the closure it matched (#9738 review).
  FILLED_WITH_MATCH.lastIndex = 0;
  let end = -1;
  let found;
  while ((found = FILLED_WITH_MATCH.exec(match[0])) !== null) end = found.index + found[0].length;
  // Only a "filled" that ends the match is the closure predicate the pattern
  // matched. An interior one belongs to another clause of the same sentence
  // ("The job, filled with opportunities, is no longer open").
  if (end < 0 || end !== match[0].length) return false;
  return filledWithDescribesWork(text, match.index + end);
}

// "This position is filled by a passionate engineer who ..." describes who does
// the job. "Was filled by", "has been filled by" and "is now filled by" report a
// hire, and so does "is filled by" when it goes on to a candidate, applicant or
// hire, or to someone internal, external, successful or other. A person also
// counts when the clause after it reports the hire ("the person who accepted our
// offer", "someone we hired"). "The person who handles payroll" describes work.
const HIRED_PERSON = String.raw`(?:someone|(?:an?\s+|the\s+)?(?:person|people|individual))\s+(?:(?:who|that)\s+(?:has\s+|have\s+)?(?:accepted|signed)\s+(?:our|the|an?)\s+(?:job\s+)?(?:offer|contract)|(?:(?:whom?|that)\s+)?we\s+(?:have\s+)?(?:hired|selected|chose|chosen|appointed|interviewed))`;
const IS_FILLED_BY_GUARD = String.raw`(?!is\s+filled\s+by\b(?!\s+(?:(?:(?:an?|the|our)\s+)?(?:internal|external|successful|another|other|candidates?|applicants?|hires?)|${HIRED_PERSON})\b))`;
const CLOSURE_PREDICATE = String.raw`(?:${IS_FILLED_BY_GUARD}(?:is|was|has|have)(?:\s+been)?\s+(?:now\s+)?(?:(?:closed|filled|removed|withdrawn)${CLOSURE_CHANNEL_GUARD}${CLOSURE_GROUP_GUARD}|expired(?!\s+(?:from|via|through)\b)|(?:unavailable|not\s+available(?:\s+any\s?more)?(?!\s+any\s?more))${CLOSURE_SCOPE_GUARD}${CLOSURE_GROUP_GUARD}|no longer\s+${CLOSURE_TAIL})|no longer\s+${CLOSURE_TAIL})`;
// \b(?!-) keeps "closed-loop", "closed-form" and "closed-source" prose out.
const CLOSURE_SENTENCE = new RegExp(`(?<!\\b(?:until|till|til|once|if|when|whenever|unless|before|after|whether)\\s+(?:\\w+\\s+){0,4})${CLOSURE_SUBJECT}\\s+${CLOSURE_PREDICATE}\\b(?!-)`, 'i');
// The bare form reads the line-preserving text, so `^` is the start of a
// line and not of the flattened body.
const CLOSURE_LINE_NOTICE = new RegExp(`^[ \\t]*${CLOSURE_BARE_NOUN}\\s+${CLOSURE_PREDICATE}\\b(?!-)`, 'im');
// A line that ends a sentence, optionally after a closing quote or bracket.
const LINE_ENDS_SENTENCE = /[.!?:;]["'”’)\]]*$/;
// A word that cannot end a sentence: the noun after it is the one the next line
// opens with. "The previous" / "If the" wrapped above "posting has expired"
// name the posting as part of a longer subject or condition, so that line is no
// notice of its own (#9675 review).
const CONTINUING_WORDS = new Set([
  'a', 'an', 'the', 'this', 'that', 'these', 'those', 'its', 'their', 'our', 'your', 'his', 'her', 'my',
  'in', 'on', 'at', 'by', 'for', 'to', 'of', 'with', 'from', 'about', 'into', 'over', 'under', 'within',
  'without', 'via', 'through', 'near', 'per', 'as',
  'if', 'when', 'whenever', 'while', 'unless', 'since', 'because', 'after', 'before', 'until', 'till',
  'whether', 'once', 'and', 'or', 'but', 'nor', 'so', 'yet',
  'previous', 'former', 'same', 'following', 'above', 'below', 'original', 'current', 'last', 'next', 'new',
]);
// A heading is a short line whose last word can end a phrase; it does not
// continue into the line below it.
const HEADING_MAX_WORDS = 6;
// A title is longer than that and still no sentence: "Senior Platform Engineer,
// Distributed Systems, Remote United States (Hybrid)" is a heading over the
// notice below it, not the sentence the notice continues. Its words are mostly
// capitalised, where a wrapped sentence's are not.
const TITLE_CAPITALISED_SHARE = 0.6;

/**
 * Whether a line reads as a title or heading rather than a sentence.
 *
 * @param {string} line - One line of the body, trimmed.
 * @returns {boolean}
 */
function looksLikeTitle(line) {
  const words = line.split(/\s+/).filter((w) => /\p{L}/u.test(w));
  if (words.length === 0) return false;
  const capitalised = words.filter((w) => /^\P{L}*\p{Lu}/u.test(w)).length;
  return capitalised / words.length >= TITLE_CAPITALISED_SHARE;
}

/**
 * Whether the line starting at `index` continues the sentence above it.
 *
 * @param {string} text - The line-preserving body.
 * @param {number} index - Offset of the line's first character.
 * @returns {boolean}
 */
function continuesPreviousLine(text, index) {
  if (index === 0) return false;
  const prevLineEnd = text.lastIndexOf('\n', index - 1);
  if (prevLineEnd === -1) return false;
  const prevLineStart = text.lastIndexOf('\n', prevLineEnd - 1) + 1;
  const prev = text.slice(prevLineStart, prevLineEnd).trim();
  if (!prev) return false;
  if (LINE_ENDS_SENTENCE.test(prev)) return false;
  const words = prev.split(/\s+/);
  const lastWord = words[words.length - 1].toLowerCase().replace(/[^\p{L}\p{N}'-]/gu, '');
  // A word that cannot end a phrase continues into the next line whatever its
  // case: "IF THE" above "POSTING IS UNAVAILABLE" is a condition, not a heading.
  if (CONTINUING_WORDS.has(lastWord)) return true;
  if (looksLikeTitle(prev)) return false;
  if (words.length <= HEADING_MAX_WORDS) return false;
  return true;
}

/**
 * The first bare-noun closure notice that stands on its own line.
 *
 * @param {string} text - The line-preserving body.
 * @returns {RegExpExecArray|null}
 */
function firstStandaloneLineNotice(text) {
  const re = new RegExp(CLOSURE_LINE_NOTICE.source, 'gim');
  let match;
  while ((match = re.exec(text)) !== null) {
    if (match.index === re.lastIndex) re.lastIndex += 1;
    if (readsFilledWithDescription(text, match)) continue;
    if (!continuesPreviousLine(text, match.index)) return match;
  }
  return null;
}

// The same notices written as sentences, verb included: "Cette offre a
// expiré", "Le poste a été pourvu", "Les candidatures sont closes". A past
// tense states a closure, its date included ("Le recrutement a été clôturé le
// 15 novembre"). A present tense followed by a date or a condition announces
// a deadline instead ("sont closes le 15 janvier", "est pourvu dès que le
// candidat signe"), so FRENCH_NOT_DEADLINE rules those out. "Le poste est à
// pourvoir" (still to fill) and "L'offre expire le 31 janvier" never match. A
// condition in front ("Si le poste est pourvu, ...") is FRENCH_CONDITION_CLAUSE.
//
// They are their own array because a notice can be set as its own paragraph
// ("Cette offre" / blank line / "a expiré."), and these are spelled with a
// space: they are read a second time with paragraph breaks flattened, while
// every other hard pattern keeps the line boundaries it was written against
// (CodeRabbit on #9675).
const HARD_EXPIRED_PATTERNS = [
  CLOSURE_SENTENCE,
  /(?<!\bthis\s+)job (?:is )?no longer available(?!\s+(?:in\b|on\b|via\b|through\b|near\b|remotely\b|on[- ]?site\b|hybrid\b|in[- ]office\b|in[- ]person\b|at\s+(?!this\s+time\b)|to\b(?!\s+(?:new\s+|all\s+|further\s+)?(?:applicants?|applications?|candidates?|anyone|everyone|the\s+public)\b)))/i,
  // "is no longer open" must stay on one sentence of the job copy. "no longer
  // open to relocation only" is prose about who may apply, not a closed posting,
  // but "no longer open to applicants" is a closure unless a qualifier narrows it
  // ("to candidates outside Canada").
  /\bjob\b[^.!?\n]{0,120}?\b(?:is|was) no longer open(?!\s+to\b(?!\s+(?:new\s+|all\s+|further\s+)?(?:applicants?|applications?|candidates?|submissions?|everyone|anyone|the\s+public)\b(?!\s+(?:outside|in|from|who|based|residing|living|located|within|except|other|without|that|with|currently|not)\b)))\b/i,
  // Generalized "filled" signal. The old /position has been filled/ missed the
  // phrasing SPA ATSs (Phenom, e.g. careers.icf.com) inject on a filled req —
  // "the job you are trying to apply for has been filled" — so those pages
  // returned HTTP 200 with a generic Apply control and were classified active.
  // A job noun within 60 chars, then "has been filled" — but NOT when the thing
  // filled is an application/form (the lookbehind), "filled out" (the
  // lookahead), or a channel-qualified fill ("filled through another channel",
  // which leaves THIS posting open). Both guards avoid the worse error: reading a LIVE posting whose
  // copy says "once the application form has been filled…" as expired.
  /\b(?:job|jobs|position|role|posting|opening|vacancy|requisition|req|listing)\b[\s\S]{0,60}?(?<!\b(?:application|form)\s)has been filled\b(?!\s+out)(?!\s+(?:from|via|through)\b)(?!\s+on\s+(?!(?:\d|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b|(?:mon|tues?|wednes|thurs?|fri|satur|sun)day\b)))/i,
  /this job has expired/i,
  /job posting has expired/i,
  // "no longer accepting applications from staffing agencies / via email" is
  // live copy about how to apply, not a closed posting.
  /no longer accepting applications?\b(?!\s+(?:from\b(?!\s+(?:new\s+|all\s+|further\s+)?(?:candidates?|applicants?|anyone|everyone|the\s+public)\b)|via\b|through\b|by\b|using\b|outside\b))/i,
  // Closure wording only. The bare /this role no longer/ also read live copy
  // such as "This role no longer requires on-call" as expired.
  /this (?:position|role|job) (?:is )?no longer (?:available(?!\s+(?:in\s+(?!this\s+(?:role|job|position)\b)(?:(?!(?:this\b|the\s+role\b|our\b|a\b))|\s*this\s+(?:country|region|state|city|area|market|location)\b)|near\b|remotely\b|on[- ]?site\b|hybrid\b|in[- ]office\b|in[- ]person\b|to\b(?!\s+(?:new\s+|all\s+|further\s+)?(?:applicants?|applications?|candidates?|anyone|everyone|the\s+public)\b))|\s+at\s+(?!this\s+time\b))|open(?!\s+to\b(?!\s+(?:new\s+|all\s+|further\s+)?(?:applicants?|applications?|candidates?|submissions?|everyone|anyone|the\s+public)\b(?!\s+(?:outside|in|from|who|based|residing|living|located|within|except|other|without|that|with|currently|not)\b)))|active|accepting\s+(?:new\s+)?(?:(?:job\s+)?applications?|applicants?|candidates?)\b(?!\s+(?:(?:via|through|by|using|outside)\b(?!\s+(?:any|all|every|each)\b)|from\b(?!\s+(?:new\s+|all\s+|further\s+)?(?:candidates?|applicants?|anyone|everyone|the\s+public)\b))\b)|taking\s+(?:new\s+)?(?:applications?|applicants?|candidates?|submissions?)\b(?!\s+(?:(?:via|through|by|using|outside)\b(?!\s+(?:any|all|every|each)\b)|from\b(?!\s+(?:new\s+|all\s+|further\s+)?(?:candidates?|applicants?|anyone|everyone|the\s+public)\b))\b)|being (?:accepted|considered|advertised)|exists?|offered(?![ \t]+in[ \t]+(?!the\b|this\b)[a-z])(?!\s+(?:remotely|on[- ]?site|hybrid|full|part|at this|in this)\b)|posted|listed|advertised(?!\s+(?:on|via|through|by)\b)|vacant|hiring)\b/i,
  // Widened from /this job (listing )?is closed/i: agentic-engineering-jobs.com
  // writes "This role is closed" (111 of 111 uncertain postings measured in
  // one run, #4175), and other boards use "position". The three nouns are
  // interchangeable in JD copy.
  //
  // The trailing \b(?!-) is a compound-adjective guard. Without it,
  // "This role is closed-loop control of the platform" (real prose in a
  // control-systems JD, per santifer's review on #4194) matches the "is
  // closed" fragment and returns expired. \b requires end-of-word after
  // "closed"; (?!-) additionally rejects the hyphen case that \b alone
  // allows (d->- is word->non-word, so \b matches; the lookahead is what
  // catches closed-loop / closed-form / closed-source). "closedown" is
  // rejected by \b alone (d->o is word->word).
  //
  // "now" is optional for NHS Jobs (jobs.nhs.uk), which keeps a closed advert's
  // whole page, attachments included, under "This job is now closed". An
  // attachment named "HOW TO APPLY.pdf" reads as an Apply control, so a closed
  // advert read active when it had one and uncertain when it did not.
  //
  // "Closed to" takes the same guard as "no longer open to" above. "This role
  // is now closed to external applicants; internal candidates can still apply"
  // closes the posting to one group of applicants and leaves it open to the
  // other, so it is not a closure. "Closed to new applicants" is.
  /this (?:job|role|position)(?: listing)? is (?:now )?closed\b(?!-)(?!\s+to\b(?!\s+(?:new\s+|all\s+|further\s+)?(?:applicants?|applications?|candidates?|submissions?|everyone|anyone|the\s+public)\b(?!\s+(?:outside|in|from|who|based|residing|living|located|within|except|other|without|that|with|currently|not)\b)))/i,
  // Apply for a public appointment (apply-for-public-appointment.service.gov.uk)
  // keeps a closed role's whole page under a banner: "You can't apply for this
  // appointment" over "The application deadline has passed or the appointment
  // has been closed for applications." Every role page, open or closed, links
  // the service's name, "Apply for a public appointment", outside its <nav>
  // and has a "How to apply" accordion button. Both read as Apply controls, so
  // a closed role read active. Either pattern decides it, so a reworded clause
  // leaves the other. The heading counts only with the deadline clause after
  // it: a department's eligibility copy can say "you can't apply for this
  // appointment if you are a serving civil servant".
  /\byou (?:can't|cannot) apply for this appointment\W+the application deadline has passed\b/i,
  /\bthe appointment has been closed for applications\b/i,
  /job (listing )?not found/i,
  // Built In keeps a removed posting's full JD and its APPLY control, and says
  // it is gone only in a banner under the title: "Sorry, this job was removed
  // at 08:47 p.m. (UTC) on Wednesday, Oct 14, 2026" (#6327). The "sorry"
  // keeps a sibling listing's "Job removed" badge from matching.
  /\bsorry,? this job was removed\b/i,
  // A closure page whose only content is the sentence itself (#5000 defect 3):
  // "You can't view this job because it's not available at this time". It sits
  // in the hard tier because the sentence is a statement about THIS posting,
  // like "job not found" above, and it is often the only thing a closed page
  // renders. Spelled in the normalized alphabet like every pattern here.
  /can't view this job because it's not available/i,
  /the page you are looking for doesn.t exist/i,
  // Eightfold career sites (e.g. netapp.eightfold.ai) render a closed req as a
  // near-empty page whose only body is "The job you are looking for may have
  // closed." Without this it read as insufficient_content (uncertain). Anchored
  // on the subject "the job you are looking for" plus a closed verb, so prose
  // that merely contains the word "closed" never matches.
  /\bthe job you(?:'re| are) (?:looking|searching) for (?:may |might |could )?(?:have |has )?closed\b/i,
  // A trailing "?" makes it a question, not a statement about this posting:
  // Phenom career sites (Truist) put "Applications closed? Don't see what you're
  // looking for?" on every search page, so the question form is boilerplate.
  // "Applications closed" with the posting named in between: "Applications for
  // this job are now closed" is the same notice as "Applications closed". A
  // "to <group>" qualifier keeps it live copy, as the closure sentences do.
  /applications?\s+(?:for\s+(?:this|the)\s+(?:job|position|role|posting|listing|opening|vacancy)\s+)?(?:(?:have|are|is|were)\s+)?(?:now\s+)?closed(?!\s*\?)(?!\s+to\b(?!\s+(?:new\s+|all\s+|further\s+)?(?:applicants?|applications?|candidates?|submissions?|anyone|everyone|the\s+public)\b(?!\s+(?:outside|in|from|who|based|residing|living|located|within|except|other|without|that|with|currently|not)\b)))/i,
  // "Was closed on 15 December" is a closure; standalone/metadata lines and
  // posting-subjected closures are checked via CLOSED_ON_DATE_PATTERNS on
  // line-preserving text so unrelated sentences ("Our Series B funding round
  // closed on May 15", "Our warehouse was closed on Nov 26") never false-expire.
  /(?<!\b(?:ist|sind|ob|falls|wenn|sollte|sobald)\s+)diese stelle (ist )?(nicht mehr|bereits) besetzt/i,
  // VDAB keeps a closed vacancy's page, "Solliciteer nu" button and all, under
  // this banner.
  /deze vacature is niet meer gepubliceerd/i,
  // getManfred keeps a closed posting's page up without its Apply button and
  // dates the closure above the title. Postings written in English often have
  // an FAQ button such as "Can I apply from anywhere?", which reads as an Apply
  // control, so this has to be a hard pattern.
  /\boferta cerrada el \d{1,2}\/\d{1,2}\/\d{4}/i,
  // French closure banners. Spelled accent-free on purpose: normalizeForMatch
  // strips diacritics, so "expiree" here matches "expirée" on the page.
  /offre (expiree|n'est plus disponible)/i,
  /(cette )?offre n'est plus (disponible|en ligne|active)/i,
  /(offre|poste|annonce) (deja )?pourvu(e)?/i,
  /offre (cloturee|desactivee|terminee)/i,
  /ce poste n'est plus (disponible|a pourvoir|ouvert)/i,
  /recrutement (termine|cloture)/i,
  /candidatures (closes|cloturees)/i,
  // The same notices written as sentences, verb included: "Cette offre a
  // expiré", "Le poste a été pourvu", "Les candidatures sont closes". A past
  // tense states a closure, its date included ("Le recrutement a été clôturé le
  // 15 novembre"). A present tense followed by a date or a condition announces
  // a deadline instead ("sont closes le 15 janvier", "est pourvu dès que le
  // candidat signe"), so FRENCH_NOT_DEADLINE rules those out. "Le poste est à
  // pourvoir" (still to fill) and "L'offre expire le 31 janvier" never match. A
  // condition in front ("Si le poste est pourvu, ...") is FRENCH_CONDITION_CLAUSE.
  /\b(?:cette |l')(?:offre|annonce)(?: d'emploi)? a expire\b/i,
  new RegExp(String.raw`\b(?:cette |l')(?:offre|annonce)(?: d'emploi)? (?:est expiree|n'est plus (?:disponible|en ligne|active|accessible|visible))\b${FRENCH_NOT_DEADLINE}`, 'i'),
  /\b(?:ce |le |cette |l')(?:poste|offre|annonce) a (?:deja )?ete pourvue?\b/i,
  new RegExp(String.raw`\b(?:ce |le |cette |l')(?:poste|offre|annonce) est(?: deja)? pourvue?\b${FRENCH_NOT_DEADLINE}`, 'i'),
  /\b(?:cette |l')(?:offre|annonce) a ete (?:cloturee|fermee|desactivee|retiree)\b/i,
  new RegExp(String.raw`\b(?:cette |l')(?:offre|annonce) est (?:cloturee|fermee|desactivee|retiree)\b${FRENCH_NOT_DEADLINE}`, 'i'),
  /\bles candidatures ont ete (?:closes|cloturees|fermees)\b/i,
  new RegExp(String.raw`\bles candidatures sont (?:desormais |maintenant |deja )?(?:closes|cloturees|fermees)\b${FRENCH_NOT_DEADLINE}`, 'i'),
  /\ble recrutement a ete (?:termine|cloture|clos)\b/i,
  new RegExp(String.raw`\ble recrutement est (?:termine|cloture|clos)\b${FRENCH_NOT_DEADLINE}`, 'i'),
  // Polish (pracuj.pl and boards on the same layout keep an archived offer
  // online, "Aplikuj" button included, and say it is closed only in a banner).
  // Spelled in the normalized alphabet: normalizeForMatch() folds ą/ń/ż but
  // not ł, which NFD does not decompose, hence the [łl] classes.
  /og[łl]oszenie wygas[łl]o/i,
  /pracodawca zakonczy[łl] zbieranie zg[łl]oszen/i,
  /oferta (jest )?nieaktualna/i,
  /oferta archiwalna/i,
  /kandydaci nie sa juz akceptowani/i,
  // Norwegian closure banners. arbeidsplassen.no, Jobbnorge and employer
  // career sites can keep a closed posting's "Søk her" link, so this has to be
  // a hard pattern (#6620). normalizeForMatch() folds å to a but not ø, hence
  // [øo] and "gatt". Only the past tense and statements that the post is gone
  // match: a deadline still ahead ("Søknadsfrist: 20.11.2026", "Søknadsfristen
  // utløper 20. november") and "Stillingen vil bli besatt" never do.
  /s[øo]knadsfristen (?:er utl[øo]pt|har gatt ut)/i,
  /\b(?:stillingen|annonsen) er (?:ikke lenger (?:ledig|aktiv|tilgjengelig)|besatt|utl[øo]pt)\b/i,
  // Portuguese closure banner. ITJobs.pt answers a closed ad with HTTP 200 and
  // a page headed "Anúncio inactivo" that says "O anúncio que procura expirou
  // ou terá já sido removido", followed by related live ads. Without this it
  // read no_apply_control (uncertain), so scan --verify never dropped it.
  // Spelled in the normalized alphabet (ú -> u).
  /\bo anuncio que procura expirou\b/i,
  // English nouns the job/role/position patterns above leave out. "This posting
  // is closed" is the wording Workable, Teamtailor and many career sites use.
  // The closure words carry a channel guard: "This posting was removed from
  // Indeed; applications remain open here" is a channel notice, not a closed
  // posting. "closed/expired on <date>" keep matching: the guard's "on" applies
  // to closed|filled|removed only, so a date reading is never excluded.
  new RegExp(String.raw`\bthis (?:posting|opening|vacancy|requisition|listing|advert(?:isement)?) ${IS_FILLED_BY_GUARD}(?:is|has been|was) (?:now )?(?:(?:closed|filled|removed)(?!\s+(?:from|on|via|through)\b)(?!\s+to\b(?!\s+(?:new\s+|all\s+|further\s+)?(?:applicants?|applications?|candidates?|anyone|everyone|the\s+public)\b))|expired(?!\s+(?:from|via|through)\b)|no longer (?:(?:available|active)(?!\s+(?:on|via|through|in|to)\b)|accepting applications?(?!\s+(?:from|via|through|by|using|outside)\b)))\b(?!-)`, 'i'),
  // The notices below are statements about THIS posting: a demonstrative or
  // definite noun, then a past-tense or "no longer" closure. Bare words such as
  // "Vaga encerrada" or "Oferta cerrada" are left out because they are also
  // filter chips and card badges on a live search page. They are spelled in the
  // normalized alphabet (no diacritics, "è" is "e", "ü" is "u"); "ß" and the
  // Nordic and Polish letters NFD does not fold are not used here.
  // German.
  // A question or a conditional ("Ist diese Stelle bereits besetzt?", "Falls diese
  // Stelle besetzt ist") is not a closure, so a leading ist/ob/falls/wenn/sollte rules it out.
  /(?<!\b(?:ist|sind|ob|falls|wenn|sollte|sobald)\s+)\b(?:diese|die|dieses|das) (?:stellen)?(?:anzeige|ausschreibung|angebot|stelle|position|vakanz) (?:ist |wurde )?(?:leider |bereits |schon )*(?:nicht mehr (?:verfugbar|aktuell|online|aktiv|ausgeschrieben)|abgelaufen|besetzt|vergeben|geschlossen|deaktiviert)\b/i,
  /\bdie bewerbungsfrist (?:ist |war )?(?:bereits |leider )?abgelaufen\b/i,
  // Spanish. Require a verb before "cubierta" so prose like "para la vacante cubierta el mes pasado" does not fire.
  /\b(?:esta|la) (?:oferta(?: de (?:empleo|trabajo))?|vacante|convocatoria|publicacion|posicion) (?:ya |ha sido )?(?:no esta (?:disponible|activa|vigente|abierta)|(?:ha )?(?:caducado|finalizado|expirado)|esta (?:cerrada|caducada|finalizada)|(?:fue|ha sido) cubierta|ha sido (?:cerrada|eliminada))\b/i,
  // Portuguese.
  /\b(?:esta|a) (?:vaga|oferta de emprego|oferta) (?:ja )?(?:nao esta mais (?:disponivel|ativa|aberta)|(?:foi|esta) (?:encerrada|preenchida|fechada|expirada)|expirou|encerrou)\b/i,
  // Italian. "l'" and "quest'" arrive with an ASCII apostrophe.
  /\b(?:questa|questo|quest'|l'|la|il) ?(?:offerta(?: di lavoro)?|posizione|inserzione|annuncio|ricerca) (?:di lavoro )?(?:non e piu (?:disponibile|online|attiv[ao]|valid[ao]|visibile)|e (?:scadut[ao]|chius[ao]|stat[ao] (?:chius[ao]|rimoss[ao]))|risulta (?:scadut[ao]|chius[ao]))\b/i,
  // Dutch (VDAB is covered above).
  /\bdeze vacature (?:is )?(?:niet meer (?:beschikbaar|online|actief|open)|vervuld|gesloten|verlopen|(?:reeds|al|inmiddels) (?:ingevuld|vervuld|gesloten))\b/i,
  // Russian. "й" arrives as "и" and the lookarounds stand in for \b.
  /(?<![\p{L}\p{N}])(?:данная|эта|указанная) вакансия (?:уже )?(?:закрыта|в архиве|больше не актуальна|неактуальна|снята с публикации|не актуальна)(?![\p{L}\p{N}])/iu,
  // Japanese. Only kana without a dakuten: NFD splits a voiced kana into the
  // base and a combining mark that normalizeForMatch() strips ("すでに" → "すてに").
  // Not a notice about an earlier cycle: 昨年の募集は… and any explicit year in
  // front of the notice is history, whether it is 2025 or 1999 (#8339).
  new RegExp(`(?<!昨年度?の|去年の|前年度?の|前回の|前期の|過去の|以前の|(?:${JA_PAST_YEARS})年度?の)${JA_CLOSURE_BODY}`, 'u'),
  // Chinese, simplified and traditional.
  /(?<!如果|若是|若|假如|倘若|一旦|如)(?:该|此|本)(?:职位|岗位|职缺|招聘信息)(?:已|已经)(?:下线|关闭|过期|结束|招满|停止招聘|失效)/u,
  /(?:該|此|本)(?:職位|職缺|職務|招聘信息)(?:已|已經)(?:下架|關閉|過期|結束|額滿|失效)/u,
];

const LISTING_PAGE_PATTERNS = [
  /\d+\s+jobs?\s+found/i,
  /search for jobs page is loaded/i,
];

// Weak expiry signals: real when nothing else on the page contradicts them,
// but too broad to override a visible apply control. The tier distinction
// exists because HARD_EXPIRED_PATTERNS is checked BEFORE hasApplyControl —
// anything placed there wins over a live Apply button on the page.
//
// /\bjob expired\b/i lived in HARD_EXPIRED_PATTERNS in the first cut of #4175
// and false-fired on four live-posting shapes santifer measured in the #4194
// review: a "Similar jobs" carousel with a "Job Expired" entry, a "Hide job
// expired" filter chip, a footer FAQ asking "what happens when a job
// expired?", and — before the closed-loop guard on the closed pattern above —
// "This role is closed-loop control of the platform" prose. liveness-browser
// hands classifyLiveness the whole page innerText plus same-origin iframe
// text (`readPage` in liveness-browser.mjs), so those elements are in scope.
//
// Moved down here so the same phrase in a dead-page scenario (nodesk.co's
// bare "JOB EXPIRED" banner, no apply control, per #4175) still fires. The
// pre-existing comments on the 5xx and 429 guards spell out the underlying
// rule: a false `expired` is written to scan-history as skipped_expired and
// dedup-filters a real job out of every later scan (indefinitely, unless
// scan_history.recheck_after_days is set), so this direction of error is
// always the more expensive one.
const SOFT_EXPIRED_PATTERNS = [
  /\bjob expired\b/i,
];

// Anti-bot interstitials (Cloudflare "Just a moment...", hCaptcha walls, etc.)
// render a tiny challenge page instead of the posting. Headless Playwright trips
// these on portals like pracuj.pl. They must NOT be read as expired: the body is
// short and lacks an apply control, so without this guard they fell through to
// `insufficient_content`, which then read as expired, and scan --verify wrote
// live jobs to scan-history and permanently filtered them out. Treat as
// uncertain, with a code that names the wall.
// Exported so browser scanners (scan-dayforce.mjs) recognise the same walls.
export const BOT_CHALLENGE_PATTERNS = [
  /just a moment/i,
  /performing security verification/i,
  /checking your browser before/i,
  /verify you are (a |not a )?human/i,
  /enable javascript and cookies to continue/i,
  /attention required.*cloudflare/i,
  /\bray id\b/i,
  /\bcf-ray\b/i,
  /please complete the security check/i,
  // The walls that are not Cloudflare. Without these, a vendor denial page falls
  // through to the content heuristics below, and which one it lands on depends
  // only on how much boilerplate the vendor prints around the denial: a short one
  // reads as insufficient_content, a long one as no_apply_control. Neither is a
  // challenge code, so liveness-browser.isChallengeResult() never offers the
  // headed-browser retry that clears a Cloudflare wall, and openrouter-runner's
  // UNREADABLE_PAGE_CODES lets the long shape through to be judged as if it were
  // the posting. Match the interstitial's own wording, not the vendor name: a
  // posting hosted by a bot-protection company names these vendors on purpose.
  /access to this page has been denied/i, // PerimeterX / HUMAN
  /incapsula incident id/i, // Imperva / Incapsula
  // Sucuri's block page is 'Sucuri WebSite Firewall - Access Denied', but the product name
  // alone is also a skill a posting lists ('Experience with Sucuri Website Firewall'), and
  // the challenge check runs before the apply control, so a live posting that names it
  // would read as a wall and never get the apply-control verdict (CodeRabbit on #8956).
  // The denial wording has to sit on the same line as the product name, which is why this
  // one is matched against the line-preserved body below: the list above runs on a body
  // whose line breaks are already gone, so "[^\n]" there could never see them
  // (CodeRabbit follow-up on #8956).
  /unusual traffic from your computer network/i, // generic anti-automation access denied
];

// The denial and challenge wording a DataDome interstitial carries, shared by
// the three patterns below so one list cannot drift from another. A bare
// "verification" is not one of them: "identity verification workflows" is a
// live posting's prose about the vendor, and it sat within a sentence of the
// name (CodeRabbit on #8956). The phrase has to be the visitor's own gate.
const DATADOME_DENIAL = String.raw`denied|forbidden|captcha|verification (?:is )?required|complete (?:the |your )?verification|unusual traffic|enable (?:js|javascript)|ad ?blocker|you have been blocked`;

const LINE_SCOPED_BOT_CHALLENGE_PATTERNS = [
  /sucuri website firewall[^\n]{0,40}\baccess denied\b/i,
  // DataDome names itself on its interstitial ("This page is protected by
  // DataDome"), but a posting can also say it builds sites protected by
  // DataDome, and that sentence is not a wall. The attribution needs denial or
  // challenge wording on the same line to count, which is why these two are
  // here and not above: the list above runs on a body whose line breaks are
  // already gone, so "[^\n]" there could never see them (CodeRabbit on #8956).
  // "human" is deliberately not one of the alternatives: on a line-preserved
  // body "DataDome ... Human Resources" is a posting, and the interstitial's own
  // "verify you are human" is already matched above. Nor is a bare "blocked":
  // "triage requests blocked by DataDome" is incident-response prose on a live
  // posting, so the denial has to be of the visitor's own access (CodeRabbit on
  // #8956).
  new RegExp(String.raw`\bdatadome\b[^\n]{0,80}\b(?:${DATADOME_DENIAL})\b`, 'i'),
  new RegExp(String.raw`\b(?:${DATADOME_DENIAL})\b[^\n]{0,80}\bdatadome\b`, 'i'),
  // The interstitial can put its two sentences on separate lines - a <br> or a
  // block end between them - and the runner keeps rendered line breaks so a
  // posting's own lines stay apart. The attribution line is distinctive enough
  // to pair with a denial on the line above it: a posting that names DataDome,
  // even beside the word "denied", does not carry "this page is protected by
  // DataDome" as a line of its own (CodeRabbit on #8956).
  // Both sides are bounded: an unbounded [^\n]* on each side of the denial word
  // made a denial-heavy page scan each of its lines more than once (CodeRabbit
  // on #8956). A denial sits within a sentence of the line, never 200 characters
  // away, and the attribution line is fixed.
  new RegExp(String.raw`^[^\n]{0,200}?\b(?:${DATADOME_DENIAL})\b[^\n]{0,200}?\nthis page is protected by datadome\b`, 'im'),
];

// Cloudflare titles its own interstitials, whatever the site's branding in the
// body: "Just a moment..." for a managed challenge, "Attention Required! |
// Cloudflare" for a block. A site-branded challenge body can be long, and a
// reader that keeps a long page does not judge it by phrases a real posting may
// quote, so it matches the title of the page that settled instead (#6713).
// Callers check it only on an HTTP error: a challenge the browser passes
// reloads the real posting under its own title.
const CLOUDFLARE_INTERSTITIAL_TITLES = [
  { re: /^just a moment\.{0,3}(?:…)?$/i, kind: 'challenge page' },
  { re: /^attention required!?\s*\|\s*cloudflare$/i, kind: 'block page' },
];

/**
 * @param {string} title - the rendered page title
 * @returns {string|null} the interstitial kind, or null
 */
export function cloudflareInterstitial(title) {
  const text = String(title ?? '').trim();
  return CLOUDFLARE_INTERSTITIAL_TITLES.find(({ re }) => re.test(text))?.kind ?? null;
}

const EXPIRED_URL_PATTERNS = [
  /[?&]error=true/i,
  /recruiting\.paylocity\.com\/recruiting\/jobs\/jobnotfound(?:\/|\?|#|$)/i,
];

const APPLY_PATTERNS = [
  /\bapply\b/i,
  /\bsolicitar\b/i,
  /\bbewerben\b/i,
  /\bpostuler\b/i,
  /submit application/i,
  /easy apply/i,
  /start application/i,
  /ich bewerbe mich/i,
  // Polish (pracuj.pl, justjoin.it, bulldogjob.pl): "Aplikuj" / "Aplikuj teraz" /
  // "Wyślij CV" / "Przejdź do panelu aplikowania". Without these, a fully-loaded
  // Polish posting has no recognized apply control and falls to no_apply_control.
  /\baplikuj\b/i,
  /panelu aplikowania/i,
  // Accent-free: apply controls go through normalizeForMatch too ("wyślij" → "wyslij").
  /wyslij (cv|aplikacj)/i,
  // Dutch (VDAB, Recruitee career sites in Dutch): "Solliciteer nu", "Solliciteren".
  /\bsollicit(?:eer|eren)\b/i,
  // Spanish (getManfred): "¡Apúntame!", "sign me up". Not the verb "aplicar":
  // most getManfred postings, closed ones too, have an FAQ button such as
  // "¿Puedo aplicar si vivo fuera de España?".
  /\bapuntame\b/i,
  // Spanish (HiringRoom): "Postularse". The label, not the verb: every HiringRoom
  // posting also links a help article, "¿Cómo me postulo?" ("how do I apply?").
  /\bpostularse\b/i,
  // Spanish (Computrabajo): "Postularme". Only at the start of the label, like the
  // Bulgarian noun below: a help link such as "¿Cómo postularme?" is not Apply.
  // Without it every live Computrabajo posting read no_apply_control and
  // scan --verify dropped it (16 of 83 on 2026-11-18, most of them infrastructure
  // roles in Argentina).
  /^postularme\b/i,
  // Chinese MokaHR and Feishu Jobs detail pages use these exact control texts.
  // Keep them narrow: bare “申请” appears in descriptive prose, while longer
  // labels containing “投递” can be status/history controls rather than Apply.
  /^申请职位$/,
  /^投递$/,
  // Vietnamese (CareerViet): "NỘP ĐƠN ỨNG TUYỂN". NFD leaves Đ/đ as is, so the
  // first letter of "đơn" is matched explicitly. This label alone proves
  // nothing: a closed CareerViet posting keeps its whole page and this button,
  // which is why the deadline check in classifyLiveness runs before the apply
  // control is read.
  /\bnop [dđ]on ung tuyen\b/i,
  // Bulgarian (dev.bg, zaplata.bg, wherewework.bg): "Кандидатствай" /
  // "Кандидатствайте сега". normalizeForMatch strips the breve, so "й" arrives
  // as "и". \b only knows ASCII word characters, so Cyrillic edges use
  // lookarounds instead.
  /^кандидатства[ий](?:те)?(?![\p{L}\p{M}])/iu,
  // jobtiger.bg labels Apply with the noun, wherewework.bg's external link with
  // "Външно кандидатстване". Only at the start of the label: the noun also ends
  // advice-article links ("…писмо за кандидатстване"), which are not Apply.
  /^(?:външно )?кандидатстване(?![\p{L}\p{M}])/iu,
  // Norwegian (arbeidsplassen.no, Jobbnorge, employer career sites): "Gå til
  // søknad", "Send søknad", "Søk på stillingen", "Søk nå". normalizeForMatch
  // turns "å" into "a" but leaves "ø" alone, so both are spelled here as they
  // arrive. Bare "Søk" is not Apply: it is also every Norwegian site's search
  // button ("Søk", "Søk etter stillinger"), so only the qualified labels count,
  // and only at the start of the label.
  /^(?:ga til|send) s[øo]knad(?:en)?(?![\p{L}\p{M}])/iu,
  /^s[øo]k (?:pa (?:denne |den )?(?:stillingen|jobben)|stillingen|her|na)(?![\p{L}\p{M}])/iu,
  // Swedish (Varbi, Swedish public-sector and employer career sites): "Sök
  // jobbet", "Sök tjänsten", "Ansök" / "Ansök nu". Varbi labels its apply
  // button "Logga in och sök jobbet" even on the posting's English page —
  // measured 2026-12-26 on vgregion.varbi.com (jobID 995406), where a live
  // posting read no_apply_control without these. Bare "Sök" is not Apply: it
  // is also every Swedish site's search button, so only the qualified labels
  // count. Closed Varbi postings answer 404, so the button never outlives the
  // posting there. NFD folds ö→o, ä→a and å→a; \b only knows ASCII word
  // characters, so a trailing edge that must not grow ("ansok" must not match
  // the noun "ansökan") uses the same lookaround as the Cyrillic/Norwegian
  // patterns above. "Ansök" is anchored at the start of the label, like
  // "postularme": a help link such as "Så här ansöker du" is not Apply.
  /\bsok jobbet(?![\p{L}\p{M}])/iu,
  /\bsok tjansten(?![\p{L}\p{M}])/iu,
  /^ansok(?![\p{L}\p{M}])/iu,
];

// CareerViet prints the application deadline in the posting's info block as
// "Hết hạn nộp 30/11/2026" and shows nothing else once it has passed (#4832).
// After normalizeForMatch: "het han nop 30/11/2026". Day first, in Vietnam's
// calendar. Only the first occurrence counts: it is the posting's own block,
// and a later one could belong to a related-jobs card.
const DEADLINE_PATTERN = /\bhet han nop\s+(\d{1,2})\/(\d{1,2})\/(\d{4})\b/i;
const DEADLINE_TIME_ZONE = 'Asia/Ho_Chi_Minh';

// True when the posting's stated deadline is before today. The deadline day
// itself is still open, and an impossible date (31/02) says nothing, so it is
// not read as a closure: a false `expired` costs the posting every later scan.
function deadlinePassed(bodyText, now, bodyLines = bodyText) {
  const railFreeLines = cutAtRelatedRail(bodyLines).replace(/\n+/g, '\n');
  const railFreeText = railFreeLines.replace(/\n/g, ' ');
  const match = DEADLINE_PATTERN.exec(railFreeText);
  if (!match) return null;
  const [day, month, year] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const deadline = new Date(Date.UTC(year, month - 1, day));
  if (deadline.getUTCFullYear() !== year || deadline.getUTCMonth() !== month - 1 || deadline.getUTCDate() !== day) return null;
  // Built from formatToParts: the field order of a formatted date is locale
  // data, and en-CA has rendered MM/DD/YYYY on some ICU builds.
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: DEADLINE_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const part = (type) => parts.find((p) => p.type === type).value;
  const today = `${part('year')}-${part('month')}-${part('day')}`;
  const isoDeadline = deadline.toISOString().slice(0, 10);
  return isoDeadline < today ? match[0] : null;
}

// A labelled closing date in the posting's own words: "Closing date: 10 June
// 2026", "Application deadline: 10.06.2026", "Apply by 2026-06-10". Only a label
// directly before the date counts, so "deadline for relocation" prose and a bare
// date never match. The label list is spelled in the normalized alphabet.
const DEADLINE_LABEL = String.raw`(?:closing date|application deadline|applications? close(?:s|d)?(?: on)?|apply by|(?<!(?:project|thesis|submission|deliverable|milestone|relocation|completion|payment|tender|bid|proposal)\s)deadline|bewerbungsfrist|date limite(?: de candidature)?|fecha limite(?: de inscripcion)?)`;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH_NAME = String.raw`(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)`;
const DATE_BODY = String.raw`(?:(\d{4})-(\d{1,2})-(\d{1,2})|(\d{1,2})[./](\d{1,2})[./](\d{4})|(\d{1,2})(?:st|nd|rd|th)?\s+(${MONTH_NAME})\.?,?\s+(\d{4})|(${MONTH_NAME})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4}))`;
const LABELLED_DEADLINE = new RegExp(String.raw`\b${DEADLINE_LABEL}\s*[:\-–]?\s*` + DATE_BODY + String.raw`(?!\d)`, 'gi');
// A deadline the page says it moved: "Closing date: 30 November 2026 (extended
// to 31 December 2026)" or ", extended to ...". The posting stays open until the
// new date, so the extension date replaces the captured one (and an unreadable
// replacement date leaves the verdict open rather than falling back to the
// original date).
const EXT_LEAD = String.raw`^[ \t]*(?:\(|,|[-–—])?[ \t]*(?:(?:deadline|date)[ \t]+)?(?:(?:has[ \t]+)?(?:been[ \t]+)?(?:now[ \t]+)?|now[ \t]+)?(?:extended|postponed|pushed(?:[ \t]+back)?|prolong(?:ee?|ed)|verlangert|prorogad[oa]|ampliad[oa])\b`;
const EXTENDED_DEADLINE = new RegExp(EXT_LEAD + String.raw`[ \t]*(?:to|until|through|til|till|au|jusqu[' ]?au|bis|hasta|al)[ \t]+` + DATE_BODY + String.raw`(?!\d)`, 'i');
const EXTENDED_UNRESOLVED = new RegExp(EXT_LEAD, 'i');

function validDay(year, month, day) {
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day ? d : null;
}

// The latest day a labelled date can mean. "06/10/2026" is June 10 in the US and
// 6 October elsewhere, so a slash or dotted date with both fields up to 12 is
// read as the later of the two: the posting is only closed when both are past.
function latestDeadline(match) {
  if (match[1]) return validDay(Number(match[1]), Number(match[2]), Number(match[3]));
  if (match[4]) {
    const [a, b, year] = [Number(match[4]), Number(match[5]), Number(match[6])];
    const dayFirst = validDay(year, b, a);
    const monthFirst = validDay(year, a, b);
    return [dayFirst, monthFirst].filter(Boolean).sort((x, y) => y - x)[0] ?? null;
  }
  if (match[7]) return validDay(Number(match[9]), MONTHS.indexOf(match[8].slice(0, 3).toLowerCase()) + 1, Number(match[7]));
  return validDay(Number(match[12]), MONTHS.indexOf(match[10].slice(0, 3).toLowerCase()) + 1, Number(match[11]));
}

// More than one distinct labelled date means a listing page or a posting with
// several rounds, and the first one may belong to another job's card: say
// nothing. The day after the date is the first day it reads as passed (the
// posting is live on its closing date, in any time zone: `now` is read in UTC).
// Headings that start a related-jobs rail; a labelled date under one belongs
// to another job's card, not to this posting. Spelled in the normalized
// alphabet. The phrase must sit on its own line: "Unlike similar jobs, this
// role closes on ..." is prose about THIS posting, and cutting the scan there
// would hide the posting's own deadline (CodeRabbit on #8339). Matched on the
// line-preserving form, which aligns index for index with bodyText.
const RELATED_JOBS_HEADING = /(?:^|\n)[ \t]*(?:#{1,6}[ \t]+)?(?:similar (?:jobs|roles|positions|openings|vacancies|listings)(?: (?:at|from|in|to)\b[^\n]{0,40})?|jobs similar to this(?: one)?|related (?:jobs|roles|positions|openings|vacancies|listings)|other (?:jobs|roles|positions|openings|vacancies|listings)(?: (?:at|from|in|you|like)\b[^\n]{0,40})?|you (?:might|may) also (?:like|be interested in)|more (?:jobs|roles|positions|openings|vacancies) (?:like this|(?:at|from|in)\b[^\n]{0,40})|jobs you (?:might|may) (?:also )?(?:like|be interested in)|open (?:jobs|roles|positions|vacancies) at\b[^\n]{0,40}|recommended(?: (?:jobs|roles|positions|openings|for you))?|recently viewed(?: jobs)?|people also viewed|explore (?:more|other) (?:jobs|roles|openings)|viec lam tuong tu|(?:ahnliche|andere|weitere) (?:jobs|stellen|stellenangebote|positionen)|emplois? similaires?|autres offres(?: d'emploi)?|ofertas (?:similares|relacionadas)|empleos (?:similares|relacionados)|(?:vacantes|puestos|posiciones) similares|otr(?:as ofertas|os empleos)|vagas semelhantes|offerte simili|vergelijkbare vacatures|похожие вакансии|関連(?:する)?求人|類似求人|似た求人|おすすめ(?:の)?求人)[ \t]*(?:\(\d+\))?(?:[ \t]*:[ \t]*[^\n]*)?[ \t]*(?:\n|$)/i;

// A labelled date or a closure notice under a related-jobs rail belongs to
// another job's card, so both scans stop at the rail (CodeRabbit on #8339).
function cutAtRelatedRail(text) {
  const relatedAt = text.search(RELATED_JOBS_HEADING);
  return relatedAt === -1 ? text : text.slice(0, relatedAt);
}

// The historical phrase must sit directly on the label (at most two modifier
// words between them): earlier "last year" prose elsewhere on the line does not count.
const HISTORICAL_DEADLINE_PREFIX = /\b(?:last|previous|prior|past|earlier|former)\s+(?:year|cycle|round|intake|season|term|session|semester)(?:'s|s')?(?:\s+[a-z-]+){0,2}\s*[:,-]?\s*$/i;

function genericDeadlinePassed(bodyText, now, bodyLines = bodyText) {
  const scan = cutAtRelatedRail(bodyLines).replace(/\n+/g, '\n');
  const found = [];
  for (const match of scan.matchAll(LABELLED_DEADLINE)) {
    // "Last year's application deadline: ..." names a past window, not this
    // posting's own deadline.
    const lineStart = scan.lastIndexOf('\n', match.index) + 1;
    if (HISTORICAL_DEADLINE_PREFIX.test(scan.slice(lineStart, match.index))) continue;
    let date = latestDeadline(match);
    const rest = scan.slice(match.index + match[0].length, match.index + match[0].length + 80);
    const ext = EXTENDED_DEADLINE.exec(rest);
    if (ext) {
      date = latestDeadline(ext);
    } else if (EXTENDED_UNRESOLVED.test(rest)) {
      // The page says the deadline moved but the new date is unreadable: the
      // old date no longer closes the posting, so say nothing.
      return null;
    }
    if (!date) return null;
    found.push({ date, text: match[0] });
  }
  if (!found.length) return null;
  const distinct = new Set(found.map((f) => f.date.toISOString().slice(0, 10)));
  if (distinct.size !== 1) return null;
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  return found[0].date.getTime() < today.getTime() ? found[0].text : null;
}

const MIN_CONTENT_CHARS = 300;

// A job-detail URL almost always carries the posting's identity: a numeric req id
// (Greenhouse, Workday pid, Microsoft) or a UUID (Lever, Ashby). If the requested
// URL had one and the final URL lost it, the browser landed somewhere else.
// liveness-browser.mjs reads the same id to tell the posting's own Apply link
// from the site's links in the page chrome.
const JOB_ID_TOKEN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d{5,}/gi;
// Its source, for the control walk, which runs in the page and cannot import it.
export const JOB_ID_PATTERN = JOB_ID_TOKEN.source;

export function jobIdToken(url = '') {
  const matches = url.match(JOB_ID_TOKEN);
  return matches ? matches[matches.length - 1].toLowerCase() : null;
}

const UUID_ONLY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUMERIC_ID_ONLY = /^\d{5,}$/;

// A board that moves its postings to a new id scheme redirects the old
// address to the new one: one board sends /careers/{uuid} to
// /careers/{number}/{slug} (measured 2026-12-04 on a live posting with a
// Submit Application button). The requested id is gone from the final URL, so
// the redirect guard below read it as off the posting. The redirect is the
// same posting when it stays on the same host, the new id sits in the same
// path segment under the same path, and the id changed kind (a UUID for a
// number or the reverse). A redirect to a search or listing page has no id in
// that segment, and a redirect to ANOTHER posting of the same board keeps the
// board's id kind, so both still read as off the posting. A redirect to a
// sign-in path under the new id (/careers/12345/login) is the board's sign-in,
// not the posting, so it keeps the sign_in_required verdict.
// Only the path, or a hash route (#/login, #!/login), names a sign-in page:
// a return address in a query (?returnUrl=/login, #/apply?next=/login) does
// not make the posting one.
function signInAddress(to) {
  const hashRoute = /^#!?\//.test(to.hash) ? to.hash.replace(/^#!?/, '').split('?')[0] : '';
  return Boolean(firstMatch(SIGN_IN_URL_PATTERNS, to.pathname) || firstMatch(SIGN_IN_URL_PATTERNS, hashRoute));
}

export function reissuedPostingId(requestedUrl, finalUrl, jobId = jobIdToken(requestedUrl)) {
  if (!jobId || !finalUrl) return false;
  let from;
  let to;
  try {
    from = new URL(requestedUrl);
    to = new URL(finalUrl);
  } catch {
    return false;
  }
  if (signInAddress(to)) return false;
  if (from.hostname.toLowerCase() !== to.hostname.toLowerCase()) return false;
  // Paths are case-sensitive, so the part before the id is compared as
  // written (/careers/Openings is not /careers/openings); only the id itself,
  // whose hex digits a board may print in either case, is matched without it.
  const fromSegments = from.pathname.split('/');
  const toSegments = to.pathname.split('/');
  const at = fromSegments.findIndex((segment) => segment.toLowerCase() === jobId);
  if (at < 1 || at >= toSegments.length) return false;
  if (fromSegments.slice(0, at).join('/') !== toSegments.slice(0, at).join('/')) return false;
  const reissued = toSegments[at].toLowerCase();
  return (UUID_ONLY.test(jobId) && NUMERIC_ID_ONLY.test(reissued))
    || (NUMERIC_ID_ONLY.test(jobId) && UUID_ONLY.test(reissued));
}

// A job board's own apply link (/jobs/{slug}/apply) exists to send the reader
// to the employer's page for the job on another site. That page's address
// never carried the board's id and need not repeat the board's wording of the
// title, so neither absence says the posting closed (LaraJobs, #8320). Nor
// does the page vouch for the posting: it stays unconfirmed. A closed ad's
// link that 404s, or lands back on the board (its www host or another of its
// subdomains included), is not a handoff.
export function applicationHandoff(requestedUrl, finalUrl) {
  try {
    const from = new URL(requestedUrl);
    const to = new URL(finalUrl);
    if (from.pathname.replace(/\/+$/, '').split('/').pop()?.toLowerCase() !== 'apply') return false;
    const board = from.hostname.toLowerCase().replace(/^www\./, '');
    const landed = to.hostname.toLowerCase().replace(/^www\./, '');
    return landed !== board && !landed.endsWith(`.${board}`) && !board.endsWith(`.${landed}`);
  } catch {
    return false;
  }
}

function firstMatch(patterns, text = '') {
  return patterns.find((pattern) => pattern.test(text));
}

// A hard pattern names a closure; it cannot tell whether the closure has
// happened. A live posting often says how it will end: "applications will be
// accepted until the position has been filled", "we will contact shortlisted
// candidates once applications have closed". Both read as banners, and hard
// patterns are checked before the apply control, so scan --verify recorded the
// live posting as skipped_expired and every later scan skipped it.
//
// So an occurrence counts only when no time or condition word opens its clause:
// none within ten words of the end of the match, with no clause punctuation and
// no line break in between. The line break matters because a banner sits on a
// line of its own, under page chrome that often ends without punctuation ("Sign
// in if you already have a profile"). With the lines joined, that "if" opened
// the banner's clause and the closed posting read as open. Every occurrence is
// checked, since a page can carry the closing line in its copy and a real
// banner above it.
//
// Words are separated by a single space because normalizeForMatch() leaves one
// character per run of whitespace; "\n" is not a space, so the clause stops there.
// The Norwegian openers are spelled as normalizeForMatch() leaves them (når →
// "nar", så → "sa"; ø is kept): public-sector postings routinely say "Når
// søknadsfristen er utløpt, blir søkerlisten offentliggjort", which describes
// what happens after the deadline, not a closed posting (#6620). "for" and "til"
// are left out because they are also prepositions in both languages. So is
// "etter" ("Søk etter stillinger"); see ETTER_BEFORE_MATCH for the one place a
// bare "etter" opens the clause.
const CONDITION_MARKER =
  /(?:\b(?:until|till|once|when|whenever|after|before|unless|if|whether|as soon as|nar|etter at|inntil|hvis|dersom|sa snart|wenn|sobald|nachdem|falls|bevor|cuando|hasta que|una vez|en caso de que|en caso de|en caso|quando|fino a quando|una volta|depois|wanneer|zodra|nadat|voordat)|(?<![\p{L}\p{N}])(?:før|когда|пока|если|после))/iu;
const TIME_OR_CONDITION_CLAUSE = new RegExp(
  String.raw`${CONDITION_MARKER.source} (?:[^\s.,;:!?…|•·]+ ){0,9}[^\s.,;:!?…|•·]+$`, 'iu',
);
// French openers of a condition or time clause: "Si le poste est pourvu, cette
// annonce sera retirée" describes what happens once the posting closes. They
// apply only to a French closure match: "si" is also an Italian pronoun ("si è
// chiusa") and Spanish "sí", so the shared marker above leaves it out.
// Spanish openers of a condition or time clause. "si" is left out of the shared
// marker above for the reason the French block gives, so it lives here and
// applies only to a Spanish closure match.
const SPANISH_CONDITION_CLAUSE = new RegExp(
  String.raw`\b(?:si|en caso de que|en caso de|en caso) (?:[^\s.,;:!?…|•·]+ ){0,9}[^\s.,;:!?…|•·]+$`, 'iu',
);
const SPANISH_MATCH_START = /^(?:(?:esta|la) )?(?:oferta|vacante|convocatoria|publicacion|posicion)\b/i;
const FRENCH_CONDITION_CLAUSE = new RegExp(
  String.raw`\b(?:si|s'il|lorsque|lorsqu'\s*\p{L}+|quand|des que|une fois que|apres que|avant que|jusqu'a ce que|au cas ou|dans le cas ou|des lors que) (?:[^\s.,;:!?…|•·]+ ){0,9}[^\s.,;:!?…|•·]+$`, 'iu',
);
const FRENCH_MATCH_START = /^(?:(?:cette|ce|le|les) |l')?(?:offre|poste|annonce|candidatures|recrutement)\b/i;
const DIRECT_CONDITION = new RegExp(String.raw`${CONDITION_MARKER.source} (?:the |this )?$`, 'iu');

// A bare "etter" opens the clause only when the match itself starts at the
// deadline noun right after it: "Søknader behandles etter søknadsfristen er
// utløpt". A lookahead for the noun anywhere after "etter" also caught a sort
// control: "Sorter etter søknadsfrist Stillingen er besatt", with the control
// and the banner joined on one line, read the banner as part of a time clause
// and the filled position as active (#6788).
const ETTER_BEFORE_MATCH = /(?<![\p{L}\p{N}])etter $/iu;
const DEADLINE_NOUN_START = /^s[øo]knadsfrist/iu;

// A line break right after a time or condition opener is that opener's own
// sentence continuing: "applications are accepted until <br> the position has
// been filled". Any other break still ends the clause, so a closure banner on a
// line of its own is not swallowed by the line above it, whatever case that
// line ends in (CodeRabbit on #8956).
const CLAUSE_OPENER_AT_BREAK =
  /(?:\b(?:until|till|once|when|whenever|after|before|unless|if|whether|as soon as|nar|etter at|inntil|hvis|dersom|sa snart)|(?<![\p{L}\p{N}])før)[ \t]*\n/giu;
// A rendered line cannot end on a word that has to be followed by the rest of
// its phrase: an article, a preposition or a conjunction. A break after one is a
// wrap inside the sentence, not a line boundary, so "accepted until the<br>
// position has been filled" stays one clause (santifer on #8956). A banner on a
// line of its own follows a complete word ("...have an account"), so the line
// above it is still outside its clause.
// The clause reaches back at most ten words from the match end, so a bounded
// window before it is all the test can see. Testing the whole prefix for every
// match made a page carrying many banners quadratic - 5,000 of them in 170 KB
// took 12 s (CodeRabbit on #8956).
const CLAUSE_LOOKBACK = 600;

const CLAUSE_WRAP_AT_BREAK =
  /\b(?:the|a|an|and|or|of|to|in|on|at|by|for|with|from|into|until|till|that|which|que|qui|de|du|des|le|la|les|un|une|et|ou|pour|dans|sur|avec|ce|cette)\n/giu;

// The one line break a closure pattern accepts is the one between "closed on"
// and its date, in any of the spellings the closed-on patterns take.
const CLOSED_ON_BREAK = /\bclosed on\n\s*(?:\d|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))/i;

// Where the closure's own sentence starts: a sentence end or a line break in the
// text before the match closes every condition in front of it, so a contact line
// on its own line is not read as the notice's condition. The sentence patterns
// run on text whose runs of breaks are already one break, so a paragraph break
// arrives here as a newline. A break inside the match is not cut: the condition
// there is the notice's own subject ("Si le poste" / break / "est pourvu").
const CLAUSE_SENTENCE_BREAK = /[.!?;\u2026](?=\s|$)|\n/gu;
// A line that holds only the opener of a French condition continues into the
// next one ("Si" / "le poste est pourvu, cette annonce sera retiree"), so that
// break is not a clause boundary.
const FRENCH_OPENER_AT_LINE_END = new RegExp(
  String.raw`^[ \t]*(?:si|s'il|lorsque|lorsqu'|quand|des que|une fois que|apres que|avant que|jusqu'a ce que|au cas ou|dans le cas ou|des lors que)[ \t]*$`, 'iu',
);

function clauseTail(before) {
  let start = 0;
  // The line the last break ended, so each break tests one line and the scan
  // stays linear on a long body (CodeRabbit on #9675).
  let lineStart = 0;
  for (const boundary of before.matchAll(CLAUSE_SENTENCE_BREAK)) {
    if (boundary[0] === '\n' && FRENCH_OPENER_AT_LINE_END.test(before.slice(lineStart, boundary.index))) continue;
    start = boundary.index + boundary[0].length;
    lineStart = start;
  }
  return before.slice(start);
}

function opensTimeOrConditionClause(lines, match) {
  const end = match.index + match[0].length;
  // The closure patterns accept one break: the one between "closed on" and its
  // date. The clause test stops at a line break, so that break is read as a space
  // here. Every other break inside a match stays a clause boundary, which keeps a
  // banner on its own line a closure even when the match starts in the line above
  // it: the filled-role pattern begins at the "job" of "Sign in if you want this
  // job" and runs into "This position has been filled." (CodeRabbit on #8339).
  // Bounded, not the whole prefix: the clause test reads at most ten words back,
  // so a window is enough, and slicing 170 KB per match made 5,000 closure
  // banners quadratic (this branch's performance test).
  const before = lines.slice(Math.max(0, match.index - CLAUSE_LOOKBACK), match.index);
  const raw = lines.slice(match.index, end);
  const within = CLOSED_ON_BREAK.test(raw) ? raw.replace(/\n/g, ' ') : raw;
  const clauseText = before + within;
  if (TIME_OR_CONDITION_CLAUSE.test(clauseText)) return true;
  // A French condition can be set off by a paragraph break ("Si le poste" /
  // blank line / "est pourvu, cette annonce sera retiree"), and the clause text
  // keeps its line breaks: the condition reads the same text with them closed up
  // (CodeRabbit on #9675). Closing them up also joined a sentence that had
  // already ended to the notice ("Contactez-nous si besoin" / blank line /
  // "Cette offre a expire", which read as the condition "si besoin Cette offre a
  // expire"), so only the closure's own sentence is read: the text before the
  // match is cut at its last sentence end or line break, while a break inside
  // the match still belongs to the condition (pre-push gate on #9675).
  if (FRENCH_MATCH_START.test(match[0])
    && FRENCH_CONDITION_CLAUSE.test((clauseTail(before) + within).replace(/\n+/g, ' '))) return true;
  if (SPANISH_MATCH_START.test(match[0]) && SPANISH_CONDITION_CLAUSE.test(clauseText)) return true;
  // A wrapped condition can introduce a filled role directly ("once the
  // position has been filled"). Never join a completed clause to a banner.
  if (/^(?:job|position|role|posting|opening|vacancy|requisition|req|listing) has been filled$/iu.test(match[0])) {
    // The marker may be wrapped from its noun by the page's own line break
    // ("accepted until this\nposition has been filled"), so trailing
    // whitespace is not part of the test (CodeRabbit on #8956).
    // The local window, not clauseText sliced by match.index: that index counts
    // from the page start while clauseText begins CLAUSE_LOOKBACK before the
    // match, so past 600 characters the prefix was empty and a live posting's
    // "accepted until this position has been filled" read as a banner
    // (santifer on #8956).
    const prefix = before.replace(/\s+$/u, ' ');
    if (DIRECT_CONDITION.test(prefix)) return true;
  }
  return DEADLINE_NOUN_START.test(match[0])
    // Same window, same reason: the last 40 characters before the match, taken
    // from `before` rather than from an index into the whole page.
    && ETTER_BEFORE_MATCH.test(before.slice(-40));
}

// The date may start on the next line: extracted text keeps the line break
// between "closed on" and its date ("This posting was closed on\n15 December
// 2020"), and requiring a literal space made a wrapped banner read as active
// where main expired it (CodeRabbit on #8339). One break, nothing more, so the
// date still has to sit in the notice's own clause.
const CLOSED_ON_DATE_PART = String.raw`(?:\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*\s+\d{1,2}|\d{4}-\d{1,2}-\d{1,2}\b)`;
const CLOSED_ON_DATE_RE = new RegExp(
  String.raw`(?:^[ \t]*(?:[^\n]{0,30}\bposted\b[ \t]+(?:(?:\d[\w./,-]*|${MONTH_NAME}\.?,?|ago|days?|weeks?|hours?|today|yesterday|on)[ \t]+){1,6})?|\b(?:job|jobs|position|role|posting|opening|vacancy|requisition|req|listing|advert(?:isement)?|applications?)\b[^.!?\n]{0,40}?\b)(?<!\b(?:will|to|may|might|could|should|would)\s+(?:be|remain|stay)(?:\s+(?:\w+ly|kept|held))?\s+)closed on[ \t]*(?:\n[ \t]*)?${CLOSED_ON_DATE_PART}(?![^\n]{0,20}\bfor\s+(?:the\s+)?(?:holidays?|maintenance|renovations?|christmas|new\s+year))`,
  'img',
);

// `lines` keeps its line breaks (normalizeForMatch with keepLineBreaks). The
// patterns match on the joined text, as every other check here does, so a
// banner broken over two lines still matches; only the clause test sees the
// breaks.
function firstStatedMatch(patterns, lines = '', { datedClosure = true } = {}) {
  const text = lines.replace(/\n/g, ' ');
  // The clause test's copy joins a break only after an opener. Both copies keep
  // one character per line break, so a match's index in `text` is its index in
  // `clauseText`, and the replacement runs once for the whole page.
  const clauseText = lines
    .replace(CLAUSE_OPENER_AT_BREAK, (opener) => `${opener.slice(0, -1)} `)
    .replace(CLAUSE_WRAP_AT_BREAK, (word) => `${word.slice(0, -1)} `);
  const hard = patterns.find((pattern) => {
    for (const match of text.matchAll(new RegExp(pattern, `${pattern.flags}g`))) {
      if (readsFilledWithDescription(text, match)) continue;
      if (!opensTimeOrConditionClause(clauseText, match)) return true;
    }
    return false;
  });
  if (hard) return hard;
  // The dated closure is checked once, against the text with its line breaks:
  // it reads a job noun up to 40 characters from "closed on", and a heading on
  // its own line above the copy is not that subject (CodeRabbit on #9675).
  if (!datedClosure) return undefined;
  for (const match of lines.matchAll(CLOSED_ON_DATE_RE)) {
    if (!opensTimeOrConditionClause(lines, match)) return CLOSED_ON_DATE_RE;
  }
  return undefined;
}

// Labels that mean Apply on one host only. Elsewhere "Submit Resume" can be a
// talent-pool button, so it says nothing about the posting.
const HOST_APPLY_PATTERNS = new Map([
  // Apple labels Apply "Submit Resume". Without this a live Apple posting read
  // no_apply_control. Only at the start of the label, so a link that merely
  // mentions submitting a resume is not Apply. Accent-free: controls go through
  // normalizeForMatch, so "Résumé" arrives as "Resume".
  ['jobs.apple.com', [/^submit resume\b/i]],
]);

function hostApplyPatterns(url) {
  try {
    return HOST_APPLY_PATTERNS.get(new URL(url).hostname) ?? [];
  } catch {
    return [];
  }
}

function hasApplyControl(controls = [], url = '') {
  const patterns = [...APPLY_PATTERNS, ...hostApplyPatterns(url)];
  return controls.some((control) => patterns.some((pattern) => pattern.test(control)));
}

// A stored title can carry a trailing location tag ("Engineer - Remote United
// States", "Engineer (Berlin)") that a migrated page does not repeat. Only a
// bracket group or a dash/pipe suffix that reads as a location is dropped; a
// department suffix ("Director - Engineering") is part of the role.
const LOCATION_SUFFIX = /^(?:remote|hybrid|on[- ]?site|work from home|anywhere|[^,]+,\s*[A-Za-z]{2,}\b)/i;
function roleWithoutLocationTag(normalizedTitle) {
  const bracket = normalizedTitle.search(/\s*[([]/);
  const head = bracket === -1 ? normalizedTitle : normalizedTitle.slice(0, bracket);
  const dash = /\s[-\u2013\u2014|]\s/.exec(head);
  if (dash && LOCATION_SUFFIX.test(head.slice(dash.index + dash[0].length).trim())) {
    return head.slice(0, dash.index).trim();
  }
  return head.trim();
}

function squashWords(text) {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

// True when the page text names the role: the whole normalized title, or at
// least 60% of its distinct words (a search hit may abbreviate the title).
// A location tag in the title is ignored when it is the only thing missing.
function pageNamesTitle(bodyText, title) {
  const wanted = squashWords(normalizeForMatch(title));
  if (!wanted) return true;
  const haystack = ` ${squashWords(bodyText)} `;
  if (haystack.includes(` ${wanted} `)) return true;
  const role = squashWords(roleWithoutLocationTag(normalizeForMatch(title))) || wanted;
  if (role !== wanted && haystack.includes(` ${role} `)) return true;
  const words = [...new Set(role.split(' '))];
  const found = words.filter((w) => haystack.includes(` ${w} `)).length;
  return found / words.length >= 0.6;
}

// A sign-in page is a refusal of the request, not evidence the posting closed.
// The body test needs a sentence that asks for sign-in, so a "Sign in" link in a
// landing page's navigation does not match.
const SIGN_IN_URL_PATTERNS = [
  /\/(?:log|sign)[-_]?in(?:[/?#.]|$)/i,
  /\/(?:sso|oauth2?|authorize|accounts?\/login|session\/new)(?:[/?#.]|$)/i,
];
const SIGN_IN_BODY_PATTERNS = [
  /\b(?:sign|log) in to (?:continue|view|apply|access|your)\b/i,
  /\bplease (?:sign|log) in\b/i,
  /\byou (?:must|need to) (?:be )?(?:signed|logged) in\b|\byou (?:must|need to) (?:sign|log) in\b/i,
  /\bforgot (?:your )?password\b/i,
];

export function classifyLiveness({ status = 0, requestedUrl = '', finalUrl = '', bodyText: rawBodyText = '', applyControls: rawApplyControls = null, expectedTitle = '', now = new Date() } = {}) {
  const bodyLines = normalizeForMatch(rawBodyText, { keepLineBreaks: true });
  const bodyText = bodyLines.replace(/\n+/g, ' ');
  // An omitted `applyControls` means the caller never read the page's controls
  // (a text-only fetch such as lib/jd-page-fetch.mjs:771), which is a different
  // claim from `[]`: a page that was read and offered none. Only a confirmed
  // absence may close a posting on its closing date — a live page closed on a
  // guess is dropped from every later scan (CodeRabbit on #8339).
  const controlsKnown = rawApplyControls !== null && rawApplyControls !== undefined;
  const applyControls = (Array.isArray(rawApplyControls) ? rawApplyControls : []).map((control) => normalizeForMatch(control));

  // A Telegram channel post permalink is the opt-in post_link_fallback stand-in
  // url. It is a message page, not the employer's posting: a 404/410, a deleted
  // post or a closure banner there says nothing about whether the vacancy is
  // still open. Never closure evidence; leave the row unconfirmed.
  if (isTelegramPostPermalink(requestedUrl) || isTelegramPostPermalink(finalUrl)) {
    return { result: 'uncertain', code: 'non_employer_post_url', reason: 'Telegram post permalink — a channel message, not an employer posting page' };
  }

  if (status === 404 || status === 410) {
    return { result: 'expired', code: 'http_gone', reason: `HTTP ${status}` };
  }

  // Bot/anti-scraping walls — never expired. Check before the content-length and
  // listing-page heuristics, which would otherwise misread the short challenge
  // body as a dead posting. 403/503 are access-blocked signals, not "gone"
  // (a genuinely removed posting returns 404/410 or a hard-expired banner).
  const botChallenge = firstMatch(BOT_CHALLENGE_PATTERNS, bodyText)
    ?? firstMatch(LINE_SCOPED_BOT_CHALLENGE_PATTERNS, bodyLines);
  if (botChallenge) {
    return { result: 'uncertain', code: 'bot_challenge', reason: `anti-bot challenge: ${botChallenge.source}` };
  }
  // 429 belongs with 403/503: rate limiting is the board throttling US, never
  // evidence the posting is gone. Its body is a short "Too Many Requests", well
  // under MIN_CONTENT_CHARS, so without this it fell through to
  // insufficient_content, which then read as `expired` — and an expired result is
  // written to scan-history as skipped_expired, whose URL every later scan
  // dedup-skips (indefinitely, unless scan_history.recheck_after_days is set).
  // Scanning harder is exactly what earns a 429, so this compounds.
  if (status === 403 || status === 429 || status === 503) {
    return { result: 'uncertain', code: 'access_blocked', reason: `HTTP ${status} (access blocked, likely anti-bot)` };
  }
  // 401 and 451 refuse the REQUEST, not the posting: a sign-in wall, and a
  // posting withheld for legal reasons, usually by region. AGENTS.md: "a
  // login/error page is unconfirmed, not closed". Both bodies are short error
  // pages, so they fell through to insufficient_content and read as expired,
  // which scan --verify writes as skipped_expired and later scans dedup-skip.
  if (status === 401 || status === 451) {
    const why = status === 401 ? 'sign-in required' : 'unavailable for legal reasons, usually by region';
    return { result: 'uncertain', code: 'access_blocked', reason: `HTTP ${status} (${why})` };
  }
  // Any other 5xx is a transient origin error (502/504 gateway hiccups, 500s
  // during deploys), not evidence the posting is gone. Without this guard the
  // short error body ("502 Bad Gateway / nginx") falls through to the
  // insufficient-content heuristic and reads as expired — and a false
  // "expired" permanently dedup-filters a real job out of future scans.
  if (status >= 500) {
    return { result: 'uncertain', code: 'server_error', reason: `HTTP ${status} (transient server error)` };
  }

  const expiredUrl = firstMatch(EXPIRED_URL_PATTERNS, finalUrl);
  if (expiredUrl) {
    return { result: 'expired', code: 'expired_url', reason: `redirect to ${finalUrl}` };
  }

  // A dead permalink that 301s to a sign-in wall lost its jobId on redirect
  // because the request hit authentication, not a closure notice. The closure
  // patterns are read first, so a page that states the posting closed keeps that
  // verdict; the sign-in checks sit in the redirect guard below, where main
  // (#9186) reads a reissued id for sign-in text but not for a sign-in URL
  // (#8427).
  const jobId = jobIdToken(requestedUrl);
  const lostJobId = Boolean(jobId && finalUrl && !finalUrl.toLowerCase().includes(jobId));
  const handoff = applicationHandoff(requestedUrl, finalUrl);
  const reissued = lostJobId && reissuedPostingId(requestedUrl, finalUrl, jobId);
  // A redirect that left the posting for a sign-in wall lost the id to
  // authentication, not to a closure, so the copy on that page is not this
  // posting's: a sign-in URL wins over the closure patterns (#8427). Sign-in
  // copy alone does not: a landing page that states the posting closed keeps
  // that verdict. A reissued id is read the same way through reissuedPostingId,
  // which answers false for a sign-in path or hash route and true when only a
  // query names one.
  const signInUrl = firstMatch(SIGN_IN_URL_PATTERNS, finalUrl);
  const signInCopy = firstMatch(SIGN_IN_BODY_PATTERNS, bodyText);
  // The guard reads the same one-break text as the closure scan below: with the
  // paragraph breaks kept, joining them left two spaces and a notice set under a
  // break ("Job" / blank line / "not found.") missed, so the page read as a
  // sign-in wall instead of a closed posting (CodeRabbit on #9675).
  const structuralText = cutAtRelatedRail(bodyLines);
  // A handoff is read for a sign-in path or hash route whatever id its link
  // carries. A return address in its query does not name one.
  const handoffSignIn = handoff && signInAddress(new URL(finalUrl));
  if (handoffSignIn || (lostJobId && !reissued && ((signInUrl && !handoff)
    || (signInCopy
      && !firstStatedMatch(HARD_EXPIRED_PATTERNS, structuralText.replace(/\n+/g, '\n'))
      && !firstStandaloneLineNotice(structuralText))))) {
    return {
      result: 'uncertain',
      code: 'sign_in_required',
      reason: `redirected to ${finalUrl} — a sign-in page, not evidence the posting closed`,
    };
  }

  // A closure line under a related-jobs rail describes another job's card, not
  // this posting: the scan stops at the rail the way the deadline scan does.
  // Two readings of the same page: the bare-notice check needs the paragraph
  // break it stands under, and a sentence pattern needs one space where a
  // paragraph break sits ("Job" / blank line / "not found." is one notice).
  const sentenceText = structuralText.replace(/\n+/g, '\n');
  const bareNotice = firstStandaloneLineNotice(structuralText);
  if (bareNotice) {
    return { result: 'expired', code: 'expired_body', reason: `pattern matched: ${bareNotice[0].trim()}` };
  }
  const expiredBody = firstStatedMatch(HARD_EXPIRED_PATTERNS, sentenceText);
  if (expiredBody) {
    return { result: 'expired', code: 'expired_body', reason: `pattern matched: ${expiredBody.source}` };
  }

  // A dead permalink that 301s to a generic search/listing page still shows
  // "Apply" buttons — on OTHER jobs' cards (seen when jobs.careers.microsoft.com
  // permalinks migrated to apply.careers.microsoft.com). When the requested URL
  // carried a job identifier and the final URL lost it, the page being read is
  // not the posting, so apply controls are not evidence of liveness. Uncertain,
  // not expired: a portal migration can 301 live postings too, and a false
  // "expired" permanently filters a real job out of scans.
  if (lostJobId && !reissued) {
    // With the role title in hand the landing page can be judged: a generic
    // careers page that never names the role is the dead posting's redirect
    // (a 302 to the careers home), not a migrated copy of it. A migrated
    // posting keeps its title, so a page that shows the title stays uncertain.
    // An application handoff is the exception: the employer's page is where
    // the link was meant to go, so it stays uncertain, never expired and never
    // active. A closure stated on that page was already read above.
    if (expectedTitle && bodyText.trim().length >= MIN_CONTENT_CHARS && !pageNamesTitle(bodyText, expectedTitle)
      && !handoff) {
      return {
        result: 'expired',
        code: 'redirected_to_landing',
        reason: `redirected to ${finalUrl} — job id "${jobId}" missing from final URL and the page does not name "${expectedTitle}"`,
      };
    }
    return {
      result: 'uncertain',
      code: 'redirected_off_posting',
      reason: `redirected to ${finalUrl} — job id "${jobId}" missing from final URL`,
    };
  }
  // A reissued-id redirect still went somewhere the requested URL did not
  // name, so a page that asks the reader to sign in is the board's sign-in,
  // whatever Apply-shaped button it shows ("Apply with LinkedIn"). Only these
  // redirects are read for sign-in text: an open posting can carry it too.
  if (reissued && firstMatch(SIGN_IN_BODY_PATTERNS, bodyText)) {
    return {
      result: 'uncertain',
      code: 'sign_in_required',
      reason: `redirected to ${finalUrl} — a sign-in page, not evidence the posting closed`,
    };
  }

  // CareerViet prints its deadline in the posting's own info block and shows
  // nothing else once it has passed (#4832), so that one read stays above the
  // apply-control check, where it has always been.
  const vietnamDeadline = deadlinePassed(bodyText, now, bodyLines);
  if (vietnamDeadline) {
    return { result: 'expired', code: 'deadline_passed', reason: `application deadline passed: ${vietnamDeadline}` };
  }

  if (hasApplyControl(applyControls, finalUrl)) {
    return { result: 'active', code: 'apply_control_visible', reason: 'visible apply control detected' };
  }

  // A labelled closing date ("Closing date: 10 June 2026") closes the posting
  // only where the page offers nothing actionable. Read below the apply-control
  // check on purpose: a page that still offers an Apply control is a live
  // posting whose date label can belong to a related job, a re-advertisement or
  // a passed round, and expiring it there drops a live posting from every later
  // scan. The banner-free UK public-sector fixtures in
  // tests/liveness-uk-gov-closed.test.mjs keep a past closing date on a page
  // that still offers Apply and are read active (#8339, #8730).
  const labelledDeadline = controlsKnown ? genericDeadlinePassed(bodyText, now, bodyLines) : null;
  if (labelledDeadline) {
    return { result: 'expired', code: 'deadline_passed', reason: `application deadline passed: ${labelledDeadline}` };
  }

  // Weak expiry signals — see SOFT_EXPIRED_PATTERNS above for why these
  // live below the apply-control check rather than in HARD_EXPIRED_PATTERNS.
  const softExpired = firstMatch(SOFT_EXPIRED_PATTERNS, bodyText);
  if (softExpired) {
    return { result: 'expired', code: 'expired_body_soft', reason: `pattern matched: ${softExpired.source}` };
  }

  const listingPage = firstMatch(LISTING_PAGE_PATTERNS, bodyText);
  if (listingPage) {
    return { result: 'expired', code: 'listing_page', reason: `pattern matched: ${listingPage.source}` };
  }

  // A short page with no closure notice, no 404/410 and no apply control has
  // not said the posting is closed: a client-rendered posting that has not
  // painted, or a slow single-page app, reads the same way. Every closure this
  // classifier trusts was checked above, so this is uncertain, not expired.
  // AGENTS.md calls a loading placeholder unconfirmed, not closed, and an
  // `expired` here was written to scan-history as skipped_expired by
  // scan --verify, dedup-filtering a live posting out of later scans. The code
  // stays `insufficient_content`: liveness-browser.mjs keys its hydration poll
  // and retries on it, and isUnreadableVerdict() reads it.
  if (bodyText.trim().length < MIN_CONTENT_CHARS) {
    return { result: 'uncertain', code: 'insufficient_content', reason: 'insufficient content — likely nav/footer only, or not rendered yet' };
  }

  // An unread control set ends here too: nothing actionable was observed, and
  // that is the same "could not tell" answer as a page read that showed none.
  return { result: 'uncertain', code: 'no_apply_control', reason: controlsKnown ? 'content present but no visible apply control found' : 'apply controls were not read (text-only fetch) and no closure notice was found' };
}

// A scan-history status that already carries a death certificate for its row:
// `skipped_expired` (what scan.mjs writes) and the legacy `added (expired)`
// suffix older histories carry. Deliberately NOT the other `skipped_*` states —
// skipped_dup / skipped_title / skipped_no_apply_control say "this row is not a
// fresh match", which is a different claim from "this posting is gone".
const EXPIRED_HISTORY_STATUS = /expired/i;

/**
 * True when a verdict means "the posting body could not be read", not "the
 * posting is closed": `code: 'insufficient_content'` (nav/footer only, or a
 * body that sits in an unreadable iframe). classifyLiveness returns it as
 * `uncertain`; consumers that may also see an older or hand-built verdict
 * labelled `expired` with that code call this instead of repeating the code
 * string. Detection only: it does not change what classifyLiveness returns.
 */
export function isUnreadableVerdict(verdict) {
  return verdict?.code === 'insufficient_content'
    || verdict?.code === 'workday_render_unconfirmed'
    || verdict?.code === 'workday_api_unavailable';
}

/**
 * Does this verdict prove the posting is CLOSED?
 *
 * `expired` alone does not. classifyLiveness now returns an
 * `insufficient_content` verdict as `uncertain`, but an older or hand-built
 * verdict can still carry that code under `expired`, and it means the body
 * could not be read — a page still hydrating, a client-side render that never
 * landed — not that the posting is gone (#5408). AGENTS.md is explicit that
 * "an unreadable JD, loading placeholder, or login/error page is unconfirmed,
 * not closed".
 *
 * One definition, because the rule used to be COPIED. The scan-history record
 * planner and batch-evaluate-gemini.mjs each spelled it out as
 * `result !== 'expired' || isUnreadableVerdict(...)`, and the third caller —
 * check-liveness.mjs --discard-expired, the only one of the three that writes
 * to the tracker — took every `expired` verdict and never applied it. So an
 * Evaluated row whose page was merely slow to render was rewritten to
 * Discarded with the note "posting closed". Routing all three through here is
 * what stops a fourth caller drifting the same way.
 *
 * @param {{result?: string, code?: string}|null|undefined} verdict
 * @returns {boolean}
 */
export function isClosureEvidence(verdict, url = '') {
  if (isTelegramPostPermalink(verdict?.url) || isTelegramPostPermalink(url)) return false;
  return verdict?.result === 'expired' && !isUnreadableVerdict(verdict);
}

/**
 * The URLs `--discard-expired` may close: only those with closure evidence.
 *
 * Kept pure and exported so the exact selection the CLI uses is testable
 * without a browser.
 *
 * @param {Array<{url?: string, result?: string, code?: string}>} verdicts
 * @returns {{closed: string[], unreadable: string[]}} `unreadable` is reported
 *   rather than silently dropped, so the user can see why a row they expected
 *   to close was left alone.
 */
export function discardableExpiredUrls(verdicts) {
  const closed = [];
  const unreadable = [];
  for (const v of verdicts ?? []) {
    if (!v?.url) continue;
    if (isClosureEvidence(v)) closed.push(v.url);
    // Not gated on `expired`: classifyLiveness returns an unreadable page as
    // `uncertain`, and the user still needs to hear why that row stayed open.
    else if (isUnreadableVerdict(v)) unreadable.push(v.url);
  }
  return { closed, unreadable };
}

/**
 * Plan the `skipped_expired` scan-history rows for a batch of liveness verdicts.
 *
 * The pure half of recording a liveness sweep (#3891). Kept here rather than in
 * the CLI so its four invariants are testable without a browser:
 *
 *   - **Only `expired`.** `uncertain` is a timeout or a bot wall, never a death
 *     certificate; recording it would bury a live posting behind a network
 *     hiccup, a strictly worse failure than the one this closes.
 *   - **Not an unrendered page.** A page under 300 characters with no
 *     closure notice and no apply control reads as `insufficient_content`,
 *     which is mostly a page that had not rendered yet. classifyLiveness
 *     returns it as `uncertain`, and the code is skipped here too, so a
 *     verdict built elsewhere with `expired` and that code still writes no
 *     row. AGENTS.md calls a loading placeholder unconfirmed, not closed.
 *   - **Only URLs the history already knows.** A liveness sweep is not a
 *     discovery channel: a URL scan-history never saw has no row to retire, and
 *     inventing one would put a posting nothing surfaced into the dedup set.
 *   - **Once each.** A URL already carrying an expired row is left alone, so
 *     re-running the sweep is idempotent.
 *
 * A planned row is emitted under the history's OWN spelling of the URL, not the
 * caller's: the web feed keys its dedup on the verbatim `url` cell, so a row
 * written under a different spelling would not line up with the `added` row it
 * exists to retire. Matching is done through the injected `normalizeUrl` (the
 * scanner's `normalizeUrlForDedup`) rather than an import, so this module stays
 * free of scan.mjs — liveness-browser.mjs imports it.
 *
 * @param {string} scanHistoryText - Raw data/scan-history.tsv contents ('' when absent).
 * @param {{url: string, result: string, code?: string}[]} verdicts - One entry per checked URL.
 * @param {(url: string) => string} [normalizeUrl] - Dedup-key normalizer.
 * @returns {{url: string, source: string, title: string, company: string, location: string, fingerprint: string}[]}
 *   Offer-shaped rows for `appendToScanHistory(rows, date, 'skipped_expired')`.
 */
export function planExpiredHistoryRows(scanHistoryText = '', verdicts = [], normalizeUrl = (url) => url) {
  const knownByKey = new Map(); // dedup key -> Map(verbatim url -> row fields)
  const recorded = new Set();   // verbatim urls that already carry an expired row

  // Line 0 only when it is the header, as collectSeenUrls reads it.
  for (const line of scanHistoryDataLines(scanHistoryText)) {
    // parseScanHistoryLine undoes the formula escaping the writer applied. The
    // planned rows go back through appendToScanHistory, which escapes again, so
    // reading the stored cells raw added one more leading apostrophe to a title,
    // company or location starting with = + - or @ on every record.
    const { url, portal, title, company, status, location } = parseScanHistoryLine(line);
    if (!url) continue;
    const key = normalizeUrl(url);
    if (!knownByKey.has(key)) knownByKey.set(key, new Map());
    // fingerprint is pinned empty rather than carried: it is discovery-time JD
    // content, it still lives on the row being retired, and a stale copy on a
    // dead row is only noise for the cross-listing check.
    knownByKey.get(key).set(url, { url, source: portal, title, company, location, fingerprint: '' });
    // The file is append-only and chronological, so the last row for a URL says
    // what it is now. A later `added` row is a relisting: it un-retires the URL
    // so a second death can be recorded, instead of the first retirement
    // silencing every one after it. An empty status cell reads as `added`, the
    // convention collectSeenUrls already uses.
    if (EXPIRED_HISTORY_STATUS.test(status)) recorded.add(url);
    else if ((status || 'added') === 'added') recorded.delete(url);
  }

  const rows = [];
  const claimed = new Set();
  for (const verdict of verdicts ?? []) {
    if (!isClosureEvidence(verdict)) continue;
    const candidate = typeof verdict.url === 'string' ? verdict.url.trim() : '';
    if (!candidate) continue;
    const known = knownByKey.get(normalizeUrl(candidate));
    if (!known) continue;
    for (const [url, fields] of known) {
      if (recorded.has(url) || claimed.has(url)) continue;
      claimed.add(url);
      rows.push(fields);
    }
  }
  return rows;
}

export const DEFAULT_TRACKER_STATUSES = ['evaluated', 'applied'];

/**
 * Whether a Status cell names a canonical state behind its date.
 *
 * `stripStatusDecoration` keeps the state in front of the date, which is what
 * every writer wants, so it cannot also drop a second one a hand edit put
 * behind it: `Evaluated 2026-12-01, Rejected` reduces to `Evaluated`, and a
 * sweep that believed it would check a row whose real state is terminal and
 * could plan a discard for it. Only a caller that holds the canonical states
 * can tell `Rejected` from `via referral`, so the states come in as an option
 * and liveness-core keeps its node-builtin-only import closure.
 *
 * @param {string} cell - Raw Status cell from applications.md.
 * @param {{id: string, label: string, aliases?: string[]}[]} [states] - loadCanonicalStates() output.
 * @returns {boolean}
 */
function afterDateNamesState(cell, states) {
  if (!Array.isArray(states) || states.length === 0) return false;
  const text = statusTextAfterDate(cell)
    .replace(/\*\*/g, '')
    // Whatever separates the date from the state is no part of it: `, Rejected`,
    // `→ Discarded`, `- Rejected`. The state can also carry a date of its own
    // (`Rejected (2026-12-02)`).
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .replace(/\s*\(?\s*\d{4}-\d{2}-\d{2}\s*\)?\s*$/, '')
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .trim()
    .toLowerCase();
  if (!text) return false;
  return states.some((s) => [s.id, s.label, ...(s.aliases ?? [])]
    .some((name) => String(name ?? '').trim().toLowerCase() === text));
}

const isWebUrl = (url) => /^https?:\/\//i.test(url);

const rowPostingUrl = (row, reportsRoot) => (isWebUrl(row.url) ? row.url
  : reportUrlForNumbers(linkedReportNumbers(row.report, row.notes), reportsRoot, isWebUrl));

/**
 * Which tracker rows a liveness sweep checks, and at which posting URL: the
 * row's own URL cell, else the **URL:** of its report.
 *
 * @param {string} trackerText applications.md contents
 * @param {{statuses?: string[], reportsRoot?: string, states?: {id: string, label: string, aliases?: string[]}[]}} options
 *   `states` (loadCanonicalStates() output) makes the sweep read a state a cell
 *   names behind its date, and skip such a row.
 * @returns {{targets: {num: number, company: string, role: string, status: string, url: string}[], noUrl: number[], superseded: number[]}}
 */
export function trackerLivenessTargets(trackerText, { statuses = DEFAULT_TRACKER_STATUSES, reportsRoot, states } = {}) {
  const wanted = new Set(statuses.map((s) => s.trim().toLowerCase()).filter(Boolean));
  const lines = String(trackerText ?? '').split(/\r?\n/);
  const colmap = resolveColumns(lines);
  const targets = [];
  const noUrl = [];
  const superseded = [];
  const seen = new Set();
  for (const line of lines) {
    const row = parseTrackerRow(line, colmap);
    if (!row) continue;
    // Bold and a date (`**Evaluated** 2026-12-01`) are no part of the state:
    // closing-soon and close-stale strip them, and a sweep that compared the
    // raw cell silently skipped every row a user or an older writer decorated.
    const status = stripStatusDecoration(row.status);
    if (!wanted.has(status.trim().toLowerCase())) continue;
    // A second state behind the date is the row's real state, and it is not the
    // one this sweep checks for.
    if (afterDateNamesState(row.status, states)) { superseded.push(row.num); continue; }
    const url = rowPostingUrl(row, reportsRoot);
    if (!url) { noUrl.push(row.num); continue; }
    if (seen.has(url)) continue;
    seen.add(url);
    targets.push({ num: row.num, company: row.company, role: row.role, status, url });
  }
  return { targets, noUrl, superseded };
}

/**
 * The label a tracker sweep prints beside a verdict. The status is marked as
 * the tracker's record so that `✅ active` beside it is not read as "this
 * application is active" (#9028).
 *
 * @param {{num: number, company: string, role: string, status: string}} target
 * @returns {string}
 */
export function trackerTargetLabel({ num, company, role, status }) {
  return `#${num} ${company} · ${role} (tracker: ${status})`;
}

/**
 * What every liveness verdict is about, printed right after a check-liveness
 * run's Results line (#9028). The checker reads whether a posting is still
 * listed: its ATS entry, or the page the URL opens. It never reads whether an
 * application to that posting is still under consideration. A rejected
 * candidate can still find the posting open, and interviews can go on after
 * a posting is pulled. So the run states its scope and draws no conclusion
 * about any candidacy.
 *
 * @param {{fromTracker?: boolean}} [options] true when the run checked tracker rows
 * @returns {string[]}
 */
export function livenessScopeLines({ fromTracker = false } = {}) {
  const lines = [
    'Scope: posting availability only (is the posting still listed?); candidacy not evaluated. Whether a posting is open or closed says nothing about whether an application to it is still under consideration.',
  ];
  if (fromTracker) {
    lines.push('The (tracker: …) status is copied from the tracker; this check did not verify it or look up any application outcome.');
  }
  return lines;
}

export const DEFAULT_DISCARD_STATUSES = ['evaluated'];

/**
 * Closed-posting note stamped onto Discarded rows.
 * @param {string} [day] YYYY-MM-DD (defaults to caller-supplied today)
 */
export function postingClosedNote(day) {
  return `posting closed ${day}`;
}

/**
 * Every tracker row in `statuses` whose posting URL is in `expiredUrls`.
 * Unlike trackerLivenessTargets, this keeps duplicate rows that share a URL
 * so a single expired verdict can discard every Evaluated copy.
 *
 * @param {string} trackerText
 * @param {Iterable<string>} expiredUrls
 * @param {{statuses?: string[], reportsRoot?: string, states?: {id: string, label: string, aliases?: string[]}[]}} [options]
 * @returns {{num: number, company: string, role: string, status: string, url: string}[]}
 */
export function planExpiredDiscards(trackerText, expiredUrls, { statuses = DEFAULT_DISCARD_STATUSES, reportsRoot, states } = {}) {
  const wanted = new Set(statuses.map((s) => s.trim().toLowerCase()).filter(Boolean));
  const expired = new Set([...expiredUrls].filter(Boolean));
  if (expired.size === 0 || wanted.size === 0) return [];
  const lines = String(trackerText ?? '').split(/\r?\n/);
  const colmap = resolveColumns(lines);
  const rows = [];
  for (const line of lines) {
    const row = parseTrackerRow(line, colmap);
    if (!row) continue;
    const status = stripStatusDecoration(row.status);
    if (!wanted.has(status.trim().toLowerCase())) continue;
    // `Evaluated 2026-12-01, Rejected` is a terminal row, not an Evaluated one
    // to discard.
    if (afterDateNamesState(row.status, states)) continue;
    const url = rowPostingUrl(row, reportsRoot);
    if (!url || !expired.has(url)) continue;
    rows.push({ num: row.num, company: row.company, role: row.role, status, url });
  }
  return rows;
}

// Only the first Pending section (lib/pipeline-md.mjs): the rows the Skip
// writer (applyInboxSkip) can close, and the ones scan.mjs,
// sync-batch-input.mjs and the inbox read. A second Pending heading further
// down is not checked, so the sweep never reports a row it cannot close.
function pipelinePendingRows(text) {
  const raw = String(text ?? '');
  const section = pipelineSection(raw.split('\n'), 'pending');
  if (!section) return [];
  return pipelineEntries(raw)
    .filter((entry) => entry.index >= section.start && entry.index < section.end && !entry.checked && !entry.expired)
    .map((entry) => entry.cells[0])
    .filter((url) => /^https?:\/\/\S+$/i.test(url) && postingUrl(url));
}

/**
 * Posting URLs of the open (`- [ ]`) rows under `## Pending` in pipeline.md,
 * once each. `local:` JD rows and rows with no http(s) URL are not checkable.
 *
 * @param {string} pipelineText
 * @returns {string[]}
 */
export function pendingPipelineUrls(pipelineText) {
  return [...new Set(pipelinePendingRows(pipelineText))];
}

/**
 * Close open Pending rows whose posting is in `closedUrls`. The checkbox flip
 * is the inbox Skip button's own writer (applyInboxSkip), so the row leaves the
 * inbox and the batch queue the same way; a `closed YYYY-MM-DD` cell is then
 * appended to each row that flipped. No line is removed.
 *
 * @param {string} pipelineText
 * @param {Iterable<string>} closedUrls
 * @param {string} day YYYY-MM-DD
 * @returns {{text: string, closed: string[]}}
 */
export function planPendingExpiry(pipelineText, closedUrls, day) {
  const closed = new Set([...closedUrls].filter(Boolean));
  const nl = String(pipelineText ?? '').includes('\r\n') ? '\r\n' : '\n';
  let text = String(pipelineText ?? '');
  const hit = [];
  for (const url of new Set(pipelinePendingRows(text))) {
    if (!closed.has(url)) continue;
    const before = text.split(/\r?\n/);
    const res = applyInboxSkip(text, url, true);
    if (!res.ok || res.changed === 0) continue;
    const after = res.text.split(/\r?\n/);
    for (let i = 0; i < after.length; i++) if (after[i] !== before[i]) after[i] += ` | closed ${day}`;
    text = after.join(nl);
    for (let n = 0; n < res.changed; n++) hit.push(url);
  }
  return { text, closed: hit };
}
