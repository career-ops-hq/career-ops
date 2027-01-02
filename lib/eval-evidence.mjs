/**
 * eval-evidence.mjs — keep a written evaluation honest about missing facts.
 *
 * The CLI evaluators have no web search. They must not fill a salary from
 * training data, and a missing salary or a culture dimension with no evidence
 * must not move the 1-5 score. The numeric score stays whatever the model
 * wrote. This module only removes the invented claim and sets the decision
 * from lib/score-action.mjs.
 */

import { recommendationFor } from './score-action.mjs';
import { normalizedTrackerScore } from './tracker-addition.mjs';

export const NO_INVENTED_PAY_RULE =
  'Block D (Comp research): if the posting states no pay figure, mark compensation unknown. Do not estimate a salary from training data. Unknown compensation does not move the global score.';

export const UNKNOWN_COMP_SENTENCE = 'Unknown compensation does not move the global score.';

const UNKNOWN_CULTURE_SENTENCE =
  'Cultural signals: unknown. No evidence in the posting, so this dimension does not move the global score.';

export const CULTURE_SCORE_FLAG =
  'Score check: the global score was written before culture was marked unknown and was not recalculated, so it may still count a default 3 for culture.';

export const COMP_SCORE_FLAG =
  'Score check: an invented pay estimate was removed. This score was not recalculated, so it may still include that estimate.';

// A line that applies the user's deprioritize_if_absent penalty, or scores
// culture below 3, is a deliberate call and stays as written. A cap that is
// named only to say it does not apply ("no cap applies") is not a penalty.
const CULTURE_LOW_SCORE = /\b[0-2](?:\.\d+)?\s*\/\s*5\b/;
const CULTURE_PENALTY_WORD = /deprioritize_if_absent|\bcap(?:s|ped)?\b/i;
const NEGATED_PENALTY = [
  /(?:deprioritize_if_absent|\bcap(?:s|ped)?\b)[^.;,]{0,20}?\b(?:does not|doesn't|did not|is not|isn't|not)\b[^.;,]*/gi,
  /\b(?:no|not|without|never)\b[^.;,]{0,30}?(?:deprioritize_if_absent|\bcap(?:s|ped)?\b)/gi,
];

/**
 * @param {string} line
 * @returns {boolean}
 */
function isCulturePenalty(line) {
  const affirmed = NEGATED_PENALTY.reduce((rest, pattern) => {
    pattern.lastIndex = 0;
    return rest.replace(pattern, ' ');
  }, line);
  if (CULTURE_LOW_SCORE.test(affirmed)) return true;
  return CULTURE_PENALTY_WORD.test(affirmed);
}

const CCY_ISO = 'USD|EUR|GBP|CHF|PLN|DKK|SEK|NOK|CAD|AUD|INR|JPY|CNY|BRL';
// TRY folds to the verb "try". Only the uppercase code counts.
const CCY_CODE = `${CCY_ISO}|${CCY_ISO.toLowerCase()}|TRY|kr|KR|zł|zl|ZL`;
const GROUPED_NUM = "\\d{1,3}(?:[.,'\\u00a0 ]\\d{3})+";
const MONEY_FIGURE = new RegExp(
  `(?:[$£€₹¥₩]\\s?\\d|\\b\\d+(?:\\.\\d+)?\\s?[kK]\\b|\\b\\d{2,3}(?:,\\d{3})+(?:\\.\\d+)?\\b|(?:${GROUPED_NUM}|\\d{2,})\\s?(?:[$£€₹¥₩]|\\b(?:${CCY_CODE})\\b))`,
);
// A symbol after the number, a currency code, or ₹/¥/₩ is a stated amount.
// A leading $50M is not, until the same sentence uses a pay word.
const STATED_AMOUNT = new RegExp(
  `(?:(?:${GROUPED_NUM}|\\d{2,})\\s?(?:[$£€₹¥₩]|\\b(?:${CCY_CODE})\\b)|[₹¥₩]\\s?(?:${GROUPED_NUM}|\\d{2,})(?!\\s?[mMbB]\\b))`,
);
// "base", "annual", and "range" also fit a customer base, annual revenue,
// and a product range. Pay words stay specific. "Band is 90k" still counts.
const PAY_CONTEXT = /\b(?:salary|compensation|pay|wages?|ote|band|hourly|gehalt|base pay|advertised range|per (?:year|annum|hour)|\/\s?(?:yr|year|hr|hour))\b/i;
const NOT_PAY_SENTENCE = /\b(?:revenue|funding|raised|customers?|employees?|headcount|series\s+[a-e])\b/i;
const PAY_HEADING = /^(?:#{1,6}\s+)?(?:compensation|salary|pay|wages?|ote|base pay|gehalt)(?:\s+range)?\s*:?\s*$/i;
const TRAINING_PAY_PHRASE = /salary estimates based on your training/i;
const TRAINING_NEAR_PAY_WORD = new RegExp(
  `(?:training[-\\s]?data).{0,80}\\b(?:salary|compensation|pay|wage|wages)\\b|\\b(?:salary|compensation|pay|wage|wages)\\b.{0,80}training[-\\s]?data`,
  'i',
);
// "estimate" also describes model accuracy. It marks a pay line only when
// the same line states pay or a money figure.
const TRAINING_NEAR_ESTIMATE = new RegExp(
  `(?:training[-\\s]?data).{0,80}\\bestimates?\\b|\\bestimates?\\b.{0,80}training[-\\s]?data`,
  'i',
);
const INVENTED_PAY = /salary estimate|estimated (?:salary|comp|base|range|pay)|market (?:rate|salary)|typical (?:salary|compensation|pay)/i;
const KNOWLEDGE_GUESS = /based on (?:my )?(?:knowledge|training)/i;
const PAY_TOPIC = /\b(?:salary|compensation|pay|wage|wages|ote)\b/i;
// A CV line can quote a budget or a saving. That figure is not a salary the
// posting never stated, so a money mark alone is not enough to drop the line.
const PAY_LINE = /\b(?:salary|compensation|wage|wages|ote|payroll)\b|\badvertised range\b|\bbase pay\b|\bguaranteed base\b/i;
const IMPACT_VERB = 'lower|lowers|raise|raises|hold|holds|holding|reduce|reduces|increase|increases|pull|pulls|drag|drags|move|moves|affect|affects|hurt|hurts|help|helps';
const COMP_TOPIC = 'comp(?:ensation)?|salary|salaries|wage|wages|pay|payroll|ote';
const COMP_MOVES_SCORE_SOURCE = `[^\\n.]*\\b(?:${COMP_TOPIC})\\b[^\\n.]{0,120}\\b(?:${IMPACT_VERB})\\b[^\\n.]*\\bscore\\b[^\\n.]*`;
const NEGATED_SCORE_IMPACT = new RegExp(
  `\\b(?:does not|doesn't|did not|do not|don't|is not|isn't|will not|won't|cannot|can't|never|not)\\s+(?:${IMPACT_VERB})\\b`,
  'i',
);
const DECISION = 'Apply|Consider|Research first|Skip';
const DECISIONS = ['Apply', 'Consider', 'Research first', 'Skip'];
// Header labels and the four calls, in decision order. The words are the
// ones modes already publish. An unknown bold call is flagged, not guessed.
const DECISION_LABELS = new Set([
  'Decision', 'القرار', 'Beslutning', 'Entscheidung', 'Decisión', 'Décision',
  'निर्णय', 'Keputusan', 'Decisione', '決定', '결정', 'Beslissing', 'Decyzja',
  'Decisão', 'Решение', 'Karar', 'Рішення', 'Quyết định', '决定', 'Beslut',
]);
const LOCALIZED_CALLS = [
  DECISIONS,
  ['تقدّم', 'فكّر', 'ابحث أولاً', 'تجاوز'],
  ['Søg', 'Overvej', 'Undersøg først', 'Spring over'],
  ['Sök', 'Överväg', 'Undersök först', 'Hoppa över'],
  ['Bewerben', 'Prüfen', 'Zuerst recherchieren', 'Überspringen'],
  ['Presentarse', 'Valorar', 'Investigar primero', 'Descartar'],
  ['Postuler', 'Envisager', 'Chercher d\'abord', 'Passer'],
  ['आवेदन करें', 'विचार करें', 'पहले जाँचें', 'छोड़ें'],
  ['Lamar', 'Pertimbangkan', 'Teliti dulu', 'Lewati'],
  ['Candidarsi', 'Valutare', 'Approfondire prima', 'Scartare'],
  ['応募する', '検討する', '先に調べる', '見送る'],
  ['지원', '검토', '먼저 조사', '건너뛰기'],
  ['Søk', 'Vurder', 'Undersøk først', 'Hopp over'],
  ['Solliciteren', 'Overwegen', 'Eerst onderzoeken', 'Overslaan'],
  ['Aplikuj', 'Rozważ', 'Najpierw sprawdź', 'Pomiń'],
  ['Candidatar', 'Considerar', 'Pesquisar primeiro', 'Não candidatar'],
  ['Откликнуться', 'Рассмотреть', 'Сначала изучить', 'Пропустить'],
  ['Başvur', 'Değerlendir', 'Önce araştır', 'Geç'],
  ['Відгукнутися', 'Розглянути', 'Спочатку дослідити', 'Пропустити'],
  ['Nộp hồ sơ', 'Cân nhắc', 'Tìm hiểu trước', 'Bỏ qua'],
  ['申请', '考虑', '先调研', '跳过'],
  ['應徵', '考慮', '先調查', '略過'],
];
const UNMAPPED_LEAD_FLAG =
  'Score check: the lead call is not a known decision word, so it was left as written and may disagree with the score.';
const YAML_VALUE = /(?:"[^"]*"|'[^']*'|[^\n#]+)/;

// Where the report format puts the posting's own figure: the "Advertised
// range" bullet and the "Advertised (JD)" row of Block D (modes/oferta.md),
// and advertised_comp in the Machine Summary (batch/batch-prompt.md). Smaller
// models also write it as a sentence ("The advertised salary of £45k is ...").
const ADVERTISED_PAY = /\badvertised(?:_comp\b|\s+(?:range|salary|pay|compensation|rate)\b|\s*\(JD\))([^\n]*)/gi;
// One amount, with the mark that makes a small number money: a currency on
// either side, or a "k". A figure in millions or billions is never pay.
const CCY_MARK = `(?<![A-Za-z])(?:US\\s?|CA?|AU?|NZ|HK|SG?|MX|R)\\$|[$£€₹¥₩]|\\b(?:${CCY_CODE})\\b`;
const AMOUNT = new RegExp(
  `(${CCY_MARK})?\\s?(?<![\\d.,'’])(\\d{1,3}([.,'’\\u00a0\\u202f ])\\d{3}(?:\\3\\d{3})*(?!\\d|[.,'’]\\d{3})|\\d+)([.,]\\d{1,2}(?!\\d))?\\s?(k\\b|(?:mm?|bn?|million|billion|trillion)\\b)?\\s?(${CCY_MARK})?`,
  'gi',
);
// "Advertised compensation unknown; you would run a $500,000 budget."
const NOT_STATED = /\b(?:unknown|undisclosed|unspecified|not|no|none)\b/i;
// The period behind an amount: "/year", "p.a.", "p/h", "per month", "annually".
const PERIOD = String.raw`(?:(?:\/|\bp\/|\b(?:per|an?|p)\b\.?)\s*(year|yr|annum|a|month|mo|week|wk|day|d|hour|hr|h)|\b(annual|year|month|week|dai|hour)ly)\b\.?`;
const PERIOD_AFTER = new RegExp(String.raw`^\s*${PERIOD}`, 'i');
const withoutPeriod = (text) => text.replace(PERIOD_AFTER, '');
const periodAfter = (text) => {
  const m = PERIOD_AFTER.exec(text);
  return m && ((m[1] === undefined ? { annual: 'y', dai: 'd' }[m[2].toLowerCase()] : /^a/i.test(m[1]) && 'y') || (m[1] ?? m[2])[0].toLowerCase());
};
// The first bound of a range can carry its period: "£31,000/year - £99,000/year".
const RANGE_GAP = new RegExp(String.raw`^\s*(?:${PERIOD}\s*)?(?:[-\u2010-\u2015~]|to|and|bis|und|à|et|tot|en|a|y|e)\s*$`, 'i');
// The currencies a mark can stand for. "$" and "kr" are shared, "try" is a verb.
const CCY_OF = {
  $: 'USD CAD AUD NZD HKD SGD MXN BRL', US$: 'USD', C$: 'CAD', CA$: 'CAD', A$: 'AUD', AU$: 'AUD', NZ$: 'NZD', HK$: 'HKD', S$: 'SGD', SG$: 'SGD', MX$: 'MXN', R$: 'BRL', '€': 'EUR', '£': 'GBP', '₹': 'INR', '¥': 'JPY CNY', '₩': 'KRW', KR: 'SEK NOK DKK', ZŁ: 'PLN', ZL: 'PLN',
};
// "paid to us $90,000", "Contact Us $90,000" and "a$90" name no country. "ca$90" does.
const signOf = (mark) => mark.replace(/^(?:a|[uU]s)\s?(?=\$)|\s/, '').toUpperCase();
const currenciesOf = (mark) => (!mark || /^(?:try|Try)$/.test(mark) ? null : (CCY_OF[signOf(mark)] ?? mark.toUpperCase()).split(' '));
// A number of 1,000 or more is as often a headcount, a postcode or a phone number, so without a
// currency it is pay only behind a pay word: "Salary range: 95000-120000", "Salaris tussen
// 2500-2900", but not "Competitive salary for our 12,000 staff".
const PAY_LABEL = /(?:salar|\bpay\b|\bpaid\b|\bwages?\b|\bcompensation\b|gehalt|lohn\b|vergütung|\bsueldo\b|\bstipendio\b|retribuzione|remunera|wynagrodzeni|зарплат|заработная плата)(?:(?!\b(?:for|and|with|plus|our|to over)\b)[^\d.;\n]){0,30}\s*(?:\n\s*)?$/iu;
// What follows a "k" without a currency when it is pay: "(35-40k)", "45k" on a line of its own, "40k
// OTE", "45k+ bonus", "45k + 5k bonus". In "10k users", "120k + users" and "100k lines" it counts something.
const BARE_K_END = /^(?:[^\S\n]*\+[^\S\n]*(?:up\s+to\s+)?(?:\d[\d.]*\s?%|(?:[$£€]?\d[\d.,]*\s?k?\s+)?(?:\p{L}+\s+){0,2}(?:(?<reward>bonus(?:es)?|commissions?|overtime|equity|package)|benefits|shares?|stock|pension|perks|allowance|tips|car|holidays?|super)(?![\p{L}-])(?:[^\S\n]+(?<next>\p{L}+))?)|[^\S\n]*\+?[^\S\n]*(?:$|[\n).,;:|\/-]|(?:plus|and|OTE|DOE|p\.?\s?a|per|an?|yearly|annual(?:ly)?|base|basic|gross|net|brut(?:to)?|salary|basis)(?!\p{L})))/iu;
// In "120k+ stock items" the word behind the benefit is what is counted. A capital starts a new phrase
// ("45k + bonus Hybrid London"), and these words go on about the pay: "45k+ stock options". Behind a
// bonus nearly any word does ("45k + bonus of up to 10%"), but not a plural: "45k+ bonus points".
const PAY_GOES_ON = /^(?:\p{Lu}.*|and|or|plus|with|inc\p{L}*|after|on|per|for|in|at|from|up|to|based|depending|dependent|available|scheme|plan|package|options?|potential|opportunit\p{L}*|structure|allowance|contributions?|payments?|shares?|grants?|worth|match\p{L}*|benefits|pension|bonus|commission|entitlement|pay|days?|an?|each|every|paid|annual\p{L}*|yearly|quarterly|monthly|hybrid|remote)$/u;
const endsBarePay = (after) => {
  const m = BARE_K_END.exec(after);
  if (!m) return false;
  const { reward, next } = m.groups;
  return next === undefined || PAY_GOES_ON.test(next) || (reward !== undefined && !next.endsWith('s'));
};
// Money of another kind, on either side of the figure.
const OTHER_MONEY = String.raw`(?:budgets?|funding|turnover|(?:car|travel|meal|housing|relocation|training)\s+allowance|(?:sign(?:ing|[\s-]on)|joining|welcome|referral|retention)\s+bonus(?:es)?)`;
const OTHER_MONEY_AFTER = new RegExp(`^\\s*(?:[\\p{L}-]+\\s+){0,1}${OTHER_MONEY}\\b(?!\\s+(?:manager|officer|analyst|holder|lead|controller|coordinator)\\b)`, 'iu');
const OTHER_MONEY_BEFORE = new RegExp(`\\b${OTHER_MONEY}\\s*(?::|of|is|up to|worth)?\\s*$`, 'iu');

// "Competitive salary" names no figure. It must not license a funding
// amount or a headcount in the same sentence. A figure attached to the
// phrase, as in "competitive salary of $140,000", still counts. "of"
// later in the sentence, as in "for a team of 10,000", does not.
function withoutBareCompetitivePay(part) {
  return part.replace(
    /\b(?:competitive\s+(?:salary|compensation|pay)|(?:salary|compensation|pay)(?:\s+is)?\s+competitive)\b/gi,
    (phrase, offset) => {
      const after = part.slice(offset + phrase.length, offset + phrase.length + 16);
      if (/^\s*(?:of|:)\s*(?:[$£€₹¥₩]|\d)/i.test(after)) return phrase;
      if (/^\s*[$£€₹¥₩]/.test(after) || /^\s*\d/.test(after)) return phrase;
      return ' ';
    },
  );
}

// A funding-sized figure ($50M) still has to sit next to the pay word.
// A salary figure may follow a description ("Salary depends on location,
// level, and experience: $120,000") when the words between them do not
// name funding, headcount, or revenue.
function isFundingFigure(text, index) {
  const tail = text.slice(index);
  return /^(?:[$£€₹¥₩]\s?)?\d[\d.,]*\s?(?:[mMbB]\b|million\b|billion\b)/i.test(tail);
}

function moneyTouchesPayWord(part) {
  const anchored = withoutBareCompetitivePay(part);
  const figures = [];
  const figureRe = new RegExp(MONEY_FIGURE.source, 'g');
  let match;
  while ((match = figureRe.exec(anchored)) !== null) figures.push(match);
  const words = [];
  const wordRe = new RegExp(PAY_CONTEXT.source, 'gi');
  while ((match = wordRe.exec(anchored)) !== null) words.push(match);
  for (const figure of figures) {
    const funding = isFundingFigure(anchored, figure.index);
    for (const word of words) {
      const betweenStart = Math.min(word.index + word[0].length, figure.index + figure[0].length);
      const betweenEnd = Math.max(word.index, figure.index);
      const gap = betweenStart < betweenEnd ? anchored.slice(betweenStart, betweenEnd) : '';
      // A semicolon starts another clause. "Funding: $50M; salary band
      // unpublished" must not let the salary word adopt the funding figure.
      if (gap.includes(';') || NOT_PAY_SENTENCE.test(gap)) continue;
      if (funding) {
        const start = Math.max(0, figure.index - 24);
        const end = Math.min(anchored.length, figure.index + figure[0].length + 24);
        if (!PAY_CONTEXT.test(anchored.slice(start, end))) continue;
      }
      return true;
    }
  }
  return false;
}

function barePayLine(line) {
  if (!MONEY_FIGURE.test(line)) return false;
  const words = line
    .replace(new RegExp(MONEY_FIGURE.source, 'g'), ' ')
    .replace(/[^A-Za-z]+/g, ' ')
    .trim();
  if (!words) return true;
  const allowed = new Set(['to', 'or', 'and', 'gbp', 'usd', 'eur', 'per', 'year', 'hour', 'hr', 'annum', 'base', 'ote', 'a']);
  return words.split(/\s+/).every((word) => allowed.has(word.toLowerCase()));
}

/**
 * The call in the same language as `current`, for the English decision.
 * @param {string} current
 * @param {string} decision
 * @returns {string | null}
 */
function mappedCall(current, decision) {
  const target = DECISIONS.indexOf(decision);
  if (target < 0) return null;
  const folded = current.toLowerCase();
  for (const row of LOCALIZED_CALLS) {
    if (row.some((word) => word.toLowerCase() === folded)) return row[target];
  }
  return null;
}

/**
 * True when the posting itself states a pay figure. "Competitive salary"
 * is not a figure, including when the same sentence names funding or
 * headcount. A figure attached to a pay word still counts, including
 * when only a description sits between them. A funding-sized figure
 * still has to sit next to the pay word, in the same clause. A funding
 * amount, a customer base, or annual revenue is not pay on its own,
 * unless that figure sits next to a pay word or under a compensation
 * heading. A trailing currency code is.
 * @param {string} jdText
 * @returns {boolean}
 */
export function postingStatesPay(jdText) {
  let underHeading = false;
  for (const raw of String(jdText ?? '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (PAY_HEADING.test(line) && !MONEY_FIGURE.test(line)) {
      underHeading = true;
      continue;
    }
    const stated = line.split(/(?<=\.)\s+/).some((part) => (
      MONEY_FIGURE.test(part) && (
        moneyTouchesPayWord(part)
        || (STATED_AMOUNT.test(part) && !NOT_PAY_SENTENCE.test(part))
        || (underHeading && barePayLine(part))
      )
    ));
    if (stated) return true;
    underHeading = false;
  }
  return false;
}

/**
 * The amounts a text states, in order. The bounds of a range share their
 * currency and their "k", so "£40-55k" is 40,000 and 55,000.
 * @param {string} text
 * @returns {{value: number, currencies: string[] | null, period: string | null, money: boolean, joined: boolean, index: number, end: number}[]}
 *   currencies: what the mark can stand for, null without one. period: the first
 *   letter of the unit behind it, null without one. money: a mark or a "k" says
 *   so. joined: the amount closes a range that the one before it opens.
 */
function readAmounts(text) {
  const found = [];
  let last = null;
  for (const m of text.matchAll(AMOUNT)) {
    const unit = (m[5] ?? '').toLowerCase();
    // Millions are no pay. As the end of a range they stay in the list, equal to nothing: "£31,000 -
    // £41 million" is not the £31,000 of the posting.
    if (unit && unit !== 'k') {
      if (last && RANGE_GAP.test(text.slice(last.end, m.index))) found.push({ value: NaN, joined: true, index: m.index, end: m.index + m[0].length });
      last = null;
      continue;
    }
    const value = Number(m[2].replace(/\D/g, '') + (m[4] ?? '').replace(',', '.'));
    // A code says more than a sign: "$50,000 CAD".
    const [before, after] = [m[1], m[6]].map(currenciesOf);
    const currencies = after?.length === 1 ? after : before ?? after;
    const end = m.index + m[0].length;
    const next = { value, k: unit === 'k', currencies, period: periodAfter(text.slice(end, end + 20)), joined: false, index: m.index, end };
    if (last && RANGE_GAP.test(text.slice(last.end, m.index))) {
      next.joined = true;
      next.currencies ??= last.currencies;
      last.currencies ??= next.currencies;
      last.period ??= next.period;
      next.period ??= last.period;
      if (last.value < 1000 && value < 1000) next.k = last.k = next.k || last.k;
    }
    found.push(next);
    last = next;
  }
  return found.map(({ value, k, currencies, period, joined, index, end }) => ({
    value: k ? Math.round(value * 1000) : value, currencies, period, money: Boolean(currencies) || k, joined, index, end,
  }));
}

/**
 * The amounts of a posting that can be its pay.
 * @param {string} jdText
 * @returns {ReturnType<typeof readAmounts>}
 */
function postedPay(jdText) {
  let labelled = false;
  let end = 0;
  const amounts = readAmounts(jdText).filter((a) => !Number.isNaN(a.value));
  const other = amounts.map((a) => OTHER_MONEY_BEFORE.test(jdText.slice(Math.max(0, a.index - 60), a.index))
    || OTHER_MONEY_AFTER.test(withoutPeriod(jdText.slice(a.end, a.end + 60))));
  // A figure whose only mark is a "k", when it counts something. Both ends of a range share the word behind it.
  const counts = amounts.map((a) => {
    // The match itself can end with a blank or the line break.
    const end = a.index + jdText.slice(a.index, a.end).trimEnd().length;
    return a.money && !a.currencies && !endsBarePay(jdText.slice(end, end + 60));
  });
  for (let i = amounts.length - 2; i >= 0; i--) if (amounts[i + 1].joined) counts[i] = counts[i + 1];
  return amounts.filter((a, i) => {
    const before = jdText.slice(Math.max(0, a.index - 60), a.index);
    // "Salary: from 95000 up to 120000": the label is said of both.
    labelled = (labelled && /^[^.;\n]{0,12}$/.test(jdText.slice(end, a.index))) || PAY_LABEL.test(before);
    end = a.end;
    // A small number needs its money mark: "40 hours" must not confirm "$40".
    if (!a.money && !(labelled && a.value >= 1000)) return false;
    // "401k" is the retirement plan. "Salary range: 401000 - 450000" is not.
    if (!a.currencies && (/^\s*401\s?k/i.test(jdText.slice(a.index, a.end)) || (counts[i] && !labelled))) return false;
    // "$1,500 - $2,000 sign-on bonus" is said of both ends.
    return !other[i] && !(a.joined && other[i - 1]) && !(amounts[i + 1]?.joined && other[i + 1]);
  });
}

/**
 * True when the reply gives an advertised figure that the posting prints.
 * postingStatesPay knows pay by English words and a few layouts, so it misses
 * "£31,000 - £41,000" on a line of its own or "£10.72 p/h". The reply names the
 * figure, and that figure can be looked up.
 * @param {string} text - Model reply.
 * @param {string} jdText
 * @returns {boolean}
 */
function quotesPostedPay(text, jdText) {
  const posted = postedPay(String(jdText ?? ''));
  // The posting or the reply may leave the currency or the period out. Two that differ are two amounts.
  const isPosted = ({ value, currencies, period }) => posted.some((p) => p.value === value
    && (!currencies || !p.currencies || currencies.some((c) => p.currencies.includes(c)))
    && (!period || !p.period || period === p.period));
  return [...text.matchAll(ADVERTISED_PAY)].some(([, rest]) => {
    const [low, high] = readAmounts(rest);
    if (!low || NOT_STATED.test(rest.slice(0, low.index))) return false;
    return isPosted(low) && (!high?.joined || isPosted(high));
  });
}

function scoreFromTrackerCell(raw) {
  const parsed = /^(\d+(?:\.\d+)?)\/5$/.exec(normalizedTrackerScore(raw));
  return parsed ? Number(parsed[1]) : null;
}

/**
 * @param {string} text
 * @returns {number | null}
 */
export function readGlobalScore(text) {
  const body = String(text ?? '');
  const labels = [
    /^SCORE:[ \t]*(.+)$/gim,
    /^\*\*Score:\*\*[ \t]*(.+)$/gm,
    /^score:[ \t]*["']?(.+?)["']?[ \t]*$/gm,
  ];
  for (const label of labels) {
    for (const line of body.matchAll(label)) {
      const score = scoreFromTrackerCell(line[1]);
      if (score != null) return score;
    }
  }
  return null;
}

/**
 * @param {string} text
 * @returns {boolean}
 */
export function reportHasHardStop(text) {
  const listed = String(text ?? '').match(/hard_stops:\s*\n((?:[ \t]+-[ \t]*\S[^\n]*\n?)*)/);
  if (listed && listed[1].trim()) return true;
  const inline = String(text ?? '').match(/hard_stops:\s*\[([^\]]*)\]/);
  return Boolean(inline && inline[1].trim());
}

/**
 * @param {string} text
 * @returns {boolean}
 */
export function reportIsSuspicious(text) {
  const body = String(text ?? '');
  return /legitimacy_tier:\s*["']?Suspicious["']?/i.test(body)
    || /^LEGITIMACY:\s*Suspicious\s*$/im.test(body)
    || /^\*\*Legitimacy:\*\*\s*Suspicious\s*$/im.test(body);
}

function isTrainingPayLine(line) {
  if (TRAINING_PAY_PHRASE.test(line) || TRAINING_NEAR_PAY_WORD.test(line)) return true;
  return TRAINING_NEAR_ESTIMATE.test(line) && (PAY_TOPIC.test(line) || MONEY_FIGURE.test(line));
}

function setYaml(text, key, value) {
  // Indent keeps a prose line such as "Compensation: Medium" from winning.
  // Horizontal space after the colon cannot cross into the next line.
  const pattern = new RegExp(`(^[\\t ]+${key}:[\\t ]*)${YAML_VALUE.source}`, 'm');
  return text.replace(pattern, `$1"${value}"`);
}

function stripTrainingDataPay(text) {
  return text.split('\n').filter((line) => !isTrainingPayLine(line)).join('\n');
}

function isCvEvidenceRow(line) {
  return line.split('|').some((cell) => cell.trim() === 'CV');
}

function isInventedCompLine(line) {
  if (line.includes(COMP_SCORE_FLAG) || line.includes(UNKNOWN_COMP_SENTENCE)) return false;
  if (isCvEvidenceRow(line)) return false;
  if (INVENTED_PAY.test(line)) return true;
  if (KNOWLEDGE_GUESS.test(line) && (PAY_TOPIC.test(line) || MONEY_FIGURE.test(line))) return true;
  return MONEY_FIGURE.test(line) && PAY_LINE.test(line);
}

function stripInventedPay(text) {
  return text.split('\n').filter((line) => !isInventedCompLine(line)).join('\n');
}

function insertUnknownComp(text) {
  if (text.includes(UNKNOWN_COMP_SENTENCE)) return text;
  const marker = '---SCORE_SUMMARY---';
  const at = text.indexOf(marker);
  if (at >= 0) return `${text.slice(0, at).trimEnd()}\n\n${UNKNOWN_COMP_SENTENCE}\n\n${text.slice(at)}`;
  return `${text.trimEnd()}\n\n${UNKNOWN_COMP_SENTENCE}\n`;
}

function sentences(line) {
  return line.split(/(?<=\.)\s+/);
}

function sentenceMovesScore(sentence) {
  if (NEGATED_SCORE_IMPACT.test(sentence)) return false;
  return new RegExp(COMP_MOVES_SCORE_SOURCE, 'i').test(sentence);
}

function compClaimMovedScore(text) {
  return text.split('\n').some((line) => {
    if (line.includes(UNKNOWN_COMP_SENTENCE) || line.includes(COMP_SCORE_FLAG)) return false;
    return sentences(line).some(sentenceMovesScore);
  });
}

function stripCompScoreClaims(text) {
  return text.split('\n').map((line) => {
    if (line.includes(UNKNOWN_COMP_SENTENCE) || line.includes(COMP_SCORE_FLAG)) return line;
    return sentences(line)
      .filter((sentence) => !sentenceMovesScore(sentence))
      .join(' ');
  }).join('\n');
}

function insertCompScoreFlag(text) {
  if (text.includes(COMP_SCORE_FLAG)) return text;
  if (text.includes(UNKNOWN_COMP_SENTENCE)) {
    return text.replace(UNKNOWN_COMP_SENTENCE, `${UNKNOWN_COMP_SENTENCE}\n\n${COMP_SCORE_FLAG}`);
  }
  return `${text.trimEnd()}\n\n${COMP_SCORE_FLAG}\n`;
}

/**
 * A culture line that admits there is no evidence must not keep a default 3.
 * A line that cites evidence, or applies an explicit penalty such as the
 * deprioritize_if_absent cap at 2/5, is left alone. The score number is not
 * rewritten, so the report says it may still include the default 3.
 * @param {string} text
 * @returns {string}
 */
export function neutralizeDefaultCulture(text) {
  const lines = String(text ?? '').split('\n');
  const index = lines.findIndex((line) => (
    /cultural signals/i.test(line)
    && line.trim() !== UNKNOWN_CULTURE_SENTENCE
    && !/^#{1,6}\s/.test(line.trim())
    && /no evidence(?!\s+of\b)|score(?:s|d)? 3 by default|default(?:s|ed)? to 3/i.test(line)
    && !/\bunknown\b/i.test(line)
    && !isCulturePenalty(line)
  ));
  if (index < 0) return text ?? '';
  lines.splice(index, 1, UNKNOWN_CULTURE_SENTENCE, '', CULTURE_SCORE_FLAG);
  return setYaml(lines.join('\n'), 'culture', 'unknown');
}

/**
 * Point final_decision, the header Decision line, and the lead call at the
 * band for the written score. The score number is not rewritten.
 * @param {string} text
 * @returns {string}
 */
export function alignDecisionToScore(text) {
  // recommendationFor returns null when the score did not parse, hard stop
  // included. The stop still forces Skip. A missing score with no stop stays
  // as written.
  const decision = reportHasHardStop(text)
    ? 'Skip'
    : recommendationFor(readGlobalScore(text), { suspicious: reportIsSuspicious(text) });
  if (!decision) return text;
  const withYaml = text.replace(
    new RegExp(`(final_decision:\\s*)["']?(?:${DECISION})["']?`, 'i'),
    `$1"${decision}"`,
  );
  const withHeader = withYaml.replace(
    /^\*\*([^*]+):\*\*\s*(\S.*?)\s*$/gm,
    (full, label, value) => {
      if (!DECISION_LABELS.has(label)) return full;
      const mapped = mappedCall(value, decision);
      if (!mapped || mapped === value) return full;
      return `**${label}:** ${mapped}`;
    },
  );
  return withHeader.replace(
    /^(## [^\n]*\(lead\)[^\n]*\n)((?:(?!^## )[\s\S])*)/m,
    (full, heading, body) => {
      const bold = body.match(/^\*\*([^*]+)\.\*\*/m);
      if (!bold) return full;
      const mapped = mappedCall(bold[1], decision);
      if (mapped == null) {
        if (body.includes(UNMAPPED_LEAD_FLAG)) return full;
        return `${heading}${UNMAPPED_LEAD_FLAG}\n\n${body}`;
      }
      if (mapped === bold[1]) return full;
      return heading + body.replace(bold[0], `**${mapped}.**`);
    },
  );
}

/**
 * @param {string} text - Model reply, including the SCORE_SUMMARY block.
 * @param {string} jdText - The posting the model was given.
 * @returns {string}
 */
export function normalizeEvaluationText(text, jdText) {
  if (typeof text !== 'string' || text.length === 0) return text ?? '';
  let next = stripTrainingDataPay(text);
  if (!postingStatesPay(jdText) && !quotesPostedPay(next, jdText)) {
    const movedScore = compClaimMovedScore(next);
    next = stripInventedPay(next);
    next = stripCompScoreClaims(next);
    next = setYaml(next, 'compensation', 'unknown');
    next = insertUnknownComp(next);
    if (movedScore) next = insertCompScoreFlag(next);
  }
  next = neutralizeDefaultCulture(next);
  return alignDecisionToScore(next);
}
