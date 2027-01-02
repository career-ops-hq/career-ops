import pathlib

p = pathlib.Path('merge-tracker.mjs')
s = p.read_text(encoding='utf-8')

old_defs = r"""// A Date cell the update path can order: the tracker writes YYYY-MM-DD.
const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
"""
new_defs = r"""// A Date cell the update path can order: the tracker writes YYYY-MM-DD.
const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

// The application-date marker followup-cadence.mjs reads from Notes. Kept in
// step with its APPLIED_DATE_SOURCE: the same bounded gap between "applied"
// and the date, the same sentence stops, and the same trailing boundary.
const APPLIED_DATE_MARKER_RE = /\bapplied\b[^.;?!|\r\n\u2028\u2029]{0,39}?[^\S\r\n\u2028\u2029]~?(\d{4}-\d{2}-\d{2})(?![\w-])/i;

// A real calendar day, so a malformed marker like `Applied 2026-02-30` is not
// copied onto the surviving row as if it were the application date.
function isRealIsoDay(value) {
  if (!ISO_DAY_RE.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

// The `Applied YYYY-MM-DD` marker a submitted addition's Notes carry, or ''
// when none (or only an impossible date) does. followup-cadence.mjs prefers
// this marker over the row's Date cell, so carrying a status without it resets
// the follow-up clock to the surviving row's newer evaluation date.
function appliedDateMarker(notes) {
  const match = String(notes ?? '').match(APPLIED_DATE_MARKER_RE);
  if (!match || !isRealIsoDay(match[1])) return '';
  return `Applied ${match[1]}`;
}
"""
assert s.count(old_defs) == 1, ('defs', s.count(old_defs))
s = s.replace(old_defs, new_defs)

old_a = """          const carryStatus = !addUrl && !isStoppedRow(duplicate) && submittedStatus(addition.status)
            && !submittedStatus(duplicate.status) ? addition.status : '';
          if (writeNote || fillUrl || keepsIdentity || carryStatus) {
"""
new_a = """          const carryStatus = !addUrl && !isStoppedRow(duplicate) && submittedStatus(addition.status)
            && !submittedStatus(duplicate.status) ? addition.status : '';
          // Carry the submitted addition's application date with its status:
          // the surviving row keeps its newer evaluation date, and
          // resolveAppliedDate() reads this marker from Notes instead. Without
          // it the follow-up clock resets to the evaluation date.
          const carryAppliedDate = carryStatus && !appliedDateMarker(duplicate.notes)
            ? appliedDateMarker(addition.notes) : '';
          if (writeNote || fillUrl || keepsIdentity || carryStatus) {
"""
assert s.count(old_a) == 1, ('carry', s.count(old_a))
s = s.replace(old_a, new_a)

old_b = """            if (jdClause) notes = appendClause(notes, jdClause);
            if (writeNote) {
"""
new_b = """            if (jdClause) notes = appendClause(notes, jdClause);
            if (carryAppliedDate) notes = appendClause(notes, carryAppliedDate);
            if (writeNote) {
"""
assert s.count(old_b) == 1, ('notes', s.count(old_b))
s = s.replace(old_b, new_b)

p.write_text(s, encoding='utf-8')

t = pathlib.Path('tests/merge-tracker-url-order.test.mjs')
ts = t.read_text(encoding='utf-8')
old_imp = "import { extractCellUrl } from '../tracker-parse.mjs';"
new_imp = "import { extractCellUrl } from '../tracker-parse.mjs';\nimport { resolveAppliedDate } from '../followup-cadence.mjs';"
assert ts.count(old_imp) == 1, ('import', ts.count(old_imp))
ts = ts.replace(old_imp, new_imp)

extra = r"""
for (const mergeOrder of ['keyed first', 'keyless first']) {
  test(`carrying Applied keeps the older keyless application date (${mergeOrder})`, async () => {
    const env = makeRoot();
    try {
      const keyed = evaluation({ keyed: true, date: '2026-12-23', num: '001', score: '4.2/5', notes: 'keyed evaluation' });
      const applied = evaluation({ keyed: false, date: '2026-12-02', num: '002', score: '4.0/5', notes: 'Applied 2026-12-02' });
      applied.tsv = ['num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes',
        `002\t2026-12-02\tAcme\tSolutions Architect\tApplied\t4.0/5\t\u274c\t[002](reports/${applied.file})\tApplied 2026-12-02`, ''].join('\n');
      const groups = mergeOrder === 'keyed first' ? [[keyed], [applied]] : [[applied], [keyed]];
      await mergeAll(env, groups);
      const rows = rowsOf(env.tracker);
      assert.equal(rows.length, 1, `one row expected:\n${rows.join('\n')}`);
      const c = cellsOf(rows[0]);
      assert.equal(c[6], 'Applied', `the carried status is on the row: ${rows[0]}`);
      assert.equal(c[2], '2026-12-23', `the newer evaluation date is kept: ${rows[0]}`);
      assert.ok(c[9].includes('Applied 2026-12-02'), `the application-date marker is on the row: ${rows[0]}`);
      const resolved = resolveAppliedDate({ notes: c[9], date: c[2], status: c[6] });
      assert.equal(resolved.appliedDate, '2026-12-02', `the follow-up clock uses the application date: ${rows[0]}`);
      assert.equal(resolved.appDateSource, 'notes', `the application date comes from notes: ${rows[0]}`);
    } finally {
      rmSync(env.root, { recursive: true, force: true });
    }
  });
}
"""
ts = ts.rstrip() + '\n' + extra
t.write_text(ts, encoding='utf-8')
print('patched ok')
