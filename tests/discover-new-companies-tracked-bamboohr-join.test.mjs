// tests/discover-new-companies-tracked-bamboohr-join.test.mjs — a BambooHR or
// JOIN board that portals.yml already tracks is not proposed as a new company.
//
// The reverse sweep (scan-ats-full.mjs) names a BambooHR or JOIN company by its
// board slug, so its rows for "acmecorp" never match the entry "Acme Corp".
// discover-new-companies.mjs falls back to the board a row was read from, but
// its board check (coverage-check.mjs atsFromUrl) read neither vendor's URLs,
// so both boards came back as new companies on every run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as yaml from 'js-yaml';
import { formatScanHistoryRow } from '../scan.mjs';
import { SCAN_HISTORY_COLUMNS } from '../lib/scan-history-columns.mjs';
import { localToday } from '../lib/local-today.mjs';

const SCRIPT = fileURLToPath(new URL('../discover-new-companies.mjs', import.meta.url));

// Each board is tracked under a display name, not its slug, in the URL form
// templates/portals.example.yml uses. A disabled entry still counts.
const TRACKED = [
  { name: 'Acme Corp', careers_url: 'https://acmecorp.bamboohr.com/careers', enabled: false },
  { name: 'Example Join Co', careers_url: 'https://join.com/companies/examplejoin' },
];

/**
 * Write the reverse sweep's history rows and TRACKED under a scratch data
 * root, run the script there, and return the company names it proposes.
 *
 * @param {import('node:test').TestContext} t
 * @param {Array<[string, string, string]>} postings  [company, url, source] per row
 * @returns {string[]}
 */
function proposedNames(t, postings) {
  const root = mkdtempSync(join(tmpdir(), 'co-discover-boards-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'));
  const rows = postings.map(([company, url, source]) => formatScanHistoryRow(
    { url, title: 'Software Engineer', company, location: 'Remote', source }, localToday(), 'added'));
  writeFileSync(join(root, 'data', 'scan-history.tsv'), [SCAN_HISTORY_COLUMNS.join('\t'), ...rows, ''].join('\n'));
  writeFileSync(join(root, 'portals.yml'), yaml.dump({ tracked_companies: TRACKED }));
  const out = execFileSync(process.execPath, [SCRIPT, '--json'], {
    cwd: root, encoding: 'utf-8', timeout: 20000,
    env: {
      ...process.env,
      CAREER_OPS_ROOT: root,
      CAREER_OPS_DATA_DIR: '',
      CAREER_OPS_SCAN_HISTORY: '',
      CAREER_OPS_PORTALS: '',
      CAREER_OPS_BLACKLIST: '',
    },
  });
  return JSON.parse(out).companies.map((company) => company.name);
}

test('a tracked BambooHR board is not proposed under its slug', (t) => {
  assert.deepEqual(proposedNames(t, [
    ['acmecorp', 'https://acmecorp.bamboohr.com/careers/101', 'bamboohr-full'],
    ['acmecorp', 'https://acmecorp.bamboohr.com/careers/102', 'bamboohr-full'],
  ]), []);
});

test('a tracked JOIN board is not proposed under its slug', (t) => {
  assert.deepEqual(proposedNames(t, [
    ['examplejoin', 'https://join.com/companies/examplejoin/11', 'join-full'],
    ['examplejoin', 'https://join.com/companies/examplejoin/12', 'join-full'],
  ]), []);
});

test('a BambooHR or JOIN board that portals.yml does not track is still proposed', (t) => {
  assert.deepEqual(proposedNames(t, [
    ['othercorp', 'https://othercorp.bamboohr.com/careers/201', 'bamboohr-full'],
    ['othercorp', 'https://othercorp.bamboohr.com/careers/202', 'bamboohr-full'],
    ['otherjoin', 'https://join.com/companies/otherjoin/21', 'join-full'],
    ['otherjoin', 'https://join.com/companies/otherjoin/22', 'join-full'],
  ]).sort(), ['othercorp', 'otherjoin']);
});
