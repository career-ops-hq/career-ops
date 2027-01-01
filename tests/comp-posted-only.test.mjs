// The evaluation instructions score only the pay a posting states, against the
// user's own profile. No market figure, no reliability tier, no guess.
// Run: node --test tests/comp-posted-only.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf-8');
const FILES = ['modes/_shared.md', 'modes/oferta.md', 'modes/ofertas.md', 'modes/gambit.md', 'batch/batch-prompt.md'];

const MARKET_SCORE = /Salary vs market|top quartile|market median|1=below market|(?:slightly|clearly) below market/i;

test('the instructions ask for no market score, reliability tier or pay estimate', () => {
  for (const f of FILES) {
    const t = read(f);
    assert.doesNotMatch(t, MARKET_SCORE, f);
    assert.doesNotMatch(t, /comp(?:ensation)? reliability|reliability tier/i, f);
    assert.doesNotMatch(t, /comp_estimate|Estimated compensation|Likely guaranteed base/, f);
    assert.doesNotMatch(t, /WebSearch for salary/i, f);
  }
});

test('the interactive and batch prompts carry the same comp score', () => {
  const block = (f) => {
    const m = read(f).match(/\*\*Comp score \(posted pay only\)\.\*\*[\s\S]*?does not state\./);
    assert.ok(m, `${f} has no Comp score block`);
    return m[0];
  };
  const shared = block('modes/_shared.md');
  assert.equal(block('batch/batch-prompt.md'), shared);
  for (const term of ['compensation.minimum', 'target_range', 'fx_rates', 'below the floor', 'Unknown compensation does not move the global score']) {
    assert.ok(shared.includes(term), term);
  }
});

test('a posting with no figure is reported as not posted', () => {
  for (const f of ['modes/_shared.md', 'modes/oferta.md', 'batch/batch-prompt.md']) {
    const t = read(f);
    assert.match(t, /\*\*Posted pay \(required\)\.\*\*/, f);
    assert.match(t, /write "Pay: not posted" and stop/, f);
    assert.match(t, /"period not stated" or "currency not stated"; never assume one/, f);
  }
});

test('no localized scoring table still scores pay against the market', () => {
  let checked = 0;
  for (const d of readdirSync(join(ROOT, 'modes'), { withFileTypes: true })) {
    const f = `modes/${d.name}/_shared.md`;
    if (!d.isDirectory() || !existsSync(join(ROOT, f))) continue;
    const row = read(f).split('\n').find((l) => /^\|\s*(?:Comp\b|Compensation|Remuneração|Компенсац|Ücret|薪酬)[^|]*\|[^|]*(?:5 ?= ?|Comp score)/.test(l));
    if (!row) continue;
    checked += 1;
    assert.match(row, /`config\/profile\.yml`/, f);
    assert.match(row, /\*\*Comp score\*\*/, f);
    assert.doesNotMatch(row, /5 ?=/, f);
  }
  assert.equal(checked, 10, 'every localized table with a comp row is checked');
});

test('a market file that points at the shared pay section uses its current name', () => {
  assert.match(read('modes/_shared.md'), /^## Company Type and Posted Pay$/m);
  for (const f of ['modes/at/_shared.md', 'modes/in/_shared.md']) {
    assert.match(read(f), /Posting Legitimacy \(Block G\), Company Type and Posted Pay, Archetype Detection/, f);
  }
});

test('every pay period and a stated payment count convert to a year', () => {
  for (const factor of ['hourly figure x 2080', 'weekly x 52', 'monthly x 12 (a stated number of payments a year, such as 14, replaces 12)']) {
    assert.ok(read('modes/_shared.md').includes(factor), factor);
  }
  assert.ok(read('modes/_shared.md').includes('daily x 260'), 'daily x 260');
  assert.ok(read('modes/_shared.md').includes('fortnightly x 26'), 'fortnightly x 26');
  assert.ok(read('modes/_shared.md').includes('semimonthly x 24'), 'semimonthly x 24');
  assert.ok(read('modes/_shared.md').includes('stated number of payments a year'), 'stated number of payments a year');
});

test('a top equal to the floor has a score', () => {
  assert.ok(read('modes/_shared.md').includes('- 3 = otherwise, the top of the posted range is at or above the floor.'), 'range rule');
});

test('the comparison mode counts a top equal to the floor', () => {
  assert.match(read('modes/ofertas.md'), /3=top of the posted range is at or above the floor/);
});

test('a one-sided posted figure has a score', () => {
  assert.ok(read('modes/_shared.md').includes('"from X" is 5 when X is at or above the target line, 3 when at or above the floor, else unknown.'), '"from X"');
  assert.ok(read('modes/_shared.md').includes('"up to X" is 3 when X is at or above the floor, else 1.'), '"up to X"');
});

test('a single fixed figure has a score', () => {
  assert.ok(read('modes/_shared.md').includes('a single fixed figure is both the midpoint and the top'), 'fixed figure');
});

test('an unknown comp weight is divided out', () => {
  assert.match(read('modes/ofertas.md'), /divide the weighted sum by the sum of the weights used/);
  assert.match(read('modes/ofertas.md'), /Every unknown case in `modes\/_shared\.md`/);
});

test('the China market notes do not score pay against the market', () => {
  assert.doesNotMatch(read('modes/zh/_shared.md'), /评分 Comp[^|]*市场竞争力/);
  assert.doesNotMatch(read('modes/zh/_shared.md'), /职位公开的税前薪资/, 'no tax qualifier the shared rule lacks');
});
