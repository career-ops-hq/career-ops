// tests/extract-latex-empty-out.test.mjs — an empty --out is refused instead of
// being read as "no --out".
//
// requireOperand refuses `--out=` and a swallowed flag, but not an empty string
// after the flag, which is what an unset shell variable produces. The manifest
// was written only `if (outPath)`, so `--out ""` printed it, wrote no file, and
// exited 0: the next step (patch-latex-content.mjs) then had no manifest to read.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ROOT, NODE } from './helpers.mjs';

const source = join(ROOT, 'examples', 'latex-tex', 'resume-subheading.tex');

test('an empty or blank --out exits 1 and prints no manifest', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'extract-latex-empty-out-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const args of [[source, '--out', ''], [source, '--out', '  '], ['--out', '', source], [source, '--out', '', '--help']]) {
    const r = spawnSync(NODE, [join(ROOT, 'extract-latex-content.mjs'), ...args], { cwd: dir, encoding: 'utf8', timeout: 30000 });
    assert.equal(r.status, 1, `${JSON.stringify(args)}: exit ${r.status}\n${r.stderr}`);
    assert.match(r.stderr, /--out requires a value/, r.stderr);
    assert.equal(r.stdout, '', `${JSON.stringify(args)} printed the manifest`);
  }
  assert.deepEqual(readdirSync(dir), []);
});
