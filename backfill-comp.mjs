#!/usr/bin/env node
/**
 * backfill-comp.mjs — add structured comp_* fields to existing reports.
 *
 * Reads each reports/*.md, derives the pay range from the report's own text
 * (lib/comp-fields.mjs: Machine Summary `advertised_comp` first, then Block D),
 * and writes the six comp_* keys into its `## Machine Summary` fence. A
 * stale comp_confidence line is removed, and a comp_period the posted text
 * does not state is cleared to null.
 * Deterministic regex parsing, no LLM calls, no network.
 *
 * Dry-run is the default: it prints counts and every ambiguous row and writes
 * nothing. Pass --apply to write. Reports that already carry comp_source are
 * left alone (a legacy jd_transparency_law source is relabelled jd_stated: both mean a posted range; a recorded none/estimate is replaced when advertised_comp states a figure, and a recorded estimate with nothing posted is cleared to none, because pay is only what the posting states). Ambiguous reports are never written; resolve them by hand.
 *
 * Usage:
 *   node backfill-comp.mjs [--reports DIR] [--json]     # dry-run
 *   node backfill-comp.mjs --apply [--reports DIR]      # write
 *   node backfill-comp.mjs --apply --file REPORT --ats "180000-220000 USD"
 *       # one report: use the ATS salary field when the report has no JD
 *       # figure (comp_source missing, none or estimate). batch-runner.sh
 *       # calls this after a worker writes a report for a scanned offer.
 *
 * After --apply, run `node tracker.mjs sync` so applications.db picks up the
 * new fields.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { getCareerOpsRoot, resolveUserPath } from './path-resolver.mjs';
import {
  applyAtsComp as applyAtsCompToReport, compFromAts, compFromReport, writeCompFields,
} from './lib/comp-fields.mjs';
import { flagValue, hasFlag, validateFlags } from './lib/cli-flags.mjs';
import { writeFileAtomic } from './tracker-utils.mjs';
import { releaseOrWarn } from './lib/dir-lock.mjs';
import { acquireReportLock } from './lib/report-lock.mjs';
import { isMainModule } from './lib/is-main-module.mjs';

const USAGE = `Usage:
  node backfill-comp.mjs [--reports DIR] [--json]     # dry-run
  node backfill-comp.mjs --apply [--reports DIR]      # write
  node backfill-comp.mjs --apply --file REPORT --ats "180000-220000 USD"`;
const VALUE_FLAGS = ['--reports', '--file', '--ats'];
const KNOWN_FLAGS = ['--apply', '--json', ...VALUE_FLAGS, '--help', '-h'];

const REPORT_NAME_RE = /^\d{3,}-(?!\d{2}-\d{2}-).+\.md$/;

/** Scan a reports directory. Pure except for the optional write. */
export async function backfillReports(dir, { apply = false } = {}) {
  let names = [];
  try {
    names = readdirSync(dir);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const files = names.filter((f) => REPORT_NAME_RE.test(f) && !/-RESERVED\.md$/.test(f)).sort();
  const counts = { total: files.length, parsed: 0, ambiguous: 0, none: 0, structured: 0, no_machine_summary: 0, written: 0, would_change: 0, estimate_cleared: 0, posted: 0 };
  const rows = [];
  for (const f of files) {
    const path = join(dir, f);
    // Held from the read to the write, so another command's edit is not lost.
    const lock = apply ? await acquireReportLock(path) : null;
    try {
      const md = readFileSync(path, 'utf-8');
      const r = compFromReport(md);
      counts[r.status]++;
      if (r.clearedEstimate) counts.estimate_cleared++;
      if (r.fields && (r.fields.comp_source === 'jd_stated' || r.fields.comp_source === 'jd_transparency_law')) counts.posted++;
      const row = { file: f, status: r.status, reason: r.reason, fields: r.fields, evidence: r.evidence ?? [] };
      if (r.status === 'parsed' || r.status === 'none' || (r.status === 'structured' && r.relabel)) {
        const next = writeCompFields(md, r.fields);
        if (next === null) {
          counts.no_machine_summary++;
          row.unwritable = true;
        } else if (next !== md && !apply) {
          counts.would_change++;
        } else if (apply && next !== md) {
          writeFileAtomic(path, next, { mode: statSync(path).mode & 0o777 });
          counts.written++;
          if (r.relabel) counts.relabelled = (counts.relabelled ?? 0) + 1;
        }
      }
      rows.push(row);
    } finally {
      if (lock) releaseOrWarn(lock);
    }
  }
  return { counts, rows };
}

/**
 * Apply an ATS salary string to one report. Writes only when the ATS figure
 * parses and the report has no JD figure of its own.
 * @returns {{status:'written'|'would_write'|'kept'|'unparsed'|'no_machine_summary', fields:object|null}}
 */
export async function applyAtsComp(path, atsText, { apply = false } = {}) {
  const fields = compFromAts(atsText);
  if (!fields) return { status: 'unparsed', fields: null };
  const lock = apply ? await acquireReportLock(path) : null;
  try {
    const md = readFileSync(path, 'utf-8');
    const next = applyAtsCompToReport(md, atsText);
    if (next === null) {
      return writeCompFields(md, fields) === null ? { status: 'no_machine_summary', fields } : { status: 'kept', fields: null };
    }
    if (apply && next !== md) writeFileAtomic(path, next, { mode: statSync(path).mode & 0o777 });
    return { status: apply ? 'written' : 'would_write', fields };
  } finally {
    if (lock) releaseOrWarn(lock);
  }
}

function fmt(fields) {
  if (!fields || fields.comp_min == null) return '';
  const { comp_min: lo, comp_max: hi, comp_currency: c, comp_period: p, comp_type: t, comp_source: s } = fields;
  return `${lo}-${hi} ${c ?? 'currency not stated'}/${p ?? 'period not stated'} ${t} [${s}]`;
}

async function main() {
  const args = process.argv.slice(2);
  // A flag this script cannot read must stop it: without --file it writes to every report.
  validateFlags(args, KNOWN_FLAGS, USAGE, {
    valueFlags: VALUE_FLAGS, requireOperand: true, rejectPositionals: true, usageExitCode: 2,
  });
  const apply = args.includes('--apply');
  if (hasFlag(args, '--file') || hasFlag(args, '--ats')) {
    const file = flagValue(args, '--file');
    if (!file || !hasFlag(args, '--ats')) {
      console.error('usage: node backfill-comp.mjs [--apply] --file REPORT --ats "<salary text>"');
      process.exit(2);
    }
    const r = await applyAtsComp(resolveUserPath(file, getCareerOpsRoot()), flagValue(args, '--ats') ?? '', { apply });
    console.log(`ats-comp ${r.status} ${file}${r.fields ? '  ' + fmt(r.fields) : ''}`);
    return;
  }
  const reportsDir = flagValue(args, '--reports');
  const dir = reportsDir ? resolveUserPath(reportsDir, getCareerOpsRoot()) : join(getCareerOpsRoot(), 'reports');
  const { counts, rows } = await backfillReports(dir, { apply });

  if (args.includes('--json')) {
    process.stdout.write(JSON.stringify({ dir, apply, counts, rows }, null, 2) + '\n');
    return;
  }
  console.log(`${apply ? 'APPLY' : 'DRY-RUN'} ${dir}`);
  for (const r of rows) {
    if (r.status === 'parsed') console.log(`  parsed     ${r.file}  ${fmt(r.fields)}${r.unwritable ? '  (no Machine Summary fence, not writable)' : ''}`);
  }
  for (const r of rows.filter((x) => x.status === 'ambiguous')) {
    console.log(`  AMBIGUOUS  ${r.file}  (${r.reason})`);
    for (const e of r.evidence) console.log(`      > ${String(e).slice(0, 200)}`);
  }
  console.log(`\nreports: ${counts.total}  parsed: ${counts.parsed}  ambiguous: ${counts.ambiguous}  none: ${counts.none}  already structured: ${counts.structured}`);
  console.log(`no Machine Summary fence (cannot write): ${counts.no_machine_summary}  written: ${counts.written}  would change (dry-run): ${counts.would_change}`);
  console.log(`posted pay: ${counts.posted}  estimates cleared to not posted: ${counts.estimate_cleared}`);
  if (!apply) console.log('dry-run: nothing written. Re-run with --apply to write.');
}

if (isMainModule(import.meta.url)) await main();
