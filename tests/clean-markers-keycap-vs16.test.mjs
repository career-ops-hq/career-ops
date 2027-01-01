import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../clean-markers.mjs', import.meta.url));

function run(args, dir) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: 'utf8' });
}

test('--keep-script-joiners keeps the VS16 of a keycap emoji', () => {
  const dir = mkdtempSync(join(tmpdir(), 'clean-markers-keycap-'));
  try {
    const file = join(dir, 'note.md');
    const text = 'Top 1\uFE0F\u20E3 skill: Go\n';
    writeFileSync(file, text);

    const audit = run(['audit', '--keep-script-joiners', file], dir);
    assert.equal(audit.status, 0, audit.stdout + audit.stderr);
    assert.match(audit.stdout, /hidden chars: none/);

    const clean = run(['clean', '--keep-script-joiners', file], dir);
    assert.equal(clean.status, 0, clean.stdout + clean.stderr);
    assert.equal(readFileSync(file, 'utf8'), text);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('clean removes a marker before a keycap and preserves the keycap VS16', () => {
  const dir = mkdtempSync(join(tmpdir(), 'clean-markers-keycap-clean-'));
  try {
    const file = join(dir, 'note.md');
    const expected = 'Top 1\uFE0F\u20E3 skill: Go\n';
    writeFileSync(file, '\u200B' + expected);

    const clean = run(['clean', '--keep-script-joiners', file], dir);
    assert.equal(clean.status, 0, clean.stdout + clean.stderr);
    assert.equal(readFileSync(file, 'utf8'), expected);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a VS16 after a digit that is not a keycap is still stripped', () => {
  const dir = mkdtempSync(join(tmpdir(), 'clean-markers-vs16-'));
  try {
    const file = join(dir, 'note.md');
    writeFileSync(file, 'plain 1\uFE0F digit\n');
    const audit = run(['audit', '--keep-script-joiners', file], dir);
    assert.equal(audit.status, 1);
    assert.match(audit.stdout, /VARIATION-SEL U\+FE0F/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
