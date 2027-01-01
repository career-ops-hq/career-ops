// tests/ts-check-modules.test.mjs — the access-control and lock modules stay type-checked (F67).
//
// web/'s TypeScript program reads .ts and .tsx; a .mjs file is checked only when
// it opts in with `// @ts-check` AND the program includes it. These modules
// decide who may reach the local server and who holds a lock, so they opt in,
// and web/tsconfig.json names each one so tsc reads it whether or not a .ts file
// imports it. web-ci.yml runs `npx tsc --noEmit` over that program.
//
// This suite runs in the required check, where TypeScript is not installed, so
// it cannot type-check anything. It guards the two switches instead: drop the
// pragma or the tsconfig entry and tsc stops looking without saying so.
//
// lib/dir-lock.mjs is the core original of web/src/lib/core/dir-lock.mjs, kept
// byte-identical by web/tests/lib/dir-lock.test.mjs, so it carries the pragma
// too and the web copy's type-check covers its text.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');

// Paths relative to web/, as web/tsconfig.json's "include" spells them.
const WEB_CHECKED = [
  'src/lib/bind-host.mjs',
  'src/lib/claude-invocation.mjs',
  'src/lib/cli-fencing.mjs',
  'src/lib/core/dir-lock.mjs',
  'src/lib/origin-guard.mjs',
];

const firstLine = (rel) => readFileSync(join(ROOT, rel), 'utf8').split(/\r?\n/, 1)[0];

test('each checked module opens with // @ts-check', () => {
  for (const rel of [...WEB_CHECKED.map((p) => `web/${p}`), 'lib/dir-lock.mjs']) {
    assert.equal(firstLine(rel), '// @ts-check', `${rel} must start with "// @ts-check" or tsc skips it`);
  }
});

test('web/tsconfig.json includes each checked module', () => {
  const { include } = JSON.parse(readFileSync(join(ROOT, 'web', 'tsconfig.json'), 'utf8'));
  for (const rel of WEB_CHECKED) {
    assert.ok(include.includes(rel), `web/tsconfig.json "include" must list ${rel}`);
  }
});
