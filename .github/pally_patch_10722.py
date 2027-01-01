import pathlib

p = pathlib.Path('merge-tracker.mjs')
s = p.read_text(encoding='utf-8')

old_a = """              const first = entries[0] ?? '';
              if (first && !machine(first) && !['\u2014', '-', 'N/A'].includes(first)) {
                const original = archivedEvaluationNotes(app);
                if (original !== undefined) {
                  const originalFirst = original.split('; ').map(s => s.trim()).filter(Boolean)[0] ?? '';
                  const noEvalNote = !originalFirst || ['\u2014', '-', 'N/A'].includes(originalFirst);
                  if (noEvalNote || !(first === originalFirst || first.startsWith(originalFirst + '. '))) return true;
                }
              }
"""
new_a = """              const first = entries[0] ?? '';
              if (first && !machine(first) && !['\u2014', '-', 'N/A'].includes(first)) {
                const original = archivedEvaluationNotes(app);
                // No archive to compare against: provenance is unknown and the
                // entry could be the user's, so keep the row.
                if (original === undefined) return true;
                const originalFirst = original.split('; ').map(s => s.trim()).filter(Boolean)[0] ?? '';
                const noEvalNote = !originalFirst || ['\u2014', '-', 'N/A'].includes(originalFirst);
                // The evaluation wrote no note, so this first entry is the user's.
                if (noEvalNote) return true;
                if (first !== originalFirst) {
                  // Appended text counts as machine-written only when every clause
                  // is a known generated fragment; anything else (such as set-status
                  // replacing `u2` with `u2. call recruiter back`) may be the user's,
                  // so keep the row.
                  if (!first.startsWith(originalFirst + '. ')) return true;
                  const tail = first.slice(originalFirst.length + 2);
                  const machineClause = (c) => /^Re-eval /.test(c) || /^Superseded report /.test(c)
                    || /^Report: /.test(c) || /^location:/i.test(c) || /^Also listed /i.test(c)
                    || /^JD: local:jds\\//.test(c);
                  if (!tail.split(/\\.\\s+/).map(s => s.trim()).filter(Boolean).every(machineClause)) return true;
                }
              }
"""
assert s.count(old_a) == 1, ('old_a count', s.count(old_a))
s = s.replace(old_a, new_a)

old_b = """        if (candHasUrl !== addHasUrl) {
          const addDay = String(addition.date ?? '').trim();
          const rowDay = String(cand.date ?? '').trim();
          if (ISO_DAY_RE.test(addDay) && ISO_DAY_RE.test(rowDay)) {
            if (addDay === rowDay) {
              // The Date column cannot order one day. Two scored evaluations
              // stay apart whichever arrives first, so neither report is
              // orphaned; a placeholder (no score yet) is still completed.
              return !isUnscoreable(addition.score) && !isUnscoreable(cand.score);
            }
            if (addHasUrl) return addDay < rowDay;
            if (addDay > rowDay) return true;
            // An older keyless arrival gets the JD reference check too: a pasted
            // JD names one posting, so the addition is not proven to be the keyed
            // row's posting unless the row names the same reference. Without
            // this the reverse merge order (K3, U2, K1) folds the keyless row
            // away while the forward order keeps it.
            if (additionJdRef && jdReferenceNote(cand.notes) !== additionJdRef) return true;
            const rowReportNum = extractReportNum(cand.report, cand.notes);
            return !(rowReportNum != null && !isUnscoreable(cand.score));
          }
          return candHasUrl && !addHasUrl;
        }
"""
new_b = """        if (candHasUrl !== addHasUrl) {
          // A pasted JD reference names one posting. It must match in both
          // arrival orders: a keyed addition may not claim a keyless row that
          // names a different (or no) JD reference, just as an older keyless
          // arrival may not fold into a keyed row whose reference differs.
          const candJdRef = jdReferenceNote(cand.notes);
          if ((additionJdRef || candJdRef) && additionJdRef !== candJdRef) return true;
          const addDay = String(addition.date ?? '').trim();
          const rowDay = String(cand.date ?? '').trim();
          if (ISO_DAY_RE.test(addDay) && ISO_DAY_RE.test(rowDay)) {
            if (addDay === rowDay) {
              // The Date column cannot order one day. Two scored evaluations
              // stay apart whichever arrives first, so neither report is
              // orphaned; a placeholder (no score yet) is still completed.
              return !isUnscoreable(addition.score) && !isUnscoreable(cand.score);
            }
            if (addHasUrl) return addDay < rowDay;
            if (addDay > rowDay) return true;
            const rowReportNum = extractReportNum(cand.report, cand.notes);
            return !(rowReportNum != null && !isUnscoreable(cand.score));
          }
          return candHasUrl && !addHasUrl;
        }
"""
assert s.count(old_b) == 1, ('old_b count', s.count(old_b))
s = s.replace(old_b, new_b)
p.write_text(s, encoding='utf-8')

t = pathlib.Path('tests/merge-tracker-url-order.test.mjs')
ts = t.read_text(encoding='utf-8')
old_imp = "import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';"
new_imp = "import { mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';"
assert ts.count(old_imp) == 1
ts = ts.replace(old_imp, new_imp)

extra = """
for (const [order, groups] of [
  ['K3, U2', [[3], [2]]],
  ['U2, K3', [[2], [3]]],
]) {
  test(`a missing JD reference keeps the keyless row apart (${order})`, async () => {
    const env = makeRoot();
    try {
      const evals = [
        null,
        null,
        evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2. JD: local:jds/bbb.md' }),
        evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
      ];
      await mergeAll(env, groups.map((g) => g.map((n) => evals[n])));
      const rows = rowsOf(env.tracker);
      assert.equal(rows.length, 2, `two rows expected:\\n${rows.join('\\n')}`);
      const keyedRow = rows.find((r) => r.includes('003-acme-2026-12-03.md'));
      const keylessRow = rows.find((r) => r.includes('002-acme-2026-12-02.md'));
      assert.ok(keyedRow && keylessRow, `both rows expected:\\n${rows.join('\\n')}`);
      assert.ok(keylessRow.includes('local:jds/bbb.md'), `the keyless row lost its JD reference: ${keylessRow}`);
    } finally {
      rmSync(env.root, { recursive: true, force: true });
    }
  });
}

test('a first-entry note with no archived evaluation keeps the keyless row', async () => {
  const env = makeRoot();
  try {
    const evals = [
      null,
      evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1' }),
      evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2' }),
      evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
    ];
    await mergeAll(env, [[evals[1]], [evals[2]]]);
    const mergedDir = join(env.root, 'batch', 'tracker-additions', 'merged');
    for (const name of readdirSync(mergedDir)) {
      if (name.includes('002-acme-2026-12-02')) rmSync(join(mergedDir, name), { force: true });
    }
    const before = readFileSync(env.tracker, 'utf8');
    assert.ok(before.includes('| u2 |'), `the keyless row is on the tracker:\\n${before}`);
    writeFileSync(env.tracker, before.replace('| u2 |', '| call recruiter back |'));
    await mergeAll(env, [[evals[3]]]);
    const rows = rowsOf(env.tracker);
    assert.equal(rows.length, 2, `two rows expected:\\n${rows.join('\\n')}`);
    const kept = rows.find((r) => r.includes('002-acme-2026-12-02.md'));
    assert.ok(kept && kept.includes('call recruiter back'), `the user note was lost:\\n${rows.join('\\n')}`);
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('set-status text appended to the first note keeps the keyless row', async () => {
  const env = makeRoot();
  try {
    const evals = [
      null,
      evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1' }),
      evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2' }),
      evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
    ];
    await mergeAll(env, [[evals[1]], [evals[2]]]);
    const before = readFileSync(env.tracker, 'utf8');
    assert.ok(before.includes('| u2 |'), `the keyless row is on the tracker:\\n${before}`);
    writeFileSync(env.tracker, before.replace('| u2 |', '| u2. call recruiter back |'));
    await mergeAll(env, [[evals[3]]]);
    const rows = rowsOf(env.tracker);
    assert.equal(rows.length, 2, `two rows expected:\\n${rows.join('\\n')}`);
    const kept = rows.find((r) => r.includes('002-acme-2026-12-02.md'));
    assert.ok(kept && kept.includes('call recruiter back'), `the user note was lost:\\n${rows.join('\\n')}`);
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});
"""
ts = ts + extra
t.write_text(ts, encoding='utf-8')
print('patched ok')
