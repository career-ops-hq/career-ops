// A posting the salary, workplace, or employment-type filter drops never costs a
// detail-page read. Runs the real scan.mjs over one builtin board whose fetch is
// a fixture and whose enrichDate records each call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { ROOT, NODE } from './helpers.mjs';

const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('CAREER_OPS_')));

function scan(filterYaml, jobs, enrichBody = 'job.postedAt = Date.now();') {
  const dir = mkdtempSync(join(tmpdir(), 'enrich-after-filters-'));
  try {
    mkdirSync(join(dir, 'data'), { recursive: true });
    const portals = join(dir, 'portals.yml');
    writeFileSync(portals, [
      'title_filter:', '  positive: [Engineer]',
      ...filterYaml,
      'job_boards:', '  - name: Built In', '    provider: builtin', '    builtin:', '      queries: ["engineer"]', '    enabled: true', '',
    ].join('\n'));
    writeFileSync(join(dir, 'jobs.json'), JSON.stringify(jobs));
    const profile = join(dir, 'profile.yml');
    writeFileSync(profile, '');
    const preload = join(dir, 'preload.mjs');
    writeFileSync(preload, [
      "import { readFileSync, appendFileSync } from 'node:fs';",
      `import provider from ${JSON.stringify(pathToFileURL(join(ROOT, 'providers', 'builtin.mjs')).href)};`,
      "const jobs = JSON.parse(readFileSync(new URL('./jobs.json', import.meta.url), 'utf-8'));",
      'provider.fetch = async () => jobs.map((j) => ({ ...j }));',
      "provider.enrichDate = async (job) => { appendFileSync(new URL('./enriched.log', import.meta.url), job.url + '\\n'); " + enrichBody + " };",
      "globalThis.fetch = async () => { throw new Error('Unexpected network request'); };",
      '',
    ].join('\n'));
    const r = spawnSync(NODE, ['--import', pathToFileURL(preload).href, join(ROOT, 'scan.mjs')], {
      cwd: dir, encoding: 'utf-8', timeout: 30000,
      env: { ...cleanEnv(), CAREER_OPS_ROOT: dir, CAREER_OPS_DATA_DIR: '', CAREER_OPS_PORTALS: portals, CAREER_OPS_PROFILE: profile, CAREER_OPS_PIPELINE: '', CAREER_OPS_SCAN_HISTORY: '' },
    });
    const log = join(dir, 'enriched.log');
    const enriched = existsSync(log) ? readFileSync(log, 'utf-8').split('\n').filter(Boolean) : [];
    return { status: r.status, stderr: r.stderr + r.stdout, enriched };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const job = (n, extra = {}) => ({ title: 'Engineer', url: `https://builtin.com/job/role/${n}`, company: `Acme ${n}`, location: 'Remote', description: 'x', ...extra });

test('a posting the workplace filter drops is never read for its date', () => {
  const jobs = [job(1, { workplaceType: 'remote' }), job(2, { workplaceType: 'onsite' })];
  const r = scan(['workplace_filter:', '  allow: [remote]', '  include_unknown: false'], jobs);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.deepEqual(r.enriched, [jobs[0].url]);
});

test('a posting the employment-type filter drops is never read for its date', () => {
  const jobs = [job(1, { employmentType: 'full_time' }), job(2, { employmentType: 'contract' })];
  const r = scan(['employment_type_filter:', '  allow: [full_time]', '  include_unknown: false'], jobs);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.deepEqual(r.enriched, [jobs[0].url]);
});

test('inverse: with no such filter, every kept posting is read', () => {
  const jobs = [job(1, { workplaceType: 'remote' }), job(2, { workplaceType: 'onsite' })];
  const r = scan([], jobs);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.deepEqual(r.enriched.sort(), jobs.map((j) => j.url).sort());
});

test('a location the detail page reveals is filtered like one from the list', () => {
  const jobs = [job(1, { location: '' }), job(2, { location: '' })];
  const r = scan(['location_filter:', '  block: [Canada]'], jobs,
    "job.location = job.url.endsWith('/1') ? 'Toronto, Canada' : 'Chicago, IL'; job.postedAt = Date.now();");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.enriched.sort(), jobs.map((j) => j.url).sort());
  assert.match(r.stderr, /Filtered by location:\s+1 removed/);
});

test('a board whose detail reads keep failing stops being read after three misses', () => {
  const jobs = [1, 2, 3, 4, 5, 6].map((n) => job(n));
  const r = scan([], jobs, 'void 0;');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.enriched.length, 3);
});
