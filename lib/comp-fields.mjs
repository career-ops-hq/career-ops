/**
 * comp-fields.mjs — structured pay range for a scored offer.
 *
 * Every report's `## Machine Summary` YAML fence carries six comp_* keys
 * (schema in batch/batch-prompt.md). This module is the one place that
 * validates them, parses a free-text pay range into them deterministically
 * (no LLM), and writes them back into a Machine Summary fence.
 *
 * Consumer: tracker.mjs (applications.db columns).
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compensationPeriod, withoutReviewTiming } from '../providers/_salary-text.mjs';
import { loadYaml } from './yaml-document.mjs';
import { getProfilePath } from '../path-resolver.mjs';
import { loadMachineSummary } from './machine-summary.mjs';
import { machineSummaryFence } from './machine-summary-section.mjs';


export const COMP_FIELDS = [
  'comp_min', 'comp_max', 'comp_currency', 'comp_period',
  'comp_type', 'comp_source',
];
export const COMP_PERIODS = ['year', 'hour'];
const ANNUALISED_PERIODS = ['day', 'week', 'month'];
export const COMP_TYPES = ['base', 'total', 'ote'];
export const COMP_SOURCES = ['jd_stated', 'jd_transparency_law', 'estimate', 'none'];

/**
 * Pay is only what the posting states. A market or model `estimate` is not
 * pay data: it is read as `none` everywhere, never shown, scored or counted.
 * `estimate` stays in COMP_SOURCES only so older reports that carry it still
 * validate and can be cleared.
 */
export const ESTIMATE_SOURCE = 'estimate';

/**
 * comp_source values that mean the posting itself states the pay. Pay-
 * transparency laws (CO, CA, WA, NY, IL, MN, MD, NJ, VT, MA, HI, DC, ...)
 * make a posted range the norm, so both values are one thing to every
 * consumer: the primary figure, labelled "posted (pay-transparency)", never
 * discounted and never replaced by a market estimate. The split is kept only
 * so reports scored before this stay valid.
 */
export const POSTED_SOURCES = ['jd_stated', 'jd_transparency_law'];
export const isPosted = (source) => POSTED_SOURCES.includes(source);
export const SOURCE_LABELS = Object.freeze({
  jd_stated: 'posted (pay-transparency)',
  jd_transparency_law: 'posted (pay-transparency)',
  estimate: 'not posted',
  none: 'not posted',
});

const ISO_CURRENCIES = ['USD', 'CAD', 'EUR', 'GBP', 'AUD', 'NZD', 'CHF', 'SGD', 'INR',
  'PLN', 'SEK', 'NOK', 'DKK', 'JPY', 'MXN', 'BRL', 'HKD', 'ZAR', 'AED', 'ILS', 'HUF'];
const ISO_RE = new RegExp(`\\b(?:${ISO_CURRENCIES.join('|')})\\b`);
const ISO_STRIP_RE = new RegExp(`\\b(?:${ISO_CURRENCIES.join('|')})\\b[ \\t]*`, 'g');

// ── Validation ─────────────────────────────────────────────────────

function num(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v !== 'number' && typeof v !== 'string') return null;
  const n = typeof v === 'number' ? v : Number(v.replace(/[,$\s]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
}

function oneOf(v, allowed) {
  if (typeof v !== 'string') return null;
  const s = v.trim().toLowerCase();
  return allowed.includes(s) ? s : null;
}

/**
 * Validate the comp_* keys of a Machine Summary object. Returns all six keys
 * (invalid values become null), or null when the summary carries no comp_source
 * (a report scored before these fields existed and not yet backfilled).
 */
export function normalizeCompFields(ms) {
  if (!ms || typeof ms !== 'object') return null;
  const raw = oneOf(ms.comp_source, COMP_SOURCES);
  if (!raw) return null;
  const source = raw === ESTIMATE_SOURCE ? 'none' : raw;
  let min = num(ms.comp_min);
  let max = num(ms.comp_max);
  if (min !== null && max !== null && min > max) [min, max] = [max, min];
  const cur = typeof ms.comp_currency === 'string' ? ms.comp_currency.trim().toUpperCase() : null;
  const out = {
    comp_min: min,
    comp_max: max,
    comp_currency: cur && /^[A-Z]{3}$/.test(cur) ? cur : null,
    comp_period: oneOf(ms.comp_period, COMP_PERIODS),
    comp_type: oneOf(ms.comp_type, COMP_TYPES),
    comp_source: source,
  };
  if (source === 'none') {
    for (const k of COMP_FIELDS) if (k !== 'comp_source') out[k] = null;
  }
  return out;
}

/** The unit of annualised ATS pay, when the summary records it separately. */
export function compOriginalPeriod(ms) {
  return isPosted(ms?.comp_source) && ms.comp_period === 'year'
    ? oneOf(ms.comp_period_original, ANNUALISED_PERIODS)
    : null;
}

// ── Free-text range parser ─────────────────────────────────────────

// "£9.97p/h" is £9.97 per hour: the figure ends where "p/h" starts.
const AMT = String.raw`(?:(?:[A-Z]{1,2})?\$|€|£|₹|¥|zł|Ft)?\s?\d[\d,]*(?:\.\d+)?\s?[kK]?(?:\b|(?=p\/h\b))`;
export const RANGE_SRC = String.raw`(${AMT})\s*(?:-|[Aa]nd\s+up\s+to|[Tt][Oo]|[Aa]nd)\s*(${AMT})`;
const RANGE_RE = new RegExp(RANGE_SRC, 'g');
const SINGLE_RE = new RegExp(AMT, 'g');

const LOCAL_CURRENCY_SRC = String.raw`(?:\b(?:${ISO_CURRENCIES.join('|')})\b|\beuros?\b|(?:[A-Z]{1,2})?\$|€|£|₹|¥|zł|Ft)`;
const LOCAL_AMOUNT_SRC = String.raw`(?:${LOCAL_CURRENCY_SRC}[^\S\r\n]*)?\d(?:[\d,.'’]*\d)?(?:[^\S\r\n]*k\b)?(?:[^\S\r\n]*${LOCAL_CURRENCY_SRC})?(?![\p{L}\d]|[.,]\d)`;
const LOCAL_RANGE_RE = new RegExp(
  String.raw`(?<![\p{L}\d.,])(?:(zwischen|entre|tra|fra|de|van)[^\S\r\n]+)?(${LOCAL_AMOUNT_SRC})[^\S\r\n]+(bis|und|à|a|et|y|e|tot)[^\S\r\n]+(${LOCAL_AMOUNT_SRC})`,
  'giu',
);
const LOCAL_CONJUNCTION_PREFIX = { und: ['zwischen'], et: ['entre'], y: ['entre'], e: ['tra', 'fra'] };
const TRAILING_CURRENCY_RE = new RegExp(String.raw`^\s*${LOCAL_CURRENCY_SRC}`, 'u');
const LEADING_CURRENCY_RE = new RegExp(String.raw`${LOCAL_CURRENCY_SRC}\s*$`, 'u');
const CURRENCY_LABEL_RE = new RegExp(String.raw`\b(${ISO_CURRENCIES.join('|')})(?:[^\S\r\n]*\([^()\r\n]*\))?(?:[^\S\r\n]*:|[^\S\r\n]+[Ii][Ss])\s*$`);

/** Working hours per year used to annualise an hourly figure (40 h x 52 weeks). */
export const HOURS_PER_YEAR = 2080;
const DAYS_PER_YEAR = 260;

/**
 * Rewrite the number notation most of Europe writes into the plain form the
 * parser reads.
 *
 * "45.000" and "120’000" are thousands, not a decimal point: a dot or an
 * apostrophe between digit groups of exactly three is a separator. "1234,56"
 * is a decimal comma, taken only when one or two digits follow and the number
 * carries no other comma, which keeps both a US "45,000" and India's
 * "12,00,000" intact. "45000 €" puts the currency symbol before the figure,
 * the way the amount pattern expects it.
 *
 * A comma reaches the conversion even with no other notation around it: a
 * posting that writes "1234,56 euros per month" carries no symbol and no dot,
 * and skipping it left the comma to be read as a thousands separator.
 *
 * Without this, "€45.000 - 60.000" read as 45 to 60 with no period word and
 * was stored as an hourly rate, and "€45.000 - €60.000 per year" was dropped
 * to no pay at all.
 *
 * A number that already groups with commas is written the US way, where the dot
 * is the decimal point however many digits follow it: "$1,250.500" is 1250.5,
 * not 1,250,500, so the dot rewrite skips a run that carries comma grouping and
 * ends in a dot.
 *
 * A period or comma that closes a sentence is punctuation, not a separator: it
 * ends the figure, so "€60.000,00." is still 60.000,00 and keeps converting.
 */
export function normalizeEuropeanAmounts(text) {
  if (!/[.'’€£zł,]/.test(text)) return text;
  let out = text;
  const thousands = /(\d)[.’'](?=\d{3}(?!\d))/g;
  for (let pass = 0; pass < 4; pass++) {
    const next = out.replace(thousands, (match, digit, offset) => {
      const start = out.slice(0, offset).match(/[\d.,]*$/)[0];
      const end = out.slice(offset + match.length).match(/^[\d.,]*/)[0];
      // A separator joins two digit groups, so one that trails the run ("€60.000,00.")
      // closes the sentence instead and must not be read as the decimal point.
      const run = (start + match + end).replace(/[.,]+$/, '');
      const lastSeparator = Math.max(run.lastIndexOf(','), run.lastIndexOf('.'));
      return lastSeparator > -1 && run[lastSeparator] === '.' && run.includes(',') ? match : digit;
    });
    if (next === out) break;
    out = next;
  }
  // The decimal comma is taken only when no further group follows it. A comma
  // that ends a sentence is punctuation, not a following group, so the figure
  // before it still converts ("€60.000,00, before tax").
  out = out.replace(/(?<![\d,])(\d+),(\d{1,2})(?!\d)(?!,\d)/g, '$1.$2');
  // A sign written after the figure moves in front of it. A sign set straight against the
  // next figure is that figure's own, so a number before it stays apart: "London NW10
  // £22,000" is 22,000, not 1,022,000, and "£24,000 £8,000" is two figures.
  out = out.replace(/(\d[\d.,]*)\s*(€|£|zł|Ft)(?![\p{L}\d])/gu, '$2$1');
  return out;
}

// The word names a currency only where it qualifies a figure: "45.000 - 60.000
// euros", "1234,56 euros", "45k - 60k euros". A regional term ("Euro-zone
// teams", "founded 2015 in euro-zone") qualifies nothing and must not make a
// bare number read as money.
const EURO_AMOUNT_RE = /\d[\d.,]*\s*[kK]?\s*euros?\b|\beuros?\s*\d/i;
// The word qualifies the figure it sits next to, not every number in the text:
// in "45k - 60k euros per year (2025-2026 pay band)" only the 60k is a euro
// amount, and a text-wide flag let the date range through as money.
// The figure has to end in a digit: a sentence-ending period ("euros 60.000.")
// is punctuation, not part of the amount, and keeping it in the set left the
// figure unqualified and the posting with no pay at all.
const EURO_FIGURE_RE = /(?<![\d.,])(\d(?:[\d.,]*\d)?\s?[kK]?)\s*euros?\b|\beuros?\s*(\d(?:[\d.,]*\d)?\s?[kK]?)/gi;
function euroFigures(text) {
  const figures = new Set();
  for (const m of text.matchAll(EURO_FIGURE_RE)) {
    const figure = (m[1] ?? m[2] ?? '').replace(/\s+/g, '');
    if (figure) figures.add(figure);
  }
  return figures;
}

const PERIODS = [
  { period: 'hour', re: /\/\s*h(?:ou)?r\b|per hour|hourly|an hour/i, scale: 1 },
  { period: 'day', re: /\/\s*day\b|per day|daily rate|\bdaily\b/i, scale: DAYS_PER_YEAR },
  { period: 'week', re: /\/\s*w(?:ee)?k\b|per week|\bweekly\b/i, scale: 52 },
  { period: 'month', re: /\/\s*mo(?:nth)?\b|per month|monthly|a month/i, scale: 12 },
];
const YEAR_PERIOD = { period: 'year', re: /\/\s*(?:yr|year)\b|per (?:year|annum)|annual(?:ly)?\b|yearly/i, scale: 1 };
const PAYMENT_FREQUENCY_RE = /\b(?:paid|payable|disbursed|(?:with\s+)?(?:hourly|daily|weekly|monthly|annual|yearly)\s+payments?)\b/i;

// The period stated first is the one attached to the amounts; a later word
// ("per year, paid monthly") describes the payroll, not the figure.
function detectPeriod(text) {
  text = withoutReviewTiming(text)
    .replace(/\b(?:hourly|daily|weekly|monthly|yearly)\s+reviews?\b/gi, ' ')
    .replace(SCHEDULE_RE, ' ');
  const payment = PAYMENT_FREQUENCY_RE.exec(text);
  return (payment && statedPeriod(text.slice(0, payment.index))) || statedPeriod(text);
}

function statedPeriod(text) {
  let best = null;
  for (const p of [...PERIODS, YEAR_PERIOD]) {
    const m = p.re.exec(text);
    if (m && (!best || m.index < best.index)) best = { index: m.index, p };
  }
  return best?.p ?? localPeriod(text);
}

// advertised_comp is copied verbatim from the JD, so its period word can be
// Portuguese, Spanish, German or French ("R$ 8.000 por mês", "4.000 € pro
// Monat"). The provider reader already knows those words; with no English
// one, its answer is the period, so a monthly band is not stored as a yearly one.
const LOCAL_PERIODS = { hourly: 'hour', daily: 'day', weekly: 'week', monthly: 'month', annual: 'year' };
// A work schedule ("35h/Woche", "40 hours a week", "3 days a week", "zwei Tage
// pro Woche", "3 jours par semaine") names a working time, not the period the
// figure is paid for: an hours or days word, then a calendar period. Any other
// word after it is the pay unit's own context ("par jour par personne").
const SCHEDULE_RE = /(?:\d\s*h|\b(?:hours?|hrs?|std\.?|stunden|uur|heures?|horas?|days?|tage?n?|dag(?:en)?|jours?|d[ií]as?))\s*(?:\/|\b(?:an?|per|pro|par|por|je)\b)\s*(?:(?:the|la|le|el|il|der|die|das|de|het)\s+)?(?:weeks?|wk|days?|months?|years?|woche|tag|monat|jahr|semaine|jour|mois|an|ann[ée]e|semana|d[ií]a|mes|m[êe]s|a[ñn]o|ano|dag|maand|jaar|settimana|giorno|mese|anno)(?![\p{L}\p{N}])/giu;
// These loose period phrases describe pay only right after a figure ("$1,000
// a week", "$200+ a day"); "in the office twice a week" is a schedule too.
const LOOSE_PERIOD_RE = /\ba\s+(?:week|day|year|yr)\b/gi;
const FIGURE_END_RE = /\d[kK]?\+?\s*(?:(?:[A-Z]{3}|[$€£¥₹])\s*)?$/;
function localPeriod(text) {
  const pay = text
    .replace(LOOSE_PERIOD_RE, (m, at, s) => (FIGURE_END_RE.test(s.slice(Math.max(0, at - 12), at)) ? m : ' '));
  const period = LOCAL_PERIODS[firstPeriod(pay)];
  return period ? [...PERIODS, YEAR_PERIOD].find((p) => p.period === period) : null;
}

// compensationPeriod ranks the periods (weekly before hourly), so "€80 pro
// Stunde, wöchentlich ausgezahlt" read as weekly pay. The English PERIODS take
// the first one written, and so does this: the shortest run of whole words from
// the start that names a period. A review phrase is blanked across the whole
// text first ("annuale revisione" is review timing, but "annuale" alone is a
// period), so once a prefix names a period every longer prefix does too, and a
// binary search over the word ends finds it.
function firstPeriod(raw) {
  const text = withoutReviewTiming(raw);
  if (!compensationPeriod(text)) return null;
  const ends = [...text.matchAll(/\S(?=\s|$)/g)].map((m) => m.index + 1);
  let lo = 0;
  let hi = ends.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (compensationPeriod(text.slice(0, ends[mid]))) hi = mid;
    else lo = mid + 1;
  }
  return compensationPeriod(text.slice(0, ends[lo]));
}

/** Text that names pay without a figure: "DOE", "competitive", "commensurate with experience". */
export const DOE_RE = /\bDOE\b|\bD\.O\.E\.?|depend(?:s|ing|ent)? (?:up)?on (?:experience|qualifications)|commensurate|\bcompetitive\b|\bnegotiable\b|\bTBD\b|market[- ]rate/i;
const PERIOD_WORDS_RE = /\s*(?:\/\s*(?:h(?:ou)?r|yr|year|mo(?:nth)?|w(?:ee)?k|day)\b|\b(?:per (?:hour|year|annum|month|week|day)|an hour|hourly|annually|annual|monthly|weekly|daily)\b)/gi;
const RANGE_BOUNDARY_RE = /[();\n,]|\b(?:and|or)\b/gi;
const TRAILING_PAY_PERIOD_RE = new RegExp(
  String.raw`^\s*(?:${PAYMENT_FREQUENCY_RE.source}|(?:per|pro|par|por)\s+|/|(?:hourly|daily|weekly|monthly|annually|yearly)\s*(?=$|[,;]|\b(?:and|or)\b))`,
  'i',
);
const TIME_COUNTER_BEFORE_RE = /\b(?:days?|weeks?|months?|years?)\s*$/i;
const TIME_COUNTER_AFTER_RE = /^\s*(?:days?|weeks?|months?|years?)\b/i;

// Completed parentheticals qualify a range. Only separators outside them
// divide the text between two ranges into a trailing and a leading clause.
function* rangeBoundaries(gap, betweenRanges) {
  const opening = [];
  for (const boundary of gap.matchAll(RANGE_BOUNDARY_RE)) {
    if (boundary[0] === '(') {
      opening.push(boundary);
      continue;
    }
    if (boundary[0] === ')' && opening.length) {
      opening.pop();
      continue;
    }
    if (opening.length) continue;
    // A comma can introduce the preceding range's unit or payment frequency.
    if (boundary[0] === ',' && TRAILING_PAY_PERIOD_RE.test(gap.slice(boundary.index + 1))) continue;
    if (betweenRanges || /[);\n]/.test(boundary[0])) yield boundary;
  }
  // An unmatched opening can be the start of the next range's qualifier.
  if (opening.length) yield opening[0];
}

function withoutReviewQualifiers(text) {
  return text.replace(/\([^()]*\breviews?\b[^()]*\)/gi, (qualifier) =>
    qualifier.replace(/[^,;()]*\breviews?\b[^,;()]*(?:[,;]\s*then\b[^,;()]*)?/gi, (reviewClause) =>
      /^(.*?)\b(?:with|including)\b[^,;]*\breviews?\b/i.exec(reviewClause)?.[1] ?? ' '));
}

// Read each range in the original text so ISO currency and period markers
// removed for amount matching still inform compatibility and annualisation.
function rangeContexts(text, ranges) {
  const ordered = [...ranges].sort((a, b) => a.match.index - b.match.index);
  let previousEnd = 0;
  let previousBoundary = 0;
  return ordered.map((range, index) => {
    const { match } = range;
    const start = match.index;
    const end = start + match[0].length;
    const next = ordered[index + 1]?.match.index ?? text.length;
    const trailing = text.slice(end, next);
    const boundaries = [...rangeBoundaries(trailing, index + 1 < ordered.length)];
    const first = boundaries[0];
    const last = boundaries.at(-1);
    const after = trailing.slice(0, first?.index);
    const before = text.slice(previousEnd, start);
    const lead = text.slice(index ? previousBoundary : 0, start);
    previousEnd = end;
    previousBoundary = last ? end + last.index + last[0].length : next;

    const prefix = LEADING_CURRENCY_RE.exec(before)?.[0] ?? '';
    const suffix = TRAILING_CURRENCY_RE.exec(after)?.[0] ?? '';
    const span = text.slice(start, end);
    const currency = detectCurrency(prefix + span, { defaultDollar: false })
      ?? detectCurrency(suffix, { defaultDollar: false })
      ?? CURRENCY_LABEL_RE.exec(before)?.[1]
      ?? detectCurrency(prefix + span)
      ?? detectCurrency(suffix);
    const { salaryClause, sharedPayLabel } = salaryLead(lead, span);
    const unit = detectPeriod(withoutReviewQualifiers(sharedPayLabel + salaryClause + span + after));
    return { ...range, currency, unit };
  });
}

function scaledBand({ lower, upper }, unit, hourly = unit?.period === 'hour') {
  const scale = unit?.scale ?? 1;
  // "$180-240K": the K on the upper bound applies to a bare lower bound.
  const lo = upper.k && !lower.k && lower.n < 1000 ? lower.n * 1000 : lower.n;
  const hi = upper.n;
  // A daily or weekly figure is small; judge it before annualising.
  if ((unit?.period === 'day' || unit?.period === 'week') && lo < 50) return null;
  if (lo * scale < (hourly ? 5 : 1000) || hi < lo) return null;
  return [lo * scale, hi * scale];
}

const UP_TO_RE = /\bup to\b|\bmax(?:imum)?\b|\bas (?:high|much) as\b|\bno more than\b/i;
const FLOOR_ONLY_RE = /\bstarting (?:at|from)\b|\bfrom\b|\bat least\b|\bminimum\b|\bmin\.?\b|\d\s?[kK]?\s*\+/i;

function parseAmount(tok) {
  const m = /(\d[\d,]*(?:\.\d+)?)\s?([kK])?/.exec(tok);
  if (!m) return null;
  const n = parseFloat(m[1].replace(/,/g, ''));
  if (!Number.isFinite(n)) return null;
  return { n: m[2] ? n * 1000 : n, k: Boolean(m[2]), money: /[$€£₹¥]|zł|Ft/.test(tok) };
}

function detectCurrency(text, { defaultDollar = true } = {}) {
  for (const code of ISO_CURRENCIES) if (new RegExp(`\\b${code}\\b`).test(text)) return code;
  if (/\b(?:C|CA|CAD)\$/.test(text)) return 'CAD';
  if (/\bA\$/.test(text)) return 'AUD';
  if (/\bNZ\$/.test(text)) return 'NZD';
  if (/\bS\$/.test(text)) return 'SGD';
  if (/\bHK\$/.test(text)) return 'HKD';
  if (/\bR\$/.test(text)) return 'BRL';
  if (/€/.test(text)) return 'EUR';
  if (/£/.test(text)) return 'GBP';
  if (/₹/.test(text)) return 'INR';
  if (/zł/.test(text)) return 'PLN';
  if (/\bFt\s?\d/.test(text)) return 'HUF';
  if (/¥/.test(text)) return 'JPY';
  if (/\bUS\$/.test(text)) return 'USD';
  if (defaultDollar && /\$/.test(text)) return 'USD';
  // The word, not the code: "45.000 - 60.000 euros" is how a Spanish or German
  // posting states the currency when it carries no symbol. It comes after the
  // symbols so an explicit one wins: "$150,000 ... Euro-zone teams" is USD.
  if (EURO_AMOUNT_RE.test(text)) return 'EUR';
  return null;
}

function* localRanges(text) {
  for (const match of text.matchAll(LOCAL_RANGE_RE)) {
    const [, prefix = '', first, connector, second] = match;
    const joiner = connector.toLowerCase();
    const rangeStart = prefix.toLowerCase();
    const lower = parseAmount(normalizeEuropeanAmounts(first));
    const upper = parseAmount(normalizeEuropeanAmounts(second));
    if (!lower || !upper) continue;
    const lowerCurrency = detectCurrency(first);
    const upperCurrency = detectCurrency(second);
    if (lowerCurrency && upperCurrency && lowerCurrency !== upperCurrency) continue;
    lower.money ||= Boolean(lowerCurrency);
    upper.money ||= Boolean(upperCurrency);
    if (!(lower.money || upper.money || lower.k || upper.k)) continue;

    // A bare conjunction can list unrelated figures. The paired range words
    // ("zwischen … und", "entre … et/y", "tra … e") identify the bounds.
    const prefixes = LOCAL_CONJUNCTION_PREFIX[joiner];
    if (prefixes && !prefixes.includes(rangeStart)) continue;
    if (joiner === 'a' && rangeStart !== 'de' && !(lower.money || lower.k || lower.n >= 1000)) continue;
    if (joiner === 'a' && /^\s*[- ]?\s*(?:hours?|hrs?|h)\b/i.test(text.slice(match.index + match[0].length))) continue;
    yield { match, lower, upper };
  }
}

function detectType(text) {
  if (/\bOTE\b|on[- ]target earnings/i.test(text) && !/\bbase (?:salary|pay)?\s*(?:range|of|is|:)/i.test(text)) return 'ote';
  // The basis stated first is the one attached to the amount; a later
  // component word ("including base and equity") only describes its parts.
  const base = /\bbase\b/i.exec(text);
  const total = /\btotal[- ](?:comp|compensation|pay|cash|package)\b|\bTC\b|all[- ]in/i.exec(text);
  if (total && (!base || total.index < base.index)) return 'total';
  return 'base';
}

/**
 * Share of an OTE that is fixed base, when the text states the split:
 * "60% base / 40% commission", "base 70%", "50/50 split". Null otherwise.
 */
export function baseShare(text) {
  if (!text || typeof text !== 'string') return null;
  const pct = /(?<![\d.])(\d{2}(?:\.\d+)?)\s*%\s*base\b|\bbase\b[^\d%]{0,12}(?<![\d.])(\d{2}(?:\.\d+)?)\s*%/i.exec(text);
  if (pct) {
    const n = Number(pct[1] ?? pct[2]);
    return n > 0 && n < 100 ? n / 100 : null;
  }
  const split = /\b(\d{2})\s*\/\s*(\d{2})\b(?=[^.\n]{0,30}\b(?:split|base|commission)\b)/i.exec(text);
  if (split && Number(split[1]) + Number(split[2]) === 100) return Number(split[1]) / 100;
  return null;
}

/**
 * Parse one pay-range string into numbers. Deterministic, no LLM.
 *
 * Daily, weekly and monthly figures are annualised (x260, x52, x12) and
 * reported as period "year"; an hourly figure stays hourly. Multiple bands
 * (per-state ranges) collapse to the widest min/max. A single figure behind
 * "up to" is a ceiling only (min null, upTo); one behind "from"/"starting
 * at"/"+" is a floor only (max null, floorOnly).
 *
 * `bareAmounts` reads a bare number as money (an ATS field's own figures);
 * report prose keeps the stricter rule.
 *
 * @returns {{min:number|null,max:number|null,currency:string|null,period:string,periodOriginal:string|null,type:string,bands:number,single:boolean,upTo:boolean,floorOnly:boolean,baseShare:number|null}|null}
 */
export function parseCompText(raw, { bareAmounts = false } = {}) {
  if (!raw || typeof raw !== 'string') return null;
  // "401(k)" is a benefit, not a figure in thousands.
  const text = normalizeEuropeanAmounts(raw.replace(/\b401\s?\(?k\)?/gi, 'retirement plan')
    .replace(/[\u2012-\u2015\u2212]/g, '-').replace(/[\u00a0\u202f]/g, ' '));
  // "150,000 - 200,000 USD": an ISO code marks bare numbers as money.
  // A currency word ("45.000 - 60.000 euros") marks the figures as money the
  // way an ISO code does; the currency itself is read by detectCurrency.
  const isoCode = bareAmounts || ISO_RE.test(text);
  const euroAmounts = euroFigures(text);
  const isEuroAmount = (token) => euroAmounts.has(String(token).replace(/\s+/g, ''));
  // Amounts only: drop ISO codes ("USD 101,120 - USD 139,040") and period words
  // ("$17.25 hourly - $28 hourly") so they cannot sit between two bounds.
  const blank = (word) => ' '.repeat(word.length);
  const amounts = text.replace(ISO_STRIP_RE, blank).replace(PERIOD_WORDS_RE, blank);
  const ranges = [...amounts.matchAll(RANGE_RE)].map((match) => ({
    match, lower: parseAmount(match[1]), upper: parseAmount(match[2]),
    marked: isoCode || isEuroAmount(match[1]) || isEuroAmount(match[2]),
  })).filter(({ lower, upper, marked }) =>
    lower && upper && (lower.money || upper.money || lower.k || upper.k || marked));
  for (const range of localRanges(text)) ranges.push(range);
  // A currency code elsewhere in the string can admit a date or time counter.
  // A counter needs a currency or scale of its own to qualify as pay.
  const payRanges = ranges.filter(({ match, lower, upper }) => {
    const before = text.slice(0, match.index);
    const after = text.slice(match.index + match[0].length);
    return lower.money || upper.money || lower.k || upper.k
      || LEADING_CURRENCY_RE.test(before) || TRAILING_CURRENCY_RE.test(after)
      || !(TIME_COUNTER_BEFORE_RE.test(before) || TIME_COUNTER_AFTER_RE.test(after));
  });
  const contextualRanges = rangeContexts(text, payRanges);
  // Only a viable pay range may supply the shared unit. A range such as
  // "months 1 to 2" can be picked up when an ISO code appears elsewhere.
  const explicitUnits = new Map(contextualRanges
    .filter((range) => range.unit && scaledBand(range, range.unit))
    .map(({ unit }) => [unit.period, unit]));
  if (explicitUnits.size > 1) return null;
  const unit = explicitUnits.values().next().value;
  let hourly = unit?.period === 'hour';
  // "$30.00-$35.00" with no period stated is an hourly rate.
  let periodInferred = false;
  if (!unit) {
    periodInferred = contextualRanges.some(({ unit: ownUnit, lower: a, upper: b }) =>
      !ownUnit && (a.money || b.money) && !a.k && !b.k && a.n >= 7 && b.n <= 500 && a.n <= b.n);
    hourly = periodInferred;
  }

  const bands = [];
  const currencies = new Set();
  for (const range of contextualRanges) {
    const band = range.unit ? scaledBand(range, range.unit) : scaledBand(range, unit, hourly);
    if (!band) continue;
    bands.push(band);
    if (range.currency) currencies.add(range.currency);
  }
  if (currencies.size > 1) return null;

  let single = false;
  let upTo = false;
  let floorOnly = false;
  let originalUnit = unit;
  if (bands.length === 0) {
    const singleUnit = detectPeriod(text);
    originalUnit = singleUnit;
    hourly = singleUnit?.period === 'hour';
    const floor = hourly ? 5 : 1000;
    const scale = singleUnit?.scale ?? 1;
    const minRaw = singleUnit?.period === 'day' || singleUnit?.period === 'week' ? 50 : null;
    const singles = [];
    for (const m of amounts.matchAll(SINGLE_RE)) {
      const a = parseAmount(m[0]);
      if (!a || !(a.money || a.k || isoCode || isEuroAmount(m[0]))) continue;
      if (minRaw != null && a.n < minRaw) continue;
      const v = a.n * scale;
      if (v >= floor) singles.push(v);
    }
    if (singles.length !== 1) return null;
    single = true;
    if (UP_TO_RE.test(text)) {
      upTo = true;
      bands.push([null, singles[0]]);
    } else if (FLOOR_ONLY_RE.test(text)) {
      floorOnly = true;
      bands.push([singles[0], null]);
    } else {
      bands.push([singles[0], singles[0]]);
    }
  }

  const los = bands.map((b) => b[0]).filter((v) => v != null);
  const his = bands.map((b) => b[1]).filter((v) => v != null);
  return {
    min: los.length ? Math.min(...los) : null,
    max: his.length ? Math.max(...his) : null,
    currency: currencies.values().next().value ?? detectCurrency(text),
    period: hourly ? 'hour' : 'year',
    periodOriginal: originalUnit?.period ?? null,
    type: detectType(text),
    bands: bands.length,
    single,
    upTo,
    floorOnly,
    periodInferred,
    baseShare: baseShare(text),
  };
}

// ── Backfill from an existing report ───────────────────────────────

const CANDIDATE_RE = /candidate|\btarget\b|\bfloor\b|baseline|\bcurrent(?:ly)?\b|\bhis\b|\bher\b|expectation|desired|walk[- ]?away|profile\.yml|\bask\b/i;
const JD_RE = /\bJD\b|posting|posted|advertised|listed (?:range|salary|pay)|(?:pay|salary|base|compensation) range (?:is|of|for this|listed|stated)|job description|stated (?:range|salary|pay|base)|the req\b|^\W*(?:base|band|pay range|salary range)\b/i;
const JD_NEGATION_RE = /\bno (?:advertised|stated|posted|salary|pay)\b|\bno [^.\n]{0,20}JD figure|not (?:a |an |the |this )?(?:JD|from the JD|this specific)|not (?:state|disclose|list|post|advertise)|doesn'?t (?:state|list|disclose)|does not (?:state|list|disclose)|without (?:a )?(?:salary|pay)/i;
const ESTIMATE_RE = /glassdoor|levels\.fyi|levels fyi|payscale|salary\.com|comparably|builtin|built in|indeed|ziprecruiter|\bH-?1B\b|market|estimat|typical|average|median|benchmark|reported|self-reported|\bpeers?\b|comparable/i;
// Third-party pay data: outranks a JD keyword on the same line ("posting" often names another company's posting).
const THIRD_PARTY_RE = /glassdoor|levels\.fyi|payscale|salary\.com|comparably|indeed|ziprecruiter|tealhq|6figr|ladders|aggregator|websearch|web search|market (?:data|context|signal|range|band)|third[- ]party|estimat|not (?:a |an |the |this )?(?:JD|from the JD)|JD[- ]sourced|not the JD's own/i;
const CANDIDATE_AFTER_RE = /^[^.;\n]{0,25}?(?:target|floor|baseline|expectation|ask\b)/i;

const CLAUSE_BREAK_SRC = String.raw`[,;](?=\s)|\b(?:but|while|whereas|although|though|however)\b`;
// Dots in common qualifiers stay in the salary clause. A bound label needs
// a figure after it to distinguish it from the end of a sentence.
const SENTENCE_DOT_SRC = String.raw`(?<!\b(?:[Ii]ncl|[Ee]xcl|[Aa]pprox|[Ee]\.g|[Ii]\.e))\.(?!(?<=\b(?:[Mm][Ii][Nn]|[Mm][Aa][Xx])\.)[^\S\r\n]*(?:[:=][^\S\r\n]*)?(?:${LOCAL_CURRENCY_SRC}[^\S\r\n]*)?\d)`;
// Keep emphatic punctuation in the attribution scan, but let it end a pay-period clause.
const BLOCK_D_LINE_BREAK = new RegExp(String.raw`\n|(?<=;|${SENTENCE_DOT_SRC})\s+(?=[A-Z*])`);
const BLOCK_D_CLAUSE_BREAK = new RegExp(String.raw`;|(?:[!?]|${SENTENCE_DOT_SRC})(?=\s|$)`);
// Capture the separator so "monthly pay, salary range" can share its period.
const SALARY_CLAUSE_START_RE = /(\b(?:and|plus|but|as well as|in addition to)\b|,)\s+(?=(?:(?:an?|the)\s+)?(?:(?:annual|yearly|monthly|weekly|daily|hourly)\s+)?(?:base\s+)?(?:salary|pay|compensation|wages?)\b)/i;
const PERIOD_PAY_LABEL_RE = /\b(?:annual|yearly|monthly|weekly|daily|hourly)\s+(?:base\s+)?(?:salary|pay|compensation|wages?)\s*$/i;

// A payroll phrase only inherits a stated period from the same salary clause.
function salaryLead(before, range) {
  // Look past a trailing abbreviation to tell "salary min. $4,000" from a sentence end.
  let start = 0;
  for (const boundary of (before + range).matchAll(new RegExp(BLOCK_D_CLAUSE_BREAK, 'g'))) {
    if (boundary.index >= before.length) break;
    start = boundary.index + boundary[0].length;
  }
  const clauses = before.slice(start).split(SALARY_CLAUSE_START_RE);
  const shared = clauses.at(-2) === ',' ? PERIOD_PAY_LABEL_RE.exec(clauses.at(-3))?.[0] : null;
  return { salaryClause: clauses.at(-1), sharedPayLabel: shared ? shared + ' ' : '' };
}

// A benefit may carry its own range on an otherwise JD-attributed line.
const BENEFIT_LABEL_RE = /\b(?:allowances?|stipends?|bonus(?:es)?|reimbursements?)\b(?:\s+(?:range|band))?(?:\s+(?:of|is|from|between|set at))?\s*[:=]?\s*$/i;
const SALARY_BENEFIT_QUALIFIER_RE = /\b(?:salary|pay|compensation|wages?)\s+(?:incl\.?|including|inclusive of|excl\.?|excluding|exclusive of)\s+(?:[\w-]+\s+)?$/i;

function isBenefitRange(lead) {
  const benefit = BENEFIT_LABEL_RE.exec(lead);
  return Boolean(benefit && !SALARY_BENEFIT_QUALIFIER_RE.test(lead.slice(0, benefit.index)));
}

function clauseAround(line, start, end) {
  let from = 0;
  for (const b of line.slice(0, start).matchAll(new RegExp(CLAUSE_BREAK_SRC, 'gi'))) from = b.index + b[0].length;
  const next = new RegExp(CLAUSE_BREAK_SRC, 'i').exec(line.slice(end));
  return line.slice(from, next ? end + next.index : line.length);
}

function blockD(md) {
  const m = /^##\s*D\)[^\n]*\n([\s\S]*?)(?=^##\s)/m.exec(md);
  return m ? m[1] : null;
}

function stripMachineSummary(md) {
  const fence = machineSummaryFence(md);
  return fence ? md.slice(0, fence.start) + md.slice(fence.end) : md;
}

function fieldsFrom(parsed, source) {
  return {
    comp_min: parsed.min,
    comp_max: parsed.max,
    comp_currency: parsed.currency,
    comp_period: parsed.period,
    comp_type: parsed.type,
    comp_source: source,
  };
}

export const NONE_FIELDS = Object.freeze({
  comp_min: null, comp_max: null, comp_currency: null, comp_period: null,
  comp_type: null, comp_source: 'none',
});

// Same range written twice ("$207,485-$244,100" then "$207K-$244K") counts once.
function near(a, b) {
  return Math.abs(a - b) <= Math.max(a, b) * 0.01;
}

function distinct(ranges) {
  const out = [];
  for (const r of ranges) {
    const dup = out.some((o) => o.parsed.period === r.parsed.period
      && o.parsed.currency === r.parsed.currency
      && near(o.parsed.min, r.parsed.min) && near(o.parsed.max, r.parsed.max));
    if (!dup) out.push(r);
  }
  return out;
}

/**
 * Derive comp_* fields for an existing report from its own text.
 *
 * Order: an existing comp_source wins (already structured); then the Machine
 * Summary `advertised_comp` (the JD's own figure); then JD-attributed range
 * lines in Block D. Market figures never become pay: a report with only
 * those gets `none`, and a recorded `estimate` is cleared to `none`. Lines
 * about the candidate's own target/floor/current pay are ignored.
 *
 * @returns {{status:'structured'|'parsed'|'ambiguous'|'none', fields:object|null, reason:string, evidence?:string[], periodOriginal?:string}}
 */
export function compFromReport(md) {
  const ms = loadMachineSummary(md);
  const existing = normalizeCompFields(ms);
  const hadEstimate = Boolean(ms) && oneOf(ms.comp_source, COMP_SOURCES) === ESTIMATE_SOURCE;
  const adv = ms && typeof ms.advertised_comp === 'string' ? ms.advertised_comp.trim() : '';
  const advParsed = adv ? parseCompText(adv) : null;
  // A posted figure outranks a recorded `none` or `estimate`: the scorer
  // missed the posted range, it did not prove there was none.
  if (existing && (isPosted(existing.comp_source) || !advParsed)) {
    // A recorded none or estimate with no advertised_comp is no proof the JD
    // lacks a range: Block D may still state one.
    if (!isPosted(existing.comp_source) && !adv) {
      const scanned = compFromBlockD(stripMachineSummary(md));
      if (scanned.status === 'parsed') return { ...scanned, reason: `posted range in Block D replaces comp_source ${existing.comp_source}` };
    }
    // jd_transparency_law is a legacy label for the same thing as jd_stated: a posted range.
    const fields = existing.comp_source === 'jd_transparency_law' ? { ...existing, comp_source: 'jd_stated' } : existing;
    if (hadEstimate) return { status: 'structured', fields: { ...NONE_FIELDS }, relabel: true, clearedEstimate: true, reason: 'estimate cleared: no posted pay' };
    return { status: 'structured', fields, relabel: fields !== existing, reason: 'comp_source already set' };
  }

  const jdSource = 'jd_stated';

  if (adv) {
    const parsed = advParsed;
    if (parsed) {
      return {
        status: 'parsed',
        fields: fieldsFrom(parsed, jdSource),
        periodOriginal: parsed.periodOriginal ?? parsed.period,
        reason: existing ? `posted advertised_comp replaces comp_source ${existing.comp_source}` : 'advertised_comp',
        evidence: [adv],
      };
    }
    if (DOE_RE.test(adv)) return { status: 'none', fields: { ...NONE_FIELDS }, reason: 'advertised_comp names pay without a figure (DOE)', evidence: [adv] };
    return { status: 'ambiguous', fields: null, reason: 'advertised_comp not numeric', evidence: [adv] };
  }

  return compFromBlockD(stripMachineSummary(md));
}

/** Range scan over Block D (or the whole body) once the Machine Summary has no figure. */
function compFromBlockD(body) {
  const jdSource = 'jd_stated';
  const scope = blockD(body) ?? body;
  const lines = scope.split(BLOCK_D_LINE_BREAK).map((l) => l.trim()).filter(Boolean);
  const jd = [];
  const est = [];
  const other = [];
  for (const line of lines) {
    const thirdParty = THIRD_PARTY_RE.test(line);
    const jdLine = !thirdParty && JD_RE.test(line) && !JD_NEGATION_RE.test(line);
    const estLine = thirdParty || ESTIMATE_RE.test(line);
    const ranges = [...line.matchAll(RANGE_RE), ...Array.from(localRanges(line), ({ match }) => match)]
      .sort((a, b) => a.index - b.index);
    for (const m of ranges) {
      // A range right after "candidate's target" / "current baseline" is the
      // candidate's own pay, not the job's; skip just that range.
      if (CANDIDATE_RE.test(line.slice(Math.max(0, m.index - 60), m.index))) continue;
      const end = m.index + m[0].length;
      if (CANDIDATE_AFTER_RE.test(line.slice(end))) continue;
      // A schedule qualifier can contain nested parentheses and numbers.
      let depth = 0;
      let tail = line.slice(end, end + 60).replace(/[()\d]/g, (ch) => {
        if (ch === '(') depth++;
        else if (ch === ')') depth = Math.max(0, depth - 1);
        else if (depth) return ' ';
        return ch;
      }).split(BLOCK_D_CLAUSE_BREAK)[0].split(/\d/)[0];
      const before = line.slice(0, m.index);
      const { salaryClause, sharedPayLabel } = salaryLead(before, m[0]);
      const benefitLead = salaryClause.replace(LEADING_CURRENCY_RE, '');
      if (isBenefitRange(benefitLead)) continue;
      const inheritedPeriod = (detectPeriod(salaryClause) ?? detectPeriod(sharedPayLabel))?.period;
      // When the clause states the salary's period, payroll wording following
      // the range cannot override it. Direct range units can still override it.
      if (inheritedPeriod) tail = tail.split(PAYMENT_FREQUENCY_RE)[0];
      const ownPeriod = detectPeriod(withoutReviewQualifiers(m[0] + tail))?.period;
      const leadingPeriod = ownPeriod ? null : inheritedPeriod;
      const periodPrefix = { hour: 'hourly ', day: 'daily ', week: 'weekly ', month: 'monthly ', year: 'annual ' }[leadingPeriod] ?? '';
      const labeledCurrency = CURRENCY_LABEL_RE.exec(salaryClause)?.[1];
      const currencyLabel = labeledCurrency ? `${labeledCurrency}: ` : LEADING_CURRENCY_RE.exec(salaryClause)?.[0] ?? '';
      const parsed = parseCompText(periodPrefix + currencyLabel + m[0] + tail);
      if (!parsed || parsed.single) continue;
      parsed.type = detectType(line.slice(Math.max(0, m.index - 40), end + 30));
      const hit = { line, parsed };
      let kind = jdLine ? 'jd' : estLine ? 'est' : 'other';
      // A posting word elsewhere on the line does not make a benchmark clause
      // posted pay: judge the clause the range sits in.
      if (jdLine && estLine) {
        const clause = clauseAround(line, m.index, end);
        const inJd = JD_RE.test(clause) && !JD_NEGATION_RE.test(clause);
        const inEst = ESTIMATE_RE.test(clause) || THIRD_PARTY_RE.test(clause);
        kind = inJd && !inEst ? 'jd' : inEst && !inJd ? 'est' : 'other';
      }
      (kind === 'jd' ? jd : kind === 'est' ? est : other).push(hit);
    }
  }

  const jdD = distinct(jd);
  if (jdD.length === 1) {
    const p = jdD[0].parsed;
    return { status: 'parsed', fields: fieldsFrom(p, jdSource), periodOriginal: p.periodOriginal ?? p.period, reason: 'JD range in text', evidence: [jdD[0].line] };
  }
  if (jdD.length > 1) return { status: 'ambiguous', fields: null, reason: 'several JD-attributed ranges', evidence: jdD.map((h) => h.line) };

  // Market or third-party figures are not the posting's pay: no pay value.
  const restD = distinct(other);
  if (restD.length > 0) return { status: 'ambiguous', fields: null, reason: 'range with unclear attribution', evidence: restD.map((h) => h.line) };
  if (est.length > 0) return { status: 'none', fields: { ...NONE_FIELDS }, reason: 'only market figures in text; pay not posted' };

  return { status: 'none', fields: { ...NONE_FIELDS }, reason: 'no pay range in text' };
}

// ── Writing fields back into the fence ─────────────────────────────

function yamlScalar(v) {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'number') return String(Math.round(v * 100) / 100);
  return JSON.stringify(String(v));
}

/**
 * Return md with the comp_* keys set inside its Machine Summary fence.
 * Existing comp_* lines are replaced; new ones go right after
 * `advertised_comp:` (or at the end of the fence). Returns null when the
 * report has no Machine Summary fence. ATS backfill can supply the original
 * period when the stored bounds were annualised.
 */
export function writeCompFields(md, fields, { originalPeriod } = {}) {
  const fence = machineSummaryFence(md);
  if (!fence) return null;
  // An empty fence ends where its closing line starts: the block then brings
  // its own line break and takes its line ending from the opening fence line.
  const empty = fence.body === '';
  const lines = empty ? [] : fence.body.split('\n');
  // The mapping may be indented as a whole (an indented fence keeps its
  // indent on every line): match and write keys at the first key's indent.
  const pad = lines.map((l) => /^( *)[^\s#]/.exec(l)).find(Boolean)?.[1] ?? '';
  const keyed = (l, re) => l.startsWith(pad) && re.test(l.slice(pad.length));
  const kept = lines.filter((l) => !keyed(l, /^comp_(?:min|max|currency|period|period_original|type|source|confidence):/));
  const eol = (empty ? /\r\n$/.test(md.slice(0, fence.start)) : /\r(?:\n|$)/.test(fence.body)) ? '\r' : '';
  const block = COMP_FIELDS.map((k) => `${pad}${k}: ${yamlScalar(fields[k])}${eol}`);
  if (ANNUALISED_PERIODS.includes(originalPeriod) && fields.comp_period === 'year' && isPosted(fields.comp_source)) {
    block.push(`${pad}comp_period_original: ${yamlScalar(originalPeriod)}${eol}`);
  }
  const at = kept.findIndex((l) => keyed(l, /^advertised_comp:/));
  if (at === -1) kept.push(...block);
  else {
    // A folded, literal or wrapped value continues on lines indented past the
    // key (blank lines inside it included); the keys go after the last of them.
    let end = at + 1;
    for (let i = at + 1; i < kept.length; i++) {
      if (keyed(kept[i], /^[ \t]+\S/)) end = i + 1;
      else if (kept[i].trim() !== '') break;
    }
    kept.splice(end, 0, ...block);
  }
  return md.slice(0, fence.start) + kept.join('\n') + (empty ? '\n' : '') + md.slice(fence.end);
}

// ── ATS structured salary ──────────────────────────────────────────

/**
 * comp_* fields from an ATS-supplied salary string, the shape scan.mjs writes
 * into pipeline.md's compensation column ("180000-220000 USD"). The ATS field
 * is the employer's own structured figure, so it counts as a JD figure.
 * Returns null when the text carries no usable number.
 */
export function compFromAts(text) {
  const parsed = parseAtsComp(text);
  return parsed ? fieldsFrom(parsed, 'jd_stated') : null;
}

function parseAtsComp(text) {
  const raw = typeof text === 'string' ? text : '';
  // Some providers state bounds with no currency ("115000-130000"); keep them and leave the currency null.
  // The bare-number fallback applies only when the whole cell is a number or a numeric range.
  const numericCell = /^\$?\d[\d,]*(?:\.\d+)?(?:\s*[-\u2012-\u2015\u2212]\s*\$?\d[\d,]*(?:\.\d+)?)?$/.test(raw.trim());
  return parseCompText(raw) ?? (numericCell ? parseCompText(raw, { bareAmounts: true }) : null);
}

/**
 * Whether ATS fields should replace what a report already carries: only when
 * the report has no JD figure of its own (no comp_source, `none`, or a market
 * `estimate`).
 */
export function atsOutranks(existing) {
  return !existing || existing.comp_source === 'none' || existing.comp_source === 'estimate';
}

/**
 * A report with the scanner's ATS salary written into its comp_* fields, or
 * null to leave it as it is. The ATS figure is used only when the report's
 * own text states no pay: a figure the report reads as posted, or a range
 * whose attribution is unclear, is kept for a person to judge.
 * @param {string} md report markdown
 * @param {string} atsText the pipeline compensation cell ("180000-220000 USD")
 * @returns {string|null}
 */
export function applyAtsComp(md, atsText) {
  const parsed = parseAtsComp(atsText);
  if (!parsed) return null;
  const fields = fieldsFrom(parsed, 'jd_stated');
  const own = compFromReport(md);
  if (own.status === 'ambiguous' || isPosted(own.fields?.comp_source)) return null;
  // A recorded `none` hides what Block D says; keep an unclear range for a person.
  if (compFromBlockD(stripMachineSummary(md)).status === 'ambiguous') return null;
  const next = writeCompFields(md, fields, { originalPeriod: parsed.periodOriginal });
  return next === null || next === md ? null : next;
}

// ── Profile target ─────────────────────────────────────────────────
//
// Same reading of config/profile.yml `compensation` as the web's
// profileComp() (web/src/lib/comp.mjs); tests/comp-fields.test.mjs holds the
// two to the same answers.

const PROFILE_MONEY_RE = /(?:[A-Z]{0,2}\$|€|£)?\s?\d[\d,]*(?:\.\d+)?\s?[kKmM]?\b/g;

function profileTokens(text) {
  const out = [];
  for (const m of text.matchAll(PROFILE_MONEY_RE)) {
    const tok = m[0];
    const num = /(\d[\d,]*(?:\.\d+)?)\s?([kKmM])?/.exec(tok);
    if (!num) continue;
    let n = parseFloat(num[1].replace(/,/g, ''));
    const u = (num[2] || '').toLowerCase();
    if (u === 'k') n *= 1000;
    if (u === 'm') n *= 1_000_000;
    out.push({ n, money: /[$€£]/.test(tok) || Boolean(u), unit: u, index: m.index, end: m.index + tok.length, bare: !u && n < 1000 });
  }
  return out;
}

/** "$180K-240K", "150000-200000", "$120K" -> {min,max}; null when no figure. */
export function parseProfileAmount(text) {
  if (text == null) return null;
  if (typeof text === 'number') return text > 0 ? { min: text, max: text } : null;
  if (typeof text !== 'string') return null;
  const s = text.replace(/[‒-―−]/g, '-');
  const toks = profileTokens(s);
  for (let i = 0; i + 1 < toks.length; i++) {
    const a = toks[i];
    const b = toks[i + 1];
    if (!/^\s*(?:-|to)\s*$/i.test(s.slice(a.end, b.index))) continue;
    let lo = a.n;
    if (a.bare && b.unit === 'k') lo *= 1000;
    if (lo >= 1000 && b.n >= lo && (a.money || b.money || (lo >= 10_000 && b.n >= 10_000))) return { min: lo, max: b.n };
  }
  const first = toks.find((t) => (t.money && t.n >= 1000) || t.n >= 10_000);
  return first ? { min: first.n, max: first.n } : null;
}

/**
 * The user's comp target from config/profile.yml `compensation`. The floor is
 * `minimum` (walk-away), else the low end of `target_range`. `fx_rates`
 * optionally maps a currency code to its value in the profile currency.
 *
 * @returns {{currency:string,targetMin:number|null,targetMax:number|null,floor:number|null,fxRates:Record<string,number>}}
 */
export function profileTarget(compensation) {
  const c = compensation && typeof compensation === 'object' ? compensation : {};
  const target = parseProfileAmount(c.target_range);
  const minimum = parseProfileAmount(c.minimum);
  const currency = typeof c.currency === 'string' && /^[A-Za-z]{3}$/.test(c.currency.trim()) ? c.currency.trim().toUpperCase() : 'USD';
  const fxRates = {};
  if (c.fx_rates && typeof c.fx_rates === 'object') {
    for (const [k, v] of Object.entries(c.fx_rates)) {
      const n = Number(v);
      if (/^[A-Za-z]{3}$/.test(k) && Number.isFinite(n) && n > 0) fxRates[k.toUpperCase()] = n;
    }
  }
  return {
    currency,
    targetMin: target ? target.min : null,
    targetMax: target ? target.max : null,
    floor: minimum ? minimum.min : target ? target.min : null,
    fxRates,
  };
}

/** Read `compensation` from the profile (getProfilePath(root)); an absent or broken file gives no target. */
export function readProfileTarget(root) {
  try {
    const doc = loadYaml(readFileSync(getProfilePath(root), 'utf-8'));
    return profileTarget(doc && typeof doc === 'object' ? doc.compensation : null);
  } catch {
    return profileTarget(null);
  }
}

// ── Normalisation to annual base ───────────────────────────────────

/**
 * Approximate value of one unit of each currency in USD, used only to put
 * foreign-currency ranges on the profile's scale. Static on purpose (no
 * network); a converted range is marked `converted`.
 * Override per user with `compensation.fx_rates` in config/profile.yml.
 */
export const FX_TO_USD = Object.freeze({
  USD: 1, CAD: 0.72, EUR: 1.08, GBP: 1.28, AUD: 0.65, NZD: 0.59, CHF: 1.13,
  SGD: 0.75, INR: 0.012, PLN: 0.25, HUF: 0.0027, SEK: 0.094, NOK: 0.092, DKK: 0.145,
  JPY: 0.0066, MXN: 0.052, BRL: 0.18, HKD: 0.128, ZAR: 0.055, AED: 0.272, ILS: 0.27,
});

/** Rate from one currency to another, or null when either is unknown. */
export function fxRate(from, to) {
  if (!from || !to || from === to) return 1;
  const a = FX_TO_USD[from];
  const b = FX_TO_USD[to];
  return a && b ? a / b : null;
}

// A range wider than this (max/min) is flagged `wide_range` so the UI says so.
// It is shown in full and scored on its posted min/max, never discounted.
const WIDE_RANGE_RATIO = 1.5;

/**
 * Normalise a report's comp_* fields to an annual range in the target
 * currency.
 *
 * A posted range (comp_source jd_stated / jd_transparency_law) is the primary
 * source: `posted: true`, and its min/max are used as posted.
 * Wide ranges, total comp, OTE, "up to" and currency conversion are reported
 * as `flags`, never as a discount. Anything not posted (a market `estimate`,
 * `none`) returns null: no pay value.
 *
 * - hourly x HOURS_PER_YEAR; daily/weekly/monthly were annualised by the parser
 * - an OTE with a stated base split ("60% base") is reduced to base; without
 *   one the OTE figure is kept and flagged `ote`
 * - a ceiling-only ("up to") or floor-only figure fills the other bound from itself
 * - a foreign currency is converted (FX_TO_USD or the profile's fx_rates)
 *
 * @param {object|null} fields  normalizeCompFields() output
 * @param {{currency?:string, fxRates?:Record<string,number>, text?:string}} [opts]
 *   text: the advertised_comp string; read for an OTE base split and returned as `cited`
 * @returns {null|{min:number,max:number,mid:number,currency:string,sourceCurrency:string|null,converted:boolean,basis:string,posted:boolean,label:string,cited:string|null,flags:string[]}}
 */
export function normalizeSalary(fields, opts = {}) {
  if (!fields || !isPosted(fields.comp_source)) return null;
  let min = num(fields.comp_min);
  let max = num(fields.comp_max);
  if (min == null && max == null) return null;
  const posted = true;
  const flags = [];
  if (min == null) { min = max; flags.push('up_to'); }
  if (max == null) { max = min; flags.push('floor_only'); }
  if (min > max) [min, max] = [max, min];
  if (max / min >= WIDE_RANGE_RATIO) flags.push('wide_range');

  if (fields.comp_period === 'hour') {
    flags.push('hourly');
    min *= HOURS_PER_YEAR;
    max *= HOURS_PER_YEAR;
  }

  let basis = fields.comp_type || 'base';
  if (basis === 'ote') {
    const share = baseShare(opts.text);
    if (share) {
      min *= share;
      max *= share;
      basis = 'base';
      flags.push('base_from_ote_split');
    } else {
      flags.push('ote');
    }
  } else if (basis === 'total') {
    flags.push('total_comp');
  }

  const target = (opts.currency || 'USD').toUpperCase();
  const source = fields.comp_currency || null;
  let converted = false;
  if (source && source !== target) {
    const rate = (opts.fxRates && opts.fxRates[source]) ?? fxRate(source, target);
    if (rate == null) return null;
    min *= rate;
    max *= rate;
    converted = true;
    flags.push('converted');
  } else if (!source) {
    flags.push('currency_assumed');
  }

  const cited = typeof opts.text === 'string' && opts.text.trim() ? opts.text.trim() : null;
  return {
    min: Math.round(min),
    max: Math.round(max),
    mid: Math.round((min + max) / 2),
    currency: target,
    sourceCurrency: source,
    converted,
    basis,
    posted,
    label: SOURCE_LABELS[fields.comp_source] ?? fields.comp_source,
    cited,
    flags,
  };
}
