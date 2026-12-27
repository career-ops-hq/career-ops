/**
 * A Lever JD keeps every location and the work model (normalizeLeverJob).
 */
import { pass, fail } from './helpers.mjs';
import { normalizeLeverJob } from '../browser-extract.mjs';

const URL = 'https://jobs.lever.co/acme/11111111-2222-3333-4444-555555555555';
const jd = (categories, workplaceType) =>
  normalizeLeverJob({ text: 'SE', descriptionPlain: 'Body.', categories, workplaceType }, URL).text;

function check(name, got, want) {
  if (got === want) pass(name);
  else fail(`${name}: ${JSON.stringify(got)} !== ${JSON.stringify(want)}`);
}

check('normalizeLeverJob lists the other locations once each, and the work model',
  jd({ location: 'Atlanta, GA', team: 'Sales', allLocations: ['atlanta, ga', 'Arlington, TX', ' Boston, MA ', 'Arlington, TX', '', 7] }, 'remote'),
  'Location: Atlanta, GA\nAdditional locations: Arlington, TX | Boston, MA\nTeam: Sales\nWork model: remote\n\nBody.');
check('normalizeLeverJob reports a hybrid role',
  jd({ location: 'London', allLocations: ['London'] }, 'hybrid'),
  'Location: London\nWork model: hybrid\n\nBody.');
check('normalizeLeverJob leaves out an unspecified work model',
  jd({ location: 'London' }, 'unspecified'),
  'Location: London\n\nBody.');
check('normalizeLeverJob takes Location from allLocations when the primary is empty',
  jd({ location: '', allLocations: ['Berlin', 'Madrid'] }),
  'Location: Berlin\nAdditional locations: Madrid\n\nBody.');
check('normalizeLeverJob writes out five additional locations and counts the rest',
  jd({ location: 'HQ', allLocations: Array.from({ length: 30 }, (_, i) => `City${i}`) }),
  'Location: HQ\nAdditional locations: City0 | City1 | City2 | City3 | City4 | +25 more\n\nBody.');
check('normalizeLeverJob reads allLocations when categories.location is missing',
  jd({ allLocations: ['Berlin', 'Madrid'] }),
  'Location: Berlin\nAdditional locations: Madrid\n\nBody.');
check('normalizeLeverJob copes with a posting that has no categories',
  jd(undefined),
  'Body.');
const near = normalizeLeverJob({ text: 'SE', descriptionPlain: 'x'.repeat(190), workplaceType: 'hybrid',
  categories: { location: 'HQ', allLocations: ['Berlin', 'Madrid'] } }, URL, 210).text;
check('normalizeLeverJob drops the added lines rather than cut the description',
  near, `Location: HQ\n\n${'x'.repeat(190)}`);
check('normalizeLeverJob adds no Location from allLocations when it would cut the description',
  normalizeLeverJob({ text: 'SE', descriptionPlain: 'x'.repeat(190), categories: { allLocations: ['Berlin'] } }, URL, 195).text,
  'x'.repeat(190));
check('normalizeLeverJob drops the added lines when a description ending in … is one over the cap',
  normalizeLeverJob({ text: 'SE', descriptionPlain: `${'x'.repeat(175)}\u2026`, workplaceType: 'remote' }, URL, 195).text,
  `${'x'.repeat(175)}\u2026`);
check('normalizeLeverJob keeps a Location from allLocations near the cap when it still fits',
  normalizeLeverJob({ text: 'SE', descriptionPlain: 'x'.repeat(170), workplaceType: 'remote', categories: { allLocations: ['Berlin'] } }, URL, 195).text,
  `Location: Berlin\n\n${'x'.repeat(170)}`);
