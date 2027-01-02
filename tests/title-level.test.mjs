import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rmSync } from './helpers.mjs';

let DatabaseSync = null;
try { ({ DatabaseSync } = await import('node:sqlite')); } catch { /* the index needs node:sqlite */ }

test('the level word of a title is read as its own value', async () => {
  const { deriveTitleLevel } = await import('../lib/title-level.mjs');
  const cases = {
    'Chief Technology Officer': 'C-Level', 'EVP, Operations': 'EVP', 'SVP Technology': 'SVP', 'Senior Vice President, Risk': 'SVP',
    'AVP, Model Risk': 'AVP', 'Assistant Vice President - Fraud': 'AVP', 'Vice President, Sales': 'VP', 'Head of Analytics': 'Head',
    'Senior Director of Compliance': 'Senior Director', 'Director, Platform': 'Director', 'Principal Data Scientist': 'Principal',
    'Staff Engineer': 'Staff', 'Senior Manager, Technology': 'Senior Manager', 'Manager, Support': 'Manager', 'Lead Engineer': 'Lead',
    'Sr. Fraud Analyst II': 'Sr', 'Analyst III': 'III', 'Analyst II': 'II', 'Software Engineer I - Payments': 'I',
    'Senior Lead Generation Specialist': 'Sr', 'Lead Gen AI Engineer': 'Lead',
    'Jr. Developer': 'Jr', 'Summer Intern': 'Intern',
  };
  for (const [title, level] of Object.entries(cases)) assert.equal(deriveTitleLevel(title), level, title);
});

test('a title that names no level gives an empty string', async () => {
  const { deriveTitleLevel } = await import('../lib/title-level.mjs');
  for (const title of ['Teller', 'Software Engineer', 'Lead Generation Specialist', 'Lead-Gen Specialist', 'Staff Accountant', 'Chief of Staff', 'Internal Auditor', 'Physician, MD', '', null, undefined, 7]) {
    assert.equal(deriveTitleLevel(title), '', String(title));
  }
});

test('the tracker index holds title_level, also when the index predates the column', { skip: !DatabaseSync && 'node:sqlite is not available' }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'title-level-'));
  const savedRoot = process.env.CAREER_OPS_ROOT;
  try {
    for (const d of ['data', 'config']) mkdirSync(join(root, d));
    writeFileSync(join(root, 'config', 'profile.yml'), 'compensation:\n  currency: USD\n');
    const mdPath = join(root, 'data', 'applications.md');
    const dbPath = join(root, 'data', 'applications.db');
    writeFileSync(mdPath, '# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n'
      + '|---|------|---------|------|-------|--------|-----|--------|-------|\n'
      + '| 1 | 2026-07-01 | Acme | Senior Director of Compliance | 4.0/5 | Evaluated | ❌ | — | |\n'
      + '| 2 | 2026-07-01 | Globex | Teller | 3.0/5 | Evaluated | ❌ | — | |\n'
      + '| 3 | 2026-07-01 | Initech | Lead Generation Specialist | 3.0/5 | Evaluated | ❌ | — | |\n');
    process.env.CAREER_OPS_ROOT = root;
    const { runTracker } = await import('../tracker.mjs');
    const query = async () => {
      const out = [];
      const code = await runTracker('query', ['--json'], { mdPath, dbPath, stdout: { write: (s) => out.push(s) }, stderr: { write: () => {} } });
      assert.equal(code, 0);
      return JSON.parse(out.join('')).map((r) => [r.id, r.role, r.title_level]);
    };
    const expected = [[3, 'Lead Generation Specialist', null], [2, 'Teller', null], [1, 'Senior Director of Compliance', 'Senior Director']];
    assert.deepEqual(await query(), expected);

    const db = new DatabaseSync(dbPath);
    db.exec('ALTER TABLE applications DROP COLUMN title_level');
    db.close();
    assert.deepEqual(await query(), expected);

    // An index stamped 8 can hold the level an older rule gave.
    const older = new DatabaseSync(dbPath);
    older.exec("UPDATE applications SET title_level = 'Lead' WHERE id = 3; UPDATE meta SET value = '8' WHERE key = 'schema_version'");
    older.close();
    assert.deepEqual(await query(), expected);
  } finally {
    if (savedRoot === undefined) delete process.env.CAREER_OPS_ROOT; else process.env.CAREER_OPS_ROOT = savedRoot;
    rmSync(root, { recursive: true, force: true });
  }
});

test('Sr. Mgr is a Senior Manager', async () => {
  const { deriveTitleLevel } = await import('../lib/title-level.mjs');
  for (const [title, level] of [['Senior Mgr, Fraud', 'Senior Manager'], ['Sr. Mgr', 'Senior Manager']]) assert.equal(deriveTitleLevel(title), level, title);
});

test('level one is read at the same boundaries as II and III', async () => {
  const { deriveTitleLevel } = await import('../lib/title-level.mjs');
  for (const [title, level] of [['Level 1 Support', 'I'], ['Software Engineer (I)', 'I'], ['Software Engineer (i)', '']]) assert.equal(deriveTitleLevel(title), level, title);
});

test('a reporting target does not give the role its level', async () => {
  const { deriveTitleLevel } = await import('../lib/title-level.mjs');
  for (const [title, level] of [['Chief of Staff to the CEO', ''], ['Assistant to the Vice President', ''], ['Executive Assistant to the CFO', ''], ['Chief Technology Officer', 'C-Level']]) assert.equal(deriveTitleLevel(title), level, title);
});
