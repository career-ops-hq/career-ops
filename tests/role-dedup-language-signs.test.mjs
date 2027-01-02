// The company+title key dropped the signs in "C++" and "C#", so a company's
// C, C++ and C# openings were one role: the scan added the first and counted
// the others as duplicates.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { normalizeRoleForDedup } from '../scan.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const key = normalizeRoleForDedup;

function assertOneKey(titles) {
  for (const title of titles) assert.equal(key(title), key(titles[0]), title);
}

test('C, C++, C# and F# are different roles', () => {
  for (const titles of [
    ['C Developer', 'C++ Developer', 'C# Developer', 'F# Developer'],
    ['Developer (C)', 'Developer (C++)', 'Developer (C#)', 'Developer (F#)'],
    ['Engineer, C', 'Engineer, C/C++', 'Engineer, C/C#', 'Engineer, C++/C#'],
    ['Objective-C Engineer', 'Objective-C++ Engineer'],
    ['シニアCエンジニア', 'シニアC++エンジニア', 'シニアC#エンジニア'],
  ]) {
    assert.equal(new Set(titles.map(key)).size, titles.length, titles.join(' | '));
  }
});

test('one role written in several ways keeps one key', () => {
  assertOneKey(['C++ Developer', 'c++  developer', 'C＋＋ Developer', 'C++Developer',
    'C ++ Developer', 'C + + Developer', 'C\\+\\+ Developer',
    'C++ Developer (m/w/d)', 'C++ Developer (Berlin)', 'C++ Developer - Remote', 'C++ Developer | USA | Remote']);
  assertOneKey(['C# Developer', 'C＃ Developer', 'C#-Developer', 'C # Developer', 'C\\# Developer', 'C# Developer (all genders) [Remote]']);
});

test('a sign that names no language still does not split a role', () => {
  assertOneKey(['Engineer', 'Engineer +', 'Engineer ++', '# Engineer', 'Engineer #']);
  assertOneKey(['1234 Engineer', '#1234 Engineer']);
  assertOneKey(['Team C 2 Lead', 'Team C#2 Lead', 'Team C #2 Lead', 'Team C # 2 Lead']);
  assertOneKey(['SOC 2 Auditor', 'SOC#2 Auditor', 'SOC# 2 Auditor']);
  assertOneKey(['Staff Engineer', 'Staff++ Engineer']);
  assertOneKey(['Node JS Developer', 'Node.js Developer']);
  assertOneKey(['NET Developer', '.NET Developer']);
});

test('a title of signs only still has no key', () => {
  for (const title of ['++', '#', '+ # +', '']) assert.equal(key(title), '', title);
});

/** Run the real scan.mjs on one board that lists `jobs`; return the titles in the inbox and the output. */
function scan(dir, jobs) {
  writeFileSync(join(dir, 'jobs.json'), JSON.stringify(jobs));
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith('CAREER_OPS_')) delete env[name];
  const run = spawnSync(process.execPath, ['--import', pathToFileURL(join(dir, 'preload.mjs')).href, join(ROOT, 'scan.mjs')], {
    cwd: dir, encoding: 'utf-8', timeout: 60_000,
    env: { ...env, CAREER_OPS_ROOT: dir, CAREER_OPS_PORTALS: join(dir, 'portals.yml') },
  });
  assert.equal(run.status, 0, `scan.mjs exited ${run.status}: ${run.stderr}`);
  const titles = readFileSync(join(dir, 'data', 'pipeline.md'), 'utf-8').split('\n')
    .filter((line) => line.startsWith('- ['))
    .map((line) => line.split(' | ')[2].trim());
  return { titles, out: run.stdout };
}

const TITLES = ['C Developer', 'C++ Developer', 'C# Developer'];
const posted = (titles, from) => titles.map((title, i) => ({
  title, company: 'Acme', location: 'Berlin', description: '', url: `https://builtin.com/job/developer/${from + i}`,
}));

function withDataRoot(run) {
  const dir = mkdtempSync(join(tmpdir(), 'role-dedup-signs-'));
  try {
    mkdirSync(join(dir, 'data'));
    writeFileSync(join(dir, 'portals.yml'), [
      'title_filter:', '  positive: [Developer]',
      'job_boards:', '  - name: Built In', '    provider: builtin', '    enabled: true',
      '    builtin:', '      queries: ["developer"]', '',
    ].join('\n'));
    writeFileSync(join(dir, 'preload.mjs'), [
      "import { readFileSync } from 'node:fs';",
      `import provider from ${JSON.stringify(pathToFileURL(join(ROOT, 'providers', 'builtin.mjs')).href)};`,
      "provider.fetch = async () => JSON.parse(readFileSync(new URL('./jobs.json', import.meta.url), 'utf-8'));",
      "globalThis.fetch = async () => { throw new Error('Unexpected network request'); };", '',
    ].join('\n'));
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a scan adds the C, C++ and C# openings, and knows them again under new links', () => {
  withDataRoot((dir) => {
    assert.deepEqual(scan(dir, posted(TITLES, 1000)).titles.sort(), [...TITLES].sort());
    const again = scan(dir, posted(TITLES, 2000));
    assert.equal(again.titles.length, 3, again.titles.join(' | '));
    assert.match(again.out, /Duplicates:\s+3 skipped/);
  });
});

for (const saved of ['C++ Developer', 'C\\+\\+ Developer', 'C ++ Developer']) test(`"${saved}" in the tracker is known under a new link, and does not hide the C# job`, () => {
  withDataRoot((dir) => {
    writeFileSync(join(dir, 'data', 'applications.md'), [
      '# Applications Tracker', '',
      '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
      '|---|------|---------|------|-------|--------|-----|--------|-------|',
      `| 1 | 2026-06-01 | Acme | ${saved} | 4.0/5 | Applied | ✅ | — | — |`, '',
    ].join('\n'));
    assert.deepEqual(scan(dir, posted(['C++ Developer', 'C# Developer'], 3000)).titles, ['C# Developer']);
  });
});
