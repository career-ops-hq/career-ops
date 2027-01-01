// A pay range whose bounds are joined by a hyphen look-alike: the non-breaking
// hyphen (U+2011) word processors insert, the Unicode hyphen (U+2010), the
// figure dash (U+2012), the minus sign (U+2212) or the full-width hyphen-minus.
//
// Before: parseAmount() read "80k‑90k" and "$168,000 ‑ $210,000" as
// nothing, so `all-in-comp.mjs --range` refused the posted range and
// salary-gap.mjs dropped the advertised band, and prescore read
// "$90,000 ‑ $120,000" as two separate figures and an hourly
// "$40‑$55 per hour" as an annual $40 salary.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseAmount, parseAnnualCompensation } from '../providers/_salary-text.mjs';
import { extractJdComp } from '../prescore.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DASHES = ['‐', '‑', '‒', '−', '﹣', '－'];
const hex = (c) => c.codePointAt(0).toString(16);

test('parseAmount reads a range joined by any hyphen look-alike', () => {
  for (const d of DASHES) {
    assert.deepEqual(parseAmount(`80k${d}90k`), { min: 80000, max: 90000, mid: 85000 }, `U+${hex(d)} tight`);
    assert.deepEqual(parseAmount(`$120,000 ${d} $150,000 USD`), { min: 120000, max: 150000, mid: 135000 }, `U+${hex(d)} spaced`);
    assert.deepEqual(parseAmount(`€60.000${d}€75.000`), { min: 60000, max: 75000, mid: 67500 }, `U+${hex(d)} period-grouped`);
  }
  assert.deepEqual(parseAnnualCompensation('65.000 EUR‑75.000 EUR per year'), { min: 65000, max: 75000, mid: 70000 });
  assert.deepEqual(parseAmount('25‑40万'), { min: 250000, max: 400000, mid: 325000 }, 'Chinese range');
});

test('parseAmount still reads the dashes it already read, and a lone dash as nothing', () => {
  for (const d of ['-', '–', '—']) {
    assert.deepEqual(parseAmount(`80k${d}90k`), { min: 80000, max: 90000, mid: 85000 });
  }
  assert.equal(parseAmount('‑'), null);
  assert.equal(parseAmount('−'), null);
});

test('all-in-comp --range accepts a range written with a non-breaking hyphen', () => {
  const out = execFileSync(process.execPath, [join(ROOT, 'all-in-comp.mjs'), '--range', '$168,000 ‑ $210,000', '--json'], { encoding: 'utf8' });
  const result = JSON.parse(out);
  assert.equal(result.range.min, 168000);
  assert.equal(result.range.max, 210000);
  assert.equal(result.components.base, 189000);
});

test('prescore reads a hyphen look-alike range as one band', () => {
  for (const d of DASHES) {
    const comp = extractJdComp(`Compensation: $90,000 ${d} $120,000 per year.`);
    assert.deepEqual(comp.annual.map((f) => [f.min, f.max, f.currency, f.raw]),
      [[90000, 120000, 'USD', `$90,000 ${d} $120,000`]], `U+${hex(d)}`);
  }
});

test('prescore keeps an hourly hyphen look-alike range out of the annual figures', () => {
  const comp = extractJdComp('Pay: $40‑$55 per hour');
  assert.deepEqual(comp.annual, []);
  assert.equal(comp.nonAnnual?.raw, '$40‑$55');
});
