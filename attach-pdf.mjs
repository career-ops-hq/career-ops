#!/usr/bin/env node
// @ts-check
/**
 * attach-pdf.mjs — add a PDF made outside career-ops (a CV or cover letter sent
 * before you found career-ops, or one you made by hand) to its tracker row, so
 * find.mjs lists it like a generated one.
 *
 * Only PDFs rendered by generate-pdf.mjs get a data/pdf-index.tsv row, keyed by
 * report number. An application brought in with import-tracker.mjs has no report,
 * so the CV it was sent with could not be found from career-ops at all.
 *
 *   node attach-pdf.mjs <tracker#> <file.pdf> [--kind=cv|cover] [--date=YYYY-MM-DD] [--dry-run]
 *   node attach-pdf.mjs --missing
 *
 * What it does:
 *   - copies the file into output/, named by the standard in lib/output-names.mjs
 *     when the row has a report, else {company}-{kind}-{candidate}-{date}.pdf,
 *     or {company}-{role}-{kind}-{candidate}-{date}.pdf when another row at the
 *     same company already holds that name for the same day;
 *     it never overwrites an existing file;
 *   - records it in data/pdf-index.tsv under the row's report number, or under
 *     `tracker:<#>` when the row has none (find.mjs reads that key; readers that
 *     resolve report numbers skip it, since it is not a number). The html and
 *     format columns stay empty: the PDF was not rendered here, so nothing can
 *     regenerate it, and it never passed career-ops' fact gate. A report that
 *     already has a CV indexed (a generated one, say) gets the attached file in
 *     its place: the generated PDF stays in output/, unindexed, and generating
 *     the CV again replaces the attached row in turn;
 *   - leaves the tracker row itself unchanged.
 *
 * --missing lists the tracker rows with no CV in the index, to work through an
 * import. Zero LLM, zero network.
 */

import { copyFileSync, constants, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, closeSync, statSync, unlinkSync } from 'fs';
import { basename, dirname, join, relative, resolve, sep } from 'path';
import { getCareerOpsRoot, getProfilePath, resolveTrackerPath } from './path-resolver.mjs';
import { pathIsInside, pathIsInsideCanonical, resolvePdfIndexPath, resolveWorkspaceRootFor, writeFileAtomic } from './tracker-utils.mjs';
import { withPipelineLock } from './pipeline-lock.mjs';
import { parseTrackerRows, parsePdfIndex, livePdfIndex } from './find.mjs';
import { applyManifestRow } from './generate-pdf.mjs';
import { buildOutputName, isRealDate, kebab, slugFromReport } from './lib/output-names.mjs';
import { localToday } from './lib/local-today.mjs';
import { loadYaml } from './lib/yaml-document.mjs';
import { isMainModule } from './lib/is-main-module.mjs';

const MANIFEST_HEADER = '# report\tpdf\thtml\tformat\tdate\tkind - written by generate-pdf.mjs, do not edit';

const USAGE = `Usage:
  node attach-pdf.mjs <tracker#> <file.pdf> [--kind=cv|cover] [--date=YYYY-MM-DD] [--dry-run]
  node attach-pdf.mjs --missing      # tracker rows with no CV in data/pdf-index.tsv
  node attach-pdf.mjs --help`;

/** The pdf-index.tsv key for a tracker row: its report number, else `tracker:<#>`. */
export function indexKeyFor(row) {
  return row.reportNum ?? `tracker:${row.trackerNum}`;
}

/** True when the file starts with the PDF signature `%PDF-`. */
export function looksLikePdf(path) {
  const fd = openSync(path, 'r');
  try {
    const head = Buffer.alloc(5);
    const read = readSync(fd, head, 0, 5, 0);
    return read === 5 && head.toString('latin1') === '%PDF-';
  } finally {
    closeSync(fd);
  }
}

/**
 * The output/ filename for an attached PDF.
 *
 * `withRole` puts the role in a name without a report, for a second row at the
 * same company on the same day: two roles, two different CVs, one plain name.
 *
 * @param {{ trackerNum:number, company:string, role?:string, reportNum:string|null }} row
 * @param {{ kind:'cv'|'cover', date:string, candidate:string, reportsDir:string, withRole?:boolean }} opts
 */
export function attachedName(row, { kind, date, candidate, reportsDir, withRole = false }) {
  if (row.reportNum) {
    try {
      return buildOutputName({
        report: row.reportNum,
        company: slugFromReport(row.reportNum, reportsDir) ?? row.company,
        kind, candidate, date,
      });
    } catch {
      // No candidate name, or an ambiguous one: fall through to the legacy shape.
    }
  }
  const parts = [kebab(row.company) || `row-${row.trackerNum}`, withRole ? kebab(row.role ?? '') : '', kind, kebab(candidate), date]
    .filter(Boolean);
  return `${parts.join('-')}.pdf`;
}

/**
 * The index key that `pdf` is recorded under, other than `key`, or null. Every
 * kind counts: a cover letter's file is as taken as a CV's.
 */
export function otherKeyFor(indexText, pdf, key) {
  for (const line of String(indexText ?? '').split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue;
    const [k, path] = line.split('\t');
    if (path === pdf && k?.trim() && k.trim() !== key) return k.trim();
  }
  return null;
}

/**
 * Tracker rows with no CV. Checks the report number, then `tracker:<#>`, as
 * find.mjs does, so a row that gained a report after its CV was attached still
 * counts as having one.
 *
 * Pass `livePdfIndex()` output, not the raw map: a manifest row records that a
 * PDF was generated, not that it is still on disk (#4777), and a row whose file
 * is gone needs one attached again.
 */
export function rowsMissingCv(rows, pdfIndex) {
  return rows.filter((row) => !((row.reportNum !== null && row.reportNum !== undefined && pdfIndex.get(row.reportNum))
    || pdfIndex.get(`tracker:${row.trackerNum}`)));
}

function candidateName(dataRoot) {
  try {
    const doc = loadYaml(readFileSync(getProfilePath(dataRoot), 'utf-8'));
    const name = doc?.candidate?.full_name;
    return typeof name === 'string' ? name.trim() : '';
  } catch {
    return '';
  }
}

function parseArgs(argv) {
  const opts = { positional: [], kind: 'cv', date: null, dryRun: false, missing: false, help: false };
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--missing') opts.missing = true;
    else if (arg.startsWith('--kind=')) opts.kind = arg.slice(7);
    else if (arg.startsWith('--date=')) opts.date = arg.slice(7);
    else if (arg.startsWith('-')) throw new Error(`Unknown flag ${arg}`);
    else opts.positional.push(arg);
  }
  if (!['cv', 'cover'].includes(opts.kind)) throw new Error(`--kind must be cv or cover, not "${opts.kind}"`);
  // An empty `--date=` (often a shell variable that came back empty) is refused,
  // not read as "no date": the fallback would file the PDF under another day.
  if (opts.date !== null && !isRealDate(opts.date)) throw new Error(`--date must be a real YYYY-MM-DD date, not "${opts.date}"`);
  return opts;
}

export async function main(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    console.error(`❌ ${err.message}\n${USAGE}`);
    return 2;
  }
  if (opts.help) {
    console.log(USAGE);
    return 0;
  }

  const dataRoot = getCareerOpsRoot();
  const trackerPath = resolveTrackerPath(dataRoot);
  if (!existsSync(trackerPath)) {
    console.error(`❌ No tracker at ${trackerPath}`);
    return 1;
  }
  const rows = parseTrackerRows(readFileSync(trackerPath, 'utf-8'));
  const manifestPath = resolvePdfIndexPath(trackerPath);
  const readIndex = () => (existsSync(manifestPath) ? readFileSync(manifestPath, 'utf-8') : '');

  if (opts.missing) {
    // Presence, not a manifest row: sync-pdf-flags and merge-tracker decide it
    // from the file on disk (#4777), and a row whose PDF was deleted or never
    // brought over is exactly one to attach again. A path that left the
    // workspace cannot be handed to anyone either, and livePdfIndex() says so.
    const live = livePdfIndex(parsePdfIndex(readIndex()), dataRoot, (message) => console.warn(`⚠️  ${message}`));
    const missing = rowsMissingCv(rows, live);
    if (missing.length === 0) {
      console.log('Every tracker row has a CV on disk.');
      return 0;
    }
    console.log(`${missing.length} tracker row(s) with no CV on disk:`);
    for (const row of missing) console.log(`  #${row.trackerNum}  ${row.date}  ${row.company} — ${row.role}  (${row.status})`);
    return 0;
  }

  if (opts.positional.length !== 2) {
    console.error(USAGE);
    return 2;
  }
  const [numArg, file] = opts.positional;
  if (!/^\d+$/.test(numArg) || Number(numArg) < 1) {
    console.error(`❌ "${numArg}" is not a tracker number.`);
    return 2;
  }
  const matches = rows.filter((row) => row.trackerNum === Number(numArg));
  if (matches.length === 0) {
    console.error(`❌ No tracker row #${numArg}.`);
    return 1;
  }
  if (matches.length > 1) {
    console.error(`❌ Tracker number #${numArg} appears ${matches.length} times; fix the duplicate first (node verify-pipeline.mjs).`);
    return 1;
  }
  const row = matches[0];
  if (row.reportNum !== null && rows.some(other => other !== row && other.reportNum === row.reportNum)) {
    console.error(`❌ Multiple tracker rows use report number ${row.reportNum}. Fix the duplicate report link before attaching a PDF.`);
    return 1;
  }
  if (!existsSync(file)) {
    console.error(`❌ No such file: ${file}`);
    return 1;
  }
  // existsSync is true for a directory too, and reading one throws EISDIR.
  if (!statSync(file).isFile() || !looksLikePdf(file)) {
    console.error(`❌ ${file} is not a PDF.`);
    return 1;
  }

  const workspaceRoot = resolveWorkspaceRootFor(dataRoot);
  const outputDir = join(workspaceRoot, 'output');
  if (lstatSync(outputDir, { throwIfNoEntry: false })?.isSymbolicLink()) {
    console.error('❌ output/ is a symbolic link; refusing to attach PDF into it.');
    return 1;
  }
  if (lstatSync(manifestPath, { throwIfNoEntry: false })?.isSymbolicLink()) {
    console.error(`❌ ${relative(workspaceRoot, manifestPath).split(sep).join('/')} is a symbolic link; refusing to modify it.`);
    return 1;
  }
  const date = opts.date || (isRealDate(row.date) ? row.date : localToday());
  const key = indexKeyFor(row);
  const nameOpts = { kind: opts.kind, date, candidate: candidateName(dataRoot), reportsDir: join(workspaceRoot, 'reports') };
  const relOf = (name) => relative(workspaceRoot, join(outputDir, name)).split(sep).join('/');
  let name = attachedName(row, nameOpts);
  // Another row at the same company, attached the same day, holds the plain name:
  // name this one by its role too. A row attaching again keeps the refusal below.
  const firstCandidate = join(outputDir, name);
  const owner = lstatSync(firstCandidate, { throwIfNoEntry: false }) ? otherKeyFor(readIndex(), relOf(name), key) : null;
  if (owner && row.role) name = attachedName(row, { ...nameOpts, withRole: true });
  const target = join(outputDir, name);
  const relTarget = relOf(name);

  const targetStat = lstatSync(target, { throwIfNoEntry: false });
  if (targetStat?.isSymbolicLink()) {
    console.error(`❌ ${relTarget} is a symbolic link; nothing was copied.`);
    return 1;
  }
  if (!pathIsInside(resolve(target), resolve(outputDir)) || !pathIsInsideCanonical(target, workspaceRoot)) {
    console.error(`❌ Refusing to write ${relTarget} outside ${workspaceRoot}.`);
    return 1;
  }
  if (targetStat) {
    const holder = otherKeyFor(readIndex(), relTarget, key);
    console.error(`❌ ${relTarget} already exists${holder ? ` (indexed under ${holder})` : ''}; nothing was copied. `
      + 'Move it away first, or attach under the row it belongs to.');
    return 1;
  }
  if (opts.dryRun) {
    console.log(`Would copy ${basename(file)} to ${relTarget} and index it under ${key} (${opts.kind}).`);
    return 0;
  }

  mkdirSync(outputDir, { recursive: true });
  mkdirSync(dirname(manifestPath), { recursive: true });
  copyFileSync(file, target, constants.COPYFILE_EXCL);
  try {
    await withPipelineLock(manifestPath, () => {
      const existing = readIndex().split('\n');
      const lines = applyManifestRow(existing, { reportNum: key, pdf: relTarget, html: '', format: '', date, kind: opts.kind });
      writeFileAtomic(manifestPath, `${MANIFEST_HEADER}\n${lines.join('\n')}\n`);
    });
  } catch (err) {
    // Not indexed: remove the copy made above, so running the command again is not
    // stopped by its own leftover file.
    try {
      if (!lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) unlinkSync(target);
    } catch { /* already gone */ }
    console.error(`❌ Could not update ${relative(workspaceRoot, manifestPath).split(sep).join('/')}: ${err.message}. Nothing was attached.`);
    return 1;
  }
  console.log(`✅ #${row.trackerNum} ${row.company} — ${row.role}: ${relTarget}, indexed under ${key} (${opts.kind}).`);
  return 0;
}

if (isMainModule(import.meta.url)) {
  process.exitCode = await main();
}
