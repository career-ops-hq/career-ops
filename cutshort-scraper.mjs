#!/usr/bin/env node

/**
 * cutshort-scraper.mjs — Playwright scraper for Cutshort.io
 *
 * Cutshort is a React SPA backed by a GraphQL API. This scraper launches a
 * headless Chromium browser, navigates to the job search results page, intercepts
 * GraphQL responses, and extracts the job listing JSON.
 *
 * Reads title_filter / location_filter from portals.yml.
 *
 * Usage:
 *   node cutshort-scraper.mjs
 *   node cutshort-scraper.mjs --dry-run
 *   node cutshort-scraper.mjs --since 7
 *   node cutshort-scraper.mjs --query "backend engineer"
 *   node cutshort-scraper.mjs --location "Bengaluru"
 *   node cutshort-scraper.mjs --pages 5
 *   node cutshort-scraper.mjs --headed
 *   node cutshort-scraper.mjs --help
 *
 * DO NOT modify scan.mjs, scan-ats-full.mjs, or portals.yml yet.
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

const SOURCE_ID  = 'cutshort';
const BASE_URL   = 'https://cutshort.io';
// Cutshort is a Next.js SSR app — job search results page (confirmed via live inspection).
const SEARCH_URL = `${BASE_URL}/search-jobs`;
// Cutshort is SSR: no client-side XHR/GraphQL API for job search results.
// API_URL_RE kept for auth/misc calls but will rarely match job payloads.
// DOM fallback is the primary path.
const API_URL_RE = /cutshort\.io\/api\/(?!auth|static)[a-z]/i;
const PAGE_DELAY_MS = 2500;

// ── CLI args ───────────────────────────────────────────────────────────

function printUsage() {
  console.log(`Usage:
  node cutshort-scraper.mjs                    # scan with portals.yml filters
  node cutshort-scraper.mjs --since 7          # days window (default: 3)
  node cutshort-scraper.mjs --query "sde"
  node cutshort-scraper.mjs --location "Pune"
  node cutshort-scraper.mjs --pages 5          # max result pages (default: 3)
  node cutshort-scraper.mjs --json             # emit normalized JSON array to stdout (local_parser contract)
  node cutshort-scraper.mjs --dry-run
  node cutshort-scraper.mjs --headed
  node cutshort-scraper.mjs --help`);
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
    json:     args.includes('--json'),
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

/**
 * Return all title_filter.positive keywords from portals.yml, or a sensible
 * fallback so the scraper always runs at least one search.
 */
function allKeywords(config) {
  const pos = config?.title_filter?.positive;
  return (Array.isArray(pos) && pos.length > 0) ? pos : ['software engineer'];
}

// ── Date helpers ───────────────────────────────────────────────────────

function parseCutshortDate(raw) {
  if (!raw) return undefined;
  const str = String(raw).trim();
  const ts = Date.parse(str);
  if (!Number.isNaN(ts)) return ts;
  // Relative strings: "2d ago", "3 hours ago", "1w ago"
  const m = str.match(/^(\d+)\s*(h(?:ours?)?|d(?:ays?)?|w(?:eeks?)?|m(?:onths?)?)(?:\s+ago)?$/i);
  if (m) {
    const n = Number(m[1]);
    const u = m[2][0].toLowerCase();
    const ms = { h: 3_600_000, d: 86_400_000, w: 7 * 86_400_000, m: 30 * 86_400_000 }[u];
    return ms ? Date.now() - n * ms : undefined;
  }
  return undefined;
}

// ── Scraper ────────────────────────────────────────────────────────────

/**
 * Normalise a Cutshort job API payload into the canonical Job shape.
 * Handles both the GraphQL and REST response variants.
 */
function normaliseApiJob(j) {
  // GraphQL edge: { node: { ... } }
  const job = j?.node ?? j;

  const slug    = job?.slug || job?.id || '';
  const url     = slug
    ? `${BASE_URL}/jobs/${slug}`
    : (typeof job?.url === 'string' ? job.url : '');

  const company = job?.company?.name
               || job?.organization?.name
               || job?.companyName
               || '';

  const locations = job?.locations || job?.cities || [];
  const location  = Array.isArray(locations)
    ? locations.map(l => (typeof l === 'string' ? l : l?.name || '')).filter(Boolean).join(', ')
    : (typeof job?.location === 'string' ? job.location : '');

  const postedAt = parseCutshortDate(
    job?.postedAt || job?.publishedAt || job?.created_at || job?.createdAt,
  );

  return {
    title:       job?.title || job?.designation || job?.role || '',
    url,
    company,
    location,
    postedAt,
    description: typeof job?.description === 'string' ? job.description : '',
    _raw: job,
  };
}

/**
 * Extract job objects from a GraphQL/REST API response.
 * Handles several response shapes seen from Cutshort.
 */
function extractJobsFromPayload(payload) {
  // GraphQL: { data: { jobs: { edges: [...] } } }
  const edges = payload?.data?.jobs?.edges;
  if (Array.isArray(edges)) return edges.map(normaliseApiJob);

  // GraphQL flat: { data: { jobs: [...] } }
  const dataJobs = payload?.data?.jobs;
  if (Array.isArray(dataJobs)) return dataJobs.map(normaliseApiJob);

  // REST: { jobs: [...] }
  if (Array.isArray(payload?.jobs)) return payload.jobs.map(normaliseApiJob);

  // REST: { data: [...] }
  if (Array.isArray(payload?.data)) return payload.data.map(normaliseApiJob);

  return [];
}

/**
 * Scrape Cutshort search results for one query.
 */
async function scrapeCutshort(page, query, location, maxPages, verbose) {
  const rawJobs   = [];
  const captured  = [];

  // Intercept API responses (both GET and POST).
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

  // Cutshort search URL: /search-jobs?free_text=<query> (confirmed via live inspection)
  const params = new URLSearchParams();
  if (query)    params.set('free_text', query);
  // Location filtering handled by buildLocationFilter post-fetch; don't pass city to URL.
  const startUrl = `${SEARCH_URL}?${params.toString()}`;

  if (verbose) console.log(`  [cutshort] navigating to: ${startUrl}`);

  // Cutshort SPA never reaches networkidle (persistent background polling).
  // Use domcontentloaded + explicit pause instead.
  await page.goto(startUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await page.waitForTimeout(4_000); // let React hydrate

  let pageNum = 1;
  while (pageNum <= maxPages) {
    await page.waitForTimeout(2_000); // brief settle between pages

    // Merge intercepted API responses.
    for (const payload of captured.splice(0)) {
      rawJobs.push(...extractJobsFromPayload(payload));
    }

    // DOM scraping — PRIMARY path for Cutshort (SSR, confirmed via live inspection).
    // Job cards: each job has a link `a[href*="/job/"]` inside h3; company has `a[href*="/company/"]`.
    const domJobs = await page.evaluate((baseUrl) => {
      // Each job listing: find all job-detail links
      const jobLinks = Array.from(document.querySelectorAll('a[href*="/job/"]'));
      if (!jobLinks.length) return [];
      return jobLinks.map(linkEl => {
        const href = linkEl.getAttribute('href') || '';
        const title = linkEl.textContent?.trim() || '';
        // Walk up to find the card container (parent div containing company + location)
        let card = linkEl.parentElement;
        for (let i = 0; i < 5 && card && card.tagName !== 'BODY'; i++) {
          if (card.querySelector('a[href*="/company/"]')) break;
          card = card.parentElement;
        }
        const compEl = card?.querySelector('a[href*="/company/"]');
        // Location: look for text containing city names or 'Remote' within the card
        const locEl  = card?.querySelector('[class*="location"], [class*="city"], [class*="loc"]');
        return {
          title,
          company:  compEl?.textContent?.trim() || '',
          location: locEl?.textContent?.trim()  || '',
          postedRaw: '',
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
        postedAt: parseCutshortDate(j.postedRaw),
      });
    }

    if (verbose) console.log(`  [cutshort] page ${pageNum} — ${rawJobs.length} raw so far`);

    if (pageNum >= maxPages) break;

    // Next page button
    const nextBtn = page.locator([
      'button:has-text("Next")',
      'a:has-text("Next")',
      '[aria-label="Next page"]',
      '[aria-label="next"]',
    ].join(', ')).first();

    const nextVisible = await nextBtn.isVisible({ timeout: 3_000 }).catch(() => false);
    if (!nextVisible) {
      if (verbose) console.log('  [cutshort] no Next button — end of results');
      break;
    }

    await nextBtn.click();
    await page.waitForTimeout(PAGE_DELAY_MS);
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

  // If --query was passed, honour it as a single search; otherwise loop over
  // all title_filter.positive keywords so we don't miss jobs matching other
  // positive titles.  Location is intentionally left broad here (no city filter
  // at the search-URL level) — buildLocationFilter() below already restricts to
  // the allowed cities per-result, so there is no need to search per-city and
  // inflate request volume.
  const log = opts.json ? (...a) => console.error(...a) : (...a) => console.log(...a);
  // In --json (local_parser) mode, keep request volume conservative and let
  // scan.mjs own all filtering, dedup, health, and experience segregation.
  const rawKeywords = opts.query ? [opts.query] : allKeywords(config);
  const keywords = opts.json && !opts.query ? rawKeywords.slice(0, 3) : rawKeywords;
  // Omit a city-level location from the search URL; --location override is
  // still respected if the user passes one explicitly.
  const searchLocation = opts.location || '';

  const titleFilter    = buildTitleFilter(config?.title_filter);
  const locationFilter = buildLocationFilter(config?.location_filter);

  const { seen: seenUrls } = opts.json ? { seen: new Set() } : loadSeenUrls();
  const date   = localToday();
  const cutoff = Date.now() - opts.sinceDays * 86_400_000;

  log(`Cutshort scan — keywords: ${keywords.length} | since: ${opts.sinceDays}d${opts.dryRun ? ' | DRY RUN' : ''}${opts.json ? ' | JSON' : ''}`);

  const browser = await chromium.launch({ headless: !opts.headed });
  const context = await browser.newContext({
    locale: 'en-IN',
    timezoneId: 'Asia/Kolkata',
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  });
  const page = await context.newPage();

  // Run one search per keyword and merge raw results before deduping.
  const allRaw = [];
  try {
    for (let i = 0; i < keywords.length; i++) {
      const kw = keywords[i];
      if (i > 0) await new Promise(r => setTimeout(r, 1500 + Math.floor(Math.random() * 1000)));
      if (opts.verbose) log(`  [cutshort] keyword: "${kw}"`);
      const kwJobs = await scrapeCutshort(page, kw, searchLocation, opts.pages, opts.verbose);
      allRaw.push(...kwJobs);
      if (opts.verbose) log(`    → ${kwJobs.length} raw (${allRaw.length} merged so far)`);
    }
  } finally {
    await context.close();
    await browser.close();
  }

  let rawJobs = dedupeByUrl(allRaw);
  log(`  → ${rawJobs.length} unique raw results (${keywords.length} keyword search${keywords.length > 1 ? 'es' : ''})`);

  if (opts.json) {
    const normalized = rawJobs
      .filter(r => r && r.url && r.title)
      .map(r => {
        const out = {
          title: String(r.title).trim(),
          url: String(r.url).trim(),
          company: String(r.company || '').trim(),
          location: String(r.location || '').trim(),
        };
        if (typeof r.description === 'string' && r.description.trim()) out.description = r.description;
        if (r.experience != null && r.experience !== '') out.experience = r.experience;
        if (typeof r.postedAt === 'number' && Number.isFinite(r.postedAt)) out.postedAt = r.postedAt;
        return out;
      });
    process.stdout.write(`${JSON.stringify(normalized)}\n`);
    return;
  }

  const newOffers = [];
  let droppedTitle = 0, droppedLocation = 0, droppedDate = 0, droppedDupe = 0, droppedNoUrl = 0;

  for (const raw of rawJobs) {
    if (!raw.url || !raw.title) { droppedNoUrl++; continue; }
    if (typeof raw.postedAt === 'number' && raw.postedAt < cutoff) { droppedDate++; continue; }
    if (!titleFilter(raw.title))                          { droppedTitle++;    continue; }
    if (!locationFilter(raw.location, raw.url, raw.title)) { droppedLocation++; continue; }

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
    if (typeof raw.postedAt === 'number') offer.postedAt   = raw.postedAt;
    if (raw.description && raw.description.trim()) offer.description = raw.description;

    newOffers.push(offer);
  }

  const candidateExperience = loadCandidateExperience();
  const expSeg = segregateByExperience(newOffers, candidateExperience);
  const passingOffers = expSeg.passing;
  const experienceMismatches = expSeg.mismatched;

  // Summary
  console.log(`\n${'━'.repeat(45)}`);
  console.log(`Cutshort Scan — ${date}`);
  console.log(`${'━'.repeat(45)}`);
  console.log(`Raw results:        ${rawJobs.length}`);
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

if (isMainModule(import.meta.url)) {
  main().catch(err => {
    console.error('Fatal:', err.message);
    process.exit(1);
  });
}
