// tests/location-filter-uk-uae.test.mjs: "UK - London" is in the United Kingdom.
//
// Boards print these two countries by their short names, anywhere in the place:
// "UK", "Remote - UK", "UAE - Dubai". A location_filter that names the country in
// full read only "London, UK", so allow: [United Kingdom] dropped the others and
// block: [United Kingdom] let them through.
//
// Run:  node --test tests/location-filter-uk-uae.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLocationFilter } from '../scan.mjs';

const UK = ['UK', 'UK - London', 'UK-Remote', 'Remote - UK', 'Remote (UK)', 'UK; Remote', 'London · UK', 'London UK', 'U.K.', 'London, UK', 'London, United Kingdom', 'Stevenage, herts, GBR'];
const UAE = ['UAE', 'UAE - Dubai', 'Remote - UAE', 'Abu Dhabi, UAE', 'Dubai, U.A.E.', 'Dubai, United Arab Emirates', 'Dubai, AE'];
const passes = (config, place) => buildLocationFilter(config)(place, undefined, 'Engineer');

test('an entry reads every spelling of the country, whichever one it uses itself', () => {
  for (const [entries, places] of [[['United Kingdom', 'UK', 'uk', 'U.K.'], UK], [['United Arab Emirates', 'UAE', 'uae'], UAE]]) {
    for (const entry of entries) for (const place of places) {
      assert.equal(passes({ allow: [entry] }, place), true, `allow ${entry}: ${place}`);
      assert.equal(passes({ allow: ['Atlantis'], always_allow: [entry] }, place), true, `always_allow ${entry}: ${place}`);
      assert.equal(passes({ block: [entry] }, place), false, `block ${entry}: ${place}`);
      assert.equal(passes({ block_hard: [entry] }, place), false, `block_hard ${entry}: ${place}`);
    }
  }
});

test('only the whole word counts', () => {
  for (const place of ['Kyiv, Ukraine', 'Milwaukee, WI', 'Dukhan, Qatar', 'Berlin, Germany', 'Remote']) {
    for (const entry of ['United Kingdom', 'UK', 'United Arab Emirates', 'UAE']) {
      assert.equal(passes({ block: [entry] }, place), true, `block ${entry}: ${place}`);
      assert.equal(passes({ allow: [entry] }, place), false, `allow ${entry}: ${place}`);
    }
  }
});

test('other two-letter codes and exact: still match only as written', () => {
  assert.equal(passes({ block: ['IN'] }, 'Anywhere in the World'), true);
  assert.equal(passes({ block: ['IN'] }, 'Bengaluru, India'), true);
  assert.equal(passes({ allow: ['exact:United Kingdom'] }, 'UK'), false);
  assert.equal(passes({ allow: ['exact:UK'] }, 'United Kingdom'), false);
});
