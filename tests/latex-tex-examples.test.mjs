// tests/latex-tex-examples.test.mjs: reading and patching the example .tex CVs in
// examples/latex-tex/, the layouts `latex-tex` mode supports.
//
// Run:  node --test tests/latex-tex-examples.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, NODE, rmSync } from './helpers.mjs';
import { applyPatches, buildManifest } from '../lib/latex-content.mjs';

const EXAMPLES = join(ROOT, 'examples', 'latex-tex');

const LAYOUTS = [
  ['resume-subheading-withouttitle.tex', 'resumeSubheading', ['bullet', 'bullet', 'skill', 'skill', 'skill']],
  ['resume-subheading.tex', 'resumeSubheading', ['bullet', 'bullet', 'bullet', 'skill', 'skill']],
  ['tabularx-itemize.tex', 'tabularx-itemize', ['item', 'item', 'item', 'item', 'item']],
];

for (const [file, family, kinds] of LAYOUTS) {
  const tex = readFileSync(join(EXAMPLES, file), 'utf8');
  const { family: found, supported, slots } = buildManifest(file, tex);

  test(`${file} is read as ${family} with its editable slots`, () => {
    assert.equal(found, family);
    assert.equal(supported, true);
    assert.deepEqual(slots.map((s) => s.kind), kinds);
  });

  test(`${file}: macro definitions and commented-out calls are not slots`, () => {
    assert.deepEqual(slots.filter((s) => /#[12]|Stale commented/.test(s.text)), []);
  });

  test(`${file}: patching each slot with its own text changes nothing`, () => {
    const same = slots.map(({ id, text }) => ({ id, text }));
    assert.equal(applyPatches(tex, same, slots, { escape: false }), tex);
  });

  test(`${file}: patches replace their own slots and nothing else`, () => {
    let expected = tex;
    for (const { id, text } of slots) {
      assert.equal(tex.split(text).length, 2, `the example needs a unique text in ${id}`);
      expected = expected.replace(text, () => `New ${id}.`);
    }
    assert.equal(applyPatches(tex, slots.map(({ id }) => ({ id, text: `New ${id}.` })), slots), expected);
  });
}

test('the extract and patch commands work together', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'latex-tex-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = join(EXAMPLES, 'resume-subheading.tex');
  const command = (...args) => {
    const run = spawnSync(NODE, args, { cwd: ROOT, encoding: 'utf8', timeout: 60_000 });
    assert.equal(run.status, 0, run.stdout + run.stderr);
  };
  command('extract-latex-content.mjs', source, '--out', join(dir, 'manifest.json'));
  const { slots } = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  writeFileSync(join(dir, 'patches.json'), JSON.stringify({ slots, patches: [{ id: slots[0].id, text: 'Tailored text.' }] }));
  command('patch-latex-content.mjs', source, join(dir, 'patches.json'), join(dir, 'out.tex'));
  assert.equal(readFileSync(join(dir, 'out.tex'), 'utf8'), readFileSync(source, 'utf8').replace(slots[0].text, () => 'Tailored text.'));
});
