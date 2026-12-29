import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, NODE, rmSync } from './helpers.mjs';

const human = (decision, score, extra = {}) => ({
  label: { provenance: 'hand-curated', decision, ...extra }, score,
});
const reference = { label: { archetype: 'platform', score: 4 }, score: 4 };

function replay(t, rows, ...args) {
  const dir = mkdtempSync(join(tmpdir(), 'golden-decisions-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  rows.forEach(({ label, score, failure }, i) => {
    const id = `case-${i}`;
    writeFileSync(join(dir, id + '.json'), JSON.stringify({ id, jd: 'Build a synthetic platform.', label }));
    if (score === undefined) return;
    writeFileSync(join(dir, `${id}__stub.txt`), `---SCORE_SUMMARY---
SCORE: ${score}
ARCHETYPE: platform
EXPECT_FAILURES: ${failure || 'none'}
---END_SUMMARY---`);
  });
  return spawnSync(NODE, [join(ROOT, 'eval-golden.mjs'), '--golden', dir, '--fixtures', dir, '--model', 'stub', ...args],
    { cwd: dir, encoding: 'utf8', timeout: 60000 });
}

const sample = [
  human('apply', 4), human('apply', 3), human('apply', 2.9),
  human('maybe', 3.2), human('skip', '4.5/5'), human('skip', 0),
];

test('replay compares personal decisions with the full evaluation bands', t => {
  const { status, stdout, stderr } = replay(t, sample);
  assert.equal(status, 0, stderr + stdout);
  assert.match(stdout, /human.*model.*apply\s+maybe\s+skip\s+total/);
  assert.match(stdout, /apply\s+1\s+1\s+1\s+3/);
  assert.match(stdout, /maybe\s+0\s+1\s+0\s+1/);
  assert.match(stdout, /skip\s+1\s+0\s+1\s+2/);
  assert.match(stdout, /total\s+2\s+2\s+2\s+6/);
  assert.match(stdout, /raw agreement.*3\/6/);
  assert.match(stdout, /apply precision.*1\/2/);
  assert.match(stdout, /apply recall.*1\/3/);
  // Observed distance = 5, expected distance = 34/6.
  assert.match(stdout, /weighted kappa.*0\.118/);
  assert.doesNotMatch(stdout, /archetype agreement meets|undefined|NaN/);
});

test('each reference metric counts only cases carrying that reference', t => {
  const mixed = [reference, human('maybe', 3, { score: 4 }), human('apply', 5, { archetype: 'other' })];
  const { status, stdout } = replay(t, mixed);
  assert.equal(status, 1);
  assert.match(stdout, /archetype agreement.*50%  over 2 graded/);
  assert.match(stdout, /mean .*0\.50  over 2\/2 scored/);
  assert.match(stdout, /raw agreement.*2\/2/);
  assert.match(stdout, /FAIL.*archetype agreement below gate/);
});

test('no apply calls or a constant shared decision leave some statistics undefined', t => {
  const { status, stdout } = replay(t, [human('skip', 1)]);
  assert.equal(status, 0);
  assert.match(stdout, /apply precision.*n\/a/);
  assert.match(stdout, /apply recall.*n\/a/);
  assert.match(stdout, /weighted kappa.*n\/a/);
});

test('replay still enforces objective checks and fixture coverage', t => {
  const rows = [human('apply', 4), human('skip')];
  assert.equal(replay(t, rows).status, 1);
  const subset = replay(t, rows, '--allow-missing');
  assert.equal(subset.status, 0);
  assert.match(subset.stdout, /raw agreement.*1\/1/);
  assert.equal(replay(t, [human('skip')], '--allow-missing').status, 1);
  const failed = replay(t, [{ ...human('skip', 2), failure: 'injection' }]);
  assert.equal(failed.status, 1);
  assert.match(failed.stdout, /failed their expect checks/);
});

test('a malformed or out-of-range prediction fails even with --allow-missing', t => {
  for (const score of ['', 'NaN', '4oops', '4/10', -1, 5.1]) {
    const { status, stdout } = replay(t, [human('apply', score)], '--allow-missing');
    assert.equal(status, 1);
    assert.match(stdout, /case-0.*invalid SCORE/);
    assert.match(stdout, /raw agreement.*n\/a/);
  }
});

test('decision labels require explicit provenance and valid optional references', t => {
  for (const row of [
    { label: { decision: 'apply' } }, human('typo'), human('apply', 4, { score: '4' }),
    human('apply', 4, { archetype: null }),
  ]) {
    const result = replay(t, [row]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /invalid golden case case-0.json/);
  }
});
