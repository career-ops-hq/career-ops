import test from 'node:test';
import assert from 'node:assert/strict';
import { extractJdComp, profileFloor, scoreComp } from '../prescore.mjs';

test('a Polish /mies. suffix is a monthly rate, not an annual figure', () => {
  const floor = profileFloor({ compensation: { currency: 'PLN', minimum: '48000' } });
  for (const jd of ['Wynagrodzenie 12000 zł/mies.', 'Wynagrodzenie 12000 zł/mies', 'Wynagrodzenie 12000 zł/miesiąc']) {
    const result = scoreComp(extractJdComp(jd), floor);
    assert.equal(result.unknown, true, jd);
    assert.notEqual(result.score, 1, jd);
  }
});

test('a trailing-symbol band that overlaps a leading one but ends higher keeps its upper bound', () => {
  const comp = extractJdComp('Gehalt €60.000 – 70.000 – 90.000 €');
  assert.ok(comp.annual.some((h) => (h.max ?? h.hi) === 90000), JSON.stringify(comp.annual));
});

test('a trailing symbol inside one leading band is still reported once', () => {
  assert.equal(extractJdComp('Salary €60.000 – 80.000 €').annual.length, 1);
  assert.equal(extractJdComp('Gehalt 60.000 € – 80.000 €').annual.length, 1);
});
