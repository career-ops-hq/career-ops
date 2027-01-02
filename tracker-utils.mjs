/**
 * tracker-utils.mjs — shared helpers for rewriting `data/applications.md` rows.
 *
 * The tracker is a markdown table that several scripts mutate in place
 * (`dedup-tracker.mjs`, `normalize-statuses.mjs`, `merge-tracker.mjs`,
 * `set-status.mjs`). Keeping the row-rewrite, path-resolution, locking, and
 * atomic-write logic here means a fix lands once instead of drifting between
 * copies — and every writer excludes every other writer through the same lock.
 */

import { readFileSync, writeFileSync, linkSync, rmSync, statSync, lstatSync, existsSync, realpathSync, readlinkSync, accessSync, constants as fsConstants, chmodSync, fchmodSync, appendFileSync, openSync, fstatSync, readSync, closeSync, copyFileSync, truncateSync, writeSync } from 'fs';
import { join, dirname, basename, resolve, relative, isAbsolute, sep } from 'path';
import { createHash, randomUUID } from 'crypto';
import { tmpdir } from 'os';
import { loadYaml } from './lib/yaml-document.mjs';
// The lock protocol is lib/dir-lock.mjs, shared with every other core lock.
// This module only picks the tracker's lock directory, timing and error.
import { acquireDirLock } from './lib/dir-lock.mjs';
import { canonicalLockPath, canonicalSavePath } from './lib/lock-path.mjs';
// The Windows rename retry (#3006) lives in a dependency-free module so
// plugins/_lock.mjs can use it without loading js-yaml through this file.
import { renameSyncWithRetry } from './lib/rename-retry.mjs';
export { RENAME_RETRY_DELAYS_MS, isRenameContention, renameSyncWithRetry } from './lib/rename-retry.mjs';
import { normalizeTextKey, firstLinkTarget, unwrapReportUrlToken, stripStatusDecoration } from './tracker-parse.mjs';


/**
 * Minimum age before directory age alone may condemn an ownerless lock or
 * recover guard. See `lockRecoveryVerdict` for why the age check needs a floor.
 *
 * Re-exported rather than redeclared: the floor is applied inside that function
 * now, so a local copy would be a constant this file no longer enforces — free
 * to drift from the one that actually decides.
 */
export { OWNERLESS_GRACE_MS } from './lib/dir-lock.mjs';

/**
 * Rebuild a markdown table row from the cells produced by `line.split('|')`.
 *
 * `split('|')` yields a leading empty element (before the opening `|`) and,
 * when the row ends with a trailing `|`, a trailing empty element too. A naive
 * `slice(1, -1)` assumes that trailing empty always exists — but a row written
 * without a trailing pipe (`| 5 | … | note`, still a valid row) keeps its real
 * last cell (the notes) at the end, so `slice(1, -1)` silently drops it. Here we
 * drop the leading empty and only drop a trailing element when it is genuinely
 * empty, preserving every real cell regardless of trailing-pipe style (and
 * tolerating extra columns like a custom Location).
 *
 * @param {string[]} parts - Trimmed cells from `line.split('|').map(s => s.trim())`.
 * @returns {string} The rebuilt `| a | b | … |` row.
 */
export function rebuildRow(parts) {
  const cells = parts.slice(1);
  if (cells.length > 0 && cells[cells.length - 1] === '') cells.pop();
  return '| ' + cells.join(' | ') + ' |';
}

/**
 * The path a Report cell's link names under `reportsRoot` — or null when there
 * is no link or the spelling walks out of the root.
 *
 * Containment, not cosmetics. The tracker is user-editable, so a Report cell is
 * untrusted input: stripping leading `../` alone still lets an embedded
 * `reports/../../..` walk out of the tree, hence the resolved-prefix assertion.
 *
 * The lexical half of containedReportTarget(), split out for the callers that
 * only compare two cells: merge-tracker's same-file identity tier resolves
 * every row for every addition, so a filesystem round trip there is a cost the
 * tier deliberately went without. One normalization for both, so the two cannot
 * drift.
 *
 * @param {string} reportField - Raw Report cell.
 * @param {string} reportsRoot - Workspace root the link is relative to.
 * @returns {string|null}
 */
export function reportLinkPath(reportField, reportsRoot) {
  const linkTarget = firstLinkTarget(reportField);
  if (linkTarget == null) return null;
  const reportPath = resolve(reportsRoot, linkTarget.trim().replace(/^(\.\.\/)+/, ''));
  return reportPath.startsWith(reportsRoot + sep) ? reportPath : null;
}

/**
 * containedReportTarget() — the path a Report cell links to, or null when there
 * is no link, the spelling escapes the root, or the link resolves out of it
 * through a directory link.
 *
 * reportLinkPath() settles the spelling; this adds the canonical half, because
 * `reports/` can hold a directory link (a symlink, or a Windows junction) that
 * stays inside the root as a string and points outside it once resolved. It is
 * the guard for callers that resolve a link to read or write the file; a caller
 * that only compares two cells wants reportLinkPath(), which touches nothing.
 *
 * No existence check on the target: a dead link stays a returned path, so
 * merge-tracker can compare a cell pointing at a not-yet-written report.
 *
 * @param {string} reportField - Raw Report cell.
 * @param {string} reportsRoot - Workspace root the link is relative to.
 * @returns {string|null}
 */
export function containedReportTarget(reportField, reportsRoot) {
  const reportPath = reportLinkPath(reportField, reportsRoot);
  if (reportPath == null) return null;
  // The boundary is the link's own top-level folder under the root, resolved —
  // not the root itself. main accepts a `data/` (and so a `reports/`) folder
  // that is a link to another disk, and resolving both sides keeps that
  // working: the link lands where the folder does. A link nested below it that
  // lands outside the folder it names is still refused.
  const [topLevel, ...rest] = relative(reportsRoot, reportPath).split(sep);
  const boundary = rest.length > 0 ? join(reportsRoot, topLevel) : reportsRoot;
  // Nothing to follow when the boundary is absent, and the lexical answer is
  // then the right one: this helper has no existence check by design, so a
  // workspace whose `reports/` is missing still returns its dead links for
  // merge-tracker to compare. Canonicalizing against a boundary that is not
  // there would fail and turn every such target into null.
  if (!existsSync(boundary)) return reportPath;
  return pathIsInsideCanonical(reportPath, boundary) ? reportPath : null;
}

/**
 * containedReportTarget() plus an is-a-file check: the report a cell links to,
 * or null when it is missing, a directory, or outside `reportsRoot`.
 *
 * existsSync alone accepts a directory, which would let a dedup tier treat two
 * cells that resolve to the same directory as report-identical without ever
 * reading a file.
 *
 * @param {string} reportField - Raw Report cell.
 * @param {string} reportsRoot - Workspace root the link is relative to.
 * @returns {string|null}
 */
export function containedReportFile(reportField, reportsRoot) {
  const reportPath = containedReportTarget(reportField, reportsRoot);
  if (!reportPath) return null;
  if (!existsSync(reportPath) || !statSync(reportPath).isFile()) return null;
  return reportPath;
}

/**
 * The posting URL a report's `**URL:**` header names, unwrapped — or '' when
 * there is no report or no header.
 *
 * Shared by merge-tracker.mjs and dedup-tracker.mjs, because the two must agree
 * on which rows are the same posting. They did not: merge-tracker fell back to
 * the report's URL when a row had no URL cell, dedup-tracker read only the
 * cell, and the default nine-column tracker has no URL cell at all. So merge
 * kept two genuinely different openings that dedup then deleted one of.
 *
 * `[ \t]*` NOT `\s*`: `\s` matches newlines, so an empty `**URL:**` header
 * swallowed the line break and captured the NEXT header's text, minting the
 * same bogus key for every such report. Deliberately NOT anchored to line
 * start: AGENTS.md puts `**URL:**` INLINE in the header,
 * `**Score:** 4.1/5 | **URL:** https://… | **Legitimacy:** High`, which a
 * `^`-anchored pattern cannot see.
 *
 * Not validated as a URL here: a placeholder such as `**URL:** N/A` comes back
 * as-is, and url-key.mjs decides. Its postingUrlRelation() gives a placeholder
 * no key, so a guard reads it as unknown, never as a conflict; merge-tracker
 * also refuses to write one into the URL column. Keeping url-key.mjs out of
 * this module's imports is deliberate, since many fixtures copy this file
 * without it.
 *
 * Read errors propagate, as they always did in merge-tracker: a report that
 * exists and cannot be read stops the run rather than quietly reading as "no
 * URL" inside a tool that deletes rows.
 *
 * @param {string|null} reportPath - From containedReportFile().
 * @returns {string}
 */
export function reportUrlToken(reportPath) {
  if (!reportPath) return '';
  const m = readFileSync(reportPath, 'utf-8').match(/\*\*URL:\*\*[ \t]*(\S+)/);
  return m ? unwrapReportUrlToken(m[1]) : '';
}

/**
 * The ONE rule for "this Report cell links to a report that is not on disk",
 * shared by verify-pipeline.mjs (Check 3), merge-tracker.mjs (merge-time
 * warning, #4748) and fix-report-links.mjs (#4750) so the three can never
 * disagree about which rows are broken.
 *
 * The link is the first markdown `](target)` in the cell. It resolves when it
 * names a REGULAR FILE from the tracker's own directory (markdown links are
 * relative to the file holding them, see #760) or, for legacy root-relative
 * links, from the data root. A directory is not a report. A cell with no link
 * (`—`, `N/A`, empty) is the documented "no report" convention and is never
 * broken.
 *
 * "The tracker's own directory" has two answers when the tracker is a symlinked
 * file: the folder the link lives in (where an editor resolves it from) and the
 * folder of its target. Pass both, from trackerLinkDirsFor() (#5374).
 *
 * @param {string} reportCell - Raw Report cell value.
 * @param {string|string[]} trackerDir - Directory (or directories) containing the tracker file.
 * @param {string} dataRoot - Data root (getCareerOpsRoot()).
 * @param {{onInspectionError?: Function, stat?: Function}} [options]
 * @returns {string|null} The unresolved link target, or null when there is no link,
 *   it resolves, or its targets could not be inspected conclusively.
 */
export function findDeadReportLink(reportCell, trackerDir, dataRoot, options = {}) {
  const link = firstLinkTarget(reportCell);
  if (link == null) return null;
  const inspect = options.stat ?? statSync;
  const errors = [];
  const trackerDirs = Array.isArray(trackerDir) ? trackerDir : [trackerDir];
  const candidates = [...new Set([...trackerDirs.map((dir) => join(dir, link)), join(dataRoot, link)])];
  for (const path of candidates) {
    try {
      if (inspect(path).isFile()) return null;
    } catch (err) {
      // ENOENT/ENOTDIR prove that this candidate is absent. Permission errors,
      // transient I/O failures and every other error do not prove that, so an
      // explicit repair must preserve the tracker cell instead of deleting it.
      if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') errors.push({ path, error: err });
    }
  }
  if (errors.length > 0) {
    options.onInspectionError?.({ link, errors });
    return null;
  }
  return link;
}

/**
 * Normalize company names for same-company lookups across tracker scripts.
 *
 * Company names can contain spaces, punctuation, or branding variants in the
 * tracker and incoming rows. Folding them gives every consumer (merge-tracker
 * dedup, set-status/outcome row resolution, company-history grouping, the
 * scan blacklist) the same stable company key, so a row one script would match
 * is never missed by another.
 *
 * Script-preserving via the shared normalizeTextKey(): the previous
 * `[^a-z0-9]` filter DELETED every non-Latin name, so アクメ株式会社,
 * グロベックス合同会社 and Яндекс all produced `''` and compared equal to each
 * other — merge-tracker then treated applications at different companies as
 * the same row and silently overwrote one (#2429). `?` still folds to `''`,
 * which is what the #1596 cross-channel Via guard depends on.
 *
 * @param {string} name - Company name from the tracker or an input row.
 * @returns {string} Case-folded, punctuation-free, script-preserving key.
 */
export function normalizeCompany(name) {
  return normalizeTextKey(foldCompanyText(name));
}

const NATIONAL_ASSOCIATION_RE = /(?<=\b(?:bank|trust))[,\s]+(?:n\.\s?a\.?|na)[,\s]*$/i;

/**
 * Drops a trailing "N.A." or "NA" after "bank" or "trust". Any other name keeps
 * it, so "Groupe NA" and "Groupe" stay two employers.
 *
 * @param {string} name
 * @returns {string}
 */
export function stripNationalAssociation(name) {
  return String(name ?? '').replace(NATIONAL_ASSOCIATION_RE, '');
}

/** NFKC plus Latin-1 accent folding, trimmed; the first step of foldCompanyText(). */
export function foldLatin1Accents(name) {
  return String(name ?? '')
    .normalize('NFKC')
    .replace(/[\u00C0-\u00FF]/g, (ch) => {
      const base = ch.normalize('NFD');
      return base.length > 1 ? base[0] : ch;
    })
    .trim();
}

/**
 * The three spellings of one employer that case and punctuation folding miss:
 * a leading "The", a Latin-1 accent ("Café"), and a trailing "N.A." after bank
 * or trust ("Acme Bank, N.A."). Accents fold only inside the Latin-1 Supplement block, so ż, ė,
 * ġ, š and the other letters normalizeTextKey() keeps apart stay apart.
 *
 * @param {string} name
 * @returns {string}
 */
export function foldCompanyText(name) {
  return foldLatin1Accents(name)
    .replace(NATIONAL_ASSOCIATION_RE, '')
    .replace(/^the(?:\s+|[^\p{L}\p{N}\p{Ps}]+)(?=\S)/iu, '');
}

// True legal-entity suffixes, stripped repeatedly (chained) since a name can
// legitimately carry more than one ("Acme Holdings Inc." → "acme holdings").
// These are unambiguous enough that removing several in a row is safe.
//
// Shared by invite-match.mjs's normalizeCompanyName() (which chain-strips them)
// and companiesMatchIgnoringCorporateForm() below (which accepts them as a
// corporate-form tail). Exported so both read one vocabulary: a private second
// copy is exactly the identity drift #2445 set out to remove. International
// forms are included because a company cell may quote the employer with its
// local legal form ("Foo, GmbH", "Foo, APC"); keep every entry a single
// space-free word so normalizeTextKey() tokenizes it to one token the tail
// check can match and normalizeCompanyName()'s `\s<suffix>$` anchor stays
// literal (no regex metacharacters to escape).
export const LEGAL_SUFFIXES = [
  // US / UK
  'incorporated', 'inc', 'corporation', 'corp', 'company', 'co',
  'limited', 'ltd', 'llc', 'llp', 'lp', 'plc', 'pc', 'apc',
  // DE / AT / CH: the KG and OHG partnerships too ("GmbH & Co. KG").
  'gmbh', 'ag', 'kgaa', 'mbh', 'ug', 'kg', 'ohg',
  // FR / BE / CH / LU
  'sas', 'sasu', 'sarl', 'eurl', 'snc', 'scs', 'sca', 'sa',
  // OHADA (West and Central Africa): the single-member SARL.
  'suarl',
  // IT / ES / PT / LATAM: Lda is the Portuguese Ltda.
  'spa', 'srl', 'ltda', 'lda', 'saa', 'sl', 'sll', 'slu',
  // NL / BE
  'bv', 'nv', 'cv',
  // Nordics / Baltics: ASA is the Norwegian public AS.
  'ab', 'as', 'asa', 'oy', 'oyj', 'kf', 'sf', 'aps', 'se',
  // Central / Eastern Europe: s.r.o. is the Czech and Slovak limited company.
  'jsc', 'pjsc', 'zao', 'ooo', 'doo', 'kft', 'rt', 'zrt', 'sro',
  // Commonwealth / Asia: K.K. and G.K. are the romanized 株式会社 and 合同会社.
  'pty', 'pte', 'pvt', 'sdn', 'bhd', 'kk', 'gk',
];

// CJK legal forms are glued to the name with no separating space
// ("株式会社ABC", "ABC株式会社"), so they cannot live in LEGAL_SUFFIXES —
// that list strips space-delimited tokens. Stripped at either end, chained,
// because a name can carry both ("株式会社ABC株式会社"). The single-kanji
// abbreviations need no entry: NFKC folds （株）to "(株)", which the
// parenthetical strip in normalizeCompanyName() already removes.
export const CJK_LEGAL_FORMS = [
  '\u682A\u5F0F\u4F1A\u793E',   // 株式会社 (kabushiki-gaisha)
  '\u5408\u540C\u4F1A\u793E',   // 合同会社 (godo-gaisha)
  '\u6709\u9650\u4F1A\u793E',   // 有限会社 (yugen-gaisha)
  '\u5408\u8CC7\u4F1A\u793E',   // 合資会社 (goshi-gaisha)
  '\u5408\u540D\u4F1A\u793E',   // 合名会社 (gomei-gaisha)
];

// Generic business-descriptor words that vary between how a recruiter signs
// an email and how the tracker recorded the company, but are common enough
// as substantive parts of a name (e.g. "Data Solutions" vs "Data Corp") that
// chaining their removal risks collapsing two different companies to the
// same key. Stripped at most once, and only after legal suffixes are gone —
// never chained with each other or with LEGAL_SUFFIXES.
export const GENERIC_DESCRIPTORS = [
  'group', 'holdings', 'technologies', 'technology', 'solutions',
  'canada', 'international',
];

// Words that name a legal form or a generic business descriptor rather than the
// employer. The union is safe here in a way chaining them in normalizeCompanyName
// is not, because the prefix rule below never lets two names disagree on a
// substantive token.
const CORPORATE_FORM_WORDS = new Set([...LEGAL_SUFFIXES, ...GENERIC_DESCRIPTORS]);

// A one-token stem carries almost no identity, and a two-letter one is usually
// an initialism that several unrelated employers share. Refusing them costs the
// duplicate row that exists today; accepting them risks deleting a real one.
// Exported because it doubles as the narrowest bucket width a caller can be
// certain of: every pair companiesMatchIgnoringCorporateForm() accepts shares at
// least this many leading characters of its normalized form (the stem length
// floor above), and an exact normalizeCompany() match shares the whole string —
// so grouping on the first MIN_STEM_CHARS characters can never split a pair the
// rule would join.
export const MIN_STEM_CHARS = 3;

/**
 * True when two company cells are the same employer written with a different
 * corporate suffix ("Acme" vs "Acme Technologies Inc.").
 *
 * normalizeCompany() folds case, punctuation and width but not corporate
 * forms, so a suffix variant of one employer never matches the plain name and
 * the same opening is written twice. This is the narrow rule that closes that:
 * used where the role title already matches and neither a req-number nor an
 * employer-board URL has proved the rows distinct. The exact tier above is
 * untouched — callers OR this with an exact-key comparison, because two
 * IDENTICAL names have equal token length and so return false here.
 *
 * The rule is a token PREFIX plus a corporate-form tail, not a stripped key.
 * Stripping suffixes before comparing looks equivalent and is not: it maps
 * "Acme Solutions" and "Acme Technologies" to the same "acme", which folds two
 * genuinely different employers and deletes one row. Requiring the shorter name
 * to be a prefix of the longer makes that structurally impossible, since
 * neither of those is a prefix of the other. It also means an extra token that
 * is NOT a corporate form ("Acme Robotics") still reads as a different
 * employer, which is the conservative direction: over-merging is unrecoverable
 * here (dedup-tracker.mjs drops the losing line, and applications.md is
 * gitignored with no backup), while under-merging leaves a duplicate row the
 * user can already see.
 *
 * Tokens come from normalizeTextKey(name, ' ') so this shares the Unicode,
 * NFKC and Turkish dotted-I handling every other identity key uses (#2445,
 * #2736) instead of a private strip. Scripts written without spaces produce a
 * single token and never match here, so CJK corporate forms are unaffected and
 * remain #2570's subject.
 *
 * @param {string} a - Company cell from one side of the comparison.
 * @param {string} b - Company cell from the other side.
 * @param {Set<string>} [formWords] - Tokens that may differ. Defaults to legal
 *   suffixes plus generic descriptors. A caller that must not treat "Canada"
 *   as optional passes the legal-suffix set alone.
 * @returns {boolean} True when the two cells name the same employer under a
 *   different corporate form.
 */
export function companiesMatchIgnoringCorporateForm(a, b, formWords = CORPORATE_FORM_WORDS) {
  const ta = normalizeTextKey(foldCompanyText(a), ' ').split(' ').filter(Boolean);
  const tb = normalizeTextKey(foldCompanyText(b), ' ').split(' ').filter(Boolean);
  return corporateFormTokensMatch(ta, tb, formWords);
}

/**
 * True when two already-tokenized company names match as a corporate-form pair.
 *
 * Same rule as companiesMatchIgnoringCorporateForm(). The tokens are
 * normalizeTextKey(name, ' ') split on spaces, so a caller that already built
 * them for a row can compare pairs without running that key again. Equal
 * lengths are either the exact tier's business or a genuine disagreement on a
 * substantive token. An empty stem is the blind-employer `?` marker and every
 * other punctuation-only cell, which must never match a named employer.
 *
 * A dotted initialism in the tail ("L.L.C.", "S.A.", "G.m.b.H.") tokenizes to
 * one letter per token, since normalizeTextKey() turns each dot into a
 * separator. collapseInitialisms() joins each run of single-letter tokens back
 * into one word, and the tail check applies to that word, so "Acme L.L.C."
 * matches "Acme" the way "Acme LLC" does. A run that does not spell a form
 * word ("Acme X Y" → "xy") still fails. Only the tail is collapsed: the stem
 * must still be a token-for-token prefix of the longer name.
 *
 * @param {string[]} ta - Tokens of one company cell.
 * @param {string[]} tb - Tokens of the other company cell.
 * @param {Set<string>} [formWords] - Same override as companiesMatchIgnoringCorporateForm.
 * @returns {boolean}
 */
export function corporateFormTokensMatch(ta, tb, formWords = CORPORATE_FORM_WORDS) {
  const [stem, full] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  if (stem.length === 0 || stem.length === full.length) return false;
  if (stem.join('').length < MIN_STEM_CHARS) return false;
  if (stem.some((token, i) => token !== full[i])) return false;
  return collapseInitialisms(full.slice(stem.length)).every(token => formWords.has(token));
}

// Joins each run of single-character tokens into one token: ['l', 'l', 'c'] →
// ['llc'], ['g', 'm', 'b', 'h', 'holdings'] → ['gmbh', 'holdings']. Longer
// tokens pass through unchanged.
function collapseInitialisms(tokens) {
  const out = [];
  let run = '';
  for (const token of tokens) {
    if ([...token].length === 1) {
      run += token;
      continue;
    }
    if (run) out.push(run);
    run = '';
    out.push(token);
  }
  if (run) out.push(run);
  return out;
}

/**
 * Control characters that are invisible in every rendered view of the tracker.
 *
 * C0 and DEL and C1, minus the three whitespace controls: `\t` is ordinary
 * whitespace inside a cell, and `\r`/`\n` are folded to a single space by
 * cell() before this runs — stripping any of the three would glue words
 * together instead of separating them.
 *
 * Deliberately NOT shared with the plugin token/display sanitizer, which strips
 * the same idea but a different range: it collapses all whitespace first and so
 * can take `\t`/`\r`/`\n` with the rest, which here would destroy word breaks.
 * Two ranges that must differ are two constants; only the ranges that must
 * agree are shared, which is the single export below.
 *
 * Exported because verify-pipeline.mjs has to recognize exactly what cell()
 * removes: stripping only stops NEW bytes entering, and a second copy of this
 * range would let the write path and the detector disagree about what counts.
 */
// eslint-disable-next-line no-control-regex
export const CONTROL_CHARS = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]/g;

/**
 * Neutralize characters that would corrupt the applications.md table.
 *
 * Tracker rows are read with a raw `line.split('|')`, so a literal pipe or a
 * newline in a free-text value (company/role/location/notes) would shift every
 * later column. Replace rather than backslash-escape: `\|` would still split
 * on the inner pipe. Additive — normal cells are unchanged; only values that
 * would already break the table get sanitized.
 *
 * Control characters (#3892) get the same treatment for the same reason, and
 * here rather than in each writer: this is the one sanitizer every tracker
 * writer passes through — merge-tracker's buildRow (and so the web, which
 * dictates its rows through the same merge path), set-status's note. A guard
 * added per writer is a guard the next writer is free to reintroduce the bug
 * around. They are DELETED, not replaced with a space: the byte renders as
 * nothing in markdown, on GitHub and in the dashboard, so a substitution would
 * change text a human has already read. The asymmetry is the point — a byte
 * that costs one regex to reject costs an unrelated arithmetic discrepancy
 * much later to find, because every view of the table hides it.
 *
 * @param {*} v - Free-text value headed for a table cell.
 * @returns {string} Table-safe value.
 */
export function cell(v) {
  return String(v ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(CONTROL_CHARS, '')
    .replace(/\s*\|\s*/g, ' / ')
    .trim();
}

/**
 * Resolve the tracker file path for the current workspace.
 *
 * Supports both layouts: `data/applications.md` (boilerplate) and
 * `applications.md` (original root layout). The `CAREER_OPS_TRACKER` env var
 * overrides the path (used by tests and non-standard layouts). The result is
 * canonicalized so every script that locks or hashes the tracker path agrees
 * on one spelling.
 *
 * @param {string} rootDir - The career-ops repository root.
 * @returns {string} Absolute canonical tracker path.
 */
export { resolveTrackerPath } from './path-resolver.mjs';


/**
 * Resolve the workspace root that owns a tracker, i.e. where `reports/` and
 * `data/` sit: the tracker's parent in the `data/applications.md` layout, and
 * the tracker's own directory in the root `applications.md` layout.
 *
 * Derive sibling paths from THIS rather than from a script's own location, so
 * that pointing `CAREER_OPS_TRACKER` at another workspace moves the whole set
 * together. A script that mixes the two (tracker from the env, manifest from
 * its own directory) reads one workspace and writes another — which is how the
 * merge-tracker suite came to read a developer's real `data/pdf-index.tsv`
 * while writing an isolated temp tracker.
 *
 * A linked `data/` keeps the workspace it is configured in. The path from
 * resolveTrackerPath() has every link followed, so with `data/` as a link to a
 * `data` folder somewhere else the tracker sits beside that folder's parent,
 * where no `reports/`, `jds/` or `cv.md` is. The root is then the workspace the
 * link is in, the one resolveWorkspaceRootFor() names (#3169), with its own
 * links followed.
 *
 * Two cases stay with the folder beside the real tracker. A target whose parent
 * has a `reports/` of its own is a workspace, and is used as one. And a link
 * that would move `<root>/data` stays put (a target folder with another name,
 * or only `applications.md` linked): the PDF index, the outcome journals and
 * the hired-share state are saved under that folder.
 *
 * @param {string} trackerPath - Tracker path, typically from resolveTrackerPath().
 * @returns {string} Absolute workspace root directory.
 */
export function resolveWorkspaceRoot(trackerPath) {
  const written = workspaceRootAsWritten(trackerPath);
  const configured = trackerPathAsConfigured(trackerPath);
  if (configured === trackerPath) return written;
  const dataDir = dirname(trackerPath);
  const linkedDir = dirname(configured);
  // The same data/ folder under both roots, so no saved file moves.
  if (basename(dataDir) !== 'data' || basename(linkedDir) !== 'data' || canonicalizeTrackerPath(linkedDir) !== dataDir) return written;
  const root = canonicalizeTrackerPath(dirname(linkedDir));
  return root === written || holdsReports(written) ? written : root;
}

/** Whether `root` has a `reports/` folder. One that can't be read counts: unreadable is not missing. */
function holdsReports(root) {
  try {
    return statSync(join(root, 'reports')).isDirectory();
  } catch (err) {
    return err.code !== 'ENOENT' && err.code !== 'ENOTDIR';
  }
}

/**
 * The workspace root a tracker path names as written, with nothing looked up:
 * the tracker's parent in the `data/applications.md` layout, else its own
 * folder. For a tracker in a linked `data/` this is the folder beside the
 * link's target. Only a reader that also accepts a report there wants it;
 * every other caller wants resolveWorkspaceRoot().
 *
 * @param {string} trackerPath - Tracker path.
 * @returns {string} Absolute directory.
 */
export function workspaceRootAsWritten(trackerPath) {
  const trackerDir = dirname(trackerPath);
  return basename(trackerDir) === 'data' ? dirname(trackerDir) : trackerDir;
}

/**
 * The tracker's folder as its workspace has it. A report link is written
 * relative to this folder. It is dirname(trackerPath), except in a linked
 * `data/` that keeps its workspace (see resolveWorkspaceRoot): the real folder
 * is then somewhere else, and a link worked out from there would name the
 * report by a path through that other place.
 *
 * @param {string} trackerPath - Tracker path, typically from resolveTrackerPath().
 * @returns {string} Absolute directory, spelled like resolveWorkspaceRoot().
 */
export function trackerDirInWorkspace(trackerPath) {
  const root = resolveWorkspaceRoot(trackerPath);
  return root === workspaceRootAsWritten(trackerPath) ? dirname(trackerPath) : join(root, 'data');
}

/**
 * The `jds/` folders that can hold a saved posting for this tracker's rows:
 * the workspace's own, then the one beside the real tracker. They differ in a
 * linked `data/`, where moving a row to Interview saved its posting beside the
 * link's target before resolveWorkspaceRoot() kept the workspace.
 *
 * @param {string} trackerPath - Absolute tracker path.
 * @returns {string[]} Absolute folders, the workspace's first.
 */
export function captureDirsFor(trackerPath) {
  return [...new Set([resolveWorkspaceRoot(trackerPath), workspaceRootAsWritten(trackerPath)])].map((root) => join(root, 'jds'));
}

/**
 * Workspace root for a script started from `rootDir`, derived from the
 * *uncanonicalized* tracker path. This does not realpath the tracker first, so
 * a workspace that only symlinks its `data/` directory (the natural workaround
 * for #524) resolves to the repo rather than the symlink's target (#3169).
 * Pointing `CAREER_OPS_TRACKER` at a genuinely external workspace keeps moving
 * the whole set together (#2471), since the raw path is then the external
 * tracker itself.
 *
 * Where resolveWorkspaceRoot() keeps the workspace of a linked `data/`,
 * `resolveWorkspaceRoot(resolveTrackerPath(rootDir))` names the same workspace
 * with its links followed. This function does not canonicalize the root, so it
 * keeps the spelling the module's containment checks compare against (they
 * realpath both sides themselves for the symlinked-ancestor case, e.g. /tmp ->
 * /private/tmp).
 *
 * @param {string} rootDir - The career-ops data root directory.
 * @returns {string} Absolute workspace root directory.
 */
export function resolveWorkspaceRootFor(rootDir) {
  return resolveWorkspaceRoot(resolve(rawTrackerPath(rootDir)));
}

/**
 * Directories a tracker's relative links can be resolved from, for
 * findDeadReportLink(). The realpathed tracker's folder comes first, then the
 * folder of the tracker path as given, deduplicated.
 *
 * They differ when the tracker is a symlinked FILE, e.g. `data/applications.md`
 * linked into a private repo while `reports/` stays in the checkout. Editors
 * resolve `../reports/...` from the link's own folder, so checking only the
 * target's folder flagged every live link as missing (#5374). Same raw-path idea
 * as resolveWorkspaceRootFor (#3169); the lock key keeps the canonical path.
 *
 * @param {string} rootDir - The career-ops data root directory.
 * @returns {string[]} One or two absolute directories.
 */
export function trackerLinkDirsFor(rootDir) {
  const raw = resolve(rawTrackerPath(rootDir));
  return [...new Set([dirname(canonicalizeTrackerPath(raw)), dirname(raw)])];
}

/**
 * Resolve the PDF manifest (`data/pdf-index.tsv`) for the workspace that owns
 * a tracker. `CAREER_OPS_PDF_INDEX` overrides it explicitly.
 *
 * One definition for every reader, because the manifest path was previously
 * rebuilt from a literal in each script — and each picked its own base
 * directory, so `merge-tracker.mjs` derived it from the tracker while
 * `sync-pdf-flags.mjs` and `find.mjs` used their own install directory. Scripts
 * that resolve the tracker from `CAREER_OPS_TRACKER` then read one workspace's
 * manifest against another's tracker (#2471).
 *
 * @param {string} trackerPath - Tracker path, typically from resolveTrackerPath().
 * @returns {string} Absolute path to the PDF manifest.
 */
export function resolvePdfIndexPath(trackerPath) {
  return process.env.CAREER_OPS_PDF_INDEX
    || join(resolveWorkspaceRoot(trackerPath), 'data', 'pdf-index.tsv');
}

/**
 * Convert the tracker path into one stable absolute spelling before hashing it.
 *
 * Equivalent tracker paths can be written in multiple ways, such as a relative
 * path from the current shell, an absolute path, or a path that travels through
 * a symlink. The lock key must be based on one canonical spelling so all
 * processes that target the same tracker also target the same lock directory.
 *
 * @param {string} path - Raw tracker path from config, env, or the default.
 * @returns {string} Absolute canonical path when the file exists, else resolved path.
 */
import { canonicalizeTrackerPath, rawTrackerPath, storedSpelling, trackerPathAsConfigured } from './path-resolver.mjs';
export { canonicalizeTrackerPath };

/**
 * Check whether one absolute path stays inside another directory.
 *
 * This protects recursive lock cleanup from accepting paths that escape the
 * system temp directory through `..` segments or unrelated absolute roots.
 * Also the shared boundary check for outcome.mjs's --clean-output (#2653,
 * #2911), where an output/ path must be validated before ever being deleted.
 *
 * @param {string} childPath - Candidate path to validate.
 * @param {string} parentDir - Required parent directory boundary.
 * @param {{relative: Function, isAbsolute: Function, sep: string}} [pathMod] -
 *   Path primitives to use, defaulting to the platform's own. Tests pass
 *   `path.win32` or `path.posix` to deterministically exercise one platform's
 *   separator and absolute-path rules (drive letters, UNC paths) regardless
 *   of the host OS running the suite.
 * @returns {boolean} True when childPath is inside parentDir or equal to it.
 */
export function pathIsInside(childPath, parentDir, pathMod = { relative, isAbsolute, sep }) {
  const relativePath = pathMod.relative(parentDir, childPath);
  return relativePath === '' || (relativePath !== '..' && !relativePath.startsWith(`..${pathMod.sep}`) && !pathMod.isAbsolute(relativePath));
}

/**
 * Walk up to the nearest ancestor that exists on disk.
 *
 * `lstatSync`, not `statSync`: a symlink must count as existing in its own
 * right, so the caller canonicalizes the link itself rather than walking past
 * it to a parent that looks contained.
 *
 * @param {string} pathValue - Absolute candidate path.
 * @returns {string} The candidate, or its nearest existing ancestor.
 */
function nearestExistingPath(pathValue) {
  let candidate = pathValue;
  while (true) {
    try {
      lstatSync(candidate);
      return candidate;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      const parent = dirname(candidate);
      if (parent === candidate) throw error;
      candidate = parent;
    }
  }
}

/**
 * Check containment both lexically AND canonically (symlinks resolved).
 *
 * `pathIsInside` compares strings, which is right for a boundary that is only
 * ever about spelling (the lock-name guard) and for the injected-`pathMod`
 * tests that exercise win32/posix rules on paths that do not exist. It is NOT
 * enough before deleting: `resolve()` never follows symlinks, so an `output/`
 * containing a link to somewhere else lets a path spell itself as contained
 * while pointing outside — and the deletion is unrecoverable.
 *
 * Mirrors `isWorkspaceOutputPath` in generate-pdf.mjs, which guards the far
 * lower-stakes *write* path. Lives here so a third copy is not needed; that
 * one should be migrated onto this rather than left to drift (see #2911).
 *
 * @param {string} childPath - Candidate path to validate.
 * @param {string} parentDir - Required parent directory boundary.
 * @returns {boolean} True only when the path is inside both lexically and after
 *   resolving symlinks. False if canonicalization fails for any reason.
 */
export function pathIsInsideCanonical(childPath, parentDir) {
  const parent = resolve(parentDir);
  const child = resolve(childPath);
  if (!pathIsInside(child, parent)) return false;

  try {
    const canonicalParent = realpathSync(parent);
    const canonicalChild = realpathSync(nearestExistingPath(child));
    return pathIsInside(canonicalChild, canonicalParent);
  } catch {
    return false;
  }
}

/**
 * Compute the tracker lock directory for a tracker file.
 *
 * The lock name is derived from a hash of the canonical tracker path, so every
 * writer (`merge-tracker.mjs`, `set-status.mjs`) that targets the same tracker
 * contends on the same lock. `CAREER_OPS_TRACKER_LOCK` exists for tests and
 * unusual local layouts, but lock directories are removed recursively, so
 * env-provided paths must be absolute, live under the OS temp directory, and
 * use the career-ops lock-name prefix. Invalid values are ignored and the
 * deterministic temp-dir default is used instead.
 *
 * @param {string} appsFile - Canonical tracker path (see canonicalizeTrackerPath).
 * @returns {string} Safe lock directory path.
 */
export function trackerLockDirFor(appsFile) {
  // The Go dashboard's copy of this function canonicalizes with EvalSymlinks,
  // which on Windows writes every component as the filesystem stores it: the
  // long name for an 8.3 alias such as a short %TEMP%, and the stored case. The
  // lock name hashes the path string, so it is computed on that spelling too,
  // or the two languages lock different directories (#4957).
  const lockKey = createHash('sha256').update(storedSpelling(appsFile)).digest('hex').slice(0, 16);
  const tmpRoot = storedSpelling(realpathSync(tmpdir()));
  const fallback = join(tmpRoot, `career-ops-merge-tracker-${lockKey}.lock`);
  const envValue = process.env.CAREER_OPS_TRACKER_LOCK;
  if (!envValue || !isAbsolute(envValue)) return fallback;

  const candidate = resolve(envValue);
  const parentDir = dirname(candidate);
  // A parent that does not exist yet is taken as written, as Go does when
  // EvalSymlinks fails.
  const canonicalParent = existsSync(parentDir) ? storedSpelling(realpathSync(parentDir)) : resolve(parentDir);
  if (!pathIsInside(canonicalParent, tmpRoot)) return fallback;
  if (!basename(candidate).startsWith('career-ops-merge-tracker-')) return fallback;
  return candidate;
}

/**
 * Acquire an exclusive filesystem lock for one tracker mutation.
 *
 * The critical section must cover the full read/modify/write/move sequence, not
 * just the final write. Otherwise two processes can read the same old tracker
 * snapshot, compute independent updates, and let the later writer erase rows
 * written by the earlier one. The protocol (atomic directory creation, owner
 * metadata, jittered retry, stale-owner recovery, and a token-checked release
 * so one process cannot delete another process's newer lock) is
 * lib/dir-lock.mjs, the same one every other core lock uses.
 *
 * @param {string} lockDir - Directory path used as the lock sentinel.
 * @param {object} [options] - Lock timing options.
 * @param {number} [options.timeoutMs=60000] - Maximum time to wait for the lock.
 * @param {number} [options.retryMs=75] - Delay between acquisition attempts.
 * @param {number} [options.staleMs=600000] - Metadata-free stale-lock threshold, floored at OWNERLESS_GRACE_MS.
 * @param {string} [options.tracker] - Tracker path recorded in owner metadata.
 * @param {Function} [options.removeLock] - Release hook for deterministic fault tests.
 * @returns {Promise<{attempts:number,waitMs:number,staleRecovered:boolean,release:Function}>}
 * Lock handle with metadata and an idempotent release method.
 */
export async function acquireTrackerLock(lockDir, options = {}) {
  // Test-only ordering signal for the cross-process writer-lock suite. It is
  // emitted only after this process successfully creates the recover guard,
  // and remains on disk after that short-lived directory is removed. The
  // parent can therefore prove both contention and guard creation without
  // sampling a sub-millisecond window. Production callers have no marker path
  // and keep the existing lock behavior.
  const testWaitingMarker = process.env.NODE_ENV === 'test'
    ? process.env.CAREER_OPS_TRACKER_TEST_LOCK_WAIT_MARKER
    : undefined;
  return acquireDirLock(lockDir, {
    timeoutMs: options.timeoutMs ?? 60_000,
    retryMs: options.retryMs ?? 75,
    staleMs: options.staleMs ?? 10 * 60_000,
    owner: { tracker: options.tracker ?? '' },
    removeLock: typeof options.removeLock === 'function' ? options.removeLock : undefined,
    onRecoverGuard: testWaitingMarker
      ? () => writeFileSync(testWaitingMarker, JSON.stringify({
        pid: process.pid, ppid: process.ppid, lockDir, guardCreated: true,
      }), { flag: 'wx' })
      : undefined,
    // Tagged so callers can tell "lock is busy, retry later" apart from
    // filesystem/configuration failures rethrown out of the acquisition loop.
    timeoutError: () => Object.assign(
      new Error(`Timed out waiting for tracker lock at ${lockDir}`),
      { code: 'LOCK_TIMEOUT' },
    ),
  });
}

/**
 * Open one serialized read/replace transaction for an applications tracker.
 * Writers receive only the canonical path plus guarded read and atomic replace
 * operations, keeping the complete mutation inside one shared lock lifetime.
 */
export async function openTrackerTransaction(appsFile, options = {}) {
  const trackerPath = canonicalizeTrackerPath(appsFile);
  const { lockDir = trackerLockDirFor(trackerPath), ...lockOptions } = options;
  const lock = await acquireTrackerLock(lockDir, {
    timeoutMs: Number(process.env.CAREER_OPS_TRACKER_LOCK_TIMEOUT_MS) || 60_000,
    retryMs: Number(process.env.CAREER_OPS_TRACKER_LOCK_RETRY_MS) || 75,
    staleMs: Number(process.env.CAREER_OPS_TRACKER_LOCK_STALE_MS) || 10 * 60_000,
    tracker: trackerPath,
    ...lockOptions,
  });
  let closed = false;
  let closeError = null;
  const assertOpen = () => {
    if (closed) throw new Error('Tracker transaction is already closed');
  };
  return {
    path: trackerPath,
    read() {
      assertOpen();
      return readUserText(trackerPath);
    },
    replace(content) {
      assertOpen();
      writeFileAtomic(trackerPath, content);
    },
    close() {
      if (closed) return closeError;
      try {
        lock.release();
      } catch (err) {
        closeError = err;
        console.error(`Warning: tracker transaction closed but lock cleanup failed at ${lockDir}: ${err.message}`);
      } finally {
        closed = true;
      }
      return closeError;
    },
  };
}

// State and backups: career-ops writes these itself, so it may replace them in
// any encoding. Every other file is checked, whatever its name: a link such as
// follow-ups.md can lead to a file with another ending, or with none.
const OWN_FILE = /\.(?:json|bak)$/i;

/**
 * Stop at a file saved as UTF-16: Notepad's "UTF-16" (once "Unicode") and what
 * `>` writes in Windows PowerShell 5. Read as UTF-8, no line of it matches
 * anything, so a full file looks empty.
 *
 * Without a byte order mark, a plain first letter still has a NUL beside it.
 *
 * The advice starts with a copy: UTF-8 rows that an older version added behind
 * the UTF-16 text turn into other characters when an editor saves the file.
 *
 * @param {string} path - Named in the error.
 * @param {Uint8Array} bytes - The file, or at least its first two bytes.
 * @returns {void}
 */
export function assertNotUtf16(path, bytes) {
  const [a, b] = bytes;
  const marked = (a === 0xff && b === 0xfe) || (a === 0xfe && b === 0xff);
  if (!marked && (b === undefined || (a === 0) === (b === 0))) return;
  throw Object.assign(new Error(`${path} is saved as UTF-16 ("Unicode"), which cannot be read here. `
    + 'It was not changed. Make a copy of it first, in case newer rows look garbled in an editor. '
    + 'Then open it in a text editor, save it with the encoding UTF-8, and run this again.'), { code: 'NOT_UTF8' });
}

/**
 * The text of a user file, or an error when it is saved as UTF-16.
 *
 * @param {string} path
 * @param {Buffer} [bytes] - The file, when the caller has read it already.
 * @returns {string}
 */
export function readUserText(path, bytes = readFileSync(path)) {
  assertNotUtf16(path, bytes);
  return bytes.toString('utf-8');
}

/**
 * Stop at a user file saved as UTF-16, from its first two bytes: before text
 * made from a reading of it replaces it, or before work that relies on it. A
 * file that is missing, or that cannot be opened, is left to the caller.
 *
 * @param {string} path
 * @returns {void}
 */
export function assertUserFileReadable(path) {
  if (OWN_FILE.test(path)) return;
  const first = Buffer.alloc(2);
  let read = 0;
  try {
    if (!statSync(path).isFile()) return;
    const fd = openSync(path, 'r');
    try { read = readSync(fd, first, 0, 2, 0); } finally { closeSync(fd); }
  } catch {
    return;
  }
  assertNotUtf16(path, first.subarray(0, read));
}

/**
 * Replace a tracker file atomically using a same-directory temporary file.
 *
 * Writing into the same directory keeps the final rename atomic on normal
 * filesystems and avoids exposing a partially written `applications.md` to other
 * readers. The rename retries through short Windows contention (see
 * `renameSyncWithRetry`). If the write or rename ultimately fails, the temporary
 * file is cleaned up before the original error is rethrown.
 *
 * The replacement is a NEW file, so it takes the process umask rather than the
 * original's permissions. Pass `mode` to carry them over: it is applied to the
 * temporary file before the rename, so the destination is never observable with
 * wider permissions than it had.
 *
 * Text never replaces a user file saved as UTF-16 (see assertUserFileReadable).
 * A Buffer does: its caller kept the file's own bytes or a copy of the file, or
 * the file is one that career-ops makes itself.
 *
 * `noReplace` publishes the completed temporary file with an exclusive hard
 * link instead: an existing destination, including a symlink, is never replaced.
 * This protects the final directory entry, not against an adversary changing
 * ancestor directories; callers still own their workspace containment checks.
 *
 * @param {string} path - Final file path to replace.
 * @param {string|Uint8Array} content - Complete file content to write.
 * @param {{mode?: number, noReplace?: boolean}} [options] - `mode`: permission bits;
 *   `noReplace`: refuse an existing destination (defaults to false).
 * @returns {void}
 */
export function writeFileAtomic(path, content, { mode: requestedMode, noReplace = false } = {}) {
  // Not with noReplace: that refuses every existing file, with EEXIST.
  if (typeof content === 'string' && !noReplace) assertUserFileReadable(path);
  const tmpPath = join(dirname(path), `.${basename(path)}.${process.pid}.${Date.now()}.${randomUUID()}.tmp`);
  let ownsTemporary = !noReplace;
  try {
    // The rename replaces the file, so a fresh temp file would come back under
    // the umask and lose a mode the user narrowed (chmod 600 on
    // data/applications.md or data/contacts.tsv, which holds recruiters' phone
    // numbers). Keep the mode the target already had unless the caller names
    // one (#9726).
    const mode = requestedMode ?? existingFileMode(path);
    if (noReplace) {
      // Open exclusively before claiming ownership: a failed open must not
      // clean up a pre-existing entry, even at this random temporary name.
      const fd = openSync(tmpPath, 'wx', mode ?? 0o666);
      ownsTemporary = true;
      try {
        writeFileSync(fd, content, { flush: true });
        if (mode !== undefined) fchmodSync(fd, mode);
      } finally {
        closeSync(fd);
      }
      // link is atomic and fails with EEXIST if another writer won the name.
      // Never unlink the destination on failure: it belongs to that writer.
      linkSync(tmpPath, path);
      rmSync(tmpPath, { force: true });
      return;
    }
    // flush: fsync before the rename, so a write error that surfaces only at
    // sync time (ENOSPC on some filesystems), or a crash, cannot leave the
    // rename durable and the data not.
    if (mode === undefined) {
      writeFileSync(tmpPath, content, { flush: true });
    } else {
      // Creation honours the umask, so it can only narrow `mode`; chmod then
      // sets it exactly.
      writeFileSync(tmpPath, content, { mode, flush: true });
      chmodSync(tmpPath, mode);
    }
    renameSyncWithRetry(tmpPath, path);
  } catch (err) {
    if (ownsTemporary) rmSync(tmpPath, { force: true });
    throw err;
  }
}

/**
 * The mode bits of the regular file at `path`, or undefined when there is no
 * file there yet, or when the path is a symlink.
 *
 * A symlink is not inherited from: the rename replaces the link itself, not
 * the file it points at, so the referent's mode says nothing about where the
 * new file lands (a 644 referent behind a private directory would come back
 * 644 in a traversable one). A link keeps the previous behaviour, the mode
 * the umask gives a new file.
 *
 * @param {string} path
 * @returns {number|undefined}
 */
function existingFileMode(path) {
  try {
    const stat = lstatSync(path);
    return stat.isFile() ? stat.mode & 0o777 : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Copy `filePath` onto `filePath + suffix` without exposing a partial backup.
 *
 * Each tool passes its own suffix (`.pre-merge.bak`, `.pre-dedup.bak`, ...),
 * so running a second tool never replaces the copy the first one saved.
 *
 * A direct copy onto the backup truncates that file first. A failure mid-copy
 * removes the previous recovery file, and a reader can observe a short one.
 * The copy lands in a sibling temp file. The rename replaces the backup only
 * after that copy finishes, so a failure leaves the previous backup alone.
 *
 * @param {string} filePath - The file to copy.
 * @param {string} suffix - The tool's backup suffix; must end in `.bak`.
 * @returns {string} The backup path.
 */
export function backupFileAtomically(filePath, suffix) {
  if (typeof suffix !== 'string' || !/^\.[\w-]+\.bak$/.test(suffix)) {
    throw new TypeError(`backupFileAtomically: suffix must look like ".pre-<tool>.bak", got ${JSON.stringify(suffix)}`);
  }
  const bak = `${filePath}${suffix}`;
  const tmpPath = join(dirname(bak), `.${basename(bak)}.${process.pid}.${Date.now()}.${randomUUID()}.tmp`);
  try {
    copyFileSync(filePath, tmpPath);
    renameSyncWithRetry(tmpPath, bak);
  } catch (err) {
    rmSync(tmpPath, { force: true });
    throw err;
  }
  return bak;
}

/**
 * Replace a hand-edited user file (cv.md, article-digest.md, portals.yml)
 * atomically, keeping what an in-place write kept.
 *
 * A bare writeFileSync truncates the file before writing it, so a crash or a
 * full disk mid-write leaves the user's only copy empty or cut short. The
 * atomic replacement is a new file, which would otherwise turn a symlinked
 * cv.md into a regular file and drop the file's permissions; writing through
 * the real path and carrying the mode over keeps both. A symlink whose target
 * does not exist yet (article-digest.md before its first entry) is followed
 * too, so the target is created.
 *
 * @param {string} path - The file to replace (may be a symlink, or not exist yet).
 * @param {string} content - Complete file content to write.
 * @returns {void}
 */
export function replaceUserFile(path, content) {
  const target = canonicalSavePath(path, { create: true });
  const exists = existsSync(target);
  // A rename only needs the directory to be writable, so it would replace a
  // file the user made read-only. The in-place write refused; so does this
  // (throws EACCES/EPERM).
  if (exists) accessSync(target, fsConstants.W_OK);
  // 0o7777, not 0o777: the setuid/setgid/sticky bits are part of the mode the
  // user set, and followup-seed used to carry them over by hand (#9790 review).
  const mode = exists ? statSync(target).mode & 0o7777 : undefined;
  writeFileAtomic(target, content, { mode });
}

/**
 * The file replaceUserFile() writes, for a lock beside it: the real path, or for
 * a dangling symlink chain the path at its end, which an in-place write would
 * have created. It has that name before its folder is there, too.
 *
 * @param {string} path
 * @returns {string}
 */
export function userFileWriteTarget(path) {
  return canonicalLockPath(path);
}

/**
 * The transition ledger sits beside the tracker file, so CAREER_OPS_TRACKER
 * redirects (tests, custom layouts) keep it next to the tracker it describes.
 *
 * @param {string} trackerPath
 * @returns {string}
 */
export function statusLogPath(trackerPath) {
  return join(dirname(trackerPath), 'status-log.tsv');
}

/**
 * Append whole rows to a line-oriented user file (status-log.tsv, scan-history.tsv,
 * batch-input.tsv, agent-inbox.md and the like), first closing an unterminated last row.
 *
 * These ledgers are plain text a user may open and save by hand. An editor that
 * drops the final newline leaves the last row unterminated, and a bare
 * appendFileSync then writes the next row straight onto it: the old row's last
 * cell grows by the new row's first, and the new row never exists. Every reader
 * skips a malformed line quietly, so nothing reports the loss.
 *
 * Only the last byte is read, and the first two: rows added to a UTF-16 file
 * leave a file no program reads whole. A missing or empty file needs no leading newline.
 *
 * @param {string} path - Ledger file.
 * @param {string} text - One or more complete rows, each ending in a newline.
 * @param {{rollback?: boolean | 'own', eol?: string}} [options] - `rollback: false`
 *   leaves the file as a failed append left it. For a file whose writers share no
 *   lock: cutting it back could remove a row another writer added meanwhile.
 *   `rollback: 'own'` is for a file an agent or a person also adds lines to by
 *   hand: it cuts back only when the file grew by exactly the bytes this append
 *   wrote, and otherwise leaves it and says so. If it wrote nothing, there is
 *   nothing to undo. `eol` is what closes an unterminated last row: '\r\n' for a
 *   CRLF file.
 * @returns {void}
 */
export function appendLedgerRows(path, text, { rollback = true, eol = '\n' } = {}) {
  let lead = '';
  let before = 0;
  let existed = false;
  let fd;
  try {
    fd = openSync(path, 'r');
    existed = true;
  } catch (err) {
    // Only a missing file starts at size 0. Any other read failure, such as a
    // ledger that is writable but not readable, must stop here. Treating it as
    // missing would truncate the real file to empty when the append then fails.
    if (err?.code !== 'ENOENT') throw err;
    fd = null;
  }
  if (fd !== null) {
    try {
      const { size } = fstatSync(fd);
      before = size;
      if (size > 0) {
        const last = Buffer.alloc(1);
        readSync(fd, last, 0, 1, size - 1);
        if (last[0] !== 0x0a) lead = eol;
        const first = Buffer.alloc(Math.min(size, 2));
        readSync(fd, first, 0, first.length, 0);
        assertNotUtf16(path, first);
      }
    } finally {
      closeSync(fd);
    }
  }
  // appendFileSync can throw after the new bytes are already in the file, for
  // example when the close fails. The caller reports the failure and may retry,
  // which would record the same row again. Put the file back to the size it
  // had before this append. A truncate that itself fails is reported: hiding it
  // would leave the caller believing the ledger was unchanged.
  let written = 0;
  try {
    if (rollback === 'own') {
      // writeSync() says how much it wrote; appendFileSync() does not.
      const bytes = Buffer.from(lead + text, 'utf-8');
      const out = openSync(path, 'a');
      try {
        while (written < bytes.length) written += writeSync(out, bytes, written);
      } finally {
        closeSync(out);
      }
    } else {
      appendFileSync(path, lead + text, 'utf-8');
    }
  } catch (err) {
    if (!rollback || (rollback === 'own' && written === 0)) throw err;
    let changed = false;
    try {
      changed = rollback === 'own' && statSync(path).size !== before + written;
      if (!changed) truncateSync(path, before);
    } catch (undoErr) {
      if (undoErr?.code === 'ENOENT' && !existed) throw err;
      const failure = new Error(
        `${path}: the append failed (${err.code || err.message}) and the ledger could not be put back (${undoErr.code || undoErr.message})`,
        { cause: err },
      );
      failure.code = undoErr.code;
      throw failure;
    }
    if (changed) {
      const failure = new Error(
        `${path}: the append failed (${err.code || err.message}) and the file changed meanwhile, so it was left as it is. Check its last lines before you try again.`,
        { cause: err },
      );
      failure.code = err.code;
      throw failure;
    }
    throw err;
  }
}

/**
 * Load the canonical tracker states from `templates/states.yml`.
 *
 * states.yml is the single source of truth for the canonical states and
 * their aliases. Parsing it here (instead of hardcoding the list) means a new
 * state or alias lands in one file and every consumer follows.
 *
 * `description` and `terminal` are passed through for callers that EXPLAIN the
 * states rather than list them (set-status.mjs --help). Both default rather
 * than throw: an entry omitting them is still a usable state.
 *
 * @param {string} statesPath - Path to templates/states.yml.
 * @returns {{id:string,label:string,aliases:string[],description:string,terminal:boolean}[]} Parsed state entries.
 */
export function loadCanonicalStates(statesPath) {
  const doc = loadYaml(readFileSync(statesPath, 'utf-8'));
  if (!doc || !Array.isArray(doc.states)) {
    throw new Error(`Malformed states file at ${statesPath}: expected a top-level "states" list`);
  }
  return doc.states.map(s => ({
    id: String(s.id ?? ''),
    label: String(s.label ?? ''),
    aliases: Array.isArray(s.aliases) ? s.aliases.map(String) : [],
    description: String(s.description ?? ''),
    terminal: s.terminal === true,
  }));
}

/**
 * Resolve user input to a canonical state label, strictly.
 *
 * Case-insensitive match against each state's label, id, and aliases, after
 * stripping markdown bold. Unlike merge-tracker's lenient batch normalization
 * (which defaults unknowns to "Evaluated" so a whole merge isn't lost), this
 * is the strict variant for interactive/CLI use: unknown input returns null so
 * the caller can reject it before anything touches the tracker.
 *
 * @param {string} input - Raw state text from the user or a script.
 * @param {{id:string,label:string,aliases:string[]}[]} states - From loadCanonicalStates().
 * @returns {string|null} Canonical label (e.g. "Applied"), or null when unknown.
 */
/**
 * Case-fold a status the way a HUMAN typed it, not the way JS lowercases it.
 *
 * JavaScript lowercases the Turkish dotted capital `İ` (U+0130) to `i` plus a
 * COMBINING DOT ABOVE (U+0307), and the mark survives — so `TEKLİF` becomes
 * `tekli\u0307f`, which equals no alias anyone would ever write. Turkish
 * uppercase status words are ordinary, so every all-caps Turkish row missed.
 *
 * Dropping U+0307 after an NFKC lowercase repairs it for every alias at once, rather
 * than listing the ~32 mark-bearing spellings the aliases would otherwise need
 * — a list that would also have to carry `ski\u0307p` and `hi\u0307red`, and that
 * would silently need extending on every future alias containing an `i`.
 *
 * No canonical state, label or alias legitimately contains U+0307, so this
 * cannot collapse two different states together (asserted in test-all).
 *
 * @param {*} input - Raw status text.
 * @returns {string} Lowercased, mark-folded, bold/whitespace-stripped status.
 */
export function foldStatusInput(input) {
  return String(input ?? '')
    .replace(/\*\*/g, '')
    .trim()
    .normalize('NFKC')
    .toLowerCase()
    // NO `NFD`, for the same structural reason normalizeTextKey documents:
    // NFKC leaves ż, ė and ġ as SINGLE precomposed code points so this strip
    // cannot reach their dots, while `i` + U+0307 (what lowercasing `İ`
    // produces) has no precomposed form and stays exposed. Decomposing first
    // looks equivalent and is not — it collapses Żubr/Zubr, Ėmė/Eme and
    // Ġenerali/Generali, which is what 5df43e7 had to undo on the company key.
    .replace(/\u0307/gu, '');
}

export function resolveCanonicalState(input, states) {
  const clean = foldStatusInput(input);
  if (!clean) return null;
  for (const s of states) {
    if (s.label.toLowerCase() === clean) return s.label;
    if (s.id.toLowerCase() === clean) return s.label;
    if (s.aliases.some(a => a.toLowerCase() === clean)) return s.label;
  }
  return null;
}

// The bold and date a Status cell carries live in their own module: liveness-core
// reads the same cells and the web app loads it without an npm install (#5177).
export { stripStatusDecoration, statusTextAfterDate, stateTextAfterDate, statusDateInCell, laterStateInCell } from './tracker-parse.mjs';

/**
 * A Notes cell with `entry` put first, as its own entry. set-status.mjs reads
 * Notes as "; "-separated entries (--note, --replace-note), so text a writer
 * moves out of another cell is joined the same way, or the note beside it can
 * no longer be found. A "—" or "-" placeholder is no note, and gives way.
 *
 * @param {*} notes - The Notes cell as it stands.
 * @param {string} entry - Text to put first.
 * @returns {string}
 */
export function prependNote(notes, entry) {
  const kept = String(notes ?? '').trim();
  return kept && kept !== '—' && kept !== '-' ? `${entry}; ${kept}` : entry;
}

/**
 * Whether `entry` is already a whole "; "-separated entry of a Notes cell, or
 * the whole cell. Text inside a longer entry ("sent" in "sent CV") is not:
 * --replace-note can replace that entry, and the text would go with it.
 *
 * @param {*} notes - The Notes cell as it stands.
 * @param {string} entry - Text to look for.
 * @returns {boolean}
 */
export function hasNoteEntry(notes, entry) {
  const kept = String(notes ?? '').trim();
  return kept === entry || kept.startsWith(`${entry}; `) || kept.endsWith(`; ${entry}`) || kept.includes(`; ${entry}; `);
}

/**
 * Resolve a raw tracker status CELL to its canonical lowercase state id.
 *
 * The read-side twin of resolveCanonicalState(): scripts that bucket or compare
 * tracker rows (analyze-patterns, tracker-sync-check) work in ids
 * (`interview`), not labels (`Interview`), and read cells that legacy trackers
 * left with a date appended (`Rejected 2026-06-01`). Both steps live here so no
 * reader needs its own alias table. The hand-copied ones had drifted: a
 * `Mülakat` row counted as "pending" in the pattern analysis and as an
 * unrecognized status in the sync check.
 *
 * @param {*} input - Raw status cell from applications.md.
 * @param {{id:string,label:string,aliases:string[]}[]} states - From loadCanonicalStates().
 * @returns {string|null} Canonical id (e.g. "interview"), or null when unknown.
 */
export function resolveCanonicalStateId(input, states) {
  const label = resolveCanonicalState(stripStatusDecoration(input), states);
  if (label === null) return null;
  return states.find(s => s.label === label).id.toLowerCase();
}

/**
 * Canonical process-exit codes shared by every locked, single-purpose
 * tracker-writer CLI (set-status.mjs, mark-pdf-ready.mjs, ...) — one source
 * so a new script can't drift from the numbering an existing one already
 * commits to (callers/CI may depend on these exact values).
 */
export const CLI_EXIT = { OK: 0, USAGE: 1, NOT_FOUND: 2, AMBIGUOUS: 3, LOCK_TIMEOUT: 4 };

/**
 * Build a failWith(exitCode, code, message, extra) bound to a --json flag,
 * shared by every canonical tracker-writer CLI so the JSON-vs-human error
 * contract can't drift between them.
 *
 * With json:true the error object goes to stdout so machine callers always
 * parse one stream; the human-readable message always goes to stderr.
 *
 * @param {boolean} json - The CLI's --json flag.
 * @returns {(exitCode: number, code: string, message: string, extra?: object) => never}
 */
export function makeCliFailWith(json) {
  return function failWith(exitCode, code, message, extra = {}) {
    if (json) {
      console.log(JSON.stringify({ error: message, code, ...extra }));
    }
    console.error(`❌ ${message}`);
    process.exit(exitCode);
  };
}

/**
 * Build a failUsage(message) bound to raw argv and a USAGE string, shared by
 * every canonical tracker-writer CLI so the usage-error contract can't drift
 * between them. The copies differ only in defaultMessage.
 *
 * Print usage (plus an optional specific complaint) and exit CLI_EXIT.USAGE.
 *
 * With --json a structured usage-error payload goes to stdout (same shape as
 * failWith) so machine callers always parse one stream. failUsage can fire
 * mid-argv-parse — before flags.json is settled — so JSON mode is detected
 * from the raw argv directly. JSON must be the last thing written to stdout;
 * machine callers parse stdout as one JSON document. The human-readable
 * `❌` line always goes to stderr.
 *
 * Without --json, a specific complaint is printed to stderr only when a
 * message was given, then the USAGE text.
 *
 * @param {{argv: string[], usage: string, defaultMessage: string}} options
 * @returns {(message?: string|null) => never}
 */
export function makeCliFailUsage({ argv, usage, defaultMessage }) {
  return function failUsage(message) {
    const msg = message ?? defaultMessage;
    if (argv.includes('--json')) {
      // JSON must be the last thing written to stdout; machine callers parse stdout as one JSON document.
      console.log(JSON.stringify({ error: msg, code: 'usage' }));
      console.error(`❌ ${msg}`);
    } else {
      if (message) console.error(`❌ ${message}\n`);
      console.error(usage);
    }
    process.exit(CLI_EXIT.USAGE);
  };
}

/**
 * Acquire the shared tracker lock for a locked read-modify-write CLI,
 * routing any failure through the caller's failWith so every canonical
 * writer surfaces lock errors identically (LOCK_TIMEOUT → CLI_EXIT.LOCK_TIMEOUT,
 * anything else → CLI_EXIT.USAGE as a non-retryable config/filesystem error).
 *
 * Dry-run never writes, so it must not hold the exclusive lock: a read-only
 * preview should not block (or be blocked by) another writer — returns null
 * in that case. Registers the `process.exit` release safety net these CLIs
 * rely on (failWith/failUsage/row-resolution all exit directly and skip an
 * explicit release — release() is idempotent, so both firing is fine).
 *
 * @param {string} appsFile - Canonical tracker path (resolveTrackerPath()).
 * @param {{dryRun: boolean, failWith: (exitCode: number, code: string, message: string, extra?: object) => never}} options
 * @returns {Promise<{release: Function}|null>}
 */
export async function acquireTrackerLockForCli(appsFile, { dryRun, failWith }) {
  if (dryRun) return null;
  let lock;
  try {
    lock = await acquireTrackerLock(trackerLockDirFor(appsFile), {
      timeoutMs: Number(process.env.CAREER_OPS_TRACKER_LOCK_TIMEOUT_MS) || 60_000,
      retryMs: Number(process.env.CAREER_OPS_TRACKER_LOCK_RETRY_MS) || 75,
      staleMs: Number(process.env.CAREER_OPS_TRACKER_LOCK_STALE_MS) || 10 * 60_000,
      tracker: appsFile,
    });
  } catch (err) {
    // Exit 4 means "lock is busy — retry later" and must stay reserved for
    // the actual timeout. Filesystem/configuration failures (EACCES on the
    // lock dir, unwritable owner.json, …) are not retryable and fail as a
    // config error instead.
    if (err?.code === 'LOCK_TIMEOUT') {
      failWith(CLI_EXIT.LOCK_TIMEOUT, 'lock-timeout', err.message);
    } else {
      failWith(CLI_EXIT.USAGE, 'lock-error', `Cannot acquire tracker lock: ${err.message}`);
    }
    // failWith is documented (and, today, always) to exit the process — but
    // this function is now shared, so don't let a future non-exiting failWith
    // silently fall through to releasing/returning an undefined lock; fail
    // loudly instead.
    throw err;
  }
  process.once('exit', () => lock.release());
  return lock;
}
