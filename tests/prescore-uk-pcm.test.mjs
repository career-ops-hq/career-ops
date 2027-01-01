// prescore reads a UK "pcm" or "per calendar month" figure as non-annual pay, the
// way compensationPeriod() in providers/_salary-text.mjs does, so a monthly
// £2,500 is never compared against an annual floor. "PCM" in a job title is
// not a cadence.
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractJdComp, profileFloor, scoreComp } from '../prescore.mjs';
import { parseCompText } from '../lib/comp-fields.mjs';
import { compensationPeriod } from '../providers/_salary-text.mjs';

test('a "pcm" or "per calendar month" figure is not annual pay', () => {
  for (const [text, raw] of [
    ['Salary: £2,500 pcm', '£2,500'],
    ['£2,000 - £2,500 PCM', '£2,000 - £2,500'],
    ['£2,000 \u2014 2,500 pcm', '£2,000 \u2014 2,500'],
    ['£3,000 p.c.m.', '£3,000'],
    ['£3,000 per calendar month', '£3,000'],
    ['GBP 2,500 pcm', 'GBP 2,500'],
  ]) {
    const comp = extractJdComp(text);
    assert.deepEqual(comp.annual, [], text);
    assert.equal(comp.nonAnnual?.raw, raw, text);
  }
});

test('"PCM" in a title leaves the annual salary alone', () => {
  for (const text of [
    'PCM Audio Engineer £45,000',
    'Band 3 PCM Engineer, salary £45,000',
    'Band 3 AND PCM Engineer, salary £45,000',
    '£45,000 (PCM team)',
  ]) {
    const comp = extractJdComp(text);
    assert.equal(comp.nonAnnual, null, text);
    assert.deepEqual(comp.annual.map((f) => [f.min, f.max, f.currency]), [[45000, 45000, 'GBP']], text);
  }
});

test('"per calendar month" with no figure in front is a payroll note, not the pay period', () => {
  for (const text of [
    '£45,000 p.a., paid per calendar month',
    'Salary £45,000, paid per calendar month',
    'Paid per calendar month. Salary £45,000',
  ]) {
    const comp = extractJdComp(text);
    assert.equal(comp.nonAnnual, null, text);
    assert.deepEqual(comp.annual.map((f) => [f.min, f.max, f.currency]), [[45000, 45000, 'GBP']], text);
  }
  for (const [text, raw] of [
    ['£3,000 per  calendar month', '£3,000'],
    ['£2,000 - £2,500 per calendar month', '£2,000 - £2,500'],
    ['3,000 GBP per calendar month', '3,000 GBP'],
  ]) {
    const comp = extractJdComp(text);
    assert.deepEqual(comp.annual, [], text);
    assert.equal(comp.nonAnnual?.raw, raw, text);
  }
});

test('the code of an unsigned figure counts in upper case only, as in compensationPeriod()', () => {
  for (const [text, raw] of [
    ['2,500 GBP pcm', '2,500 GBP'],
    ['GBP 2,500 pcm', 'GBP 2,500'],
    ['2,000 - 2,500 GBP pcm', '2,000 - 2,500 GBP'],
    ['2.5k GBP pcm', '2.5k GBP'],
    ['2k - 2.5k GBP pcm', '2k - 2.5k GBP'],
    // After a currency sign the code may be lower case.
    ['£2,500 gbp pcm', '£2,500'],
    ['£2,000 - 2,500 gbp pcm', '£2,000 - 2,500'],
  ]) {
    assert.equal(compensationPeriod(text), 'monthly', text);
    const comp = extractJdComp(text);
    assert.deepEqual(comp.annual, [], text);
    assert.equal(comp.nonAnnual?.raw, raw, text);
  }
  for (const text of ['2,500 gbp pcm', 'gbp 2,500 pcm', '2,000 - 2,500 gbp pcm', '2.5k gbp pcm']) {
    assert.equal(compensationPeriod(text), null, text);
    assert.equal(extractJdComp(text).nonAnnual, null, text);
  }
});

test('a code outside prescore\'s own list still marks the figure for "pcm", as in compensationPeriod()', () => {
  for (const text of ['£2,500 GIP pcm', '£2,500 gip pcm']) {
    assert.equal(compensationPeriod(text), 'monthly', text);
    const comp = extractJdComp(text);
    assert.deepEqual(comp.annual, [], text);
    assert.equal(comp.nonAnnual?.raw, '£2,500', text);
  }
});

test('a "pcm" wrapped onto the next line stays with its figure', () => {
  const floor = profileFloor({ compensation: { minimum: '£30,000', currency: 'GBP' } });
  for (const [text, raw] of [
    ['£10,000\npcm', '£10,000'],
    ['£2,000 - £2,500\npcm', '£2,000 - £2,500'],
    ['£2,500 /\npcm', '£2,500'],
    ['Salary: £2,500\r\npcm.', '£2,500'],
  ]) {
    assert.equal(compensationPeriod(text), 'monthly', text);
    const comp = extractJdComp(text);
    assert.deepEqual(comp.annual, [], text);
    assert.equal(comp.nonAnnual?.raw, raw, text);
    assert.equal(scoreComp(comp, floor).unknown, true, text);
  }
});

test('a "PCM" that opens the next line of text, or follows a blank line, is not the figure\'s', () => {
  for (const text of [
    'Salary: £45,000\nPCM Engineer role in Leeds',
    'Salary: £45,000\npcm team, Leeds',
    'Salary: £45,000\n\npcm',
  ]) {
    assert.equal(compensationPeriod(text), null, text);
    const comp = extractJdComp(text);
    assert.equal(comp.nonAnnual, null, text);
    assert.deepEqual(comp.annual.map((f) => [f.min, f.max, f.currency]), [[45000, 45000, 'GBP']], text);
  }
});

test('wrapped currency codes and PCM words stay with the validated salary', () => {
  const floor = profileFloor({ compensation: { minimum: '£30,000', currency: 'GBP' } });
  for (const [text, raw] of [
    ['£10,000\nGBP pcm', '£10,000'],
    ['£10,000\r\nGBP pcm', '£10,000'],
    ['10,000\nGBP pcm', '10,000\nGBP'],
    ['£10,000\nGBP\npcm', '£10,000'],
    ['£2,500 per\ncalendar month', '£2,500'],
    ['£2,500 p.\r\nc.m.', '£2,500'],
  ]) {
    assert.equal(compensationPeriod(text), 'monthly', text);
    const comp = extractJdComp(text);
    assert.deepEqual(comp.annual, [], text);
    assert.equal(comp.nonAnnual?.raw, raw, text);
    assert.equal(scoreComp(comp, floor).unknown, true, text);
  }
});

test('a blank line anywhere in the PCM match separates it from the amount', () => {
  for (const text of [
    '£10,000\n\nGBP pcm',
    '£10,000\r\n \t\r\nGBP pcm',
    '£10,000 per\n\ncalendar month',
    '£10,000 p.\r\n\r\nc.m.',
    '£10,000\nGBP pcm Engineer role',
  ]) {
    assert.equal(compensationPeriod(text), null, text);
    const comp = extractJdComp(text);
    assert.equal(comp.nonAnnual, null, text);
    assert.deepEqual(comp.annual.map((f) => [f.min, f.max, f.currency]), [[10000, 10000, 'GBP']], text);
  }
});

test('pcm follows a grouped figure and a trailing currency sign, in both readers', () => {
  const floor = profileFloor({ compensation: { minimum: '£30,000' } });
  for (const text of ['£10 000 pcm', "£10'000 pcm", '10,000 £ pcm']) {
    const comp = extractJdComp(`Salary: ${text}`);
    assert.deepEqual(comp.annual, [], text);
    assert.equal(scoreComp(comp, floor).unknown, true, text);
    assert.equal(parseCompText(text)?.min, 120000, text);
  }
  // A number with no currency is still not money.
  assert.equal(extractJdComp('Grade 7 100 PCM Engineer').nonAnnual, null);
});

test('pcm on both bounds keeps each figure monthly', () => {
  assert.deepEqual(extractJdComp('Salary: £10,000 pcm - £12,000 pcm').annual, []);
});
