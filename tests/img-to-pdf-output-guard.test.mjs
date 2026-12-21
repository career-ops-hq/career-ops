// tests/img-to-pdf-output-guard.test.mjs
//
// img-to-pdf.mjs writes the PDF to the path the caller names. generate-pdf.mjs
// refuses a destination outside the tracker workspace before Chromium writes
// through it; this script accepted any path, so a mode that derives the name
// from a posting or from a model reply could write outside the data root.
//
// Run: node --test tests/img-to-pdf-output-guard.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { isWorkspaceOutput } from '../img-to-pdf.mjs';

test('isWorkspaceOutput accepts a destination under the workspace', () => {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-img-pdf-'));
  try {
    mkdirSync(join(root, 'output'), { recursive: true });
    assert.equal(isWorkspaceOutput(join(root, 'output', 'shot.pdf'), root), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('isWorkspaceOutput refuses a destination outside the workspace', () => {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-img-pdf-'));
  const outside = mkdtempSync(join(tmpdir(), 'career-ops-img-pdf-out-'));
  try {
    mkdirSync(join(root, 'output'), { recursive: true });
    assert.equal(isWorkspaceOutput(join(outside, 'shot.pdf'), root), false);
    assert.equal(isWorkspaceOutput(join(root, '..', 'shot.pdf'), root), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test('isWorkspaceOutput refuses a destination that only stays inside by spelling', () => {
  const parent = mkdtempSync(join(tmpdir(), 'career-ops-img-pdf-link-'));
  const root = join(parent, 'repo');
  const outside = join(parent, 'outside');
  try {
    mkdirSync(join(root, 'output'), { recursive: true });
    mkdirSync(outside, { recursive: true });
    // A link under the workspace is inside it as a string and outside it once
    // resolved. Windows needs a junction (a directory symlink needs a privilege
    // a non-elevated shell lacks).
    if (process.platform === 'win32') symlinkSync(outside, join(root, 'output', 'linked'), 'junction');
    else symlinkSync(join('..', '..', 'outside'), join(root, 'output', 'linked'));

    assert.equal(isWorkspaceOutput(join(root, 'output', 'linked', 'shot.pdf'), root), false);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test('the default workspace comes from the data root, not the working directory', () => {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-img-pdf-root-'));
  const previousRoot = process.env.CAREER_OPS_ROOT;
  const previousTracker = process.env.CAREER_OPS_TRACKER;
  try {
    mkdirSync(join(root, 'output'), { recursive: true });
    process.env.CAREER_OPS_ROOT = root;
    // CAREER_OPS_TRACKER outranks the root when deriving a workspace, so it is
    // cleared rather than inherited from the developer's shell (#3988).
    delete process.env.CAREER_OPS_TRACKER;

    assert.equal(isWorkspaceOutput(join(root, 'output', 'shot.pdf')), true);
    assert.equal(isWorkspaceOutput(join(root, '..', 'shot.pdf')), false);
  } finally {
    if (previousRoot === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = previousRoot;
    if (previousTracker === undefined) delete process.env.CAREER_OPS_TRACKER;
    else process.env.CAREER_OPS_TRACKER = previousTracker;
    rmSync(root, { recursive: true, force: true });
  }
});
