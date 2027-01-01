/**
 * shift-fields.mjs — the shift, hours and schedule a posting states.
 *
 * Deterministic regex parsing of JD text, no LLM, no network. Seven fields,
 * stored in a report's `## Machine Summary` fence next to the comp_* keys:
 *
 *   shift_class       day | evening | night | rotating | not stated
 *   shift_start/_end  24-hour "HH:MM" of the first stated time range, else null
 *   shift_weekend     required | every other | every 3rd | none | not stated
 *   shift_employment  FT | PT | per diem | not stated
 *   shift_fte         number (0.9 for "0.9 FTE"), else null
 *   shift_raw         the JD line the class or times came from, else null
 *
 * A posting that says nothing records "not stated". Nothing is inferred from a
 * job title or an employer. Two named shifts ("Days and evenings") read as
 * rotating, since the job is not first-shift only.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { dump } from 'js-yaml';
import { loadYaml } from './yaml-document.mjs';
import { getCareerOpsRoot, getProfilePath } from '../path-resolver.mjs';
import { isMainModule } from './is-main-module.mjs';
import { loadMachineSummary } from './machine-summary.mjs';
import { machineSummaryFence } from './machine-summary-section.mjs';

export const SHIFT_FIELDS = [
  'shift_class', 'shift_start', 'shift_end', 'shift_weekend',
  'shift_employment', 'shift_fte', 'shift_raw',
];
export const SHIFT_CLASSES = ['day', 'evening', 'night', 'rotating'];
export const NS = 'not stated';
export const NOT_STATED = Object.freeze({
  shift_class: NS, shift_start: null, shift_end: null, shift_weekend: NS,
  shift_employment: NS, shift_fte: null, shift_raw: null,
});

// A negator governs every term in the list that follows it ("no weekend or night shifts"), also
// across "want to" or "be required to" ("does not want to work weekends or evenings") and
// "late" or "early" ("no late nights").
const NEG_BEFORE = /(?:\b(?:no|not|without|never)\b|\b\w+n['’]t\b|\bnon)(?:\s+(?:want|wish|need|have|like|expect)(?:s|ed)?\s+to\b|\s+be\s+(?:required|expected|asked)\s+to\b)?(?:[\s,/&-]|\b(?:or|nor|and|any|weekends?|holidays?|shifts?|work|days?|evenings?|nights?|overnights?|rotating|late|early)\b)*$/i;
// A list that ends in "are free" or "are off" is negated after it: "(evenings and weekends are free)".
const FREE = String.raw`\s+(?:are|is)\s+(?:free|off|not\s+(?:required|needed|expected))(?![\w-])`;
const NEG_AFTER = new RegExp(String.raw`^(?:\s*(?:,|\/|&|\band\b|\bor\b)\s*(?:weekends?|holidays?|evenings?|nights?|overnights?))*${FREE}`, 'i');
const FREE_AFTER = new RegExp(`^${FREE}`, 'i');
// Only a bare list word heads such a list: in "day shift, evenings and weekends are free" the
// day shift is still worked. Any shift word can be free on its own ("Rotating shifts are not
// required").
const LIST_WORD = /^(?:evenings?|nights?|overnights?)$/i;
// "Most evenings are free" still leaves some evenings worked, so a list after a quantifier
// ("most", "most of our") is not negated by what follows it, whichever member is read.
const QUANTIFIER = 'most|many|some|several|few|certain|occasional|alternate|other|two|three|four';
const QUANTIFIED = new RegExp(String.raw`\b(?:${QUANTIFIER})(?:\s+of\s+(?:our|the|your|their))?$`, 'i');
// The members before a word ("evenings, nights and " before "weekends") are found in one pass
// over the text, keyed by where they end, so the quantifier is looked for before the whole list
// however long or indented it is. Walking the list back from every word was quadratic.
const LIST_RUN = /\b(?:(?:weekends?|holidays?|evenings?|nights?|overnights?)\s*(?:,|\/|&|\band\b|\bor\b)\s*)+/gi;
const LIST_MEMBER = /\b(?:weekends?|holidays?|evenings?|nights?|overnights?)\b/gi;
let listRuns = { text: null, starts: new Map(), heads: new Map() };
const listStart = (text, index) => {
  if (listRuns.text !== text) {
    const starts = new Map();
    for (const m of text.matchAll(LIST_RUN)) {
      for (const word of m[0].matchAll(LIST_MEMBER)) starts.set(m.index + word.index, m.index);
      starts.set(m.index + m[0].length, m.index);
    }
    listRuns = { text, starts, heads: new Map() };
  }
  return listRuns.starts.get(index) ?? index;
};
// The quantifier is up to three whole words before the list ("most of our"), read across
// whatever blanks an indented list or phrase carries. A word is a run of letters, so one after
// punctuation still counts ("Availability:Most"), and punctuation ends the phrase. Each list start
// is read once, and a word longer than any quantifier ends the walk, so no run of blanks or
// letters is walked twice.
const QUANTIFIER_WORDS = 3;
const QUANTIFIER_WORD_LEN = 12;
const LETTER = /\p{L}/u;
const qualifiedAt = (text, index) => {
  const start = listStart(text, index);
  const { heads } = listRuns;
  if (!heads.has(start)) {
    const words = [];
    let end = start;
    while (words.length < QUANTIFIER_WORDS) {
      const wordEnd = end;
      while (end > 0 && /\s/.test(text[end - 1])) end--;
      if (end === wordEnd) break;
      let begin = end;
      while (begin > 0 && end - begin <= QUANTIFIER_WORD_LEN && LETTER.test(text[begin - 1])) begin--;
      if (begin === end || (begin > 0 && LETTER.test(text[begin - 1]))) break;
      words.unshift(text.slice(begin, end));
      if (begin > 0 && !/\s/.test(text[begin - 1])) break;
      end = begin;
    }
    heads.set(start, QUANTIFIED.test(words.join(' ')));
  }
  return heads.get(start);
};
const WEEKENDS_FREE = new RegExp(String.raw`\bweekends?${FREE}`, 'gi');
const weekendsFree = (text) => [...text.matchAll(WEEKENDS_FREE)].some((m) => !qualifiedAt(text, m.index));
const negatedAt = (text, index, len = 0) => NEG_BEFORE.test(text.slice(Math.max(0, index - 60), index).replace(/^[\s\S]*[.;!?\n]/, ''))
  || (len > 0 && (LIST_WORD.test(text.slice(index, index + len)) ? NEG_AFTER : FREE_AFTER).test(text.slice(index + len, index + len + 80))
    && !qualifiedAt(text, index));
const CLASS_PATTERNS = [
  ['day', /\b(?:[Dd]ay|[Dd]ays|DAYS?|[Ff]irst|1st)[\s-]+(?:[Ss]hift|SHIFT)\b|\b(?:FT|PT|[Ff]ull[\s-]time|[Pp]art[\s-]time|[Ss]tatus|[Ss]hift|[Ss]chedule|[Hh]ours)\s*[:\-]?\s*[Dd]ays\b|\bDays\s*(?:only|\/\s*M-?F)\b|\bdays only\b|\bDays\b(?=\s*(?:,|\/|and|or|&)\s*(?:evenings?|nights?)\b)|(?<=\b(?:evenings?|nights?)\s*(?:,|\/|and|or|&)\s*)Days\b/g],
  ['evening', /\b(?:evening|evenings|second|2nd|swing|pm)[\s-]+shift\b|\bevenings?\b|\bswing shift\b/gi],
  ['night', /\b(?:night|nights|third|3rd|overnight|noc)[\s-]+shift\b|\bnights?\b|\bovernight\s+(?:hours|position|role|schedule)\b/gi],
];
const ROTATING = /\brotating\s+(?:shifts?|schedules?|hours)\b|\bshifts?\s+(?:vary|rotate)\b|\brotates?\s+(?:between|through)\b|\b(?:variable|various)\s+shifts?\b|(?<!weekend )\bshift rotation\b/gi;

// UK, Irish and Australian postings write the minutes after a dot ("8.30am", "4.30pm"). The
// dot counts only before "am" or "pm": "9.50p" is a price in pence, and a 24-hour range with
// a dot stays unread because "£11.58-12.28 p/h" has the same shape.
const TIME = String.raw`(\d{1,2})(?:(?::|\.(?=\d{2}\s*[ap]\.?m))(\d{2}))?\s*(a\.?m\.?|p\.?m\.?|a|p)(?!\w)`;
const RANGE_12 = new RegExp(`${TIME}\\s*(?:-|–|—|to)\\s*${TIME}`, 'i');
const RANGE_24 = /\b([01]\d|2[0-3]):?([0-5]\d)\s*(?:-|–|—|to)\s*([01]\d|2[0-3]):?([0-5]\d)\b/;

const validTime12 = (h, m) => Number(h) >= 1 && Number(h) <= 12 && (m === undefined || Number(m) <= 59);
const hhmm = (h, m) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
function to24(h, m, ap) {
  const pm = /^p/i.test(ap);
  let hh = Number(h) % 12;
  if (pm) hh += 12;
  return [hh, Number(m ?? 0)];
}

// A time range counts only when its sentence states work hours. In a sentence with contact or
// application wording the range may be a contact or application window, so it counts only when
// its own clause is a shift statement ("Shift: 7a-3p", "On-call shift 3pm-11pm") or the word
// "shift" follows it ("the 7am-3pm shift"). An unclear range stays empty.
const SHIFT_WORD = String.raw`(?:shifts?|schedules?|work(?:ing)?\s+hours?|status)`;
const HOURS_CUE = new RegExp(String.raw`\b${SHIFT_WORD}\b|\bhours?\s*:|\b(?:FT|PT|full[\s-]time|part[\s-]time|days?|nights?|evenings?|weekdays?|mon(?:day)?|M-F)\b`, 'i');
const OUTREACH = /\b(?:contact(?:s|ing)?|(?<!\bon[\s-])call(?:s|ing)?(?!\s+cent(?:er|re))|e-?mail(?:s|ing)?|phone|reach(?:ing)?|questions?|inquir\w+|recruit(?:er|ers|ing|ment)|interview\w*|appl(?:y|ying|icants?|ications?)|open house|(?:office|business) hours)\b/i;
// A place's operating hours ("Store hours: 11am-11pm", "we are open 10am-6pm") are not the
// employee's shift, so a range stated for them never counts as a shift range. "is open" is
// operating hours only when a place or a business is its subject: "This position is open
// for the 3pm-11pm shift" still states the employee's shift. On-site, job site and warehouse
// hours are the employee's own shift; explicit shift or employee-work wording ("the 10pm-6am
// shift", "you will work") overrides an operating-hours clause.
const OPERATING_PLACE = 'store|shop|business|office|opening|location|branch|facility|clinic|pharmacy|showroom|venue|restaurant|building|hotel|gym|salon|cafe|bar|library|bank';
const OPERATING_HOURS = new RegExp(
  [
    String.raw`\b(?:${OPERATING_PLACE})\s+hours?\b`,
    String.raw`\bhours\s+of\s+operation\b`,
    String.raw`\boperating\s+hours?\b`,
    String.raw`\bwe(?:'re| are)\s+open\b`,
    String.raw`\b(?:${OPERATING_PLACE})\s+(?:is|are|stays?)?\s*open\b`,
  ].join('|'),
  'i'
);
const SHIFT_CLAUSE = new RegExp(String.raw`^\s*(?:(?!(?:about|regarding|concerning|for|on|in|of|the|this|that|your|our)\s)[\w-]+\s+){0,2}${SHIFT_WORD}\s*(?::[^:]*)?$`, 'i');
const SHIFT_IS = new RegExp(String.raw`^\s*(?:(?:the|this|your|our)\s+)?(?:[\w-]+\s+)?${SHIFT_WORD}\s+(?:is|are|runs?)(?:\s+from)?\s*$`, 'i');
const NOT_HOURS = new RegExp(String.raw`\b(?:no|not|never|without)\s+(?:from\s+|(?:[\w-]+\s+)?${SHIFT_WORD}\s+(?:is|are|runs?)(?:\s+from)?\s*|${SHIFT_WORD}\s*:?\s*)?$`, 'i');
const SHIFT_NEXT = /^\s*shifts?\b/i;
const EMPLOYEE_WORK = /\b(?:you(?:'ll|\s+will)?\s+(?:be\s+)?work(?:ing)?|your\s+(?:shift|schedule|work(?:ing)?\s+hours)|employee(?:'s)?\s+(?:shift|schedule|hours))\b/i;
// "Shifts: 6am-2pm; 2pm-10pm; 10pm-6am": a bare range after a semicolon carries on the
// schedule its earlier segment started, unless that segment names a new label.
function semicolonListContinuation(text, sentenceStart, clause, depth = 0) {
  if (depth > 20 || /:/.test(clause)) return false;
  if (sentenceStart === 0 || text[sentenceStart - 1] !== ';') return false;
  const from = Math.max(0, sentenceStart - 200);
  const chunk = text.slice(from, sentenceStart - 1);
  const cut = Math.max(chunk.lastIndexOf(';'), chunk.lastIndexOf('\n'), chunk.lastIndexOf('.'), chunk.lastIndexOf('!'), chunk.lastIndexOf('?'));
  const segment = chunk.slice(cut + 1);
  if (OPERATING_HOURS.test(segment)) return false;
  if (HOURS_CUE.test(segment)) return true;
  if (cut !== -1 && chunk[cut] === ';' && !/:/.test(segment)) {
    return semicolonListContinuation(text, from + cut + 1, ' ', depth + 1);
  }
  return false;
}
function statesHours(text, at, len) {
  const [s, e, sentenceStart] = sentenceAt(text, at, len);
  const sentence = text.slice(s, e);
  const prefix = text.slice(s, at).replace(/\(\s*$/, '');
  const clauses = [];
  const clauseParen = [];
  let depth = 0;
  let pos = 0;
  const splitter = /[,(|]|\s[-–—]\s/g;
  for (;;) {
    splitter.lastIndex = pos;
    const m = splitter.exec(prefix);
    const piece = prefix.slice(pos, m ? m.index : prefix.length);
    for (const ch of piece) {
      if (ch === '(') depth++;
      else if (ch === ')') depth = Math.max(0, depth - 1);
    }
    clauses.push(piece);
    clauseParen.push(depth);
    if (!m) break;
    if (m[0] === '(') depth++;
    pos = m.index + m[0].length;
  }
  const clause = clauses.at(-1);
  // Operating-hours wording holds across its comma list ("Store hours: Mon-Fri 9am-9pm,
  // Sat 10am-6pm") until a new label ("Work hours: ...") resets it. Employee-work
  // wording is read per clause the same way, so it overrides operating hours only for
  // the ranges it covers ("You will work during store hours: 3pm-11pm"), not for an
  // earlier operating-hours range ("Store hours: 9am-9pm, you will work 10pm-6am").
  let operating = false;
  let employee = false;
  for (let i = 0; i < clauses.length; i++) {
    const c = clauses[i];
    if (OPERATING_HOURS.test(c)) {
      operating = true;
      // A parenthesized operating-hours clause keeps the employee-work cue
      // stated just before it ("You will work (during store hours: 3pm-11pm)");
      // an earlier operating-hours range still does not count as a shift.
      employee = EMPLOYEE_WORK.test(c) || (clauseParen[i] > 0 && employee);
    } else if (EMPLOYEE_WORK.test(c)) {
      employee = true;
    } else if (/:/.test(c)) {
      operating = false;
      employee = false;
    }
  }
  const employeeHours = employee
    || SHIFT_CLAUSE.test(clause)
    || SHIFT_IS.test(clause)
    || SHIFT_NEXT.test(text.slice(at + len, e));
  if (operating && !employeeHours) return false;
  if (NOT_HOURS.test(clause)) return false;
  if (!outreachAt(text, at, len)) {
    if (HOURS_CUE.test(sentence)) return true;
    return semicolonListContinuation(text, sentenceStart, clause);
  }
  if (SHIFT_NEXT.test(text.slice(at + len, e))) return true;
  // A clause cut at the reach may have lost its contact wording, so it is not a shift statement.
  if (clauses.length === 1 && clauseCut(text, s, sentenceStart)) return false;
  return (SHIFT_CLAUSE.test(clause) || SHIFT_IS.test(clause)) && !OUTREACH.test(clause);
}

// A weekday or day label between listed ranges ("Monday 6am-2pm, Tuesday
// 10pm-6am", "Mon-Fri 6am-2pm, Sat 10pm-6am") keeps them in one schedule. A
// sentence end ("." or a bare newline) or another label ("Training schedule:")
// still ends the schedule; list separators (, ; | / & or and) always continue
// it, with a line wrap allowed right after a separator ("6am-2pm,\n10pm-6am").
const WEEKDAY = String.raw`mon(?:day)?s?|tues?(?:day)?s?|wed(?:nesday)?s?|thu(?:rs?)?(?:day)?s?|fri(?:day)?s?|sat(?:urday)?s?|sun(?:day)?s?|weekdays?|weekends?`;
const DAY_LABEL = String.raw`\b(?:${WEEKDAY})\b(?:[ \t]*(?:-|–|—|\bto\b|\bthrough\b|\bthru\b)[ \t]*\b(?:${WEEKDAY})\b)?`;
const PAREN_DAY = String.raw`\(\s*(?:${DAY_LABEL})\s*\)`;
const ORDINAL_LABEL = String.raw`\b(?:1st|first|2nd|second|3rd|third)\b(?:\s+shifts?)?`;
// One token of the text between two listed ranges. It is scanned token by token
// instead of matched with a nested repetition, so repeated separators followed by
// an unknown label cannot backtrack exponentially.
const GAP_TOKEN = new RegExp(String.raw`(?:${PAREN_DAY}|${DAY_LABEL}|${ORDINAL_LABEL}|[,;|/&]|\b(?:or|and)\b)`, 'iy');
function isScheduleGap(gap) {
  let i = 0;
  let afterSep = false;
  while (i < gap.length) {
    const ch = gap[i];
    if (ch === ' ' || ch === '\t') { i++; continue; }
    if (ch === '\n') {
      if (!afterSep) return false;
      afterSep = false;
      i++;
      continue;
    }
    GAP_TOKEN.lastIndex = i;
    const m = GAP_TOKEN.exec(gap);
    if (!m) return false;
    afterSep = ',;|/&'.includes(m[0]) || /^(?:or|and)$/i.test(m[0]);
    i = GAP_TOKEN.lastIndex;
  }
  return true;
}
// A weekday label's canonical day ("Monday" and "Mon" are the same day; a range
// such as "Mon-Fri" keeps both of its weekdays).
const DAY_TOKEN = new RegExp(String.raw`\b(?:${WEEKDAY})\b`, 'gi');
const WEEK = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
function dayKey(label) {
  const days = new Set();
  const add = (day) => {
    if (day === 'weekday') WEEK.slice(0, 5).forEach((d) => days.add(d));
    else if (day === 'weekend') WEEK.slice(5).forEach((d) => days.add(d));
    else if (day) days.add(day);
  };
  const tokens = [...label.matchAll(DAY_TOKEN)];
  for (let i = 0; i < tokens.length; i++) {
    const w = tokens[i][0].toLowerCase();
    const day = w.startsWith('weekday') ? 'weekday'
      : w.startsWith('weekend') ? 'weekend'
        : WEEK.find((x) => w.startsWith(x));
    const next = tokens[i + 1];
    if (day && day !== 'weekday' && day !== 'weekend' && next) {
      const nw = next[0].toLowerCase();
      const nextDay = nw.startsWith('weekday') || nw.startsWith('weekend') ? null : WEEK.find((x) => nw.startsWith(x));
      const between = label.slice(tokens[i].index + tokens[i][0].length, next.index);
      if (nextDay && /^\s*(?:-|\u2013|\u2014|\bto\b|\bthrough\b|\bthru\b)\s*$/i.test(between)) {
        const from = WEEK.indexOf(day);
        const to = WEEK.indexOf(nextDay);
        // A range that wraps past Sunday ("Sun-Sat", "Fri-Mon") covers every day
        // from its start through Monday, not just its two endpoints.
        for (let k = from; ; k = (k + 1) % WEEK.length) {
          days.add(WEEK[k]);
          if (k === to) break;
        }
        i++;
        continue;
      }
    }
    add(day);
  }
  return WEEK.filter((d) => days.has(d)).join('-');
}
// The day each listed range belongs to: a label before it or a parenthesized day
// after it ("Monday 6am-2pm, Tuesday 3pm-11pm", "6am-2pm (Mon-Fri), 10pm-6am (Sat)").
function rangeDayLabels(text, schedule) {
  const days = schedule.map(() => null);
  const before = text.slice(Math.max(0, schedule[0].at - 100), schedule[0].at);
  const cut = Math.max(...['\n', '.', '!', '?', ';'].map((c) => before.lastIndexOf(c)));
  const lead = [...before.slice(cut + 1).matchAll(new RegExp(DAY_LABEL, 'gi'))];
  if (lead.length) days[0] = dayKey(lead[lead.length - 1][0]);
  for (let i = 0; i + 1 < schedule.length; i++) {
    const gap = text.slice(schedule[i].at + schedule[i].len, schedule[i + 1].at);
    const parens = [...gap.matchAll(new RegExp(PAREN_DAY, 'gi'))];
    if (parens.length && !days[i]) days[i] = dayKey(parens[parens.length - 1][0]);
    const labels = [...gap.replace(new RegExp(PAREN_DAY, 'gi'), ' ').matchAll(new RegExp(DAY_LABEL, 'gi'))];
    if (labels.length && !days[i + 1]) days[i + 1] = dayKey(labels[labels.length - 1][0]);
  }
  const last = schedule[schedule.length - 1];
  if (!days[days.length - 1]) {
    const after = text.slice(last.at + last.len, last.at + last.len + 40);
    const m = new RegExp(String.raw`^\s*(?:${PAREN_DAY})`, 'i').exec(after);
    if (m) days[days.length - 1] = dayKey(m[0]);
  }
  return days;
}

function parseTimes(text) {
  const found = [];
  for (const m of text.matchAll(new RegExp(RANGE_12.source, 'gi'))) {
    if (!validTime12(m[1], m[2]) || !validTime12(m[4], m[5]) || !statesHours(text, m.index, m[0].length)) continue;
    if (experienceAt(text, m.index, m[0].length)) continue;
    const [sh, sm] = to24(m[1], m[2], m[3]);
    const [eh, em] = to24(m[4], m[5], m[6]);
    found.push({ start: hhmm(sh, sm), end: hhmm(eh, em), at: m.index, len: m[0].length, sh });
  }
  for (const m of text.matchAll(new RegExp(RANGE_24.source, 'g'))) {
    if (!statesHours(text, m.index, m[0].length)) continue;
    if (experienceAt(text, m.index, m[0].length)) continue;
    found.push({ start: hhmm(Number(m[1]), Number(m[2])), end: hhmm(Number(m[3]), Number(m[4])), at: m.index, len: m[0].length, sh: Number(m[1]) });
  }
  found.sort((a, b) => a.at - b.at);
  const first = found[0];
  if (!first) return null;
  // "3pm-11pm or 7am-3pm" offers a choice of ranges; the range that passed does not set the class.
  const rest = text.slice(first.at + first.len);
  const before = text.slice(0, first.at);
  // Ranges listed together with only a separator between them are one schedule
  // ("6am-2pm, 10pm-6am"). A later sentence or label ("Training schedule: 7am-3pm
  // or 8am-4pm") starts a schedule of its own: its choices and its classes do
  // not decide the class of the first schedule.
  const schedule = [first];
  for (let i = 1; i < found.length; i++) {
    const gap = text.slice(found[i - 1].at + found[i - 1].len, found[i].at);
    if (!isScheduleGap(gap)) break;
    schedule.push(found[i]);
  }
  // Any "or" (or "/") between two listed ranges of the same schedule, with or
  // without a comma before it ("either 7am-3pm, or 3pm-11pm", "7am-3pm, 3pm-11pm
  // or 11pm-7am") and with day or ordinal labels around it ("Monday 6am-2pm or
  // Tuesday 10pm-6am"), marks a choice too.
  let listedChoice = false;
  for (let i = 0; i + 1 < schedule.length; i++) {
    const gap = text.slice(schedule[i].at + schedule[i].len, schedule[i + 1].at);
    const bare = gap
      .replace(new RegExp(PAREN_DAY, 'gi'), ' ')
      .replace(new RegExp(DAY_LABEL, 'gi'), ' ')
      .replace(new RegExp(ORDINAL_LABEL, 'gi'), ' ');
    if (/^\s*,?\s*(?:or|\/)\s*$/i.test(bare)) { listedChoice = true; break; }
  }
  first.choice = listedChoice
    || new RegExp(String.raw`^\s*(?:or|/)\s*(?:${RANGE_12.source}|${RANGE_24.source})`, 'i').test(rest)
    || new RegExp(String.raw`(?:${RANGE_12.source}|${RANGE_24.source})\s*(?:or|/)\s*$`, 'i').test(before);
  // Several ranges listed together ("6am-2pm, 2pm-10pm, 10pm-6am", "09:00-17:00,
  // 13:00-21:00") are different shifts: when they fall in different classes the
  // job is not first-shift only, so the class cannot come from the first range.
  // A split shift ("0700-1100 and 12pm-3pm") is one shift whose ranges run
  // forward with a short break between them, and keeps the class of its first.
  first.multiClass = !first.choice && schedule.length > 1 && new Set(schedule.map((r) => classFromStart(r.sh))).size > 1
    ? (daySplit(schedule, rangeDayLabels(text, schedule)) ? classFromStart(Math.min(...schedule.map((r) => r.sh))) : 'rotating')
    : null;
  return first;
}

// A split shift's ranges run forward on the same day, do not overlap, and leave only a
// short break between them ("9am-1pm and 2pm-6:30pm"); different-day ranges ("Monday
// 6am-2pm, Tuesday 3pm-11pm") and contiguous ranges ("6am-2pm, 2pm-10pm") are separate
// shifts and rotate.
const SPLIT_BREAK_MINUTES = 120;
function daySplit(ranges, days = []) {
  if (new Set(days.filter(Boolean)).size > 1) return false;
  const spans = ranges.map((r) => {
    const [sh, sm] = r.start.split(':').map(Number);
    const [eh, em] = r.end.split(':').map(Number);
    return [sh * 60 + sm, eh * 60 + em];
  });
  if (spans.some(([start, end]) => end <= start)) return false;
  spans.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < spans.length; i++) {
    const gap = spans[i][0] - spans[i - 1][1];
    if (gap <= 0 || gap > SPLIT_BREAK_MINUTES) return false;
  }
  return true;
}

const classFromStart = (h) => (h >= 4 && h < 11 ? 'day' : h >= 11 && h < 19 ? 'evening' : 'night');

// The line the evidence sits on, cut to 200 characters around the match so a long line keeps it.
function lineAt(text, index) {
  const s = text.lastIndexOf('\n', index - 1) + 1;
  let e = text.indexOf('\n', index);
  if (e === -1) e = text.length;
  const from = e - s > 200 ? Math.max(s, index - 60) : s;
  return text.slice(from, Math.min(e, from + 200)).replace(/\s+/g, ' ').trim();
}

// "Evenings" or "nights" alone is a shift only inside a sentence that talks about a schedule:
// "Evening classes are reimbursed" is not one.
const BARE_WORD = /^(?:evenings?|nights?)$/i;
const SCHEDULE_CUE = /\b(?:shifts?|schedules?|hours?|status|FT|PT|full[\s-]time|part[\s-]time|per[\s-]diem|PRN|days?|weekends?|holidays?|rotat\w+|on[\s-]call)\b|\d\s*(?:a|p|am|pm)\b/i;
// A period ends a sentence only before a capital letter or the end of the text, so the
// dots in "7 a.m.-3 p.m." and "7.5" stay inside their sentence.
const SENTENCE_END = /[;!?\n]|\.(?=\s+[A-Z]|\s*$)/g;
// The sentence ends are found once per text and looked up by binary search, and the sentence
// is cut to SENTENCE_REACH characters on each side of the match, moved out of any word it lands
// in so no word is read in part ("days" of "holidays"). Rescanning the text from the start, then reading
// the whole sentence, for every time range and every bare "evenings" made a posting with
// thousands of them take seconds. Contact wording anywhere in the sentence still counts: it is
// looked for once per sentence.
const SENTENCE_REACH = 300;
const WORD_CHAR = /\w/;
let sentenceEnds = { text: null, ends: [], outreach: new Map() };
const firstEndFrom = (ends, i) => {
  let lo = 0;
  let hi = ends.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ends[mid] < i) lo = mid + 1;
    else hi = mid;
  }
  return lo;
};
function wholeSentenceAt(text, at, len) {
  if (sentenceEnds.text !== text) sentenceEnds = { text, ends: [...text.matchAll(SENTENCE_END)].map((m) => m.index), outreach: new Map() };
  const { ends } = sentenceEnds;
  const before = firstEndFrom(ends, at);
  const after = firstEndFrom(ends, at + len - 1);
  return [before > 0 ? ends[before - 1] + 1 : 0, after < ends.length ? ends[after] : text.length];
}
function sentenceAt(text, at, len) {
  const [s, e] = wholeSentenceAt(text, at, len);
  let from = Math.max(s, at - SENTENCE_REACH);
  let to = Math.min(e, at + len + SENTENCE_REACH);
  if (from > s) while (from < at && WORD_CHAR.test(text[from - 1]) && WORD_CHAR.test(text[from])) from++;
  if (to < e) while (to > at + len && WORD_CHAR.test(text[to - 1]) && WORD_CHAR.test(text[to])) to--;
  return [from, to, s, e];
}
// A range can hold a line break, so two ranges can share a sentence start and not its end.
function outreachAt(text, at, len) {
  const [s, e] = wholeSentenceAt(text, at, len);
  const { outreach } = sentenceEnds;
  const key = `${s}:${e}`;
  if (!outreach.has(key)) outreach.set(key, OUTREACH.test(text.slice(s, e)));
  return outreach.get(key);
}
// Whether the cut at `from` dropped part of the clause: only blanks between it and a clause
// break, or the sentence start, leave the clause whole.
function clauseCut(text, from, sentenceStart) {
  let i = from;
  while (i > sentenceStart && /\s/.test(text[i - 1])) i--;
  if (i === sentenceStart || /[,(|]/.test(text[i - 1])) return false;
  // " - " between clauses: a dash with a blank on each side.
  return !(/[-–—]/.test(text[i - 1]) && i - 1 > sentenceStart && /\s/.test(text[i - 2]) && /\s/.test(text[i] ?? ''));
}
const SHIFT_CHOICE = /\bor\b/i;
// Followed by a shift name, its "or" joins the shifts too ("day shift full-time or part-time night shift").
const EMPLOYMENT_CHOICE = /\b(?:full[\s-]time|part[\s-]time|per[\s-]diem|PRN|FT|PT)\s+or\s+(?:full[\s-]time|part[\s-]time|per[\s-]diem|PRN|FT|PT)\b(?=\s*[,;.)/&]|\s+and\b)/gi;
function hasScheduleCue(text, at, len) {
  const [s, e] = sentenceAt(text, at, len);
  return SCHEDULE_CUE.test(text.slice(s, at) + ' ' + text.slice(at + len, e));
}

// "Prior night shift experience preferred" asks about the applicant's past, not the offered schedule.
const EXPERIENCE_AFTER = /^(?:[ \t]*(?:,|\/|&|\band\b|\bor\b)[ \t]*(?:days?|evenings?|nights?|weekends?|overnights?|noc|swing|pm|first|second|third|1st|2nd|3rd|rotating)(?:[ \t-]+shifts?)?)*(?:[ \t]+shifts?)?[ \t]+experience\b/i;
const EXPERIENCE_BEFORE = /\bexperience[ \t]+(?:(?:working|on|in|with)[ \t]+)+(?:(?:a|an|the)[ \t]+)?$/i;
// "You will gain night shift experience" describes the work offered, not a qualification.
const EXPERIENCE_GAINED = /\b(?<!\b(?:must|need(?:s|ed)?[ \t]+to|ha(?:s|ve)[ \t]+to|required[ \t]+to)[ \t]+(?:first[ \t]+)?)(?:gain|get|build|earn|acquire|develop|obtain|receive)(?:s|ing)?[ \t]+(?:(?!(?:need|must|(?<!\b(?:the|a|an)[ \t]+)requir|hired|have|has|prior|previous))[\w-]+[ \t]+)*$/i;
// "You will have to gain night shift experience on the job" is the work offered too,
// unless the sentence says it comes before applying.
const ON_THE_JOB = /^[ \t]+on[ \t]+the[ \t]+job\b(?![^.\n]*\b(?:before|to)[ \t]+appl)/i;
const GAIN_VERB = /\b(?:gain|get|build|earn|acquire|develop|obtain|receive)(?:s|ing)?[ \t]+(?:[\w-]+[ \t]+)*$/i;
// "You will not gain night shift experience" offers no night shift. The negation must sit right
// before the gain verb and then runs to the next punctuation mark or "but", so an unclear list
// states nothing. "not gain only X but also Y" is an offer.
const GAIN_NEGATED = /(?:\b(?:no|not|never|without)\b|n['’]t\b)(?:[ \t]+(?:want|wish|need|have|like|expect)(?:s|ed)?[ \t]+to\b|[ \t]+be[ \t]+(?:required|expected|asked)[ \t]+to\b)?[ \t]+(?:gain|get|build|earn|acquire|develop|obtain|receive)(?:s|ing)?[ \t]+(?!(?:only|just|merely)\b)(?:(?!but\b)[\w-]+[ \t]+)*$/i;
function experienceAt(text, at, len) {
  const before = text.slice(Math.max(0, at - 100), at);
  const after = text.slice(at + len, at + len + 80);
  const past = EXPERIENCE_AFTER.exec(after);
  // Checked first: the gain exceptions below would count a negated one as offered.
  if ((past !== null || EXPERIENCE_BEFORE.test(before)) && GAIN_NEGATED.test(before.replace(EXPERIENCE_BEFORE, ''))) return true;
  if (past && GAIN_VERB.test(before) && ON_THE_JOB.test(after.slice(past[0].length))) return false;
  return (past !== null || EXPERIENCE_BEFORE.test(before))
    && !EXPERIENCE_GAINED.test(before.replace(EXPERIENCE_BEFORE, ''));
}

function namedClasses(text) {
  const found = new Map();
  for (const [cls, re] of CLASS_PATTERNS) {
    for (const m of text.matchAll(new RegExp(re.source, re.flags))) {
      if (negatedAt(text, m.index, m[0].length) || experienceAt(text, m.index, m[0].length)) continue;
      if (BARE_WORD.test(m[0]) && !hasScheduleCue(text, m.index, m[0].length)) continue;
      if (!found.has(cls)) found.set(cls, m.index);
    }
  }
  return found;
}

const ORD = { other: 'other', second: '2', '2nd': '2', third: '3', '3rd': '3', fourth: '4', '4th': '4', fifth: '5', '5th': '5' };
function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`;
}

function weekend(text) {
  // "No weekends off" means weekends are worked.
  text = text.replace(/\b(?:no|without|never)\s+weekends?\s+off\b/gi, 'weekend work');
  if (/\b(?:no|without)\s+weekends?\b|\bweekends?\s+off\b|\bno weekend (?:work|requirement|shifts?)\b|\bweekends?\s+not\s+required\b/i.test(text) || weekendsFree(text)) return 'none';
  const m = /\b(?:every|each)\s+(other|second|2nd|third|3rd|fourth|4th|fifth|5th)\s+weekend\b|\balternat(?:e|ing)\s+weekends?\b|\b1\s+in\s+(\d)\s+weekends?\b/i.exec(text);
  if (m) {
    const key = (m[1] ?? (m[2] ? m[2] : 'other')).toLowerCase();
    const n = ORD[key] ?? key;
    return n === 'other' || n === '2' ? 'every other' : `every ${ordinal(Number(n))}`;
  }
  if (/\bweekends?\s+(?:required|rotation|rotating|coverage|work|shifts?|as needed)\b|\b(?:rotating|including|every|and|alternating|working|some)\s+weekends?\b|\bweekends?\s+and\s+holidays?\b|\bweekend\s+rotation\b/i.test(text)) return 'required';
  return NS;
}

function employment(text) {
  text = text.replace(/\btherap(?:ist|y|ists)\s*\(\s*PT\s*\)/gi, ' ');
  if (/\bper[\s-]diem\b|\bPRN\b/i.test(text)) return 'per diem';
  const ft = /\bFT\b|\bfull[\s-]time\b/i.test(text);
  const pt = /\bPT\b(?!\s*\/\s*OT)(?<!OT\s*\/\s*PT)|\bpart[\s-]time\b/i.test(text);
  if (ft && !pt) return 'FT';
  if (pt && !ft) return 'PT';
  return NS;
}

function fte(text) {
  const m = /(?:\bFTE\s*[:=]?\s*(\d?\.\d+|\d(?:\.\d+)?)\b)|(?:(?<![\d.])(\d?\.\d+|\d(?:\.\d+)?)\s*FTE\b)/i.exec(text);
  if (!m) return null;
  const n = Number(m[1] ?? m[2]);
  return n > 0 && n <= 1 ? n : null;
}

/** Parse the shift fields out of JD text. Never throws; empty or odd input is "not stated". */
export function parseShiftFields(text) {
  const t = typeof text === 'string' ? text : '';
  if (!t.trim()) return { ...NOT_STATED };
  const out = { ...NOT_STATED };
  let evidenceAt = -1;

  const times = parseTimes(t);
  if (times) {
    // Alternative ranges give no single schedule to store.
    if (!times.choice) {
      out.shift_start = times.start;
      out.shift_end = times.end;
    }
    evidenceAt = times.at;
  }
  const named = namedClasses(t);
  const rot = [...t.matchAll(ROTATING)].find((m) => !negatedAt(t, m.index, m[0].length) && !experienceAt(t, m.index, m[0].length));
  if (rot) {
    out.shift_class = 'rotating';
    evidenceAt = rot.index;
  } else if (named.size >= 2) {
    evidenceAt = Math.min(...named.values());
    // "Day shift or night shift available" offers a choice; it does not establish a rotation.
    const last = Math.max(...named.values());
    if (!SHIFT_CHOICE.test(t.slice(evidenceAt, last).replace(EMPLOYMENT_CHOICE, ' '))) out.shift_class = 'rotating';
  } else if (named.size === 1) {
    const [[cls, at]] = named;
    out.shift_class = cls;
    evidenceAt = at;
  } else if (times && !times.choice) {
    out.shift_class = times.multiClass || classFromStart(times.sh);
  }
  if (evidenceAt >= 0) out.shift_raw = lineAt(t, evidenceAt);
  out.shift_weekend = weekend(t);
  out.shift_employment = employment(t);
  out.shift_fte = fte(t);
  return out;
}

function yamlScalar(v) {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'number') return String(v);
  return JSON.stringify(String(v));
}
const KEY_RE = new RegExp(`^(?:${SHIFT_FIELDS.join('|')}):`);
// A block scalar, or a quoted scalar that does not close on the key's line.
const LITERAL_VALUE = /^(?:[|>]|"(?!(?:[^"\\]|\\.)*")|'(?!(?:[^']|'')*'(?!')))/;
// The quote that ends an open value, on a later line.
const CLOSING_QUOTE = { '"': /^(?:[^"\\]|\\.)*"/, "'": /^(?:[^']|'')*'(?!')/ };

// Dumped as YAML, a value shared through aliases is walked once, not once per reference.
const otherFields = (ms) => dump(Object.fromEntries(Object.entries(ms).filter(([k]) => !SHIFT_FIELDS.includes(k))));

/** md with the shift_* keys set in its Machine Summary fence; null when there is no fence or the result would not read back. */
export function writeShiftFields(md, fields) {
  const fence = machineSummaryFence(md);
  if (!fence) return null;
  // An empty fence ends where its closing line starts: the block then brings
  // its own line break and takes its line ending from the opening fence line.
  const empty = fence.body === '';
  const lines = empty ? [] : fence.body.split('\n');
  // The mapping may be indented as a whole: match and write keys at the first
  // key's indent, as writeCompFields does.
  // A `---` document marker is not a key.
  const pad = lines.map((l) => (/^\s*---\s*$/.test(l) ? null : /^( *)[^\s#]/.exec(l))).find(Boolean)?.[1] ?? '';
  const keyed = (l, re) => l.startsWith(pad) && re.test(l.slice(pad.length));
  // A replaced value takes its continuation lines (indented past the key, with
  // any blank lines between them) out with it. A comment there stays, unless the
  // `#` line is content of a block value, or of a quoted value still open.
  // A block value's content starts at its first line's indent.
  const kept = [];
  let dropping = false;
  let literal = false;
  let closing = null;
  let blockScalar = false;
  let contentIndent = null;
  // A key with no value on its line may own a sequence at its own indent.
  let sequence = false;
  let blanks = [];
  for (const l of lines) {
    if (dropping && l.trim() === '') { blanks.push(l); continue; }
    const indent = l.length - l.trimStart().length;
    if (dropping && /^\s*#/.test(l) && (!literal || (blockScalar && indent < contentIndent))) {
      literal = false; // the value has ended
      kept.push(...blanks, pad + l.trimStart());
      blanks = [];
      continue;
    }
    if (dropping && (keyed(l, /^[ \t]+\S/) || (sequence && keyed(l, /^-(?:\s|$)/)))) {
      if (closing?.test(l)) { literal = false; closing = null; }
      if (blockScalar) contentIndent ??= indent;
      blanks = [];
      continue;
    }
    dropping = keyed(l, KEY_RE);
    if (dropping) {
      const value = l.slice(l.indexOf(':') + 1).trim();
      literal = LITERAL_VALUE.test(value);
      closing = literal ? CLOSING_QUOTE[value[0]] ?? null : null;
      blockScalar = /^[|>]/.test(value);
      // A digit in the block header (`|2`) fixes the content indent, counted from the key.
      const digit = blockScalar && /^[|>][+-]?([1-9])/.exec(value);
      contentIndent = digit ? pad.length + Number(digit[1]) : null;
      sequence = value === '' || value.startsWith('#');
    } else kept.push(...blanks, l);
    blanks = [];
  }
  kept.push(...blanks);
  const eol = (empty ? /\r\n$/.test(md.slice(0, fence.start)) : /\r(?:\n|$)/.test(fence.body)) ? '\r' : '';
  const block = SHIFT_FIELDS.map((k) => `${pad}${k}: ${yamlScalar(fields[k])}${eol}`);
  const at = kept.findIndex((l) => keyed(l, /^advertised_comp:/));
  if (at === -1) kept.push(...block);
  else {
    // A folded, literal or wrapped value continues on lines indented past the
    // key (blank lines inside it included); the comp_* keys follow it.
    let end = at + 1;
    for (let i = at + 1; i < kept.length; i++) {
      if (keyed(kept[i], /^[ \t]+\S/)) end = i + 1;
      else if (kept[i].trim() !== '') break;
    }
    while (keyed(kept[end] ?? '', /^comp_(?:min|max|currency|period|type|source|confidence):/)) end++;
    kept.splice(end, 0, ...block);
  }
  const out = md.slice(0, fence.start) + kept.join('\n') + (empty ? '\n' : '') + md.slice(fence.end);
  // Editing by line breaks some layouts (a `{...}` summary, an anchor on a
  // replaced value): write nothing unless every other field reads back.
  const before = loadMachineSummary(md);
  const after = loadMachineSummary(out);
  return !after || (before && otherFields(before) !== otherFields(after)) ? null : out;
}

/** The shift_* fields a report already carries, or null when it has none. */
export function readShiftFields(md) {
  const ms = loadMachineSummary(md);
  if (!ms || ms.shift_class === undefined) return null;
  const out = {};
  for (const k of SHIFT_FIELDS) out[k] = ms[k] === undefined ? NOT_STATED[k] : ms[k];
  return out;
}

// ── Profile dealbreakers ───────────────────────────────────────────

const RULE_CLASSES = [['night', /^(?:nights?|overnights?|third|3rd)$/], ['evening', /^(?:evenings?|second|2nd)$/], ['rotating', /^rotating$/]];
const FIRST_WORD = /^(?:days?|first|1st)$/;
const FIRST = '(?:(?:1st|first) ?shifts?|days?(?: shifts?)?)';
const ONLY_PART = new RegExp(`^(?:only ${FIRST}|must be (?:a )?${FIRST}(?: only)?|${FIRST} (?:only|required))$`);
const BAN_PART = /^(?:and )?(?:no|not|never) (.+)$/;
const OK_PART = /^(?:either )?(.+?) (?:(?:is|are) )?(?:ok|okay|fine|acceptable|allowed)$/;
const LIST_ITEM = /^(?:any )?(nights?|overnights?|evenings?|days?|rotating|first|1st|second|2nd|third|3rd|weekends?|holidays?|on call)(?: (?:shifts?|work|hours|schedules?))?$/;

/** The words an "A, B or C" list names, or null when an item is anything else. */
function listWords(list) {
  const words = list.split(/ ?[/&] ?| (?:or|nor|and) /).map((item) => LIST_ITEM.exec(item)?.[1]);
  return words.every(Boolean) ? words : null;
}

/**
 * The classes a rule forbids, or null when it is not a shift rule this understands.
 * Every part of the rule must be a ban ("no A, B, or C"), a first-shift-only part, or
 * a permission ("A is fine"). Exceptions, conditions, preferences, contradictions and
 * unknown words give null, so an unclear rule never rejects a posting.
 */
function bannedClasses(rule) {
  const banned = new Set();
  const allowed = new Set();
  const add = (set, words) => RULE_CLASSES.forEach(([cls, re]) => { if (words.some((w) => re.test(w))) set.add(cls); });
  let firstOnly = false;
  const text = rule.toLowerCase().replace(/\s[-–—]\s|—/g, ';').replace(/-/g, ' ').replace(/ and (?=no )/g, ', ');
  for (const clause of text.split(/[;.()\n]|\bbut\b/)) {
    let prev = null;
    for (const part of clause.split(',').map((p) => p.trim().replace(/\s+/g, ' ')).filter(Boolean)) {
      const ban = BAN_PART.exec(part);
      const ok = OK_PART.exec(part);
      const only = ONLY_PART.test(part);
      const kind = ban ? 'ban' : only ? 'only' : ok ? 'ok' : 'more';
      // A bare item continues a ban's list. "no weekends, nights, evenings are fine" leaves
      // it unclear which side "nights" is on.
      if (kind === 'more' ? prev !== 'ban' && prev !== 'more' : kind !== 'ban' && prev === 'more') return null;
      prev = kind;
      if (only) { firstOnly = true; continue; }
      const words = listWords(ban?.[1] ?? ok?.[1] ?? part.replace(/^(?:or|nor|and) /, ''));
      if (!words || (kind !== 'ok' && words.some((w) => FIRST_WORD.test(w)))) return null;
      add(kind === 'ok' ? allowed : banned, words);
    }
  }
  if ([...banned].some((cls) => allowed.has(cls))) return null;
  if (firstOnly) {
    // A permitted class may share a rotation with days, so a rotation is no longer a sure break.
    for (const cls of allowed.size ? ['evening', 'night'] : ['evening', 'night', 'rotating']) {
      if (!allowed.has(cls)) banned.add(cls);
    }
  }
  return banned.size ? banned : null;
}

/**
 * Check shift-type hard rules against the parsed class.
 * state: 'hit' (class stated and it breaks the rule, jd_line is the JD sentence),
 * 'clear' (class stated and it keeps the rule), 'not_stated' (a shift rule exists
 * and the posting names no class, or names a rotation the rule cannot judge: the
 * LLM read decides), 'no_rule' (no rule, or none that bannedClasses understands).
 */
export function shiftDealbreaker(rules, fields) {
  const list = Array.isArray(rules) ? rules.filter((r) => typeof r === 'string') : [];
  const bans = list.map((rule) => [rule, bannedClasses(rule)]).filter(([, banned]) => banned);
  if (!bans.length) return { state: 'no_rule' };
  const shiftRules = bans.map(([rule]) => rule);
  const cls = fields?.shift_class;
  if (!SHIFT_CLASSES.includes(cls)) return { state: 'not_stated', rule: shiftRules[0] };
  if (cls === 'day') return { state: 'clear', rule: shiftRules[0] };
  let undecided = null;
  for (const [rule, banned] of bans) {
    if (banned.has(cls)) return { state: 'hit', rule, jd_line: fields.shift_raw ?? '' };
    if (cls === 'rotating') undecided ??= rule;
  }
  return undecided ? { state: 'not_stated', rule: undecided } : { state: 'clear', rule: shiftRules[0] };
}

/**
 * The line a caller adds to a worker's job message: what the posting states
 * about the shift, set against the profile's shift rule. batch/batch-runner.sh
 * gets it from the `--gate --jd` CLI. Empty when the profile has no shift rule.
 * JD text stays untrusted: only the parsed class and one quoted JD line reach
 * the message.
 */
export function gateNote(rules, fields) {
  const r = shiftDealbreaker(rules, fields);
  if (r.state === 'no_rule') return '';
  const q = (x) => String(x).replace(/["\n\r\t]+/g, ' ').trim();
  if (r.state === 'hit') return `Parsed shift: ${fields.shift_class}. The JD states "${q(r.jd_line)}". Hard rule "${q(r.rule)}" is broken: take this as the Step 1.6 hit and quote that JD line.`;
  // Only the shift class is checked here: a weekend, holiday or on-call part stays with the reader.
  if (r.state === 'clear' && /weekends?|holidays?|on[ -]call/i.test(r.rule)) return `Parsed shift: ${fields.shift_class}. The shift type keeps hard rule "${q(r.rule)}"; decide its other parts from the JD yourself, as Step 1.6 says.`;
  if (r.state === 'clear') return `Parsed shift: ${fields.shift_class}. Hard rule "${q(r.rule)}" is kept: do not skip on it.`;
  return `Parsed shift: ${SHIFT_CLASSES.includes(fields?.shift_class) ? fields.shift_class : 'not stated'}. Decide hard rule "${q(r.rule)}" from the JD yourself, as Step 1.6 says.`;
}

if (isMainModule(import.meta.url)) {
  const args = process.argv.slice(2);
  const usage = 'usage: node lib/shift-fields.mjs --gate --jd JDFILE';
  if (args.includes('--help') || args.includes('-h')) {
    console.log(usage);
    process.exit(0);
  }
  const jd = args[args.indexOf('--jd') + 1];
  if (!args.includes('--gate') || !args.includes('--jd') || !jd) {
    console.error(usage);
    process.exit(2);
  }
  let rules = [];
  try {
    const doc = loadYaml(readFileSync(getProfilePath(), 'utf-8'));
    rules = Array.isArray(doc?.dealbreakers) ? doc.dealbreakers.map((d) => (typeof d === 'string' ? d : d?.rule ?? d?.name ?? '')) : [];
  } catch (err) {
    // No profile means no rule and no note; any other failure must not look like a clean check.
    if (err?.code !== 'ENOENT') {
      console.error(`shift-fields: cannot read the profile: ${err?.message ?? err}`);
      process.exit(1);
    }
  }
  const jdPath = resolve(getCareerOpsRoot(), jd);
  let raw;
  try {
    raw = readFileSync(jdPath, 'utf-8');
  } catch (err) {
    console.error(`shift-fields: cannot read the JD ${jdPath}: ${err?.code ?? err?.message ?? err}`);
    process.exit(1);
  }
  const note = gateNote(rules, parseShiftFields(raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')));
  if (note) console.log(note);
}
