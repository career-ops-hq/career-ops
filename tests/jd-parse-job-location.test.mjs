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
import { normalizeSmartRecruitersJob, normalizeHibobJob, normalizeAshbyJob, normalizeGreenhouseJob, normalizeUltiproJob, normalizeHireHiveJob, normalizePeopleForceJob, normalizeWorkdayJob, normalizeLeverJob, normalizeZohoJob } from '../browser-extract.mjs';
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
  { minWords: 20, strippedWords: 0, thin: true, fetchJd: async () => ({ text: 'Work model: Hybrid\n\nBody.', header: ['Work model: Hybrid'], ats: 'x' }) });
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
check('two copies listing different places are not merged',
  twice({ jobLocation: [place('Berlin', 'DE')] }, { jobLocation: [place('Berlin', 'DE'), place('Madrid', 'ES')] }),
  undefined);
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
  { minWords: 20, strippedWords: 0, thin: true, fetchJd: async () => ({ text: 'Work model: Hybrid (3 days)\n\nBody.', header: ['Work model: Hybrid (3 days)'], ats: 'x' }) });
check('a board-worded work model still outranks the remote flag', worded.workModel, 'Hybrid (3 days)');

const started = Date.now();
fromLdJson(`<script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', description: 'Body.',
  jobLocation: [' ', ','].map((c) => ({ address: { streetAddress: `a${c.repeat(200_000)}b`, addressLocality: 'Berlin' } })) })}</script>`);
check('a very long run of spaces or commas in an address does not stall the parse', Date.now() - started < 2000, true);

const longLabel = await rescueDecision('https://careers.example.com/jobs/1',
  `<script type="application/ld+json">${JSON.stringify({
    '@type': 'JobPosting', title: 'Engineer', description: 'word '.repeat(30), jobLocationType: 'TELECOMMUTE',
  })}</script>`,
  { minWords: 20, strippedWords: 0, thin: true, fetchJd: async () => ({ text: 'Work model: Hybrid - 3 days per week in office\n\nBody.', header: ['Work model: Hybrid - 3 days per week in office'], ats: 'x' }) });
check('a longer work-model label still outranks the remote flag', longLabel.workModel, 'Hybrid - 3 days per week in office');

check('a SmartRecruiters address keeps its entities readable and carries no `;`',
  normalizeSmartRecruitersJob({ name: 'SE', location: { address: '1 King&#39;s Rd &amp; Co; Floor 2', city: 'London' },
    jobAd: { sections: { jobDescription: { text: 'Body.' } } } }, 'https://jobs.smartrecruiters.com/a/1').text.split('\n')[0],
  "Location: 1 King's Rd & Co, Floor 2, London");

// The work model and the floor count are read from the header lines a normalizer
// built, so any value is kept and description text is never taken for one.
const remotePage = `<script type="application/ld+json">${JSON.stringify({
  '@type': 'JobPosting', title: 'Engineer', description: 'word '.repeat(30), jobLocationType: 'TELECOMMUTE',
})}</script>`;
const hibob = (workspaceType, words = 30) => normalizeHibobJob({ data: { jobAd: { title: 'Engineer', workspaceType,
  jobDescription: { 'x/jobDescription/description': { value: 'word '.repeat(words) } } } } }, 'https://acme.careers.hibob.com/jobs/1');
const viaApi = (result, options = {}) => rescueDecision('https://careers.example.com/jobs/1', remotePage,
  { minWords: 20, strippedWords: 0, thin: true, fetchJd: async () => ({ ...result, ats: 'x' }), ...options });
for (const value of ['Hybrid (3 days/wk.)', 'Hybrid - 2 days in office.', `Hybrid. ${'Two days in the office each week. '.repeat(3)}`.trim()]) {
  const got = await viaApi(hibob(value));
  check(`the API work model is kept whatever its punctuation or length (${value.slice(0, 26)})`,
    [got.workModel, got.found?.text.split('\n')[1]].join('|'), `${value}|**Work model:** ${value}`);
}
const multiline = await viaApi(hibob('Hybrid\n\n2 days'));
check('a work model with line breaks is written on one line', multiline.workModel, 'Hybrid 2 days');

const ashby = normalizeAshbyJob({ jobs: [{ id: 'a', title: 'Engineer', location: 'Berlin', workplaceType: 'Remote',
  secondaryLocations: [{ location: 'Madrid' }, { location: 'New York City' }],
  descriptionPlain: 'word '.repeat(76) }] }, 'a', 'https://jobs.ashbyhq.com/acme/a');
const inflated = await rescueDecision('https://careers.example.com/jobs/1', '<html></html>',
  { minWords: 80, strippedWords: 0, thin: true, fetchJd: async () => ({ ...ashby, ats: 'ashby' }) });
check('added places and the work-model line do not lift an API description over the floor',
  [ashby.text.split(/\s+/).length > 80, inflated.found === null, Boolean(inflated.thinFound)].join(), 'true,true,true');

check('a named entity the decoder does not know keeps its `;`',
  normalizeSmartRecruitersJob({ name: 'SE', location: { address: '1 &Scaron;koda St; Floor 2', city: 'Praha' },
    jobAd: { sections: { jobDescription: { text: 'Body.' } } } }, 'https://jobs.smartrecruiters.com/a/1').text.split('\n')[0],
  'Location: 1 &Scaron;koda St, Floor 2, Praha');
check('the same in a JSON-LD address', fromLdJson(`<script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting',
  description: 'Body.', jobLocation: { address: { streetAddress: '1 &Scaron;koda St; Floor 2', addressLocality: 'Praha' } } })}</script>`)
  .text.split('\n')[0], '**Location:** 1 &Scaron;koda St, Floor 2, Praha');

// No header line counts toward the floor, whichever board wrote it and however it
// separates its places.
const thinAt80 = async (result) => {
  const got = await rescueDecision('https://careers.example.com/jobs/1', '<html></html>',
    { minWords: 80, strippedWords: 0, thin: true, fetchJd: async () => ({ ...result, ats: 'x' }) });
  return got.found === null && Boolean(got.thinFound);
};
const stub76 = 'word '.repeat(76).trim();
const places = 'Berlin | Madrid | New York City; Paris · Rome';
for (const [name, result] of [
  ['Greenhouse', normalizeGreenhouseJob({ title: 'E', content: stub76, location: { name: places } }, 'u')],
  ['Ashby', normalizeAshbyJob({ jobs: [{ id: 'a', title: 'E', location: places, descriptionPlain: stub76 }] }, 'a', 'u')],
  ['SmartRecruiters', normalizeSmartRecruitersJob({ name: 'E', location: { fullLocation: places, remote: true },
    jobAd: { sections: { jobDescription: { text: stub76 } } } }, 'u')],
  ['HiBob', hibob('Remote', 76)],
]) {
  check(`${name}: header lines do not lift a stub description over the floor`,
    [result.header.length > 0, await thinAt80(result)].join(), 'true,true');
}
const zoho = readFileSync(join(ROOT, 'tests', 'fixtures', 'zoho-recruit-detail.html'), 'utf8');
const ukg = `<script>new US.Opportunity.CandidateOpportunityDetail(${JSON.stringify({ Id: 'a1', Title: 'E', Description: 'Body.', JobLocationType: 1 })});</script>`;
const written = [
  normalizeWorkdayJob({ jobPostingInfo: { title: 'E', jobDescription: 'Body.', location: 'Berlin' } }, 'u'),
  ashby,
  normalizeGreenhouseJob({ title: 'E', content: 'Body.', location: { name: 'Berlin' } }, 'u'),
  normalizeLeverJob({ text: 'E', descriptionPlain: 'Body.', categories: { location: 'Berlin' } }, 'u'),
  normalizeSmartRecruitersJob({ name: 'E', location: { city: 'Berlin' }, jobAd: { sections: { jobDescription: { text: 'Body.' } } } }, 'u'),
  normalizeZohoJob(zoho, '100000000001853029', 'u'),
  normalizeHireHiveJob({ id: '1', title: 'E', description: { text: 'Body.' }, location: 'Berlin', published_date: '2026-01-02' }, '1', 'u'),
  normalizePeopleForceJob({ id: 1, title: 'E', description_plain: 'Body.', location: { name: 'Berlin' }, work_type: { name: 'Full time' } }, '1', 'u'),
  normalizeUltiproJob(ukg, 'a1', 'u'),
  hibob('Remote', 3),
];
check('every normalizer that writes header lines hands them over, as written',
  written.map((r) => Boolean(r?.header?.length) && r.text.startsWith(r.header.join('\n'))).join(),
  written.map(() => true).join());

// A trailing `;` in an address must not leave a double comma.
check('a trailing semicolon in a SmartRecruiters address leaves one comma',
  normalizeSmartRecruitersJob({ name: 'E', location: { address: '1 Main St;', city: 'Chicago' },
    jobAd: { sections: { jobDescription: { text: 'Body.' } } } }, 'u').text.split('\n')[0],
  'Location: 1 Main St, Chicago');

// An API result is compared with a page's chrome with its header lines counted.
const chrome = await rescueDecision('https://careers.example.com/jobs/1', '<html></html>', {
  minWords: 20, strippedWords: 126, thin: false,
  fetchJd: async () => ({ text: `Location: Berlin | Madrid | Paris | Rome\n\n${'word '.repeat(122)}`, header: ['Location: Berlin | Madrid | Paris | Rome'], ats: 'x' }),
});
check('a full API JD still beats page chrome that is shorter than it', chrome.found?.method, 'ats-api:x');

// A normalizer near its text cap can leave the work-model line out of the text.
const unwritten = await viaApi({ text: 'word '.repeat(30), header: ['Work model: hybrid'] });
check('a work model left out of a capped text is still written',
  unwritten.workModel, 'hybrid');

check('a `;` after a one-letter `&` name is still a separator',
  normalizeSmartRecruitersJob({ name: 'E', location: { address: 'R&D; Floor 2', city: 'Praha' },
    jobAd: { sections: { jobDescription: { text: 'Body.' } } } }, 'u').text.split('\n')[0],
  'Location: R&D, Floor 2, Praha');

// The text has runs of spaces collapsed; the header handed over keeps them.
const spaced = normalizeGreenhouseJob({ title: 'E', content: stub76, location: { name: 'Berlin  | Madrid\u00a0| New\tYork  City' } }, 'u');
check('odd spacing in a location does not let its header lines count', await thinAt80(spaced), true);
const spacedModel = await viaApi(hibob('Hybrid  (3\u00a0days)'));
check('odd spacing in a work model writes it once',
  [spacedModel.workModel, spacedModel.found.unwritten ?? false].join('|'), 'Hybrid (3 days)|false');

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
