// tests/match-star-top-positive.test.mjs — match-star's --top must be a
// positive whole number.
//
// --top went through safeIntFlag with 1 as the fallback, and `|| 1` turned 0
// into 1, so `--top abc`, `--top 2.5`, `--top -3`, `--top 0` and `--top ""`
// each printed one match at exit 0: a typo looked like a bank with one good
// story. interview-jd-terms refuses the same values for its --top (#8260).
//
// Run:  node --test tests/match-star-top-positive.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const QUESTION = 'Tell me about a time you improved how your team worked';

const STORY_BANK = [
  '# Story Bank',
  '',
  '### [Delivery] Moved billing to Postgres',
  '**Situation:** Billing ran on a database nobody could upgrade.',
  '**Task:** Move it without downtime.',
  '**Action:** Ran both databases side by side and switched reads table by table.',
  '**Result:** Finished the migration with no outage.',
  '**Tags:** postgres, migration',
  '',
  '### [Collaboration] Settled a customer escalation',
  '**Situation:** A large customer threatened to leave over late fixes.',
  '**Task:** Rebuild their trust.',
  '**Action:** Set up a weekly call and a shared fix list.',
  '**Result:** They renewed for two more years.',
  '**Tags:** stakeholder, customer',
  '',
].join('\n');

/** Runs match-star in a fresh data root holding the story bank. */
function run(args) {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-match-star-top-'));
  try {
    mkdirSync(join(dir, 'interview-prep'));
    writeFileSync(join(dir, 'interview-prep', 'story-bank.md'), STORY_BANK);
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CAREER_OPS_')));
    const r = spawnSync(process.execPath, [join(ROOT, 'match-star.mjs'), ...args], {
      cwd: dir, encoding: 'utf-8', timeout: 60_000,
      env: { ...env, CAREER_OPS_ROOT: dir },
    });
    assert.equal(r.error, undefined, `spawn failed: ${r.error?.message}`);
    return r;
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

const matches = (stdout) => (stdout.match(/^Match \d+ of \d+/gm) ?? []).length;

for (const value of ['abc', '2.5', '-3', '0', '2x', '9007199254740993']) {
  test(`--top ${value} exits 1 instead of printing one match`, () => {
    for (const args of [[QUESTION, '--top', value], [QUESTION, `--top=${value}`]]) {
      const r = run(args);
      assert.equal(r.status, 1, describeSpawn(r));
      assert.equal(r.stderr.trim(), `Error: --top must be a positive integer, got "${value}"`);
      assert.equal(r.stdout, '');
    }
  });
}

test('--top=--list names its value, so the value is refused', () => {
  const r = run([QUESTION, '--top=--list']);
  assert.equal(r.status, 1, describeSpawn(r));
  assert.equal(r.stderr.trim(), 'Error: --top must be a positive integer, got "--list"');
  assert.equal(r.stdout, '');
});

test('an empty --top exits 1, before --help', () => {
  for (const args of [[QUESTION, '--top', ''], [QUESTION, '--top', '   '], ['--top', '', '--help']]) {
    const r = run(args);
    assert.equal(r.status, 1, describeSpawn(r));
    assert.equal(r.stderr.trim(), 'Error: --top requires a value');
  }
});

test('control: a positive --top in either form, and no --top, still rank', () => {
  const one = run([QUESTION]);
  assert.equal(one.status, 0, describeSpawn(one));
  const two = run([QUESTION, '--top', '2']);
  assert.equal(two.status, 0, describeSpawn(two));
  assert.equal(run([QUESTION, '--top=2']).stdout, two.stdout);
  assert.ok(matches(two.stdout) > matches(one.stdout), `--top 2 printed no more than the default:\n${two.stdout}`);

  // A flag swallowed in the space form is still requireOperand's to report.
  for (const next of ['--list', '-h']) {
    const swallowed = run([QUESTION, '--top', next]);
    assert.equal(swallowed.status, 1, describeSpawn(swallowed));
    assert.equal(swallowed.stderr.trim(), 'Error: --top requires a value');
  }
});
