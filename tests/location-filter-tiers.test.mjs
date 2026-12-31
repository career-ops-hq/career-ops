// tests/location-filter-tiers.test.mjs — which location_filter list wins:
// block_hard, then always_allow, then block, then allow. Also what a malformed
// list or location does, US cities that share a name with a blocked foreign one,
// and the place a Workday URL names. Remote titles are in
// tests/location-filter-remote-title.test.mjs, `strict` in
// tests/location-filter-strict.test.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildLocationFilter, locationHintFromUrl } from '../scan.mjs';

const workday = (segment) => `https://x.wd1.myworkdayjobs.com/c/job/${segment}/Eng_R1`;

/** One assertion per location (or [location, url]), so a failure names it. */
function check(config, { pass = [], reject = [] }) {
  const filter = buildLocationFilter(config);
  for (const [locations, expected] of [[pass, true], [reject, false]]) {
    for (const location of locations) assert.equal(filter(...[location].flat()), expected, String(location));
  }
}

const HOME = {
  always_allow: ['belgium', 'brussels'],
  allow: ['europe', 'emea', 'remote'],
  block: ['france', 'germany', 'united states'],
};

test('always_allow beats block, and block beats allow', () => {
  check(HOME, {
    pass: ['Brussels, Belgium', 'BRUSSELS, BELGIUM', 'Remote, Belgium or France', 'Remote, Europe'],
    reject: ['Paris, France', 'Remote, France', 'Lagos, Nigeria'],
  });
  check({ allow: ['europe', 'remote'], block: ['france'] }, { reject: ['Remote, Belgium or France'] });
});

test('no location_filter lets every location through', () => {
  check(null, { pass: ['Anywhere on Earth', ''] });
});

test('a missing, blank or non-string location passes', () => {
  const filter = buildLocationFilter(HOME);
  for (const location of ['', '   \t  ', 42, { city: 'Brussels' }, null, undefined]) {
    assert.equal(filter(location), true, JSON.stringify(location));
  }
});

test('a bare string is a one-item list, and entries are trimmed', () => {
  check({ always_allow: 'belgium', block: ['france'] }, { pass: ['Remote, Belgium or France'] });
  check({ always_allow: ['  Belgium  ', '\tBrussels\n'], block: ['france'] }, { pass: ['Remote, Belgium or France'] });
});

test('non-string and blank entries are dropped', () => {
  check({ always_allow: [null, 'belgium', 42, undefined], block: ['france', null, 7] }, {
    pass: ['Brussels, Belgium'],
    reject: ['Paris, France'],
  });
  check({ block: [null, 42, undefined], allow: ['remote'] }, { pass: ['Remote', 'Remote, building 42'] });
  // A blank keyword would match every location and switch block off.
  check({ always_allow: ['', '  '], allow: ['remote'], block: ['france'] }, { reject: ['Paris, France'] });
});

test('block_hard rejects a city that shares its name with an always_allow entry', () => {
  const config = {
    always_allow: ['porto', 'malta', 'amsterdam'],
    allow: ['europe', 'remote'],
    block: ['brazil', 'usa'],
  };
  const homonyms = ['Porto Alegre, Rio Grande do Sul, Brazil', 'USA - Example State - Malta'];
  check({ ...config, block_hard: ['brazil', 'usa'] }, { pass: ['Amsterdam, Netherlands'], reject: homonyms });
  check(config, { pass: homonyms });
});

const FOREIGN_CITIES = ['Dublin', 'Paris', 'London', 'Berlin', 'Manchester', 'Cambridge'];

test('with the US in always_allow, "City, ST" passes though the city is blocked', () => {
  check({ always_allow: ['United States', 'USA'], allow: [], block: FOREIGN_CITIES }, {
    pass: [
      'Dublin, OH', 'Dublin, Ohio', 'Paris, TX', 'London, KY', 'Berlin, NH', 'Cambridge, MA',
      ['5 Locations', workday('Dublin-OH')],
    ],
    reject: [
      'Dublin, Ireland', 'Paris, France', 'London, United Kingdom', 'Berlin, Germany', 'Cambridge, UK',
    ],
  });
  for (const spelling of ['U.S.', 'U.S.A.']) {
    check({ always_allow: [spelling], block: ['Dublin'] }, { pass: ['Dublin, OH', 'Dublin, Ohio'] });
  }
});

test('without the US in always_allow, "City, ST" stays blocked', () => {
  check({ always_allow: ['belgium', 'brussels', 'amsterdam'], allow: [], block: FOREIGN_CITIES }, {
    pass: ['Amsterdam, Netherlands'],
    reject: ['Dublin, OH', 'Paris, TX'],
  });
});

test('block_hard still wins over the US state reading', () => {
  check({
    always_allow: ['united states', 'amsterdam'],
    allow: [],
    block: FOREIGN_CITIES,
    block_hard: ['ireland', 'brazil', 'usa'],
  }, {
    pass: ['Amsterdam, Netherlands', 'Dublin, OH'],
    reject: ['Dublin, Ireland', 'USA - New York - Malta', 'Dublin, OH, USA', 'Porto Alegre, Rio Grande do Sul, Brazil'],
  });
});

test('"or" and "in" are not Oregon and Indiana, nor is the start of "India"', () => {
  check({
    always_allow: ['united states'],
    allow: ['united states', 'usa'],
    block: ['france', 'belgium', 'dublin', 'india'],
  }, {
    pass: ['Portland, OR', 'Dublin, IN'],
    reject: ['Remote, Belgium or France', 'Hyderabad, India', 'Dublin, India'],
  });
});

test('a keyword matches whole words only, in the location and in the URL', () => {
  check({ block: ['india', 'china', 'uk -'] }, {
    pass: [
      'Indian Head, MD', 'Indianapolis, IN', 'West Lafayette, Indiana', 'Chinatown, San Francisco', 'Truck - Depot',
      ['5 Locations', workday('Indianapolis-Indiana')],
    ],
    reject: [
      'Hyderabad, India', 'India', 'Beijing, China', 'UK - London',
      ['5 Locations', workday('Hyderabad-Telangana-India')],
    ],
  });
});

test('the place in a Workday URL can block a posting, and always_allow still wins', () => {
  const india = workday('Hyderabad-Telangana-India');
  check({ always_allow: ['united states'], block: ['india', 'hyderabad', 'germany'] }, {
    pass: [['New York, United States', india], 'Austin, TX'],
    reject: [['5 Locations', india], 'Bengaluru, India'],
  });
});

test('locationHintFromUrl reads Workday URLs, and only those', () => {
  assert.equal(locationHintFromUrl(workday('Hyderabad-Telangana-India')), 'hyderabad telangana india');
  assert.equal(locationHintFromUrl(workday('USA---El-Segundo-CA')), 'usa el segundo ca');
  for (const url of [
    'https://jobs.ashbyhq.com/snowflake/4fe8d816',
    'https://boards.greenhouse.io/acme/jobs/12345',
    'https://app.mokahr.com/social-recruitment/acme/123#/job/4fe8d816',
    'https://acme.jobs.personio.com/job/12345',
    'https://boards.example.com/job/Berlin/Engineer_R1',
    'not a url',
    '',
    null,
  ]) assert.equal(locationHintFromUrl(url), '', String(url));
});
