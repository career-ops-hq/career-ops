import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreDomain } from '../prescore.mjs';

for (const [title, want] of [
  ['Remote - Nurses and Engineers', 1],
  ['Nurses and Engineers - Remote', 1],
  ['Nurses and Director of Engineers', 1],
  ['Director of Nurses and Engineers', 1],
  ['Director of Nurses and Engineers in London', 1],
  ['Director of Senior Electrical Engineers and Nurses', 1],
  ['Nurses and Director of Senior Electrical Engineers', 1],
  ['Director of Platform Engineers', 5],
  ['Director of Software Engineers for Hospitals and Nurses', 5],
  ['Director of Engineers for Hospitals and Nurses', 5],
  ['Software Engineer for Hospitals and Nurses', 5],
  ['Remote - Software Engineer', 5],
  // A pasted board's title carries runs of whitespace; the list split reads
  // them the same as single spaces.
  ['Nurses  and   Engineers', 1],
  ['Nurses\tand\tEngineers', 1],
  ['Director  of  Nurses  and  Engineers  in  London', 1],
]) {
  test('scoreDomain reads the enumeration in: ' + title, () => {
    assert.equal(scoreDomain(title).score, want);
  });
}
