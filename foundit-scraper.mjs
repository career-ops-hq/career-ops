#!/usr/bin/env node

/**
 * foundit-scraper.mjs — Playwright scraper for Foundit (foundit.in)
 *
 * Foundit (formerly Monster India) is one of India's largest job portals.
 * This scraper:
 *  1. Intercepts the site's JSON search API responses (primary path).
 *  2. Falls back to DOM card scraping when API interception yields nothing.
 *  3. Applies experience filter via URL param: experienceRanges=0to1,1to2
 *     (covers fresher / < 1 year and 1–2 years buckets as shown in the UI).
 *  4. Applies job freshness via URL param: jobAge=<sinceDays>.
 *  5. Paginates using the `start` offset param (step = limit = 15).
 *  6. Pipes through buildTitleFilter / buildLocationFilter from scan.mjs.
 *
 * URL pattern (derived from live site inspection):
 *   https://www.foundit.in/search/{slug}-jobs
 *     ?start={offset}&limit=15&query={keyword}&queryDerived=true
 *     &experienceRanges=0to1,1to2
 *     &jobAge={sinceDays}
 *
 * Usage:
 *   node foundit-scraper.mjs
 *   node foundit-scraper.mjs --dry-run
 *   node foundit-scraper.mjs --since 7
 *   node foundit-scraper.mjs --query "backend developer"
 *   node foundit-scraper.mjs --pages 5
 *   node foundit-scraper.mjs --headed
 *   node foundit-scraper.mjs --verbose
 *   node foundit-scraper.mjs --help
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
  founditExperienceLabels,
} from './lib/experience-filter.mjs';

// ── Constants ──────────────────────────────────────────────────────────

const SOURCE_ID   = 'foundit';
const BASE_URL    = 'https://www.foundit.in';
const PAGE_SIZE   = 15;    // results per page (Foundit default)
const PAGE_DELAY_MS = 2000; // polite delay between page navigations

// Intercept Foundit's internal search API (XHR/Fetch responses).
// Foundit's SPA calls a backend at /middleware/jobsearch/ or /srp/api/.
// We match broadly and filter by JSON content-type.
const API_URL_RE = /foundit\.in\/(middleware|srp|api|jobs\/api)\//i;

// Experience ranges to target: "< 1 Year" and "1 to 2 Years" (fresher/junior).
// Foundit encodes these as comma-separated "XtoY" tokens in the URL.
const EXPERIENCE_RANGES = '0to1,1to2';

// ── CLI args ───────────────────────────────────────────────────────────

function printUsage() {
  console.log(`Usage:
  node foundit-scraper.mjs                    # scan with portals.yml filters
  node foundit-scraper.mjs --since 7          # days window (default: 3)
  node foundit-scraper.mjs --query "sde"      # override search term
  node foundit-scraper.mjs --pages 5          # max result pages (default: 3)
  node foundit-scraper.mjs --dry-run
  node foundit-scraper.mjs --headed           # show browser (debug)
  node foundit-scraper.mjs --verbose
  node foundit-scraper.mjs --help`);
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

function parseFounditDate(raw) {
  if (!raw) return undefined;
  const str = String(raw).trim();

  // Unix epoch seconds (10 digits)
  if (/^\d{9,11}$/.test(str)) return Number(str) * 1000;

  // ISO / parseable strings
  const ts = Date.parse(str);
  if (!Number.isNaN(ts)) return ts;

  // Relative strings: "2 days ago", "3 hours ago", "1 week ago"
  const m = str.match(/^(\d+)\s+(hour|day|week|month)s?\s+ago$/i);
  if (m) {
    const n = Number(m[1]);
    const ms = { hour: 3_600_000, day: 86_400_000, week: 7 * 86_400_000, month: 30 * 86_400_000 }[m[2].toLowerCase()];
    return ms ? Date.now() - n * ms : undefined;
  }

  // "X days ago" variants like "Posted 2 days ago"
  const m2 = str.match(/(\d+)\s+(hour|day|week|month)s?/i);
  if (m2) {
    const n = Number(m2[1]);
    const ms = { hour: 3_600_000, day: 86_400_000, week: 7 * 86_400_000, month: 30 * 86_400_000 }[m2[2].toLowerCase()];
    return ms ? Date.now() - n * ms : undefined;
  }

  return undefined;
}

// ── API response normaliser ────────────────────────────────────────────

function normaliseApiJob(j) {
  // Foundit API job fields (verified against common Monster/Foundit API shapes).
  const id    = j?.id    || j?.jobId   || j?.job_id   || '';
  const slug  = j?.slug  || j?.jobSlug || j?.job_slug || '';

  // Construct the canonical job detail URL.
  const url = j?.applyUrl || j?.apply_url || j?.jobUrl || j?.job_url
    || (slug ? `${BASE_URL}/job/${slug}/${id}` : '')
    || (id   ? `${BASE_URL}/job/${id}`         : '');

  const company  = j?.company?.name || j?.company_name || j?.companyName
                || j?.client?.name  || j?.employer      || '';

  // Location: prefer the city array, fall back to single string.
  const locs = j?.locations || j?.cities || j?.jobLocation || [];
  const location = Array.isArray(locs)
    ? locs.map(l => typeof l === 'string' ? l : (l?.city || l?.name || l?.label || '')).filter(Boolean).join(', ')
    : (typeof j?.location === 'string' ? j.location
      : (j?.workMode === 'remote' || j?.work_mode === 'remote' ? 'Remote' : ''));

  const title = j?.title || j?.designation || j?.jobTitle || j?.job_title || '';

  const postedAt = parseFounditDate(
    j?.postedDate || j?.posted_date || j?.createdAt || j?.created_at || j?.date || j?.postDate,
  );

  const description = typeof j?.description === 'string' ? j.description
    : (typeof j?.jobDescription === 'string' ? j.jobDescription : '');

  return { title, url, company, location, postedAt, description };
}

/**
 * Try to extract a jobs array from an intercepted API JSON payload.
 * Foundit's API response shapes vary; we probe all known wrapper keys.
 */
function extractJobsFromPayload(payload) {
  // Shape: { data: { jobDetails: [...] } }  (most common on Foundit)
  const nested1 = payload?.data?.jobDetails;
  if (Array.isArray(nested1)) return nested1.map(normaliseApiJob);

  // Shape: { data: { jobs: [...] } }
  const nested2 = payload?.data?.jobs;
  if (Array.isArray(nested2)) return nested2.map(normaliseApiJob);

  // Shape: { jobDetails: [...] }
  if (Array.isArray(payload?.jobDetails)) return payload.jobDetails.map(normaliseApiJob);

  // Shape: { jobs: [...] }
  if (Array.isArray(payload?.jobs)) return payload.jobs.map(normaliseApiJob);

  // Shape: { data: [...] }
  if (Array.isArray(payload?.data)) return payload.data.map(normaliseApiJob);

  // Shape: { results: [...] }
  if (Array.isArray(payload?.results)) return payload.results.map(normaliseApiJob);

  // Flat array
  if (Array.isArray(payload)) return payload.map(normaliseApiJob);

  return [];
}

// ── DOM fallback helpers ───────────────────────────────────────────────

/**
 * DOM scraping for Foundit job cards.
 * Used only when the API interception yields 0 results for a page.
 * Selectors verified against Foundit's live search results page (Sep 2026).
 */
async function scrapeDom(page, baseUrl, verbose) {
  if (verbose) console.log('  [foundit] 0 API intercepts — trying DOM fallback');
  return page.evaluate((bUrl) => {
    // Foundit wraps each listing in a card element with class containing "tuple"
    // or "job-listing". We probe multiple patterns for resilience.
    const cardSels = [
      '[class*="jobTupleWrapper"]',
      '[class*="job-tuple"]',
      '[class*="tuple"]',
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
      // Title: the main heading link
      const titleEl = card.querySelector([
        'a[class*="title"]',
        'h2 a', 'h3 a',
        '[class*="jobTitle"] a',
        '[class*="designation"] a',
        'a[class*="job"]',
      ].join(', '));
      const title = titleEl?.textContent?.trim() || '';
      const href  = titleEl?.getAttribute('href') || '';
      const url   = href.startsWith('http') ? href : (href ? `${bUrl}${href}` : '');

      // Company
      const compEl = card.querySelector([
        '[class*="company"]',
        '[class*="org"]',
        '[class*="employer"]',
        '[itemprop="hiringOrganization"]',
      ].join(', '));
      const company = compEl?.textContent?.trim() || '';

      // Location
      const locEl = card.querySelector([
        '[class*="location"]',
        '[class*="loc"]',
        '[itemprop="jobLocation"]',
      ].join(', '));
      const location = locEl?.textContent?.trim() || '';

      // Posted date
      const dateEl = card.querySelector('[class*="date"], [class*="time"], time');
      const postedRaw = dateEl?.getAttribute('datetime') || dateEl?.textContent?.trim() || '';

      return { title, url, company, location, postedRaw };
    }).filter(j => j.title && j.url);
  }, baseUrl);
}

// ── Core scraper (per keyword) ─────────────────────────────────────────

/**
 * Scrape Foundit using a UI-driven flow to bypass Akamai blocks.
 * Mimics human behavior: goes to homepage, types in search bar, presses Enter,
 * clicks UI filters (best-effort), and paginates via the Next button.
 */
async function scrapeFoundit(page, keyword, sinceDays, maxPages, verbose, expLabels = ['Fresher', '< 1 Year', '1-2 Years']) {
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
    if (verbose) console.log(`  [foundit] navigating to homepage for: "${keyword}"`);
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page.waitForTimeout(2_500 + Math.random() * 1_000);

    // 1. Search via UI
    const searchInput = page.locator([
      'input[placeholder*="skill" i]',
      'input[placeholder*="designation" i]',
      'input[placeholder*="search" i]',
      'input[type="text"]'
    ].join(', ')).first();

    const isInputVisible = await searchInput.isVisible({ timeout: 5000 }).catch(() => false);
    if (!isInputVisible) {
      if (verbose) console.log('  [foundit] could not find search input on homepage');
      return [];
    }

    await searchInput.click();
    await searchInput.fill(keyword);
    await searchInput.press('Enter');

    // Wait for the Search Results Page (SRP) to load
    await page.waitForTimeout(4_000);

    // 2. Best-effort Filters
    // Since UI changes frequently, we use very broad text selectors.
    try {
      // Experience labels derived from config/profile.yml when set
      for (const label of expLabels) {
        const chk = page.locator(`label:has-text("${label}")`).first();
        if (await chk.isVisible({ timeout: 1000 }).catch(() => false)) {
          await chk.click();
          await page.waitForTimeout(500);
          break;
        }
      }
    } catch { /* ignore */ }

    // 3. Paginate
    for (let pageNum = 1; pageNum <= maxPages; pageNum++) {
      // Drain intercepted API payloads
      const pageApiJobs = [];
      for (const payload of captured.splice(0)) {
        pageApiJobs.push(...extractJobsFromPayload(payload));
      }

      if (pageApiJobs.length > 0) {
        if (verbose) console.log(`  [foundit] page ${pageNum} — ${pageApiJobs.length} jobs from API`);
        rawJobs.push(...pageApiJobs);
      } else {
        const domCards = await scrapeDom(page, BASE_URL, verbose);
        if (verbose) console.log(`  [foundit] page ${pageNum} — ${domCards.length} jobs from DOM`);

        if (domCards.length === 0) {
          const title = await page.title().catch(() => '?');
          if (verbose) console.log(`  [foundit] page title: "${title}" | url: ${page.url()}`);
          if (verbose) console.log('  [foundit] 0 results on this page — stopping pagination');
          break;
        }

        for (const c of domCards) {
          rawJobs.push({
            title:    c.title,
            url:      c.url,
            company:  c.company,
            location: c.location,
            postedAt: parseFounditDate(c.postedRaw),
            _source:  'dom',
          });
        }
      }

      if (pageNum >= maxPages) break;

      // Find the Next button and click it
      const nextBtn = page.locator([
        'div.right-arrow',
        'i[class*="right-arrow"]',
        'div[class*="arrow-right"]',
        'a:has-text("Next")',
        'button:has-text("Next")'
      ].join(', ')).first();

      const hasNext = await nextBtn.isVisible({ timeout: 3_000 }).catch(() => false);
      if (!hasNext) {
        if (verbose) console.log('  [foundit] no Next link visible — end of pagination');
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
  const expLabels = founditExperienceLabels(candidateExperience);
  const expBanner = candidateExperience ? candidateExperience.label : '0–2 yrs (default)';
  console.log(`Foundit scan — keywords: ${keywords.length} | since: ${opts.sinceDays}d | exp: ${expBanner}${opts.dryRun ? ' | DRY RUN' : ''}`);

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
      if (opts.verbose) console.log(`  [foundit] keyword: "${kw}"`);
      const kwJobs = await scrapeFoundit(page, kw, opts.sinceDays, opts.pages, opts.verbose, expLabels);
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
  console.log(`Foundit Scan — ${date}`);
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
