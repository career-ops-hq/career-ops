// fix-report-links: rewrites only the Report cell of rows whose link points at a
// missing file (#4750). Child-process CLI tests against disposable data roots;
// fictional data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync, existsSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { fixReportLinks } from '../fix-report-links.mjs';
import { describeSpawn, exitedNonZero } from './helpers/describe-spawn.mjs';

const CODE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const HEADER = [
  '# Applications Tracker', '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
];
const row = (n, company, report, extra = '') =>
  `| ${n} | 2026-07-15 | ${company} | Coordinator | 3.2/5 | Applied | ❌ | ${report} | note ${n}${extra} |`;

function makeRoot() {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-fix-links-'));
  mkdirSync(join(root, 'data'), { recursive: true });
  mkdirSync(join(root, 'reports'), { recursive: true });
  return root;
}
const trackerPath = (root) => join(root, 'data', 'applications.md');
const bakPath = (root) => `${trackerPath(root)}.pre-fix-links.bak`;
const writeTracker = (root, lines, eol = '\n') => writeFileSync(trackerPath(root), lines.join(eol) + eol);
const tracker = (root) => readFileSync(trackerPath(root), 'utf-8');
function report(root, name) { writeFileSync(join(root, 'reports', name), '# Eval\n'); }
function run(root, args = [], envExtra = { CAREER_OPS_ROOT: root }) {
  const env = { ...process.env };
  for (const k of ['CAREER_OPS_ROOT', 'CAREER_OPS_DATA_DIR', 'CAREER_OPS_TRACKER']) delete env[k];
  Object.assign(env, envExtra);
  const r = spawnSync(process.execPath, [join(CODE_ROOT, 'fix-report-links.mjs'), ...args], { cwd: CODE_ROOT, env, encoding: 'utf-8', timeout: 30_000 });
  assert.equal(r.error, undefined);
  // Spread the real result, so describeSpawn() can still reach stdout, stderr,
  // signal and error. Returning only { status, out } made the failure message
  // print "(empty)" for both streams even when the script had written its
  // usage text (#5380).
  return { ...r, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}
const withRoot = (fn) => (t) => { const root = makeRoot(); try { fn(root, t); } finally { rmSync(root, { recursive: true, force: true }); } };

const DEAD = '[1](../reports/001-acme-widgets-2026-07-15.md)';

test('dry-run lists the row and leaves the file byte-identical', withRoot((root) => {
  writeTracker(root, [...HEADER, row(1, 'Acme Widgets', DEAD)]);
  const before = tracker(root);
  const r = run(root, ['--dry-run']);
  assert.equal(r.status, 0, describeSpawn(r));
  assert.match(r.out, /#1 Acme Widgets — Coordinator: \.\.\/reports\/001-acme-widgets-2026-07-15\.md/);
  assert.match(r.out, /1 dead report link\(s\) found/);
  assert.match(r.out, /dry-run/);
  assert.equal(tracker(root), before);
  assert.equal(existsSync(bakPath(root)), false, 'dry-run takes no backup');
}));

test('real run rewrites only the dead-link cell; backup holds the original bytes', withRoot((root) => {
  report(root, '002-bolt-gadgets-2026-07-15.md');
  writeTracker(root, [
    ...HEADER,
    row(2, 'Bolt Gadgets', '[2](../reports/002-bolt-gadgets-2026-07-15.md)'),
    row(1, 'Acme Widgets', DEAD),
    row(3, 'Cog Supplies', '—'),
  ]);
  const before = tracker(root);
  const r = run(root);
  assert.equal(r.status, 0, describeSpawn(r));
  assert.match(r.out, /1 dead report link\(s\) fixed/);
  assert.match(r.out, /applications\.md\.pre-fix-links\.bak/);
  assert.equal(readFileSync(bakPath(root), 'utf-8'), before);
  // Whole-file comparison: the only difference is the one cell.
  assert.equal(tracker(root), before.replace(`| ${DEAD} |`, '| — |'));
  assert.equal(tracker(root).split('\n').length, before.split('\n').length, 'row count and order unchanged');
}));

test('CRLF line endings and cell padding survive', withRoot((root) => {
  writeTracker(root, [...HEADER, row(1, 'Acme Widgets', DEAD)], '\r\n');
  const before = tracker(root);
  assert.ok(before.includes('\r\n'));
  const r = run(root);
  assert.equal(r.status, 0, describeSpawn(r));
  const after = tracker(root);
  assert.equal(after, before.replace(`| ${DEAD} |`, '| — |'));
  assert.equal(after.split('\n').length, after.split('\r\n').length, 'every LF is still part of a CRLF');
}));

test('existing report, em dash, N/A, hyphen and empty cells are left alone', withRoot((root) => {
  report(root, '001-acme-widgets-2026-07-15.md');
  writeTracker(root, [
    ...HEADER,
    row(1, 'Acme Widgets', DEAD),
    row(2, 'Bolt Gadgets', '—'),
    row(3, 'Cog Supplies', 'N/A'),
    row(4, 'Dyno Parts', '-'),
    row(5, 'Echo Tools', ''),
  ]);
  const before = tracker(root);
  const r = run(root);
  assert.equal(r.status, 0, describeSpawn(r));
  assert.match(r.out, /No changes needed/);
  assert.equal(tracker(root), before);
  assert.equal(existsSync(bakPath(root)), false, 'no backup when nothing changes');
}));

test('a link to a directory is treated as broken', withRoot((root) => {
  writeTracker(root, [...HEADER, row(1, 'Acme Widgets', '[1](../reports/)')]);
  const r = run(root);
  assert.equal(r.status, 0, describeSpawn(r));
  assert.match(tracker(root), /\| — \|/);
  assert.doesNotMatch(tracker(root), /\.\.\/reports\//);
}));

test('an uninspectable report target is preserved and reported separately', withRoot((root) => {
  const lines = [...HEADER, row(1, 'Acme Widgets', DEAD)];
  const result = fixReportLinks(lines, join(root, 'data'), root, {
    stat(path) {
      const error = new Error(`permission denied: ${path}`);
      error.code = 'EACCES';
      throw error;
    },
  });
  assert.deepEqual(result.lines, lines, 'an inconclusive inspection cannot erase the link');
  assert.equal(result.changed.length, 0);
  assert.equal(result.inspectionErrors.length, 1);
  assert.equal(result.inspectionErrors[0].link, '../reports/001-acme-widgets-2026-07-15.md');
  assert.equal(result.inspectionErrors[0].errors.length, 2);
  assert.ok(result.inspectionErrors[0].errors.every(({ error }) => error.code === 'EACCES'));
}));

// verify-pipeline shares that helper, but its Check 3 is a script with no stat
// to inject. So this case arranges a report that really cannot be inspected
// and runs the script against it (#4780).
//
// What "cannot be inspected" takes differs by platform. Both halves were
// measured rather than assumed:
//   POSIX    a directory with no search permission: stat on a file inside it
//            answers EACCES. Root is not bound by that.
//   Windows  denying the FILE alone, or the DIRECTORY alone, changes nothing:
//            stat still succeeds, because the parent's list right is enough to
//            read a child's attributes. Only a deny the children inherit makes
//            stat answer EPERM. An elevated token is not bound by that.
// The lock is checked by statting the file before the script runs. If it does
// not bind this process, the case is skipped by name, not passed.
function lockDirectory(dir) {
  if (process.platform === 'win32') {
    execFileSync('icacls', [dir, '/deny', '*S-1-1-0:(OI)(CI)(RX)'], { stdio: 'ignore' });
    return () => execFileSync('icacls', [dir, '/remove:d', '*S-1-1-0'], { stdio: 'ignore' });
  }
  chmodSync(dir, 0o000);
  return () => chmodSync(dir, 0o755);
}
function runVerify(root) {
  const env = { ...process.env };
  for (const k of ['CAREER_OPS_ROOT', 'CAREER_OPS_DATA_DIR', 'CAREER_OPS_TRACKER']) delete env[k];
  env.CAREER_OPS_ROOT = root;
  const r = spawnSync(process.execPath, [join(CODE_ROOT, 'verify-pipeline.mjs')], { cwd: CODE_ROOT, env, encoding: 'utf-8', timeout: 30_000 });
  assert.equal(r.error, undefined);
  // Spread the real result, so describeSpawn() can still reach stdout, stderr,
  // signal and error. Returning only { status, out } made the failure message
  // print "(empty)" for both streams even when the script had written its
  // usage text (#5380).
  return { ...r, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

test('verify-pipeline warns about a report it cannot inspect instead of passing it', (t) => {
  const root = makeRoot();
  const locked = join(root, 'locked');
  const reportFile = join(locked, '001-acme-widgets-2026-07-15.md');
  mkdirSync(locked);
  writeFileSync(reportFile, '# Eval\n');
  writeTracker(root, [...HEADER, row(1, 'Acme Widgets', '[1](../locked/001-acme-widgets-2026-07-15.md)')]);
  let unlock = () => {};
  try {
    // Control first: with the report readable, the same row is simply valid.
    const open = runVerify(root);
    assert.match(open.out, /All report links valid/, open.out);
    assert.doesNotMatch(open.out, /could not be inspected/);

    unlock = lockDirectory(locked);
    let code = null;
    try { statSync(reportFile); } catch (e) { code = e.code; }
    if (code === null || code === 'ENOENT' || code === 'ENOTDIR') {
      t.skip(`the lock does not bind this process (stat answered ${code ?? 'success'}): elevated shell or root`);
      return;
    }

    const shut = runVerify(root);
    assert.match(
      shut.out,
      /#1: Report could not be inspected \((EPERM|EACCES)\), so it may exist: \.\.\/locked\/001-acme-widgets-2026-07-15\.md/,
      shut.out,
    );
    assert.doesNotMatch(shut.out, /Report not found/, 'a report that cannot be inspected is not a missing one');
    assert.doesNotMatch(shut.out, /All report links valid/, 'and it is not a valid one either');
    assert.equal(shut.status, open.status, describeSpawn(shut, 'a warning does not change the exit code'));
  } finally {
    try { unlock(); } catch {}
    rmSync(root, { recursive: true, force: true });
  }
});

test('legacy root-relative link resolves from the data root', withRoot((root) => {
  report(root, '001-acme-widgets-2026-07-15.md');
  writeTracker(root, [
    ...HEADER,
    row(1, 'Acme Widgets', '[1](reports/001-acme-widgets-2026-07-15.md)'),
    row(2, 'Bolt Gadgets', '[2](reports/002-bolt-gadgets-2026-07-15.md)'),
  ]);
  const r = run(root);
  assert.equal(r.status, 0, describeSpawn(r));
  assert.match(r.out, /#2 Bolt Gadgets/);
  assert.doesNotMatch(r.out, /#1 Acme Widgets/);
  const after = tracker(root);
  assert.match(after, /\[1\]\(reports\/001-acme-widgets-2026-07-15\.md\)/);
  assert.doesNotMatch(after, /002-bolt-gadgets/);
}));

test('a cell with extra text or several links is skipped and reported, not rewritten', withRoot((root) => {
  const twoLinks = `${DEAD} [alt](../reports/gone.md)`;
  const withText = `see ${DEAD}`;
  writeTracker(root, [...HEADER, row(1, 'Acme Widgets', withText), row(2, 'Bolt Gadgets', twoLinks)]);
  const before = tracker(root);
  const r = run(root);
  assert.equal(r.status, 0, describeSpawn(r));
  assert.match(r.out, /2 row\(s\) skipped, please check by hand/);
  assert.match(r.out, /#1 .*Acme Widgets/);
  assert.match(r.out, /#2 .*Bolt Gadgets/);
  assert.match(r.out, /0 dead report link\(s\) fixed/);
  assert.equal(tracker(root), before);
}));

test('a live first link cannot hide a dead later link from manual review', withRoot((root) => {
  report(root, '001-acme-widgets-2026-07-15.md');
  const mixed = `${DEAD} [missing](../reports/missing.md)`;
  writeTracker(root, [...HEADER, row(1, 'Acme Widgets', mixed)]);
  const before = tracker(root);
  const r = run(root);
  assert.equal(r.status, 0, describeSpawn(r));
  assert.match(r.out, /1 row\(s\) skipped, please check by hand/);
  assert.match(r.out, /missing\.md/);
  assert.equal(tracker(root), before, 'ambiguous multi-link cell is never rewritten');
}));

test('idempotent: a second run changes nothing and says so', withRoot((root) => {
  writeTracker(root, [...HEADER, row(1, 'Acme Widgets', DEAD)]);
  assert.equal(run(root).status, 0);
  const afterFirst = tracker(root);
  const second = run(root);
  assert.equal(second.status, 0, describeSpawn(second));
  assert.match(second.out, /0 dead report link\(s\) fixed/);
  assert.match(second.out, /No changes needed/);
  assert.equal(tracker(root), afterFirst);
}));

test('unknown flag is rejected; --help prints usage', withRoot((root) => {
  writeTracker(root, [...HEADER, row(1, 'Acme Widgets', DEAD)]);
  const before = tracker(root);
  const bad = run(root, ['--dryrun']);
  assert.ok(exitedNonZero(bad), describeSpawn(bad, 'expected a non-zero exit'));
  assert.match(bad.out, /--dryrun/);
  assert.equal(tracker(root), before, 'a mistyped flag must not fall through to a live run');
  const help = run(root, ['--help']);
  assert.equal(help.status, 0, describeSpawn(help));
  assert.match(help.out, /Usage: node fix-report-links\.mjs/);
}));

test('extra Via/URL columns: the Report column is found by header name', withRoot((root) => {
  writeFileSync(trackerPath(root), [
    '| # | Date | Company | Role | Score | Status | PDF | Via | Report | Notes | URL |',
    '|---|------|---------|------|-------|--------|-----|-----|--------|-------|-----|',
    `| 1 | 2026-07-15 | Acme Widgets | Coordinator | 3.2/5 | Applied | ❌ | Hays | ${DEAD} | n | https://example.com/1 |`,
    '',
  ].join('\n'));
  const r = run(root);
  assert.equal(r.status, 0, describeSpawn(r));
  assert.equal(tracker(root).split('\n')[2],
    '| 1 | 2026-07-15 | Acme Widgets | Coordinator | 3.2/5 | Applied | ❌ | Hays | — | n | https://example.com/1 |');
}));

test('aliased header names still locate the Report column', withRoot((root) => {
  writeFileSync(trackerPath(root), [
    '| # | Fecha | Empresa | Puesto | Score | Estado | PDF | Informe | Notas |',
    '|---|-------|---------|--------|-------|--------|-----|---------|-------|',
    row(1, 'Acme Widgets', DEAD),
    '',
  ].join('\n'));
  const r = run(root);
  assert.equal(r.status, 0, describeSpawn(r));
  assert.match(tracker(root), /\| — \| note 1 \|/);
}));

test('tracker with no Report column: nothing to do, exit 0, file untouched', withRoot((root) => {
  const lines = [
    '| # | Date | Company | Role | Score | Status | Notes |',
    '|---|------|---------|------|-------|--------|-------|',
    `| 1 | 2026-07-15 | Acme Widgets | Coordinator | 3.2/5 | Applied | ${DEAD} |`,
    '',
  ].join('\n');
  writeFileSync(trackerPath(root), lines);
  const r = run(root);
  assert.equal(r.status, 0, describeSpawn(r));
  assert.match(r.out, /no Report column/);
  assert.equal(tracker(root), lines);
  assert.equal(existsSync(bakPath(root)), false);
}));

test('no tracker file: exit 0 with a message', withRoot((root) => {
  const r = run(root);
  assert.equal(r.status, 0, describeSpawn(r));
  assert.match(r.out, /No applications\.md found/);
}));

test('data-root override works with cwd = code root (tracker read and written under CAREER_OPS_ROOT)', withRoot((root) => {
  writeTracker(root, [...HEADER, row(1, 'Acme Widgets', '[1](reports/gone.md)')]);
  const r = run(root, [], { CAREER_OPS_ROOT: root });
  assert.equal(r.status, 0, describeSpawn(r));
  assert.match(tracker(root), /\| — \|/);
  assert.ok(existsSync(bakPath(root)), 'backup sits next to the data-root tracker');
}));

test('CAREER_OPS_TRACKER override is honored', withRoot((root) => {
  const custom = join(root, 'elsewhere.md');
  writeFileSync(custom, [...HEADER, row(1, 'Acme Widgets', '[1](../reports/gone.md)'), ''].join('\n'));
  const r = run(root, [], { CAREER_OPS_ROOT: root, CAREER_OPS_TRACKER: custom });
  assert.equal(r.status, 0, describeSpawn(r));
  assert.match(readFileSync(custom, 'utf-8'), /\| — \|/);
}));

test('a symlinked CAREER_OPS_TRACKER: the backup sits beside the real file and holds its original bytes', withRoot((root, t) => {
  // CodeRabbit (PR #4751): copying the link path would put the .bak beside the
  // link; the backup must follow the transaction's canonical path instead.
  const realDir = join(root, 'real');
  mkdirSync(realDir);
  const real = join(realDir, 'applications.md');
  const original = [...HEADER, row(1, 'Acme Widgets', '[1](../reports/gone.md)'), ''].join('\n');
  writeFileSync(real, original);
  const linkDir = join(root, 'linked');
  mkdirSync(linkDir);
  const link = join(linkDir, 'applications.md');
  try { symlinkSync(real, link); } catch (e) {
    if (e.code === 'EPERM' || e.code === 'EACCES') { t.skip(`this account cannot create a symlink (${e.code})`); return; }
    throw e;
  }
  const r = run(root, [], { CAREER_OPS_ROOT: root, CAREER_OPS_TRACKER: link });
  assert.equal(r.status, 0, describeSpawn(r));
  assert.match(readFileSync(real, 'utf-8'), /\| — \|/, 'the real file was rewritten');
  assert.equal(readFileSync(`${real}.pre-fix-links.bak`, 'utf-8'), original, 'backup beside the real file, original bytes');
  assert.equal(existsSync(`${link}.pre-fix-links.bak`), false, 'no backup beside the link');
}));

test('a symlinked tracker FILE: links resolve from the link\'s own folder, not only the target\'s (#5374)', withRoot((root, t) => {
  // The tracker lives in another repo and data/applications.md links to it;
  // reports/ sits next to the link, not next to the target. Editors resolve
  // ../reports/ from data/, so both scripts must too.
  const privateData = join(root, 'private', 'data');
  mkdirSync(privateData, { recursive: true });
  const real = join(privateData, 'applications.md');
  report(root, '001-acme-widgets-2026-07-15.md');
  const original = [...HEADER, row(1, 'Acme Widgets', DEAD), row(2, 'Bolt Gadgets', '[2](../reports/gone.md)'), ''].join('\n');
  writeFileSync(real, original);
  try { symlinkSync(real, trackerPath(root)); } catch (e) {
    if (e.code === 'EPERM' || e.code === 'EACCES') { t.skip(`this account cannot create a symlink (${e.code})`); return; }
    throw e;
  }
  assert.equal(existsSync(join(privateData, '..', 'reports')), false, 'no reports/ next to the target');

  const r = run(root);
  assert.equal(r.status, 0, describeSpawn(r));
  assert.doesNotMatch(r.out, /#1 Acme Widgets/, 'the live link is not rewritten');
  assert.match(r.out, /#2 Bolt Gadgets/, 'a genuinely dead link still is');
  assert.match(r.out, /1 dead report link\(s\) fixed/);
  assert.match(readFileSync(real, 'utf-8'), /\[1\]\(\.\.\/reports\/001-acme-widgets-2026-07-15\.md\)/);

  const v = runVerify(root);
  assert.doesNotMatch(v.out, /Report not found/, v.out);
  assert.match(v.out, /All report links valid/, v.out);
}));

// A row whose cells are tab-separated, or that is indented, is a live
// application: verify-pipeline.mjs (Check 3) names its dead Report link and
// set-status and the dashboard read it. This repair read the tracker with the
// pipe-only split, so it reported "0 dead report link(s) found" over a row the
// checker had just flagged: the tool that exists to fix what Check 3 reports
// never reached it.
test('a tab-separated row with a dead link is repaired, and keeps its tabs', withRoot((root) => {
  const tabRow = '| 2\t2026-07-15\tBeta Corp\tCoordinator\t3.2/5\tApplied\t❌\t' + DEAD + '\tnote 2 |';
  writeTracker(root, [...HEADER, row(1, 'Acme', '[1](../reports/001-acme.md)'), tabRow]);
  report(root, '001-acme.md');

  const preview = run(root, ['--dry-run']);
  assert.equal(preview.status, 0, describeSpawn(preview));
  assert.match(preview.out, /#2 .*Beta Corp/, `dry-run must name the tab row: ${preview.out}`);

  const fixed = run(root);
  assert.equal(fixed.status, 0, describeSpawn(fixed));
  const after = tracker(root).split('\n');
  assert.equal(after[5], '| 2\t2026-07-15\tBeta Corp\tCoordinator\t3.2/5\tApplied\t❌\t—\tnote 2 |');
  assert.equal(after[4], row(1, 'Acme', '[1](../reports/001-acme.md)'), 'the other row is untouched');
}));

test('an indented row with a dead link is repaired, and keeps its indent', withRoot((root) => {
  writeTracker(root, [...HEADER, '  ' + row(3, 'Gamma', DEAD)]);
  const fixed = run(root);
  assert.equal(fixed.status, 0, describeSpawn(fixed));
  const after = tracker(root).split('\n');
  assert.equal(after[4], '  ' + row(3, 'Gamma', '—'), 'the row keeps its leading spaces and every other cell');
}));

test('a row whose dead link sits in a tab cell with a pipe in Notes is repaired in place', withRoot((root) => {
  // No closing pipe: with one, three pipes make the line ambiguous with a pipe
  // row and trackerRowSeparator reads it as pipes.
  const tabRow = '| 4\t2026-07-15\tDelta\tCoordinator\t3.2/5\tApplied\t❌\t' + DEAD + '\tasked about C|C++';
  writeTracker(root, [...HEADER, tabRow]);
  const fixed = run(root);
  assert.equal(fixed.status, 0, describeSpawn(fixed));
  const after = tracker(root).split('\n');
  assert.equal(after[4], '| 4\t2026-07-15\tDelta\tCoordinator\t3.2/5\tApplied\t❌\t—\tasked about C|C++');
}));

// An indented header with a custom column order: the plain resolve gives the
// legacy map, where the Report index is the PDF cell. A row that only reads in
// the indented layout must be indexed with the header that reads in that layout,
// or the repair replaces the PDF flag and leaves the dead link in place.
test('an indented header with a custom order maps the row it belongs to', withRoot((root) => {
  const header = '  | # | Date | Company | Role | Location | Score | Status | PDF | Report | Notes |';
  const sep = '  |---|------|---------|------|----------|-------|--------|-----|--------|-------|';
  const row5 = '  | 5 | 2026-07-15 | Epsilon | Coordinator | Remote | 3.2/5 | Applied | ❌ | ' + DEAD + ' | note 5 |';
  writeTracker(root, [header, sep, row5]);
  const fixed = run(root);
  assert.equal(fixed.status, 0, describeSpawn(fixed));
  const after = tracker(root).split('\n');
  assert.equal(after[2], row5.replace(DEAD, '—'), 'the Report cell is replaced and the PDF cell is not');
}));

// A layout with Notes before Report: the reader folds a pipe typed into Notes
// back into that cell, so the raw split's Report index points at the note's tail.
test('a pipe in Notes does not move the Report cell', withRoot((root) => {
  const header = '| # | Date | Company | Role | Score | Status | Notes | PDF | Report |';
  const sep = '|---|------|---------|------|-------|--------|-------|-----|--------|';
  const row6 = '| 6 | 2026-07-15 | Zeta | Coordinator | 3.2/5 | Applied | asked about C|C++ | ❌ | ' + DEAD + ' |';
  writeTracker(root, [header, sep, row6]);
  const fixed = run(root);
  assert.equal(fixed.status, 0, describeSpawn(fixed));
  const after = tracker(root).split('\n');
  assert.equal(after[2], row6.replace(DEAD, '—'), 'the dead link is replaced, not the note');
}));

// A tracker file can hold an example table above the real header. The example
// supplies a map with the columns in another order, so a row read with it has the
// Report index on the PDF cell: the repair then overwrites the PDF flag and leaves
// the dead link. The map has to come from the tracker's own table.
test('an example table above the header does not supply the column map', withRoot((root) => {
  // The example carries a Location column, so its Report index is one past the
  // tracker's: read with it, the tracker row's Notes cell is taken for Report.
  const exampleHeader = '| # | Date | Company | Role | Location | Score | Status | PDF | Report | Notes |';
  const exampleSep = '|---|---|---|---|---|---|---|---|---|---|';
  const exampleRow = '| 9 | 2026-01-09 | Example Co | Example Role | Remote | 9.9/5 | Hired | ✅ | — | example |';
  const row7 = '| 7 | 2026-07-15 | Eta | Coordinator | 3.2/5 | Applied | ❌ | ' + DEAD + ' | note 7 |';
  writeTracker(root, [exampleHeader, exampleSep, exampleRow, '', ...HEADER, row7]);
  const fixed = run(root);
  assert.equal(fixed.status, 0, describeSpawn(fixed));
  const after = tracker(root).split('\n');
  assert.equal(after[8], row7.replace(DEAD, '—'), 'the tracker row is repaired with the tracker map');
  assert.equal(after[2], exampleRow, 'the example table is untouched');
}));

// The Report index belongs to the table it was read from. Applied to every line,
// it reaches an example pasted above the tracker: on a different column order the
// example's Notes cell is the Report index, and a link in that note was replaced
// with the "no report" marker (coderabbit Major on #10433).
test('fixReportLinks leaves an example table above the tracker alone', () => {
  const root = makeRoot();
  try {
    report(root, '1-acme.md');
    const lines = [
      '# Applications Tracker', '',
      '| # | Date | Company | Role | Score | Status | PDF | Notes | Report |',
      '|---|------|---------|------|-------|--------|-----|--------|--------|',
      '| 9 | 2026-01-09 | Example Co | Coordinator | 9.9/5 | Hired | ✅ | [guide](guide.md) | — |',
      '',
      '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
      '|---|------|---------|------|-------|--------|-----|--------|-------|',
      '| 1 | 2026-07-15 | Acme | Coordinator | 3.2/5 | Applied | ❌ | [1](reports/1-acme.md) | note 1 |',
      '| 2 | 2026-07-16 | Beta | Coordinator | 3.3/5 | Applied | ❌ | [2](reports/2-gone.md) | note 2 |',
    ];
    const result = fixReportLinks(lines, join(root, 'data'), root);
    assert.equal(result.lines[4], lines[4], 'the example row is not touched');
    assert.ok(result.lines[8].includes('[1](reports/1-acme.md)'), 'a live report link is kept');
    // The whole row, not just the absence of the filename: a Report cell that was
    // emptied instead of repaired to the "no report" marker would pass a check
    // that only looks for the dead link (coderabbit Minor on #10433).
    assert.equal(result.lines[9], lines[9].replace('[2](reports/2-gone.md)', '—'),
      'a live dead report link is repaired in place, and no other cell of the row changes');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// A tracker written as an indented block loses the selection to a flush-left
// example above it. The repair stays inside the selected table - that is the fix
// for the example's cells being rewritten - but the tracker's own dead links were
// then left alone with nothing in the output saying so (coderabbit Minor on
// #10433). They are listed for a human now, and not rewritten.
test('fixReportLinks lists the rows of a table it did not select', () => {
  const root = makeRoot();
  try {
    report(root, '1-acme.md');
    const lines = [
      '# Applications Tracker', '',
      '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
      '|---|------|---------|------|-------|--------|-----|--------|-------|',
      '| 8 | 2026-01-08 | Example Co | Coordinator | 9.1/5 | Hired | ✅ | — | example |',
      '| 9 | 2026-01-09 | Example Co | Coordinator | 9.9/5 | Hired | ✅ | — | example |',
      '',
      '  | # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
      '  |---|------|---------|------|-------|--------|-----|--------|-------|',
      '  | 2 | 2026-07-16 | Beta | Coordinator | 3.3/5 | Applied | ❌ | [2](reports/2-gone.md) | note 2 |',
    ];
    const result = fixReportLinks(lines, join(root, 'data'), root);
    const listed = result.skipped.filter((s) => s.num === 2);
    assert.equal(result.changed.length, 0, 'nothing outside the selected table is rewritten');
    assert.equal(result.lines[10], lines[10], 'the indented tracker row is untouched');
    assert.equal(listed.length, 1, 'the row is listed for review');
    assert.match(listed[0].reason, /not selected as the tracker/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The unselected table is read with its own header, not the selected table's
// map: an indented example that orders its columns differently had its Report
// cell read from the wrong index, so its dead link was reported as a live one
// and the row never reached the list a human is meant to see (coderabbit Minor
// on #10433).
test('fixReportLinks reads an unselected table with its own column order', () => {
  const root = makeRoot();
  try {
    const lines = [
      '# Applications Tracker', '',
      '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
      '|---|------|---------|------|-------|--------|-----|--------|-------|',
      '| 1 | 2026-07-15 | Acme | Coordinator | 3.2/5 | Applied | ❌ | — | note 1 |',
      '',
      '  | # | Date | Company | Role | Score | Status | PDF | Notes | Report |',
      '  |---|------|---------|------|-------|--------|-----|-------|--------|',
      '  | 2 | 2026-07-16 | Beta | Coordinator | 3.3/5 | Applied | ❌ | note 2 | [2](reports/2-gone.md) |',
    ];
    const result = fixReportLinks(lines, join(root, 'data'), root);
    const listed = result.skipped.filter((s) => s.num === 2);
    assert.equal(result.changed.length, 0, 'nothing outside the selected table is rewritten');
    assert.equal(listed.length, 1, 'the reordered table row is listed for review');
    assert.match(listed[0].link, /2-gone\.md/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// A row in an unselected table that could not be inspected is recorded, not
// dropped: the row appeared in neither `skipped` nor `inspectionErrors`, so a
// report link nobody could read vanished from the output entirely (coderabbit
// Minor on #10433).
test('fixReportLinks records an inspection failure in an unselected table', () => {
  const root = makeRoot();
  try {
    const lines = [
      '# Applications Tracker', '',
      '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
      '|---|------|---------|------|-------|--------|-----|--------|-------|',
      '| 1 | 2026-07-15 | Acme | Coordinator | 3.2/5 | Applied | ❌ | — | note 1 |',
      '',
      '  | # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
      '  |---|------|---------|------|-------|--------|-----|--------|-------|',
      '  | 2 | 2026-07-16 | Beta | Coordinator | 3.3/5 | Applied | ❌ | [2](reports/2-locked.md) | note 2 |',
    ];
    const denied = () => { const e = new Error('EACCES: permission denied'); e.code = 'EACCES'; throw e; };
    const result = fixReportLinks(lines, join(root, 'data'), root, { stat: denied });
    const failures = result.inspectionErrors.filter((e) => e.num === 2);
    assert.equal(failures.length, 1, 'the uninspectable row is reported');
    assert.equal(result.changed.length, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
