// tests/match-star-mask-cjk-figures.test.mjs — match-star.mjs replaces every
// number of a story marked `**Provenance:** user-cannot-confirm` with a
// placeholder, so the story can only be pasted as narrative. The mask read a
// digit right after a letter as part of a word ("Q3", "B2B"), and read only
// ASCII digits, so a Japanese, Chinese or Korean story kept every figure:
// "売上を3倍に" puts the 3 straight after a letter, and "３倍" is a full-width
// digit. A multiplier written "3×" also left the sign behind.
//
// Run:  node --test tests/match-star-mask-cjk-figures.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatAts, parseStories } from '../match-star.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const story = (result) => [
  '### [Automation] Weekly reporting',
  '**S (Situation):** Weekly reporting was manual.',
  '**T (Task):** Automate it.',
  '**A (Action):** Built a reporting pipeline.',
  `**R (Result):** ${result}`,
  '**Reflection:** Automate early.',
  '**Best for questions about:** automation',
  '**Provenance:** user-cannot-confirm',
  '',
].join('\n');

const masked = (result) => {
  const [parsed] = parseStories(story(result));
  return formatAts({ ...parsed, provenance: 'user-cannot-confirm' }, 'automation', { cvText: '' });
};

test('a number written straight after a CJK word is masked', () => {
  const out = masked('売上を3倍にし、作業時間を8時間から2時間に短縮。매출을 3배 늘렸다. 营收增长3倍。');
  for (const figure of ['3倍', '8時間', '2時間', '3배', '长3']) {
    assert.ok(!out.includes(figure), `"${figure}" survived the mask:\n${out}`);
  }
});

test('full-width digits, separators and percent signs are masked', () => {
  const out = masked('Throughput ３倍, １２，０００ users, ５０％ less.');
  assert.doesNotMatch(out, /[０-９]/u, `a full-width digit survived the mask:\n${out}`);
  assert.ok(!out.includes('％'), `the percent sign was left behind:\n${out}`);
});

test('a multiplier written with the multiplication sign is masked whole', () => {
  const out = masked('Shipped 3× faster and 2.5 × cheaper.');
  assert.ok(!out.includes('×'), `the sign was left behind:\n${out}`);
  assert.match(out, /\[unconfirmed figure\] faster/);
});

test('a number after the kana long-vowel mark is masked', () => {
  const out = masked('ユーザー3000人、サーバー20台。');
  for (const figure of ['3000', '20']) {
    assert.ok(!out.includes(figure), `"${figure}" survived the mask:\n${out}`);
  }
});

test('punctuation after a figure stays with the sentence', () => {
  const out = masked('Shipped in 2024. 作業を3，作業時間を2．');
  assert.match(out, /\[unconfirmed figure\]\. /, `the full stop after 2024 was taken:\n${out}`);
  assert.match(out, /\[unconfirmed figure\]，作業/, `the comma after 3 was taken:\n${out}`);
  assert.match(out, /\[unconfirmed figure\]．/, `the full stop after 2 was taken:\n${out}`);
  assert.doesNotMatch(masked('１２，０００ users'), /[０-９]/u);
});

test('a digit inside a Latin word still stays', () => {
  const out = masked('Grew B2B revenue in Q3 by 40%.');
  assert.match(out, /B2B revenue in Q3/);
  assert.ok(!out.includes('40%'), out);
});

test('npm run star masks a Japanese story read from disk', () => {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-star-cjk-'));
  try {
    mkdirSync(join(dir, 'interview-prep'));
    writeFileSync(join(dir, 'interview-prep', 'story-bank.md'), `# Story Bank\n\n${story('売上を3倍にし、作業時間を８時間から２時間に短縮。')}`);
    writeFileSync(join(dir, 'cv.md'), '- Engineer.\n');
    const run = spawnSync(process.execPath, [join(ROOT, 'match-star.mjs'), 'Tell me about an automation you built'], {
      cwd: dir, encoding: 'utf-8', env: { ...process.env, CAREER_OPS_ROOT: dir },
    });
    assert.equal(run.status, 0, describeSpawn(run));
    assert.match(run.stdout, /Weekly reporting/);
    for (const figure of ['3倍', '８時間', '２時間']) {
      assert.ok(!run.stdout.includes(figure), `"${figure}" survived the mask:\n${run.stdout}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
