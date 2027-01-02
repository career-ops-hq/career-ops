import { readFileSync, writeFileSync } from 'node:fs';

const apply = (src, oldText, newText, label) => {
  const parts = src.split(oldText);
  if (parts.length !== 2) throw new Error('anchor ' + label + ': expected 1 match, got ' + (parts.length - 1));
  return parts[0] + newText + parts[1];
};

let m = readFileSync('merge-tracker.mjs', 'utf8');

m = apply(m,
  String.raw`              const sameNotesText = (a, b) => {
                const fold = (v) => String(v ?? '').replace(/\s+/g, ' ').trim().replace(/\.+$/, '').trim();
                return fold(a) === fold(b);
              };`,
  String.raw`              const sameNotesText = (a, b) => {
                const fold = (v) => String(v ?? '').replace(/\s+/g, ' ').trim().replace(/\.+$/, '').trim();
                return fold(a) === fold(b);
              };
              // mergeNotes() accumulates a keyless re-evaluation as
              // 'prev. Re-eval DATE (old->new): incoming'. When every step of
              // such a chain names an archived evaluation of this row (the same
              // date and notes), the merge wrote the text, not the user;
              // anything the archive cannot confirm stays the user's.
              const splitReEvalTail = (text) => {
                const at = text.lastIndexOf('. Re-eval ');
                if (at <= 0) return null;
                const m = text.slice(at + 2).match(/^Re-eval (\d{4}-\d{2}-\d{2}) \(([^()]*?)→([^()]*?)\)(?: — [^:]*)?: ([\s\S]+)$/);
                if (!m) return null;
                return { base: text.slice(0, at), day: m[1], oldScore: m[2], newScore: m[3], incoming: m[4] };
              };
              const archivedEvaluations = archivedAdditions
                ? [...new Set(archivedAdditions.values())].filter((parsed) => parsed
                  && companiesMatch(parsed.company, app.company)
                  && roleFuzzyMatch(parsed.role, app.role)
                  && ISO_DAY_RE.test(String(parsed.date ?? '').trim()))
                : [];
              const scoreMatches = (text, score) => {
                const expected = parseScore(score);
                const actual = Number(text);
                return !Number.isFinite(expected) || !Number.isFinite(actual) || expected === actual;
              };
              const accumulationFromArchive = (text, expected) => {
                const seg = splitReEvalTail(text);
                if (!seg || !expected) return false;
                if (String(expected.date ?? '').trim() !== seg.day) return false;
                if (!sameNotesText(seg.incoming, expected.notes)) return false;
                if (!scoreMatches(seg.newScore, expected.score)) return false;
                const base = seg.base.trim();
                if (!base) return false;
                for (const parsed of archivedEvaluations) {
                  if (String(parsed.date ?? '').trim() >= seg.day) continue;
                  if (sameNotesText(base, parsed.notes)) {
                    if (scoreMatches(seg.oldScore, parsed.score)) return true;
                  } else if (accumulationFromArchive(base, parsed)) {
                    return true;
                  }
                }
                return false;
              };`,
  'sameNotesText');

m = apply(m,
  String.raw`                return false;
              };
              const entries = String(app.notes ?? '').split('; ').map(s => s.trim()).filter(Boolean);`,
  String.raw`                // A keyless re-evaluation appended after a trailing Location
                // label is its own semicolon-separated entry: accept the marker
                // only when the row's archived evaluation confirms its date and
                // notes.
                const reEvalClause = f.match(/^Re-eval (\d{4}-\d{2}-\d{2}) \(([^()]*?)→([^()]*?)\)(?: — [^:]*)?: ([\s\S]+)$/);
                if (reEvalClause) {
                  return archived !== undefined
                    && String(archived.date ?? '').trim() === reEvalClause[1]
                    && sameNotesText(reEvalClause[4], archived.notes);
                }
                return false;
              };
              const entries = String(app.notes ?? '').split('; ').map(s => s.trim()).filter(Boolean);`,
  'generatedFragment');

m = apply(m,
  String.raw`                  if (!first.startsWith(originalFirst + '. ')) return true;
                  const tail = first.slice(originalFirst.length + 2);
                  if (!tail.split(/\.\s+/).map(s => s.trim()).filter(Boolean).every(generatedFragment)) return true;`,
  String.raw`                  // A chain mergeNotes() built over archived keyless
                  // re-evaluations is machine-written when the archive confirms
                  // every step; otherwise fall back to the generated-fragment
                  // check, which leaves anything it cannot confirm as the user's.
                  if (!accumulationFromArchive(first, archived)) {
                    if (!first.startsWith(originalFirst + '. ')) return true;
                    const tail = first.slice(originalFirst.length + 2);
                    if (!tail.split(/\.\s+/).map(s => s.trim()).filter(Boolean).every(generatedFragment)) return true;
                  }`,
  'first entry');

m = apply(m,
  String.raw`              if (isStoppedRow(cand) || isStoppedRow(addition)) return true;
              return !isUnscoreable(addition.score) && !isUnscoreable(cand.score);
            }
            if (addHasUrl) {`,
  String.raw`              if (isStoppedRow(cand) || isStoppedRow(addition)) return true;
              return !isUnscoreable(addition.score) && !isUnscoreable(cand.score);
            }
            // A terminal row or a terminal addition is a recorded decision, not
            // a placeholder: a date difference must not let a keyed evaluation
            // claim a stopped row or bury an older keyless SKIP inside a newer
            // keyed row. Keep the pair apart in either merge order.
            if (isStoppedRow(cand) || isStoppedRow(addition)) return true;
            if (addHasUrl) {`,
  'stopped rows');

m = apply(m,
  String.raw`              // The Date column cannot order one day. Two scored evaluations
              // stay apart whichever arrives first, so neither report is
              // orphaned; a placeholder (no score yet) is still completed,
              // except on a stopped row: replacing its score and report while
              // the row keeps its terminal status would bury the incoming
              // evaluation. A stopped addition stays apart the same way, so
              // the stopped row is not buried whichever of the pair arrives first.
              if (isStoppedRow(cand) || isStoppedRow(addition)) return true;
              return !isUnscoreable(addition.score) && !isUnscoreable(cand.score);
            }`,
  String.raw`              // The Date column cannot order one day. Two scored evaluations
              // stay apart whichever arrives first, so neither report is
              // orphaned; a placeholder (no score yet) is still completed.
              if (!isUnscoreable(addition.score) && !isUnscoreable(cand.score)) return true;
              // A stopped side keeps the one-way guard: a keyless addition
              // never claims a keyed row, while a keyed evaluation may still
              // complete a stopped keyless row that carries a posting identity
              // (a stop with none was blocked as an unkeyed historical stop).
              if (isStoppedRow(cand) || isStoppedRow(addition)) return candHasUrl && !addHasUrl;
              return false;
            }`,
  'same-day stopped');

writeFileSync('merge-tracker.mjs', m);
console.log('merge-tracker.mjs updated');

const testFile = 'tests/merge-tracker-url-order.test.mjs';
let tf = readFileSync(testFile, 'utf8');
const oldStopMarker = 'same-day keyed Evaluated and keyless SKIP stay two rows';
if (tf.includes(oldStopMarker)) {
  const markerIdx = tf.indexOf(oldStopMarker);
  const startIdx = tf.lastIndexOf('for (const mergeOrder of', markerIdx);
  const endIdx = tf.indexOf('for (const [order, groups] of [', markerIdx);
  if (startIdx < 0 || endIdx < 0) throw new Error('could not locate the stopped same-day test block');
  const replacement = String.raw`for (const mergeOrder of ['keyed first', 'keyless first']) {
  test('same-day keyed Evaluated and keyless SKIP follow the one-way guard (' + mergeOrder + ')', async () => {
    const env = makeRoot();
    try {
      const keyed = evaluation({ keyed: true, date: '2026-12-02', num: '001', score: '4.0/5', notes: 'keyed evaluation' });
      const keylessSkip = evaluation({ keyed: false, date: '2026-12-02', num: '002', score: 'N/A', notes: 'u2 skipped' });
      keylessSkip.tsv = ['num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes',
        '002\t2026-12-02\tAcme\tSolutions Architect\tSKIP\tN/A\t\u274c\t[002](reports/' + keylessSkip.file + ')\tu2 skipped', ''].join('\n');
      const groups = mergeOrder === 'keyed first' ? [[keyed], [keylessSkip]] : [[keylessSkip], [keyed]];
      await mergeAll(env, groups);
      const rows = rowsOf(env.tracker);
      const evaluatedRow = rows.find((r) => r.includes(keyed.file));
      assert.ok(evaluatedRow, 'the keyed Evaluated row is missing: ' + rows.join(' | '));
      assert.equal(urlOf(evaluatedRow), KEYED_URL, 'the keyed row lost its URL: ' + evaluatedRow);
      assert.equal(cellsOf(evaluatedRow)[5], '4.0/5', 'the keyed row lost its score: ' + evaluatedRow);
      if (mergeOrder === 'keyed first') {
        assert.equal(rows.length, 2, 'two rows expected: ' + rows.join(' | '));
        const skippedRow = rows.find((r) => r.includes(keylessSkip.file));
        assert.ok(skippedRow, 'the keyless SKIP row is missing: ' + rows.join(' | '));
        assert.equal(cellsOf(skippedRow)[6], 'SKIP', 'the SKIP row lost its status: ' + skippedRow);
        assert.ok(!/https?:\/\//.test(skippedRow), 'the SKIP row gained a URL: ' + skippedRow);
      } else {
        assert.equal(rows.length, 1, 'one row expected: ' + rows.join(' | '));
        assert.equal(cellsOf(evaluatedRow)[6], 'SKIP', 'the merged row lost the SKIP status: ' + evaluatedRow);
      }
    } finally {
      rmSync(env.root, { recursive: true, force: true });
    }
  });
}

`;
  tf = tf.slice(0, startIdx) + replacement + tf.slice(endIdx);
  console.log('same-day stopped test rewritten');
}
const marker = 'keyless SKIP older and keyed Evaluated newer stay two rows';
if (!tf.includes(marker)) {
  tf = tf + readFileSync('pally-tmp-10722c-tests.txt', 'utf8');
  console.log('tests appended');
} else {
  console.log('tests already present');
}
writeFileSync(testFile, tf);
