#!/usr/bin/env node
// build-features.mjs — deterministic feature extractor for the LLM-free re-scoring engine.
//
// Reads every reports/*.md, parses the ```yaml block under "## Machine Summary",
// and emits one neutral feature row per report to data/features.json.
// No network, no LLM. reports/ is treated as READ-ONLY (a background LLM batch
// may be rewriting files while this runs, so reads are snapshot + tolerant).
//
// Usage:
//   node build-features.mjs            # write data/features.json, print a count
//   node build-features.mjs --summary  # also print a small table

import fs from 'node:fs';
import path from 'node:path';
import { getCareerOpsRoot } from './path-resolver.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { payRecord, NO_PAY } from './lib/pay-record.mjs';
import { companyTypeOf, readScoringRules } from './lib/scoring-profile.mjs';
import { loadMachineSummary } from './lib/machine-summary.mjs';
import { localToday } from './lib/local-today.mjs';
import { writeFileAtomic } from './tracker-utils.mjs';
import {
  COMP_FIELDS, compFromAts, isPosted, normalizeCompFields, normalizeSalary, readProfileTarget,
} from './lib/comp-fields.mjs';

// reports/ and data/features.json are USER layer: resolve at the DATA root
// (== code root when CAREER_OPS_DATA_DIR is unset, so unchanged single-user).
const DATA_ROOT = getCareerOpsRoot();
const REPORTS_DIR = path.join(DATA_ROOT, 'reports');
const OUT_PATH = path.join(DATA_ROOT, 'data', 'features.json');

// ---------------------------------------------------------------------------
// Report fields
// ---------------------------------------------------------------------------

function extractUrl(md) {
  const m = md.match(/^\*\*URL:\*\*\s*(\S+)/m);
  return m ? m[1].trim() : null;
}

// ---------------------------------------------------------------------------
// Categorical derivations
// ---------------------------------------------------------------------------

// ic_vs_mgmt: ic | management | mixed | unknown.
const IC_TITLE_RE = /\b(Staff|Principal|Lead|Architect|Engineer|Strategist|Analyst|Scientist|Consultant|Specialist|Investigator|Advisor)\b/i;
const MGMT_TITLE_RE = /\b(Manager|Director|Head of|Head,|Head\b|VP\b|Vice President|Chief|Officer)\b/i;
const MGMT_SIGNAL_RE = /people[- ]manag|direct report|manage a team|managing a team|manage the team|lead(?:s|ing)? (?:a|the) team|headcount|hiring and (?:firing|performance)|performance review|team of \d|people leader|manage(?:s|d)? (?:analyst|investigator|staff|associates)|line manage|supervis/i;

function icVsMgmt(role = '', hardStops = [], softGaps = [], riskSummary = {}) {
  const title = role || '';
  const blob = [
    ...(Array.isArray(hardStops) ? hardStops : []),
    ...(Array.isArray(softGaps) ? softGaps : []),
    ...Object.values(riskSummary || {}),
  ].join(' \n ');
  const hasIc = IC_TITLE_RE.test(title);
  const hasMgmt = MGMT_TITLE_RE.test(title);
  const mgmtSignal = MGMT_SIGNAL_RE.test(blob) || MGMT_SIGNAL_RE.test(title);

  if (hasMgmt && mgmtSignal) return 'management';
  if (hasMgmt && hasIc) return 'mixed';
  if (hasIc && !hasMgmt) return mgmtSignal ? 'mixed' : 'ic';
  if (hasMgmt && !mgmtSignal) return 'mixed'; // mgmt title but no people-mgmt evidence -> hands-on ambiguous
  return 'unknown';
}

// ---------------------------------------------------------------------------
// Row builder
// ---------------------------------------------------------------------------

// An assumed currency is not comparable.
function comparableComp(salary) {
  if (!salary || (salary.posted && salary.flags.includes('currency_assumed'))) return { comp_low: null, comp_high: null, comp_mid: null };
  const low = salary.flags.includes('up_to') ? null : salary.min;
  const high = salary.flags.includes('floor_only') ? null : salary.max;
  return { comp_low: low, comp_high: high, comp_mid: low == null || high == null ? null : salary.mid };
}

/**
 * One neutral feature row for a report, or { skipped: true } when it has no
 * Machine Summary. `profile` is readProfileTarget(); `rules` is readScoringRules().
 */
export function buildRow(file, md, { profile, rules }) {
  const ms = loadMachineSummary(md);
  if (!ms) return { skipped: true, file };

  const numMatch = path.basename(file).match(/^(\d+)/);
  const report_num = numMatch ? parseInt(numMatch[1], 10) : null;

  const company = typeof ms.company === 'string' && ms.company.trim() ? ms.company.trim() : null;
  const role = ms.role ?? null;
  const advertised = typeof ms.advertised_comp === 'string' ? ms.advertised_comp : '';
  // A report scored before comp_* existed: the same parser reads its
  // advertised_comp, so no second, looser reading of the pay text exists.
  // A posted advertised_comp outranks a recorded `none` or `estimate`, as in compFromReport().
  const recorded = normalizeCompFields(ms);
  const fromAdvertised = advertised ? compFromAts(advertised) : null;
  const structured = recorded && (isPosted(recorded.comp_source) || !fromAdvertised) ? recorded : (fromAdvertised ?? recorded);
  const compFields = Object.fromEntries(COMP_FIELDS.map((k) => [k, structured ? structured[k] : null]));
  const salary = normalizeSalary(structured, { currency: profile.currency, fxRates: profile.fxRates, text: advertised });
  const pay = (structured && payRecord(structured, { text: advertised, derivedOn: localToday() })) || NO_PAY;

  return {
    report_num,
    file: path.basename(file),
    company,
    role,
    ...pay,
    url: extractUrl(md),
    // raw carried fields
    existing_score: typeof ms.score === 'number' ? ms.score : (ms.score != null ? parseFloat(ms.score) : null),
    legitimacy_tier: ms.legitimacy_tier ?? null,
    archetype: ms.archetype ?? null,
    final_decision: ms.final_decision ?? null,
    hard_stops: Array.isArray(ms.hard_stops) ? ms.hard_stops : [],
    soft_gaps: Array.isArray(ms.soft_gaps) ? ms.soft_gaps : [],
    top_strengths: Array.isArray(ms.top_strengths) ? ms.top_strengths : [],
    advertised_comp: ms.advertised_comp ?? null,
    work_auth: ms.work_auth ?? null,
    discard_reasons: Array.isArray(ms.discard_reasons) ? ms.discard_reasons : [],
    reports_to: ms.reports_to ?? null,
    company_confidential: ms.company_confidential ?? null,
    via: ms.via ?? null,
    risk_summary: ms.risk_summary && typeof ms.risk_summary === 'object' ? ms.risk_summary : {},
    // structured pay range from the Machine Summary (null until scored)
    ...compFields,
    // derived neutral features
    salary_min: salary ? salary.min : null,
    salary_max: salary ? salary.max : null,
    salary_mid: salary ? salary.mid : null,
    salary_currency: salary ? salary.currency : null,
    salary_basis: salary ? salary.basis : null,
    salary_posted: salary ? salary.posted : false,
    salary_label: salary ? salary.label : null,
    salary_cited: salary ? salary.cited : null,
    salary_flags: salary ? salary.flags : [],
    // comp_low/high/mid feed rescore.mjs and shortlist.mjs: annual, in the
    // profile currency, null when nothing comparable is posted.
    ...comparableComp(salary),
    company_type: companyTypeOf(company, rules),
    preferred_employer: rules.preferred_employer.test(company || ''),
    ic_vs_mgmt: icVsMgmt(role || '', ms.hard_stops, ms.soft_gaps, ms.risk_summary),
  };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function loadRows(opts) {
  let files;
  try {
    files = fs.readdirSync(REPORTS_DIR).filter((f) => f.endsWith('.md'));
  } catch (e) {
    console.error(`Cannot read reports dir ${REPORTS_DIR}: ${e.message}`);
    process.exit(1);
  }
  files.sort();
  const rows = [];
  const skipped = [];
  for (const f of files) {
    const full = path.join(REPORTS_DIR, f);
    let md;
    try {
      md = fs.readFileSync(full, 'utf8'); // snapshot read; tolerate concurrent writes
    } catch (e) {
      console.warn(`WARN: could not read ${f} (${e.message}); skipping`);
      skipped.push(f);
      continue;
    }
    const row = buildRow(full, md, opts);
    if (row.skipped) {
      skipped.push(f);
      continue;
    }
    rows.push(row);
  }
  return { rows, skipped };
}

function printSummary(rows) {
  const head = ['#', 'company', 'type', 'pref', 'ic/mgmt', 'comp_mid', 'score'];
  const lines = rows.map((r) => [
    String(r.report_num ?? '?').padStart(3),
    String(r.company ?? '?').slice(0, 26).padEnd(26),
    String(r.company_type).padEnd(12),
    r.preferred_employer ? 'Y' : ' ',
    String(r.ic_vs_mgmt).padEnd(10),
    r.comp_mid != null ? String(r.comp_mid).padStart(8) : '       ?',
    r.existing_score != null ? r.existing_score.toFixed(1) : ' - ',
  ].join('  '));
  console.log(head.join('  '));
  console.log(lines.join('\n'));
}

const USAGE = `Usage: node build-features.mjs [--summary]

Reads the Machine Summary of every reports/*.md and writes one feature row per
report to data/features.json. No network, no model call.

  --summary   Also print a small table of the rows.
  --help, -h  Show this help.
`;

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log(USAGE);
    return;
  }
  const unknown = args.filter((a) => a !== '--summary');
  if (unknown.length) {
    console.error(`Unknown argument: ${unknown[0]}\n\n${USAGE}`);
    process.exit(1);
  }
  const { rows, skipped } = loadRows({ profile: readProfileTarget(), rules: readScoringRules() });

  if (args.includes('--summary')) {
    printSummary(rows);
    console.log('');
  }
  for (const f of skipped) console.warn(`skipped (no Machine Summary): ${f}`);

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  // Atomic: a failed write keeps the previous cache that rescore and shortlist read.
  // Owner-only: the rows copy details out of the user's reports.
  writeFileAtomic(OUT_PATH, JSON.stringify(rows, null, 2) + '\n', { mode: 0o600 });
  console.log(`Wrote ${rows.length} feature rows to ${OUT_PATH} (${skipped.length} skipped).`);
}

if (isMainModule(import.meta.url)) main();
