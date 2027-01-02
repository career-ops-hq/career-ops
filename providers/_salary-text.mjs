// @ts-check
// Shared free-text salary parsing: one reading of an amount or range string
// ("80-90k", "$123,684—$254,644 USD", "45.000,00") for every caller that turns
// written compensation into numbers — salary-gap.mjs's observation log and the
// providers whose payload carries salary only as free text. Files prefixed
// with _ are never loaded as providers (see _registry.mjs).

/**
 * Rewrite a number's separators into a form Number reads correctly.
 *
 * Both separators mean different things in different markets: Spain, Germany,
 * Italy, the Netherlands and Brazil group thousands with a period ("35.000" is
 * 35000) and write cents after a comma ("45.000,00" is 45000), the US and UK
 * the other way round. Which separator means what has to be decided BEFORE
 * either is touched — deleting every comma first turns "45.000,00" into
 * "45.00000", which reads as 45.
 *
 * @param {string} numStr - The numeric run, currency already stripped.
 * @returns {string} The same number with `.` as its only separator.
 */
export function canonicalizeSeparators(numStr) {
  const lastComma = numStr.lastIndexOf(',');
  const lastDot = numStr.lastIndexOf('.');

  // Both present: the LAST one is the decimal separator and the other is
  // grouping. True in both conventions, which is what makes it decidable —
  // "45.000,00" and "123,684.50" are the same shape written two ways, and
  // nothing else has to be guessed.
  if (lastComma !== -1 && lastDot !== -1) {
    const decimal = lastComma > lastDot ? ',' : '.';
    const grouping = decimal === ',' ? '.' : ',';
    return numStr.split(grouping).join('').replace(decimal, '.');
  }

  // Only one separator, so its role is genuinely ambiguous and is inferred
  // from what follows it: exactly three digits and not a fourth reads as
  // grouping ("35.000", "123,684"), anything else as a decimal point ("82.5",
  // "45000,50").
  //
  // A three-place decimal ("1.250") stays ambiguous without knowing the
  // document's locale; reading it as grouped remains the safer default for a
  // salary field, in both directions.
  const sep = lastComma !== -1 ? ',' : lastDot !== -1 ? '.' : null;
  if (sep === null) return numStr;
  // Indian grouping runs 3-2-2 from the right ("12,00,000" for 1.2 million):
  // no comma but the last is followed by three digits, so the heuristic below
  // keeps the first comma as a decimal point and reads the leading group as
  // the whole figure — "6,00,000" became 6. The full pattern is unambiguous
  // (a western grouping of the same digits is "1,200,000"), so read it here.
  if (sep === ',' && /^\d{1,2}(?:,\d{2})+,\d{3}$/.test(numStr)) {
    return numStr.replace(/,/g, '');
  }
  const grouped = new RegExp(`(\\d)\\${sep}(?=\\d{3}(?!\\d))`, 'g');
  return numStr.replace(grouped, '$1').replace(sep, '.');
}

/**
 * The text with every hyphen look-alike a posting may carry between two bounds
 * written as an ASCII hyphen: the Unicode hyphen (U+2010), the non-breaking
 * hyphen (U+2011) that word processors insert, the figure dash (U+2012), the
 * minus sign (U+2212) and the small and full-width hyphen-minus. The range
 * patterns accept only "-", the en dash and the em dash, so "80k" + U+2011 +
 * "90k" read as nothing. Each character maps to one, so every offset into the
 * text stays valid.
 *
 * @param {unknown} raw
 * @returns {string}
 */
export function unifyRangeDashes(raw) {
  return String(raw ?? '').replace(/[\u2010-\u2012\u2212\uFE63\uFF0D]/g, '-');
}

const ISO_4217_CODES = new Set(Intl.supportedValuesOf('currency'));

/**
 * Whether a token is an ISO-4217 currency code, in any case ("USD", "eur").
 *
 * @param {unknown} token
 * @returns {boolean}
 */
export function isCurrencyCode(token) {
  return ISO_4217_CODES.has(String(token ?? '').toUpperCase());
}

/**
 * Canonical ISO-4217 currency code for a token (mapping RMB to CNY), or null.
 *
 * @param {unknown} token
 * @returns {string | null}
 */
function canonicalCurrencyCode(token) {
  const upper = String(token ?? '').toUpperCase();
  if (upper === 'RMB') return 'CNY';
  return ISO_4217_CODES.has(upper) ? upper : null;
}

// Dollar-family prefixes (R$, S$, A$, C$, US$, CA$, AU$, NZ$, HK$, NT$, MX$)
// shared by parseChineseAmount() and parseAmount() so NT$/HK$/S$/US$ work
// identically on Chinese and non-Chinese salary strings.
const DOLLAR_FAMILY_PREFIX_RE = /(?<![A-Za-z])(?:US|CA|AU|NZ|HK|NT|MX|R|S|A|C)\$/g;

// Chinese spellings: 万/萬 (x10,000), "N薪" (months of pay per year), the
// 年薪 / 月薪 period words, 税前 (gross) and the 人民币 / 元 currency words.
const ZH_HINT_RE = /[万萬薪元]|人民币|人民幣|[税稅][前后後]|[\/／]\s*[年月]|每[年月]/;
// A match starts only where the separator run or the figure starts: retried
// from every digit of a long figure, the count read the text in quadratic time.
const ZH_MONTHS_RE = /(?<![\s·•*×xX,])[\s·•*×xX,]*(?<!\d)(\d+)\s*薪/g;
const ZH_ANNUAL_RE = /年薪|\/\s*年|每年/;
const ZH_MONTHLY_RE = /月薪|\/\s*月|每月/;
const ZH_UNIT = /** @type {Record<string, number>} */ ({ k: 1000, K: 1000, 万: 10000, 萬: 10000 });

/**
 * The one "N薪" month count a text states, undefined when it states none, NaN
 * when it states two different ones.
 *
 * @param {string} text
 * @returns {number | undefined}
 */
function zhMonthCount(text) {
  const counts = new Set([...text.matchAll(ZH_MONTHS_RE)].map((m) => Number(m[1])));
  if (counts.size > 1) return NaN;
  return counts.size === 1 ? [...counts][0] : undefined;
}

/**
 * parseAmount() for a string written the Chinese way ("25-40K·15薪",
 * "年薪 60-80 万人民币"). The result is always an annual figure: a 年薪 amount
 * is taken as written, and an amount with a month count is that count of
 * monthly pay ("25-40K·15薪" is 375,000-600,000). A monthly amount with no
 * month count stays unparseable, for the reason parseAmount() gives for "per
 * month": the multiplier is not in the string. So does 税后 (net pay), and so
 * does anything with words left over once the known tokens are removed
 * ("35k 起", "50 万用户").
 *
 * A parenthetical is a note, not part of the figure: it is read for the
 * period words, and for a month count when the text outside it states none
 * ("25-40K（15薪）").
 *
 * @param {string} raw
 * @returns {{min: number, max: number, mid: number} | null}
 */
function parseChineseAmount(raw) {
  const text = raw.normalize('NFKC');
  if (/[税稅][后後]/.test(text)) return null;
  const notes = [...text.matchAll(/\(([^()]*)\)/g)].map((m) => m[1]).join(' ');
  let s = text.replace(/\([^()]*\)/g, ' ');

  const months = zhMonthCount(s) ?? zhMonthCount(notes);
  // A count outside 12-24 ("0薪", "3薪") is not months of pay per year.
  if (months !== undefined && !(months >= 12 && months <= 24)) return null;
  // The period words count wherever they stand: "25-40K（月薪）" is monthly.
  const annual = ZH_ANNUAL_RE.test(text);
  const monthly = ZH_MONTHLY_RE.test(text);
  if (annual && monthly) return null;
  if (monthly && months === undefined) return null;

  s = s
    .replace(ZH_MONTHS_RE, ' ')
    .replace(/年薪|月薪|[税稅]前|每[年月]|\/\s*[年月]/g, ' ')
    .replace(DOLLAR_FAMILY_PREFIX_RE, ' ')
    .replace(/人民[币幣]|[€$£¥元]/g, ' ')
    .replace(/(?<![A-Za-z])([A-Z]{3}|rmb|cny)(?![A-Za-z])/g, (token, code) => (canonicalCurrencyCode(code) ? ' ' : token))
    .replace(/\s+/g, ' ')
    .trim();

  const bounds = s.match(/^(\d[\d.,]*)\s*([kK万萬])?(?:\s*(?:[-–—~〜]|至|到)\s*(\d[\d.,]*)\s*([kK万萬])?)?$/);
  if (!bounds) return null;
  const toNum = (numStr, unit) => {
    // "2.5万" is a decimal, never period-grouped thousands.
    const n = /[万萬]/.test(unit ?? '')
      ? (/^\d+(?:\.\d+)?$/.test(numStr) ? Number(numStr) : NaN)
      : Number(canonicalizeSeparators(numStr));
    return Number.isFinite(n) ? n * (unit ? ZH_UNIT[unit] : 1) : null;
  };
  const [lo, hi] = bounds[3] === undefined
    ? [toNum(bounds[1], bounds[2]), toNum(bounds[1], bounds[2])]
    : rangeBounds(toNum, bounds[1], bounds[2], bounds[3], bounds[4]); // "60-80 万": 万 applies to both
  if (lo === null || hi === null) return null;
  const factor = annual ? 1 : months ?? 1;
  const min = Math.min(lo, hi) * factor, max = Math.max(lo, hi) * factor;
  return { min, max, mid: (min + max) / 2 };
}

// A unit written on one bound of a range also applies to a bound that has none
// ("80-90k", "60-80 万"), but not to one that is already written out in full:
// "$90,000 - 120k" is $90,000 to $120,000, not $90 million, and "6000-1万" is
// 6,000 to 10,000. The two bounds of a range are close in size, so a bound
// with no unit takes the other's only when that brings the two closer; a tie
// ("0k-120000") leaves it as written. So does a unit that cannot apply to it:
// 万 takes a plain decimal only, so "6,000-1万" is 6,000 to 10,000.
const boundSpread = (a, b) => Math.max(a, b) / Math.min(a, b);
function rangeBounds(toNum, loText, loUnit, hiText, hiUnit) {
  const shared = [toNum(loText, loUnit || hiUnit), toNum(hiText, hiUnit || loUnit)];
  if (Boolean(loUnit) === Boolean(hiUnit)) return shared;
  const own = [toNum(loText, loUnit), toNum(hiText, hiUnit)];
  if (own.includes(null)) return shared;
  if (shared.includes(null)) return own;
  return boundSpread(...shared) < boundSpread(...own) ? shared : own;
}

/**
 * Parse a written amount or range into numbers. Annual suffixes and currency
 * tokens are stripped, never interpreted: the currency is the caller's to
 * read, and a non-annual period ("/hr", "per month") leaves the string
 * unparseable, so it returns null rather than a figure in the wrong unit.
 * Chinese spellings are read by parseChineseAmount() above.
 *
 * @param {unknown} raw
 * @returns {{min: number, max: number, mid: number} | null}
 */
export function parseAmount(raw) {
  let s = unifyRangeDashes(raw).trim();
  if (!s || s === '?' || s === '-' || /^(n\/?a|null)$/i.test(s)) return null;
  if (ZH_HINT_RE.test(s)) return parseChineseAmount(s);
  // Decided on the whole string, before any label, bullet suffix or note is
  // cut away: "Monthly salary: 5,000 USD" and "5,000 USD • per month" lose
  // their period with the text around the number, and would read as annual.
  const period = compensationPeriod(s);
  if (period && period !== 'annual') return null;
  // Strings copied verbatim from a JD carry a leading label ("Annual Salary
  // Range: $165,000 - $190,000") and a trailing bullet suffix ("$204.4K -
  // $352K • Offers Equity"). Both are dropped before anything below reads the
  // number, so the separator logic only ever sees the amount itself. Only a
  // colon BEFORE the first digit is a label: one after it belongs to a note
  // ("$150,000 (note: negotiable)"), and cutting there would drop the amount.
  const firstDigit = s.search(/\d/);
  const labelColon = firstDigit === -1 ? -1 : s.lastIndexOf(':', firstDigit);
  if (labelColon !== -1) s = s.slice(labelColon + 1).trim();
  const [amount, ...suffix] = s.split('•');
  s = amount.trim();
  // German, French, Spanish, Italian, Portuguese, Dutch, Swedish and Polish range
  // words, only between two figures: "60.000 € bis 80.000 €", "de 45k€ à 55k€".
  s = s.replace(/^(?:(?:von|de|da|van|från|od)\s+)?([^\s\d]{0,3}\s?\d[\d.,' \u00a0\u202f]*[km]?\s?(?:€|[A-Z]{3}|zł|kr)?)\s+(?:bis|à|a|tot|till|do)\s+(?=(?:€|[A-Z]{3})?\s?\d)/i, '$1 - ');
  // A bracketed magnitude ("80–100 USD (in thousands)") scales the figure, so
  // it is read before the note strip below, which would drop it and leave
  // thousands read as units.
  let scale = 1;
  const magnitude = s.match(/\s*\(\s*(?:in\s+)?(thousands?|k|millions?|mm|mn)(?:\s+[A-Za-z]{3})?\s*\)\s*$/i);
  if (magnitude) {
    scale = /^(?:thousands?|k)$/i.test(magnitude[1]) ? 1000 : 1_000_000;
    s = s.slice(0, magnitude.index).trim();
  }
  // A trailing parenthetical with no digits is a note ("(note: negotiable)",
  // "(Spain)"), never part of the figure.
  const note = s.match(/\s*\([^()\d]*\)\s*$/)?.[0] ?? '';
  s = s.slice(0, s.length - note.length).trim();
  // "$80,000/yr - $100 (per hour)": the note is the period of the second bound,
  // so the "/yr" of the first one stays and the range is not read.
  // "pcm" is only read after a money figure
  const periodOf = (text) => compensationPeriod(`£1 ${text}`);
  // "per hour" or "gross, per hour" is a period, "monthly bonus" is not
  const barePeriod = /^(?:(?:paid|gross|net|base|brutto|netto|brut)[\s,]+)*(?:\/\s*|(?:per|an?|pro|par|por)\s+)?(?:calendar\s+)?\S+(?:\s+(?:rate|basis))?$/i;
  const lastPeriod = periodOf(s.replace(/^.*\d/s, '').trim());
  // after "$100,000/yr", "paid monthly" only says how often it's paid
  const notes = [note, ...suffix].map((text) => text.replace(/[()]/g, '').trim())
    .filter((text) => barePeriod.test(text) && !(lastPeriod && /^paid\b/i.test(text)));
  const mixed = [lastPeriod, ...notes.map(periodOf)].some((period) => period !== null && period !== 'annual');
  // Keep period recognition separate from amount parsing, but allow an explicit
  // annual suffix to coexist with the numeric value.
  // It may appear on either side of a trailing currency token ("60k CAD per
  // year" or "60k per year CAD"), so strip annual/currency/annual in that
  // order. Other periods remain unparseable because callers must annualize them
  // from the JD's own inputs before treating them as annual gross.
  // "a year" ("$100,000 - $120,000 a year") and "p.a." close an annual
  // figure the same way "per year" does. A gross word may stand in front of
  // any of them ("gross/year", "brutto jährlich", "brut par an", "lordo
  // annuo"). On its own it states no period, and "4.000 € brutto" is often a
  // monthly figure, so a bare gross word is not stripped. Both bounds of a
  // range can carry the marker ("$80K/yr - $100K/yr").
  const stripAnnual = (value) => value.replace(
    /\s*(?:(?<![A-Za-z])(?:gross|brutto|brut|bruto|lordo)(?:\s+|\s*(?=\/)))?(?:\/\s*(?:year|yr|y|annum|jahr|an|a[ñn]o|ano|jaar|anno|rok|[åa]r)|per\s+(?:year|yr|annum|jaar)|pro\s+jahr|im\s+jahr|par\s+an|al\s+a[ñn]o|por\s+a[ñn]o|por\s+ano|ao\s+ano|all['’]anno|a\s+(?:year|yr)|p\.\s*a\.?(?![a-z])|(?:(?<![a-z])|(?<=\dk))pa|annual(?:ly)?|yearly|j[äa]hrlich|annuel(?:le|lement)?|anual(?:mente)?|jaarlijks|annuo|annuale|rocznie|[åa]rligen)(?=\s*(?:$|[–—~〜-]|(?:to|through|thru|and)\b))/gi,
    (marker, offset, text) => (mixed && text.slice(offset + marker.length).trim() ? marker : ''),
  ).trim();
  s = stripAnnual(s);
  // Nordic spellings (#6620): a "kr"/"kr." marker, an Indian "Rs"/"Rs."
  // marker, or an upper-case ISO code in
  // front of a bound ("kr 1.100.000 – 1.400.000", "NOK 2 000 000-2 600 000"),
  // a trailing "kr" ("650 000 kr"), the ",-" or Swiss ".-" that ends a whole
  // amount ("650 000,-", "120'000.-"), and a space as the thousands separator.
  // Only a single space
  // (or a no-break / thin space) followed by exactly three digits and no fourth
  // is grouping, so "80 - 90k" and other spaced ranges keep their meaning.
  s = s
    .replace(/(^|[\s–—~〜-])(?:([Kk][Rr]\.?)|([Rr][Ss]\.?)|(zł\.?)|([Kk]č\.?)|([Ff][Tt]\.?)|([A-Z]{3}))\s*(?=[€$£¥₹₩₺฿₪₫₱₽₴₦]?\s*\d)/g, (token, lead, kr, rs, zl, kc, ft, code) => (kr || rs || zl || kc || ft || canonicalCurrencyCode(code) ? lead : token))
    .replace(/(\d)[ \u00a0\u2009\u202f](?=\d{3}(?!\d))/g, '$1')
    // Swiss grouping: 120'000 or 120’000 (apostrophe, same three-digit rule)
    .replace(/(\d)['’ʼ](?=\d{3}(?!\d))/g, '$1')
    .replace(/\s*(?:[Kk][Rr]|zł|Kč|Ft|lei)\.?(?=\s*(?:$|[–—~〜-]|(?:to|through|thru|and)\b))/gi, '')
    .replace(/[.,][-–—](?!\s*(?:[A-Z]{0,3}\s?\p{Sc})?\s?\d)(?=\s|$|[–—~〜-])/gu, '')
    // Dollar-family prefixes (R$, S$, A$, C$, US$, CA$, AU$, NZ$, HK$, NT$, MX$)
    .replace(DOLLAR_FAMILY_PREFIX_RE, '')
    .trim();
  // Strip currency symbols anywhere (US pay-transparency ranges often repeat the
  // symbol on both bounds: "$123,684—$254,644 USD") and a trailing ISO-4217
  // code (any case — "450k SEK", "80-90k eur"). Only a real code is stripped:
  // any three letters would turn "100k tax" into 100k, a qualifier read as
  // salary data. RMB is not an ISO code but is the usual spelling of CNY, so
  // it counts. A three-letter token also never eats the lone "k" magnitude
  // suffix ("80k").
  s = s.replace(/[€$£¥₹₩₺฿₪₫₱₽₴₦]/g, '')
    .replace(/\s*(?:(?<![A-Za-z])|(?<=\d[kKmM]))([A-Za-z]{3})(?=\s*(?:$|[–—~〜-]))/g, (token, code) => (canonicalCurrencyCode(code) ? '' : token))
    .replace(/\s*(?<![A-Za-z])([A-Z]{3})(?=\s+(?:to|through|thru|and)\b)/g, (token, code) => (canonicalCurrencyCode(code) ? '' : token))
    .trim();
  s = stripAnnual(s);
  s = s.replace(/^between\s+(?=\d)([\d.,]+\s*(?:k|m|mio\.?|millions?|lpa|lacs?|lakhs?|l|cr|crores?)?)\s+and\s+(?=\d)/i, '$1 - ')
    .replace(/^from\s+(?=\d)/i, '')
    .replace(/^([\d.,]+\s*(?:k|m|mio\.?|millions?|lpa|lacs?|lakhs?|l|cr|crores?)?)\s+(?:to|through|thru)\s+(?=\d)/i, '$1 - ');
  // k, M / Mio / million, and the Indian lakh (L, LPA) and crore (Cr)
  const UNIT_RE = '(k|m|mio\\.?|millions?|lpa|lacs?|lakhs?|l|cr|crores?)';
  const unitFactor = (unit) => {
    const u = unit.toLowerCase();
    if (u === 'k') return 1000;
    if (u === 'm' || u.startsWith('mio') || u.startsWith('million')) return 1_000_000;
    if (u === 'cr' || u.startsWith('crore')) return 10_000_000;
    return 100_000; // l, lpa, lac(s), lakh(s)
  };
  const toNum = (numStr, unit) => {
    const n = Number(canonicalizeSeparators(numStr));
    // "80k (in thousands)" names two magnitudes; neither reading is safe.
    if (!Number.isFinite(n) || (unit && scale !== 1)) return null;
    return n * (unit ? unitFactor(unit) : scale);
  };
  const range = s.match(new RegExp(`^([\\d.,]+)\\s*${UNIT_RE}?\\s*[-–—~〜]\\s*([\\d.,]+)\\s*${UNIT_RE}?$`, 'i'));
  if (range) {
    const [lo, hi] = rangeBounds(toNum, range[1], range[2], range[3], range[4]); // "80-90k": k applies to both
    if (lo === null || hi === null) return null;
    const min = Math.min(lo, hi), max = Math.max(lo, hi);
    return { min, max, mid: (min + max) / 2 };
  }
  const single = s.match(new RegExp(`^([\\d.,]+)\\s*${UNIT_RE}?$`, 'i'));
  if (single) {
    const v = toNum(single[1], single[2]);
    return v === null ? null : { min: v, max: v, mid: v };
  }
  return null;
}

// An annual marker that describes a review ("révision annuelle", "annual
// review") is timing prose, not the pay period of the figure.
const ANNUAL_WORD = String.raw`(?:annual(?:ly)?|yearly|annuel(?:le|lement)?|anual(?:mente)?|j[äa]hrlich(?:e|en)?|annuo|annuale|jaarlijks(?:e)?|rocznie)`;
const REVIEW_WORD = String.raw`(?:r[ée]vision|revisi[óo]n|revisione|review(?:ed|s)?|raise|increase|adjustment|erh[öo]hung|anpassung|aumento|herziening)`;
const REVIEW_THEN_ANNUAL_RE = new RegExp(String.raw`\b${REVIEW_WORD}\s+(?:\w+\s+)?${ANNUAL_WORD}\b`, 'giu');
const ANNUAL_THEN_REVIEW_RE = new RegExp(String.raw`\b${ANNUAL_WORD}\s+(?:salary\s+)?${REVIEW_WORD}\b`, 'giu');

/**
 * The text with review-timing phrases ("annual review", "révision annuelle")
 * blanked out.
 *
 * @param {unknown} raw
 * @param {(phrase: string) => string} [blank] - What stands in for a phrase. A caller that uses
 *   positions in the text passes one that keeps the length.
 * @returns {string}
 */
export function withoutReviewTiming(raw, blank = () => ' ') {
  return String(raw ?? '').replace(REVIEW_THEN_ANNUAL_RE, blank).replace(ANNUAL_THEN_REVIEW_RE, blank);
}

// "pcm" and "per calendar month" count only right after a money figure: one
// with a currency sign on either side, a magnitude unit or an upper-case ISO code, or the top
// of a range that opens with one. "PCM Audio Engineer", "Band 3 PCM Engineer"
// and "Band 3 AND PCM Engineer" are titles, and in "£45,000 p.a. (paid per
// calendar month)" the words describe the payroll, not the figure. A code
// after a figure that already has a sign, or after the top of a range
// that opens with one, which may be written in any case ("£2,500 gbp pcm",
// "£2,000 - 2,500 gbp pcm"); the code of an unsigned figure
// ("GBP 2,500", "2.5k GBP"), which has to be upper case.
// Lakh and crore express magnitude. LPA already specifies an annual period.
const PCM_MAGNITUDE = String.raw`(?:\s?[kK]|[^\S\r\n]*(?:lakhs?|lacs?|crores?|cr)\b)`;
// "£10 000" and "£10'000" group thousands with a space or an apostrophe.
const PCM_NUMBER = String.raw`(?:\d{1,3}(?:[ \u00a0\u2009\u202f'\u2019\u02bc]\d{3})+(?:[.,]\d{1,2})?(?!\d)|\d[\d,.]*)`;
const PCM_FIGURE = String.raw`${PCM_NUMBER}(?:${PCM_MAGNITUDE})?`;
// A three-letter "lac" is a magnitude suffix, even after a signed amount, and "pcm" is the
// marker of the lower bound in "£2,000 pcm - £2,500 pcm".
const PCM_CODE = String.raw`(?!(?:lac|pcm)\b)[A-Za-z]{3}`;
const PCM_JOIN = String.raw`\s*(?:-|–|—|to)\s*`;
const PCM_MONEY = String.raw`(?:[$€£₹¥]\s?${PCM_FIGURE}(?:${PCM_JOIN}(?:[$€£₹¥]\s?)?${PCM_FIGURE})?(?:\s*(?<signedCode>${PCM_CODE}))?|${PCM_NUMBER}${PCM_MAGNITUDE}|${PCM_FIGURE}\s?[$€£₹¥]|(?<![A-Za-z])(?<leadingCode>${PCM_CODE})\s?${PCM_FIGURE}|${PCM_FIGURE}\s*(?<trailingCode>${PCM_CODE}))`;
const PCM_RANGE_TOP = String.raw`(?:${PCM_JOIN}(?:[$€£₹¥]\s?)?${PCM_FIGURE})?`;
const PCM_RE = new RegExp(String.raw`(?=[pP])(?<=(?<beforeMarker>${PCM_MONEY}${PCM_RANGE_TOP}(?:\s?\+)?\s*(?:\/\s*)?))(?:pcm|p\.\s*c\.\s*m\.?|per\s+calendar\s+month)(?![\p{L}\p{N}])`, 'giu');

const PCM_AT_RE = new RegExp(PCM_RE.source, 'yiu');
// The rest of a marker's line: nothing but closing punctuation.
const PCM_LINE_END_RE = /[^\S\r\n]*[.,;:!?)\]]*[^\S\r\n]*(?:[\r\n]|$)/y;

/** @param {RegExpExecArray | RegExpMatchArray} match */
function pcmCodeOk(match) {
  const { signedCode, leadingCode, trailingCode } = match.groups;
  if (signedCode) return Boolean(canonicalCurrencyCode(signedCode));
  const code = leadingCode ?? trailingCode;
  return !code || (code === code.toUpperCase() && Boolean(canonicalCurrencyCode(code)));
}

// A wrapped figure may include its currency code or parts of the marker.
// A blank line anywhere in that span separates the two, and a wrapped marker
// must finish its line ("Salary: £45,000\nPCM Engineer" is a title).
/**
 * @param {string} text
 * @param {RegExpExecArray | RegExpMatchArray} match
 */
function pcmLineOk(text, match) {
  const index = match.index ?? 0;
  const lines = (match.groups.beforeMarker + match[0]).split(/\r\n|\r|\n/);
  if (lines.length === 1) return true;
  if (lines.slice(1, -1).some((line) => !line.trim())) return false;
  PCM_LINE_END_RE.lastIndex = index + match[0].length;
  return PCM_LINE_END_RE.test(text);
}

/**
 * Where the first "pcm", "p.c.m." or "per calendar month" that follows a money
 * figure starts, or -1.
 *
 * @param {string} text
 * @returns {number}
 */
export function pcmAfterMoneyIndex(text) {
  const value = String(text ?? '');
  for (const match of value.matchAll(PCM_RE)) if (pcmCodeOk(match) && pcmLineOk(value, match)) return match.index;
  return -1;
}

/**
 * Start of the full money-to-marker span for a validated PCM marker at `index`,
 * or -1. Prescore uses the span to join wrapped salary text.
 *
 * @param {string} text
 * @param {number} index
 * @returns {number}
 */
export function pcmMoneyStart(text, index) {
  const value = String(text ?? '');
  PCM_AT_RE.lastIndex = index;
  const match = PCM_AT_RE.exec(value);
  return match && pcmCodeOk(match) && pcmLineOk(value, match)
    ? index - match.groups.beforeMarker.length
    : -1;
}

/** @param {string} text @param {number} index */
export function pcmAfterMoneyAt(text, index) {
  return pcmMoneyStart(text, index) >= 0;
}

/**
 * The text with each line break inside an accepted figure-to-"pcm" span turned
 * into a space, so "£2,000 - £2,500\npcm" stays one line for a reader that
 * splits on line breaks. Offsets are unchanged.
 *
 * @param {string} text
 * @returns {string}
 */
export function joinPcmWraps(text) {
  const value = String(text ?? '');
  const joined = new Set();
  for (const match of value.matchAll(PCM_RE)) {
    if (!pcmCodeOk(match) || !pcmLineOk(value, match)) continue;
    for (let i = match.index - match.groups.beforeMarker.length; i < match.index + match[0].length; i++) {
      if (value[i] === '\r' || value[i] === '\n') joined.add(i);
    }
  }
  return joined.size ? value.replace(/[\r\n]/g, (char, offset) => (joined.has(offset) ? ' ' : char)) : value;
}

// A plural amount takes a plural adjective: "R$ 8.000 mensais", "2 500 € bruts
// mensuels", "2.000 € lordi mensili". It counts only right after the pay figure:
// in "60.000 €, buoni pasto mensili", "60.000 €, buoni pasto da 150 € mensili" and
// "buoni pasto da 150 € mensili, 60.000 €" the vouchers are monthly, not the pay.
const PLURAL_CURRENCY = String.raw`(?:R?\p{Sc}|(?<!\p{L})(?:eur(?:os?)?|reais|brl|chf|usd)(?!\p{L}))`;
// One number: a comma or a space inside it must separate a group of thousands or the cents.
// The lengths are bounded, so a long run of groups is still read in linear time.
const PLURAL_NUMBER = String.raw`(?:\d{1,3}(?:[.,' \u00a0\u202f]\d{3}){1,3}(?!\d)|\d{1,9})(?:[.,]\d{1,2}(?!\d))?`;
const PLURAL_FIGURE = String.raw`${PLURAL_CURRENCY}?\s?${PLURAL_NUMBER}\s?k?\s?${PLURAL_CURRENCY}?\s?(?:(?:brut[oi]?s?|nett?[oi]?s?|lordi|(?:il)?l[íi]quidos)\s)?`;
const MONTHLY_PLURAL_RE = new RegExp(String.raw`(?<![\d.,])${PLURAL_FIGURE}\s?(?:(?:[-/\u2012-\u2015]|(?:a|à|até)\s)\s?${PLURAL_FIGURE})?(?:mensais|mensuels|mensili)(?![\p{L}\p{N}])`, 'giu');
const ANY_NUMBER_RE = new RegExp(String.raw`(?<![\d.,])(${PLURAL_NUMBER})\s?(k(?!\p{L}))?`, 'giu');
// "Inizio 2027" is a date, "2000 €" is not.
const YEAR_RE = new RegExp(String.raw`(?<![\d.,]|${PLURAL_CURRENCY}\s?)(?:19|20)\d\d(?![.,]?\d|\s?k(?!\p{L})|\s?${PLURAL_CURRENCY})`, 'giu');

// "Entreprise de 1 000 salariés" counts people, not pay.
const HEADCOUNT_RE = new RegExp(String.raw`(?<![\d.,]|\p{Sc}\s?)(?:${PLURAL_NUMBER}\s?(?:[-\u2012-\u2015]|(?:a|à|até)\s)\s?)?${PLURAL_NUMBER}\+?\s?(?:salari[ée]s|employ[ée]s|collabora(?:teurs|trices|tori)|personnes|dipendenti|addetti|persone|colaborador[ea]s|funcion[áa]rios|empregados|pessoas)(?!\p{L})`, 'giu');

/** @param {string} text */
function largestNumber(text) {
  let largest = 0;
  for (const [, number, thousands] of text.matchAll(ANY_NUMBER_RE)) {
    const value = Number(canonicalizeSeparators(number.replace(/[' \u00a0\u202f]/g, '')));
    largest = Math.max(largest, thousands ? value * 1000 : value);
  }
  return largest;
}

/**
 * Whether a plural makes the pay monthly. A figure more than five times larger
 * elsewhere in the text is the pay, and the monthly one a benefit. A smaller one
 * can be a bonus: "2.000 € mensili, premio 1.000 €".
 *
 * @param {string} text
 */
function hasMonthlyPluralPay(text) {
  let monthly = 0;
  const rest = text.replace(MONTHLY_PLURAL_RE, (figure) => {
    monthly = Math.max(monthly, largestNumber(figure));
    return ';';
  });
  return monthly > 0 && largestNumber(rest.replace(HEADCOUNT_RE, '').replace(YEAR_RE, '')) <= monthly * 5;
}

// Czech and Slovak: "45 000 Kč měsíčně", "1 200 000 Kč ročně", "350 Kč za hodinu". Apart from
// the word lists below, whose closing \b never holds after a final "ě". The first one
// written is the figure's own ("45 000 Kč měsíčně, 13. plat ročně"). "Denně" is left
// out: "8 hodin denně" is a schedule.
const CS_PERIOD_RE = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:`
  + String.raw`(?<annual>ro[čc]n(?:[ěe]|[íi]\s+(?:mzd[ay]|plat)))`
  + String.raw`|(?<monthly>m(?:[ěe]s[íi]|esa)[čc]n(?:[ěe]|[íi]\s+(?:mzd[ay]|plat))|za\s+m[ěe]s[íi]c)`
  + String.raw`|(?<daily>za\s+den)|(?<hourly>za\s+hod(?:inu)?))(?![\p{L}\p{N}])`, 'iu');
function czechPeriod(text) {
  const named = CS_PERIOD_RE.exec(text)?.groups;
  if (!named) return null;
  if (named.annual) return 'annual';
  if (named.monthly) return 'monthly';
  return named.daily ? 'daily' : 'hourly';
}

/**
 * The pay period a compensation string names, or null when it names none.
 *
 * @param {unknown} raw
 * @param {{includePcm?: boolean}} [options]
 * @returns {'annual' | 'monthly' | 'weekly' | 'daily' | 'hourly' | null}
 */
export function compensationPeriod(raw, { includePcm = true } = {}) {
  const value = String(raw ?? '');
  // Chinese: 年薪 is annual, and so is an amount with an "N薪" month count,
  // because parseAmount() annualizes it. 月薪 alone is monthly.
  const zh = value.normalize('NFKC');
  if (ZH_ANNUAL_RE.test(zh) || /\d\s*薪/.test(zh)) return 'annual';
  if (ZH_MONTHLY_RE.test(zh)) return 'monthly';
  if (/(?:\/\s*(?:year|yr|y|annum|jahr|an|a[ñn]o|ano|jaar|anno|rok|[åa]r)(?![\p{L}\p{N}])|\bper\s+(?:year|yr|annum|jaar|[åa]r)\b|\b(?:annual(?:ly)?|yearly|jahresgehalt|jahreslohn|pro\s+jahr|im\s+jahr|j[äa]hrlich|par\s+an|annuel(?:le|lement)?|salario\s+anual|al\s+a[ñn]o|por\s+a[ñn]o|anual(?:mente)?|por\s+ano|ao\s+ano|all['’]anno|annuo|annuale|annualmente|jaarsalaris|jaarlijks|rocznie|[åa]rsl[øö]nn?)\b)/iu.test(withoutReviewTiming(value))) return 'annual';
  const withoutBonusInstallment = value
    .replace(/\b1[234][.,]?\s*(?:monatsgeh[äa]lter|monatsgehalt|monatslohn|mois|m[êe]s|mensualidades|pagas)\b/gi, ' ');
  // UK postings write a monthly figure as "pcm" or "per calendar month".
  if (includePcm && pcmAfterMoneyIndex(withoutBonusInstallment) >= 0) return 'monthly';
  if (hasMonthlyPluralPay(withoutBonusInstallment)) return 'monthly';
  if (/(?:\/\s*(?:month|mo|monat|mon\.?|mois|m[êe]s|mes|mese|mnd|maand|mies(?:i[ąa]c|\.)?|m[ěe]s(?:[íi]c|\.)?|m[åa]n(?:ad|ed)|h[óo])(?![\p{L}\p{N}])|\bper\s+(?:month|mo|maand|mese|[åa]r\s*m[åa]nad|m[åa]nad|m[åa]ned(?:en)?)(?![\p{L}\p{N}])|\b(?:monthly|monatsgehalt|monatslohn|pro\s+monat|im\s+monat|monatlich|salaire\s+mensuel|par\s+mois|mensuel(?:le|lement)?|salario\s+mensual|sueldo\s+mensual|al\s+mes|por\s+mes|mensual(?:es|mente)?|sal[áa]rio\s+mensal|por\s+m[êe]s|ao\s+m[êe]s|mensal(?:mente)?|maandelijks|maandsalaris|al\s+mese|mensile|mensilmente|miesi[ęe]cznie|na\s+miesi[ąa]c|m[åa]nedsl[øo]nn?|m[åa]nadsl[öo]n|m[åa]natligen|m[åa]nedlig|m[ěe]s[íi][čc]n[ěe]|havonta|havi)\b)/iu.test(withoutBonusInstallment)) return 'monthly';
  if (/(?:\/\s*(?:week|wk|woche|semaine|semana|settimana|uke|uge|vecka|tydzie[ńn])(?![\p{L}\p{N}])|\bper\s+(?:week|wk|vecka)(?![\p{L}\p{N}])|\b(?:weekly|pro\s+woche|w[öo]chentlich|par\s+semaine|hebdomadaire|semanal(?:mente)?|por\s+semana|a\s+la\s+semana|alla\s+settimana|settimanale|wekelijks)\b)/iu.test(value)) return 'weekly';
  if (/(?:\/\s*(?:day|tag|jour|d[íi]a|dia|giorno|dag|dzie[ńn])(?![\p{L}\p{N}])|\bper\s+(?:day|dag)(?![\p{L}\p{N}])|\b(?:daily|tagess?atz|pro\s+tag|t[äa]glich|tjm|par\s+jour|journalier|journali[èe]re|diari[oa]|por\s+d[íi]a|al\s+d[íi]a|por\s+dia|al\s+giorno|giornalier[oa]|dagelijks|dziennie)\b)/iu.test(value)) return 'daily';
  if (/(?:\/\s*(?:hour|hr|h|stunde|std\.?|heure|hora|ora|uur|godz(?:in[ęe]|\.)?|timme|tim)(?![\p{L}\p{N}])|\bper\s+(?:hour|hr|uur|timme)(?![\p{L}\p{N}])|\b(?:hourly|stundenlohn|stundensatz|pro\s+stunde|st[üu]ndlich|par\s+heure|taux\s+horaire|horaire|por\s+hora|a\s+la\s+hora|all['’]ora|(?:paga|tariffa|compenso|retribuzione|stipendio|salario|costo|lordo)\s+orari[oa]|uurtarief|(?:na|za)\s+godzin[ęe]|i\s+timmen|pr\.\s*time)\b)/iu.test(value)) return 'hourly';
  // Weak hints, checked only after every explicit pay period: "a year" and
  // "p.a." also appear in review-timing prose ("reviewed twice a year"), which
  // must never reclassify a monthly or hourly figure as annual pay. "$50 an
  // hour" and "$4,000 a month" read the same way, and the first one written
  // wins.
  const weak = [
    [/\ba\s+(?:year|yr)\b|\bp\.\s*a\.?(?![a-z])/i, 'annual'],
    [/(?:\d{3}(?:[.,]\d\d)?|\d\s*(?:[km]|lakhs?))\s*(?:(?:\p{Sc}|(?:gbp|eur|usd|cad|aud|nzd|inr|sgd|zar|chf)\b)\s*)?pa\b/iu, 'annual'],
    [/\ban?\s+(?:hour|hr)\b/i, 'hourly'],
    [/\ba\s+day\b/i, 'daily'],
    [/\ba\s+week\b/i, 'weekly'],
    [/\ba\s+month\b/i, 'monthly'],
  ];
  let first = null;
  for (const [re, period] of weak) {
    const at = value.search(re);
    if (at !== -1 && (first === null || at < first.at)) first = { at, period };
  }
  if (first) return first.period;
  return czechPeriod(value);
}

// Symbols that name exactly one currency. `$` does not (USD, CAD, AUD…).
const CURRENCY_SYMBOLS = /** @type {Record<string, string>} */ ({
  '€': 'EUR', '£': 'GBP', '₹': 'INR', '₩': 'KRW', '₺': 'TRY', '฿': 'THB', '₪': 'ILS', '₫': 'VND', '₱': 'PHP', '₽': 'RUB', '₴': 'UAH', '₦': 'NGN',
});
// Dollar-family prefixes and local-currency words that name one currency
const CURRENCY_MARKERS = /** @type {[RegExp, string][]} */ ([
  [/(?<![A-Za-z])R\$/, 'BRL'], [/(?<![A-Za-z])S\$/, 'SGD'], [/(?<![A-Za-z])(?:A|AU)\$/, 'AUD'], [/(?<![A-Za-z])(?:C|CA)\$/, 'CAD'],
  [/(?<![A-Za-z])NZ\$/, 'NZD'], [/(?<![A-Za-z])HK\$/, 'HKD'], [/(?<![A-Za-z])NT\$/, 'TWD'], [/(?<![A-Za-z])US\$/, 'USD'], [/(?<![A-Za-z])MX\$/, 'MXN'],
  [/\bzł(?![A-Za-z])/i, 'PLN'], [/(?<![A-Za-z])Kč(?![A-Za-z])/i, 'CZK'], [/(?<![A-Za-z])Ft(?![A-Za-z])/, 'HUF'],
]);
const CURRENCY_CODE_RE = /(?<![A-Za-z])[A-Z]{3}(?![A-Za-z])/g;

/**
 * The currency a compensation string names: its one upper-case three-letter
 * code ("USD"), else its one unambiguous symbol (€, £, ₹). `undefined` when it
 * names none, a bare `$` included, so the caller may fall back to another
 * source; `''` when it names more than one, so no fallback overrides the text.
 *
 * @param {unknown} raw
 * @returns {string | undefined}
 */
export function compensationCurrency(raw) {
  const text = String(raw ?? '');
  const codes = new Set((text.match(CURRENCY_CODE_RE) || []).map(canonicalCurrencyCode).filter(Boolean));
  if (/人民[币幣]/.test(text)) codes.add('CNY');
  const symbols = new Set([...text].map((c) => CURRENCY_SYMBOLS[c]).filter(Boolean));
  for (const [re, code] of CURRENCY_MARKERS) if (re.test(text)) symbols.add(code);
  if (codes.size === 1) return [...codes][0];
  if (codes.size === 0 && symbols.size === 1) return [...symbols][0];
  if (codes.size === 0 && symbols.size === 0) return undefined;
  return '';
}

/**
 * parseAmount() for an annual figure whose string may repeat its currency
 * code after each bound ("65.000 EUR-75.000 EUR"). null when the string names
 * a non-annual period ("$20-25/hr", "5.000 EUR per month") or no amount.
 *
 * @param {unknown} raw
 * @returns {{min: number, max: number, mid: number} | null}
 */
export function parseAnnualCompensation(raw) {
  const text = String(raw ?? '');
  const period = compensationPeriod(text);
  if (period && period !== 'annual') return null;
  return parseAmount(
    text.replace(CURRENCY_CODE_RE, (code) => (canonicalCurrencyCode(code) ? ' ' : code)).replace(/\s+/g, ' '),
  );
}
