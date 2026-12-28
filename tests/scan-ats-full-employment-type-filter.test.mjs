// scan:full applies portals.yml's employment_type_filter the way scan.mjs does
// (#7746): to the directory sweep and to --seeds, with a start warning when
// include_unknown: false would drop a whole source, an end-of-run count, and a
// refusal to --resume after the filter changed.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { pass, fail, rmSync, ROOT, NODE } from './helpers.mjs';
import { captureExit } from './helpers/capture-exit.mjs';

const full = await import(pathToFileURL(join(ROOT, 'scan-ats-full.mjs')).href);
const { buildEmploymentTypeGate, passesFilters, sourcesWithoutEmploymentType, filterFingerprints, changedFilterKeys, resumeRejected } = full;

function check(label, ok, detail = '') {
  if (ok) pass(label); else fail(`${label}${detail ? `: ${detail}` : ''}`);
}

// ── gate and passesFilters ──────────────────────────────────────────
{
  const gate = buildEmploymentTypeGate({ allow: ['contract'], include_unknown: false });
  const rows = [
    { employmentType: 'contract' }, { employmentType: 'full_time' },
    { employmentType: 'Full Time' }, {}, { employmentType: 'Volunteer' },
  ];
  const kept = rows.filter((j) => gate.keeps(j));
  check('gate keeps only allowed types', kept.length === 1 && kept[0].employmentType === 'contract');
  check('gate counts every drop and the ones with no readable type', gate.dropped === 4 && gate.droppedUnknown === 2, JSON.stringify(gate));

  const lenient = buildEmploymentTypeGate({ allow: ['contract'] });
  check('an unstated type passes by default', lenient.keeps({}) && lenient.dropped === 0);
  const absent = buildEmploymentTypeGate(undefined);
  check('no block means no filtering', !absent.active && absent.keeps({ employmentType: 'internship' }) && absent.dropped === 0);

  let threw = '';
  try { buildEmploymentTypeGate({ allow: ['contrct'] }); } catch (e) { threw = e.message; }
  check('a typo in allow throws', /unknown value/.test(threw), threw);

  const base = { titleFilter: () => true, locationFilter: () => true, contentFilter: null, companySlug: 'x' };
  const g = buildEmploymentTypeGate({ allow: ['contract'] });
  check('passesFilters applies the gate', passesFilters({ title: 't', employmentType: 'full_time' }, { ...base, employmentTypeGate: g }) === false
    && passesFilters({ title: 't', employmentType: 'contract' }, { ...base, employmentTypeGate: g }) === true
    && passesFilters({ title: 't', employmentType: 'full_time' }, base) === true);

  // The three postings the real sweep below returns.
  const sweepRows = [{ id: 'a', employmentType: 'contract' }, { id: 'b', employmentType: 'full_time' }, { id: 'c' }];
  for (const [label, block, ids, dropped, droppedUnknown] of [
    ['no employment_type_filter keeps every posting', undefined, 'abc', 0, 0],
    ['allow [contract] keeps the contract and the unstated posting', { allow: ['contract'] }, 'ac', 1, 0],
    ['include_unknown: false also drops the unstated posting and counts it', { allow: ['contract'], include_unknown: false }, 'a', 2, 1],
  ]) {
    const employmentTypeGate = buildEmploymentTypeGate(block);
    const keptIds = sweepRows.filter((row) => passesFilters({ title: 't', ...row }, { ...base, employmentTypeGate })).map((row) => row.id).join('');
    check(label, keptIds === ids && employmentTypeGate.dropped === dropped && employmentTypeGate.droppedUnknown === droppedUnknown,
      `kept ${keptIds}, ${JSON.stringify(employmentTypeGate)}`);
  }

  const resumed = buildEmploymentTypeGate({ allow: ['contract'] }, { dropped: 7, droppedUnknown: 3 });
  check('counters carry over from a checkpoint', resumed.dropped === 7 && resumed.droppedUnknown === 3);
}

// ── start warning ───────────────────────────────────────────────────
{
  const strict = buildEmploymentTypeGate({ allow: ['contract'], include_unknown: false });
  const blind = sourcesWithoutEmploymentType(strict, ['greenhouse', 'ashby', 'lever', 'workable', 'workday'], ['yc']);
  check('warning names sources that state no type', blind.join('|') === 'greenhouse|workday', blind.join('|'));
  check('Personio and Recruitee read an employment type, so they are not named',
    sourcesWithoutEmploymentType(strict, ['personio', 'recruitee', 'ashby']).length === 0);
  check('SmartRecruiters states an employment type, so it is not named',
    sourcesWithoutEmploymentType(strict, ['smartrecruiters', 'ashby']).length === 0);
  check('warning names Greenhouse boards reached through --seeds',
    sourcesWithoutEmploymentType(strict, ['ashby'], ['yc']).join('|') === 'the Greenhouse boards in --seeds');
  check('no warning while unknown types pass',
    sourcesWithoutEmploymentType(buildEmploymentTypeGate({ allow: ['contract'] }), ['greenhouse'], ['yc']).length === 0);
  check('no warning without the filter', sourcesWithoutEmploymentType(buildEmploymentTypeGate(undefined), ['greenhouse']).length === 0);
}

// ── checkpoint fingerprints ─────────────────────────────────────────
{
  const none = { title_filter: { positive: ['a'] } };
  const withFilter = { ...none, employment_type_filter: { allow: ['contract'] } };
  const fpNone = filterFingerprints(none);
  const fpWith = filterFingerprints(withFilter);
  const { employment_type_filter: _drop, ...legacy } = fpNone;
  check('a checkpoint from before the key resumes when portals.yml has no filter',
    changedFilterKeys({ filters: legacy }, fpNone).length === 0);
  check('a checkpoint from before the key is refused once a filter is added',
    changedFilterKeys({ filters: legacy }, fpWith).join() === 'employment_type_filter');
  check('changing allow is reported', changedFilterKeys({ filters: fpWith },
    filterFingerprints({ ...none, employment_type_filter: { allow: ['part_time'] } })).join() === 'employment_type_filter');
  check('an identical block is not a change',
    changedFilterKeys({ filters: fpWith }, filterFingerprints(structuredClone(withFilter))).length === 0);

  const run = { ats: ['ashby'], limit: 1, includeUndated: true, shuffle: false };
  const refused = captureExit(() => resumeRejected({ ...run, filters: fpNone }, run, fpWith));
  check('--resume refuses a checkpoint written without the filter now in portals.yml',
    refused.value === true && /employment_type_filter changed/.test(refused.stderr), refused.stderr);
}

// ── the real sweep ──────────────────────────────────────────────────
function childEnv(dir) {
  return {
    ...process.env, CAREER_OPS_ROOT: dir, CAREER_OPS_DATA_DIR: '', CAREER_OPS_PROFILE: '',
    CAREER_OPS_PORTALS: '', CAREER_OPS_PIPELINE: '', CAREER_OPS_SCAN_HISTORY: '',
    CAREER_OPS_TRACKER: '', CAREER_OPS_DNS_LOOKUPS_PER_MIN: '0', CAREER_OPS_HOST_PACING: '0',
  };
}

function prepare(dir, portals) {
  writeFileSync(join(dir, 'portals.yml'), portals, 'utf-8');
  mkdirSync(join(dir, 'data', 'cache', 'ats-companies'), { recursive: true });
  writeFileSync(join(dir, 'data', 'cache', 'ats-companies', 'ashby.json'), JSON.stringify(['sandbox-co-0']), 'utf-8');
  writeFileSync(join(dir, 'data', 'pipeline.md'), '# Pipeline\n\n## Pendientes\n', 'utf-8');
  const preload = join(dir, 'preload.mjs');
  writeFileSync(preload, `
import provider from ${JSON.stringify(pathToFileURL(join(ROOT, 'providers', 'ashby.mjs')).href)};
provider.fetchListing = undefined;
provider.fetch = async (entry) => [
  { title: 'Director A', url: 'https://jobs.ashbyhq.com/sandbox/a', company: entry.name, location: 'Remote', employmentType: 'contract' },
  { title: 'Director B', url: 'https://jobs.ashbyhq.com/sandbox/b', company: entry.name, location: 'Remote', employmentType: 'full_time' },
  { title: 'Director C', url: 'https://jobs.ashbyhq.com/sandbox/c', company: entry.name, location: 'Remote' },
];
globalThis.fetch = async () => { throw new Error('Unexpected network request'); };
`, 'utf-8');
  return preload;
}

function run(dir, preload, args = []) {
  return spawnSync(NODE, [
    '--import', pathToFileURL(preload).href, join(ROOT, 'scan-ats-full.mjs'),
    '--ats', 'ashby', '--limit', '1', '--since', '7', '--include-undated', '--json', ...args,
  ], { cwd: dir, encoding: 'utf-8', timeout: 30_000, env: childEnv(dir) });
}

const TITLE = 'title_filter:\n  positive:\n    - director\n';

{
  const dir = mkdtempSync(join(tmpdir(), 'ats-full-employment-'));
  try {
    const preload = prepare(dir, `${TITLE}employment_type_filter:\n  allow: [contract]\n  include_unknown: false\n`);
    const r = run(dir, preload);
    let out = {};
    try { out = JSON.parse(r.stdout); } catch { /* reported below */ }
    const urls = (out.offers || []).map((o) => o.url.split('/').pop()).sort().join('');
    check('the sweep applies the block from portals.yml and reports its drops',
      r.status === 0 && urls === 'a' && out.postingsDroppedEmploymentType === 2 && out.postingsDroppedEmploymentTypeUnknown === 1,
      `status=${r.status} urls=${urls} out=${JSON.stringify({ d: out.postingsDroppedEmploymentType, u: out.postingsDroppedEmploymentTypeUnknown })}\n${(r.stderr || '').slice(-500)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

{
  const dir = mkdtempSync(join(tmpdir(), 'ats-full-employment-bad-'));
  try {
    const preload = prepare(dir, `${TITLE}employment_type_filter:\n  allow: [contrct]\n`);
    const r = run(dir, preload);
    check('a malformed block stops the sweep before any request', r.status === 1 && /employment_type_filter\.allow has unknown value/.test(r.stderr || ''), `status=${r.status}\n${(r.stderr || '').slice(-400)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

{
  const dir = mkdtempSync(join(tmpdir(), 'ats-full-employment-warn-'));
  try {
    writeFileSync(join(dir, 'unused'), '');
    const preload = prepare(dir, `${TITLE}employment_type_filter:\n  allow: [contract]\n  include_unknown: false\n`);
    writeFileSync(join(dir, 'data', 'cache', 'ats-companies', 'greenhouse.json'), JSON.stringify(['sandbox-co-0']), 'utf-8');
    const r = spawnSync(NODE, [
      '--import', pathToFileURL(preload).href, join(ROOT, 'scan-ats-full.mjs'),
      '--ats', 'greenhouse', '--limit', '1', '--since', '7', '--include-undated', '--dry-run', '--json',
    ], { cwd: dir, encoding: 'utf-8', timeout: 30_000, env: childEnv(dir) });
    check('start warning names a source that states no employment type', /include_unknown is false, and greenhouse states no employment type/.test(r.stderr || ''), (r.stderr || '').slice(-500));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

{
  const dir = mkdtempSync(join(tmpdir(), 'ats-full-employment-discard-'));
  try {
    const preload = prepare(dir, `${TITLE}employment_type_filter:\n  allow: [contract]\n`);
    const fp = filterFingerprints({ title_filter: { positive: ['director'] }, employment_type_filter: { allow: ['contract'] } });
    writeFileSync(join(dir, 'data', 'cache', 'ats-full-checkpoint.json'), JSON.stringify({
      version: 1, limit: 1, includeUndated: true, ats: ['ashby'], filters: fp,
      current: { name: 'ashby', resumeAt: 0, datasetLen: 99 },
      counters: { droppedEmploymentType: 9, droppedEmploymentTypeUnknown: 4 },
    }), 'utf-8');
    const r = run(dir, preload, ['--resume-if-compatible']);
    let out = {};
    try { out = JSON.parse(r.stdout); } catch { /* reported below */ }
    check('a discarded checkpoint does not leak its drop counts into the fresh sweep',
      r.status === 0 && /Starting a fresh sweep/.test(r.stderr || '')
        && out.postingsDroppedEmploymentType === 1 && (out.postingsDroppedEmploymentTypeUnknown ?? 0) === 0,
      `status=${r.status} d=${out.postingsDroppedEmploymentType} u=${out.postingsDroppedEmploymentTypeUnknown}\n${(r.stderr || '').slice(-400)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

{
  const dir = mkdtempSync(join(tmpdir(), 'ats-full-employment-stop-'));
  try {
    const base = prepare(dir, `${TITLE}employment_type_filter:\n  allow: [contract]\n  include_unknown: false\n`);
    writeFileSync(join(dir, 'data', 'cache', 'ats-companies', 'ashby.json'), JSON.stringify(['sandbox-co-0', 'sandbox-co-1']), 'utf-8');
    const stopper = join(dir, 'stopper.mjs');
    writeFileSync(stopper, `
import ${JSON.stringify(pathToFileURL(base).href)};
import provider from ${JSON.stringify(pathToFileURL(join(ROOT, 'providers', 'ashby.mjs')).href)};
const first = provider.fetch;
provider.fetch = async (entry) => {
  if (entry.name === 'sandbox-co-0') return first(entry);
  setImmediate(() => process.emit('SIGTERM'));
  return new Promise(() => {});
};
`, 'utf-8');
    const r = spawnSync(NODE, [
      '--import', pathToFileURL(stopper).href, join(ROOT, 'scan-ats-full.mjs'),
      '--ats', 'ashby', '--limit', '2', '--since', '7', '--include-undated', '--json',
    ], { cwd: dir, encoding: 'utf-8', timeout: 30_000, env: childEnv(dir) });
    let out = {};
    try { out = JSON.parse(r.stdout); } catch { /* reported below */ }
    check('an interrupted --json run reports the employment-type drops so far',
      out.stoppedEarly === true && out.postingsDroppedEmploymentType === 2 && out.postingsDroppedEmploymentTypeUnknown === 1,
      `status=${r.status} out=${JSON.stringify({ s: out.stoppedEarly, d: out.postingsDroppedEmploymentType, u: out.postingsDroppedEmploymentTypeUnknown })}\n${(r.stderr || '').slice(-400)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
