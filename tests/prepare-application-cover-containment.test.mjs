// tests/prepare-application-cover-containment.test.mjs — --pdf is confined to
// output/, but --cover (readCover()) resolved against DATA_ROOT with no
// containment check and echoed the first 80 chars of any readable file in the
// field summary, so `--cover ../../secret.txt` was an 80-character
// arbitrary-file read oracle. Confine --cover to output/ the same way.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

function setup(t) {
  const outer = mkdtempSync(join(tmpdir(), 'career-ops-prepare-cover-'));
  const root = join(outer, 'root');
  mkdirSync(join(root, 'config'), { recursive: true });
  mkdirSync(join(root, 'output'), { recursive: true });
  writeFileSync(join(root, 'config', 'profile.yml'), 'full_name: Alex Example\n');
  writeFileSync(join(root, 'output', 'fictional.pdf'), '%PDF-fixture');
  writeFileSync(join(outer, 'secret.txt'), 'SECRET-MARKER outside the data root and output');
  t.after(() => rmSync(outer, { recursive: true, force: true }));
  return { outer, root };
}

const run = (root, args) => spawnSync(process.execPath, [join(ROOT, 'prepare-application.mjs'), ...args], {
  env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_PROFILE: '' },
  encoding: 'utf8',
});

test('--cover outside output/ is refused and its contents are not echoed', (t) => {
  const { outer, root } = setup(t);
  const r = run(root, ['--url', 'https://boards.greenhouse.io/fictional/jobs/1', '--pdf', 'output/fictional.pdf', '--cover', '../secret.txt']);
  assert.ok(!r.stdout.includes('SECRET-MARKER'), `secret leaked into stdout: ${r.stdout}`);
  assert.match(r.stderr, /--cover must point to a file inside output\//);
  assert.equal(r.status, 1, r.stderr);
});

test('--cover output/..cover.txt inside output/ is not mistaken for a parent traversal', (t) => {
  const { root } = setup(t);
  writeFileSync(join(root, 'output', '..cover.txt'), 'Dear team, I am excited to apply for this role.');
  const r = run(root, ['--url', 'https://boards.greenhouse.io/fictional/jobs/1', '--pdf', 'output/fictional.pdf', '--cover', 'output/..cover.txt']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Dear team/);
});

test('--cover inside output/ still works', (t) => {
  const { root } = setup(t);
  writeFileSync(join(root, 'output', 'cover.txt'), 'Dear team, I am excited to apply for this role.');
  const r = run(root, ['--url', 'https://boards.greenhouse.io/fictional/jobs/1', '--pdf', 'output/fictional.pdf', '--cover', 'output/cover.txt']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Dear team/);
});
