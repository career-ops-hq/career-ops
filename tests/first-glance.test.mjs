/**
 * first-glance.test.mjs — tests for the zero-token first glance at the pending queue (#1729).
 *
 * Covers the pending-row parser (positional 1/3/4/5-column contract plus
 * labeled `posted:`/`note:` segments), title-fit scoring against
 * config/profile.yml targets, location assessment, bucket assignment, and the
 * end-to-end runFirstGlance() flow against a temp pipeline/profile pair.
 *
 * Run: node tests/first-glance.test.mjs
 */

import { chmodSync, mkdtempSync, mkdirSync, symlinkSync, statSync, writeFileSync, readFileSync, rmSync, existsSync } from 'fs';
import { spawnSync } from 'child_process';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import * as yaml from 'js-yaml';

import { pass, fail } from './helpers.mjs';

import {
  fitTokens,
  parsePendingRows,
  loadTargets,
  loadLocationNeedles,
  matchTitle,
  assessLocation,
  bucketFor,
  runFirstGlance,
} from '../first-glance.mjs';
import { lockDirFor } from '../pipeline-lock.mjs';
import { tryAcquireDirLockSync } from '../lib/dir-lock.mjs';

console.log('\nfirst-glance: zero-token sort of the pending queue (#1729)');

function eq(label, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) pass(label);
  else fail(`${label}: expected ${e}, got ${a}`);
}

const ok = (label, condition) => (condition ? pass(label) : fail(label));

// ── fitTokens ───────────────────────────────────────────────────────────────

// Seniority, work mode, and filler drop out; content tokens survive.
eq('fitTokens drops seniority and mode words',
  fitTokens('Senior Remote Software Engineer'),
  ['software', 'engineer']);

// Short discriminating tokens like "ai"/"ml" must survive — they are the
// whole signal in titles like "AI Engineer" (role-matcher's dedup tokenizer
// deliberately drops them).
eq('fitTokens keeps ai/ml', fitTokens('Senior AI Engineer'), ['ai', 'engineer']);

// Multi-word specialties canonicalize to their short forms so
// "Machine Learning Engineer" and "ML Engineer" produce identical tokens.
eq('fitTokens canonicalizes machine learning -> ml',
  fitTokens('Machine Learning Engineer'),
  fitTokens('ML Engineer'));
eq('fitTokens canonicalizes front-end -> frontend',
  fitTokens('Front-End Developer'),
  ['frontend', 'developer']);
// Multi-character separators (space-hyphen-space, double space) must still
// canonicalize — [\s-]* collapses any run of whitespace/hyphens.
eq('fitTokens canonicalizes across multi-char separators',
  fitTokens('Front - End Developer'),
  ['frontend', 'developer']);

// Roman-numeral levels and stray articles are noise, not content.
eq('fitTokens drops level numerals', fitTokens('Software Engineer II'), ['software', 'engineer']);

eq('fitTokens folds the spelled-out QA and UX names',
  [fitTokens('Quality Assurance Engineer'), fitTokens('User Experience Designer')],
  [['qa', 'engineer'], ['ux', 'designer']]);
eq('fitTokens keeps C++ and C# apart from a bare developer',
  [fitTokens('C++ Developer'), fitTokens('C# Developer')],
  [['cpp', 'developer'], ['csharp', 'developer']]);
eq('fitTokens keeps the C and R languages, and R&D apart from R',
  ['C Developer', 'R Developer', 'R&D Engineer', 'R & D Engineer', 'C/C++ Developer'].map(fitTokens),
  [['clang', 'developer'], ['rlang', 'developer'], ['rnd', 'engineer'], ['rnd', 'engineer'], ['clang', 'cpp', 'developer']]);
ok('fitTokens finds no R language in "Régisseur"', !fitTokens('Régisseur général').some(t => t.includes('rlang')));

// ── row shapes ──────────────────────────────────────────────────────────────

const one = line => parsePendingRows(`## Pending\n\n${line}\n`)[0] ?? null;

eq('bare URL row', one('- [ ] https://x.com/j/1'),
  { url: 'https://x.com/j/1', company: '', title: '', location: '', posted: '' });
eq('3-column row', one('- [ ] https://x.com/j/2 | Acme | Backend Engineer'),
  { url: 'https://x.com/j/2', company: 'Acme', title: 'Backend Engineer', location: '', posted: '' });
eq('5-column row with labeled segments',
  one('- [ ] https://x.com/j/4 | Acme | Backend Engineer | Remote | $100K-120K | posted: 2026-07-01 | note: curated'),
  { url: 'https://x.com/j/4', company: 'Acme', title: 'Backend Engineer', location: 'Remote', posted: '2026-07-01' });
eq('a labeled segment is never read as the location',
  one('- [ ] https://x.com/j/5 | Acme | Backend Engineer | posted: 2026-06-30'),
  { url: 'https://x.com/j/5', company: 'Acme', title: 'Backend Engineer', location: '', posted: '2026-06-30' });
eq('a labeled segment is never read as the company or title',
  one('- [ ] https://x.com/j/5 | posted: 2026-06-30 | note: from a friend'),
  { url: 'https://x.com/j/5', company: '', title: '', location: '', posted: '2026-06-30' });
eq('a URL the scanner escaped keeps its company and title',
  one('- [ ] https://x.com/j?a=\\[1\\] | Acme | Backend Engineer | Berlin'),
  { url: 'https://x.com/j?a=[1]', company: 'Acme', title: 'Backend Engineer', location: 'Berlin', posted: '' });
eq('an indented row and a cached JD are kept',
  [one('  - [ ] https://x.com/j/6 | Acme | QA Engineer')?.url, one('- [ ] local:jds/acme.md | Acme | QA Engineer')?.url],
  ['https://x.com/j/6', 'local:jds/acme.md']);
eq('prose, checked and struck-out rows are not open postings',
  [one('some prose'), one('- [x] https://x.com/j/6 | Acme | Done'), one('- [ ] ~~https://x.com/j/7 | Acme | Gone~~')],
  [null, null, null]);

// ── parsePendingRows ────────────────────────────────────────────────────────

const PIPELINE_FIXTURE = `# Pipeline — Pending URLs

Paste job URLs below as \`- [ ] {url}\` then run \`/career-ops pipeline\`.

## Pending

- [ ] https://x.com/j/1 | Acme | AI Engineer | Remote | posted: 2026-07-10
- [ ] https://x.com/j/2 | Beta | Accountant | Paris
- [x] https://x.com/j/9 | Done | Old Role

## Processed

- [ ] https://x.com/j/8 | NotPending | Should Not Appear
`;

const rows = parsePendingRows(PIPELINE_FIXTURE);
eq('parsePendingRows only reads unchecked rows inside ## Pending',
  rows.map(r => r.url),
  ['https://x.com/j/1', 'https://x.com/j/2']);

// Legacy Spanish marker still works (lib/pipeline-sections.mjs).
const legacyRows = parsePendingRows('## Pendientes\n\n- [ ] https://x.com/j/7 | Gamma | QA Engineer\n\n## Procesadas\n');
eq('legacy ## Pendientes marker is honored', legacyRows.map(r => r.url), ['https://x.com/j/7']);

eq('missing Pending section yields no rows', parsePendingRows('# Pipeline\n\n## Processed\n'), []);

// pipeline.md is hand-edited — a Windows editor can save it with CRLF line
// endings. Rows must parse identically (regression: CR used to defeat the
// checkbox regex and every row was silently dropped).
const crlfRows = parsePendingRows(PIPELINE_FIXTURE.replace(/\n/g, '\r\n'));
eq('CRLF pipeline parses identically to LF',
  crlfRows.map(r => ({ url: r.url, title: r.title })),
  rows.map(r => ({ url: r.url, title: r.title })));

// ── loadTargets ─────────────────────────────────────────────────────────────

const PROFILE_FIXTURE = {
  candidate: { location: 'San Francisco, CA' },
  target_roles: {
    primary: ['Senior AI Engineer', 'Staff ML Engineer'],
    archetypes: [
      { name: 'AI Product Manager', level: 'Senior', fit: 'secondary' },
      { name: 'Solutions Architect', level: 'Mid-Senior', fit: 'adjacent' },
      { name: 'No Fit Given', level: 'Mid' },
    ],
  },
  location: { country: 'United States', city: 'San Francisco' },
};

const targets = loadTargets(PROFILE_FIXTURE);
eq('primary list maps to fit=primary',
  targets.filter(t => t.fit === 'primary').map(t => t.title),
  ['Senior AI Engineer', 'Staff ML Engineer']);
eq('archetype fit tiers are honored',
  targets.find(t => t.title === 'Solutions Architect').fit,
  'adjacent');
eq('archetype without fit defaults to secondary',
  targets.find(t => t.title === 'No Fit Given').fit,
  'secondary');
eq('empty profile yields no targets', loadTargets({}), []);
// YAML shape mistakes must degrade to "no targets", not misbehave: a scalar
// `primary:` would otherwise be iterated char by char, a mapping `archetypes:`
// would throw.
eq('scalar primary yields no targets instead of per-character junk',
  loadTargets({ target_roles: { primary: 'Senior AI Engineer' } }), []);
eq('mapping archetypes yields no targets instead of throwing',
  loadTargets({ target_roles: { archetypes: { name: 'AI Engineer', fit: 'primary' } } }), []);

// ── matchTitle ──────────────────────────────────────────────────────────────

eq('exact primary title is a strong match',
  matchTitle('Senior AI Engineer', targets).level, 'strong');
eq('strong match reports the tier of the matched target',
  matchTitle('AI Engineer (Remote)', targets).fit, 'primary');
// "Machine Learning Engineer" reaches "Staff ML Engineer" via canonicalization.
eq('ml canonicalization powers a strong match',
  matchTitle('Machine Learning Engineer', targets).level, 'strong');
// Shares only the baseline token "engineer" with any target — not a match.
eq('off-target title is none',
  matchTitle('Civil Engineer', targets).level, 'none');
eq('unrelated title is none',
  matchTitle('Head Chef', targets).level, 'none');
// Shares the non-baseline token "ai" — partial, not strong.
eq('shared specialty token is a partial match',
  matchTitle('AI Researcher', targets).level, 'partial');
eq('empty title is none', matchTitle('', targets).level, 'none');

// A deliberately generic user target still matches its own family.
const genericTargets = loadTargets({ target_roles: { primary: ['Software Engineer'] } });
eq('generic target matches its titled variants',
  matchTitle('Software Engineer II', genericTargets).level, 'strong');

// CodeRabbit's case on #1814: shared generic words are not a strong match.
const level = (target, title) => matchTitle(title, [{ title: target, fit: 'primary' }]).level;
eq('generic-only overlap below full coverage is partial',
  level('Software Engineering Manager', 'Operations Engineering Manager'), 'partial');
eq('a shared "platform" does not make a strong match',
  level('Data Platform Engineer', 'Mechanical Platform Engineer'), 'partial');
eq('a shared "backend" is worth a glance', level('Backend Engineer', 'Backend Developer'), 'partial');
eq('"engineer" alone is not overlap', level('Software Engineer', 'Backend Engineer'), 'none');
eq('two thirds with a specific word is strong', level('AI/ML Engineer', 'ML Engineer'), 'strong');
eq('a C++ target does not match every developer', level('C++ Developer', 'PHP Developer'), 'none');
eq('a C, R or R&D target does not match every developer or engineer',
  [level('C Developer', 'PHP Developer'), level('R Developer', 'PHP Developer'), level('R&D Engineer', 'R Engineer')],
  ['none', 'none', 'none']);
eq('a C, R or R&D target matches its own postings',
  [level('C Developer', 'Senior C Developer'), level('R Developer', 'R Developer'), level('R&D Engineer', 'R & D Engineer')],
  ['strong', 'strong', 'strong']);

// Folding QA/UX/UI must not lose what the spelled-out titles share.
for (const [target, title, expected] of [
  ['User Experience Designer', 'UX Designer', 'strong'],
  ['UX Designer', 'User Experience Designer', 'strong'],
  ['Quality Assurance Engineer', 'QA Engineer', 'strong'],
  ['UI Engineer', 'User Interface Engineer', 'strong'],
  ['Experience Designer', 'User Experience Designer', 'strong'],
  ['User Experience Designer', 'Experience Designer', 'partial'],
  ['Quality Assurance Engineer', 'Quality Engineer', 'partial'],
  ['User Interface Engineer', 'Interface Engineer', 'partial'],
  ['User Experience Designer', 'User Interface Designer', 'partial'],
]) eq(`"${title}" against "${target}" is ${expected}`, level(target, title), expected);

// ── assessLocation ──────────────────────────────────────────────────────────

const needles = loadLocationNeedles(PROFILE_FIXTURE);

eq('remote location fits', assessLocation('Remote (EMEA)', needles).status, 'fit');
eq('home city fits', assessLocation('San Francisco, CA', needles).status, 'fit');
eq('home country fits', assessLocation('Austin, United States', needles).status, 'fit');
eq('missing location is unknown', assessLocation('', needles).status, 'unknown');
eq('other city is a mismatch', assessLocation('Berlin, Germany', needles).status, 'mismatch');
// Word-boundary matching: "CA" must not fire inside "Barcelona".
eq('short needles do not fire mid-word', assessLocation('Barcelona, Spain', needles).status, 'mismatch');

for (const label of ['Berlin, Germany (non-remote)', 'Not remote, Berlin', 'Berlin, no remote']) {
  eq(`"${label}" is not remote`, assessLocation(label, needles).status, 'mismatch');
}
eq('a non-remote posting in the home city fits', assessLocation('San Francisco (non-remote)', needles).status, 'fit');

// "CA" is California and Canada, "IN" is Indiana and a word.
const placeNeedles = location => loadLocationNeedles({ candidate: { location } });
eq('a state code is not a location fit', assessLocation('Toronto, ON, CA', placeNeedles('San Francisco, CA')).status, 'mismatch');
eq('a state code that is a word is not a location fit', assessLocation('Hybrid in London', placeNeedles('Indianapolis, IN')).status, 'mismatch');
eq('the city beside a state code still fits', assessLocation('Indianapolis, IN', placeNeedles('Indianapolis, IN')).status, 'fit');
eq('a two-letter location.country still fits', assessLocation('Austin, US', loadLocationNeedles({ location: { country: 'US' } })).status, 'fit');
eq('a two-character city that is not a code still fits', assessLocation('東京', placeNeedles('東京, 日本')).status, 'fit');

eq('a non-remote posting does not fit a profile that says Remote',
  assessLocation('Non-remote (Austin)', placeNeedles('Remote, Portugal')).status, 'mismatch');

eq('a place that starts with a non-ASCII letter still matches',
  assessLocation('Łódź, Poland', loadLocationNeedles({ location: { city: 'Łódź' } })).status, 'fit');

// Accent folding matches scan.mjs location_filter while preserving the display label.
{
  const loc = assessLocation('Zürich, Switzerland', loadLocationNeedles({ location: { city: 'Zurich' } }));
  eq('unaccented profile city matches accented posting location', loc.status, 'fit');
  eq('accent-folded match preserves original posting label', loc.label, 'Zürich, Switzerland');
  eq('accent-folded match puts strong primary role in worth', bucketFor({ level: 'strong', fit: 'primary' }, loc), 'worth');
}
eq('accented profile city matches unaccented posting location',
  assessLocation('Zurich, Switzerland', loadLocationNeedles({ location: { city: 'Zürich' } })).status, 'fit');
for (const [city, location] of [
  ['São Paulo', 'Sao Paulo, Brazil'],
  ['Malmö', 'Malmo, Sweden'],
  ['Łódź', 'Lodz, Poland'],
  ['Lodz', 'Łódź, Poland'],
  ['Istanbul', 'İstanbul, Turkey'],
  ['Málaga', 'Malaga, Spain'],
]) {
  eq(`accent folding matches "${city}" against "${location}"`,
    assessLocation(location, loadLocationNeedles({ location: { city } })).status, 'fit');
}
eq('different city stays a mismatch after accent folding',
  assessLocation('Geneva, Switzerland', loadLocationNeedles({ location: { city: 'Zurich' } })).status, 'mismatch');
eq('combining marks alone do not produce an empty needle',
  loadLocationNeedles({ location: { city: '\u0301\u0302' } }).length, 0);
eq('NFC recomposition keeps voiced kana distinct',
  assessLocation('ナゴヤ', loadLocationNeedles({ location: { city: 'ナコ' } })).status, 'mismatch');
eq('NFC recomposition still matches identical voiced kana',
  assessLocation('ナゴヤ', loadLocationNeedles({ location: { city: 'ナゴヤ' } })).status, 'fit');

// ── bucketFor ───────────────────────────────────────────────────────────────

const FIT = { status: 'fit', label: 'Remote' };
const MISMATCH = { status: 'mismatch', label: 'Berlin, Germany' };
const UNKNOWN = { status: 'unknown', label: '' };

eq('strong primary + location fit -> worth',
  bucketFor({ level: 'strong', fit: 'primary' }, FIT), 'worth');
eq('strong secondary + location fit -> worth',
  bucketFor({ level: 'strong', fit: 'secondary' }, FIT), 'worth');
eq('strong adjacent stays in maybe',
  bucketFor({ level: 'strong', fit: 'adjacent' }, FIT), 'maybe');
eq('strong primary + location mismatch -> maybe',
  bucketFor({ level: 'strong', fit: 'primary' }, MISMATCH), 'maybe');
eq('strong primary + unknown location -> maybe',
  bucketFor({ level: 'strong', fit: 'primary' }, UNKNOWN), 'maybe');
eq('partial match -> maybe',
  bucketFor({ level: 'partial', fit: 'primary' }, FIT), 'maybe');
eq('no title match -> skip',
  bucketFor({ level: 'none' }, FIT), 'skip');

// ── runFirstGlance end-to-end ────────────────────────────────────────────────────


const tmp = mkdtempSync(join(tmpdir(), 'first-glance-test-'));
const pipelinePath = join(tmp, 'pipeline.md');
const profilePath = join(tmp, 'profile.yml');
const outPath = join(tmp, 'shortlist.md');

writeFileSync(profilePath, yaml.dump(PROFILE_FIXTURE), 'utf-8');
const queue = `## Pending

- [ ] https://x.com/j/1 | Acme | AI Engineer | Remote | posted: 2026-07-01
- [ ] https://x.com/j/2 | Beta | Staff ML Engineer | San Francisco, CA | posted: 2026-07-08
- [ ] https://x.com/j/3 | Gamma | Solutions Architect | Remote
- [ ] https://x.com/j/4 | Delta | Head Chef | Paris
- [ ] https://x.com/j/5
- [ ] https://x.com/j/6 | Epsilon | AI Engineer | Berlin, Germany

## Processed
`;
writeFileSync(pipelinePath, queue, 'utf-8');

const result = runFirstGlance({ pipelinePath, profilePath, outPath, quiet: true });

eq('runFirstGlance succeeds', result.ok, true);
eq('runFirstGlance counts', result.counts, { worth: 2, maybe: 3, skip: 1 });
ok('shortlist file is written', existsSync(outPath));
// Windows has no POSIX mode bits to check.
if (process.platform !== 'win32') {
  eq('a new shortlist is private', statSync(outPath).mode & 0o777, 0o600);
  chmodSync(outPath, 0o640);
  runFirstGlance({ pipelinePath, profilePath, outPath, quiet: true });
  eq('an existing shortlist keeps its mode', statSync(outPath).mode & 0o777, 0o640);
}

// Pull the trailing URL of every row in one shortlist section, in order.
// Exact-equality assertions on these lists pin both membership and sort.
function sectionUrls(text, heading) {
  const start = text.indexOf(`## ${heading}`);
  if (start === -1) return null;
  const next = text.indexOf('\n## ', start);
  const section = next === -1 ? text.slice(start) : text.slice(start, next);
  return [...section.matchAll(/ {2}(\S+)$/gm)].map(m => m[1]);
}

const shortlist = readFileSync(outPath, 'utf-8');
// Newest posted first inside a bucket: j/2 (07-08) before j/1 (07-01).
eq('worth bucket sorts newest posted first',
  sectionUrls(shortlist, 'Worth a look'),
  ['https://x.com/j/2', 'https://x.com/j/1']);
// The adjacent-tier match, the bare pasted URL, and the strong-title location
// mismatch all land in Maybe (never dropped, never demoted to Skip), in file order.
eq('maybe holds adjacent match, bare URL and location mismatch',
  sectionUrls(shortlist, 'Maybe'),
  ['https://x.com/j/3', 'https://x.com/j/5', 'https://x.com/j/6']);
eq('skip holds only the off-target title',
  sectionUrls(shortlist, 'Skip'),
  ['https://x.com/j/4']);

// It must never touch the pipeline itself.
eq('pipeline.md is left byte-identical', readFileSync(pipelinePath, 'utf-8'), queue);

ok('the header names the inbox and profile', shortlist.includes(pipelinePath) && shortlist.includes(profilePath));

const longUrl = `https://x.com/j/${'a'.repeat(600)}`;
writeFileSync(pipelinePath, `## Pending\n\n- [ ] ${longUrl} | Acme | AI Engineer | Remote\n`, 'utf-8');
runFirstGlance({ pipelinePath, profilePath, outPath, quiet: true });
eq('a long URL is written whole', sectionUrls(readFileSync(outPath, 'utf-8'), 'Worth a look'), [longUrl]);

// A shortlist path that is the pipeline, directly or through a link, is refused.
writeFileSync(pipelinePath, queue, 'utf-8');
const refused = runFirstGlance({ pipelinePath, profilePath, outPath: pipelinePath, quiet: true });
eq('the pipeline is never overwritten',
  [refused.ok, refused.reason, readFileSync(pipelinePath, 'utf-8') === queue], [false, 'shortlist-is-pipeline', true]);
// A directory link, as a junction: Windows allows it without extra rights.
const linkedDir = `${tmp}-link`;
symlinkSync(tmp, linkedDir, 'junction');
const refusedLink = runFirstGlance({ pipelinePath, profilePath, outPath: join(linkedDir, 'pipeline.md'), quiet: true });
rmSync(linkedDir, { force: true });
eq('nor through a linked directory',
  [refusedLink.reason, readFileSync(pipelinePath, 'utf-8') === queue], ['shortlist-is-pipeline', true]);

// Any other file at the shortlist path stays: another lane's inbox, a tracker,
// or the pipeline spelled through a link and "..", which no path check resolves.
const foreign = join(tmp, 'foreign.md');
writeFileSync(foreign, queue, 'utf-8');
const refusedForeign = runFirstGlance({ pipelinePath, profilePath, outPath: foreign, quiet: true });
eq('a file that is not a shortlist is never overwritten',
  [refusedForeign.ok, refusedForeign.reason, readFileSync(foreign, 'utf-8') === queue], [false, 'not-a-shortlist', true]);
writeFileSync(foreign, '## Worth a lookup\n', 'utf-8');
eq('a heading that only starts the same is not a shortlist',
  runFirstGlance({ pipelinePath, profilePath, outPath: foreign, quiet: true }).reason, 'not-a-shortlist');
const shortlistThenInbox = `${shortlist}\n${queue}`;
for (const [name, text] of [
  ['a shortlist that a scan added an inbox to', shortlistThenInbox],
  ['a shortlist with a localized inbox section', `${shortlist}\n## Pendientes\n\n- [ ] https://x.com/j/9\n`],
  ['a shortlist with an indented inbox heading', `${shortlist}\n ## Pending\n\n- [ ] https://x.com/j/9\n`],
  ['a note that quotes a shortlist', '# Notes\n\n```\n## Worth a look\n```\n'],
]) {
  writeFileSync(foreign, text, 'utf-8');
  const r = runFirstGlance({ pipelinePath, profilePath, outPath: foreign, quiet: true });
  eq(`${name} is never overwritten`, [r.reason, readFileSync(foreign, 'utf-8') === text], ['not-a-shortlist', true]);
}
const promptShortlist = join(tmp, 'prompt.md');
writeFileSync(promptShortlist, '## Worth a look   (title clearly matches)\n\n- Acme — AI Engineer — fits  https://x.com/j/1\n', 'utf-8');
eq('a shortlist written by the prompt is replaced',
  runFirstGlance({ pipelinePath, profilePath, outPath: promptShortlist, quiet: true }).ok, true);

// A scan appending to a lane whose inbox is this file holds the same lock.
const beforeBusy = readFileSync(promptShortlist, 'utf-8');
const scanLock = tryAcquireDirLockSync(lockDirFor(promptShortlist), { staleMs: 30_000 });
const busy = runFirstGlance({ pipelinePath, profilePath, outPath: promptShortlist, quiet: true });
eq('a shortlist another run has locked is left unchanged',
  [busy.ok, busy.reason, readFileSync(promptShortlist, 'utf-8') === beforeBusy], [false, 'shortlist-busy', true]);
scanLock.release();
eq('the shortlist is written once the lock is free',
  runFirstGlance({ pipelinePath, profilePath, outPath: promptShortlist, quiet: true }).ok, true);
eq('the lock is released after a write and after a refusal',
  [promptShortlist, foreign].map(path => existsSync(lockDirFor(path))), [false, false]);

// Re-run with an emptied queue overwrites the stale shortlist.
writeFileSync(pipelinePath, '## Pending\n\n## Processed\n', 'utf-8');
const emptyResult = runFirstGlance({ pipelinePath, profilePath, outPath, quiet: true });
eq('empty queue still succeeds', emptyResult.ok, true);
eq('empty queue counts', emptyResult.counts, { worth: 0, maybe: 0, skip: 0 });
const rewritten = readFileSync(outPath, 'utf-8');
eq('stale shortlist is overwritten on empty queue',
  ['Worth a look', 'Maybe', 'Skip'].map(h => sectionUrls(rewritten, h)),
  [[], [], []]);

const beforeNoop = readFileSync(outPath, 'utf-8');
// Graceful degradation: missing pipeline is a no-op, missing profile is an error.
const noPipeline = runFirstGlance({ pipelinePath: join(tmp, 'nope.md'), profilePath, outPath, quiet: true });
eq('missing pipeline is a graceful no-op', { ok: noPipeline.ok, noop: noPipeline.noop }, { ok: true, noop: true });
eq('a missing pipeline leaves the old shortlist alone', readFileSync(outPath, 'utf-8'), beforeNoop);

const noProfile = runFirstGlance({ pipelinePath, profilePath: join(tmp, 'nope.yml'), outPath, quiet: true });
eq('missing profile fails with guidance', noProfile.ok, false);

const noTargets = (() => {
  const p = join(tmp, 'no-targets.yml');
  writeFileSync(p, yaml.dump({ candidate: { location: 'X' } }), 'utf-8');
  return runFirstGlance({ pipelinePath, profilePath: p, outPath, quiet: true });
})();
eq('profile without target_roles fails with guidance', noTargets.ok, false);

const badProfile = (() => {
  const p = join(tmp, 'bad.yml');
  writeFileSync(p, 'target_roles:\n  primary: [unclosed', 'utf-8');
  return runFirstGlance({ pipelinePath, profilePath: p, outPath, quiet: true });
})();
eq('unparsable profile fails with invalid-profile reason',
  { ok: badProfile.ok, reason: badProfile.reason },
  { ok: false, reason: 'invalid-profile' });

// ── command line, from a data root outside the checkout ─────────────────────

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const dataRoot = join(tmp, 'root');
mkdirSync(join(dataRoot, 'data'), { recursive: true });
mkdirSync(join(dataRoot, 'config'), { recursive: true });
const rootShortlist = join(dataRoot, 'data', 'shortlist.md');
const rootProfile = join(dataRoot, 'config', 'profile.yml');
writeFileSync(join(dataRoot, 'data', 'pipeline.md'), queue);
writeFileSync(rootProfile, yaml.dump(PROFILE_FIXTURE));
writeFileSync(join(dataRoot, 'portals.yml'), `tracked_companies:
  - name: Google keyword search
    provider: google
    google: {queries: ["data engineer"]}
`);
// Trusted proxy egress sends requests through undici, past the fetch stubs below.
const env = { ...process.env, CAREER_OPS_ROOT: dataRoot, CAREER_OPS_TRUST_PROXY_EGRESS: '0' };
for (const key of ['CAREER_OPS_DATA_DIR', 'CAREER_OPS_PROFILE', 'CAREER_OPS_PIPELINE', 'CAREER_OPS_PORTALS', 'CAREER_OPS_SCAN_HISTORY']) delete env[key];
const node = (...args) => spawnSync(process.execPath, args, { cwd: tmp, env, encoding: 'utf-8' });

const cli = node(join(ROOT, 'first-glance.mjs'), '--json');
eq('CLI reads and writes under CAREER_OPS_ROOT',
  { status: cli.status, counts: cli.status === 0 && JSON.parse(cli.stdout).counts, wrote: existsSync(rootShortlist) },
  { status: 0, counts: { worth: 2, maybe: 3, skip: 1 }, wrote: true });
ok('the header shows paths relative to the data root',
  /^Inbox: `data\/pipeline\.md`$/m.test(readFileSync(rootShortlist, 'utf-8')));
const missing = spawnSync(process.execPath, [join(ROOT, 'first-glance.mjs')],
  { cwd: tmp, env: { ...env, CAREER_OPS_PIPELINE: join(tmp, 'nope.md') }, encoding: 'utf-8' });
eq('a missing pipeline says the old shortlist was left unchanged',
  [missing.status, /left unchanged/.test(missing.stderr)], [0, true]);
eq('an unknown flag is refused', node(join(ROOT, 'first-glance.mjs'), '--jsn').status, 1);

// A caller that passes only a root gets that root's profile, not the checkout's.
const savedProfile = process.env.CAREER_OPS_PROFILE;
const savedPipeline = process.env.CAREER_OPS_PIPELINE;
delete process.env.CAREER_OPS_PROFILE;
delete process.env.CAREER_OPS_PIPELINE;
eq('the default profile comes from the given root',
  runFirstGlance({ root: dataRoot, quiet: true }).counts, { worth: 2, maybe: 3, skip: 1 });
process.env.CAREER_OPS_PROFILE = join(tmp, 'nope.yml');
eq('CAREER_OPS_PROFILE does not redirect a given root',
  runFirstGlance({ root: dataRoot, quiet: true }).ok, true);
eq('CAREER_OPS_PROFILE applies when no root is given',
  runFirstGlance({ pipelinePath, outPath, quiet: true }).reason, 'missing-profile');
delete process.env.CAREER_OPS_PROFILE;
if (savedProfile !== undefined) process.env.CAREER_OPS_PROFILE = savedProfile;
if (savedPipeline !== undefined) process.env.CAREER_OPS_PIPELINE = savedPipeline;

// ── scan.mjs --first-glance ─────────────────────────────────────────────────

const stub = (name, body) => {
  const file = join(tmp, name);
  writeFileSync(file, `globalThis.fetch = async () => { ${body} };`);
  return pathToFileURL(file).href;
};
const online = stub('online.mjs', "return new Response('<html><body>No results</body></html>', { headers: { 'content-type': 'text/html' } });");
const offline = stub('offline.mjs', "throw new Error('offline');");
const scan = (preload, ...flags) => {
  rmSync(rootShortlist, { force: true });
  // A board response cached by the previous scan would hide the offline stub.
  rmSync(join(dataRoot, 'data', 'cache'), { recursive: true, force: true });
  const r = node('--import', preload, join(ROOT, 'scan.mjs'), '--first-glance', ...flags);
  return { ...r, wrote: existsSync(rootShortlist) };
};

const chained = scan(online);
eq('scan --first-glance writes the shortlist', [chained.status, chained.wrote], [0, true]);
const receipt = scan(online, '--json');
ok('scan --json keeps stdout to the one receipt',
  receipt.status === 0 && receipt.wrote && JSON.parse(receipt.stdout).version === 'careerops.scan.receipt@1');
const dry = scan(online, '--dry-run');
eq('a dry run writes no shortlist', [dry.status, dry.wrote], [0, false]);

// The scan fixes its data root before it loads .env, so a root named there must
// not send the first glance to other files. CAREER_OPS_ROOT is unset here,
// so dotenv does set it.
const otherRoot = join(tmp, 'other');
mkdirSync(otherRoot);
writeFileSync(join(dataRoot, '.env'), `CAREER_OPS_ROOT=${otherRoot}\n`);
const viaDataDir = { ...env, CAREER_OPS_DATA_DIR: dataRoot };
delete viaDataDir.CAREER_OPS_ROOT;
rmSync(rootShortlist, { force: true });
const splitRoot = spawnSync(process.execPath, ['--import', online, join(ROOT, 'scan.mjs'), '--first-glance'],
  { cwd: tmp, env: viaDataDir, encoding: 'utf-8' });
eq('scan --first-glance keeps the data root the scan used',
  [splitRoot.status, existsSync(rootShortlist), existsSync(join(otherRoot, 'data', 'shortlist.md'))], [0, true, false]);
rmSync(join(dataRoot, '.env'));

writeFileSync(rootProfile, 'candidate: {location: X}\n');
const failedGlance = scan(online);
const runs = readFileSync(join(dataRoot, 'data', 'scan-runs.tsv'), 'utf-8').trim().split('\n');
eq('a failed first glance exits 1 and the scan still counts as completed',
  [failedGlance.status, /\tfailed(\t|$)/.test(runs.at(-1))], [1, false]);
eq('a failed scan keeps its own exit 2', scan(offline).status, 2);

rmSync(tmp, { recursive: true, force: true });
