#!/usr/bin/env node

/**
 * sync-pdf-flags.mjs — Reconciles the tracker PDF column against data/pdf-index.tsv.
 *
 * When a PDF is generated AFTER the initial evaluation, the tracker's PDF column
 * might still show ❌ (or '—'). This script reads the canonical pdf manifest and
 * upgrades matching tracker rows to ✅ using reportNum as the join key.
 *
 * Normal sync runs under the shared tracker lock and replaces the file atomically.
 *
 * Prune mode (--prune) drops manifest rows whose PDF file is no longer on disk,
 * and rows whose pdf path resolves outside output/. A deleted artifact otherwise
 * keeps the manifest row alive, which causes the next normal sync to re-assert ✅
 * on the tracker even though no file backs it. Prune is kind-agnostic: it drops
 * any such row, CV or cover letter. It is a dry run by default — add --write to
 * commit changes. --write reads, filters and rewrites the manifest under the
 * same lock generate-pdf.mjs holds while it records a render, so a render that
 * finishes mid-prune keeps its row.
 *
 * Usage:
 *   node sync-pdf-flags.mjs [--dry-run] [--json]
 *   node sync-pdf-flags.mjs --prune [--write] [--json]
 */

import { readFileSync, existsSync } from 'fs';
import { join, resolve, dirname } from 'path';
import { extractTrackerReportLinks, resolveColumns, parseTrackerRow } from './tracker-parse.mjs';
import { rebuildRow, resolveTrackerPath, resolvePdfIndexPathFor, openTrackerTransaction, writeFileAtomic, backupFileAtomically, resolveWorkspaceRoot, resolveWorkspaceRootFor, pathIsInsideCanonical, warnStaleLinkedPdfIndex } from './tracker-utils.mjs';
import { getCareerOpsRoot } from './path-resolver.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { withPipelineLock, LockTimeoutError } from './pipeline-lock.mjs';
import { parsePdfIndex, livePdfIndexForRoot } from './find.mjs';

const USAGE = 'Usage: node sync-pdf-flags.mjs [--dry-run] [--json]\n       node sync-pdf-flags.mjs --prune [--write] [--json]';

/**
 * Reconcile one tracker's PDF column against one PDF manifest, or prune that
 * manifest (`flags.prune`), against the paths given.
 *
 * The paths used to be module-scope constants resolved from the environment,
 * so the only way to run a sync was a fresh node process. merge-tracker.mjs
 * did exactly that after every real merge — one more cold start per merge,
 * and in an importer (a test merging a sandbox) a child that resolved its
 * tracker from the ambient env rather than the one just merged (#4758). The
 * CLI branch at the bottom is now the only place that reads the environment.
 *
 * @param {object} options
 * @param {string} options.appsFile - Tracker to reconcile (canonical path).
 * @param {string} options.pdfManifest - PDF manifest (data/pdf-index.tsv).
 * @param {string} [options.dataRoot] - Root the manifest's PDF paths resolve
 *   against, as generate-pdf.mjs writes them (#3169). Defaults to the
 *   tracker's workspace, the same default merge-tracker.mjs uses.
 * @param {{dryRun?: boolean, json?: boolean, prune?: boolean, write?: boolean}} [options.flags]
 * @param {string} [options.lockDir] - Tracker lock; defaults to the one derived from appsFile.
 * @param {{timeoutMs?: number, retryMs?: number, staleMs?: number}} [options.lock] - Lock timing.
 * @param {boolean} [options.keepExistingBackup] - The caller already saved the
 *   pre-write tracker. A flag update must not replace that backup.
 * @param {string} [options.expectedText] - Tracker text the caller just wrote.
 *   The saved backup is kept only when the locked file still matches it.
 * @param {{log: Function, error: Function}} [options.logger=console]
 * @returns {Promise<number>} The exit code the CLI exits with.
 */
export async function syncTrackerPdfFlags(options = {}) {
  const { appsFile, pdfManifest, logger = globalThis.console } = options;
  if (!appsFile || !pdfManifest) throw new TypeError('syncTrackerPdfFlags: options.appsFile and options.pdfManifest are required');
  // Shadows the global for the rest of this function, so every message reaches
  // the caller's logger unchanged.
  const console = logger;
  const APPS_FILE = appsFile;
  const PDF_MANIFEST = pdfManifest;
  const DATA_ROOT = options.dataRoot ?? resolveWorkspaceRoot(APPS_FILE);
  const flags = { dryRun: false, json: false, prune: false, write: false, ...options.flags };
  // Only the lock settings the caller actually gave: an explicit `undefined`
  // would override openTrackerTransaction's own env-derived defaults.
  const transactionOptions = Object.fromEntries(
    Object.entries({ lockDir: options.lockDir, ...options.lock }).filter(([, v]) => v !== undefined),
  );

  if (!existsSync(APPS_FILE)) {
    if (flags.json) console.log(JSON.stringify({ error: `No tracker found at ${APPS_FILE}`, code: 'no-tracker' }));
    else console.error(`❌ No tracker found at ${APPS_FILE}`);
    return 2;
  }

  // ---------------------------------------------------------------------------
  // Prune mode: drop manifest rows whose PDF is gone from disk or lies outside
  // output/.
  // Kind-agnostic — a cover letter whose file was deleted is just as stale as a
  // CV's. Flag-clearing (resetting ✅ on the tracker) is the follow-on half once
  // #3887 introduces kind-awareness; this half is scoped to the manifest only.
  // ---------------------------------------------------------------------------
  if (flags.prune) {
    if (!existsSync(PDF_MANIFEST)) {
      const result = { pruned: 0, kept: 0, dryRun: !flags.write };
      if (flags.json) console.log(JSON.stringify(result));
      else console.log('\n📊 Summary: manifest does not exist — nothing to prune');
      return 0;
    }

    // Read, filter and write under the manifest lock generate-pdf.mjs takes in
    // updatePDFManifest. Without it, a render that recorded its row between
    // this read and this write lost that row when the filtered copy landed.
    // A dry run writes nothing, so it reads without the lock.
    const pruneManifest = () => {
      let rawContent;
      try {
        rawContent = readFileSync(PDF_MANIFEST, 'utf-8');
      } catch (err) {
        if (flags.json) {
          console.log(JSON.stringify({ error: `Cannot read PDF manifest: ${err.message}`, code: 'manifest-read-error' }));
        } else {
          console.error(`❌ Cannot read PDF manifest: ${err.message}`);
        }
        return { code: 2 };
      }

      // The workspace root is needed to resolve the workspace-relative pdf paths
      // stored in the manifest (e.g. "output/042-acme-cv.pdf"). It is the base
      // the writer used: the caller's dataRoot, which the CLI derives from the
      // tracker it was handed (#3169). Not the manifest's own folder, which
      // CAREER_OPS_PDF_INDEX can move to another workspace while the writer keeps
      // recording rows from the tracker's; and not whatever CAREER_OPS_TRACKER
      // says, which an inherited environment can point at another workspace, so
      // every live row looks missing and --write drops the record (#9677).
      const workspaceRoot = resolve(DATA_ROOT);
      const outputDir = resolve(workspaceRoot, 'output');

      const inputLines = rawContent.split('\n');
      const keptLines = [];
      const prunedRows = [];

      for (const line of inputLines) {
        // Preserve comment lines and blank lines verbatim.
        if (!line.trim() || line.startsWith('#')) {
          keptLines.push(line);
          continue;
        }

        const parts = line.split('\t');
        const relPdf = parts[1]?.trim();

        if (!relPdf) {
          // Malformed row (no pdf column) — keep it; not our business to remove it.
          keptLines.push(line);
          continue;
        }

        const absPath = resolve(workspaceRoot, relPdf);
        if (!pathIsInsideCanonical(absPath, outputDir)) {
          prunedRows.push({ line, relPdf, report: parts[0]?.trim() || '' });
          if (!flags.json) {
            const marker = flags.write ? '🗑️ ' : '🔎';
            const action = flags.write ? 'pruned' : 'would prune';
            console.log(`${marker} ${action}: ${relPdf} (report ${parts[0]?.trim() || '?'}) — outside output directory`);
          }
          continue;
        }

        if (existsSync(absPath)) {
          keptLines.push(line);
        } else {
          prunedRows.push({ line, relPdf, report: parts[0]?.trim() || '' });
          if (!flags.json) {
            const marker = flags.write ? '🗑️ ' : '🔎';
            const action = flags.write ? 'pruned' : 'would prune';
            console.log(`${marker} ${action}: ${relPdf} (report ${parts[0]?.trim() || '?'}) — file not found`);
          }
        }
      }

      const pruned = prunedRows.length;
      const kept = inputLines.filter(l => l.trim() && !l.startsWith('#')).length - pruned;

      if (pruned > 0 && flags.write) {
        // Trim trailing blank lines added during the split, then restore exactly one.
        const content = keptLines.join('\n').replace(/\n+$/, '') + '\n';
        try {
          writeFileAtomic(PDF_MANIFEST, content);
        } catch (err) {
          if (flags.json) {
            console.log(JSON.stringify({ error: `Cannot write manifest: ${err.message}`, code: 'write-failure' }));
          } else {
            console.error(`❌ Cannot write manifest: ${err.message}`);
          }
          return { code: 1 };
        }
      }

      return { code: 0, pruned, kept };
    };

    let outcome;
    if (flags.write) {
      let locked = false;
      try {
        outcome = await withPipelineLock(PDF_MANIFEST, () => {
          locked = true;
          // The file can vanish while this waited for the lock.
          if (!existsSync(PDF_MANIFEST)) return { code: 0, pruned: 0, kept: 0 };
          return pruneManifest();
        });
      } catch (err) {
        // A throw from inside the locked section is not a lock failure.
        if (locked) throw err;
        if (err instanceof LockTimeoutError) {
          if (flags.json) console.log(JSON.stringify({ error: err.message, code: 'lock-timeout' }));
          else console.error(`❌ ${err.message}`);
          return 4;
        }
        if (flags.json) console.log(JSON.stringify({ error: `Cannot acquire manifest lock: ${err.message}`, code: 'lock-error' }));
        else console.error(`❌ Cannot acquire manifest lock: ${err.message}`);
        return 1;
      }
    } else {
      outcome = pruneManifest();
    }
    if (outcome.code !== 0) return outcome.code;

    const result = { pruned: outcome.pruned, kept: outcome.kept, dryRun: !flags.write };
    if (flags.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      const verb = flags.write ? 'pruned' : 'would prune (dry run — pass --write to commit)';
      console.log(`\n📊 Summary: ${result.pruned} row(s) ${verb}, ${result.kept} kept`);
      if (result.pruned > 0 && !flags.write) {
        console.log('ℹ️  Re-run with --write to remove stale rows, then run sync-pdf-flags.mjs to reconcile tracker flags.');
      }
    }
    return 0;
  }

  // ---------------------------------------------------------------------------
  // Normal sync mode: set tracker PDF cell to ✅ for rows present in the manifest.
  // ---------------------------------------------------------------------------

  const manifestReports = new Set();
  if (existsSync(PDF_MANIFEST)) {
    let content;
    try {
      content = readFileSync(PDF_MANIFEST, 'utf-8');
    } catch (err) {
      if (flags.json) {
        console.log(JSON.stringify({ error: `Cannot read PDF manifest: ${err.message}`, code: 'manifest-read-error' }));
      } else {
        console.error(`❌ Cannot read PDF manifest: ${err.message}`);
      }
      return 2;
    }
    // A manifest row only means PDF-ready when a CV PDF it names is still on
    // disk. merge-tracker.mjs asks the same question the same way (#4777).
    // The caller's base, the same one prune measures: resolving it through
    // CAREER_OPS_TRACKER here left a live row unset whenever the environment named
    // another workspace (CodeRabbit on #8898).
    const live = livePdfIndexForRoot(parsePdfIndex(content), resolve(DATA_ROOT), (message) => console.warn(`⚠️  ${message}`));
    for (const report of live.keys()) {
      if (/^\d+$/.test(report) && Number(report) > 0) manifestReports.add(Number(report));
    }
  }

  let transaction;
  try {
    transaction = await openTrackerTransaction(APPS_FILE, transactionOptions);
  } catch (err) {
    if (err?.code === 'LOCK_TIMEOUT') {
      if (flags.json) console.log(JSON.stringify({ error: err.message, code: 'lock-timeout' }));
      else console.error(`❌ ${err.message}`);
      return 4;
    }
    if (flags.json) console.log(JSON.stringify({ error: `Cannot acquire tracker lock: ${err.message}`, code: 'lock-error' }));
    else console.error(`❌ Cannot acquire tracker lock: ${err.message}`);
    return 1;
  }

  let content;
  try {
    content = transaction.read();
  } catch (err) {
    transaction.close();
    if (flags.json) console.log(JSON.stringify({ error: `Cannot read tracker: ${err.message}`, code: 'read-failure' }));
    else console.error(`❌ Cannot read tracker: ${err.message}`);
    return 2;
  }

  let updated = 0;
  let unchanged = 0;
  // Closed on every way out, a throw included: run inside merge-tracker's
  // process, a transaction left open holds the tracker lock until it goes stale.
  // close() is idempotent, so the early close on a write failure stays.
  try {
    const lines = content.split('\n');
    const colmap = resolveColumns(lines);

    for (let i = 0; i < lines.length; i++) {
      const row = parseTrackerRow(lines[i], colmap);
      if (!row) continue;

      // The flag answers "does this row's report have a rendered CV?", so it
      // follows the Report cell's link TARGET: that is the report file the row
      // is joined against, the reasoning tracker-parse.mjs records for
      // salary-gap.mjs (#4368). Reading the cell as membership (label OR
      // target) let a row inherit another report's PDF: `[8](../reports/009-x.md)`
      // was flagged ✅ when report 8 had a CV and report 9 had none.
      //
      // A label that disagrees with its target is a tracker typo, so say so
      // instead of resolving it silently — the other callers still read the
      // label, and a reviewer or the user needs to see the disagreement.
      const links = extractTrackerReportLinks(row.report);
      for (const link of links) {
        if (link.label != null && link.label !== link.target) {
          console.warn(`⚠️  #${row.num} ${row.company} — ${row.role}: Report cell labels report ${link.label} but links report ${link.target}; the PDF flag follows the link target`);
        }
      }
      const hasPdf = links.some(link => manifestReports.has(link.target));

      if (hasPdf) {
        if (row.pdf !== '✅') {
          const parts = lines[i].split('|').map(s => s.trim());
          // parts includes leading empty string, so its length is at least colmap max + 1
          while (parts.length <= colmap.pdf) parts.push('');
          parts[colmap.pdf] = '✅';
          lines[i] = rebuildRow(parts) + (lines[i].endsWith('\r') ? '\r' : '');
          updated++;
          if (!flags.json && !flags.dryRun) {
            console.log(`✅ #${row.num} ${row.company} — ${row.role}: PDF flag updated to ✅`);
          } else if (!flags.json && flags.dryRun) {
            console.log(`🔎 #${row.num} ${row.company} — ${row.role}: would update PDF flag to ✅`);
          }
        } else {
          unchanged++;
        }
      }
    }

    if (updated > 0 && !flags.dryRun) {
      try {
        const next = lines.join('\n');
        // The caller may already have saved the bytes from before its own
        // write. Trust that backup only while the locked tracker is still the
        // text the caller wrote. Another writer can replace both after the
        // caller released the lock, and skipping the backup then would drop
        // that writer's rows on restore. When this sync is the change, save first.
        const ownsBackup = options.keepExistingBackup
          && typeof options.expectedText === 'string'
          && content === options.expectedText;
        if (next !== content && !ownsBackup) backupFileAtomically(APPS_FILE);
        transaction.replace(next);
      } catch (err) {
        transaction.close();
        if (flags.json) console.log(JSON.stringify({ error: `Cannot write tracker: ${err.message}`, code: 'write-failure' }));
        else console.error(`❌ Cannot write tracker: ${err.message}`);
        return 1;
      }
    }
  } finally {
    transaction.close();
  }

  const result = { updated, unchanged, dryRun: flags.dryRun };
  if (flags.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`\n📊 Summary: ${updated} PDF flags synced, ${unchanged} unchanged`);
    if (flags.dryRun) console.log('(dry-run — no changes written)');
  }

  return 0;
}

if (isMainModule(import.meta.url)) {
  const flags = { dryRun: false, json: false, prune: false, write: false, help: false };
  const unknownOptions = [];
  for (const arg of process.argv.slice(2)) {
    if (arg === '--dry-run') flags.dryRun = true;
    else if (arg === '--json') flags.json = true;
    else if (arg === '--prune') flags.prune = true;
    else if (arg === '--write') flags.write = true;
    else if (arg === '--help' || arg === '-h') flags.help = true;
    else unknownOptions.push(arg);
  }

  // --prune is dry-run by default; --write opts in to committing changes.
  // Outside prune mode, --write has no meaning — surface it as an unknown option
  // to avoid silent surprises.
  if (!flags.prune && flags.write) {
    unknownOptions.push('--write');
  }

  // --dry-run must win over --write
  if (flags.dryRun) flags.write = false;

  // Before the unknown-option branch: --help landed in unknownOptions, so
  // asking what the flags are exited 1 with an error about the flag you asked
  // about. It is also before the --write/--prune check, which is a usage
  // diagnostic and not what was asked for.
  if (flags.help) {
    console.log(USAGE);
  } else if (unknownOptions.length > 0) {
    const error = `unknown option(s): ${unknownOptions.join(', ')}`;
    if (flags.json) console.error(JSON.stringify({ error, code: 'unknown-option' }));
    else console.error(`Error: ${error}\n${USAGE}`);
    process.exitCode = 1;
  } else {
    const DATA_ROOT = getCareerOpsRoot();
    const appsFile = resolveTrackerPath(DATA_ROOT);
    // An older manifest beside the link's target would otherwise be a silent
    // gap: those rows are not synced, and --write would then clear their flags.
    warnStaleLinkedPdfIndex(DATA_ROOT);
    // exitCode, not exit(): the transaction is closed on every path inside, and
    // a natural exit lets piped output (--json) flush.
    process.exitCode = await syncTrackerPdfFlags({
      appsFile,
      // Derived from the TRACKER, not from this script's location, so a redirected
      // CAREER_OPS_TRACKER moves the whole workspace together (#2471).
      pdfManifest: resolvePdfIndexPathFor(DATA_ROOT),
      // The writer's base: the workspace the tracker lives in, which an
      // overridden CAREER_OPS_PDF_INDEX does not move.
      dataRoot: resolveWorkspaceRootFor(DATA_ROOT),
      flags,
    });
  }
}
