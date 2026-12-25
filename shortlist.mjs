#!/usr/bin/env node
/**
 * shortlist.mjs — "here are your top N to actually apply to."
 *
 * Combines three signals per role into one ranked apply-list:
 *   1. fit score   — rescore.mjs's deterministic decision-tree re-scorer
 *   2. comp        — the posted pay against the profile floor and target
 *      (rescore.mjs classifyComp), shown with the posting's own pay text
 *   3. culture/stability — company_type + preferred_employer + ic_vs_mgmt,
 *      already folded into the fit score by rescore.mjs, surfaced here
 *      as flags so the "why apply" line is self-explanatory.
 *
 * A posting states base pay at most; it does not state 401k match, health or
 * PTO, so no all-in figure is built for a role. Pay that is not posted is
 * "pay not posted", never filled in.
 *
 * Usage:
 *   node shortlist.mjs --summary [--min N] [--top N]
 *   node shortlist.mjs --json    [--min N] [--top N]
 */

import { existsSync } from 'node:fs';
import { flagValue, hasFlag, validateFlags } from './lib/cli-flags.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { readScoringWeights } from './lib/scoring-profile.mjs';
import { classifyComp, compMidpoint, loadFeatures, rescoreAll } from './rescore.mjs';
import { loadAppliedRows, recentlyApplied, recentlyAppliedLabel } from './lib/recently-applied.mjs';
import { getDataRoot, resolveTrackerPath } from './path-resolver.mjs';
import { isPosted } from './lib/comp-fields.mjs';

const USAGE = `Usage: node shortlist.mjs [options]

  --min <score>    Minimum fit score to include. Default: scoring.apply_bar in config/profile.yml (4.0 when unset)
  --top <n>        Cap the number of rows shown.
  --include-skipped  Keep roles whose evaluation report decided Skip.
  --summary        Human-readable ranked table (default).
  --json           Structured JSON output.
`;

const KNOWN_FLAGS = ['--min', '--top', '--include-skipped', '--summary', '--json', '--help', '-h'];
const VALUE_FLAGS = ['--min', '--top'];

function fail(msg) {
  console.error(`Error: ${msg}`);
  process.exit(1);
}

const BUCKET_LABEL = {
  belowFloor: 'below the floor',
  meetsFloor: 'clears the floor',
  aboveTarget: 'at or above target',
  noTarget: 'no floor in config/profile.yml',
  unknown: 'cannot tell whether pay clears the floor',
};

// --- comp verdict for one role: the posted pay against the profile ---
function structuredPayText(feat) {
  const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? v.toLocaleString('en-US') : null);
  const [lo, hi] = [n(feat?.comp_min), n(feat?.comp_max)];
  const cur = feat?.comp_currency ? `${feat.comp_currency} ` : '';
  const per = typeof feat?.comp_period === 'string' && feat.comp_period ? ` per ${feat.comp_period}` : '';
  if (lo && hi) return `${cur}${lo} - ${hi}${per}`;
  if (lo) return `${cur}from ${lo}${per}`;
  if (hi) return `${cur}up to ${hi}${per}`;
  return '';
}

export function compVerdict(feat, profile) {
  const advertised = typeof feat?.advertised_comp === 'string' ? feat.advertised_comp.trim() : '';
  const text = advertised || (isPosted(feat?.comp_source) ? structuredPayText(feat) : '');
  if (!isPosted(feat?.comp_source) || !text) return { status: 'unknown', bucket: 'unknown', posted: null, label: 'pay not posted' };
  const bucket = classifyComp(feat, profile);
  const status = bucket === 'belowFloor' ? 'below' : bucket === 'meetsFloor' || bucket === 'aboveTarget' ? 'meets' : 'unknown';
  const openEnded = bucket === 'unknown' && feat.pay_max == null && feat.pay_min != null;
  const why = openEnded ? `posted pay is open-ended (from ${Number(feat.pay_min).toLocaleString('en-US')})` : BUCKET_LABEL[bucket];
  return { status, bucket, posted: text, label: `${text} (${why})` };
}

function flagsFor(row) {
  const ct = row.company_type ?? '?';
  const pref = row.preferred_employer ? 'preferred' : '-';
  const icm = row.ic_vs_mgmt ?? '?';
  return `${ct}/${pref}/${icm}`;
}

// "why apply" — top rescore reason (already magnitude-sorted) + comp verdict.
function whyApply(row, comp) {
  const topReason = row.reasons?.[0] || 'fit score above bar';
  return `${topReason}; ${comp.label}`;
}

// The evaluation report's final_decision carries hard stops (travel, location,
// missing must-haves) that rescore's formula does not see.
export function reportSkipped(feat) {
  return String(feat?.final_decision ?? '').trim().toLowerCase() === 'skip';
}

function buildShortlist({ minFit, topN, includeSkipped = false }) {
  const features = loadFeatures();
  const scored = rescoreAll(features);
  // The flag ages daily, so read the tracker now; the built value stands in when there is none.
  const applied = existsSync(resolveTrackerPath(getDataRoot())) ? loadAppliedRows(getDataRoot()) : null;

  // Filter on the score threshold alone: rescore.mjs's own PURSUE/SKIP label
  // is fixed at scoring.apply_bar, so gating on it too would make a lower --min
  // a no-op. --min is this script's own, independent cutoff.
  const aboveBar = scored.filter((r) => r.new_score >= minFit);
  // Each scored row keeps its report's fields. Never join on report_num: unnumbered reports share null.
  const kept = includeSkipped ? aboveBar : aboveBar.filter((r) => !reportSkipped(r));
  const skippedByReport = aboveBar.length - kept.length;
  let rows = kept
    .map((r) => {
      const comp = compVerdict(r);
      const fitYesCompNo = comp.status === 'below' || comp.status === 'unknown';
      return {
        report_num: r.report_num,
        company: r.company,
        role: r.role,
        fit_score: r.new_score,
        decision: r.decision,
        company_type: r.company_type,
        preferred_employer: r.preferred_employer,
        ic_vs_mgmt: r.ic_vs_mgmt,
        flags: flagsFor(r),
        advertised_comp: r.advertised_comp ?? null,
        comp_mid: compMidpoint(r),
        comp_label: comp.label,
        comp_bucket: comp.bucket,
        comp_status: comp.status, // 'meets' | 'below' | 'unknown'
        fit_yes_comp_no: fitYesCompNo,
        why_apply: whyApply(r, comp),
        recently_applied: applied ? recentlyApplied(r.company, applied) : (r.recently_applied ?? null),
        reasons: r.reasons,
      };
    });

  // Ties on fit go to the higher posted pay.
  rows.sort((a, b) => b.fit_score - a.fit_score || (b.comp_mid ?? -Infinity) - (a.comp_mid ?? -Infinity));

  if (topN && Number.isFinite(topN)) rows = rows.slice(0, topN);

  return { rows, minFit, topN: topN ?? null, skippedByReport };
}

function printSummary({ rows, minFit, topN, skippedByReport = 0 }) {
  const title = topN ? `APPLY SHORTLIST — top ${Math.min(topN, rows.length)}` : `APPLY SHORTLIST — ${rows.length} role(s)`;
  console.log(`\n${title} (fit >= ${minFit})`);
  if (skippedByReport) console.log(`Excluded ${skippedByReport} role(s) whose report decided Skip (--include-skipped to show).`);
  console.log('');

  if (rows.length === 0) {
    console.log('  (no roles meet the cutoff)\n');
    return;
  }

  rows.forEach((r, i) => {
    const rank = `${i + 1}.`.padEnd(4);
    const compLabel = r.comp_label;
    const warn = r.fit_yes_comp_no ? '  [!] fit-yes / comp-no' : '';
    console.log(`${rank}${r.fit_score.toFixed(1)}  #${r.report_num}  ${r.company} — ${r.role}${warn}`);
    console.log(`     ${r.flags}  |  ${compLabel}`);
    console.log(`     why: ${r.why_apply}`);
    if (r.recently_applied) console.log(`     [!] recently applied: ${recentlyAppliedLabel(r.recently_applied)}`);
  });
  console.log('');
}

function printJson(result) {
  console.log(JSON.stringify(result, null, 2));
}

function main() {
  const args = process.argv.slice(2);
  validateFlags(args, KNOWN_FLAGS, USAGE, { valueFlags: VALUE_FLAGS, requireOperand: true });
  if (hasFlag(args, '--help') || hasFlag(args, '-h')) {
    console.log(USAGE);
    return;
  }

  const minRaw = flagValue(args, '--min');
  const minFit = minRaw !== undefined ? Number(minRaw) : readScoringWeights().apply_bar;
  if (!Number.isFinite(minFit)) fail(`--min value "${minRaw}" is not a valid number`);

  const topRaw = flagValue(args, '--top');
  let topN = null;
  if (topRaw !== undefined) {
    topN = Number(topRaw);
    if (!Number.isInteger(topN) || topN <= 0) fail(`--top value "${topRaw}" is not a positive whole number`);
  }

  const result = buildShortlist({ minFit, topN, includeSkipped: hasFlag(args, '--include-skipped') });

  if (hasFlag(args, '--json')) {
    printJson(result);
  } else {
    printSummary(result);
  }
}

if (isMainModule(import.meta.url)) {
  main();
}
