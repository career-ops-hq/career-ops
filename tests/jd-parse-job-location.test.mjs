#!/usr/bin/env node
/**
 * fromLdJson lists every jobLocation, and the added places change nothing else:
 * not the word floors, not which postings are read, not what fits a reader's cap.
 */
import { pass, fail } from './helpers.mjs';
import { fromLdJson, wordCount, floorWordCount } from '../lib/jd-parse.mjs';
import { rescueDecision } from '../batch/jd-rescue.mjs';
import { inspectPage } from '../lib/jd-page-fetch.mjs';

console.log('jd-parse — every jobLocation');

const check = (name, got, want) => (got === want ? pass(name) : fail(`${name}: ${JSON.stringify(got)} !== ${JSON.stringify(want)}`));
const place = (addressLocality, addressCountry, streetAddress) => ({ address: { streetAddress, addressLocality, addressCountry } });
const page = (extra) => `<script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', title: 'Engineer', description: 'Body.', ...extra })}</script>`;
const line = (jobLocation) => fromLdJson(page({ jobLocation })).text.split('\n')[1];

check('every place is listed, each city once, with the street of the first only',
  line([place('Berlin', 'DE', '1 Main St'), place('BERLIN', 'DE', '2 Side St'), place('Madrid', 'ES', '3 Calle')]),
  '**Location:** 1 Main St, Berlin, DE; Madrid, ES');
check('five places are written out and the rest counted',
  line(Array.from({ length: 30 }, (_, i) => place(`City${i}`, 'DE'))),
  '**Location:** City0, DE; City1, DE; City2, DE; City3, DE; City4, DE; +25 more');
check('the first place is written as before, semicolons included',
  line(place('Berlin', 'DE', 'Suite 4; Floor 2')), '**Location:** Suite 4; Floor 2, Berlin, DE');
check('a `;` inside a later place does not split it',
  line([place('Berlin', 'DE'), place('Praha; 1', 'CZ')]), '**Location:** Berlin, DE; Praha, 1, CZ');

check('an entity in a later place survives',
  line([place('Paris', 'FR'), place('Saint-&Eacute;tienne', 'FR'), place('L&#39;Aquila', 'IT')]),
  "**Location:** Paris, FR; Saint-Étienne, FR; L'Aquila, IT");

check('a later city written with and without an entity is one, on one line',
  line([place('A'), place('M&uuml;nchen'), place('München'), place('x&#10;y')]),
  '**Location:** A; München; x y');

check('an entity-written first place is not listed twice',
  line([place('M&uuml;nchen'), place('München')]), '**Location:** M&uuml;nchen');

const one = fromLdJson(page({ jobLocation: place('Berlin', 'DE') }));
check('a single place adds no floor figure', [one.floorWords, one.bareText].join(), ',');
const many = [place('Berlin', 'DE'), place('New York', 'US'), place('San Francisco', 'US')];
const listed = fromLdJson(page({ jobLocation: many }));
check('added places are not counted toward a floor', floorWordCount(listed), wordCount(one.text));

const stub = `<script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', title: 'Engineer',
  description: 'word '.repeat(74), jobLocation: many })}</script>`;
const rescued = await rescueDecision('https://careers.example.com/jobs/1', stub,
  { minWords: 80, strippedWords: 0, thin: true, fetchJd: async () => null });
check('a stub with many places stays under the rescue floor', rescued.found, null);
check('and under the page reader floor', inspectPage(stub, Date.now(), 'https://careers.example.com/jobs/1').found, null);
