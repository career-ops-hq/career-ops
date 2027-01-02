#!/usr/bin/env node

/**
 * outcome.mjs — Record application outcomes, archive artifacts, and sync tracker (#1722).
 *
 * Usage:
 *   node outcome.mjs <tracker#|company> <outcome_type> [--stage "..."] [--feedback "..."] [--note "..."] [--role "..."] [--cv "..."] [--cover "..."] [--dry-run] [--json]
 *
 * Outcomes:
 *   interview_progress | offer_received | hired | offer_declined | rejected | no_response | interview_only
 *
 * Artifacts saved in data/outcomes/{num}_{company_slug}_{role_slug}/:
 *   - submitted_cv.md
 *   - submitted_cover_letter.md (if provided)
 *   - posting.pdf or posting_missing.md (explicit stub)
 *   - outcome.md (append-only outcome journal)
 *
 * Synchronizes tracker status using set-status.mjs under shared tracker lock.
 */

import { constants, statSync, openSync, fstatSync, closeSync, readFileSync, writeFileSync, existsSync, mkdirSync, mkdtempSync, linkSync, copyFileSync, rmSync, realpathSync } from 'fs';
import { join, dirname, resolve, extname } from 'path';
import { fileURLToPath } from 'url';
import { execFileSync } from 'child_process';
import { createHash } from 'crypto';
import { parseTrackerRow, resolveColumns, extractTrackerReportNumbers, linkedReportNumbers, trackerRowIdentity } from './tracker-parse.mjs';
// The vocabulary this CLI accepts is also READ by calibrate.mjs, which cannot
// import this file (top-level CLI, exits on load). Shared so the two cannot
// drift — they already had (#3315 shipped a 7-entry copy of these 14).
import { OUTCOME_MAP } from './lib/outcome-types.mjs';
import { roleFuzzyMatch } from './role-matcher.mjs';
import { kebab } from './lib/output-names.mjs';
import {
  captureDirsFor,
  companiesMatchIgnoringCorporateForm,
  normalizeCompany,
  pathIsInsideCanonical,
  resolvePdfIndexPath,
  resolveTrackerPath,
  resolveWorkspaceRoot,
  resolveWorkspaceRootFor,
  writeFileAtomic,
} from './tracker-utils.mjs';
import { getCareerOpsRoot } from './path-resolver.mjs';
import { localToday } from './lib/local-today.mjs';
import { resolveOutcomeDir } from './lib/outcome-dir.mjs';
import { acquireDirLock, releaseOrWarn } from './lib/dir-lock.mjs';
import { parsePdfIndex } from './find.mjs';
import { captureSlug, findCaptureForReport, findCaptureForUrl } from './jd-capture.mjs';

// Two roots. CODE_ROOT locates the sibling scripts this file shells out to and
// is the cwd it runs them from; DATA_ROOT is where the user's tracker and
// outcome journals live. One constant named CAREER_OPS did both, so
// resolveTrackerPath() looked inside the checkout and `outcome.mjs 1 rejected`
// answered "Tracker not found at <CHECKOUT>/applications.md" — a path the user
// never configured.
const CODE_ROOT = dirname(fileURLToPath(import.meta.url));
const DATA_ROOT = getCareerOpsRoot();
const NODE = process.execPath;
const SET_STATUS_SCRIPT = join(CODE_ROOT, 'set-status.mjs');
const ARCHIVE_POSTING_SCRIPT = join(CODE_ROOT, 'archive-posting.mjs');

const EXIT_OK = 0;
const EXIT_USAGE = 1;
const EXIT_NOT_FOUND = 2;
const EXIT_AMBIGUOUS = 3;

// A label on the journal directory name. [^\w] dropped every accented letter
// (Société Générale -> socit-gnrale, Ørsted -> rsted) and every non-Latin one
// (株式会社テスト -> unknown). kebab() folds accents the way the CV and cover
// letter names do; a name with no Latin letter or digit keeps its own script
// through captureSlug(), which caps it in bytes. Existing directories are
// reused by row number (resolveOutcomeDir), so they keep their old names.
function slugify(text) {
  return kebab(text).slice(0, 60).replace(/-+$/, '') || captureSlug(text) || 'unknown';
}

// LOCAL calendar day, not the UTC one (#3070). This stamps the outcome journal
// under data/outcomes/ — the `## Entry:` header and `**Date**:` — which
// calibrate.mjs and funnel-velocity.mjs then read.
//
// tests/local-today-gates.test.mjs already covers assessment-log.mjs for
// exactly this reason ("the date written into a user's assessments.tsv row").
// This is the same kind of date, in an append-only file, and it was the UTC
// one: an outcome recorded on a Sunday evening anywhere in the Americas was
// journaled as Monday, moving it into the next week and the next funnel bucket.
function today() {
  return localToday();
}


const USAGE = `Usage: node outcome.mjs <tracker#|company> <outcome_type> [options]

  <tracker#|company> Tracker selector (# or company name)
  <outcome_type>     interview_progress | offer_received | hired | offer_declined | rejected | no_response | interview_only
  --stage "..."      Stage reached (e.g. "Tech Screen", "Final Round")
  --feedback "..."   Verbatim candidate/recruiter feedback
  --note "..."       Custom note to append to tracker
  --role "..."       Disambiguate company match
  --cv "..."         Path to submitted CV (relative to the tracker workspace; defaults to cv.md)
  --cover "..."      Path to submitted cover letter (relative to the tracker workspace)
  --url "..."        Job posting URL (overrides auto-detection from tracker notes)
  --clean-output     Remove the tailored PDF/HTML from output/ once archived to data/outcomes/
  --dry-run          Preview outcome logging without writing
  --json             Machine-readable JSON output`;

const rawArgs = process.argv.slice(2);
const positional = [];
const flags = {
  stage: null,
  feedback: null,
  note: null,
  role: null,
  cv: null,
  cover: null,
  url: null,
  cleanOutput: false,
  dryRun: false,
  json: rawArgs.includes('--json'),
};

function failExit(msg, code, exitCode) {
  if (flags.json) {
    console.log(JSON.stringify({ error: msg, code }));
  } else {
    console.error(`❌ ${msg}`);
  }
  process.exit(exitCode);
}

for (let i = 0; i < rawArgs.length; i++) {
  const a = rawArgs[i];
  if (['--stage', '--feedback', '--note', '--role', '--cv', '--cover', '--url'].includes(a)) {
    const val = rawArgs[i + 1];
    if (val === undefined || val.startsWith('--')) {
      failExit(`Missing value for ${a}`, 'usage', EXIT_USAGE);
    }
    const key = a.slice(2);
    flags[key] = val;
    i++;
  } else if (a === '--clean-output') {
    flags.cleanOutput = true;
  } else if (a === '--dry-run') {
    flags.dryRun = true;
  } else if (a === '--json') {
    flags.json = true;
  } else if (a === '--help' || a === '-h') {
    console.log(USAGE);
    process.exit(EXIT_OK);
  } else if (a.startsWith('--')) {
    failExit(`Unknown flag: ${a}`, 'usage', EXIT_USAGE);
  } else {
    positional.push(a);
  }
}

if (positional.length < 2) {
  failExit(`Expected 2 positional arguments: <selector> <outcome_type>\n\n${USAGE}`, 'usage', EXIT_USAGE);
}

const [selector, rawOutcomeType] = positional;
const normalizedOutcomeKey = rawOutcomeType.toLowerCase().replace(/-/g, '_');
const outcomeConfig = OUTCOME_MAP[normalizedOutcomeKey];

if (!outcomeConfig) {
  const validTypes = Object.keys(OUTCOME_MAP).join(' · ');
  failExit(`Invalid outcome_type "${rawOutcomeType}". Valid types: ${validTypes}`, 'invalid-outcome', EXIT_USAGE);
}

const appsFile = resolveTrackerPath(DATA_ROOT);
if (!existsSync(appsFile)) {
  failExit(`Tracker not found at ${appsFile}`, 'tracker-not-found', EXIT_NOT_FOUND);
}

const content = readFileSync(appsFile, 'utf-8');
const lines = content.split('\n');
// The layouts set-status.mjs reads and preserves when it writes this row's
// status; without them an indented or tab-separated row is never selected.
const parseOptions = { allowTabs: true, allowIndentation: true };
const colmap = resolveColumns(lines, parseOptions);
const rows = [];

for (let i = 0; i < lines.length; i++) {
  const r = parseTrackerRow(lines[i], colmap, parseOptions);
  if (r) rows.push(r);
}

if (rows.length === 0) {
  failExit(`Tracker at ${appsFile} is empty`, 'tracker-empty', EXIT_NOT_FOUND);
}

let matchedRow = null;
let candidates = [];

if (/^\d+$/.test(selector)) {
  const num = parseInt(selector, 10);
  candidates = rows.filter(r => r.num === num);
  if (candidates.length === 0) {
    failExit(`No tracker row with #${num}`, 'row-not-found', EXIT_NOT_FOUND);
  }
} else {
  const key = normalizeCompany(selector);
  // The rule set-status.mjs applies, and this script hands it the write. An
  // empty key (`?`, or a name in a script normalizeCompany folds away) names
  // no company; it matched every row whose own key is empty.
  if (!key) {
    failExit(`Selector "${selector}" is empty after normalization — pass the tracker row # instead`, 'empty-selector', EXIT_USAGE);
  }
  candidates = rows.filter(r => normalizeCompany(r.company) === key);
  if (candidates.length === 0) {
    // The same employer under another corporate form ("Acme" for "Acme
    // Corp"), by the rule dedup-tracker and merge-tracker use. This was a raw
    // substring test: `key.includes('')` is true for every blind-employer `?`
    // row, so an outcome for a company never tracked was recorded on one of
    // them, and "Meta" selected "Metabase". set-status cannot catch either,
    // since it receives this row's own number and role.
    candidates = rows.filter(r => companiesMatchIgnoringCorporateForm(selector, r.company));
  }
  if (candidates.length === 0) {
    // A near miss is offered, never selected.
    const near = rows.filter(r => {
      const rowKey = normalizeCompany(r.company);
      return rowKey && (rowKey.includes(key) || key.includes(rowKey));
    }).slice(0, 3);
    const hint = near.length
      ? ` — did you mean ${near.map(r => `#${r.num} ${r.company}`).join(' or ')}? Pass the row # to select it`
      : '';
    failExit(`No tracker row for company matching "${selector}"${hint}`, 'company-not-found', EXIT_NOT_FOUND);
  }
}

// Disambiguate if multiple rows are found
if (candidates.length > 1 && flags.role) {
  const narrowed = candidates.filter(r => roleFuzzyMatch(r.role, flags.role));
  if (narrowed.length === 1) {
    candidates = narrowed;
  }
}

if (candidates.length > 1) {
  const listMsg = candidates.map(c => `#${c.num}: ${c.company} (${c.role})`).join(', ');
  failExit(`Multiple tracker rows matched "${selector}" (${listMsg}) — pass --role or row #`, 'ambiguous-match', EXIT_AMBIGUOUS);
}

matchedRow = candidates[0];

const companySlug = slugify(matchedRow.company);
const roleSlug = slugify(matchedRow.role);
const repoRoot = resolveWorkspaceRoot(appsFile);
// Reuse this row's existing journal directory when it has one. The name used to
// be rebuilt from the tracker's CURRENT text every time, so editing the Role
// cell between two recordings sent the second entry to a different directory
// and split an append-only journal in half — with every reader keying on the
// leading `{num}_` and picking whichever it read last. The row NUMBER is the
// identity; the slugs are a label on it.
const outcomesRoot = join(repoRoot, 'data', 'outcomes');
const { name: outcomeDirName, existing: existingOutcomeDirs } =
  resolveOutcomeDir(outcomesRoot, matchedRow.num, `${matchedRow.num}_${companySlug}_${roleSlug}`);
const outcomeDir = join(outcomesRoot, outcomeDirName);
// A split that predates this fix is not repaired automatically — moving a
// user's recorded artifacts is not this command's job — but it is said out
// loud, because until it is merged some readers will see only one half.
if (existingOutcomeDirs.length > 1) {
  console.error(
    `⚠ #${matchedRow.num} has ${existingOutcomeDirs.length} outcome directories, so its journal is split: ` +
    `${existingOutcomeDirs.join(', ')}. Appending to ${outcomeDirName} (most recently written). ` +
    'Merge the entries into one directory to get a single history.',
  );
}

const noteToAppend = flags.note || (flags.stage ? `${outcomeConfig.defaultNote}: ${flags.stage}` : outcomeConfig.defaultNote);

// Match generate-pdf.mjs: a symlinked data/ moves the journal and manifest
// with the tracker without moving the workspace's generated output/.
const pdfWorkspaceRoot = realpathSync(resolveWorkspaceRootFor(DATA_ROOT));

// Resolve the submitted CV artifact up front (read-only lookups) so both the
// --dry-run preview and the real run agree on exactly what would be archived
// and, if --clean-output is set, what would be removed from output/ afterward.
let cvResolvedPath = null;
let isPdf = false;
let explicitCvBytes = null;

// The bytes of a file the user named on the command line, read once. Throws
// when it is not a regular, non-empty file.
function readSelectedFile(path) {
  if (!statSync(path).isFile()) throw new Error('not a file');
  // A regular file may become a FIFO after stat; do not block before fstat.
  const fd = openSync(path, process.platform === 'win32' ? 'r' : constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw new Error('not a file');
    const bytes = readFileSync(fd);
    if (bytes.length === 0) throw new Error('empty file');
    return bytes;
  } finally {
    closeSync(fd);
  }
}

// Case A: A custom CV path is explicitly passed via CLI options.
if (flags.cv !== null) {
  const selectedCv = resolve(repoRoot, flags.cv);
  try {
    explicitCvBytes = readSelectedFile(selectedCv);
  } catch (err) {
    failExit(`Selected CV is not a readable file: ${flags.cv} (${err.message})`, 'invalid-cv', 1);
  }
  cvResolvedPath = selectedCv;
  isPdf = selectedCv.toLowerCase().endsWith('.pdf');
} else {
  // Case B: Read tracker's PDF column cell and resolve its path.
  if (matchedRow.pdf && matchedRow.pdf !== '—' && matchedRow.pdf !== '-') {
    const rawPdfPath = matchedRow.pdf.replace(/^local:/, '');
    const fullPdfPath = join(pdfWorkspaceRoot, rawPdfPath);
    if (existsSync(fullPdfPath)) {
      cvResolvedPath = fullPdfPath;
      isPdf = true;
    }
  }

  // Case C: Lookup data/pdf-index.tsv to find PDF mapping for the linked report number.
  if (!cvResolvedPath) {
    const manifestPath = resolvePdfIndexPath(appsFile);
    if (existsSync(manifestPath)) {
      try {
        const manifestText = readFileSync(manifestPath, 'utf-8');
        const pdfMap = parsePdfIndex(manifestText);
        const reportNums = extractTrackerReportNumbers(matchedRow.report);
        for (const num of reportNums) {
          const mappedPdf = pdfMap.get(String(num).padStart(3, '0')) || pdfMap.get(String(num));
          if (mappedPdf) {
            const fullPdfPath = join(pdfWorkspaceRoot, mappedPdf.replace(/^local:/, ''));
            if (existsSync(fullPdfPath)) {
              cvResolvedPath = fullPdfPath;
              isPdf = true;
              break;
            }
          }
        }
      } catch (err) {
        // Fallback gracefully on parsing issues
      }
    }
  }
}

// Any resolved PDF — auto-detected (Cases B/C) or an explicit --cv (Case A) —
// is eligible for cleanup as long as it resolves inside output/: that boundary,
// not which case found it, is what keeps deletion scoped to generated CVs. An
// explicit --cv pointing outside output/ (e.g. into the user's home directory)
// is never a candidate, and neither is the cv.md fallback (Case D), since it
// never sets isPdf. pathIsInsideCanonical() (tracker-utils.mjs) is applied to
// BOTH the PDF and its manifest-sourced HTML companion — the manifest is
// host-writable data, so a malformed or manipulated html column must never be
// trusted to point outside output/ without being re-checked here too.
//
// Canonical, not merely lexical: resolve() does not follow symlinks, so a link
// inside output/ pointing elsewhere would otherwise spell itself as contained
// and have its target deleted. Deletion is unrecoverable, so this boundary
// resolves symlinks before trusting it.
let cvFromOutputDir = false;
let htmlResolvedPath = null;
const outputDir = resolve(pdfWorkspaceRoot, 'output');
const resolvedCvAbs = cvResolvedPath ? resolve(cvResolvedPath) : null;
if (isPdf && resolvedCvAbs && pathIsInsideCanonical(resolvedCvAbs, outputDir)) {
  cvFromOutputDir = true;
  const manifestPath = resolvePdfIndexPath(appsFile);
  if (existsSync(manifestPath)) {
    try {
      const manifestText = readFileSync(manifestPath, 'utf-8');
      for (const line of manifestText.split('\n')) {
        if (!line.trim() || line.startsWith('#')) continue;
        const fields = line.split('\t');
        if (!fields[1]) continue;
        const rowPdfPath = resolve(join(pdfWorkspaceRoot, fields[1].replace(/^local:/, '')));
        if (rowPdfPath === resolvedCvAbs && fields[2]) {
          const htmlFull = join(pdfWorkspaceRoot, fields[2].replace(/^local:/, ''));
          if (existsSync(htmlFull) && pathIsInsideCanonical(htmlFull, outputDir)) {
            htmlResolvedPath = htmlFull;
          }
          break;
        }
      }
    } catch (err) {
      // Fallback gracefully on parsing issues
    }
  }
}

// An explicit --cover gets the same treatment as --cv, before the dry run and
// before anything is written. It was copied only when existsSync() said yes,
// from a path resolved against the process cwd: a cover letter that was not
// found was dropped without a word while the run reported success, and a
// directory reached copyFileSync() and crashed with a stack trace.
let explicitCoverBytes = null;
if (flags.cover !== null) {
  try {
    explicitCoverBytes = readSelectedFile(resolve(repoRoot, flags.cover));
  } catch (err) {
    failExit(`Selected cover letter is not a readable file: ${flags.cover} (${err.message})`, 'invalid-cover', 1);
  }
}

if (flags.dryRun) {
  const cleanupCandidates = flags.cleanOutput
    ? [cvFromOutputDir ? cvResolvedPath : null, htmlResolvedPath].filter(Boolean)
    : [];
  const dryRunResult = {
    dryRun: true,
    num: matchedRow.num,
    company: matchedRow.company,
    role: matchedRow.role,
    outcomeType: normalizedOutcomeKey,
    canonicalState: outcomeConfig.state,
    stage: flags.stage,
    feedback: flags.feedback,
    note: noteToAppend,
    outcomeDir,
    cleanOutput: flags.cleanOutput,
    cleanupCandidates,
  };
  if (flags.json) {
    console.log(JSON.stringify(dryRunResult, null, 2));
  } else {
    console.log(`🔍 Dry-run: would record outcome "${normalizedOutcomeKey}" for #${matchedRow.num} ${matchedRow.company} (${outcomeConfig.state}) in ${outcomeDir}`);
    if (flags.cleanOutput) {
      if (cleanupCandidates.length) {
        console.log(`🔍 Dry-run: would archive then remove from output/ (after verifying the archive):`);
        for (const p of cleanupCandidates) console.log(`   - ${p}`);
      } else {
        console.log(`🔍 Dry-run: --clean-output requested but no matching output/ PDF/HTML found for this row`);
      }
    }
  }
  process.exit(EXIT_OK);
}

mkdirSync(outcomeDir, { recursive: true });

// 1. Snapshot submitted CV
// Write or copy resolved CV artifact to outcomeDir, preserving existing files instead of overwriting.
let archivedCvPdfPath = null;
let archivedCvHtmlPath = null;
// All CV writers wait before checking existence: an exclusive copy can expose
// a partial destination, and remove it again on failure, on linkless volumes.
let cvLock;
try {
  cvLock = await acquireDirLock(join(outcomeDir, '.submitted-cv.lock'), {
    timeoutMs: 60_000, retryMs: 75, staleMs: 10 * 60_000, maxWaitMs: 60_000,
  });
} catch (err) {
  failExit(`CV archive lock unavailable in ${outcomeDir} (${err.message})`, 'cv-archive-locked', 1);
}
try {
  try {
    if (cvResolvedPath && (flags.cv !== null || existsSync(cvResolvedPath))) {
      const destName = isPdf ? 'submitted_cv.pdf' : 'submitted_cv.md';
      const cvDestPath = join(outcomeDir, destName);
      if (!existsSync(cvDestPath)) {
        if (flags.cv !== null) {
          const stagingDir = mkdtempSync(join(outcomeDir, '.submitted-cv-'));
          try {
            const stagedCv = join(stagingDir, destName);
            writeFileSync(stagedCv, explicitCvBytes);
            // Publish complete bytes without replacing a concurrently archived CV.
            try {
              linkSync(stagedCv, cvDestPath);
            } catch (err) {
              if (['EPERM', 'ENOTSUP', 'ENOSYS', 'EXDEV'].includes(err.code)) {
                // Volumes without hard links can still archive without overwriting.
                try {
                  copyFileSync(stagedCv, cvDestPath, constants.COPYFILE_EXCL);
                } catch (copyErr) {
                  if (copyErr.code !== 'EEXIST') throw copyErr;
                }
              } else if (err.code !== 'EEXIST') throw err;
            }
          } finally {
            rmSync(stagingDir, { recursive: true, force: true });
          }
        } else {
          copyFileSync(cvResolvedPath, cvDestPath);
        }
      }
      if (isPdf) archivedCvPdfPath = cvDestPath;
    } else {
      // Case D: Fallback to the master root cv.md.
      const masterCv = resolve(repoRoot, 'cv.md');
      const cvDestPath = join(outcomeDir, 'submitted_cv.md');
      if (!existsSync(cvDestPath)) {
        if (existsSync(masterCv)) {
          copyFileSync(masterCv, cvDestPath);
        } else {
          writeFileSync(cvDestPath, `# Submitted CV — #${matchedRow.num} ${matchedRow.company}\n\nNo CV source file found at ${masterCv} on ${today()}.\n`);
        }
      }
    }
  } finally {
    releaseOrWarn(cvLock);
  }
} catch (err) {
  if (flags.cv !== null) failExit(`Selected CV could not be archived: ${flags.cv} (${err.message})`, 'invalid-cv', 1);
  throw err;
}

// 1b. Snapshot the companion HTML CV — only archived (and thus only eligible for
// cleanup) when --clean-output is set, since it isn't needed by any other outcome.
if (flags.cleanOutput && htmlResolvedPath && existsSync(htmlResolvedPath)) {
  const htmlDestPath = join(outcomeDir, 'submitted_cv.html');
  if (!existsSync(htmlDestPath)) {
    copyFileSync(htmlResolvedPath, htmlDestPath);
  }
  archivedCvHtmlPath = htmlDestPath;
}

// 2. Snapshot submitted cover letter if provided, preserving existing files instead of overwriting.
if (explicitCoverBytes) {
  const coverDestPath = join(outcomeDir, 'submitted_cover_letter.md');
  if (!existsSync(coverDestPath)) {
    writeFileSync(coverDestPath, explicitCoverBytes);
  }
}

// 3. Archive job posting or write explicit stub, preserving existing files instead of overwriting.
let postingArchived = false;
let resolvedPostingPath = null;
// The tracker's URL column before Notes: merge-tracker writes a row's posting
// URL there (#3516), not in Notes, so a row it added had no URL to archive
// from and got a "None provided" stub. A placeholder cell ("—", "N/A") names
// no posting and is skipped.
const cellUrl = /^https?:\/\//i.test(matchedRow.url || '') ? matchedRow.url : null;
const targetUrl = flags.url || cellUrl || (matchedRow.notes && matchedRow.notes.match(/https?:\/\/[^\s|)]+/)?.[0]);
// Captures are keyed by REPORT number: archive-posting --report=N names them
// `{N}-…`, jd-capture.mjs looks them up that way, and the PDF lookup above
// already keys by it. matchedRow.num is the TRACKER #, and the two differ once
// any row has no report, so an existing capture was never found and a new one
// was filed under another application's number. Without one unambiguous
// report link, use the posting URL as the only implicit capture identity.
// Older trackers prefixed the local report path with `local:`.
const reportCell = matchedRow.report?.replace(/^local:(?=reports\/)/, '');
const linkedReports = linkedReportNumbers(reportCell, matchedRow.notes);
const captureReportNum = linkedReports.length === 1 ? linkedReports[0] : null;
// A capture carries the company slug archive-posting.mjs wrote, captureSlug(),
// so the lookup uses that slug and not this file's slugify(), which names the
// journal directory: the two differ on a name with accents or punctuation
// (Société Générale is socit-gnrale there and societe-generale here, AT&T is
// att and at-t), and a lookup by the directory slug would miss the capture. A name with
// no letter or digit at all, such as the `?` placeholder employer, has no slug,
// so it still looks for 'unknown': the name archive-posting gives a posting
// whose company it could not detect.
const captureCompanySlug = captureSlug(matchedRow.company) || 'unknown';
const captureDirs = captureDirsFor(appsFile);
const findPostingCapture = () => {
  for (const captureDir of captureDirs) {
    const found = captureReportNum === null
      ? findCaptureForUrl(captureDir, targetUrl)
      : findCaptureForReport(captureDir, captureReportNum, { companySlug: captureCompanySlug });
    if (found) return found;
  }
  return null;
};

// Case 1: Check if there's already an archived posting link in the notes column
const notesLink = matchedRow.notes && matchedRow.notes.match(/local:(jds\/[^\s|)]+)/)?.[1];
if (notesLink) {
  const fullPath = captureDirs.map((dir) => resolve(dirname(dir), notesLink)).find((path) => existsSync(path));
  if (fullPath) {
    resolvedPostingPath = fullPath;
    postingArchived = true;
  }
}

// Case 2: Resolve an existing capture even when the posting is now offline.
if (!resolvedPostingPath) {
  const found = findPostingCapture();
  if (found) {
    resolvedPostingPath = found.path;
    postingArchived = true;
  }
}

// Case 3: Archive the posting with the report key when one is available.
if (!resolvedPostingPath && targetUrl) {
  try {
    const archiveArgs = [ARCHIVE_POSTING_SCRIPT, targetUrl, `--company=${matchedRow.company}`, `--role=${matchedRow.role}`];
    if (captureReportNum !== null) archiveArgs.push(`--report=${captureReportNum}`);
    execFileSync(NODE, archiveArgs, {
      cwd: CODE_ROOT,
      env: process.env,
      stdio: 'ignore',
      timeout: 45000,
    });
    const found = findPostingCapture();
    if (found) {
      resolvedPostingPath = found.path;
      postingArchived = true;
    }
  } catch {
    postingArchived = false;
  }
}

// Copy posting snapshot to the outcomes directory, preserving the original if it exists.
// The destination keeps the capture's own extension: captures are .pdf, .txt or .md,
// and naming a text capture posting.pdf would misrepresent its contents.
if (postingArchived && resolvedPostingPath) {
  const postingDest = join(outcomeDir, `posting${extname(resolvedPostingPath) || '.pdf'}`);
  if (!existsSync(postingDest)) {
    copyFileSync(resolvedPostingPath, postingDest);
  }
} else {
  const stubContent = `# Job Posting Snapshot — Unavailable

- **Date**: ${today()}
- **Company**: ${matchedRow.company}
- **Role**: ${matchedRow.role}
- **Tracker #**: #${matchedRow.num}
- **URL**: ${targetUrl || 'None provided'}
- **Reason**: Live posting URL could not be reached or archived.
`;
  const stubDest = join(outcomeDir, 'posting_missing.md');
  if (!existsSync(stubDest)) {
    writeFileSync(stubDest, stubContent);
  }
}

// 4. Prepare the journal entry (no write until the tracker confirms it)
const outcomeLogPath = join(outcomeDir, 'outcome.md');
const entryHeader = `## Entry: ${today()}`;
const newEntry = `${entryHeader}
- **Outcome Type**: ${normalizedOutcomeKey}
- **Canonical State**: ${outcomeConfig.state}
- **Stage Reached**: ${flags.stage || 'N/A'}
- **Verbatim Feedback**:
> ${flags.feedback ? flags.feedback.replace(/\r?\n/g, '\n> ') : 'None recorded'}
- **Notes**: ${noteToAppend}
`;

// 5. Update tracker via set-status.mjs
const setStatusArgs = [
  SET_STATUS_SCRIPT,
  String(matchedRow.num),
  outcomeConfig.state,
  '--note', noteToAppend,
  '--force',
  '--json',
];

if (matchedRow.role) {
  setStatusArgs.push('--role', matchedRow.role);
}

let setStatusResult = null;
// Serialize the tracker transition with its journal entry, so concurrent
// confirmations cannot lose feedback or publish in the opposite order.
let journalLock;
try {
  journalLock = await acquireDirLock(`${outcomeLogPath}.lock`, {
    timeoutMs: 60_000, retryMs: 75, staleMs: 10 * 60_000, maxWaitMs: 60_000,
  });
} catch (err) {
  failExit(`Outcome journal lock unavailable (${err.message})`, 'journal-locked', 1);
}
const releaseJournal = () => releaseOrWarn(journalLock);
// failExit exits synchronously; its error paths must release the lock too.
process.once('exit', releaseJournal);
try {
  // Another recorded outcome can append notes and change status while this
  // one waits for the journal lock. Accept that append on the same application,
  // then guard the complete refreshed row under set-status's own tracker lock.
  const currentLines = readFileSync(appsFile, 'utf-8').split('\n');
  const currentColumns = resolveColumns(currentLines, parseOptions);
  let currentMatches = currentLines
    .map(line => parseTrackerRow(line, currentColumns, parseOptions))
    .filter(row => row?.num === matchedRow.num);
  if (currentMatches.length > 1 && flags.role) {
    currentMatches = currentMatches.filter(row => roleFuzzyMatch(row.role, flags.role));
  }
  const [currentRow] = currentMatches;
  const previousNotes = matchedRow.notes;
  const notesMatch = currentRow && (currentRow.notes === previousNotes
    || ['', '-', '—'].includes(previousNotes) || currentRow.notes.startsWith(`${previousNotes}; `));
  if (currentMatches.length !== 1 || !notesMatch
    || trackerRowIdentity({ ...currentRow, notes: null }) !== trackerRowIdentity({ ...matchedRow, notes: null })) {
    failExit(`Tracker #${matchedRow.num} changed while recording the outcome. Review the row before retrying.`, 'row-changed', EXIT_AMBIGUOUS);
  }
  setStatusArgs.push('--expect-row', trackerRowIdentity(currentRow));
  try {
    const statusOutput = execFileSync(NODE, setStatusArgs, { cwd: CODE_ROOT, env: process.env, encoding: 'utf-8' });
    setStatusResult = JSON.parse(statusOutput);
  } catch (err) {
    failExit(`Tracker update via set-status.mjs failed: ${err.message}`, 'tracker-update-failed', 1);
  }

  // Publish the committed journal only after set-status confirms the transition.
  try {
    if (existsSync(outcomeLogPath)) {
      const existingLog = readFileSync(outcomeLogPath, 'utf-8');
      // A retry can repeat feedback within the current outcome, but a return
      // to an earlier outcome must become the last entry read by calibrate.
      const entries = existingLog.replace(/\r\n?/g, '\n').split(/^(?=## Entry: )/m);
      let retry = false;
      for (const entry of entries.reverse()) {
        if (entry.match(/^- \*\*Outcome Type\*\*: *(\S+)/m)?.[1] !== normalizedOutcomeKey) break;
        if (entry.trim() === newEntry.trim()) { retry = true; break; }
      }
      if (!retry) {
        writeFileAtomic(outcomeLogPath, existingLog.endsWith('\n') ? existingLog + '\n' + newEntry : existingLog + '\n\n' + newEntry, { mode: statSync(outcomeLogPath).mode & 0o777 });
      }
    } else {
      const initialLog = `# Application Outcome Log — ${matchedRow.company} — ${matchedRow.role} (#${matchedRow.num})

${newEntry}`;
      writeFileAtomic(outcomeLogPath, initialLog);
    }
  } catch (err) {
    failExit(`Tracker updated, but outcome journal could not be saved: ${err.message}`, 'journal-write-failed', 1);
  }
} finally {
  releaseJournal();
  process.off('exit', releaseJournal);
}

// 6. Clean up output/ — only ever removes a file whose archived copy in
// data/outcomes/ has already been verified byte-for-byte (sha256) against the
// original. Never a bare unlink: archiving comes first, deletion is refused
// if it can't be confirmed the only copy would survive. Size alone isn't
// enough here — two renders of the same CV can coincidentally match in size,
// so this hashes the same way tracker.mjs and seed-fixture.mjs do.
function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function archivedCopyVerified(srcPath, destPath) {
  if (!srcPath || !destPath || !existsSync(srcPath) || !existsSync(destPath)) return false;
  return sha256(srcPath) === sha256(destPath);
}

const cleanup = { requested: flags.cleanOutput, removed: [], refused: [] };
if (flags.cleanOutput) {
  const cleanupTargets = [
    [cvFromOutputDir ? cvResolvedPath : null, archivedCvPdfPath],
    [htmlResolvedPath, archivedCvHtmlPath],
  ];
  for (const [srcPath, destPath] of cleanupTargets) {
    if (!srcPath) continue;
    if (!archivedCopyVerified(srcPath, destPath)) {
      cleanup.refused.push({ path: srcPath, reason: 'archived copy in data/outcomes/ missing or does not match (sha256)' });
      continue;
    }
    try {
      rmSync(srcPath);
      cleanup.removed.push(srcPath);
    } catch (err) {
      cleanup.refused.push({ path: srcPath, reason: err.message });
    }
  }
}

const result = {
  success: true,
  num: matchedRow.num,
  company: matchedRow.company,
  role: matchedRow.role,
  outcomeType: normalizedOutcomeKey,
  canonicalState: outcomeConfig.state,
  stage: flags.stage,
  feedback: flags.feedback,
  note: noteToAppend,
  outcomeDir,
  postingArchived,
  setStatusResult,
  cleanup,
};

if (flags.json) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(`✅ Recorded outcome "${normalizedOutcomeKey}" for #${matchedRow.num} ${matchedRow.company} (${outcomeConfig.state}) in ${outcomeDir}`);
  if (flags.cleanOutput) {
    for (const p of cleanup.removed) console.log(`🗑️  Removed from output/ (archived copy verified): ${p}`);
    for (const r of cleanup.refused) console.log(`⚠️  Left in output/ (${r.reason}): ${r.path}`);
    if (!cleanup.removed.length && !cleanup.refused.length) {
      console.log(`ℹ️  --clean-output requested but no matching output/ PDF/HTML found for this row`);
    }
  }
}

process.exit(EXIT_OK);
