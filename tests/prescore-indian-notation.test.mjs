// tests/prescore-indian-notation.test.mjs — the Indian ways of writing pay, and
// a currency named as a word (#8817).
//
// extractJdComp's patterns stop the numeric run at the unit, so "₹18 lakhs" was
// read as 18 rupees and "INR 1.8 Cr" as 1.8: a band no floor is ever compared
// against. "Rs." was not a currency marker at all, so the figure vanished, and
// "₹18 LPA" was reported twice — once as 18 by the plain pass and once as
// 1,800,000 by the LPA pass.
import { pass, fail, ROOT } from './helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';

console.log('\nprescore.mjs — Indian scale words and word-spelled currencies');

try {
  const { extractJdComp } = await import(pathToFileURL(join(ROOT, 'prescore.mjs')).href);

  const one = (text, min, max, currency) => {
    const got = extractJdComp(text).annual;
    const f = got[0];
    if (got.length === 1 && f.min === min && f.max === max && f.currency === currency) {
      pass(`"${text}" → ${min}–${max} ${currency}`);
    } else {
      fail(`"${text}" → ${JSON.stringify(got)}, expected one figure ${min}–${max} ${currency}`);
    }
  };

  // ── Lakh and crore, in the three spellings postings use ──────────────────
  one('₹18 lakhs per year', 1_800_000, 1_800_000, 'INR');
  one('Rs. 18 lakh per annum', 1_800_000, 1_800_000, 'INR');
  one('INR 1.8 Cr', 18_000_000, 18_000_000, 'INR');
  one('Compensation: 24 lakhs', 2_400_000, 2_400_000, 'INR');
  one('Compensation: 125.5 lakhs', 12_550_000, 12_550_000, 'INR');

  // ── Whitespace does not split a currency from its figure ─────────────────
  one('USD          2 lakh', 200_000, 200_000, 'USD');

  // ── A headcount is not pay ───────────────────────────────────────────────
  {
    const got = extractJdComp('Salary: INR 1800000 per year\nWe serve 50 lakh users').annual;
    if (got.length === 1 && got[0].min === 1_800_000) pass('a headcount in lakhs adds no salary figure');
    else fail(`headcount → ${JSON.stringify(got)}`);
    const nextLine = extractJdComp('Compensation: 24 lakhs\nEmployees receive health insurance.').annual;
    if (nextLine.length === 1 && nextLine[0].min === 2_400_000) pass('the next line is not read as the same figure');
    else fail(`next line → ${JSON.stringify(nextLine)}`);
  }

  // ── The rupee marker is written in any case ──────────────────────────────
  one('Salary: rs. 1800000', 1_800_000, 1_800_000, 'INR');
  one('Salary: RS. 1800000', 1_800_000, 1_800_000, 'INR');

  // ── LPA is read once, by the pass that knows what it means ───────────────
  one('₹18 LPA', 1_800_000, 1_800_000, 'INR');
  one('Salary: 18 LPA', 1_800_000, 1_800_000, 'INR');

  // ── A scale word with no currency marker of its own ──────────────────────
  one('Compensation: 24 lakhs', 2_400_000, 2_400_000, 'INR');

  // ── A stated currency outranks the scale word's INR default ──────────────
  one('USD 2 lakh', 200_000, 200_000, 'USD');

  // ── A currency named as a word after the figure ──────────────────────────
  one('80k - 100k euros', 80_000, 100_000, 'EUR');

  // ── Unchanged: the notations that already worked ─────────────────────────
  one('€60.000 – 80.000 €', 60_000, 80_000, 'EUR');
  one('$120,000 - $150,000', 120_000, 150_000, 'USD');
  one('75 000 EUR et 90 000 EUR', 75_000, 90_000, 'EUR');
  one('USD 90,000', 90_000, 90_000, 'USD');

  // ── Nothing here invents a figure out of unrelated words ─────────────────
  for (const text of ['Salary: $80,000 - $90,000 per year\nUsers 40', '$80,000 - $90,000 per year\nMust lift 50 pounds']) {
    const got = extractJdComp(text).annual;
    if (got.length === 1 && got[0].currency === 'USD' && got[0].min === 80_000) pass(`${JSON.stringify(text.split('\n')[1])} adds no figure`);
    else fail(`${JSON.stringify(text)} -> ${JSON.stringify(got)}`);
  }

  // ── A non-annual cadence is still not an annual band ─────────────────────
  const monthly = extractJdComp('₹18 lakhs per month');
  if (monthly.annual.length === 0 && monthly.nonAnnual) pass('a monthly Indian figure is not an annual band');
  else fail(`monthly Indian figure → ${JSON.stringify(monthly)}`);
  const monthlyScaleOnly = extractJdComp('Compensation: 24 lakhs per month');
  if (monthlyScaleOnly.annual.length === 0 && monthlyScaleOnly.nonAnnual) pass('a monthly scale-only figure is not an annual band');
  else fail(`monthly scale-only figure → ${JSON.stringify(monthlyScaleOnly)}`);
  // The same figure split across a line break: the cadence lookup reads one
  // line at a time, so a match spanning two lines reached the annual pass
  // unread and 24 lakh a month became 2,400,000 a year (#8922).
  const wrapped = extractJdComp('Compensation: 24\nlakhs per month');
  if (wrapped.annual.length === 0) pass('a scale figure split across a line break is not an annual band');
  else fail(`wrapped scale figure → ${JSON.stringify(wrapped.annual)}`);
} catch (err) {
  fail(`prescore Indian notation suite threw: ${err && err.stack ? err.stack : err}`);
}
