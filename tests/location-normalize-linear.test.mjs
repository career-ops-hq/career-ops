// tests/location-normalize-linear.test.mjs — normalizeLocation() is called on
// every board-posting location in the scan (buildLocationFilter, scan history).
// The trailing-suffix `for (;;)` loop rewrites one marker per iteration and
// rescans the whole string, so a location like 'Austin, TX' + ' (Remote)'*8000
// is quadratic (measured ~35 s at 72 KB). One hostile posting can stall a scan
// worker. The input must be bounded / handled in linear time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeLocation } from '../lib/location-normalize.mjs';
import { startCpuTimer } from './helpers/cpu-time.mjs';

test('a very long repeated remote marker is handled in linear time', () => {
  const hostile = 'Austin, TX' + ' (Remote)'.repeat(8000);
  const cpuMs = startCpuTimer();
  const out = normalizeLocation(hostile);
  const ms = cpuMs();
  assert.ok(ms < 2000, `normalizeLocation took ${ms}ms of CPU on 72 KB — quadratic`);
  assert.equal(typeof out.location, 'string');
});

test('a long real list keeps its last city', () => {
  const cities = [
    'New York, NY', 'Los Angeles, CA', 'Chicago, IL', 'Houston, TX', 'Phoenix, AZ', 'Philadelphia, PA',
    'San Antonio, TX', 'San Diego, CA', 'Dallas, TX', 'San Jose, CA', 'Austin, TX', 'Jacksonville, FL',
    'Fort Worth, TX', 'Columbus, OH', 'Charlotte, NC', 'Indianapolis, IN', 'San Francisco, CA', 'Seattle, WA',
    'Denver, CO', 'Washington, DC', 'Nashville, TN', 'Oklahoma City, OK', 'El Paso, TX', 'Boston, MA',
    'Portland, OR', 'Las Vegas, NV', 'Detroit, MI', 'Memphis, TN', 'Louisville, KY', 'Baltimore, MD',
    'Milwaukee, WI', 'Albuquerque, NM', 'Tucson, AZ', 'Fresno, CA',
  ];
  const list = cities.join('; ');
  assert.ok(list.length > 400, `list is ${list.length} characters`);
  const out = normalizeLocation(list);
  assert.ok(out.location.endsWith('Fresno, CA'), `last city dropped: ${out.location.slice(-80)}`);
  assert.ok(out.location.includes('Tucson, AZ'), 'second-to-last city dropped');
});

test('a long slash-joined list keeps its last city and metros', () => {
  const cities = [
    'New York, NY', 'Los Angeles, CA', 'Chicago, IL', 'Houston, TX', 'Phoenix, AZ', 'Philadelphia, PA',
    'San Antonio, TX', 'San Diego, CA', 'Dallas, TX', 'San Jose, CA', 'Austin, TX', 'Jacksonville, FL',
    'Fort Worth, TX', 'Columbus, OH', 'Charlotte, NC', 'Indianapolis, IN', 'San Francisco, CA', 'Seattle, WA',
    'Denver, CO', 'Washington, DC', 'Nashville, TN', 'Oklahoma City, OK', 'El Paso, TX', 'Boston, MA',
    'Portland, OR', 'Las Vegas, NV', 'Detroit, MI', 'Memphis, TN', 'Louisville, KY', 'Baltimore, MD',
    'Milwaukee, WI', 'Albuquerque, NM', 'Tucson, AZ', 'Fresno, CA',
  ];
  const list = cities.join(' / ');
  assert.ok(list.length > 400, `list is ${list.length} characters`);
  const out = normalizeLocation(list);
  assert.ok(out.location.endsWith('Fresno, CA'), `last city dropped: ${out.location.slice(-80)}`);
  assert.ok(out.metro.includes('Austin, TX'), `metros dropped: ${out.metro.slice(-80)}`);
});

test('normal locations still normalize the same', () => {
  assert.deepEqual(normalizeLocation('Austin, TX (Remote)'), {
    location: 'Austin, TX', workMode: 'remote', metro: 'Austin, TX',
  });
});
