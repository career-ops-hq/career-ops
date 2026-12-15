import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../extract-latex-content.mjs', import.meta.url));
const source = fileURLToPath(new URL('../examples/latex-tex/resume-subheading.tex', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [script, source, ...args], { encoding: 'utf8' });

test('extract requires a value for the manifest output flag', () => {
  for (const arg of ['--out', '--out=']) {
    const result = run(arg);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /--out/);
    assert.equal(result.stdout, '');
  }
});

test('extract writes the manifest with either spelling of the output flag', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'extract-latex-out-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const separate = join(root, 'separate.json');
  const inline = join(root, 'inline.json');
  for (const [file, args] of [[separate, ['--out', separate]], [inline, [`--out=${inline}`]]]) {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    const manifest = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(manifest.supported, true);
    assert.deepEqual(manifest, JSON.parse(result.stdout));
  }
});
