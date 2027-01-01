import test from 'node:test';
import assert from 'node:assert/strict';
import { assessLocation, bucketFor, loadLocationNeedles } from '../first-glance.mjs';

test('accented place names match the profile city in any spelling', () => {
  const cases = [
    ['Zurich', 'Zurich, Switzerland'],
    ['Zurich', 'Zürich, Switzerland'],
    ['São Paulo', 'Sao Paulo, Brazil'],
    ['Malmö', 'Malmo, Sweden'],
  ];
  for (const [city, location] of cases) {
    const loc = assessLocation(location, loadLocationNeedles({ location: { city } }));
    assert.equal(loc.status, 'fit', `${city} vs ${location}`);
    assert.equal(loc.label, location);
    assert.equal(bucketFor({ level: 'strong', fit: 'primary' }, loc), 'worth');
  }
});

test('a different city still mismatches', () => {
  const loc = assessLocation('Geneva, Switzerland', loadLocationNeedles({ location: { city: 'Zurich' } }));
  assert.equal(loc.status, 'mismatch');
  assert.equal(bucketFor({ level: 'strong', fit: 'primary' }, loc), 'maybe');
});
