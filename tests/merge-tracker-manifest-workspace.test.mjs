// tests/merge-tracker-manifest-workspace.test.mjs — the exported merge reads the
// manifest of the workspace it was handed, and measures its rows there, even when
// CAREER_OPS_TRACKER names another workspace. Before this, the manifest, the two
// liveness checks and the post-merge sync each re-resolved the environment, so a
// PDF present only in the caller's workspace looked missing (CodeRabbit on #8898).
import { pass, fail } from './helpers.mjs';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mergeTracker } from '../merge-tracker.mjs';

const HEADER = '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |';
const TRACKER = [
  '# Applications Tracker',
  '',
  HEADER,
  '|---|---|---|---|---|---|---|---|---|',
  '| 1 | 2026-10-02 | Acme | Solutions Engineer | 4.0/5 | Evaluated | ❌ | [9](../reports/009-acme.md) | |',
  '',
].join('\n');
const MANIFEST = [
  '# report\tpdf\thtml\tformat\tdate',
  '9\toutput/9-acme-cv.pdf\toutput/9-acme.html\ta4\t2026-10-02',
  '',
].join('\n');

const workspace = (prefix) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  for (const dir of ['data', 'output', 'reports', 'additions']) mkdirSync(join(base, dir), { recursive: true });
  writeFileSync(join(base, 'data', 'applications.md'), TRACKER);
  writeFileSync(join(base, 'data', 'pdf-index.tsv'), MANIFEST);
  writeFileSync(join(base, 'no-batch.tsv'), '');
  return base;
};

const silent = { log() {}, warn() {}, error() {} };
const saved = { tracker: process.env.CAREER_OPS_TRACKER, index: process.env.CAREER_OPS_PDF_INDEX };
const mine = workspace('merge-manifest-mine-');
const other = workspace('merge-manifest-other-');
// Only the caller's workspace holds the PDF the manifest names.
writeFileSync(join(mine, 'output', '9-acme-cv.pdf'), '%PDF-1.4\n');

try {
  // An ambient tracker naming the other workspace must not decide anything here.
  process.env.CAREER_OPS_TRACKER = join(other, 'data', 'applications.md');
  delete process.env.CAREER_OPS_PDF_INDEX;

  const code = await mergeTracker({
    appsFile: join(mine, 'data', 'applications.md'),
    dataRoot: mine,
    additionsDir: join(mine, 'additions'),
    batchStateFile: join(mine, 'no-batch.tsv'),
    logger: silent,
  });

  const row = readFileSync(join(mine, 'data', 'applications.md'), 'utf-8')
    .split('\n').find((line) => line.startsWith('| 1 |')) ?? '';
  if (code === 0 && row.includes('✅')) {
    pass('the exported merge sets the PDF flag from the manifest in its own workspace');
  } else {
    fail(`the merge did not read its own workspace's manifest: exit ${code}, row ${JSON.stringify(row)}`);
  }
  if (readFileSync(join(other, 'data', 'applications.md'), 'utf-8') === TRACKER
      && readFileSync(join(other, 'data', 'pdf-index.tsv'), 'utf-8') === MANIFEST) {
    pass('nothing was written into the workspace the environment named');
  } else {
    fail('the merge wrote into the workspace the environment named');
  }
  if (!existsSync(join(other, 'output', '9-acme-cv.pdf'))) {
    pass('the other workspace still has no PDF, so the flag came from the caller\'s file');
  } else {
    fail('the fixture put a PDF in the other workspace');
  }
  // Same again with the manifest named explicitly: an embedder that hands over both
  // dataRoot and pdfIndexFile must not have its PDFs judged in the workspace the
  // environment names (CodeRabbit on #8898, merge-tracker.mjs:490).
  writeFileSync(join(mine, 'data', 'applications.md'), TRACKER);
  const explicit = await mergeTracker({
    appsFile: join(mine, 'data', 'applications.md'),
    dataRoot: mine,
    pdfIndexFile: join(mine, 'data', 'pdf-index.tsv'),
    additionsDir: join(mine, 'additions'),
    batchStateFile: join(mine, 'no-batch.tsv'),
    logger: silent,
  });
  const explicitRow = readFileSync(join(mine, 'data', 'applications.md'), 'utf-8')
    .split('\n').find((line) => line.startsWith('| 1 |')) ?? '';
  if (explicit === 0 && explicitRow.includes('✅')) {
    pass('an explicit manifest is measured in the workspace that was handed over with it');
  } else {
    fail(`an explicit manifest was judged in the environment's workspace: exit ${explicit}, row ${JSON.stringify(explicitRow)}`);
  }
} finally {
  if (saved.tracker === undefined) delete process.env.CAREER_OPS_TRACKER; else process.env.CAREER_OPS_TRACKER = saved.tracker;
  if (saved.index === undefined) delete process.env.CAREER_OPS_PDF_INDEX; else process.env.CAREER_OPS_PDF_INDEX = saved.index;
  rmSync(mine, { recursive: true, force: true });
  rmSync(other, { recursive: true, force: true });
}
