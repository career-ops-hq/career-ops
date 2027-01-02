import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rmSync } from './helpers.mjs';

const script = fileURLToPath(new URL('../eval-golden.mjs', import.meta.url));
const curated = (title, decision = 'apply') => ({ title, label: { provenance: 'hand-curated', decision } });

function run(t, rows, yaml, ...args) {
  const dir = mkdtempSync(join(tmpdir(), 'title-recall-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const portals = join(dir, 'custom.yml');
  if (yaml !== undefined) writeFileSync(portals, yaml);
  rows.forEach((row, i) => writeFileSync(join(dir, `${i}.json`), JSON.stringify(row)));
  return spawnSync(process.execPath, [script, '--title-recall', '--golden', dir, ...args], {
    cwd: dir, encoding: 'utf8', timeout: 60000,
    env: { CAREER_OPS_ROOT: dir, CAREER_OPS_PORTALS: portals },
  });
}

test('title recall counts only hand-curated apply cases and lists global title misses', t => {
  const result = run(t, [
    curated('Platform Engineer'), curated('Data Analyst'),
    curated('Designer', 'maybe'), curated('Writer', 'skip'),
    { title: 'Cook' }, { title: 'Pilot', label: { decision: 'apply' } },
  ], 'title_filter: { positive: [platform] }');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /1\/2 apply cases kept/);
  assert.match(result.stdout, /Missed: "Data Analyst"/);
  assert.doesNotMatch(result.stdout, /Platform Engineer|Designer|Writer|Cook|Pilot|PASS|FAIL/);
});

test('rescue reaches content review but a negative keyword still rejects the title', t => {
  const result = run(t, [curated('Data Analyst'), curated('Junior Engineer')], `
title_filter: { positive: [engineer], negative: [junior] }
content_filter: { positive: [linux], rescue_title_misses: true }
`);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /1\/2 apply cases kept/);
  assert.match(result.stdout, /Missed: "Junior Engineer"/);
  assert.doesNotMatch(result.stdout, /Data Analyst/);
});

test('no titled apply cases means recall is undefined', t => {
  const result = run(t, [curated('Designer', 'maybe'), curated(undefined)], '{}');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Title recall: n\/a/);
  assert.match(result.stderr, /Skipped 1 apply/);
});

test('no global title filter keeps all eligible titles, as in a scan', t => {
  const result = run(t, [curated('Platform Engineer')], '{}');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /1\/1 apply cases kept/);
  assert.match(result.stderr, /no global title_filter/i);
});

test('invalid inputs fail without grading cases', t => {
  for (const [row, yaml, args, message] of [
    [curated('Engineer'), '{}', ['--live'], /--live/],
    [curated('Engineer'), 'title_filter: { positive: engineer }', [], /title_filter.positive/],
    [curated('Engineer'), 'title_filter: {}\ncontent_filter: true', [], /content_filter/],
    [curated('Engineer'), 'title_filte: {}', [], /title_filter/],
    [curated('Engineer'), undefined, [], /custom.yml/],
    [curated('  '), '{}', [], /0.json.*title/],
    [curated('Engineer', 'typo'), '{}', [], /0.json.*decision/],
  ]) {
    const result = run(t, [row], yaml, ...args);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, message);
    assert.equal(result.stdout, '');
  }
});
