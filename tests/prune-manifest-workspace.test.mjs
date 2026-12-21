// tests/prune-manifest-workspace.test.mjs — a prune measures the manifest's rows
// against the workspace the manifest lives in.
//
// data/pdf-index.tsv holds paths relative to the workspace that owns it. Taking
// that workspace from the tracker instead went wrong for a linked tracker: the
// canonical tracker realpaths into the other workspace, so every live row looked
// like a missing file and --prune deleted the whole manifest (CodeRabbit Major on
// #8898, carried here from that PR).
//
// Run: node test-all.mjs --only prune-manifest-workspace
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pass, fail } from './helpers.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

console.log('\n--prune measures the manifest against the workspace it lives in');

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

for (const dir of [checkout, linked]) {
  mkdirSync(join(dir, 'data'), { recursive: true });
  mkdirSync(join(dir, 'output'), { recursive: true });
  mkdirSync(join(dir, 'reports'), { recursive: true });
  writeFileSync(join(dir, 'data', 'applications.md'), TRACKER);
}
// Only report 9's PDF exists; report 10's is gone, so exactly one row is stale.
writeFileSync(join(checkout, 'output', '9-globex-cv.pdf'), '%PDF-1.4\n');
writeFileSync(join(checkout, 'data', 'pdf-index.tsv'), MANIFEST);
// The checkout's own tracker stays in place; the call below names the other
// workspace's tracker directly, the way a linked data/ leaves it (#5374). No
// file symlink is needed, so the suite runs without that privilege.

const saved = { tracker: process.env.CAREER_OPS_TRACKER, index: process.env.CAREER_OPS_PDF_INDEX };
process.env.CAREER_OPS_TRACKER = join(linked, 'data', 'applications.md');
delete process.env.CAREER_OPS_PDF_INDEX;

try {
  const { syncTrackerPdfFlags } = await import('../sync-pdf-flags.mjs');
  let out = '';
  const logger = { log: (line) => { out += `${line}\n`; }, error: (line) => { out += `${line}\n`; } };
  // The CLI resolves the tracker from the environment, so with an inherited
  // CAREER_OPS_TRACKER the caller's appsFile names the other workspace while the
  // manifest and data root name this one.
  const code = await syncTrackerPdfFlags({
    appsFile: join(linked, 'data', 'applications.md'),
    pdfManifest: join(checkout, 'data', 'pdf-index.tsv'),
    dataRoot: checkout,
    flags: { prune: true, dryRun: true, json: true },
    logger,
  });
  let json = null;
  try { json = JSON.parse(out.trim()); } catch { json = null; }
  if (code === 0 && json && json.pruned === 1 && json.kept === 1 && json.dryRun === true) {
    pass('--prune keeps a live row beside a linked tracker and prunes only the missing one');
  } else {
    fail(`--prune used another workspace's output/: exit ${code}, ${out.trim().slice(0, 200)}`);
  }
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
// generate-pdf.mjs records rows relative to the workspace its TRACKER lives in
// (workspaceRoot = resolveWorkspaceRootFor(root)), whatever CAREER_OPS_PDF_INDEX
// points the manifest at. Prune has to measure from that same base, or a live
// row in an overridden manifest looks missing and --write drops it.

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
  // The row is live: its PDF is where the writer put it, under the tracker's
  // workspace. The manifest itself lives in the other workspace.
  writeFileSync(join(writerWs, 'output', '9-globex-cv.pdf'), '%PDF-1.4\n');
  writeFileSync(join(indexWs, 'data', 'pdf-index.tsv'), MANIFEST);

  const { syncTrackerPdfFlags } = await import('../sync-pdf-flags.mjs');
  const run = async (options) => {
    let out = '';
    const logger = { log: (line) => { out += `${line}\n`; }, error: (line) => { out += `${line}\n`; } };
    const code = await syncTrackerPdfFlags({ ...options, flags: { prune: true, dryRun: true, json: true }, logger });
    let json = null;
    try { json = JSON.parse(out.trim()); } catch { json = null; }
    return { code, json, out };
  };

  // An inherited CAREER_OPS_TRACKER must not decide the base for a manifest the
  // caller named.
  process.env.CAREER_OPS_TRACKER = join(indexWs, 'data', 'applications.md');
  delete process.env.CAREER_OPS_PDF_INDEX;
  {
    // The CLI's own shape: the tracker workspace is the base, the index is the
    // override.
    const { code, json } = await run({
      appsFile: join(writerWs, 'data', 'applications.md'),
      pdfManifest: join(indexWs, 'data', 'pdf-index.tsv'),
      dataRoot: writerWs,
    });
    if (code === 0 && json && json.pruned === 1 && json.kept === 1) {
      pass('an overridden manifest is measured from the writer\'s workspace');
    } else {
      fail(`prune measured an overridden manifest from its own folder: exit ${code}, ${JSON.stringify(json)}`);
    }
  }
  {
    // A manifest outside a data/ directory falls back to the tracker the caller
    // gave, not to CAREER_OPS_TRACKER (set to indexWs above).
    writeFileSync(join(indexWs, 'index.tsv'), MANIFEST);
    const { code, json } = await run({
      appsFile: join(writerWs, 'data', 'applications.md'),
      pdfManifest: join(indexWs, 'index.tsv'),
      dataRoot: writerWs,
    });
    if (code === 0 && json && json.pruned === 1 && json.kept === 1) {
      pass('a custom manifest keeps the caller\'s tracker as its base');
    } else {
      fail(`a custom manifest used another workspace: exit ${code}, ${JSON.stringify(json)}`);
    }
  }
  {
    // The CLI itself: CAREER_OPS_PDF_INDEX moves the manifest to another
    // workspace while CAREER_OPS_TRACKER keeps the writer's base.
    process.env.CAREER_OPS_TRACKER = join(writerWs, 'data', 'applications.md');
    process.env.CAREER_OPS_PDF_INDEX = join(indexWs, 'data', 'pdf-index.tsv');
    let json = null;
    try {
      const out = execFileSync(process.execPath, [join(ROOT, 'sync-pdf-flags.mjs'), '--prune', '--json'], { encoding: 'utf-8' });
      json = JSON.parse(out.trim());
    } catch (err) {
      json = { error: err.message };
    }
    if (json && json.pruned === 1 && json.kept === 1) {
      pass('the CLI measures an overridden index from the tracker\'s workspace');
    } else {
      fail(`the CLI measured an overridden index from its own folder: ${JSON.stringify(json)}`);
    }
    process.env.CAREER_OPS_TRACKER = join(indexWs, 'data', 'applications.md');
    delete process.env.CAREER_OPS_PDF_INDEX;
  }
  {
    // No dataRoot at all: the base is the tracker's workspace, resolved through
    // the import the module dropped. The index has one live row and one dead one
    // (report 9's PDF is in writerWs/output, report 10's is nowhere), so a base
    // that came from CAREER_OPS_TRACKER (indexWs, set above) would find neither
    // PDF and prune both rows.
    //
    // The dry-run output names each row it would prune, so this asserts which row
    // goes as well as how many: pruning the live row and keeping the missing one
    // would satisfy a count of one on its own (CodeRabbit on #9677).
    writeFileSync(join(writerWs, 'data', 'pdf-index.tsv'), MANIFEST);
    let out = '';
    const logger = { log: (line) => { out += `${line}\n`; }, error: (line) => { out += `${line}\n`; } };
    const code = await syncTrackerPdfFlags({
      appsFile: join(writerWs, 'data', 'applications.md'),
      pdfManifest: join(writerWs, 'data', 'pdf-index.tsv'),
      flags: { prune: true, dryRun: true },
      logger,
    });
    const wouldPrune = out.split('\n').filter((line) => line.includes('would prune:'));
    const namesDeadRow = wouldPrune.length === 1 && wouldPrune[0].includes('output/10-initech-cv.pdf');
    if (code === 0 && namesDeadRow && !out.includes('9-globex-cv.pdf')) {
      pass('a programmatic call without dataRoot resolves the tracker workspace');
    } else {
      fail(`a programmatic call without dataRoot did not use the tracker's workspace: exit ${code}, ${JSON.stringify(wouldPrune)}`);
    }
  }
} finally {
  if (savedOverride.tracker === undefined) delete process.env.CAREER_OPS_TRACKER; else process.env.CAREER_OPS_TRACKER = savedOverride.tracker;
  if (savedOverride.index === undefined) delete process.env.CAREER_OPS_PDF_INDEX; else process.env.CAREER_OPS_PDF_INDEX = savedOverride.index;
  rmSync(writerWs, { recursive: true, force: true });
  rmSync(indexWs, { recursive: true, force: true });
}
