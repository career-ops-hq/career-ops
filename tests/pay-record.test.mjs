import { test } from 'node:test';
import assert from 'node:assert/strict';
import { payRecord, providerPay, clearsFloor, paySourceOf, periodOriginal } from '../lib/pay-record.mjs';

const fields = (o) => ({ comp_min: 100000, comp_max: 140000, comp_currency: 'USD', comp_period: 'year', comp_type: 'base', comp_source: 'jd_stated', ...o });

test('posted range: annual base, exact, source is the JD even when a law forced the disclosure', () => {
  for (const comp_source of ['jd_stated', 'jd_transparency_law']) {
    const r = payRecord(fields({ comp_source }), { text: '$100,000 - $140,000 per year' });
    assert.equal(r.pay_source, 'posted range in the JD');
    assert.equal('pay_confidence' in r, false);
    assert.deepEqual([r.pay_min, r.pay_max, r.pay_mid, r.period_original, r.pay_type], [100000, 140000, 120000, 'year', 'base']);
    assert.equal(r.pay_raw, '$100,000 - $140,000 per year');
  }
  assert.equal(paySourceOf('jd_stated', 'The pay transparency disclosure for this role: $1-$2'), 'pay-transparency disclosure on the posting');
});

test('hourly is x2080 with assumptions flagged; the original period is kept', () => {
  const r = payRecord(fields({ comp_min: 59, comp_max: 89, comp_period: 'hour' }), { text: '$59 - $89 per hour' });
  assert.deepEqual([r.pay_min, r.pay_max, r.period_original], [122720, 185120, 'hour']);
  assert.equal(periodOriginal('$9,000 per month', 'year'), 'month');
  assert.equal(periodOriginal('$2,000 weekly', 'year'), 'week');
  assert.equal(periodOriginal('$500 per day', 'year'), 'day');
});

test('one-sided ranges keep the missing side null', () => {
  const upTo = payRecord(fields({ comp_min: null, comp_max: 150000 }), { text: 'up to $150,000' });
  assert.deepEqual([upTo.pay_min, upTo.pay_max, upTo.pay_mid], [null, 150000, null]);
  const from = payRecord(fields({ comp_min: 120000, comp_max: null }), { text: 'starting at $120,000' });
  assert.deepEqual([from.pay_min, from.pay_max, from.pay_mid], [120000, null, null]);
});

test('types, estimates and absent pay', () => {
  assert.equal(payRecord(fields({ comp_type: 'ote' }), { text: '$100k-$140k OTE' }).pay_type, 'OTE');
  assert.equal(payRecord(fields({ comp_type: 'total' }), { text: '' }).pay_type, 'total comp');
  assert.equal(payRecord(fields(), { text: '$100k-$140k plus annual bonus' }).pay_type, 'base+bonus');
  assert.equal(payRecord(fields({ comp_source: 'estimate' }), { text: '' }), null);
  assert.equal(payRecord(fields({ comp_source: 'none', comp_min: null, comp_max: null }), { text: 'competitive' }), null);
});

test('currency: pay stays in the posting currency, USD is separate and dated', () => {
  const r = payRecord(fields({ comp_currency: 'CAD' }), { text: 'C$100,000 - C$140,000', derivedOn: '2026-10-22' });
  assert.equal(r.pay_currency, 'CAD');
  assert.equal(r.pay_min, 100000);
  assert.equal(r.pay_usd_min, 72000);
  assert.deepEqual([r.pay_fx_source, r.pay_fx_date], ['static table', '2026-10-22']);
});

test('floor check: posted pay is judged on pay_max, other pay on pay_mid; unknown is null', () => {
  const posted = payRecord(fields({ comp_min: 150000, comp_max: 200000 }), { text: '' });
  assert.equal(clearsFloor(posted, 180000), true);
  assert.equal(clearsFloor(posted, 210000), false);
  const est = payRecord(fields({ comp_source: 'estimate', comp_min: 150000, comp_max: 200000 }), { text: '' });
  assert.equal(clearsFloor(est, 180000), null);
  const floorOnly = payRecord(fields({ comp_min: 120000, comp_max: null }), { text: '' });
  assert.equal(clearsFloor(floorOnly, 100000), true);
  assert.equal(clearsFloor(floorOnly, 150000), null);
  assert.equal(clearsFloor(null, 100000), null);
});

test('provider pay is read from an ATS salary object', () => {
  assert.equal(providerPay({ min: '95000', max: '125000', currency: 'USD' }).pay_mid, 110000);
});

test('an unknown posting currency is not recorded as USD', () => {
  const r = payRecord(fields({ comp_currency: null, comp_min: 100000, comp_max: 140000 }), { text: '100000-140000' });
  assert.deepEqual([r.pay_min, r.pay_max], [100000, 140000]);
  assert.equal(r.pay_currency, '');
  assert.deepEqual([r.pay_usd_min, r.pay_usd_max, r.pay_usd_mid], [null, null, null]);
  assert.equal(r.pay_fx_source, '');
  assert.equal(clearsFloor(r, 120000), null);
});

test('provider pay without a stated period keeps posted figures and no annual comparison', () => {
  const usd = providerPay({ min: '95000', max: '125000', currency: 'USD' });
  assert.deepEqual([usd.pay_min, usd.pay_max, usd.pay_mid], [95000, 125000, 110000]);
  assert.deepEqual([usd.pay_usd_min, usd.pay_usd_max, usd.pay_usd_mid], [null, null, null]);
  assert.equal(usd.period_original, '');
  assert.equal(clearsFloor(usd, 110000), null);
  assert.equal(clearsFloor(usd, 130000), null);
  const cad = providerPay({ min: 100000, max: 140000, currency: 'CAD' }, { derivedOn: '2026-10-22' });
  assert.deepEqual([cad.pay_min, cad.pay_max, cad.pay_usd_min, cad.pay_usd_max], [100000, 140000, null, null]);
  assert.deepEqual([cad.pay_fx_source, cad.pay_fx_date], ['', '']);
  const unknown = providerPay({ min: 100000, max: 140000, currency: '' });
  assert.deepEqual([unknown.pay_usd_min, unknown.pay_usd_max], [null, null]);
  const floor = providerPay({ min: 120000, currency: 'USD' });
  assert.deepEqual([floor.pay_min, floor.pay_max, floor.pay_usd_min, floor.pay_usd_max, floor.pay_usd_mid], [120000, null, null, null, null]);
});

test('a range with no currency keeps the period the figure was read in', () => {
  const r = payRecord(fields({ comp_currency: null, comp_min: 4000, comp_max: 5000 }),
    { text: 'Yearly bonus plus posted base range 4k - 5k per month', statedPeriod: 'month' });
  assert.equal(r.period_original, 'month');
});

test('a range with no currency still records base+bonus', () => {
  const r = payRecord(fields({ comp_currency: null }), { text: '100k-140k per year plus bonus' });
  assert.equal(r.pay_type, 'base+bonus');
  assert.equal(payRecord(fields({ comp_currency: null }), { text: '100k-140k per year' }).pay_type, 'base');
});

test('a range beside an ISO code with no period stays unknown', async () => {
  const { parseCompText } = await import('../lib/comp-fields.mjs');
  for (const text of ['30-35 USD', 'USD 30 - 35', '30 to 35 EUR']) {
    const parsed = parseCompText(text);
    assert.deepEqual([parsed?.min, parsed?.max, parsed?.period, parsed?.periodUnstated], [30, 35, null, true], text);
  }
  // Only the range beside the code is pay, not another small range in the text.
  for (const text of ['Team of 10-15. USD 30-35', 'Team of 10-15. $30-35']) {
    const local = parseCompText(text);
    assert.deepEqual([local?.min, local?.max, local?.periodUnstated], [30, 35, true], text);
  }
  // A larger unmarked range is not pay either, and a range marked by a
  // currency word still widens the band.
  for (const text of ['Office of 1000-1500 staff. USD 30-35', 'Office of 1000-1500 staff. $30-35']) {
    const near = parseCompText(text);
    assert.deepEqual([near?.min, near?.max, near?.periodUnstated], [30, 35, true], text);
  }
  const euros = parseCompText('€30-35; 40-45 euros');
  assert.deepEqual([euros.min, euros.max, euros.period], [30, 45, null]);
  // An ISO code elsewhere does not turn another range into pay.
  const salary = parseCompText('Team of 10-15. USD 150,000 - 180,000');
  assert.deepEqual([salary.min, salary.max, salary.period], [150000, 180000, 'year']);
});

test('a euro word marks only the range beside it', async () => {
  const { parseCompText } = await import('../lib/comp-fields.mjs');
  for (const text of ['Team of 10-45. €30-35; 40-45 euros', 'Team of 10-45. €30-35; euros 40-45']) {
    const parsed = parseCompText(text);
    assert.deepEqual([parsed?.min, parsed?.max, parsed?.periodUnstated], [30, 45, true], text);
  }
});

test('an ISO code after each bound marks the range', async () => {
  const { parseCompText } = await import('../lib/comp-fields.mjs');
  for (const text of ['30 USD - 35 USD', '30 USD to 35 USD', 'USD 30 - USD 35']) {
    const parsed = parseCompText(text);
    assert.deepEqual([parsed?.min, parsed?.max, parsed?.periodUnstated], [30, 35, true], text);
  }
  for (const text of ['USD 30-35; USD 1000 - USD 1500', 'USD 30-35; USD 1000 and up to USD 1500']) {
    assert.equal(parseCompText(text)?.max, 1500, text);
  }
});

test('a code that is not beside the range does not mark it', async () => {
  const { parseCompText } = await import('../lib/comp-fields.mjs');
  for (const text of ['Team of 10 to 15. Salary paid in USD', '10 people - 15 USD budget holders']) {
    assert.equal(parseCompText(text)?.periodUnstated ?? false, false, text);
    assert.notEqual(parseCompText(text)?.min, 10, text);
  }
});

test('a small marked range beside a salary range does not unstate the period', async () => {
  const { parseCompText } = await import('../lib/comp-fields.mjs');
  for (const text of ['Equipment 600-700 USD. Base salary 120,000-150,000 USD',
    'Equipment 60-70 USD. Base salary $120k-150k', 'Equipment $600-700. Base salary $120,000']) {
    const parsed = parseCompText(text);
    assert.deepEqual([parsed?.min, parsed?.period, parsed?.periodUnstated], [120000, 'year', false], text);
  }
  // With no salary-sized range the small one is still pay with no stated period.
  const alone = parseCompText('Office of 1000-1500 staff. 60-70 USD');
  assert.deepEqual([alone?.min, alone?.max, alone?.periodUnstated], [60, 70, true]);
  assert.notEqual(parseCompText('Equipment 600-700 USD')?.min, 600);
});

test('a salary range that is rejected does not suppress the small range beside it', async () => {
  const { parseCompText } = await import('../lib/comp-fields.mjs');
  for (const text of ['USD 30-35; USD 1500-1000', '$30-35; $150k-100k']) {
    const p = parseCompText(text);
    assert.deepEqual([p?.min, p?.max, p?.period], [30, 35, null], text);
  }
});

test('a range from zero does not stand as the salary beside a small range', async () => {
  const { parseCompText } = await import('../lib/comp-fields.mjs');
  const parsed = parseCompText('USD 30-35; $0-2K');
  assert.deepEqual([parsed?.min, parsed?.max, parsed?.periodUnstated], [30, 35, true]);
  // A positive salary range still keeps the small equipment range out of the pay.
  // The 1,000 annual floor drops the 500 bound, so the salary reads as 2,000.
  const salary = parseCompText('Equipment $30-35; Base salary $0.5K-2K');
  assert.deepEqual([salary?.min, salary?.max, salary?.period], [2000, 2000, 'year']);
});

test('a bonus range does not stand as the salary beside a small range', async () => {
  const { parseCompText } = await import('../lib/comp-fields.mjs');
  for (const text of ['Base $30-$35; bonus $0.5K-2K', 'Base $30-$35, bonus $1K-2K', 'Base $30-$35; sign-on $1,000-$5,000']) {
    const p = parseCompText(text);
    assert.deepEqual([p?.min, p?.max, p?.period, p?.periodUnstated], [30, 35, null, true], text);
  }
  // A range stays the salary when its clause labels it so, or names no bonus.
  for (const text of ['Equipment $30-35; Salary $50K-60K (bonus eligible)', 'Equipment $30-35; base $50K-60K (bonus eligible)', 'Equipment $30-35; $50K-60K (bonus eligible)', 'Equipment $30-35; $50K-60K', 'Equipment $30-35; $50K-60K plus bonus']) {
    const p = parseCompText(text);
    assert.deepEqual([p?.min, p?.max, p?.period], [50000, 60000, 'year'], text);
  }
});

