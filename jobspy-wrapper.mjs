#!/usr/bin/env node

/**
 * jobspy-wrapper.mjs — India job scanner via JobSpy (Python)
 *
 * Wraps the `jobspy` Python CLI (https://github.com/Bunsly/JobSpy) to surface
 * postings from Naukri, Foundit, Shine, and Indeed (India).
 *
 * Prerequisites:
 *   pip install python-jobspy
 *
 * Usage:
 *   node jobspy-wrapper.mjs
 *   node jobspy-wrapper.mjs --dry-run
 *   node jobspy-wrapper.mjs --since 7          # override days window (default: 3)
 *   node jobspy-wrapper.mjs --site naukri,indeed  # comma-separated site subset
 *   node jobspy-wrapper.mjs --query "backend engineer"  # override search query
 *   node jobspy-wrapper.mjs --location "Bengaluru"      # override location string
 *   node jobspy-wrapper.mjs --results 50       # max results per site (default: 30)
 *   node jobspy-wrapper.mjs --help
 *
 * The script reads title_filter / location_filter from portals.yml and feeds
 * every matching, non-duplicate offer into data/pipeline.md and
 * data/scan-history.tsv via the shared helpers in scan.mjs.
 *
 * Offer shape emitted (canonical Job + source field):
 *   { title, url, company, location, postedAt?, description?, salary?, source }
 *
 * DO NOT modify scan.mjs, scan-ats-full.mjs, or portals.yml — wire this in
 * only after review.
 */

import { spawnSync } from 'child_process';
import { existsSync, readFileSync } from 'fs';
import { join, resolve } from 'path';
import * as yaml from 'js-yaml';

import {
  appendToPipeline,
  appendToScanHistory,
  loadSeenUrls,
  buildTitleFilter,
  buildLocationFilter,
  normalizeUrlForDedup,
  PORTALS_PATH,
} from './scan.mjs';
import { getCareerOpsRoot } from './path-resolver.mjs';
import { localToday } from './lib/local-today.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import {
  loadCandidateExperience,
  segregateByExperience,
  appendExperienceMismatches,
  resolveMismatchPath,
} from './lib/experience-filter.mjs';

// ── Constants ──────────────────────────────────────────────────────────

const SOURCE_ID = 'jobspy-india';

// Sites confirmed valid in python-jobspy 1.1.82.
// foundit and shine were removed from the library's Site enum in this version.
const ALL_INDIA_SITES = ['naukri', 'indeed'];

// JobSpy outputs a JSON array of job objects when called with --format json.
// We run it via Python's -c flag to avoid needing a separate entry-point script.
const PYTHON_SCRIPT = `
import json, sys
from jobspy import scrape_jobs

sites    = sys.argv[1].split(',')
query    = sys.argv[2]
location = sys.argv[3]
results  = int(sys.argv[4])
days     = int(sys.argv[5])

df = scrape_jobs(
    site_name=sites,
    search_term=query,
    location=location,
    results_wanted=results,
    hours_old=days * 24,
    country_indeed='India',
    verbose=False,
)

jobs = []
for _, row in df.iterrows():
    job = {
        'title':       str(row.get('title', '') or ''),
        'url':         str(row.get('job_url', '') or row.get('url', '') or ''),
        'company':     str(row.get('company', '') or ''),
        'location':    str(row.get('location', '') or ''),
        'description': str(row.get('description', '') or ''),
        'site':        str(row.get('site', '') or ''),
    }
    # postedAt: prefer date_posted (ISO string) then relative interval_posted
    dp = row.get('date_posted') or row.get('date_posted_str', '') or ''
    if dp:
        try:
            import datetime
            dt = datetime.datetime.fromisoformat(str(dp).strip())
            job['postedAt'] = int(dt.timestamp() * 1000)
        except Exception:
            pass
    # salary: min_amount / max_amount / currency / interval
    try:
        lo = float(row.get('min_amount', 0) or 0)
        hi = float(row.get('max_amount', 0) or 0)
        cur = str(row.get('currency', 'INR') or 'INR').upper()
        interval = str(row.get('interval', 'yearly') or 'yearly').lower()
        # Annualise to match scan.mjs's salary filter expectations
        mult = {'yearly': 1, 'monthly': 12, 'weekly': 52, 'daily': 260, 'hourly': 2080}.get(interval, 1)
        if lo > 0 or hi > 0:
            job['salary'] = {'min': lo * mult if lo > 0 else None,
                             'max': hi * mult if hi > 0 else None,
                             'currency': cur}
    except Exception:
        pass
    jobs.append(job)

print(json.dumps(jobs))
`;

// ── CLI args ───────────────────────────────────────────────────────────

function printUsage() {
  console.log(`Usage:
  node jobspy-wrapper.mjs                          # scan all sites, last 3 days
  node jobspy-wrapper.mjs --since 7               # last 7 days
  node jobspy-wrapper.mjs --site naukri,indeed    # site subset
  node jobspy-wrapper.mjs --query "sde"           # custom search term
  node jobspy-wrapper.mjs --location "Bengaluru"  # custom location
  node jobspy-wrapper.mjs --results 50            # results per site (default: 30)
  node jobspy-wrapper.mjs --dry-run
  node jobspy-wrapper.mjs --help`);
}

function parseArgs(argv) {
  const args = argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) { printUsage(); process.exit(0); }

  const valueOf = (flag) => {
    const idx = args.indexOf(flag);
    if (idx !== -1 && args[idx + 1] && !args[idx + 1].startsWith('--')) return args[idx + 1];
    const kv = args.find(a => a.startsWith(`${flag}=`));
    return kv ? kv.slice(flag.length + 1) : null;
  };

  const sinceRaw = valueOf('--since');
  const sinceDays = sinceRaw ? Math.max(1, Number(sinceRaw) || 3) : 3;

  const siteRaw = valueOf('--site');
  const sites = siteRaw
    ? siteRaw.split(',').map(s => s.trim().toLowerCase()).filter(s => ALL_INDIA_SITES.includes(s))
    : ALL_INDIA_SITES;

  if (!sites.length) {
    console.error(`Error: --site must be a comma-separated subset of: ${ALL_INDIA_SITES.join(', ')}`);
    process.exit(1);
  }

  return {
    sinceDays,
    sites,
    query:   valueOf('--query')   || null,
    location: valueOf('--location') || null,
    results: Number(valueOf('--results') || 30) || 30,
    dryRun:  args.includes('--dry-run'),
    verbose: args.includes('--verbose'),
  };
}

// ── portals.yml helpers ────────────────────────────────────────────────

function loadConfig() {
  if (!existsSync(PORTALS_PATH)) return {};
  try { return yaml.load(readFileSync(PORTALS_PATH, 'utf-8')) || {}; } catch { return {}; }
}

/**
 * Return all title_filter.positive keywords from portals.yml, or a sensible
 * fallback so the scraper always runs at least one search.
 */
function allKeywords(config) {
  const positive = config?.title_filter?.positive;
  return (Array.isArray(positive) && positive.length > 0)
    ? positive
    : ['software engineer'];
}

// ── JobSpy invocation ──────────────────────────────────────────────────

/**
 * Run the JobSpy Python script and return parsed Job[] (canonical shape).
 * Returns [] on any Python error (prints warning to stderr).
 *
 * @param {string[]} sites
 * @param {string}   query
 * @param {string}   location
 * @param {number}   results
 * @param {number}   sinceDays
 * @param {boolean}  verbose
 * @returns {object[]} Raw job rows from JobSpy (pre-filter)
 */
function runJobSpy(sites, query, location, results, sinceDays, verbose) {
  if (verbose) {
    console.log(`  [jobspy] sites=${sites.join(',')} query="${query}" location="${location}" results=${results} days=${sinceDays}`);
  }

  // Resolve the venv Python first — avoids the Windows Store stub (exit 9009)
  // that intercepts the bare 'python' command when Python isn't in PATH.
  const venvPython = (() => {
    const root = resolve('.');
    const candidates = [
      join(root, '.venv', 'Scripts', 'python.exe'), // Windows
      join(root, '.venv', 'bin',     'python'),      // Unix/Mac
      join(root, '.venv', 'bin',     'python3'),     // Unix/Mac alt
    ];
    return candidates.find(p => existsSync(p)) || null;
  })();

  const pythonCandidates = [
    ...(venvPython ? [venvPython] : []),
    'python3',
    'python',
  ];

  const args = ['-c', PYTHON_SCRIPT, sites.join(','), query, location, String(results), String(sinceDays)];
  const spawnOpts = { encoding: 'utf-8', maxBuffer: 50 * 1024 * 1024 };

  for (const cmd of pythonCandidates) {
    const result = spawnSync(cmd, args, spawnOpts);
    // result.error means the binary wasn't found at all — try next candidate.
    if (result.error) continue;
    // status 9009 = Windows Store stub (python not installed) — try next.
    if (result.status === 9009) continue;
    return parseJobSpyOutput(result, verbose);
  }

  console.error('⚠️  jobspy: no usable Python found — install Python 3 and run: pip install python-jobspy');
  return [];
}

function parseJobSpyOutput(result, verbose) {
  if (result.status !== 0) {
    console.error(`⚠️  jobspy: Python exited with status ${result.status}`);
    if (result.stderr) console.error(result.stderr.slice(0, 2000));
    return [];
  }
  try {
    const parsed = JSON.parse(result.stdout);
    if (!Array.isArray(parsed)) { console.error('⚠️  jobspy: unexpected output (not an array)'); return []; }
    return parsed;
  } catch (err) {
    if (verbose) console.error(`⚠️  jobspy: JSON parse error — ${err.message}`);
    if (verbose) console.error(result.stdout.slice(0, 500));
    return [];
  }
}

// ── Main ───────────────────────────────────────────────────────────────

async function main() {
  const opts = parseArgs(process.argv);
  const config = loadConfig();

  // If --query was passed, honour it as a single search; otherwise loop over
  // all title_filter.positive keywords so we don't miss jobs matching other
  // positive titles.  Location is intentionally left broad ("India") here —
  // buildLocationFilter() below already restricts to the allowed cities
  // per-result, so there is no need to search per-city and inflate request volume.
  const keywords = opts.query ? [opts.query] : allKeywords(config);
  // Use a broad location for the API call; city-level filtering happens later.
  const searchLocation = opts.location || 'India';

  const titleFilter    = buildTitleFilter(config?.title_filter);
  const locationFilter = buildLocationFilter(config?.location_filter);

  const { seen } = loadSeenUrls();
  const date = localToday();
  const cutoff = Date.now() - opts.sinceDays * 86_400_000;

  console.log(`JobSpy India scan — sites: ${opts.sites.join(', ')} | keywords: ${keywords.length} | location: "${searchLocation}" | since: ${opts.sinceDays}d${opts.dryRun ? ' | DRY RUN' : ''}`);

  // Run one JobSpy call per keyword and merge all raw results before deduping.
  const allRaw = [];
  const rawUrlsSeen = new Set();
  for (const kw of keywords) {
    if (opts.verbose) console.log(`  [jobspy] keyword: "${kw}"`);
    const kwJobs = runJobSpy(opts.sites, kw, searchLocation, opts.results, opts.sinceDays, opts.verbose);
    for (const j of kwJobs) {
      // Pre-dedup by URL so the same posting found under two keywords is only
      // kept once before we hit the full filter chain.
      const key = (j.url || '').toLowerCase().replace(/\/$/, '');
      if (key && rawUrlsSeen.has(key)) continue;
      if (key) rawUrlsSeen.add(key);
      allRaw.push(j);
    }
    if (opts.verbose) console.log(`    → ${kwJobs.length} raw (${allRaw.length} merged so far)`);
  }
  const rawJobs = allRaw;
  console.log(`  → ${rawJobs.length} raw results from JobSpy (${keywords.length} keyword search${keywords.length > 1 ? 'es' : ''})`,);

  const newOffers = [];
  let droppedTitle = 0, droppedLocation = 0, droppedDate = 0, droppedDupe = 0, droppedNoUrl = 0;

  for (const raw of rawJobs) {
    if (!raw.url || !raw.title) { droppedNoUrl++; continue; }

    // Date gate
    if (typeof raw.postedAt === 'number' && raw.postedAt < cutoff) { droppedDate++; continue; }

    // Filter chain
    if (!titleFilter(raw.title)) { droppedTitle++; continue; }
    if (!locationFilter(raw.location, raw.url, raw.title)) { 
      if (opts.verbose) console.log(`  [jobspy] dropped by location: "${raw.location}" (${raw.company} - ${raw.title})`);
      droppedLocation++; 
      continue; 
    }

    // Dedup
    const key = normalizeUrlForDedup(raw.url);
    if (seen.has(key)) { droppedDupe++; continue; }
    seen.add(key);

    // Build canonical offer
    const offer = {
      title:    raw.title,
      url:      raw.url,
      company:  raw.company || '',
      location: raw.location || '',
      source:   SOURCE_ID,
      dateStatus: typeof raw.postedAt === 'number' ? 'dated' : 'unknown',
    };
    if (typeof raw.postedAt === 'number') offer.postedAt = raw.postedAt;
    if (raw.description && raw.description.trim()) offer.description = raw.description;
    if (raw.salary)       offer.salary = raw.salary;
    if (raw.site)         offer.note   = `site: ${raw.site}`;

    newOffers.push(offer);
  }

  const candidateExperience = loadCandidateExperience();
  const expSeg = segregateByExperience(newOffers, candidateExperience);
  const passingOffers = expSeg.passing;
  const experienceMismatches = expSeg.mismatched;

  // Summary
  const siteCounts = {};
  for (const raw of rawJobs) {
    const s = raw.site || 'unknown';
    siteCounts[s] = (siteCounts[s] || 0) + 1;
  }
  const siteCountStrs = Object.entries(siteCounts).map(([s, c]) => `${s}: ${c}`).join(', ');

  console.log(`\n${'━'.repeat(45)}`);
  console.log(`JobSpy India Scan — ${date}`);
  console.log(`${'━'.repeat(45)}`);
  console.log(`Raw results:        ${rawJobs.length} (${siteCountStrs})`);
  console.log(`Dropped (no URL):   ${droppedNoUrl}`);
  console.log(`Dropped (title):    ${droppedTitle}`);
  console.log(`Dropped (location): ${droppedLocation}`);
  console.log(`Dropped (date):     ${droppedDate}`);
  console.log(`Duplicates:         ${droppedDupe}`);
  if (candidateExperience) {
    console.log(`Experience (${candidateExperience.label}): ${expSeg.matched.length} matched, ${expSeg.unstated.length} unstated (kept), ${experienceMismatches.length} segregated`);
  }
  console.log(`New offers:         ${passingOffers.length}`);

  if (passingOffers.length > 0) {
    console.log('\nNew offers:');
    for (const o of passingOffers) {
      const posted = o.postedAt ? new Date(o.postedAt).toISOString().slice(0, 10) : 'n/a';
      console.log(`  + ${posted} | ${o.company} | ${o.title} | ${o.location || 'N/A'}\n    ${o.url}`);
    }
  }
  if (experienceMismatches.length > 0) {
    console.log(`\nExperience-mismatch links (${experienceMismatches.length}):`);
    for (const o of experienceMismatches) {
      console.log(`  - ${o.company} | ${o.title} | ${o.note}\n    ${o.url}`);
    }
  }

  if (!opts.dryRun && (passingOffers.length > 0 || experienceMismatches.length > 0)) {
    if (passingOffers.length > 0) {
      await appendToPipeline(passingOffers);
      await appendToScanHistory(passingOffers, date, 'added');
      console.log(`\nSaved to data/pipeline.md and data/scan-history.tsv`);
    }
    if (experienceMismatches.length > 0) {
      await appendExperienceMismatches(experienceMismatches, { date });
      console.log(`Segregated links saved to ${resolveMismatchPath()}`);
    }
  } else if (opts.dryRun) {
    console.log('\n(dry run — not saved)');
  } else {
    console.log('\nNothing new.');
  }

  if (passingOffers.length > 0) console.log('\n→ Run /career-ops pipeline to evaluate new offers.');
}

// Guard: don't run on import (same as scan-interamt.mjs, scan-hn.mjs pattern)
if (isMainModule(import.meta.url)) {
  main().catch(err => {
    console.error('Fatal:', err.message);
    process.exit(1);
  });
}
