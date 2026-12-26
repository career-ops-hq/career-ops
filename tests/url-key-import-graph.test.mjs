// url-key.mjs is imported by providers/_http.mjs, so whatever it imports loads
// with every provider. Embedders that vendor a set of provider files review that
// graph on each bump (#8906). The Himalayas URL parser is pure, so the graph must
// not carry himalayas-posting.mjs, its CLI entry or node:fs/promises.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

// Static relative imports, followed; bare specifiers collected per file.
function importGraph(entry) {
  const files = new Set();
  const bare = new Map();
  const queue = [join(ROOT, entry)];
  const spec = /(?:from\s+|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g;
  while (queue.length) {
    const file = queue.pop();
    if (files.has(file) || !existsSync(file)) continue;
    files.add(file);
    for (const [, s] of readFileSync(file, 'utf8').matchAll(spec)) {
      if (s.startsWith('.')) queue.push(join(dirname(file), s));
      else bare.set(s, relative(ROOT, file).replaceAll('\\', '/'));
    }
  }
  return { files: [...files].map((f) => relative(ROOT, f).replaceAll('\\', '/')), bare };
}

test('control: the walker sees himalayas-posting.mjs and its node:fs/promises import', () => {
  const { files, bare } = importGraph('himalayas-posting.mjs');
  assert.ok(files.includes('himalayas-posting.mjs'));
  assert.ok(files.includes('lib/himalayas-url.mjs'), 'himalayas-posting.mjs re-exports the URL parser');
  assert.ok(bare.has('node:fs/promises'));
});

// What himalayas-posting.mjs used to drag in: itself, its CLI entry guard and
// its markup stripper.
const POSTING_ONLY = ['himalayas-posting.mjs', 'lib/is-main-module.mjs', 'lib/jd-parse.mjs'];

for (const entry of ['url-key.mjs', 'providers/_http.mjs']) {
  test(`${entry} loads the Himalayas URL parser without himalayas-posting.mjs (#8906)`, () => {
    const { files } = importGraph(entry);
    assert.ok(files.includes('lib/himalayas-url.mjs'), `${entry} should reach lib/himalayas-url.mjs`);
    for (const f of POSTING_ONLY) assert.ok(!files.includes(f), `${entry} reaches ${f}`);
  });
}

// providers/_http.mjs reads node:fs/promises through its own response cache
// (providers/_http-cache.mjs), so this holds for url-key.mjs, not for every provider.
test('url-key.mjs no longer reaches node:fs/promises (#8906)', () => {
  const { bare } = importGraph('url-key.mjs');
  assert.ok(!bare.has('node:fs/promises'), `url-key.mjs reaches node:fs/promises through ${bare.get('node:fs/promises')}`);
});

test('himalayas-posting.mjs re-exports the same resolver', async () => {
  const posting = await import('../himalayas-posting.mjs');
  const url = await import('../lib/himalayas-url.mjs');
  assert.equal(posting.resolveHimalayasPosting, url.resolveHimalayasPosting);
});
