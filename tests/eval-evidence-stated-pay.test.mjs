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
  ]) assertKept(posting, bullet(figure));
});

test('an advertised figure the posting does not print is still removed', () => {
  for (const [posting, figure] of [
    ['Competitive salary. Remote.', '$120,000 - $150,000'],
    ['We raised $50M in Series B.', '$140,000'],
    ['£500 joining bonus', '£28,000'],
    ['Car allowance £31,000', '£31,000 - £41,000'],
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
