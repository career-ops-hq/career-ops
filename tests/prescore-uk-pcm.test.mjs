// prescore reads a UK "pcm" or "per calendar month" figure as non-annual pay, the
// way compensationPeriod() in providers/_salary-text.mjs does, so a monthly
// £2,500 is never compared against an annual floor. "PCM" in a job title is
// not a cadence.
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractJdComp } from '../prescore.mjs';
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
