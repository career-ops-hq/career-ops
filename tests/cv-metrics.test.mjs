// tests/cv-metrics.test.mjs — cv-metrics.mjs refreshes the numbers marked in
// cv.md, rounded down, in their own style, and touches nothing else.
// No network: every test passes its own fetcher.
//
// Run:  node --test tests/cv-metrics.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { findMarkedNumbers, formatLike, main, refreshMetrics, roundDown } from '../cv-metrics.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const CV = `# Jane Doe

## Projects

### Fast CSV Lite
- A CSV parser on npm, 12,000+ downloads a year <!-- metric: npm-downloads-year fast-csv-lite -->
- 300+ GitHub stars <!-- metric: github-stars janedoe/fast-csv-lite -->
- Cut parse time by 40% in 2024

### Tiny Image
- Docker image with 1.2k+ pulls <!-- metric: docker-pulls janedoe/tiny -->
`;

const LIVE = {
  'npm-downloads-year fast-csv-lite': 15_873,
  'github-stars janedoe/fast-csv-lite': 287,
  'docker-pulls janedoe/tiny': 3_456,
};
const fetcher = async (source, id) => {
  const key = `${source} ${id}`;
  if (!(key in LIVE)) throw new Error(`no fixture for ${key}`);
  return LIVE[key];
};

test('roundDown keeps two significant figures and never rounds up', () => {
  assert.equal(roundDown(47), 47);
  assert.equal(roundDown(999), 990);
  assert.equal(roundDown(1_234), 1_200);
  assert.equal(roundDown(85_636), 85_000);
  assert.equal(roundDown(1_999_999), 1_900_000);
});

test('formatLike keeps separators, k/M suffixes and the plus sign', () => {
  assert.equal(formatLike(15_000, { digits: '12,000', suffix: '', plus: '+' }), '15,000+');
  assert.equal(formatLike(3_400, { digits: '1.2', suffix: 'k', plus: '+' }), '3.4k+');
  assert.equal(formatLike(3_000, { digits: '1.2', suffix: 'k', plus: '' }), '3k');
  assert.equal(formatLike(1_900_000, { digits: '2', suffix: 'M', plus: '+' }), '1.9M+');
  assert.equal(formatLike(1_000_000, { digits: '2', suffix: 'M', plus: '+' }), '1M+');
  assert.equal(formatLike(85_000_000, { digits: '1.5', suffix: 'M', plus: '' }), '85M');
  assert.equal(formatLike(40, { digits: '1', suffix: 'k', plus: '+' }), '40+');
  assert.equal(formatLike(13_000_000, { digits: '5', suffix: 'k', plus: '' }), '13M');
  assert.equal(formatLike(280, { digits: '300', suffix: '', plus: '+' }), '280+');
  assert.equal(formatLike(12_000, { digits: '9500', suffix: '', plus: '' }), '12,000');
  assert.equal(formatLike(12_000, { digits: '95000', suffix: '', plus: '' }), '12000');
});

test('formatLike writes a value under one unit plainly, with both its figures', () => {
  // "0.8M+" for 850,000 would understate it, and keeping "2M+" overstate it.
  assert.equal(formatLike(850_000, { digits: '2', suffix: 'M', plus: '+' }), '850,000+');
  assert.equal(formatLike(150_000, { digits: '1.5', suffix: 'M', plus: '' }), '150,000');
  assert.equal(formatLike(990_000, { digits: '1', suffix: ' M', plus: '+' }), '990,000+');
  assert.equal(formatLike(850, { digits: '2', suffix: 'k', plus: '+' }), '850+');
  assert.equal(formatLike(9_900, { digits: '2', suffix: 'M', plus: '' }), '9900');
  // Nothing written under a unit starts with "0.".
  for (const value of [10, 99, 100, 990, 9_900, 99_000, 990_000]) {
    for (const suffix of ['k', 'M']) assert.doesNotMatch(formatLike(value, { digits: '2', suffix, plus: '' }), /^0/, `${value} ${suffix}`);
  }
});

test('each marker takes the last number before it on its line; unmarked numbers are ignored', () => {
  const found = findMarkedNumbers(CV);
  assert.deepEqual(found.map((f) => [f.source, f.old]), [
    ['npm-downloads-year', '12,000+'],
    ['github-stars', '300+'],
    ['docker-pulls', '1.2k+'],
  ]);
  assert.ok(!found.some((f) => f.old.includes('40')));
});

test('refresh rewrites only the marked numbers, up or down', async () => {
  const { results, text } = await refreshMetrics(CV, { fetcher });
  assert.deepEqual(results.map((r) => [r.old, r.new, r.status]), [
    ['12,000+', '15,000+', 'higher'],
    ['300+', '280+', 'lower'],
    ['1.2k+', '3.4k+', 'higher'],
  ]);
  assert.equal(text, CV.replace('12,000+ downloads', '15,000+ downloads').replace('300+ GitHub', '280+ GitHub').replace('1.2k+ pulls', '3.4k+ pulls'));
  assert.ok(text.includes('<!-- metric: npm-downloads-year fast-csv-lite -->'));
  assert.ok(text.includes('Cut parse time by 40% in 2024'));
});

test('a failed source keeps its number and the others still refresh', async () => {
  const flaky = async (source, id) => {
    if (source === 'github-stars') throw new Error('HTTP 403 from api.github.com');
    return fetcher(source, id);
  };
  const { results, text } = await refreshMetrics(CV, { fetcher: flaky });
  const stars = results.find((r) => r.source === 'github-stars');
  assert.equal(stars.status, 'error');
  assert.match(stars.error, /403/);
  assert.ok(text.includes('300+ GitHub stars'));
  assert.ok(text.includes('15,000+ downloads'));
});

test('bad markers are reported without a network call', async () => {
  const md = '- 5 widgets <!-- metric: widgets-sold acme -->\n- no number here <!-- metric: github-stars a/b -->\n- 10 stars <!-- metric: github-stars not a repo -->\n';
  let calls = 0;
  const { results } = await refreshMetrics(md, { fetcher: async () => { calls += 1; return 1; } });
  assert.equal(calls, 0);
  assert.deepEqual(results.map((r) => r.status), ['error', 'error', 'error']);
  assert.match(results[0].error, /unknown source/);
  assert.match(results[1].error, /no number before the marker/);
  assert.match(results[2].error, /a marker is <!-- metric: <source> <id> -->/);
});

test('an inherited property name is an unknown source, not a crash', async () => {
  const { results } = await refreshMetrics('- 5 things <!-- metric: constructor x -->\n', { fetcher: async () => 1 });
  assert.match(results[0].error, /unknown source "constructor"/);
});

test('two markers on one number: the same source applies once, different ones apply neither', async () => {
  const same = await refreshMetrics('- 300 stars <!-- metric: github-stars a/b --> <!-- metric: github-stars a/b -->\n', { fetcher: async () => 4_500 });
  assert.equal(same.text, '- 4500 stars <!-- metric: github-stars a/b --> <!-- metric: github-stars a/b -->\n');
  const clash = await refreshMetrics('- 300 stars <!-- metric: github-stars a/b --> <!-- metric: npm-downloads-year c -->\n', { fetcher: async () => 4_500 });
  assert.deepEqual(clash.results.map((r) => r.status), ['error', 'error']);
  assert.ok(clash.text.startsWith('- 300 stars'));
});

test('markers on one number share one fetch, so results and text agree even when it fails', async () => {
  const md = '- 300 stars <!-- metric: github-stars a/b --> <!-- metric: github-stars a/b -->\n';
  let calls = 0;
  const failOnce = async () => {
    calls += 1;
    if (calls === 1) throw new Error('HTTP 502 from api.github.com');
    return 4_500;
  };
  const { results, text } = await refreshMetrics(md, { fetcher: failOnce });
  assert.equal(calls, 1);
  assert.deepEqual(results.map((r) => [r.status, r.new]), [['error', null], ['error', null]]);
  assert.equal(text, md);
});

test('a source that failed is retried for the next number that names it; other sources are unaffected', async () => {
  const md = '- 300+ stars <!-- metric: github-stars a/b -->\n- 12,000+ downloads <!-- metric: npm-downloads-year c -->\n- again, 300+ stars <!-- metric: github-stars a/b -->\n';
  const calls = [];
  const flaky = async (source) => {
    calls.push(source);
    if (source === 'github-stars' && calls.filter((c) => c === source).length === 1) throw new Error('HTTP 502 from api.github.com');
    return source === 'github-stars' ? 450 : 15_873;
  };
  const { results, text } = await refreshMetrics(md, { fetcher: flaky });
  assert.deepEqual(calls, ['github-stars', 'npm-downloads-year', 'github-stars']);
  assert.deepEqual(results.map((r) => r.status), ['error', 'higher', 'higher']);
  assert.match(results[0].error, /502/);
  assert.equal(text, '- 300+ stars <!-- metric: github-stars a/b -->\n- 15,000+ downloads <!-- metric: npm-downloads-year c -->\n- again, 450+ stars <!-- metric: github-stars a/b -->\n');
});

test('a malformed marker on a number leaves that number alone, without a fetch', async () => {
  let calls = 0;
  const { results, text } = await refreshMetrics('- 300 stars <!-- metric: github-stars a/b --> <!-- metric: github-stars -->\n', { fetcher: async () => { calls += 1; return 4_500; } });
  assert.equal(calls, 0);
  assert.deepEqual(results.map((r) => r.status), ['error', 'error']);
  assert.match(results[0].error, /another marker on 300 is not valid/);
  assert.match(results[1].error, /a marker is <!-- metric: <source> <id> -->/);
  assert.ok(text.startsWith('- 300 stars'));
});

test('the same source is fetched once even when quoted twice', async () => {
  let calls = 0;
  const md = '- 300+ stars <!-- metric: github-stars a/b -->\n- again, 300+ stars <!-- metric: github-stars a/b -->\n';
  await refreshMetrics(md, { fetcher: async () => { calls += 1; return 450; } });
  assert.equal(calls, 1);
});

test('--write leaves cv.md alone when it was saved during the refresh', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cv-metrics-race-'));
  try {
    const cv = join(dir, 'cv.md');
    writeFileSync(cv, '- 300+ stars <!-- metric: github-stars a/b -->\n');
    const fetcher = async () => {
      writeFileSync(cv, '- 300+ stars <!-- metric: github-stars a/b -->\n- a line saved meanwhile\n');
      return 450;
    };
    const code = await main(['--cv', cv, '--write'], { fetcher });
    assert.equal(code, 1);
    assert.equal(readFileSync(cv, 'utf-8'), '- 300+ stars <!-- metric: github-stars a/b -->\n- a line saved meanwhile\n');
    assert.equal(await main(['--cv', cv, '--write'], { fetcher: async () => 450 }), 0);
    assert.match(readFileSync(cv, 'utf-8'), /^- 450\+ stars/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the CLI makes no network call when cv.md has no markers, and refuses unknown flags', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cv-metrics-'));
  try {
    const cv = join(dir, 'cv.md');
    writeFileSync(cv, '# Jane\n\n- 300+ stars\n');
    const done = spawnSync(process.execPath, [join(ROOT, 'cv-metrics.mjs'), '--cv', cv, '--write'], { encoding: 'utf-8', timeout: 60_000 });
    assert.equal(done.status, 0, done.stderr);
    assert.match(done.stdout, /No <!-- metric/);
    assert.equal(readFileSync(cv, 'utf-8'), '# Jane\n\n- 300+ stars\n');
    const bad = spawnSync(process.execPath, [join(ROOT, 'cv-metrics.mjs'), '--cv', cv, '--wrte'], { encoding: 'utf-8', timeout: 60_000 });
    assert.equal(bad.status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
