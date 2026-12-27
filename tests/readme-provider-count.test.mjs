// tests/readme-provider-count.test.mjs — the "N+ provider modules" figure in
// every README matches the provider registry.
//
// The READMEs said "55+ provider modules" while the scanner loaded more than
// 200. The figure is a floor, so it may lag the registry a little, but it must
// never claim more modules than load, and it must be raised once the registry
// has grown past it by MAX_LAG.
//
// Run:  node --test tests/readme-provider-count.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadProviders } from '../providers/_registry.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const MAX_LAG = 50;

const readmes = readdirSync(ROOT).filter((f) => /^README(\..+)?\.md$/.test(f)).sort();

/** The first number on the line that links the supported job boards table. */
function statedFloor(file) {
  const lines = readFileSync(join(ROOT, file), 'utf-8')
    .split(/\r?\n/)
    .filter((line) => line.includes('docs/SUPPORTED_JOB_BOARDS.md'));
  assert.equal(lines.length, 1, `${file}: expected one line linking docs/SUPPORTED_JOB_BOARDS.md, found ${lines.length}`);
  const n = lines[0].match(/(?<!\d)(\d+)(?!\d)/);
  assert.ok(n, `${file}: the job boards line states no provider count`);
  return Number(n[1]);
}

test('README.md and its translations are all checked', () => {
  assert.ok(readmes.includes('README.md'));
  assert.ok(readmes.length >= 16, `expected at least 16 READMEs, found ${readmes.length}`);
});

test('every README states the same provider count', () => {
  const floors = new Map(readmes.map((f) => [f, statedFloor(f)]));
  const english = floors.get('README.md');
  for (const [file, floor] of floors) assert.equal(floor, english, `${file} says ${floor}+, README.md says ${english}+`);
});

test('the stated provider count is a current floor of the registry', async () => {
  const loaded = (await loadProviders(join(ROOT, 'providers'))).size;
  const floor = statedFloor('README.md');
  assert.ok(floor <= loaded, `README.md claims ${floor}+ provider modules, but providers/ loads ${loaded}`);
  assert.ok(
    loaded - floor < MAX_LAG,
    `providers/ loads ${loaded} modules but README.md says ${floor}+: raise the figure in README.md and every README.*.md`,
  );
});
