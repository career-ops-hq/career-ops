/**
 * Focused unit coverage for the shared tracker helpers.
 *
 * These helpers are consumed by several tracker writers, so the tests stay
 * on the current tracker-utils module rather than introducing a parallel
 * tracker-core abstraction that can drift from main.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

import {
  rebuildRow,
  normalizeCompany,
  cell,
  resolveTrackerPath,
  resolveWorkspaceRoot,
  resolveWorkspaceRootFor,
  resolvePdfIndexPath,
  loadCanonicalStates,
  foldStatusInput,
  resolveCanonicalState,
  containedReportTarget,
} from '../tracker-utils.mjs';

test('rebuildRow preserves the final cell with or without a trailing pipe', () => {
  assert.equal(rebuildRow(['', '7', 'Acme', 'great note']), '| 7 | Acme | great note |');
  assert.equal(rebuildRow(['', '7', 'Acme', 'great note', '']), '| 7 | Acme | great note |');
  assert.equal(rebuildRow(['', '7', 'Acme', 'remote', 'great note', '']), '| 7 | Acme | remote | great note |');
});

test('cell neutralizes table-breaking characters without changing ordinary text', () => {
  assert.equal(cell(' Acme | Remote\nline '), 'Acme / Remote line');
  assert.equal(cell(null), '');
  assert.equal(cell('Senior Engineer'), 'Senior Engineer');
});

// Asserted on the sanitizer itself, never through a writer. cell() is the one
// chokepoint every tracker writer passes through — merge-tracker's buildRow for
// company/role/location/notes/url (and so the web, which dictates rows through
// the same merge path), set-status for its note. Testing a caller instead would
// leave the guard un-asserted the moment a new writer is added; testing the
// chokepoint means a new writer inherits it or bypasses cell() visibly.
test('cell strips invisible control characters (#3892)', () => {
  // The realistic path: a role title copied out of a rendered posting carries a
  // C0 byte. It is invisible in markdown, on GitHub and in the web dashboard,
  // and it shifts or truncates the positional `split('|')` parse downstream.
  assert.equal(cell('Senior\x01 Engineer'), 'Senior Engineer');
  assert.equal(cell('Head\x7f of Growth'), 'Head of Growth');
  assert.equal(cell('Zeta\x9dCorp'), 'ZetaCorp');
  assert.equal(cell('\x00\x1b'), '');

  // Deleted, not replaced with a space: the byte renders as nothing, so a
  // replacement would change the text a human already sees.
  assert.equal(cell('Data\x0cEngineer'), 'DataEngineer');

  // Whitespace that legitimately separates words is left alone — a tab is
  // ordinary whitespace in a cell, and a newline still folds to one space.
  assert.equal(cell('Staff\tEngineer'), 'Staff\tEngineer');
  assert.equal(cell('Acme\r\nRemote'), 'Acme Remote');
});

test('normalizeCompany preserves meaningful non-Latin company names', () => {
  assert.equal(normalizeCompany('Acme, Inc. (Remote)'), 'acmeincremote');
  assert.equal(normalizeCompany('株式会社ゼータ'), '株式会社ゼータ');
  assert.notEqual(normalizeCompany('株式会社ゼータ'), normalizeCompany('合同会社オメガ'));
});

test('tracker paths follow the workspace selected by the tracker', () => {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-tracker-utils-'));
  const oldTracker = process.env.CAREER_OPS_TRACKER;
  const oldPdfIndex = process.env.CAREER_OPS_PDF_INDEX;
  try {
    delete process.env.CAREER_OPS_TRACKER;
    delete process.env.CAREER_OPS_PDF_INDEX;
    mkdirSync(join(root, 'data'));
    writeFileSync(join(root, 'data', 'applications.md'), '# tracker\n');
    const tracker = resolveTrackerPath(root);
    const canonicalRoot = realpathSync(root);
    assert.equal(resolveWorkspaceRoot(tracker), canonicalRoot);
    assert.equal(resolvePdfIndexPath(tracker), join(canonicalRoot, 'data', 'pdf-index.tsv'));

    process.env.CAREER_OPS_TRACKER = join(root, 'custom-applications.md');
    assert.equal(resolveTrackerPath(root), join(canonicalRoot, 'custom-applications.md'));
  } finally {
    if (oldTracker === undefined) delete process.env.CAREER_OPS_TRACKER;
    else process.env.CAREER_OPS_TRACKER = oldTracker;
    if (oldPdfIndex === undefined) delete process.env.CAREER_OPS_PDF_INDEX;
    else process.env.CAREER_OPS_PDF_INDEX = oldPdfIndex;
    rmSync(root, { recursive: true, force: true });
  }
});

test('status input resolves through the canonical states file', () => {
  const states = loadCanonicalStates(fileURLToPath(new URL('../templates/states.yml', import.meta.url)));
  assert.equal(foldStatusInput(' **TEKLİF** '), 'teklif');
  assert.equal(resolveCanonicalState('**aplicado**', states), 'Applied');
  assert.equal(resolveCanonicalState('TEKLİF', states), 'Offer');
  assert.equal(resolveCanonicalState('not-a-state', states), null);
});

test('resolveWorkspaceRootFor keeps a symlinked data/ inside the repo (#3169)', () => {
  const parent = mkdtempSync(join(tmpdir(), 'career-ops-symlinked-data-'));
  const repo = join(parent, 'repo');
  const external = join(parent, 'external');
  const oldTracker = process.env.CAREER_OPS_TRACKER;
  try {
    delete process.env.CAREER_OPS_TRACKER;
    mkdirSync(repo, { recursive: true });
    mkdirSync(join(external, 'data'), { recursive: true });
    writeFileSync(join(external, 'data', 'applications.md'), '# tracker\n');
    // The natural #524 workaround: symlink only data/ out of the repo.
    // On Windows a directory symlink needs a privilege a non-elevated shell
    // lacks (EPERM), so link with a junction there, as #3259 did for the plugin
    // suite. realpathSync resolves a junction the same way, which is all the
    // assertions below depend on. A junction target has to be absolute.
    if (process.platform === 'win32') symlinkSync(join(external, 'data'), join(repo, 'data'), 'junction');
    else symlinkSync(join('..', 'external', 'data'), join(repo, 'data'));

    const canonicalRepo = realpathSync(repo);
    const canonicalExternal = realpathSync(external);

    // Deriving from the canonical tracker path realpaths through the symlink and
    // lands outside the repo: the #3169 bug. `repo` is not this process's data
    // root; for the data root itself resolveWorkspaceRoot() keeps the workspace
    // (tests/workspace-root-linked-data.test.mjs).
    assert.equal(realpathSync(resolveWorkspaceRoot(resolveTrackerPath(repo))), canonicalExternal);

    // resolveWorkspaceRootFor derives from the uncanonicalized path and stays in
    // the repo, where cv.md and config/ actually live.
    assert.equal(realpathSync(resolveWorkspaceRootFor(repo)), canonicalRepo);
    assert.notEqual(realpathSync(resolveWorkspaceRootFor(repo)), canonicalExternal);

    // #2471: an explicitly external CAREER_OPS_TRACKER still moves the whole set
    // together, so the workspace follows the env var out of the repo.
    process.env.CAREER_OPS_TRACKER = join(external, 'data', 'applications.md');
    assert.equal(realpathSync(resolveWorkspaceRootFor(repo)), canonicalExternal);
  } finally {
    if (oldTracker === undefined) delete process.env.CAREER_OPS_TRACKER;
    else process.env.CAREER_OPS_TRACKER = oldTracker;
    rmSync(parent, { recursive: true, force: true });
  }
});
test('containedReportTarget refuses a report link that travels through a directory link out of the root', () => {
  const parent = mkdtempSync(join(tmpdir(), 'career-ops-report-link-'));
  const root = join(parent, 'repo');
  const outside = join(parent, 'outside');
  try {
    mkdirSync(join(root, 'reports'), { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(root, 'reports', 'ok.md'), '# ok\n');
    writeFileSync(join(outside, 'stolen.md'), '# outside\n');
    // A directory link under reports/ is inside the root lexically and outside
    // it after resolution, which is the shape the prefix test alone accepted.
    // Windows needs a junction (a directory symlink needs a privilege a
    // non-elevated shell lacks); realpathSync follows both, which is all this
    // test depends on.
    if (process.platform === 'win32') symlinkSync(outside, join(root, 'reports', 'evil'), 'junction');
    // A relative target resolves against the link's own directory, so the link
    // at repo/reports/evil has to climb two levels to reach the sibling of repo.
    else symlinkSync(join('..', '..', 'outside'), join(root, 'reports', 'evil'));

    assert.equal(realpathSync(join(root, 'reports', 'evil', 'stolen.md')), realpathSync(join(outside, 'stolen.md')));

    // A plain link under the root is still accepted, so the fix does not
    // refuse ordinary report links.
    assert.equal(containedReportTarget('[7](reports/ok.md)', root), join(root, 'reports', 'ok.md'));

    // The linked one resolves outside the root and must be refused.
    assert.equal(containedReportTarget('[7](reports/evil/stolen.md)', root), null);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
test('containedReportTarget keeps a reports/ folder that is itself a link working', () => {
  const parent = mkdtempSync(join(tmpdir(), 'career-ops-report-root-link-'));
  const root = join(parent, 'repo');
  const elsewhere = join(parent, 'elsewhere');
  try {
    mkdirSync(root, { recursive: true });
    mkdirSync(join(elsewhere, 'reports'), { recursive: true });
    writeFileSync(join(elsewhere, 'reports', 'ok.md'), '# ok\n');
    // main accepts a data/ folder that is itself a link to another disk, so the
    // same shape over the whole reports/ folder has to keep working: the
    // boundary is that linked folder, resolved, not the repo above it.
    if (process.platform === 'win32') symlinkSync(join(elsewhere, 'reports'), join(root, 'reports'), 'junction');
    else symlinkSync(join(elsewhere, 'reports'), join(root, 'reports'));

    assert.equal(containedReportTarget('[7](reports/ok.md)', root), join(root, 'reports', 'ok.md'));
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
test('containedReportTarget returns a dead target when there is no reports/ folder to follow', () => {
  const parent = mkdtempSync(join(tmpdir(), 'career-ops-report-dead-'));
  const root = join(parent, 'repo');
  try {
    mkdirSync(root, { recursive: true });
    // No reports/ directory at all. The helper has no existence check by
    // design — merge-tracker compares two cells without reading either file —
    // so the lexical answer stands instead of collapsing to null.
    assert.equal(containedReportTarget('[7](reports/missing.md)', root), join(root, 'reports', 'missing.md'));
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
