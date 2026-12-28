#!/usr/bin/env node
/**
 * backfill-shifts.mjs — add the shift_* fields to reports that already exist (#8281).
 *
 * For each report, find the JD text saved in jds/ for its `**URL:**`, parse the
 * shift, hours, weekend and employment type it states (lib/shift-fields.mjs),
 * and write the seven shift_* keys into the report's `## Machine Summary`.
 * Regex parsing only: no LLM, no network. A report with no saved JD text is
 * counted and left alone; nothing is guessed from the report's own prose.
 *
 * A dry run is the default. The saved JD is the source: a run replaces shift_*
 * values that differ from what the JD states.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { getCareerOpsRoot, resolveUserPath } from './path-resolver.mjs';
import { parseReportFilename } from './check-jd-archive.mjs';
import { findCaptureForUrl } from './jd-capture.mjs';
import { flagValue, hasFlag, validateFlags } from './lib/cli-flags.mjs';
import { releaseOrWarn } from './lib/dir-lock.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { acquireReportLock } from './lib/report-lock.mjs';
import { NS, SHIFT_FIELDS, parseShiftFields, readShiftFields, writeShiftFields } from './lib/shift-fields.mjs';
import { machineSummaryFence } from './lib/machine-summary-section.mjs';
import { reportUrlToken, writeFileAtomic } from './tracker-utils.mjs';

const USAGE = `Usage:
  node backfill-shifts.mjs [--json]                         # dry run: count what would change
  node backfill-shifts.mjs --apply --expect N [--json]      # write; N is the dry run's "would write"
  node backfill-shifts.mjs --file REPORT [--jd JDFILE] [--apply]
                                                            # one report; the JD comes from jds/ without --jd

Exit codes: 0 done, 1 a report or JD could not be read or written, 2 usage error,
3 --expect does not match (nothing written).`;

// PDF and HTML captures are not text the parser can read.
const TEXT_CAPTURES = ['.md', '.txt'];

/** The JD of a saved capture: the text after its YAML front matter. */
const jdBody = (raw) => raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '');

const same = (a, b) => a !== null && SHIFT_FIELDS.every((k) => a[k] === b[k]);

/**
 * Fill one report. `jdPath` is the JD to read; without it the saved capture for
 * the report's URL is used.
 *
 * @param {string} path
 * @param {{ jdsDir: string, jdPath?: string, apply?: boolean }} opts
 * @returns {Promise<{ state: 'no_jd'|'no_machine_summary'|'unchanged'|'would_write'|'written', fields?: object }>}
 */
async function fillReport(path, { jdsDir, jdPath, apply = false }) {
  const jd = jdPath ?? findCaptureForUrl(jdsDir, reportUrlToken(path), { extensions: TEXT_CAPTURES })?.path;
  if (!jd) return { state: 'no_jd' };
  const fields = parseShiftFields(jdBody(readFileSync(jd, 'utf-8')));
  const plan = () => {
    const md = readFileSync(path, 'utf-8');
    if (same(readShiftFields(md), fields)) return { state: 'unchanged', fields };
    const next = writeShiftFields(md, fields);
    if (next !== null) return { state: 'would_write', fields, next };
    // A summary that is there but cannot be rewritten is a failure, not a skip.
    if (machineSummaryFence(md)) throw new Error('the Machine Summary would not read back after the write; report left untouched');
    return { state: 'no_machine_summary', fields };
  };
  if (!apply) return plan();
  const lock = await acquireReportLock(path);
  try {
    const result = plan();
    if (result.state !== 'would_write') return result;
    writeFileAtomic(path, result.next, { mode: statSync(path).mode & 0o777 });
    return { state: 'written', fields };
  } finally {
    releaseOrWarn(lock);
  }
}

/** Count, and with `apply` write, the shift fields of every report under a data root. */
export async function backfillShifts(root, { apply = false } = {}) {
  const counts = { total: 0, would_write: 0, written: 0, unchanged: 0, no_jd: 0, no_machine_summary: 0, stated: 0, by_class: {}, errors: [] };
  let names;
  try {
    names = readdirSync(join(root, 'reports'));
  } catch (err) {
    if (err?.code === 'ENOENT') return counts; // no report yet
    throw err;
  }
  for (const name of names.filter((n) => parseReportFilename(n)).sort()) {
    counts.total++;
    try {
      const { state, fields } = await fillReport(join(root, 'reports', name), { jdsDir: join(root, 'jds'), apply });
      counts[state]++;
      if (!fields) continue;
      counts.by_class[fields.shift_class] = (counts.by_class[fields.shift_class] ?? 0) + 1;
      if (fields.shift_class !== NS) counts.stated++;
    } catch (err) {
      counts.errors.push(`${name}: ${err?.message ?? err}`);
    }
  }
  return counts;
}

function usageError(message) {
  console.error(`Error: ${message}\n\n${USAGE}`);
  return 2;
}

async function main(args) {
  validateFlags(args, ['--apply', '--expect', '--file', '--jd', '--json', '--help', '-h'], USAGE, {
    valueFlags: ['--expect', '--file', '--jd'], requireOperand: true, rejectPositionals: true, usageExitCode: 2,
  });
  const apply = hasFlag(args, '--apply');
  const file = flagValue(args, '--file');
  const jd = flagValue(args, '--jd');
  const expect = flagValue(args, '--expect');
  const root = getCareerOpsRoot();

  if (file !== undefined) {
    if (expect !== undefined || hasFlag(args, '--json')) return usageError('--file takes only --jd and --apply');
    const path = resolveUserPath(file, root);
    const { state, fields } = await fillReport(path, { jdsDir: join(root, 'jds'), jdPath: jd && resolveUserPath(jd, root), apply });
    const said = {
      no_jd: 'no saved JD text for its URL', no_machine_summary: 'no Machine Summary to write to',
      unchanged: 'unchanged', would_write: 'would write', written: 'written',
    }[state];
    console.log(`${path}: ${said}${fields ? ` (shift: ${fields.shift_class})` : ''}`);
    return 0;
  }

  if (jd !== undefined) return usageError('--jd needs --file');
  if (!apply && expect !== undefined) return usageError('--expect needs --apply');
  if (apply && !/^\d+$/.test(expect ?? '')) return usageError('--apply needs --expect N, the "would write" count of the dry run');

  let counts = await backfillShifts(root);
  if (apply) {
    if (counts.would_write !== Number(expect)) {
      console.error(`--expect ${expect}, but ${counts.would_write} reports would change. Nothing was written; run the dry run again.`);
      return 3;
    }
    counts = await backfillShifts(root, { apply: true });
  }
  if (hasFlag(args, '--json')) console.log(JSON.stringify({ root, apply, ...counts }, null, 2));
  else {
    const classes = Object.entries(counts.by_class).map(([k, v]) => `${k} ${v}`).join(', ');
    console.log(`${apply ? 'Applied' : 'Dry run'}: ${root}
reports: ${counts.total}
${apply ? `written: ${counts.written}` : `would write: ${counts.would_write}`}
unchanged: ${counts.unchanged}
no saved JD text: ${counts.no_jd}
no Machine Summary: ${counts.no_machine_summary}
shift stated: ${counts.stated}${classes ? ` (${classes})` : ''}`);
    if (!apply && counts.would_write) console.log(`To write: node backfill-shifts.mjs --apply --expect ${counts.would_write}`);
  }
  for (const message of counts.errors) console.error(`Error: ${message}`);
  return counts.errors.length ? 1 : 0;
}

if (isMainModule(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (err) => { console.error(`Error: ${err?.message ?? err}`); process.exitCode = 1; },
  );
}
