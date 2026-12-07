// tests/lookup-unicode.test.mjs: company and role lookups compare text the way
// the tracker stores it, not byte for byte.
//
// find.mjs and tracker.mjs query matched with a bare toLowerCase().includes():
// a company stored decomposed (macOS file names, pasted text) was not found by
// the same name typed precomposed, and `query --role` went through SQL LIKE, which
// folds ASCII case only ("Ingénieur" missed "INGÉNIEUR") and reads % and _ in the
// query as wildcards ("100%" matched every role).
//
// Run:  node --test tests/lookup-unicode.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findMatches } from '../find.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const NFD = (s) => s.normalize('NFD');
const row = (n, company, role) => ({ trackerNum: n, date: '2026-01-01', company, role, score: '4.0/5', status: 'Applied', reportNum: null, reportPath: null });

test('find: a decomposed company is found by its precomposed spelling and the reverse', () => {
  const rows = [row(1, NFD('Zoë Labs'), 'Engineer'), row(2, 'Café Corp', 'Engineer'), row(3, 'Acme', 'Engineer')];
  assert.deepEqual(findMatches(rows, 'Zoë').map((r) => r.trackerNum), [1]);
  assert.deepEqual(findMatches(rows, NFD('Café')).map((r) => r.trackerNum), [2]);
  assert.deepEqual(findMatches(rows, 'zoë').map((r) => r.trackerNum), [1]);
});

test('find: roles match the same way, and a different accent stays a different name', () => {
  const rows = [row(1, 'Acme', NFD('Ingénieur Logiciel')), row(2, 'Globex', 'Ingenieur Logiciel')];
  assert.deepEqual(findMatches(rows, 'Ingénieur').map((r) => r.trackerNum), [1]);
  assert.deepEqual(findMatches([row(1, 'Zubr', 'x'), row(2, 'Żubr', 'x')], 'Żubr').map((r) => r.trackerNum), [2]);
});

test('find: a query ending in capital sigma matches a longer stored name (final-sigma folding)', () => {
  const rows = [row(1, 'ΟΔΥΣΣΕΑΣΑ Labs', 'Engineer'), row(2, 'ΟΔΥΣΣΕΑΣ Labs', 'Engineer'), row(3, 'Acme', 'Engineer')];
  assert.deepEqual(findMatches(rows, 'ΟΔΥΣΣΕΑΣ').map((r) => r.trackerNum), [1, 2]);
  assert.deepEqual(findMatches(rows, 'οδυσσεασ').map((r) => r.trackerNum), [1, 2]);
  assert.deepEqual(findMatches(rows, 'οδυσσεας').map((r) => r.trackerNum), [1, 2]);
});

const root = mkdtempSync(join(tmpdir(), 'lookup-unicode-'));
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));
mkdirSync(join(root, 'data'));
writeFileSync(join(root, 'data', 'applications.md'), [
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
  `| 1 | 2026-09-01 | ${NFD('Zoë Labs')} | Engineer | 4.2/5 | Applied | ❌ | — | n |`,
  '| 2 | 2026-09-02 | Globex | INGÉNIEUR Plateforme | 3.1/5 | Applied | ❌ | — | n |',
  '| 3 | 2026-09-03 | Initech | Analyst | 3.5/5 | Applied | ❌ | — | n |',
  '| 4 | 2026-09-04 | Hooli | 100% Remote Engineer | 3.5/5 | Applied | ❌ | — | n |',
  '| 5 | 2026-09-05 | Ithaca | ΜΗΧΑΝΙΚΟΣΑ Λογισμικού | 3.5/5 | Applied | ❌ | — | n |',
].join('\n') + '\n');

function ids(...args) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toUpperCase().startsWith('CAREER_OPS_')) delete env[key];
  env.CAREER_OPS_ROOT = root;
  const r = spawnSync(process.execPath, [join(ROOT, 'tracker.mjs'), 'query', '--json', ...args], { cwd: root, encoding: 'utf-8', env, timeout: 60_000 });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout).map((x) => x.id).sort();
}

test('tracker query --company finds a decomposed name by its precomposed spelling', () => {
  assert.deepEqual(ids('--company', 'Zoë'), [1]);
  assert.deepEqual(ids('--company', 'zoë lab'), [1]);
});

test('tracker query --role folds case beyond ASCII and does not read % or _ as wildcards', () => {
  assert.deepEqual(ids('--role', 'Ingénieur'), [2]);
  assert.deepEqual(ids('--role', '100%'), [4]);
  assert.deepEqual(ids('--role', 'Analys_'), []);
});

test('tracker query: a query ending in capital sigma matches the longer role', () => {
  assert.deepEqual(ids('--role', 'ΜΗΧΑΝΙΚΟΣ'), [5]);
  assert.deepEqual(ids('--role', 'μηχανικοσ'), [5]);
});

test('tracker query --role keeps --limit working after the filter', () => {
  assert.deepEqual(ids('--role', 'engineer', '--limit', '1'), [4]);
  assert.deepEqual(ids('--role', 'engineer'), [1, 4]);
});
