import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeLocation } from '../lib/location-normalize.mjs';
import { buildLocationFilter, formatPipelineOffer, formatScanHistoryRow } from '../scan.mjs';
import { parseScanHistoryLine } from '../lib/scan-history-columns.mjs';

const loc = (raw) => normalizeLocation(raw).location;

const CANONICAL = {
  'Austin, TX': 'Austin, TX',
  'Austin, tx': 'Austin, TX',
  'Washington, d.c.': 'Washington, DC',
  'Austin, Texas': 'Austin, TX',
  'Austin, Texas, United States': 'Austin, TX',
  'Austin, TX, USA': 'Austin, TX',
  'Austin, TX 78701': 'Austin, TX',
  'Washington, District of Columbia': 'Washington, DC',
  'Atlanta, Georgia, United States': 'Atlanta, GA',
  'Bengaluru, Karnataka, India': 'Bengaluru, India',
  'London, England, GB': 'London, United Kingdom',
  'London, UK': 'London, United Kingdom',
  'Remote - US': 'Remote (US)',
  'Remote (United States)': 'Remote (US)',
  'Remote in Germany': 'Remote (Germany)',
  'remote': 'Remote',
  '3 Locations': 'Multiple Locations',
  'Austin, Texas | London, UK': 'Austin, TX; London, United Kingdom',
  'Austin, TX · Austin, Texas': 'Austin, TX',
};

// What these name is not certain, so each keeps its own spelling.
const UNCHANGED = [
  'Tbilisi, Georgia', 'Atlanta, Fulton County, Georgia', 'Bengaluru, Karnataka, IN', 'Chicago, Cook County, IL',
  'Toronto, ON, CA', 'Toronto, ON', 'Regina, SK', 'Adelaide, SA', 'Recife, PE', 'Berlin, DE', 'Remote - CA',
  'Remote - Austin, TX', 'Remotely', 'Remote Sensing Lab', 'US - Austin (78701)', 'Austin', 'bangalore', '北京市', 'N/A',
];

test('one place written several ways has one canonical form', () => {
  for (const [raw, want] of Object.entries(CANONICAL)) assert.equal(loc(raw), want, raw);
});

test('a place that cannot be read with certainty keeps its spelling', () => {
  for (const raw of UNCHANGED) assert.equal(loc(raw), raw);
});

test('the canonical form is stable', () => {
  for (const raw of [...Object.keys(CANONICAL), ...UNCHANGED]) assert.equal(loc(loc(raw)), loc(raw), raw);
});

test('missing and non-string locations are empty', () => {
  for (const raw of ['', '  ', undefined, null, 7, {}]) {
    assert.deepEqual(normalizeLocation(raw), { location: '', workMode: '', metro: '' });
  }
});

test('the work mode is split out of the text', () => {
  assert.deepEqual(normalizeLocation('New York, NY · Hybrid'), { location: 'New York, NY', workMode: 'hybrid', metro: 'New York, NY' });
  assert.equal(normalizeLocation('Austin, TX (On-site)').workMode, 'onsite');
  assert.equal(normalizeLocation('Austin, TX (On-site)').location, 'Austin, TX');
  assert.equal(normalizeLocation('Remote - Austin, TX').workMode, 'remote');
  assert.equal(normalizeLocation('Remote Sensing Lab').workMode, '');
  assert.equal(normalizeLocation('Austin, TX').workMode, '');
});

test('a trailing remote marker is the work mode, and the place is still read', () => {
  for (const raw of ['Round Rock, TX (Remote)', 'Round Rock, Texas - Remote', 'Round Rock, TX, Remote', 'Round Rock, TX (Work from home)']) {
    assert.deepEqual(normalizeLocation(raw), { location: 'Round Rock, TX', workMode: 'remote', metro: 'Austin, TX' }, raw);
  }
  assert.equal(buildLocationFilter({ allow: ['Austin'] })('Round Rock, TX (Remote)'), true);
  assert.deepEqual(normalizeLocation('United States (Remote)'), { location: 'Remote (US)', workMode: 'remote', metro: '' });
  assert.equal(normalizeLocation('Round Rock, TX (Remote); Dallas, TX (Hybrid)').workMode, 'hybrid');
  assert.deepEqual(normalizeLocation('Austin or Remote'), { location: 'Austin or Remote', workMode: '', metro: '' });
  for (const raw of ['(Remote)', '(Work from home)']) {
    assert.deepEqual(normalizeLocation(raw), { location: '', workMode: 'remote', metro: '' }, raw);
  }
  assert.deepEqual(normalizeLocation('Austin, TX; (Remote)'), { location: 'Austin, TX', workMode: 'remote', metro: 'Austin, TX' });
});

test('"Fully remote" and "100% Remote" are remote, alone or after a place', () => {
  for (const raw of ['Fully Remote', 'fully remote', '100% Remote', '100 % remote', 'Full Remote', 'Completely remote', 'Totalmente remoto', '100% remoto']) {
    assert.deepEqual(normalizeLocation(raw), { location: 'Remote', workMode: 'remote', metro: '' }, raw);
  }
  assert.deepEqual(normalizeLocation('Fully Remote - US'), { location: 'Remote (US)', workMode: 'remote', metro: '' });
  assert.deepEqual(normalizeLocation('Germany - Fully Remote'), { location: 'Remote (Germany)', workMode: 'remote', metro: '' });
  for (const raw of ['Round Rock, TX (Fully Remote)', 'Round Rock, TX - 100% Remote']) {
    assert.deepEqual(normalizeLocation(raw), { location: 'Round Rock, TX', workMode: 'remote', metro: 'Austin, TX' }, raw);
    assert.equal(buildLocationFilter({ allow: ['Austin, TX'] })(raw), true, raw);
  }
  // The word has to lead into the remote marker.
  assert.deepEqual(normalizeLocation('Full-time'), { location: 'Full-time', workMode: '', metro: '' });
  assert.deepEqual(normalizeLocation('Full Time - Austin, TX'), { location: 'Full Time - Austin, TX', workMode: '', metro: '' });
  assert.equal(normalizeLocation('Fully Remote Sensing Lab').workMode, '');
});

test('a suburb has the metro of its area, across a state line too', () => {
  const metro = (raw) => normalizeLocation(raw).metro;
  assert.equal(metro('Round Rock, Texas, United States'), 'Austin, TX');
  assert.equal(metro('Saint Paul, MN'), 'Minneapolis, MN');
  assert.equal(metro('Overland Park, KS'), 'Kansas City, MO');
  assert.equal(metro('Indianapolis, IN'), 'Indianapolis, IN');
  assert.equal(metro('Round Rock, TX; Naperville, IL'), 'Austin, TX; Chicago, IL');
  assert.equal(metro('Georgetown, KY'), '', 'the same city name in another state');
  assert.equal(metro('Round Rock'), '');
  assert.equal(metro('Berlin, Germany'), '');
});

test('location_filter: an allow entry admits the suburbs of its metro', () => {
  const austin = buildLocationFilter({ allow: ['Austin'] });
  assert.equal(austin('Round Rock, TX'), true);
  assert.equal(austin('Round Rock, Texas, United States'), true);
  assert.equal(austin('Dallas, TX'), false);
  assert.equal(austin('Georgetown, KY'), false);
  assert.equal(buildLocationFilter({ allow: ['Austin, TX'] })('Round Rock, TX'), true);
  assert.equal(buildLocationFilter({ always_allow: ['Austin'], allow: ['Berlin'] })('Round Rock, TX'), true);
});

test('location_filter: block tiers never read the metro, and no allow metro beats them', () => {
  for (const tier of ['block', 'block_hard']) {
    assert.equal(buildLocationFilter({ [tier]: ['Austin'] })('Round Rock, TX'), true, `${tier} does not gain the metro`);
    const named = buildLocationFilter({ always_allow: ['Austin'], allow: ['Austin'], [tier]: ['Round Rock'] });
    assert.equal(named('Round Rock, TX'), false, `${tier} still rejects the suburb it names`);
  }
});

test('location_filter: a state or country entry does not gain suburbs in another state', () => {
  for (const entry of ['MO', 'mo', ', MO', 'Missouri', 'DC', 'Washington', 'New York']) {
    const filter = buildLocationFilter({ allow: [entry] });
    for (const place of ['Overland Park, KS', 'Arlington, VA', 'Newark, NJ']) {
      assert.equal(filter(place), false, `${entry} / ${place}`);
    }
  }
  assert.equal(buildLocationFilter({ always_allow: ['United States'], allow: ['Remote'], block: ['Round Rock'] })('Round Rock, TX'), true, 'state expansion is as before');
});

test('scan records keep the provider location and append the canonical columns', () => {
  const offer = { url: 'https://jobs.example.com/1', title: 'Analyst', company: 'Example Co', source: 'test', location: 'Round Rock, Texas, United States · Hybrid' };
  const row = parseScanHistoryLine(formatScanHistoryRow(offer, '2026-01-02'));
  assert.equal(row.location, offer.location);
  assert.equal(row.normalized_location, 'Round Rock, TX');
  assert.equal(row.work_mode, 'hybrid');
  assert.equal(row.metro, 'Austin, TX');
  assert.ok(formatPipelineOffer(offer).includes(offer.location), 'pipeline.md is unchanged');
});
