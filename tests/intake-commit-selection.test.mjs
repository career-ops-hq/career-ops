import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const script = join(import.meta.dirname, '..', 'intake.mjs');
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^CAREER_OPS_/i.test(key)));

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'intake-commit-selection-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const docs = join(root, 'documents', 'cv');
  const state = join(root, 'data', 'intake-state.json');
  const snapshots = join(root, 'data', 'intake-snapshots');
  mkdirSync(docs, { recursive: true });
  writeFileSync(join(docs, 'current.md'), '# Current CV\n');
  writeFileSync(join(docs, 'older.md'), '# Older CV\n');
  writeFileSync(join(docs, 'empty.md'), '\n  \n');
  writeFileSync(join(docs, 'unsupported.docx'), 'not supported by intake\n');
  return {
    state, snapshots,
    run: (...args) => spawnSync(process.execPath, [script, ...args], {
      cwd: root, encoding: 'utf8', timeout: 30_000,
      env: { ...cleanEnv, CAREER_OPS_ROOT: root },
    }),
  };
}

function rejected(result, message) {
  assert.ifError(result.error);
  assert.equal(result.status, 1, result.stderr || result.stdout);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, message);
}

function unchanged({ state, snapshots }) {
  assert.equal(existsSync(state), false, 'no ledger written');
  assert.equal(existsSync(snapshots), false, 'no snapshots written');
}

test('an explicitly selected source without extractable text is not a successful commit', (t) => {
  const w = workspace(t);
  rejected(w.run('--commit', 'cv/empty.md'), /cv\/empty\.md.*no text extracted/);
  unchanged(w);
});

test('a failed selected extraction prevents a partial commit of the good files', (t) => {
  const w = workspace(t);
  const r = w.run('--commit', 'cv/current.md', 'documents/cv/unsupported.docx', './cv/empty.md');
  rejected(r, /cv\/unsupported\.docx.*export to PDF/i);
  assert.match(r.stderr, /cv\/empty\.md.*no text extracted/);
  unchanged(w);
});

test('--all cannot widen a commit that also names individual paths', (t) => {
  const w = workspace(t);
  for (const args of [
    ['--commit', 'cv/current.md', '--all'],
    ['--commit', '--all', 'cv/current.md'],
    ['cv/current.md', '--commit', '--all'],
  ]) {
    rejected(w.run(...args), /--all.*(?:path|source)/);
    unchanged(w);
  }
});

test('a text or diff read cannot silently take precedence over a commit', (t) => {
  const w = workspace(t);
  for (const args of [
    ['--commit', 'cv/current.md', '--text', 'cv/older.md'],
    ['--diff=cv/older.md', '--commit', '--all'],
  ]) {
    rejected(w.run(...args), /--commit.*(?:--text|--diff)/);
    unchanged(w);
  }
});

test('retrying an ingested source is a no-op; a bare --commit --all skips ineligible files', (t) => {
  const w = workspace(t);
  const one = w.run('--commit', './cv/current.md');
  assert.equal(one.status, 0, one.stderr);
  assert.match(one.stdout, /^Recorded 1 /);
  const original = readFileSync(w.state, 'utf8');
  const retry = w.run('--commit', 'documents/cv/current.md');
  assert.equal(retry.status, 0, retry.stderr);
  assert.match(retry.stdout, /^Recorded 0 /);
  assert.equal(readFileSync(w.state, 'utf8'), original);
  const rest = w.run('--commit', '--all');
  assert.equal(rest.status, 0, rest.stderr);
  assert.match(rest.stdout, /^Recorded 1 /);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(w.state, 'utf8')).ingested).sort(), ['cv/current.md', 'cv/older.md']);
});
