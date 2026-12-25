/**
 * fromLdJson keeps every jobLocation and the TELECOMMUTE flag.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pass, fail, ROOT } from './helpers.mjs';
import { fromLdJson, wordCount } from '../lib/jd-parse.mjs';
import { runRescueChain, rescueDecision } from '../batch/jd-rescue.mjs';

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

check('a semicolon inside one address part does not split the place',
  header({ jobLocation: { address: { streetAddress: 'Suite 4; Floor 2', addressLocality: 'Berlin' } } }),
  '# Engineer\n**Location:** Suite 4, Floor 2, Berlin');

const prose = 'intro\n\n**Location:** Berlin; travel to customer sites weekly.\n**Work model:** Remote';
check('wordCount counts body lines as written', wordCount(prose), prose.split(/\s+/).length);

// The batch rescue keeps a page that has more text than the JSON-LD stub, and
// must still carry the remote flag onto it.
const api = 'Location: Berlin, DE; Madrid, ES\nAdditional locations: Paris | Rome\nWork model: Hybrid\n\nBody.';
check('wordCount leaves the extra places out of an ATS API header',
  wordCount(api), wordCount('Location: Berlin, DE\n\nBody.'));
const stub = await runRescueChain([() => ({ text: `Engineer\n\n${api}`, locationSource: api })],
  { minWords: 1, strippedWords: 0, thin: true });
check('a titled API result below the floor stays thin',
  (await runRescueChain([() => stub.found], { minWords: 6, strippedWords: 0, thin: true })).found, null);

const apiWins = await rescueDecision('https://careers.example.com/jobs/1',
  `<script type="application/ld+json">${JSON.stringify({
    '@type': 'JobPosting', title: 'Engineer', description: 'Body.', jobLocationType: 'TELECOMMUTE',
  })}</script>`,
  { minWords: 20, strippedWords: 0, thin: true, fetchJd: async () => ({ text: 'word '.repeat(30), ats: 'x' }) });
check('rescueDecision reports the remote flag when an API result wins',
  [apiWins.found?.method, apiWins.remote].join(), 'ats-api:x,true');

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
