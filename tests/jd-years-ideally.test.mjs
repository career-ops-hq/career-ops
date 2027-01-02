import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseYearsRequirement, classifyYears } from '../jd-years.mjs';

const bar = (text) => {
  const r = parseYearsRequirement(text);
  return { status: r.status, min: r.min, confident: r.confident, display: r.display };
};
const hard = (display) => ({ status: 'stated', min: parseFloat(display), confident: true, display });
const soft = (display) => ({ status: 'preferred-only', min: null, confident: false, display: `pref ${display}` });

test('"ideally" and "preferably" after the years leave the bar hard', () => {
  for (const [text, display] of [
    ['7+ years of enterprise sales experience, ideally with exposure to AI', '7+'],
    ['6+ years in product marketing (ideally at a fintech, payments, or B2B SaaS company)', '6+'],
    ['7+ years of product management experience, preferably in Enterprise SaaS', '7+'],
    ['8+ years of experience within the Product Marketing space ideally in a tech driven company', '8+'],
    ['5+ years in deal desk, order management, or revenue operations, ideally at a SaaS company', '5+'],
    ['5+ years of accounting experience, ideally a mix of public accounting (Big 4 preferred) and industry', '5+'],
    ['5+ years of experience, ideally in SaaS, is required', '5+'],
    ['5+ years of sales experience, ideally at a bank, a fintech, or a startup', '5+'],
    ['5+ years of experience, ideally selling developer tools', '5+'],
    ['5+ years of experience, ideally leading teams', '5+'],
    ['5+ years of experience, ideally including public companies', '5+'],
    ['5+ years of experience, ideally across Europe', '5+'],
    ['5+ years of experience (Ideally in SaaS)', '5+'],
    ['5+ years of experience, ideally a combination of agency and in-house', '5+'],
    ['5+ years of experience, ideally a blend of agency and in-house', '5+'],
    ['5+ years of experience, ideally on large systems', '5+'],
    ['5+ years of experience, ideally using Kubernetes', '5+'],
    ["A bachelor's degree or equivalent, and 5+ years of experience, ideally in SaaS", '5+'],
    ['3-5 years of experience in finance, ideally in banking', '3-5'],
    ['Requirements:\n- 5+ years of experience in finance, ideally in banking\nNice to have:\n- German', '5+'],
  ]) assert.deepEqual(bar(text), hard(display), text);
});

test('the word does not reach a later bar of the same sentence', () => {
  for (const [text, min, display] of [
    ['8+ years of sales experience, ideally in SaaS, and 3+ years of experience leading teams', 3, '3/8+'],
    ['7+ years of sales experience (preferably within SaaS) with 3+ years of management experience', 3, '3/7+'],
    ['7+ years of experience with a BS, ideally in CS, or 5+ years of experience with an MS', 5, '5/7+ by degree'],
    ['Seven years of experience, ideally in SaaS, or five years of experience with an MS', 5, '5/7+'],
    ['10+ years of experience with a BS ideally in CS / 3+ years of experience with an MS', 3, '3/10+ by degree'],
    ['8+ years in sales ideally at a SaaS company with 3+ years in a leadership role', 3, '3/8+'],
    ['8+ years of experience ideally in SaaS or 3-5 years of experience with an MBA', 3, '3/8+'],
    ['8+ years of experience, ideally in SaaS, or 3+ yrs of experience in sales', 3, '3/8+'],
    ['8+ years of experience, ideally in SaaS, 3+ years of experience in sales, and 2+ years of experience leading teams', 2, '2/3/8+'],
    ['About the role\n8+ years of experience, ideally in SaaS, and 3+ years of experience required', 3, '3+'],
  ]) assert.deepEqual(bar(text), { status: 'stated', min, confident: true, display }, text);
});

test('a figure the word is about does not become a second bar', () => {
  for (const [text, display] of [
    ['7+ years of experience in sales, ideally with 3+ years of experience in SaaS', '7+'],
    ['7+ years of experience ideally with 3+ years of experience in SaaS', '7+'],
    ['7+ years of experience, ideally with over 3 years of experience in SaaS', '7+'],
    ['7+ years of experience ideally with over 3 years of experience in SaaS', '7+'],
    ['7+ years of experience preferably with 3+ years of experience in SaaS', '7+'],
    ['7+ years of experience Ideally with 3+ years of experience in SaaS', '7+'],
    ['5+ years of product management experience, ideally 3+ years on consumer products', '5+'],
    ['5 years of experience, ideally 8', '5+'],
  ]) assert.deepEqual(bar(text), hard(display), text);
});

test('the years stay preferred when the word is about them, or may be', () => {
  for (const [text, display] of [
    ['Ideally 4+ years in a strategy role', '4+'],
    // Without "experience" the bare "8+ years," is not read as a figure at all.
    ['8+ years, ideally in a role with 3+ years in SaaS', '3+'],
    ['Ideally, you have 4+ years in a strategy role, preferably in banking', '4+'],
    ['Ideally from a SaaS background, with 5+ years of experience', '5+'],
    ['5+ years of experience, ideally', '5+'],
    ['5+ years of experience (ideally)', '5+'],
    ['5+ years of experience (preferably) in sales', '5+'],
    ['5 years, ideally, of experience in sales', '5+'],
    ['5+ years of experience ideally, though we will consider less', '5+'],
    ['5+ years of experience, ideally but not necessarily', '5+'],
    ['5+ years of experience, ideally more', '5+'],
    ["5+ years of experience you'd ideally bring", '5+'],
    ['5+ years of experience ideally required', '5+'],
    ['5+ years of experience is ideally in sales', '5+'],
    ['5+ years of experience would ideally be in sales', '5+'],
    ['5+ years of experience was ideally in sales', '5+'],
    ['Your 5+ years of experience are ideally in sales', '5+'],
    ['5+ years of experience, ideally international', '5+'],
    ["5+ years of experience that's ideally in sales", '5+'],
    ["5+ years of experience is what we're ideally looking for", '5+'],
    ['5+ years of experience, ideally in SaaS, preferred', '5+'],
    ['5+ years of experience preferred, ideally in SaaS', '5+'],
    ['5+ years of experience preferred, ideally in SaaS, or 3+ years of experience in finance', '3+'],
    ['5+ years of experience, ideally in SaaS, is a plus for this role', '5+'],
    ['2+ years of experience with Salesforce, ideally with a CPQ certification and 8+ years of experience in sales', '8+'],
    ['Preferred qualifications:\n- 8 years of experience in strategy, ideally in banking', '8+'],
    ['Preferred qualifications:\n- 8+ years of experience in sales, ideally in markets where you need to travel', '8+'],
    ['Preferred qualifications:\n- 8+ years of experience, ideally in a role where you need to travel, preferably in banking', '8+'],
  ]) assert.deepEqual(bar(text), soft(display), text);
});

test('a sentence that loosens the bar, or speaks for the company, stays soft', () => {
  for (const text of [
    '8+ years of experience in sales, ideally in SaaS, or equivalent',
    'A degree or equivalent, 8+ years of experience, ideally in SaaS, or equivalent',
    '8+ years of experience, ideally in SaaS, or an MBA',
    '8+ years of experience, ideally in SaaS, or a strong portfolio',
    '8+ years of experience, ideally in SaaS, or PhD',
    "8+ years of experience, ideally in SaaS, or a relevant advanced degree",
    '8+ years of experience, ideally at a startup, or work that proves the skill',
    '8+ years of experience, ideally in SaaS, or less for the right person',
    '8+ years of experience, ideally in SaaS, fewer is fine',
    '8+ years of experience, ideally in SaaS, flexible for the right person',
    '8+ years of experience, ideally in SaaS, optional',
    '8+ years of experience, ideally in SaaS, 3+ considered',
    '8+ years of experience, ideally in SaaS, if possible',
    '8+ years of experience, ideally in SaaS (3+ with an MBA)',
    '8+ years of experience with a BS, ideally in CS, or 3+ with an MS',
    '8+ years of experience, ideally in SaaS, but exceptions happen',
    '8+ years of experience, ideally in SaaS, 3+ is fine',
    '8+ years of experience, ideally in SaaS, though exceptions happen',
    '8+ years of experience, ideally in SaaS, although exceptions happen',
    '8+ years of experience, ideally in SaaS, unless you have shipped this before',
    '8+ years of experience, ideally in SaaS, not a hard rule',
    '8+ years of experience, ideally in SaaS (minimum 3)',
    '8+ years of experience, ideally in SaaS (at least 3)',
    "We'd love to see 8+ years of experience, ideally in SaaS",
  ]) assert.deepEqual(bar(text), soft('8+'), text);
});

test('a bar that is called required stays so when the sentence offers another way in', () => {
  const r = parseYearsRequirement('About the role\n5+ years of experience, ideally in SaaS with 3+ years of experience, is required, or equivalent');
  assert.equal(r.mentions[0].kind, 'required');
});

test('a lower figure that stayed soft keeps the higher one from dropping the job', () => {
  for (const text of [
    'Requirements:\n- BS with 8+ years of experience, ideally in software\n- or MS with 3+ years of experience, ideally in software, or equivalent',
    '8+ years of experience with a BS, ideally in CS; or 3+ years with an MS, ideally in CS, or equivalent',
    '8+ years of sales experience, ideally in SaaS, or ideally 3+ years of experience as a founder',
    'No experience required\n8+ years of experience, ideally in SaaS',
    'About the role\n- 9+ years of experience in sales\nRequirements:\n- 8+ years of experience, ideally in SaaS',
    'Requirements:\n- Ideally 3+ years of experience leading teams\n- 8+ years of experience, ideally in SaaS',
    '2+ years of experience, ideally in SaaS, or an MBA, or 10 years of sales experience, preferably leading teams',
    'Requirements:\n- 8+ years of sales experience, ideally in SaaS\n- We accept 3+ years of experience with an MBA, ideally in finance',
  ]) assert.notEqual(classifyYears(parseYearsRequirement(text), { years: 3, stretchYears: 1 }), 'out', text);
  const plain = parseYearsRequirement('Requirements:\n- 8+ years of sales experience\nPreferred:\n- 3+ years of experience leading teams');
  assert.equal(plain.confident, true);
  const higher = parseYearsRequirement('Requirements:\n- 8+ years of sales experience, ideally in SaaS\nPreferred:\n- 10+ years of experience');
  assert.equal(higher.confident, true);
});

test('a bar that was firm anyway keeps its verdict', () => {
  for (const [text, display] of [
    ['8+ years of experience, ideally in a role with 3+ years in SaaS', '8+'],
    ['8+ years of experience, ideally with more than 3 years in SaaS', '8+'],
    ['8+ years of experience, ideally with more than 3+ years of experience in SaaS', '8+'],
    ['About the role\n- 8+ years of experience leading teams, ideally with 2+ years in fintech required\nPreferred:\n- 3+ years of experience leading teams', '8+'],
    ['Requirements:\n- 10+ years of experience in sales operations\n- 2+ years of experience managing people, ideally in sales', '10+'],
    ['Requirements:\n- 8+ years of sales experience required, ideally in SaaS\nPreferred:\n- 3+ years of experience leading teams', '8+'],
  ]) {
    const r = parseYearsRequirement(text);
    assert.equal(r.display, display, text);
    assert.equal(classifyYears(r, { years: 3, stretchYears: 1 }), 'out', text);
  }
});

test('two long sentences with the same opening are still two sentences', () => {
  const opening = `8+ years of experience with a BS, ideally in ${'software engineering '.repeat(10)}`;
  const r = parseYearsRequirement(`${opening}\n${opening}, or MS with 3+ years of experience, ideally in software, or equivalent`);
  assert.notEqual(classifyYears(r, { years: 3, stretchYears: 1 }), 'out');
});

test('a second bar under an unknown heading stays unsure', () => {
  assert.deepEqual(bar('About the role\n8+ years of experience, ideally in SaaS, and 3+ years of experience leading teams'),
    { status: 'stated', min: 3, confident: false, display: '3/8+' });
});

test('a lower bar next to "ideally at least" still decides', () => {
  const r = parseYearsRequirement('Preferred qualifications:\n- 3+ years of experience in sales, ideally at least 8 years of experience');
  assert.notEqual(classifyYears(r, { years: 3, stretchYears: 1 }), 'out');
});

test('a bar followed by "ideally" can be above the band', () => {
  const req = parseYearsRequirement('8+ years of experience in product marketing, ideally within a high-growth company');
  assert.equal(classifyYears(req, { years: 3, stretchYears: 1 }), 'out');
  assert.equal(classifyYears(req, { years: 7, stretchYears: 1 }), 'in');
});

test('a 100,000-character line is read quickly', () => {
  const start = performance.now();
  bar(`5+ years of experience, ${'ideally in sales, '.repeat(5600)}`);
  bar(`5+ years of experience, ideally${' '.repeat(100_000)}`);
  assert.ok(performance.now() - start < 5000);
});
