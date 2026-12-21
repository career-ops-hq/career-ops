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
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pass, fail } from './helpers.mjs';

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
// The tracker the checkout reads is a link into the other workspace (#5374).
rmSync(join(checkout, 'data', 'applications.md'));
symlinkSync(join(linked, 'data', 'applications.md'), join(checkout, 'data', 'applications.md'));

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
