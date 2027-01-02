/**
 * tracker-links.mjs — Shared report-link normalization for the tracker.
 *
 * Markdown links resolve relative to the file that contains them, so a report
 * link in applications.md must be relative to wherever that tracker file lives:
 * `../reports/...` when the tracker is at `data/applications.md`, or
 * `reports/...` when it sits at the repo root.
 *
 * Report files canonically live in `<repoRoot>/reports/`, so we resolve the
 * incoming link to that absolute location regardless of how it was written
 * (root-relative `reports/...` per the TSV convention, or an already-normalized
 * `../reports/...`) and recompute the path with path.relative. Idempotent:
 * re-running never double-prefixes a link. See issue #760.
 */

import { join, relative, sep } from 'path';

/**
 * Rewrite every report link in a string so its path is relative to trackerDir.
 *
 * @param {string} reportField  Text containing one or more `[label](path)` links.
 * @param {string} trackerDir   Absolute dir of the tracker file (dirname of applications.md).
 * @param {string} repoRoot     Absolute repo root where `reports/` lives.
 * @returns {string} The same text with report links normalized.
 */
export function normalizeReportLink(reportField, trackerDir, repoRoot) {
  const text = String(reportField ?? '');
  let out = '';
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf('](', i);
    if (open === -1) {
      out += text.slice(i);
      break;
    }
    // A report filename can carry parentheses of its own, so scan to the
    // matching ')' rather than a fixed nesting depth. Stop at a table cell
    // boundary: whole rows reach this function, and a stray ')' in a later
    // cell must not close an opener in this one.
    let depth = 1;
    let j = open + 2;
    while (j < text.length && depth > 0 && text[j] !== '|') {
      if (text[j] === '(') depth++;
      else if (text[j] === ')') depth--;
      j++;
    }
    if (depth !== 0) {
      // Unclosed: keep the "](" as literal text and resume after it, so a
      // later well-formed report link in the same cell is still normalized
      // instead of being left behind with the malformed opener.
      out += text.slice(i, open + 2);
      i = open + 2;
      continue;
    }
    const linkPath = text.slice(open + 2, j - 1);
    out += text.slice(i, open + 2);
    const m = linkPath.match(/^(?:\.\.\/)*(reports\/.+)$/);
    // A `..` segment INSIDE the captured path is not a report path. `join()`
    // resolves it, so `reports/../../secret.md` would be rewritten into
    // `../../secret.md` -- a working link out of the tracker's folder, produced
    // by the very function whose contract is "inside reports/". Leave the cell
    // exactly as written instead: the text is the user's, and rewriting it is
    // what turns a mistyped path into an escape every reader then has to defend
    // against on its own.
    if (!m || m[1].split('/').includes('..')) {
      out += linkPath; // not a report path — leave untouched
    } else {
      const reportAbs = join(repoRoot, m[1]);
      out += relative(trackerDir, reportAbs).split(sep).join('/');
    }
    out += ')';
    i = j;
  }
  return out;
}
