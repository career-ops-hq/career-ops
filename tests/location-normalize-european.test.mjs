// location-normalize reads the work-mode words and country names that
// German, Spanish, French, Italian, Portuguese, Dutch, Swedish and Polish
// boards print. Phrasings are written for this test, not taken from postings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeLocation } from '../lib/location-normalize.mjs';

const read = (raw) => {
  const { location, workMode } = normalizeLocation(raw);
  return [location, workMode];
};

test('a country in the local language is named in English', () => {
  const cases = {
    'Berlin, Deutschland': 'Berlin, Germany',
    'Milano, Italia': 'Milano, Italy',
    'Zürich, Schweiz': 'Zürich, Switzerland',
    'Wien, Österreich': 'Wien, Austria',
    'Stockholm, Sverige': 'Stockholm, Sweden',
    'Madrid, España': 'Madrid, Spain',
    'Paris, France': 'Paris, France',
    'Warszawa, Polska': 'Warszawa, Poland',
    'Amsterdam, Nederland': 'Amsterdam, Netherlands',
  };
  for (const [raw, want] of Object.entries(cases)) assert.equal(normalizeLocation(raw).location, want, raw);
});

test('a remote place in the local language becomes Remote (Country)', () => {
  assert.deepEqual(read('Remoto, España'), ['Remote (Spain)', 'remote']);
  assert.deepEqual(read('Remote (Deutschland)'), ['Remote (Germany)', 'remote']);
  assert.deepEqual(read('Télétravail - France'), ['Remote (France)', 'remote']);
  assert.deepEqual(read('Homeoffice'), ['Remote', 'remote']);
  assert.deepEqual(read('Teletrabajo'), ['Remote', 'remote']);
  assert.deepEqual(read('Praca zdalna'), ['Remote', 'remote']);
});

test('a trailing remote marker in the local language sets the work mode', () => {
  assert.deepEqual(read('Berlin (Homeoffice)'), ['Berlin', 'remote']);
  assert.deepEqual(read('Paris - Télétravail'), ['Paris', 'remote']);
  assert.deepEqual(read('Lisboa, Portugal (Remoto)'), ['Lisboa, Portugal', 'remote']);
  assert.deepEqual(read('Kraków (praca zdalna)'), ['Kraków', 'remote']);
  assert.deepEqual(read('Utrecht, thuiswerk'), ['Utrecht', 'remote']);
});

test('hybrid and on-site markers in the local language set the work mode', () => {
  assert.deepEqual(read('Madrid (Híbrido)'), ['Madrid', 'hybrid']);
  assert.deepEqual(read('Amsterdam (hybride)'), ['Amsterdam', 'hybrid']);
  assert.deepEqual(read('Milano - Ibrido'), ['Milano', 'hybrid']);
  assert.deepEqual(read('Wien, Österreich (Hybrid)'), ['Wien, Austria', 'hybrid']);
  assert.deepEqual(read('München - Vor Ort'), ['München', 'onsite']);
  assert.deepEqual(read('Madrid (Presencial)'), ['Madrid', 'onsite']);
  assert.deepEqual(read('Lyon - Sur site'), ['Lyon', 'onsite']);
  assert.deepEqual(read('Hybride'), ['', 'hybrid']);
  assert.deepEqual(read('Vor Ort'), ['', 'onsite']);
});

test('a remote suffix does not hide an office marker behind it', () => {
  assert.deepEqual(read('Madrid (Híbrido) - Remoto'), ['Madrid', 'hybrid']);
  assert.deepEqual(read('Barcelona (Presencial) - Remoto'), ['Barcelona', 'onsite']);
  assert.deepEqual(read('Berlin - Homeoffice (Hybrid)'), ['Berlin', 'hybrid']);
  // A remote marker on its own still sets the remote mode.
  assert.deepEqual(read('Madrid - Remoto'), ['Madrid', 'remote']);
  assert.deepEqual(read('Berlin - Homeoffice'), ['Berlin', 'remote']);
});

test('several places keep one work mode each reading', () => {
  assert.deepEqual(read('Berlin (Hybrid); München (Homeoffice)'), ['Berlin; München', 'hybrid']);
});

test('names that only look like a marker are left alone', () => {
  for (const raw of ['Remote Sensing Lab, Boston', 'A Distance Learning Hub, Austin', 'Hybridge Labs, Austin, TX', 'Remotely, Austin']) {
    const { workMode } = normalizeLocation(raw);
    assert.equal(workMode, '', raw);
  }
});

test('the result is stable when read again', () => {
  for (const raw of ['Berlin, Deutschland', 'Remoto, España', 'Madrid (Híbrido)', 'Paris - Télétravail']) {
    const once = normalizeLocation(raw);
    const twice = normalizeLocation(once.location);
    assert.equal(twice.location, once.location, raw);
  }
});
