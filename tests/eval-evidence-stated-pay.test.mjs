// A posting can state its pay in a layout postingStatesPay does not know, such
// as "£31,000 - £41,000" on a line of its own. The evaluation then lost the
// correct figure and said compensation was unknown. The figure the reply gives
// as advertised is looked up in the posting instead.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UNKNOWN_COMP_SENTENCE, normalizeEvaluationText } from '../lib/eval-evidence.mjs';

const bullet = (figure) => `- **Advertised range:** ${figure}`;
const row = (figure) => `| Advertised (JD) | ${figure} | JD |`;
const field = (figure) => `advertised_comp: "${figure}"`;

function reply(advertised) {
  const inSummary = advertised.startsWith('advertised_comp');
  return `## D) Comp and Demand

Demand is steady.
${inSummary ? '' : advertised}
- **Compensation reliability:** High. The salary of the role is stated.

## Machine Summary

\`\`\`yaml
score: 4.2
final_decision: "Apply"
${inSummary ? advertised : 'advertised_comp: null'}
score_evidence:
  compensation: "supported"
\`\`\`
`;
}

function assertKept(posting, advertised) {
  const out = normalizeEvaluationText(reply(advertised), posting);
  const label = `${JSON.stringify(posting)} / ${advertised}`;
  assert.equal(out.includes(advertised), true, label);
  assert.equal(out.includes(UNKNOWN_COMP_SENTENCE), false, label);
  assert.match(out, /compensation: "supported"/, label);
}

function assertUnknown(posting, advertised) {
  const out = normalizeEvaluationText(reply(advertised), posting);
  const label = `${JSON.stringify(posting)} / ${advertised}`;
  assert.equal(out.includes(UNKNOWN_COMP_SENTENCE), true, label);
  assert.match(out, /compensation: "unknown"/, label);
}

test('an advertised figure that the posting prints is kept, wherever the report puts it', () => {
  const posting = 'Ward Manager\n£31,000 - £41,000\nLiverpool';
  for (const place of [bullet, row, field]) assertKept(posting, place('£31,000 - £41,000'));
});

test('the figure is compared by value, not by spelling', () => {
  for (const [posting, figure] of [
    ['$120,000 - $150,000 a year', '$120K to $150K'],
    ['£40-55k + benefits', '£40,000 – £55,000'],
    ['Gehalt: EUR 60.000 - 75.000', '€60,000-€75,000'],
    ["CHF 110'000 - 130'000", 'CHF 110,000 - 130,000'],
    ['PLN 20 000 - 25 000 per month', '20,000 - 25,000 PLN'],
    ['Salary range: 95000-120000', '95,000 - 120,000'],
    ['$30,000.00 - $35,000.00 /Year', '$30,000 - $35,000'],
    ['£10.72 p/h which is paid weekly', '£10.72 per hour (about £22,300 a year)'],
    ['Grade 7 106,086 - 118,816 AUD', '106,086 - 118,816 AUD'],
    ['Ward Manager\n£31,000 - £41,000\nLiverpool', '£31,000/year - £41,000/year'],
    ['A$90,000 plus super', '90,000 AUD'],
    ['NZ$90,000 plus super', '$90,000'],
    ['Paid to us $90,000 a year', 'CAD 90,000'],
    ['US $90,000 annually', 'USD 90,000 per year'],
    ['Contact Us $90,000 a year', 'CAD 90,000'],
    ['ca$120,000 a year', '120,000 CAD'],
    ['Support Engineer (35-40k) plus benefits', '£35,000 - £40,000'],
    ['Full time\n45k\nChesterfield', '£45,000'],
    ['£25k basic salary (40k OTE)', '£40,000 OTE'],
    ['Sales Executive, 45k+', '£45,000'],
    ...['45k + bonus', '45k+ bonus', '45k+bonus', '45k + annual bonus', '45k+ 10% bonus', '45k + company car', '45k+ benefits',
      '45k + 5k bonus', '45k + £5,000 bonus', '45k + up to 5k annual bonus', '45k + 25 days holiday', '45k+ stock', '45k+ stock options', '45k + car allowance', '45k + bonus Hybrid London',
      '45k + bonus of up to 10%', '45k + bonus if targets are met', '45k + commission uncapped', '45k + bonus payments', '45k + pension matched to 5%']
      .map((pay) => [`Sales Executive, ${pay}`, '£45,000']),
    ['Salary range: 401000-450000', 'INR 401,000 - INR 450,000'],
    ['£31,000 - £41,000 per annum, paid monthly', '£31,000/yr - £41,000/yr'],
  ]) assertKept(posting, bullet(figure));
});

test('an advertised figure the posting does not print is still removed', () => {
  for (const [posting, figure] of [
    ['Competitive salary. Remote.', '$120,000 - $150,000'],
    ['We raised $50M in Series B.', '$140,000'],
    ['£500 joining bonus', '£28,000'],
    ['Car allowance £31,000', '£31,000 - £41,000'],
    ['Ward Manager\n£31,000 - £41,000\nLiverpool', '£31,000 - £41 million'],
  ]) {
    assertUnknown(posting, bullet(figure));
    assert.equal(normalizeEvaluationText(reply(bullet(figure)), posting).includes(figure), false, figure);
  }
});

test('a number that is not money in the posting does not confirm a pay figure', () => {
  assertUnknown('Competitive salary. 40 hours a week.', bullet('$40/hour'));
  assertUnknown('You will support 120 stores.', bullet('$120k'));
  assertUnknown('Raised $50M in Series B.', bullet('$50M'));
  assertUnknown('Revenue of $7.0 billion.', bullet('$7'));
  // "try" is TRY only in capitals.
  assertUnknown('You will try 40 tools.', bullet('$40/hour'));
});

test('a number of a thousand or more without a currency is pay only behind a pay word', () => {
  assertUnknown('We have 120,000 employees. Competitive salary.', bullet('$120K'));
  assertUnknown('Competitive salary for our 12,000 staff.', bullet('$12,000'));
  assertUnknown('Leipzig office, 04552 Borna', bullet('€4,552'));
  // A "k" on its own can count anything as well.
  assertUnknown('We support 120k users.', bullet('$120k'));
  for (const users of ['120k+ users', '120k + users', '120k+users', '120k+ stock items', '120k + car owners', '120k + 5k users', '120k+ bonus points', '120k + equity traders', '120k+ stock of parts']) assertUnknown(`We support ${users}.`, bullet('$120k'));
  assertUnknown('From 100k to 120k lines of code.', bullet('$100k'));
  assertUnknown('Benefits: 401k, dental.', bullet('$401k'));
  assertKept('Salaris tussen 2500-2900 bruto per maand', bullet('€2,500 - €2,900 per month'));
  assertKept('Salary: from 95000 up to 120000', bullet('$95,000 - $120,000'));
});

test('another currency, or money of another kind, does not confirm a pay figure', () => {
  assertUnknown('€50,000 signing budget', bullet('$50,000'));
  assertUnknown('£50,000 a year', bullet('€50,000'));
  assertUnknown('You will run a $500,000 budget.', bullet('$500,000'));
  assertUnknown('$1,500 sign-on bonus', bullet('$1,500 a week'));
  // A dollar with its country is that dollar.
  assertUnknown('Package A$90,000 annually', bullet('USD 90,000'));
  assertUnknown('Package USD 90,000 annually', bullet('A$90,000'));
  assertUnknown('Package ca$120,000 annually', bullet('US$120,000'));
  assertUnknown('Package US$120,000 annually', bullet('ca$120,000'));
  // What is said of a range is said of both its ends.
  assertUnknown('$1,500 - $2,000 sign-on bonus', bullet('$1,500'));
  assertUnknown('Budget: $1,500 - $2,000', bullet('$2,000'));
  assertUnknown('You will manage a $1,500 - $2,000/month budget.', bullet('$1,500/month'));
});

test('another pay period does not confirm a pay figure', () => {
  assertUnknown('£10.72 p/h which is paid weekly', bullet('£10.72 per year'));
  assertUnknown('£400 - £500 per day', bullet('£400 - £500 a week'));
  // The period behind the first bound is the second one's too.
  assertUnknown('£400 p/h - £500', bullet('£400/hour - £500/year'));
});

test('both ends of a range are looked up, with a period behind the first one too', () => {
  const posting = 'Ward Manager\n£31,000 - £41,000\nLiverpool';
  for (const figure of ['£31,000 - £99,000', '£31,000/year - £99,000/year', '£31,000 per annum to £99,000 per annum', '£31,000 p.a. - £99,000 p.a.', '£31,000 p/h - £99,000 p/h', '£31,000 annually - £99,000 annually']) {
    assertUnknown(posting, bullet(figure));
  }
});

test('"not stated" next to a market figure is not a stated figure', () => {
  assertUnknown('Remote role.', bullet('not stated'));
  assertUnknown('Remote role.', bullet('not stated; market is $140,000'));
  assertUnknown('You will run a $500,000 budget.', bullet('unknown, with a $500,000 budget to run'));
});

test('a sentence about the advertised salary counts as well', () => {
  const sentence = 'The advertised salary of £45k is above the median for the role.';
  assertKept('Software Consultant - Birmingham - Up to £45k', sentence);
  assertUnknown('Software Consultant - Birmingham. Competitive salary.', sentence);
});
