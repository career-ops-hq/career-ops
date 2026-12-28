// tests/scan-ignored-settings.test.mjs — #8786. The scan paths share one
// portals.yml but not one reader, and a key the running path never reads used
// to be dropped without a word: the run reported success having ignored it, and
// the same file gave different results depending on which path ran. Each path
// now names the keys it ignores, and the machine-readable result carries the
// same list so a caller can tell two runs of one portals.yml apart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

import { ignoredSettings, warnIgnoredSettings } from '../lib/scan-settings.mjs';
import { filterFingerprints } from '../scan-ats-full.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCAN = join(ROOT, 'scan.mjs');

// One portals.yml that touches every axis the three paths read differently.
const CONFIG = {
  title_filter: { positive: ['Help Desk'], seniority_boost: ['senior'] },
  title_filter_full: { positive: ['Support Engineer'] },
  domain_filter: ['example.invalid'],
  location_filter: ['Remote'],
  salary_filter: { min: 60000 },
  max_posting_age_days: 45,
};

test('the full sweep names the portals.yml keys it does not read', () => {
  assert.deepEqual(ignoredSettings(CONFIG, 'scan-ats-full.mjs'), [
    'max_posting_age_days',
    'salary_filter',
    'title_filter',
  ]);
});

test('title_filter is applied by the full sweep only while title_filter_full is absent', () => {
  // resolveTitleFilterConfig() is title_filter_full ?? title_filter
  const both = { title_filter: { positive: ['a'] }, title_filter_full: { positive: ['b'] } };
  assert.deepEqual(ignoredSettings(both, 'scan-ats-full.mjs'), ['title_filter']);
  assert.deepEqual(ignoredSettings({ title_filter: { positive: ['a'] } }, 'scan-ats-full.mjs'), []);
  assert.deepEqual(ignoredSettings({ title_filter_full: { positive: ['b'] } }, 'scan-ats-full.mjs'), []);
});

test('scan.mjs names the keys only the full sweep reads, and the unread sub-key', () => {
  assert.deepEqual(ignoredSettings(CONFIG, 'scan.mjs'), [
    'domain_filter',
    'title_filter.seniority_boost',
    'title_filter_full',
  ]);
});

test('the Dayforce path names the keys it does not read', () => {
  const ignored = ignoredSettings(CONFIG, 'scan-dayforce.mjs');
  assert.ok(ignored.includes('salary_filter'), 'salary_filter');
  assert.ok(ignored.includes('title_filter.seniority_boost'), 'title_filter.seniority_boost');
  assert.ok(!ignored.includes('title_filter'), 'title_filter is read there');
  assert.ok(!ignored.includes('location_filter'), 'location_filter is read there');
});

test('a key set to nothing worth honouring is not reported', () => {
  assert.deepEqual(ignoredSettings({ max_posting_age_days: 0, salary_filter: {}, visa_filter: [] }, 'scan-ats-full.mjs'), []);
  assert.deepEqual(ignoredSettings({}, 'scan.mjs'), []);
  assert.deepEqual(ignoredSettings(null, 'scan.mjs'), []);
});

test('a sub-key is not repeated when its parent is already reported', () => {
  const ignored = ignoredSettings({ title_filter_full: { positive: ['x'], seniority_boost: ['senior'] } }, 'scan.mjs');
  assert.deepEqual(ignored, ['title_filter_full']);
});

test('the registry agrees with the filters the full sweep fingerprints', () => {
  // filterFingerprints() is what scan-ats-full.mjs records a run under, so a key
  // it names must never be reported as ignored by that path.
  for (const key of Object.keys(filterFingerprints(CONFIG))) {
    assert.ok(!ignoredSettings(CONFIG, 'scan-ats-full.mjs').includes(key), `${key} is applied there`);
  }
});

test('the warning says one line per key and never fails a run', () => {
  const lines = [];
  warnIgnoredSettings(['domain_filter', 'salary_filter'], 'scan.mjs', (line) => lines.push(line));
  assert.equal(lines.length, 2);
  assert.match(lines[0], /portals\.yml sets domain_filter; scan\.mjs does not read it/);
  assert.match(lines[1], /portals\.yml sets salary_filter; scan\.mjs does not read it/);
});

function workspace(portals) {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-ignored-settings-'));
  mkdirSync(join(root, 'data'), { recursive: true });
  mkdirSync(join(root, 'config'), { recursive: true });
  writeFileSync(join(root, 'portals.yml'), portals);
  writeFileSync(join(root, 'config', 'profile.yml'), '{}\n');
  return root;
}

function runJson(root) {
  return spawnSync(process.execPath, [SCAN, '--dry-run', '--json'], {
    cwd: root,
    env: {
      ...process.env,
      CAREER_OPS_ROOT: root,
      CAREER_OPS_PORTALS: join(root, 'portals.yml'),
      CAREER_OPS_PROFILE: join(root, 'config', 'profile.yml'),
      CAREER_OPS_PIPELINE: join(root, 'data', 'pipeline.md'),
      CAREER_OPS_SCAN_HISTORY: join(root, 'data', 'scan-history.tsv'),
    },
    encoding: 'utf-8',
    maxBuffer: 8 * 1024 * 1024,
  });
}

test('scan --json warns about an ignored key and carries it in the receipt', (t) => {
  const root = workspace(`title_filter:
  positive: ["Help Desk"]
title_filter_full:
  positive: ["Support Engineer"]
domain_filter:
  - example.invalid
tracked_companies: []
job_boards: []
`);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const result = runJson(root);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /portals\.yml sets domain_filter; scan\.mjs does not read it/);
  assert.match(result.stderr, /portals\.yml sets title_filter_full; scan\.mjs does not read it/);
  const receipt = JSON.parse(result.stdout);
  assert.deepEqual(receipt.ignored_settings, ['domain_filter', 'title_filter_full']);
});

test('a portals.yml this path reads whole stays quiet and keeps the receipt shape', (t) => {
  const root = workspace(`title_filter:
  positive: ["Help Desk"]
location_filter:
  - Remote
max_posting_age_days: 45
tracked_companies: []
job_boards: []
`);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const result = runJson(root);
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stderr, /does not read it/);
  const receipt = JSON.parse(result.stdout);
  assert.equal('ignored_settings' in receipt, false);
});

test('an empty visa_filter mapping is on in scan.mjs, so the full sweep reports it', () => {
  assert.deepEqual(ignoredSettings({ visa_filter: {} }, 'scan-ats-full.mjs'), ['visa_filter']);
  assert.deepEqual(ignoredSettings({ visa_filter: { enabled: true } }, 'scan-ats-full.mjs'), ['visa_filter']);
  assert.deepEqual(ignoredSettings({ visa_filter: { enabled: false } }, 'scan-ats-full.mjs'), []);
});

test('the seniority_boost warning names the scan mode that does read it (#10409)', () => {
  const lines = [];
  warnIgnoredSettings(['title_filter.seniority_boost'], 'scan.mjs', (line) => lines.push(line));
  assert.equal(lines.length, 1);
  // It said "no scan path reads it, so it changes nothing" while modes/scan.md
  // step 6 applies it, so a user who believed the warning deleted a live setting.
  assert.doesNotMatch(lines[0], /no scan path reads it/);
  assert.doesNotMatch(lines[0], /changes nothing/);
  assert.match(lines[0], /scan\.mjs does not read it/);
  assert.match(lines[0], /\/career-ops scan mode/);
  assert.match(lines[0], /modes\/scan\.md step 6/);
});

test('title_filter_full.seniority_boost keeps the no-reader message', () => {
  // Step 6 reads `title_filter`, not `title_filter_full`, so the mode is not a
  // reader of this one and saying so would be false reassurance.
  const lines = [];
  warnIgnoredSettings(['title_filter_full.seniority_boost'], 'scan-ats-full.mjs', (line) => lines.push(line));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /no scan path reads it/);
  assert.doesNotMatch(lines[0], /career-ops scan mode/);
});

test('a setting another scan script reads keeps its own message', () => {
  const lines = [];
  warnIgnoredSettings(['visa_filter'], 'scan-ats-full.mjs', (line) => lines.push(line));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /Another scan path applies it/);
});

test('the full sweep SIGTERM payload carries ignoredSettings', () => {
  const src = readFileSync(join(ROOT, 'scan-ats-full.mjs'), 'utf-8');
  const early = src.slice(src.indexOf('stoppedEarly: true'));
  const block = early.slice(0, early.indexOf('offers: partial'));
  assert.match(block, /ignoredSettings: ignoredScanSettings/);
});

test('a clean install sets nothing a scan ignores: the shipped portals template has no unread key', async () => {
  const { load } = await import('js-yaml');
  const template = load(readFileSync(join(ROOT, 'templates', 'portals.example.yml'), 'utf-8'));
  assert.deepEqual(ignoredSettings(template, 'scan.mjs'), [], 'every new user would see this warning on every scan');
});
