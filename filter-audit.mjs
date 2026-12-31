#!/usr/bin/env node

/**
 * filter-audit.mjs — what your title_filter is actually doing.
 *
 * Zero-LLM, read-only. The keyword layer decides the fate of ~78% of everything
 * scanned (measured: 8,289 found → 6,499 rejected on title alone) and reports
 * nothing about how. scan.mjs already computes which keywords matched a title —
 * matchedTitleKeywords() — but only to scope content_filter, and throws the
 * answer away 8,000 times per scan. This replays it over the offers that
 * passed the title filter, so the filter can be tuned from evidence instead of
 * guesswork.
 *
 * Three questions, two of which it answers:
 *
 *   1. Which keywords earn their keep?  — replayed over scan-history.tsv
 *   2. Which generate noise?           — joined against evaluated scores
 *   3. What am I missing?              — not here. The rejected titles are now
 *                                        in scan-history.tsv as skipped_title
 *                                        (#2695); a near-miss report over them
 *                                        is a separate tool.
 *
 * The metric that matters is `unique`, not `hits`: how many offers a keyword is
 * the ONLY one to catch. A keyword with 200 hits and 0 unique can be deleted
 * without losing a single posting; one with 3 hits and 3 unique is the only
 * reason those three were ever seen.
 *
 * Usage:
 *   node filter-audit.mjs             JSON
 *   node filter-audit.mjs --summary   human-readable
 */

import { existsSync, readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { loadYaml } from './lib/yaml-document.mjs';
import { matchedTitleKeywords, seenJobKey, PORTALS_PATH, SCAN_HISTORY_PATH } from './scan.mjs';
import { AND_SEPARATOR, foldTitle, spacedSpelling } from './title-keywords.mjs';
import { normalizeCompanyName, hasConflictingCjkLegalForm } from './invite-match.mjs';
import { parseScanHistoryLine } from './lib/scan-history-columns.mjs';
import { parseScore, unwrapReportUrlToken } from './tracker-parse.mjs';
import { getCareerOpsRoot } from './path-resolver.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { validateFlags } from './lib/cli-flags.mjs';

const REPORTS_DIR = join(getCareerOpsRoot(), 'reports');

const KNOWN_FLAGS = ['--summary', '--help', '-h'];
const USAGE = `filter-audit.mjs — what your title_filter is actually doing

  node filter-audit.mjs             JSON
  node filter-audit.mjs --summary   human-readable

Answers "which keywords earn their keep" and "which generate noise" by
replaying the matcher over the offers in data/scan-history.tsv that passed the
title filter.

"What am I missing" is not answered here. The titles the filter rejected are
recorded as skipped_title rows (#2695) and are left out of this replay, since
by definition they match no positive keyword.`;

/**
 * The offers that passed the title filter, one per posting.
 *
 * `skipped_title` rows are left out: they matched no positive keyword by
 * definition, so replaying them would only inflate `unmatchedRows`, which is
 * meant to say the filter changed since a row was recorded. Every other status
 * was decided after the title cut. A posting can carry several rows (one per
 * status), so rows are deduped on the scanner's own URL key.
 *
 * A three-cell row (url / date / title, no header) is still read. No release is
 * known to have written that layout (#6707), but read by the current column
 * order its title would land in `portal`, so a three-cell row takes its title
 * from there and has no company or status.
 *
 * `stats.titleRejected` counts the postings with a `skipped_title` row, deduped
 * on the same key, so a caller can tell a scan whose title filter rejected
 * every title from no scan at all.
 */
export function readHistory(tsv, stats = {}) {
  stats.titleRejected = 0;
  const lines = String(tsv ?? '').replace(/^\uFEFF/, '').split('\n');
  if (lines[0]?.startsWith('url\t')) lines.shift();
  const seen = new Set();
  const rejected = new Set();
  const rows = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    const parsed = parseScanHistoryLine(line);
    const legacy = line.split('\t').length === 3;
    const { url } = parsed;
    const title = legacy ? parsed.portal : parsed.title;
    const company = legacy ? '' : parsed.company;
    const status = legacy ? '' : parsed.status;
    const key = url ? seenJobKey(url) : `title:${title}`;
    if (status === 'skipped_title') {
      rejected.add(key);
      stats.titleRejected = rejected.size;
      continue;
    }
    if (!title) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({ url, title, company });
  }
  return rows;
}

/** Leading report number of `041-acme-2026-01-07.md`, or -1. */
function reportNumber(name) {
  const m = String(name).match(/^(\d+)-/);
  return m ? Number(m[1]) : -1;
}

/**
 * URL → score, from the evaluation reports. Lets a keyword be judged on the
 * quality of what it admits, not just the quantity.
 *
 * A posting evaluated twice has two reports. The highest report number wins,
 * since that is the latest evaluation; reports are read in that order rather
 * than directory order, so the result is the same on every filesystem.
 *
 * @param {{name: string, text: string}[]} reports
 */
export function readScoresByUrl(reports) {
  const map = new Map();
  const ordered = [...reports].sort((a, b) => reportNumber(a.name) - reportNumber(b.name) || a.name.localeCompare(b.name));
  for (const { text } of ordered) {
    const u = text.match(/\*\*URL:\*\*[ \t]*(\S+)/);
    const s = text.match(/\*\*Score:\*\*[ \t]*([^\n]+)/);
    if (!u || !s) continue;
    const score = parseScore(s[1]);
    if (score > 0) map.set(seenJobKey(unwrapReportUrlToken(u[1])), score);
  }
  return map;
}

// Keywords with one key are one keyword: they differ only in case, accents,
// spacing, or a hyphen the title filter also reads as a space.
const keywordKey = (keyword) => spacedSpelling(foldTitle(keyword).trim());

// Whether `kept` matches every title that `other`, a spelling with the same key,
// matches. A written space matches a hyphen anywhere, but a written hyphen
// matches a space only at a word start, so `kept` falls short where it has the
// hyphen and `other` the space. `word:` and `stem:` terms always match at a word
// start.
function coversSpelling(kept, other) {
  const terms = (keyword) => foldTitle(keyword).trim().split(AND_SEPARATOR);
  const otherTerms = terms(other);
  return terms(kept).every((term, i) => /^(?:word|stem):/.test(term)
    || !term.split('').some((char, at) => char === '-' && otherTerms[i][at] === ' '));
}

const usableKeywords = (list) => (Array.isArray(list) ? list : [])
  .filter((k) => typeof k === 'string' && k.trim());

// matchedTitleKeywords returns one hit per entry, so a duplicate ("AI" twice, or
// "AI" and "ai") gave one title two hits, zeroed `unique` for both and called a
// load-bearing keyword redundant. The first spelling is kept; the rest are
// reported. A fully spaced spelling replaces a hyphenated one kept before it:
// it matches everything the hyphenated one does, but not the other way round
// ("commerce platform" matches "Ecommerce Platform", "commerce-platform" does
// not), so deleting the reported one loses no job (#10586). Of two spellings
// that each keep a hyphen ("go-to market", "go to-market"), either may match a
// title the other misses when the match starts mid-word. So every spelling is
// replayed, and `keptByKey` names the one its hits count under.
function dedupePositives(list) {
  const byKey = new Map();
  const duplicates = [];
  for (const k of usableKeywords(list)) {
    const key = keywordKey(k);
    const isSpaced = (keyword) => foldTitle(keyword).trim() === key;
    const kept = byKey.get(key);
    if (kept === undefined) byKey.set(key, k);
    else if (isSpaced(k) && !isSpaced(kept)) {
      duplicates.push(kept);
      byKey.set(key, k);
    } else duplicates.push(k);
  }
  return { positives: [...byKey.values()], duplicates, keptByKey: byKey };
}

const newStat = (keyword) => ({ keyword, hits: 0, unique: 0, scored: 0, scoreSum: 0, examples: [] });

/**
 * The tracked_companies entries with their own title_filter.positive (#7244),
 * keyed by normalized company name. An entry without a usable positive list
 * keeps the global positives, so it is left out. Entries that normalize to one
 * name pool their keywords. A row is matched to its entry by `company`, which a
 * provider fills with the entry's name; job_boards entries are not covered, as
 * an aggregator records each posting's own employer.
 *
 * @returns {Map<string, {company: string, positive: string[]}>}
 */
export function companyTitleFilters(cfg) {
  const byCompany = new Map();
  const entries = Array.isArray(cfg?.tracked_companies) ? cfg.tracked_companies : [];
  for (const entry of entries) {
    const own = entry?.title_filter;
    if (!own || typeof own !== 'object' || Array.isArray(own)) continue;
    const positives = usableKeywords(own.positive);
    const key = normalizeCompanyName(entry.name);
    if (!positives.length || !key) continue;
    const prior = byCompany.get(key);
    if (prior) {
      prior.positive.push(...positives);
      prior.names.push(String(entry.name));
      prior.contribs.push({ name: String(entry.name), positive: [...positives] });
    } else byCompany.set(key, {
      company: String(entry.name),
      names: [String(entry.name)],
      positive: [...positives],
      contribs: [{ name: String(entry.name), positive: [...positives] }],
    });
  }
  return byCompany;
}

export function audit(titleFilter, history, scoresByUrl, companyFilters = new Map(), { titleRejected = 0 } = {}) {
  const { positives, duplicates, keptByKey } = dedupePositives(titleFilter?.positive);
  const filter = { ...titleFilter, positive: usableKeywords(titleFilter?.positive) };

  const stats = new Map(positives.map((k) => [k, newStat(k)]));
  // A company's own filter replaces the global one: its rows are replayed against it.
  const scopes = new Map();
  for (const [key, { company, names, positive, contribs }] of companyFilters) {
    const own = dedupePositives(positive);
    // Keyword provenance is kept per contributing entry: the pooled key
    // merges a KK with a GK, and a row must only ever be replayed against
    // the entries whose explicit form does not conflict with it.
    scopes.set(key, {
      filter: { positive },
      contribs: contribs ?? [{ name: names?.[0] ?? company, positive }],
      keptByKey: own.keptByKey,
      stats: new Map(own.positives.map((k) => [k, { company, ...newStat(k) }])),
    });
  }
  const companyKeys = new Map();
  const companyKey = (name) => {
    if (!companyKeys.has(name)) companyKeys.set(name, normalizeCompanyName(name));
    return companyKeys.get(name);
  };
  let unmatched = 0;

  for (const row of history) {
    const scopeFor = scopes.size && row.company ? scopes.get(companyKey(row.company)) : undefined;
    // normalizeCompanyName strips CJK legal forms, so the key alone merges a
    // KK with a GK: only the entries compatible with the row's explicit form
    // contribute keywords (a bare entry or row matches either side), and the
    // other entity's keywords never reach it.
    const compatible = scopeFor
      ? scopeFor.contribs.filter((c) => !hasConflictingCjkLegalForm(row.company, c.name))
      : [];
    const scope = compatible.length > 0 ? scopeFor : undefined;
    const rowFilter = !scope ? filter
      : compatible.length === scope.contribs.length ? scope.filter
      : { positive: [...new Set(compatible.flatMap((c) => c.positive))] };
    const kept = scope ? scope.keptByKey : keptByKey;
    const hit = [...new Set(matchedTitleKeywords(row.title, rowFilter).map((k) => kept.get(keywordKey(k))))];
    if (hit.length === 0) {
      // Present in history but matched nothing: the filter changed since this
      // row was recorded. Worth surfacing rather than silently dropping.
      unmatched++;
      continue;
    }
    const score = row.url ? scoresByUrl.get(seenJobKey(row.url)) : undefined;
    for (const k of hit) {
      const s = (scope ? scope.stats : stats).get(k);
      if (!s) continue;
      s.hits++;
      if (hit.length === 1) s.unique++;
      if (typeof score === 'number') { s.scored++; s.scoreSum += score; }
      if (s.examples.length < 3) s.examples.push(row.title);
    }
  }

  const finish = (map) => [...map.values()].map((s) => ({
    ...s,
    avgScore: s.scored ? Number((s.scoreSum / s.scored).toFixed(2)) : null,
  })).sort((a, b) => b.unique - a.unique || b.hits - a.hits || a.keyword.localeCompare(b.keyword));
  const rows = finish(stats);
  const companyRows = [...scopes.values()].flatMap((scope) => finish(scope.stats))
    .sort((a, b) => b.unique - a.unique || b.hits - a.hits || a.company.localeCompare(b.company) || a.keyword.localeCompare(b.keyword));

  return {
    offers: history.length,
    titleRejected,
    keywords: positives.length,
    duplicates,
    unmatchedRows: unmatched,
    // With no scan data at all there is no evidence either way: every keyword
    // has zero hits because nothing was scanned yet, not because it is too
    // narrow. A history of only skipped_title rows is evidence: every scanned
    // title was checked and none matched, so those keywords stay dead.
    dead: (history.length || titleRejected) ? rows.filter((r) => r.hits === 0).map((r) => r.keyword) : [],
    // Carries its weight only through other keywords: deleting it loses nothing.
    redundant: rows.filter((r) => r.hits > 0 && r.unique === 0).map((r) => r.keyword),
    // Admits a lot, and what it admits scores badly. The cost is real: every one
    // of these is a candidate someone might pay to evaluate.
    noisy: rows.filter((r) => r.hits >= 5 && r.avgScore !== null && r.avgScore < 2.5),
    rows,
    // Keywords of a company's own title_filter, with that company's rows.
    companyRows,
  };
}

function printSummary(result) {
  console.log('TITLE FILTER AUDIT');
  console.log(`${result.keywords} keywords replayed over ${result.offers} offers that passed the title filter`);
  if (result.unmatchedRows) console.log(`${result.unmatchedRows} historical rows match no current keyword (filter changed since)`);
  console.log('');

  if (result.duplicates.length) {
    console.log(`  DUPLICATE (${result.duplicates.length}) — the same keyword listed again; audited once:`);
    console.log(`    ${result.duplicates.join(', ')}`);
    const keptByKey = new Map(result.rows.map((r) => [keywordKey(r.keyword), r.keyword]));
    const uncovered = result.duplicates.filter((k) => !coversSpelling(keptByKey.get(keywordKey(k)), k));
    if (uncovered.length) {
      console.log('    Some can match titles the kept one misses. Before deleting any, add the spelling that covers both:');
      console.log(`      ${[...new Set(uncovered.map(keywordKey))].join(', ')}`);
    }
    console.log('');
  }
  if (result.offers === 0 && result.titleRejected) {
    console.log(result.titleRejected === 1
      ? '  The title filter rejected the one title in the scan history.\n'
      : `  The title filter rejected all ${result.titleRejected} titles in the scan history.\n`);
  } else if (result.offers === 0) {
    console.log('  No offer in the scan history has passed the title filter yet, so no keyword can be judged.');
    console.log('  Run a scan first, then audit again.');
    return;
  }
  if (result.dead.length) {
    console.log(`  NEVER MATCHED (${result.dead.length}) — too narrow, misspelled, or the market does not use the word:`);
    console.log(`    ${result.dead.join(', ')}\n`);
  }
  // No offer passed the filter, so every section below would be a heading
  // with nothing under it.
  if (result.offers === 0) return;
  if (result.noisy.length) {
    console.log('  NOISY — admits volume, and what it admits scores badly:');
    for (const r of result.noisy) {
      console.log(`    ${r.keyword}  ${r.hits} hits · ${r.unique} unique · avg ${r.avgScore}/5`);
      if (r.examples[0]) console.log(`      e.g. "${r.examples[0]}"`);
    }
    console.log('');
  }
  if (result.redundant.length) {
    console.log(`  REDUNDANT (${result.redundant.length}) — every match also caught by another keyword; deleting loses nothing:`);
    console.log(`    ${result.redundant.join(', ')}\n`);
  }

  const carrying = result.rows.filter((r) => r.unique > 0).slice(0, 12);
  console.log('  CARRYING THE SEARCH — offers only this keyword catches:');
  for (const r of carrying) {
    console.log(`    ${String(r.unique).padStart(4)} unique  ${String(r.hits).padStart(4)} hits  ${r.avgScore !== null ? `avg ${r.avgScore}` : '  —  '}  ${r.keyword}`);
  }
  if (result.companyRows.length) {
    console.log('\n  COMPANY-LEVEL KEYWORDS — a company\'s own title_filter replaces the global one for its offers:');
    for (const r of result.companyRows.filter((x) => x.hits > 0).slice(0, 12)) {
      console.log(`    ${String(r.unique).padStart(4)} unique  ${String(r.hits).padStart(4)} hits  ${r.avgScore !== null ? `avg ${r.avgScore}` : '  —  '}  ${r.company}  ${r.keyword}`);
    }
  }
  console.log('\n  `unique` is the number to tune on. A keyword with hits but no unique can go;');
  console.log('  one with few hits and all of them unique is the only reason those were seen.');
}

function main() {
  const args = process.argv.slice(2);
  validateFlags(args, KNOWN_FLAGS, USAGE);

  if (!existsSync(PORTALS_PATH)) {
    console.error(`Error: portals.yml not found at ${PORTALS_PATH}. Run onboarding first - the audit reads its title_filter.`);
    process.exit(1);
  }
  const cfg = loadYaml(readFileSync(PORTALS_PATH, 'utf-8')) || {};
  const historyStats = { titleRejected: 0 };
  const history = existsSync(SCAN_HISTORY_PATH) ? readHistory(readFileSync(SCAN_HISTORY_PATH, 'utf-8'), historyStats) : [];
  const reports = existsSync(REPORTS_DIR)
    ? readdirSync(REPORTS_DIR)
      .filter((f) => f.endsWith('.md') && !f.includes('RESERVED'))
      .map((name) => ({ name, text: readFileSync(join(REPORTS_DIR, name), 'utf-8') }))
    : [];
  const result = audit(cfg.title_filter, history, readScoresByUrl(reports), companyTitleFilters(cfg), historyStats);

  if (args.includes('--summary')) printSummary(result);
  else console.log(JSON.stringify(result, null, 2));
}

if (isMainModule(import.meta.url)) main();
