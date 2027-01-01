import pathlib

old_file = pathlib.Path('merge-tracker.mjs')
s = old_file.read_text(encoding='utf-8')

start_marker = "            let archivedNotesByReport = null;\n"
end_marker = "              return parts.some((value, idx) => idx > 0 && !merged.includes(idx) && value !== '' && !PLACEHOLDER_CELL.test(value));\n            };\n"

assert s.count(start_marker) == 1, ('start_marker count', s.count(start_marker))
assert s.count(end_marker) == 1, ('end_marker count', s.count(end_marker))
start = s.index(start_marker)
end = s.index(end_marker) + len(end_marker)

new_block = r'''            // Each applied addition is archived under merged/, so the note that
            // evaluation wrote (and the location it named) is still on record
            // there. The archive is what confirms a Notes fragment was written by
            // the merge: a recognized prefix is not proof, because set-status can
            // append arbitrary text to the evaluation's note (`u2. Location: call
            // recruiter back`). A fragment the row's own sources cannot confirm
            // is treated as the user's and the row is kept.
            let archivedAdditions = null;
            const archivedEvaluation = (app) => {
              if (archivedAdditions === null) {
                archivedAdditions = new Map();
                try {
                  for (const name of readdirSync(MERGED_DIR)) {
                    if (!name.endsWith('.tsv') || name.startsWith('._')) continue;
                    try {
                      const parsed = parseTsvContent(readFileSync(join(MERGED_DIR, name), 'utf-8'), name, true);
                      if (!parsed) continue;
                      const num = extractReportNum(parsed.report, parsed.notes);
                      if (num != null && !archivedAdditions.has('n:' + num)) archivedAdditions.set('n:' + num, parsed);
                      const target = extractTrackerReportLinks(parsed.report, parsed.notes)[0]?.target;
                      if (target && !archivedAdditions.has('t:' + target)) archivedAdditions.set('t:' + target, parsed);
                    } catch {}
                  }
                } catch {}
              }
              const num = extractReportNum(app.report, app.notes);
              if (num != null && archivedAdditions.has('n:' + num)) return archivedAdditions.get('n:' + num);
              const target = extractTrackerReportLinks(app.report, app.notes)[0]?.target;
              return target ? archivedAdditions.get('t:' + target) : undefined;
            };
            const userOwnedRow = (app) => {
              const archived = archivedEvaluation(app);
              const sameNotesText = (a, b) => {
                const fold = (v) => String(v ?? '').replace(/\s+/g, ' ').trim().replace(/\.+$/, '').trim();
                return fold(a) === fold(b);
              };
              // A Notes fragment the merge itself could have written for THIS
              // row, accepted only when one of the row's own sources confirms
              // it: the archived evaluation, the row's report, or the archived
              // addition a marker names. Anything else is the user's text.
              const generatedFragment = (fragment) => {
                const f = String(fragment ?? '').trim().replace(/\.+$/, '').trim();
                if (!f) return false;
                // buildRow, on a layout with no Location column, appends
                // `; Location: <value>` from the evaluation's own location (its
                // TSV field, else the report's posting location).
                const located = f.match(/^Location:\s*(.+)$/i);
                if (located) {
                  const value = located[1].trim();
                  return [archived?.location, reportPostingLocation(app.report)]
                    .map(v => String(v ?? '').trim())
                    .some(v => v && !PLACEHOLDER_CELL.test(v) && sameNotesText(v, value));
                }
                // buildRow, on a layout with no Report column, adds
                // `Report: <link>` for the report this row already links.
                const reported = f.match(/^Report:\s*(.+)$/i);
                if (reported) return sameNotesText(reported[1], app.report) || sameNotesText(reported[1], archived?.report);
                // The older-evaluation marker names an addition still on record.
                const superseded = f.match(/^Superseded report \[(\d+)\]/i);
                if (superseded) return archivedAdditions.has('n:' + superseded[1]);
                // A pasted-JD reference an archived evaluation wrote.
                const jd = f.match(/^JD:\s*(local:jds\/\S+)$/);
                if (jd) {
                  for (const parsed of archivedAdditions.values()) {
                    if (jdReferenceNote(parsed.notes) === jd[1]) return true;
                  }
                  return false;
                }
                return false;
              };
              const entries = String(app.notes ?? '').split('; ').map(s => s.trim()).filter(Boolean);
              if (entries.slice(1).some(entry => !generatedFragment(entry))) return true;
              const first = entries[0] ?? '';
              if (first && !['\u2014', '-', 'N/A'].includes(first)) {
                // No archive to compare against: provenance is unknown and the
                // entry could be the user's, so keep the row.
                if (archived === undefined) return true;
                const original = String(archived.notes ?? '').trim();
                const originalFirst = original.split('; ').map(s => s.trim()).filter(Boolean)[0] ?? '';
                const noEvalNote = !originalFirst || ['\u2014', '-', 'N/A'].includes(originalFirst);
                if (noEvalNote) {
                  // The evaluation wrote no note, so an entry here is the merge's
                  // only when the row's archive confirms it as generated.
                  if (!generatedFragment(first)) return true;
                } else if (first !== originalFirst) {
                  // Appended text counts as machine-written only when every
                  // appended clause is a generated fragment this row's archive
                  // confirms; anything else (such as set-status replacing `u2`
                  // with `u2. Location: call recruiter back`) may be the user's,
                  // so keep the row.
                  if (!first.startsWith(originalFirst + '. ')) return true;
                  const tail = first.slice(originalFirst.length + 2);
                  if (!tail.split(/\.\s+/).map(s => s.trim()).filter(Boolean).every(generatedFragment)) return true;
                }
              }
              const merged = ['num', 'date', 'company', 'via', 'role', 'location', 'score', 'status', 'pdf', 'report', 'notes', 'url']
                .map(key => COLMAP[key]).filter(idx => idx != null);
              const parts = String(app.raw ?? '').split('|').map(s => s.trim());
              return parts.some((value, idx) => idx > 0 && !merged.includes(idx) && value !== '' && !PLACEHOLDER_CELL.test(value));
            };
'''

s = s[:start] + new_block + s[end:]
old_file.write_text(s, encoding='utf-8')
print('merge-tracker.mjs patched')

t = pathlib.Path('tests/merge-tracker-url-order.test.mjs')
ts = t.read_text(encoding='utf-8')
assert 'user text beginning with a generated prefix' not in ts, 'tests already patched'
extra = r'''
for (const mergeOrder of ['keyed first', 'keyless first']) {
  for (const [label, replaced] of [
    ['Location:', 'u2. Location: call recruiter back'],
    ['Re-eval', 'u2. Re-eval 2026-12-09 (4.1\u21924.2)'],
    ['Report:', 'u2. Report: call recruiter back'],
    ['; Location:', 'u2; Location: call recruiter back'],
  ]) {
    test(`user text beginning with a generated prefix keeps the keyless row (${label}, ${mergeOrder})`, async () => {
      const env = makeRoot();
      try {
        const evals = [
          null,
          evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1' }),
          evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2' }),
          evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
        ];
        const firstPair = mergeOrder === 'keyed first' ? [[evals[1]], [evals[2]]] : [[evals[2]], [evals[1]]];
        await mergeAll(env, firstPair);
        const before = readFileSync(env.tracker, 'utf8');
        assert.ok(before.includes('| u2 |'), `the keyless row is on the tracker:\n${before}`);
        writeFileSync(env.tracker, before.replace('| u2 |', `| ${replaced} |`));
        await mergeAll(env, [[evals[3]]]);
        const rows = rowsOf(env.tracker);
        assert.equal(rows.length, 2, `two rows expected:\n${rows.join('\n')}`);
        const kept = rows.find((r) => r.includes('002-acme-2026-12-02.md'));
        assert.ok(kept, `the keyless row with the user text was removed:\n${rows.join('\n')}`);
        assert.ok(rows.some((r) => r.includes('call recruiter back') || r.includes('Re-eval 2026-12-09')), `the user text was lost:\n${rows.join('\n')}`);
      } finally {
        rmSync(env.root, { recursive: true, force: true });
      }
    });
  }
}

test('a generated Location label confirmed by the archived TSV still folds the keyless row', async () => {
  const env = makeRoot();
  try {
    const evals = [
      null,
      evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1' }),
      evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2' }),
      evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
    ];
    evals[2].tsv = ['num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes\tlocation',
      `002\t2026-12-02\tAcme\tSolutions Architect\tEvaluated\t4.1/5\t\u274c\t[002](reports/${evals[2].file})\tu2\tParis`, ''].join('\n');
    await mergeAll(env, [[evals[1]], [evals[2]]]);
    const before = readFileSync(env.tracker, 'utf8');
    assert.ok(before.includes('| u2; Location: Paris |'), `buildRow appended the location to the keyless row:\n${before}`);
    await mergeAll(env, [[evals[3]]]);
    const rows = rowsOf(env.tracker);
    assert.equal(rows.length, 1, `one row expected:\n${rows.join('\n')}`);
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});
'''
t.write_text(ts + extra, encoding='utf-8')
print('tests patched')
