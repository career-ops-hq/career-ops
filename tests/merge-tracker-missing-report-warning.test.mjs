// merge-tracker: a TSV row whose report link points at a missing file is still
// merged (never lose an application record), but the merge says so (#4748).
// Child-process CLI tests against disposable data roots; fictional data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync, renameSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const CODE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const HEADER = [
  '# Applications Tracker', '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|', '',
].join('\n');

function makeRoot() {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-missing-report-'));
  mkdirSync(join(root, 'data'), { recursive: true });
  mkdirSync(join(root, 'reports'), { recursive: true });
  mkdirSync(join(root, 'batch', 'tracker-additions'), { recursive: true });
  writeFileSync(join(root, 'data', 'applications.md'), HEADER);
  return root;
}
function addTsv(root, report) {
  writeFileSync(
    join(root, 'batch', 'tracker-additions', '001-acme-widgets.tsv'),
    `num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\n1\t2026-07-15\tAcme Widgets\tCoordinator\tApplied\t3.2/5\t❌\t${report}\tsynthetic\n`,
  );
}
function run(root, args = [], envExtra = { CAREER_OPS_ROOT: root }) {
  const env = { ...process.env, ...envExtra };
  for (const k of ['CAREER_OPS_DATA_DIR', 'CAREER_OPS_TRACKER', 'CAREER_OPS_ADDITIONS', 'CAREER_OPS_BATCH_STATE', 'CAREER_OPS_PDF_INDEX']) delete env[k];
  if (!('CAREER_OPS_ROOT' in envExtra)) delete env.CAREER_OPS_ROOT;
  // The default batch-state.tsv is the checkout's, so a developer's own batch
  // history could decide whether a fixture row merges. Name the fixture's.
  env.CAREER_OPS_BATCH_STATE = join(root, 'batch', 'batch-state.tsv');
  const r = spawnSync(process.execPath, [join(CODE_ROOT, 'merge-tracker.mjs'), ...args], { cwd: CODE_ROOT, env, encoding: 'utf-8', timeout: 30_000 });
  assert.equal(r.error, undefined);
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}
const tracker = (root) => readFileSync(join(root, 'data', 'applications.md'), 'utf-8');
const withRoot = (fn) => (t) => { const root = makeRoot(); try { fn(root, t); } finally { rmSync(root, { recursive: true, force: true }); } };
const WARN = /report link "[^"]*" does not resolve/;

test('missing report: row is merged unchanged and a warning names it', withRoot((root) => {
  addTsv(root, '[1](reports/001-acme-widgets-2026-07-15.md)');
  const r = run(root);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, WARN);
  assert.match(r.out, /Acme Widgets/);
  assert.match(r.out, /001-acme-widgets-2026-07-15\.md/);
  assert.match(r.out, /1 row\(s\) link to a report that is not on disk/);
  assert.match(tracker(root), /Acme Widgets.*\[1\]\(\.\.\/reports\/001-acme-widgets-2026-07-15\.md\)/, 'row kept with its link, not rewritten');
}));

test('present report under an external data root (cwd = code root): no warning', withRoot((root) => {
  writeFileSync(join(root, 'reports', '001-acme-widgets-2026-07-15.md'), '# Eval\n**URL:** N/A\n');
  addTsv(root, '[1](reports/001-acme-widgets-2026-07-15.md)');
  const r = run(root);
  assert.equal(r.status, 0, r.out);
  assert.doesNotMatch(r.out, WARN);
  assert.doesNotMatch(r.out, /not on disk/);
}));

test('first merge with no tracker yet: only the report that is not on disk warns', withRoot((root) => {
  // The merge creates data/applications.md, so ../reports/ links resolve from data/.
  rmSync(join(root, 'data'), { recursive: true });
  writeFileSync(join(root, 'reports', '001-acme-widgets-2026-07-15.md'), '# Eval\n**URL:** N/A\n');
  addTsv(root, '[1](reports/001-acme-widgets-2026-07-15.md)');
  writeFileSync(
    join(root, 'batch', 'tracker-additions', '002-globex.tsv'),
    'num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\n2\t2026-07-16\tGlobex\tAnalyst\tApplied\t3.0/5\t❌\t[2](reports/002-globex-2026-07-16.md)\tsynthetic\n',
  );
  const r = run(root);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /Created .*data[\\/]applications\.md/);
  assert.doesNotMatch(r.out, /001-acme-widgets-2026-07-15\.md" does not resolve/);
  assert.match(r.out, /002-globex-2026-07-16\.md" does not resolve/);
  assert.match(r.out, /1 row\(s\) link to a report that is not on disk/);
}));

test('first merge into a symlinked data/: a report on disk does not warn (#3169)', withRoot((root, t) => {
  // data/ links into another folder; ../reports/ resolves from data/ as written.
  const privateData = join(root, 'private', 'data');
  mkdirSync(privateData, { recursive: true });
  rmSync(join(root, 'data'), { recursive: true });
  try { symlinkSync(privateData, join(root, 'data'), 'junction'); } catch (e) {
    if (e.code === 'EPERM' || e.code === 'EACCES') { t.skip(`this account cannot create a symlink (${e.code})`); return; }
    throw e;
  }
  writeFileSync(join(root, 'reports', '001-acme-widgets-2026-07-15.md'), '# Eval\n**URL:** N/A\n');
  addTsv(root, '[1](reports/001-acme-widgets-2026-07-15.md)');
  const r = run(root);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /Created /);
  assert.doesNotMatch(r.out, WARN);
  assert.doesNotMatch(r.out, /not on disk/);
  assert.match(readFileSync(join(privateData, 'applications.md'), 'utf-8'), /Acme Widgets/, 'the row was merged into the real file');
}));

test('no-report sentinels do not warn', withRoot((root) => {
  for (const cell of ['—', 'N/A', '-', '']) {
    addTsv(root, cell);
    const r = run(root);
    assert.equal(r.status, 0, r.out);
    assert.doesNotMatch(r.out, WARN, `sentinel ${cell}`);
    assert.doesNotMatch(r.out, /not on disk/, `sentinel ${cell}`);
  }
}));

test('a ../../ link that only resolves after leading ../ are stripped still warns (matches verify-pipeline)', withRoot((root) => {
  // A file sitting at the data root, reached by a link that escapes it. verify-pipeline
  // resolves from the tracker dir and the data root and flags this link, so merge-tracker must too.
  writeFileSync(join(root, 'stray.md'), '# not a report\n');
  addTsv(root, '[1](../../stray.md)');
  const r = run(root);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, WARN);
  assert.match(r.out, /\.\.\/\.\.\/stray\.md/);
}));

test('a link to a directory is not a report: merge-tracker warns and verify-pipeline flags the same row', withRoot((root) => {
  // reports/ exists as a directory under the data root; an existence-only check would accept it.
  addTsv(root, '[1](reports/)');
  const merged = run(root);
  assert.equal(merged.status, 0, merged.out);
  assert.match(merged.out, WARN);

  const env = { ...process.env, CAREER_OPS_ROOT: root };
  for (const k of ['CAREER_OPS_DATA_DIR', 'CAREER_OPS_TRACKER', 'CAREER_OPS_PDF_INDEX']) delete env[k];
  const v = spawnSync(process.execPath, [join(CODE_ROOT, 'verify-pipeline.mjs')], { cwd: CODE_ROOT, env, encoding: 'utf-8', timeout: 30_000 });
  assert.equal(v.error, undefined);
  assert.match(`${v.stdout}${v.stderr}`, /Report not found: (?:\.\.\/)?reports\//, 'verify-pipeline must agree with the merge-time warning');
}));

test('--dry-run reports the warning and writes nothing', withRoot((root) => {
  addTsv(root, '[1](reports/001-acme-widgets-2026-07-15.md)');
  const before = tracker(root);
  const r = run(root, ['--dry-run']);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, WARN);
  assert.equal(tracker(root), before, 'tracker untouched');
  assert.ok(existsSync(join(root, 'batch', 'tracker-additions', '001-acme-widgets.tsv')), 'TSV not archived');
}));

test('a symlinked tracker FILE: a link that resolves from the link\'s own folder does not warn (#5374)', withRoot((root, t) => {
  // data/applications.md links into another repo; reports/ sits next to the
  // link, not next to the target, and ../reports/ resolves from data/.
  const privateData = join(root, 'private', 'data');
  mkdirSync(privateData, { recursive: true });
  const real = join(privateData, 'applications.md');
  renameSync(join(root, 'data', 'applications.md'), real);
  try { symlinkSync(real, join(root, 'data', 'applications.md')); } catch (e) {
    if (e.code === 'EPERM' || e.code === 'EACCES') { t.skip(`this account cannot create a symlink (${e.code})`); return; }
    throw e;
  }
  writeFileSync(join(root, 'reports', '001-acme-widgets-2026-07-15.md'), '# Eval\n**URL:** N/A\n');
  addTsv(root, '[1](../reports/001-acme-widgets-2026-07-15.md)');
  const r = run(root);
  assert.equal(r.status, 0, r.out);
  assert.doesNotMatch(r.out, WARN);
  assert.doesNotMatch(r.out, /not on disk/);
  assert.match(readFileSync(real, 'utf-8'), /Acme Widgets/, 'the row was merged into the real file');
}));
