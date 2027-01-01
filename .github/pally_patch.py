p = 'merge-tracker.mjs'
s = open(p).read()
old = """          const candJdRef = jdReferenceNote(cand.notes);
          if ((additionJdRef || candJdRef) && additionJdRef !== candJdRef) return true;
"""
new = """          const candJdRef = jdReferenceNote(cand.notes);
          if ((additionJdRef || candJdRef) && additionJdRef !== candJdRef) return true;
          // A requisition number must agree in both arrival orders: a keyed
          // evaluation naming one never claims a keyless row without it, so the
          // reverse arrival stays apart too (same rule as fuzzyTierMatch).
          const candReqNum = extractReqNumber(cand.notes);
          if ((additionReqNum || candReqNum) && additionReqNum !== candReqNum) return true;
"""
assert s.count(old) == 1, s.count(old)
open(p, 'w').write(s.replace(old, new))
t = 'tests/merge-tracker-url-order.test.mjs'
add = r'''

for (const [order, groups] of [
  ['K3, U2', [[3], [2]]],
  ['U2, K3', [[2], [3]]],
]) {
  test(`a keyed requisition with no keyless match stays two rows (${order})`, async () => {
    const env = makeRoot();
    try {
      const evals = [
        null,
        null,
        evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2' }),
        evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3 Req: AAA111' }),
      ];
      await mergeAll(env, groups.map((g) => g.map((n) => evals[n])));
      const rows = rowsOf(env.tracker);
      assert.equal(rows.length, 2, `two rows expected:\n${rows.join('\n')}`);
      const keyedRow = rows.find((r) => r.includes('003-acme-2026-12-03.md'));
      const keylessRow = rows.find((r) => r.includes('002-acme-2026-12-02.md'));
      assert.ok(keyedRow && keylessRow, `both rows expected:\n${rows.join('\n')}`);
      assert.ok(keyedRow.includes('AAA111'), `the keyed row lost its requisition: ${keyedRow}`);
      assert.equal(urlOf(keyedRow), KEYED_URL, `the keyed row lost its URL: ${keyedRow}`);
      assert.ok(!/https?:\/\//.test(urlOf(keylessRow)), `the keyless row gained a URL: ${keylessRow}`);
    } finally {
      rmSync(env.root, { recursive: true, force: true });
    }
  });
}
'''
open(t, 'a').write(add)
