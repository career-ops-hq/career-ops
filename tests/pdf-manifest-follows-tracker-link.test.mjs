// tests/pdf-manifest-follows-tracker-link.test.mjs — the manifest is found in the workspace the PDF paths resolve against.

import { pass, fail, NODE, ROOT } from './helpers.mjs';
import { join } from 'path';
import { spawnSync } from 'child_process';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';

console.log('\ndata/pdf-index.tsv is read from the workspace that owns the tracker');

const TRACKER = [
  '# Applications Tracker',
  '',
  '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
  '|---|------|---------|------|-------|--------|-----|--------|-------|',
  '| 1 | 2026-06-25 | Globex | Data Eng | 4.0/5 | Evaluated | ❌ | [9](../reports/009-globex.md) | |',
  '',
].join('\n');

const MANIFEST = '# report\tpdf\thtml\tformat\tdate\n9\toutput/9-globex-cv.pdf\toutput/9-globex.html\ta4\t2026-06-25\n';

/** A checkout whose reports, output and manifest are real, with data/applications.md linked out of it (#5374). */
function linkedCheckout() {
  const repo = mkdtempSync(join(tmpdir(), 'cops-manifest-link-'));
  const outside = mkdtempSync(join(tmpdir(), 'cops-manifest-outside-'));
  mkdirSync(join(repo, 'data'), { recursive: true });
  mkdirSync(join(repo, 'output'), { recursive: true });
  mkdirSync(join(repo, 'reports'), { recursive: true });
  writeFileSync(join(repo, 'data', 'pdf-index.tsv'), MANIFEST);
  writeFileSync(join(repo, 'output', '9-globex-cv.pdf'), '%PDF-1.4\n');
  writeFileSync(join(repo, 'reports', '009-globex.md'), '# Globex\n');
  writeFileSync(join(outside, 'applications.md'), TRACKER);
  symlinkSync(join(outside, 'applications.md'), join(repo, 'data', 'applications.md'));
  return { repo, outside };
}

function run(script, args, repo) {
  return spawnSync(NODE, [join(ROOT, script), ...args], {
    encoding: 'utf-8',
    timeout: 30000,
    cwd: repo,
    env: { ...process.env, CAREER_OPS_ROOT: repo, CAREER_OPS_TRACKER: '', CAREER_OPS_PDF_INDEX: '' },
  });
}

const { repo, outside } = linkedCheckout();
try {
  const sync = run('sync-pdf-flags.mjs', ['--dry-run'], repo);
  if (/would update PDF flag to ✅/.test(sync.stdout)) {
    pass('sync-pdf-flags finds the manifest beside the tracker link and flags the row');
  } else {
    fail(`sync-pdf-flags missed the manifest beside the tracker link: ${(sync.stdout + sync.stderr).trim().slice(0, 300)}`);
  }

  const find = run('find.mjs', ['9', '--json'], repo);
  let found = null;
  try {
    found = JSON.parse(find.stdout);
  } catch {
    fail(`find.mjs --json did not print JSON: ${find.stdout.trim().slice(0, 200)}`);
  }
  if (found && found[0] && found[0].pdfPath === 'output/9-globex-cv.pdf') {
    pass('find.mjs reports the CV from the manifest beside the tracker link');
  } else {
    fail(`find.mjs lost the CV beside the tracker link: ${JSON.stringify(found)}`);
  }

  const missing = run('attach-pdf.mjs', ['--missing'], repo);
  if (/Every tracker row has a CV/.test(missing.stdout)) {
    pass('attach-pdf --missing does not list a row whose CV is in the manifest beside the link');
  } else {
    fail(`attach-pdf --missing listed a row that has a CV: ${missing.stdout.trim().slice(0, 300)}`);
  }

  // --prune resolves the manifest's PDF paths against the same root, so a live
  // row in this workspace is not mistaken for a file that is gone.
  const prune = run('sync-pdf-flags.mjs', ['--prune', '--dry-run'], repo);
  if (/🔎 would prune:|🗑️  pruned:/.test(prune.stdout)) {
    fail(`--prune would delete a live row in the workspace: ${prune.stdout.trim().slice(0, 300)}`);
  } else {
    pass('--prune keeps a live manifest row in the workspace that owns the tracker');
  }

  // The writer of the manifest uses the same resolver as its readers.
  const writer = readFileSync(join(ROOT, 'generate-pdf.mjs'), 'utf-8');
  if (/resolvePdfIndexPathFor\(getCareerOpsRoot\(\)\)/.test(writer) && !/resolvePdfIndexPath\(trackerPath\)/.test(writer)) {
    pass('generate-pdf records a render in the manifest its readers open');
  } else {
    fail('generate-pdf still derives the manifest from the canonical tracker path');
  }

  // The tracker file itself is still read through the link.
  const tracker = readFileSync(join(repo, 'data', 'applications.md'), 'utf-8');
  if (/\| 1 \|/.test(tracker)) {
    pass('the tracker is still read through the symlink');
  } else {
    fail('the tracker link was not readable');
  }
} catch (e) {
  fail(`pdf-manifest-follows-tracker-link tests crashed: ${e.message}`);
} finally {
  rmSync(repo, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
}

// Control: the same workspace with a real tracker file keeps working.
{
  const repo = mkdtempSync(join(tmpdir(), 'cops-manifest-plain-'));
  try {
    mkdirSync(join(repo, 'data'), { recursive: true });
    mkdirSync(join(repo, 'output'), { recursive: true });
    mkdirSync(join(repo, 'reports'), { recursive: true });
    writeFileSync(join(repo, 'data', 'applications.md'), TRACKER);
    writeFileSync(join(repo, 'data', 'pdf-index.tsv'), MANIFEST);
    writeFileSync(join(repo, 'output', '9-globex-cv.pdf'), '%PDF-1.4\n');
    writeFileSync(join(repo, 'reports', '009-globex.md'), '# Globex\n');
    const sync = run('sync-pdf-flags.mjs', ['--dry-run'], repo);
    if (/would update PDF flag to ✅/.test(sync.stdout)) {
      pass('a tracker inside the workspace still finds its own manifest');
    } else {
      fail(`the plain workspace stopped syncing: ${(sync.stdout + sync.stderr).trim().slice(0, 300)}`);
    }
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
}
