// tests/tracker-atomic-write-keeps-mode.test.mjs — a tracker or contacts file
// restricted to the owner stays restricted after a script rewrites it.
//
// writeFileAtomic() replaces the file with a new one, so the replacement took
// the process umask: a 0600 data/applications.md (or contacts.tsv, which holds
// recruiters' names, emails and phone numbers) came back as 0644 under umask
// 022 after dedup-tracker, merge-tracker, set-status or contact-extract wrote
// it. The helper now keeps the mode the target already had unless the caller
// passes one.
//
// Run:  node --test tests/tracker-atomic-write-keeps-mode.test.mjs

// helpers.mjs first: it pins the data root to a sandbox.
import './helpers.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeFileAtomic } from '../tracker-utils.mjs';

// The bug needs the common umask: under 077 a new file is already 0600, so the
// reset to 0644 the issue describes would not show.
function withUmask(mask, fn) {
  const before = process.umask();
  process.umask(mask);
  try { return fn(); } finally { process.umask(before); }
}

test('writeFileAtomic keeps the mode the target already had', () => {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-atomic-mode-'));
  try {
    const file = join(dir, 'applications.md');
    writeFileSync(file, 'before\n');
    chmodSync(file, 0o600);
    withUmask(0o022, () => writeFileAtomic(file, 'after\n'));
    assert.equal(readFileSync(file, 'utf8'), 'after\n');
    assert.equal(statSync(file).mode & 0o777, 0o600, 'a 0600 tracker stays 0600 after an atomic write');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('writeFileAtomic keeps a contacts.tsv restricted to the owner', () => {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-atomic-contacts-'));
  try {
    const file = join(dir, 'contacts.tsv');
    writeFileSync(file, 'num\tname\n');
    chmodSync(file, 0o600);
    withUmask(0o022, () => writeFileAtomic(file, 'num\tname\n7\tRecruiter\n'));
    assert.equal(statSync(file).mode & 0o777, 0o600);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an explicit mode wins over the existing one', () => {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-atomic-explicit-'));
  try {
    const file = join(dir, 'applications.md');
    writeFileSync(file, 'x\n');
    chmodSync(file, 0o600);
    writeFileAtomic(file, 'y\n', { mode: 0o644 });
    assert.equal(statSync(file).mode & 0o777, 0o644);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a file that does not exist yet keeps the umask default', () => {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-atomic-new-'));
  try {
    const file = join(dir, 'applications.md');
    withUmask(0o022, () => writeFileAtomic(file, 'new\n'));
    assert.equal(statSync(file).mode & 0o777, 0o644);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
