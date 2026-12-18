/**
 * tests/report-rewrite-safety.test.mjs: what has to hold when debrief-sync
 * rewrites a report's Machine Summary.
 *
 * Run: node tests/report-rewrite-safety.test.mjs
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../debrief-sync.mjs', import.meta.url));
const SENTENCE = 'On-site relocation is not possible';

function fixture(report) {
  const root = mkdtempSync(join(tmpdir(), 'report-rewrite-safety-'));
  mkdirSync(join(root, 'data'));
  mkdirSync(join(root, 'reports'));
  writeFileSync(join(root, 'data/applications.md'), [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
    '|---|---|---|---|---|---|---|---|---|',
    '| 7 | 2026-01-05 | Northwind | Platform Engineer | 4.2/5 | Interview | \u2014 | [7](reports/007-northwind.md) | screen done |',
    '',
  ].join('\n'));
  const reportPath = join(root, 'reports/007-northwind.md');
  writeFileSync(reportPath, report);
  return { root, reportPath };
}

function run(root) {
  return spawnSync(process.execPath, [SCRIPT, '--app', '7', '--dealbreaker', SENTENCE], {
    encoding: 'utf8',
    env: {
      ...process.env,
      CAREER_OPS_ROOT: root,
      CAREER_OPS_DATA_DIR: '',
      CAREER_OPS_TRACKER: '',
      CAREER_OPS_FOLLOWUPS: '',
      CAREER_OPS_PROFILE: '',
    },
  });
}

// A hard_stops value that is not a list cannot be read as one: the writer must
// refuse rather than replace the stored text with a one-item list.
test('a scalar hard_stops is refused, not replaced', () => {
  const report = '# Evaluation: Northwind\n\n## Machine Summary\n\n```yaml\ncompany: "Northwind"\nrole: "Platform Engineer"\nfinal_decision: "Apply"\nhard_stops: "On-site travel required"\n```\n';
  const f = fixture(report);
  try {
    const result = run(f.root);
    assert.notEqual(result.status, 0, 'the run refuses');
    assert.match(result.stderr, /hard_stops is not a list/);
    assert.equal(readFileSync(f.reportPath, 'utf8'), report, 'the stored value is untouched');
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});
