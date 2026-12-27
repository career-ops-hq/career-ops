// tests/outcome-dir-accented-names.test.mjs — outcome journal directory names
// keep accented and non-Latin company and role names.
//
// outcome.mjs names a new journal directory data/outcomes/{num}_{company}_{role}.
// Its slugify() removed every character outside [\w\s-], so accented letters were
// cut out and a name with no Latin letter became 'unknown'. Reproduced against
// the real CLI before the fix:
//
//   Société Générale / Ingénieur Données  -> 1_socit-gnrale_ingnieur-donnes
//   Ørsted / Engineer                     -> 2_rsted_engineer
//   株式会社テスト / エンジニア             -> 3_unknown_unknown
//   Nestlé / Engineer                     -> 4_nestl_engineer
//
// Run:  node --test tests/outcome-dir-accented-names.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const ROWS = [
  ['Société Générale', 'Ingénieur Données', '1_societe-generale_ingenieur-donnees'],
  ['Ørsted', 'Engineer', '2_orsted_engineer'],
  ['株式会社テスト', 'エンジニア', '3_株式会社テスト_エンジニア'],
  ['Nestlé', 'Engineer', '4_nestle_engineer'],
  ['Acme Corp', 'Senior Engineer', '5_acme-corp_senior-engineer'],
];

const TRACKER = [
  '# Applications Tracker',
  '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
  ...ROWS.map(([company, role], i) => `| ${i + 1} | 2026-01-05 | ${company} | ${role} | 4.0/5 | Applied | ❌ | — | notes |`),
].join('\n');

test('a new journal directory folds accents and keeps non-Latin names', () => {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-outcome-names-'));
  try {
    mkdirSync(join(dir, 'data'), { recursive: true });
    writeFileSync(join(dir, 'data', 'applications.md'), TRACKER);
    writeFileSync(join(dir, 'cv.md'), '# Fictional CV\n');
    for (let n = 1; n <= ROWS.length; n += 1) {
      const r = spawnSync(process.execPath, [join(ROOT, 'outcome.mjs'), String(n), 'rejected'], {
        cwd: dir,
        encoding: 'utf-8',
        timeout: 30_000,
        env: { ...process.env, CAREER_OPS_ROOT: dir, CAREER_OPS_TRACKER: join(dir, 'data', 'applications.md') },
      });
      assert.equal(r.error, undefined, `spawn failed: ${r.error?.message}`);
      assert.equal(r.status, 0, describeSpawn(r, `outcome.mjs ${n} rejected exited ${r.status}`));
    }
    const dirs = readdirSync(join(dir, 'data', 'outcomes')).map((name) => name.normalize('NFC')).sort();
    assert.deepEqual(dirs, ROWS.map(([, , expected]) => expected).sort());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
