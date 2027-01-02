#!/usr/bin/env node
/**
 * merge-tracker.mjs — Merge batch tracker additions into applications.md
 *
 * Handles multiple TSV formats:
 * - Headed (preferred): a first row of column LABELS, then one data row. Column
 *   order is then irrelevant — fields resolve by name through the same alias
 *   table as the tracker itself (#3517).
 * - 9-col headerless: num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport\tnotes
 * - 8-col headerless: num\tdate\tcompany\trole\tstatus\tscore\tpdf\treport (no notes)
 * - Pipe-delimited (markdown table row): | col | col | ... |
 *
 * Dedup: company normalized + role fuzzy match + report number match
 * A duplicate is updated in place by a re-evaluation, higher or lower score.
 * An addition the row already holds, or one older than the row's evaluation,
 * leaves the row's score, date and report as they are.
 * Validates status against states.yml (rejects non-canonical, logs warning)
 *
 * Run: node merge-tracker.mjs [--dry-run] [--verify]
 *
 * Migrations (one-off, idempotent, all support --dry-run):
 *   --migrate        report links → relative to the tracker file (#760)
 *   --migrate-via    insert a Via column after Company (#1596)
 *   --migrate-urls   render the URL column as markdown links (#3516)
 *   --backfill-urls  fill empty URL cells from each row's linked report
 */

import { copyFileSync, constants as fsConstants, linkSync, lstatSync, readFileSync, readdirSync, mkdirSync, existsSync, unlinkSync, writeFileSync } from 'fs';
import { join, basename, dirname, resolve } from 'path';
import { fileURLToPath } from 'url';
import { execFileSync } from 'child_process';
import { normalizeReportLink as normalizeLink } from './tracker-links.mjs';
import { getCareerOpsRoot, resolveBatchStatePaths, resolveTrackerPathForWrite, canonicalizeTrackerPath } from './path-resolver.mjs';
import { renameSyncWithRetry } from './lib/rename-retry.mjs';
import { roleFuzzyMatch, senioritiesAgree } from './role-matcher.mjs';
import { parsePdfIndex, livePdfIndex, normNum } from './find.mjs';
import { LEGACY_COLMAP, TSV_REQUIRED_FIELDS, detectColumns, isHeaderRow, isUnsetUrlCell, resolveScoreStatus, looksLikeTsvHeaderRow, resolveTsvColumns, looksLikeScoreCell, parseScore, normalizeVia, normalizeTextKey, SEPARATOR_ROW_RE, extractReqNumber, sharedPostingId, REQ_NUMBER_RE, extractCellUrl, parseMarkdownLinks, soleMarkdownLink, unwrapReportUrlToken, extractTrackerReportLinks, NEW_TRACKER_CONTENT, parseTrackerRow, splitTrackerCells, trackerRowSeparator } from './tracker-parse.mjs';
// The ATS vendor table shared with analyze-patterns.mjs and the scanners, so
// the URL cell's label and the per-vendor analysis name a board identically.
import { atsVendorOf } from './ats-vendor.mjs';
import { resolveTrackerPath, resolveWorkspaceRoot, resolvePdfIndexPath, trackerLockDirFor, acquireTrackerLock, readUserText, writeFileAtomic, backupFileAtomically, normalizeCompany, companiesMatchIgnoringCorporateForm, cell, loadCanonicalStates, findDeadReportLink, rebuildRow, trackerLinkDirsFor, reportLinkPath, containedReportFile, reportUrlToken, resolveCanonicalStateId, stripStatusDecoration } from './tracker-utils.mjs';
// Canonical posting-URL key and URL comparison, shared with the other tracker
// scripts and scan.mjs so the definitions cannot drift apart.
import { normalizeUrl, isLossyPostingKey, fragmentRouteKey, isAggregatorUrl, aggregatorDomain, aggregatorPostingId, postingUrlRelation } from './url-key.mjs';
// The tracker's folder as its workspace has it: the base of a report link.
import { trackerDirInWorkspace } from './tracker-utils.mjs';
import { validateFlags } from './lib/cli-flags.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { loadMachineSummary } from './lib/machine-summary.mjs';
import { namesDifferentCities, trackerRowLocation } from './lib/location-normalize.mjs';
import { syncTrackerPdfFlags } from './sync-pdf-flags.mjs';
import { withPipelineLock } from './pipeline-lock.mjs';
import { occupiedTrackerNumbersFromLedgers } from './reserve-report-num.mjs';
import { parseAppliedDate } from './followup-cadence.mjs';

/**
 * The line index a new tracker row is inserted at.
 *
 * Directly after the separator that belongs to the TRACKER header, not after the
 * first separator in the file. `applications.md` is a user-authored document, so
 * a preamble table above the applications table is legitimate, and inserting at
 * the first separator put the new row above that table's header, where no reader
 * parses it, while the run still printed "➕ Add #N" and archived the TSV.
 *
 * The index is the line AFTER the separator, because the caller inserts with
 * `splice(index, 0, ...)`, which places the row before `index`: returning the
 * separator's own index would splice the row between the header and the `|---|`
 * line and malform the table.
 *
 * @param {string[]} lines - applications.md split into lines.
 * @returns {number} Insert index, or -1 when there is no readable tracker table.
 */
export function mergeInsertIndex(lines) {
  const headerIdx = lines.findIndex((line) => isHeaderRow(line));
  if (headerIdx < 0) return -1;
  return SEPARATOR_ROW_RE.test(lines[headerIdx + 1] || '') ? headerIdx + 2 : -1;
}

const MERGE_TRACKER_USAGE = `Usage: node merge-tracker.mjs [options]

Options:
  --dry-run        Preview the merge without writing files
  --verify         Run pipeline verification after a successful merge
  --migrate        Rewrite legacy report links relative to the tracker
  --migrate-via    Add the Via column to a legacy tracker
  --migrate-urls   Render the URL column as markdown links
  --backfill-urls  Add the URL column and populate it from report metadata
  --allow-headerless  Accept legacy headerless positional TSV additions
                      (refused by default: score/status order is ambiguous)
  -h, --help       Show this help and exit`;
const MERGE_TRACKER_KNOWN_FLAGS = ['--dry-run', '--verify', '--migrate', '--migrate-via', '--migrate-urls', '--backfill-urls', '--allow-headerless', '--help', '-h'];

// applications.md is gitignored. A rewrite that changes bytes keeps the
// previous file beside it as applications.md.pre-merge.bak, so a bad merge can
// be put back. An unchanged rewrite leaves any existing backup where it is.
// Callers rebuild the file from lines split on '\n' and join with '\n'. On a
// file that uses CRLF the rewritten rows lose their CR and the file ends up
// mixed, so a row the old file did not hold takes the file's own ending: CRLF
// when CRLF lines are at least as many as bare-LF lines. A line the old file
// already held keeps its bytes, and a file with no CRLF is returned unchanged.
function matchTrackerEol(file, nextText) {
  if (!existsSync(file)) return nextText;
  const prev = readFileSync(file, 'utf-8');
  if (!prev.includes('\r\n')) return nextText;
  const prevLines = prev.split('\n');
  const crlf = prevLines.filter(l => l.endsWith('\r')).length;
  const lf = prevLines.length - 1 - crlf;
  if (crlf < lf) return nextText;
  // A last row with no line break is unterminated: once a row follows it, it
  // is an interior row and needs its CR like the rest.
  const had = new Set(prev.endsWith('\n') ? prevLines : prevLines.slice(0, -1));
  const lines = nextText.split('\n');
  return lines.map((l, i) => (i === lines.length - 1 || had.has(l) ? l : `${l.replace(/\r$/, '')}\r`)).join('\n');
}

// set-status, close-stale, followup-cadence and reserve-report-num read an
// indented row, or a row whose cells are tab-separated inside the outer pipes,
// as a live application. Every pass in this file reads a row only when the line
// starts with `|` and splits on `|`, so such a row was invisible here: a
// re-evaluation of it was added as a second row, and the sort stopped at it
// (#9269). Rewrite those rows as plain pipe rows before any pass runs, so the
// merge sees them and anything it writes back is in the canonical shape. The
// header and separator rows get the same treatment, so later passes, which
// detect columns without the legacy options, still find a custom header. Rows
// that are already plain are returned untouched, byte for byte.
function canonicalizeLegacyTrackerRows(lines) {
  const options = { allowTabs: true, allowIndentation: true };
  const colmap = detectColumns(lines, options) || LEGACY_COLMAP;
  const isHeader = (line) => !!line && !!detectColumns([line.replace(/\r$/, '')], options);
  return lines.map((line, i) => {
    const eol = line.endsWith('\r') ? '\r' : '';
    const body = eol ? line.slice(0, -1) : line;
    if (body.startsWith('|') && trackerRowSeparator(body) === '|') return line;
    const row = body.trimStart();
    const closed = row.trimEnd().endsWith('|');
    const cells = splitTrackerCells(row).map(c => c.trim());
    const inner = cells.slice(1, closed ? -1 : undefined);
    // Only the separator under a tracker header: an indented separator of some
    // other table stays as it is, so the sort still finds the tracker's own.
    const isSeparator = row.startsWith('|') && inner.length > 0 && inner.every(c => /^:?-+:?$/.test(c))
      && isHeader(lines[i - 1]);
    if (!parseTrackerRow(body, colmap, options) && !detectColumns([body], options) && !isSeparator) return line;
    return `|${inner.map(c => (c ? ` ${c} ` : ' ')).join('|')}${closed ? '|' : ''}${eol}`;
  });
}

function writeTrackerReplacing(file, nextText) {
  nextText = matchTrackerEol(file, nextText);
  if (existsSync(file) && readFileSync(file, 'utf-8') !== nextText) {
    backupFileAtomically(file, '.pre-merge.bak');
  }
  writeFileAtomic(file, nextText);
}

function fileIdentity(file) {
  const stats = lstatSync(file, { bigint: true });
  return { dev: stats.dev, ino: stats.ino, isLink: stats.isSymbolicLink() };
}

/**
 * Where an applied addition goes in merged/: its own name, or `<name>.2.tsv` and
 * up when that name holds the addition of another report. Batch workers name the
 * file after the offer id, and ids repeat with a new batch-input.tsv.
 */
function archivePathFor(mergedDir, file, content, reportCell) {
  // The shared link parser: a report name may hold balanced parentheses.
  const report = (text) => parseMarkdownLinks(reportCell(text) ?? '')
    .map((link) => /(?:^|\/)reports\/(.+)$/.exec(String(link.target).replace(/^<|>$/g, ''))?.[1]).find(Boolean) ?? null;
  const incoming = report(content);
  const taken = (path) => {
    // A link, or an archived file with no report, is replaced as before. An
    // addition with no report (a SKIP row) does not replace one that has one.
    if (!existsSync(path) || fileIdentity(path).isLink) return false;
    const held = report(readFileSync(path, 'utf-8'));
    return held !== null && held !== incoming;
  };
  const stem = basename(file, '.tsv');
  // The slot that already holds this report wins, wherever it sits.
  const slots = existsSync(mergedDir) ? readdirSync(mergedDir).filter((name) => name === file
    || (name.startsWith(`${stem}.`) && /^\d+\.tsv$/.test(name.slice(stem.length + 1)))) : [];
  const same = incoming && slots.map((name) => join(mergedDir, name))
    .find((slot) => !fileIdentity(slot).isLink && report(readFileSync(slot, 'utf-8')) === incoming);
  if (same) return same;
  let path = join(mergedDir, file);
  for (let n = 2; taken(path); n++) path = join(mergedDir, `${stem}.${n}.tsv`);
  return path;
}

// Give `from` the name `to` as well, never replacing a file that is already there.
// False when there was one.
function putBackUnlessNewer(from, to) {
  try {
    try {
      linkSync(from, to);
    } catch (err) {
      if (err.code === 'EEXIST') throw err;
      // No hard links here (exFAT, some network drives).
      copyFileSync(from, to, fsConstants.COPYFILE_EXCL);
    }
    return true;
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    return false;
  }
}

// Executable hooks live beside this script even when user data is redirected
// through CAREER_OPS_ROOT / CAREER_OPS_DATA_DIR / .career-ops-data.
const CAREER_OPS_CODE_ROOT = dirname(fileURLToPath(import.meta.url));

// The offer rows of every batch-state.tsv in `paths`; a missing file has none.
function* batchStateRows(paths) {
  for (const path of paths) {
    if (!existsSync(path)) continue;
    for (const line of readFileSync(path, 'utf-8').split(/\r?\n/)) {
      if (!line.trim() || line.startsWith('id\t')) continue;
      const cols = line.split('\t');
      if (cols.length < 6) continue;
      yield { id: cols[0], status: cols[2], reportNum: cols[5] };
    }
  }
}

// Cross-check against batch-state.tsv (found 2026-07-30): a worker can write
// a well-formed tracker TSV even when its own JSON result said "failed" --
// e.g. two workers that fabricated a placeholder score (0.0/5, "Suspicious")
// for a posting they never actually read, after being unable to extract the
// JD. batch-runner.sh's JSON-status detection is the authority on whether an
// offer really succeeded; a TSV whose report number maps to a "failed" row
// there is fabricated evidence, not just cosmetically ambiguous like the
// score/status column-swap check below -- it must never merge, however
// well-formed the TSV itself looks in isolation.
function reportNumbersWithStatus(paths, wanted) {
  const nums = new Set();
  for (const { status, reportNum } of batchStateRows(paths)) {
    if (status === wanted && reportNum && reportNum !== '-') {
      // Digits only, positive, safe: parseInt would accept "12abc" and
      // 9007199254740992, and an unsafe number in the occupied set makes
      // reserveReportNumbers throw "No safe report-number range remains".
      const n = /^\d+$/.test(reportNum) ? Number(reportNum) : NaN;
      if (Number.isSafeInteger(n) && n > 0) nums.add(n);
    }
  }
  return nums;
}
function loadFailedReportNumbers(paths) {
  return reportNumbersWithStatus(paths, 'failed');
}
// The offers whose every state row has one of `statuses`. A batch worker names
// its TSV after the offer's id, which ties a row to its offer when the row links
// no report: a worker that skips a posting for a hard rule writes no report.
function offerIdsWithOnly(paths, statuses) {
  const only = new Set();
  const other = new Set();
  for (const { id, status } of batchStateRows(paths)) (statuses.includes(status) ? only : other).add(id);
  for (const id of other) only.delete(id);
  return only;
}
function loadFailedOfferIds(paths) {
  return offerIdsWithOnly(paths, ['failed']);
}

// An offer the batch runner has not finished: its worker is still running, a
// stopped run cut it off, or it waits on a rate-limit retry or a pause. The
// worker writes its TSV before the runner accepts the result, so that row must
// not merge yet. Maps each such report number to its status.
const UNFINISHED_BATCH_STATUSES = ['processing', 'rate_limited', 'paused_rate_limit'];
function loadUnfinishedReportStatus(paths) {
  const byNum = new Map();
  for (const status of UNFINISHED_BATCH_STATUSES) {
    for (const n of reportNumbersWithStatus(paths, status)) {
      if (!byNum.has(n)) byNum.set(n, status);
    }
  }
  return byNum;
}

/**
 * Pause the async merge flow for a fixed number of milliseconds.
 *
 * Used by the regression test hook (`CAREER_OPS_MERGE_HOLD_MS`), which
 * deliberately holds the first merge after it reads `applications.md` so a
 * second merge can try to enter the same critical section. (The lock retry
 * loop's own sleep lives in tracker-utils.mjs with the lock.)
 *
 * @param {number} ms - Milliseconds to wait before resolving.
 * @returns {Promise<void>} Resolves after the requested delay.
 */
// A Date cell the update path can order: the tracker writes YYYY-MM-DD.
const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

// A real calendar day, so a malformed marker like `Applied 2026-02-30` is not
// copied onto the surviving row as if it were the application date.
function isRealIsoDay(value) {
  if (!ISO_DAY_RE.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

// The `Applied YYYY-MM-DD` marker a submitted addition's Notes carry, or ''
// when none (or only an impossible date) does. parseAppliedDate() decides which
// date belongs to this row, so a sibling's cited date ("row 51 applied ...") is
// not copied over as this row's application date; a date the addition marked
// estimated keeps its `~`, so parseAppliedDate(..., { requireExactDate: true })
// still reads it as estimated downstream. followup-cadence.mjs prefers this
// marker over the row's Date cell, so carrying a status without it resets the
// follow-up clock to the surviving row's newer evaluation date.
function appliedDateMarker(notes) {
  const selected = parseAppliedDate(notes, { requireValidCalendarDate: true });
  if (!selected || !isRealIsoDay(selected)) return '';
  const exact = parseAppliedDate(notes, { requireValidCalendarDate: true, requireExactDate: true });
  return `Applied ${exact === selected ? '' : '~'}${selected}`;
}

// The end of the marker mergeNotes() writes in front of an addition's notes:
// `Re-eval {date} ({old}→{new})`, with the downgrade's superseded-report clause
// when there is one, then `: `. The date is the addition's Date cell as it
// arrived, which a headerless TSV passes through untrimmed and need not be
// ISO, so any text without parentheses or a semicolon is accepted there; the
// `(old→new)` score clause is what makes it a marker.
const REEVAL_MARKER_END_RE = /Re-eval\s[^();]*\([^()→]*→[^()]*\)(?: — Superseded report \[\d+\] \(was [^)]*\))?:\s+$/;

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ── URL cell rendering (#3516) ─────────────────────────────────────────────
//
// Pure helpers: none reads the tracker layout, so they live at module level
// and mergeTracker's buildRow / --migrate-urls call them.

/**
 * The display label for a posting URL: the ATS vendor when the host is a
 * multi-tenant board, otherwise the hostname minus `www.`.
 *
 * Delegates to ats-vendor.mjs, the vendor table analyze-patterns.mjs and the
 * scanners already share, so a board carries the same name in the tracker as
 * in the per-vendor advance-rate analysis. On a vendor board the host carries
 * no employer information (every posting lives under `jobs.ashbyhq.com`), so
 * the shorter vendor id loses nothing — the Company column already says whose
 * posting it is. On a company-hosted careers page the host IS the informative
 * part (`careers.snowflake.com`). A board the table does not know degrades to
 * its hostname, which is never wrong, only longer — and nothing downstream reads
 * the label: every consumer reads the href (extractCellUrl).
 *
 * Labels are DERIVED, never free text: a host and a vendor id contain no `|`,
 * `[` or `]`, so a label can never shift a column or break the link syntax.
 *
 * @param {string} href - An http(s) posting URL.
 * @returns {string} Label text, or '' when href is not a usable URL.
 */
function trackerUrlLabel(href) {
  return (atsVendorOf(href) ?? '').replace(/^www\./, '');
}

/** @param {string} value @returns {boolean} whether the cell already links an http(s) URL. */
function isLinkedUrlCell(value) {
  return parseMarkdownLinks(value).some(l => /^<?https?:\/\//i.test(String(l.target).trim()));
}

/**
 * Serialize a posting URL for a markdown link destination, WITHOUT changing the
 * key it produces.
 *
 * Whitespace is the hazard addressed here. A markdown destination ends at the
 * first space, so an unencoded one truncates the href on read-back — and a
 * truncated href still parses, which makes it a WRONG key rather than an
 * absent one. For most whitespace, percent-encoding is key-neutral: `new URL()`
 * encodes a space, vertical tab, form feed or Unicode space to the same bytes.
 * NOT a tab: the URL parser STRIPS ASCII tab rather than encoding it, so
 * `a\tb` keys as `ab` while `a%09b` keys as `a%09b`. That is why formatUrlCell
 * verifies the round trip instead of trusting this function — see there.
 *
 * Nothing else may be rewritten. `%7C` and a literal `|` normalize alike in the
 * query but NOT in the path, and `%28`/`%29` never normalize to `(`/`)` at all,
 * so encoding any of those would silently re-key the row. Backslash-escaping
 * them is not taken either: escapes make the stored bytes differ from the
 * href, so every reader — tracker-parse.mjs, the Go dashboard's port of it,
 * and any markdown tool a user points at the file — must undo them
 * identically to recover the key. A bare cell needs no undoing.
 * A href carrying those characters is written BARE instead — see
 * isLinkableDestination.
 *
 * @param {string} href
 * @returns {string} The same URL, safe to sit between `](` and `)`.
 */
function urlForCellDestination(href) {
  return href.replace(/\s/g, (ch) => encodeURIComponent(ch));
}

/**
 * Whether a href survives a markdown link destination byte for byte.
 *
 * Both readers find the destination's end by matching parentheses, so an
 * UNMATCHED one silently changes what comes back:
 *
 *   https://x.com/a)b  →  [x.com](https://x.com/a)b)  →  reads https://x.com/a
 *   https://x.com/a(b  →  [x.com](https://x.com/a(b)  →  reads nothing at all
 *
 * The first is the dangerous one — a shorter, still-parseable key for a broader
 * path — and the second drops the row to fuzzy matching. BALANCED parens are
 * fine and stay linked; Workday-style slugs carry them routinely.
 *
 * A backslash is excluded for a different reason: both readers undo the
 * escapes `\(`, `\)`, `\\`, `\<`, `\>` inside a destination, so a href that
 * genuinely contains one of those sequences would come back altered — a
 * changed key. Excluding every backslash is the simple superset of that.
 *
 * @param {string} href
 * @returns {boolean}
 */
function isLinkableDestination(href) {
  if (href.includes('\\')) return false;
  let depth = 0;
  for (const ch of href) {
    if (ch === '(') depth++;
    else if (ch === ')' && depth-- === 0) return false;
  }
  return depth === 0;
}

/**
 * The `local:jds/…` reference a pasted job description's report leaves in
 * Notes (`; JD: local:jds/{file}.md`, written by web/src/lib/report-persist.mjs),
 * or null when there is none.
 *
 * @param {string} notes
 * @returns {string|null}
 */
function jdReferenceNote(notes) {
  // The name ends in .md or .txt. A period after it is mergeNotes() closing the
  // clause (`JD: local:jds/a.md. Re-eval …`), not part of the name.
  const m = String(notes ?? '').match(/(?:^|[;\s])JD:\s*(local:jds\/[^\s;|]+?\.(?:md|txt))(?=\.?(?:[\s;|]|$))/);
  return m ? m[1] : null;
}

/**
 * Render the tracker's URL cell (#3516).
 *
 * merge-tracker is the ONLY writer of this form. The TSV additions it reads
 * keep carrying a raw URL in their `url` field, and the first-party web writes
 * those TSVs — so the link stops at the tracker file and the TSV contract is
 * unchanged.
 *
 * The href is never altered, only wrapped: it is the dedup key, and a writer
 * that rewrote it would re-key the table.
 *
 * A URL containing a literal `|` is written BARE, through the same cell()
 * sanitization every other column uses, and is not linked. A pipe cannot live
 * in this table under any spelling — readers split rows on it, and `\|` splits
 * too (see tracker-utils.mjs cell()) — so cell() rewrites it to ` / ` and the
 * key is lost either way. That loss predates this change and is not made worse
 * here; putting the rewritten value in a link destination WOULD make it worse,
 * because the reader then truncates at the injected space and produces a
 * shorter, still-parseable key for a different posting scope.
 *
 * @param {*} raw - The row's URL value (an href, a bare URL, or a whole cell).
 * @param {string} [previousCell] - The cell being rebuilt, when there is one.
 *   A rebuild that does not change the posting keeps its cell verbatim, so a
 *   label a user hand-wrote survives PDF sync, re-evaluation and backfill.
 * @returns {string} The cell text to write.
 */
function formatUrlCell(raw, previousCell = '') {
  // Read the value BEFORE cell() sanitization: cell() rewrites `|` to ` / `,
  // and a link destination built from that is truncated on read-back. The
  // sanitized form is still what gets WRITTEN on every path that does not
  // produce a link.
  const rawValue = String(raw ?? '').replace(/[\r\n]+/g, ' ').trim();
  const value = cell(rawValue);
  if (!value) return '';
  const href = extractCellUrl(rawValue);

  // Anything that is not a usable posting URL — empty, `N/A`, `—`, a
  // `local:jds/…` reference — is written verbatim. normalizeUrl() already reads
  // all of these as "no key"; wrapping one in link syntax would only hide that.
  if (!normalizeUrl(href)) return value;

  // The pipe rule comes BEFORE the already-linked passthrough, not after it.
  // An incoming value can arrive already linked — a headed TSV whose `url`
  // column carries `[Jobs](https://…?team=eng|ml)` — and `value` is that cell
  // with cell() having rewritten the pipe INSIDE the destination. Returning it
  // would write malformed markdown whose href truncates at the injected space,
  // which is the exact failure the pipe rule exists to prevent. cell(href)
  // instead, so a pipe-bearing URL lands as a bare cell whichever form it
  // arrived in. The label is lost with it; there is no cell that can hold both.
  if (href.includes('|')) return cell(href);

  // Same rule, different container: a href that cannot survive a markdown
  // destination unchanged is written bare rather than linked. Bare costs only
  // the readability this change is for; a lossy link costs the key.
  if (!isLinkableDestination(href)) return cell(href);

  // An incoming value that is already a link keeps its label: a hand-written
  // one survives every rebuild.
  if (isLinkedUrlCell(value)) return value;

  const destination = urlForCellDestination(href);
  const previous = String(previousCell ?? '').trim();
  // Compare NORMALIZED identities, not literal strings. Pass 0 matches a
  // re-evaluation on the normalized key, so the incoming URL routinely differs
  // from the stored one by a tracking param, a trailing slash, http-vs-https or
  // host case — the same posting by the tracker's own definition. A literal
  // comparison called that a new posting and discarded the user's label, and
  // churned the stored href between equivalent spellings for no reason.
  if (previous && isLinkedUrlCell(previous)
      && normalizeUrl(extractCellUrl(previous)) === normalizeUrl(href)) return previous;

  const label = trackerUrlLabel(href);
  const rendered = label ? `[${label}](${destination})` : destination;
  // Post-condition, not reasoning. Every rule above argues that the rendered
  // cell reads back to the same key, and one of those arguments was wrong: a
  // tab is stripped by URL parsing, not encoded, so `%09` silently re-keyed the
  // row (#3854 review). Read the cell back through the real extractor and
  // require the identical normalized key; anything that fails is written bare,
  // which reads back verbatim. This holds for cases nobody has thought of yet.
  if (normalizeUrl(extractCellUrl(rendered)) !== normalizeUrl(href)) return cell(href);
  return rendered;
}

/**
 * Merge pending tracker additions into one tracker, or run one of the
 * migrations, against the paths given — never against ones read from the
 * environment.
 *
 * Every path used to be a module-scope constant read from `process.env`, which
 * is the right shape for one CLI invocation and the wrong one for anything that
 * imports the module: Node caches an ES module after its first import, so a
 * second caller in the same process silently got the first caller's paths
 * (#3506 is that bug in tracker.mjs). It also meant the only way to exercise a
 * merge was a fresh node process per case, which is most of what made
 * tracker-columns-tests 75 cold starts (#4758). The CLI branch at the bottom of
 * this file is now the one place that reads the environment; it resolves these
 * options and calls this function.
 *
 * Output goes to `logger` (any object with log/warn/error), so a caller can
 * capture exactly what the CLI would have printed. Child processes (the PDF
 * flag sync and `--verify`) still write to the real stdio.
 *
 * @param {object} options
 * @param {string} options.appsFile - Tracker to merge into (canonical path, see resolveTrackerPath).
 * @param {string} [options.dataRoot] - Data root; defaults to the tracker's workspace root.
 * @param {string[]} [options.trackerLinkDirs] - Directories the missing-report
 *   check resolves report links from; defaults to the tracker's own directory.
 *   The CLI passes trackerLinkDirsFor(), which adds a symlinked tracker's own
 *   folder (#5374); when the merge creates the tracker, it passes the new
 *   tracker's folder, both as written and with symlinks resolved.
 * @param {string} [options.additionsDir] - Pending TSVs; defaults to `<dataRoot>/batch/tracker-additions`.
 * @param {string} [options.batchStateFile] - The one batch-state.tsv to read; defaults to every file
 *   resolveBatchStatePaths(dataRoot) names: the checkout's, where batch-runner.sh writes it, and the data root's.
 * @param {string} [options.pdfIndexFile] - PDF manifest; defaults to `<workspace>/data/pdf-index.tsv`.
 * @param {string} [options.lockDir] - Tracker lock directory; defaults to trackerLockDirFor(appsFile).
 * @param {{timeoutMs?: number, retryMs?: number, staleMs?: number}} [options.lock] - Lock timing.
 * @param {{dryRun?: boolean, verify?: boolean, migrate?: boolean, migrateVia?: boolean, migrateUrls?: boolean, backfillUrls?: boolean}} [options.flags]
 * @param {number} [options.holdMs=0] - Test hook: hold the lock this long after reading the tracker.
 * @param {boolean} [options.readyIpc=false] - Test hook: tell the IPC parent once the tracker is read.
 * @param {object} [options.childEnv] - Env for the `--verify` child process.
 *   Defaults to this process's env pointed at `appsFile` and `pdfIndexFile`, so
 *   it never checks a different tracker than the one just merged.
 * @param {{log: Function, warn: Function, error: Function}} [options.logger=console]
 * @returns {Promise<number>} The exit code the CLI exits with.
 */
export async function mergeTracker(options = {}) {
  const { appsFile, flags = {}, logger = globalThis.console } = options;
  if (!appsFile) throw new TypeError('mergeTracker: options.appsFile is required');
  // Shadows the global for the rest of this function, so every message below
  // — including the helpers' — reaches the caller's logger unchanged.
  const console = logger;

  const APPS_FILE = appsFile;
  const DATA_ROOT = options.dataRoot ?? resolveWorkspaceRoot(APPS_FILE);
  const TRACKER_DIR = dirname(APPS_FILE);
  const TRACKER_LINK_DIRS = options.trackerLinkDirs ?? [TRACKER_DIR];
  const ADDITIONS_DIR = options.additionsDir ?? join(DATA_ROOT, 'batch/tracker-additions');
  const MERGED_DIR = join(ADDITIONS_DIR, 'merged');
  const BATCH_STATE_FILES = options.batchStateFile ? [options.batchStateFile] : resolveBatchStatePaths(DATA_ROOT);
  const FAILED_REPORT_NUMBERS = loadFailedReportNumbers(BATCH_STATE_FILES);
  const FAILED_OFFER_IDS = loadFailedOfferIds(BATCH_STATE_FILES);
  // Read only to explain a skip, never to lift one. Before #4391, a failed
  // worker's released number could be handed to the next offer, so one number
  // carries both a "failed" and a "completed" row. The guard still has to hold
  // there (the failed worker may have written a TSV under that number too), but
  // the warning can say what the user is most likely looking at (#4505).
  const COMPLETED_REPORT_NUMBERS = reportNumbersWithStatus(BATCH_STATE_FILES, 'completed');
  const UNFINISHED_REPORT_STATUS = loadUnfinishedReportStatus(BATCH_STATE_FILES);
  const UNFINISHED_OFFER_IDS = offerIdsWithOnly(BATCH_STATE_FILES, UNFINISHED_BATCH_STATUSES);
  const DRY_RUN = Boolean(flags.dryRun);
  const VERIFY = Boolean(flags.verify);
  const MIGRATE = Boolean(flags.migrate);
  const MIGRATE_VIA = Boolean(flags.migrateVia);
  const MIGRATE_URLS = Boolean(flags.migrateUrls);
  const BACKFILL_URLS = Boolean(flags.backfillUrls);
  const MERGE_HOLD_MS = options.holdMs || 0;
  const MERGE_READY_IPC = Boolean(options.readyIpc);
  const ALLOW_HEADERLESS = Boolean(flags.allowHeaderless);
  const csvImport = options.csvImport === true;

  const TRACKER_LOCK_DIR = options.lockDir ?? trackerLockDirFor(APPS_FILE);

  // The reports/ dir sits at the repo root, which is the tracker's parent in the
  // data/ layout (data/applications.md) and the tracker's own dir at root layout.
  // Shared with sync-pdf-flags.mjs so the two agree on where a workspace's
  // siblings live — they disagreed before #2471.
  const REPORTS_ROOT = resolveWorkspaceRoot(APPS_FILE);
  // The folder report links are written relative to. Not TRACKER_DIR: in a
  // linked data/ that is the real folder, somewhere else than REPORTS_ROOT.
  const LINK_BASE_DIR = trackerDirInWorkspace(APPS_FILE);
  const PDF_INDEX_FILE = options.pdfIndexFile ?? join(REPORTS_ROOT, 'data', 'pdf-index.tsv');
  const CHILD_ENV = options.childEnv
    ?? { ...process.env, CAREER_OPS_TRACKER: APPS_FILE, CAREER_OPS_PDF_INDEX: PDF_INDEX_FILE };

  /**
   * Normalize report links before writing them into the tracker file.
   *
   * TSV additions use root-relative report links so they are easy for agents to
   * generate. The tracker may live either at `data/applications.md` or at the
   * repository root, so this wrapper binds the correct tracker and reports
   * directories before delegating to the shared link normalizer.
   *
   * @param {string} reportField - Raw report cell from a TSV addition.
   * @returns {string} Markdown report link relative to the tracker file.
   */
  const normalizeReportLink = (reportField) => normalizeLink(reportField, LINK_BASE_DIR, REPORTS_ROOT);

  // Ensure required directories exist (fresh setup)
  mkdirSync(join(DATA_ROOT, 'data'), { recursive: true });
  mkdirSync(ADDITIONS_DIR, { recursive: true });
  // Canonical states — loaded from templates/states.yml, the single source of truth.
  // Adding a state or alias there is all that is needed; no code change required here.
  const _CODE_ROOT = dirname(fileURLToPath(import.meta.url));
  const _STATES_FILE = existsSync(join(_CODE_ROOT, 'templates/states.yml'))
    ? join(_CODE_ROOT, 'templates/states.yml')
    : join(_CODE_ROOT, 'states.yml');
  // A missing or unreadable states file is a broken install, not a reason to abort
  // the merge on a raw ENOENT. Say so once, then merge each status as written.
  // When the state list did load, an unknown status is refused, not stored as Evaluated.
  let _canonicalStates = [];
  try {
    _canonicalStates = loadCanonicalStates(_STATES_FILE);
  } catch (err) {
    console.warn(`⚠️  Cannot read canonical states (${err.message}): statuses are merged as written. Restore templates/states.yml, then run node normalize-statuses.mjs`);
  }
  const _aliasMap = Object.fromEntries(
    _canonicalStates.flatMap(s => s.aliases.map(a => [a.toLowerCase(), s.label]))
  );
  // Applied and everything after it in the funnel. Rejected, Discarded, and
  // SKIP are not in this set: this guard is about a posting already submitted.
  const SUBMITTED_STATUS_IDS = new Set(['applied', 'responded', 'assessment', 'interview', 'offer', 'hired']);
  const submittedStatus = (status) => {
    // No states file: resolveCanonicalStateId cannot name an id, so every
    // status would look unsubmitted and an Applied row could be retargeted.
    // These English labels are still readable on the row. Aliases need the file.
    if (!_canonicalStates.length) {
      return SUBMITTED_STATUS_IDS.has(stripStatusDecoration(status).toLowerCase());
    }
    const id = resolveCanonicalStateId(status, _canonicalStates);
    return id !== null && SUBMITTED_STATUS_IDS.has(id);
  };

  /**
   * Convert raw addition status text into one canonical tracker state.
   *
   * Batch workers and older tracker additions may emit Spanish labels, bold
   * Markdown, legacy date suffixes, or repost markers. The merge script normalizes
   * all of those variants here so applications.md keeps the states defined by
   * templates/states.yml.
   *
   * @param {string} status - Raw status string from a TSV or pipe-delimited row.
   * @returns {string|null} Canonical tracker status, or null when the list is
   *   loaded and this text is not on it. Callers leave that addition pending.
   */
  function validateStatus(status) {
    const clean = status.replace(/\*\*/g, '').replace(/\s+\d{4}-\d{2}-\d{2}.*$/, '').trim();
    const lower = clean.toLowerCase();

    // Label match (case-insensitive)
    for (const s of _canonicalStates) {
      if (s.label.toLowerCase() === lower) return s.label;
    }

    // Alias match
    if (_aliasMap[lower]) return _aliasMap[lower];

    // DUPLICADO/Repost → Discarded
    if (/^(duplicado|dup|repost(?:ed)?(?![\p{L}\p{M}\p{N}_]))/iu.test(lower)) return 'Discarded';

    // No states loaded (see above): keep the row's own status rather than record
    // an "Evaluated" it never claimed.
    if (!_canonicalStates.length && clean) return clean;

    // A dash is the Discarded sentinel. states.yml does not list it, and it is
    // also the empty score. An unknown word such as "Phone screen" still
    // stays pending.
    if (clean === '—' || clean === '–' || clean === '-') return 'Discarded';

    return null;
  }

  function refuseUnknownStatus(filename, status) {
    console.warn(`⚠️  Skipping ${filename}: status "${status}" is not a tracker state. The addition was left pending.`);
    return null;
  }

  // normalizeVia (Unicode-aware Via/agency key, #1596/#1603) lives in
  // tracker-parse.mjs so merge-tracker and analyze-patterns share ONE normalizer
  // and agency identity can't drift between scripts. (normalizeCompany lives in
  // tracker-utils.mjs since #1460 so every tracker writer shares one company key.)

  /**
   * Extract the bracketed report number from a Markdown report link.
   *
   * Report-number equality is an exact duplicate signal, but only after company
   * equality is confirmed by the caller. This helper reads links such as
   * `[123](../reports/123-company-role-date.md)` and returns the numeric id.
   *
   * Layouts whose header has no dedicated Report column (e.g. a customized
   * `… | Materials | Apply Link | Follow-up | Notes` shape) embed the link in
   * Notes prose instead (see buildRow), so the Notes cell is scanned as a
   * fallback — scoped to links that point into reports/ so a job-posting URL in
   * the same prose can't match.
   *
   * @param {string} reportStr - Raw report cell from applications.md or TSV input.
   * @param {string} [notesStr] - Notes cell, scanned when the report cell has none.
   * @returns {number|null} Parsed report number, or null when absent.
   */
  function extractReportNum(reportStr, notesStr = '') {
    const m = String(reportStr ?? '').match(/\[(\d+)\]/);
    if (m) return parseInt(m[1]);
    // The active report can follow earlier references retained in Notes.
    const active = extractTrackerReportLinks(markedNotesReportField(notesStr))[0];
    if (active) return active.target;
    const n = String(notesStr ?? '').match(/\[(\d+)\]\([^)]*reports\/[^)]+\)/);
    return n ? parseInt(n[1]) : null;
  }

  /**
   * Derive a posting URL from a row's linked report (`**URL:**` header).
   *
   * ONE derivation shared by the merge loop and --backfill-urls. The key has to be
   * written on the way IN, not only by a migration: the documented TSV is nine
   * columns with the URL optional, so a row added through the normal batch flow
   * carries no URL of its own and Pass 0 would have nothing to match until a human
   * remembered to run the backfill. A dedup key that only exists after a manual
   * step is a dedup key that is usually absent.
   *
   * @param {string} reportField - Report cell, e.g. `[42](reports/042-acme.md)`.
   * @returns {{url: string, reason: 'ok'|'no-report'|'no-url'}} The URL plus why
   *   it is empty, so the backfill can report the two cases separately.
   */
  /**
   * The absolute path a report cell's link names under REPORTS_ROOT, without
   * touching the filesystem: null when there is no link or the spelling escapes
   * REPORTS_ROOT.
   *
   * Deliberately the lexical half (reportLinkPath), not containedReportTarget():
   * every use here compares two cells by path and reads neither file, and this
   * runs once per tracker row per addition, under the lock. The canonical guard
   * is not dropped, it lives where a report is actually read —
   * resolveReportPath() below, and containedReportFile() in dedup-tracker.mjs
   * and verify-pipeline.mjs.
   *
   * @param {string} reportField - Report cell, e.g. `[42](reports/042-acme.md)`.
   * @returns {string|null}
   */
  function resolveReportTarget(reportField) {
    return reportLinkPath(reportField, REPORTS_ROOT);
  }

  /**
   * Resolve a report cell to the absolute path of the report file it links to,
   * or null when the link is missing, escapes REPORTS_ROOT, or the file doesn't
   * exist. Factored out of resolveReportUrl() so the merge loop's dedup tiers
   * can compare two report cells for literal same-file identity (#4506)
   * without also needing to read and parse the file's `**URL:**` header.
   *
   * @param {string} reportField - Report cell, e.g. `[42](reports/042-acme.md)`.
   * @returns {string|null} The resolved absolute path, or null.
   */
  function resolveReportPath(reportField) {
    return containedReportFile(reportField, REPORTS_ROOT);
  }

  function resolveReportUrl(reportField) {
    const reportPath = resolveReportPath(reportField);
    if (!reportPath) return { url: '', reason: 'no-report' };
    // The `**URL:**` reader is shared with dedup-tracker.mjs, which needs the
    // same fallback for rows with no URL cell — see reportUrlToken(). Then
    // require a real http(s) URL. `**URL:** N/A` is legitimate for
    // recruiter-sourced roles, and normalizeUrl deliberately yields no key for
    // it — writing the placeholder into the column would hand every such row
    // the same key.
    const raw = reportUrlToken(reportPath);
    return normalizeUrl(raw) ? { url: raw, reason: 'ok' } : { url: '', reason: 'no-url' };
  }

  /**
   * The work location the linked report records in its Machine Summary
   * (`posting_location`, the JD's own words), or '' when there is no report,
   * no summary, or the value is null (remote, or no location stated).
   *
   * Evaluations write this field but not the TSV `location` field, so without
   * this read a new row never carries its city, and the dashboard's LOCATION
   * column shows only the work mode.
   *
   * @param {string} reportField - Report cell, e.g. `[42](reports/042-acme.md)`.
   * @returns {string}
   */
  function reportPostingLocation(reportField) {
    const reportPath = resolveReportPath(reportField);
    if (!reportPath) return '';
    // A missing or malformed optional summary does not stop the tracker merge.
    const location = loadMachineSummary(readFileSync(reportPath, 'utf-8'))?.posting_location;
    return typeof location === 'string' ? location.trim() : '';
  }

  // A row's posting URL for the URL guards: its URL cell, else the URL its
  // report names, the same key an addition gets from its own report. The
  // default nine-column tracker has no URL cell, so without the report the
  // guards never see two same-titled postings as distinct. Each report is read
  // once per run: Pass 0 reads it for every row without a URL, the guards only
  // for rows that already match on company and title. A placeholder
  // cell is no URL: returned as one, it hid the report, so a guard saw "unknown"
  // and another requisition with the same title folded into this row.
  const reportUrls = new Map();
  function postingUrl(app) {
    if (!isUnsetUrlCell(app.url)) return app.url;
    const reportField = reportFieldForMetadata(app);
    if (!reportUrls.has(reportField)) reportUrls.set(reportField, resolveReportUrl(reportField).url);
    return reportUrls.get(reportField);
  }

  // An explicitly declared employer posting in the report's top metadata is
  // negative evidence only. An aggregator URL is not a verified alias for it,
  // but a different requisition on that SAME ATS board must not overwrite it
  // merely because the company and title match. Never scan JD prose for links.
  const declaredEmployerUrls = new Map();
  let resolvePostingApi = null;
  let workdayPostingKey = null;
  async function loadAtsIdentityParsers() {
    resolvePostingApi = (await import('./liveness-api.mjs')).resolveAtsApi;
    workdayPostingKey = (await import('./providers/workday.mjs')).workdayDedupKey;
  }
  function reportFieldForMetadata(app) {
    const direct = String(app.report ?? '').trim();
    return direct && !PLACEHOLDER_CELL.test(direct) ? direct : markedNotesReportField(app.notes);
  }
  function markedNotesReportField(notesCell) {
    // With no Report column buildRow appends "Report: <link>." to Notes.
    // Prefer that last valid marked reference over older examples/history.
    const notes = String(notesCell ?? '');
    const markers = [...notes.matchAll(/(?:^|\s)Report:\s*(?=\[)/gi)];
    for (const marker of markers.reverse()) {
      const tail = notes.slice(marker.index + marker[0].length);
      // Use the shared parser for escaped/balanced report filenames. A partial
      // first link must not make a later unmarked prose link authoritative.
      // The native writer can also append "; Location: ..." after the period.
      const endings = [...tail.matchAll(/\)\.(?=;?(?:\s|$))/g)].map(match => match.index + 1);
      endings.push(tail.trimEnd().length);
      for (const end of endings) {
        const field = tail.slice(0, end);
        if (soleMarkdownLink(field)) return field;
      }
    }
    return '';
  }
  function declaredEmployerUrl(app) {
    const reportField = reportFieldForMetadata(app);
    if (declaredEmployerUrls.has(reportField)) return declaredEmployerUrls.get(reportField);
    let url = '';
    const reportPath = resolveReportPath(reportField);
    if (reportPath) {
      for (const line of readFileSync(reportPath, 'utf-8').replace(/\r\n?/g, '\n').split('\n')) {
        // Body sections, examples, and machine-summary payloads are not metadata.
        if (/^[ \t]*(?:#{2,}(?:\s|$)|`{3,}|~{3,}|<!--)/.test(line)) break;
        const match = line.match(/^[ ]{0,3}\*\*Official employer posting:\*\*[ \t]*(\S+)/i);
        if (!match) continue;
        const raw = unwrapReportUrlToken(match[1]);
        if (normalizeUrl(raw) && !isAggregatorUrl(raw)) url = raw;
        break;
      }
    }
    declaredEmployerUrls.set(reportField, url);
    return url;
  }

  function atsPostingIdentity(url) {
    const resolved = resolvePostingApi?.(url);
    if (!resolved) return null;
    const idField = resolved.ats === 'workday' ? 'jobPath'
      : ['jobId', 'id', 'shortcode'].find(key => resolved.parts[key]);
    if (!idField) return null;
    const scope = Object.entries(resolved.parts).filter(([key]) => key !== idField)
      .sort(([a], [b]) => a.localeCompare(b));
    // Reuse Workday's validated trailing requisition token, not its title or
    // location slug. Keep the resolver's tenant/shard/site as comparison scope.
    const rawId = resolved.ats === 'workday'
      ? workdayPostingKey?.({ url })?.split(':').pop() : resolved.parts[idField];
    if (!rawId) return null;
    // UUID hex is case-insensitive. Other ATS identifiers are opaque strings.
    const id = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawId)
      ? rawId.toLowerCase() : rawId;
    return { scope: JSON.stringify([resolved.ats, scope]), id };
  }

  function declaredEmployerConflict(a, b) {
    const declaredA = declaredEmployerUrl(a);
    const declaredB = declaredEmployerUrl(b);
    if (!declaredA && !declaredB) return false;
    const identities = app => [postingUrl(app), declaredEmployerUrl(app)].map(atsPostingIdentity).filter(Boolean);
    return identities(a).some(left => identities(b).some(right => left.scope === right.scope && left.id !== right.id));
  }

  /**
   * Company equality for duplicate detection.
   *
   * normalizeCompany() strips everything outside [a-z0-9], so a company name
   * written entirely in a non-Latin script (CJK, Cyrillic, Arabic, …) normalizes
   * to the empty string — and every such name would compare equal to every other
   * one. That collapses DIFFERENT companies into one row as soon as their roles
   * fuzzy-match (six Japanese companies posting データエンジニア → one row).
   * When the normalized key carries no signal, fall back to raw trimmed
   * equality so distinct non-Latin companies stay distinct; the unknown-employer
   * `?` marker still matches itself, so the #1596 cross-channel guard keeps its
   * existing behavior.
   *
   * @param {string} a - Company cell from one side of the comparison.
   * @param {string} b - Company cell from the other side.
   * @returns {boolean} True when the two cells name the same company.
   */
  function companiesMatch(a, b) {
    const key = normalizeCompany(String(a));
    if (key !== normalizeCompany(String(b))) return false;
    return key !== '' || String(a).trim() === String(b).trim();
  }


  /**
   * Combine an existing row's Notes with a re-evaluation's Notes.
   *
   * The update path used to overwrite Notes with
   * `Re-eval {date} ({old}→{new}). {new notes}`, discarding the existing cell
   * outright (#2392 gap 2). The Notes column is not decoration: it carries the
   * `Applied YYYY-MM-DD` marker that followup-cadence.mjs prefers over the Date
   * column (dropping it silently resets the follow-up clock to the evaluation
   * date), the req/job number that this script's OWN sibling-req guard reads back
   * via extractReqNumber(), contact addresses, and whatever the user wrote with
   * `set-status --note`. None of it is recoverable: applications.md is gitignored
   * and no .bak is written.
   *
   * Format: the existing notes are kept verbatim and FIRST, with the re-eval
   * marker and any new notes appended after them. Order is deliberate, not
   * cosmetic — parseAppliedDate() and extractReqNumber() both return their FIRST
   * match, so leading with the established text keeps a row's apply date and req
   * number stable across re-evaluations instead of letting each new evaluation's
   * text take over. The cost is that Notes grows by one clause per re-evaluation.
   *
   * @param {string} existingNotes - Notes cell currently on the tracker row.
   * @param {object} addition - Parsed TSV addition (uses `notes` and `date`).
   * @param {number} oldScore - Score currently on the row.
   * @param {number} newScore - Score from the addition.
   * @param {string} [extraMarker] - Appended to the re-eval marker, before any
   *   incoming notes. Used by the downgrade path to record the superseded report
   *   (#2411). It rides on the marker rather than on `addition.notes` so that the
   *   repeat detection below keeps comparing the user's own text against the
   *   user's own text — a generated fragment in that comparison would make every
   *   downgrade look like a new note and defeat it.
   * @returns {string} Combined Notes cell.
   */
  function mergeNotes(existingNotes, addition, oldScore, newScore, extraMarker = '') {
    // Trailing period trimmed only so the '. ' join does not produce '..'; no
    // other character of the existing text is touched. The tracker's "no data"
    // sentinels (the looksLikeScoreCell set minus the score-only DUP) count as
    // empty here: a placeholder cell collapses to the marker instead of gaining
    // a `—. ` separator the row never had (#2483).
    const prevRaw = String(existingNotes ?? '').trim();
    const prev = ['—', '-', 'N/A'].includes(prevRaw)
      ? ''
      : prevRaw.replace(/\s*\.\s*$/, '');
    const incoming = String(addition.notes ?? '').trim();
    const marker = extraMarker
      ? `Re-eval ${addition.date} (${oldScore}→${newScore}) — ${extraMarker}`
      : `Re-eval ${addition.date} (${oldScore}→${newScore})`;
    // Re-running the same evaluation would otherwise repeat its own text; the
    // marker still records that the re-evaluation happened. Repeats are detected
    // per CLAUSE — the same '. ' separator this function joins with — not by raw
    // substring: `prev.includes(incoming)` dropped any new note that happened to
    // appear INSIDE an existing clause ("Remote" vanished against "Remote OK").
    // A clause equals the incoming text either bare or in the marker-prefixed
    // form a previous run of this function appended (`{marker}: {incoming}`).
    const clause = (s) => s.replace(/\.+$/, '').trim();
    const incomingClause = clause(incoming);
    const isRepeat = incoming !== '' && prev.split(/\.\s+/).map(clause)
      .some(c => c === incomingClause
        || (c.endsWith(`: ${incomingClause}`)
          && REEVAL_MARKER_END_RE.test(c.slice(0, c.length - incomingClause.length))));
    const tail = incoming && !isRepeat ? `${marker}: ${incoming}` : marker;
    // The dashboard reads a Location label through the next semicolon.
    // Preserve the entire place name, including punctuation such as "D.C.".
    if (/\blocation:[^;]*$/i.test(prevRaw)) return `${prevRaw}; ${tail}`;
    return prev ? `${prev}. ${tail}` : tail;
  }

  /**
   * True when a row's Notes already carry an addition's notes, as a whole run of
   * clauses: bare (the add path writes them as they are) or after a
   * `Re-eval …: ` marker (mergeNotes() writes them that way; a colon after any
   * other text is not a boundary). The match is anchored at clause
   * boundaries, `. ` or the `; ` set-status joins its notes with, so "Remote" is
   * not found inside "Remote OK". On a layout with no Report or Location column,
   * buildRow() adds those values to Notes; when the Notes as they stand do not
   * match, they are compared again with those labels dropped, so the labels do
   * not hide the notes beside them. The first comparison keeps a `Location:`
   * or `Report:` that the addition's own notes carry.
   * Empty incoming notes are always held.
   *
   * @param {string} existingNotes - Notes cell on the tracker row.
   * @param {string} incomingNotes - The addition's notes.
   * @returns {boolean}
   */
  function notesAlreadyHold(existingNotes, incomingNotes) {
    const incoming = cell(String(incomingNotes ?? '')).trim().replace(/\.+$/, '').trim();
    if (!incoming || ['—', '-', 'N/A'].includes(incoming)) return true;
    // A plain substring search, so the notes text never becomes a pattern.
    const holds = (prev) => {
      for (let at = prev.indexOf(incoming); at !== -1; at = prev.indexOf(incoming, at + 1)) {
        const before = prev.slice(0, at);
        const startsClause = at === 0 || /[.;]\s+$/.test(before) || REEVAL_MARKER_END_RE.test(before);
        const rest = prev.slice(at + incoming.length);
        // The clause may end in its own period before the next separator:
        // set-status writes `Remote.; user note` after a note that had one.
        if (startsClause && (/^\.*$/.test(rest) || /^\.*[.;]\s/.test(rest))) return true;
      }
      return false;
    };
    const asStored = String(existingNotes ?? '').trim();
    return holds(asStored) || holds(withoutReportLinks(asStored.replace(/;\s*Location:[^;]*/gi, '')).trim());
  }

  /**
   * Notes with every `Report: [N](…)` link buildRow() adds removed. The link's
   * destination is scanned for balanced parentheses (a report file name may
   * hold them, at any depth) and `\` escapes. An unbalanced one is left as it
   * is and the search goes on after it, so a later link is still removed.
   *
   * @param {string} notes
   * @returns {string}
   */
  function withoutReportLinks(notes) {
    let kept = '';
    let rest = String(notes ?? '');
    for (;;) {
      const m = rest.match(/\s*Report:\s*\[\d+\]\(/i);
      if (!m) return kept + rest;
      let depth = 1;
      let i = m.index + m[0].length;
      for (; i < rest.length && depth > 0; i++) {
        if (rest[i] === '\\') i++;
        else if (rest[i] === '(') depth++;
        else if (rest[i] === ')') depth--;
      }
      if (depth > 0) {
        const opener = m.index + m[0].length;
        kept += rest.slice(0, opener);
        rest = rest.slice(opener);
        continue;
      }
      kept += rest.slice(0, m.index);
      rest = rest.slice(i);
    }
  }

  /**
   * Notes without the file names they reference. extractReqNumber() takes the
   * first req-like token, and a name such as `acme-job-1234.md`, in a JD
   * reference or in the Report link buildRow() adds on a layout with no Report
   * column, reads as one.
   *
   * @param {string} notes
   * @returns {string}
   */
  function withoutFileNames(notes) {
    return withoutReportLinks(String(notes ?? '').replace(/JD:\s*local:jds\/[^\s;|]+/g, ''));
  }

  /**
   * The Notes clause for an aggregator URL that an update kept out of the URL
   * column (#6621), or '' when the row already records it.
   *
   * A URL is free text to extractReqNumber(). LinkedIn builds its slug from the
   * posting title, so a "Jr." title yields `/jobs/view/jr-data-analyst-at-acme-4001`,
   * which reads as the label `jr` followed by an id. The row would gain a req
   * number it never had, and a req number in Notes stops later fuzzy matches
   * against any addition carrying a real one (#1524). The clause then names the
   * board alone. A host can read as one too: `jobg8.com` is the label `job`
   * followed by the id `g8`. The clause then names no board at all. The full URL
   * is still in the linked report's URL header.
   *
   * "Already records it" is a whole clause, split on the '. ' separator that
   * mergeNotes() joins with, or the '; ' that follows a trailing Location
   * label, not a substring: `…/jobs/view/4001` is inside
   * `…/jobs/view/40010`, and the two are different listings. The clause counts
   * bare or in the `{marker}: {text}` form mergeNotes() writes an addition's
   * own Notes in, the same two forms its repeat check accepts.
   *
   * @param {string} notes - The row's Notes cell, after mergeNotes() for this update.
   * @param {string} url - The aggregator URL the addition carried.
   * @returns {string}
   */
  function aggregatorSightingNote(notes, url) {
    const note = [`Also listed at ${url}`, `Also listed at ${new URL(url).hostname}`]
      .find((candidate) => !extractReqNumber(candidate)) ?? 'Also listed on an aggregator board';
    const recorded = String(notes ?? '').split(/[.;]\s+/).map((c) => c.replace(/\.+$/, '').trim())
      .some((c) => c === note || c.endsWith(`: ${note}`));
    return recorded ? '' : note;
  }

  /**
   * True when a Score cell is a documented "no score" sentinel rather than a
   * number. AGENTS.md names `N/A`, `—` and `-` as the values a row carries when it
   * was added without an evaluation, or when a re-eval could not be scored (#1799).
   *
   * parseScore() maps all of these to 0, so the merge path cannot tell them apart
   * from a genuine zero on its own — callers that must not treat "no score" as
   * "scored zero" ask here first (#2803).
   *
   * @param {string} s - Raw score cell.
   * @returns {boolean}
   */
  function isUnscoreable(s) {
    return ['—', '-', 'N/A'].includes(String(s).replace(/\*\*/g, '').trim());
  }

  /**
   * Load the optional generated-PDF manifest.
   *
   * data/pdf-index.tsv is gitignored and only exists after generate-pdf.mjs has
   * written at least one PDF. Missing manifest = nothing to sync.
   *
   * Only rows whose PDF is still on disk come back (#4777): every reader of this
   * map turns a hit into a ✅, and a row outlives the file it names.
   *
   * @returns {Map<string,string>} Normalized report# → PDF path.
   */
  function loadPdfIndex() {
    if (!existsSync(PDF_INDEX_FILE)) return new Map();
    return livePdfIndex(
      parsePdfIndex(readFileSync(PDF_INDEX_FILE, 'utf-8')),
      DATA_ROOT,
      (message) => console.warn(`⚠️  ${message}`),
    );
  }

  // generate-pdf.mjs owns the manifest row rules (applyManifestRow) and the lock
  // around its read-modify-write. It is imported here, on the rare re-key path
  // only, because it loads Playwright.
  async function rekeyLivePdf(pdfIndex, oldReportNum, newReportNum) {
    const oldKey = normNum(oldReportNum);
    const newKey = normNum(newReportNum);
    if (!oldKey || !newKey || oldKey === newKey) return;
    if (!pdfIndex.has(oldKey) || pdfIndex.has(newKey)) return;
    const pdfPath = pdfIndex.get(oldKey);

    if (!DRY_RUN) {
      const { applyManifestRow } = await import('./generate-pdf.mjs');
      const moved = await withPipelineLock(PDF_INDEX_FILE, () => {
        if (!existsSync(PDF_INDEX_FILE)) return false;
        const contents = readFileSync(PDF_INDEX_FILE, 'utf-8');
        const currentPdf = parsePdfIndex(contents).get(newKey);
        // A render can publish the new report's CV after the initial index read.
        if (currentPdf && livePdfIndex(new Map([[newKey, currentPdf]]), DATA_ROOT).has(newKey)) {
          pdfIndex.set(newKey, currentPdf);
          return false;
        }
        const lines = contents.split(/\r?\n/);
        const row = lines
          .filter((line) => line.trim() && !line.startsWith('#'))
          .map((line) => line.split('\t'))
          .find((fields) => normNum(fields[0]) === oldKey && fields[1] === pdfPath);
        if (!row) return false;
        const kept = applyManifestRow(lines, {
          reportNum: newKey, pdf: row[1], html: row[2], format: row[3], date: row[4],
          kind: (row[5] ?? '').trim() === 'cover' ? 'cover' : 'cv',
        });
        const header = lines.filter((line) => line.startsWith('#'));
        writeFileAtomic(PDF_INDEX_FILE, `${[...header, ...kept].join('\n')}\n`);
        return true;
      });
      if (!moved) return;
    }

    pdfIndex.delete(oldKey);
    pdfIndex.set(newKey, pdfPath);
  }

  /**
   * Flip stale PDF cells to ✅ when the generated-PDF manifest has the row's
   * report number.
   *
   * @param {Array<object>} existingApps - Parsed tracker rows.
   * @param {string[]} appLines - Mutable tracker file lines.
   * @param {Map<string,string>} pdfIndex - Normalized report# → PDF path.
   * @returns {number} Number of tracker rows updated.
   */
  function syncPdfFlags(existingApps, appLines, pdfIndex) {
    let changed = 0;
    if (pdfIndex.size === 0) return changed;

    for (const app of existingApps) {
      const reportNum = extractReportNum(app.report, app.notes);
      if (!reportNum || !pdfIndex.has(String(reportNum)) || app.pdf !== '❌') continue;

      const lineIdx = appLines.indexOf(app.raw);
      if (lineIdx < 0) continue;

      console.log(`${DRY_RUN ? '🔄 PDF sync (dry-run)' : '🔄 PDF sync'}: #${app.num} ${app.company} — report ${reportNum} now has a generated PDF`);
      if (!DRY_RUN) {
        const updatedLine = buildRow({ ...app, pdf: '✅' });
        appLines[lineIdx] = updatedLine;
        app.pdf = '✅';
        app.raw = updatedLine;
      }
      changed++;
    }

    return changed;
  }

  // Column layout for the applications.md table. The tracker may use the original
  // 9-column layout, or a customized one with an extra/reordered column (e.g. a
  // Location column after Role). We map columns by header NAME rather than fixed
  // position so both work — fixed-position indexing would otherwise read, say,
  // Location where it expects Score. Falls back to the legacy layout when no
  // recognizable header row is found.
  // LEGACY_COLMAP, HEADER_ALIASES and detectColumns are the shared header-name
  // mapping, now sourced from tracker-parse.mjs so every tracker reader stays in
  // lockstep (see imports above). COLMAP stays mutable here — it is reassigned to
  // the detected layout once the table is read (below).
  let COLMAP = LEGACY_COLMAP;

  // Total cell count of the tracker's ACTUAL header row, set once the table is
  // read. Writes are driven by this width rather than by a hardcoded column list
  // so a tracker carrying columns career-ops has no field for (Apply Link,
  // Follow-up, or anything else a user adds) still round-trips: the row keeps the
  // header's shape and the unknown cells are filled with the tracker's own "no
  // data" marker instead of being dropped. Null until detected; falls back to the
  // width implied by COLMAP.
  let HEADER_WIDTH = null;

  /**
   * Append one cell to a Markdown table line without reparsing its existing
   * cells. The URL schema migration is user-data work, so preserving every byte
   * before the old closing delimiter keeps custom columns and hand-tuned values
   * out of the migration's reach.
   *
   * @param {string} line - Header, separator, or data row with a closing pipe.
   * @param {string} value - New cell value (empty for data rows).
   * @param {boolean} separator - Whether this is the table separator row.
   * @returns {string|null} The widened line, or null when it cannot be widened safely.
   */
  function appendTrailingTableCell(line, value = '', separator = false) {
    const eol = line.endsWith('\r') ? '\r' : '';
    const body = eol ? line.slice(0, -1) : line;
    const match = body.match(/^(.*\|)([ \t]*)$/);
    if (!match) return null;
    const cellText = separator ? '-----' : value ? ` ${value} ` : ' ';
    return `${match[1]}${cellText}|${match[2]}${eol}`;
  }

  /**
   * Explicitly add a trailing URL column to a recognized tracker table. Only
   * --backfill-urls calls this; ordinary merges retain the legacy no-URL layout.
   * The caller writes the widened table together with the backfilled values in
   * one atomic write.
   *
   * @param {string[]} lines - applications.md split into lines.
   * @returns {{added: boolean, reason?: string}}
   */
  function addMissingUrlColumn(lines) {
    const headerIdx = lines.findIndex(line => isHeaderRow(line));
    if (headerIdx < 0) return { added: false, reason: 'no recognizable header row' };

    const currentMap = detectColumns(lines);
    if (currentMap?.url != null) return { added: false };

    const separatorIdx = headerIdx + 1;
    if (!SEPARATOR_ROW_RE.test(lines[separatorIdx] || '')) {
      return { added: false, reason: 'no separator row directly after the tracker header' };
    }

    const expectedCellCount = lines[headerIdx].split('|').length;
    if (lines[separatorIdx].split('|').length !== expectedCellCount) {
      return { added: false, reason: `table separator row ${separatorIdx + 1} has the wrong number of cells` };
    }

    const widenedHeader = appendTrailingTableCell(lines[headerIdx], 'URL');
    const widenedSeparator = appendTrailingTableCell(lines[separatorIdx], '', true);
    if (widenedHeader == null || widenedSeparator == null) {
      return { added: false, reason: 'the tracker table is missing a closing pipe' };
    }

    const widenedRows = [];
    for (let i = separatorIdx + 1; i < lines.length && lines[i].startsWith('|'); i++) {
      const widened = appendTrailingTableCell(lines[i]);
      if (widened == null) return { added: false, reason: `table row ${i + 1} is missing a closing pipe` };
      if (lines[i].split('|').length !== expectedCellCount) {
        return { added: false, reason: `table row ${i + 1} has the wrong number of cells` };
      }
      widenedRows.push([i, widened]);
    }

    // Apply only after every line has been validated. A malformed row must not
    // leave the in-memory document half-migrated, even during a dry run.
    lines[headerIdx] = widenedHeader;
    lines[separatorIdx] = widenedSeparator;
    for (const [i, widened] of widenedRows) lines[i] = widened;
    return { added: true };
  }

  // Build a tracker row string matching the detected layout. Every field
  // career-ops knows about is placed at ITS OWN detected index, and any column
  // the header declares but career-ops has no value for becomes '—'.
  //
  // The previous implementation appended a fixed tail (score, status, pdf,
  // report, notes, [url]) after the optional Via/Location columns. That silently
  // produced a row NARROWER than the header on any tracker with extra columns —
  // e.g. a 10-column `… | Materials | Apply Link | Follow-up | Notes` layout got
  // 9-cell rows. Such rows are unparseable by set-status.mjs (its column map is
  // header-derived), so those applications became unaddressable: the status could
  // no longer be changed through the supported path.
  function buildRow(o) {
    const width = HEADER_WIDTH ?? (Math.max(...Object.values(COLMAP)) + 2);
    // index 0 is the empty string left of the leading pipe; index `width - 1` is
    // the one right of the trailing pipe. Data cells live in between.
    const cells = new Array(Math.max(0, width - 2)).fill('—');
    // Rebuilding an EXISTING row (PDF sync, re-evaluation update, URL backfill):
    // start from the row's current cells so values in columns career-ops has no
    // field for — a hand-entered Apply Link, a Follow-up date — survive the
    // rebuild. parseAppLine only carries the mapped fields, so without this the
    // '—' fill above would overwrite those user-owned cells on every update.
    // Copied verbatim (empty cells included); the put() calls below then
    // overwrite only the fields career-ops owns. New rows pass no `raw` and keep
    // the plain '—' fill.
    if (o.raw) {
      const prev = String(o.raw).split('|').map(s => s.trim());
      for (let i = 0; i < cells.length; i++) {
        if (prev[i + 1] !== undefined) cells[i] = prev[i + 1];
      }
      // A row can run wider than its header. Those cells are the user's too, and
      // no field of ours claims them, so the rebuild has no reason to drop them.
      const closed = String(o.raw).trimEnd().endsWith('|');
      cells.push(...prev.slice(cells.length + 1, closed ? -1 : undefined));
    }
    const put = (key, value) => {
      const idx = COLMAP[key];
      if (idx == null) return false;
      const at = idx - 1; // shift past the pre-pipe empty cell
      if (at < 0 || at >= cells.length) return false;
      cells[at] = value;
      return true;
    };

    put('num', o.num);
    put('date', cell(o.date));
    put('company', cell(o.company));
    put('via', cell(o.via) || '—');
    put('role', cell(o.role));
    const location = cell(o.location);
    const locationWritten = put('location', location || '—');
    put('score', o.score);
    put('status', o.status);
    put('pdf', cell(o.pdf));
    // Optional trailing URL column — the stable natural key, rendered as a
    // markdown link so the table stays readable (#3516). The cell being replaced
    // (copied from `o.raw` above, '—' for a new row) is passed through so an
    // unchanged posting keeps the exact cell it had.
    const prevUrlCell = COLMAP.url != null ? (cells[COLMAP.url - 1] ?? '') : '';
    put('url', formatUrlCell(o.url, prevUrlCell));

    // A layout with no dedicated Report column keeps the link in Notes, mirroring
    // how extractReportNum already READS it back. Without this the link would be
    // dropped outright on such trackers.
    let notes = cell(o.notes);
    const reportCell = o.report != null ? cell(o.report) : o.report;
    if (!put('report', reportCell) && reportCell && String(reportCell).trim() !== '—') {
      const link = String(reportCell).trim();
      if (markedNotesReportField(notes) !== link) {
        notes = notes ? `${notes.trimEnd()} Report: ${link}.` : `Report: ${link}.`;
      }
    }
    // Same for a layout with no Location column: the value goes into Notes as a
    // `Location:` segment, the label the dashboard already reads there. It goes
    // last and unterminated, since the dashboard's reader takes everything up to
    // the next `;` or the end of the cell.
    if (!locationWritten && location && location !== '—' && !/\blocation:/i.test(notes)) {
      notes = notes ? `${notes.replace(/[\s;]*$/, '')}; Location: ${location}` : `Location: ${location}`;
    }
    put('notes', notes);

    return `| ${cells.join(' | ')} |`;
  }

  // Header + separator for the DETECTED layout, mirroring buildRow's column
  // order. The abort path below prints these as repair guidance, so hard-coding
  // the nine-column form would hand a user with a Via or Location column a
  // header that silently drops it — repair instructions that reintroduce the
  // drift they exist to fix.
  function buildHeaderRows() {
    const labels = ['#', 'Date', 'Company'];
    if (COLMAP.via != null) labels.push('Via');
    labels.push('Role');
    if (COLMAP.location != null) labels.push('Location');
    labels.push('Score', 'Status', 'PDF', 'Report', 'Notes');
    return {
      header: `| ${labels.join(' | ')} |`,
      separator: `|${labels.map((l) => '-'.repeat(Math.max(3, l.length + 2))).join('|')}|`,
    };
  }

  /**
   * Parse one Markdown applications.md table row into a tracker object.
   *
   * Header/separator rows and malformed rows return null. Valid rows preserve the
   * original raw line so the merge logic can locate and replace the exact tracker
   * line when a higher-scored re-evaluation arrives.
   *
   * @param {string} line - One line from applications.md.
   * @returns {object|null} Parsed tracker row, or null for non-data rows.
   */
  function parseAppLine(line) {
    const parts = line.split('|').map(s => s.trim());
    const maxIdx = Math.max(...Object.values(COLMAP));
    if (parts.length <= maxIdx) return null;
    const num = parseInt(parts[COLMAP.num]);
    if (isNaN(num) || num === 0) return null;
    return {
      num,
      date: parts[COLMAP.date],
      company: parts[COLMAP.company],
      via: COLMAP.via != null ? parts[COLMAP.via] : '',
      role: parts[COLMAP.role],
      location: COLMAP.location != null ? parts[COLMAP.location] : '',
      score: parts[COLMAP.score],
      status: parts[COLMAP.status],
      // Null-safe: a header without dedicated PDF/Report columns leaves those
      // keys off COLMAP entirely (see extractReportNum's Notes fallback).
      pdf: COLMAP.pdf != null ? (parts[COLMAP.pdf] ?? '') : '',
      report: COLMAP.report != null ? (parts[COLMAP.report] ?? '') : '',
      notes: COLMAP.notes != null ? (parts[COLMAP.notes] || '') : '',
      // The posting URL, when the tracker carries the column. Always the HREF:
      // the cell is WRITTEN as a markdown link (see formatUrlCell), older rows
      // are still bare, and normalizeUrl() reads a markdown-wrapped cell as ''
      // — i.e. as "no URL" — which drops the row out of Pass 0 silently (#3516).
      url: COLMAP.url != null ? extractCellUrl(parts[COLMAP.url] || '') : '',
      raw: line,
    };
  }

  // A trailing field a generator emits for a value it does not have. By shape
  // these are not the thing the column is for, and an absent value must read as
  // absent rather than as some other column's content — a "N/A" url landing in
  // the untagged bucket would be recorded as the row's LOCATION.
  const PLACEHOLDER_CELL = /^(n\/?a|tbd|none|null|-|—|–)$/i;

  /**
   * Split one addition row into cells. Tab-delimited by default; pipe-delimited
   * (a pasted markdown table row) when the line starts with `|`, in which case the
   * empty cells either side of the outer pipes are dropped.
   *
   * @param {string} line - One line of an addition file.
   * @returns {string[]} Trimmed cells.
   */
  function splitAdditionCells(line) {
    if (line.startsWith('|')) {
      const parts = line.split('|').map(s => s.trim());
      if (parts[0] === '') parts.shift();
      if (parts.length && parts[parts.length - 1] === '') parts.pop();
      return parts;
    }
    return line.split('\t').map(s => s.trim());
  }

  /**
   * Resolve the optional trailing TSV fields (index ≥ 9) into { via, location }.
   *
   * Via travels as a TAGGED field (`via=Hays`) rather than another positional
   * slot: TSV writers are LLM agents following prompt instructions, and a writer
   * that skips an empty padding field would silently shift a positional Via into
   * the Location slot (#1596). A single untagged extra remains the legacy
   * positional location (stale prompts stay valid forever). Anything ambiguous —
   * two untagged extras, duplicate via= tags — returns null so the row is
   * rejected loudly instead of merged with scrambled columns.
   *
   * @param {string[]} parts - All fields of the TSV/pipe row.
   * @param {string} filename - Source filename used in warning messages.
   * @returns {{via: string, location: string}|null}
   */
  function parseTsvExtras(parts, filename) {
    // Drop placeholders outright. A generator emitting the documented trailing
    // `url` field for a posting that has none writes "N/A"/"TBD"/"—", and by shape
    // that is not a URL — it would fall into the untagged bucket and be recorded
    // as the row's LOCATION. An absent value must read as absent, not as some
    // other column's content.
    const extras = parts.slice(9)
      .map(s => String(s).trim())
      .filter(s => s !== '' && !PLACEHOLDER_CELL.test(s));
    const viaTags = extras.filter(s => /^via=/i.test(s));
    // Classify trailing fields by SHAPE, not position. A URL is
    // unambiguous (starts with http(s)://), so the posting URL and an older
    // location cell are order-independent and a row carrying both is not read as
    // two ambiguous locations. Location-only rows keep working untouched.
    const urls = extras.filter(s => !/^via=/i.test(s) && /^https?:\/\//i.test(s));
    const untagged = extras.filter(s => !/^via=/i.test(s) && !/^https?:\/\//i.test(s));
    if (viaTags.length > 1 || untagged.length > 1 || urls.length > 1) {
      console.warn(`⚠️  Skipping ${filename}: ambiguous extra fields [${extras.join(', ')}] — expected at most one "via=Firm" tag, one location and one URL`);
      return null;
    }
    return {
      via: viaTags.length ? viaTags[0].replace(/^via=/i, '').trim() : '',
      location: untagged[0] || '',
      url: urls[0] || '',
    };
  }

  /**
   * Parse an addition's tracker number, rejecting anything that is not a whole
   * positive integer.
   *
   * `parseInt` is the wrong tool: it stops at the first character that cannot
   * continue a number, so `17oops` and `17.5` both become 17 and the row merges
   * under a tracker number the file never claimed. The guards downstream cannot
   * see it — by then the damage is a perfectly valid-looking number.
   *
   * Leading zeros are DELIBERATELY allowed, and this is the reason the obvious
   * `/^[1-9]\d*$/` would be wrong here: `reserve-report-num.mjs` returns a
   * zero-padded 3-digit string (`padStart(3, '0')`), and both the batch prompt
   * and `web/src/lib/run-prompts.mjs` hand that value straight to the `num` cell.
   * So `035` is the canonical shape of every report under 100, not a malformed
   * row, and rejecting it would drop those evaluations on the floor.
   *
   * @param {string} text - Raw cell contents.
   * @returns {number|null} The tracker number, or null when the cell is not one.
   */
  function parseTrackerNum(text) {
    const t = String(text ?? '').trim();
    if (!/^0*[1-9]\d*$/.test(t)) return null;
    const n = Number(t);
    return Number.isSafeInteger(n) ? n : null;
  }

  /**
   * Parse a HEADED addition: a row of column labels followed by exactly one data
   * row. Fields resolve by NAME, so no column order is privileged and the
   * score/status pair needs no content sniffing.
   *
   * This is the form that has no undecidable case. `resolveScoreStatus` cannot
   * order a discarded, never-scored row (`—` is both a score sentinel and a
   * status meaning Discarded), so the headerless path refuses it; a header row
   * answers it outright (#3517).
   *
   * @param {string[]} lines - Non-empty lines of the addition file.
   * @param {string} filename - Source filename used in warning messages.
   * @returns {object|null} Parsed tracker addition, or null when malformed.
   */
  function parseHeadedAddition(lines, filename) {
    const { map, missing, duplicates, unknown } = resolveTsvColumns(splitAdditionCells(lines[0]));
    if (duplicates.length) {
      console.warn(`⚠️  Skipping ${filename}: header labels the same column twice (${[...new Set(duplicates)].join(', ')}) — refusing to guess which one carries the value`);
      return null;
    }
    if (missing.length) {
      console.warn(`⚠️  Skipping ${filename}: header is missing required column(s): ${missing.join(', ')}`);
      return null;
    }
    if (unknown.length) {
      // Not fatal: an unrecognized label is a column this version has no meaning
      // for, and dropping it loses nothing the tracker could store anyway. Say so
      // rather than swallowing it, since the usual cause is a typo'd label.
      console.warn(`⚠️  ${filename}: ignoring unrecognized header column(s): ${unknown.join(', ')}`);
    }

    const dataLines = lines.slice(1);
    if (dataLines.length === 0) {
      console.warn(`⚠️  Skipping ${filename}: header row with no data row`);
      return null;
    }
    if (dataLines.length > 1) {
      // One addition per file is the contract every caller assumes (the merge
      // loop takes one addition per TSV). Rejecting is louder than merging the
      // first row and dropping the rest, which would lose evaluations silently.
      console.warn(`⚠️  Skipping ${filename}: ${dataLines.length} data rows — one addition per file`);
      return null;
    }

    const parts = splitAdditionCells(dataLines[0]);
    // Only the REQUIRED cells must actually be there. A row whose trailing
    // optional value is empty is routinely written without its final tab —
    // openrouter-runner emits `…\treport\t\n` for an absent note, and an LLM
    // writer asked for "leave the last field empty" often just stops — so
    // demanding a cell for every label would reject canonical rows. Absent and
    // empty read the same here, which is what the batch and web prompts already
    // promise their writers.
    //
    // This is not the defense against a SHIFTED row: an omitted interior cell
    // slides every later value one column left, which the score corroboration
    // below catches by content regardless of the row's width.
    const shortLabels = Object.entries(map).filter(([, i]) => i >= parts.length).map(([k]) => k);
    const missingRequiredCells = shortLabels.filter(k => TSV_REQUIRED_FIELDS.includes(k));
    if (missingRequiredCells.length) {
      console.warn(`⚠️  Skipping ${filename}: data row has ${parts.length} field(s), missing the required cell(s): ${missingRequiredCells.join(', ')}`);
      return null;
    }

    const at = (k) => (map[k] != null ? String(parts[map[k]] ?? '').trim() : '');
    const optional = (k) => {
      const v = at(k);
      return PLACEHOLDER_CELL.test(v) ? '' : v;
    };

    // A required cell that is PRESENT but blank is a writer that did not supply
    // the value, and blank is never the way to say "none" here: every required
    // field has a documented value, and the "no data" cases have sentinels
    // (`—` / `N/A` for score, `—` for report, `❌` for pdf). Left unchecked, an
    // empty status is not a state. Refuse it here rather than storing Evaluated.
    const blankRequiredCells = TSV_REQUIRED_FIELDS.filter(k => at(k) === '');
    if (blankRequiredCells.length) {
      console.warn(`⚠️  Skipping ${filename}: required cell(s) present but empty: ${blankRequiredCells.join(', ')} — use the documented sentinel (— / N/A) rather than a blank cell`);
      return null;
    }

    // The optional tail can only be trusted when a short row's missing cells are
    // genuinely its LAST ones. Position cannot tell "notes omitted, url written"
    // from "notes written, url omitted" — both are one cell short — so the one
    // TYPED optional column is the corroboration. A cell that IS a URL, sitting
    // under a label that is not `url` while the `url` label has no cell at all,
    // means every optional value is one column left of its label. Merging that
    // stores the posting URL as the row's NOTES and leaves the dedup key empty,
    // which is precisely the mapping the header exists to protect.
    if (map.url != null && shortLabels.includes('url')) {
      const misplacedUrl = Object.entries(map)
        .filter(([k, i]) => k !== 'url' && i < parts.length && /^https?:\/\/\S*$/i.test(String(parts[i] ?? '').trim()))
        .map(([k]) => k);
      if (misplacedUrl.length) {
        console.warn(`⚠️  Skipping ${filename}: a URL sits under "${misplacedUrl.join('", "')}" while the "url" cell is absent — the optional cells are shifted; write an empty cell for each optional value you omit`);
        return null;
      }
    }

    // Write-canonical: the tracker stores scores unbolded (verify-pipeline
    // rejects bold scores), so strip any markdown bold from the incoming cell.
    const score = at('score').replace(/\*\*/g, '').trim();
    if (!looksLikeScoreCell(score)) {
      // Corroboration, not disambiguation: the header already said which column
      // this is, so this can no longer pick an order — it only asks whether the
      // labelled cell holds what the label promises. It stays a hard gate because
      // the value it catches is an emitter that wrote its VALUES in one order and
      // its LABELS in another, which is the silent swap in a new costume. The
      // headerless path already refuses a score cell of this shape (neither cell
      // score-like → undecidable), so this is the same strictness, not new.
      console.warn(`⚠️  Skipping ${filename}: the column labelled "score" reads "${score}", which is not a score or a documented sentinel (X.X/5, N/A, —, -) — check the header labels match the value order`);
      return null;
    }

    const status = validateStatus(at('status'));
    if (status == null) return refuseUnknownStatus(filename, at('status'));

    return {
      num: parseTrackerNum(at('num')),
      date: at('date'),
      company: at('company'),
      role: at('role'),
      status,
      score,
      pdf: at('pdf'),
      report: at('report'),
      notes: optional('notes'),
      // A `via` COLUMN carries the agency name plainly; tolerate a writer that
      // also brings the headerless form's `via=` tag along.
      via: optional('via').replace(/^via=/i, '').trim(),
      location: optional('location'),
      url: optional('url'),
    };
  }

  /**
   * Parse a tracker-addition file into a structured addition object.
   *
   * Two forms. A HEADED file (labels row + one data row) resolves fields by name
   * and is the form writers should emit. A headerless file is the legacy
   * positional form: 9-column TSV, 8-column TSV, or a pipe-delimited Markdown
   * row, whose score/status pair is disentangled by content because the two
   * orders in circulation disagree. Both validate status and reject additions
   * without a usable tracker number, so malformed batch output cannot corrupt
   * applications.md.
   *
   * @param {string} content - Raw file content from batch/tracker-additions.
   * @param {string} filename - Source filename used in warning messages.
   * @returns {object|null} Parsed tracker addition, or null when malformed.
   */
  function parseTsvContent(content, filename, allowHeaderless = ALLOW_HEADERLESS) {
    // Split the RAW content: trimming the whole file strips the data row's
    // trailing tab, and that tab IS the final empty cell (`…\tnotes\t` for an
    // absent url). Trimming first made a row's last column disappear, so the
    // width check then read the row as one cell short of its own header.
    const rawLines = String(content ?? '').split(/\r?\n/).filter(l => l.trim() !== '');
    content = String(content ?? '').trim();
    if (!content) {
      // Said like every other refusal: the file is kept for a re-run and named
      // as kept, so its reason must be on screen too.
      console.warn(`⚠️  Skipping ${filename}: the file is empty`);
      return null;
    }

    // Headed additions resolve by name; everything below is the legacy positional
    // path, unchanged — it keeps parsing the trimmed content, byte-for-byte as
    // before. Detection reads only the first line.
    if (looksLikeTsvHeaderRow(splitAdditionCells(rawLines[0]))) {
      const headed = parseHeadedAddition(rawLines, filename);
      if (!headed) return null;
      // Number.isSafeInteger rather than isNaN: parseTrackerNum returns null for a
      // cell that is not a whole positive integer, and isNaN(null) is false.
      if (!Number.isSafeInteger(headed.num) || headed.num <= 0) {
        console.warn(`⚠️  Skipping ${filename}: invalid entry number`);
        return null;
      }
      return headed;
    }

    // Headerless: the positional form — a 9- or 8-column TSV, or a
    // pipe-delimited Markdown row. Its score/status pair must be disentangled by
    // content (#1427), and `—` is both a score sentinel (#1799) and the Discarded
    // status, so a discarded, never-scored row carries `—` in both cells with no
    // content rule that can order them — an undecidable case no positional
    // consumer can resolve, in either spelling. Headed form (#3517) has no such
    // case and resolves every field by name instead. Default: refuse headerless,
    // loud and named; --allow-headerless keeps the legacy positional form for
    // emitters that cannot write headers yet. The label list names the optional
    // via/location/url columns too: a legacy row that carries one of those values
    // and is re-headed with the nine core labels only would leave the extra cell
    // unlabelled, and parseHeadedAddition reads by label, so the value is dropped
    // while the file is archived.
    if (!allowHeaderless) {
      console.warn(`⚠️  Skipping ${filename}: headerless tracker-addition refused — a positional file (TSV or Markdown row) cannot say which cell is the score and which is the status (#1427/#1799). Add a header row with one matching label for every populated field — num, date, company, role, status, score, pdf, report, notes, plus via, location or url when the row carries them — in the same order as the data cells, so every field resolves by name; or re-run with --allow-headerless to accept this legacy file`);
      return null;
    }

    let parts;
    let addition;

    // Detect pipe-delimited (markdown table row)
    if (content.startsWith('|')) {
      parts = content.split('|').map(s => s.trim());
      if (parts[0] === '') parts.shift();
      if (parts[parts.length - 1] === '') parts.pop();
      if (parts.length < 8) {
        console.warn(`⚠️  Skipping malformed pipe-delimited ${filename}: ${parts.length} fields`);
        return null;
      }
      // Format: num | date | company | role | score | status | pdf | report | notes [| location]
      // Identify score vs status by content, not position, so a swapped row can't
      // merge silently (#1427).
      const resolved = resolveScoreStatus(parts[4], parts[5]);
      if (!resolved) {
        console.warn(`⚠️  Skipping ${filename}: cannot tell score from status in columns 5–6 ("${parts[4]}" | "${parts[5]}") — refusing to merge a possible column swap`);
        return null;
      }
      const status = validateStatus(resolved.status);
      if (status == null) return refuseUnknownStatus(filename, resolved.status);
      addition = {
        num: parseTrackerNum(parts[0]),
        date: parts[1],
        company: parts[2],
        role: parts[3],
        // Write-canonical: the tracker stores scores unbolded (verify-pipeline
        // rejects bold scores), so strip any markdown bold from the incoming cell.
        score: resolved.score.replace(/\*\*/g, '').trim(),
        status,
        pdf: parts[6],
        report: parts[7],
        notes: parts[8] || '',
      };
      const extras = parseTsvExtras(parts, filename);
      if (!extras) return null;
      Object.assign(addition, extras);
    } else {
      // Tab-separated
      parts = content.split('\t');
      if (parts.length < 8) {
        console.warn(`⚠️  Skipping malformed TSV ${filename}: ${parts.length} fields`);
        return null;
      }

      // Column order varies: batch TSVs write (status, score), applications.md is
      // (score, status). Identify each by content — the score cell is recognizable
      // by pattern, a status never is — so a reordered TSV merges correctly and an
      // undecidable row is skipped loudly instead of merging swapped data (#1427).
      const resolved = resolveScoreStatus(parts[4].trim(), parts[5].trim());
      if (!resolved) {
        console.warn(`⚠️  Skipping ${filename}: cannot tell score from status in columns 5–6 ("${parts[4].trim()}" | "${parts[5].trim()}") — refusing to merge a possible column swap`);
        return null;
      }
      const status = validateStatus(resolved.status);
      if (status == null) return refuseUnknownStatus(filename, resolved.status);

      addition = {
        num: parseTrackerNum(parts[0]),
        date: parts[1],
        company: parts[2],
        role: parts[3],
        status,
        // Write-canonical: strip any markdown bold so the stored score stays
        // unbolded (verify-pipeline rejects bold scores).
        score: resolved.score.replace(/\*\*/g, '').trim(),
        pdf: parts[6],
        report: parts[7],
        notes: parts[8] || '',
      };
      const extras = parseTsvExtras(parts, filename);
      if (!extras) return null;
      Object.assign(addition, extras);
    }

    // See the headed guard above: null must be rejected, and isNaN(null) is false.
    if (!Number.isSafeInteger(addition.num) || addition.num <= 0) {
      console.warn(`⚠️  Skipping ${filename}: invalid entry number`);
      return null;
    }

    return addition;
  }

  let trackerLock;
  try {
    trackerLock = await acquireTrackerLock(TRACKER_LOCK_DIR, {
      timeoutMs: options.lock?.timeoutMs || 60_000,
      retryMs: options.lock?.retryMs || 75,
      staleMs: options.lock?.staleMs || 10 * 60_000,
      tracker: APPS_FILE,
    });
    if (trackerLock.waitMs > 0 || trackerLock.staleRecovered) {
      console.log(`🔒 Tracker merge lock acquired (wait_ms=${trackerLock.waitMs} | attempts=${trackerLock.attempts} | stale_recovered=${trackerLock.staleRecovered})`);
    }
  } catch (err) {
    console.error(`❌ ${err.message}`);
    return 1;
  }
  // Released on every way out, a throw included. This used to be a
  // process.once('exit') hook, which only works when the merge owns the
  // process; release() is idempotent, so the explicit calls below stay.
  try {
    return await mergeUnderLock();
  } finally {
    trackerLock.release();
  }

  // ---- Main ----

  /**
   * First-run tracker: onboarding leaves its creation to the first merge, so
   * this writes NEW_TRACKER_CONTENT (URL column included). Returns the new
   * content (written unless --dry-run), or null when nothing is pending.
   */
  function createMissingTracker() {
    const pending = existsSync(ADDITIONS_DIR)
      ? readdirSync(ADDITIONS_DIR).filter(f => f.endsWith('.tsv') && !f.startsWith('._')).length
      : 0;
    if (pending === 0) {
      console.log('No applications.md found and no pending additions. Nothing to merge.');
      return null;
    }
    const content = NEW_TRACKER_CONTENT;
    if (DRY_RUN) {
      console.log(`🔎 Dry-run: no tracker yet; would create ${APPS_FILE} for ${pending} pending addition(s).`);
      return content;
    }
    mkdirSync(dirname(APPS_FILE), { recursive: true });
    writeFileAtomic(APPS_FILE, content);
    console.log(`🆕 Created ${APPS_FILE} (no tracker existed; ${pending} pending addition(s)).`);
    return content;
  }

  async function mergeUnderLock() {
    // Read applications.md, creating it on the first merge. A missing tracker
    // with pending additions used to exit 0 having merged nothing, which callers
    // such as the web evaluate flow read as success: the score showed and the
    // Pipeline tab stayed empty. With nothing pending, no file is created.
    const appContent = existsSync(APPS_FILE)
      ? readUserText(APPS_FILE)
      : createMissingTracker();
    if (appContent === null) return 0;
    // Test-only synchronization hook: the concurrent merge test waits for the
    // first worker to read the tracker while still holding the lock, then starts a
    // second worker to prove the lock prevents the old lost-update race.
    if (MERGE_READY_IPC && typeof process.send === 'function') {
      process.send({ type: 'merge-tracker-ready' });
    }
    if (MERGE_HOLD_MS > 0) {
      await sleep(MERGE_HOLD_MS);
    }

    // One-time migration: rewrite existing report links so they resolve relative
    // to the tracker file's directory (see #760). Run with: node merge-tracker.mjs --migrate
    if (MIGRATE) {
      const migrated = appContent
        .split('\n')
        .map(line => (line.startsWith('|') ? normalizeReportLink(line) : line));
      const before = appContent.split('\n');
      const changed = migrated.filter((l, i) => l !== before[i]).length;

      if (DRY_RUN) {
        console.log(`🔎 Migration (dry-run): ${changed} row(s) would be rewritten in ${basename(APPS_FILE)}`);
      } else {
        writeTrackerReplacing(APPS_FILE, migrated.join('\n'));
        console.log(`✅ Migration: rewrote ${changed} report link(s) in ${basename(APPS_FILE)} relative to ${TRACKER_DIR === DATA_ROOT ? 'repo root' : 'data/'}`);
      }
      return 0;
    }

    // Opt-in migration (#1596): insert a Via column (intermediary channel) after
    // Company. Header-aware readers auto-detect both layouts, so this is optional —
    // it exists for users who want the column added to an existing tracker.
    // Idempotent: a tracker that already has a Via column is left untouched.
    // Run with: node merge-tracker.mjs --migrate-via [--dry-run]
    if (MIGRATE_VIA) {
      const lines = appContent.split('\n');
      const colmap = detectColumns(lines) || LEGACY_COLMAP;
      if (colmap.via != null) {
        console.log('✅ Via column already present — nothing to migrate.');
        return 0;
      }
      const companyIdx = colmap.company;
      let changed = 0;
      const migrated = lines.map(line => {
        if (!line.startsWith('|')) return line;
        const parts = line.split('|').map(s => s.trim());
        if (parts.length <= companyIdx) return line;
        // The header detector every other reader uses, not a literal `#`: a
        // header whose first column is labelled `Num` (an alias detectColumns
        // accepts) got `—` instead of `Via`, so the migrated tracker had no Via
        // column to detect and a second run inserted another one.
        const isHeader = isHeaderRow(line);
        const isSeparator = /^[-: ]*$/.test(parts.join(''));
        const insert = isHeader ? 'Via' : isSeparator ? '-----' : '—';
        // Only a closing pipe adds a padding cell; otherwise the last part is
        // real data (Notes, URL, or a custom column) and must survive migration.
        const end = line.trimEnd().endsWith('|') ? parts.length - 1 : parts.length;
        const cells = [...parts.slice(1, companyIdx + 1), insert, ...parts.slice(companyIdx + 1, end)];
        changed++;
        return isSeparator
          ? `|${cells.map(c => c || '---').join('|')}|`
          : `| ${cells.join(' | ')} |`;
      });
      if (DRY_RUN) {
        console.log(`🔎 Migration (dry-run): Via column would be inserted after Company (${changed} table line(s) rewritten)`);
      } else {
        writeTrackerReplacing(APPS_FILE, migrated.join('\n'));
        console.log(`✅ Migration: inserted Via column after Company (${changed} table line(s) rewritten). Direct applications are marked —.`);
      }
      return 0;
    }

    // Opt-in migration (#3516): render every existing URL cell as a markdown link.
    //
    // Not needed for correctness — readers accept both forms, and any row a merge
    // rewrites is converted on the way through. This exists so a tracker that is
    // mostly idle does not stay unreadable while waiting for each row's next
    // update. Idempotent: an already-linked cell is returned verbatim by
    // formatUrlCell, so re-running changes nothing and a hand-written label is
    // never overwritten.
    // Run with: node merge-tracker.mjs --migrate-urls [--dry-run]
    if (MIGRATE_URLS) {
      const lines = appContent.split('\n');
      const colmap = detectColumns(lines) || LEGACY_COLMAP;
      if (colmap.url == null) {
        console.error('❌ --migrate-urls: this tracker has no URL column. Add a `URL` header column first (additive), then re-run.');
        return 1;
      }
      // Cells in a table line, not raw split parts: a hand-edited row without its
      // trailing pipe is one part shorter but still complete, and must migrate.
      const cellCount = (line) => {
        const parts = line.split('|');
        return parts.length - 1 - (line.trimEnd().endsWith('|') ? 1 : 0);
      };
      const headerLine = lines.find(line => isHeaderRow(line));
      const headerCells = headerLine ? cellCount(headerLine) : null;
      let changed = 0;
      const skipped = [];
      const migrated = lines.map((line, i) => {
        if (!line.startsWith('|')) return line;
        if (isHeaderRow(line) || SEPARATOR_ROW_RE.test(line)) return line;
        // A row wider or narrower than the header is already mis-split — most often
        // a URL containing a literal `|`, which every reader splits into two cells
        // (cell() exists to stop merge-tracker writing one). Linking the fragment
        // that happens to sit under URL would bake that damage into link syntax and
        // bury the original URL. Leave the row byte for byte and name it instead.
        if (headerCells != null && cellCount(line) !== headerCells) {
          skipped.push(i + 1);
          return line;
        }
        const parts = line.split('|').map(s => s.trim());
        // Only the URL cell's VALUE changes; every other cell is carried across
        // verbatim, including columns career-ops has no field for. A row whose URL
        // cell needs no change is returned byte for byte, so this migration cannot
        // reflow a tracker it had nothing to do.
        if (parts.length <= colmap.url) return line;
        const before = parts[colmap.url];
        const after = formatUrlCell(before);
        if (after === before) return line;
        parts[colmap.url] = after;
        changed++;
        return rebuildRow(parts);
      });
      const skippedNote = skipped.length
        ? ` Left ${skipped.length} row(s) untouched because their cell count does not match the header — usually a \`|\` inside a URL: line(s) ${skipped.join(', ')}. Fix those by hand (a URL may not contain a literal \`|\`), then re-run.`
        : '';
      if (DRY_RUN) {
        console.log(`🔎 Migration (dry-run): ${changed} URL cell(s) would be rendered as markdown links in ${basename(APPS_FILE)}.${skippedNote}`);
      } else {
        writeTrackerReplacing(APPS_FILE, migrated.join('\n'));
        console.log(`✅ Migration: rendered ${changed} URL cell(s) as markdown links in ${basename(APPS_FILE)}. Every row's dedup key is unchanged (verified per cell).${skippedNote}`);
      }
      return 0;
    }

    // #3515: keep the tracker table ordered by `#` ascending on every write.
    //
    // Rows used to be spliced in immediately after the separator row and never
    // reordered, so the table ended up ordered by *when a batch was merged*: each
    // merge froze its own internal order in place and landed on top of the previous
    // one. Finding row #42 meant reading the whole table — the one thing an ordered
    // `#` column should make unnecessary.
    //
    // Sorting happens at write time over the whole data block, so an existing
    // tracker is repaired in place on the next merge with no separate migration.
    // Ascending matches how rows are referred to ("row 42") and how reports/ is
    // numbered on disk.
    //
    // Rows whose `#` cell is non-numeric — the backfilled `N/A` / `—` / `-`
    // sentinels described in AGENTS.md, or a row too malformed to parse — keep a
    // defined position at the END of the table, in their existing relative order.
    // They are never dropped and never throw the comparator.
    //
    // Only the contiguous run of table rows directly after the separator is
    // touched; any prose or second table further down the file is left alone.
    // Returns the number of rows whose position changed.
    function sortTrackerRowsInPlace(lines) {
      const start = mergeInsertIndex(lines);
      if (start < 0) return 0;
      let end = start;
      while (end < lines.length && lines[end].startsWith('|')) end++;
      const block = lines.slice(start, end);
      if (block.length < 2) return 0;
      // Bare parseInt, deliberately — the same reading of the `#` cell that
      // parseAppLine and the usedNumbers pass use. It accepts a numeric prefix, so
      // a malformed `12draft` cell reads as 12 here exactly as it does there: that
      // row is #12 to dedup, to number allocation and to maxNum, so sorting it into
      // position 12 is what keeps the table consistent with the rest of the script.
      // A stricter full-cell test would park a row at the bottom that every other
      // code path still calls #12 — a row you cannot find by its number, which is
      // the problem this sort exists to solve. The sentinels that matter (`N/A`,
      // `—`, `-`) are NaN under both readings and land at the end either way.
      const numOf = (line) => {
        const parts = line.split('|').map(s => s.trim());
        const n = parseInt(parts[COLMAP.num], 10);
        return Number.isNaN(n) ? null : n;
      };
      const decorated = block.map((line, i) => ({ line, i, num: numOf(line) }));
      decorated.sort((a, b) => {
        // Sentinel-numbered rows sink to the bottom; ties (and sentinel-vs-sentinel)
        // fall back to the original index so the sort is fully deterministic.
        if (a.num === null || b.num === null) {
          if (a.num === b.num) return a.i - b.i;
          return a.num === null ? 1 : -1;
        }
        return a.num === b.num ? a.i - b.i : a.num - b.num;
      });
      const sorted = decorated.map(d => d.line);
      let moved = 0;
      for (let i = 0; i < sorted.length; i++) if (sorted[i] !== block[i]) moved++;
      lines.splice(start, block.length, ...sorted);
      return moved;
    }

    const appLines = canonicalizeLegacyTrackerRows(appContent.split('\n'));
    let urlColumnAdded = false;
    if (BACKFILL_URLS) {
      const migration = addMissingUrlColumn(appLines);
      if (migration.reason) {
        console.error(`❌ --backfill-urls: cannot add the URL column safely (${migration.reason}).`);
        trackerLock.release();
        return 1;
      }
      urlColumnAdded = migration.added;
    }
    // Detect the tracker's column layout via header names so parsing and writing
    // both work whether the table uses the original 9-column layout or a customized
    // one (e.g. with a Location column after Role). Falls back to the legacy layout.
    COLMAP = detectColumns(appLines) || LEGACY_COLMAP;
    // Capture the header's real width so buildRow emits rows of exactly that shape
    // (see HEADER_WIDTH). Detected from the same line detectColumns matched, so the
    // two can never disagree.
    HEADER_WIDTH = (() => {
      for (const line of appLines) {
        if (!line.startsWith('|') || !isHeaderRow(line)) continue;
        // Counted as if the header closed with a pipe, the shape buildRow
        // writes. A header without one (`| # | … | Notes`) is still a Markdown
        // table header, and parseTrackerRow reads rows of that shape already
        // (`endsWith('|') ? 2 : 1`). Counted raw it came out one short, so
        // buildRow allocated one cell too few and put('notes'), the last
        // column, failed silently on every row it built: a new row lost its
        // notes and an updated row lost the notes it had.
        const width = line.split('|').length;
        return line.trimEnd().endsWith('|') ? width : width + 1;
      }
      return null;
    })();
    if (COLMAP.location != null) console.log('🧭 Detected Location column.');
    if (COLMAP.via != null) console.log('🧭 Detected Via column.');
    if (COLMAP.url != null) console.log('🧭 Detected URL column (deterministic dedup active).');
    if (HEADER_WIDTH != null && HEADER_WIDTH - 2 > Object.keys(COLMAP).length) {
      console.log(
        `🧭 Header has ${HEADER_WIDTH - 2} columns; ${HEADER_WIDTH - 2 - Object.keys(COLMAP).length} ` +
        'not mapped to a career-ops field — those cells are written as "—".',
      );
    }
    const existingApps = [];
    let maxNum = 0;

    for (const line of appLines) {
      // Skip only on the NaN check inside parseAppLine, which already rejects the
      // header and separator rows because neither has a numeric `#` cell. The old
      // `.includes('---') / .includes('Empresa')` heuristic was redundant for those
      // two rows and wrong for data rows: any row whose free text contained three
      // hyphens (a URL slug such as `Senior-Engineer---Platform-Team`, an em
      // dash typed as `---`) or the word "Empresa" (a Spanish-market company name)
      // never reached existingApps, so duplicate detection could not see it and a
      // re-evaluation of that role appended a second row instead of updating it in
      // place. #1704 fixed the numbering half of this with the usedNumbers pass
      // below; this is the dedup half (#2265).
      if (!line.startsWith('|')) continue;
      const app = parseAppLine(line);
      if (app) {
        existingApps.push(app);
        if (app.num > maxNum) maxNum = app.num;
      }
    }

    // One-time backfill populating the URL column on existing
    // rows from each row's linked report (`**URL:**` header). This is the EXPAND
    // phase — the key must exist before the merge relies on it. Idempotent: only
    // fills rows whose URL cell is empty, so re-running is safe.
    // Run with: node merge-tracker.mjs --backfill-urls [--dry-run]
    if (BACKFILL_URLS) {
      if (COLMAP.url == null) {
        console.error('❌ --backfill-urls: could not detect a URL column after migration.');
        trackerLock.release();
        return 1;
      }
      let filled = 0, noReport = 0, noUrl = 0, already = 0;
      const backfilled = appLines.map(line => {
        // parseAppLine's NaN check below already rejects the header and separator
        // rows (neither has a numeric `#` cell), so no `---` substring test here —
        // that heuristic skipped data rows whose URL contains `---` (Workday slugs
        // like `Product-Strategy---Operations`), which is the #2265 bug class.
        if (!line.startsWith('|')) return line;
        const app = parseAppLine(line);
        if (!app) return line;
        // Rebuilt, not returned verbatim — a row can carry a URL and STILL be short
        // of the header on a layout with user-owned columns after `URL`. Returning
        // `line` there leaves the same unreadable row this fix exists to prevent.
        // A placeholder is not a URL. `—` (the tracker's empty-cell marker on a
        // hand-added row) and `N/A` (a recruiter-sourced role) name no posting,
        // and normalizeUrl() reads both as "no key"; counted as already set,
        // such a row was never filled even when its report names the posting.
        // Anything else the cell holds (a URL, a local:jds/ pointer) is the
        // user's and stays.
        const urlCell = (app.url || '').trim();
        if (!isUnsetUrlCell(urlCell)) { already++; return buildRow({ ...app }); }
        // Shared derivation with the merge loop — one place that knows how to turn a
        // report link into the posting URL. Tracker links may be root-relative
        // (`reports/...`) or data-relative (`../reports/...`); both resolve.
        const resolved = resolveReportUrl(app.report);
        // A row we cannot fill is still rebuilt, with an empty URL cell.
        //
        // Returning the original line leaves a pre-URL-column row one cell short of
        // the header, and #3016 established that a short row is exactly what
        // parseTrackerRow must reject: "a row must span the full header width,
        // otherwise a missing interior cell would silently shift every later column
        // one position left". That guard is correct; this writer was producing rows
        // it correctly refuses. Every reader built on tracker-parse.mjs then skips
        // the row for good — set-status.mjs reports "No tracker row with #N".
        //
        // parseAppLine's guard is `parts.length <= maxIdx`, one cell looser than
        // parseTrackerRow's `parts.length < width`, which is why the backfill can
        // still see and repair precisely the rows the readers cannot.
        //
        // The DELIMITER is added, never a value: buildRow writes `put('url', '')`,
        // and an empty URL falls back to the report-number and fuzzy company+role
        // dedup tiers exactly as it does today. Nothing is fabricated.
        // An unfilled placeholder stays as the user wrote it: `N/A` is a
        // statement, and erasing it would say less than the row did.
        if (resolved.reason === 'no-report') { noReport++; return buildRow({ ...app, url: urlCell }); }
        if (resolved.reason === 'no-url') { noUrl++; return buildRow({ ...app, url: urlCell }); }
        filled++;
        return buildRow({ ...app, url: resolved.url });
      });
      const summary = `${filled} filled, ${already} already set, ${noReport} no/missing report, ${noUrl} report has no **URL:**`;
      if (DRY_RUN) {
        const action = urlColumnAdded
          ? `would add the URL column and fill ${filled} row(s)`
          : `would fill ${filled} row(s)`;
        console.log(`🔎 Backfill URLs (dry-run): ${action}. (${summary})`);
      } else {
        writeTrackerReplacing(APPS_FILE, backfilled.join('\n'));
        console.log(`✅ Backfill URLs: ${urlColumnAdded ? 'added the URL column; ' : ''}${summary}.`);
      }
      trackerLock.release();
      return 0;
    }
    // Full set of numbers already on the tracker (#1704). Deliberately broader than
    // the existingApps loop above: it reserves the number from any row with a
    // numeric # cell, including a row too malformed for parseAppLine to return.
    // Such a row can't participate in duplicate detection, but its number is still
    // taken and must never be handed out again. Used below so a new entry's number
    // is checked against every number actually on the tracker, not just the largest
    // one the existingApps loop saw.
    // Removed rows can still own ledger history. Both a requested number and
    // the collision fallback must leave those identities with their old owner.
    const usedNumbers = occupiedTrackerNumbersFromLedgers(APPS_FILE, { rootDir: DATA_ROOT });
    const MAX_COL_IDX = Math.max(...Object.values(COLMAP));
    for (const line of appLines) {
      if (!line.startsWith('|')) continue;
      const parts = line.split('|').map(s => s.trim());
      if (parts.length <= MAX_COL_IDX) continue;
      const n = parseInt(parts[COLMAP.num]);
      if (!isNaN(n) && n !== 0) {
        usedNumbers.add(n);
        if (n > maxNum) maxNum = n;
      }
    }

    console.log(`📊 Existing: ${existingApps.length} entries, max #${maxNum}`);
    let added = 0;
    let updated = 0;
    let skipped = 0;
    let missingReports = 0;
    let sharedIdRows = 0;
    let unwrittenNotes = 0;
    // set-status.mjs refuses --note on a tracker with no Notes column, because a
    // note is all that command writes. A merge carries a whole evaluation, so it
    // goes ahead, like a row whose report is missing, and says what it left out.
    const warnNoteUnwritten = (file, addition, notes) => {
      const text = String(notes ?? '').trim();
      if (COLMAP.notes != null || !text) return;
      console.warn(`⚠️  ${file}: ${addition.company} — ${addition.role}: this tracker has no Notes column, so its note was not written: ${text}`);
      unwrittenNotes++;
    };
    const pdfIndex = loadPdfIndex();
    const pdfSynced = syncPdfFlags(existingApps, appLines, pdfIndex);
    updated += pdfSynced;

    // Read tracker additions
    if (!existsSync(ADDITIONS_DIR)) {
      console.log('No tracker-additions directory found.');
      // Nothing to merge, but an existing tracker left unsorted by earlier versions
      // is still repaired here (#3515) — that is the whole point of sorting at write
      // time rather than at insert time.
      const moved = DRY_RUN ? 0 : sortTrackerRowsInPlace(appLines);
      if (moved > 0) console.log(`🔢 Sorted tracker by # ascending (${moved} row(s) repositioned).`);
      if ((pdfSynced > 0 || moved > 0) && !DRY_RUN) writeTrackerReplacing(APPS_FILE, appLines.join('\n'));
      if (DRY_RUN) console.log('(dry-run — no changes written)');
      trackerLock.release();
      return 0;
    }

    // On a disk without extended attributes (exFAT), macOS keeps them in a
    // `._<name>` file beside each file. That is metadata, not an addition.
    const tsvFiles = readdirSync(ADDITIONS_DIR).filter(f => f.endsWith('.tsv') && !f.startsWith('._'));
    if (tsvFiles.length === 0) {
      console.log('✅ No pending additions to merge.');
      // Nothing to merge, but an existing tracker left unsorted by earlier versions
      // is still repaired here (#3515) — that is the whole point of sorting at write
      // time rather than at insert time.
      const moved = DRY_RUN ? 0 : sortTrackerRowsInPlace(appLines);
      if (moved > 0) console.log(`🔢 Sorted tracker by # ascending (${moved} row(s) repositioned).`);
      if ((pdfSynced > 0 || moved > 0) && !DRY_RUN) writeTrackerReplacing(APPS_FILE, appLines.join('\n'));
      if (DRY_RUN) console.log('(dry-run — no changes written)');
      trackerLock.release();
      return 0;
    }

    // Sort files numerically for deterministic processing
    tsvFiles.sort((a, b) => {
      const numA = parseInt(/^(\d+)/.exec(a)?.[1] ?? '', 10) || 0;
      const numB = parseInt(/^(\d+)/.exec(b)?.[1] ?? '', 10) || 0;
      return numA - numB;
    });

    console.log(`📥 Found ${tsvFiles.length} pending additions`);

    // Warn once per run, not per row.
    let warnedNoUrlCol = false;
    const newLines = [];
    // TSVs whose evaluation could not be applied to the tracker. They are kept out
    // of merged/ so a re-run picks them up, and they make the process exit non-zero
    // instead of reporting a success that did not happen.
    const failedAdditions = [];
    // TSVs refused before they reached the dedup: by the parser (a header that
    // labels a column twice, a blank required cell, a possible column swap) or
    // by the batch-state guard. Each refusal's warning asks the user to fix
    // the file and re-run, so the file has to stay where a re-run looks.
    // They still count as skipped and do not fail the run, as before; they are
    // only no longer archived into merged/, where a re-run never looks.
    const refusedAdditions = [];
    // What each addition said when it was read, checked again as it is archived.
    const readContents = new Map();
    // Filenames whose addition actually wrote to the tracker in this run.
    const appliedAdditions = new Set();

    /**
     * Replace one tracker row line wherever it currently lives.
     *
     * A row added earlier in THIS run is still queued in `newLines` and has not
     * been spliced into `appLines` yet, so an update targeting it would not be
     * found by an appLines-only lookup (#2392 gap 3). Searching both keeps the
     * intra-run dedup below able to update a row it just created.
     *
     * @param {string} oldLine - The row line as it currently stands.
     * @param {string} updatedLine - Replacement row line.
     * @returns {boolean} True when the line was found and replaced.
     */
    function replaceTrackerLine(oldLine, updatedLine) {
      const idx = appLines.indexOf(oldLine);
      if (idx >= 0) {
        appLines[idx] = updatedLine;
        return true;
      }
      const pendingIdx = newLines.indexOf(oldLine);
      if (pendingIdx >= 0) {
        newLines[pendingIdx] = updatedLine;
        return true;
      }
      return false;
    }

    function removeTrackerLine(oldLine) {
      const idx = appLines.indexOf(oldLine);
      if (idx >= 0) {
        appLines.splice(idx, 1);
        return true;
      }
      const pendingIdx = newLines.indexOf(oldLine);
      if (pendingIdx >= 0) {
        newLines.splice(pendingIdx, 1);
        return true;
      }
      return false;
    }

    for (const file of tsvFiles) {
      // NOT trimmed here: a trailing tab is the row's final empty cell, and
      // parseTsvContent needs to see it. It trims internally for the legacy path.
      const content = readFileSync(join(ADDITIONS_DIR, file), 'utf-8');
      readContents.set(file, content);
      const addition = parseTsvContent(content, file);
      if (!addition) { skipped++; refusedAdditions.push(file); continue; }

      // A via= tag can only be stored if the tracker has a Via column — warn
      // instead of dropping the channel silently (#1596). Clear the value too:
      // existing rows parse with via='' on this layout, so a set addition.via would
      // make the cross-channel duplicate guard see a channel mismatch and add a
      // second ? row instead of updating the same-agency re-blast.
      if (addition.via && COLMAP.via == null) {
        console.warn(`⚠️  ${file}: carries via=${addition.via} but the tracker has no Via column — value dropped. Add it with: node merge-tracker.mjs --migrate-via`);
        addition.via = '';
      }

      // If additions carry a URL but the tracker has no URL
      // column, deterministic Pass 0 cannot engage and dedup silently falls back to
      // the fuzzy tiers. Warn once rather than degrade invisibly.
      if (addition.url && COLMAP.url == null && !warnedNoUrlCol) {
        console.warn('⚠️  Additions carry a URL but this tracker has no URL column — URL dedup is INACTIVE (fuzzy fallback). Add a `URL` header column to enable it.');
        warnedNoUrlCol = true;
      }

      // Normalize the report link to be relative to the tracker file's directory.
      // The TSV convention carries a root-relative `reports/...` link; rewrite it
      // so it resolves correctly when clicked from applications.md (see #760).
      addition.report = normalizeReportLink(addition.report);

      // Derive the key from the linked report when the TSV did not carry one, so a
      // row added through the normal nine-column flow is born WITH its key. This
      // must run before the dedup below reads addition.url — deriving it afterwards
      // would populate the column while leaving Pass 0 nothing to match on, which is
      // the original bug with extra steps.
      addition.url = postingUrl(addition);

      // Check for duplicate by:
      // 0. Exact normalized posting URL (deterministic, authoritative)
      // 1. Exact report number match
      // 2. Company + role fuzzy match
      const reportNum = extractReportNum(addition.report, addition.notes);

      if (reportNum && FAILED_REPORT_NUMBERS.has(reportNum)) {
        console.warn(`⚠️  Skipping ${file}: report #${reportNum} is marked "failed" in batch-state.tsv — refusing to merge a tracker line for an offer the batch runner itself recorded as failed (possible fabricated result)`);
        if (COMPLETED_REPORT_NUMBERS.has(reportNum)) {
          console.warn(`   batch-state.tsv also has a "completed" row for #${reportNum}: the number was likely reused after a failure by an older batch runner. If this report is the completed offer's, set report_num to "-" on the failed row and re-run.`);
        }
        skipped++;
        refusedAdditions.push(file);
        continue;
      }
      if (FAILED_OFFER_IDS.has(basename(file, '.tsv'))) {
        console.warn(`⚠️  Skipping ${file}: offer #${basename(file, '.tsv')} is marked "failed" in batch-state.tsv — refusing to merge the row its failed attempt left. Run the batch again to retry the offer, with a higher --max-retries if its tries are used up, or delete the file.`);
        skipped++;
        refusedAdditions.push(file);
        continue;
      }

      // The same for an offer the runner has not finished. The row stays where
      // it is: the runner accepts a worker that is still running, or a result
      // whose state change waits in a recovery record, under this number, and
      // sets aside what a stopped run left when the next run starts.
      const UNFINISHED_ROW_WAITS = 'its result is not accepted there yet. The row is left where it is, and is not merged before batch-state.tsv marks the offer completed or skipped.';
      const unfinished = reportNum ? UNFINISHED_REPORT_STATUS.get(reportNum) : undefined;
      if (unfinished) {
        console.warn(`⚠️  Skipping ${file}: report #${reportNum} belongs to an offer batch-state.tsv marks "${unfinished}": ${UNFINISHED_ROW_WAITS}`);
        if (COMPLETED_REPORT_NUMBERS.has(reportNum)) {
          console.warn(`   batch-state.tsv also has a "completed" row for #${reportNum}: the number was likely handed to two offers by an older batch runner. If this report is the completed offer's, set report_num to "-" on the "${unfinished}" row and re-run.`);
        }
        skipped++;
        refusedAdditions.push(file);
        continue;
      }
      if (UNFINISHED_OFFER_IDS.has(basename(file, '.tsv'))) {
        console.warn(`⚠️  Skipping ${file}: offer #${basename(file, '.tsv')} is not finished in batch-state.tsv: ${UNFINISHED_ROW_WAITS}`);
        skipped++;
        refusedAdditions.push(file);
        continue;
      }

      // #4748: the report cell is copied into the tracker as-is, so a link to a
      // report that is not on disk would otherwise go in silently and only surface
      // later in verify-pipeline. Warn, but still merge: the application record is
      // the user's data and must not be lost or rewritten because a report is
      // missing. Cells with no link (—, N/A, empty) are the documented "no report"
      // convention and are not flagged. Checked against the same two bases
      // verify-pipeline's Check 3 uses (the tracker's own directory, then the data
      // root for legacy root-relative links), so a link warned about here is
      // exactly one verify-pipeline would flag later. resolveReportPath() is NOT
      // used: it strips leading `../` and so can accept a link verify-pipeline
      // rejects (e.g. `../../stray.md`).
      // The rule itself lives in tracker-utils.mjs (findDeadReportLink), shared with
      // verify-pipeline's Check 3 and fix-report-links.mjs: a directory (e.g. a link
      // to `reports/`) is not a report, so a regular file is required.
      const deadLink = findDeadReportLink(addition.report, TRACKER_LINK_DIRS, DATA_ROOT);
      if (deadLink !== null) {
        const linked = deadLink.trim();
        console.warn(`⚠️  ${file}: ${addition.company} — ${addition.role}: report link "${linked}" does not resolve to a file (checked from ${[...TRACKER_LINK_DIRS, DATA_ROOT].join(', ')}) — the row is not rewritten; verify-pipeline will flag it until the report exists`);
        missingReports++;
      }

      const incomingReportTargets = new Set(extractTrackerReportLinks(addition.report, addition.notes).map(link => link.target));
      // The optional metadata guard alone needs the API URL parser. Load its
      // provider graph only for a relevant declaration, not on every merge.
      if (!resolvePostingApi && (declaredEmployerUrl(addition) || existingApps.some(app =>
        (companiesMatch(app.company, addition.company)
          || companiesMatchIgnoringCorporateForm(app.company, addition.company)
          || extractTrackerReportLinks(app.report, app.notes).some(link => incomingReportTargets.has(link.target))) && declaredEmployerUrl(app)))) {
        await loadAtsIdentityParsers();
      }

      // A report number is also a PDF/index key. If it names conflicting
      // employer requisitions, even through the same file, appending a row
      // would preserve the wrong shared key. Keep the artifacts and the TSV
      // pending instead; never rename a report or overwrite the prior row.
      const conflictingReportTarget = [...incomingReportTargets].find(target => existingApps.some(app =>
        extractTrackerReportLinks(app.report, app.notes).some(link => link.target === target)
        && declaredEmployerConflict(app, addition)));
      if (conflictingReportTarget !== undefined) {
        console.error(`❌ ${file}: report #${conflictingReportTarget} names conflicting employer postings; nothing merged for this addition. Keep the reports and correct the report-number collision before re-running.`);
        failedAdditions.push(file);
        continue;
      }

      let duplicate = null;
      // True only for a tier-1 match (report number + company): the one heuristic
      // tier where the addition is provably the same evaluation as the existing
      // row, so its role title may replace the row's. Tier-2 (entry num) and
      // tier-3 (fuzzy role) matches keep the existing title — a fuzzy false
      // positive that also rewrites the title destroys the evidence that two reqs
      // were distinct. Pass 0 (URL) grants the same trust for the same reason; it
      // tracks that separately in `dupReason`.
      let reportNumMatched = false;

      // Pass 0 — the posting URL is the stable natural key. When it hits it is
      // authoritative and no heuristic runs. Tiers 1-3 below remain the fallback
      // for rows with no URL yet. A row's key is read the way the guards below
      // read it, from the report when the cell names no posting: the cell alone
      // missed that row, and the title tiers then appended a second row for the
      // same posting or updated a same-title row from another board.
      //
      // A key that lost (part of) a fragment or is an index page is not a posting
      // on its own: two hash-routed postings on one board can share it.
      // There the role must agree too, or a new evaluation renames and relinks
      // an existing row, Applied included, to a different job. The exception is
      // a `#/job/` route that is the same on both sides: that is one link.
      const addUrl = normalizeUrl(addition.url);
      const addKeyLossy = isLossyPostingKey(addition.url);
      const addRoute = fragmentRouteKey(addition.url);
      let dupReason = null;
      if (addUrl) {
        for (const app of existingApps) {
          const appPostingUrl = postingUrl(app);
          if (normalizeUrl(appPostingUrl) !== addUrl) continue;
          const sameJobRoute = addRoute !== '' && fragmentRouteKey(appPostingUrl) === addRoute;
          if (!sameJobRoute && (addKeyLossy || isLossyPostingKey(appPostingUrl)) && !roleFuzzyMatch(addition.role, app.role)) continue;
          // Exact URL matches can cross company labels and report numbers.
          if (!resolvePostingApi && declaredEmployerUrl(app)) await loadAtsIdentityParsers();
          if (declaredEmployerConflict(app, addition)) continue;
          duplicate = app;
          dupReason = 'url';
          break;
        }
      }

      // Imports already told distinct applications apart (planImport in
      // import-tracker.mjs): the same company and role are one application when
      // either side has no URL or postingUrlRelation() reads the two links as
      // one posting. Recheck that under the tracker lock, for a row merged since
      // the import was planned, and leave any existing row intact. A row whose
      // link is this posting is named before a row with no link, as the planner
      // does.
      if (csvImport) {
        const sameRole = existingApps.filter((app) => normalizeTextKey(app.company) === normalizeTextKey(addition.company)
          && normalizeTextKey(app.role) === normalizeTextKey(addition.role));
        const bothLinked = (app) => Boolean(addUrl && normalizeUrl(postingUrl(app)));
        const alreadyTracked = duplicate
          || sameRole.find((app) => bothLinked(app) && postingUrlRelation(postingUrl(app), addition.url) === 'same')
          || sameRole.find((app) => !bothLinked(app));
        if (alreadyTracked) {
          console.log(`⏭️  Skipping ${file}: application already tracked as #${alreadyTracked.num}`);
          skipped++;
          continue;
        }
      }

      // Guard the report/num/fuzzy fallback against collapsing distinct postings.
      //
      // ONLY TWO PRESENT-AND-DIFFERENT KEYS ARE EVIDENCE. A key that is absent on
      // either side says nothing at all, so it must let the tier proceed and decide
      // on its own signals. This is SQL's three-valued logic: a comparison against
      // an unknown is UNKNOWN, not "different" — the same reason `x = NULL` is never
      // true. The earlier version returned true when the ADDITION had no key, which
      // silently turned "I don't know" into "definitely a different posting" and
      // made every URL-bearing row unmatchable by the documented 9-column TSV: a
      // routine re-evaluation appended a duplicate row instead of updating, both
      // rows pointing at the same report. Record-linkage practice names this
      // directly — treating missing as disagreement is a known bias, not a safe
      // default.
      // Two present-and-different keys are PROOF the rows are distinct postings —
      // but only while both name an EMPLOYER-CONTROLLED board, where one URL is one
      // requisition. An aggregator re-lists a requisition the employer hosts
      // elsewhere, so a single opening routinely carries a LinkedIn URL on the row
      // it entered by and an Indeed or employer-ATS URL on the row a later sighting
      // brought in. Those two keys differ because the two BOARDS differ, which is
      // not information about the posting: it is the same UNKNOWN as an absent key,
      // and must let the tier decide on company and title instead. The project
      // already holds this for the mirror-image case — detect-reposts skips
      // `aggregator: true` companies because "same company + same title" stops
      // meaning "same opening" there (#2703).
      //
      // WITH ONE EXCEPTION, AND IT IS THE POSTING ID. Reading the whole URL as
      // unknown also swallowed two DIFFERENT requisitions listed on the SAME board:
      // LinkedIn 4001 (already Applied) and LinkedIn 4002 folded into one row that
      // still said Applied while pointing at a posting nobody had applied to, with
      // the first report orphaned and no marker — the silent, unrecoverable
      // direction. The narrower and correct signal is the requisition identity the
      // URL carries: two IDs extracted from the SAME aggregator that differ are two
      // postings. Same ID, one side unextractable, or two different aggregators all
      // stay UNKNOWN, so slug-vs-id spellings and uk./www. region hosts keep
      // collapsing and #3652 is preserved. Gating on the HOST instead was measured
      // to split one posting across two rows, which is why the ID is the gate.
      //
      // Between two employer-controlled URLs, a language param on ONE side is not
      // proof of two postings: the bare URL and one that asks for a language are
      // the same page, and the bare URL does not say which language it serves.
      // Two known, different languages are two language versions, which stay
      // two rows (postingUrlRelation in url-key.mjs).
      const urlDiffers = (cand) => {
        if (!addUrl) return false;
        const candPostingUrl = postingUrl(cand);
        if (!normalizeUrl(candPostingUrl)) return false;   // unknown → not evidence
        if (isAggregatorUrl(candPostingUrl) || isAggregatorUrl(addition.url)) {
          const candId = aggregatorPostingId(candPostingUrl);
          const addId = aggregatorPostingId(addition.url);
          // Comparable only on one board: a LinkedIn id and an Indeed id differing
          // says the two BOARDS differ, which is the non-signal above.
          return Boolean(candId && addId && candId.domain === addId.domain && candId.id !== addId.id);
        }
        return postingUrlRelation(candPostingUrl, addition.url) === 'distinct';
      };

      // The heuristic tiers additionally refuse to let an UNKEYED addition claim a
      // row whose posting we do know. That asymmetry is the point of the whole
      // change: tier 1 matches on the report number, which is provable identity, so
      // an absent key there must not block — it is UNKNOWN, not "different", and
      // treating it as different is what made a routine nine-column re-evaluation
      // append a duplicate row. Tiers 2 and 3 match on an entry number or a fuzzy
      // title, which are guesses; there, "this row is a specific known posting and
      // you have not told me which posting you are" is a good reason to stay out.
      //
      // A language param on one side only blocks these tiers too. It is not
      // proof of two postings, so the report tiers above may still match across
      // it, but it is not proof of one either: a bare row SKIPped for its German
      // text and an incoming evaluation of the English version share a title,
      // and folding them would bury the English one under the SKIP.
      const additionReqNum = extractReqNumber(addition.notes);
      const additionJdRef = jdReferenceNote(addition.notes);
      // A terminal row (SKIP, Discarded, Rejected, Offer, Hired) is a recorded
      // decision, not a placeholder waiting for a score.
      const isStoppedRow = (cand) => {
        const stateId = resolveCanonicalStateId(cand.status, _canonicalStates);
        return stateId !== null
          && _canonicalStates.some((s) => s.id.toLowerCase() === stateId && s.terminal);
      };
      const urlBlocksHeuristic = (cand) => {
        if (declaredEmployerConflict(cand, addition)) return true;
        if (urlDiffers(cand)) return true;
        const candPostingUrl = postingUrl(cand);
        // An old stop with no posting, req, or report identity cannot identify
        // a newly keyed opening merely by row number or a similar title. Keep
        // its decision intact; the exact URL/report tiers remain authoritative.
        if ((addUrl || additionReqNum) && !normalizeUrl(candPostingUrl)
          && !extractReqNumber(cand.notes)
          && extractReportNum(cand.report, cand.notes) === null
          && !resolveReportTarget(cand.report)) {
          const state = resolveCanonicalStateId(cand.status, _canonicalStates);
          if (state === 'skip' || state === 'discarded') return true;
        }
        if (!isAggregatorUrl(candPostingUrl) && !isAggregatorUrl(addition.url)
          && postingUrlRelation(candPostingUrl, addition.url) === 'one-sided-language') return true;
        // When only one side names the posting, a title or entry-number guess
        // cannot say whether both describe the same job (#10606). These two
        // evaluations still have to land on the same rows whatever order they
        // are merged in, so the call follows which evaluation is newer:
        //
        // - A keyed addition (the posting URL is known) may claim a keyless
        //   row when it is newer than that row's date. A keyed evaluation
        //   older than the row it would claim stays apart.
        // - A keyless addition never claims a keyed row newer than it. Older
        //   than the row, it folds in only when the row holds a scored
        //   evaluation with its own report, so the older-evaluation branch
        //   below keeps the newer evaluation; otherwise it stays apart.
        // - Two scored evaluations from the same day stay apart whichever
        //   arrives first, so neither evaluation's report is left unlinked; a
        //   placeholder (no score yet) is still completed.
        // - Undated rows cannot be ordered, so the original one-way guard
        //   stands: an unkeyed addition stays out of a row whose posting is known.
        // The exact tiers above (URL, report file, report number) are unaffected.
        const candHasUrl = Boolean(normalizeUrl(candPostingUrl));
        const addHasUrl = Boolean(addUrl);
        if (candHasUrl !== addHasUrl) {
          // A tracker with no URL column, or a pre-URL-column row still short
          // of the header's trailing cells, cannot carry the posting identity
          // this asymmetry reasons about. Only the same-day scored split below
          // treats that missing cell as proof of a different posting; the other
          // date branches still order the evaluations normally.
          // Count cells from the pipes: a row may omit the closing pipe, and
          // split('|').length - 2 would then undercount by one.
          const rawRow = String(cand.raw ?? '');
          const pipeCount = (rawRow.match(/\|/g) || []).length;
          const candDataCells = rawRow.trimEnd().endsWith('|') ? pipeCount - 1 : pipeCount;
          const legacyKeylessLayout = !candHasUrl && (COLMAP.url == null
            || (Number.isInteger(COLMAP.url) && candDataCells < COLMAP.url));
          // A pasted JD reference names one posting. It must match in both
          // arrival orders: a keyed addition may not claim a keyless row that
          // names a different (or no) JD reference, just as an older keyless
          // arrival may not fold into a keyed row whose reference differs.
          const candJdRef = jdReferenceNote(cand.notes);
          if ((additionJdRef || candJdRef) && additionJdRef !== candJdRef) return true;
          // Requisition evidence must also match in both one-sided-URL
          // directions: a keyed row carrying Req: AAA111 cannot accept a
          // keyless row that omits it when the reverse order blocks the keyed one.
          const additionReqForGuard = extractReqNumber(withoutFileNames(addition.notes));
          const candReqNum = extractReqNumber(withoutFileNames(cand.notes));
          if ((additionReqForGuard || candReqNum) && additionReqForGuard !== candReqNum) return true;
          const addDay = String(addition.date ?? '').trim();
          const rowDay = String(cand.date ?? '').trim();
          if (ISO_DAY_RE.test(addDay) && ISO_DAY_RE.test(rowDay)) {
            if (addDay === rowDay) {
              // The Date column cannot order one day. Two scored evaluations
              // stay apart whichever arrives first, so neither report is
              // orphaned; a placeholder (no score yet) is still completed.
              // A legacy identity-less row (no URL column, or a short row from
              // before the URL column) is the same company/title re-evaluation
              // the web save flow updates in place, so it keeps the title match.
              if (!legacyKeylessLayout
                  && !isUnscoreable(addition.score) && !isUnscoreable(cand.score)) return true;
              // A stopped side records a decision, not a placeholder. On a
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
              }
              return false;
            }
            // A terminal row or a terminal addition is a recorded decision, not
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
            }
            if (addHasUrl) {
              // Mirror the keyless branch below: an older keyless arrival
              // folds into a newer keyed row only when the keyed row holds a
              // scored evaluation with its own report. A keyed N/A evaluation
              // must likewise stay apart from an older scored keyless row
              // rather than claim it, so the pair gives the same rows in
              // either merge order.
              return addDay < rowDay || !(reportNum != null && !isUnscoreable(addition.score));
            }
            if (addDay > rowDay) return true;
            const rowReportNum = extractReportNum(cand.report, cand.notes);
            return !(rowReportNum != null && !isUnscoreable(cand.score));
          }
          return candHasUrl && !addHasUrl;
        }
        return false;
      };

      // Two req IDs that are both present and differ prove two postings. A
      // missing ID is unknown here; fuzzyTierMatch separately refuses an
      // addition whose ID the row cannot confirm (#4275).
      const reqNumDiffers = (cand) => {
        const appReqNum = extractReqNumber(cand.notes);
        return Boolean(additionReqNum && appReqNum && additionReqNum !== appReqNum);
      };

      // An employer posts one title in several cities, and without a URL the city
      // is what tells those openings apart. Folding the second into the first
      // moved an Applied row to a job nobody had applied to. Same rule as above:
      // only two cities that are both stated and differ are evidence.
      const statedLocation = (row) => trackerRowLocation(row) || reportPostingLocation(reportFieldForMetadata(row));
      const cityDiffers = (cand) => !(addUrl && postingUrlRelation(postingUrl(cand), addition.url) === 'same')
        && namesDifferentCities(statedLocation(cand), statedLocation(addition));

      // A pasted job description (#7854) has no posting URL. Its `JD:
      // local:jds/…` note is the posting's identity instead, so two different
      // references are two postings, the same evidence as two req numbers.
      // Missing on either side stays unknown.
      const jdRefDiffers = (cand) => {
        const appJdRef = jdReferenceNote(cand.notes);
        return Boolean(additionJdRef && appJdRef && additionJdRef !== appJdRef);
      };

      // Pass 0.5 — the addition's own report link and an existing row's report
      // link resolve to the LITERAL SAME FILE on disk. This is unambiguous proof
      // of identity, stronger than tier 1 below (bracket-number equality): a
      // report file is written once, for one specific posting, so two additions
      // that reference the identical reports/*.md path cannot be two distinct
      // postings that happen to share a number — unlike a bare number match,
      // there is no "report-file sequence vs. tracker-row sequence drifted"
      // explanation available here (#912's reason for tier 1's company guard).
      // So this tier, unlike tier 1, does not require the company to also match.
      //
      // Closes #4506: two concurrent sessions each wrote a TSV addition for the
      // same report, one spelled the company "Revera" and the other "Revera
      // (Cogir Senior Living)" — different enough that tier 1's company guard
      // refused the match, so a second tracker row was appended pointing at the
      // exact same report file. A same-file match here needs no such guard.
      if (!csvImport && !duplicate) {
        const addPath = resolveReportPath(addition.report);
        if (addPath) {
          // addPath is already a confirmed file, so an existing row whose link
          // resolves to the same string names that same file: no stat needed,
          // and no canonical inspection either — the spelling settles it, and a
          // row that spells addPath inherits addPath's containment. Statting (or
          // resolving) every row here cost syscalls per tracker row for each
          // addition, under the tracker lock.
          duplicate = existingApps.find(app => resolveReportTarget(app.report) === addPath && !urlDiffers(app));
          if (duplicate) { dupReason = 'report-file'; reportNumMatched = true; }
        }
      }

      if (!csvImport && !duplicate && reportNum) {
        // Report-number match must also confirm company (#912). Report-file
        // sequence and tracker-row sequence are independent, so the same number
        // appearing for two different companies is sequence drift, not a duplicate.
        // Without the company guard, a NewCo TSV with report [1] silently overwrites
        // the existing tracker row [1] belonging to an unrelated company.
        duplicate = existingApps.find(app => {
          const existingReportNum = extractReportNum(app.report, app.notes);
          // Provable tier: only a CONFLICT disqualifies, never a missing key.
          return existingReportNum === reportNum && companiesMatch(app.company, addition.company)
            && !urlDiffers(app) && !declaredEmployerConflict(app, addition);
        });
        if (duplicate) reportNumMatched = true;
      }

      // True when this match would point a submitted row at a posting the URLs
      // do not show is the same one. Exact URL, same report, same aggregator
      // id, and an aggregator sighting of an employer URL are not retargets.
      const wouldRetargetSubmittedRow = (row) => {
        if (dupReason === 'url' || dupReason === 'report-file' || reportNumMatched) return false;
        if (!addUrl) return false;
        const rowUrl = postingUrl(row);
        // A placeholder, a local:jds pointer, or a report that names no posting
        // is not a URL this guard can compare. The title match still decides.
        if (!normalizeUrl(rowUrl)) return false;
        if (normalizeUrl(rowUrl) === addUrl) return false;
        if (isAggregatorUrl(rowUrl) && isAggregatorUrl(addition.url)) {
          const rowId = aggregatorPostingId(rowUrl);
          const addId = aggregatorPostingId(addition.url);
          if (rowId && addId && rowId.domain === addId.domain && rowId.id === addId.id) return false;
        }
        if (normalizeUrl(rowUrl) && !isAggregatorUrl(rowUrl) && isAggregatorUrl(addition.url)) return false;
        if (!isAggregatorUrl(rowUrl) && !isAggregatorUrl(addition.url)
            && postingUrlRelation(rowUrl, addition.url) === 'same') return false;
        return true;
      };

      // True when both rows carry a posting URL, the URLs differ, and the pair
      // crosses boards: at least one is an aggregator, and the two are not on
      // the same aggregator board. urlDiffers() reads such a pair as UNKNOWN
      // (#3652), which leaves the fuzzy title as the only evidence. Two URLs on
      // one aggregator are not a cross-board pair even when neither carries an
      // id: urlDiffers() already separates two different ids there, and a
      // board with no id rule (Dice) spells one posting with or without `src`.
      const crossBoardUnknown = (cand) => {
        const candPostingUrl = postingUrl(cand);
        const candUrl = normalizeUrl(candPostingUrl);
        if (!addUrl || !candUrl || candUrl === addUrl) return false;
        const candBoard = aggregatorDomain(candPostingUrl);
        const addBoard = aggregatorDomain(addition.url);
        if (!candBoard && !addBoard) return false;
        return candBoard !== addBoard;
      };

      // Remember the first submitted row this posting must not retarget.
      // Entry number and the fuzzy title search both skip it, then the search
      // continues. Warn once, after those tiers, and only when nothing else matched.
      let protectedSubmitted = null;
      const skipProtectedSubmitted = (app) => {
        if (!(submittedStatus(app.status) && wouldRetargetSubmittedRow(app))) return false;
        if (!protectedSubmitted) protectedSubmitted = app;
        return true;
      };

      // The fuzzy company + role tier's test. The entry-number tier below runs
      // it too, so the two tiers keep one set of guards.
      const fuzzyTierMatch = (app, widenToCorporateForm) => {
        // Corporate-form variants of one employer are accepted only by the
        // fuzzy tier's second pass (widenToCorporateForm, #3665). A report or
        // entry number match with a wider company match would let sequence
        // drift across two employers write to the wrong row, so the entry-number
        // tier passes false. This test already requires a fuzzy role match, and
        // the req-number and URL guards below still get to prove the rows distinct.
        if (!companiesMatch(app.company, addition.company)
            && !(widenToCorporateForm && companiesMatchIgnoringCorporateForm(app.company, addition.company))) return false;
        if (!roleFuzzyMatch(addition.role, app.role)) return false;
        // Two different posting URLs are two different postings — a fuzzy title
        // collision must never collapse them. This is the structural version of
        // the #1524 req-number guard, and the tier where an unkeyed addition is
        // also held back from claiming a row whose posting is known.
        if (urlBlocksHeuristic(app)) return false;
        // Across two boards the URLs say nothing, so the title is the only
        // evidence left, and the leniency roleFuzzyMatch allows ("Senior" or
        // "Principal" on one title alone) is too weak to fold two postings on.
        // "Technical Account Manager" on Built In folded into an employer row
        // for "Senior Technical Account Manager" with its own req number,
        // taking over that row's report link. Fail toward a second row.
        if (crossBoardUnknown(app) && !senioritiesAgree(addition.role, app.role)) return false;
        // Cross-channel guard (#1596): unknown-employer rows (`?`) all normalize
        // to the same empty company key, but the same role via two DIFFERENT
        // agencies is two real submissions — merging them silently is exactly
        // the double-submission hazard the Via column exists to surface. Only
        // the same channel (the agency re-blasting one listing) is a duplicate.
        // Via comparison is Unicode-aware (#1603): normalizeCompany() would
        // collapse distinct non-Latin agency names to the same empty key.
        //
        // ON A TRACKER THAT HAS A VIA COLUMN, both vias must be PRESENT and equal,
        // not merely equal (#3410). Rejecting only on a difference let two empty
        // ones compare equal, so two unrelated `?` rows with no Via fell through
        // to the fuzzy title match and merged. Measured: an existing
        // `? / Program Manager` (4.2, Applied, report [1]) and an unrelated
        // `? / Senior Program Manager` became ONE row carrying the addition's
        // date, score, PDF flag and report link, with the surviving note calling
        // report [1] "Superseded" — which it was not. The tracker is gitignored
        // and no .bak is written, so nothing recovers it.
        //
        // This is the same three-valued logic Pass 0 states above — an absent key
        // is UNKNOWN, never "equal" — landing the other way here, on purpose.
        // There, company and role still carry identity, so an unknown URL must not
        // block a tier that has other evidence. Here the company key is empty BY
        // CONSTRUCTION: `?` means "employer not disclosed", so a fuzzy role match
        // is all that is left, and it is not identity. With nothing to tell the
        // channels apart, not merging is the recoverable answer — a visible
        // duplicate row the user can fix, rather than a silent overwrite of a row
        // whose report link now points at a different job.
        //
        // GATED ON THE COLUMN EXISTING, because without it every row parses with
        // via='' and the addition's own tag is cleared on purpose (see the
        // --migrate-via warning above): empty-vs-empty is then the NORMAL state
        // for a genuine same-agency re-blast, not a missing signal, and requiring
        // a value would turn every legacy re-blast into a duplicate row. On that
        // layout there is nothing to compare, so the pre-existing behaviour
        // stands and `--migrate-via` is the way to get the guard.
        if (COLMAP.via != null
            && (String(addition.company).trim() === '?' || String(app.company).trim() === '?')) {
          const additionVia = normalizeVia(addition.via || '');
          const appVia = normalizeVia(app.via || '');
          if (!additionVia || !appVia || additionVia !== appVia) return false;
        }
        // Legacy layout (no Via column): the original difference-only guard, which
        // is all the information available there.
        if (COLMAP.via == null
            && (String(addition.company).trim() === '?' || String(app.company).trim() === '?')
            && normalizeVia(addition.via || '') !== normalizeVia(app.via || '')) return false;
        // Req/job-number guard (#1524, widened by #4275): a similarly-worded
        // title at the same company can still be a genuinely distinct posting
        // when a req/job number in the Notes column proves it (employers like
        // TD commonly run concurrent near-identical L&D/HR titles distinguished
        // only by req#). Originally this only counted when BOTH sides carried
        // an extractable number and they disagreed — an existing row written
        // before req numbers were consistently captured has none, so a new
        // addition FOR A GENUINELY DIFFERENT POSTING that happens to have a req
        // number fell through to "not proven distinct" and got silently merged,
        // corrupting the old row's date/score/report/notes.
        //
        // The fix is direction-sensitive, not symmetric: only block when the
        // ADDITION carries a number the existing row can't confirm or deny.
        // The other direction — existing row has a req number, addition does
        // not — is the ordinary re-evaluation shape (a fresh TSV re-scoring the
        // same posting typically writes new commentary like "re-scored: JD
        // refreshed" without repeating the req number already sitting in the
        // row's Notes) and must keep merging; blocking that direction too would
        // turn every such re-eval into a spurious duplicate row instead.
        const appReqNum = extractReqNumber(app.notes);
        if (reqNumDiffers(app)) return false;
        if (jdRefDiffers(app)) return false;
        if (additionReqNum && !appReqNum) return false;
        if (cityDiffers(app)) return false;
        return true;
      };

      if (!csvImport && !duplicate) {
        // Exact entry number match — but only when the company also matches.
        // The TSV `num` doubles as the tracker row id, yet report-file numbering
        // and tracker-row numbering can drift out of sync (e.g. reports maxed at
        // 067 while the tracker was already at #69). A bare num collision across
        // *different* companies is that drift, not a duplicate — matching on num
        // alone silently merges a brand-new role into an unrelated existing row.
        //
        // A num collision at the same company is not on its own evidence that
        // the addition is the same posting (#8091): the number can be a
        // hand-computed "max + 1", a legacy headerless TSV value, or a number
        // re-reserved after its stale sentinel was collected, and a row with
        // no URL (or an aggregator URL, which reads UNKNOWN at #3652) has
        // nothing else to veto on. So the row must also pass the fuzzy tier's
        // whole test (fuzzyTierMatch, exact company only): the number only
        // picks which of the rows that pass it is updated. That includes the
        // Via guard (#1596: one role via two agencies is two submissions) and
        // the one-sided req guard (#1524/#4275: an addition with a req number
        // the row cannot confirm is not proven to be that row). A visible
        // duplicate the user can merge is safer than a silent overwrite of the
        // row's score, date, report and notes. A legitimate re-evaluation of
        // one posting still matches: it carries the row's title as well as its
        // number, and a req number only when the row has the same one.
        duplicate = existingApps.find(app =>
          app.num === addition.num && fuzzyTierMatch(app, false) && !skipProtectedSubmitted(app)
        );
      }

      if (!csvImport && !duplicate) {
        // Company + role fuzzy match
        // Two passes, exact company first. With a single find() the wider
        // corporate-form comparison (#3665) let an EARLIER "Acme Technologies" row
        // claim an addition for "Acme" while an exact "Acme" row sat further down
        // the table: the duplicate that comparison exists to prevent was written
        // to a second time and the exact row never updated.
        // Skip a submitted row this posting must not retarget and keep looking,
        // same as the entry-number tier above.
        const fuzzyCandidate = (app, widenToCorporateForm) => {
          if (!fuzzyTierMatch(app, widenToCorporateForm)) return false;
          return !skipProtectedSubmitted(app);
        };
        duplicate = existingApps.find(app => fuzzyCandidate(app, false))
          || existingApps.find(app => fuzzyCandidate(app, true));
      }

      if (!duplicate && protectedSubmitted) {
        console.warn(
          `⚠️  ${file}: #${protectedSubmitted.num} is ${protectedSubmitted.status} and this posting is not the same URL. Left that row unchanged and added a new one.`,
        );
      }

      // A protected match that still got selected is cleared here. The tiers
      // above already skipped those rows, so this does not warn twice.
      if (duplicate && submittedStatus(duplicate.status) && wouldRetargetSubmittedRow(duplicate)) {
        console.warn(
          `⚠️  ${file}: #${duplicate.num} is ${duplicate.status} and this posting is not the same URL. Left that row unchanged and added a new one.`,
        );
        duplicate = null;
      }

      if (duplicate) {
        // An unscoreable re-evaluation (N/A/—/-) carries no score to write through. Its
        // score parses to 0, so the downgrade path below would read it as a genuine
        // zero and overwrite a real score with the sentinel — unrecoverably, since
        // the tracker is gitignored and no .bak is written (#2803). A failed fetch is
        // "no new score", not "scored zero": leave the row's score, report and PDF as
        // they stand. When the row itself is not yet scored there is nothing to lose,
        // so let the normal path refresh its date/notes/report from the re-eval.
        if (isUnscoreable(addition.score) && !isUnscoreable(duplicate.score)) {
          console.log(
            `⏭️  Skipping ${file}: re-eval of #${duplicate.num} ${addition.company} — `
            + `${addition.role} produced no score (${String(addition.score).trim()}); `
            + `keeping ${duplicate.score}`,
          );
          skipped++;
          continue;
        }
        const newScore = parseScore(addition.score);
        const oldScore = parseScore(duplicate.score);
        const oldReportNum = extractReportNum(duplicate.report, duplicate.notes);

        // The row already holds this evaluation: same report, date and score, and
        // the addition's notes are already on the row. That is the same TSV
        // arriving a second time: a run killed after the tracker write and before
        // the TSVs moved to merged/, or a merged/ that could not be created. No
        // re-evaluation happened, so the row gets no `Re-eval {date} (x→x)` marker
        // (reeval-candidates.mjs reads one as a real re-evaluation) and keeps its
        // Notes as they stand, including anything set-status added since. The rest
        // of the update still runs, so a pure replay writes the same row again
        // while a corrected URL, title or location in the TSV still lands. An
        // addition for the same report that brings a new note (a concurrent
        // session's re-run, #4506) is a re-evaluation as before.
        const replay = reportNum != null && reportNum === oldReportNum
          && String(addition.date).trim() === String(duplicate.date).trim()
          && newScore === oldScore
          && notesAlreadyHold(duplicate.notes, addition.notes);

        // The row holds a newer evaluation of this posting than the addition.
        // Files merge in filename order, which mixes batch offer ids with report
        // numbers, and a stranded or late TSV can arrive after its successor. Writing
        // it through would put the older score, date and report back on the row.
        // The row keeps its evaluation; the late report is recorded the way a
        // replaced one is (`Superseded report [N]`), so verify-pipeline still
        // counts it as referenced and the row says where it went. Only a row that
        // carries a scored, dated evaluation with its own report is protected: an
        // unscored row has nothing to lose, and the same day cannot be ordered
        // from the Date column, so those keep the write-through below. An earlier
        // date under the row's own report number is older too; there the report
        // is already on the row, so nothing is recorded.
        //
        // The posting's identity is not part of the evaluation. When the addition
        // matched by its report or URL, what identifies the posting and is
        // missing from the row is kept, so a later evaluation of a different
        // opening with the same title is not paired with this row by the fuzzy
        // tiers: its employer URL fills an empty URL cell or replaces an
        // aggregator one (an aggregator URL never becomes the key, as in the
        // update below), and its `JD: local:jds/…` reference and req number go
        // into Notes when the row has none. Any other URL the row does not
        // already key on is named in a warning.
        const additionDay = String(addition.date).trim();
        const rowDay = String(duplicate.date).trim();
        if (oldReportNum != null
            && !isUnscoreable(duplicate.score)
            && ISO_DAY_RE.test(additionDay) && ISO_DAY_RE.test(rowDay) && additionDay < rowDay) {
          const recorded = reportNum != null
            && [...String(duplicate.notes ?? '').matchAll(/Superseded report \[(\d+)\]/gi)]
              .some((m) => parseInt(m[1], 10) === reportNum);
          console.log(
            `⏭️  ${file}: #${duplicate.num} holds a newer evaluation (report ${oldReportNum}, ${rowDay}) `
            + `than this one (${reportNum != null ? `report ${reportNum}, ` : ''}${additionDay}); kept the row's evaluation`,
          );
          const recordsReport = reportNum != null && reportNum !== oldReportNum;
          const provenMatch = reportNumMatched || dupReason === 'url';
          // With no report link and a match that is a guess, the TSV may be the
          // only record of a different opening, and archiving it would leave
          // nothing for verify-pipeline to flag. It stays in the additions
          // folder, like any refused addition, until someone decides.
          if (reportNum == null && !provenMatch) {
            console.warn(
              `⚠️  ${file}: left in place for review. It is older than #${duplicate.num}'s evaluation, has no `
              + 'report link, and did not match by URL, so it may be a different opening. Delete it if it is '
              + `#${duplicate.num}'s posting; otherwise add its URL or report link and run merge-tracker again`,
            );
            skipped++;
            refusedAdditions.push(file);
            continue;
          }
          // The cell must read back as the same posting: cell() rewrites a `|`
          // in a URL to ` / `, and a key that changes on the way in is worse
          // than the one the row has.
          const urlRoundTrips = Boolean(normalizeUrl(addition.url))
            && normalizeUrl(extractCellUrl(formatUrlCell(addition.url))) === normalizeUrl(addition.url);
          const fillUrl = COLMAP.url != null && provenMatch
            && (isUnsetUrlCell(duplicate.url) || isAggregatorUrl(duplicate.url))
            && urlRoundTrips && !isAggregatorUrl(addition.url);
          // Both sides are read without file names (withoutFileNames above), and
          // the req number is written where the row reads it back (see below).
          let reqClause = '';
          let jdClause = '';
          if (provenMatch) {
            const req = withoutFileNames(addition.notes).match(REQ_NUMBER_RE);
            if (req && !extractReqNumber(withoutFileNames(duplicate.notes))) reqClause = req[0].trim();
            const jdRef = jdReferenceNote(addition.notes);
            if (jdRef && !jdReferenceNote(duplicate.notes)) jdClause = `JD: ${jdRef}`;
          }
          const keepsIdentity = Boolean(reqClause || jdClause);
          if (fillUrl) {
            console.log(`   ↳ ${isUnsetUrlCell(duplicate.url) ? 'filled' : 'replaced'} #${duplicate.num}'s `
              + `${isUnsetUrlCell(duplicate.url) ? 'empty' : 'aggregator'} URL cell with ${addition.url}`);
          } else if (normalizeUrl(addition.url)
              && normalizeUrl(addition.url) !== normalizeUrl(postingUrl(duplicate))) {
            console.warn(
              `⚠️  ${file}: its URL ${addition.url} was not applied to #${duplicate.num}, `
              + `which keeps ${normalizeUrl(postingUrl(duplicate)) ? postingUrl(duplicate) : 'no URL'}`,
            );
          }
          if (!recordsReport && !notesAlreadyHold(duplicate.notes, addition.notes)) {
            console.warn(
              `⚠️  ${file}: its notes${keepsIdentity ? ', other than what identifies the posting,' : ''} `
              + `were not written to #${duplicate.num} (an older evaluation `
              + `${reportNum == null ? 'with no report link' : 'of the report already on the row'}); `
              + 'add them with set-status --note if they still apply',
            );
          }
          // Only a URL match proves a different report is this posting's
          // history, and only when it links a different file. A report-file
          // match is the same report file under another number, so there is no
          // other report to record. Any other match is a
          // guess, so the report is not attested on the row: verify-pipeline
          // then lists it as an orphan, where it can be reviewed.
          // A URL match is found before the report-file tier runs, so the same
          // file under another number is checked here too.
          // On a layout with no Report column the row's link is in Notes.
          const additionTarget = resolveReportTarget(reportFieldForMetadata(addition));
          const sameReportFile = Boolean(additionTarget)
            && additionTarget === resolveReportTarget(reportFieldForMetadata(duplicate));
          const writeNote = recordsReport && !recorded && dupReason === 'url' && !sameReportFile;
          if (recordsReport && !recorded && !provenMatch) {
            console.warn(
              `⚠️  ${file}: report ${reportNum} was not linked to #${duplicate.num}: the match is not by its URL `
              + 'or report, so it may be a different posting; verify-pipeline will list the report as an orphan '
              + '(the TSV is kept in merged/)',
            );
          }
          // An older keyless addition can record that an application was submitted
          // (Applied or later). The row keeps its newer evaluation, but that status
          // must not be lost: carry it onto the surviving row. A status the row
          // already reached is not regressed, and a stopped row is left alone.
          const carryStatus = !addUrl && !isStoppedRow(duplicate) && submittedStatus(addition.status)
            && !submittedStatus(duplicate.status) ? addition.status : '';
          // Carry the submitted addition's application date with its status:
          // the surviving row keeps its newer evaluation date, and
          // resolveAppliedDate() reads this marker from Notes instead. Without
          // it the follow-up clock resets to the evaluation date.
          const carryAppliedDate = carryStatus && !appliedDateMarker(duplicate.notes)
            ? appliedDateMarker(addition.notes) : '';
          if (writeNote || fillUrl || keepsIdentity || carryStatus) {
            // A clause after a trailing Location label is joined with `; `, as
            // mergeNotes() does: the dashboard reads the label to the next `;`.
            const appendClause = (notes, clause) => {
              const prevNotes = String(notes ?? '').trim();
              const base = ['—', '-', 'N/A'].includes(prevNotes) ? '' : prevNotes.replace(/\s*\.\s*$/, '');
              return !base ? clause
                : (/\blocation:[^;]*$/i.test(prevNotes) ? `${prevNotes}; ${clause}` : `${base}. ${clause}`);
            };
            let notes = duplicate.notes;
            if (reqClause) {
              // Appended, unless a file name earlier in Notes would then be read
              // first; the req number then leads the cell.
              const appended = appendClause(notes, reqClause);
              notes = extractReqNumber(appended) === extractReqNumber(reqClause)
                ? appended : `${reqClause}. ${String(notes ?? '').trim()}`;
            }
            if (jdClause) notes = appendClause(notes, jdClause);
            if (carryAppliedDate) notes = appendClause(notes, carryAppliedDate);
            if (writeNote) {
              notes = appendClause(notes, `Superseded report [${reportNum}] (older evaluation, ${additionDay}, ${newScore}/5)`);
            }
            if (writeNote || keepsIdentity) warnNoteUnwritten(file, addition, notes);
            const keptLine = buildRow({ ...duplicate, notes, ...(carryStatus ? { status: carryStatus } : {}), ...(fillUrl ? { url: addition.url } : {}) });
            if (replaceTrackerLine(duplicate.raw, keptLine)) {
              const refreshed = parseAppLine(keptLine);
              if (refreshed) Object.assign(duplicate, refreshed);
              else duplicate.raw = keptLine;
              appliedAdditions.add(file);
            } else {
              console.error(
                `❌ ${file}: could not locate tracker row #${duplicate.num} `
                + `(${duplicate.company} — ${duplicate.role}) to record `
                + `${writeNote ? `report ${reportNum}` : 'what identifies its posting'}; this addition was NOT merged.`,
              );
              failedAdditions.push(file);
              continue;
            }
          }
          skipped++;
          continue;
        }

        // A re-evaluation writes through in BOTH directions. A lower score is not
        // noise to discard — it is newer information, and often the most valuable
        // kind: a targeting/policy change, a freshly-discovered staleness signal (a
        // requisition turning out to be a year old), or a gap re-weighted from
        // "ramp-up item" to "decisive gate". The former `newScore > oldScore` gate
        // sent all of those to a bare `else`, so the tracker kept asserting a stale
        // optimistic score, the new report was orphaned, and the TSV was archived to
        // merged/ as if it had landed (#2411). Equal scores write through too, since
        // the notes and report link are still fresher than what the row holds.
        //
        // Because the fuzzy matcher can mis-pair genuinely different roles (see
        // role-matcher.mjs — "Senior" is a stopword and short tokens are dropped), a
        // downgrade records the superseded report number so a bad match stays
        // recoverable from the tracker alone. mergeNotes() keeps the existing cell
        // verbatim and first, so a second downgrade preserves the earlier marker
        // rather than overwriting it.
        const downgrade = newScore < oldScore;
        const supersededNote = downgrade && oldReportNum && oldReportNum !== reportNum
          ? `Superseded report [${oldReportNum}] (was ${oldScore}/5)`
          : '';

        if (replay) {
          console.log(
            `🔄 Update: #${duplicate.num} ${addition.company} — ${addition.role}: already holds this evaluation `
            + `(report ${reportNum}, ${String(addition.date).trim()}); no re-evaluation recorded`,
          );
        } else {
          console.log(
            `${downgrade ? '🔽' : '🔄'} Update: #${duplicate.num} ${addition.company} — ${addition.role} (${oldScore}→${newScore})`
            + (downgrade ? ' — DOWNGRADE, re-eval scored lower' : ''),
          );
        }
        // The PDF flag describes the row's report, and this branch replaces that
        // report link. Inheriting duplicate.pdf across a report change carried the
        // superseded report's check onto the new one: the row claimed a tailored
        // PDF for a report that has none (#2594). A live PDF still filed under the
        // previous report is re-keyed onto the new report first, so the formula
        // below still means the linked report is in the index. Fall back to the
        // existing flag only when the report is unchanged.
        // reportChanged is "different, including one side absent". Requiring both
        // sides to be set left a row whose report cell is `—` looking unchanged,
        // because oldReportNum was null, and the stale check survived. A `—` row
        // with a check is what an entry looks like before it is evaluated. Both
        // absent stays unchanged.
        const reportChanged = String(reportNum ?? '') !== String(oldReportNum ?? '');
        if (reportChanged) await rekeyLivePdf(pdfIndex, oldReportNum, reportNum);
        const pdf = reportNum && pdfIndex.has(String(reportNum))
          ? '✅'
          : (reportChanged ? '❌' : duplicate.pdf);
        // Which URL the row keys on after this update (#6621). The incoming URL
        // wins by default: a re-evaluation names the posting it read, and a row
        // that entered by an aggregator moving to the employer's own board is the
        // direction AGENTS.md asks for. The exception is the reverse: the row
        // already keys on an employer-controlled URL and the addition brings an
        // aggregator listing. The employer URL is canonical ("Aggregator Listings
        // -- Confirm at the Employer"), and an aggregator key is weaker evidence
        // in every later merge (urlDiffers above reads it as unknown), so the row
        // keeps its key and the aggregator URL is recorded in Notes instead.
        //
        // The row's key is postingUrl(), not the cell alone. A row with an empty
        // URL cell keys on its report's URL, and this update replaces that report
        // link, so the cell is the only place left to keep the employer URL. A
        // tracker with no URL column has no such place, so it is left as before.
        const rowUrl = postingUrl(duplicate);
        const keepRowUrl = COLMAP.url != null
          && Boolean(normalizeUrl(rowUrl)) && !isAggregatorUrl(rowUrl)
          && isAggregatorUrl(addition.url);
        if (keepRowUrl) {
          console.log(`   ↳ kept employer URL ${rowUrl}; aggregator URL ${addition.url} not used as the key`);
        }
        const mergedNotes = replay
          ? String(duplicate.notes ?? '')
          : mergeNotes(duplicate.notes, addition, oldScore, newScore, supersededNote);
        // Checked against the merged Notes, so a sighting the addition's own Notes
        // already state in this update is not written a second time.
        const sightingNote = keepRowUrl ? aggregatorSightingNote(mergedNotes, addition.url) : '';
        // A trailing Location label runs to the next `;` for the dashboard's
        // reader, so a clause after it is joined with `; `, as mergeNotes() does.
        // Only a replay leaves Notes ending in one here.
        const updatedNotes = !sightingNote ? mergedNotes
          : /\blocation:[^;]*$/i.test(mergedNotes) ? `${mergedNotes}; ${sightingNote}`
            : `${mergedNotes.replace(/\s*\.\s*$/, '')}. ${sightingNote}`;
        warnNoteUnwritten(file, addition, updatedNotes);
        // The title the row had before this update: a URL match may rename the
        // row (the employer edited a live posting's title). The reconciliation
        // below only folds a keyless row that was kept apart from THIS posting
        // under the title it already had; a keyless row that shares only the
        // incoming title was a separate posting all along.
        const priorRole = duplicate.role;
        const updatedLine = buildRow({
          num: duplicate.num, date: addition.date,
          // A corporate-form match (#3665) pairs the row with a VARIANT spelling of
          // its employer, so the row keeps the name it was filed under, the same
          // rule the fuzzy tiers apply to the role below. Renaming it breaks every
          // company-keyed join (company-history, blacklist, follow-ups,
          // linkedin-join) and, on a table already holding both spellings, leaves
          // two rows under one literal name. An exact, URL or report match carries
          // the incoming spelling, as before.
          company: (reportNumMatched || dupReason === 'url' || companiesMatch(duplicate.company, addition.company))
            ? addition.company : duplicate.company,
          // A URL match is a CONFIRMED same-posting identity, so the incoming title
          // is authoritative the same way a report-number match is — employers do
          // edit a live posting's title. The fuzzy tiers stay conservative and keep
          // the existing role, since there the pairing is only a guess.
          role: (reportNumMatched || dupReason === 'url') ? addition.role : duplicate.role,
          via: addition.via || duplicate.via || '—',
          // A value already on the row (typed by hand, or an earlier merge) wins
          // over the report's; the report only fills a row that has none.
          location: addition.location
            || (duplicate.location && duplicate.location !== '—' ? duplicate.location : '')
            || reportPostingLocation(addition.report) || '—',
          score: addition.score, status: duplicate.status, pdf,
          report: addition.report,
          notes: updatedNotes,
          // Preserve the row's unmapped custom-column cells across the rebuild.
          raw: duplicate.raw,
          // Carry the key forward. Without this the update path rewrites the row
          // with an empty URL cell and the posting loses the very key that matched
          // it, silently demoting every later merge back to the fuzzy tiers.
          url: keepRowUrl ? rowUrl : (addition.url || duplicate.url || ''),
        });
        if (replaceTrackerLine(duplicate.raw, updatedLine)) {
          // Refresh the cached row from the line just written (#2392). `raw` was
          // captured when applications.md was parsed and used to be left stale
          // after the write, so a SECOND addition matching this same row found
          // nothing at indexOf(), fell through a branch with no else, and was
          // archived as merged — the evaluation was gone with no warning and no
          // recoverable copy (the tracker is gitignored and no .bak is written).
          // The stale `score` was just as damaging: the second comparison read
          // the pre-update score, so which of several re-evaluations survived
          // depended on TSV filename sort order. Re-parsing the written line is
          // the faithful refresh — the cached row then holds exactly what a fresh
          // read of the tracker would produce. syncPdfFlags() has always kept its
          // cache in step this way; the update path did not.
          const refreshed = parseAppLine(updatedLine);
          if (refreshed) Object.assign(duplicate, refreshed);
          else duplicate.raw = updatedLine;
          updated++;
          appliedAdditions.add(file);
          // A keyed row that just received a newer evaluation can now be newer
          // than a keyless row for the same company and title that was kept
          // apart before. Fold that keyless row in the same way the heuristic
          // guard would have folded a keyless addition arriving now, so a
          // sequence like K1, U2, K3 gives the same evaluation rows in any
          // merge order. Only Evaluated rows without a URL are reconciled; a
          // submitted row's application is never removed.
          if (addUrl && dupReason === 'url'
              && !isStoppedRow(duplicate)
              && ISO_DAY_RE.test(additionDay) && ISO_DAY_RE.test(rowDay) && additionDay > rowDay) {
            // The refreshed survivor keeps the identity it already held: a
            // re-evaluation that omits the requisition number or JD reference
            // leaves the row's existing Notes in place. Compare every candidate
            // with that retained identity too, so a keyless row whose own
            // requisition or JD reference conflicts with the survivor, or that
            // omits one the survivor carries, stays. Requisition numbers are
            // read without file names, as the arrival guard does.
            const survivorReqNum = extractReqNumber(withoutFileNames(duplicate.notes));
            const survivorJdRef = jdReferenceNote(duplicate.notes);
            const conflictsWithSurvivor = (app) => {
              const appReqNum = extractReqNumber(withoutFileNames(app.notes));
              if ((appReqNum || survivorReqNum) && appReqNum !== survivorReqNum) return true;
              const appJdRef = jdReferenceNote(app.notes);
              return Boolean((appJdRef || survivorJdRef) && appJdRef !== survivorJdRef);
            };
            // Content the merge did not write is the user's to deduplicate: a
            // Notes entry another writer joined with '; ' (set-status --note),
            // or a value in a column this script never writes (a custom
            // column). Deleting such a row would lose edits no archived TSV
            // holds, so it is left in place.
            // The first Notes entry is the evaluation's own note unless the user
            // edited it. Each applied addition is archived under merged/, so the
            // note that evaluation wrote is still on record there; when the row's
            // first entry no longer matches it (or the evaluation wrote none,
            // e.g. —), that entry is the user's and the row is kept.
            // Each applied addition is archived under merged/, so the note that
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
                const remember = (parsed) => {
                  if (!parsed) return;
                  // buildRow writes Notes through cell(), which rewrites a literal
                  // pipe to ' / ' and folds newlines and control characters; the
                  // archived TSV keeps the raw spelling, so normalize it the same
                  // way before any provenance comparison reads it.
                  parsed = { ...parsed, notes: cell(parsed.notes) };
                  const num = extractReportNum(parsed.report, parsed.notes);
                  if (num != null && !archivedAdditions.has('n:' + num)) archivedAdditions.set('n:' + num, parsed);
                  const target = extractTrackerReportLinks(parsed.report, parsed.notes)[0]?.target;
                  if (target && !archivedAdditions.has('t:' + target)) archivedAdditions.set('t:' + target, parsed);
                };
                try {
                  for (const name of readdirSync(MERGED_DIR)) {
                    if (!name.endsWith('.tsv') || name.startsWith('._')) continue;
                    try {
                      remember(parseTsvContent(readFileSync(join(MERGED_DIR, name), 'utf-8'), name, true));
                    } catch {}
                  }
                } catch {}
                // Additions applied earlier in this run are not in merged/ yet
                // (archiving happens after the loop), so seed their notes here
                // too; otherwise batch grouping changes the reconciliation.
                for (const [name, content] of readContents) {
                  if (!appliedAdditions.has(name) || name === file
                      || failedAdditions.includes(name) || refusedAdditions.includes(name)) continue;
                  try { remember(parseTsvContent(content, name, true)); } catch {}
                }
              }
              const num = extractReportNum(app.report, app.notes);
              if (num != null && archivedAdditions.has('n:' + num)) return archivedAdditions.get('n:' + num);
              const target = extractTrackerReportLinks(app.report, app.notes)[0]?.target;
              return target ? archivedAdditions.get('t:' + target) : undefined;
            };
            const userOwnedRow = (app) => {
              const archived = archivedEvaluation(app);
              const sameNotesText = (a, b) => {
                const fold = (v) => cell(v).replace(/\s+/g, ' ').replace(/\.+$/, '').trim();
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
                if (reported) {
                  // The generated link is relative to the tracker (../reports/...); compare
                  // normalized links so the archived root-relative reports/... spelling matches.
                  const reportLink = normalizeReportLink(reported[1]);
                  return sameNotesText(reportLink, normalizeReportLink(app.report))
                    || sameNotesText(reportLink, normalizeReportLink(archived?.report));
                }
                // The older-evaluation marker names an addition still on record.
                // Only the complete merge-written forms count, with the values the
                // marker records matching that archived addition: a prefix match would
                // accept user text appended after the marker as merge-written.
                const supersededOlder = f.match(/^Superseded report \[(\d+)\] \(older evaluation, (\d{4}-\d{2}-\d{2}), (\d+(?:\.\d+)?)\/5\)$/i);
                if (supersededOlder) {
                  const recorded = archivedAdditions.get('n:' + supersededOlder[1]);
                  return Boolean(recorded)
                    && String(recorded.date ?? '').trim() === supersededOlder[2]
                    && scoreMatches(supersededOlder[3], recorded.score);
                }
                const supersededDowngrade = f.match(/^Superseded report \[(\d+)\] \(was (\d+(?:\.\d+)?)\/5\)$/i);
                if (supersededDowngrade) {
                  const recorded = archivedAdditions.get('n:' + supersededDowngrade[1]);
                  return Boolean(recorded) && scoreMatches(supersededDowngrade[2], recorded.score);
                }
                if (/^Superseded report \[/i.test(f)) return false;
                // A pasted-JD reference an archived evaluation wrote.
                const jd = f.match(/^JD:\s*(local:jds\/\S+)$/);
                if (jd) {
                  for (const parsed of archivedAdditions.values()) {
                    if (jdReferenceNote(parsed.notes) === jd[1]) return true;
                  }
                  return false;
                }
                // A keyless re-evaluation appended after a trailing Location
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
              const entries = String(app.notes ?? '').split('; ').map(s => s.trim()).filter(Boolean);
              // A row whose complete Notes text is exactly what its archived
              // evaluation wrote is that evaluation's own text, even when the
              // note carries a `; ` clause no generated-fragment rule knows;
              // only text the archive does not hold is treated as the user's.
              const notesFromArchive = archived !== undefined
                && sameNotesText(app.notes, archived.notes);
              if (!notesFromArchive && entries.slice(1).some(entry => !generatedFragment(entry))) return true;
              const first = entries[0] ?? '';
              if (!notesFromArchive && first && !['\u2014', '-', 'N/A'].includes(first)) {
                // No archive to compare against: provenance is unknown and the
                // entry could be the user's, so keep the row.
                if (archived === undefined) return true;
                const original = cell(archived.notes);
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
                  // A chain mergeNotes() built over archived keyless
                  // re-evaluations is machine-written when the archive confirms
                  // every step; otherwise fall back to the generated-fragment
                  // check, which leaves anything it cannot confirm as the user's.
                  if (!accumulationFromArchive(first, archived)) {
                    if (!first.startsWith(originalFirst + '. ')) return true;
                    const tail = first.slice(originalFirst.length + 2);
                    if (!tail.split(/\.\s+/).map(s => s.trim()).filter(Boolean).every(generatedFragment)) return true;
                  }
                }
              }
              // A Location cell the merge filled from the evaluation or its
              // report is reproducible from the row's own sources; a value
              // neither source confirms was edited by the user, and the row is
              // kept so that edit is not lost with it.
              const rowLocation = String(app.location ?? '').trim();
              if (rowLocation && !PLACEHOLDER_CELL.test(rowLocation)) {
                const confirmedLocation = [archived?.location, reportPostingLocation(app.report)]
                  .map(v => String(v ?? '').trim())
                  .some(v => v && !PLACEHOLDER_CELL.test(v) && sameNotesText(v, rowLocation));
                if (!confirmedLocation) return true;
              }
              const merged = ['num', 'date', 'company', 'via', 'role', 'location', 'score', 'status', 'pdf', 'report', 'notes', 'url']
                .map(key => COLMAP[key]).filter(idx => idx != null);
              const parts = String(app.raw ?? '').split('|').map(s => s.trim());
              return parts.some((value, idx) => idx > 0 && !merged.includes(idx) && value !== '' && !PLACEHOLDER_CELL.test(value));
            };
            // A keyless row that still owns user records (contacts, follow-ups,
            // salary observations, active-interviews references) is kept: deleting
            // it would leave those records pointing at a tracker number that no
            // longer exists.
            const [{ parseFollowups, parseNextOverrides, parseClearedDirectives, parseRedirects, resolveRedirect }, { interviewsPath, countTrackerRefs }, { observationsPath, normalizeId }] = await Promise.all([
              import('./followup-cadence.mjs'),
              import('./tracker-sync-check.mjs'),
              import('./salary-gap.mjs'),
            ]);
            let ledgerUnreadable = false;
            const readIfExists = (path) => {
              try { return readFileSync(path, 'utf-8'); }
              catch (err) {
                if (err?.code === 'ENOENT') return '';
                ledgerUnreadable = true;
                console.warn(`⚠️  Could not read ${path} (${err?.code ?? err?.message ?? 'read error'}); skipping keyless-row reconciliation.`);
                return '';
              }
            };
            const workspaceRoot = resolveWorkspaceRoot(APPS_FILE);
            const contactNums = new Set(readIfExists(join(workspaceRoot, 'data', 'contacts.tsv'))
              .split(/\r?\n/).filter(line => line && !line.startsWith('#'))
              .map(line => line.split('\t')).filter(cells => cells.length >= 8)
              .map(cells => cells[7].trim()).filter(key => /^\d+$/.test(key)).map(Number));
            // Follow-ups can live in the workspace data dir (followup-seed) or
            // beside the tracker (status-hooks, root layout); protect both.
            const followupPaths = [...new Set([
              process.env.CAREER_OPS_FOLLOWUPS,
              join(workspaceRoot, 'data', 'follow-ups.md'),
              join(dirname(APPS_FILE), 'follow-ups.md'),
            ].filter(Boolean).map(p => resolve(p)))];
            const followups = followupPaths.map(readIfExists).join('\n');
            const redirects = parseRedirects(followups);
            const liveNums = new Set(existingApps.map(app => app.num));
            const followupNums = new Set([
              ...parseFollowups(followups).map(entry => entry.appNum),
              ...parseNextOverrides(followups).keys(),
              ...parseClearedDirectives(followups).keys(),
            ].map(num => resolveRedirect(num, redirects, liveNums)));
            const salaryNums = new Set(readIfExists(observationsPath(workspaceRoot))
              .split(/\r?\n/).filter(line => line.trim() && !line.trim().startsWith('#'))
              .map(line => normalizeId(line.split('\t')[0])).filter(key => /^\d+$/.test(key)));
            const statusLogNums = new Set(readIfExists(join(dirname(APPS_FILE), 'status-log.tsv'))
              .split(/\r?\n/).map(line => line.split('\t')[0].trim()).filter(key => /^\d+$/.test(key)).map(Number));
            const interviews = readIfExists(interviewsPath(workspaceRoot));
            // A PDF attached to the row (attach-pdf.mjs) is indexed under the
            // row's report number or `tracker:<#>` and noted nowhere in the row:
            // deleting the row would leave find.mjs unable to reach the file on
            // disk, so a live attachment keeps the row.
            const hasLivePdfAttachment = (app) => {
              const reportNum = extractReportNum(app.report, app.notes);
              return (reportNum != null && pdfIndex.has(normNum(reportNum)))
                || pdfIndex.has(`tracker:${app.num}`);
            };
            const hasUserRecords = (app) => ledgerUnreadable || contactNums.has(app.num) || followupNums.has(app.num)
              || statusLogNums.has(app.num) || salaryNums.has(String(app.num)) || countTrackerRefs(interviews, app.num) > 0
              || hasLivePdfAttachment(app);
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
              && !userOwnedRow(app)
              && !hasUserRecords(app)
              // Kept apart under the survivor's own (pre-update) title, not
              // just the incoming one: a keyless row matching only the new
              // title belongs to a different posting.
              && roleFuzzyMatch(priorRole, app.role)
              && fuzzyTierMatch(app, false));
            for (const app of reconciled) {
              if (!removeTrackerLine(app.raw)) continue;
              const idx = existingApps.indexOf(app);
              if (idx >= 0) existingApps.splice(idx, 1);
              const appReportNum = extractReportNum(app.report, app.notes);
              console.warn(
                `⚠️  #${app.num} ${app.company} — ${app.role} (keyless, ${String(app.date).trim()}) folded into `
                + `#${duplicate.num} after its newer evaluation; its report${appReportNum != null ? ` ${appReportNum}` : ''} is not linked on the row`,
              );
            }
          }
        } else {
          // Unreachable once `raw` is refreshed above, but never silent again: a
          // row we cannot locate means the addition was NOT applied, so say so,
          // keep the TSV out of merged/, and fail the run.
          console.error(
            `❌ ${file}: could not locate tracker row #${duplicate.num} ` +
            `(${duplicate.company} — ${duplicate.role}) to update; this evaluation was NOT merged.`,
          );
          failedAdditions.push(file);
        }
      } else {
        // New entry - preserve the TSV's reserved ID whenever it is actually
        // free. Parallel workers can finish out of order, so a valid reservation
        // may be lower than the current tracker maximum (#1733). Renumber only on
        // a real collision, using the next free ID above the current maximum and
        // warning loudly so report/tracker drift is visible (#1704).
        let entryNum;
        if (!usedNumbers.has(addition.num)) {
          entryNum = addition.num;
        } else {
          entryNum = maxNum + 1;
          while (usedNumbers.has(entryNum)) entryNum++;
          console.warn(
            `⚠️  Tracker #${addition.num} already used; assigning #${entryNum} to ` +
            `${addition.company} — ${addition.role}. Report link remains ${addition.report}.`,
          );
        }
        usedNumbers.add(entryNum);
        if (entryNum > maxNum) maxNum = entryNum;

        // Two employer URLs that differ keep two rows (urlDiffers above), even
        // when both rows carry one job ID: an ATS board and the company's own
        // careers site can publish the same opening. An ID is not proof enough
        // to merge an application away, so the row is added and the pair named.
        const incoming = { url: postingUrl(addition), notes: withoutFileNames(addition.notes) };
        for (const app of existingApps) {
          if (!companiesMatch(app.company, addition.company)
              && !companiesMatchIgnoringCorporateForm(app.company, addition.company)) continue;
          if (!roleFuzzyMatch(addition.role, app.role)) continue;
          const existing = { url: postingUrl(app), notes: withoutFileNames(app.notes) };
          const id = sharedPostingId(incoming, existing);
          if (!id) continue;
          const bothUrls = normalizeUrl(incoming.url) && normalizeUrl(existing.url);
          console.warn(
            `⚠️  ${file}: #${entryNum} may be the same opening as #${app.num} (${app.company}, ${app.role}): `
            + `both carry job ID ${id}, but ${bothUrls ? 'their URLs differ' : 'at least one has no URL to compare'}. Added as a new row; check the two before you apply.`,
          );
          sharedIdRows++;
          break;
        }

        const pdf = reportNum && pdfIndex.has(String(reportNum)) ? '✅' : addition.pdf;
        warnNoteUnwritten(file, addition, addition.notes);
        const newLine = buildRow({
          num: entryNum, date: addition.date, company: addition.company, role: addition.role,
          via: addition.via || '—',
          location: addition.location || reportPostingLocation(addition.report) || '—',
          score: addition.score, status: addition.status, pdf,
          report: addition.report, notes: addition.notes,
          // Write the key on the way in. Backfill is the one-time EXPAND phase for
          // rows that predate the column; a row added today must carry its own URL
          // or Pass 0 can never match it and dedup stays fuzzy-only for new work.
          url: addition.url || '',
        });
        newLines.push(newLine);
        // Register the row with the dedup index right away (#2392 gap 3). All
        // three dedup tiers search `existingApps`, which only ever held rows read
        // from the file, so two TSVs for the same company+role in ONE run both
        // appended and the tracker gained duplicate rows — the exact outcome
        // CLAUDE.md's "NEVER create new entries if company+role already exists"
        // rule forbids. The parsed row's `raw` is the queued line, and
        // replaceTrackerLine() knows how to find it in `newLines`, so a later
        // higher-scored addition updates it in place just like a row already on
        // disk.
        const parsedNew = parseAppLine(newLine);
        if (parsedNew) {
          // Mark the row as queued this run: tier-2 treats a num collision with a
          // same-run row as a reservation race unless the roles also fuzzy-match
          // (see the tier-2 guard above). Object.assign() in the update path never
          // deletes the flag, so it survives in-place refreshes within the run.
          parsedNew.addedThisRun = true;
          existingApps.push(parsedNew);
        }
        added++;
        appliedAdditions.add(file);
        console.log(`➕ Add #${entryNum}: ${addition.company} — ${addition.role} (${addition.score})`);
      }
    }

    // Insert new lines after the tracker header's separator (see mergeInsertIndex:
    // the row's own table decides, so a preamble table cannot swallow the batch).
    if (newLines.length > 0) {
      const insertIdx = mergeInsertIndex(appLines);
      if (insertIdx < 0) {
        // #2394: no separator row means no insert point. The old code left
        // insertIdx at -1, skipped the splice with no else, then carried on to
        // write the file, archive every TSV into merged/ and print "+N added" —
        // so a tracker whose table header had been damaged (or a fresh file that
        // only ever got its `# Applications Tracker` line) swallowed a whole batch
        // of evaluations while reporting success. Nothing survived: the tracker is
        // gitignored and merge-tracker keeps no .bak.
        //
        // Abort before writing anything. Leaving the tracker and the additions dir
        // exactly as they were makes the run a no-op that replays cleanly once the
        // table is repaired.
        console.error(`❌ Aborting merge: ${basename(APPS_FILE)} has no table separator row ("|---|------|...").`);
        console.error(`   There is no insert point for ${newLines.length} new row(s), so NOTHING was written and no TSV was archived.`);
        console.error('   Repair the tracker table header, then re-run — the pending additions in');
        console.error(`   ${ADDITIONS_DIR} will merge then. Expected header:`);
        const { header, separator } = buildHeaderRows();
        console.error(`     ${header}`);
        console.error(`     ${separator}`);
        for (const line of newLines) console.error(`   not merged: ${line}`);
        trackerLock.release();
        return 1;
      }
      appLines.splice(insertIdx, 0, ...newLines);
    }

    // Write back.
    if (!DRY_RUN) {
      const moved = sortTrackerRowsInPlace(appLines);
      if (moved > 0) console.log(`\n🔢 Sorted tracker by # ascending (${moved} row(s) repositioned).`);
      writeTrackerReplacing(APPS_FILE, appLines.join('\n'));

      // Move processed files to merged/ — but only the ones actually applied.
      // Archiving a TSV whose row never reached the tracker is what turns a bug
      // into permanent data loss. The .pre-merge.bak beside the tracker is the
      // previous file, so it does not contain that row either.
      if (!existsSync(MERGED_DIR)) mkdirSync(MERGED_DIR, { recursive: true });
      const archivable = tsvFiles.filter(f => !failedAdditions.includes(f) && !refusedAdditions.includes(f));
      const rewrittenAdditions = [];
      let strandedAdditions = 0;
      for (const file of archivable) {
        const pending = join(ADDITIONS_DIR, file);
        const archived = archivePathFor(MERGED_DIR, file, readContents.get(file), (text) => parseTsvContent(text, file, true)?.report);
        if (basename(archived) !== file) {
          console.warn(`⚠️  merged/ already has a ${file} for another report, so this one is archived as ${basename(archived)}`);
        }
        const { dev, ino, isLink } = fileIdentity(pending);
        // After a merge that put a version back and stopped, both names can be
        // the same file. A rename then does nothing, and leaves it pending.
        const earlier = existsSync(archived) ? fileIdentity(archived) : null;
        if (earlier && earlier.ino === ino && earlier.dev === dev) unlinkSync(archived);
        renameSyncWithRetry(pending, archived);
        // A link may point elsewhere from merged/, so it is archived unread.
        if (isLink) continue;
        // Writers take no lock on this directory, so a worker can rewrite its
        // TSV after the read above. That version is not in the tracker, and in
        // merged/ no re-run would see it. Compared after the move, when a new
        // write lands on a new pending file; one already there is newer still,
        // and this version then stays in merged/. Otherwise merged/ gets the
        // version that was applied.
        let changed = false;
        let putBack = false;
        try {
          changed = readFileSync(archived, 'utf-8') !== readContents.get(file);
          if (!changed) continue;
          putBack = putBackUnlessNewer(archived, pending);
        } catch (err) {
          console.warn(`⚠️  ${file} ${changed ? 'changed' : 'may have changed'} while this merge ran, and the new version could not go back to ${ADDITIONS_DIR} (${err.message}). It is at ${archived}: move it back, then run merge-tracker again`);
          strandedAdditions += 1;
          continue;
        }
        if (!putBack) {
          console.warn(`⚠️  ${file} changed twice while this merge ran. The last version is in ${ADDITIONS_DIR}. The one before it is at ${archived}, where the next merge replaces it`);
          strandedAdditions += 1;
          continue;
        }
        rewrittenAdditions.push(file);
        try {
          // A rename, not a write in place: both names are the same file here.
          writeFileAtomic(archived, readContents.get(file));
        } catch (err) {
          console.warn(`⚠️  ${archived} has the new version of ${file}, not the one that was applied (${err.message})`);
        }
      }
      console.log(`\n✅ Moved ${archivable.length - rewrittenAdditions.length - strandedAdditions} TSVs to merged/`);
      if (rewrittenAdditions.length > 0) {
        console.warn(
          `⚠️  ${rewrittenAdditions.length} addition(s) changed while this merge ran: ${rewrittenAdditions.join(', ')}. `
          + `The tracker has the earlier version; the new one is still in ${ADDITIONS_DIR}. Run merge-tracker again to apply it`,
        );
      }
    }

    console.log(`\n📊 Summary: +${added} added, 🔄${updated} updated, ⏭️${skipped} skipped${failedAdditions.length ? `, ❌${failedAdditions.length} NOT merged` : ''}`);
    if (sharedIdRows > 0) console.log(`⚠️  ${sharedIdRows} new row(s) share a job ID with an existing row (see warnings above)`);
    if (missingReports > 0) console.log(`⚠️  ${missingReports} row(s) link to a report that is not on disk (see warnings above)`);
    if (unwrittenNotes > 0) console.log(`⚠️  ${unwrittenNotes} note(s) not written: this tracker has no Notes column (see warnings above)`);
    if (refusedAdditions.length > 0 && !DRY_RUN) {
      console.warn(
        `⚠️  ${refusedAdditions.length} skipped addition(s) left in ${ADDITIONS_DIR} for a re-run: ` +
        `${refusedAdditions.join(', ')} — fix each as its warning above says (or delete it), then run merge-tracker again`,
      );
    }
    if (DRY_RUN) console.log('(dry-run — no changes written)');
    trackerLock.release();

    // Sync PDF flags (idempotent; takes the tracker lock again in its own
    // transaction). In-process since #4758: it used to be a sync-pdf-flags.mjs
    // child, one more node cold start per merge, resolving its tracker from the
    // env rather than being handed the one just merged.
    if (!DRY_RUN) {
      try {
        const code = await syncTrackerPdfFlags({
          appsFile: APPS_FILE,
          pdfManifest: PDF_INDEX_FILE,
          dataRoot: DATA_ROOT,
          lockDir: TRACKER_LOCK_DIR,
          lock: options.lock,
          logger: console,
        });
        if (code !== 0) console.warn(`⚠️  Failed to sync PDF flags: sync-pdf-flags exited with ${code}`);
      } catch (e) {
        console.warn(`⚠️  Failed to sync PDF flags: ${e.message}`);
      }
    }

    // Optional verify
    if (VERIFY && !DRY_RUN) {
      console.log('\n--- Running verification ---');
      try {
        execFileSync(process.execPath, [join(CAREER_OPS_CODE_ROOT, 'verify-pipeline.mjs')], { stdio: 'inherit', env: CHILD_ENV });
      } catch (e) {
        return 1;
      }
    }

    // Any addition that could not be applied fails the run. The TSVs stay in the
    // additions dir, so re-running after the tracker is repaired merges them once.
    if (failedAdditions.length > 0) {
      console.error(
        `\n❌ ${failedAdditions.length} addition(s) were NOT merged and were left in ${ADDITIONS_DIR}: ` +
        failedAdditions.join(', '),
      );
      return 1;
    }

    return 0;
  }
}

// ---- CLI ----
//
// The only place this script reads its environment. Everything below resolves
// what the module-scope constants used to, from the same variables with the
// same fallbacks, and hands it to mergeTracker() — so the command line behaves
// exactly as before while an importer passes its own paths.
if (isMainModule(import.meta.url)) {
  // The flags below are read with argv.includes(), so a flag this script does
  // not know was dropped without a word: `--dryrun` ran the real merge, rewrote
  // applications.md and moved the TSVs into merged/ -- the one outcome
  // --dry-run exists to prevent. Reject it before anything is read or written.
  const argv = process.argv.slice(2);
  validateFlags(argv, MERGE_TRACKER_KNOWN_FLAGS, MERGE_TRACKER_USAGE);

  const DATA_ROOT = getCareerOpsRoot();
  // Support both layouts: data/applications.md (boilerplate) and applications.md
  // (original). CAREER_OPS_TRACKER overrides the path (used by tests and
  // non-standard layouts). Resolution lives in tracker-utils.mjs so every tracker
  // writer agrees on the same canonical path (and therefore the same lock).
  // When no tracker exists yet, the read path falls back to the legacy
  // root-level applications.md; a first merge creates the tracker, so it must
  // target the canonical write path instead (AGENTS.md: first-run creation
  // goes to {DATA_ROOT}/data/applications.md).
  const readPath = resolveTrackerPath(DATA_ROOT);
  const appsFile = existsSync(readPath)
    ? readPath
    : canonicalizeTrackerPath(resolveTrackerPathForWrite(DATA_ROOT));
  const code = await mergeTracker({
    appsFile,
    dataRoot: DATA_ROOT,
    // trackerLinkDirsFor() follows the read path; when the merge writes elsewhere, links resolve from the write folder, as written and with symlinks resolved (#3169).
    trackerLinkDirs: appsFile === readPath
      ? trackerLinkDirsFor(DATA_ROOT)
      : [...new Set([dirname(appsFile), dirname(resolveTrackerPathForWrite(DATA_ROOT))])],
    // CAREER_OPS_ADDITIONS overrides the additions dir (used by tests, mirrors CAREER_OPS_TRACKER).
    additionsDir: process.env.CAREER_OPS_ADDITIONS || join(DATA_ROOT, 'batch/tracker-additions'),
    // CAREER_OPS_BATCH_STATE names the one batch-state.tsv to read (batch-runner.sh
    // exports it to its workers; tests set it too). Without it mergeTracker reads
    // the checkout's copy, where the runner writes it, and the data root's: a
    // merge run by hand after a batch, with the data root elsewhere, read only a
    // file that never exists and merged rows the runner had refused.
    batchStateFile: process.env.CAREER_OPS_BATCH_STATE || undefined,
    csvImport: process.env.CAREER_OPS_MERGE_CSV_IMPORT === '1',
    pdfIndexFile: resolvePdfIndexPath(appsFile),
    lockDir: trackerLockDirFor(appsFile),
    lock: {
      timeoutMs: Number(process.env.CAREER_OPS_TRACKER_LOCK_TIMEOUT_MS) || 60_000,
      retryMs: Number(process.env.CAREER_OPS_TRACKER_LOCK_RETRY_MS) || 75,
      staleMs: Number(process.env.CAREER_OPS_TRACKER_LOCK_STALE_MS) || 10 * 60_000,
    },
    flags: {
      dryRun: argv.includes('--dry-run'),
      verify: argv.includes('--verify'),
      migrate: argv.includes('--migrate'),
      migrateVia: argv.includes('--migrate-via'),
      migrateUrls: argv.includes('--migrate-urls'),
      backfillUrls: argv.includes('--backfill-urls'),
      allowHeaderless: argv.includes('--allow-headerless'),
    },
    holdMs: Number(process.env.CAREER_OPS_MERGE_HOLD_MS) || 0,
    readyIpc: process.env.CAREER_OPS_MERGE_READY_IPC === '1',
    // The --verify child inherits this process's env untouched, as it always
    // has: it resolves the same tracker from it, and a symlinked data/ keeps its
    // lexical workspace (#3169) instead of the canonical path an override would pin.
    childEnv: process.env,
  });
  // exitCode, not exit(): every path returns through mergeTracker's finally
  // (which releases the lock), and a natural exit lets piped output flush.
  process.exitCode = code;
}
