#!/usr/bin/env node
/**
 * archive-posting.mjs — Save a live job posting as PDF before it disappears.
 *
 * Job postings vanish after they're filled, reposted, or companies reorganise.
 * This captures the fully-rendered page via Playwright so you always have the
 * original requirements for interview prep and salary negotiation evidence.
 *
 * Usage:
 *   node archive-posting.mjs <url>
 *   node archive-posting.mjs <url> --company=Anthropic --role=senior-ai-engineer
 *   node archive-posting.mjs <url> --report=042    Key the capture to report #42
 *   node archive-posting.mjs --pipeline          Archive pending URLs in data/pipeline.md
 *   node archive-posting.mjs --dry-run <url>     Preview filename without saving
 *
 * Output:    jds/YYYY-MM-DD_company-slug_role-slug_{sha256(url)[0:16]}.pdf
 *            jds/NNN-YYYY-MM-DD_company-slug_role-slug_{sha256(url)[0:16]}.pdf   (with --report)
 *            Add -2, -3, etc. before .pdf when the filename already exists.
 * Reference: local:jds/{filename}  (paste into pipeline.md)
 *
 * Prefer --report. Without it the capture can only be found again by rebuilding
 * its filename from today's date and the scraped company and role, so it stops
 * resolving the next day. outcome.mjs looks captures up by report number.
 */

import { open, unlink, readFile } from 'fs/promises';
import { createHash, randomUUID } from 'crypto';
import { existsSync, linkSync, lstatSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { getCareerOpsRoot, resolvePipelinePath } from './path-resolver.mjs';
import { entryPosting, entryUrl, pipelineEntries } from './lib/pipeline-md.mjs';
import { captureSlug, reportPrefix } from './jd-capture.mjs';
import { rejectPrivateOrInvalid, validateUrlSecurity } from './liveness-browser.mjs';
import { cloudflareInterstitial } from './liveness-core.mjs';
import { validateFlags } from './lib/cli-flags.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { localToday } from './lib/local-today.mjs';
import { detectNonContentMarker, MIN_ARCHIVE_CHARS } from './check-jd-archive.mjs';
import { renameSyncWithRetry } from './lib/rename-retry.mjs';
import { browserLaunchOptions } from './lib/browser-launch.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const DATA_ROOT = getCareerOpsRoot();
const JDS_DIR = join(DATA_ROOT, 'jds');
const PIPELINE_PATH = resolvePipelinePath(DATA_ROOT);

const KNOWN_FLAGS = ['--company', '--role', '--report', '--pipeline', '--dry-run', '--failures-ok', '--help', '-h'];
const VALUE_FLAGS = ['--company', '--role', '--report'];

// A real posting page's rendered text — title, description, requirements,
// nav/footer boilerplate — is reliably in the thousands of characters. A
// genuine login-wall/404/paywall/challenge page is typically a couple of
// sentences. A real posting can still legitimately CARRY one of those phrases
// incidentally (e.g. a sidebar "sign in to save this job" prompt next to a
// full JD) — refusing on phrase match alone would then reject a real capture.
// Gating on total length as well means the marker only fires when the whole
// page IS essentially the wall, not when a real posting merely mentions one
// nearby.
const NON_CONTENT_PAGE_MAX_CHARS = 600;

export async function postingPdfText(bytes, { expectedText = '', title = '', company = '', expectedRole = '' } = {}) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: new Uint8Array(bytes), useSystemFonts: true, isEvalSupported: false, verbosity: 0 });
  try {
    const pdf = await task.promise;
    if (pdf.numPages > 50) throw new Error('refusing to archive: PDF exceeds 50 pages');
    let text = '';
    const pageTexts = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      const pageText = content.items.map(item => 'str' in item ? item.str : '').join(' ');
      pageTexts.push(pageText);
      text += pageText + '\n';
      page.cleanup();
      if (text.length > 300000) throw new Error('refusing to archive: PDF text exceeds the posting limit');
    }
    if (text.trim().length < MIN_ARCHIVE_CHARS) throw new Error('refusing to archive: PDF has insufficient readable posting text');
    const marker = pageTexts.map(pageText => pageText.trim().length <= NON_CONTENT_PAGE_MAX_CHARS ? detectNonContentMarker(pageText) : null).find(Boolean) ?? null;
    if (marker) throw new Error(`refusing to archive: PDF ${marker.reason}`);
    const normalize = value => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
    const extracted = normalize(text);
    const rendered = normalize(expectedText);
    const wantedRole = normalize(expectedRole);
    if (wantedRole && !extracted.includes(wantedRole)) {
      throw new Error('refusing to archive: PDF lost the expected job title');
    }
    for (const value of [title, company]) {
      const wanted = normalize(value);
      if (wanted && rendered.includes(wanted) && !extracted.includes(wanted)) {
        throw new Error('refusing to archive: PDF lost the rendered job title or employer');
      }
    }
    const unique = [...new Set(expectedText.toLowerCase().match(/\p{L}{5,}/gu) ?? [])];
    const stride = Math.max(1, unique.length / 150);
    const expected = Array.from({ length: Math.min(150, unique.length) }, (_, i) => unique[Math.floor(i * stride)]);
    if (expected.length && expected.filter(word => extracted.includes(normalize(word))).length / expected.length < 0.8) {
      throw new Error('refusing to archive: PDF lost the rendered posting description');
    }
    return text.trim();
  } finally {
    await task.destroy();
  }
}

// A Cloudflare interstitial is recognised by its title instead
// (cloudflareInterstitial, liveness-core.mjs): a site-branded challenge body
// can run past NON_CONTENT_PAGE_MAX_CHARS and use none of the phrases
// detectNonContentMarker knows ("Humans only", "Ray ID:"), so the body check
// never fires on it (#6713). A challenge the browser passes reloads the real
// posting under its own title, and that capture is kept.

/**
 * A scheduled run treats a bot-block or closed page as a posting that cannot
 * be archived, not as a fault in the step. With the flag a per-URL failure
 * exits 0; a crash or a failed write still exits 1.
 */
export function archiveExitCode(failed, { failuresOk = false, storageFailed = 0 } = {}) {
  return storageFailed > 0 || (failed > 0 && !failuresOk) ? 1 : 0;
}

const STORAGE_ERROR_CODES = new Set(['EACCES', 'EPERM', 'EROFS', 'ENOSPC', 'EDQUOT', 'EEXIST', 'ENOTDIR', 'EISDIR', 'EIO', 'EMFILE', 'ENFILE', 'ENAMETOOLONG', 'ELOOP', 'EBUSY']);

function storageError(err) {
  err.storage = true;
  return err;
}

/** A filesystem fault, which --failures-ok must not hide. */
export function isStorageError(err) {
  return STORAGE_ERROR_CODES.has(err?.code);
}

/**
 * Archive each target in turn. A posting that fails is counted and the run goes
 * on; a lost browser throws, so --failures-ok cannot report it as success.
 */
export async function archiveTargets(browser, targets, archive) {
  const results = [];
  let failed = 0;
  let storageFailed = 0;
  for (const { url, company, role } of targets) {
    try {
      results.push(await archive(browser, url, { company, role }));
    } catch (err) {
      console.error(`   ❌  Failed: ${err.message.split('\n')[0]}`);
      if (!browser.isConnected()) throw err;
      results.push({ url, error: err.message });
      failed++;
      if (err.storage || isStorageError(err)) storageFailed++;
    }
  }
  return { results, failed, storageFailed };
}

// ── CLI parsing ──────────────────────────────────────────────────────────────

const HELP_TEXT = `
╔══════════════════════════════════════════════════════════════════╗
║           career-ops — Job Posting Archiver                     ║
╚══════════════════════════════════════════════════════════════════╝

  Save a live job posting as PDF before it disappears.

  USAGE
    node archive-posting.mjs <url>
    node archive-posting.mjs <url> --company=Anthropic --role=senior-ai-engineer
    node archive-posting.mjs --pipeline     Archive all pending URLs in data/pipeline.md
    node archive-posting.mjs --dry-run <url>

  OPTIONS
    --company <name>   Override auto-detected company name
    --role <title>     Override auto-detected role title
    --report <num>     Key the capture to a report/tracker number (recommended)
    --pipeline         Archive all pending (- [ ]) entries in data/pipeline.md
    --dry-run          Preview filename without saving
    --failures-ok      Exit 0 when postings failed to archive, not their storage (a scheduled run)
    --help             Show this help

  OUTPUT
    jds/YYYY-MM-DD_company-slug_role-slug_{sha256(url)[0:16]}.pdf
    jds/NNN-YYYY-MM-DD_company-slug_role-slug_{sha256(url)[0:16]}.pdf     with --report
    Add -2, -3, etc. before .pdf when the filename already exists.

  WHY --report
    Without it, a capture is only findable by rebuilding its filename from
    today's date and the scraped company and role, so it stops resolving the
    next day. outcome.mjs looks captures up by report number.

  PIPELINE REFERENCE (paste into pipeline.md or reports/)
    local:jds/{filename}

  EXAMPLES
    node archive-posting.mjs "https://jobs.ashbyhq.com/anthropic/abc123"
    node archive-posting.mjs "https://boards.greenhouse.io/openai/jobs/456" --company=OpenAI
    node archive-posting.mjs "https://jobs.lever.co/acme/xyz" --report=42
    node archive-posting.mjs --pipeline
    npm run archive -- "https://jobs.lever.co/elevenlabs/abc"
`;

let targetUrl = null;
let overrideCompany = null;
let overrideRole = null;
let pipelineMode = false;
let dryRun = false;
let failuresOk = false;
let reportNum = null;

// Parsing lives in a function, not at module scope, so importing this file for
// its exports doesn't read process.argv or call process.exit — the repo's
// standard direct-run guard at the bottom is what invokes it.
function parseCliArgs(args) {
  // Reject a mistyped flag (--comany, --reprot) before any work, and handle
  // --help/-h wherever they appear. Inside the function, not at module scope:
  // this file is imported for its exports (test-all.mjs does), and a
  // module-scope call would read the IMPORTER's argv and exit(1) on flags that
  // are perfectly valid for it.
  validateFlags(args, KNOWN_FLAGS, HELP_TEXT, {
    valueFlags: VALUE_FLAGS,
    requireOperand: true,
  });

  if (args.length === 0) {
    console.log(HELP_TEXT);
    process.exit(0);
  }

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--pipeline') {
      pipelineMode = true;
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--failures-ok') {
      failuresOk = true;
    } else if (arg.startsWith('--company=')) {
      overrideCompany = arg.slice('--company='.length).trim();
    } else if (arg === '--company') {
      // The old `args[i + 1]` truthiness check consumed the NEXT flag as the
      // company name whenever --company was given with no value (e.g.
      // `--company --pipeline` set overrideCompany to "--pipeline" and left
      // pipeline mode off, silently, at exit 0 (#3087)). A value that starts
      // with `--` is another flag, not a company name.
      if (args[i + 1] === undefined || args[i + 1].startsWith('--')) {
        console.error('--company requires a value.');
        process.exit(1);
      }
      overrideCompany = args[++i].trim();
    } else if (arg.startsWith('--role=')) {
      overrideRole = arg.slice('--role='.length).trim();
    } else if (arg === '--role') {
      if (args[i + 1] === undefined || args[i + 1].startsWith('--')) {
        console.error('--role requires a value.');
        process.exit(1);
      }
      overrideRole = args[++i].trim();
    } else if (arg.startsWith('--report=')) {
      reportNum = arg.slice('--report='.length).trim();
    } else if (arg === '--report') {
      // Consume the value explicitly. Left unconsumed it would fall through to the
      // bare-argument branch below and be mistaken for the URL. Consume it even
      // when absent: a trailing `--report` used to be dropped silently, archiving
      // the posting with no report prefix — unfindable, which is the failure this
      // flag exists to prevent. The empty string reaches the validator below and
      // exits non-zero instead.
      reportNum = args[++i]?.trim() ?? '';
    } else if (!arg.startsWith('--') && !targetUrl) {
      targetUrl = arg;
    }
  }

  if (reportNum !== null) {
    if (!/^\d+$/.test(reportNum) || Number(reportNum) <= 0) {
      console.error(`Invalid --report value: "${reportNum}". Expected a positive report number.`);
      process.exit(1);
    }
    if (pipelineMode) {
      console.error('--report applies to a single posting; it cannot be combined with --pipeline.');
      process.exit(1);
    }
  }

  if (!pipelineMode && !targetUrl) {
    console.error('No URL provided. Run with --help for usage.');
    process.exit(1);
  }
}

// ── Utilities ────────────────────────────────────────────────────────────────

// The LOCAL calendar day. This names the capture file, and AGENTS.md is explicit
// that a date-named capture "stops resolving the day after it is written" -- with
// the UTC day an evening run west of Greenwich writes TOMORROW's date, so the
// name is already stale at the moment it is created, before a single day passes.
function today() {
  return localToday();
}

/**
 * Build the capture filename. With --report the name leads with the zero-padded
 * report number, which is what makes the capture findable later: the date and
 * the scraped company/role all change between runs, the report number does not.
 */
function captureFilename(company, role, url) {
  const identity = createHash('sha256').update(url).digest('hex').slice(0, 16);
  // A company with no letter or digit, such as the `?` placeholder for an
  // unknown employer, has no slug. It is filed as `unknown`, the name a posting
  // gets when no company was detected at all: an empty field (`015-…__role_…`)
  // matched no lookup, so outcome.mjs reported the posting missing after
  // archiving it, and archived it again on every run.
  const base = `${today()}_${captureSlug(company) || 'unknown'}_${captureSlug(role)}_${identity}.pdf`;
  return reportNum ? `${reportPrefix(reportNum)}-${base}` : base;
}

// Whole words only (plural allowed), so a company like "Headway" is not read as a
// role for containing "head". "Engineering" stays a role word, as it was before
// the whole-word rule ("Data Engineering | Acme").
const ROLE_KEYWORDS = /\b(?:engineer(?:s|ing)?|(?:manager|director|analyst|scientist|designer|developer|lead|head|vp|president|officer|specialist|architect)s?)\b/i;

/**
 * Try to extract company/role from the rendered page title.
 * Handles common ATS patterns:
 *   "Senior AI Engineer at Anthropic"   → role + company
 *   "Anthropic | Senior AI Engineer"    → company + role
 *   "Senior AI Engineer - Anthropic"    → role + company
 *   "Acme - Senior Engineer"            → company + role (Lever)
 *
 * The company is one END of the title, never a middle piece: a role often
 * carries its own separator ("Customer Success Manager - Dutch Speaking -
 * Teamtailor", "Engineer | Platform | Acme"), and splitting at the first
 * separator filed such a capture under "Dutch Speaking - Teamtailor". The
 * other segments, with their separators, stay the role.
 */
export function parsePageTitle(title) {
  if (!title) return { company: null, role: null };

  // Strip common ATS platform suffixes after any separator the split below
  // recognises, so "Engineer — Greenhouse" does not name Greenhouse the company.
  const cleaned = title
    .replace(/\s*[|–—-]\s*(greenhouse|lever|ashby|workday|linkedin|indeed|wellfound|angellist)\s*$/i, '')
    .trim();

  // "Role at Company"
  const atMatch = cleaned.match(/^(.+?)\s+at\s+(.+)$/i);
  if (atMatch) return { role: atMatch[1].trim(), company: atMatch[2].trim() };

  // Segments and the separators between them, alternating: [seg, sep, seg, …].
  // A hyphen separates only with spaces around it, so "Co-Founder" stays whole.
  const parts = cleaned.split(/(\s*[|–—]\s*|\s+-\s+)/);
  if (parts.length < 3) return { company: null, role: cleaned };

  const first = parts[0].trim();
  const last = parts[parts.length - 1].trim();
  const companyFirst = { company: first, role: parts.slice(2).join('').trim() };
  const companyLast = { company: last, role: parts.slice(0, -2).join('').trim() };

  // The end that reads like a job title is the role; the other end is the company.
  const firstIsRole = ROLE_KEYWORDS.test(first);
  const lastIsRole = ROLE_KEYWORDS.test(last);
  if (lastIsRole && !firstIsRole) return companyFirst;
  if (firstIsRole && !lastIsRole) return companyLast;

  // Undecided: "Company | Role" / "Company – Role" lead with the company,
  // "Role - Company" ends with it.
  return /[|–—]/.test(cleaned) ? companyFirst : companyLast;
}

/**
 * Extract company from known ATS URL patterns as a fallback when the page
 * title doesn't yield a clear company name.
 */
function extractCompanyFromUrl(url) {
  try {
    const { hostname, pathname } = new URL(url);
    const parts = pathname.split('/').filter(Boolean);
    if (hostname === 'boards.greenhouse.io') return parts[0] || null;
    if (/^jobs\.(eu\.)?lever\.co$/.test(hostname)) return parts[0] || null;
    if (hostname === 'jobs.ashbyhq.com') return parts[0] || null;
    if (hostname === 'app.dover.io') return parts[0] || null;
    return null;
  } catch {
    return null;
  }
}

// ── Pipeline URL extraction ──────────────────────────────────────────────────

/**
 * Parse data/pipeline.md and return pending entries.
 * Handles both plain and annotated forms:
 *   - [ ] https://example.com/job/123
 *   - [ ] https://example.com/job/456 | Acme Corp | Senior PM
 */
async function extractPipelineEntries() {
  if (!existsSync(PIPELINE_PATH)) {
    console.error(`${PIPELINE_PATH} not found. Add URLs there first.`);
    process.exit(1);
  }

  const content = await readFile(PIPELINE_PATH, 'utf-8');
  return pipelineEntries(content)
    .filter(entry => !entry.finished && entryPosting(entry) && entryUrl(entry))
    .map(entry => {
      const { company, role } = entryPosting(entry);
      return { url: entryUrl(entry), company: company || null, role: role || null };
    });
}

// ── Core archive function ────────────────────────────────────────────────────

/**
 * Register the egress guard on a Playwright context.
 *
 * Registered on the *context* rather than the page: a route bound to a single
 * page doesn't cover requests the flow makes outside it, and the context is
 * what owns the whole navigation. Both layers of the shared guard run here —
 * the literal-host check first (cheap, no network), then the DNS re-check that
 * catches a public hostname resolving into private space.
 *
 * @param {import('playwright').BrowserContext} context - Context to guard.
 */
export async function installEgressGuard(context) {
  await context.route('**/*', async (route) => {
    const requestUrl = route.request().url();

    const verdict = rejectPrivateOrInvalid(requestUrl);
    if (verdict) {
      console.warn(`   Blocked request to restricted destination: ${requestUrl} (${verdict.reason})`);
      return route.abort('blockedbyclient');
    }

    try {
      await validateUrlSecurity(requestUrl);
      return route.continue();
    } catch (err) {
      console.warn(`   Blocked request to restricted destination (DNS): ${requestUrl} - ${err.message}`);
      return route.abort('blockedbyclient');
    }
  });
}

// A JD is archived whole; the extractor's 12,000-character default would cut a long Workday posting.
const WORKDAY_ARCHIVE_TEXT_CAP = 200_000;

const escapeHtml = value => String(value).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// Workday serves Cloudflare's 429 "Security Check" to the headless browser, so
// the posting is read from its public CXS endpoint (the scanner's curl path,
// CAREER_OPS_WORKDAY_CURL) and only rendered locally. null = not Workday or the
// API read was inconclusive; the caller then navigates as for any other host.
async function readWorkdayPosting(url, fetchJd) {
  const { workdayCxsUrl, fetchJdViaKnownApi } = await import('./browser-extract.mjs');
  if (!workdayCxsUrl(url)) return null;
  try {
    const posting = await (fetchJd ?? fetchJdViaKnownApi)(url, WORKDAY_ARCHIVE_TEXT_CAP);
    // A posting often closes after the user applies, which is when its archive
    // is needed: a closed posting is archived from the text Workday still
    // serves, with the closure stated for whoever reads the archive.
    const text = !posting?.closed ? posting?.text
      : posting.closedPostingText && `Posting closed (${posting.evidence})\n\n${posting.closedPostingText}`;
    return posting?.title && text ? { ...posting, text } : null;
  } catch {
    return null;
  }
}

export async function archiveUrl(browser, url, { company: companyHint, role: roleHint, fetchJd } = {}) {
  console.log(`\n🔗  ${url}`);

  // Refuse before launching any navigation, so an obviously-internal target
  // never reaches Playwright at all.
  const preGuard = rejectPrivateOrInvalid(url);
  if (preGuard) {
    throw new Error(`refusing to archive restricted destination: ${preGuard.reason}`);
  }

  const context = await browser.newContext();
  await installEgressGuard(context);
  const page = await context.newPage();

  try {
    const posting = await readWorkdayPosting(url, fetchJd);
    let httpStatus, pageTitle, h1Text, bodyText;
    if (posting) {
      httpStatus = 200;
      pageTitle = posting.title;
      h1Text = posting.title;
      bodyText = `${posting.title}\n\n${posting.text}`;
      await page.setContent(`<!doctype html><meta charset="utf-8"><title>${escapeHtml(posting.title)}</title><h1>${escapeHtml(posting.title)}</h1><div style="white-space:pre-wrap">${escapeHtml(posting.text)}</div>`);
    } else {
      const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      httpStatus = response?.status() ?? 0;

      // Re-check where we actually landed (defence-in-depth after the route guard).
      const postGuard = rejectPrivateOrInvalid(page.url());
      if (postGuard) {
        throw new Error(`refusing to archive restricted destination after redirect: ${postGuard.reason}`);
      }

      // Give SPAs (Ashby, Lever, Workday) time to hydrate
      await page.waitForTimeout(2000);

      pageTitle = await page.title();
      h1Text = await page.$eval('h1', el => el.innerText.trim()).catch(() => '');
      // Fail closed: a rejected evaluate() means the content is unknown, not empty.
      bodyText = await page.evaluate(() => document.body?.innerText ?? '');
    }
    const urlCompany = extractCompanyFromUrl(url);
    if (!bodyText.trim()) {
      throw new Error('refusing to archive: page has no visible text');
    }
    const expectedRole = overrideRole || roleHint || '';
    if (expectedRole) {
      const normalize = value => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
      if (!normalize(bodyText).includes(normalize(expectedRole))) {
        throw new Error('refusing to archive: rendered page does not contain the expected job title');
      }
    }
    const nonContentMarker = bodyText.length <= NON_CONTENT_PAGE_MAX_CHARS
      ? detectNonContentMarker(bodyText)
      : null;
    if (nonContentMarker) {
      throw new Error(`refusing to archive: page ${nonContentMarker.reason}`);
    }

    // Parse page title first — it usually has "Role | Company" or "Company | Role".
    // Fall back to h1 for the role when the page title doesn't yield one cleanly.
    const detected = parsePageTitle(pageTitle);
    const resolvedCompany = overrideCompany || companyHint || detected.company || urlCompany || 'unknown';
    const resolvedRole = overrideRole || roleHint || detected.role || h1Text || 'job';

    // Strip noisy prefixes common on Greenhouse/Lever ("Job Application for …")
    const company = resolvedCompany.replace(/^job\s+application\s+for\s+/i, '').trim();
    const role = resolvedRole.replace(/^job\s+application\s+for\s+/i, '').trim();

    console.log(`   Company: ${company}`);
    console.log(`   Role:    ${role}`);
    if (httpStatus === 404) {
      throw new Error('refusing to archive: HTTP 404');
    }
    const interstitial = httpStatus >= 400 ? cloudflareInterstitial(pageTitle) : null;
    if (interstitial) {
      throw new Error(`refusing to archive: HTTP ${httpStatus} Cloudflare ${interstitial} ("${pageTitle.trim()}"), not a posting`);
    }
    if (httpStatus && httpStatus >= 400) {
      console.log(`HTTP ${httpStatus} — page may be closed, archiving anyway`);
    }

    try {
      mkdirSync(JDS_DIR, { recursive: true });
    } catch (err) {
      throw storageError(err);
    }

    await page.emulateMedia({ media: 'screen' });
    const pdfBuffer = await page.pdf({
      format: 'a4',
      printBackground: true,
      margin: { top: '0.5in', right: '0.5in', bottom: '0.5in', left: '0.5in' },
      preferCSSPageSize: false,
    });
    await postingPdfText(pdfBuffer, { expectedText: bodyText, title: h1Text || detected.role || '', company: detected.company || company, expectedRole });

    const baseFilename = captureFilename(company, role, url);
    const token = BigInt('0x' + randomUUID().replaceAll('-', '')).toString();
    const stagedPath = join(JDS_DIR, `.capture-${token}.tmp`);
    let moved = false;
    let filename;
    const file = await open(stagedPath, 'wx').catch(err => { throw storageError(err); });
    try {
      await file.writeFile(pdfBuffer);
      await file.close();
      // Publish complete bytes exclusively, even against writers that do
      // not coordinate with us. A copy would expose a partial PDF again.
      for (let attempt = 0; ; attempt++) {
        filename = attempt ? baseFilename.replace(/\.pdf$/, `-${attempt + 1}.pdf`) : baseFilename;
        try {
          linkSync(stagedPath, join(JDS_DIR, filename));
          break;
        } catch (err) {
          if (err.code === 'EEXIST') continue;
          if (!['EPERM', 'ENOTSUP', 'ENOSYS', 'EXDEV'].includes(err.code)) throw err;
          // The exclusive staging name reserves this numeric suffix for this
          // writer. It is beyond the sequential suffixes used by older writers.
          filename = baseFilename.replace(/\.pdf$/, `-${token}.pdf`);
          const target = join(JDS_DIR, filename);
          if (lstatSync(target, { throwIfNoEntry: false })) throw err;
          renameSyncWithRetry(stagedPath, target);
          moved = true;
          break;
        }
      }
    } catch (err) {
      await file.close().catch(() => {});
      throw storageError(err);
    } finally {
      if (!moved) await unlink(stagedPath).catch(err => console.warn(`Could not remove staged capture: ${err.message}`));
    }
    const reference = `local:jds/${filename}`;
    console.log(`   Output:  jds/${filename}`);

    const sizeKb = (pdfBuffer.length / 1024).toFixed(1);
    console.log(`Saved (${sizeKb} KB)`);
    console.log(`Reference: ${reference}`);

    return { filename, reference, url, size: pdfBuffer.length };

  } finally {
    await context.close();
  }
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  // Build the list of targets upfront
  let targets;
  if (pipelineMode) {
    const entries = await extractPipelineEntries();
    if (entries.length === 0) {
      console.log('No pending (- [ ]) URLs found in data/pipeline.md.');
      return;
    }
    targets = entries;
  } else {
    targets = [{ url: targetUrl, company: null, role: null }];
  }

  if (dryRun) console.log('🔍  Dry-run mode — no files will be saved.\n');

  console.log(`Archiving ${targets.length} posting(s) to jds/`);

  const results = [];
  let failed = 0;
  let storageFailed = 0;

  if (dryRun) {
    // Dry-run: no browser needed — use URL-based detection only
    for (const { url, company, role } of targets) {
      const urlCompany = extractCompanyFromUrl(url);
      const resolvedCompany = overrideCompany || company || urlCompany || 'unknown';
      const resolvedRole = overrideRole || role || 'job';
      const filename = captureFilename(resolvedCompany, resolvedRole, url);
      const reference = `local:jds/${filename}`;
      console.log(`\n🔗  ${url}`);
      console.log(`   Company: ${resolvedCompany}`);
      console.log(`   Role:    ${resolvedRole}`);
      console.log(`   Output:  jds/${filename}`);
      console.log('   (dry-run — not saved)');
      results.push({ url, filename, reference, skipped: true });
    }
  } else {
    // Sequential — project convention: never Playwright in parallel.
    // Loaded here, after --help / --dry-run / a missing pipeline have already
    // returned. A static import made those paths wait on the browser package
    // and crash when it was not installed.
    const { chromium } = await import('./lib/hardened-chromium.mjs');
    const browser = await chromium.launch(browserLaunchOptions({ headless: true }));
    try {
      const tally = await archiveTargets(browser, targets, archiveUrl);
      results.push(...tally.results);
      ({ failed, storageFailed } = tally);
    } finally {
      await browser.close();
    }
  }

  // Summary
  const saved = results.filter(r => !r.error && !r.skipped).length;
  const skipped = results.filter(r => r.skipped).length;

  console.log('\n' + '─'.repeat(62));
  if (dryRun) {
    console.log(`  Dry-run: ${skipped} file(s) would be saved to jds/`);
  } else {
    console.log(`  Archived: ${saved} saved  ${failed} failed`);
  }

  const references = results.filter(r => r.reference);
  if (references.length > 0) {
    console.log('\n  References (paste into pipeline.md or a report header):');
    for (const r of references) {
      console.log(`    ${r.reference}`);
    }
  }
  console.log('─'.repeat(62) + '\n');

  if (archiveExitCode(failed, { failuresOk, storageFailed })) process.exit(1);
}

if (isMainModule(import.meta.url)) {
  parseCliArgs(process.argv.slice(2));
  main().catch(err => {
    console.error('❌  Fatal:', err.message);
    process.exit(1);
  });
}
