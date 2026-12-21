#!/usr/bin/env node

/**
 * shine-scraper.mjs — Playwright scraper for Shine.com
 *
 * Shine is a major Indian job portal. This scraper:
 *  1. Navigates to Shine's search results with sort=1 (freshness) and
 *     experience filters fexp=1 (< 1 year) + fexp=2 (1–2 years) embedded
 *     in the URL — matching the "< 1 Year" and "1 to 2 Years" checkboxes.
 *  2. Intercepts Shine's internal JSON API responses (primary path).
 *  3. Falls back to DOM card scraping when API interception yields nothing.
 *  4. Paginates via page number links (Shine uses ?page=N query param).
 *  5. Pipes through buildTitleFilter / buildLocationFilter from scan.mjs.
 *
 * URL pattern (from live site, verified Sep 2026):
 *   https://www.shine.com/job-search/{slug}-jobs
 *     ?q={slug}&sort=1&fexp=1&fexp=2
 *   where sort=1 = "Sort by Freshness", fexp=1 = < 1yr, fexp=2 = 1–2yr.
 *   Page 2+: &page=2 appended.
 *
 * Usage:
 *   node shine-scraper.mjs
 *   node shine-scraper.mjs --dry-run
 *   node shine-scraper.mjs --since 7
 *   node shine-scraper.mjs --query "backend developer"
 *   node shine-scraper.mjs --pages 5
 *   node shine-scraper.mjs --headed
 *   node shine-scraper.mjs --verbose
 *   node shine-scraper.mjs --help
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
  shineExperienceLabels,
} from './lib/experience-filter.mjs';

// ── Constants ──────────────────────────────────────────────────────────

const SOURCE_ID     = 'shine';
const BASE_URL      = 'https://www.shine.com';
const PAGE_DELAY_MS = 2500; // polite delay between page navigations

// Intercept Shine's internal API.
const API_URL_RE = /shine\.com\/(api|srp|search|job-search\/api)\//i;

// Experience filter values present in the Shine URL:
//   fexp=1 → "< 1 Year"
//   fexp=2 → "1 to 2 Years"
// sort=1 → sort by Freshness (most recent first)
const SORT_BY_FRESHNESS = '1';
const EXP_PARAMS = ['fexp=1', 'fexp=2']; // applied verbatim to the URL

// ── CLI args ───────────────────────────────────────────────────────────

function printUsage() {
  console.log(`Usage:
  node shine-scraper.mjs                    # scan with portals.yml filters
  node shine-scraper.mjs --since 7          # days window (default: 3)
  node shine-scraper.mjs --query "sde"      # override search term
  node shine-scraper.mjs --pages 5          # max result pages (default: 3)
  node shine-scraper.mjs --dry-run
  node shine-scraper.mjs --headed           # show browser (debug)
  node shine-scraper.mjs --verbose
  node shine-scraper.mjs --help`);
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
    query:     valueOf('--query') || null,
    pages:     Number(valueOf('--pages') || 3) || 3,
    dryRun:    args.includes('--dry-run'),
    headed:    args.includes('--headed'),
    verbose:   args.includes('--verbose'),
  };
}

// ── Config ────────────────────────────────────────────────────────────

function loadConfig() {
  if (!existsSync(PORTALS_PATH)) return {};
  try { return yaml.load(readFileSync(PORTALS_PATH, 'utf-8')) || {}; } catch { return {}; }
}

function allKeywords(config) {
  const pos = config?.title_filter?.positive;
  return (Array.isArray(pos) && pos.length > 0) ? pos : ['software engineer'];
}

// ── Date helpers ───────────────────────────────────────────────────────

function parseShineDate(raw) {
  if (!raw) return undefined;
  const str = String(raw).trim();

  // Unix epoch seconds
  if (/^\d{9,11}$/.test(str)) return Number(str) * 1000;

  // ISO / parseable strings
  const ts = Date.parse(str);
  if (!Number.isNaN(ts)) return ts;

  // Relative: "2 days ago", "Posted 3 days ago", "an hour ago"
  const m = str.match(/(\d+|an?)\s+(hour|day|week|month)s?\s+ago/i);
  if (m) {
    const n = /^an?$/i.test(m[1]) ? 1 : Number(m[1]);
    const ms = { hour: 3_600_000, day: 86_400_000, week: 7 * 86_400_000, month: 30 * 86_400_000 }[m[2].toLowerCase()];
    return ms ? Date.now() - n * ms : undefined;
  }

  return undefined;
}

// ── API response normaliser ────────────────────────────────────────────

function normaliseApiJob(j) {
  // Shine API job fields (probing multiple known response shapes).
  const id   = j?.id || j?.jobId || j?.job_id || '';
  const slug = j?.slug || j?.jobSlug || j?.job_slug || '';

  // Probe all known Shine URL field names.
  const url = j?.url || j?.jobUrl || j?.job_url
    || j?.applyUrl  || j?.apply_url
    || j?.detailUrl || j?.detail_url
    || j?.jobDetailUrl || j?.job_detail_url
    || j?.applyLink || j?.apply_link
    || j?.link      || j?.href
    || (slug ? `${BASE_URL}/job-search/${slug}` : '')
    || (id   ? `${BASE_URL}/job/${id}`          : '');

  const company  = j?.company?.name || j?.companyName || j?.company_name
                || j?.employer      || j?.orgName     || j?.org_name || '';

  // Location: might be a string or an array of city objects.
  const locs = j?.locations || j?.cities || j?.jobLocations || [];
  const location = Array.isArray(locs)
    ? locs.map(l => typeof l === 'string' ? l : (l?.city || l?.name || l?.label || '')).filter(Boolean).join(', ')
    : (typeof j?.location === 'string' ? j.location
      : (j?.workMode === 'remote' || j?.work_mode === 'remote' ? 'Remote' : ''));

  const title = j?.title || j?.jobTitle || j?.job_title || j?.designation || j?.role || '';

  const postedAt = parseShineDate(
    j?.postedDate || j?.posted_date || j?.postedAt || j?.posted_at || j?.createdAt || j?.date || j?.postDate,
  );

  const description = typeof j?.description === 'string' ? j.description
    : (typeof j?.jobDescription === 'string' ? j.jobDescription : '');

  return { title, url, company, location, postedAt, description };
}

/**
 * Extract a jobs array from an intercepted API JSON payload.
 * Shine API can return different wrapper shapes.
 * @param {object} payload
 * @param {boolean} verbose - log structure of first job for debugging
 */
function extractJobsFromPayload(payload, verbose = false) {
  let jobs = null;

  // Shape: { data: { jobs: [...] } }
  if (Array.isArray(payload?.data?.jobs))       jobs = payload.data.jobs;
  // Shape: { data: { jobDetails: [...] } }
  else if (Array.isArray(payload?.data?.jobDetails))  jobs = payload.data.jobDetails;
  // Shape: { data: { jobList: [...] } }
  else if (Array.isArray(payload?.data?.jobList))     jobs = payload.data.jobList;
  // Shape: { jobs: [...] }
  else if (Array.isArray(payload?.jobs))              jobs = payload.jobs;
  // Shape: { jobList: [...] }
  else if (Array.isArray(payload?.jobList))           jobs = payload.jobList;
  // Shape: { jobDetails: [...] }
  else if (Array.isArray(payload?.jobDetails))        jobs = payload.jobDetails;
  // Shape: { data: [...] }
  else if (Array.isArray(payload?.data))              jobs = payload.data;
  // Shape: { results: [...] }
  else if (Array.isArray(payload?.results))           jobs = payload.results;
  // Flat array
  else if (Array.isArray(payload))                    jobs = payload;

  if (!jobs || jobs.length === 0) return [];

  // Diagnostic: when verbose, show the keys of the first job so we can fix field names.
  if (verbose && jobs.length > 0 && typeof jobs[0] === 'object') {
    const keys = Object.keys(jobs[0]);
    console.log(`  [shine] DEBUG first job keys: ${JSON.stringify(keys)}`);
    // Also print the raw first job for URL field inspection.
    const urlKeys = keys.filter(k => /url|link|href|apply|detail/i.test(k));
    if (urlKeys.length > 0) {
      console.log(`  [shine] DEBUG URL-like fields: ${JSON.stringify(Object.fromEntries(urlKeys.map(k => [k, jobs[0][k]])))}`);
    }
  }

  return jobs.map(normaliseApiJob);
}

// ── DOM fallback ───────────────────────────────────────────────────────

/**
 * DOM scraping for Shine job cards.
 * Used only when API interception yields 0 results for a page.
 * Selectors derived from Shine's live search results DOM (Sep 2026 screenshot).
 */
async function scrapeDom(page, baseUrl, verbose) {
  if (verbose) console.log('  [shine] 0 API intercepts — trying DOM fallback');
  return page.evaluate((bUrl) => {
    // Shine wraps each listing in an li or article. Try multiple selectors.
    const cardSels = [
      '.srp-tuple',
      '[class*="listingList"] li',
      '[class*="jobCard"]',
      '[class*="job-card"]',
      '[class*="job_card"]',
      'article[class*="job"]',
      '.job-listing',
    ];
    let cards = [];
    for (const sel of cardSels) {
      const found = document.querySelectorAll(sel);
      if (found.length > 0) { cards = Array.from(found); break; }
    }
    if (cards.length === 0) return [];

    return cards.map(card => {
      // Title link
      const titleEl = card.querySelector([
        'a[class*="title"]',
        'h2 a', 'h3 a',
        '[class*="jobTitle"] a',
        'a[class*="job"]',
        'a[href*="/job/"]',
        'a[href*="/job-search/"]',
      ].join(', '));
      const title = titleEl?.textContent?.trim() || '';
      const href  = titleEl?.getAttribute('href') || '';
      const url   = href.startsWith('http') ? href : (href ? `${bUrl}${href}` : '');

      // Company
      const compEl = card.querySelector([
        '[class*="company"]',
        '[class*="org"]',
        '[class*="employer"]',
      ].join(', '));
      const company = compEl?.textContent?.trim() || '';

      // Location
      const locEl = card.querySelector([
        '[class*="location"]',
        '[class*="loc"]',
        '[class*="city"]',
      ].join(', '));
      const location = locEl?.textContent?.trim() || '';

      // Posted date
      const dateEl = card.querySelector('[class*="date"], [class*="time"], [class*="posted"], time');
      const postedRaw = dateEl?.getAttribute('datetime') || dateEl?.textContent?.trim() || '';

      return { title, url, company, location, postedRaw };
    }).filter(j => j.title && j.url);
  }, baseUrl);
}

// ── Core scraper (per keyword) ─────────────────────────────────────────

/**
 * Scrape Shine.com using a UI-driven flow to mimic human behavior.
 * API interception is primary; DOM fallback is per-page when needed.
 */
async function scrapeShine(page, keyword, sinceDays, maxPages, verbose, expLabels = ['< 1 Year', '1 to 2 Years', '0 Yrs', '1 Yrs']) {
  const rawJobs = [];

  const captured = [];
  const handler = async (response) => {
    try {
      const url = response.url();
      if (!API_URL_RE.test(url)) return;
      if (!response.ok()) return;
      const ct = response.headers()['content-type'] || '';
      if (!ct.includes('application/json')) return;
      const json = await response.json().catch(() => null);
      if (json) captured.push(json);
    } catch { /* ignore decode errors */ }
  };
  page.on('response', handler);

  try {
    if (verbose) console.log(`  [shine] navigating to homepage for: "${keyword}"`);
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page.waitForTimeout(2_500 + Math.random() * 1_000);

    // 1. Search via UI
    const searchInput = page.locator([
      'input[id="id_q"]',
      'input[placeholder*="Job title" i]',
      'input[placeholder*="Skills" i]',
      'input[placeholder*="search" i]'
    ].join(', ')).first();

    const isInputVisible = await searchInput.isVisible({ timeout: 5000 }).catch(() => false);
    if (!isInputVisible) {
      if (verbose) console.log('  [shine] could not find search input on homepage');
      return [];
    }

    await searchInput.click();
    await searchInput.fill(keyword);
    await searchInput.press('Enter');

    // Wait for the Search Results Page (SRP) to load
    await page.waitForTimeout(4_000);

    // 2. Best-effort Filters (Experience and Sort)
    try {
      // Shine uses "Experience" dropdown
      const expBtn = page.locator('button:has-text("Experience"), div:has-text("Experience")').last();
      if (await expBtn.isVisible({ timeout: 2000 })) {
        await expBtn.click();
        await page.waitForTimeout(1_000);
        // Experience labels derived from config/profile.yml when set
        for (const label of expLabels) {
          const chk = page.locator(`label:has-text("${label}")`).first();
          if (await chk.isVisible({ timeout: 500 }).catch(() => false)) await chk.click();
        }
        // Apply
        const applyBtn = page.locator('button:has-text("Apply")').last();
        if (await applyBtn.isVisible({ timeout: 500 })) await applyBtn.click();
        await page.waitForTimeout(2_000);
      }
    } catch { /* ignore */ }

    // 3. Paginate
    for (let pageNum = 1; pageNum <= maxPages; pageNum++) {
      // Drain intercepted API payloads
      const pageApiJobs = [];
      let firstPayload = true;
      for (const payload of captured.splice(0)) {
        const jobs = extractJobsFromPayload(payload, verbose && firstPayload);
        firstPayload = false;
        pageApiJobs.push(...jobs);
      }

      if (pageApiJobs.length > 0) {
        if (verbose) console.log(`  [shine] page ${pageNum} — ${pageApiJobs.length} jobs from API`);
        rawJobs.push(...pageApiJobs);
      } else {
        const domCards = await scrapeDom(page, BASE_URL, verbose);
        if (verbose) console.log(`  [shine] page ${pageNum} — ${domCards.length} jobs from DOM`);

        if (domCards.length === 0) {
          const title = await page.title().catch(() => '?');
          if (verbose) console.log(`  [shine] page title: "${title}" | url: ${page.url()}`);
          if (verbose) console.log('  [shine] 0 results — stopping pagination');
          break;
        }

        for (const c of domCards) {
          rawJobs.push({
            title:    c.title,
            url:      c.url,
            company:  c.company,
            location: c.location,
            postedAt: parseShineDate(c.postedRaw),
            _source:  'dom',
          });
        }
      }

      if (pageNum >= maxPages) break;

      // Find the Next button
      const nextBtn = page.locator([
        'a[title="Next"]',
        'a:has-text("Next")',
        'button:has-text("Next")',
        'a[rel="next"]'
      ].join(', ')).first();

      const hasNext = await nextBtn.isVisible({ timeout: 3_000 }).catch(() => false);
      if (!hasNext) {
        if (verbose) console.log('  [shine] no Next link visible — end of pagination');
        break;
      }

      await nextBtn.click();
      await page.waitForTimeout(3_000); // wait for next page data
    }
  } finally {
    page.off('response', handler);
  }

  return rawJobs;
}

// ── Dedup by URL ───────────────────────────────────────────────────────

function dedupeByUrl(jobs) {
  const seen = new Map();
  for (const j of jobs) {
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

  const keywords       = opts.query ? [opts.query] : allKeywords(config);
  const titleFilter    = buildTitleFilter(config?.title_filter);
  const locationFilter = buildLocationFilter(config?.location_filter);
  const { seen: seenUrls } = loadSeenUrls();
  const date   = localToday();
  const cutoff = Date.now() - opts.sinceDays * 86_400_000;

  const candidateExperience = loadCandidateExperience();
  const expLabels = shineExperienceLabels(candidateExperience);
  const expBanner = candidateExperience ? candidateExperience.label : '<1yr, 1–2yr (default)';
  console.log(`Shine scan — keywords: ${keywords.length} | since: ${opts.sinceDays}d | sort: freshness | exp: ${expBanner}${opts.dryRun ? ' | DRY RUN' : ''}`);

  const browser = await chromium.launch({ headless: !opts.headed });
  const context = await browser.newContext({
    locale:     'en-IN',
    timezoneId: 'Asia/Kolkata',
    userAgent:  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    viewport:   { width: 1366, height: 768 },
    extraHTTPHeaders: {
      'Accept-Language': 'en-IN,en;q=0.9',
      'Accept':          'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    },
  });
  const page = await context.newPage();

  const allRaw = [];
  try {
    for (let i = 0; i < keywords.length; i++) {
      const kw = keywords[i];
      if (opts.verbose) console.log(`  [shine] keyword: "${kw}"`);
      const kwJobs = await scrapeShine(page, kw, opts.sinceDays, opts.pages, opts.verbose, expLabels);
      allRaw.push(...kwJobs);
      if (opts.verbose) console.log(`    → ${kwJobs.length} raw (${allRaw.length} merged so far)`);
      if (i < keywords.length - 1) await page.waitForTimeout(1_000 + Math.random() * 1_500);
    }
  } finally {
    await context.close();
    await browser.close();
  }

  const rawJobs = dedupeByUrl(allRaw);
  console.log(`  → ${rawJobs.length} unique raw results (${keywords.length} keyword search${keywords.length > 1 ? 'es' : ''})`);

  const newOffers = [];
  let droppedTitle = 0, droppedLocation = 0, droppedDate = 0, droppedDupe = 0, droppedNoUrl = 0;

  for (const raw of rawJobs) {
    if (!raw.url || !raw.title) { droppedNoUrl++; continue; }
    if (typeof raw.postedAt === 'number' && raw.postedAt < cutoff) { droppedDate++; continue; }
    if (!titleFilter(raw.title))                           { droppedTitle++;    continue; }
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
    if (typeof raw.postedAt === 'number') offer.postedAt     = raw.postedAt;
    if (raw.description && raw.description.trim()) offer.description = raw.description;

    newOffers.push(offer);
  }

  const expSeg = segregateByExperience(newOffers, candidateExperience);
  const passingOffers = expSeg.passing;
  const experienceMismatches = expSeg.mismatched;

  // Summary
  console.log(`\n${'━'.repeat(45)}`);
  console.log(`Shine Scan — ${date}`);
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
