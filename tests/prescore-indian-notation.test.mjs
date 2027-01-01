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
  const { extractJdComp, scoreComp, profileFloor } = await import(pathToFileURL(join(ROOT, 'prescore.mjs')).href);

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

  // ── A funding round or a revenue figure is the company's money ──────────
  // main keeps the figure and flags it (isNonSalaryFigure), and scoreComp skips
  // a flagged figure; this branch used to drop it, so the assertions read the
  // pay figures only.
  {
    const pay = (text) => extractJdComp(text).annual.filter((f) => !f.nonSalary);
    const got = pay('Salary: INR 1200000 per year\nWe raised 50 crore in funding.');
    if (got.length === 1 && got[0].min === 1_200_000) pass('a funding round in crore adds no salary figure');
    else fail(`funding round → ${JSON.stringify(got)}`);
    const revenue = pay('Salary: ₹18 lakh\nAnnual revenue: 500 crore');
    if (revenue.length === 1 && revenue[0].min === 1_800_000) pass('a revenue figure in crore adds no salary figure');
    else fail(`revenue → ${JSON.stringify(revenue)}`);
    // The same sentence with a currency marker of its own takes the other
    // pass, so it needs the check as well.
    const marked = pay('Salary: INR 1200000 per year\nWe raised ₹50 crore in funding.');
    if (marked.length === 1 && marked[0].min === 1_200_000) pass('a funding round with a currency marker adds no salary figure');
    else fail(`currency-marked funding → ${JSON.stringify(marked)}`);
    const markedOnly = extractJdComp('We raised Rs. 50 crore in funding.').annual;
    if (markedOnly.length === 1 && markedOnly[0].nonSalary === true) pass('a funding line on its own states no pay');
    else fail(`funding line → ${JSON.stringify(markedOnly)}`);
    const below = scoreComp(extractJdComp('Salary: INR 1200000 per year\nWe raised 50 crore in funding.'), profileFloor({ compensation: { minimum: '18 lakh', currency: 'INR' } }));
    if (below.score === 1 && !below.unknown) pass('funding does not lift a below-floor posting');
    else fail(`funding against a floor → ${JSON.stringify(below)}`);
  }

  // ── A grouped figure is one number, not the run after its comma ──────────
  one('Compensation: 1,000 lakhs', 100_000_000, 100_000_000, 'INR');

  // ── A finance word elsewhere is not the company's money ──────────────────
  {
    const raises = extractJdComp('Salary: 24 lakhs with annual raises').annual;
    if (raises.length === 1 && raises[0].min === 2_400_000) pass('"with annual raises" keeps the salary');
    else fail(`raises → ${JSON.stringify(raises)}`);
    const analyst = extractJdComp('Investment analyst salary: USD 100000 per year').annual;
    if (analyst.length === 1 && analyst[0].min === 100_000) pass('a finance role name keeps the salary');
    else fail(`investment analyst → ${JSON.stringify(analyst)}`);
    const below = scoreComp(extractJdComp('Investment analyst salary: USD 100000 per year'), profileFloor({ compensation: { minimum: '150000', currency: 'USD' } }));
    if (below.score === 1 && !below.unknown) pass('a finance role name does not hide a below-floor figure');
    else fail(`investment analyst against a USD floor → ${JSON.stringify(below)}`);
  }

  // ── Revenue on a monthly cadence adds neither output ─────────────────────
  {
    const got = extractJdComp('Salary: INR 1200000 per year\nRevenue: 1 crore per month');
    const pay = got.annual.filter((f) => !f.nonSalary);
    if (pay.length === 1 && pay[0].min === 1_200_000 && got.nonAnnual === null) pass('a monthly revenue line is not read as pay');
    else fail(`monthly revenue → ${JSON.stringify(got)}`);
  }

  // ── A scale word applies to both bounds of a range ──────────────────────
  one('Salary: 18-24 lakhs', 1_800_000, 2_400_000, 'INR');
  one('Salary: 18 to 24 lakhs', 1_800_000, 2_400_000, 'INR');
  one('Salary: 1.2 - 1.8 Cr', 12_000_000, 18_000_000, 'INR');

  // ── An open lower bound keeps its "+" after the scale word ──────────────
  {
    const got = extractJdComp('Salary: ₹18 lakh+').annual;
    if (got.length === 1 && got[0].min === 1_800_000 && got[0].open) pass('"₹18 lakh+" is an open lower bound');
    else fail(`"₹18 lakh+" → ${JSON.stringify(got)}`);
  }

  // ── A currency named after the scale word outranks the INR default ──────
  one('Salary: 2 lakh USD per year', 200_000, 200_000, 'USD');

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
