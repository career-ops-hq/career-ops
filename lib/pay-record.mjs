/**
 * pay-record.mjs — pay as a first-class structured record.
 *
 * Builds on lib/comp-fields.mjs (comp_* fields, normalizeSalary, HOURS_PER_YEAR,
 * FX_TO_USD): no second parser. Adds the fields every store carries:
 *
 *   pay_min / pay_max / pay_mid  annual, in the posting's own currency; a side
 *                                the posting does not state stays null. With no
 *                                stated period, the posted figures as given. With
 *                                no period or currency, no USD value
 *   pay_currency                 ISO code of the posting; '' when it states none
 *   pay_usd_min/max/mid          the same range in USD (static table, see FX note)
 *   period_original              hour | day | week | month | year, as the posting stated it;
 *                                '' when it states none
 *   pay_type                     base | base+bonus | total comp | OTE
 *   pay_source                   posted range in the JD | pay-transparency disclosure on the posting |
 *                                employer careers API | user note | none
 *   pay_raw                      the posting's pay text, verbatim
 *
 * "Law" is not a source. A range that a pay-transparency law forced onto the
 * posting is still a posted range in the JD; only a posting that itself calls
 * the range a pay-transparency disclosure gets that source. Pay is only what
 * the posting states: a market or model estimate is never a pay record.
 *
 * FX note: lib/comp-fields.mjs keeps a static, undated rate table. USD figures
 * are therefore stamped with the date they were derived (pay_fx_date), not a
 * market-rate date, and pay_fx_source says "static table".
 */

import { HOURS_PER_YEAR, isPosted, normalizeSalary, fxRate, parseCompText } from './comp-fields.mjs';

export const PAY_SOURCES = Object.freeze([
  'posted range in the JD',
  'pay-transparency disclosure on the posting',
  'employer careers API',
  'user note',
  'none',
]);

const TRANSPARENCY_TEXT = /pay[\s-]*transparency|pay range (?:for this|is|disclosure)|salary range disclosure|required by (?:\w+\s){0,3}law/i;
/**
 * hour | day | week | month | year from the posting's own words, else the comp_period field; '' when neither states one.
 * The period is the one parseCompText scaled the figure by, so "$120,000 per year, paid monthly" is a year and
 * "R$ 8.000 por mês" a month, and the label always matches the annual amount stored beside it.
 * A caller that read the figure from a part of a longer line passes that parse's statedPeriod (null when it named
 * none), so a period word elsewhere on the line ("Annual bonus plus base $4,000-$5,000 per month") is not read.
 */
export function periodOriginal(text, compPeriod, statedPeriod) {
  const stated = statedPeriod !== undefined ? statedPeriod
    : typeof text === 'string' ? parseCompText(text)?.statedPeriod : null;
  return stated || (compPeriod === 'hour' || compPeriod === 'year' ? compPeriod : '');
}

export function paySourceOf(compSource, text) {
  if (isPosted(compSource)) return TRANSPARENCY_TEXT.test(text || '') ? 'pay-transparency disclosure on the posting' : 'posted range in the JD';
  return 'none';
}

/**
 * @param {object|null} fields normalizeCompFields() output (comp_*)
 * @param {{text?:string, statedPeriod?:string|null, posted?:{min:number|null, max:number|null}, derivedOn?:string}} [opts] text: the posting's pay string
 *   (advertised_comp); statedPeriod: the period the figure was read in, when the caller already parsed it
 * @returns {null|object} the pay record, or null when the posting states no figure
 */
export function payRecord(fields, opts = {}) {
  const text = typeof opts.text === 'string' ? opts.text : '';
  const source = fields?.comp_source;
  if (!fields || !isPosted(source)) return null;
  const currency = fields.comp_currency || '';
  const own = normalizeSalary(fields, { currency, text });
  if (!own) return asGiven(fields, text, opts);
  const flags = own.flags;
  // normalizeSalary fills a missing bound from the stated one; the record keeps it null.
  const pay_min = flags.includes('up_to') ? null : own.min;
  const pay_max = flags.includes('floor_only') ? null : own.max;
  const pay_mid = pay_min != null && pay_max != null ? own.mid : null;
  const rate = fxRate(currency, 'USD');
  const usd = (n) => (n == null || rate == null ? null : Math.round(n * rate));
  let pay_type = 'base';
  if (own.basis === 'total') pay_type = 'total comp';
  else if (own.basis === 'ote') pay_type = 'OTE';
  else if (/\bbonus\b/i.test(text)) pay_type = 'base+bonus';
  const pay_source = paySourceOf(source, text);
  return {
    pay_min, pay_max, pay_mid, pay_currency: currency,
    pay_usd_min: usd(pay_min), pay_usd_max: usd(pay_max), pay_usd_mid: usd(pay_mid),
    pay_fx_source: currency === 'USD' ? '' : 'static table', pay_fx_date: currency === 'USD' ? '' : (opts.derivedOn || ''),
    period_original: periodOriginal(text, fields.comp_period, opts.statedPeriod),
    pay_type, pay_source, pay_raw: text,
  };
}

// A posted figure with no stated period or currency: kept as given, with no
// annual or USD value, so it never reaches a floor or target comparison.
function asGiven(fields, text, { statedPeriod, posted }) {
  // A parse scaled its bounds to a year; `posted` holds them as written.
  const [min, max] = posted ? [posted.min, posted.max] : [fields.comp_min, fields.comp_max];
  const lo = Number.isFinite(min) && min > 0 ? min : null;
  const hi = Number.isFinite(max) && max > 0 ? max : null;
  if (lo == null && hi == null) return null;
  return {
    ...NO_PAY,
    pay_min: lo, pay_max: hi, pay_mid: lo != null && hi != null ? (lo + hi) / 2 : null,
    pay_currency: fields.comp_currency || '',
    period_original: periodOriginal(text, fields.comp_period, statedPeriod),
    pay_type: fields.comp_type === 'total' ? 'total comp' : fields.comp_type === 'ote' ? 'OTE' : /\bbonus\b/i.test(text) ? 'base+bonus' : 'base',
    pay_source: paySourceOf(fields.comp_source, text),
    pay_raw: text,
  };
}

/** The empty record, so every row carries the same keys. */
export const NO_PAY = Object.freeze({
  pay_min: null, pay_max: null, pay_mid: null, pay_currency: '',
  pay_usd_min: null, pay_usd_max: null, pay_usd_mid: null, pay_fx_source: '', pay_fx_date: '',
  period_original: '', pay_type: '', pay_source: 'none', pay_raw: '',
});

/**
 * Pay record for a provider-supplied (careers API) salary, stored as given in
 * scan-history. A provider states no period, so period_original stays ''
 * unless the caller passes the one the provider stated.
 */
export function providerPay({ min, max, currency, period = '', raw = '' }) {
  const lo = min ? Number(min) : null;
  const hi = max ? Number(max) : null;
  if (lo == null && hi == null) return { ...NO_PAY };
  return {
    ...NO_PAY,
    pay_min: lo, pay_max: hi, pay_mid: lo != null && hi != null ? Math.round((lo + hi) / 2) : null,
    pay_currency: currency || '', period_original: period,
    pay_source: 'employer careers API', pay_raw: raw,
  };
}

/**
 * Salary-floor check against a USD floor. Posted pay is judged on its top
 * (pay_max); anything else on pay_mid. A floor-only posting ("starting at X")
 * passes when X clears the floor and is otherwise unknown, never a fail.
 *
 * @returns {boolean|null} null when the record has no figure to judge
 */
export function clearsFloor(record, floor) {
  if (!record || floor == null) return null;
  const posted = record.pay_source === 'posted range in the JD'
    || record.pay_source === 'pay-transparency disclosure on the posting'
    || record.pay_source === 'employer careers API';
  if (posted) {
    if (record.pay_usd_max != null) return record.pay_usd_max >= floor;
    if (record.pay_usd_min != null) return record.pay_usd_min >= floor ? true : null;
    return null;
  }
  return record.pay_usd_mid == null ? null : record.pay_usd_mid >= floor;
}

export { HOURS_PER_YEAR };
