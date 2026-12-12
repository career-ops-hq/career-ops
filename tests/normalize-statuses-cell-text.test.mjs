// tests/normalize-statuses-cell-text.test.mjs — Spanish status cells that only
// look like another status.
import { pass, fail } from './helpers.mjs';
import assert from 'node:assert';
import { normalizeStatus } from '../normalize-statuses.mjs';

const ok = (name, fn) => { try { fn(); pass(name); } catch (e) { fail(`${name} — ${e.message}`); } };

console.log('\nnormalize-statuses — Spanish status cells');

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
