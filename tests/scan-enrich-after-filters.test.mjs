// A posting the salary, workplace, or employment-type filter drops never costs a
// detail-page read. Runs the real scan.mjs over one builtin board whose fetch is
// a fixture and whose enrichDate records each call. A fixture job can carry
// `pageLocation` (the place its page names, or a list with one per read; as on
// iCIMS it only fills an empty location) or `pageFails` (its page never loads).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { ROOT, NODE } from './helpers.mjs';

const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('CAREER_OPS_')));

// One scan per entry of `laterFilters` follows in the same folder; `reads` counts each scan's page reads.
// `brokenParser` scans one iCIMS company through a local parser that always fails.
function scan(filterYaml, jobs, laterFilters = [], { brokenParser = false, args = [], firstSeen = '', jd = '' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'enrich-after-filters-'));
  try {
    mkdirSync(join(dir, 'data'), { recursive: true });
    const portals = join(dir, 'portals.yml');
    const writePortals = (filters) => writeFileSync(portals, [
      'title_filter:', '  positive: [Engineer]',
      ...filters,
      ...(brokenParser
        ? ['tracked_companies:', '  - name: Acme', '    careers_url: https://careers-acme.icims.com', '    parser:', '      command: node', '      script: local/broken.mjs', '    enabled: true']
        : ['job_boards:', '  - name: Built In', '    provider: builtin', '    builtin:', '      queries: ["engineer"]', '    enabled: true']),
      '',
    ].join('\n'));
    writeFileSync(join(dir, 'jobs.json'), JSON.stringify(jobs));
    if (brokenParser) {
      mkdirSync(join(dir, 'local'));
      writeFileSync(join(dir, 'local', 'broken.mjs'), "throw new Error('broken');\n");
    }
    const profile = join(dir, 'profile.yml');
    writeFileSync(profile, '');
    const preload = join(dir, 'preload.mjs');
    writeFileSync(preload, [
      "import { readFileSync, appendFileSync } from 'node:fs';",
      `import icims from ${JSON.stringify(pathToFileURL(join(ROOT, 'providers', 'icims.mjs')).href)};`,
      `import provider from ${JSON.stringify(pathToFileURL(join(ROOT, 'providers', brokenParser ? 'icims.mjs' : 'builtin.mjs')).href)};`,
      "const jobs = JSON.parse(readFileSync(new URL('./jobs.json', import.meta.url), 'utf-8'));",
      'provider.locationCountryCodes = icims.locationCountryCodes;',
      'const scanNo = Number(process.env.TEST_SCAN_NO); provider.fetch = async () => jobs.map((j) => ({ ...j, location: Array.isArray(j.location) ? j.location[Math.min(scanNo, j.location.length) - 1] : j.location }));',
      "provider.enrichDate = async (job) => { appendFileSync(new URL('./enriched.log', import.meta.url), job.url + '\\n'); if (job.pageFails || scanNo >= job.pageFailsFrom) throw new Error('timeout'); const place = [].concat(job.pageLocation ?? []); const reads = readFileSync(new URL('./enriched.log', import.meta.url), 'utf-8').split('\\n').filter((u) => u === job.url).length; if (place.length && (!job.location || job.location === 'N/A')) job.location = place[Math.min(reads, place.length) - 1]; if (job.location) job.locationCountryCodes = icims.locationCountryCodes(job.location); job.postedAt = job.pagePosted ? Date.parse(job.pagePosted) : Date.now(); };",
      `globalThis.fetch = async () => { if (${JSON.stringify(jd)}) return new Response(${JSON.stringify(jd)}, { headers: { 'content-type': 'application/json' } }); throw new Error('Unexpected network request'); };`,
      '',
    ].join('\n'));
    let scanNo = 0;
    const run = () => spawnSync(NODE, ['--import', pathToFileURL(preload).href, join(ROOT, 'scan.mjs'), ...(args[scanNo] ?? [])], {
      cwd: dir, encoding: 'utf-8', timeout: 30000,
      env: { ...cleanEnv(), CAREER_OPS_ROOT: dir, CAREER_OPS_DATA_DIR: '', CAREER_OPS_PORTALS: portals, CAREER_OPS_PROFILE: profile, CAREER_OPS_PIPELINE: '', CAREER_OPS_SCAN_HISTORY: '', TEST_SCAN_NO: String(++scanNo) },
    });
    const log = join(dir, 'enriched.log');
    const readLog = () => (existsSync(log) ? readFileSync(log, 'utf-8').split('\n').filter(Boolean) : []);
    let r;
    const reads = [];
    for (const filters of [filterYaml, ...laterFilters]) {
      writePortals(filters);
      const before = readLog().length;
      r = run();
      if (r.status !== 0) break;
      reads.push(readLog().length - before);
      // Backdates the rows, so a later scan knows the posting is old.
      const file = join(dir, 'data', 'scan-history.tsv');
      if (firstSeen && existsSync(file)) writeFileSync(file, readFileSync(file, 'utf-8').replace(/\t\d{4}-\d{2}-\d{2}\t/g, `\t${firstSeen}\t`));
    }
    const enriched = readLog();
    const read = (name) => (existsSync(join(dir, 'data', name)) ? readFileSync(join(dir, 'data', name), 'utf-8') : '');
    return { status: r.status, stderr: r.stderr + r.stdout, enriched, reads, pipeline: read('pipeline.md'), history: read('scan-history.tsv') };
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

test('a blocked country found on the page drops the posting', () => {
  const jobs = [job(1, { location: '', pageLocation: 'Toronto, ON, Canada' }), job(2, { location: '', pageLocation: 'Austin, TX, United States' }), job(3, { location: '' })];
  const r = scan(['location_filter:', '  block: [Canada]'], jobs);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.enriched.length, 3);
  assert.doesNotMatch(r.pipeline, /Canada|role\/1\b/);
  assert.match(r.pipeline, /role\/2\b.*Austin/);
  assert.match(r.pipeline, /role\/3\b/, 'a page that names no place keeps the posting');
  assert.match(r.history, /role\/1\b.*skipped_location/);
});

test('a board whose pages keep failing is read three times, and its postings are kept', () => {
  const jobs = Array.from({ length: 6 }, (_, i) => job(i + 1, { pageFails: true }));
  const r = scan([], jobs);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.enriched.length, 3);
  assert.equal(r.pipeline.match(/^- \[ \] /gm)?.length, 6);
});

test('a posting dropped for the place on its page is not read again until the filter allows it', () => {
  const blockCanada = ['location_filter:', '  block: [Canada]'];
  const r = scan(blockCanada, [job(1, { location: '', pageLocation: 'Toronto, ON, Canada' })], [blockCanada, ['location_filter:', '  block: [Germany]']]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.reads, [1, 0, 1]);
  assert.match(r.pipeline, /role\/1\b.*Toronto/);
});

test('a posting that moved is filtered and stored by the place its page names now', () => {
  const [blockCanada, blockFrance] = ['Canada', 'France'].map((c) => ['location_filter:', `  block: [${c}]`]);
  const moved = scan(blockCanada, [job(1, { location: '', pageLocation: ['Toronto, ON, Canada', 'Berlin, Germany'] })], [blockFrance]);
  assert.match(moved.pipeline, /role\/1\b.*Berlin/);
  // The new place replaces the old one: the third scan needs no read, and blocking Canada again allows Paris.
  const movedToBlocked = scan(blockCanada, [job(1, { location: '', pageLocation: ['Toronto, ON, Canada', 'Paris, France'] })], [blockFrance, blockFrance, blockCanada]);
  assert.equal(movedToBlocked.status, 0, movedToBlocked.stderr);
  assert.deepEqual(movedToBlocked.reads, [1, 1, 0, 1]);
  assert.equal(movedToBlocked.history.match(/role\/1\b.*skipped_location/g)?.length, 2);
  assert.match(movedToBlocked.pipeline, /role\/1\b.*Paris/);
});

test('a place learned after a rejection without one is stored, so the page is read once', () => {
  const strict = ['location_filter:', '  allow: [Germany]', '  strict: true'];
  const blockCanada = ['location_filter:', '  block: [Canada]'];
  const r = scan(strict, [job(1, { location: '', pageLocation: 'Toronto, ON, Canada' })], [blockCanada, blockCanada]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.reads, [0, 1, 0]);
  assert.doesNotMatch(r.pipeline, /role\/1\b/);
});

test('a page that names no place now leaves the location empty, not the remembered one', () => {
  const [blockCanada, blockFrance] = ['Canada', 'France'].map((c) => ['location_filter:', `  block: [${c}]`]);
  const r = scan(blockCanada, [job(1, { location: '', pageLocation: ['Toronto, ON, Canada', ''] })], [blockFrance]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.pipeline, /role\/1\b/);
  assert.doesNotMatch(r.pipeline, /Toronto/);
});

const block = (country) => ['location_filter:', `  block: [${country}]`];
const historyRows = (r, status) => (r.history.match(new RegExp(`^.*\\t${status}(?:\\t|$)`, 'gm')) ?? []).length;

test('an allowed posting that is too old is recorded once, not on every scan', () => {
  const old = ['max_posting_age_days: 30'];
  const r = scan(old, [job(1, { location: '', pageLocation: 'Austin, TX, United States', pagePosted: '2026-01-15' })], [old, old]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(historyRows(r, 'skipped_age'), 1, r.history);
});

test('"N/A" in the list counts as no location', () => {
  const r = scan(block('Canada'), [job(1, { location: 'N/A', pageLocation: 'Toronto, ON, Canada' })], [block('Canada'), block('Canada')]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.reads, [1, 0, 0]);
  assert.equal(historyRows(r, 'skipped_location'), 1);
});

test('a strict filter judges the page that names no place, not the remembered one', () => {
  const strict = ['location_filter:', '  allow: [Canada, Remote]', '  strict: true'];
  const r = scan(block('Canada'), [job(1, { location: '', pageLocation: ['Toronto, ON, Canada', ''] })], [strict]);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.pipeline, /role\/1\b/);
});

test('a posting listed twice in one scan is read once', () => {
  const twice = job(1, { location: '', pageLocation: 'Toronto, ON, Canada' });
  const r = scan(block('Canada'), [twice, twice]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.reads, [1]);
  assert.equal(historyRows(r, 'skipped_location'), 1);
});

test('a place is remembered for a board reached after its local parser failed', () => {
  const r = scan(block('Canada'), [job(1, { location: '', pageLocation: 'Toronto, ON, Canada' })], [block('Canada'), block('Canada')], { brokenParser: true });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /local parser failed, used API fallback/);
  assert.deepEqual(r.reads, [1, 0, 0]);
  assert.equal(historyRows(r, 'skipped_location'), 1);
});

test('a place the list names replaces the remembered one', () => {
  // Toronto from the page, then the list says Paris, then the list is empty again.
  const r = scan(block('Canada'), [job(1, { location: ['', 'Paris, France', ''], pageLocation: ['Toronto, ON, Canada', 'Paris, France'] })], [block('France'), block('Canada')]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.reads, [1, 0, 1]);
  assert.match(r.pipeline, /role\/1\b.*Paris/);
});

test('a new place is remembered when another filter drops the posting', () => {
  const content = ['content_filter:', '  negative: [x]'];
  const moved = [job(1, { location: '', pageLocation: ['Toronto, ON, Canada', 'Paris, France'] })];
  const r = scan(block('Canada'), moved, [content, content, block('Canada')]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(historyRows(r, 'skipped_content'), 1, r.history);
  assert.match(r.pipeline, /role\/1\b.*Paris/);
  // The age filter keeps its own row, with the new place, once.
  const old = ['max_posting_age_days: 30'];
  const aged = scan(block('Canada'), [{ ...moved[0], pagePosted: '2026-01-15' }], [old, old, block('Canada')]);
  assert.equal(aged.status, 0, aged.stderr);
  assert.equal(historyRows(aged, 'skipped_age'), 1, aged.history);
  assert.match(aged.pipeline, /role\/1\b.*Paris/);
  // So does a date window from the command line.
  const since = ['--since', '7'];
  const window = scan(block('Canada'), [{ ...moved[0], pagePosted: '2026-01-15' }], [[], [], block('Canada')], { args: [[], since, since] });
  assert.equal(window.status, 0, window.stderr);
  assert.equal(historyRows(window, 'skipped_age'), 1, window.history);
  assert.match(window.pipeline, /role\/1\b.*Paris/);
});

test('a place with odd spacing is recorded once', () => {
  const r = scan(block('Canada'), [job(1, { location: '  Toronto,   ON,\tCanada ' })], [block('Canada'), block('Canada')]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(historyRows(r, 'skipped_location'), 1, r.history);
});

test('a place the list named is kept when the workplace filter drops the posting', () => {
  const onsiteOut = ['workplace_filter:', '  allow: [remote]', '  include_unknown: false'];
  const r = scan(block('Canada'), [job(1, { location: ['', 'Paris, France', ''], pageLocation: ['Toronto, ON, Canada', 'Paris, France'], workplaceType: 'onsite' })], [onsiteOut, block('Canada')]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(historyRows(r, 'skipped_workplace'), 1, r.history);
  assert.deepEqual(r.reads, [1, 0, 1]);
  assert.match(r.pipeline, /role\/1\b.*Paris/);
});

test('a country name in location_filter matches one of several places', () => {
  const r = scan(['location_filter:', '  allow: [Germany]'], [job(1, { location: '', pageLocation: 'Berlin, BE, DE; Austin, TX, United States' }), job(2, { location: '', pageLocation: 'Paris, France' })]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.pipeline, /role\/1\b.*Berlin/);
  assert.doesNotMatch(r.pipeline, /role\/2\b/);
});

test('a country name in location_filter matches the code a detail page gave', () => {
  const r = scan(['location_filter:', '  allow: [Turkey, Israel]'], [job(1, { location: '', pageLocation: 'Ankara, TR' }), job(2, { location: '', pageLocation: 'Haifa, IL' }), job(3, { location: '', pageLocation: 'Paris, France' })]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.pipeline, /role\/1\b/);
  assert.match(r.pipeline, /role\/2\b/);
  assert.doesNotMatch(r.pipeline, /role\/3\b/);
});

test('visa_filter.location_pass reads the country code of the page', () => {
  const r = scan(['visa_filter:', '  enabled: true', '  require_mention: true', '  location_pass: [Germany]'], [job(1, { location: '', pageLocation: 'Berlin, BE, DE' }), job(2, { location: '', pageLocation: 'Paris, France' })]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.pipeline, /role\/1\b/);
  assert.doesNotMatch(r.pipeline, /role\/2\b/);
});

test('a country name in location_filter matches a remembered place', () => {
  const allow = (country) => ['location_filter:', `  allow: [${country}]`];
  const r = scan(allow('France'), [job(1, { location: '', pageLocation: 'Berlin, BE, DE' })], [allow('France'), allow('Germany')]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.reads, [1, 0, 1]);
  assert.match(r.pipeline, /role\/1\b.*Berlin/);
});

test("a two-letter entry does not read another provider's country field", async () => {
  const { buildLocationFilter } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);
  const usStates = buildLocationFilter({ always_allow: ['Chicago', 'IL'], block: ['Israel'] });
  assert.equal(usStates('Tel Aviv, Israel', '', 'Engineer', { country: 'IL' }), false);
  assert.equal(buildLocationFilter({ block: ['CA'] })('Toronto, Ontario', '', 'Engineer', { country: 'CA' }), true);
});

test('a remembered place that may be a US state does not keep the page from being read', () => {
  const block = (country) => ['location_filter:', `  block: [${country}]`];
  // Scan 1 drops Delaware by its city. Scan 2 blocks Germany, which "DE" could also be.
  const r = scan(block('Wilmington'), [job(1, { location: '', pageLocation: ['Wilmington, DE', 'Wilmington, DE, United States'] })], [block('Germany')]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.reads, [1, 1]);
  assert.match(r.pipeline, /role\/1\b.*United States/);
});

test('a remembered place is dropped once the page names none', () => {
  const content = ['content_filter:', '  positive: [Rust]'];
  // Scan 1 learns Toronto. In scan 2 the page has no place and the content filter drops the posting.
  const r = scan(block('Canada'), [job(1, { location: '', pageLocation: ['Toronto, ON, Canada', '', ''], description: 'We write Go here.' })], [content, block('Canada')]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.reads, [1, 1, 1], r.history);
  assert.match(r.pipeline, /role\/1\b/);
});

test('a place the page no longer names adds one row, not one on every scan', () => {
  const strict = ['location_filter:', '  allow: [Canada]', '  strict: true'];
  const r = scan(block('Canada'), [job(1, { location: '', pageLocation: ['Toronto, ON, Canada', '', '', ''] })], [strict, strict, strict]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(historyRows(r, 'skipped_location'), 2, r.history);
});

test('a page that could not be read does not clear the remembered place', () => {
  // Scan 2 allows Toronto, fails to read the page and drops the posting for its age, known from history.
  const old = '2026-01-01';
  const r = scan(block('Canada'), [job(1, { location: ['', 'N/A', 'N/A'], pageLocation: 'Toronto, ON, Canada', pageFailsFrom: 2 })],
    [['max_posting_age_days: 30'], block('Canada')], { firstSeen: old });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(historyRows(r, 'skipped_age'), 1, r.history);
  assert.deepEqual(r.reads, [1, 1, 0], r.history);
  assert.doesNotMatch(r.pipeline, /role\/1\b/);
});

test('the experience filter keeps the remembered place current, even with a row of its own', () => {
  const years = ['experience_filter:', '  enabled: true', '  action: drop', '  years: 2'];
  const url = 'https://boards.greenhouse.io/acme/jobs/1234567';
  const jd = JSON.stringify({ id: 1234567, title: 'Engineer', absolute_url: url, location: { name: '' }, content: `<p>${'We build tools for teams. '.repeat(20)}</p><p>Requirements: minimum of 9 years of experience.</p>` });
  // Scan 1: Toronto, dropped for the years. Scan 2: Berlin. Scan 3: no place. Scan 4 blocks Germany.
  const r = scan(years, [job(1, { url, location: '', pageLocation: ['Toronto, ON, Canada', 'Berlin, BE, DE', '', ''] })], [years, years, years, block('Germany')], { jd });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(historyRows(r, 'skipped_experience'), 3, r.history);
  assert.deepEqual(r.reads, [1, 1, 1, 1, 1]);
  assert.match(r.pipeline, /jobs\/1234567\b/);
});

test('a learned place never repeats a row that counts as seen', async () => {
  const { appendToScanHistory } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);
  const dir = mkdtempSync(join(tmpdir(), 'learned-row-'));
  try {
    const historyPath = join(dir, 'scan-history.tsv');
    const offer = { ...job(1), source: 'x', placeLearned: true };
    for (const status of ['added', 'added', 'skipped_experience', 'skipped_experience']) await appendToScanHistory([offer], '2026-01-01', status, { historyPath, historyPolicy: {} });
    const rows = readFileSync(historyPath, 'utf-8').trim().split('\n').slice(1).map((line) => line.split('\t')[5]);
    assert.deepEqual(rows, ['added', 'skipped_experience', 'skipped_experience']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
