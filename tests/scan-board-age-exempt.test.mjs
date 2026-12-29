// tests/scan-board-age-exempt.test.mjs — #4320, the age cut on an employer's
// own board.
//
// max_posting_age_days was applied to every posting, whatever its source. On an
// aggregator that is right: a copy can outlive the opening. On a company's own
// ATS board it is not: the board lists only open requisitions, so an old date
// there means a long-lived or evergreen role, not a dead one. The reporter lost
// two live roles that way, and the drop was a counter printed once.
//
// The exemption is opt-in (`board_postings_exempt_from_age: true`), because a
// user who set max_posting_age_days asked for an age cut and this changes what
// it means for one source.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const portals = (exempt, aggregator = false) => `max_posting_age_days: 30
${exempt ? 'board_postings_exempt_from_age: true\n' : ''}title_filter:
  positive:
    - "Engineer"
tracked_companies:
  - name: Fixture Board Co
    careers_url: https://fixture-board.example/careers
${aggregator ? '    aggregator: true\n' : ''}    parser:
      command: node
      script: tests/fixtures/old-board-posting.mjs
`;

function scan(t, exempt, aggregator = false) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'scan-board-age-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'data'), { recursive: true });
  writeFileSync(join(dir, 'data', 'applications.md'), '# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes |\n|---|---|---|---|---|---|---|---|---|\n');
  writeFileSync(join(dir, 'data', 'pipeline.md'), '# Pipeline\n\n');
  const portalsPath = join(dir, 'portals.yml');
  writeFileSync(portalsPath, portals(exempt, aggregator));
  // An inherited path override would point the scan at a developer's own files
  // while the assertions read the temporary root.
  const env = { ...process.env, CAREER_OPS_ROOT: dir, CAREER_OPS_PORTALS: portalsPath };
  for (const key of ['CAREER_OPS_DATA_DIR', 'CAREER_OPS_PIPELINE', 'CAREER_OPS_TRACKER', 'CAREER_OPS_SCAN_HISTORY', 'CAREER_OPS_REPORTS']) delete env[key];
  const r = spawnSync(process.execPath, [join(ROOT, 'scan.mjs')], {
    cwd: dir,
    env,
    encoding: 'utf-8',
    timeout: 60_000,
  });
  const pipeline = join(dir, 'data', 'pipeline.md');
  const rows = readFileSync(pipeline, 'utf-8').split('\n').filter((l) => /^- \[[ x]\]\s+https?:\/\//.test(l));
  return { r, rows, out: `${r.stdout}\n${r.stderr}` };
}

test('the age cut still drops an old posting when the exemption is off', (t) => {
  const { r, rows } = scan(t, false);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(rows.some((l) => l.includes('jobs/502')), 'the recent posting is kept');
  assert.ok(!rows.some((l) => l.includes('jobs/501')), 'the old posting is dropped by the age cut');
});

test('board_postings_exempt_from_age keeps the old posting on the employer\'s own board', (t) => {
  const { r, rows, out } = scan(t, true);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(rows.some((l) => l.includes('jobs/501')), `the old own-board posting is kept:\n${out}`);
  assert.ok(rows.some((l) => l.includes('jobs/502')), 'the recent posting is kept too');
});

test('the summary says how many own-board postings the exemption kept', (t) => {
  const { r, out } = scan(t, true);
  assert.equal(r.status, 0, r.stderr);
  assert.match(out, /Kept past the age cut: 1 own-board posting\b/);
});

test('an entry flagged aggregator: true keeps the age cut even with the exemption on', (t) => {
  const { r, rows } = scan(t, true, true);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!rows.some((l) => l.includes('jobs/501')),
    'a reposter is not the employer\'s own board, so its old listing is still dropped');
});
