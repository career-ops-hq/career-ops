// The gate in tests/web-suites.mjs reports what happened to the suites it ran.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { after, test } from 'node:test';
import { listTree } from '../lib/walk-tree.mjs';
import { nodeTestBudgetMs, ROOT, startOrder } from './helpers.mjs';
import { pickShard } from './shard.mjs';
import { noWeb, runWebSuites, suitesAtOnce, webBudgetMs, webSuites } from './web-suites.mjs';

const dir = mkdtempSync(join(tmpdir(), 'web-suites-gate-'));
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10 }));

const suite = (name, body) => {
  const file = join(dir, name);
  mkdirSync(join(file, '..'), { recursive: true });
  // A dynamic import: test-all.mjs refuses a suite holding a second static one.
  writeFileSync(file, `const { test } = await import('node:test');\ntest('${name}', async () => { ${body} });\n`);
  return file;
};

test('passing suites report nothing', () => {
  assert.equal(runWebSuites([suite('ok.test.mjs', '')], 60_000), null);
});

test('a failing suite is reported with its own output', () => {
  const said = runWebSuites([suite('fine.test.mjs', ''), suite('bad.test.mjs', "throw new Error('the box was empty');")], 60_000);
  assert.match(said, /exit 1/);
  assert.match(said, /bad\.test\.mjs/);
  assert.match(said, /the box was empty/);
});

test('a run that hits its time limit says so (#8375)', () => {
  const said = runWebSuites([suite('slow.test.mjs', 'await new Promise((r) => setTimeout(r, 30_000));')], 1_500);
  assert.match(said, /killed after 1\.5s/);
});

test('the time limit grows with the number of suites, from 180 s (#8375)', () => {
  assert.equal(webBudgetMs(10), 180_000);
  assert.equal(webBudgetMs(500), 500_000);
});

test('a part runs half the cores at a time, rounded up', () => {
  assert.deepEqual([1, 2, 3, 4, 8].map(suitesAtOnce), [1, 1, 2, 2, 4]);
});

test("the runner's own limit on each part is longer than the part's", { skip: noWeb }, () => {
  for (const i of [1, 2]) assert.ok(nodeTestBudgetMs(`tests/web-suites-${i}.test.mjs`) > webBudgetMs(webSuites().length));
});

test('every suite under web/tests is found, in any folder', () => {
  suite('web/tests/lib/a.test.mjs', '');
  suite('web/tests/routes/deep/b.test.mjs', '');
  suite('web/tests/lib/helper.mjs', '');
  assert.deepEqual(webSuites(dir), ['lib/a', 'routes/deep/b'].map((f) => join('web', 'tests', `${f}.test.mjs`)));
});

test('the runner starts the slow suites first and keeps the rest in order', () => {
  assert.deepEqual(startOrder(['tests/a.test.mjs', 'tests/b.test.mjs', 'tests/web-suites-1.test.mjs', 'tests/z.test.mjs']), [2, 0, 1, 3]);
});

test('the two parts land on different shards', () => {
  const dirOfTests = join(ROOT, 'tests');
  const all = listTree(dirOfTests, { match: /\.test\.mjs$/ }).map((f) => relative(dirOfTests, f));
  for (const count of [2, 3]) {
    const shards = Array.from({ length: count }, (_, i) => pickShard(all, { index: i + 1, count }));
    const holding = shards.map((s) => s.filter((f) => /^web-suites-\d\.test\.mjs$/.test(f)).length);
    assert.deepEqual(holding.filter(Boolean), [1, 1], `${count} shards`);
  }
});
