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
    if (warning.includes(`node "${join(ROOT, 'migrate-scan-runs.mjs')}"`) && warning.includes('--apply')) {
      pass('the drift warning names migrate-scan-runs.mjs by its path in the code root, and --apply');
    } else {
      fail(`the drift warning does not point to the migration: ${JSON.stringify(warning)}`);
    }
    // The warning prints the file's path and the code root's, and a folder name can contain "aside":
    // compare the order in the advice itself, without the two paths.
    const advice = warning.replaceAll(file, 'scan-runs.tsv').replaceAll(ROOT, '');
    const at = advice.indexOf('migrate-scan-runs.mjs');
    if (at >= 0 && at < advice.indexOf('aside')) {
      pass('the warning offers the migration before moving the file aside');
    } else {
      fail(`the warning does not offer the migration before moving the file aside: ${JSON.stringify(warning)}`);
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
    // stats.mjs --summary gives the same advice, run from the data root rather than the code root,
    // so the printed command has to work from there.
    const { SCAN_RUNS_HEADER } = await import(pathToFileURL(join(ROOT, 'scan.mjs')).href);
    const script = join(ROOT, 'migrate-scan-runs.mjs');
    const env = (dataRoot) => ({ ...process.env, CAREER_OPS_ROOT: dataRoot, CAREER_OPS_DATA_DIR: '' });
    const summaryLine = (text) => {
      const dataRoot = mkdtempSync(join(tmpdir(), 'career-ops-runs-stats-'));
      mkdirSync(join(dataRoot, 'data'), { recursive: true });
      writeFileSync(join(dataRoot, 'data', 'scan-runs.tsv'), text, 'utf-8');
      const r = spawnSync(NODE, [join(ROOT, 'stats.mjs'), '--summary'], {
        cwd: dataRoot, encoding: 'utf-8', timeout: 60_000, windowsHide: true, env: env(dataRoot),
      });
      const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
      return { dataRoot, line: out.split('\n').find((l) => l.includes('row(s) excluded')) || `(no drift line; exit ${r.status})` };
    };

    // Rows the migration can place: an older release's header, then a row this release wrote.
    const current = SCAN_RUNS_HEADER.trim().split('\t');
    const older = current.slice(0, current.length - 2);
    const row = (n) => Array.from({ length: n }, (_, i) => (i === 0 ? '2026-12-01T00:00:00Z' : i === 1 ? 'completed' : '1')).join('\t');
    const placeable = summaryLine(`${older.join('\t')}\n${row(older.length)}\n${row(current.length)}\n`);
    if (placeable.line.includes(`node "${script}"`) && placeable.line.includes('--apply')) {
      pass('stats.mjs names the migration by its path in the code root, then --apply, when it can place every row');
    } else {
      fail(`stats.mjs drift line for placeable rows: ${JSON.stringify(placeable.line)}`);
    }
    const quoted = placeable.line.match(/`node "([^"]+)"`/);
    const dry = quoted
      ? spawnSync(NODE, [quoted[1]], { cwd: placeable.dataRoot, encoding: 'utf-8', timeout: 60_000, windowsHide: true, env: env(placeable.dataRoot) })
      : null;
    if (dry && dry.status === 0 && /header migrated:\s*true/.test(dry.stdout)) {
      pass('the printed command runs from the data root and previews the migration');
    } else {
      fail(`the printed command did not run from the data root: ${JSON.stringify(dry && `${dry.status} ${dry.stdout}${dry.stderr}`)}`);
    }
    rmSync(placeable.dataRoot, { recursive: true, force: true });

    // Rows the migration cannot place: a width no release wrote. It would pass them through and
    // rewrite the header over them, so --apply is not the advice; the rows stay excluded.
    const unplaceable = summaryLine(header + matchingRow + widerRow);
    if (!unplaceable.line.includes('--apply') && unplaceable.line.includes('stay excluded') && unplaceable.line.includes('aside')) {
      pass('stats.mjs does not recommend --apply for rows the migration cannot place, and points to the fallback');
    } else {
      fail(`stats.mjs drift line for unplaceable rows: ${JSON.stringify(unplaceable.line)}`);
    }
    rmSync(unplaceable.dataRoot, { recursive: true, force: true });
  }
} catch (err) {
  fail(`header-drift suite threw: ${err.message}`);
}
