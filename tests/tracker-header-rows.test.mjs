// What counts as the tracker's header. A row taken for one is never checked, and
// a header that is not recognised has its columns read by position (#2265, #2274).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectColumns, isHeaderRow } from '../tracker-parse.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';
import { trackerFixture } from './helpers/merge-fixture.mjs';

const SCRIPT = join(dirname(dirname(fileURLToPath(import.meta.url))), 'verify-pipeline.mjs');
const LOCALIZED = '| # | Fecha | Empresa | Puesto | Location | Score | Status | PDF | Report | Notes |';

test('isHeaderRow and detectColumns agree on what a header is', () => {
  for (const [line, expected] of [
    ['| # | Date | Company | Role | Score | Status | PDF | Report | Notes |', true],
    ['| # | Date | Company | Role | Location | Score | Status | PDF | Report | Notes |', true],
    ['| # | Fecha | Empresa | Puesto | Score | Status | PDF | Report | Notes |', true],
    [LOCALIZED, true],
    ['| 4 | 2026-01-05 | Company | Short Row |', false],
    ['| 5 | 2026-01-05 | Empresa | Also Short |', false],
    ['| 6 | 2026-01-05 | Acme Corp | Director | 4.0/5 | Evaluated | ❌ | — | note |', false],
    ['|---|------|---------|------|-------|--------|-----|--------|-------|', false],
  ]) {
    assert.equal(isHeaderRow(line), expected, line);
    assert.equal(detectColumns([line]) !== null, expected, line);
  }
});

test('a localized header with an extra column maps every column by name, the date included (#3705)', () => {
  const { date, company, role, location, score } = detectColumns([LOCALIZED]);
  assert.deepEqual({ date, company, role, location, score }, { date: 2, company: 3, role: 4, location: 5, score: 6 });
});

test('verify-pipeline reports short rows that hold `---` or a header word, and not the header', (t) => {
  const f = trackerFixture(t, { rows: [
    [3, '2026-01-05', 'Acme', 'Truncated Row --- with hyphens'],
    [4, '2026-01-05', 'Empresa', 'Short Row'],
    [5, '2026-01-05', 'Company', 'Also Short'],
    [6, '2026-01-05', 'Globex', 'Analyst', '4.0/5', 'Evaluated', '❌', '—', 'whole'],
  ] });
  const result = spawnSync(process.execPath, [SCRIPT], { cwd: f.root, env: { ...process.env, CAREER_OPS_ROOT: f.root }, encoding: 'utf8', timeout: 30_000 });
  assert.equal(result.status, 1, describeSpawn(result));
  assert.deepEqual([...result.stdout.matchAll(/Row with too few columns[^\n]*?: \| ([^|]+) \|/g)].map((match) => match[1]), ['3', '4', '5']);
});
