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
  // row in this workspace is not mistaken for a file that is gone. Read the
  // command's own report: a prune that failed before it reached the manifest
  // (sync-pdf-flags exits 2 with manifest-read-error) prints no per-row action
  // either, so "no 'would prune' line" also passes on a run that never opened
  // the fixture manifest.
  const prune = run('sync-pdf-flags.mjs', ['--prune', '--dry-run', '--json'], repo);
  let pruned = null;
  try {
    pruned = JSON.parse(prune.stdout);
  } catch {
    fail(`--prune --json did not print JSON: ${(prune.stdout + prune.stderr).trim().slice(0, 200)}`);
  }
  if (prune.status === 0 && pruned && pruned.error === undefined
      && pruned.pruned === 0 && pruned.kept === 1 && pruned.dryRun === true) {
    pass('--prune keeps a live manifest row in the workspace that owns the tracker');
  } else {
    fail(`--prune did not report a clean dry run (exit ${prune.status}): ${JSON.stringify(pruned)}`);
  }

  // The writer of the manifest uses the same resolver as its readers.
  // The writer resolves through the workspace-based helper, and takes the
  // manifest location once, when the render starts, so the row and the relative
  // path beside it cannot come from two different workspaces.
  const writer = readFileSync(join(ROOT, 'generate-pdf.mjs'), 'utf-8');
  if (/resolvePdfIndexPathFor\(dataRoot\)/.test(writer)
      && /const manifestLocation = manifestTarget\(\);/.test(writer)
      && !/resolvePdfIndexPath\(trackerPath\)/.test(writer)) {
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

// An older manifest beside the link's TARGET holds rows the live manifest never
// saw. The commands must say so, or a user upgrading quietly loses those marks.
{
  const repo = mkdtempSync(join(tmpdir(), 'cops-manifest-stale-'));
  const outside = mkdtempSync(join(tmpdir(), 'cops-manifest-stale-target-'));
  try {
    mkdirSync(join(repo, 'data'), { recursive: true });
    mkdirSync(join(repo, 'output'), { recursive: true });
    mkdirSync(join(repo, 'reports'), { recursive: true });
    mkdirSync(join(outside, 'data'), { recursive: true });
    writeFileSync(join(repo, 'data', 'pdf-index.tsv'), MANIFEST);
    writeFileSync(join(repo, 'output', '9-globex-cv.pdf'), '%PDF-1.4\n');
    writeFileSync(join(repo, 'reports', '009-globex.md'), '# Globex\n');
    writeFileSync(join(outside, 'applications.md'), TRACKER);
    // The rows a pre-#5374 install wrote beside the link's target.
    writeFileSync(join(outside, 'data', 'pdf-index.tsv'), MANIFEST);
    symlinkSync(join(outside, 'applications.md'), join(repo, 'data', 'applications.md'));

    const stalePath = join(outside, 'data', 'pdf-index.tsv');
    for (const [script, args] of [
      ['find.mjs', ['9', '--json']],
      ['attach-pdf.mjs', ['--missing']],
      ['sync-pdf-flags.mjs', ['--dry-run']],
    ]) {
      const r = run(script, args, repo);
      if (r.stderr.includes(stalePath) && /pdf-index\.tsv/.test(r.stderr)) {
        pass(`${script} warns about the older manifest beside the tracker link's target`);
      } else {
        fail(`${script} stayed silent about ${stalePath}: ${(r.stdout + r.stderr).trim().slice(0, 300)}`);
      }
    }
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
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

// Every reader takes the manifest from the workspace that owns the tracker, not
// just the three that were fixed first: a merge or an outcome read that still
// resolved it beside the link's target would use a different manifest from the
// one generate-pdf writes (CodeRabbit Major on #8898).
for (const script of ['merge-tracker.mjs', 'outcome.mjs']) {
  const source = readFileSync(join(ROOT, script), 'utf-8');
  if (!/resolvePdfIndexPath\(/.test(source) && /resolvePdfIndexPathFor\(DATA_ROOT\)/.test(source)) {
    pass(`${script} reads the manifest from the workspace that owns the tracker`);
  } else {
    fail(`${script} still resolves the manifest from the tracker path`);
  }
}

// Two spellings of one manifest are not a stale copy: when data/ is itself a
// link into the other workspace, the live path and the one beside the link's
// target name the same file, and warning about it would tell the user to move
// rows from a file they are already reading (CodeRabbit Minor on #8898).
{
  const repo = mkdtempSync(join(tmpdir(), 'cops-manifest-same-'));
  const outside = mkdtempSync(join(tmpdir(), 'cops-manifest-same-out-'));
  try {
    mkdirSync(join(outside, 'data'), { recursive: true });
    writeFileSync(join(outside, 'data', 'applications.md'), TRACKER);
    writeFileSync(join(outside, 'data', 'pdf-index.tsv'), MANIFEST);
    symlinkSync(join(outside, 'data'), join(repo, 'data'));
    const { staleLinkedPdfIndexPath } = await import('../tracker-utils.mjs');
    // An explicit index on the runner would short-circuit the check and make the
    // assertion pass for the wrong reason (CodeRabbit on #8898).
    const savedIndex = process.env.CAREER_OPS_PDF_INDEX;
    delete process.env.CAREER_OPS_PDF_INDEX;
    const stale = staleLinkedPdfIndexPath(repo);
    if (savedIndex !== undefined) process.env.CAREER_OPS_PDF_INDEX = savedIndex;
    if (stale === null) {
      pass('a manifest reached through two paths is not reported as a stale copy');
    } else {
      fail(`a linked data/ directory was reported as a stale manifest: ${stale}`);
    }
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
}

// The default root still comes from resolveWorkspaceRoot(APPS_FILE), so the
// import has to stay: a call without dataRoot would throw otherwise
// (CodeRabbit on #8898).
{
  const source = readFileSync(join(ROOT, 'sync-pdf-flags.mjs'), 'utf-8');
  const importsRoot = /import \{[^}]*\bresolveWorkspaceRoot\b[^}]*\} from '\.\/tracker-utils\.mjs'/.test(source);
  const usesDefault = /options\.dataRoot \?\? resolveWorkspaceRoot\(APPS_FILE\)/.test(source);
  if (importsRoot && usesDefault) {
    pass('sync-pdf-flags keeps the resolver its default root needs');
  } else {
    fail('sync-pdf-flags lost the resolveWorkspaceRoot import its default root uses');
  }
}

// outcome.mjs resolves the paths it takes from the manifest against the
// manifest's own workspace, not the canonical tracker's folder (CodeRabbit on
// #8898).
{
  const source = readFileSync(join(ROOT, 'outcome.mjs'), 'utf-8');
  const takesManifestRoot = /const (?:manifestRoot|pdfWorkspaceRoot) = realpathSync\(resolveWorkspaceRootFor\(DATA_ROOT\)\)|const (?:manifestRoot|pdfWorkspaceRoot) = resolveWorkspaceRootFor\(DATA_ROOT\);/.test(source);
  const stillUsesRepoRoot = /join\(repoRoot, mappedPdf/.test(source) || /join\(repoRoot, fields\[1\]/.test(source);
  if (takesManifestRoot && !stillUsesRepoRoot) {
    pass('outcome resolves manifest paths in the manifest’s workspace');
  } else {
    fail('outcome still resolves a manifest path against the tracker’s folder');
  }
}
