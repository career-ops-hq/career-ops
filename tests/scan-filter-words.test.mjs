import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseScanConfig } from '../lib/scan-config.mjs';

const web = new URL('../web/src/', import.meta.url);

test('scan and Explore clean the same filter lists', { skip: !existsSync(web) }, async () => {
  const { cleanChips } = await import(new URL('lib/clean-chips.mjs', web));
  const source = (url) => readFileSync(url, 'utf8').replaceAll('\r\n', '\n');
  assert.equal(source(new URL('lib/core/filter-words.mjs', web)),
    source(new URL('../lib/filter-words.mjs', import.meta.url)));

  const words = [' IN ', 'in', '-', '&', 'Zurich', 'Zürich', 'C++', 'word:AI', 'stem:dev', 'data + engineer'];
  const expected = cleanChips(words);
  assert.deepEqual(expected, ['IN', 'Zurich', 'Zürich', 'C++', 'word:AI', 'stem:dev', 'data + engineer']);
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

test('scalar location filters are cleaned like single-item lists', () => {
  const config = parseScanConfig('location_filter: {block: "-", allow: " Paris "}');
  assert.deepEqual(config.location_filter, { block: [], allow: ['Paris'] });
});

test('scanning and refiltering agree without changing portals.yml', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'scan-filter-words-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'portals.yml');
  const yaml = `title_filter:
  positive: ["Engineer", "engineer", "Ｅngineer"]
  negative: ["-", "&", "Intern"]
location_filter:
  block: ["-", "Paris"]
dayforce_boards:
  - name: Studio
    tenant: studio
    title_filter: &entry
      positive: ["Designer", "designer"]
      negative: ["-", "Intern"]
  - name: Inherit
    tenant: inherit
    title_filter:
      positive: ["-"]
      negative: ["Temp"]
tracked_companies:
  - name: Studio
    title_filter: *entry
`;
  writeFileSync(path, yaml);
  // The scanner resolves profile and blacklist paths at import time.
  for (const [key, value] of Object.entries({
    CAREER_OPS_ROOT: dir,
    CAREER_OPS_PROFILE: join(dir, 'profile.yml'),
    CAREER_OPS_BLOCKLIST: join(dir, 'blacklist.md'),
    CAREER_OPS_BLACKLIST: join(dir, 'blacklist.md'),
  })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  const { loadConfig } = await import('../scan-dayforce.mjs');
  const { parsePortals } = await import('../openrouter-runner.mjs');
  const { loadPendingRefilter } = await import('../lib/pipeline-refilter.mjs');
  const { boards, filters, filtersForBoard } = loadConfig(path);
  const title = 'Engineer - Research & Development';
  assert.equal(filters.titleFilter(title), true);
  assert.equal(filters.titleFilter('Engineer Intern'), false);
  assert.deepEqual(filters.matchedTitleKeywords(title), ['Engineer']);
  assert.equal(filters.locationFilter('Aix-en-Provence'), true);
  assert.equal(filters.locationFilter('Paris'), false);
  assert.equal(parsePortals(yaml).titleMatches(title), true);
  const refilter = loadPendingRefilter(path, join(dir, 'history.tsv'));
  const row = { role: title, company: 'Acme', location: 'London', url: 'https://example.org/1' };
  assert.equal(refilter(row), null);
  assert.equal(refilter({ ...row, role: 'Engineer Intern' }), 'title_filter');

  const studio = filtersForBoard(boards[0]);
  const role = 'Designer - UX';
  assert.equal(studio.titleGate(role), 'match');
  assert.deepEqual(studio.matchedTitleKeywords(role), ['Designer']);
  assert.equal(studio.titleGate('Designer Intern'), 'reject');
  assert.equal(refilter({ ...row, company: 'Studio', role }), null);
  // An entry with no usable positive keywords inherits the global list.
  const inherited = filtersForBoard(boards[1]);
  assert.equal(inherited.titleGate('Engineer'), 'match');
  assert.equal(inherited.titleGate('Designer'), 'reject');
  assert.equal(inherited.titleGate('Engineer Temp'), 'reject');
  assert.equal(readFileSync(path, 'utf8'), yaml);
});
