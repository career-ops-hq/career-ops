#!/usr/bin/env node

// ╔══════════════════════════════════════════════════════════════════════════════╗
// ║                                                                              ║
// ║  ⛔  WARNING — DO NOT RUN THIS FILE WITHOUT A DELIBERATE DECISION  ⛔       ║
// ║                                                                              ║
// ║  Internshala's Terms of Service EXPLICITLY bans automated scraping and       ║
// ║  specifically names AI and LLM tools. This is STRONGER and MORE EXPLICIT     ║
// ║  language than what has been flagged for other sources in this pipeline.      ║
// ║                                                                              ║
// ║  Source: PRD Section 9 ToS table — Internshala entry:                        ║
// ║    "Bans automated scraping, names AI/LLM"                                   ║
// ║                                                                              ║
// ║  This situation parallels the Glassdoor decision (dropped on ethical grounds) ║
// ║  and MUST receive the same level of consideration — it should not be built    ║
// ║  past by default just because a file exists.                                 ║
// ║                                                                              ║
// ║  REQUIRED BEFORE THIS FILE IS WIRED IN OR EXECUTED:                          ║
// ║   1. A deliberate, documented decision by the team that the use case          ║
// ║      justifies the ToS risk (internal tooling vs. commercial use, etc.)       ║
// ║   2. Review of the current ToS at https://internshala.com/terms-of-service   ║
// ║   3. A decision about whether this mirrors Glassdoor (drop it) or is          ║
// ║      treated differently for a documented reason.                             ║
// ║                                                                              ║
// ║  THIS FILE HAS NO isMainModule() AUTO-RUN GUARD ON PURPOSE.                  ║
// ║  It cannot be invoked accidentally via "node internshala-scraper.mjs" in     ║
// ║  its current state. The main() function is defined but not called.            ║
// ║  DO NOT add a top-level main() call until the decision above is made.         ║
// ║                                                                              ║
// ╚══════════════════════════════════════════════════════════════════════════════╝

/**
 * internshala-scraper.mjs — DRAFT Playwright scraper for Internshala
 *
 * STATUS: PAUSED PENDING ToS DECISION — see WARNING block above.
 *
 * Internshala is one of India's largest job and internship portals. It serves
 * both internships and full-time roles. Its frontend is a traditional server-
 * rendered site with some JS enhancement; it may or may not call a JSON API.
 *
 * This code is structured to follow the canonical career-ops scraper pattern
 * for review purposes only. It is NOT runnable in this state (no main() call
 * at module level, no isMainModule guard). Do not add one until the ToS decision
 * above is resolved.
 *
 * UNVERIFIED assumptions are marked inline throughout.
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
import {
  loadCandidateExperience,
  segregateByExperience,
  appendExperienceMismatches,
  resolveMismatchPath,
} from './lib/experience-filter.mjs';
// NOTE: isMainModule is intentionally NOT used at the bottom of this file.
// The scraper is not runnable until the ToS decision above is made.
import { isMainModule } from './lib/is-main-module.mjs'; // eslint-disable-line no-unused-vars

// ── Constants ──────────────────────────────────────────────────────────

const SOURCE_ID  = 'internshala';
const BASE_URL   = 'https://internshala.com';

// UNVERIFIED — Internshala API endpoint pattern. The site is partially
// server-rendered; XHR may go to /api/ or load.php-style endpoints.
// Inspect DevTools Network tab before relying on this regex.
const API_URL_RE = /internshala\.com\/(api\/|ajax\/|internships\/search|jobs\/search)/i;

// Jitter range for pacing between keyword searches (ms). Internshala
// explicitly bans automated scraping so caution is doubly warranted;
// these delays exist for code-review completeness only — do not run.
const PACE_MIN_MS = 4_000;
const PACE_MAX_MS = 9_000;

// ── Helpers ────────────────────────────────────────────────────────────

function jitterMs() {
  return PACE_MIN_MS + Math.random() * (PACE_MAX_MS - PACE_MIN_MS);
}

// ── CLI args ───────────────────────────────────────────────────────────

function printUsage() {
  console.log(`Usage:
  node internshala-scraper.mjs                 # ⛔ NOT runnable — see ToS warning
  node internshala-scraper.mjs --dry-run
  node internshala-scraper.mjs --since 7
  node internshala-scraper.mjs --query "software developer"
  node internshala-scraper.mjs --location "Bengaluru"
  node internshala-scraper.mjs --pages 5
  node internshala-scraper.mjs --headed
  node internshala-scraper.mjs --verbose
  node internshala-scraper.mjs --help

  ⛔ This file has no auto-run guard. Add one only after the ToS decision.`);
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
  return (Array.isArray(pos) && pos.length > 0) ? pos : ['software developer'];
}

// ── Date helpers ───────────────────────────────────────────────────────

// UNVERIFIED — Internshala date field names and formats; confirm on live site.
function parseInternshalaDate(raw) {
  if (!raw) return undefined;
  const str = String(raw).trim();

  // Unix epoch seconds (10 digits)
  if (/^\d{9,11}$/.test(str)) return Number(str) * 1000;

  // ISO / parseable strings
  const ts = Date.parse(str);
  if (!Number.isNaN(ts)) return ts;

  // Relative: "2 days ago", "3 hours ago", "1 week ago", "Posted 3d ago"
  const m = str.match(/(\d+)\s*(d|day|h|hour|w|week|month)s?(?:\s+ago)?$/i);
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
 * UNVERIFIED — Internshala's API shape is not confirmed. The site may return
 * HTML fragments (server-rendered) rather than JSON for job cards. Both cases
 * handled via DOM fallback below. These API field names are guesses only.
 */
function normaliseApiJob(j) {
  const id   = j?.id || j?.job_id || j?.internship_id || '';
  const slug = j?.slug || j?.title_slug || '';

  // UNVERIFIED — Internshala URL patterns for jobs vs. internships.
  // Jobs: /jobs/details/<id>/<slug>  |  Internships: /internship/detail/<id>/<slug>
  const url = slug && id
    ? `${BASE_URL}/jobs/details/${id}/${slug}/`
    : (typeof j?.url === 'string' ? j.url : (id ? `${BASE_URL}/jobs/${id}/` : ''));

  // UNVERIFIED — company field names
  const company = j?.company_name || j?.company?.name || j?.employer_name || '';

  // UNVERIFIED — location field names; Internshala also has "Work from home" flag
  const wfh  = j?.work_from_home === true || j?.work_from_home === 1;
  const locs = j?.location_names || j?.locations || [];
  const location = wfh ? 'Work from Home'
    : Array.isArray(locs)
      ? locs.map(l => (typeof l === 'string' ? l : (l?.name || ''))).filter(Boolean).join(', ')
      : (typeof j?.location === 'string' ? j.location : '');

  // UNVERIFIED — stipend/salary field names; Internshala shows monthly stipend.
  // Salary for jobs is in a different unit (LPA or monthly) — treat conservatively.
  const salaryRaw = j?.stipend?.salaryValue ?? j?.salary ?? j?.ctc ?? null;
  const salary = salaryRaw != null
    ? { min: Number(salaryRaw), max: Number(salaryRaw), currency: j?.currency || 'INR' }
    : null;

  // UNVERIFIED — date field names
  const postedAt = parseInternshalaDate(j?.posted_on || j?.start_date || j?.published_at || j?.created_at);

  return {
    title:       j?.title || j?.profile || j?.job_title || '',
    url,
    company,
    location,
    postedAt,
    salary,
    description: typeof j?.description === 'string' ? j.description : '',
  };
}

function extractJobsFromPayload(payload) {
  // UNVERIFIED shapes — Internshala's Ajax responses may differ significantly.

  // { internships_meta: [...] }  UNVERIFIED — common Internshala Ajax shape
  const meta = payload?.internships_meta;
  if (Array.isArray(meta)) return meta.map(normaliseApiJob);

  // { jobs_meta: [...] }  UNVERIFIED
  const jobsMeta = payload?.jobs_meta;
  if (Array.isArray(jobsMeta)) return jobsMeta.map(normaliseApiJob);

  // { data: { jobs: [...] } }
  const nested = payload?.data?.jobs;
  if (Array.isArray(nested)) return nested.map(normaliseApiJob);

  // { jobs: [...] }
  if (Array.isArray(payload?.jobs)) return payload.jobs.map(normaliseApiJob);

  // { data: [...] }
  if (Array.isArray(payload?.data)) return payload.data.map(normaliseApiJob);

  return [];
}

// ── Scraper (single keyword pass) ─────────────────────────────────────

/**
 * DRAFT — not called. See ToS warning at top of file.
 * Scrape Internshala for one keyword query.
 * API interception is primary; DOM scraping is a TRUE fallback used only when
 * a page yields zero API-intercepted results.
 */
async function scrapeInternshala(page, query, location, maxPages, verbose) {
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

  // UNVERIFIED — Internshala job search URL. The site uses path-based routing:
  //   Internships: /internship/search/<keyword>-<location>-internship/
  //   Jobs:        /jobs/search/<keyword>-jobs/
  // Keyword + location encoding is non-standard — verify on live site.
  // Using query params as a simpler starting point (may not work).
  const params = new URLSearchParams();
  if (query)    params.set('keywords', query);    // UNVERIFIED param name
  if (location) params.set('location', location); // UNVERIFIED param name

  // UNVERIFIED — jobs URL vs. internships URL (the target here is full-time jobs).
  const startUrl = `${BASE_URL}/jobs/search/?${params.toString()}`;
  if (verbose) console.log(`  [internshala] navigating to: ${startUrl}`);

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

    // DOM fallback — TRUE fallback: only when API found nothing on this page.
    // Internshala is largely server-rendered so DOM fallback may be the primary
    // path in practice — field names below are all UNVERIFIED.
    if (pageApiJobs.length === 0) {
      if (verbose) console.log(`  [internshala] page ${pageNum} — 0 API intercepts, trying DOM fallback`);

      // UNVERIFIED — CSS selectors for Internshala job cards.
      const domJobs = await page.evaluate((baseUrl) => {
        const cards = document.querySelectorAll(
          // UNVERIFIED selectors — inspect the live Internshala DOM before trusting.
          '.internship_meta, .job_meta, [id^="internship_"], [id^="job_"], .individual_internship',
        );
        if (!cards.length) return [];
        return Array.from(cards).map(card => {
          // UNVERIFIED inner element selectors for Internshala
          const titleEl = card.querySelector('.profile, .job-title, h3, h4, [class*="title"]');
          const compEl  = card.querySelector('.company_name, .employer-name, [class*="company"]');
          const locEl   = card.querySelector('.location_link, .location, [class*="location"]');
          const dateEl  = card.querySelector('.status-info, .posted-date, [class*="date"], time');
          // UNVERIFIED — Internshala link format inside job cards
          const linkEl  = card.querySelector('a.view_detail_button, a[href*="/jobs/details/"], a[href*="/internship/detail/"]');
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
          postedAt: parseInternshalaDate(j.postedRaw),
          salary:   null,
          description: '',
        });
      }
    }

    if (verbose) console.log(`  [internshala] page ${pageNum} — ${rawJobs.length} raw so far`);

    if (pageNum >= maxPages) break;

    // UNVERIFIED — Next page selectors for Internshala pagination.
    const nextBtn = page.locator([
      'a.next_page',
      'a[rel="next"]',
      'a:has-text("Next")',
      '[aria-label="Next page"]',
    ].join(', ')).first();

    const nextVisible = await nextBtn.isVisible({ timeout: 3_000 }).catch(() => false);
    if (!nextVisible) {
      if (verbose) console.log('  [internshala] no Next button — end of results');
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

// ── Main (DRAFT — not called at module level, see ToS warning) ─────────

/**
 * This function is intentionally NOT called at module level.
 * The isMainModule guard is absent by design — see the WARNING block at the
 * top of this file. Do not add a top-level call until the ToS decision is made.
 */
async function main() {
  const opts   = parseArgs(process.argv);
  const config = loadConfig();

  const keywords = opts.query ? [opts.query] : allKeywords(config);
  const searchLocation = opts.location || '';

  const titleFilter    = buildTitleFilter(config?.title_filter);
  const locationFilter = buildLocationFilter(config?.location_filter);
  const contentFilter  = buildContentFilter(config?.content_filter);
  const salaryFilter   = buildSalaryFilter(config?.salary_filter);

  const { seen: seenUrls } = loadSeenUrls();
  const date   = localToday();
  const cutoff = Date.now() - opts.sinceDays * 86_400_000;

  console.log(`Internshala scan — keywords: ${keywords.length} | since: ${opts.sinceDays}d${opts.dryRun ? ' | DRY RUN' : ''}`);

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
      if (opts.verbose) console.log(`  [internshala] keyword: "${kw}"`);
      const kwJobs = await scrapeInternshala(page, kw, searchLocation, opts.pages, opts.verbose);
      allRaw.push(...kwJobs);
      if (opts.verbose) console.log(`    → ${kwJobs.length} raw (${allRaw.length} merged so far)`);

      // Jittered pacing between keyword searches.
      if (i < keywords.length - 1) {
        const delay = jitterMs();
        if (opts.verbose) console.log(`  [internshala] pacing ${Math.round(delay)}ms before next keyword`);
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
  console.log(`Internshala Scan — ${date}`);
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

// ── NO ENTRYPOINT — intentional ────────────────────────────────────────
//
// The isMainModule() guard is deliberately absent from this file.
// main() is defined above but NOT called here.
// This ensures the scraper cannot be invoked by accident before the ToS
// decision documented in the WARNING block at the top of this file is made.
//
// To make this runnable after an affirmative decision, add:
//
//   import { isMainModule } from './lib/is-main-module.mjs';
//   if (isMainModule(import.meta.url)) {
//     main().catch(err => { console.error('Fatal:', err.message); process.exit(1); });
//   }
//
// ── export for review/testing if needed (does not make it executable) ──
export { main as _internshalaMain };
