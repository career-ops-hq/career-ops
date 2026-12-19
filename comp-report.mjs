/**
 * comp-report.mjs — deterministic, zero-LLM compensation-market analysis.
 *
 * Reads data/features.json (the scored-role feature set) and rolls comp_mid up by
 * archetype, company_type, preferred_employer and ic_vs_mgmt (count + median each),
 * compares each role against the profile compensation floor (config/profile.yml →
 * compensation.minimum, else the low end of target_range), and flags
 * high-fit roles whose best-case comp still cannot clear the floor (fit-yes /
 * comp-no). Writes documents/comp-market-analysis-<YYYY-MM-DD>.md and prints a
 * console summary. Never spends tokens, never calls the network, never writes
 * user-layer content beyond the dated report in documents/.
 *
 * Usage:
 *   node comp-report.mjs            Write the report + print the summary
 *   node comp-report.mjs --json     Emit the aggregates as JSON (no file write)
 *   CAREER_OPS_ROOT=/path node comp-report.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { getCareerOpsRoot, getProfilePath } from './path-resolver.mjs';

/** First dollar figure in a free-text comp line → an integer, or null. */
function parseDollars(text) {
  if (typeof text !== 'string') return null;
  const k = text.match(/\$?\s*(\d{2,3})\s*[kK]\b/); // $200K / 200k
  if (k) return Number(k[1]) * 1000;
  const full = text.match(/\$\s*(\d{3}(?:[,\s]\d{3})+)/); // $200,000
  if (full) return Number(full[1].replace(/[,\s]/g, ''));
  return null;
}

/** Read compensation.minimum from config/profile.yml without a YAML dep. */
function readFloor(root) {
  try {
    const yml = fs.readFileSync(getProfilePath(root), 'utf8');
    const block = yml.match(/^compensation:\s*$([\s\S]*?)^\S/m)?.[1] ?? yml;
    const min = block.match(/^\s*minimum:\s*(.+)$/m)?.[1];
    const range = block.match(/^\s*target_range:\s*(.+)$/m)?.[1];
    return parseDollars(min) ?? parseDollars(range) ?? null;
  } catch {
    return null;
  }
}

function median(nums) {
  if (nums.length === 0) return null;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

/** Group rows by a key selector; return sorted [{ key, count, median }]. */
function aggregate(rows, keyFn) {
  const groups = new Map();
  for (const r of rows) {
    const key = keyFn(r);
    if (key === null || key === undefined || key === '') continue;
    const label = String(key);
    if (!groups.has(label)) groups.set(label, []);
    if (Number.isFinite(r.comp_mid)) groups.get(label).push(r.comp_mid);
  }
  return [...groups.entries()]
    .map(([key, mids]) => ({ key, count: mids.length, median: median(mids) }))
    .sort((a, b) => (b.median ?? 0) - (a.median ?? 0));
}

const PURSUE_DECISIONS = new Set(['Apply', 'Consider', 'Research first']);
const HIGH_FIT_SCORE = 4.0;

function isHighFit(r) {
  if (PURSUE_DECISIONS.has(r.final_decision)) return true;
  return Number.isFinite(r.existing_score) && r.existing_score >= HIGH_FIT_SCORE;
}

const usd = (n) => (n === null || n === undefined ? '—' : `$${Number(n).toLocaleString('en-US')}`);

function buildAnalysis(root) {
  const featuresPath = path.join(root, 'data', 'features.json');
  const raw = JSON.parse(fs.readFileSync(featuresPath, 'utf8'));
  const rows = (Array.isArray(raw) ? raw : raw.features ?? raw.records ?? []).map((r) => ({
    ...r,
    comp_mid: Number.isFinite(Number(r.comp_mid)) && r.comp_mid !== null ? Number(r.comp_mid) : NaN,
    comp_high: Number.isFinite(Number(r.comp_high)) && r.comp_high !== null ? Number(r.comp_high) : NaN,
    existing_score: Number(r.existing_score),
  }));
  const floor = readFloor(root);
  const withComp = rows.filter((r) => Number.isFinite(r.comp_mid));

  const byArchetype = aggregate(withComp, (r) => r.archetype);
  const byCompanyType = aggregate(withComp, (r) => r.company_type);
  const byPreferred = aggregate(withComp, (r) => (r.preferred_employer ? 'Preferred' : 'Other'));
  const byIcMgmt = aggregate(withComp, (r) => r.ic_vs_mgmt);

  // fit-yes / comp-no: high-fit role whose BEST-case comp (comp_high, or comp_mid
  // when high is absent) still cannot clear the floor.
  const fitYesCompNo = rows
    .filter(isHighFit)
    .map((r) => ({ ...r, ceiling: Number.isFinite(r.comp_high) ? r.comp_high : r.comp_mid }))
    .filter((r) => floor !== null && Number.isFinite(r.ceiling) && r.ceiling < floor)
    .sort((a, b) => (b.ceiling ?? 0) - (a.ceiling ?? 0));

  return {
    floor,
    total: rows.length,
    withCompCount: withComp.length,
    overallMedian: median(withComp.map((r) => r.comp_mid)),
    byArchetype,
    byCompanyType,
    byPreferred,
    byIcMgmt,
    fitYesCompNo,
  };
}

function mdTable(title, rows) {
  const lines = [`### ${title}`, '', '| Segment | Roles (with comp) | Median comp_mid |', '| --- | ---: | ---: |'];
  for (const r of rows) lines.push(`| ${r.key} | ${r.count} | ${usd(r.median)} |`);
  return lines.join('\n');
}

function renderMarkdown(a, dateStr) {
  const parts = [];
  parts.push(`# Compensation Market Analysis — ${dateStr}`);
  parts.push('');
  parts.push(`_Deterministic roll-up of \`data/features.json\` (${a.total} scored roles, ${a.withCompCount} with posted pay; unposted pay is left out, never estimated). Zero-LLM; regenerate with \`node comp-report.mjs\`._`);
  parts.push('');
  parts.push('## Headline');
  parts.push('');
  parts.push(`- **Profile comp floor:** ${usd(a.floor)} TC (from \`config/profile.yml\` → \`compensation.minimum\`).`);
  parts.push(`- **Market median (comp_mid across all scored roles):** ${usd(a.overallMedian)}.`);
  parts.push(`- **High-fit but under-floor (fit-yes / comp-no):** ${a.fitYesCompNo.length} role${a.fitYesCompNo.length === 1 ? '' : 's'} — roles worth pursuing on fit whose best-case comp still cannot clear ${usd(a.floor)}.`);
  parts.push('');
  parts.push('## Comp by segment');
  parts.push('');
  parts.push(mdTable('By archetype', a.byArchetype));
  parts.push('');
  parts.push(mdTable('By company type', a.byCompanyType));
  parts.push('');
  parts.push(mdTable('By preferred employer', a.byPreferred));
  parts.push('');
  parts.push(mdTable('By IC vs management', a.byIcMgmt));
  parts.push('');
  parts.push('## Fit-yes / comp-no watchlist');
  parts.push('');
  if (a.fitYesCompNo.length === 0) {
    parts.push(`_None — every high-fit role clears the ${usd(a.floor)} floor on best-case comp._`);
  } else {
    parts.push(`These roles score as high-fit (decision in Apply/Consider/Research first, or score ≥ ${HIGH_FIT_SCORE}) yet their best-case comp is below ${usd(a.floor)}. Pursue only with a comp conversation up front.`);
    parts.push('');
    parts.push('| # | Company | Role | Decision | Score | comp_mid | comp_high |');
    parts.push('| --- | --- | --- | --- | ---: | ---: | ---: |');
    for (const r of a.fitYesCompNo) {
      parts.push(`| ${r.report_num ?? ''} | ${r.company ?? ''} | ${(r.role ?? '').replace(/\|/g, '/')} | ${r.final_decision ?? '—'} | ${Number.isFinite(r.existing_score) ? r.existing_score : '—'} | ${usd(Number.isFinite(r.comp_mid) ? r.comp_mid : null)} | ${usd(Number.isFinite(r.comp_high) ? r.comp_high : null)} |`);
    }
  }
  parts.push('');
  return parts.join('\n');
}

function printSummary(a) {
  const line = (s) => process.stdout.write(s + '\n');
  line('');
  line('Compensation Market Analysis');
  line('============================');
  line(`Floor (profile minimum):   ${usd(a.floor)} TC`);
  line(`Scored roles:              ${a.total} (${a.withCompCount} with posted pay)`);
  line(`Market median comp_mid:    ${usd(a.overallMedian)}`);
  line('');
  line('Top archetypes by median comp:');
  for (const r of a.byArchetype.slice(0, 5)) line(`  ${usd(r.median).padStart(10)}  (n=${r.count})  ${r.key}`);
  line('');
  line('By company type:');
  for (const r of a.byCompanyType) line(`  ${usd(r.median).padStart(10)}  (n=${r.count})  ${r.key}`);
  line('');
  line('By IC vs management:');
  for (const r of a.byIcMgmt) line(`  ${usd(r.median).padStart(10)}  (n=${r.count})  ${r.key}`);
  line('');
  line(`Fit-yes / comp-no roles (high-fit, best-case comp under ${usd(a.floor)}): ${a.fitYesCompNo.length}`);
  for (const r of a.fitYesCompNo.slice(0, 10)) {
    line(`  #${r.report_num ?? '?'} ${r.company ?? ''} — ${r.role ?? ''} [${r.final_decision ?? '—'}, score ${Number.isFinite(r.existing_score) ? r.existing_score : '—'}, ceiling ${usd(Number.isFinite(r.comp_high) ? r.comp_high : r.comp_mid)}]`);
  }
  line('');
}

function main() {
  const root = getCareerOpsRoot();
  const jsonOnly = process.argv.slice(2).includes('--json');
  let a;
  try {
    a = buildAnalysis(root);
  } catch (err) {
    process.stderr.write(`comp-report: could not build analysis — ${err.message}\n`);
    process.exit(1);
  }

  if (jsonOnly) {
    process.stdout.write(JSON.stringify(a, null, 2) + '\n');
    return;
  }

  const dateStr = new Date().toISOString().slice(0, 10);
  const docsDir = path.join(root, 'documents');
  const outPath = path.join(docsDir, `comp-market-analysis-${dateStr}.md`);
  try {
    fs.mkdirSync(docsDir, { recursive: true });
    fs.writeFileSync(outPath, renderMarkdown(a, dateStr), 'utf8');
  } catch (err) {
    process.stderr.write(`comp-report: could not write ${outPath} — ${err.message}\n`);
    process.exit(1);
  }

  printSummary(a);
  process.stdout.write(`Wrote ${path.relative(root, outPath)}\n`);
}

main();
