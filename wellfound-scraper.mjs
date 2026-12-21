#!/usr/bin/env node

/**
 * wellfound-scraper.mjs — Playwright scraper for Wellfound (formerly AngelList Talent)
 *
 * ⚠️  ToS status: NOT verified. Wellfound's ToS has not been researched for
 * this source. Do NOT rely on this scraper at volume until the current ToS at
 * https://wellfound.com/terms has been reviewed and a deliberate decision made.
 * This mirrors the discipline applied to all other sources in this pipeline.
 *
 * Wellfound is a React SPA. Job listings are loaded via internal GraphQL or
 * REST API calls. This scraper:
 *  1. Launches headless Chromium and intercepts JSON API responses (primary).
 *  2. Falls back to DOM card scraping ONLY when API interception finds nothing
 *     on a given page (true fallback — not run unconditionally).
 *  3. Loops over every title_filter.positive keyword from portals.yml (one
 *     search per keyword). No city cross-multiplication: buildLocationFilter()
 *     handles city-level filtering post-fetch.
 *  4. Applies buildContentFilter() and buildSalaryFilter() where data is
 *     available.
 *  5. Uses jittered pacing (3-7 s) between keyword searches.
 *
 * UNVERIFIED assumptions are marked inline. Validate against the live site
 * before trusting at volume.
 *
 * Usage:
 *   node wellfound-scraper.mjs
 *   node wellfound-scraper.mjs --dry-run
 *   node wellfound-scraper.mjs --since 7
 *   node wellfound-scraper.mjs --query "backend engineer"
 *   node wellfound-scraper.mjs --location "Remote"
 *   node wellfound-scraper.mjs --pages 5
 *   node wellfound-scraper.mjs --headed
 *   node wellfound-scraper.mjs --verbose
 *   node wellfound-scraper.mjs --help
 *
 * DO NOT modify scan.mjs, scan-ats-full.mjs, or portals.yml.
 */

import { chromium } from 'playwright';
import { existsSync, readFileSync } from 'fs';
import * as yaml from 'js-yaml';

import {
  appendToPipeline,
  appendToScanHistory,
  loadSeenUrls,
  buildTitleFilter,
  buildLocationFilter,
  buildContentFilter,
  buildSalaryFilter,
  normalizeUrlForDedup,
  PORTALS_PATH,
} from './scan.mjs';
import { localToday } from './lib/local-today.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import {
  loadCandidateExperience,
  segregateByExperience,
  appendExperienceMismatches,
  resolveMismatchPath,
} from './lib/experience-filter.mjs';

// ── Constants ──────────────────────────────────────────────────────────

const SOURCE_ID  = 'wellfound';
const BASE_URL   = 'https://wellfound.com';

// UNVERIFIED — confirm the actual API path prefix against live network traffic.
// Wellfound historically used AngelList's API; the current SPA may call a
// GraphQL endpoint or /api/. Adjust API_URL_RE if intercepts produce nothing.
const API_URL_RE = /wellfound\.com\/(graphql|api\/v[0-9]+\/jobs?|api\/jobs?)/i;

// Jitter range for pacing between keyword searches (ms). Wellfound is
// bot-sensitive; randomise to avoid fixed-interval fingerprinting.
const PACE_MIN_MS = 3_000;
const PACE_MAX_MS = 7_000;

// ── Helpers ────────────────────────────────────────────────────────────

function jitterMs() {
  return PACE_MIN_MS + Math.random() * (PACE_MAX_MS - PACE_MIN_MS);
}

// ── CLI args ───────────────────────────────────────────────────────────

function printUsage() {
  console.log(`Usage:
  node wellfound-scraper.mjs                   # scan with portals.yml filters
  node wellfound-scraper.mjs --since 7         # days window (default: 3)
  node wellfound-scraper.mjs --query "sde"
  node wellfound-scraper.mjs --location "Remote"
  node wellfound-scraper.mjs --pages 5         # max result pages (default: 3)
  node wellfound-scraper.mjs --dry-run
  node wellfound-scraper.mjs --headed
  node wellfound-scraper.mjs --verbose
  node wellfound-scraper.mjs --help`);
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
  return {
    sinceDays: sinceRaw ? Math.max(1, Number(sinceRaw) || 3) : 3,
    query:    valueOf('--query')    || null,
    location: valueOf('--location') || null,
    pages:    Number(valueOf('--pages') || 3) || 3,
    dryRun:   args.includes('--dry-run'),
    headed:   args.includes('--headed'),
    verbose:  args.includes('--verbose'),
  };
}

// ── portals.yml helpers ────────────────────────────────────────────────

function loadConfig() {
  if (!existsSync(PORTALS_PATH)) return {};
  try { return yaml.load(readFileSync(PORTALS_PATH, 'utf-8')) || {}; } catch { return {}; }
}

function allKeywords(config) {
  const pos = config?.title_filter?.positive;
  return (Array.isArray(pos) && pos.length > 0) ? pos : ['software engineer'];
}

// ── Date helpers ───────────────────────────────────────────────────────

// UNVERIFIED — Wellfound date field names and formats; confirm on live site.
function parseWellfoundDate(raw) {
  if (!raw) return undefined;
  const str = String(raw).trim();

  // Unix epoch seconds (10 digits)
  if (/^\d{9,11}$/.test(str)) return Number(str) * 1000;

  // ISO / parseable strings
  const ts = Date.parse(str);
  if (!Number.isNaN(ts)) return ts;

  // Relative: "2 days ago", "3 hours ago", "1 week ago"
  const m = str.match(/^(\d+)\s+(hour|day|week|month)s?\s+ago$/i);
  if (m) {
    const n = Number(m[1]);
    const u = m[2][0].toLowerCase();
    const ms = { h: 3_600_000, d: 86_400_000, w: 7 * 86_400_000, m: 30 * 86_400_000 }[u];
    return ms ? Date.now() - n * ms : undefined;
  }
  return undefined;
}

// ── Normalise API payload ──────────────────────────────────────────────

/**
 * UNVERIFIED — field names, nesting shape, and slug construction are guesses
 * based on common SPA patterns. Confirm against live GraphQL/REST responses
 * before trusting this normalisation at volume.
 */
function normaliseApiJob(j) {
  // GraphQL edge shape: { node: { ... } }
  const job = j?.node ?? j;

  const id   = job?.id   || job?.jobId   || '';
  const slug = job?.slug || job?.seoSlug || '';

  // UNVERIFIED — URL pattern; Wellfound job URLs may differ from this guess.
  const url = slug
    ? `${BASE_URL}/jobs/${slug}`
    : (id ? `${BASE_URL}/jobs/view/${id}` : (typeof job?.url === 'string' ? job.url : ''));

  const company = job?.company?.name
               || job?.startup?.name
               || job?.companyName
               || job?.organization?.name
               || '';

  // UNVERIFIED — location field name(s) on Wellfound API responses
  const locs = job?.locations || job?.remoteLocations || [];
  const location = Array.isArray(locs)
    ? locs.map(l => (typeof l === 'string' ? l : (l?.city || l?.name || ''))).filter(Boolean).join(', ')
    : (typeof job?.location === 'string' ? job.location : '');

  // UNVERIFIED — salary field names; Wellfound shows comp bands on listings.
  const salaryMin = job?.minSalary ?? job?.salary_min ?? null;
  const salaryMax = job?.maxSalary ?? job?.salary_max ?? null;
  const salary = (salaryMin != null || salaryMax != null)
    ? { min: salaryMin ?? salaryMax, max: salaryMax ?? salaryMin, currency: job?.currency || 'USD' }
    : null;

  // UNVERIFIED — date field names
  const postedAt = parseWellfoundDate(
    job?.postedAt || job?.liveAt || job?.createdAt || job?.created_at,
  );

  return {
    title:       job?.title || job?.role || job?.name || '',
    url,
    company,
    location,
    postedAt,
    salary,
    description: typeof job?.description === 'string' ? job.description : '',
  };
}

function extractJobsFromPayload(payload) {
  // UNVERIFIED shapes — adjust based on live GraphQL/REST response inspection.

  // GraphQL: { data: { startupRoles: { edges: [...] } } }
  const edges1 = payload?.data?.startupRoles?.edges;
  if (Array.isArray(edges1)) return edges1.map(normaliseApiJob);

  // GraphQL: { data: { jobs: { edges: [...] } } }
  const edges2 = payload?.data?.jobs?.edges;
  if (Array.isArray(edges2)) return edges2.map(normaliseApiJob);

  // GraphQL flat: { data: { jobs: [...] } }
  const dataJobs = payload?.data?.jobs;
  if (Array.isArray(dataJobs)) return dataJobs.map(normaliseApiJob);

  // REST: { jobs: [...] }
  if (Array.isArray(payload?.jobs)) return payload.jobs.map(normaliseApiJob);

  // REST: { data: [...] }
  if (Array.isArray(payload?.data)) return payload.data.map(normaliseApiJob);

  // REST: { results: [...] }
  if (Array.isArray(payload?.results)) return payload.results.map(normaliseApiJob);

  return [];
}

// ── Scraper (single keyword pass) ─────────────────────────────────────

/**
 * Scrape Wellfound for one keyword query across up to maxPages pages.
 * API interception is the primary path; DOM scraping is a TRUE fallback:
 * it only runs when a page yields zero API-intercepted results.
 */
async function scrapeWellfound(page, query, location, maxPages, verbose) {
  const rawJobs  = [];
  const captured = [];

  page.on('response', async (response) => {
    try {
      const url = response.url();
      if (!API_URL_RE.test(url)) return;
      if (!response.ok()) return;
      const ct = response.headers()['content-type'] || '';
      if (!ct.includes('application/json')) return;
      const json = await response.json().catch(() => null);
      if (json) captured.push(json);
    } catch { /* ignore */ }
  });

  // UNVERIFIED — Wellfound search URL structure. Historical AngelList URL used
  // /jobs?query=... — verify current Wellfound routing against the live site.
  const params = new URLSearchParams();
  if (query)    params.set('query', query);
  if (location) params.set('locations', location); // UNVERIFIED param name

  const startUrl = `${BASE_URL}/jobs?${params.toString()}`;
  if (verbose) console.log(`  [wellfound] navigating to: ${startUrl}`);

  await page.goto(startUrl, { waitUntil: 'networkidle', timeout: 30_000 });

  let pageNum = 1;
  while (pageNum <= maxPages) {
    await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => null);

    // Drain intercepted API payloads for this page.
    const pageApiJobs = [];
    for (const payload of captured.splice(0)) {
      pageApiJobs.push(...extractJobsFromPayload(payload));
    }
    rawJobs.push(...pageApiJobs);

    // DOM fallback — TRUE fallback: only runs when API interception found
    // nothing on this specific page, not unconditionally on every page.
    if (pageApiJobs.length === 0) {
      if (verbose) console.log(`  [wellfound] page ${pageNum} — 0 API intercepts, trying DOM fallback`);

      // UNVERIFIED — CSS selectors; inspect live DOM before trusting.
      const domJobs = await page.evaluate((baseUrl) => {
        const cards = document.querySelectorAll(
          // UNVERIFIED selector — common Wellfound/AngelList card class patterns
          '[class*="JobListing"], [class*="job-listing"], [class*="JobCard"], [data-test*="job"]',
        );
        if (!cards.length) return [];
        return Array.from(cards).map(card => {
          // UNVERIFIED — inner element selectors
          const titleEl = card.querySelector('h2, h3, [class*="title"], [class*="role"]');
          const compEl  = card.querySelector('[class*="company"], [class*="startup"], [class*="org"]');
          const locEl   = card.querySelector('[class*="location"], [class*="remote"]');
          const dateEl  = card.querySelector('[class*="date"], [class*="posted"], time');
          const linkEl  = card.querySelector('a[href*="/jobs/"]');
          const href    = linkEl?.getAttribute('href') || '';
          return {
            title:    titleEl?.textContent?.trim() || '',
            company:  compEl?.textContent?.trim()  || '',
            location: locEl?.textContent?.trim()   || '',
            postedRaw: dateEl?.getAttribute('datetime') || dateEl?.textContent?.trim() || '',
            href: href.startsWith('http') ? href : `${baseUrl}${href}`,
          };
        }).filter(j => j.title && j.href);
      }, BASE_URL);

      for (const j of domJobs) {
        rawJobs.push({
          title:    j.title,
          url:      j.href,
          company:  j.company,
          location: j.location,
          postedAt: parseWellfoundDate(j.postedRaw),
          salary:   null,
          description: '',
        });
      }
    }

    if (verbose) console.log(`  [wellfound] page ${pageNum} — ${rawJobs.length} raw so far`);

    if (pageNum >= maxPages) break;

    // UNVERIFIED — Next page button selectors for Wellfound pagination.
    const nextBtn = page.locator([
      'button:has-text("Next")',
      'a:has-text("Next")',
      '[aria-label="Next page"]',
      '[aria-label="next"]',
      '[data-test="pagination-next"]', // UNVERIFIED data-test attribute
    ].join(', ')).first();

    const nextVisible = await nextBtn.isVisible({ timeout: 3_000 }).catch(() => false);
    if (!nextVisible) {
      if (verbose) console.log('  [wellfound] no Next button — end of results');
      break;
    }

    await nextBtn.click();
    await page.waitForTimeout(2_500);
    pageNum++;
  }

  return rawJobs;
}

// ── Dedup by URL ───────────────────────────────────────────────────────

function dedupeByUrl(rawJobs) {
  const seen = new Map();
  for (const j of rawJobs) {
    if (!j.url || !j.title) continue;
    const key = j.url.toLowerCase().replace(/\/$/, '');
    if (!seen.has(key)) seen.set(key, j);
  }
  return [...seen.values()];
}

// ── Main ───────────────────────────────────────────────────────────────

async function main() {
  const opts   = parseArgs(process.argv);
  const config = loadConfig();

  // Loop over every title_filter.positive keyword — one search per keyword.
  // No city cross-multiplication: location param omitted (or --location
  // override respected), and buildLocationFilter() handles city-level filtering.
  const keywords = opts.query ? [opts.query] : allKeywords(config);
  const searchLocation = opts.location || '';

  const titleFilter    = buildTitleFilter(config?.title_filter);
  const locationFilter = buildLocationFilter(config?.location_filter);
  const contentFilter  = buildContentFilter(config?.content_filter);
  const salaryFilter   = buildSalaryFilter(config?.salary_filter);

  const { seen: seenUrls } = loadSeenUrls();
  const date   = localToday();
  const cutoff = Date.now() - opts.sinceDays * 86_400_000;

  console.log(`Wellfound scan — keywords: ${keywords.length} | since: ${opts.sinceDays}d${opts.dryRun ? ' | DRY RUN' : ''}`);

  const browser = await chromium.launch({ headless: !opts.headed });
  const context = await browser.newContext({
    locale: 'en-IN',
    timezoneId: 'Asia/Kolkata',
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  });
  const page = await context.newPage();

  const allRaw = [];
  try {
    for (let i = 0; i < keywords.length; i++) {
      const kw = keywords[i];
      if (opts.verbose) console.log(`  [wellfound] keyword: "${kw}"`);
      const kwJobs = await scrapeWellfound(page, kw, searchLocation, opts.pages, opts.verbose);
      allRaw.push(...kwJobs);
      if (opts.verbose) console.log(`    → ${kwJobs.length} raw (${allRaw.length} merged so far)`);

      // Jittered pacing between keyword searches (skip after last keyword).
      if (i < keywords.length - 1) {
        const delay = jitterMs();
        if (opts.verbose) console.log(`  [wellfound] pacing ${Math.round(delay)}ms before next keyword`);
        await page.waitForTimeout(delay);
      }
    }
  } finally {
    await context.close();
    await browser.close();
  }

  let rawJobs = dedupeByUrl(allRaw);
  console.log(`  → ${rawJobs.length} unique raw results (${keywords.length} keyword search${keywords.length > 1 ? 'es' : ''})`);

  const newOffers = [];
  let droppedTitle = 0, droppedLocation = 0, droppedDate = 0, droppedDupe = 0,
      droppedNoUrl = 0, droppedContent = 0, droppedSalary = 0;

  for (const raw of rawJobs) {
    if (!raw.url || !raw.title)                                    { droppedNoUrl++;    continue; }
    if (typeof raw.postedAt === 'number' && raw.postedAt < cutoff) { droppedDate++;     continue; }
    if (!titleFilter(raw.title))                                   { droppedTitle++;    continue; }
    if (!locationFilter(raw.location, raw.url, raw.title))         { droppedLocation++; continue; }
    if (!contentFilter(raw.description || '', []))                 { droppedContent++;  continue; }
    if (!salaryFilter(raw.salary))                                 { droppedSalary++;   continue; }

    const key = normalizeUrlForDedup(raw.url);
    if (seenUrls.has(key)) { droppedDupe++; continue; }
    seenUrls.add(key);

    const offer = {
      title:    raw.title,
      url:      raw.url,
      company:  raw.company  || '',
      location: raw.location || '',
      source:   SOURCE_ID,
      dateStatus: typeof raw.postedAt === 'number' ? 'dated' : 'unknown',
    };
    if (typeof raw.postedAt === 'number') offer.postedAt    = raw.postedAt;
    if (raw.description && raw.description.trim()) offer.description = raw.description;
    if (raw.salary) offer.salary = raw.salary;

    newOffers.push(offer);
  }

  const candidateExperience = loadCandidateExperience();
  const expSeg = segregateByExperience(newOffers, candidateExperience);
  const passingOffers = expSeg.passing;
  const experienceMismatches = expSeg.mismatched;

  // Summary
  console.log(`\n${'━'.repeat(45)}`);
  console.log(`Wellfound Scan — ${date}`);
  console.log(`${'━'.repeat(45)}`);
  console.log(`Raw results:        ${rawJobs.length}`);
  console.log(`Dropped (no URL):   ${droppedNoUrl}`);
  console.log(`Dropped (title):    ${droppedTitle}`);
  console.log(`Dropped (location): ${droppedLocation}`);
  console.log(`Dropped (content):  ${droppedContent}`);
  console.log(`Dropped (salary):   ${droppedSalary}`);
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
      console.log('\nSaved to data/pipeline.md and data/scan-history.tsv');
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

if (isMainModule(import.meta.url)) {
  main().catch(err => {
    console.error('Fatal:', err.message);
    process.exit(1);
  });
}
