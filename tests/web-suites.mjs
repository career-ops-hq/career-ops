// tests/web-suites.mjs — runs web/'s unit suites from the required check.
//
// web-ci.yml is informative only, so without this a web/ change that breaks its
// own suites could still merge (#2185). web-suites-1.test.mjs and
// web-suites-2.test.mjs each run half. Their names sort next to each other, so
// `--shard` puts them on different machines (tests/shard.mjs).
//
// The list is everything under web/tests, the same as web/package.json's
// `tests/**/*.test.mjs`, so a suite in a new folder there is run here too.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join, relative } from 'node:path';
import { listTree } from '../lib/walk-tree.mjs';
import { NODE, ROOT, describeRunEnd, formatRunFailure, lastRunFailure, run } from './helpers.mjs';
import { pickShard } from './shard.mjs';

const PARTS = 2;

/** Every web suite, relative to the repo root. listTree skips nested checkouts (#3762). */
export function webSuites(root = ROOT) {
  return listTree(join(root, 'web', 'tests'), { match: /\.test\.mjs$/ }).map((f) => relative(root, f)).sort();
}

/**
 * The time limit for one part: 1 s per web suite, at least 180 s (#8375).
 * It counts every suite, not the part's half, because each part also gets half
 * the cores.
 */
export function webBudgetMs(count) {
  return Math.max(180_000, count * 1_000);
}

/**
 * How many suites one part runs at a time: half the cores, rounded up. Rounded
 * down, a 3-core macOS runner ran them one by one and hit the time limit.
 */
export function suitesAtOnce(cores) {
  return Math.ceil(cores / PARTS);
}

/**
 * Run some suites in one `node --test` child.
 *
 * @param {string[]} files
 * @param {number} timeout - In milliseconds.
 * @returns {string|null} What went wrong, with the child's output, or null.
 */
export function runWebSuites(files, timeout) {
  // With NODE_TEST_CONTEXT inherited from the `node --test` this runs under, the
  // child would report to that runner and exit 0 whatever its tests did.
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  const args = ['--experimental-strip-types', '--test', `--test-concurrency=${suitesAtOnce(availableParallelism())}`, ...files];
  if (run(NODE, args, { timeout, env }) !== null) return null;
  return `web suites failed (${describeRunEnd(lastRunFailure(), timeout)})${formatRunFailure()}`;
}

/** Why the web suites cannot run here, or false. web/ is in no SYSTEM_PATHS entry, so an installed copy may lack it. */
export const noWeb = !existsSync(join(ROOT, 'web')) && 'web/ is not in this checkout';

/** Fail unless part `index` of the web suites passes. */
export function checkWebSuites(index) {
  const all = webSuites();
  const files = pickShard(all, { index, count: PARTS });
  assert.ok(files.length > 0, 'web/tests has no *.test.mjs to run');
  assert.equal(runWebSuites(files, webBudgetMs(all.length)), null);
}
