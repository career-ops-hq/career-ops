// tests/location-filter-iso2-country.test.mjs: "Pune, IN" is in India.
//
// A place can end in a two-letter country code: a country slot after a region
// ("Bengaluru, KA, IN", "Toronto, ON, CA") or a well-known city's own code
// ("Pune, IN"). location_filter names countries, and a country entry was read
// against three-letter codes only (#9525), so block: [India] let these
// postings through and allow: [Canada] dropped them. A US state code stays a
// state: "Indianapolis, IN" and "San Francisco, CA" are not India or Canada.
//
// Run:  node --test tests/location-filter-iso2-country.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLocationFilter } from '../scan.mjs';
import { placeCountryCodes } from '../providers/_country.mjs';

const PLACES = [
  ['Pune, IN', 'India'],
  ['Bengaluru, KA, IN', 'India'],
  ['Bengaluru, Karnataka, IN', 'India'],
  ['Bengaluru, Karnataka, IN, Remote', 'India'],
  ['Toronto, ON, CA', 'Canada'],
  ['Toronto, CA', 'Canada'],
  ['Toronto, ON, CA (Hybrid)', 'Canada'],
  ['Kitchener, ON, CA', 'Canada'],
  ['Chennai, TN, IN', 'India'],
  ['München, BY, DE', 'Deutschland'],
  ['Muenchen, Bavaria, DE', 'Germany'],
  ['Muenchen, DE', 'Germany'],
  ['Munchen, DE', 'Germany'],
  ['Cologne, DE', 'Germany'],
  ['Toronto, Ontario, CA', 'Canada'],
  ['Munchen, Bavaria, DE', 'Germany'],
  ['Cologne, North Rhine-Westphalia, DE', 'Germany'],
  ['Madrid, MD, ES', 'Spain'],
  ['Perth WA, AU', 'Australia'],
  ['Toronto, ON, CA - Austin, TX', 'Canada'],
  ['Chennai, TN, 600001, IN', 'India'],
  ['Chennai, TN, 600001 (Hybrid), IN', 'India'],
  ['Toronto, ON, M5V 2T6, CA', 'Canada'],
  // A city and its country code, with no region between them.
  ['Paris, FR', 'France'],
  ['Paris (Hybrid), FR', 'France'],
  ['Paris, FR, Remote', 'France'],
  ['Dublin, IE', 'Ireland'],
  ['Basel, CH', 'Switzerland'],
  ['Ghent, BE', 'Belgium'],
  ['London, UK', 'United Kingdom'],
  ['London, ENG, UK', 'United Kingdom'],
  ['Dallas, US', 'United States'],
  ['Vancouver, US', 'United States'],
  ['Amsterdam, NL', 'Netherlands'],
  ['Remote, FR', 'France'],
  ['Hybrid, UK', 'United Kingdom'],
  ['Austin, TX; Remote, FR', 'France'],
];

// The code is the region of another country, not the country it also names.
const REGION_PLACES = [
  ["St. John's, NL", 'Netherlands'],
  ['Saskatoon, SK', 'Slovakia'],
  ['Charlottetown, PE', 'Peru'],
  ['Adelaide, SA', 'Saudi Arabia'],
  ['Berlin, BE', 'Belgium'],
  ['München, BY', 'Belarus'],
  ['Muenchen, BY', 'Belarus'],
  ['Munich, BY', 'Belarus'],
  ['Remote, NL', 'Netherlands'],
  ['Remote, TN', 'Tunisia'],
  ['Australia - Remote, VC', 'St. Vincent & Grenadines'],
  ['Toronto, ON', 'Canada'],
];

// Each of these names a US place, so a foreign country's entry leaves it alone.
const US_PLACES = [
  ['Indianapolis, IN', 'India'],
  ['Pune or Indianapolis, IN', 'India'],
  ['San Francisco, CA', 'Canada'],
  ['Ontario, CA', 'Canada'],
  ['Remote, Los Angeles, CA', 'Canada'],
  ['Downtown, Austin, TX', 'India'],
  ['Brooklyn, NY, NY', 'India'],
  ['Dublin, OH', 'India'],
  ['Atlanta, GA', 'Georgia'],
  // US boards list places with commas, so a third part does not make the last
  // code a country: it needs a non-US region code or a known city before it.
  ['Seattle, WA, San Francisco, CA', 'Canada'],
  ['Mountain View, Sunnyvale, CA', 'Canada'],
  ['Austin, TX - San Francisco, CA', 'Canada'],
  ['Remote - New York, NY, Los Angeles, CA', 'Canada'],
  ['Chicago, Cook County, IL', 'Israel'],
  ['Hybrid - Denver, Boulder, CO', 'Colombia'],
  ['Indianapolis, Carmel, IN', 'India'],
  ['indianapolis, carmel, in', 'India'],
  ['Wilmington, New Castle, DE', 'Germany'],
  // A known foreign city in an earlier US address is not the slot's city.
  ['Vancouver, WA, San Francisco, CA', 'Canada'],
  ['Vancouver, WA - San Francisco, CA', 'Canada'],
  // Nor is a city right before its own US state, with or without a ZIP code.
  ['Vancouver, WA, CA', 'Canada'],
  ['Vancouver, WA, 98660, CA', 'Canada'],
  ['Vancouver, Washington, CA', 'Canada'],
  ['Vancouver, WA, 98660 (Hybrid), CA', 'Canada'],
  // DC, US and SF before the code are US too, not a foreign region.
  ['Remote - NY, DC, CA', 'Canada'],
  ['Remote (TX, DC, DE)', 'Germany'],
  ['Washington, DC, IN', 'India'],
  ['Sunnyvale, US, CA', 'Canada'],
  ['San Francisco, SF, CA', 'Canada'],
  ['Remote: TX, TN, IN', 'India'],
];

test('placeCountryCodes: the country a place ends in, never a US state', () => {
  assert.deepEqual(placeCountryCodes('Pune, IN'), ['IN']);
  assert.deepEqual(placeCountryCodes('Bengaluru, KA, IN'), ['IN']);
  assert.deepEqual(placeCountryCodes('Toronto, ON, CA · Austin, TX'), ['CA']);
  assert.deepEqual(placeCountryCodes('Ottawa, ON, CAN'), ['CA']);
  assert.deepEqual(placeCountryCodes('Austin TX, US'), ['US']);
  assert.deepEqual(placeCountryCodes('Remote, US'), [], 'left to the bare US label rule in scan.mjs');
  for (const [place] of US_PLACES) assert.deepEqual(placeCountryCodes(place), [], place);
  for (const none of ['', 'Remote', null, undefined, 42]) assert.deepEqual(placeCountryCodes(none), [], String(none));
});

test('a region code of one country is not the country that shares it', () => {
  for (const [place, country] of REGION_PLACES) {
    assert.deepEqual(placeCountryCodes(place), [], place);
    assert.equal(buildLocationFilter({ block: [country] })(place, undefined, 'Engineer'), true, `block ${country}: ${place}`);
  }
});

test('allow, always_allow and block by country name read the two-letter code', () => {
  for (const [place, country] of PLACES) {
    assert.equal(buildLocationFilter({ allow: [country] })(place, undefined, 'Engineer'), true, `allow ${place}`);
    assert.equal(buildLocationFilter({ block: [country] })(place, undefined, 'Engineer'), false, `block ${place}`);
    assert.equal(buildLocationFilter({ allow: ['Remote'], always_allow: [country] })(place, undefined, 'Engineer'), true, `always_allow ${place}`);
  }
});

test('a US state code is not the country that shares it', () => {
  for (const [place, country] of US_PLACES) {
    assert.equal(buildLocationFilter({ block: [country] })(place, undefined, 'Engineer'), true, `block ${country}: ${place}`);
    assert.equal(buildLocationFilter({ allow: [country] })(place, undefined, 'Engineer'), false, `allow ${country}: ${place}`);
  }
  const us = buildLocationFilter({ always_allow: ['United States'], block: ['India', 'Canada'] });
  for (const place of ['Indianapolis, IN', 'San Francisco, CA', 'Austin TX, US', 'Seattle, WA, San Francisco, CA', 'Indianapolis, Carmel, IN']) {
    assert.equal(us(place, undefined, 'Engineer'), true, place);
  }
  for (const place of ['Pune, IN', 'Bengaluru, KA, IN', 'Toronto, ON, CA']) {
    assert.equal(us(place, undefined, 'Engineer'), false, place);
  }
});

test('one blocked place among several is read as before', () => {
  // A blocked country anywhere in the list rejects it, as a blocked name does.
  assert.equal(buildLocationFilter({ block: ['India'] })('Austin, TX; Pune, IN', undefined, 'Engineer'), false);
  assert.equal(buildLocationFilter({ block: ['India'] })('Austin, TX; Pune, India', undefined, 'Engineer'), false);
  // always_allow still wins over block.
  assert.equal(buildLocationFilter({ always_allow: ['Austin'], block: ['India'] })('Austin, TX; Pune, IN', undefined, 'Engineer'), true);
});

test('a list that names the code itself keeps matching it', () => {
  assert.equal(buildLocationFilter({ block: ['IN'] })('Pune, IN', undefined, 'Engineer'), false);
  assert.equal(buildLocationFilter({ allow: ['exact:Pune, IN'] })('Pune, IN', undefined, 'Engineer'), true);
});
