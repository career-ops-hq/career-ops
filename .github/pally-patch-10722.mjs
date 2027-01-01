import { readFileSync, writeFileSync } from 'node:fs';

function replaceOnce(file, before, after) {
  const src = readFileSync(file, 'utf8');
  const at = src.indexOf(before);
  if (at < 0) throw new Error(`marker not found in ${file}: ${before.slice(0, 90)}`);
  if (src.indexOf(before, at + 1) >= 0) throw new Error(`marker not unique in ${file}: ${before.slice(0, 90)}`);
  writeFileSync(file, src.slice(0, at) + after + src.slice(at + before.length));
}

const MT = 'merge-tracker.mjs';

replaceOnce(MT,
`      const additionReqNum = extractReqNumber(addition.notes);
      const urlBlocksHeuristic = (cand) => {`,
`      const additionReqNum = extractReqNumber(addition.notes);
      const additionJdRef = jdReferenceNote(addition.notes);
      const urlBlocksHeuristic = (cand) => {`);

replaceOnce(MT,
`      const additionJdRef = jdReferenceNote(addition.notes);
      const jdRefDiffers = (cand) => {`,
`      const jdRefDiffers = (cand) => {`);

replaceOnce(MT,
`            if (addHasUrl) return addDay < rowDay;
            if (addDay > rowDay) return true;
            const rowReportNum = extractReportNum(cand.report, cand.notes);
            return !(rowReportNum != null && !isUnscoreable(cand.score));`,
`            if (addHasUrl) return addDay < rowDay;
            if (addDay > rowDay) return true;
            // An older keyless arrival gets the JD reference check too: a pasted
            // JD names one posting, so the addition is not proven to be the keyed
            // row's posting unless the row names the same reference. Without
            // this the reverse merge order (K3, U2, K1) folds the keyless row
            // away while the forward order keeps it.
            if (additionJdRef && jdReferenceNote(cand.notes) !== additionJdRef) return true;
            const rowReportNum = extractReportNum(cand.report, cand.notes);
            return !(rowReportNum != null && !isUnscoreable(cand.score));`);

replaceOnce(MT,
`            // Content the merge did not write is the user's to deduplicate: a
            // Notes entry another writer joined with '; ' (set-status --note),
            // or a value in a column this script never writes (a custom
            // column). Deleting such a row would lose edits no archived TSV
            // holds, so it is left in place.
            const userOwnedRow = (app) => {
              const entries = String(app.notes ?? '').split('; ').map(s => s.trim()).filter(Boolean);
              const machine = (entry) => /^location:/i.test(entry) || /^Also listed /i.test(entry)
                || /^Re-eval /.test(entry) || /^Superseded report /.test(entry) || /^Report: /.test(entry);
              if (entries.slice(1).some(entry => !machine(entry))) return true;
              const merged = ['num', 'date', 'company', 'via', 'role', 'location', 'score', 'status', 'pdf', 'report', 'notes', 'url']
                .map(key => COLMAP[key]).filter(idx => idx != null);
              const parts = String(app.raw ?? '').split('|').map(s => s.trim());
              return parts.some((value, idx) => idx > 0 && !merged.includes(idx) && value !== '' && !PLACEHOLDER_CELL.test(value));
            };
            const reconciled = existingApps.filter(app => app !== duplicate
              && !normalizeUrl(postingUrl(app))
              && ISO_DAY_RE.test(String(app.date ?? '').trim())
              && String(app.date).trim() < additionDay
              && !submittedStatus(app.status)
              && resolveCanonicalStateId(app.status, _canonicalStates) === 'evaluated'
              && !conflictsWithSurvivor(app)
              && !userOwnedRow(app)`,
`            // Content the merge did not write is the user's to deduplicate: a
            // Notes entry another writer joined with '; ' (set-status --note),
            // or a value in a column this script never writes (a custom
            // column). Deleting such a row would lose edits no archived TSV
            // holds, so it is left in place.
            // The first Notes entry is the evaluation's own note unless the user
            // edited it. Each applied addition is archived under merged/, so the
            // note that evaluation wrote is still on record there; when the row's
            // first entry no longer matches it (or the evaluation wrote none,
            // e.g. —), that entry is the user's and the row is kept.
            let archivedNotesByReport = null;
            const archivedEvaluationNotes = (app) => {
              if (archivedNotesByReport === null) {
                archivedNotesByReport = new Map();
                try {
                  for (const name of readdirSync(MERGED_DIR)) {
                    if (!name.endsWith('.tsv') || name.startsWith('._')) continue;
                    try {
                      const parsed = parseTsvContent(readFileSync(join(MERGED_DIR, name), 'utf-8'), name, true);
                      if (!parsed) continue;
                      const notes = String(parsed.notes ?? '').trim();
                      const num = extractReportNum(parsed.report, parsed.notes);
                      if (num != null && !archivedNotesByReport.has(`n:${num}`)) archivedNotesByReport.set(`n:${num}`, notes);
                      const target = extractTrackerReportLinks(parsed.report, parsed.notes)[0]?.target;
                      if (target && !archivedNotesByReport.has(`t:${target}`)) archivedNotesByReport.set(`t:${target}`, notes);
                    } catch {}
                  }
                } catch {}
              }
              const num = extractReportNum(app.report, app.notes);
              if (num != null && archivedNotesByReport.has(`n:${num}`)) return archivedNotesByReport.get(`n:${num}`);
              const target = extractTrackerReportLinks(app.report, app.notes)[0]?.target;
              return target ? archivedNotesByReport.get(`t:${target}`) : undefined;
            };
            const userOwnedRow = (app) => {
              const entries = String(app.notes ?? '').split('; ').map(s => s.trim()).filter(Boolean);
              const machine = (entry) => /^location:/i.test(entry) || /^Also listed /i.test(entry)
                || /^Re-eval /.test(entry) || /^Superseded report /.test(entry) || /^Report: /.test(entry);
              if (entries.slice(1).some(entry => !machine(entry))) return true;
              const first = entries[0] ?? '';
              if (first && !machine(first) && !['—', '-', 'N/A'].includes(first)) {
                const original = archivedEvaluationNotes(app);
                if (original !== undefined) {
                  const originalFirst = original.split('; ').map(s => s.trim()).filter(Boolean)[0] ?? '';
                  const noEvalNote = !originalFirst || ['—', '-', 'N/A'].includes(originalFirst);
                  if (noEvalNote || !(first === originalFirst || first.startsWith(`${originalFirst}. `))) return true;
                }
              }
              const merged = ['num', 'date', 'company', 'via', 'role', 'location', 'score', 'status', 'pdf', 'report', 'notes', 'url']
                .map(key => COLMAP[key]).filter(idx => idx != null);
              const parts = String(app.raw ?? '').split('|').map(s => s.trim());
              return parts.some((value, idx) => idx > 0 && !merged.includes(idx) && value !== '' && !PLACEHOLDER_CELL.test(value));
            };
            const reconciled = existingApps.filter(app => app !== duplicate
              && !normalizeUrl(postingUrl(app))
              && ISO_DAY_RE.test(String(app.date ?? '').trim())
              && String(app.date).trim() < additionDay
              && !submittedStatus(app.status)
              && resolveCanonicalStateId(app.status, _canonicalStates) === 'evaluated'
              // A scored row is not removed for an unscored survivor (an N/A
              // re-evaluation): the scored evaluation is the one worth keeping.
              && (isUnscoreable(app.score) || !isUnscoreable(duplicate.score))
              && !conflictsWithSurvivor(app)
              && !userOwnedRow(app)`);

const TF = 'tests/merge-tracker-url-order.test.mjs';

replaceOnce(TF,
`test('a JD reference conflict with the refreshed survivor keeps the keyless row', async () => {
  const env = makeRoot();
  try {
    const evals = [
      null,
      evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1. JD: local:jds/aaa.md' }),
      evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2. JD: local:jds/bbb.md' }),
      evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
    ];
    await mergeAll(env, [[evals[1]], [evals[2]], [evals[3]]]);
    const rows = rowsOf(env.tracker);
    assert.equal(rows.length, 2, \`two rows expected:\\n\${rows.join('\\n')}\`);
    const keyedRow = rows.find((r) => r.includes('003-acme-2026-12-03.md'));
    const keylessRow = rows.find((r) => r.includes('002-acme-2026-12-02.md'));
    assert.ok(keyedRow && keylessRow, \`both rows expected:\\n\${rows.join('\\n')}\`);
    assert.ok(keyedRow.includes('local:jds/aaa.md'), \`the survivor lost its JD reference: \${keyedRow}\`);
    assert.ok(keylessRow.includes('local:jds/bbb.md'), \`the keyless row lost its JD reference: \${keylessRow}\`);
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});`,
`for (const [order, groups] of [
  ['K1, U2, K3', [[1], [2], [3]]],
  ['K3, U2, K1', [[3], [2], [1]]],
]) {
  test(\`a JD reference conflict with the refreshed survivor keeps the keyless row (\${order})\`, async () => {
    const env = makeRoot();
    try {
      const evals = [
        null,
        evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1. JD: local:jds/aaa.md' }),
        evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2. JD: local:jds/bbb.md' }),
        evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
      ];
      await mergeAll(env, groups.map((g) => g.map((n) => evals[n])));
      const rows = rowsOf(env.tracker);
      assert.equal(rows.length, 2, \`two rows expected:\\n\${rows.join('\\n')}\`);
      const keyedRow = rows.find((r) => r.includes('003-acme-2026-12-03.md'));
      const keylessRow = rows.find((r) => r.includes('002-acme-2026-12-03.md') || r.includes('002-acme-2026-12-02.md'));
      assert.ok(keyedRow && keylessRow, \`both rows expected:\\n\${rows.join('\\n')}\`);
      assert.ok(keyedRow.includes('local:jds/aaa.md'), \`the survivor lost its JD reference: \${keyedRow}\`);
      assert.ok(keylessRow.includes('local:jds/bbb.md'), \`the keyless row lost its JD reference: \${keylessRow}\`);
    } finally {
      rmSync(env.root, { recursive: true, force: true });
    }
  });
}`);

// Append the two new regression tests.
const tfSrc = readFileSync(TF, 'utf8');
writeFileSync(TF, tfSrc + `

test('an N/A re-evaluation does not remove a scored keyless row', async () => {
  const env = makeRoot();
  try {
    const evals = [
      null,
      evaluation({ keyed: true, date: '2026-12-01', num: '001', score: 'N/A', notes: 'placeholder' }),
      evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: 'u2' }),
      evaluation({ keyed: true, date: '2026-12-03', num: '003', score: 'N/A', notes: 'k3 no score' }),
    ];
    await mergeAll(env, [[evals[1]], [evals[2]], [evals[3]]]);
    const rows = rowsOf(env.tracker);
    assert.equal(rows.length, 2, \`two rows expected:\\n\${rows.join('\\n')}\`);
    const keylessRow = rows.find((r) => r.includes('002-acme-2026-12-02.md'));
    assert.ok(keylessRow, \`the scored keyless row was removed:\\n\${rows.join('\\n')}\`);
    assert.ok(keylessRow.includes('4.1/5'), \`the keyless row lost its score: \${keylessRow}\`);
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('a user note in the first Notes entry keeps the keyless row', async () => {
  const env = makeRoot();
  try {
    const evals = [
      null,
      evaluation({ keyed: true, date: '2026-12-01', num: '001', score: '4.0/5', notes: 'k1' }),
      evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.1/5', notes: '—' }),
      evaluation({ keyed: true, date: '2026-12-03', num: '003', score: '4.3/5', notes: 'k3' }),
    ];
    await mergeAll(env, [[evals[1]], [evals[2]]]);
    const before = readFileSync(env.tracker, 'utf8');
    assert.ok(before.includes('002-acme-2026-12-02.md'), \`the keyless row is on the tracker:\\n\${before}\`);
    const edited = before.split('\\n').map((line) => {
      if (!line.includes('002-acme-2026-12-02.md')) return line;
      const parts = line.split('|');
      parts[9] = ' call recruiter back ';
      return parts.join('|');
    }).join('\\n');
    writeFileSync(env.tracker, edited);
    await mergeAll(env, [[evals[3]]]);
    const rows = rowsOf(env.tracker);
    assert.equal(rows.length, 2, \`two rows expected:\\n\${rows.join('\\n')}\`);
    const kept = rows.find((r) => r.includes('002-acme-2026-12-02.md'));
    assert.ok(kept, \`the keyless row with the user note was removed:\\n\${rows.join('\\n')}\`);
    assert.ok(kept.includes('call recruiter back'), \`the user note was lost: \${kept}\`);
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});
`);

console.log('patch applied');
