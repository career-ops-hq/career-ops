// tests/generate-pdf-font-inlining.test.mjs: inlineLocalFonts turns the
// templates' ./fonts references into data: URLs, and only those (#951).
//
// generate-pdf-font-cache.test.mjs covers the cache and keeps probe files named
// `__…` in fonts/ while it runs, so this suite uses a shipped font (#5146).
//
// Run:  node --test tests/generate-pdf-font-inlining.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inlineLocalFonts } from '../generate-pdf.mjs';

test('a shipped font becomes a data: URL with the file\'s own bytes', async () => {
  const bytes = readFileSync(new URL('../fonts/dm-sans-latin.woff2', import.meta.url)).toString('base64');
  assert.equal(
    await inlineLocalFonts("@font-face { src: url('./fonts/dm-sans-latin.woff2') format('woff2'); }"),
    `@font-face { src: url('data:font/woff2;base64,${bytes}') format('woff2'); }`,
  );
});

// The last two name files that exist, so a reference that got through would be
// inlined (/etc/passwd on Windows is only a missing font).
for (const [what, name] of [
  ['a missing font', 'does-not-exist.woff2'],
  ['a path that climbs out of fonts/', '../package.json'],
  ['an absolute path', '/etc/passwd'],
]) {
  test(`${what} keeps its original reference`, async (t) => {
    const warn = t.mock.method(console, 'warn', () => {});
    const css = `src: url('./fonts/${name}');`;
    assert.equal(await inlineLocalFonts(css), css);
    assert.equal(warn.mock.callCount(), 1);
  });
}
