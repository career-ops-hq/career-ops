// closing-soon.mjs matched a row's Status against --status after stripping
// only bold, so a legacy dated cell (`Applied 2026-12-03`,
// `**Applied** (2026-12-03)`) matched no state and the row was left out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const { computeClosingSoon } = await import(pathToFileURL(join(ROOT, 'closing-soon.mjs')).href);

const TRACKER = `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
| 1 | 2026-12-01 | Acme | Engineer | 4.2/5 | Applied | ❌ | — | closes 2026-12-18 |
| 2 | 2026-12-01 | Beta | Engineer | 4.2/5 | Applied 2026-12-03 | ❌ | — | closes 2026-12-18 |
| 3 | 2026-12-01 | Gamma | Engineer | 4.2/5 | **Applied** (2026-12-03) | ❌ | — | closes 2026-12-18 |
| 4 | 2026-12-01 | Delta | Engineer | 4.2/5 | 2026-12-03 Aplicado | ❌ | — | closes 2026-12-18 |
| 5 | 2026-12-01 | Omega | Engineer | 4.2/5 | Rejected 2026-12-10 | ❌ | — | closes 2026-12-18 |
`;

test('a dated or bold Status cell matches its state', () => {
  const result = computeClosingSoon(TRACKER, {
    today: new Date('2026-12-15T00:00:00Z'),
    within: 7,
    statuses: new Set(['Applied']),
  });
  assert.deepEqual(result.closingSoon.map(r => r.num), [1, 2, 3, 4]);
  assert.ok(result.closingSoon.every(r => r.status === 'Applied'));
  assert.equal(result.rowsChecked, 4);
});

test('CLI lists a dated Applied row', () => {
  const dir = mkdtempSync(join(tmpdir(), 'closing-soon-dated-'));
  try {
    const tracker = join(dir, 'applications.md');
    const jds = join(dir, 'jds');
    mkdirSync(jds);
    writeFileSync(tracker, TRACKER);
    const run = spawnSync(process.execPath, [join(ROOT, 'closing-soon.mjs'),
      '--tracker', tracker, '--jds', jds, '--today', '2026-12-15', '--status', 'Applied'], { encoding: 'utf-8' });
    assert.equal(run.status, 0, run.stderr);
    const out = JSON.parse(run.stdout);
    assert.deepEqual(out.closingSoon.map(r => r.company), ['Acme', 'Beta', 'Gamma', 'Delta']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
