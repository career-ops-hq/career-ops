// compileFilters() and compileFieldFilters() read portals.yml's filters and stop
// at the first error, before any network call. Which error comes first, and
// which entries are checked, is what the user sees, so both are pinned here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT } from './helpers.mjs';
import { compileFieldFilters, compileFilters } from '../scan.mjs';

const EMPLOYMENT = { employment_type_filter: { allow: ['bogus'] } };
const STAFFING = { staffing_agency_filter: { mode: 'bogus' } };
const CONTENT = { content_filter: { positive: ['a'], min_match: 9 } };

test('a malformed block is an error that names it', () => {
  assert.match(compileFilters(EMPLOYMENT).error, /^Error: .*employment_type_filter/);
  assert.match(compileFilters(STAFFING).error, /^Error: .*staffing_agency_filter/);
  assert.match(compileFilters(CONTENT).error, /^Error: .*content_filter/);
});

test('with several malformed blocks, the first in the order the scan checks them is reported', () => {
  assert.match(compileFilters({ ...CONTENT, ...STAFFING, ...EMPLOYMENT }).error, /employment_type_filter/);
  assert.match(compileFilters({ ...CONTENT, ...STAFFING }).error, /staffing_agency_filter/);
});

test('an empty config compiles to filters that keep a posting', () => {
  const f = compileFilters({});
  assert.equal(f.error, undefined);
  assert.equal(f.titleFilter('Anything'), true);
  assert.equal(f.earlyStopSinceMs, null);
  assert.equal(f.visaEnabled, false);
  assert.equal(f.rescueTitleMisses, false);
  assert.deepEqual(f.skipTiers, []);
});

test('the command-line window reaches the posted-date filter and the early stop', () => {
  const f = compileFilters({}, { effectiveAfter: '2026-07-01', postedBefore: '2026-07-31' });
  const on = (day) => f.postedDateFilter(Date.parse(`${day}T12:00:00Z`));
  assert.deepEqual([on('2026-06-30'), on('2026-07-15'), on('2026-08-01')], [false, true, false]);
  assert.equal(f.earlyStopSinceMs, Date.parse('2026-07-01T00:00:00Z'));
});

test('an entry title_filter replaces the global one for that entry only', () => {
  const global = { positive: ['Software'] };
  const { resolveEntryTitleGate } = compileFilters({ title_filter: global });
  const own = { name: 'Own', title_filter: { positive: ['Nurse'] } };
  assert.equal(resolveEntryTitleGate(own).titleFilter('Nurse'), true);
  assert.equal(resolveEntryTitleGate(own).titleFilter('Software Engineer'), false);
  assert.equal(resolveEntryTitleGate({ name: 'Plain' }).titleFilter('Software Engineer'), true);
  assert.equal(resolveEntryTitleGate({ name: 'Plain' }).rawFilter, global);
});

test('field_filters is checked before any entry, and entries in order', () => {
  const bad = (name) => ({ name, skip_tiers: ['lead'] });
  assert.equal(compileFieldFilters([], [bad('A')]).error, 'Error: field_filters must be an object keyed by field name');
  assert.match(compileFieldFilters(undefined, [{ name: 'Fine' }, bad('A'), bad('B')]).error, /^Error: A: skip_tiers/);
});

test('an entry title_filter must be an object with known keys', () => {
  const check = (title_filter) => compileFieldFilters(undefined, [{ name: 'A', title_filter }]).error;
  for (const shape of [[], null, 'Software']) assert.match(check(shape), /^Error: A: title_filter must be an object/);
  assert.match(check({ positve: ['x'] }), /^Error: A: title_filter\.positve is not a recognized key/);
  assert.equal(check({ positive: ['x'], seniority_boost: ['y'] }), undefined);
});

test('a valid field_filters block compiles to a predicate per field', () => {
  const { fieldFilters } = compileFieldFilters({ noc: { positive: ['stem:22'] } }, [{ name: 'A', filter_on: 'noc' }]);
  assert.deepEqual([...fieldFilters.keys()], ['noc']);
  assert.equal(fieldFilters.get('noc')('22221'), true);
  assert.equal(fieldFilters.get('noc')('65102'), false);
});

test('a scan drops postings outside --posted-before', () => {
  const root = mkdtempSync(join(tmpdir(), 'scan-compile-'));
  // An override in the caller's shell would point the scan at real files.
  const inherited = Object.entries(process.env).filter(([key]) => !key.startsWith('CAREER_OPS_'));
  const env = { ...Object.fromEntries(inherited), CAREER_OPS_ROOT: root };
  try {
    writeFileSync(join(root, 'portals.yml'), `tracked_companies:
  - name: Dated Board
    careers_url: https://example.invalid/jobs
    parser:
      command: node
      script: tests/fixtures/redated-board.mjs
`);
    const r = spawnSync(process.execPath, [join(ROOT, 'scan.mjs'), '--dry-run', '--posted-before', '2000-01-01'], {
      cwd: root, encoding: 'utf-8', timeout: 30000, env,
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Filtered by posted date: 1 removed/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
