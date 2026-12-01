#!/usr/bin/env node
// @ts-check
/**
 * cv-metrics.mjs — refresh the public numbers quoted in cv.md (GitHub stars,
 * package downloads, image pulls) before a CV is sent, rounded down.
 *
 * A CV that says "300+ GitHub stars" was true on the day it was written. A
 * candidate who keeps cv.md for a year either sends a number that has grown
 * stale, or looks every number up by hand before each application. The fact
 * gate cannot help: it checks the CV against cv.md, not cv.md against the world.
 *
 * Opt-in per number. A number is refreshed only when the same line carries a
 * marker naming its source, right after it:
 *
 *   - Built a CSV parser on npm, 12,000+ downloads a year <!-- metric: npm-downloads-year fast-csv-lite -->
 *
 * The marker refers to the LAST number before it on that line. Sources (no key,
 * no account):
 *
 *   github-stars        owner/repo     stars (api.github.com; GITHUB_TOKEN is sent when set)
 *   npm-downloads-year  package        downloads in the last 365 days (api.npmjs.org)
 *   pypi-downloads-month package       downloads in the last 30 days (pypistats.org)
 *   crates-downloads    crate          all-time downloads (crates.io)
 *   docker-pulls        namespace/repo all-time pulls (hub.docker.com; `library/x` for official images)
 *
 * The new number is ROUNDED DOWN to two significant figures (1,234 -> 1,200)
 * and keeps the old one's style: thousands separators, a k/M suffix, a trailing
 * "+". A value under one unit of the suffix is written plain (850,000 under
 * "2M+" is "850,000+"). A refreshed number never claims more than the source
 * shows; one whose source failed keeps its old value and is reported.
 *
 *   node cv-metrics.mjs [--cv <path>]           # show what would change (default)
 *   node cv-metrics.mjs --write [--cv <path>]   # write the refreshed numbers into cv.md
 *   node cv-metrics.mjs --json                  # machine-readable result
 *
 * No marker in cv.md means no network call at all. A source that fails leaves
 * its number untouched and the run exits 1; every other number is still
 * refreshed, and the failed source is asked again for the next number that
 * names it.
 * Only the number is changed; the marker and the rest of the line stay as written.
 */

import { existsSync, readFileSync } from 'fs';
import { getCareerOpsRoot } from './path-resolver.mjs';
import { writeFileAtomic } from './tracker-utils.mjs';
import { flagValue, validateFlags } from './lib/cli-flags.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { join } from 'path';

const KNOWN_FLAGS = ['--cv', '--write', '--json', '--help', '-h'];
const VALUE_FLAGS = ['--cv'];
const USAGE = `Usage:
  node cv-metrics.mjs [--cv <path>]           # show what would change in cv.md
  node cv-metrics.mjs --write [--cv <path>]   # write the refreshed numbers
  node cv-metrics.mjs --json                  # machine-readable

Refreshes numbers in cv.md marked with <!-- metric: <source> <id> -->,
rounded down. Sources: ${'github-stars, npm-downloads-year, pypi-downloads-month, crates-downloads, docker-pulls'}.`;

const USER_AGENT = 'career-ops-cv-metrics (+https://github.com/career-ops-hq/career-ops)';
const TIMEOUT_MS = 20_000;

const MARKER = /<!--\s*metric:([\s\S]*?)-->/g;
// A number as people write it on a CV: 1,200 / 1200 / 1.2k / 3M, with an optional "+".
const NUMBER = /(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)(\s?[kKmM](?![a-zA-Z]))?(\+)?/g;

const ID_SHAPES = {
  'github-stars': /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/,
  'npm-downloads-year': /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/,
  'pypi-downloads-month': /^[A-Za-z0-9._-]+$/,
  'crates-downloads': /^[A-Za-z0-9_-]+$/,
  'docker-pulls': /^[a-z0-9._-]+\/[a-z0-9._-]+$/,
};
export const SOURCES = Object.freeze(Object.keys(ID_SHAPES));

async function getJson(url, headers = {}) {
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
  return res.json();
}

function count(value, what) {
  if (!Number.isInteger(value) || value < 0) throw new Error(`no ${what} in the answer`);
  return value;
}

/** Live value for one source. Throws when the source does not give a count. */
export async function fetchMetric(source, id) {
  const enc = encodeURIComponent;
  switch (source) {
    case 'github-stars': {
      const token = process.env.GITHUB_TOKEN;
      const data = await getJson(`https://api.github.com/repos/${id}`, token ? { Authorization: `Bearer ${token}` } : {});
      return count(data?.stargazers_count, 'stargazers_count');
    }
    case 'npm-downloads-year': {
      const data = await getJson(`https://api.npmjs.org/downloads/point/last-year/${id.startsWith('@') ? `@${enc(id.slice(1))}` : enc(id)}`);
      return count(data?.downloads, 'downloads');
    }
    case 'pypi-downloads-month': {
      const data = await getJson(`https://pypistats.org/api/packages/${enc(id.toLowerCase())}/recent`);
      return count(data?.data?.last_month, 'last_month');
    }
    case 'crates-downloads': {
      const data = await getJson(`https://crates.io/api/v1/crates/${enc(id)}`);
      return count(data?.crate?.downloads, 'crate.downloads');
    }
    case 'docker-pulls': {
      const [ns, repo] = id.split('/');
      const data = await getJson(`https://hub.docker.com/v2/repositories/${enc(ns)}/${enc(repo)}/`);
      return count(data?.pull_count, 'pull_count');
    }
    default:
      throw new Error(`unknown source "${source}"`);
  }
}

/** Round down to two significant figures: 1,234 -> 1,200; 85,636 -> 85,000; 47 -> 47. */
export function roundDown(value) {
  if (value < 100) return Math.floor(value);
  const step = 10 ** (Math.floor(Math.log10(value)) - 1);
  return Math.floor(value / step) * step;
}

/**
 * Write `value` (already rounded down) in the style of `old`, never rounding up.
 *
 * @param {number} value
 * @param {{ digits:string, suffix:string, plus:string }} old
 */
export function formatLike(value, { digits, suffix, plus }) {
  let unit = suffix.trim().toLowerCase();
  // 1,000k and up reads as millions: "13000k" becomes "13M", same spacing and case.
  if (unit === 'k' && value >= 1e6) {
    unit = 'm';
    suffix = suffix.replace(/k/i, 'M');
  }
  let text;
  // Precision comes from the rounded value, not the old text: 1,900,000 under
  // "2M+" is "1.9M+", never "1M+". From one unit up, two significant figures
  // need one decimal at most, floored, so it never rounds up. A value under one
  // unit (850,000 under "2M", 900 under "2k") is written plain, so it keeps both
  // its figures: "0.8M" would understate it, and "2M" overstate it.
  const unitSize = unit === 'k' ? 1e3 : unit === 'm' ? 1e6 : 0;
  if (unitSize && value >= unitSize) {
    const scaled = Math.floor((value / unitSize) * 10) / 10;
    text = Number.isInteger(scaled) || scaled >= 100 ? String(Math.floor(scaled)) : scaled.toFixed(1);
  } else if (unitSize) {
    suffix = '';
    text = value >= 10_000 ? value.toLocaleString('en-US') : String(value);
  } else if (digits.includes(',') || (value >= 10_000 && !/^\d{5,}$/.test(digits))) {
    text = value.toLocaleString('en-US');
  } else {
    text = String(value);
  }
  return `${text}${suffix}${plus}`;
}

/**
 * Every marked number in the text.
 *
 * @param {string} text
 * @returns {Array<{ line:number, source:string, id:string, index:number, old:string, parts:{digits:string,suffix:string,plus:string}, problem?:string }>}
 */
export function findMarkedNumbers(text) {
  const found = [];
  const lines = text.split('\n');
  let offset = 0;
  lines.forEach((lineText, i) => {
    for (const m of lineText.matchAll(MARKER)) {
      const words = m[1].trim().split(/\s+/).filter(Boolean);
      const [source = '', id = ''] = words;
      const before = lineText.slice(0, m.index);
      // Numbers inside an earlier marker on the same line are not candidates.
      const visible = before.replace(/<!--[\s\S]*?-->/g, (c) => ' '.repeat(c.length));
      const numbers = [...visible.matchAll(NUMBER)];
      const last = numbers.at(-1);
      const entry = { line: i + 1, source, id, index: -1, old: '', parts: { digits: '', suffix: '', plus: '' } };
      if (words.length !== 2) entry.problem = `a marker is <!-- metric: <source> <id> -->, not "${m[0]}"`;
      else if (!Object.hasOwn(ID_SHAPES, source)) entry.problem = `unknown source "${source}" (known: ${SOURCES.join(', ')})`;
      else if (!ID_SHAPES[source].test(id)) entry.problem = `"${id}" is not a valid id for ${source}`;
      else if (!last) entry.problem = 'no number before the marker on this line';
      if (last) {
        entry.index = offset + /** @type {number} */ (last.index);
        entry.old = last[0];
        entry.parts = { digits: last[1], suffix: last[2] ?? '', plus: last[3] ?? '' };
      }
      found.push(entry);
    }
    offset += lineText.length + 1;
  });
  return found;
}

/**
 * Refresh every marked number. Never throws for a failed source: it is reported
 * and its number kept.
 *
 * Each number is fetched for once and has one outcome, shared by every marker
 * on it, so the results always describe the text that comes back. A source and
 * id that answered is not asked again; one that failed is retried for the next
 * number that names it, and every other number is refreshed regardless.
 *
 * @param {string} text
 * @param {{ fetcher?: (source:string, id:string) => Promise<number> }} [opts]
 */
export async function refreshMetrics(text, { fetcher = fetchMetric } = {}) {
  const items = findMarkedNumbers(text);
  const results = items.map((item) => ({
    line: item.line, source: item.source, id: item.id, old: item.old, live: null, new: null,
    status: item.problem ? 'error' : 'unchanged', error: item.problem ?? null,
  }));
  // The markers on each number, in the order the numbers appear.
  const bySpan = new Map();
  items.forEach((item, i) => {
    if (item.index < 0) return;
    if (!bySpan.has(item.index)) bySpan.set(item.index, []);
    bySpan.get(item.index).push(i);
  });
  const answered = new Map();
  for (const indexes of bySpan.values()) {
    // A malformed marker on a number leaves the number alone: it may have been
    // meant for another source.
    if (indexes.some((i) => items[i].problem)) {
      for (const i of indexes) {
        if (!items[i].problem) Object.assign(results[i], { status: 'error', error: `another marker on ${items[i].old} is not valid; fix it first` });
      }
      continue;
    }
    // The same source and id twice is applied once; two different ones disagree
    // about what the number is, so neither is.
    const keys = new Set(indexes.map((i) => `${items[i].source} ${items[i].id}`));
    if (keys.size > 1) {
      for (const i of indexes) {
        Object.assign(results[i], { status: 'error', error: `the number ${items[i].old} has markers for ${[...keys].join(' and ')}; keep one` });
      }
      continue;
    }
    const item = items[indexes[0]];
    const [key] = keys;
    const outcome = { live: null, new: null, status: 'unchanged', error: null };
    try {
      if (!answered.has(key)) answered.set(key, await fetcher(item.source, item.id));
      outcome.live = answered.get(key);
      outcome.new = formatLike(roundDown(outcome.live), item.parts);
      if (outcome.new !== item.old) outcome.status = parseLoose(outcome.new) < parseLoose(item.old) ? 'lower' : 'higher';
    } catch (e) {
      Object.assign(outcome, { live: null, new: null, status: 'error', error: e instanceof Error ? e.message : String(e) });
    }
    for (const i of indexes) Object.assign(results[i], outcome);
  }
  // Apply from the end so earlier indexes stay valid, each number once.
  let updated = text;
  [...bySpan.entries()]
    .map(([index, indexes]) => ({ index, item: items[indexes[0]], r: results[indexes[0]] }))
    .filter(({ r }) => r.status === 'higher' || r.status === 'lower')
    .sort((a, b) => b.index - a.index)
    .forEach(({ item, r }) => {
      updated = updated.slice(0, item.index) + r.new + updated.slice(item.index + item.old.length);
    });
  return { results, text: updated };
}

/** "1.2k+" -> 1200, "12,000" -> 12000; only to tell higher from lower. */
function parseLoose(s) {
  const m = /^([\d,.]+)\s?([kKmM])?/.exec(s);
  if (!m) return NaN;
  const n = Number(m[1].replace(/,/g, ''));
  const unit = (m[2] ?? '').toLowerCase();
  return n * (unit === 'k' ? 1e3 : unit === 'm' ? 1e6 : 1);
}

export async function main(args = process.argv.slice(2), { fetcher = fetchMetric } = {}) {
  validateFlags(args, KNOWN_FLAGS, USAGE, { valueFlags: VALUE_FLAGS, requireOperand: true, usageExitCode: 2 });
  const cvPath = flagValue(args, '--cv') ?? join(getCareerOpsRoot(), 'cv.md');
  if (!existsSync(cvPath)) {
    console.error(`cv-metrics: no cv.md at ${cvPath}`);
    return 1;
  }
  const text = readFileSync(cvPath, 'utf-8');
  const { results, text: updated } = await refreshMetrics(text, { fetcher });
  const changed = results.filter((r) => r.status === 'higher' || r.status === 'lower');
  const failed = results.filter((r) => r.status === 'error');
  const write = args.includes('--write');
  if (write && changed.length) {
    // The refresh waits on the network. If cv.md was saved in the meantime, the
    // refreshed text would undo that edit: keep the user's file and say so.
    if (readFileSync(cvPath, 'utf-8') !== text) {
      console.error(`cv-metrics: ${cvPath} changed while the numbers were being fetched; nothing was written. Run it again.`);
      return 1;
    }
    writeFileAtomic(cvPath, updated);
  }

  if (args.includes('--json')) {
    console.log(JSON.stringify({ cv: cvPath, written: write && changed.length > 0, results }, null, 2));
  } else if (results.length === 0) {
    console.log('No <!-- metric: ... --> markers in cv.md; nothing to refresh.');
  } else {
    for (const r of results) {
      const where = `line ${r.line}, ${r.source} ${r.id}`;
      if (r.status === 'error') console.log(`  ✗ ${where}: ${r.error} (kept ${r.old || 'as is'})`);
      else if (r.status === 'unchanged') console.log(`  = ${where}: ${r.old} (live ${r.live})`);
      else console.log(`  ${r.status === 'lower' ? '↓' : '↑'} ${where}: ${r.old} -> ${r.new} (live ${r.live})`);
    }
    if (changed.length && !write) console.log(`\n${changed.length} number(s) would change. Run again with --write to update cv.md.`);
    if (changed.length && write) console.log(`\nUpdated ${changed.length} number(s) in ${cvPath}.`);
  }
  return failed.length ? 1 : 0;
}

if (isMainModule(import.meta.url)) {
  process.exitCode = await main();
}
