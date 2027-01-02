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
import { compensationPeriod, joinPcmWraps, pcmAfterMoneyAt, pcmAfterMoneyIndex, withoutReviewTiming } from '../providers/_salary-text.mjs';
import { loadYaml } from './yaml-document.mjs';
import { getProfilePath } from '../path-resolver.mjs';
import { loadMachineSummary } from './machine-summary.mjs';
import { machineSummaryFence } from './machine-summary-section.mjs';
import { canonicalizeSeparators } from '../providers/_salary-text.mjs';


export const COMP_FIELDS = [
  'comp_min', 'comp_max', 'comp_currency', 'comp_period',
  'comp_type', 'comp_source',
];
export const COMP_PERIODS = ['year', 'hour'];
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

// ── Free-text range parser ─────────────────────────────────────────

// UK postings shorten the period to "p" and its first letter, spaced from the
// figure or not: "£30,000pa", "£500 pd", "£12.50ph", also written "p/a", "p/d",
// "p/h", "p.a." or "p.d.". The letters count only right after a money figure,
// one with a currency sign, an ISO code or a k, or the top of a range that opens with one
// ("£400 - 500pd", "£400 to 500pd", "GBP 400pd - 500pd"): "PhD", "PA to the CEO"
// and the "5 PD days" of a teaching post name no period, and "5PD" ends no amount.
// "pw" and "pm" are the weekly and monthly ones. "pm" needs a lower-case m and no
// "shift" after it: "$180k PM" is a job title and "$25 p.m. shift" a time of day,
// while the pay of "£3,500 pm shift allowance included" is monthly.
const anyCase = (word) => word.replace(/[a-z]/g, (c) => `[${c}${c.toUpperCase()}]`);
const RANGE_JOIN = String.raw`\s*(?:-|[Aa]nd\s+up\s+to|[Tt][Oo]|[Aa]nd)\s*`;
const UK_MONTH_SRC = String.raw`(?:pm|[pP](?:\/|\.\s?)m)(?!\.?\s+${anyCase('shift')}(?!\s+${anyCase('allowance')}))`;
const UK_PERIOD_SRC = String.raw`(?:[pP](?:\/|\.\s?)?[adhwADHW]|${UK_MONTH_SRC})\.?(?![A-Za-z0-9])`;
const UK_FIGURE = String.raw`\d[\d,]*(?:\.\d+)?\s?[kK]?`;
const UK_CURRENCY = String.raw`(?:[$€£₹¥]|(?<![A-Za-z])(?:${ISO_CURRENCIES.join('|')}))\s?`;
const UK_MONEY_BEFORE = String.raw`(?<=(?:${UK_CURRENCY}${UK_FIGURE}|\d\s?[kK])(?:(?:\s?${UK_PERIOD_SRC})?${RANGE_JOIN}(?:${UK_CURRENCY})?${UK_FIGURE})?\s?)`;
// The money anchor for the "a day", "a week" and "a year" cues. An ISO code can
// follow the figure as well as lead it ("1,000 USD a week"); without that the
// cue failed its anchor and the payroll cadence decided the period.
// An open-ended figure keeps its period: the "+" of "$120,000+ a year" and "£500+ pd" sits between
// the two. After a space a plus introduces the next item ("£45,000 + PD days", "$45,000 + a day in
// lieu"), so there only a year is still the figure's own ("$120,000 + a year").
const OPEN_END = String.raw`(?:(?<!\s)\+[ \t]*)?`;
const OPEN_END_YEAR = String.raw`(?:\s?\+[ \t]*)?`;
// A whole code, or one the shorthand is joined to ("£30,000 GBPpa"): "3+ CADA year" has none.
const ISO_AFTER_FIGURE = String.raw`(?:${ISO_CURRENCIES.join('|')})(?!(?!${UK_PERIOD_SRC})[A-Za-z0-9])`;
const moneyAnchorBefore = (openEnd) => String.raw`(?<=(?:${UK_CURRENCY}${UK_FIGURE}|\d[\d,]*(?:\.\d+)?${openEnd}\s?${ISO_AFTER_FIGURE}|\d\s?[kK])(?:(?:\s?${UK_PERIOD_SRC})?${RANGE_JOIN}(?:${UK_CURRENCY})?${UK_FIGURE})?${openEnd}(?:\s?${ISO_AFTER_FIGURE}${openEnd})?\s?)`;
const MONEY_ANCHOR_BEFORE = moneyAnchorBefore(OPEN_END);
const YEAR_ANCHOR_BEFORE = moneyAnchorBefore(OPEN_END_YEAR);
// "PD days" and "P.D. days" are training days, not a day rate. "£150 pd day shift" is one.
const UK_TRAINING_DAYS = String.raw`(?!d\.?\s+days\b)`;
const ukPeriod = (letter, moneyBefore = MONEY_ANCHOR_BEFORE) => String.raw`(?=p(?:\/|\.\s?)?${UK_TRAINING_DAYS}${letter}\.?(?![A-Za-z0-9]))${moneyBefore}p(?:\/|\.\s?)?${letter}\.?(?![A-Za-z0-9])`;
// Case-sensitive, so it needs a pattern without the i flag.
const UK_MONTH_RE = new RegExp(String.raw`(?=${UK_MONTH_SRC}\.?(?![A-Za-z0-9]))${MONEY_ANCHOR_BEFORE}p`);
// The shorthand of a range's lower bound, consumed so the join can follow it
// in text that still carries it ("£30,000pa - £35,000pa" in a report line).
const UK_LOWER_PERIOD = String.raw`(?:\s?(?=${UK_PERIOD_SRC})${UK_MONEY_BEFORE}${UK_PERIOD_SRC})?`;

// "£9.97p/h" is £9.97 per hour and "£30,000pa" £30,000 a year: the figure ends
// where the period starts. "p/h" ends any figure, as it always has, so a code
// after it still marks the money ("25p/h GBP"). The other shorthand needs the
// money context; amounts are read with the shorthand already cut out wherever
// a currency sign or code marks the figure.
const AMT = String.raw`(?:(?:[A-Z]{1,2})?\$|€|£|₹|¥|zł|Ft)?\s?(?<!\d,?)\d[\d,]*(?:\.\d+)?\s?[kK]?(?:\b|(?=p\/h\b)|(?=${UK_PERIOD_SRC})${UK_MONEY_BEFORE})`;
export const RANGE_SRC = String.raw`(${AMT})${UK_LOWER_PERIOD}${RANGE_JOIN}(${AMT})`;
const RANGE_RE = new RegExp(RANGE_SRC, 'g');
const HAS_RANGE_RE = new RegExp(RANGE_SRC);
const SINGLE_RE = new RegExp(AMT, 'g');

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
  const runChar = /[\d.,]/;
  for (let pass = 0; pass < 4; pass++) {
    // The run around a separator is found by stepping out from it. Slicing the text before
    // each separator made a long text quadratic; a later separator in a run with no
    // apostrophe has the same run, so it takes the verdict already reached.
    let from = 0;
    let to = -1;
    let reuse = false;
    let keep = false;
    const next = out.replace(thousands, (match, digit, offset) => {
      if (!(reuse && offset >= from && offset + match.length <= to)) {
        from = offset;
        while (from > 0 && runChar.test(out[from - 1])) from--;
        to = offset + match.length;
        while (to < out.length && runChar.test(out[to])) to++;
        // A separator joins two digit groups, so one that trails the run ("€60.000,00.")
        // closes the sentence instead and must not be read as the decimal point.
        const run = out.slice(from, to).replace(/[.,]+$/, '');
        const lastSeparator = Math.max(run.lastIndexOf(','), run.lastIndexOf('.'));
        keep = lastSeparator > -1 && run[lastSeparator] === '.' && run.includes(',');
        reuse = !/[’']/.test(match);
      }
      return keep ? match : digit;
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
  // £22,000" is 22,000, not 1,022,000, and "£24,000 £8,000" is two figures. A "k"
  // between the figure and the sign moves with the figure: "40k€ - 50k€" is €40k - €50k.
  // The figure is found by walking back from the sign rather than by a regex over it:
  // a pattern that retried every suffix of a long run of space-grouped figures took
  // 616 ms on 32k characters and 2.3 s on 64k (CodeRabbit on #8815).
  return moveTrailingSigns(out);
}

// A currency sign, not followed by a letter or a digit: one set against the next figure
// is that figure's own, which the walk below leaves alone by never seeing it here.
const TRAILING_SIGN_RE = /(€|£|zł|Ft)(?![\p{L}\d])/gu;
const SPACE_GROUP_BEFORE_RE = /^\d{3}$/;

/**
 * Move every currency sign written after its figure in front of it.
 *
 * Linear: each sign is visited once and the walk back covers only the figure that
 * belongs to it, so a long list of figures costs one pass.
 *
 * @param {string} text
 * @returns {string}
 */
function moveTrailingSigns(text) {
  let out = '';
  let last = 0;
  for (const match of text.matchAll(TRAILING_SIGN_RE)) {
    const sign = match[1];
    const signAt = match.index;
    // Whitespace between the figure and its sign belongs to neither: a tab counts
    // as much as a space ("120000\t€").
    let figureEnd = signAt;
    while (figureEnd > last && /\s/.test(text[figureEnd - 1])) figureEnd -= 1;
    let start = figureEnd;
    // "40k€" and "40 k€": the k is part of the figure it qualifies, and
    // whitespace can sit between the two.
    if (start > last && (text[start - 1] === 'k' || text[start - 1] === 'K')) {
      start -= 1;
      while (start > last && /\s/.test(text[start - 1])) start -= 1;
    }
    while (start > last && /[\d.,]/.test(text[start - 1])) start -= 1;
    // Space-grouped figures: "120 000", "1 200 000", "80 000". Each group before
    // the last is one to three digits, and the whitespace between them belongs to
    // the figure.
    while (start > last && /\s/.test(text[start - 1])) {
      let groupStart = start - 1;
      while (groupStart > last && /\d/.test(text[groupStart - 1])) groupStart -= 1;
      const group = text.slice(groupStart, start - 1);
      if (group.length < 1 || group.length > 3) break;
      // A group that runs into a letter or digit belongs to an identifier, not to
      // the figure: "Grade L5 120 000 EUR-sign" is 120,000, not 5,120,000. A
      // currency code is the exception: "EUR80 000 €" is 80,000 EUR, and the sign
      // belongs in front of the figure, not inside it.
      if (groupStart > last && /[\p{L}\p{N}\p{M}_]/u.test(text[groupStart - 1])) {
        // A code inside a word ("NEUR5") is part of that word, not a currency.
        const code = /(?<![\p{L}\p{N}\p{M}_])([A-Z]{3})$/u.exec(text.slice(last, groupStart));
        if (!code || !ISO_CURRENCIES.includes(code[1])) break;
      }
      start = groupStart;
    }
    if (start === figureEnd || !/\d/.test(text.slice(start, figureEnd))) continue;
    out += text.slice(last, start) + sign + text.slice(start, figureEnd);
    last = signAt + sign.length;
  }
  return out + text.slice(last);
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
  { period: 'hour', re: new RegExp(String.raw`\/\s*h(?:ou)?r\b|per hour|hourly|an hour|${ukPeriod('h')}`, 'i'), scale: 1 },
  { period: 'day', re: new RegExp(String.raw`\/\s*day\b|per day|daily rate|\bdaily\b|${ukPeriod('d')}|(?=a\s+day\b)${MONEY_ANCHOR_BEFORE}a\s+day\b`, 'i'), scale: DAYS_PER_YEAR },
  { period: 'week', re: new RegExp(String.raw`\/\s*w(?:ee)?k\b|per week|\bweekly\b|${ukPeriod('w')}|(?=a\s+week\b)${MONEY_ANCHOR_BEFORE}a\s+week\b`, 'i'), scale: 52 },
  // Listed before the plain week and month so a "bi-weekly" or "semi-monthly"
  // figure is not read as a weekly or monthly one; the earliest match wins.
  { period: 'fortnight', re: /\bbi-?\s?weekly\b|\bfortnightly\b|per fortnight|\/\s*fortnight\b|every (?:two|2) weeks|every other week/i, scale: 26 },
  { period: 'semimonth', re: /\bsemi-?\s?monthly\b|twice (?:a|per) month|twice monthly/i, scale: 24 },
  { period: 'month', re: /\/\s*mo(?:nth)?\b|per month|monthly|a month/i, scale: 12 },
  { period: 'month', re: UK_MONTH_RE, scale: 12 },
];
// "a year" and "a yr" name the figure's period only right after a money figure,
// the test the "pa" shorthand uses ("$100,000 - $120,000 a year"): in "reviewed
// twice a year" the words are review timing. Without them, a payroll word later
// in the text ("$120,000 a year, paid bi-weekly") was taken as the period.
// "annual reviews", "annual bonus", "annual raises" and their plurals are review
// or pay timing too, so "annual(ly)" does not set the period before them.
// A cycle phrase names a review or pay cycle, not the figure's period, however
// many words separate it from "annual": "annual salary reviews", "annual
// compensation and performance reviews" — the conjunction joins two parts of one
// review phrase, so it does not end the scan.
const ANNUAL_CYCLE = String.raw`(?:(?!\b(?:with|plus|alongside|including)\b)\p{L}[\p{L}'-]*\s+){0,3}(?:reviews?|raises?|increases?|adjustments?|leave|vacation|cycles?)\b`;
// "bonus" is a cycle when it follows "annual" directly ("annual bonus", "annual
// performance bonus") and a separate component of pay when a conjunction comes
// between it and the salary ("annual salary plus bonus"), where "annual"
// describes the salary.
const ANNUAL_BONUS = String.raw`(?:(?!\b(?:plus|and|with|alongside|including|excluding|except|less|salary|base|stipend|wages?)(?![\w-])\b)\p{L}[\p{L}'-]*\s+){0,3}bonus(?:es)?\b`;
const YEAR_PERIOD = { period: 'year', re: new RegExp(String.raw`\/\s*(?:yr|year)\b|per (?:year|annum)|annual(?:ly)?\b(?!\s+(?:${ANNUAL_CYCLE}|${ANNUAL_BONUS})(?![-\u2013]\w))|yearly|${ukPeriod('a', YEAR_ANCHOR_BEFORE)}|(?=a\s+(?:year|yr)\b)${YEAR_ANCHOR_BEFORE}a\s+(?:year|yr)\b`, 'iu'), scale: 1 };

// "annual reviews", "annual bonus" and the like name a cycle, not the period of
// the figure, so "Paid monthly: $8,000 (annual reviews)" stays monthly.
// The period stated first is the one attached to the amounts; a later word
// ("per year, paid monthly") describes the payroll, not the figure. A work
// schedule names no pay period in any language, so it goes first: "$120,000,
// 40 hours per week" is yearly pay, not $6.2M. "pcm" takes part only after a
// money figure, as the provider reader decides it: "£2,500 pcm, paid weekly"
// is monthly pay, like "£2,500 per month, paid weekly". A period in another
// language takes part when it belongs to a figure: in "€45.000 – 60.000 por año,
// £2,500 per month" the monthly figure is a second amount.
const MONTH_PERIOD = PERIODS.find((p) => p.period === 'month');
// "Paid biweekly" says how often payroll runs, not what the figure covers: it
// only counts when nothing else names a period ("$104,000/year, paid biweekly").
const PAYROLL_LEAD_RE = /\b(?:paid|payable|paychecks?|payments?|pay(?:ed)?)\s+(?:out\s+)?(?:every\s+)?$/i;
function detectPeriod(raw) {
  const text = withoutSchedule(raw);
  const found = [];
  for (const p of [...PERIODS, YEAR_PERIOD]) {
    const re = new RegExp(p.re.source, p.re.flags.includes('g') ? p.re.flags : p.re.flags + 'g');
    for (const m of text.matchAll(re)) {
      found.push({ index: m.index, end: m.index + m[0].length, p, payroll: PAYROLL_LEAD_RE.test(text.slice(0, m.index)) });
    }
  }
  const pcm = pcmAfterMoneyIndex(text);
  if (pcm >= 0) found.push({ index: pcm, end: pcm, p: MONTH_PERIOD, payroll: false });
  const nextItems = [];
  const local = figureLocalPeriod(text, { nextItems });
  if (local) found.push({ index: local.index, end: local.index, p: local.p, payroll: false });
  // "bi-weekly" holds "weekly" and "semi-monthly" holds "monthly": a match that
  // starts inside a payroll one is part of it.
  const payroll = found.filter((f) => f.payroll);
  const rest = found.filter((f) => !f.payroll && !payroll.some((q) => f.index >= q.index && f.index < q.end));
  const first = (list) => list.reduce((best, f) => (!best || f.index < best.index ? f : best), null);
  const stated = first(rest) ?? first(payroll);
  if (stated) return stated.p;
  let own = '';
  let at = 0;
  for (const [from, to] of nextItems) {
    own += `${text.slice(at, from)} `;
    at = to;
  }
  return localPeriod(own + text.slice(at));
}

// advertised_comp is copied verbatim from the JD, so its period word can be
// Portuguese, Spanish, German or French ("R$ 8.000 por mês", "4.000 € pro
// Monat"). The provider reader already knows those words; with no English
// one, its answer is the period, so a monthly band is not stored as a yearly one.
// "annual" is left out: a figure with no period is read as yearly already, and
// a small one ("$30-$35") is still taken as hourly, as before.
const LOCAL_PERIODS = { hourly: 'hour', daily: 'day', weekly: 'week', monthly: 'month' };
// A work schedule ("35h/Woche", "40 hours a week", "3 days a week", "zwei Tage
// pro Woche", "3 jours par semaine") names a working time, not the period the
// figure is paid for: an hours or days word, then a calendar period. Any other
// word after it is the pay unit's own context ("par jour par personne").
const SCHEDULE_RE = /(?:\d\s*h|\b(?:hours?|hrs?|std\.?|stunden|uur|heures?|horas?|days?|tage?n?|dag(?:en)?|jours?|d[ií]as?))\s*(?:\/|\b(?:an?|per|pro|par|por|je)\b)\s*(?:(?:the|la|le|el|il|der|die|das|de|het)\s+)?(?:weeks?|wk|days?|months?|years?|woche|tag|monat|jahr|semaine|jour|mois|an|ann[ée]e|semana|d[ií]a|mes|m[êe]s|a[ñn]o|ano|dag|maand|jaar|settimana|giorno|mese|anno)(?![\p{L}\p{N}])/giu;
// The same schedule with a frequency adverb in place of the period ("40
// Stunden wöchentlich", "40 hours weekly", "8 Stunden täglich", "32 uur
// wekelijks"). It needs the count: in "working days Weekly pay" the adverb is
// the pay. The count starts where a number starts: from inside one it rescanned the rest of
// the run, which made a long run of digits quadratic.
const SCHEDULE_ADVERB_RE = /(?<!\d[.,]?)\d(?:[\d.,]*\d)?\s*(?:h|hours?|hrs?|std\.?|stunden|uur|heures?|horas?|days?|tage?n?|dag(?:en)?|jours?|d[ií]as?)\s*(?:weekly|daily|w[öo]chentlich|t[äa]glich|wekelijks|dagelijks|hebdomadaire|semanal|settimanale)(?![\p{L}\p{N}])/giu;
// The count or range in front goes too ("35 - 40 hours per week"): with an ISO code a bare
// "35 - 40" reads as a pay band. The range opens on an hours-sized figure with no currency
// sign or code before it, spaced or not, so the top of a pay band in front ("$60,000 - $70,000
// - 40 hours/week", "$500 - $ 700 - 40 hours/week") stays. A yearly count of hours runs to
// four digits ("1500 - 1800 hours per year"); it opens the range only when the figure after
// the dash has four digits too.
const SCHEDULE_TO = String.raw`\s*(?:-|to|bis)\s*`;
const SCHEDULE_CURRENCY = String.raw`(?:\p{Sc}|\b(?:${ISO_CURRENCIES.join('|')})|(?<!\p{L})(?:zł|Ft|euros?)(?!\p{L}))`;
const SCHEDULE_PAY_BOUND = String.raw`\d[\d.,]*(?:\s?[kK])?`;
const SCHEDULE_FROM = String.raw`(?=\d)(?<![\d.,])(?<!${SCHEDULE_CURRENCY}\s*)`;
const SCHEDULE_PAY_BEFORE = String.raw`(?<=(${SCHEDULE_CURRENCY}\s*${SCHEDULE_PAY_BOUND}|${SCHEDULE_PAY_BOUND}\s*${SCHEDULE_CURRENCY})${SCHEDULE_TO})`;
const SCHEDULE_THOUSANDS = String.raw`\d(?:[.,]?\d{3})`;
const SCHEDULE_RANGE = String.raw`(?:${SCHEDULE_FROM}(?:${SCHEDULE_PAY_BEFORE}|)(\d{1,3}(?:[.,]\d{1,2})?${SCHEDULE_TO}|${SCHEDULE_THOUSANDS}${SCHEDULE_TO}(?=${SCHEDULE_THOUSANDS}(?![\d.,]))))?`;
const SCHEDULE_SPAN_RE = new RegExp(String.raw`${SCHEDULE_RANGE}(?:(?<![\d.,])\d+(?:[.,]\d+)?\+?\s*)?${SCHEDULE_RE.source}`, 'giu');
const SCHEDULE_ADVERB_SPAN_RE = new RegExp(`${SCHEDULE_RANGE}${SCHEDULE_ADVERB_RE.source}`, 'giu');
// What a schedule or a bonus figure leaves where it stood, in place of a blank,
// while the salary figures are read. A cap or floor word reads only up to the
// figure right after it ("bis zu 60.000 €"); across a gap, the one in "bis zu
// 40 Stunden/Woche 60.000 €" belonged to the schedule. One character, a
// private-use one no posting carries, so offsets match the blanked text.
const REMOVED_GAP = '\uE000';
const scheduleStripper = (gap) => (_match, previousPay, rangeStart) => {
  // In "USD 6000 - 7000 - 1800 hours", 7000 can close the pay band.
  // In "USD 100000 - 1500 - 1800 hours", both hours figures go together.
  if (previousPay && parseAmount(previousPay)?.n <= parseAmount(rangeStart).n) return `${rangeStart} `;
  return gap;
};
const withoutSchedule = (text, gap = ' ') => {
  const strip = scheduleStripper(gap);
  return text.replace(SCHEDULE_SPAN_RE, strip).replace(SCHEDULE_ADVERB_SPAN_RE, strip);
};
// "a week" and "a day" are the pay period only right after a figure ("$1,000 a
// week", "$200+ a day"); "in the office twice a week" is a schedule too.
const LOOSE_PERIOD_RE = /\ba\s+(?:week|day)\b/gi;
const FIGURE_END_RE = /\d[kK]?\+?\s*(?:(?:[A-Z]{3}|[$€£¥₹])\s*)?$/;
const localPay = (text) => text
  .replace(LOOSE_PERIOD_RE, (m, at, s) => (FIGURE_END_RE.test(s.slice(Math.max(0, at - 12), at)) ? m : ' '));
const localScale = (period) => PERIODS.find((p) => p.period === LOCAL_PERIODS[period]) ?? null;
const localPeriod = (text) => localScale(firstPeriod(localPay(text)));
// A period in another language belongs to a figure when it is the next word after it
// ("€60.000 brutto pro Jahr", "3.000 € al mes") or sits in its label ("Salario anual:
// €60.000", "Mensuel: €3.000"). One that counts something else ("30 días al año, €3.000 per month", "bonus
// jährlich") names no pay period here.
const LOCAL_CODE = String.raw`(?<!\p{L})(?:${ISO_CURRENCIES.join('|')}|[Ee]uros?)(?!\p{L})`;
const LOCAL_SIGN = String.raw`(?:[$€£₹¥]|zł|Ft|${LOCAL_CODE})`;
const LOCAL_BOUND = String.raw`(?:${LOCAL_SIGN}\s?)?(?<![\d.,])\d[\d,]*(?:\.\d+)?(?:\s?[kK](?!\p{L}))?(?:\s?${LOCAL_CODE})?`;
const LOCAL_FIGURE_RE = new RegExp(`${LOCAL_BOUND}(?:${RANGE_JOIN}(?<top>${LOCAL_BOUND}))?`, 'gu');
const LOCAL_MONEY_RE = new RegExp(String.raw`${LOCAL_SIGN}|\d\s?[kK]`, 'u');
const LOCAL_GROSS = String.raw`(?:brut(?:os?|as?|to|e)?|net(?:os?|as?|to|t[ie])?|lord[oi]|gross)`;
const LOCAL_GROSS_RE = new RegExp(String.raw`^\s*\+?\s*\(?\s*(?:${LOCAL_GROSS}(?:\s+|(?=\/)))*`, 'iu');
const LOCAL_GROSS_WORD_RE = new RegExp(String.raw`(?<!\p{L})${LOCAL_GROSS}(?!\p{L})`, 'giu');
const LOCAL_PAY_NOUN_RE = /gehalt|lohn|satz|sal[áa]ri|salaire|sueldo|stipendi|retribuzion|remunera|tarie?f|taux|tjm|l[øö]nn?\b/iu;
// "Gehaltsbonus" and "bono salarial" name a bonus, although the word for pay is in them.
const LOCAL_BONUS_RE = /\p{L}+(?:bonus|pr[äa]mien?)(?!\p{L})|(?<!\p{L})(?:bon(?:us|o|i)|prim[ae]|premio|prämie)\s+(?:de\s+)?(?:salari|salaire|sueldo|stipendi|retribu)\p{L}*/giu;
// "Monatlich ausgezahltes Gehalt" says when the salary is paid out, not what it covers.
const LOCAL_PAYOUT_RE = /(?:aus|be)gezahl|vers[ée]e?s?\b|pagad|pagat|pag[oa]\b|corrispost|betaald|utbetal/iu;
const LOCAL_BREAK_RE = /[,;()+\n\d]|\.\s/;
const LOCAL_LABEL_BREAK_RE = /[,;()\n\d]|\.\s/;
// Two figures of a thousand or more: pay without a sign, where the lines of a posting are compared.
const LOCAL_BARE_BAND_RE = /(?:\d{4}|\d,\d{3})[^\d,]+(?:\d{4}|\d,\d{3})/;
// After a space a plus starts the next item ("$45,000 + a day in lieu"), unless the period is all
// that follows it ("€3.000 + al mes, paid weekly").
const LOCAL_NEXT_ITEM_RE = /^\s+\+/;
// Far enough for a label or for the three words a period runs to ("a la semana").
const LOCAL_REACH = 60;

// `nextItems` collects the words found to belong to the next item, so that no later look at the
// text takes their period for the figure's.
function figureLocalPeriod(text, { bandsOnly = false, nextItems = [] } = {}) {
  // The English words are compared by position in detectPeriod(), so they are blanked here. So is
  // "(annuale revisione)", whole: "annuale" on its own is a period. Both keep every position.
  const blank = (m) => ' '.repeat(m.length);
  const local = withoutReviewTiming(text.replace(PERIOD_WORDS_RE, blank), blank);
  const named = (part) => compensationPeriod(part, { includePcm: false });
  // The period a run of words opens with, and nothing when another word comes first: in "€2.000
  // bonus al año" the period is the bonus's, and the phrase is complete without that word.
  const opening = (part) => {
    const words = part.trim().split(/\s+/, 3);
    for (let n = 1; n <= words.length; n++) {
      const period = named(words.slice(0, n).join(' '));
      if (period) return named(words.slice(1, n).join(' ')) ? null : period;
    }
    return null;
  };
  // No shorter run of words names the period, so the last one belongs to it. A gross word is part
  // of neither ("pro Monat brutto").
  const isPeriodOnly = (phrase) => {
    const words = phrase.replace(LOCAL_GROSS_WORD_RE, ' ').trim();
    return !/\s/.test(words) || !named(words.replace(/\s+\S+$/, ''));
  };
  for (const m of local.matchAll(LOCAL_FIGURE_RE)) {
    if (bandsOnly && !m.groups.top) continue;
    // A label can name more than the pay: "Salario anual + beneficios: €45.000".
    const labels = local.slice(Math.max(0, m.index - LOCAL_REACH), m.index).split(LOCAL_LABEL_BREAK_RE).at(-1).split('+');
    const label = labels.at(-1);
    const pay = labels.filter((part) => LOCAL_PAY_NOUN_RE.test(part.replace(LOCAL_BONUS_RE, ' ')));
    // Without a word for pay, the label is the period and no more: "Mensuel:", "Monatlich brutto:",
    // but not "Monatlich ausgezahlter Bonus:".
    const cadence = /:\s*$/.test(label) ? label.replace(/:\s*$/, '').replace(LOCAL_GROSS_WORD_RE, ' ').trim() : '';
    const labelled = pay.length ? pay.map((part) => !LOCAL_PAYOUT_RE.test(part) && named(part)).find(Boolean)
      : isPeriodOnly(cadence) && opening(cadence);
    // Without a sign, two figures under a label of their own count something else: "Acciones: 4000 -
    // 5000". A label that is only a period ("Anual: 40000 - 45000") is the pay's.
    const bareBand = bandsOnly && LOCAL_BARE_BAND_RE.test(m[0]) && (pay.length > 0 || labelled || !/\p{L}/u.test(label));
    if (!LOCAL_MONEY_RE.test(m[0]) && !bareBand) continue;
    if (labelled) return { index: m.index, p: localScale(labelled) };
    const end = m.index + m[0].length;
    const after = local.slice(end, end + LOCAL_REACH);
    const lead = LOCAL_GROSS_RE.exec(after)[0].length;
    const phrase = after.slice(lead).split(LOCAL_BREAK_RE, 1)[0].trim();
    const period = opening(phrase);
    if (period && LOCAL_NEXT_ITEM_RE.test(after) && !isPeriodOnly(phrase)) {
      nextItems.push([end, end + after.indexOf(phrase, lead) + phrase.length]);
      continue;
    }
    if (period) return { index: end + lead, p: localScale(period) };
  }
  return null;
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
  // detectPeriod already checks PCM with the whole line available. Truncating
  // the line here must not turn a title ("PCM Engineer") into a pay marker.
  const options = { includePcm: false };
  if (!compensationPeriod(text, options)) return null;
  const ends = [...text.matchAll(/\S(?=\s|$)/g)].map((m) => m.index + 1);
  let lo = 0;
  let hi = ends.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (compensationPeriod(text.slice(0, ends[mid]), options)) hi = mid;
    else lo = mid + 1;
  }
  return compensationPeriod(text.slice(0, ends[lo]), options);
}

/** Text that names pay without a figure: "DOE", "competitive", "commensurate with experience". */
export const DOE_RE = /\bDOE\b|\bD\.O\.E\.?|depend(?:s|ing|ent)? (?:up)?on (?:experience|qualifications)|commensurate|\bcompetitive\b|\bnegotiable\b|\bTBD\b|market[- ]rate/i;
const PERIOD_WORDS_RE = new RegExp(String.raw`(?<!\s)\s*(?:\bbi-?\s?weekly\b|\bfortnightly\b|per fortnight|\/\s*fortnight\b|every (?:two|2) weeks|every other week|\bsemi-?\s?monthly\b|twice (?:a|per) month|twice monthly|\/\s*(?:h(?:ou)?r|yr|year|mo(?:nth)?|w(?:ee)?k|day)\b|\b(?:per (?:hour|year|annum|month|week|day)|an hour|hourly|annually|annual|monthly|weekly|daily)\b|${ukPeriod('[adhwm]')}|(?:\/\s*)?(\b(?:pcm|per\s+calendar\s+month)\b|\bp\.\s*c\.\s*m\.?(?![a-z])))`, 'gi');
// "pcm" is cut only where it follows a money figure, the test detectPeriod()
// applies: in "Grade 7 PCM - £40,000 - £50,000" the word belongs to the title,
// and cutting it joined the 7 to the range.
// The words are found in `text` and cut from `gapped`, the same text with each
// REMOVED_GAP still in place, so a gap never changes which words are cut.
function withoutPeriodWords(text, gapped = text) {
  let out = '';
  let last = 0;
  for (const match of text.matchAll(PERIOD_WORDS_RE)) {
    const [words, pcm] = match;
    const end = match.index + words.length;
    if (pcm && !pcmAfterMoneyAt(text, end - pcm.length)) continue;
    const gap = gapped.slice(match.index, end).includes(REMOVED_GAP) ? REMOVED_GAP : ' ';
    out += gapped.slice(last, match.index) + gap;
    last = end;
  }
  return out + gapped.slice(last);
}
// Bands separated by ";" or a line break are one posting's alternatives
// (per-state ranges) only when they share a pay unit and a currency. A "pcm"
// wrapped onto the next line stays with its band ("£2,000 - £2,500\npcm").
function bandSegments(text) {
  return joinPcmWraps(text).split(/[;\n]+/).filter((seg) => HAS_RANGE_RE.test(withoutPeriodWords(seg).replace(ISO_STRIP_RE, '')));
}

function consistentBands(text) {
  const segs = bandSegments(text);
  if (segs.length < 2) return true;
  // detectPeriod() has no unit for an annual word in another language ("al año"): it scales
  // nothing. Next to a monthly band it is still another unit, if it is the band's own period and
  // not that of "30 días al año" or of a yearly total behind the band ("(soit €54,000 par an)"). An English one it has already weighed, "annual leave" included.
  const unitOf = (seg) => detectPeriod(seg)?.period ?? (figureLocalPeriod(withoutSchedule(seg), { bandsOnly: true }) ? 'year' : null);
  const periods = new Set(segs.map(unitOf).filter(Boolean));
  const currencies = new Set(segs.map((seg) => detectCurrency(seg)).filter(Boolean));
  return periods.size <= 1 && currencies.size <= 1;
}

const UP_TO_RE = /\bup to\b|\bmax(?:imum)?\b|\bas (?:high|much) as\b|\bno more than\b/i;
const FLOOR_ONLY_RE = /\bstarting (?:at|from)\b|\bfrom\b|\bat least\b|\bminimum\b|\bmin\.?\b|\d\s?[kK]?\s*\+/i;
// The same cap and floor in the posting's own language: "bis zu 60.000 €",
// "jusqu'à 55 k€", "hasta", "fino a", "até", "höchstens", "maximaal", "tot",
// "tot maximaal", "máximo", "massimo", "au mieux"; "ab 50.000 €", "à partir de",
// "desde", "a partire da", "vanaf", "mindestens", "dès", "ten minste". These are
// everyday words ("ab sofort" is "starting now", "desde casa" "from home",
// "bis zu 30 Tage Urlaub" a holiday allowance), so each counts only right before
// the pay figure itself.
// A currency word can stand between the two ("bis zu Euro 60.000"), as an ISO
// code can.
const LOCAL_UP_TO_BEFORE_RE = /(?<!\p{L})(?:bis\s+zu|höchstens|maximaal|tot\s+maximaal|tot|jusqu['’]\s?[àa]|hasta|até|fino\s+a|máximo|massimo|au\s+mieux)\s*(?:euros?\s*)?$/iu;
const LOCAL_FLOOR_BEFORE_RE = /(?<!\p{L})(?:ab|mindestens|[àa]\s+partir\s+de|dès|a\s+partire\s+da|desde|vanaf|ten\s+minste)\s*(?:euros?\s*)?$/iu;

function parseAmount(tok) {
  const m = /(\d[\d,]*(?:\.\d+)?)\s?([kK])?/.exec(tok);
  if (!m) return null;
  const n = parseFloat(m[1].replace(/,/g, ''));
  if (!Number.isFinite(n)) return null;
  return { n: m[2] ? n * 1000 : n, k: Boolean(m[2]), money: /[$€£₹¥]|zł|Ft/.test(tok) };
}

function detectCurrency(text) {
  for (const code of ISO_CURRENCIES) if (new RegExp(`\\b${code}\\b`).test(text)) return code;
  if (/\b(?:C|CA|CAD)\$/.test(text)) return 'CAD';
  if (/\bAU?\$/.test(text)) return 'AUD';
  if (/\bMX\$/.test(text)) return 'MXN';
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
  if (/\$/.test(text)) return 'USD';
  // The word, not the code: "45.000 - 60.000 euros" is how a Spanish or German
  // posting states the currency when it carries no symbol. It comes after the
  // symbols so an explicit one wins: "$150,000 ... Euro-zone teams" is USD.
  if (EURO_AMOUNT_RE.test(text)) return 'EUR';
  return null;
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

// "€80.000", "CHF 120'000", "$ 120 000" and "€45,50" are figures written the
// way their market writes them. The shared salary reader already decides what
// each separator means (providers/_salary-text.mjs); rewrite every number to a
// plain "80000" / "45.50" so the amount patterns below read it whole instead of
// stopping at the first separator.
function groupAmounts(text) {
  // A space groups thousands only next to a currency mark, so "level 5 100 people"
  // stays two numbers. Apostrophes are unambiguous (Swiss grouping).
  const marked = text
    // A code can sit flush against its figure ("CHF120 000"): the lead rule
    // groups that once a space separates them, and the space keeps an identifier
    // out, which has no word boundary before its code ("NEUR5", "REF ABC12").
    .replace(/(?<![\p{L}\p{N}\p{M}_])([A-Z]{3})(?=\d)/gu, (m, code) => (ISO_CURRENCIES.includes(code) ? `${code} ` : m))
    // A range names its currency once: "120 000 - 150 000 EUR" and "$120 000 - 150 000"
    // group both bounds. Both must be space-grouped figures, so prose numbers stay apart.
    .replace(/(?<![\p{L}\p{N}\p{M}_])(\d{1,3}(?: \d{3}){1,6})(\s?(?:-|to|and)\s?)(\d{1,3}(?: \d{3}){1,6})(?!\d)(?=\s?(?:€|zł|Ft|[A-Z]{3}\b))/gu, (m, lo, sep, hi, off, str) => {
      const after = /^\s?([A-Z]{3})\b/.exec(str.slice(off + m.length));
      return after && !ISO_CURRENCIES.includes(after[1]) ? m : lo.replace(/ /g, '') + sep + hi.replace(/ /g, '');
    })
    .replace(/(?<![\p{L}\p{N}\p{M}_])(\d{1,3}(?: \d{3}){1,6})(?=\s?(?:-|to|and)\s?€\s?\d)/gu, (m) => m.replace(/ /g, ''))
    // The same with zł. A level number before the range is not its first digit group
    // ("level 1 500 - 2 000 zł/day"), nor is any number that would put the lower bound
    // above the top one.
    .replace(/(?<![\p{L}\p{N}\p{M}_])(?<!(?:[Ll]evel|[Ll]vl\.?|[Gg]rade|[Pp]oziom)\s)(\d{1,3}(?: \d{3}){1,6})(\s?(?:-|to|and)\s?zł\s?)(\d{1,3}(?: \d{3})+)(?!\d)/gu, (m, lo, sep, hi) => {
      const low = lo.replace(/ /g, '');
      return Number(low) > Number(hi.replace(/ /g, '')) ? m : low + sep + hi;
    })
    .replace(/((?:[€$£¥₹]|zł|Ft)\s?)(\d{1,3}(?: \d{3})+)(\s?(?:-|to|and)\s?)(\d{1,3}(?: \d{3})+)(?!\d)/g, (m, lead, lo, sep, hi) => lead + lo.replace(/ /g, '') + sep + hi.replace(/ /g, ''))
    // The code can lead the range instead of following it: "EUR 120 000 - 150 000"
    // grouped only the first bound, and the ungrouped top failed validation.
    .replace(/(\b[A-Z]{3}\s?)(\d{1,3}(?: \d{3})+)(\s?(?:-|to|and)\s?)(\d{1,3}(?: \d{3})+)(?!\d)/g, (m, lead, lo, sep, hi) => ISO_CURRENCIES.includes(lead.trim()) ? lead + lo.replace(/ /g, '') + sep + hi.replace(/ /g, '') : m)
    .replace(/((?:[€$£¥₹]|zł|Ft|\b[A-Z]{3}\b)\s?)(\d{1,3}(?: \d{3})+)(?!\d)/g, (m, lead, num) => (/^[A-Z]{3}\s?$/.test(lead) && !ISO_CURRENCIES.includes(lead.trim())) ? m : lead + num.replace(/ /g, ''))
    .replace(/(?<![\p{L}\p{N}\p{M}_])(\d{1,3}(?: \d{3}){1,6})(?!\d)(?=\s?(?:€|zł|Ft|[A-Z]{3}\b))/gu, (m, num, off, str) => {
      const after = /^\s?([A-Z]{3})\b/.exec(str.slice(off + m.length));
      return after && !ISO_CURRENCIES.includes(after[1]) ? m : num.replace(/ /g, '');
    })
    .replace(/(\d)['\u2019\u02bc](?=\d{3}(?!\d))/g, '$1');
  return marked.replace(/\d[\d.,]*\d/g, (run) => (/[.,]/.test(run) ? canonicalizeSeparators(run) : run));
}

/**
 * Parse one pay-range string into numbers. Deterministic, no LLM.
 *
 * Daily, weekly, bi-weekly, semi-monthly and monthly figures are annualised (x260, x52, x26, x24, x12) and
 * reported as period "year"; an hourly figure stays hourly. Multiple bands
 * (per-state ranges) collapse to the widest min/max. A single figure behind
 * "up to" is a ceiling only (min null, upTo); one behind "from"/"starting
 * at"/"+" is a floor only (max null, floorOnly).
 *
 * `bareAmounts` reads a bare number as money (an ATS field's own figures);
 * report prose keeps the stricter rule.
 *
 * @returns {{min:number|null,max:number|null,currency:string|null,period:string,type:string,bands:number,single:boolean,upTo:boolean,floorOnly:boolean,baseShare:number|null}|null}
 */
// A figure a bonus word names is not the pay: "$1,500 sign-on bonus", "£250 joining bonus",
// "Treuebonus von 5.000 EUR", "1000€ Starterprämie". Read as the only figure it became a
// salary of 1,500 a year; beside an hourly rate it made two figures and no pay at all. The word
// must say what kind of bonus it is, or be a compound, so a plain "bonus" stays: in "£28,000
// bonus scheme" or "salary + bonus: £40k - £50k" the figure is still the pay. The figure, its
// bonus word and a period said of the bonus ("paid monthly") go together, within one line and
// one sentence, so neither the period nor a currency code is left to describe the pay. An "up
// to" in front goes too, so it cannot mark the pay that is left as a maximum.
const HS = String.raw`[^\S\r\n]`;
const BONUS_KIND = String.raw`(?:sign(?:ing|[^\S\r\n-]?on|-on)|hiring|joining|welcome|starter|relocation|referral|retention|loyalty|completion|potential|one(?:${HS}|-)?time|extra|new(?:${HS}|-)?hire)`;
const BONUS_NOUN = String.raw`(?:bonus(?:es)?|pr[äa]mien?)(?![\p{L}])`;
const BONUS_WORD = String.raw`(?<![\p{L}])(?:${BONUS_KIND}${HS}+(?:${BONUS_KIND}${HS}+){0,2}${BONUS_NOUN}|\p{L}{1,20}?${BONUS_NOUN})`;
const BONUS_CODE = String.raw`(?<![\p{L}])(?:${ISO_CURRENCIES.join('|')}|euros?)(?![\p{L}])`;
// A space may group the thousands: "$10 000 signing bonus".
const BONUS_NUM = String.raw`(?<![\d.,]|\d${HS}(?=\d{3}(?!\d)))\d(?:[\d.,]*\d)?(?:(?:${HS}\d{3}(?!\d))+(?:[.,]\d{1,2}(?!\d))?)?(?:${HS}?[kK](?![\p{L}]))?`;
const BONUS_GROUP_RE = new RegExp(String.raw`(\d)${HS}(?=\d{3}(?!\d))`, 'gu');
const BONUS_AFTER_SIGN = String.raw`(?:€|£|zł|Ft|${BONUS_CODE})`;
const BONUS_BEFORE_SIGN = String.raw`(?:[A-Z]{0,2}\$|€|£|₹|¥|${BONUS_CODE})`;
const BONUS_AMT = String.raw`(?:${BONUS_BEFORE_SIGN}${HS}?${BONUS_NUM}(?:${HS}?${BONUS_AFTER_SIGN})?|${BONUS_NUM}${HS}?${BONUS_AFTER_SIGN})`;
// A range can share a marker on either bound. A standalone figure needs its own marker.
const BONUS_RANGE_JOIN = String.raw`(?:${HS}*-${HS}*|${HS}+(?:to|bis)${HS}+)`;
const BONUS_AMOUNT_END = String.raw`(?![\p{L}\p{N}]|[.,]\d)`;
const BONUS_BARE_BOUND = String.raw`${BONUS_NUM}${BONUS_AMOUNT_END}`;
const BONUS_RANGE = String.raw`(?:${BONUS_AMT}${BONUS_RANGE_JOIN}(?:${BONUS_AMT}|${BONUS_BARE_BOUND})|${BONUS_BARE_BOUND}${BONUS_RANGE_JOIN}${BONUS_AMT})${BONUS_AMOUNT_END}`;
const BONUS_LIMIT = String.raw`(?:(?<![\p{L}])(?:up${HS}+to|as${HS}+much${HS}+as|bis${HS}+zu)${HS}+)?`;
// "Signing bonus $5k - 80k base salary" gives each figure its own label.
const SALARY_LABEL = String.raw`\b(?:base${HS}+)?(?:salary|pay)(?:${HS}+range)?\b`;
// A label that follows its own amount ("$80k base salary", "80k USD base salary") belongs to
// that amount. As for the parser's own figures, the amount needs a currency mark or a k: the 7
// in "Grade 7 base salary" is not pay.
// An ISO code with a colon qualifies the figure after it too ("USD: 80000 base salary").
const SALARY_AFTER_FIGURE = String.raw`(?<!(?:${BONUS_AMT}|\d${HS}?[kK]|${BONUS_CODE}${HS}*:${HS}*${BONUS_NUM})${HS}*(?:base${HS}+)?)`;
// The words the parser reads as a cap or a floor ("up to", "from", "at least") may stand
// between a salary label and its figure.
const SALARY_QUALIFIER = String.raw`(?:(?<![\p{L}])(?:up${HS}+to|max(?:imum)?|as${HS}+(?:high|much)${HS}+as|no${HS}+more${HS}+than|bis${HS}+zu|starting${HS}+(?:at|from)|from|at${HS}+least|min(?:imum)?\.?)${HS}+)?`;
const SALARY_BEFORE_BOUND = String.raw`(?<!${SALARY_AFTER_FIGURE}${SALARY_LABEL}(?:${HS}*:${HS}*|${HS}+(?:(?:of|is)${HS}+)?)${SALARY_QUALIFIER}(?:${BONUS_BEFORE_SIGN}${HS}?)?)`;
// A label that introduces its own figure ("base salary: $80k", "base salary is $80k") starts the
// next field instead. The figure must be there, digits and all: "base salary is paid annually"
// and "base salary: USD, paid annually" have none. A code may stand before a sign ("USD $80k").
const SALARY_OWN_FIGURE = String.raw`${HS}*(?::${HS}*|(?:of|is)${HS}+)?${SALARY_QUALIFIER}(?:${BONUS_BEFORE_SIGN}${HS}*:?${HS}*){0,2}\d`;
const SALARY_AFTER_BOUND = String.raw`(?!(?:${HS}?${BONUS_AFTER_SIGN})?${HS}+${SALARY_LABEL}(?!${SALARY_OWN_FIGURE}))`;
const BONUS_PERIOD = String.raw`(?:${HS}+(?:paid|payable|out|in|over|across|the|first|equal|\d+|two|three|four|six|twelve)){0,4}${HS}+(?:(?:bi-?)?weekly|monthly|quarterly|annually|yearly|daily|per${HS}+(?:day|week|month|quarter|year|annum)|a${HS}+(?:day|week|month|year)|monatlich|j[äa]hrlich|pro${HS}+(?:Monat|Jahr))(?:${HS}+(?:installments?|instalments?|payments?))?(?![\p{L}])`;
// A plus separated from the salary or joined to the bonus introduces the bonus.
const BONUS_JOIN = String.raw`(?:(?<!\S)\+${HS}*|\+(?!\s))?`;
// The salary look-behind scans back over blanks, so it runs only before a non-blank:
// checked at every blank it made a long run of blanks five times slower to parse.
const BONUS_WITH_TRAILING_LABEL = String.raw`${BONUS_LIMIT}(?:(?=\S)${SALARY_BEFORE_BOUND}(?<range>${BONUS_RANGE})|(?<figure>${BONUS_AMT}))${HS}*${BONUS_WORD}`;
const BONUS_WITH_LEADING_LABEL = String.raw`${BONUS_WORD}(?:${HS}*:${HS}*|${HS}+(?:(?:of|von|de)${HS}+)?)${BONUS_LIMIT}(?:${BONUS_RANGE}${SALARY_AFTER_BOUND}|${BONUS_AMT})`;
const BONUS_FIGURE_RE = new RegExp(String.raw`${BONUS_JOIN}(?:${BONUS_WITH_TRAILING_LABEL}|${BONUS_WITH_LEADING_LABEL})(?:${BONUS_PERIOD})?`, 'giu');
const BONUS_BOUNDS_RE = new RegExp(String.raw`^(.*?)${BONUS_RANGE_JOIN}(.*)$`, 'iu');
// "Salary: $80,000 - " right before a figure: that figure can be the top of the salary range.
const SALARY_LOWER_BOUND_RE = new RegExp(String.raw`${SALARY_AFTER_FIGURE}${SALARY_LABEL}(?:${HS}*:${HS}*|${HS}+(?:(?:of|is)${HS}+)?)${SALARY_QUALIFIER}(${BONUS_AMT}|${BONUS_NUM})${BONUS_RANGE_JOIN}$`, 'iu');
const SALARY_LOWER_BOUND_CHARS = 120;
// A salary range tops out at a few times its floor; "Pay: $25 - $1,000 signing bonus" is a rate
// and a bonus.
const MAX_SALARY_SPREAD = 5;

// Both bounds as numbers, a k on one of them shared with a small bare figure on the other.
function boundValues(lower, upper) {
  const [a, b] = [lower, upper].map((bound) => parseAmount(normalizeEuropeanAmounts(bound.replace(BONUS_GROUP_RE, '$1'))));
  if (!a || !b) return null;
  if (b.k && !a.k && a.n < 1000) a.n *= 1000;
  if (a.k && !b.k && b.n < 1000) b.n *= 1000;
  return [a.n, b.n];
}

// A dash beside a bonus figure can belong to the salary. Two readings keep the salary's top:
// - "$80,000 - $90,000 - $5,000 signing bonus": $90,000 - $5,000 goes down, so it is no range
//   and only the $5,000 is the bonus.
// - "Salary: $80,000 - $90,000 signing bonus available": $90,000 closes the labeled range.
function dropBonusFigure(match, ...rest) {
  const { range, figure } = rest.at(-1);
  const [offset, text] = rest.slice(-3, -1);
  if (range) {
    const bounds = BONUS_BOUNDS_RE.exec(range);
    const values = bounds && boundValues(bounds[1], bounds[2]);
    if (values && values[0] > values[1]) return `${match.slice(0, match.indexOf(range))}${bounds[1]} `;
  } else if (figure && match.startsWith(figure)) {
    const before = SALARY_LOWER_BOUND_RE.exec(text.slice(Math.max(0, offset - SALARY_LOWER_BOUND_CHARS), offset));
    const values = before && boundValues(before[1], figure);
    if (values && values[0] <= values[1] && values[1] <= values[0] * MAX_SALARY_SPREAD) return `${figure} `;
  }
  return REMOVED_GAP;
}
const withoutBonusFigures = (text) => text.replace(BONUS_FIGURE_RE, dropBonusFigure);
// The same with every other figure left at its place, to tell two equal amounts apart.
const maskedBonusFigures = (text) => text.replace(BONUS_FIGURE_RE, (match, ...rest) => dropBonusFigure(match, ...rest).padEnd(match.length, REMOVED_GAP));

// "401(k)" and "401k" name the retirement plan, also in "$150,000, $401k". The
// one exception is a bound of a pay range whose other bound is in thousands too:
// "$250K - $401K", "$250-401K". The patterns are anchored at the 401K, so a
// long line costs no more per match.
const RETIREMENT_PLAN_RE = /\b401\s?(?:\(k\)?|k\)?)/gi;
const PAY_MARK = String.raw`(?:[A-Z]{0,2}\p{Sc}|\b(?:${ISO_CURRENCIES.join('|')})\b)`;
const PAY_YEARLY = String.raw`(?:[ \t]?(?:/|per\b)[ \t]?(?:yr|year|annum)\b)`;
const PAY_JOIN = String.raw`[ \t]*(?:-|\bto\b)[ \t]*`;
const PAY_BEFORE_401K = new RegExp(String.raw`(?<![\d.,])(\d{1,3}(?:[.,]\d{1,2})?)(?:[ \t]?k[ \t]?${PAY_MARK}?${PAY_YEARLY}?${PAY_JOIN}|-)${PAY_MARK}?[ \t]?$`, 'iu');
const PAY_AFTER_401K = new RegExp(String.raw`^[ \t]?${PAY_MARK}?${PAY_YEARLY}?${PAY_JOIN}${PAY_MARK}?[ \t]?(\d{3}(?:[.,]\d{1,2})?)[ \t]?k(?![\p{L}\d])`, 'iu');
const PAY_MARK_BEFORE = new RegExp(String.raw`${PAY_MARK}[ \t]?$`, 'iu');
const PAY_MARK_AFTER = new RegExp(String.raw`^[ \t]?${PAY_MARK}(?![ \t]?\d)`, 'iu');
// Words that make even "$250K - $401K match" the plan.
const PLAN_WORDS_RE = /^[ \t]*\(?(?:(?:with|w\/)[ \t]*)?(?:an?[ \t]+)?(?:(?:up[ \t]+to[ \t]+)?\d+(?:[.,]\d+)?[ \t]?%[ \t]+)?(?:(?:company|employer)[ \t]+)?(?:match|plans?\b|contribution|savings|retirement)/i;
// What follows a range: its currency, its period, or the end of the phrase.
// "$250K - 401k, dental" is a list, so an unmarked 401k needs one of these.
const PAY_RANGE_END = new RegExp(String.raw`^(?:[ \t]*(?:$|[).]|\r?\n(?![ \t]*[-*•])|${PAY_MARK}(?![ \t]?\d)|(?:an?|annual(?:ly)?|yearly|base|gross|salary)\b)|${PAY_YEARLY})`, 'iu');

/** Name the retirement plan in words, leaving a 401K that is a bound of a pay range. */
function withoutRetirementPlan(gapped) {
  // A gap reads as the blank it stands for; it is one character, so offsets match.
  const text = gapped.replaceAll(REMOVED_GAP, ' ');
  return gapped.replace(RETIREMENT_PLAN_RE, (match, at) => {
    if (match.includes('(')) return 'retirement plan';
    const before = text.slice(Math.max(0, at - 40), at);
    const after = text.slice(at + match.length);
    if (PLAN_WORDS_RE.test(after)) return 'retirement plan';
    // "$150K - 401k" lists a benefit: without a currency of its own, 401K has to
    // be nearer to the other bound.
    const marked = PAY_MARK_BEFORE.test(before) || PAY_MARK_AFTER.test(after);
    const isBand = (lo, hi, rest) => lo > 0 && lo <= hi && hi <= lo * (marked ? MAX_SALARY_SPREAD : 2)
      && (marked || PAY_RANGE_END.test(rest));
    const thousands = (m) => Number(m[1].replace(',', '.'));
    const lower = PAY_BEFORE_401K.exec(before);
    if (lower && isBand(thousands(lower), 401, after)) return match;
    const upper = PAY_AFTER_401K.exec(after);
    if (upper && isBand(401, thousands(upper), after.slice(upper[0].length))) return match;
    return 'retirement plan';
  });
}

export function parseCompText(raw, options = {}) {
  if (typeof raw === 'string') raw = withoutBonusFigures(expandIndianAmounts(raw.replaceAll(REMOVED_GAP, ' ').replace(/[\u2012-\u2015\u2212]/g, '-')));
  if (!raw || typeof raw !== 'string') return null;
  const spaced = raw.replace(/[\u2012-\u2015\u2212]/g, '-').replace(/[\u00a0\u2009\u202f]/g, ' ');
  const plain = spaced.replace(RETIREMENT_PLAN_RE, 'retirement plan');
  const read = parsePayText(plain, options);
  const kept = withoutRetirementPlan(spaced);
  if (kept === plain) return read;
  // The 401K band can be the one that shows two currencies or periods in the
  // text, and then no figure stands for the job.
  if (!consistentBands(payText(kept))) return null;
  // A 401K taken for pay has to give the range parser one more band. When it
  // does not, for a currency that parser cannot read say, the text is read
  // without it.
  const bandCount = (p) => (p && !p.single ? p.bands : 0);
  const withBound = parsePayText(kept, options);
  return bandCount(withBound) > bandCount(read) ? withBound : read;
}

// A work schedule is neither a pay period nor a band, so it is gone before any of
// them is read. The locale-grouped amounts are read first, on the text that still
// has its separators.
const gappedPayText = (source) => withoutSchedule(groupAmounts(normalizeEuropeanAmounts(source)), REMOVED_GAP);
const payText = (source) => gappedPayText(source).replaceAll(REMOVED_GAP, ' ');

// Indian postings count pay in lakh (100,000) and crore (10,000,000), and "LPA"
// is lakh per annum: "₹18-24 LPA", "12-15 lakhs per annum", "₹80 lakh - ₹1.2
// crore". Without the unit "₹18-24" was stored as an hourly rate. Each figure is
// written out ("₹1800000 - 2400000 per annum") before anything else reads it.
//
// The unit also counts people and downloads ("50 lakh users"), so a figure with
// no currency needs LPA, a pay period after it or a pay word before it. The short
// "L" and "Cr" need the currency or the pay word. "Rs." before a figure is the rupee sign.
const RUPEE = String.raw`(?:₹|(?<![A-Za-z])(?:INR|[Rr][Ss]\.?))[ \t]*`;
const LAKH_NUM = String.raw`(?<![\d.,])\d{1,5}(?:,\d{2,3}){0,3}(?:\.\d{1,3})?`;
const LAKH_UNIT = String.raw`(?:lpa|lakhs?|lacs?|crores?|cr|l)(?![\p{L}\d])`;
const LAKH_RE = new RegExp(String.raw`(?:(${RUPEE})?(${LAKH_NUM})(?:[ \t]?(${LAKH_UNIT}))?([ \t]*(?:-|to|and)[ \t]*))?(${RUPEE})?(${LAKH_NUM})(\+)?[ \t]?(${LAKH_UNIT})(\+(?![ \t]*(?!per\b|p\.?a\b)[\p{L}\d]))?`, 'giu');
const LAKH_PERIOD_AFTER = /^(?:\.?[ \t]*(?:\/(?![ \t]*(?:[₹\d]|inr\b|rs\b))|(?:per|an?)\b|p\.?[ \t]?(?:a|(?:c\.?[ \t]?)?m)\b|(?:annual|year|month)ly\b)|[ \t]*ctc\b)/i;
const LAKH_PAY_BEFORE = /\b(?:ctc|salary|pay|package|compensation|stipend)\b[^\d.;\n]{0,25}$/i;
// Other countries count in lakh too, and some call their money rupees ("Rs. 2 lakh
// PKR"). This module does not store those currencies, so such a figure stays as it is.
const LAKH_ELSEWHERE = ['PKR', 'BDT', 'NPR', 'LKR', 'BTN', 'AFN', 'MVR', 'MMK', 'MUR', 'SCR'].join('|');
const OTHER_MONEY_AFTER = /^[ \t]*(?:(?:US|Pakistani|Nepal(?:i|ese)|Sri Lankan|Mauritian)[ \t]+(?:dollars?|rupees?)|dollars?|euros?|pounds?|yen|yuan|dirhams?|ri?yals?|dinars?|taka|kyats?|ringgit|francs?)\b/i;
const PEOPLE_AFTER = /^\+?[ \t]+(?:[a-z]+[ \t]+)?(?:users|customers|clients|people|members|subscribers|students|downloads|installs|visitors|transactions|orders|records|rows|requests)\b/i;
const ELSEWHERE_RE = new RegExp(`(?<![A-Za-z])(?:${LAKH_ELSEWHERE})(?![A-Za-z])`);
const ELSEWHERE_BEFORE = new RegExp(`(?<![A-Za-z])(?:${LAKH_ELSEWHERE})[ \\t:.()-]*$`);
const ELSEWHERE_AFTER = new RegExp(`^[ \\t]*\\(?(?:${LAKH_ELSEWHERE})(?![A-Za-z])(?![ \\t]*\\d)`);
const CODE_BEFORE = new RegExp(`(?:[$€£¥]|(?<![A-Za-z])(?:${ISO_CURRENCIES.join('|')})[ \\t:.()-]*)[ \\t]*$`);
const CODE_AFTER = new RegExp(`^[ \\t]*(?:([$€£¥])|\\(?(?:${ISO_CURRENCIES.join('|')})(?![A-Za-z]))(?![ \\t]*\\d)`);
// "revenue of ₹50 crore", "raised ₹50 crore", "a ₹500 crore company": the company's
// money. Beside the posted pay it would count as a second amount.
const COMPANY_MONEY_BEFORE = /(?:\b(?:revenues?|turnover|valuation|funding|investments?|arr|gmv|aum)(?:[ \t]*[:(-]|[ \t]+(?:of|is|was|at|over|above|crossed|exceeds|exceeding|around|about|approx\.?|nearly|more|than|worth))*|\b(?:raised|raising|secured|grossed|valued|funded|backed|invested)\b[^\d.,;\n]{0,25})[ \t]*$/i;
const COMPANY_MONEY_AFTER = /^\+?[ \t]+(?:(?:in|of|annual|yearly|total|per annum)[ \t]+)*(?:revenues?|turnover|valuation|funding|investments?|arr|gmv|aum|sales|budgets?|portfolio|p&l|seed|(?:pre-)?series|round|fund|company|business|firm|group|startup)\b/i;

// "₹5 lakh health insurance", "medical cover of ₹5 lakh", "+ ₹1 lakh relocation": extras.
const BENEFIT_BEFORE = /\b(?:insurance|mediclaim|cover(?:age)?|gratuity|relocation(?:[ \t]+(?:allowance|assistance|support|package))?)(?:[ \t]*:|[ \t]+(?:of|is|worth|for|up to|upto))*[ \t]+$/i;
const BENEFIT_AFTER = /^\+?[ \t]+(?:(?:of|in|as|for|towards?|group|health|medical|life|term|accident|accidental|family|personal|annual|free|variable|travel|housing)[ \t]+)*(?:insurance|mediclaim|cover(?:age)?|esops?|rsus?|variable|relocation|retention|gratuity|allowance)\b/i;
const MONTHLY_BEFORE = /\b(?:monthly|per month)\b[^\d.,;]*$/i;
// The rest of a range that the figure opens: "₹1,25,000[ - ₹2,00,000] per month".
const RANGE_REST = /^[ \t]*(?:-|to)[ \t]*(?:₹|INR|Rs\.?)?[ \t]*\d[\d,]*/i;
const PERIOD_AFTER = /^(?:\/-)?\.?[ \t(]*(?:(?:\/|per\b|an?\b)[ \t]*(?:calendar[ \t]+)?(?:annum|year|yr|month|mo)\b|p\.?[ \t]?(?:a|(?:c\.?[ \t]?)?m)\b|(?:annual|year|month)ly\b)/i;
const MOST_BEFORE = /\b(?:up to|upto|max(?:imum|\.)?(?:[ \t]+of)?)[ \t:]*$/i;
const MONTH_AFTER = /^(?:\/-)?\.?[ \t(]*(?:(?:\/|per\b|an?\b)[ \t]*(?:calendar[ \t]+)?(?:month|mo)\b|monthly\b|p\.?[ \t]?(?:c\.?[ \t]?)?m\b)/i;
const MONTH_LABEL_BEFORE = /(?:\bmonthly\b|(?:^(?=.{0,59}$)|[.;|\n])[^\d.;|\n]*\bper month\b)\)?[^\d.,;()|/]*$/i;
function monthly(before, after) {
  const rest = after.replace(RANGE_REST, '');
  return MONTH_AFTER.test(rest) || (MONTH_LABEL_BEFORE.test(before) && !LAKH_PERIOD_AFTER.test(rest));
}
// "Pune: ₹18-24 lakh; Bengaluru: ₹30-40 lakh": a range with a name of its own in front.
const OWN_CLAUSE_BEFORE = /(?:^|[;|\n])[^\d;|\n]*:[ \t]*$/;
const DROPPED = '\uE000';
// The figure goes with its "+", its "maximum" and its period, or "₹1.5 lakh per month ($22,000 a year)" makes the dollars monthly.
const DROPPED_RE = new RegExp(String.raw`(?:(?<=[ \t])\+[ \t]*)?(?:(?<=(?:^|[,;:(|+]|\b(?:and|with|plus))[ \t]*)max(?:imum|\.)?[ \t][^\d.,;:|()+\n]{0,40}|\b(?:up to|upto)[ \t]+)?${DROPPED}+(?:\/-)?(?:\.?[ \t]*(?:(?:\/|per\b|an?\b)[ \t]*(?:calendar[ \t]+)?(?:annum|year|yr|month|mo)\b|p\.?[ \t]?(?:a|(?:c\.?[ \t]?)?m)\b\.?|(?:annual|year|month)ly\b))?`, 'gi');
// A figure in another currency, or a range of two.
const FOREIGN_CODE = `(?<![A-Za-z])(?:${ISO_CURRENCIES.filter((c) => c !== 'INR').join('|')})(?![A-Za-z])`;
const FOREIGN_NUM = String.raw`(?<![\d.,])\d+(?:[.,]\d+)*(?:[ \t]\d{3}(?!\d)){0,3}(?:[ \t]?[kK](?![A-Za-z]))?`;
const FOREIGN_FIGURE = String.raw`(?:(?:[$€£¥]|${FOREIGN_CODE}[ \t]?[$€£¥]?)[ \t]?${FOREIGN_NUM}(?:[ \t]?(?:[€£]|${FOREIGN_CODE}))?|${FOREIGN_NUM}[ \t]?(?:[€£]|${FOREIGN_CODE}))`;
const FOREIGN_RE = new RegExp(String.raw`${FOREIGN_FIGURE}(?:[ \t]*(?:-|to|and)[ \t]*(?:${FOREIGN_FIGURE}|${FOREIGN_NUM}))?`, 'g');
// "$50,000 training budget", "$100k AWS credits", "stock worth $50,000", "$2M in deals": not pay.
const FOREIGN_EXTRA = String.raw`equity|stocks?|shares|options|esops?|rsus?|credits?|grants?|relocation|insurance|cover(?:age)?|allowance|reimbursements?|sign(?:ing)?[ -]?on|joining`;
const FOREIGN_BUSINESS = String.raw`deals?|quotas?|contracts?|accounts?|projects?|budgets?|portfolios?|pipeline`;
const FOREIGN_EXTRA_BEFORE = new RegExp(String.raw`(?:\b(?:${FOREIGN_EXTRA}|acv|aov|spend|(?:deal|ticket|order)[ \t]+(?:sizes?|values?))(?:[ \t]*:|[ \t]+(?:of|is|worth|valued at|for|from|up to|upto))*|\b(?:${FOREIGN_BUSINESS})[ \t]+(?:of|worth|from|between|over|above|up to|upto|exceeding))[ \t]*$`, 'i');
// Not "$120,000 travel nurse" or "$120,000 accounts manager": there the noun belongs to the job.
const FOREIGN_EXTRA_AFTER = new RegExp(String.raw`^\+?(?:[ \t]?(?:[mb]|[mb]n|million|billion)\b|[ \t]+(?:(?!(?:and|or|plus|with|per|an?|base|basic|salary|pay|ctc|gross|total|package|compensation)\b)[\w&'-]+[ \t]+){0,3}(?:${FOREIGN_EXTRA}|${FOREIGN_BUSINESS}|training|learning|education|wellness|equipment|laptop|travel)\b(?![ \t]+(?:[\w&'-]+[ \t]+)?(?:managers?|nurses?|agents?|executives?|engineers?|leads?|analysts?|officers?|associates?|specialists?|coordinators?|directors?|consultants?|trainers?|traders?|heads?|roles?|jobs?|positions?)\b))`, 'i');
// The same in lakh, and "sales target of ₹20 lakh", "education assistance ₹2 lakh".
const DEALS_BEFORE = new RegExp(String.raw`${FOREIGN_EXTRA_BEFORE.source}|\b(?:(?:sales|revenue|collections?|business|booking|monthly|quarterly)[ \t]+targets?|assistance|loans?)(?:[ \t]*:|[ \t]+(?:of|is|worth|up to|upto))*[ \t]*$`, 'i');

// "$100,000 - $120,000 (India: 18-24 LPA)" states the pay twice. Read together the
// two would make one range, so the figure in lakh gives way to the other currency.
// An extra in the other currency goes instead. `clauses` leaves a market figure out.
function foreignMoney(text, clauses = (t) => t) {
  const masked = text.replace(LAKH_RE, (match) => DROPPED.repeat(match.length));
  if (masked === text) return { foreignPay: false, kept: text };
  let kept = text;
  const rest = masked.replace(FOREIGN_RE, (figure, at) => {
    const before = masked.slice(Math.max(0, at - 60), at);
    const after = masked.slice(at + figure.length, at + figure.length + 60);
    const label = FOREIGN_EXTRA_AFTER.exec(after) ?? COMPANY_MONEY_AFTER.exec(after);
    const lead = FOREIGN_EXTRA_BEFORE.exec(before) ?? COMPANY_MONEY_BEFORE.exec(before);
    if (!label && !lead) return figure;
    // Its label ("annual training budget") and its "+" go with it. The length stays.
    const own = lead ? before.length - lead.index : 0;
    const from = at - own - /(?:[ \t]\+[ \t]*)?$/.exec(before.slice(0, before.length - own))[0].length;
    const to = at + figure.length + (label?.[0].length ?? 0);
    kept = `${kept.slice(0, from)};${' '.repeat(to - from - 1)}${kept.slice(to)}`;
    return ' ';
  });
  const left = clauses(rest).replace(DROPPED_RE, '; ');
  const pay = /[$€£¥]|[A-Z]{3}/.test(left) ? parseCompText(left) : null;
  // No reading, "$100,000 | £70,000" say: still two salaries, so the lakh figure must not join them.
  if (!pay) return { foreignPay: (withoutBonusFigures(left).match(FOREIGN_RE) ?? []).some((figure) => /\d[ \t]?[kK]|\d{2}[.,]?\d{3}/.test(figure)), kept };
  if (!pay.currency || pay.currency === 'INR') return { foreignPay: false, kept };
  // A small single amount is a stipend or a budget, not the pay.
  const hourly = pay.period === 'hour' && (!pay.single || pay.statedPeriod === 'hour');
  return { foreignPay: hourly || (pay.max ?? pay.min) >= 10_000, kept };
}
const isBonus = (before, figure, after) => !maskedBonusFigures(`${before}₹${figure}${after}`).startsWith(`₹${figure}`, before.length);
// Figures that are pay, and not a bonus, an extra or the company's money, by position.
const fullRupeePay = (masked) => new Map([...masked.matchAll(FULL_RUPEES_RE)].flatMap((m) => {
  const before = m.input.slice(Math.max(0, m.index - 60), m.index);
  const after = m.input.slice(m.index + m[0].length, m.index + m[0].length + 40);
  if ([COMPANY_MONEY_BEFORE, BENEFIT_BEFORE].some((re) => re.test(before)) || [COMPANY_MONEY_AFTER, BENEFIT_AFTER].some((re) => re.test(after))) return [];
  const figure = Number(m[0].replace(/\D/g, ''));
  return [[m.index, monthly(before, after) ? figure * 12 : figure]];
}));

const LAKH_TO_FULL_RE = new RegExp(String.raw`(${RUPEE})?(${LAKH_NUM})[ \t]?(lakhs?|lacs?|crores?|cr|l)([ \t]*(?:-|to)[ \t]*)(${RUPEE})?(\d{1,3}(?:,\d{2,3})*,\d{2},\d{3}|\d{6,})(?![\d,]*\d|[ \t]?${LAKH_UNIT})`, 'giu');
// Rupees written out in full, "₹15,00,000 CTC": the pay, in a text that also has a lakh figure.
const FULL_NUM = String.raw`(?:\d{1,3}(?:,\d{2,3})*,\d{2},\d{3}|\d{1,3}(?:,\d{3}){2,}|\d{3},\d{3}|\d{6,})(?!,?\d)`;
const FULL_RUPEES_RE = new RegExp(`${RUPEE}${FULL_NUM}`, 'g');
const FULL_PAY_RE = new RegExp(String.raw`${RUPEE}(${FULL_NUM})(?:[ \t]*(?:-|to)[ \t]*(?:${RUPEE})?(${FULL_NUM}))?\+?`, 'g');
// A pay word that opens its clause. In "₹15,00,000 CTC + ₹1 lakh" it belongs to the first figure.
const LAKH_LABEL_BEFORE = /(?:^|[.;|\n])[^\d.;|\n]*\b(?:ctc|salary|pay|package|compensation|stipend)\b[^\d.;\n]{0,25}$/i;

// "₹15,00,000 per annum (₹1.25 lakh per month)", "₹18-24 LPA (minimum ₹18,00,000, maximum
// ₹24,00,000)": the same pay, stated again. One statement stays: a range before a single
// figure, a yearly one before a monthly one, and otherwise the first. What only the other
// says, that the figure is per year or "up to", is added to it. `marked` tells it from an
// extra given twice.
function repeatedPay(statements) {
  const rank = (s) => (s.low === s.high ? 2 : 0) + (s.month ? 1 : 0);
  const kept = [];
  const edits = new Map();
  for (const s of [...statements].sort((a, b) => rank(a) - rank(b) || a.at - b.at)) {
    const same = kept.find((k) => [s.low, s.high].every((n) => near(n, k.low) || near(n, k.high)));
    if (!same) {
      kept.push(s);
      continue;
    }
    edits.set(s.at, DROPPED);
    const { lead = '', plus = '', period = '', marked = same.marked } = edits.get(same.at) ?? {};
    const single = same.low === same.high;
    edits.set(same.at, {
      marked: marked || s.marked,
      lead: lead || (single && s.most && !same.most ? 'up to ' : ''),
      plus: plus || (single && s.plus && !same.plus ? '+' : ''),
      period: period || (!same.dated && (s.dated || same.month) ? ` per ${same.month ? 'month' : 'annum'}` : ''),
    });
  }
  return edits;
}

// "Monthly salary: ₹1.5 lakh per month (18 LPA)": without its figure, the label would make
// the yearly one monthly. Not "₹1.5 lakh monthly + ₹1 lakh", where it belongs to another.
function monthLabelsOf(text, at) {
  let from = at;
  while (from > 0 && at - from < 200 && !/[\d.;|\n]/.test(text[from - 1])) from--;
  if (from > 0 && !/[.;|\n]/.test(text[from - 1])) return [];
  return [...text.slice(from, at).matchAll(/(?<!\b(?:paid|payable|credited)[ \t]+)\b(?:monthly|per month)\b/gi)]
    .map((label) => [from + label.index, label[0], '']);
}

// `clauses` leaves out what a clause says about the market and not about this job.
function expandIndianAmounts(written, clauses) {
  if (!/lpa|lakh|lac|cr|\d\s?l|rs/i.test(written)) return written;
  // "₹18 lakh - ₹24,00,000": the upper bound is in full rupees, so the lower one is written out too.
  const spaced = written.replace(/[\u00a0\u202f]/g, ' ');
  const read = spaced.replace(LAKH_TO_FULL_RE, (match, sign1, lo, unit, join, sign2, hi) => (
    sign1 || sign2 ? `₹${Math.round(Number(lo.replace(/,/g, '')) * (/^c/i.test(unit) ? 10_000_000 : 100_000))}${join}₹${hi}` : match));
  const { foreignPay, kept } = foreignMoney(read, clauses);
  const text = foreignPay ? read : kept;
  const rupeesElsewhere = ELSEWHERE_RE.test(text);
  const factor = (unit) => (/^c/i.test(unit) ? 10_000_000 : 100_000);
  const plain = (num, own, shared) => {
    const n = Number(num.replace(/,/g, ''));
    // "₹50,000 - 2 lakh": a bound with no unit of its own that is already in rupees.
    return String(!own && n >= 1000 ? n : Math.round(n * factor(own ?? shared)));
  };
  // The figure marked as the pay. A bare "₹1 lakh" beside it, or a smaller range, is something else.
  const masked = maskedBonusFigures(text);
  // "Posted range: ₹1.5-2 lakh per month; market: ₹18-24 LPA": the second is no pay, and no restatement.
  const estimates = clauses ? clauseSpans(text).filter(([from, to]) => clauses(text.slice(from, to)) === '') : [];
  const isEstimate = (at) => estimates.some(([from, to]) => from <= at && at < to);
  const inFull = new Map([...fullRupeePay(masked)].filter(([at]) => !isEstimate(at)));
  let payStated = Math.max(0, ...inFull.values());
  let inLakh = false;
  const statements = [];
  let repeated = null;
  const state = (at, before, after, low, high, marked, perYear, plus) => {
    const month = !perYear && monthly(before, after);
    const scale = month ? 12 : 1;
    statements.push({
      at, low: low * scale, high: high * scale, marked, month, dated: perYear || PERIOD_AFTER.test(after), most: MOST_BEFORE.test(before), plus,
    });
  };
  const writeOut = (match, sign1, lo, unit1, join, sign2, hi, plus1, unit2, plus2, at) => {
    const before = text.slice(Math.max(0, at - 60), at);
    const after = text.slice(at + match.length, at + match.length + 40);
    const units = [unit1, unit2].filter(Boolean);
    const perYear = units.some((u) => /^lpa$/i.test(u));
    if (ELSEWHERE_BEFORE.test(before) || ELSEWHERE_AFTER.test(after) || OTHER_MONEY_AFTER.test(after)) return match;
    if (rupeesElsewhere && /^rs/i.test(sign1 ?? sign2 ?? '')) return match;
    if (!perYear && (COMPANY_MONEY_BEFORE.test(before) || COMPANY_MONEY_AFTER.test(after))) return match;
    // Dropped, because "₹5 lakh" left as it is would count as ₹5.
    if (!perYear && (BENEFIT_BEFORE.test(before) || BENEFIT_AFTER.test(after) || DEALS_BEFORE.test(before))) return DROPPED;
    const codeAfter = CODE_AFTER.exec(after);
    const otherCurrency = !sign1 && !sign2 && (CODE_BEFORE.test(before) || codeAfter);
    if (!sign1 && !sign2 && !otherCurrency) {
      const short = units.some((u) => /^(?:l|cr)$/i.test(u));
      const paid = perYear || LAKH_PAY_BEFORE.test(before) || (!short && LAKH_PERIOD_AFTER.test(after));
      if (!paid || (!perYear && PEOPLE_AFTER.test(after))) return match;
    }
    if (foreignPay && !otherCurrency) return DROPPED;
    const low = Number(plain(lo ?? hi, unit1, unit2));
    const high = Number(plain(hi, unit2));
    const fromFull = lo !== undefined && !unit1 && low === Number(lo.replace(/,/g, '')); // "₹18,00,000 - ₹24 lakh"
    const again = repeated?.get(at);
    if (again === DROPPED) return DROPPED;
    const marked = perYear || LAKH_PERIOD_AFTER.test(after) || LAKH_LABEL_BEFORE.test(before);
    // "₹2-5 crore deals", beside the pay. Alone, "₹12 lakh contract" can be the pay itself.
    if (!marked && payStated > 0 && FOREIGN_EXTRA_AFTER.test(after)) return DROPPED;
    if (!otherCurrency && !fromFull) {
      inLakh = true;
      if (!repeated && !isEstimate(at) && !isBonus(before, high, after)) state(at, before, after, low, high, marked, perYear, Boolean(plus1 ?? plus2));
    }
    if (marked && !isEstimate(at)) payStated = Math.max(payStated, low);
    else if (!marked && !otherCurrency && !fromFull && !again?.marked && !isEstimate(at)) {
      const band = high > payStated / 2 && OWN_CLAUSE_BEFORE.test(before);
      if (lo === undefined ? payStated > 0 : high <= payStated && !band) return DROPPED;
    }
    if (!otherCurrency) inLakh = true;
    // "2 lakh $": the parser reads a dollar sign only in front of the figure.
    const sign = otherCurrency ? (codeAfter?.[1] ?? '') : '₹';
    const from = lo === undefined ? '' : `${sign}${plain(lo, unit1, unit2)}${join}`;
    return `${again?.lead ?? ''}${from}${sign}${plain(hi, unit2)}${plus1 ?? plus2 ?? again?.plus ?? ''}${perYear ? ' per annum' : again?.period ?? ''}`;
  };
  const inLakhs = [...text.matchAll(LAKH_RE)];
  for (const m of inLakhs) writeOut(...m, m.index); // finds the marked figure, which may come last
  const overlapsLakh = (m) => inLakhs.some((l) => l.index < m.index + m[0].length && m.index < l.index + l[0].length);
  const full = statements.length === 0 ? [] : [...text.matchAll(FULL_PAY_RE)].filter((m) => inFull.has(m.index) && !overlapsLakh(m));
  for (const m of full) {
    const [low, high] = [m[1], m[2] ?? m[1]].map((n) => Number(n.replace(/\D/g, '')));
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 40);
    state(m.index, text.slice(Math.max(0, m.index - 60), m.index), after, low, high, true, false, m[0].endsWith('+'));
  }
  repeated = repeatedPay(statements);
  // "18 LPA, ₹5,00,000 health insurance"
  const benefits = statements.length === 0 ? [] : [...text.matchAll(FULL_PAY_RE)].filter((m) => !overlapsLakh(m)
    && (BENEFIT_BEFORE.test(text.slice(Math.max(0, m.index - 60), m.index)) || BENEFIT_AFTER.test(text.slice(m.index + m[0].length, m.index + m[0].length + 40))));
  const source = inLakh ? text : read;
  const edits = [...source.matchAll(LAKH_RE)].map((m) => [m.index, m[0], writeOut(...m, m.index)]);
  for (const m of full) {
    const again = repeated.get(m.index);
    if (again) edits.push([m.index, m[0], again === DROPPED ? DROPPED : `${again.lead}${m[0]}${again.plus}${again.period}`]);
  }
  for (const m of benefits) edits.push([m.index, m[0], DROPPED]);
  for (const [at, , figure] of [...edits]) {
    if (figure === DROPPED) edits.push(...monthLabelsOf(source, at));
  }
  let expanded = '';
  let done = 0;
  for (const [at, match, figure] of edits.sort((a, b) => a[0] - b[0])) {
    expanded += source.slice(done, at) + figure;
    done = at + match.length;
  }
  const out = (expanded + source.slice(done)).replace(DROPPED_RE, '; ')
    .replace(/(?<![A-Za-z])(?:Rs\.?|[Rr][Ss]\.)[ \t]?(?=\d[\d,]{3}|\d{1,3}[ \t]?[kK]\b)/g, (sign) => (rupeesElsewhere ? sign : '₹'));
  // Text with no such figure goes on exactly as written, its spaces included.
  return out === spaced ? written : out;
}

function parsePayText(source, { bareAmounts = false } = {}) {
  const gapped = gappedPayText(source);
  const text = gapped.replaceAll(REMOVED_GAP, ' ');
  if (!consistentBands(text)) return null;
  const unit = detectPeriod(text);
  let hourly = unit?.period === 'hour';
  // "150,000 - 200,000 USD": an ISO code marks bare numbers as money.
  // A currency word ("45.000 - 60.000 euros") marks the figures as money the
  // way an ISO code does; the currency itself is read by detectCurrency.
  const isoCode = bareAmounts || ISO_RE.test(text);
  const euroAmounts = euroFigures(text);
  const isEuroAmount = (token) => euroAmounts.has(String(token).replace(/\s+/g, ''));
  const scale = unit && !hourly ? unit.scale : 1;
  // Amounts only: drop period words ("$17.25 hourly - $28 hourly") and ISO codes
  // ("USD 101,120 - USD 139,040") so they cannot sit between two bounds. The
  // period words go first: the UK shorthand is read only after a money figure,
  // and in "GBP 500pd" the code is that figure's only mark.
  const gappedAmounts = withoutPeriodWords(text, gapped)
    .replace(ISO_STRIP_RE, '');
  const amounts = gappedAmounts.replaceAll(REMOVED_GAP, ' ');
  // "$30.00-$35.00" with no period stated is an hourly rate, not $30 a year.
  let periodInferred = false;
  if (!unit) {
    const small = [...amounts.matchAll(RANGE_RE)].map((m) => [parseAmount(m[1]), parseAmount(m[2])])
      .find(([a, b]) => a && b && (a.money || b.money) && !a.k && !b.k && a.n >= 7 && b.n <= 500 && a.n <= b.n);
    if (small) { hourly = true; periodInferred = true; }
  }
  const floor = hourly ? 5 : 1000;
  // A daily or weekly figure is small; judge it before annualising.
  const minRaw = unit && ['day', 'week', 'fortnight'].includes(unit.period) ? 50 : null;

  const bands = [];
  for (const m of amounts.matchAll(RANGE_RE)) {
    const a = parseAmount(m[1]);
    const b = parseAmount(m[2]);
    if (!a || !b || !(a.money || b.money || a.k || b.k || isoCode || isEuroAmount(m[1]) || isEuroAmount(m[2]))) continue;
    // "$180-240K": the K on the upper bound applies to a bare lower bound.
    if (b.k && !a.k && a.n < 1000) a.n *= 1000;
    if (minRaw != null && (a.n < minRaw || b.n < minRaw)) continue;
    const lo = a.n * scale;
    const hi = b.n * scale;
    if (lo < floor || hi < floor || hi < lo) continue;
    bands.push([lo, hi]);
  }

  let single = false;
  let upTo = false;
  let floorOnly = false;
  if (bands.length === 0) {
    const singles = [];
    for (const m of amounts.matchAll(SINGLE_RE)) {
      const a = parseAmount(m[0]);
      if (!a || !(a.money || a.k || isoCode || isEuroAmount(m[0]))) continue;
      if (minRaw != null && a.n < minRaw) continue;
      const v = a.n * scale;
      if (v >= floor) singles.push({ v, at: m.index });
    }
    if (singles.length !== 1) return null;
    single = true;
    const [{ v: figure, at }] = singles;
    // Everything before the figure, not a window of it: a window can start inside
    // a word and read the "ab" of "Grab" as a floor.
    const before = gappedAmounts.slice(0, at);
    if (UP_TO_RE.test(text) || LOCAL_UP_TO_BEFORE_RE.test(before)) {
      upTo = true;
      bands.push([null, figure]);
    } else if (FLOOR_ONLY_RE.test(text) || LOCAL_FLOOR_BEFORE_RE.test(before)) {
      floorOnly = true;
      bands.push([figure, null]);
    } else {
      bands.push([figure, figure]);
    }
  }

  const los = bands.map((b) => b[0]).filter((v) => v != null);
  const his = bands.map((b) => b[1]).filter((v) => v != null);
  return {
    min: los.length ? Math.min(...los) : null,
    max: his.length ? Math.max(...his) : null,
    currency: detectCurrency(text),
    period: hourly ? 'hour' : 'year',
    type: detectType(text),
    bands: bands.length,
    single,
    upTo,
    floorOnly,
    periodInferred,
    // The period the figure is written in, before the yearly or hourly scaling
    // above; null when the text names none.
    statedPeriod: unit?.period ?? null,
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

function clauseSpans(line) {
  const breaks = [...line.matchAll(new RegExp(CLAUSE_BREAK_SRC, 'gi'))];
  return [0, ...breaks.map((b) => b.index + b[0].length)].map((from, i) => [from, breaks[i]?.index ?? line.length]);
}

function clauseAround(line, start, end) {
  let from = 0;
  for (const b of line.slice(0, start).matchAll(new RegExp(CLAUSE_BREAK_SRC, 'gi'))) from = b.index + b[0].length;
  const next = new RegExp(CLAUSE_BREAK_SRC, 'i').exec(line.slice(end));
  return line.slice(from, next ? end + next.index : line.length);
}

const withoutEstimates = (line) => line.split(new RegExp(CLAUSE_BREAK_SRC, 'i'))
  .filter((clause) => JD_RE.test(clause) || !(ESTIMATE_RE.test(clause) || THIRD_PARTY_RE.test(clause))).join('; ');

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
 * A `parsed` result also carries statedPeriod: the period the chosen figure is
 * written in (parseCompText's statedPeriod), which the evidence line alone can
 * misstate when it holds other period words.
 *
 * @returns {{status:'structured'|'parsed'|'ambiguous'|'none', fields:object|null, reason:string, evidence?:string[], statedPeriod?:string|null}}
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
        reason: existing ? `posted advertised_comp replaces comp_source ${existing.comp_source}` : 'advertised_comp',
        evidence: [adv],
        statedPeriod: parsed.statedPeriod,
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
  const lines = scope.split(/\n|(?<=[.;])\s+(?=[A-Z*])/).map((l) => l.trim()).filter(Boolean);
  const jd = [];
  const est = [];
  const other = [];
  for (const written of lines) {
    const dashed = written.replace(/[\u2012-\u2015\u2212]/g, '-');
    // "Posted range ₹18-24 LPA; market $100,000 - $120,000": the dollars are not the posted pay.
    const expanded = expandIndianAmounts(dashed, JD_RE.test(dashed) ? withoutEstimates : undefined);
    const inLakh = expanded !== dashed;
    const line = inLakh ? withoutBonusFigures(expanded) : dashed;
    const thirdParty = THIRD_PARTY_RE.test(line);
    const jdLine = !thirdParty && JD_RE.test(line) && !JD_NEGATION_RE.test(line);
    const estLine = thirdParty || ESTIMATE_RE.test(line);
    for (const m of line.matchAll(RANGE_RE)) {
      // A range right after "candidate's target" / "current baseline" is the
      // candidate's own pay, not the job's; skip just that range.
      if (CANDIDATE_RE.test(line.slice(Math.max(0, m.index - 60), m.index))) continue;
      const end = m.index + m[0].length;
      if (CANDIDATE_AFTER_RE.test(line.slice(end))) continue;
      const tail = line.slice(end, end + 30).split(/\d/)[0];
      // "Monthly salary: ₹1.5-2 lakh": the period stands before the range, in its own
      // clause. A range in full rupees is read as it always was.
      const period = inLakh && !dashed.includes(m[0].trim()) && MONTHLY_BEFORE.test(line.slice(0, m.index)) && !LAKH_PERIOD_AFTER.test(tail) ? ' per month' : '';
      const parsed = parseCompText(m[0] + period + tail);
      if (!parsed || parsed.single) continue;
      parsed.type = detectType(line.slice(Math.max(0, m.index - 40), end + 30));
      const hit = { line: written, parsed };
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
    return { status: 'parsed', fields: fieldsFrom(p, jdSource), reason: 'JD range in text', evidence: [jdD[0].line], statedPeriod: p.statedPeriod };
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
 * report has no Machine Summary fence.
 */
export function writeCompFields(md, fields) {
  const fence = machineSummaryFence(md);
  if (!fence) return null;
  // A summary written as JSON is updated as JSON: appending block-style YAML
  // keys after a JSON object leaves a document no reader can parse (#8921).
  if (fence.body.trim().startsWith('{')) {
    let parsed;
    try {
      parsed = JSON.parse(fence.body);
    } catch {
      return null;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    for (const key of COMP_FIELDS) parsed[key] = fields[key] ?? null;
    const eol = /\r\n$/.test(md.slice(0, fence.start)) ? '\r\n' : '\n';
    const body = JSON.stringify(parsed, null, 2).split('\n').join(eol);
    return md.slice(0, fence.start) + body + md.slice(fence.end);
  }
  // An empty fence ends where its closing line starts: the block then brings
  // its own line break and takes its line ending from the opening fence line.
  const empty = fence.body === '';
  const lines = empty ? [] : fence.body.split('\n');
  // The mapping may be indented as a whole (an indented fence keeps its
  // indent on every line): match and write keys at the first key's indent.
  const pad = lines.map((l) => /^( *)[^\s#]/.exec(l)).find(Boolean)?.[1] ?? '';
  const keyed = (l, re) => l.startsWith(pad) && re.test(l.slice(pad.length));
  const kept = lines.filter((l) => !keyed(l, /^comp_(?:min|max|currency|period|type|source|confidence):/));
  const eol = (empty ? /\r\n$/.test(md.slice(0, fence.start)) : /\r(?:\n|$)/.test(fence.body)) ? '\r' : '';
  const block = COMP_FIELDS.map((k) => `${pad}${k}: ${yamlScalar(fields[k])}${eol}`);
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
  const raw = typeof text === 'string' ? text : '';
  // Some providers state bounds with no currency ("115000-130000"); keep them and leave the currency null.
  // The bare-number fallback applies only when the whole cell is a number or a numeric range.
  const numericCell = /^\$?\d[\d,]*(?:\.\d+)?(?:\s*[-\u2012-\u2015\u2212]\s*\$?\d[\d,]*(?:\.\d+)?)?$/.test(raw.trim());
  const parsed = parseCompText(raw) ?? (numericCell ? parseCompText(raw, { bareAmounts: true }) : null);
  if (!parsed) return null;
  return fieldsFrom(parsed, 'jd_stated');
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
  const fields = compFromAts(atsText);
  if (!fields) return null;
  const own = compFromReport(md);
  if (own.status === 'ambiguous' || isPosted(own.fields?.comp_source)) return null;
  // A recorded `none` hides what Block D says; keep an unclear range for a person.
  if (compFromBlockD(stripMachineSummary(md)).status === 'ambiguous') return null;
  const next = writeCompFields(md, fields);
  return next === null || next === md ? null : next;
}

// ── Profile target ─────────────────────────────────────────────────
//
// Reads config/profile.yml `compensation`.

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

// The profile's figures in the plain form profileTokens() reads. They are written
// the way postings write them ("70,5k", "70.000-80.000 €", "70k€-80k€", "70 000"),
// so they go through the same normaliser. The field holds only amounts, so a
// space between groups of three is a separator here without a currency mark.
function plainProfileAmounts(text) {
  return normalizeEuropeanAmounts(text
    .replace(/[‒-―−]/g, '-')
    .replace(/(?<![\d.,])\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?!\d)/g, (figure) => figure.replace(/[ \u00a0\u202f]/g, ''))
    // A code between two bounds ("70.000 EUR - 80.000 EUR") would split the range.
    .replace(ISO_STRIP_RE, '')
    // "1.125M" is a decimal, not 1,125 million, and so is "120000.000": a group
    // has at most three digits before its dot. A fourth decimal keeps the dot from
    // reading as a thousands separator.
    .replace(/(?<![\d.,])(?:\d+\.\d{3}(?=\s?[kKmM]\b)|\d{4,}\.\d{3}(?![\d.,]))/g, '$&0'));
}

/** "$180K-240K", "150000-200000", "$120K" -> {min,max}; null when no figure. */
export function parseProfileAmount(text) {
  if (text == null) return null;
  if (typeof text === 'number') return text > 0 ? { min: text, max: text } : null;
  if (typeof text !== 'string') return null;
  const s = plainProfileAmounts(text);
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
