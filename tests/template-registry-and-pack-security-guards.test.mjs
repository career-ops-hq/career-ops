// tests/template-registry-and-pack-security-guards.test.mjs — regression tests
// for lib/templates-registry.mjs, validate-template-registry.mjs, and
// validate-template-pack.mjs symlink, coercion, blank-field, and CLI hardening.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRegistry, loadRegistryFiles, validateRegistryEntry } from '../lib/templates-registry.mjs';
import { validateRegistry } from '../validate-template-registry.mjs';
import { validatePack } from '../validate-template-pack.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const SHA = 'a'.repeat(40);
const CV = '<html><body><h1>{{NAME}}</h1><h2>{{SECTION_EXPERIENCE}}</h2>{{EXPERIENCE}}<h2>{{SECTION_EDUCATION}}</h2>{{EDUCATION}}</body></html>';

const goodEntry = (over = {}) => ({
  name: 'career-ops-template-demo',
  id: 'demo',
  repo: 'https://github.com/someone/career-ops-template-demo',
  kind: ['cv'],
  themes: 1,
  ats: true,
  license: 'MIT',
  version: '0.1.0',
  sha: SHA,
  ...over,
});

test('templates-registry rejects non-object/array entries, whitespace license/version, array-coerced id filename, and symlinked registry entries', (t) => {
  assert.ok(validateRegistryEntry(null, { idRe: ID_RE }).length > 0);
  assert.ok(validateRegistryEntry([], { idRe: ID_RE }).length > 0);
  assert.ok(validateRegistryEntry(goodEntry({ license: '   ' }), { idRe: ID_RE }).some((e) => /license/.test(e)));
  assert.ok(validateRegistryEntry(goodEntry({ version: '  \t ' }), { idRe: ID_RE }).some((e) => /version/.test(e)));

  const root = mkdtempSync(join(tmpdir(), 'co-tpl-reg-sec-'));
  const outside = mkdtempSync(join(tmpdir(), 'co-tpl-reg-out-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  const regDir = join(root, 'templates-registry');
  mkdirSync(regDir, { recursive: true });
  writeFileSync(join(regDir, 'demo.json'), JSON.stringify(goodEntry({ id: ['demo'] })));
  mkdirSync(join(regDir, 'dir.json'));

  const ext = join(outside, 'escaped.json');
  writeFileSync(ext, JSON.stringify(goodEntry({ id: 'escaped', name: 'career-ops-template-escaped' })));
  if (process.platform !== 'win32') {
    symlinkSync(ext, join(regDir, 'escaped.json'));
  }

  const problems = validateRegistry(root);
  assert.ok(problems.some((p) => /invalid id/.test(p)));
  assert.ok(problems.some((p) => /dir\.json: not a JSON object/.test(p)));
  if (process.platform !== 'win32') {
    assert.ok(problems.some((p) => /escaped\.json: not a JSON object/.test(p)));
  }
  assert.deepEqual(loadRegistry(root).packs.map((p) => p.id), [['demo']]);
  assert.equal(loadRegistryFiles(root).find((x) => x.file === 'dir.json')?.entry, null);
});

test('validate-template-pack rejects symlinked pack.json, intra-pack symlinks, array template entries, and unknown CLI flags', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'co-pack-sec-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));

  const arrPack = join(base, 'arr-pack');
  mkdirSync(join(arrPack, 'templates'), { recursive: true });
  mkdirSync(join(arrPack, 'previews'), { recursive: true });
  writeFileSync(join(arrPack, 'pack.json'), JSON.stringify({
    packVersion: 1,
    id: 'demo',
    name: 'career-ops-template-demo',
    displayName: 'Demo',
    description: 'Demo pack',
    author: 'someone',
    license: 'MIT',
    version: '0.1.0',
    templates: [['not', 'an', 'object']],
  }));
  const arrProblems = validatePack(arrPack);
  assert.ok(arrProblems.some((p) => /template entry is not an object/.test(p)));

  const nulPack = join(base, 'nul-pack');
  mkdirSync(nulPack, { recursive: true });
  writeFileSync(join(nulPack, 'pack.json'), JSON.stringify({
    packVersion: 1,
    id: 'demo',
    name: 'career-ops-template-demo',
    displayName: 'Demo',
    description: 'Demo pack',
    author: 'someone',
    license: 'MIT',
    version: '0.1.0',
    templates: [{
      id: 'plain',
      displayName: 'Plain',
      kind: 'cv',
      ats: true,
      atsRisk: 'none',
      files: { cv: 'templates/cv-template.plain.html\u0000bad' },
      previews: { cv: 'previews/plain-cv.png\u0000bad' },
    }],
  }));
  const nulProblems = validatePack(nulPack);
  assert.ok(nulProblems.some((p) => /NUL byte/.test(p)));

  if (process.platform !== 'win32') {
    const symPack = join(base, 'sym-pack');
    const realManifest = join(base, 'real-pack.json');
    mkdirSync(symPack, { recursive: true });
    writeFileSync(realManifest, '{}');
    symlinkSync(realManifest, join(symPack, 'pack.json'));
    assert.ok(validatePack(symPack).some((p) => /symlink/.test(p)));

    const intraPack = join(base, 'intra-pack');
    mkdirSync(join(intraPack, 'templates'), { recursive: true });
    mkdirSync(join(intraPack, 'previews'), { recursive: true });
    writeFileSync(join(intraPack, 'templates', 'actual.html'), CV);
    symlinkSync(join(intraPack, 'templates', 'actual.html'), join(intraPack, 'templates', 'cv-template.plain.html'));
    writeFileSync(join(intraPack, 'previews', 'plain-cv.png'), 'png');
    writeFileSync(join(intraPack, 'pack.json'), JSON.stringify({
      packVersion: 1,
      id: 'demo',
      name: 'career-ops-template-demo',
      displayName: 'Demo',
      description: 'Demo pack',
      author: 'someone',
      license: 'MIT',
      version: '0.1.0',
      templates: [{
        id: 'plain',
        displayName: 'Plain',
        kind: 'cv',
        ats: true,
        atsRisk: 'none',
        files: { cv: 'templates/cv-template.plain.html' },
        previews: { cv: 'previews/plain-cv.png' },
      }],
    }));
    assert.ok(validatePack(intraPack).some((p) => /symlink/.test(p)));
  }

  for (const badArgs of [['--bogus'], ['--help', '--bogus'], [arrPack, '--help'], [arrPack, arrPack]]) {
    const res = spawnSync(process.execPath, [join(ROOT, 'validate-template-pack.mjs'), ...badArgs], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 30_000,
    });
    assert.equal(res.status, 2, `expected exit 2 for ${JSON.stringify(badArgs)}, got ${res.status}`);
  }
});
