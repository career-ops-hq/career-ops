import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(ROOT, 'archive-posting.mjs');
const URL_ARG = 'https://boards.greenhouse.io/acme/jobs/123';

function testEnv(root) {
  return {
    ...process.env,
    CAREER_OPS_ROOT: root,
    CAREER_OPS_PIPELINE: join(root, 'data', 'pipeline.md'),
  };
}

function runDryRun(root) {
  return spawnSync(
    process.execPath,
    [SCRIPT, '--dry-run', '--report=7', '--company=Acme', '--role=Engineer', URL_ARG],
    { cwd: ROOT, env: testEnv(root), encoding: 'utf8' },
  );
}

function freshRoot() {
  return mkdtempSync(join(tmpdir(), 'archive-dry-run-'));
}

function outputName(stdout) {
  const m = stdout.match(/Output:\s+jds\/(\S+)/);
  assert.ok(m, `expected an Output line in:\n${stdout}`);
  return m[1];
}

test('dry-run does not print paste-ready references for files it never saved', () => {
  const root = freshRoot();
  try {
    const res = runDryRun(root);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /\(dry-run — not saved\)/);
    assert.doesNotMatch(res.stdout, /paste into pipeline\.md/);
    assert.match(res.stdout, /Would-be references \(dry-run/);
    assert.doesNotMatch(res.stdout, /^\s+References \(/m);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('dry-run preview matches the collision suffix the real run would use', () => {
  const root = freshRoot();
  try {
    const first = runDryRun(root);
    assert.equal(first.status, 0, first.stderr);
    const base = outputName(first.stdout);
    assert.match(base, /\.pdf$/);

    const jds = join(root, 'jds');
    mkdirSync(jds, { recursive: true });
    writeFileSync(join(jds, base), '%PDF-1.4 placeholder\n');
    const second = runDryRun(root);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(outputName(second.stdout), base.replace(/\.pdf$/, '-2.pdf'));

    writeFileSync(join(jds, base.replace(/\.pdf$/, '-2.pdf')), '%PDF-1.4 placeholder\n');
    const third = runDryRun(root);
    assert.equal(third.status, 0, third.stderr);
    assert.equal(outputName(third.stdout), base.replace(/\.pdf$/, '-3.pdf'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('dry-run writes no files', () => {
  const root = freshRoot();
  try {
    const res = runDryRun(root);
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(readdirSync(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function runPipelineDryRun(root) {
  return spawnSync(
    process.execPath,
    [SCRIPT, '--dry-run', '--pipeline'],
    { cwd: ROOT, env: testEnv(root), encoding: 'utf8' },
  );
}

function outputNames(stdout) {
  return [...stdout.matchAll(/Output:\s+jds\/(\S+)/g)].map(m => m[1]);
}

test('dry-run preview reserves names it already previewed for a repeated pending line', () => {
  const root = freshRoot();
  try {
    mkdirSync(join(root, 'data'), { recursive: true });
    const row = `- [ ] ${URL_ARG} | Acme | Engineer`;
    writeFileSync(join(root, 'data', 'pipeline.md'), ['## Pending', row, row, ''].join('\n'));

    const first = runPipelineDryRun(root);
    assert.equal(first.status, 0, first.stderr);
    const names = outputNames(first.stdout);
    assert.equal(names.length, 2, first.stdout);
    assert.match(names[0], /\.pdf$/);
    assert.equal(names[1], names[0].replace(/\.pdf$/, '-2.pdf'));

    const jds = join(root, 'jds');
    mkdirSync(jds, { recursive: true });
    writeFileSync(join(jds, names[0]), '%PDF-1.4 placeholder\n');
    const second = runPipelineDryRun(root);
    assert.equal(second.status, 0, second.stderr);
    assert.deepEqual(outputNames(second.stdout), [
      names[0].replace(/\.pdf$/, '-2.pdf'),
      names[0].replace(/\.pdf$/, '-3.pdf'),
    ]);
    assert.deepEqual(readdirSync(jds), [names[0]]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
