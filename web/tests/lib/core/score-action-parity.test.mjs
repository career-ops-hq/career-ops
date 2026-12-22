// The web copy of the score-to-action table must agree with lib/score-action.mjs.
// The two banner comments differ on purpose, so the copies are compared by
// behaviour over a table of inputs, not byte for byte: a threshold that moves in
// one copy and not the other is exactly what this catches.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveCodeRoot } from '../../../src/lib/core/code-root.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MIRROR = path.join(HERE, '..', '..', '..', 'src', 'lib', 'core', 'score-action.mjs');
const CORE = path.join(resolveCodeRoot(path.join(HERE, '..', '..', '..'), {}), 'lib', 'score-action.mjs');

const mirror = await import(pathToFileURL(MIRROR).href);
const core = await import(pathToFileURL(CORE).href);

// Band floors, the triage pass line and the PDF gate, plus inputs no scorer
// should hand over (a string, and undefined), which both copies must answer the
// same way.
const SCORES = [0, 0.0001, 2.9, 3, 3.4, 3.5, 3.9, 4, 4.4, 4.5, 5, -1, 5.1, Number.NaN, null, '4', undefined];
const FLAGS = [{}, { hardStop: true }, { suspicious: true }, { hardStop: true, suspicious: true }];
const THRESHOLDS = [0, 3, 3.5, 4, 4.5, 5, 6];

test('band, recommendation, triage, and PDF gate match the root table', () => {
  assert.deepEqual(mirror.SCORE_BANDS, core.SCORE_BANDS);
  assert.equal(mirror.SCORE_MIN, core.SCORE_MIN);
  assert.equal(mirror.SCORE_MAX, core.SCORE_MAX);
  assert.equal(mirror.APPLY_MIN, core.APPLY_MIN);
  assert.equal(mirror.STRONG_APPLY_MIN, core.STRONG_APPLY_MIN);
  assert.equal(mirror.MAYBE_MIN, core.MAYBE_MIN);
  assert.equal(mirror.TRIAGE_PASS_MIN, core.TRIAGE_PASS_MIN);
  assert.equal(mirror.PDF_GATE_DEFAULT, core.PDF_GATE_DEFAULT);
  for (const score of SCORES) {
    assert.deepEqual(mirror.bandForScore(score), core.bandForScore(score), `band ${score}`);
    for (const flags of FLAGS) {
      assert.equal(
        mirror.recommendationFor(score, flags),
        core.recommendationFor(score, flags),
        `decision ${score} ${JSON.stringify(flags)}`,
      );
    }
    // The omitted threshold is the default each copy falls back to, and no
    // explicit number below proves it: a mirror whose default alone moved to 4
    // would still agree with every explicit threshold.
    assert.equal(mirror.triageVerdict(score), core.triageVerdict(score), `triage default ${score}`);
    assert.equal(mirror.pdfGateAllows(score), core.pdfGateAllows(score), `pdf default ${score}`);
    for (const threshold of THRESHOLDS) {
      assert.equal(mirror.triageVerdict(score, threshold), core.triageVerdict(score, threshold), `triage ${score} ${threshold}`);
      assert.equal(mirror.pdfGateAllows(score, threshold), core.pdfGateAllows(score, threshold), `pdf ${score} ${threshold}`);
    }
  }
});

test('null or blank overrides fall back to the default floor in both copies, and explicit zero stays valid', () => {
  for (const absent of [null, '']) {
    for (const score of SCORES) {
      assert.equal(mirror.triageVerdict(score, absent), core.triageVerdict(score, absent), `triage ${score} ${absent}`);
      assert.equal(mirror.pdfGateAllows(score, absent), core.pdfGateAllows(score, absent), `pdf ${score} ${absent}`);
    }
    assert.equal(mirror.triageVerdict(3.4, absent), 'MARGINAL');
    assert.equal(mirror.pdfGateAllows(2.9, absent), false);
  }
  assert.equal(mirror.triageVerdict(3.4, 0), 'PASS');
  assert.equal(mirror.pdfGateAllows(2.9, 0), true);
});