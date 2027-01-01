// scan-interamt.mjs keyword resolution: a bare string entry in
// interamt_searches is a keyword (the form scan-seek already accepts), and a
// malformed block or entry is a configuration error that names its position.
// Before this, `- Informatiker` mapped to undefined and was filtered out, so
// the run searched zero keywords and exited 0 reporting nothing, and a
// non-list block crashed the module on `.map`.
//
// No network and no browser: the error path returns from main() before the
// browser launches, which the spawn case pins.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

// scan-interamt.mjs reads portals.yml while it loads, so a static import would
// read the developer's own file (and fail on a malformed one). Point it at an
// empty fixture root first, import afterwards, then put the environment back.
const initRoot = mkdtempSync(join(tmpdir(), 'interamt-init-'));
writeFileSync(join(initRoot, 'portals.yml'), '{}\n');
const savedEnv = { CAREER_OPS_ROOT: process.env.CAREER_OPS_ROOT, CAREER_OPS_PORTALS: process.env.CAREER_OPS_PORTALS };
process.env.CAREER_OPS_ROOT = initRoot;
process.env.CAREER_OPS_PORTALS = join(initRoot, 'portals.yml');
let resolveInteramtKeywords;
try {
  ({ resolveInteramtKeywords } = await import('../scan-interamt.mjs'));
} finally {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}
after(() => rmSync(initRoot, { recursive: true, force: true }));

test('no block configured means the caller falls back to its defaults', () => {
  assert.deepEqual(resolveInteramtKeywords(undefined, null), { keywords: null });
  assert.deepEqual(resolveInteramtKeywords(null, null), { keywords: null });
});

test('a --keyword replaces the configured list', () => {
  assert.deepEqual(resolveInteramtKeywords(undefined, 'Informatiker'), { keywords: ['Informatiker'] });
  assert.deepEqual(
    resolveInteramtKeywords([{ was: 'Datenanalyst' }], 'Informatiker'),
    { keywords: ['Informatiker'] },
  );
});

test('documented was: entries resolve to their keywords', () => {
  assert.deepEqual(
    resolveInteramtKeywords([{ was: ' Softwareentwickler ' }, { was: 'Informatiker' }], null),
    { keywords: ['Softwareentwickler', 'Informatiker'] },
  );
});

test('bare string entries are keywords, no longer dropped to a silent zero-keyword run', () => {
  assert.deepEqual(
    resolveInteramtKeywords(['Informatiker', { was: 'Datenanalyst' }], null),
    { keywords: ['Informatiker', 'Datenanalyst'] },
  );
});

test('an entry without a usable keyword is a configuration error naming its position', () => {
  for (const bad of [42, {}, { was: 42 }, { was: '  ' }, '']) {
    const { error } = resolveInteramtKeywords([{ was: 'Informatiker' }, bad], null);
    assert.match(error, /interamt_searches\[1\]/, `entry ${JSON.stringify(bad)} must be named`);
  }
});

test('a non-list block is a configuration error, not a crash on .map', () => {
  const { error } = resolveInteramtKeywords('Informatiker', null);
  assert.match(error, /interamt_searches must be a list/);
});

test('the CLI reports a malformed block as exit 1 before the browser starts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'interamt-keywords-'));
  try {
    writeFileSync(join(dir, 'portals.yml'), 'interamt_searches: just-a-string\n');
    const env = { ...process.env };
    for (const key of Object.keys(env)) if (key.startsWith('CAREER_OPS_')) delete env[key];
    env.CAREER_OPS_ROOT = dir;
    env.CAREER_OPS_PORTALS = join(dir, 'portals.yml');

    const result = spawnSync(
      process.execPath,
      [fileURLToPath(new URL('../scan-interamt.mjs', import.meta.url))],
      { cwd: dir, env, encoding: 'utf8', timeout: 30_000 },
    );

    assert.equal(result.status, 1, describeSpawn(result));
    assert.match(result.stderr, /interamt_searches must be a list/);
    assert.equal(result.stdout, '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
