/**
 * fromLdJson keeps every jobLocation and the TELECOMMUTE flag.
 */
import { pass, fail } from './helpers.mjs';
import { fromLdJson, wordCount } from '../lib/jd-parse.mjs';

const header = (extra) => fromLdJson(`<script type="application/ld+json">${JSON.stringify({
  '@type': 'JobPosting', title: 'Engineer', description: 'Body.', ...extra,
})}</script>`).text.split('\n\n')[0];

const place = (addressLocality, addressCountry) => ({ '@type': 'Place', address: { addressLocality, addressCountry } });

function check(name, got, want) {
  if (got === want) pass(name);
  else fail(`${name}: ${JSON.stringify(got)} !== ${JSON.stringify(want)}`);
}

check('fromLdJson lists every jobLocation once on the Location line',
  header({ jobLocation: [place('Berlin', 'DE'), place('Madrid', 'ES'), place('Berlin', 'DE'), {}, null] }),
  '# Engineer\n**Location:** Berlin, DE; Madrid, ES');
check('fromLdJson marks a TELECOMMUTE posting as remote',
  header({ jobLocation: place('Austin', 'US'), jobLocationType: 'TELECOMMUTE' }),
  '# Engineer\n**Location:** Austin, US\n**Work model:** Remote');
check('fromLdJson reads TELECOMMUTE from a list, with no jobLocation',
  header({ jobLocationType: ['TELECOMMUTE'] }),
  '# Engineer\n**Work model:** Remote');

const many = Array.from({ length: 30 }, (_, i) => place(`City${i}`, 'DE'));
const words = (extra) => wordCount(fromLdJson(`<script type="application/ld+json">${JSON.stringify({
  '@type': 'JobPosting', title: 'Engineer', description: 'Body.', ...extra,
})}</script>`).text);
check('wordCount is not inflated by extra places or the remote flag',
  words({ jobLocation: many, jobLocationType: 'TELECOMMUTE' }),
  words({ jobLocation: many[0] }));
