// tests/normalize-statuses-cell-text.test.mjs — a status that merely mentions a
// geo blocker is not a geo-blocker status.
//
// normalizeStatus() tested `/geo.?blocker/i` with no anchor, so any cell that
// contained the words anywhere became SKIP. `Offer - geo blocker waived` and
// `Interview (no geo-blocker)` are real pipeline states with a remark; the run
// rewrote them to SKIP, and every later reader then dropped the application
// from the active funnel. The bare label and its states.yml aliases are the
// geo-blocker statuses.
import { pass, fail } from './helpers.mjs';
import assert from 'node:assert';
import { normalizeStatus } from '../normalize-statuses.mjs';

const ok = (name, fn) => { try { fn(); pass(name); } catch (e) { fail(`${name} — ${e.message}`); } };

console.log('\nnormalize-statuses — status cells that only look like another status');

ok('the geo-blocker labels still normalize to SKIP', () => {
  for (const cell of ['GEO BLOCKER', 'geo blocker', 'geo_blocker', 'Geo-Blocker', '**GEO BLOCKER**', 'GEO BLOCKER (Germany only)']) {
    assert.strictEqual(normalizeStatus(cell).status, 'SKIP', cell);
  }
});

ok('a state with a geo-blocker remark is not rewritten to SKIP', () => {
  for (const cell of ['Offer - geo blocker waived', 'Interview (no geo-blocker)', 'Applied, geo blocker cleared']) {
    const got = normalizeStatus(cell);
    assert.notStrictEqual(got.status, 'SKIP', `${JSON.stringify(cell)} → ${JSON.stringify(got)}`);
    // Intended: the cell is left untouched (unknown), never rewritten.
    assert.strictEqual(got.unknown, true, `${JSON.stringify(cell)} → ${JSON.stringify(got)}`);
  }
  assert.strictEqual(normalizeStatus('Skip (geo blocker)').status, 'SKIP');
  assert.strictEqual(normalizeStatus('No Aplicar (geo blocker)').status, 'SKIP');
  assert.strictEqual(normalizeStatus('No geo blocker').unknown, true);
});

ok('Repostulado (re-applied) is not read as a repost', () => {
  for (const cell of ['Repost #12', 'Reposted', 'repost']) {
    assert.strictEqual(normalizeStatus(cell).status, 'Discarded', cell);
  }
  assert.notStrictEqual(normalizeStatus('Repostulado').status, 'Discarded');
});

ok('Spanish spellings the web accepts normalize too', () => {
  for (const [cell, label] of [['Evaluado', 'Evaluated'], ['Respondida', 'Responded'], ['Contestada', 'Responded']]) {
    assert.strictEqual(normalizeStatus(cell).status, label, cell);
  }
});

ok('Reposté (accented) is not read as a repost', () => {
  for (const cell of ['Reposté', 'Repostée', 'Repost\u0301', 'Repost\u0301o']) {
    const r = normalizeStatus(cell);
    assert.notStrictEqual(r.status, 'Discarded', `${cell} -> ${JSON.stringify(r)}`);
  }
});

ok('a negated Evaluado is not evaluated', () => {
  assert.notStrictEqual(normalizeStatus('No evaluado').status, 'Evaluated');
});
