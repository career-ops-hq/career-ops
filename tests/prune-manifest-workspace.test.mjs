// tests/prune-manifest-workspace.test.mjs — a prune measures the manifest's rows
// against the base the manifest writer used, and each case says which row it
// expects to go.
//
// data/pdf-index.tsv holds paths relative to the workspace generate-pdf.mjs wrote
// them from: the workspace its TRACKER lives in, whatever CAREER_OPS_PDF_INDEX
// names. Taking that base from the manifest's own folder went wrong for an
// overridden index, and taking it from the tracker went wrong for a linked one,
// so every case here names the row it expects to prune rather than counting: a
// count of one passes just as well when the wrong row is the one that goes
// (santifer's review on #9677, CodeRabbit on #8898 and #9677).
//
// Run: node test-all.mjs --only prune-manifest-workspace
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { pass, fail } from './helpers.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

console.log('\n--prune measures the manifest against the base the writer used');

const checkout = realpathSync(mkdtempSync(join(tmpdir(), 'cops-prune-ws-')));
const linked = realpathSync(mkdtempSync(join(tmpdir(), 'cops-prune-linked-')));
const TRACKER = [
  '# Applications Tracker',
  '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
  '| 1 | 2026-06-25 | Globex | Data Eng | 4.0/5 | Evaluated | ❌ | [9](../reports/009-globex.md) | |',
  '| 2 | 2026-06-26 | Initech | SRE | 4.0/5 | Evaluated | ❌ | [10](../reports/010-initech.md) | |',
  '',
].join('\n');
const MANIFEST = [
  '# report\tpdf\thtml\tformat\tdate',
  '9\toutput/9-globex-cv.pdf\toutput/9-globex.html\ta4\t2026-06-25',
  '10\toutput/10-initech-cv.pdf\toutput/10-initech.html\ta4\t2026-06-26',
  '',
].join('\n');
const LIVE_ROW = 'output/9-globex-cv.pdf';
const DEAD_ROW = 'output/10-initech-cv.pdf';

/** The paths a dry run says it would prune, in the order it says them. */
const prunedRows = (out) => out.split('\n')
  .filter((line) => line.includes('would prune:'))
  .map((line) => line.split('would prune:')[1].trim().split(/\s/)[0]);

/** One dry run, with the per-row lines the assertions read. */
const runPrune = async (options) => {
  let out = '';
  const logger = { log: (line) => { out += `${line}\n`; }, error: (line) => { out += `${line}\n`; } };
  const code = await syncTrackerPdfFlags({ ...options, flags: { prune: true, dryRun: true }, logger });
  return { code, out, rows: prunedRows(out) };
};

/** One case: the rows must be exactly `expected`, and no other row may appear. */
const expectRows = (label, { code, out, rows }, expected) => {
  if (code === 0 && JSON.stringify(rows) === JSON.stringify(expected)) {
    pass(label);
    return;
  }
  fail(`${label}: exit ${code}, pruned ${JSON.stringify(rows)} (expected ${JSON.stringify(expected)})${out ? ` — ${out.trim().slice(0, 160)}` : ''}`);
};

for (const dir of [checkout, linked]) {
  mkdirSync(join(dir, 'data'), { recursive: true });
  mkdirSync(join(dir, 'output'), { recursive: true });
  mkdirSync(join(dir, 'reports'), { recursive: true });
  writeFileSync(join(dir, 'data', 'applications.md'), TRACKER);
}
// Only report 9's PDF exists; report 10's is gone, so exactly one row is stale.
writeFileSync(join(checkout, 'output', '9-globex-cv.pdf'), '%PDF-1.4\n');
writeFileSync(join(checkout, 'data', 'pdf-index.tsv'), MANIFEST);
// The checkout's own tracker stays in place; the calls below name the other
// workspace's tracker directly, the way a linked data/ leaves it (#5374). No
// file symlink is needed, so the suite runs without that privilege.

const saved = { tracker: process.env.CAREER_OPS_TRACKER, index: process.env.CAREER_OPS_PDF_INDEX };
process.env.CAREER_OPS_TRACKER = join(linked, 'data', 'applications.md');
delete process.env.CAREER_OPS_PDF_INDEX;

let syncTrackerPdfFlags;
try {
  ({ syncTrackerPdfFlags } = await import('../sync-pdf-flags.mjs'));

  // ── the linked tracker ───────────────────────────────────────────────────
  // The CLI resolves the tracker from the environment, so with an inherited
  // CAREER_OPS_TRACKER the caller's appsFile names the other workspace while the
  // manifest and data root name this one.
  const linkedRun = await runPrune({
    appsFile: join(linked, 'data', 'applications.md'),
    pdfManifest: join(checkout, 'data', 'pdf-index.tsv'),
    dataRoot: checkout,
  });
  expectRows('--prune keeps a live row beside a linked tracker and prunes only the missing one', linkedRun, [DEAD_ROW]);
  if (readFileSync(join(checkout, 'data', 'pdf-index.tsv'), 'utf-8') === MANIFEST) {
    pass('a dry run leaves the manifest as it was');
  } else {
    fail('the dry run rewrote the manifest');
  }
  if (!existsSync(join(linked, 'data', 'pdf-index.tsv'))) {
    pass('nothing was written into the linked workspace');
  } else {
    fail('the prune wrote into the linked workspace');
  }
} finally {
  if (saved.tracker === undefined) delete process.env.CAREER_OPS_TRACKER; else process.env.CAREER_OPS_TRACKER = saved.tracker;
  if (saved.index === undefined) delete process.env.CAREER_OPS_PDF_INDEX; else process.env.CAREER_OPS_PDF_INDEX = saved.index;
  rmSync(checkout, { recursive: true, force: true });
  rmSync(linked, { recursive: true, force: true });
}

// ── the base the manifest writer used ───────────────────────────────────────
// generate-pdf.mjs records rows relative to the workspace its TRACKER lives in,
// whatever CAREER_OPS_PDF_INDEX points the manifest at. Prune has to measure from
// that same base, or a live row in an overridden manifest looks missing and
// --write drops it.
const writerWs = realpathSync(mkdtempSync(join(tmpdir(), 'cops-prune-writer-')));
const indexWs = realpathSync(mkdtempSync(join(tmpdir(), 'cops-prune-index-')));
const savedOverride = { tracker: process.env.CAREER_OPS_TRACKER, index: process.env.CAREER_OPS_PDF_INDEX };
try {
  for (const dir of [writerWs, indexWs]) {
    mkdirSync(join(dir, 'data'), { recursive: true });
    mkdirSync(join(dir, 'output'), { recursive: true });
    mkdirSync(join(dir, 'reports'), { recursive: true });
  }
  writeFileSync(join(writerWs, 'data', 'applications.md'), TRACKER);
  writeFileSync(join(indexWs, 'data', 'applications.md'), TRACKER);
  // The live row's PDF is where the writer put it, under the tracker's workspace.
  // The manifest itself lives in the other workspace.
  writeFileSync(join(writerWs, 'output', '9-globex-cv.pdf'), '%PDF-1.4\n');
  writeFileSync(join(indexWs, 'data', 'pdf-index.tsv'), MANIFEST);

  // An inherited CAREER_OPS_TRACKER must not decide the base for a manifest the
  // caller named.
  process.env.CAREER_OPS_TRACKER = join(indexWs, 'data', 'applications.md');
  delete process.env.CAREER_OPS_PDF_INDEX;

  // The CLI's own shape: the tracker workspace is the base, the index the override.
  expectRows(
    "an overridden manifest is measured from the writer's workspace",
    await runPrune({
      appsFile: join(writerWs, 'data', 'applications.md'),
      pdfManifest: join(indexWs, 'data', 'pdf-index.tsv'),
      dataRoot: writerWs,
    }),
    [DEAD_ROW],
  );

  // A manifest outside a data/ directory falls back to the tracker the caller
  // gave, not to CAREER_OPS_TRACKER (set to indexWs above).
  writeFileSync(join(indexWs, 'index.tsv'), MANIFEST);
  expectRows(
    "a custom manifest keeps the caller's tracker as its base",
    await runPrune({
      appsFile: join(writerWs, 'data', 'applications.md'),
      pdfManifest: join(indexWs, 'index.tsv'),
      dataRoot: writerWs,
    }),
    [DEAD_ROW],
  );

  // The CLI itself: CAREER_OPS_PDF_INDEX moves the manifest to another workspace
  // while CAREER_OPS_TRACKER keeps the writer's base.
  process.env.CAREER_OPS_TRACKER = join(writerWs, 'data', 'applications.md');
  process.env.CAREER_OPS_PDF_INDEX = join(indexWs, 'data', 'pdf-index.tsv');
  let cliOut = '';
  try {
    cliOut = execFileSync(process.execPath, [join(ROOT, 'sync-pdf-flags.mjs'), '--prune'], { encoding: 'utf-8' });
  } catch (err) {
    cliOut = String(err.message);
  }
  expectRows(
    "the CLI measures an overridden index from the tracker's workspace",
    { code: 0, out: cliOut, rows: prunedRows(cliOut) },
    [DEAD_ROW],
  );

  // No dataRoot at all: the base is the tracker's workspace, resolved through the
  // import the module dropped. With CAREER_OPS_TRACKER naming the other
  // workspace, a base taken from the environment finds neither PDF and prunes
  // both rows.
  process.env.CAREER_OPS_TRACKER = join(indexWs, 'data', 'applications.md');
  delete process.env.CAREER_OPS_PDF_INDEX;
  writeFileSync(join(writerWs, 'data', 'pdf-index.tsv'), MANIFEST);
  expectRows(
    'a programmatic call without dataRoot resolves the tracker workspace',
    await runPrune({
      appsFile: join(writerWs, 'data', 'applications.md'),
      pdfManifest: join(writerWs, 'data', 'pdf-index.tsv'),
    }),
    [DEAD_ROW],
  );
} finally {
  if (savedOverride.tracker === undefined) delete process.env.CAREER_OPS_TRACKER; else process.env.CAREER_OPS_TRACKER = savedOverride.tracker;
  if (savedOverride.index === undefined) delete process.env.CAREER_OPS_PDF_INDEX; else process.env.CAREER_OPS_PDF_INDEX = savedOverride.index;
  rmSync(writerWs, { recursive: true, force: true });
  rmSync(indexWs, { recursive: true, force: true });
}

// ── normal sync uses the same base as prune ─────────────────────────────────
// A live row in the caller's workspace must be flagged even when CAREER_OPS_TRACKER
// names another workspace; resolving the root through the environment left it unset
// while --prune measured it correctly (CodeRabbit on #8898).
const syncWs = realpathSync(mkdtempSync(join(tmpdir(), 'cops-sync-ws-')));
const syncIndexWs = realpathSync(mkdtempSync(join(tmpdir(), 'cops-sync-index-')));
const savedSync = { tracker: process.env.CAREER_OPS_TRACKER, index: process.env.CAREER_OPS_PDF_INDEX };
try {
  for (const dir of [syncWs, syncIndexWs]) {
    mkdirSync(join(dir, 'data'), { recursive: true });
    mkdirSync(join(dir, 'output'), { recursive: true });
    mkdirSync(join(dir, 'reports'), { recursive: true });
  }
  writeFileSync(join(syncWs, 'data', 'applications.md'), TRACKER);
  writeFileSync(join(syncIndexWs, 'data', 'applications.md'), TRACKER);
  writeFileSync(join(syncWs, 'output', '9-globex-cv.pdf'), '%PDF-1.4\n');
  writeFileSync(join(syncIndexWs, 'data', 'pdf-index.tsv'), MANIFEST);
  process.env.CAREER_OPS_TRACKER = join(syncIndexWs, 'data', 'applications.md');
  delete process.env.CAREER_OPS_PDF_INDEX;

  let out = '';
  const logger = { log: (line) => { out += `${line}\n`; }, error: (line) => { out += `${line}\n`; } };
  const code = await syncTrackerPdfFlags({
    appsFile: join(syncWs, 'data', 'applications.md'),
    pdfManifest: join(syncIndexWs, 'data', 'pdf-index.tsv'),
    dataRoot: syncWs,
    flags: { dryRun: true },
    logger,
  });
  const flaggedLive = /#1 .*would update PDF flag/.test(out);
  const flaggedDead = /#2 .*would update PDF flag/.test(out);
  if (code === 0 && flaggedLive && !flaggedDead) {
    pass('a normal sync reads the manifest from the caller workspace, not the environment');
  } else {
    fail(`sync did not flag the live row from the caller workspace: exit ${code}, ${out.trim().slice(0, 160)}`);
  }
} finally {
  if (savedSync.tracker === undefined) delete process.env.CAREER_OPS_TRACKER; else process.env.CAREER_OPS_TRACKER = savedSync.tracker;
  if (savedSync.index === undefined) delete process.env.CAREER_OPS_PDF_INDEX; else process.env.CAREER_OPS_PDF_INDEX = savedSync.index;
  rmSync(syncWs, { recursive: true, force: true });
  rmSync(syncIndexWs, { recursive: true, force: true });
}
