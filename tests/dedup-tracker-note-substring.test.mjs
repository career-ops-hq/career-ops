// tests/dedup-tracker-note-substring.test.mjs — a removed row's note must not be
// treated as "already present" just because it is a substring of a different note.
//
// The merge guard used String.prototype.includes, so a duplicate note "contact:
// ana" was dropped when the keeper already said "contact: anastasia". The two
// notes are different entries; the longer one merely contains the shorter text.
//
// Run:  node --test tests/dedup-tracker-note-substring.test.mjs

import { pass, fail, results, rmSync } from './helpers.mjs';
import assert from 'node:assert';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEDUP = join(HERE, '..', 'dedup-tracker.mjs');
const ok = (name, fn) => { try { fn(); pass(name); } catch (e) { fail(`${name} — ${e.message}`); } };

function dedup(rows) {
  const dir = mkdtempSync(join(tmpdir(), 'dedup-note-substring-'));
  const tracker = join(dir, 'applications.md');
  try {
    writeFileSync(tracker, ['# Applications Tracker', '',
      '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
      '|---|---|---|---|---|---|---|---|---|', ...rows, ''].join('\n'));
    execFileSync(process.execPath, [DEDUP], { encoding: 'utf-8', env: { ...process.env, CAREER_OPS_TRACKER: tracker } });
    return readFileSync(tracker, 'utf-8').split('\n').filter(l => /^\|\s*\d+\s*\|/.test(l));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

ok('a note that is a substring of a different note is still merged', () => {
  const rows = dedup([
    '| 1 | 2026-03-02 | ExampleCorp | Platform Engineer | 4.1/5 | Evaluated | ❌ | ❌ | contact: anastasia |',
    '| 2 | 2026-08-20 | ExampleCorp | Platform Engineer | 3.8/5 | Evaluated | ❌ | ❌ | contact: ana |',
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].split('|')[9].trim(), 'contact: anastasia; contact: ana');
});

ok('an identical note is not duplicated', () => {
  const rows = dedup([
    '| 1 | 2026-03-02 | ExampleCorp | Platform Engineer | 4.1/5 | Evaluated | ❌ | ❌ | Remote EU |',
    '| 2 | 2026-08-20 | ExampleCorp | Platform Engineer | 3.8/5 | Evaluated | ❌ | ❌ | Remote EU |',
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].split('|')[9].trim(), 'Remote EU');
});

ok('multi-entry notes present on both rows are not appended again', () => {
  const rows = dedup([
    '| 1 | 2026-03-02 | ExampleCorp | Platform Engineer | 4.1/5 | Evaluated | ❌ | ❌ | referral: ana; urgent |',
    '| 2 | 2026-08-20 | ExampleCorp | Platform Engineer | 3.8/5 | Evaluated | ❌ | ❌ | referral: ana; urgent |',
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].split('|')[9].trim(), 'referral: ana; urgent');
});

if (results().failed) process.exitCode = 1;