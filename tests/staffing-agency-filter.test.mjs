// tests/staffing-agency-filter.test.mjs — staffing_agency_filter (#8148).
//
// The unit half pins the parser and the matcher: an absent block is off, `flag`
// is the default, names match whole after folding (never by substring), hosts
// match the hostname or a subdomain, and a block that could never match is a
// config error. The end-to-end half runs scan.mjs against a fixture board and
// checks what reached pipeline.md, the summary line and the per-source table,
// and that validate-portals.mjs refuses the same shapes (one shared parser).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, mkdirSync } from 'fs';
import { tmpdir } from 'os';
import { join, dirname } from 'path';
import { spawnSync } from 'child_process';
import { fileURLToPath, pathToFileURL } from 'url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const lib = await import(pathToFileURL(join(ROOT, 'lib/staffing-agency-filter.mjs')).href);
const { buildStaffingAgencyFilter, parseStaffingAgencyFilterConfig, foldAgencyName, AGENCY_FLAG_NOTE } = lib;
const { validatePortalsConfig } = await import(pathToFileURL(join(ROOT, 'validate-portals.mjs')).href);

// ── parser ──────────────────────────────────────────────────────────
test('an absent block is off: nothing matches and there is no mode', () => {
  for (const block of [undefined, null]) {
    assert.equal(parseStaffingAgencyFilterConfig(block), null);
    const filter = buildStaffingAgencyFilter(block);
    assert.equal(filter({ company: 'Michael Page', url: 'https://www.michaelpage.com/x' }), null);
    assert.equal(filter.mode, null);
  }
});

test('mode defaults to flag, so a listed agency is noted and never dropped by default', () => {
  assert.equal(parseStaffingAgencyFilterConfig({ agencies: ['Michael Page'] }).mode, 'flag');
  assert.equal(parseStaffingAgencyFilterConfig({ agencies: ['Michael Page'], mode: 'skip' }).mode, 'skip');
});

test('a malformed block throws instead of filtering wrongly', () => {
  const bad = [
    [['Michael Page'], /must be an object/],
    ['Michael Page', /must be an object/],
    [{}, /non-empty `agencies` or `hosts`/],
    [{ agencies: [] }, /non-empty `agencies` or `hosts`/],
    [{ agencies: [], hosts: [] }, /non-empty `agencies` or `hosts`/],
    [{ agencies: 'Michael Page' }, /agencies must be a list/],
    [{ agencies: ['Michael Page', ''] }, /not a company name/],
    [{ agencies: ['---'] }, /not a company name/],
    [{ agencies: [42] }, /not a company name/],
    [{ hosts: 'michaelpage.com' }, /hosts must be a list/],
    [{ hosts: ['localhost'] }, /not a hostname/],
    [{ hosts: ['not a host'] }, /not a hostname/],
    [{ agencies: ['Michael Page'], mode: 'drop' }, /mode must be one of flag, skip/],
    [{ agencies: ['Michael Page'], mode: 1 }, /mode must be one of flag, skip/],
    [{ agencies: ['Michael Page'], agency: ['x'] }, /unknown key\(s\) "agency"/],
  ];
  for (const [block, re] of bad) {
    assert.throws(() => buildStaffingAgencyFilter(block), re, JSON.stringify(block));
  }
});

test('hosts are read as written: scheme, www and path are dropped, duplicates collapse', () => {
  const cfg = parseStaffingAgencyFilterConfig({
    hosts: ['MichaelPage.com', 'https://www.michaelpage.com/uk/jobs', 'michaelpage.com.', 'insightglobal.com'],
  });
  assert.deepEqual(cfg.hosts, ['michaelpage.com', 'www.michaelpage.com', 'insightglobal.com']);
});

// ── matcher ─────────────────────────────────────────────────────────
test('foldAgencyName ignores case, accents, punctuation and spacing', () => {
  assert.equal(foldAgencyName('  MORGAN   McKinley '), 'morgan mckinley');
  assert.equal(foldAgencyName('Michaël-Page,'), 'michael page');
  assert.equal(foldAgencyName(undefined), '');
});

test('a name matches the whole company name, never a substring of it', () => {
  const filter = buildStaffingAgencyFilter({ agencies: ['Apex Systems', 'Michael Page'] });
  assert.deepEqual(filter({ company: 'apex  SYSTEMS' }), { mode: 'flag', by: 'agency', value: 'Apex Systems' });
  assert.equal(filter({ company: 'Apex Systems International' }), null, 'a longer name is a different company');
  assert.equal(filter({ company: 'Apex' }), null);
  assert.equal(filter({ company: 'Page' }), null);
  assert.equal(filter({ company: '' }), null, 'a posting with no employer never matches a name');
  assert.equal(filter({}), null);
});

test('a host matches the hostname and its subdomains, not a lookalike', () => {
  const filter = buildStaffingAgencyFilter({ hosts: ['michaelpage.com'], mode: 'skip' });
  const hit = (url) => filter({ company: 'Acme', url });
  assert.deepEqual(hit('https://michaelpage.com/job/1'), { mode: 'skip', by: 'host', value: 'michaelpage.com' });
  assert.equal(hit('https://www.michaelpage.com/job/1')?.by, 'host');
  assert.equal(hit('https://UK.MichaelPage.com./job/1')?.by, 'host', 'case and a trailing dot are ignored');
  assert.equal(hit('https://evilmichaelpage.com/job/1'), null);
  assert.equal(hit('https://michaelpage.com.evil.example/job/1'), null);
  assert.equal(hit('https://careers.acme.example/job/1'), null);
  assert.equal(hit('not a url'), null);
  assert.equal(filter({ company: 'Acme' }), null, 'a posting with no URL has no host to match');
});

test('a name or a host is enough, and the name is checked first', () => {
  const filter = buildStaffingAgencyFilter({ agencies: ['Michael Page'], hosts: ['michaelpage.com'] });
  assert.equal(filter({ company: 'Michael Page', url: 'https://www.michaelpage.com/x' }).by, 'agency');
  assert.equal(filter({ company: 'Acme', url: 'https://www.michaelpage.com/x' }).by, 'host');
});

// ── validate-portals ────────────────────────────────────────────────
test('validate-portals reports the same shapes scan.mjs refuses, and accepts a valid block', async () => {
  const errorsFor = async (block) => (await validatePortalsConfig({ staffing_agency_filter: block }))
    .errors.filter((e) => e.path === 'staffing_agency_filter').map((e) => e.message);
  assert.deepEqual(await errorsFor({ agencies: ['Michael Page'], hosts: ['michaelpage.com'], mode: 'skip' }), []);
  for (const bad of [{}, { agencies: [] }, { agencies: ['Michael Page'], mode: 'drop' }, { hosts: ['x'] }, ['Michael Page']]) {
    const errors = await errorsFor(bad);
    assert.equal(errors.length, 1, JSON.stringify(bad));
    assert.throws(() => buildStaffingAgencyFilter(bad), (err) => err.message === errors[0], JSON.stringify(bad));
  }
});

test('the key is a known top-level key, so it is not flagged as a typo', async () => {
  const { warnings = [], errors = [] } = await validatePortalsConfig({ staffing_agency_filter: { agencies: ['Michael Page'] } });
  const all = JSON.stringify([...warnings, ...errors]);
  assert.doesNotMatch(all, /staffing_agency_filter.*(unknown|typo|did you mean)/i, all);
});

// ── End to end ──────────────────────────────────────────────────────
// CAREER_OPS_TRACKER is here too: scan.mjs reads the tracker through it (resolveTrackerPath),
// so one exported in the developer's shell would make these scans dedup against their real data.
// So is CAREER_OPS_AGGREGATOR_DOMAINS: scan.mjs reads it for AGGREGATOR_DOMAINS_PATH, so a
// developer's own aggregator list could add reasons to, or drop, the fixture's postings.
const SCANNER_PATH_VARS = ['CAREER_OPS_PORTALS', 'CAREER_OPS_PROFILE', 'CAREER_OPS_PIPELINE', 'CAREER_OPS_SCAN_HISTORY', 'CAREER_OPS_TRACKER', 'CAREER_OPS_AGGREGATOR_DOMAINS', 'CAREER_OPS_ROOT', 'CAREER_OPS_DATA_DIR'];

const FILTER = (mode) => `staffing_agency_filter:
${mode ? `  mode: ${mode}\n` : ''}  agencies: [Michael Page, Morgan McKinley, Apex Systems]
  hosts: [michaelpage.com]
`;

function runScan(filterBlock) {
  const dir = mkdtempSync(join(tmpdir(), 'scan-staffing-agency-'));
  try {
    mkdirSync(join(dir, 'data'), { recursive: true });
    mkdirSync(join(dir, 'config'), { recursive: true });
    writeFileSync(join(dir, 'data', 'applications.md'), `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
`);
    writeFileSync(join(dir, 'data', 'pipeline.md'), '# Pipeline\n\n');
    writeFileSync(join(dir, 'config', 'profile.yml'), 'location:\n  country: Germany\n');
    const portals = join(dir, 'portals.yml');
    writeFileSync(portals, `title_filter:
  positive:
    - "Engineer"
${filterBlock}tracked_companies:
  - name: Fixture Labs
    careers_url: https://example.invalid/jobs
    parser:
      command: node
      script: tests/fixtures/staffing-agency-board.mjs
`);
    const childEnv = { ...process.env };
    for (const name of SCANNER_PATH_VARS) delete childEnv[name];
    const r = spawnSync(process.execPath, [join(ROOT, 'scan.mjs')], {
      cwd: dir,
      env: { ...childEnv, CAREER_OPS_ROOT: dir, CAREER_OPS_PORTALS: portals },
      encoding: 'utf-8',
      timeout: 60_000,
    });
    const pipelinePath = join(dir, 'data', 'pipeline.md');
    const rows = existsSync(pipelinePath)
      ? readFileSync(pipelinePath, 'utf-8').split('\n').filter((l) => /^- \[[ x]\]\s+https:\/\//.test(l))
      : [];
    // slug -> the note: segment ('' when the line carries none)
    const bySlug = Object.fromEntries(rows.map((l) => [
      l.match(/\/jobs\/(\w+)/)?.[1],
      l.match(/\| note: (.*)$/)?.[1] ?? '',
    ]));
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, bySlug };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const totalRow = (stdout) => {
  const m = stdout.match(/^\s+Total((?:\s+\d+){8})\s*$/m);
  if (!m) return undefined;
  const [fetched, source, title, location, age, other, seen, added] = m[1].trim().split(/\s+/).map(Number);
  return { fetched, source, title, location, age, other, seen, added };
};

test('scan without the block: every posting is added, no agency line, no note added', () => {
  const { status, stdout, stderr, bySlug } = runScan('');
  assert.equal(status, 0, stderr);
  assert.deepEqual(Object.keys(bySlug).sort(), ['five', 'four', 'one', 'three', 'two']);
  assert.doesNotMatch(stdout, /staffing agency/i);
  assert.equal(bySlug.one, 'curated', 'the provider\'s own note is untouched');
  assert.equal(bySlug.two, '');
});

test('scan in the default (flag) mode keeps every posting and notes the listed agencies', () => {
  const { status, stdout, stderr, bySlug } = runScan(FILTER(''));
  assert.equal(status, 0, stderr);
  assert.deepEqual(Object.keys(bySlug).sort(), ['five', 'four', 'one', 'three', 'two'], 'flag never drops a posting');
  assert.equal(bySlug.one, `curated; ${AGENCY_FLAG_NOTE}`, 'the note is added after the one already there');
  assert.equal(bySlug.two, AGENCY_FLAG_NOTE, 'listed by host');
  assert.equal(bySlug.five, AGENCY_FLAG_NOTE, 'listed by name, case and spacing folded');
  assert.equal(bySlug.three, '', 'Apex Systems International is not Apex Systems');
  assert.equal(bySlug.four, '');
  assert.match(stdout, /Flagged as staffing agency: 3 kept/);
});

test('scan in skip mode drops the listed postings, counts them, and the per-source row adds up', () => {
  const { status, stdout, stderr, bySlug } = runScan(FILTER('skip'));
  assert.equal(status, 0, stderr);
  assert.deepEqual(Object.keys(bySlug).sort(), ['four', 'three']);
  assert.equal(bySlug.three, '');
  assert.match(stdout, /Filtered by staffing agency:\s+3 removed/);
  const total = totalRow(stdout);
  assert.ok(total, stdout);
  assert.equal(total.other, 3, 'the dropped postings are counted under other');
  assert.equal(total.fetched, total.source + total.title + total.location + total.age + total.other + total.seen + total.added);
});

test('a typo in the block exits 1 before adding anything', () => {
  const { status, stderr, bySlug } = runScan('staffing_agency_filter:\n  mode: drop\n  agencies: [Michael Page]\n');
  assert.equal(status, 1);
  assert.match(stderr, /^Error: staffing_agency_filter\.mode must be one of flag, skip/m);
  assert.deepEqual(bySlug, {});
});
