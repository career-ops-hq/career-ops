import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../scan-dayforce.mjs';
import { parseScanConfig } from '../lib/scan-config.mjs';

const web = new URL('../web/src/', import.meta.url);

test('scan and Explore clean the same filter lists', { skip: !existsSync(web) }, async () => {
  const { cleanChips } = await import(new URL('lib/clean-chips.mjs', web));
  const source = (url) => readFileSync(url, 'utf8').replaceAll('\r\n', '\n');
  assert.equal(source(new URL('lib/core/filter-words.mjs', web)),
    source(new URL('../lib/filter-words.mjs', import.meta.url)));

  const words = [' IN ', 'in', '-', '&', 'Zurich', 'Zürich', 'C++', 'word:AI', 'stem:dev', 'data + engineer'];
  const expected = cleanChips(words);
  const config = parseScanConfig(JSON.stringify({
    title_filter: { positive: words, negative: words },
    title_filter_full: { positive: words, negative: words },
    location_filter: { allow: words, block: words, always_allow: words, block_hard: words },
  }));
  for (const filter of Object.values(config)) {
    for (const list of Object.values(filter)) assert.deepEqual(list, expected);
  }
});

test('cleaning preserves unrelated YAML aliases and long CLI lists', () => {
  const config = parseScanConfig('title_filter: &filter\n  positive: ["-", "C++"]\nother: *filter');
  assert.deepEqual(config.title_filter.positive, ['C++']);
  assert.deepEqual(config.other.positive, ['-', 'C++']);
  const negative = Array.from({ length: 513 }, (_, i) => 'term' + i);
  assert.deepEqual(parseScanConfig(JSON.stringify({ title_filter: { negative } })).title_filter.negative, negative);
});

test('a scan cleans portal filter words in memory, keeping the first spelling', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'scan-filter-words-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'portals.yml');
  const yaml = `title_filter:
  positive: ["Engineer", "engineer", "Ｅngineer"]
  negative: ["-", "&", "Intern"]
location_filter:
  block: ["-", "Paris"]
`;
  writeFileSync(path, yaml);
  const { filters } = loadConfig(path);
  const title = 'Engineer - Research & Development';
  assert.equal(filters.titleFilter(title), true);
  assert.equal(filters.titleFilter('Engineer Intern'), false);
  assert.deepEqual(filters.matchedTitleKeywords(title), ['Engineer']);
  assert.equal(filters.locationFilter('Aix-en-Provence'), true);
  assert.equal(filters.locationFilter('Paris'), false);
  assert.equal(readFileSync(path, 'utf8'), yaml);
});
