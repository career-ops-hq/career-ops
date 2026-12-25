/**
 * fromLdJson keeps every jobLocation and the TELECOMMUTE flag.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pass, fail, ROOT } from './helpers.mjs';
import { fromLdJson, wordCount } from '../lib/jd-parse.mjs';
import { rescueDecision } from '../batch/jd-rescue.mjs';
import { normalizeSmartRecruitersJob } from '../browser-extract.mjs';
import { inspectPage } from '../lib/jd-page-fetch.mjs';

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
check('fromLdJson writes out five places and counts the rest',
  header({ jobLocation: many }),
  '# Engineer\n**Location:** City0, DE; City1, DE; City2, DE; City3, DE; City4, DE; +25 more');

const twice = (a, b) => fromLdJson([a, b].map((extra) => `<script type="application/ld+json">${JSON.stringify({
  '@type': 'JobPosting', title: 'Engineer', description: 'Body.', ...extra,
})}</script>`).join(''))?.text;
const remoteCopy = { jobLocationType: 'TELECOMMUTE' };
check('one posting written twice with the flag on one copy is still read',
  [twice(remoteCopy, {}), twice({}, remoteCopy)].join('|'),
  Array(2).fill('# Engineer\n**Work model:** Remote\n\nBody.').join('|'));

check('a semicolon inside one address part does not split the place',
  header({ jobLocation: { address: { streetAddress: 'Suite 4; Floor 2', addressLocality: 'Berlin' } } }),
  '# Engineer\n**Location:** Suite 4, Floor 2, Berlin');

const prose = 'intro\n\n**Location:** Berlin; travel to customer sites weekly.\n**Work model:** Remote';
check('wordCount counts body lines as written', wordCount(prose), prose.split(/\s+/).length);

// The batch rescue keeps a page that has more text than the JSON-LD stub, and
// must still carry the remote flag onto it.
const apiWins = await rescueDecision('https://careers.example.com/jobs/1',
  `<script type="application/ld+json">${JSON.stringify({
    '@type': 'JobPosting', title: 'Engineer', description: 'Body.', jobLocationType: 'TELECOMMUTE',
  })}</script>`,
  { minWords: 20, strippedWords: 0, thin: true, fetchJd: async () => ({ text: 'word '.repeat(30), ats: 'x' }) });
check('rescueDecision reports the remote flag when an API result wins',
  [apiWins.found?.method, apiWins.workModel].join(), 'ats-api:x,Remote');

const hybrid = await rescueDecision('https://careers.example.com/jobs/1',
  `<script type="application/ld+json">${JSON.stringify({
    '@type': 'JobPosting', title: 'Engineer', description: 'word '.repeat(30), jobLocationType: 'TELECOMMUTE',
  })}</script>`,
  { minWords: 20, strippedWords: 0, thin: true, fetchJd: async () => ({ text: 'Work model: Hybrid\n\nBody.', ats: 'x' }) });
check('a work model from the ATS API outranks the JSON-LD remote flag',
  [hybrid.found?.method, hybrid.workModel, hybrid.found?.text.split('\n\n')[0]].join(), 'ld+json,Hybrid,# Engineer\n**Work model:** Hybrid');

const street = (n) => ({ address: { streetAddress: `${n} Long Office Street`, addressLocality: `City${n}` } });
check('only the first place keeps its street',
  header({ jobLocation: [street(1), street(2)] }),
  '# Engineer\n**Location:** 1 Long Office Street, City1; City2');

const at = (streetAddress, addressLocality) => ({ address: { streetAddress, addressLocality } });
check('a blank street does not take the city with it',
  header({ jobLocation: [at('', 'Berlin'), at(' ', 'Madrid')] }),
  '# Engineer\n**Location:** Berlin; Madrid');
check('one city is listed once, whatever its streets',
  header({ jobLocation: [at('1 Main Street', 'Berlin'), at('1 Main Street', 'Berlin'), at('2 Side Street', 'Berlin')] }),
  '# Engineer\n**Location:** 1 Main Street, Berlin');

const stubHtml = `<script type="application/ld+json">${JSON.stringify({
  '@type': 'JobPosting', title: 'Engineer', description: 'word '.repeat(60), jobLocationType: 'TELECOMMUTE',
  jobLocation: Array.from({ length: 30 }, (_, i) => place(`New City ${i}`, 'United States')),
})}</script>`;
const stubRescue = await rescueDecision('https://careers.example.com/jobs/1', stubHtml,
  { minWords: 80, strippedWords: 0, thin: true, fetchJd: async () => null });
check('added places and the remote flag do not lift a stub over the rescue floor',
  String(stubRescue.found), 'null');
check('nor over the page reader floor',
  String(inspectPage(stubHtml, Date.now(), 'https://careers.example.com/jobs/1').found), 'null');

check('entities and stray semicolons in an address stay readable',
  header({ jobLocation: [at('1 King&#39;s Rd', 'Saint-&Eacute;tienne;'), at(';', 'Berlin')] }),
  "# Engineer\n**Location:** 1 King's Rd, Saint-Étienne; Berlin");
check('a city is listed once whatever its capitals',
  header({ jobLocation: [at('', 'Berlin'), at('', 'BERLIN')] }),
  '# Engineer\n**Location:** Berlin');
check('two copies that differ only in later places are one posting',
  twice({ jobLocation: [place('Berlin', 'DE')] }, { jobLocation: [place('Berlin', 'DE'), place('Madrid', 'ES')] }),
  '# Engineer\n**Location:** Berlin, DE; Madrid, ES\n\nBody.');
const blankFirst = fromLdJson(`<script type="application/ld+json">${JSON.stringify({
  '@type': 'JobPosting', description: 'word '.repeat(10), jobLocation: [{}, place('Berlin', 'DE')],
})}</script>`);
check('a blank first place adds nothing to the floor count', blankFirst.floorWords, 10);

const prose3 = await rescueDecision('https://careers.example.com/jobs/1',
  `<script type="application/ld+json">${JSON.stringify({
    '@type': 'JobPosting', title: 'Engineer', description: 'word '.repeat(30), jobLocationType: 'TELECOMMUTE',
  })}</script>`,
  { minWords: 20, strippedWords: 0, thin: true, fetchJd: async () => ({ text: 'Work model: three days in the office.', ats: 'x' }) });
check('a work-model sentence opening an API text is not its work model', prose3.workModel, 'Remote');

const worded = await rescueDecision('https://careers.example.com/jobs/1',
  `<script type="application/ld+json">${JSON.stringify({
    '@type': 'JobPosting', title: 'Engineer', description: 'word '.repeat(30), jobLocationType: 'TELECOMMUTE',
  })}</script>`,
  { minWords: 20, strippedWords: 0, thin: true, fetchJd: async () => ({ text: 'Work model: Hybrid (3 days)\n\nBody.', ats: 'x' }) });
check('a board-worded work model still outranks the remote flag', worded.workModel, 'Hybrid (3 days)');

const started = Date.now();
fromLdJson(`<script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', description: 'Body.',
  jobLocation: [' ', ','].map((c) => ({ address: { streetAddress: `a${c.repeat(200_000)}b`, addressLocality: 'Berlin' } })) })}</script>`);
check('a very long run of spaces or commas in an address does not stall the parse', Date.now() - started < 2000, true);

const longLabel = await rescueDecision('https://careers.example.com/jobs/1',
  `<script type="application/ld+json">${JSON.stringify({
    '@type': 'JobPosting', title: 'Engineer', description: 'word '.repeat(30), jobLocationType: 'TELECOMMUTE',
  })}</script>`,
  { minWords: 20, strippedWords: 0, thin: true, fetchJd: async () => ({ text: 'Work model: Hybrid - 3 days per week in office\n\nBody.', ats: 'x' }) });
check('a longer work-model label still outranks the remote flag', longLabel.workModel, 'Hybrid - 3 days per week in office');

check('a SmartRecruiters address keeps its entities readable and carries no `;`',
  normalizeSmartRecruitersJob({ name: 'SE', location: { address: '1 King&#39;s Rd &amp; Co; Floor 2', city: 'London' },
    jobAd: { sections: { jobDescription: { text: 'Body.' } } } }, 'https://jobs.smartrecruiters.com/a/1').text.split('\n')[0],
  "Location: 1 King's Rd & Co, Floor 2, London");

const bodyLine = await rescueDecision('https://careers.example.com/jobs/1',
  `<script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', description: 'Work model: Hybrid' })}</script>`,
  { minWords: 20, strippedWords: 0, thin: true, fetchJd: async () => null });
check('a work-model sentence in the description is not a remote flag', String(bodyLine.workModel), 'undefined');

const dir = mkdtempSync(join(tmpdir(), 'co-jd-remote-'));
try {
  const kept = 'word '.repeat(100).trim();
  const run = (extra) => {
    const page = join(dir, 'page.html');
    const out = join(dir, 'jd.txt');
    writeFileSync(page, `<script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting', title: 'Engineer', description: 'Body.', ...extra,
    })}</script>`);
    writeFileSync(out, kept);
    spawnSync(process.execPath, [join(ROOT, 'batch/jd-rescue.mjs'), 'https://careers.example.com/jobs/1', page, out, '100']);
    return readFileSync(out, 'utf-8');
  };
  check('jd-rescue keeps the remote flag on a retained page',
    run({ jobLocationType: 'TELECOMMUTE' }), `Work model: Remote\n\n${kept}`);
  check('jd-rescue puts the remote flag under the Location line',
    run({ jobLocationType: 'TELECOMMUTE', jobLocation: place('Austin', 'US') }),
    `Location: Austin, US\nWork model: Remote\n\n${kept}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
