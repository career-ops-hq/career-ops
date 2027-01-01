// tests/scan-visa-location-pass.test.mjs — visa_filter.location_pass.
//
// With require_mention: true, a job passes only when its JD advertises
// sponsorship. location_pass lets a job through on its structured location
// instead, for places where the candidate needs no sponsorship: an Ontario
// posting whose JD never names the city or sponsorship was dropped although
// its location read "Oakville, Ontario - Canada". A negative keyword in the
// JD still rejects.
import { pass, fail, ROOT, NODE } from './helpers.mjs';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, mkdirSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { execFileSync } from 'child_process';
import { pathToFileURL } from 'url';

console.log('\nscan.mjs — visa_filter.location_pass');

const { buildVisaFilter } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);
const { validatePortalsConfig } = await import(pathToFileURL(join(ROOT, 'validate-portals.mjs')).href);

const ontario = ['ontario', 'toronto', 'ottawa', 'waterloo'];
const strict = buildVisaFilter({ enabled: true, require_mention: true, location_pass: ontario });
const plainJd = 'Lead the team that builds our fleet data platform.';
const refusingJd = 'Build our APIs. We are unable to sponsor visas for this role.';
const sponsoringJd = 'Run our clusters; we offer visa sponsorship.';

// ── Unit ────────────────────────────────────────────────────────────
{
  const cases = [
    ['location match, JD silent', plainJd, 'Oakville, Ontario - Canada', true],
    ['location match, no JD', '', 'Toronto, Canada', true],
    ['location match, JD refuses', refusingJd, 'Toronto, Canada', false],
    ['no location match, JD silent', plainJd, 'Austin, TX', false],
    ['no location match, JD sponsors', sponsoringJd, 'Berlin, Germany', true],
    ['no location given', plainJd, undefined, false],
    ['non-string location', plainJd, 42, false],
    ['whitespace location', plainJd, '   ', false],
    ['word boundary: "ontario" inside a longer word', plainJd, 'Ontarioville, CA', false],
    ['case-insensitive', plainJd, 'OTTAWA, CANADA', true],
    ['whitespace folded', plainJd, 'Waterloo, Canada', true],
  ];
  const wrong = cases.filter(([, jd, loc, want]) => strict(jd, loc) !== want);
  if (wrong.length === 0) pass('location_pass admits matching locations under require_mention, and a negative keyword still rejects');
  else fail(`location_pass wrong for: ${wrong.map(([name]) => name).join('; ')}`);
}

{
  const codes = buildVisaFilter({ enabled: true, require_mention: true, location_pass: ['ON'] });
  if (codes(plainJd, 'Toronto, ON') && !codes(plainJd, 'Remote on site visits'))
    pass('a two-letter uppercase entry matches the code by case, as location_filter does');
  else fail(`uppercase code: Toronto, ON=${codes(plainJd, 'Toronto, ON')} lowercase on=${codes(plainJd, 'Remote on site visits')}`);
}

{
  const without = buildVisaFilter({ enabled: true, require_mention: true });
  const empty = buildVisaFilter({ enabled: true, require_mention: true, location_pass: [] });
  if (!without(plainJd, 'Toronto, Canada') && !empty(plainJd, 'Toronto, Canada') && !without('', 'Toronto, Canada'))
    pass('without location_pass, require_mention ignores the location');
  else fail('require_mention without location_pass should not read the location');
}

{
  const lenient = buildVisaFilter({ enabled: true, location_pass: ontario });
  if (lenient(plainJd, 'Austin, TX') && !lenient(refusingJd, 'Toronto, Canada'))
    pass('without require_mention, location_pass changes nothing: unstated passes, a refusal rejects');
  else fail('location_pass should not change require_mention: false');
}

{
  const off = buildVisaFilter({ enabled: false, require_mention: true, location_pass: ontario });
  if (off(refusingJd, 'Austin, TX')) pass('a disabled visa_filter ignores location_pass');
  else fail('disabled visa_filter should pass every job');
}

{
  const bare = buildVisaFilter({ enabled: true, require_mention: true, location_pass: 'Toronto' });
  if (bare(plainJd, 'Toronto, Canada')) pass('a bare-string location_pass is read as a one-item list');
  else fail('a bare-string location_pass should work');
}

// ── validate-portals ────────────────────────────────────────────────
{
  const { errors } = await validatePortalsConfig({ visa_filter: { enabled: true, require_mention: true, location_pass: ['toronto', ''] } });
  const { errors: ok } = await validatePortalsConfig({ visa_filter: { enabled: true, require_mention: true, location_pass: ontario } });
  const hit = errors.some(e => JSON.stringify(e).includes('visa_filter.location_pass'));
  const clean = !ok.some(e => JSON.stringify(e).includes('visa_filter'));
  if (hit && clean) pass('validate-portals rejects an empty location_pass keyword and accepts a valid list');
  else fail(`validate-portals location_pass: errors=${JSON.stringify(errors)} ok=${JSON.stringify(ok)}`);
}

// ── End to end ──────────────────────────────────────────────────────
const SCANNER_PATH_VARS = [
  'CAREER_OPS_PORTALS',
  'CAREER_OPS_PROFILE',
  'CAREER_OPS_PIPELINE',
  'CAREER_OPS_SCAN_HISTORY',
  'CAREER_OPS_ROOT',
  'CAREER_OPS_DATA_DIR',
];

function runScan(visaFilter) {
  const dir = mkdtempSync(join(tmpdir(), 'scan-visa-locpass-'));
  try {
    mkdirSync(join(dir, 'data'), { recursive: true });
    mkdirSync(join(dir, 'config'), { recursive: true });
    writeFileSync(join(dir, 'data', 'applications.md'), `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
`);
    writeFileSync(join(dir, 'data', 'pipeline.md'), '# Pipeline\n\n');
    writeFileSync(join(dir, 'config', 'profile.yml'), 'location:\n  country: Canada\n');
    const portals = join(dir, 'portals.yml');
    writeFileSync(portals, `title_filter:
  positive:
    - "Software Engineer"
${visaFilter}tracked_companies:
  - name: Fixture Telematics
    careers_url: https://example.invalid/jobs
    parser:
      command: node
      script: tests/fixtures/visa-location-pass-board.mjs
`);
    const childEnv = { ...process.env };
    for (const name of SCANNER_PATH_VARS) delete childEnv[name];
    const stdout = execFileSync(NODE, [join(ROOT, 'scan.mjs')], {
      cwd: dir,
      env: { ...childEnv, CAREER_OPS_ROOT: dir, CAREER_OPS_PORTALS: portals },
      encoding: 'utf-8',
      timeout: 60_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const p = join(dir, 'data', 'pipeline.md');
    const ids = existsSync(p)
      ? readFileSync(p, 'utf-8').split('\n')
        .map(l => l.match(/^- \[[ x]\]\s+https:\/\/boards\.example\.com\/fixture\/(\d+)/)?.[1])
        .filter(Boolean)
        .sort()
      : [];
    return { stdout, ids };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const counter = (stdout, label) => stdout.match(new RegExp(`Filtered by ${label}:\\s+(\\d+) removed`))?.[1];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

{
  const { stdout, ids } = runScan('visa_filter:\n  enabled: true\n  require_mention: true\n');
  if (same(ids, ['3003'])) pass('require_mention alone keeps only the posting that offers sponsorship');
  else fail(`expected [3003] in the pipeline, got ${JSON.stringify(ids)}\n${stdout}`);
}

{
  const { stdout, ids } = runScan('visa_filter:\n  enabled: true\n  require_mention: true\n  location_pass:\n    - "ontario"\n    - "toronto"\n');
  if (same(ids, ['3001', '3003'])) pass('location_pass adds the Ontario posting whose JD never mentions sponsorship; the Ontario refusal stays out');
  else fail(`expected [3001, 3003] in the pipeline, got ${JSON.stringify(ids)}\n${stdout}`);
  if (counter(stdout, 'visa') === '2') pass('the run counts the refusal and the out-of-region silent posting under visa');
  else fail(`expected "Filtered by visa: 2 removed"\n${stdout}`);
}
