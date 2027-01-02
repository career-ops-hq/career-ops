import { readFileSync, writeFileSync } from 'node:fs';

function replaceOnce(path, label, before, after) {
  const text = readFileSync(path, 'utf8');
  const first = text.indexOf(before);
  if (first < 0) throw new Error(`anchor not found: ${label}`);
  if (text.indexOf(before, first + 1) >= 0) throw new Error(`anchor not unique: ${label}`);
  writeFileSync(path, text.slice(0, first) + after + text.slice(first + before.length));
  process.stdout.write(`patched: ${label}\n`);
}

const MT = 'merge-tracker.mjs';

replaceOnce(MT, 'stopped-guard',
`            // A terminal row or a terminal addition is a recorded decision, not
            // a placeholder: a date difference must not let a keyed evaluation
            // claim a stopped row or bury an older keyless SKIP inside a newer
            // keyed row. Keep the pair apart in either merge order.
            if (isStoppedRow(cand) || isStoppedRow(addition)) return true;`,
`            // A terminal row or a terminal addition is a recorded decision, not
            // a placeholder: a date difference must not let a keyed evaluation
            // claim a stopped row or bury an older keyless SKIP inside a newer
            // keyed row. A pair naming the same posting (same requisition
            // number or JD reference) still follows the one-way guard: a newer
            // keyed evaluation may update the stopped keyless row, whose status
            // the update keeps; a keyless stop is never folded into a keyed
            // Evaluated row.
            if (isStoppedRow(cand) || isStoppedRow(addition)) {
              const samePostingIdentity = Boolean(
                (additionReqForGuard && additionReqForGuard === candReqNum)
                || (additionJdRef && additionJdRef === candJdRef));
              const keyedNewer = !candHasUrl && addHasUrl && addDay > rowDay;
              if (keyedNewer && (samePostingIdentity || COLMAP.url == null)) return false;
              return true;
            }`);

replaceOnce(MT, 'remember-notes',
`                const remember = (parsed) => {
                  if (!parsed) return;
                  const num = extractReportNum(parsed.report, parsed.notes);`,
`                const remember = (parsed) => {
                  if (!parsed) return;
                  // buildRow writes Notes through cell(), which rewrites a literal
                  // pipe to ' / ' and folds newlines and control characters; the
                  // archived TSV keeps the raw spelling, so normalize it the same
                  // way before any provenance comparison reads it.
                  parsed = { ...parsed, notes: cell(parsed.notes) };
                  const num = extractReportNum(parsed.report, parsed.notes);`);

replaceOnce(MT, 'sameNotesText',
`              const sameNotesText = (a, b) => {
                const fold = (v) => String(v ?? '').replace(/\\s+/g, ' ').trim().replace(/\\.+$/, '').trim();
                return fold(a) === fold(b);
              };`,
`              const sameNotesText = (a, b) => {
                const fold = (v) => cell(v).replace(/\\s+/g, ' ').replace(/\\.+$/, '').trim();
                return fold(a) === fold(b);
              };`);

replaceOnce(MT, 'original-notes',
`                const original = String(archived.notes ?? '').trim();`,
`                const original = cell(archived.notes);`);

replaceOnce(MT, 'reconcile-stopped-survivor',
`          if (addUrl && dupReason === 'url'
              && ISO_DAY_RE.test(additionDay) && ISO_DAY_RE.test(rowDay) && additionDay > rowDay) {`,
`          if (addUrl && dupReason === 'url'
              && !isStoppedRow(duplicate)
              && ISO_DAY_RE.test(additionDay) && ISO_DAY_RE.test(rowDay) && additionDay > rowDay) {`);

const TESTS = 'tests/merge-tracker-url-order.test.mjs';
let testsText = readFileSync(TESTS, 'utf8');
if (!testsText.includes('a newer keyed evaluation with the same Req')) {
  testsText = testsText.replace(/\s*$/, '\n') + '\n' + readFileSync('pally-tmp-10722e-tests.txt', 'utf8');
  writeFileSync(TESTS, testsText);
  process.stdout.write('tests appended\n');
}
