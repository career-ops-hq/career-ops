#!/usr/bin/env node

/**
 * unstop-scraper.mjs — Playwright scraper for Unstop.com
 *
 * Unstop (formerly Dare2Compete) hosts jobs, competitions, internships, and
 * hackathons. Its frontend is a React SPA that calls a REST JSON API at
 * https://unstop.com/api/public/opportunity/search-new. This scraper intercepts
 * those API responses; when interception misses it falls back to DOM card
 * extraction.
 *
 * Reads title_filter / location_filter from portals.yml.
 *
 * Usage:
 *   node unstop-scraper.mjs
 *   node unstop-scraper.mjs --dry-run
 *   node unstop-scraper.mjs --since 7
 *   node unstop-scraper.mjs --query "backend developer"
 *   node unstop-scraper.mjs --location "Hyderabad"
 *   node unstop-scraper.mjs --type jobs         # jobs | internships | all (default: jobs)
 *   node unstop-scraper.mjs --pages 5
 *   node unstop-scraper.mjs --headed
 *   node unstop-scraper.mjs --help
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

const SOURCE_ID  = 'unstop';
const BASE_URL   = 'https://unstop.com';
// Unstop's public search API — intercepted XHR
const API_URL_RE = /unstop\.com\/api\/(public\/)?opportunity/i;
// Job detail URL pattern: unstop.com/jobs/{title-slug}-{org}-{id}
const JOB_URL_RE = /unstop\.com\/jobs\//;
const PAGE_DELAY_MS = 2500;

// Opportunity types to filter for (job-like categories)
const JOB_OPPORTUNITY_TYPES = new Set([
  'job', 'jobs', 'full-time', 'internship', 'internships',
  'Job', 'Jobs', 'Full Time', 'Internship',
]);

// ── CLI args ───────────────────────────────────────────────────────────

function printUsage() {
  console.log(`Usage:
  node unstop-scraper.mjs                      # scan with portals.yml filters
  node unstop-scraper.mjs --since 7            # days window (default: 3)
  node unstop-scraper.mjs --query "developer"
  node unstop-scraper.mjs --location "Mumbai"
  node unstop-scraper.mjs --type jobs          # jobs | internships | all (default: jobs)
  node unstop-scraper.mjs --pages 5            # max result pages (default: 3)
  node unstop-scraper.mjs --json               # emit normalized JSON array to stdout (local_parser contract)
  node unstop-scraper.mjs --dry-run
  node unstop-scraper.mjs --headed
  node unstop-scraper.mjs --help`);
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
  const typeRaw  = (valueOf('--type') || 'jobs').toLowerCase();
  const validTypes = ['jobs', 'internships', 'all'];
  if (!validTypes.includes(typeRaw)) {
    console.error(`Error: --type must be one of: ${validTypes.join(', ')}`);
    process.exit(1);
  }

  return {
    sinceDays: sinceRaw ? Math.max(1, Number(sinceRaw) || 3) : 3,
    query:    valueOf('--query')    || null,
    location: valueOf('--location') || null,
    type:     typeRaw,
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

function parseUnstopDate(raw) {
  if (!raw) return undefined;
  const str = String(raw).trim();

  // Epoch seconds (Unstop sometimes returns Unix timestamps)
  if (/^\d{9,11}$/.test(str)) return Number(str) * 1000;

  // ISO / parseable date strings
  const ts = Date.parse(str);
  if (!Number.isNaN(ts)) return ts;

  // Relative: "2 days ago", "5 hours ago"
  const m = str.match(/^(\d+)\s+(hour|day|week|month)s?\s+ago$/i);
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
 * Normalise a single Unstop API job object to the canonical shape.
 */
function normaliseUnstopJob(j) {
  const id   = j?.id || j?.opportunity_id || '';
  const slug = j?.slug || j?.seo_url || '';

  // Prefer deep-link with slug for human-readable URL; fallback to id-only.
  // Unstop's `seo_url` is often already a full URL ending with `-{id}`.
  const url = /^https?:\/\//i.test(slug)
    ? slug
    : slug
      ? `${BASE_URL}/jobs/${slug.replace(/^\/+/, '')}${id && !slug.endsWith(`-${id}`) ? `-${id}` : ''}`
      : (id ? `${BASE_URL}/jobs/opportunity/${id}` : '');

  const org  = j?.organisation || j?.company || {};
  const company = typeof org === 'string'
    ? org
    : (org?.name || j?.company_name || '');

  // Locations: Unstop returns an array of location objects or strings.
  const locs = j?.eligible_regions || j?.locations || j?.location || [];
  const location = Array.isArray(locs)
    ? locs.map(l => (typeof l === 'string' ? l : (l?.city || l?.name || l?.country || ''))).filter(Boolean).join(', ')
    : (typeof locs === 'string' ? locs : '');

  const postedAt = parseUnstopDate(j?.start_date || j?.published_at || j?.created_at);

  return {
    title:    j?.title || j?.name || '',
    url,
    company,
    location,
    postedAt,
    description: typeof j?.description === 'string' ? j.description : '',
    opportunityType: j?.opportunity_type || j?.type || '',
  };
}

/**
 * Extract jobs from an Unstop API response payload.
 */
function extractFromPayload(payload) {
  // Standard shape: { data: { data: [...] } }
  const nested = payload?.data?.data;
  if (Array.isArray(nested)) return nested.map(normaliseUnstopJob);

  // Flat: { data: [...] }
  if (Array.isArray(payload?.data)) return payload.data.map(normaliseUnstopJob);

  // Wrapper: { opportunities: [...] }
  if (Array.isArray(payload?.opportunities)) return payload.opportunities.map(normaliseUnstopJob);

  return [];
}

/**
 * Scrape Unstop search results for one query.
 */
async function scrapeUnstop(page, query, location, type, maxPages, verbose) {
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

  // Unstop search URL: /jobs?q=<query>&location=<loc>&type=<type>
  const params = new URLSearchParams();
  if (query)    params.set('q', query);
  if (location) params.set('location', location);
  if (type !== 'all') params.set('tab', type === 'internships' ? 'internship' : 'job');

  const startUrl = `${BASE_URL}/jobs?${params.toString()}`;
  if (verbose) console.log(`  [unstop] navigating to: ${startUrl}`);

  await page.goto(startUrl, { waitUntil: 'networkidle', timeout: 30_000 });

  let pageNum = 1;
  while (pageNum <= maxPages) {
    await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => null);

    // Process intercepted API payloads
    for (const payload of captured.splice(0)) {
      rawJobs.push(...extractFromPayload(payload));
    }

    // DOM fallback
    const domJobs = await page.evaluate((baseUrl) => {
      const cards = document.querySelectorAll(
        '[class*="opportunity-card"], [class*="job-card"], article[class*="card"], div[class*="opportunity"]',
      );
      if (!cards.length) return [];
      return Array.from(cards).map(card => {
        const titleEl  = card.querySelector('h2, h3, [class*="title"], [class*="name"]');
        const compEl   = card.querySelector('[class*="company"], [class*="organisation"], [class*="org"]');
        const locEl    = card.querySelector('[class*="location"], [class*="city"]');
        const dateEl   = card.querySelector('[class*="date"], time, [class*="posted"]');
        const linkEl   = card.querySelector('a[href*="/jobs/"], a[href*="/opportunity/"]');
        const href     = linkEl?.getAttribute('href') || '';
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
        postedAt: parseUnstopDate(j.postedRaw),
        opportunityType: 'job', // assume job when scraped from jobs tab
      });
    }

    if (verbose) console.log(`  [unstop] page ${pageNum} — ${rawJobs.length} raw so far`);

    if (pageNum >= maxPages) break;

    // Pagination: look for "Load More" button or Next
    const loadMore = page.locator([
      'button:has-text("Load More")',
      'button:has-text("Show More")',
      'button:has-text("Next")',
      'a:has-text("Next")',
    ].join(', ')).first();

    const loadMoreVisible = await loadMore.isVisible({ timeout: 3_000 }).catch(() => false);
    if (!loadMoreVisible) {
      if (verbose) console.log('  [unstop] no Load More / Next button — end of results');
      break;
    }

    await loadMore.click();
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

// ── Opportunity type gate ──────────────────────────────────────────────

function isJobLike(raw, type) {
  if (type === 'all') return true;
  if (!raw.opportunityType) return true; // no signal → pass through
  const t = String(raw.opportunityType).toLowerCase();
  if (type === 'internships') return t.includes('intern');
  // type === 'jobs': include full-time / job, exclude pure competitions/hackathons
  if (t.includes('intern')) return false;
  if (t.includes('hackathon') || t.includes('competition') || t.includes('scholarship')) return false;
  return true;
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

  log(`Unstop scan — type: ${opts.type} | keywords: ${keywords.length} | since: ${opts.sinceDays}d${opts.dryRun ? ' | DRY RUN' : ''}${opts.json ? ' | JSON' : ''}`);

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
      if (opts.verbose) log(`  [unstop] keyword: "${kw}"`);
      const kwJobs = await scrapeUnstop(page, kw, searchLocation, opts.type, opts.pages, opts.verbose);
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
      .filter(r => r && r.url && r.title && isJobLike(r, opts.type))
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
  let droppedTitle = 0, droppedLocation = 0, droppedDate = 0, droppedDupe = 0, droppedNoUrl = 0, droppedType = 0;

  for (const raw of rawJobs) {
    if (!raw.url || !raw.title) { droppedNoUrl++; continue; }
    if (!isJobLike(raw, opts.type)) { droppedType++; continue; }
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
    if (raw.opportunityType) offer.note = `type: ${raw.opportunityType}`;

    newOffers.push(offer);
  }

  const candidateExperience = loadCandidateExperience();
  const expSeg = segregateByExperience(newOffers, candidateExperience);
  const passingOffers = expSeg.passing;
  const experienceMismatches = expSeg.mismatched;

  // Summary
  console.log(`\n${'━'.repeat(45)}`);
  console.log(`Unstop Scan — ${date}`);
  console.log(`${'━'.repeat(45)}`);
  console.log(`Raw results:        ${rawJobs.length}`);
  console.log(`Dropped (no URL):   ${droppedNoUrl}`);
  console.log(`Dropped (type):     ${droppedType}`);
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
