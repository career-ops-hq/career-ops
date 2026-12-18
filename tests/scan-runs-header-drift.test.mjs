// tests/scan-runs-header-drift.test.mjs
//
// SCAN_RUNS_HEADER is written by appendScanRunSummary only when the file does not yet exist, so a
// release that appends or inserts a counter leaves existing scan-runs.tsv files with a header that
// no longer describes the rows beneath it. computeRunStats reads by column NAME — deliberately, and
// its own comment says positional slicing "would silently miscount" — but that discipline assumes a
// header which still matches the writer, and nothing verified that assumption.
//
// The failure is quiet and it points the wrong way: a name lookup lands on a neighbouring counter,
// so the summary reports a confident, precise, wrong number rather than breaking visibly.
import { pass, fail, ROOT, NODE } from './helpers.mjs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { spawnSync } from 'child_process';

console.log('\nscan-runs.tsv header drift (#3280)');
try {
  const { computeRunStats } = await import(pathToFileURL(join(ROOT, 'stats.mjs')).href);

  // A file created under an older header, with rows written after a counter was inserted.
  const header = 'timestamp\tstatus\tcompanies\tboards\tfound\tdupes\tnew_added\n';
  const widerRow = '2026-01-02T00:00:00Z\tcompleted\t5\t0\t100\t0\t7\t3\n';
  const matchingRow = '2026-01-01T00:00:00Z\tcompleted\t5\t0\t100\t0\t7\n';

  {
    const r = computeRunStats(header + matchingRow + widerRow);
    if (r.driftedRows === 1) pass('a row wider than the header is counted as drifted');
    else fail(`driftedRows = ${r.driftedRows}, expected 1`);
    if (r.totalRuns === 1) pass('the drifted row is excluded from the averages rather than misread');
    else fail(`totalRuns = ${r.totalRuns}, expected 1`);
  }

  {
    // Every row drifted. Returning null here would report an absent scan section on a file that is
    // full of rows — the reason has to survive.
    const r = computeRunStats(header + widerRow);
    if (r && r.driftedRows === 1 && r.totalRuns === 0) pass('an all-drifted file reports the drift instead of returning null');
    else fail(`all-drifted case returned ${JSON.stringify(r)}`);
  }

  {
    const r = computeRunStats(header + matchingRow);
    if (r.driftedRows === 0) pass('a file whose header matches reports no drift');
    else fail(`driftedRows = ${r.driftedRows} on a matching file`);
    if (r.avgNewPerRun === 7) pass('a matching file still computes its averages normally');
    else fail(`avgNewPerRun = ${r.avgNewPerRun}, expected 7`);
  }

  {
    // The all-drifted result must not carry a null lastRunDate into the summary template, which
    // would render `Runs: 0 recorded (last null)` and read as an empty file rather than an
    // unreadable one.
    const r = computeRunStats(header + widerRow);
    if (r.lastRunDate === null && r.totalRuns === 0 && r.driftedRows > 0) {
      pass('the all-drifted result is distinguishable from an empty file (totalRuns 0 + driftedRows > 0)');
    } else {
      fail(`all-drifted shape was ${JSON.stringify(r)}`);
    }
  }

  {
    // Narrow rows keep their existing treatment — this must not change.
    const r = computeRunStats(header + '2026-01-03T00:00:00Z\tcompleted\t5\n');
    if (r === null || r.totalRuns === 0) pass('a torn (too narrow) row is still skipped as before');
    else fail(`torn row was counted: ${JSON.stringify(r)}`);
  }
  {
    // A file left by an older release: its header is a prefix of today's, as after 1.41.0 -> 2.0.0
    // (19 columns, then 21). The warning is what the user acts on, so it must name the migration
    // that keeps the rows, and following it must actually leave nothing drifted. Moving the file
    // aside, the old advice, drops every run recorded before the update from the lifetime figures.
    const { appendScanRunSummary, SCAN_RUNS_HEADER } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);
    const { migrateScanRuns } = await import(pathToFileURL(join(ROOT, 'migrate-scan-runs.mjs')).href);
    const current = SCAN_RUNS_HEADER.trim().split('\t');
    const older = current.slice(0, current.length - 2);
    const dir = mkdtempSync(join(tmpdir(), 'career-ops-runs-drift-'));
    const file = join(dir, 'scan-runs.tsv');
    const oldRow = older.map((name, i) => (i === 0 ? '2026-12-01T00:00:00Z' : name === 'status' ? 'completed' : '1'));
    writeFileSync(file, `${older.join('\t')}\n${oldRow.join('\t')}\n`, 'utf-8');

    const errors = [];
    const realError = console.error;
    console.error = (...args) => { errors.push(args.join(' ')); };
    try {
      appendScanRunSummary({ timestamp: '2026-12-18T00:00:00Z', companies: 1, boards: 0, found: 1 }, file);
    } finally {
      console.error = realError;
    }
    const warning = errors.find((line) => line.includes('header has')) || '';
    if (warning.includes('migrate-scan-runs.mjs') && warning.includes('--apply')) {
      pass('the drift warning names migrate-scan-runs.mjs and --apply');
    } else {
      fail(`the drift warning does not point to the migration: ${JSON.stringify(warning)}`);
    }
    const at = warning.indexOf('migrate-scan-runs.mjs');
    if (at >= 0 && at < warning.indexOf('aside')) {
      pass('the warning offers the migration before moving the file aside');
    } else {
      fail('the warning still leads with moving the file aside');
    }

    const before = computeRunStats(readFileSync(file, 'utf-8'));
    const migrated = migrateScanRuns(readFileSync(file, 'utf-8'));
    const after = computeRunStats(migrated.text);
    if (before.driftedRows === 1 && after.driftedRows === 0 && after.totalRuns === 2) {
      pass('following the warning keeps both runs: drifted 1 before the migration, 0 after, 2 runs counted');
    } else {
      fail(`before ${JSON.stringify(before)} after ${JSON.stringify(after)}`);
    }
    rmSync(dir, { recursive: true, force: true });
  }

  {
    // stats.mjs prints the same advice for drifted rows; it must point to the same fix.
    const dataRoot = mkdtempSync(join(tmpdir(), 'career-ops-runs-stats-'));
    mkdirSync(join(dataRoot, 'data'), { recursive: true });
    writeFileSync(join(dataRoot, 'data', 'scan-runs.tsv'), header + matchingRow + widerRow, 'utf-8');
    const r = spawnSync(NODE, [join(ROOT, 'stats.mjs'), '--summary'], {
      cwd: dataRoot,
      encoding: 'utf-8',
      timeout: 60_000,
      windowsHide: true,
      env: { ...process.env, CAREER_OPS_ROOT: dataRoot, CAREER_OPS_DATA_DIR: '' },
    });
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    const line = out.split('\n').find((l) => l.includes('row(s) excluded')) || '';
    if (line.includes('migrate-scan-runs.mjs')) pass('stats.mjs points drifted rows to migrate-scan-runs.mjs');
    else fail(`stats.mjs drift line: ${JSON.stringify(line)} (exit ${r.status}, ${r.error?.message ?? 'no spawn error'})`);
    // A row wider than the CURRENT header is one the migration passes through untouched (it reports
    // "Already on the current schema"), so the line must still offer the way out.
    if (line.includes('aside')) pass('stats.mjs keeps moving the file aside as the fallback for rows the migration leaves');
    else fail(`stats.mjs drift line: ${JSON.stringify(line)} (exit ${r.status}, ${r.error?.message ?? 'no spawn error'})`);
    rmSync(dataRoot, { recursive: true, force: true });
  }
} catch (err) {
  fail(`header-drift suite threw: ${err.message}`);
}
