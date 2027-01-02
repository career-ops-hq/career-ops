import { readFileSync, writeFileSync } from 'node:fs';

const apply = (src, oldText, newText, label) => {
  const parts = src.split(oldText);
  if (parts.length !== 2) throw new Error('anchor ' + label + ': expected 1 match, got ' + (parts.length - 1));
  return parts[0] + newText + parts[1];
};

let m = readFileSync('merge-tracker.mjs', 'utf8');

m = apply(m,
`              // A stopped side keeps the one-way guard: a keyless addition
              // never claims a keyed row, while a keyed evaluation may still
              // complete a stopped keyless row that carries a posting identity
              // (a stop with none was blocked as an unkeyed historical stop).
              if (isStoppedRow(cand) || isStoppedRow(addition)) return candHasUrl && !addHasUrl;`,
`              // A stopped side records a decision, not a placeholder. On a
              // same-day one-sided pair the two stay apart in either merge
              // order, so a keyed evaluation is never placed under a stop and
              // a stop is never lost under an evaluation. Two cases keep the
              // earlier outcome: a pair naming the same posting (same
              // requisition or JD reference) still follows the one-way guard,
              // and so does a layout with no URL column, where the row cannot
              // state which posting it stopped.
              if (isStoppedRow(cand) || isStoppedRow(addition)) {
                const samePostingIdentity = Boolean(
                  (additionReqForGuard && additionReqForGuard === candReqNum)
                  || (additionJdRef && additionJdRef === candJdRef));
                if (COLMAP.url == null || samePostingIdentity) return candHasUrl && !addHasUrl;
                return true;
              }`,
  'same-day stopped guard');

writeFileSync('merge-tracker.mjs', m);
console.log('merge-tracker.mjs updated');

const testFile = 'tests/merge-tracker-url-order.test.mjs';
let t = readFileSync(testFile, 'utf8');

t = apply(t,
`// - Same-day placeholder completion does not apply to a stopped row (e.g.
//   SKIP): the evaluation stays its own row.`,
`// - Same day, one side stopped: two rows in either order, so the stop and
//   the evaluation each keep their own row.`,
  'test header');

const startMarker = `for (const mergeOrder of ['keyed first', 'keyless first']) {
  test('same-day keyed Evaluated and keyless SKIP follow the one-way guard (' + mergeOrder + ')', async () => {`;
const endMarker = `for (const [order, groups] of [
  ['K1, U2, K3', [[1], [2], [3]]],
  ['K3, U2, K1', [[3], [2], [1]]],
]) {
  test(\`an archived evaluation note with a clause is reconciled, not kept`;
const start = t.indexOf(startMarker);
const end = start < 0 ? -1 : t.indexOf(endMarker, start);
if (start < 0 || end < 0) throw new Error('test anchors: ' + start + ' ' + end);
const replacement = readFileSync('pally-tmp-10722d-tests.txt', 'utf8');
t = t.slice(0, start) + replacement + '\n' + t.slice(end);
writeFileSync(testFile, t);
console.log('tests replaced');
