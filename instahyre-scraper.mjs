#!/usr/bin/env node

/**
 * instahyre-scraper.mjs — Playwright scraper for Instahyre.com
 *
 * Instahyre is a JavaScript-rendered React SPA with an internal REST API
 * (api.instahyre.com/api/v1/). This scraper uses Playwright to load the
 * search results page and intercepts XHR responses so we get structured JSON
 * rather than parsing HTML.
 *
 * Reads title_filter / location_filter from portals.yml. Falls back to
 * portals.yml defaults or built-in India IT keywords if the sections are absent.
 *
 * Usage:
 *   node instahyre-scraper.mjs
 *   node instahyre-scraper.mjs --dry-run
 *   node instahyre-scraper.mjs --since 7
 *   node instahyre-scraper.mjs --query "backend engineer"
 *   node instahyre-scraper.mjs --location "Bengaluru"
 *   node instahyre-scraper.mjs --pages 5       # max result pages (default: 3)
 *   node instahyre-scraper.mjs --headed        # show browser window (debug)
 *   node instahyre-scraper.mjs --help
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

const SOURCE_ID   = 'instahyre';
const BASE_URL    = 'https://www.instahyre.com';
const SEARCH_URL    = `${BASE_URL}/search-jobs`;
const PAGE_DELAY_MS = 2500; // polite rate-limiting between page loads
// Minimum experience filter (years) sent to Instahyre's search form.
// Override with --experience flag or instahyre.min_experience in portals.yml.
const DEFAULT_EXPERIENCE = 0;

// ── CLI args ───────────────────────────────────────────────────────────

function printUsage() {
  console.log(`Usage:
  node instahyre-scraper.mjs                   # scan with portals.yml filters
  node instahyre-scraper.mjs --since 7         # days window (default: 3)
  node instahyre-scraper.mjs --query "sde"     # override search term
  node instahyre-scraper.mjs --location "Delhi"
  node instahyre-scraper.mjs --pages 5         # max result pages (default: 3)
  node instahyre-scraper.mjs --dry-run
  node instahyre-scraper.mjs --headed          # show browser (debug)
  node instahyre-scraper.mjs --help`);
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
  const expRaw   = valueOf('--experience');
  return {
    sinceDays:  sinceRaw ? Math.max(1, Number(sinceRaw) || 3) : 3,
    query:      valueOf('--query')    || null,
    location:   valueOf('--location') || null,
    pages:      Number(valueOf('--pages') || 3) || 3,
    experience: expRaw !== null ? Math.max(0, Number(expRaw) || 0) : null,
    dryRun:     args.includes('--dry-run'),
    headed:     args.includes('--headed'),
    verbose:    args.includes('--verbose'),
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

// Instahyre returns dates as ISO strings or relative strings like "3 days ago".
function parseInstahyreDate(raw) {
  if (!raw) return undefined;
  const str = String(raw).trim();
  // Try ISO first
  const ts = Date.parse(str);
  if (!Number.isNaN(ts)) return ts;
  // Relative: "N days ago", "N hours ago", "N weeks ago"
  const m = str.match(/^(\d+)\s+(hour|day|week|month)s?\s+ago$/i);
  if (m) {
    const n = Number(m[1]);
    const unit = m[2].toLowerCase();
    const ms = { hour: 3_600_000, day: 86_400_000, week: 7 * 86_400_000, month: 30 * 86_400_000 }[unit];
    return ms ? Date.now() - n * ms : undefined;
  }
  return undefined;
}

// ── Scraper ────────────────────────────────────────────────────────────

/**
 * Scrape Instahyre search results for one query.
 * Returns raw job objects (pre-filter, pre-dedup).
 *
 * Strategy: navigate to the search page, wait for XHR responses from the API,
 * collect the JSON, then paginate via the "Next page" button.
 *
 * @param {import('playwright').Page} page
 * @param {string}  query
 * @param {string}  location
 * @param {number}  maxPages
 * @param {boolean} verbose
 * @returns {Promise<object[]>}
 */
async function scrapeInstahyre(page, query, minExperience, maxPages, verbose) {
  const rawJobs = [];

  // Navigate fresh to the real search page each keyword so form resets.
  if (verbose) console.log(`  [instahyre] navigating to: ${SEARCH_URL}`);
  await page.goto(SEARCH_URL, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => null);

  // ── Fill Skills autocomplete ─────────────────────────────────────────
  // The Skills field is a tag/autocomplete input. Try common placeholder patterns.
  const skillInput = page.locator([
    'input[placeholder*="skill" i]',
    'input[placeholder*="role" i]',
    'input[placeholder*="search" i]',
    'input[placeholder*="type" i]',
  ].join(', ')).first();

  try {
    await skillInput.click({ timeout: 8_000 });
  } catch {
    // Fallback: click inside the section that follows the "Skills" label text.
    await page.locator('text=Skills').locator('xpath=..').locator('input').first().click();
  }
  await skillInput.type(query, { delay: 60 });

  // Wait for autocomplete dropdown and click the first option.
  const optionSel = [
    'li[class*="option"]',
    'li[class*="suggestion"]',
    'div[class*="option"]',
    '[role="option"]',
    '[class*="autocomplete"] li',
    '[class*="dropdown"] li',
  ].join(', ');
  const hasOption = await page.locator(optionSel).first()
    .isVisible({ timeout: 2_500 }).catch(() => false);
  if (hasOption) {
    await page.locator(optionSel).first().click();
  } else {
    // Free-text mode: press Enter to add as a chip.
    await skillInput.press('Enter');
  }
  await page.waitForTimeout(500);

  // ── Set Experience (in years) ────────────────────────────────────────
  try {
    const expInput = page.locator('input[type="number"]').first();
    const expVisible = await expInput.isVisible({ timeout: 3_000 }).catch(() => false);
    if (expVisible) await expInput.fill(String(minExperience));
  } catch { /* ignore — field may not be present */ }

  // ── Click "Show results" ─────────────────────────────────────────────
  // Button id="show-results" (revealed by Playwright error log); ng-disabled when no chip added.
  try {
    await page.locator('#show-results, button:has-text("Show results")').first()
      .click({ timeout: 8_000 });
  } catch {
    // Disabled (no chip added) — force-click so Angular fires the handler anyway,
    // or the page already navigated to a keyword-specific results URL.
    await page.locator('#show-results, button:has-text("Show results")').first()
      .click({ force: true, timeout: 5_000 }).catch(() => null);
  }
  await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => null);
  await page.waitForTimeout(PAGE_DELAY_MS);

  // ── Paginate and scrape ──────────────────────────────────────────────
  let pageNum = 1;
  while (pageNum <= maxPages) {
    const pageJobs = await page.evaluate((baseUrl) => {
      // Slug helper: "software-engineer-intern" → "Software Engineer Intern"
      function slugToTitle(slug) {
        return slug.split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
      }

      // Job cards each have a "View »" anchor — href may be relative (/job-…)
      // or absolute (https://…/job-…). Use *= to match both.
      const anchors = Array.from(document.querySelectorAll('a[href*="/job-"]'));
      const seen = new Set();
      const results = [];
      for (const a of anchors) {
        const href = a.getAttribute('href');
        if (!href || seen.has(href)) continue;
        seen.add(href);
        const fullUrl = href.startsWith('http') ? href : `${baseUrl}${href}`;

        // Parse title/company/city from the URL slug — more reliable than DOM traversal.
        // Slug pattern: /job-{id}-{role-slug}-at-{company-slug}-{city-slug}/
        // Everything between the id and "-at-" is the role; after "-at-" is company+city.
        const slugMatch = fullUrl.match(/\/job-\d+-(.+?)-at-(.+?)\/?(?:\?.*)?$/i);
        let title = '', company = '', location = '';
        if (slugMatch) {
          title = slugToTitle(slugMatch[1]);                // "Software Engineer Intern"
          const afterAt = slugMatch[2].split('-');
          // Last segment is the city; everything before is the company (best-effort).
          location = slugToTitle(afterAt[afterAt.length - 1] || '');
          company  = slugToTitle(afterAt.slice(0, -1).join('-') || slugMatch[2]);
        }
        if (!title) continue;

        // Prefer "Job available in X" text from the card for location (more accurate).
        let card = a.parentElement;
        for (let i = 0; i < 8 && card; i++) {
          if (card.innerText && /Job available in/i.test(card.innerText)) break;
          card = card.parentElement;
        }
        const locMatch = card?.innerText?.match(/Job available in ([^\n]+)/);
        if (locMatch) location = locMatch[1].trim();

        results.push({ url: fullUrl, title, company, location });
      }
      return results;
    }, BASE_URL);

    for (const j of pageJobs) {
      rawJobs.push({
        title:    j.title,
        url:      j.url,
        company:  j.company,
        location: j.location,
        postedAt: undefined,
        _source:  'dom',
      });
    }

    if (verbose && pageJobs.length === 0) {
      // Diagnostic: show actual job-like hrefs on page so we can tune the selector.
      const sample = await page.evaluate(() =>
        Array.from(document.querySelectorAll('a[href]'))
          .map(a => a.getAttribute('href'))
          .filter(h => h && /job/i.test(h))
          .slice(0, 6)
      );
      if (sample.length) console.log(`  [instahyre] diagnostic job hrefs: ${JSON.stringify(sample)}`);
      else console.log(`  [instahyre] diagnostic: no hrefs containing "job" found on page`);
    }

    if (verbose) console.log(`  [instahyre] page ${pageNum} — collected ${rawJobs.length} raw so far`);
    if (pageNum >= maxPages) break;

    // Paginate via numbered list + "Next \u00bb" button.
    const nextBtn = page.locator([
      'a:has-text("Next")',
      'button:has-text("Next")',
      '[aria-label="Next page"]',
      '[rel="next"]',
    ].join(', ')).first();
    const nextVisible = await nextBtn.isVisible({ timeout: 3_000 }).catch(() => false);
    if (!nextVisible) {
      if (verbose) console.log('  [instahyre] no Next button — end of results');
      break;
    }
    await nextBtn.click();
    await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => null);
    await page.waitForTimeout(PAGE_DELAY_MS);
    pageNum++;
  }

  return rawJobs;
}


// ── Dedup and normalise ────────────────────────────────────────────────

/**
 * Deduplicate rawJobs by URL (keep first occurrence with a non-empty title).
 */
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
  // inflate request volume (and ban risk on a site whose ToS forbids scraping).
  const keywords = opts.query ? [opts.query] : allKeywords(config);
  // Experience filter: CLI flag > portals.yml > config/profile.yml > DEFAULT_EXPERIENCE (0).
  const candidateExperience = loadCandidateExperience();
  const minExperience = opts.experience !== null
    ? opts.experience
    : (config?.instahyre?.min_experience ?? candidateExperience?.minYears ?? DEFAULT_EXPERIENCE);

  const titleFilter    = buildTitleFilter(config?.title_filter);
  const locationFilter = buildLocationFilter(config?.location_filter);

  const { seen: seenUrls } = loadSeenUrls();
  const date   = localToday();
  const cutoff = Date.now() - opts.sinceDays * 86_400_000;

  console.log(`Instahyre scan — keywords: ${keywords.length} | since: ${opts.sinceDays}d${opts.dryRun ? ' | DRY RUN' : ''}`);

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
    for (const kw of keywords) {
      if (opts.verbose) console.log(`  [instahyre] keyword: "${kw}"`);
      const kwJobs = await scrapeInstahyre(page, kw, minExperience, opts.pages, opts.verbose);
      allRaw.push(...kwJobs);
      if (opts.verbose) console.log(`    → ${kwJobs.length} raw (${allRaw.length} merged so far)`);
    }
  } finally {
    await context.close();
    await browser.close();
  }

  let rawJobs = dedupeByUrl(allRaw);
  console.log(`  → ${rawJobs.length} unique raw results (${keywords.length} keyword search${keywords.length > 1 ? 'es' : ''})`,);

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

  const expSeg = segregateByExperience(newOffers, candidateExperience);
  const passingOffers = expSeg.passing;
  const experienceMismatches = expSeg.mismatched;

  // Summary
  console.log(`\n${'━'.repeat(45)}`);
  console.log(`Instahyre Scan — ${date}`);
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
