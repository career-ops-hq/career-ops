#!/usr/bin/env node
/**
 * browser-extract.mjs — headless Playwright reader for the scan / JD-extraction
 * path (the opt-in alternative to the browser MCP; see #1449).
 *
 * The token cost of the MCP path is `browser_snapshot` streaming a page's whole
 * accessibility tree back to the model on every navigate. This helper renders
 * the same page headlessly and returns COMPACT JSON — just the fields the agent
 * needs — so the model processes a small result instead of a full snapshot.
 *
 * STRICTLY READ-ONLY: it navigates and reads the DOM. No clicks, typing, or form
 * fills — that boundary is exactly what keeps this separate from `apply`.
 *
 * Usage:
 *   node browser-extract.mjs <url> [--mode jd|listing] [--max N] [--max-chars N] [--timeout MS]
 *
 * `--max-chars` overrides the jd-mode text cap (default 12000) — raise it when a
 * long JD would otherwise be truncated at the tail, at the cost of more tokens.
 *
 * Modes:
 *   jd (default) — one posting page → { url, title, text }. `text` is the main
 *                  visible text, whitespace-collapsed and length-capped. For the
 *                  pipeline / oferta / auto-pipeline JD-extraction step.
 *   listing      — a careers/board page → { url, jobs: [{ title, url }] }. Visible
 *                  anchors that look like individual postings, deduped. For scan
 *                  Level 1 (reading a company's open roles).
 *
 * Workday (`*.myworkdayjobs.com`) is read through its public CXS JSON endpoint
 * instead of the rendered page: Workday hydrates the JD into a virtualized DOM
 * that readDom() below cannot see, so scraping it returned a well-formed result
 * with an EMPTY `text` — indistinguishable, to a caller, from a posting that
 * genuinely has no content. Same API family scan.mjs already uses for Workday
 * boards (providers/workday.mjs); the per-job URL derivation is reused from
 * liveness-api.mjs so the two cannot drift.
 *
 * Output: compact JSON to stdout. Exit 0 on success; exit 1 on a hard error,
 * printing `{ "error": "...", "code": "..." }` (so a caller/mode can fall back
 * to the MCP path silently). An empty/near-empty jd-mode extraction is one of
 * those hard errors (`code: "empty_text"`) rather than a successful-looking
 * empty JD — the documented silent fallback only fires if the tool actually
 * reports failure. So is a Cloudflare challenge or block page served in place
 * of the posting (`code: "bot_challenge"`), and so is LinkedIn's sign-in wall
 * served in place of a LinkedIn posting (`code: "sign_in_required"`). Reuses
 * liveness-browser.mjs's SSRF host guard and realistic-UA context so it isn't
 * instantly bot-walled.
 */

import { readFileSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { loadYaml } from './lib/yaml-document.mjs';
import { LIVENESS_CONTEXT_OPTIONS, rejectPrivateOrInvalid } from './liveness-browser.mjs';
import { getCareerOpsRoot, getProfilePath } from './path-resolver.mjs';
import { resolveAtsApi, JD_TEXT_API_ATS } from './liveness-api.mjs';
import { resolveHimalayasPosting, retrieveHimalayasPosting } from './himalayas-posting.mjs';
import { evaluateIsolated } from './lib/isolated-evaluate.mjs';
import { automationRefused, automationRefusedBy, fetchJdFromPage, numbersDiffer, postingsAreAmbiguous, sameDocument } from './lib/jd-page-fetch.mjs';
import { isCaptchaPage, markChallenge } from './lib/challenge-page.mjs';
import { reportBodyWords } from './lib/jd-parse.mjs';
import { fetchJson, fetchText, isCloudflareChallenge } from './providers/_http.mjs';
import { classifyLiveness, cloudflareInterstitial, JOB_ID_PATTERN } from './liveness-core.mjs';
import { decodeEntities } from './providers/_html-entities.mjs';
import { HTML_TAG_RE, stripHtmlComments } from './providers/_html-to-text.mjs';
import { isWorkModelOnly } from './providers/greenhouse.mjs';
import { buildLocation } from './providers/hirehive.mjs';
import { isZohoRecordClosed, parseZohoDetailPage } from './providers/zoho-recruit.mjs';
import { extractCandidateOpportunityDetail, extractLocations } from './providers/ultipro.mjs';
import { DEFAULT_USER_AGENT } from './user-agent.mjs';
import { flagValue, hasFlag, validateFlags } from './lib/cli-flags.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { browserLaunchOptions } from './lib/browser-launch.mjs';
import { linkedInCanonicalKey } from './lib/linkedin-url.mjs';

const CAREER_OPS = getCareerOpsRoot();

const DEFAULT_TIMEOUT_MS = 15_000;
const HYDRATION_WAIT_MS = 2_000;
// A page still short after the hydration wait is read again every RENDER_POLL_MS
// until its text stops growing, for up to RENDER_WAIT_MS in all. careers.ibm.com
// was empty at 2 s and complete by 6 s (2026-12-24).
const RENDER_POLL_MS = 500;
const RENDER_WAIT_MS = 10_000;
// How long text that arrived late has to stay the same. The same page held an
// incomplete JobPosting for 2 s before the sections with the requirements came.
const SETTLED_MS = 3_000;
// Growth up to this many characters is a clock or a counter, not more of the JD.
const GROWTH_SLACK_CHARS = 20;
// Playwright's error when the page navigated while page.evaluate() ran: a
// client-side redirect after DOMContentLoaded (careers.ibm.com sends a closed
// posting to /closedjob about two seconds in) or a page that reloads itself.
// The other phrases are Chromium's own, from evaluateIsolated().
const NAVIGATED_DURING_READ_RE = /Execution context was destroyed|because of a navigation|Cannot find context with specified id|Inspected target navigated/i;
const JD_TEXT_CAP = 12_000;     // plenty for a JD; a fraction of a full snapshot
const DEFAULT_LISTING_MAX = 200;
const WORKDAY_TIMEOUT_MS = 10_000;

// Floor below which a jd-mode extraction is treated as failure, not content.
// A posting page whose main text is a couple of sentences is a render we
// missed (SPA shell, consent wall, bot interstitial), never a real JD; the
// cost of being wrong is one silent fallback to the MCP path, whereas the
// cost of NOT failing is an empty JD evaluated as if it were the posting.
// Only jd mode gets this guard: an empty `listing` result is legitimate — a
// company with no open roles.
const MIN_JD_TEXT_CHARS = 200;

// Anchor labels that are navigation chrome, not job postings. Kept small and
// lowercase; matched against the trimmed label.
const NAV_LABEL_STOPWORDS = new Set([
  'home', 'about', 'about us', 'contact', 'contact us', 'login', 'log in', 'sign in',
  'sign up', 'register', 'privacy', 'privacy policy', 'terms', 'cookies', 'cookie policy',
  'careers', 'jobs', 'search', 'menu', 'back', 'next', 'previous', 'apply', 'apply now',
  'learn more', 'read more', 'faq', 'blog', 'news', 'help', 'support', 'english',
]);

/**
 * Resolve the configured scan extractor: `cli` (this helper) or `mcp` (default).
 * Reads `scan.extractor` from config/profile.yml; anything unrecognized — or a
 * missing/unreadable file — yields `mcp` so behavior never breaks. Exported so
 * doctor.mjs reports the same value.
 * @param {string} [profilePath]
 * @returns {'cli'|'mcp'}
 */
export function resolveExtractorMode(profilePath = getProfilePath()) {
  try {
    if (!existsSync(profilePath)) return 'mcp';
    const raw = loadYaml(readFileSync(profilePath, 'utf-8')) || {};
    const v = raw?.scan?.extractor;
    return v === 'cli' ? 'cli' : 'mcp';
  } catch {
    return 'mcp';
  }
}

// Collapse runs of whitespace and cap length so the JD text stays compact.
export function compactText(s, cap = JD_TEXT_CAP) {
  const text = String(s ?? '').replace(/[ \t ]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  if (text.length <= cap) return text;
  if (!(cap > 0)) return '';
  let cut = cap;
  const code = text.charCodeAt(cut - 1);
  if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
  return `${text.slice(0, cut)}…`;
}

/**
 * The one result a JD reader returns when the posting's own source says it is
 * closed: an ATS API flag (Workday `canApply: false`, SmartRecruiters
 * `active: false`, Zoho Recruit's filled state, UKG `OpportunityIsClosed`,
 * Himalayas' 410 expired payload).
 * It is the shape lib/jd-page-fetch.mjs already returns for a closed page,
 * so fetch-jd.mjs, batch/jd-rescue.mjs and every other caller read API and
 * page closures through the same `closed` / `evidence` fields.
 *
 * `text` is empty on purpose. The closure used to be a line inside the JD text,
 * and every caller that read `text` got a live-looking JD: fetch-jd.mjs exited
 * 0 with it. With no text, a caller that never checks `closed` gets nothing to
 * score. The posting's own text, when the source still serves it, rides in
 * `closedPostingText`: only archiving reads it, because a posting often closes
 * after the user applies, and that is when its archive is needed.
 *
 * @param {string} url - the posting URL the caller passed
 * @param {string} title
 * @param {string} evidence - the flag as the source states it, one line
 * @param {string} [closedPostingText]
 */
export function closedPosting(url, title, evidence, closedPostingText = '') {
  return { url, title, text: '', closed: true, evidence, closedPostingText };
}

/**
 * Shape a JD-mode result from the raw DOM read. Pure — exported for tests.
 * @param {{ title?: string, text?: string }} raw
 * @param {string} finalUrl
 */
export function normalizeJd(raw, finalUrl, textCap = JD_TEXT_CAP) {
  // A schema.org JobPosting, when the page ships one, beats the rendered DOM:
  // it is the posting body as the employer published it, not as their template
  // happened to lay it out. On Phenom boards (careers.roche.com) the rendered
  // <main> holds title, location and Apply chrome only — ~300 characters — while
  // the body never becomes visible text at all, so the DOM path emitted a JD
  // with no requirements in it and reported success. Same shape on other
  // template-driven corporate boards, which is why this keys off the standard
  // rather than off a host.
  //
  // Longer wins rather than JSON-LD always winning: plenty of pages carry a
  // stub JobPosting (a one-line summary, or just the title) alongside a fully
  // rendered body, and preferring the stub there would break the common case to
  // fix the rare one.
  const ldText = jdHtmlToText(raw?.jsonLdDescription || '');
  // Normalized length, not raw length: raw DOM text on a chrome-heavy page is
  // mostly repeated newlines ("Apply now\n\n\n\n\n\nSave job\n\n\n\n\n\n..."), which
  // can out-length a shorter-in-raw-HTML but substantive JSON-LD description
  // before either side is compacted. Comparing pre-collapse defeats the whole
  // point of "longer wins". No cap here (Infinity) — only the comparison needs
  // normalizing; the real textCap is still applied below.
  const domText = compactText(String(raw?.text || ''), Infinity);
  const text = ldText.length > domText.length ? ldText : domText;

  const domTitle = compactText(String(raw?.title || ''), Infinity);
  // A title is plain text, not markup: decode entities (twice, as jdHtmlToText does,
  // since JSON-LD is often escaped again) but never strip tags, so a literal
  // "Engineer <C++>" keeps its angle brackets.
  const ldTitle = typeof raw?.jsonLdTitle === 'string' ? decodeEntities(decodeEntities(raw.jsonLdTitle)) : '';
  const resolvedTitle = domTitle || compactText(ldTitle.replace(/\s+/g, ' ').trim(), Infinity);

  return {
    url: finalUrl,
    title: compactText(resolvedTitle, 300),
    text: compactText(text, textCap),
    // For the liveness check in jdFailure() only. `text` has had nav/header/footer
    // stripped, and an expired-posting banner often sits in one of them. Never
    // emitted on the success path.
    bodyText: compactText(raw?.bodyText || '', 4100),
  };
}

/**
 * Map a `*.myworkdayjobs.com` posting URL to its public per-job CXS endpoint,
 * or null for any other URL.
 *
 * Derivation (tenant/shard/site/jobPath -> `/wday/cxs/{tenant}/{site}/job/{path}`)
 * is delegated to liveness-api.mjs's Workday provider so there is exactly one
 * copy of it, including its SSRF guard: every path segment taken from the input
 * URL is charset-validated and ".." -rejected before it reaches the fixed
 * `{tenant}.{shard}.myworkdayjobs.com` host template.
 *
 * @param {string} rawUrl
 * @returns {string|null}
 */
export function workdayCxsUrl(rawUrl) {
  const ats = resolveAtsApi(rawUrl);
  return ats && ats.ats === 'workday' ? ats.apiUrl : null;
}

// Tags whose CLOSE ends a block, so it becomes a line break. `li` is absent on
// purpose: its OPEN tag already emits the break plus a bullet below, and
// breaking on both ends double-spaces every list.
const BLOCK_END_RE = /<\/(p|div|ul|ol|h[1-6]|tr|section|article|blockquote)\s*>/gi;

/**
 * Description markup -> plain text, keeping block structure as newlines. Pure —
 * exported for tests.
 *
 * Not providers/_html-to-text.mjs's htmlToText: that one is tuned for scan
 * payloads and hard-caps at 4000 chars while collapsing ALL whitespace
 * (newlines included) into single spaces. A JD read for evaluation wants the
 * full body up to `--max-chars`, with its paragraph and bullet breaks intact.
 * The entity decoder and the tag matcher ARE shared, so the two cannot drift on
 * the thing that has actually drifted historically (#1555/#1639/#2623).
 *
 * Double-decode for the same reason htmlToText does: payloads often carry
 * entity-escaped markup (`&lt;p&gt;`), and text-level entities only become
 * decodable once the real tags are stripped.
 *
 * @param {unknown} html
 * @returns {string}
 */
export function jdHtmlToText(html) {
  if (typeof html !== 'string' || !html) return '';
  const stripped = stripHtmlComments(decodeEntities(html))
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(BLOCK_END_RE, '\n')
    .replace(HTML_TAG_RE, ' ');
  return decodeEntities(stripped)
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Shape a jd-mode result from a Workday CXS job payload, into the SAME
 * `{ url, title, text }` contract as the scraped path so no caller has to know
 * which route produced it. Pure — exported for tests.
 *
 * Returns null when the payload isn't a job (`jobPostingInfo` missing) or
 * carries no description, so the caller can fall through to the browser rather
 * than emit a confidently empty JD.
 *
 * `url` is the POSTING url the user passed, not the CXS endpoint: it is what
 * ends up in reports and the tracker.
 *
 * The metadata header is prepended to `text` because each of those fields is
 * evaluation signal the rendered page shows and the description alone does not
 * — location for the location filter, `jobReqId` for the tracker's same-title
 * disambiguation rule. `canApply: false` (a posting still served but no longer
 * accepting applications) is not a header line: it returns closedPosting().
 *
 * @param {any} json - parsed CXS response body
 * @param {string} postingUrl
 * @param {number} [textCap]
 */
export function normalizeWorkdayJob(json, postingUrl, textCap = JD_TEXT_CAP) {
  const info = json && typeof json === 'object' ? json.jobPostingInfo : null;
  if (!info || typeof info !== 'object') return null;

  const body = jdHtmlToText(info.jobDescription);

  const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : '');
  const locations = [
    str(info.location),
    ...(Array.isArray(info.additionalLocations) ? info.additionalLocations.map(str) : []),
  ].filter(Boolean);

  const meta = [];
  if (locations.length) meta.push(`Location: ${locations.join(' | ')}`);
  if (str(info.timeType)) meta.push(`Job type: ${str(info.timeType)}`);
  if (str(info.postedOn)) meta.push(`Posted: ${str(info.postedOn)}`);
  if (str(info.jobReqId)) meta.push(`Req ID: ${str(info.jobReqId)}`);
  const title = compactText(str(info.title), 300);
  const text = body ? compactText([meta.join('\n'), body].filter(Boolean).join('\n\n'), textCap) : '';

  // Retain bounded facts from this SAME parsed response. Missing or malformed
  // canApply is unknown, never true; no canonical path is made from the input.
  const hasCanApply = Object.hasOwn(info, 'canApply');
  const jobPostingInfo = {};
  for (const [field, limit] of [['title', 1000], ['jobReqId', 300], ['externalPath', 2048]]) {
    const value = info[field];
    if (Object.hasOwn(info, field) && typeof value === 'string' && value.trim()
        && value.length <= limit && !/[\u0000-\u001f\u007f-\u009f]/u.test(value)) jobPostingInfo[field] = value;
  }
  if (hasCanApply && typeof info.canApply === 'boolean') jobPostingInfo.canApply = info.canApply;
  const sourceFacts = { type: 'workday-cxs', canApplyState: !hasCanApply ? 'absent'
    : typeof info.canApply === 'boolean' ? 'boolean' : 'invalid', jobPostingInfo };

  // Closed is known from the flag alone, with or without a description. The
  // facts ride along: read-known-jd.mjs records them as the closure's evidence.
  if (info.canApply === false) return { ...closedPosting(postingUrl, title, 'Workday canApply: false', text), sourceFacts };
  if (!body) return null;
  return { url: postingUrl, title, text, ...(meta.length && { header: meta.join('\n') }), sourceFacts };
}

/**
 * Read the body of a response no fetcher will use, dropping each chunk as it
 * arrives, and return null. Left unread, a body still arriving keeps its
 * socket open, and with it the process: fetch-jd.mjs exits once nothing is
 * left to run. Fetchers await this inside their try, so the read stays under
 * their abort timer and a body that never ends stops at the same timeout as
 * the rest of the request. Reading, not cancelling: these error bodies are
 * small, while a cancel aborts the request mid-body and undici then opens a
 * new connection that the process waits for (0.1 to 2.5 s on real Greenhouse
 * and Workday misses, Node 24).
 *
 * @param {Response} res
 */
async function discard(res) {
  try {
    const reader = res.body?.getReader();
    while (reader && !(await reader.read()).done) { /* drop the chunk */ }
  } catch { /* cut off by the abort timer, or unreadable */ }
  return null;
}

/** fetchJson(), but an answer that is not JSON keeps its text as `err.body`: a CAPTCHA page can come with HTTP 200. */
async function fetchApiJson(url, opts) {
  const body = await fetchText(url, opts);
  try {
    return JSON.parse(body.replace(/^\uFEFF/, ''));
  } catch (err) {
    throw Object.assign(err, { body });
  }
}

/**
 * Fetch + shape one Workday posting from its CXS endpoint. Returns null for
 * ANY inconclusive outcome (blocked host, redirect, non-200, unparseable or
 * unexpected body, timeout) so the caller falls through to the browser path —
 * where a removed posting still yields the real "this job is no longer
 * available" page rather than a hard error.
 *
 * @param {string} apiUrl
 * @param {string} postingUrl
 * @param {number} textCap
 * @param {number} timeoutMs
 */
async function fetchWorkdayJd(apiUrl, postingUrl, textCap, timeoutMs, onFailure) {
  // Same host as the already-guarded input, but the guard is cheap and this is
  // the request that actually leaves the process.
  if (rejectPrivateOrInvalid(apiUrl)) return null;

  try {
    // The scanner's transport, not a bare fetch(): Cloudflare in front of
    // Workday answers Node's default TLS handshake with a 429 challenge, and
    // providers/_http.mjs sends the handshake it accepts.
    const json = await fetchApiJson(apiUrl, {
      headers: { accept: 'application/json', 'user-agent': DEFAULT_USER_AGENT },
      redirect: 'error', // a redirect off the derived host is not one to follow
      timeoutMs: Math.max(timeoutMs, WORKDAY_TIMEOUT_MS),
    });
    return normalizeWorkdayJob(json, postingUrl, textCap);
  } catch (err) {
    onFailure?.(markChallenge(err));
    return null;
  }
}

/**
 * Shape one Ashby board entry into a jd-mode result. Pure, so the field
 * mapping is unit-testable without a network round trip.
 *
 * Ashby's public API is ORG-level (the whole board), not per-job, so the job
 * is selected here by a case-insensitive `id` compare — mirroring
 * classifyAshbyBoard's match logic without importing it, since that function
 * returns a liveness verdict, not a job record.
 *
 * `descriptionPlain` is already plain text, so it needs no jdHtmlToText pass.
 * The metadata header carries what the rendered page shows and the description
 * does not, same rationale as normalizeWorkdayJob.
 *
 * @param {any} json - parsed board response body
 * @param {string} jobId - the {jobId} path segment from the posting URL
 * @param {string} postingUrl
 * @param {number} [textCap]
 */
export function normalizeAshbyJob(json, jobId, postingUrl, textCap = JD_TEXT_CAP) {
  const jobs = Array.isArray(json?.jobs) ? json.jobs : [];
  const target = String(jobId ?? '').toLowerCase();
  const job = jobs.find((j) => typeof j?.id === 'string' && j.id.toLowerCase() === target);
  if (!job) return null;

  const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : '');
  const body = str(job.descriptionPlain) || jdHtmlToText(job.descriptionHtml);
  if (!body) return null;

  const meta = [];
  if (str(job.location)) meta.push(`Location: ${str(job.location)}`);
  if (Array.isArray(job.secondaryLocations)) {
    const extra = job.secondaryLocations.map((l) => str(l?.location)).filter(Boolean);
    if (extra.length) meta.push(`Additional locations: ${extra.join(' | ')}`);
  }
  if (str(job.employmentType)) meta.push(`Type: ${str(job.employmentType)}`);
  // Remote work model, same precedence providers/ashby.mjs:160 settled on:
  // `workplaceType` wins whenever present and `isRemote` is only the fallback.
  // The two disagree constantly — 52 of 60 sampled ramp postings carry
  // `isRemote: true` beside `workplaceType: "Hybrid"` — so trusting isRemote
  // alone labels office-anchored roles Remote. The fallback still earns its
  // place: `workplaceType` is absent on 41 of 60 sampled openai postings.
  const workplaceType = str(job.workplaceType);
  if (workplaceType) meta.push(`Work model: ${workplaceType}`);
  else if (job.isRemote === true) meta.push('Work model: Remote');
  if (job.isListed === false) meta.push('Not currently listed (isListed: false)');

  // Preserve the actual field from this same parsed job, not an inferred
  // status from wording in the JD. Missing/invalid is never listed=true.
  const hasIsListed = Object.hasOwn(job, 'isListed');
  const sourceFacts = { type: 'ashby-listing', isListedState: !hasIsListed ? 'absent'
    : typeof job.isListed === 'boolean' ? 'boolean' : 'invalid',
    ...(hasIsListed && typeof job.isListed === 'boolean' ? { isListed: job.isListed } : {}) };
  return {
    url: postingUrl,
    title: compactText(str(job.title), 300),
    text: compactText([meta.join('\n'), body].filter(Boolean).join('\n\n'), textCap),
    ...(meta.length && { header: meta.join('\n') }),
    // An unlisted posting can still accept applications. Preserve the observed
    // value as evidence, not a closure verdict.
    sourceFacts,
  };
}

/**
 * Fetch + shape one Ashby posting from its org's job-board API. Returns null
 * for ANY inconclusive outcome (blocked host, non-200, unparseable body, job
 * not found on the board, timeout) so the caller falls through to the browser
 * path, same contract as fetchWorkdayJd.
 *
 * Ashby's public API is ORG-level (the whole board), not per-job — this fetches
 * the board once and picks out `jobId`, mirroring classifyAshbyBoard's match
 * logic (case-insensitive `id` compare) without importing it, since that
 * function returns a liveness verdict, not a job record.
 *
 * @param {string} apiUrl - the org board URL (`resolveAtsApi(url).apiUrl`)
 * @param {string} jobId - the {jobId} path segment from the original URL
 * @param {string} postingUrl
 * @param {number} textCap
 * @param {number} timeoutMs
 */
async function fetchAshbyJd(apiUrl, jobId, postingUrl, textCap, timeoutMs) {
  if (rejectPrivateOrInvalid(apiUrl)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(apiUrl, {
      headers: { accept: 'application/json', 'user-agent': DEFAULT_USER_AGENT },
      redirect: 'error',
      signal: controller.signal,
    });
    if (!res.ok) return await discard(res);
    const json = await res.json();
    return normalizeAshbyJob(json, jobId, postingUrl, textCap);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Shape one Greenhouse per-job payload into a jd-mode result. Pure, same
 * contract as normalizeWorkdayJob/normalizeAshbyJob.
 *
 * `content` is HTML (and HTML-escaped at that), so it goes through
 * jdHtmlToText exactly like Workday's `jobDescription`. `requisition_id` is
 * carried for the tracker's same-title disambiguation rule.
 *
 * `location.name` is the PRIMARY location field and `offices[]` is enrichment
 * — the same precedence providers/greenhouse.mjs:196 applies, reusing its
 * exported isWorkModelOnly so the two cannot drift. Some boards put the work
 * model ("Hybrid", "Distributed") in `location.name` and keep the actual city
 * only in `offices[]`; for exactly those the two are joined, and everywhere
 * else `location.name` stands alone rather than being shadowed by a
 * near-duplicate office entry (a live figma posting carries
 * `location.name: "Berlin, Germany"` beside `offices[0].name: "Berlin, DE "`).
 * Reading `offices[]` alone — as this did before — dropped the `Location:`
 * line entirely for any job whose offices array is empty, which is 7 of 20
 * sampled gitlab postings.
 *
 * The provider pays a separate /offices request for this because the boards
 * LIST endpoint omits offices; the per-job endpoint here returns them inline,
 * so the enrichment is free and can also serve as the fallback when a board
 * ships no `location.name` at all.
 *
 * @param {any} json - parsed boards-api response body
 * @param {string} postingUrl
 * @param {number} [textCap]
 */
export function normalizeGreenhouseJob(json, postingUrl, textCap = JD_TEXT_CAP) {
  const body = jdHtmlToText(json?.content);
  if (!body) return null;

  const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : '');
  const meta = [];
  const offices = Array.isArray(json?.offices) ? json.offices.map((o) => str(o?.name)).filter(Boolean) : [];
  let location = str(json?.location?.name);
  if (offices.length && (!location || isWorkModelOnly(location))) {
    location = [location, ...offices].filter(Boolean).join(' · ');
  }
  if (location) meta.push(`Location: ${location}`);
  if (str(json?.requisition_id)) meta.push(`Req ID: ${str(json.requisition_id)}`);

  return {
    url: postingUrl,
    title: compactText(str(json?.title), 300),
    text: compactText([meta.join('\n'), body].filter(Boolean).join('\n\n'), textCap),
    ...(meta.length && { header: meta.join('\n') }),
  };
}

/**
 * Fetch + shape one Greenhouse posting from its per-job boards-api endpoint.
 * Same failure contract as fetchWorkdayJd/fetchAshbyJd.
 *
 * `content=true` is required — without it the endpoint omits the JD body
 * entirely (same query param providers/greenhouse.mjs uses for its list scan).
 * `content` comes back as HTML, so it goes through jdHtmlToText like Workday's
 * `jobDescription`.
 *
 * @param {string} apiUrl - `resolveAtsApi(url).apiUrl` (no query string)
 * @param {string} postingUrl
 * @param {number} textCap
 * @param {number} timeoutMs
 */
async function fetchGreenhouseJd(apiUrl, postingUrl, textCap, timeoutMs) {
  return normalizeGreenhouseJob(await fetchGreenhouseJson(apiUrl, timeoutMs), postingUrl, textCap);
}

/** The per-job endpoint's own answer, or null. */
async function fetchGreenhouseJson(apiUrl, timeoutMs) {
  const withContent = `${apiUrl}?content=true`;
  if (rejectPrivateOrInvalid(withContent)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(withContent, {
      headers: { accept: 'application/json', 'user-agent': DEFAULT_USER_AGENT },
      redirect: 'error',
      signal: controller.signal,
    });
    if (!res.ok) return await discard(res);
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Shape one Lever posting into a jd-mode result. Pure, same contract as the
 * other normalizers.
 *
 * `descriptionPlain` is already plain text but is only the first slice of the
 * JD. `lists` carries the labeled sections ("Requirements", "Nice to have")
 * as separate HTML blocks, `salaryDescriptionPlain` the pay section, and
 * `additionalPlain` the trailing "Life at …" / benefits / comp copy — all
 * appended in the order the rendered page shows them, or the JD loses its
 * requirements and its comp entirely. The pay section is free text: usually a
 * pay range or a pay-transparency note, but some boards put the whole
 * responsibilities and requirements block in it. The share is
 * not marginal: on a sampled gopuff posting `descriptionPlain` is 760 chars
 * against 938 in `additionalPlain`, and `additionalPlain` is never contained
 * in `descriptionPlain` (checked over 10 postings on two boards). Do NOT also
 * append `openingPlain` / `descriptionBodyPlain`: `descriptionPlain` already
 * equals their concatenation, so adding them duplicates the description.
 *
 * Order is the contract, since compactText truncates the TAIL — a lowered
 * `--max-chars` has to drop boilerplate, not requirements.
 *
 * There is no closed-state check. The public v0 endpoint 404s a closed posting
 * (liveness-api.mjs:91) and emits no `state` field at all on a live one
 * (verified over 10 postings on two boards), so the fetcher's non-OK guard is
 * the whole of it.
 *
 * @param {any} json - parsed postings-api response body
 * @param {string} postingUrl
 * @param {number} [textCap]
 */
export function normalizeLeverJob(json, postingUrl, textCap = JD_TEXT_CAP) {
  if (!json || typeof json !== 'object') return null;

  const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : '');
  const lists = Array.isArray(json.lists)
    ? json.lists
        .map((l) => {
          const heading = str(l?.text);
          const content = jdHtmlToText(l?.content);
          return content ? `${heading ? `${heading}\n` : ''}${content}` : '';
        })
        .filter(Boolean)
        .join('\n\n')
    : '';
  // Lever can leave the plain-text fields empty while still serving the HTML.
  const intro = str(json.descriptionPlain) || jdHtmlToText(json.description);
  const pay = str(json.salaryDescriptionPlain) || jdHtmlToText(json.salaryDescription);
  const closing = str(json.additionalPlain) || jdHtmlToText(json.additional);
  const body = [intro, lists, pay, closing].filter(Boolean).join('\n\n');
  if (!body) return null;

  const meta = [];
  // `location` holds one city, and can be empty; every city of a multi-location
  // req is in `allLocations`, which repeats the primary.
  const all = Array.isArray(json?.categories?.allLocations) ? json.categories.allLocations : [];
  const places = new Map();
  for (const place of [json?.categories?.location, ...all].map(str)) {
    if (place && !places.has(place.toLowerCase())) places.set(place.toLowerCase(), place);
  }
  const [primary, ...extra] = places.values();
  if (primary) meta.push(`Location: ${primary}`);
  // Capped: dozens of offices would count toward the thin-posting word and
  // character floors, and use up the text cap meant for the description.
  if (extra.length > 5) extra.splice(5, Infinity, `+${extra.length - 5} more`);
  if (extra.length) meta.push(`Additional locations: ${extra.join(' | ')}`);
  if (str(json?.categories?.team)) meta.push(`Team: ${str(json.categories.team)}`);
  const workplaceType = str(json.workplaceType);
  if (workplaceType && workplaceType.toLowerCase() !== 'unspecified') meta.push(`Work model: ${workplaceType}`);

  // The added lines must never be what pushes a posting over the cap: a cut text
  // is refused as a partial JD, so near the cap only Location and Team are written.
  const compose = (lines) => [lines.join('\n'), body].filter(Boolean).join('\n\n');
  // By length: a description that itself ends in `…` can equal its own cut text.
  const fits = (text) => compactText(text, Number.MAX_SAFE_INTEGER).length <= textCap;
  const short = meta.filter((line) => /^(Location|Team): /.test(line));
  // Last resort: no Location taken from `allLocations` either.
  const own = str(json?.categories?.location) ? short : short.filter((line) => line.startsWith('Team: '));
  const written = [meta, short].find((lines) => fits(compose(lines))) ?? own;
  const text = compose(written);

  return {
    url: postingUrl,
    title: compactText(str(json.text), 300),
    text: compactText(text, textCap),
    ...(written.length && { header: written.join('\n') }),
  };
}

/**
 * Fetch + shape one Lever posting from its per-job postings endpoint. Same
 * failure contract as fetchWorkdayJd/fetchAshbyJd/fetchGreenhouseJd.
 *
 * `descriptionPlain` is already plain text (no HTML stripping needed, unlike
 * Greenhouse/Workday). `lists` carries the JD's labeled sections (e.g.
 * "Requirements", "Nice to have") as separate HTML blocks — appended after
 * the main description the same way the rendered page shows them.
 *
 * @param {string} apiUrl - `resolveAtsApi(url).apiUrl`
 * @param {string} postingUrl
 * @param {number} textCap
 * @param {number} timeoutMs
 */
async function fetchLeverJd(apiUrl, postingUrl, textCap, timeoutMs) {
  if (rejectPrivateOrInvalid(apiUrl)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(apiUrl, {
      headers: { accept: 'application/json', 'user-agent': DEFAULT_USER_AGENT },
      redirect: 'error',
      signal: controller.signal,
    });
    if (!res.ok) return await discard(res);
    const json = await res.json();
    return normalizeLeverJob(json, postingUrl, textCap);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Greenhouse posting reached through a company careers page (`?gh_jid=` only,
 * no board in the URL). The embed redirect names the board — the same
 * `followEmbed` hop liveness uses, which also pins the redirect target to
 * greenhouse.io — and the per-job boards-api endpoint then ships the JD.
 */
async function fetchGreenhouseEmbeddedJd(resolved, postingUrl, textCap, timeoutMs) {
  if (rejectPrivateOrInvalid(resolved.apiUrl)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let jobApiUrl;
  try {
    const res = await fetch(resolved.apiUrl, {
      headers: { 'user-agent': DEFAULT_USER_AGENT },
      redirect: 'manual',
      signal: controller.signal,
    });
    jobApiUrl = await resolved.followEmbed(res, resolved.parts);
    await discard(res); // only its status and Location header are read
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
  return jobApiUrl ? fetchGreenhouseJd(jobApiUrl, postingUrl, textCap, timeoutMs) : null;
}

/**
 * Shape one SmartRecruiters posting into a jd-mode result. Pure, same contract
 * as the other normalizers. The body is `jobAd.sections`, HTML blocks appended
 * in the order the rendered page shows them; the location object also carries
 * remote/hybrid flags, surfaced because they are often the only work-model
 * signal the posting has.
 *
 * @param {any} json - parsed postings-API response body
 * @param {string} postingUrl
 * @param {number} [textCap]
 */
export function normalizeSmartRecruitersJob(json, postingUrl, textCap = JD_TEXT_CAP) {
  // `jobAd` is optional in the API's PostingDetails, so a posting without one
  // still reaches the `active` check below.
  const rawSections = json?.jobAd?.sections;
  const sections = rawSections && typeof rawSections === 'object' ? rawSections : {};

  const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : '');
  const title = compactText(str(json?.name), 300);
  const blocks = ['companyDescription', 'jobDescription', 'qualifications', 'additionalInformation']
    .map((key) => {
      const body = jdHtmlToText(sections[key]?.text);
      return body ? [str(sections[key]?.title), body].filter(Boolean).join('\n') : '';
    })
    .filter(Boolean);

  const loc = json?.location || {};
  const meta = [];
  // The street address exists only in location.address; fullLocation carries
  // the region but stops at the city, so the address goes in front of it.
  const place = str(loc.fullLocation) || [str(loc.city), str(loc.region), str(loc.country)].filter(Boolean).join(', ');
  const where = [str(loc.address).replace(/\s+/g, ' '), place].filter(Boolean).join(', ');
  if (where) meta.push(`Location: ${where}`);
  if (loc.remote === true) meta.push('Work model: Remote');
  else if (loc.hybrid === true) meta.push('Work model: Hybrid');
  const text = blocks.length ? compactText([meta.join('\n'), ...blocks].filter(Boolean).join('\n\n'), textCap) : '';
  // A closed posting can still ship its ad. The closure is returned as such,
  // so the caller does not fall back to a page that hides it.
  if (json?.active === false) return closedPosting(postingUrl, title, 'SmartRecruiters active: false', text);
  if (!blocks.length) return null;

  return { url: postingUrl, title, text, ...(meta.length && { header: meta.join('\n') }) };
}

async function fetchSmartRecruitersJd(apiUrl, postingUrl, textCap, timeoutMs) {
  if (rejectPrivateOrInvalid(apiUrl)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(apiUrl, {
      headers: { accept: 'application/json', 'user-agent': DEFAULT_USER_AGENT },
      redirect: 'error',
      signal: controller.signal,
    });
    if (!res.ok) return await discard(res);
    const json = await res.json();
    return normalizeSmartRecruitersJob(json, postingUrl, textCap);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Shape one Zoho Recruit posting page into a jd-mode result. Pure, same
 * contract as the other normalizers. The page embeds the posting record
 * (providers/zoho-recruit.mjs parseZohoDetailPage); its `Job_Description` is
 * HTML. The record must be THIS posting's: a page carrying another id, or no
 * record (a removed posting), returns null so the caller falls through.
 *
 * @param {any} html - the posting page's body
 * @param {string} id - the {id} path segment from the posting URL
 * @param {string} postingUrl
 * @param {number} [textCap]
 */
export function normalizeZohoJob(html, id, postingUrl, textCap = JD_TEXT_CAP) {
  const record = parseZohoDetailPage(html);
  if (!record || String(record.id) !== String(id)) return null;
  const body = jdHtmlToText(record.Job_Description);

  const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : '');
  const meta = [];
  const location = [str(record.City), str(record.State), str(record.Country)].filter(Boolean).join(', ');
  if (location) meta.push(`Location: ${location}`);
  if (record.Remote_Job === true) meta.push('Work model: Remote');
  if (str(record.Job_Type)) meta.push(`Job type: ${str(record.Job_Type)}`);
  if (str(record.Salary)) meta.push(`Salary: ${str(record.Salary)}`);
  if (str(record.Date_Opened)) meta.push(`Posted: ${str(record.Date_Opened)}`);
  const title = compactText(str(record.Posting_Title) || str(record.Job_Opening_Name), 300);
  const text = body ? compactText([meta.join('\n'), body].filter(Boolean).join('\n\n'), textCap) : '';
  if (isZohoRecordClosed(record)) return closedPosting(postingUrl, title, 'Zoho Recruit shows the posting as filled', text);
  if (!body) return null;

  return { url: postingUrl, title, text, ...(meta.length && { header: meta.join('\n') }) };
}

async function fetchZohoJd(apiUrl, id, postingUrl, textCap, timeoutMs) {
  if (rejectPrivateOrInvalid(apiUrl)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(apiUrl, {
      headers: { accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT },
      redirect: 'error',
      signal: controller.signal,
    });
    if (!res.ok) return await discard(res);
    return normalizeZohoJob(await res.text(), id, postingUrl, textCap);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Shape one HireHive per-posting API answer into a jd-mode result. Pure, same
 * contract as the other normalizers. The body must be THIS posting's: another
 * id returns null so the caller falls through.
 *
 * @param {any} json - parsed `/api/v1|v2/jobs/<id>` response body
 * @param {string} id - `job_<shortid>` (v2) or the posting number (v1)
 * @param {string} postingUrl
 * @param {number} [textCap]
 */
export function normalizeHireHiveJob(json, id, postingUrl, textCap = JD_TEXT_CAP) {
  if (!json || String(json.id) !== String(id)) return null;
  const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : '');
  const body = jdHtmlToText(json.description?.html) || str(json.description?.text);
  if (!body) return null;
  const meta = [];
  const location = buildLocation(json);
  if (location) meta.push(`Location: ${location}`);
  if (str(json.type?.name)) meta.push(`Job type: ${str(json.type.name)}`);
  let posted = str(json.published_date);
  if (!posted && Number.isFinite(json.publishedDate) && json.publishedDate > 0) {
    const ms = json.publishedDate >= 1e12 ? json.publishedDate : json.publishedDate * 1000;
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) posted = d.toISOString();
  }
  if (posted) meta.push(`Posted: ${posted.slice(0, 10)}`);
  return {
    url: postingUrl,
    title: compactText(str(json.title), 300),
    text: compactText([meta.join('\n'), body].filter(Boolean).join('\n\n'), textCap),
    ...(meta.length && { header: meta.join('\n') }),
  };
}

async function fetchHireHiveJd(apiUrl, id, postingUrl, textCap, timeoutMs) {
  if (rejectPrivateOrInvalid(apiUrl)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(apiUrl, {
      headers: { accept: 'application/json', 'user-agent': DEFAULT_USER_AGENT },
      redirect: 'error',
      signal: controller.signal,
    });
    if (!res.ok) return await discard(res);
    return normalizeHireHiveJob(await res.json(), id, postingUrl, textCap);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Shape one PeopleForce per-vacancy answer (`/careers/v/<id>.json`) into a
 * jd-mode result. Pure, same contract as the other normalizers. The body must
 * be THIS vacancy's: another id returns null so the caller falls through.
 *
 * @param {any} json
 * @param {string} id - the decimal vacancy id from the posting URL
 * @param {string} postingUrl
 * @param {number} [textCap]
 */
export function normalizePeopleForceJob(json, id, postingUrl, textCap = JD_TEXT_CAP) {
  if (!json || String(json.id) !== String(id)) return null;
  const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : '');
  // PeopleForce's own text form of description_html, paragraphs and lists kept.
  const body = str(json.description_plain);
  if (!body) return null;
  const meta = [];
  const location = str(json.location?.name);
  if (location) meta.push(`Location: ${location}`);
  if (str(json.work_type?.name)) meta.push(`Job type: ${str(json.work_type.name)}`);
  if (str(json.department?.name)) meta.push(`Department: ${str(json.department.name)}`);
  // The tenant's own grouping: a business unit on some boards, the hiring
  // region on others ("United States", "LATAM" beside a "Remote" location).
  if (str(json.division?.name)) meta.push(`Division: ${str(json.division.name)}`);
  if (Number.isFinite(json.created_at) && json.created_at > 0) {
    const d = new Date(json.created_at);
    if (!Number.isNaN(d.getTime())) meta.push(`Posted: ${d.toISOString().slice(0, 10)}`);
  }
  return {
    url: postingUrl,
    title: compactText(str(json.title), 300),
    text: compactText([meta.join('\n'), body].filter(Boolean).join('\n\n'), textCap),
    ...(meta.length && { header: meta.join('\n') }),
  };
}

async function fetchPeopleForceJd(apiUrl, id, postingUrl, textCap, timeoutMs) {
  if (rejectPrivateOrInvalid(apiUrl)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(apiUrl, {
      headers: { accept: 'application/json', 'user-agent': DEFAULT_USER_AGENT },
      redirect: 'error',
      signal: controller.signal,
    });
    if (!res.ok) return await discard(res);
    return normalizePeopleForceJob(await res.json(), id, postingUrl, textCap);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// `JobLocationType` as the board labels it. The page maps the number in script
// it loads from elsewhere, so this was read off rendered pages: on 2026-10-29,
// of 103 postings read in a browser, the 41 with 1 showed "On-site", the 6
// with 2 "Remote" and the 8 with 0 "Hybrid"; the 48 without one showed none.
const ULTIPRO_WORK_MODELS = { 0: 'Hybrid', 1: 'On-site', 2: 'Remote' };

// The record's criteria lists, in the order the page's Qualifications section
// shows them, each item worded as the page words it.
const ULTIPRO_CRITERIA = [
  ['SkillCriteria', 'Skill', (c) => [c.SkillName, c.MinimumScaleValueCode && c.MinimumScaleValueCode !== 'NONE' ? c.MinimumScaleValueDescription : '', c.SkillDescription]],
  ['BehaviorCriteria', 'Behavior', (c) => [c.BehaviorName, c.BehaviorDescription]],
  ['MotivationCriteria', 'Motivation', (c) => [c.MotivationName, c.MotivationDescription]],
  ['EducationCriteria', 'Education', (c) => [c.DegreeName && `${c.DegreeName} or better${c.MajorName ? ` in ${c.MajorName}${c.Related ? ' or related field' : ''}` : ''}`]],
  ['WorkExperienceCriteria', 'Experience', (c) => [ultiproYears(c.MinimumRequiredYears, c.MaximumRequiredYears), c.Description]],
  ['LicenseAndCertificationCriteria', 'License or certification', (c) => [c.LicenseAndCertificationName]],
];

// The page reads "8-10 years" for a range and "5 years" for a minimum alone. No
// sampled posting had a maximum alone; "Up to" keeps it from reading as a floor.
function ultiproYears(min, max) {
  if (Number.isFinite(min) && Number.isFinite(max)) return `${min}-${max} years`;
  if (Number.isFinite(min)) return `${min} years`;
  return Number.isFinite(max) ? `Up to ${max} years` : '';
}

/**
 * Shape one UltiPro (UKG Pro Recruiting) detail page into a jd-mode result.
 * Pure, same contract as normalizeZohoJob: UKG has no per-posting JSON API
 * either, and the page embeds the posting record (providers/ultipro.mjs
 * extractCandidateOpportunityDetail), whose `Description` is HTML. The record
 * must be THIS posting's: the extractor throws on another id or on a page
 * that changed shape, and finds nothing on the board's empty page (a removed
 * posting). Each of those returns null so the caller falls through.
 *
 * The page shows more than the description: the header facts and a
 * Qualifications section built from the record's criteria lists. Both are kept,
 * so this text holds what a browser read of the page does, without its
 * buttons and the equal-opportunity notice: on 2026-10-29, of 103 postings
 * read both ways, every work model, pay line, travel line and criteria list
 * the page showed was here too. Qualifications go before the description
 * because compactText cuts the tail, and a long description must not push the
 * requirements out.
 *
 * A closed posting keeps its record. It returns closedPosting(), as
 * normalizeWorkdayJob does for `canApply: false`, with the JD it still serves.
 *
 * @param {any} html - the detail page's body
 * @param {string} id - the posting's opportunityId, lower-cased as the rung requests it
 * @param {string} postingUrl
 * @param {number} [textCap]
 */
export function normalizeUltiproJob(html, id, postingUrl, textCap = JD_TEXT_CAP) {
  let record;
  try {
    const found = extractCandidateOpportunityDetail(html, id);
    if (found.status !== 'ok') return null;
    record = found.detail;
  } catch {
    return null;
  }
  const body = jdHtmlToText(record.Description);

  const str = (v) => (typeof v === 'string' && v.trim() ? v.replace(/\s+/g, ' ').trim() : '');
  const meta = [];
  const location = extractLocations(record.Locations);
  if (location) meta.push(`Location: ${location}`);
  const workModel = ULTIPRO_WORK_MODELS[record.JobLocationType];
  if (workModel) meta.push(`Work model: ${workModel}`);
  if (typeof record.FullTime === 'boolean') meta.push(`Job type: ${record.FullTime ? 'Full time' : 'Part time'}`);
  if (str(record.JobCategoryName)) meta.push(`Job category: ${str(record.JobCategoryName)}`);
  const pay = record.PayRangeVisible === true ? record.PayRange : null;
  if (str(pay?.PayRangeMinimum) && str(pay?.PayRangeMaximum)) {
    meta.push(`Pay range: ${str(pay.PayRangeMinimum)} to ${str(pay.PayRangeMaximum)} ${str(record.PayRangeCurrencyCode)}`.trim());
  }
  const amount = record.CompensationAmount;
  if (str(amount?.Value)) {
    const salaried = record.Salaried === true;
    meta.push(`${salaried ? 'Salary' : 'Pay'}: ${[str(amount.Value), str(amount.Code), salaried ? 'per year' : ''].filter(Boolean).join(' ')}`);
  }
  if (typeof record.TravelRequired === 'boolean') {
    const travel = str(record.TravelDescription);
    meta.push(`Travel required: ${record.TravelRequired ? 'Yes' : 'No'}${travel ? ` (${travel})` : ''}`);
  }
  const posted = str(record.PostedDate).match(/^\d{4}-\d{2}-\d{2}/);
  if (posted) meta.push(`Posted: ${posted[0]}`);
  if (str(record.RequisitionNumber)) meta.push(`Req ID: ${str(record.RequisitionNumber)}`);

  const qualifications = [];
  for (const [key, label, words] of ULTIPRO_CRITERIA) {
    const items = Array.isArray(record[key]) ? record[key].filter((c) => c && typeof c === 'object') : [];
    // Required first, then preferred, as the page groups them.
    for (const required of [true, false]) {
      for (const c of items.filter((item) => (item.Required === true) === required)) {
        const text = words(c).map(str).filter(Boolean).join(': ');
        if (text) qualifications.push(`- ${label} (${required ? 'required' : 'preferred'}): ${text}`);
      }
    }
  }

  const title = compactText(str(record.Title), 300);
  const text = body ? compactText([
    meta.join('\n'),
    qualifications.length ? `Qualifications:\n${qualifications.join('\n')}` : '',
    body,
  ].filter(Boolean).join('\n\n'), textCap) : '';
  if (record.OpportunityIsClosed === true) return closedPosting(postingUrl, title, 'UKG OpportunityIsClosed: true', text);
  if (!body) return null;

  return { url: postingUrl, title, text, ...(meta.length && { header: meta.join('\n') }) };
}

async function fetchUltiproJd(apiUrl, id, postingUrl, textCap, timeoutMs) {
  if (rejectPrivateOrInvalid(apiUrl)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(apiUrl, {
      headers: { accept: 'text/html', 'user-agent': DEFAULT_USER_AGENT },
      redirect: 'error',
      signal: controller.signal,
    });
    if (!res.ok) return await discard(res);
    return normalizeUltiproJob(await res.text(), id, postingUrl, textCap);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Shape one HiBob `/api/job-ad/{uuid}/application-form` answer into a jd-mode
 * result. Pure, same contract as the other normalizers. `data.jobAd` carries
 * the title, the site as the page shows it ("Berlin, Germany"), the work model
 * and the employment type; `jobDescription` keys each field by a path ending
 * in `/jobDescription/{field}` and wraps the value as `{ value }`. The four
 * text sections are HTML and keep the tenant's own section labels when it set
 * them.
 *
 * @param {any} json - parsed application-form response body
 * @param {string} postingUrl
 * @param {number} [textCap]
 */
export function normalizeHibobJob(json, postingUrl, textCap = JD_TEXT_CAP) {
  const ad = json?.data?.jobAd;
  if (!ad || typeof ad !== 'object') return null;
  const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : '');
  const fields = ad.jobDescription && typeof ad.jobDescription === 'object' ? ad.jobDescription : {};
  const field = (name) => {
    const key = Object.keys(fields).find((k) => k.endsWith(`/jobDescription/${name}`));
    return key ? fields[key]?.value : undefined;
  };
  const labels = field('sectionLabels') && typeof field('sectionLabels') === 'object' ? field('sectionLabels') : {};
  const blocks = [];
  for (const [key, label] of [['description', 'Description'], ['responsibilities', 'Responsibilities'], ['requirements', 'Requirements'], ['benefits', 'Benefits']]) {
    const body = jdHtmlToText(typeof field(key) === 'string' ? field(key) : '');
    if (body) blocks.push(`${str(labels[key]) || label}:\n${body}`);
  }
  if (!blocks.length) return null;

  const meta = [];
  if (str(ad.site)) meta.push(`Location: ${str(ad.site)}`);
  if (str(ad.workspaceType)) meta.push(`Work model: ${str(ad.workspaceType)}`);
  if (str(ad.employmentType)) meta.push(`Type: ${str(ad.employmentType)}`);
  const min = field('payTransparencyMinSalary');
  const max = field('payTransparencyMaxSalary');
  const range = [min, max].filter((v) => Number.isFinite(v) && v > 0).map((v) => v.toLocaleString('en-US')).join(' – ');
  if (range) meta.push(`Salary: ${[range, str(field('payTransparencySalaryCurrency')), str(field('payTransparencySalaryPayPeriod'))].filter(Boolean).join(' ')}`);

  return {
    url: postingUrl,
    title: compactText(str(ad.title), 300),
    text: compactText([meta.join('\n'), ...blocks].filter(Boolean).join('\n\n'), textCap),
    ...(meta.length && { header: meta.join('\n') }),
  };
}

async function fetchHibobJd(resolved, postingUrl, textCap, timeoutMs) {
  if (rejectPrivateOrInvalid(resolved.apiUrl)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(resolved.apiUrl, {
      headers: { accept: 'application/json', 'user-agent': DEFAULT_USER_AGENT, ...resolved.headers },
      redirect: 'error',
      signal: controller.signal,
    });
    if (!res.ok) return await discard(res);
    return normalizeHibobJob(await res.json(), postingUrl, textCap);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Workable full-body JD, independent of liveness state and listing text caps. */
export function normalizeWorkableJob(json, shortcode, postingUrl, textCap = JD_TEXT_CAP) {
  if (!json || typeof json !== 'object' || json.shortcode !== shortcode ||
      typeof json.title !== 'string' || !json.title.trim()) return null;
  const title = compactText(jdHtmlToText(json.title), 300);
  if (!title) return null;
  const blocks = [];
  for (const [key, label] of [['description', 'Description'], ['requirements', 'Requirements'], ['benefits', 'Benefits']]) {
    const html = typeof json[key] === 'string' ? json[key] : '';
    // Decode before removing chrome: the API can entity-escape its HTML tags.
    const body = jdHtmlToText(decodeEntities(html).replace(/<(nav|header|footer)\b[^>]*>[\s\S]*?<\/\1>/gi, ' '));
    if (/[\p{L}\p{N}]/u.test(body)) blocks.push(`${label}:\n${body}`);
  }
  if (!blocks.length) return null;
  return {
    url: postingUrl,
    title,
    text: compactText(blocks.join('\n\n'), textCap),
  };
}

/** Reuse the resolver's guarded share-link hop; never follow API redirects. */
async function fetchWorkableJd(resolved, postingUrl, textCap, timeoutMs) {
  if (rejectPrivateOrInvalid(resolved.apiUrl)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const options = {
    headers: { accept: 'application/json', 'user-agent': DEFAULT_USER_AGENT },
    redirect: 'error',
    signal: controller.signal,
  };
  // The share link's redirect, of which only the status and Location header
  // are read. Its body is drained last: both requests share one timer, so a
  // slow body read first would spend the posting request's budget.
  let redirect;
  try {
    let apiUrl = resolved.apiUrl;
    if (resolved.followEmbed) {
      redirect = await fetch(apiUrl, { ...options, redirect: 'manual' });
      apiUrl = await resolved.followEmbed(redirect, resolved.parts);
      if (!apiUrl || rejectPrivateOrInvalid(apiUrl)) return null;
    }
    const res = await fetch(apiUrl, options);
    if (!res.ok) return await discard(res);
    return normalizeWorkableJob(await res.json(), resolved.parts.shortcode, postingUrl, textCap);
  } catch {
    return null;
  } finally {
    if (redirect) await discard(redirect);
    clearTimeout(timer);
  }
}

/** JD-only sources leave the liveness resolver and its classifications unchanged. */
export function resolveJdApi(url) {
  const himalayas = resolveHimalayasPosting(url);
  if (himalayas) return { ats: 'himalayas', apiUrl: himalayas.apiUrl };

  let parsed;
  try { parsed = new URL(url); } catch { return null; }
  const bambooHost = /^[a-z0-9][a-z0-9-]*\.bamboohr\.com$/.test(parsed.hostname);
  if (bambooHost && parsed.protocol === 'https:' && !parsed.port && !parsed.username && !parsed.password) {
    const posting = /^\/careers\/(\d+)\/?$/.exec(parsed.pathname);
    if (posting) {
      const postingPath = parsed.origin + '/careers/' + posting[1];
      return { ats: 'bamboohr', apiUrl: postingPath + '/detail', postingPath };
    }
  }

  const eightfold = resolveEightfoldPosting(parsed);
  if (eightfold) return eightfold;

  return resolveAtsApi(url);
}

/**
 * An Eightfold posting: `/careers/job/{id}` or `/careers?pid={id}`. Employers
 * serve Eightfold from their own hosts (explore.jobs.netflix.net,
 * apply.careers.microsoft.com), so the path decides, not the host, and
 * normalizeEightfoldJob() takes a reply only when it names the same position. On
 * another site with the same path the read is a miss and the caller goes on to
 * the page.
 */
function resolveEightfoldPosting(parsed) {
  if (parsed.protocol !== 'https:' || parsed.port || parsed.username || parsed.password) return null;
  const id = /^\/careers\/job\/(\d{6,20})(?:[-/]|$)/.exec(parsed.pathname)?.[1]
    ?? (/^\/careers\/?$/.test(parsed.pathname) ? /^\d{6,20}$/.exec(parsed.searchParams.get('pid') ?? '')?.[0] : undefined);
  return id ? { ats: 'eightfold', apiUrl: `${parsed.origin}/api/apply/v2/jobs/${id}`, parts: { id } } : null;
}

/** An Eightfold position reply as a JD, or null when it is not position `id`. Pure. */
export function normalizeEightfoldJob(json, id, url, textCap = JD_TEXT_CAP) {
  if (String(json?.id ?? '') !== id || typeof json.job_description !== 'string') return null;
  const body = jdHtmlToText(json.job_description);
  if (!body) return null;
  const list = (value) => (Array.isArray(value) ? value : []).filter((v) => typeof v === 'string' && v.trim());
  const locations = list(json.locations).length ? list(json.locations) : list([json.location]);
  const meta = [
    locations.length ? `Location: ${locations.join(' | ')}` : '',
    ...list([json.department]).map((v) => `Department: ${v}`),
    ...list([json.display_job_id]).map((v) => `Req ID: ${v}`),
  ].filter(Boolean).join('\n');
  return {
    url,
    title: compactText(typeof json.name === 'string' ? json.name : '', 300),
    text: compactText([meta, body].filter(Boolean).join('\n\n'), textCap),
    ...(meta && { header: meta }),
  };
}

async function fetchEightfoldJd(resolved, url, textCap, timeoutMs, onFailure) {
  if (rejectPrivateOrInvalid(resolved.apiUrl)) return null;
  try {
    const json = await fetchApiJson(resolved.apiUrl, { headers: { accept: 'application/json' }, redirect: 'error', timeoutMs });
    return normalizeEightfoldJob(json, resolved.parts.id, url, textCap);
  } catch (err) {
    onFailure?.(markChallenge(err));
    return null;
  }
}

async function fetchBambooHrJd(resolved, url, textCap, timeoutMs) {
  try {
    const data = await fetchJson(resolved.apiUrl, {
      headers: { accept: 'application/json' },
      redirect: 'error',
      timeoutMs,
      maxBytes: 1024 * 1024,
    });
    const job = data?.result?.jobOpening;
    if (job?.jobOpeningStatus !== 'Open' || typeof job.jobOpeningShareUrl !== 'string') return null;
    const shareUrl = new URL(job.jobOpeningShareUrl);
    const postingPath = shareUrl.origin + shareUrl.pathname.replace(/\/$/, '');
    if (shareUrl.username || shareUrl.password || postingPath !== resolved.postingPath) return null;
    const text = jdHtmlToText(job.description);
    if (!text) return null;
    return { url, title: compactText(jdHtmlToText(job.jobOpeningName), 300), text: compactText(text, textCap) };
  } catch {
    return null;
  }
}

async function fetchHimalayasJd(_resolved, url, textCap, timeoutMs) {
  const result = await retrieveHimalayasPosting(url, { timeoutMs });
  // Only the documented 410 expired payload is `closed` (himalayas-posting.mjs);
  // every other non-open answer stays a miss.
  if (result.publisherStatus === 'closed') return closedPosting(url, '', 'Himalayas API 410: posting expired');
  if (result.publisherStatus !== 'open') return null;
  const text = jdHtmlToText(result.job.description);
  if (!text) return null;
  return { url, title: compactText(result.job.title, 300), text: compactText(text, textCap) };
}

function isJobicyPosting(url) {
  const parsed = new URL(url); // jd mode has already validated the URL.
  return parsed.protocol === 'https:' && !parsed.port && !parsed.username && !parsed.password
    && /^(?:www\.)?jobicy\.com$/.test(parsed.hostname) && /^\/jobs\/[a-z0-9-]+\/?$/.test(parsed.pathname);
}

/**
 * ats id → fetcher. THE routing table `fetchJdViaKnownApi` dispatches through,
 * exported so the owned test can assert its key set IS `JD_TEXT_API_ATS`.
 *
 * A `switch` could not carry that guarantee: deleting `case 'lever'` leaves a
 * test that only re-derives ids from `resolveAtsApi` green, because such a
 * test never touches the dispatcher. A map's keys ARE the dispatcher, so the
 * same deletion reddens it.
 *
 * Every entry takes the same `(resolved, url, textCap, timeoutMs)` shape so
 * dispatch stays a lookup; the extra `parts` arguments (Ashby's `jobId`, Zoho
 * Recruit's, UltiPro's and HireHive's `id`) are unpacked inside their own
 * entries rather than widening the shared signature.
 */
export const JD_FETCHERS = {
  bamboohr: fetchBambooHrJd,
  eightfold: fetchEightfoldJd,
  himalayas: fetchHimalayasJd,
  workable: fetchWorkableJd,
  'workable-short': fetchWorkableJd,
  workday: (resolved, url, textCap, timeoutMs, onFailure) =>
    fetchWorkdayJd(resolved.apiUrl, url, textCap, timeoutMs, onFailure),
  ashby: (resolved, url, textCap, timeoutMs) =>
    fetchAshbyJd(resolved.apiUrl, resolved.parts.jobId, url, textCap, timeoutMs),
  greenhouse: (resolved, url, textCap, timeoutMs) =>
    fetchGreenhouseJd(resolved.apiUrl, url, textCap, timeoutMs),
  lever: (resolved, url, textCap, timeoutMs) =>
    fetchLeverJd(resolved.apiUrl, url, textCap, timeoutMs),
  'greenhouse-embedded': (resolved, url, textCap, timeoutMs) =>
    fetchGreenhouseEmbeddedJd(resolved, url, textCap, timeoutMs),
  smartrecruiters: (resolved, url, textCap, timeoutMs) =>
    fetchSmartRecruitersJd(resolved.apiUrl, url, textCap, timeoutMs),
  'zoho-recruit': (resolved, url, textCap, timeoutMs) =>
    fetchZohoJd(resolved.apiUrl, resolved.parts.id, url, textCap, timeoutMs),
  ultipro: (resolved, url, textCap, timeoutMs) =>
    fetchUltiproJd(resolved.apiUrl, resolved.parts.id, url, textCap, timeoutMs),
  hirehive: (resolved, url, textCap, timeoutMs) =>
    fetchHireHiveJd(resolved.apiUrl, resolved.parts.id, url, textCap, timeoutMs),
  peopleforce: (resolved, url, textCap, timeoutMs) =>
    fetchPeopleForceJd(resolved.apiUrl, resolved.parts.id, url, textCap, timeoutMs),
  hibob: fetchHibobJd,
};

/**
 * Try every known JD-text-capable ATS API for one posting URL before anyone
 * reaches for a browser. This is the single dispatch point both this script's
 * own CLI (jd mode) and `fetch-jd.mjs` (the bash-callable front door) call —
 * one copy of the routing table, so the interactive and headless paths cannot
 * drift on which ATS is API-fetchable.
 *
 * @param {string} url
 * @param {number} [textCap]
 * @param {number} [timeoutMs]
 * @param {{ onFailure?: (err: any) => void }} [options] `onFailure` gets the request
 *   error (with its `status`) behind a null, for a caller that reports why.
 * @returns {Promise<{url: string, title: string, text: string, ats: string, closed?: true, evidence?: string, closedPostingText?: string}|null>}
 *   null = not a JD_TEXT_API_ATS host, or the fetch/parse was inconclusive —
 *   caller should fall through to a browser-backed read. `closed: true` = the
 *   ATS says the posting is closed, by a flag (closedPosting()) or in its own
 *   description text: `text` is empty and `evidence` names the source; the caller must not fall back to the page.
 */
export async function fetchJdViaKnownApi(url, textCap = JD_TEXT_CAP, timeoutMs = WORKDAY_TIMEOUT_MS, { onFailure } = {}) {
  // An Eightfold-shaped path is taken for one on any host.
  const site = URL.canParse(url) ? automationRefusedBy(new URL(url).hostname) : '';
  if (site) {
    onFailure?.(automationRefused(site));
    return null;
  }
  const resolved = resolveJdApi(url);
  if (!resolved || !JD_TEXT_API_ATS.has(resolved.ats)) return null;
  const fetcher = JD_FETCHERS[resolved.ats];
  if (!fetcher) return null;

  // `resolveAtsApi` carries a per-ATS timeout for the APIs that need one
  // (Ashby: 20 s, liveness-api.mjs:113); without it a slow Ashby board that
  // liveness waits for falls through here on the generic 15 s both callers
  // pass. Same precedence liveness-api.mjs:357 applies to the same field —
  // the resolved value wins, the argument is the fallback for every ATS that
  // declares none.
  const budgetMs = resolved.timeoutMs || timeoutMs;
  const result = await fetcher(resolved, url, textCap, budgetMs, onFailure);
  return result ? { ...withApiTextClosure(result, url, resolved.ats), ats: resolved.ats } : null;
}

/**
 * An API's own description can carry the closure ("This role is closed.")
 * with no flag set. Every reader of a JD normalizer's result passes it through
 * here (fetchJdViaKnownApi, and jd-years.mjs's direct JSON path), so that text
 * reads as a closure exactly as a flag does: `closed: true` with no text,
 * never a JD to score. Only isClosedPostingVerdict() counts: a live description
 * can match a page-layout heuristic ("the search UI displays 3 jobs found").
 * Pure — exported for jd-years.mjs and tests.
 * @template {{text?: string, title?: string, closed?: true}} R
 * @param {R|null} result a normalizer's result
 * @param {string} url the posting URL
 * @param {string} ats
 * @returns {R|null}
 */
export function withApiTextClosure(result, url, ats) {
  if (!result || result.closed || !result.text) return result;
  const verdict = classifyLiveness({ status: 200, requestedUrl: url, finalUrl: url, bodyText: result.text });
  if (!isClosedPostingVerdict(verdict)) return result;
  return { ...result, ...closedPosting(url, result.title ?? '', `closure text in the ${ats} API description: ${verdict.code}`, result.text) };
}

/**
 * A Cloudflare challenge or block page served in place of the posting, as a
 * jd-mode failure, or null. Pure — exported for tests.
 *
 * jdFailure() never rejects a result above the length floor, and a
 * site-branded challenge body clears it (#6713: 838 characters, "Humans
 * only"), so the interstitial was emitted as the JD. Cloudflare titles the page
 * itself, and archive-posting.mjs refuses the same pages by that title on an
 * HTTP error (#6724). `bot_challenge` is the code liveness gives the same wall.
 *
 * @param {{ status?: number, pageTitle?: string, text?: string, url?: string, settled?: boolean, mitigated?: string }} page
 *   `mitigated`: the document's `cf-mitigated` header. `settled`: the page has
 *   stopped changing, so a Cloudflare title is the wall also with HTTP 200
 */
export function challengeFailure({ status = 0, pageTitle = '', text = '', url = '', settled = false, mitigated = '' } = {}) {
  const http = status >= 400 ? `HTTP ${status} ` : '';
  const kind = status >= 400 || settled ? cloudflareInterstitial(pageTitle) : null;
  if (kind) return { error: `${http}Cloudflare ${kind} ("${String(pageTitle).trim()}"), not the posting`, code: 'bot_challenge', url };
  if (isCloudflareChallenge({ cfMitigated: mitigated })) return { error: `${http}Cloudflare challenge (cf-mitigated: ${mitigated}), not the posting`, code: 'bot_challenge', url };
  if (isCaptchaPage({ title: pageTitle, text })) return { error: `${http}CAPTCHA page, not the posting`, code: 'bot_challenge', url };
  // A plain 429 is a rate limit, which wears off. One that comes with a
  // challenge page is a challenge: asking again only brings it back.
  return status === 429 ? { error: 'HTTP 429: the site refused the browser too', code: 'rate_limited', url } : null;
}

/**
 * LinkedIn's sign-in wall served in place of a LinkedIn posting, as a jd-mode
 * failure, or null. Pure — exported for tests.
 *
 * Logged out, linkedin.com/jobs/view/<id> is sometimes the guest posting page
 * and sometimes a wall: a redirect to /authwall, or an HTTP 429 followed by a
 * redirect to the home page. Both clear the length floor, and neither is caught
 * by landedPageFailure(): /authwall keeps the posting id inside its
 * sessionRedirect parameter, so it does not read as leaving the posting, and
 * the home page has no sign-in sentence for liveness to match. LinkedIn shows a
 * posting only on a URL that carries its id, so a LinkedIn posting read from a
 * page whose URL does not carry the same id is refused (linkedInCanonicalKey(),
 * the posting identity url-key.mjs dedups by). `sign_in_required` is the code
 * liveness gives a sign-in page.
 *
 * @param {string} requestedUrl - the posting URL the caller asked for
 * @param {string} readUrl - the URL of the document that was read
 */
export function linkedInWallFailure(requestedUrl, readUrl) {
  const posting = linkedInCanonicalKey(requestedUrl);
  if (!posting || linkedInCanonicalKey(readUrl) === posting) return null;
  return {
    error: `LinkedIn served ${readUrl} instead of the posting (${posting}): a sign-in wall or another page, not the JD`,
    code: 'sign_in_required',
    url: readUrl,
  };
}

// PerimeterX's bot check, which only a person can pass.
const PRESS_AND_HOLD_RE = /press (?:&|and) hold/i;

/**
 * Why a jd-mode result cannot be emitted, or null when it can. Pure — exported
 * for tests.
 *
 * A page whose cleaned text is below the floor is either unreadable (a client-
 * rendered shell: `empty_text`, worth another attempt) or gone (the posting
 * was taken down: `unavailable`, terminal). Both produce the same empty text,
 * because the "no longer available" banner usually sits in a header or footer
 * that readDom() strips — so the unstripped body is checked too. A result at or
 * above the floor is never reclassified: a full JD may quote such a phrase.
 * A `maxChars` below the floor is honored rather than made unsatisfiable: a
 * caller who asks for 50 chars gets 50, not a guaranteed failure.
 *
 * `status` is the HTTP status of a document the page navigated to on its
 * own, when there is one: then a 403/429/503 or other 5xx stays uncertain
 * (`empty_text`) whatever the body says, and a 404/410 is gone. Without it
 * (0) the page is judged by its body alone, as it always has been.
 */
export function jdFailure(result, maxChars, status = 0) {
  const floor = Math.min(MIN_JD_TEXT_CHARS, maxChars);
  if (result.text.length >= floor) return null;
  // The shared liveness classifier, not a second phrase list. Only its
  // posting-specific expiry verdicts count: `insufficient_content` is what a
  // page that has not rendered yet looks like (liveness-browser treats it the
  // same way), so it stays empty_text and remains worth retrying.
  const verdict = classifyLiveness({
    status,
    requestedUrl: result.url,
    finalUrl: result.url,
    bodyText: `${result.text}\n${result.bodyText || ''}`,
  });
  if (verdict.result === 'expired' && (verdict.code === 'http_gone' || verdict.code === 'expired_body' || verdict.code === 'expired_body_soft')) {
    return { error: `posting is no longer available (${verdict.reason})`, code: 'unavailable', url: result.url };
  }
  if (verdict.code === 'bot_challenge' || PRESS_AND_HOLD_RE.test(result.bodyText || '')) {
    return { error: 'the site served a bot check instead of the posting', code: 'bot_challenge', url: result.url };
  }
  return {
    error: `extracted ${result.text.length} chars of JD text (minimum ${floor}) — the page most likely renders its content client-side`,
    code: 'empty_text',
    url: result.url,
    body_text: String(result.bodyText || '').slice(0, 4000),
  };
}

/** Write a jd-mode result to stdout. */
function emitJd(result) {
  reportBodyWords(result);
  // bodyText exists only for jdFailure(), header for the line above; drop both so the documented success
  // shape `{ url, title, text }` is unchanged.
  const { bodyText: _bodyText, closed: _closed, evidence: _evidence, header: _header, ...emitted } = result;
  process.stdout.write(JSON.stringify(emitted));
}

// liveness-core verdicts that say the posting itself is gone: a landed 404 or
// 410, a closure URL, a closure statement. Its weaker
// verdicts (expired_body_soft, deadline_passed, listing_page) are left out:
// a page that left the posting usually meets its redirected-off-posting check
// first, and where it does not, they are too weak to make a terminal verdict.
const CLOSED_POSTING_CODES = new Set(['http_gone', 'expired_url', 'expired_body']);

// Shared by the API-text and landed-page checks, so neither ends a posting on
// a bare `expired` with a weaker code.
const isClosedPostingVerdict = (verdict) => verdict.result === 'expired' && CLOSED_POSTING_CODES.has(verdict.code);

/**
 * Two URLs name the same document when they differ at most in the fragment.
 * Pure — exported for tests.
 */
export function sameDocumentUrl(a, b) {
  try {
    const x = new URL(a);
    const y = new URL(b);
    x.hash = '';
    y.hash = '';
    return x.href === y.href;
  } catch {
    return false;
  }
}

// Query parameters that carry click or campaign tracking, never a posting
// id. Their values are often long digit runs that would read as one.
const TRACKING_PARAM_RE = /^(?:utm_.*|gclid|gbraid|wbraid|dclid|fbclid|msclkid|yclid|igshid|mc_cid|mc_eid|_hsenc|_hsmi)$/i;

// Query parameters that name the posting, also with an id too short for JOB_ID_PATTERN.
// The longer names are those of posting URLs the providers emit (career_job_req_id,
// JobOpeningId, jobUnionId, postId, opportunityId).
const POSTING_PARAM_RE = /^(?:id|pid|jid|jk|gh_jid|(?:job|req|requisition|posting|position|vacancy|opening)[_-]?(?:id|no|number)?|(?:career_)?job[_-]?(?:req|requisition|posting|opening|union)[_-]?id|(?:post|opportunity)[_-]?id|offerApiId)$/i;

/**
 * Whether `toUrl` names another posting than `fromUrl`: every id-shaped token
 * is gone, or a parameter that names the posting has another value. Stricter
 * than leftPosting(), which lets any change to the query alone pass: for text
 * that is saved, or taken from a frame, under the first URL. Pure — exported for
 * tests.
 */
export function namesAnotherPosting(fromUrl, toUrl) {
  if (!URL.canParse(fromUrl) || !URL.canParse(toUrl)) return false;
  const from = new URL(fromUrl);
  const to = new URL(toUrl);
  return postingIdsGone(from, to) || postingParamChanged(from, to);
}

// A language in front of the path: /en/jobs/x, /de-DE/jobs/x.
const LOCALE_PREFIX_RE = /^\/[a-z]{2}(?:[-_][a-z]{2})?(?=\/)/;
// The route of a single-page site: #/jobs/1 or #!/jobs/1, not the anchor #apply.
const HASH_ROUTE_RE = /^#!?(\/[^/?].*)$/;

/** A URL with its hash route, if it has one, as part of the path and query. @param {string} url */
function withHashRoute(url) {
  const out = new URL(url);
  const route = HASH_ROUTE_RE.exec(out.hash)?.[1];
  if (!route) return { url: out, routed: false };
  const inner = new URL(route, out.origin);
  out.pathname = `${out.pathname.replace(/\/+$/, '')}/-${inner.pathname.toLowerCase().replace(LOCALE_PREFIX_RE, '')}`;
  for (const [key, value] of inner.searchParams) out.searchParams.append(key, value);
  out.hash = '';
  return { url: out, routed: true };
}

/**
 * The ids a path segment names. One in front is the job's, and a number after it part
 * of the title: 100001-iso-27001-auditor.
 * @param {string} segment @returns {string[]}
 */
function segmentIds(segment) {
  const ids = segment.match(new RegExp(JOB_ID_PATTERN, 'gi')) ?? [];
  return ids.length > 1 && segment.startsWith(`${ids[0]}-`) ? [ids[0]] : ids;
}

/** @param {URL} url */
const pathSegments = (url) => decodedPath(url).toLowerCase().split('/').filter(Boolean);

/** What a URL's path and posting parameters name. Any other parameter, `?ref=100001`, names nothing. @param {URL} url */
function namedByUrl(url) {
  const params = [...url.searchParams].filter(([key, value]) => value && POSTING_PARAM_RE.test(key))
    .flatMap(([, value]) => value.toLowerCase().match(new RegExp(JOB_ID_PATTERN, 'gi')) ?? [value.toLowerCase()]);
  const path = pathSegments(url).flatMap(segmentIds);
  return { path, params, ids: [...path, ...params] };
}

/** Whether both URLs name one Greenhouse job, whose id is unique across boards. @param {string} fromUrl @param {string} toUrl */
function sameGreenhouseJob(fromUrl, toUrl) {
  const [from, to] = [fromUrl, toUrl].map((url) => {
    const named = resolveAtsApi(url);
    return /^greenhouse(?:-embedded)?$/.test(named?.ats ?? '') ? /** @type {any} */ (named).parts : null;
  });
  return Boolean(from && to) && from.id === to.id && (!from.board || !to.board || from.board.toLowerCase() === to.board.toLowerCase());
}

// The segment a job's id follows, /jobs/100001, and the words that say a number is not a job's.
const JOB_SEGMENT_RE = /^(?:jobs?|job[-_]?(?:details?|postings?|openings?)|positions?|postings?|vacanc(?:y|ies)|requisitions?|openings?|opportunit(?:y|ies)|roles?)$/;
const OWNER_WORD = '(?:company|employer|organi[sz]ation|org|client|customer|tenant|account|brand|site|store|branch|department|dept|division|team|location|region|category)';
const OWNER_SEGMENT_RE = new RegExp(`^${OWNER_WORD}[-_]?\\d+$`);
const OWNER_LABEL_RE = new RegExp(`^${OWNER_WORD}$`);

/**
 * Whether a URL's path holds an id beside `ids` that may be another job's. In
 * /company-12345/jobs/100001 the first number is not: it is labelled as something
 * else, or stands before the segment that the posting's own id follows. In
 * /jobs/999999/100001 nothing says which of the two is the job.
 * @param {string[]} ids @param {URL} url
 */
function addsJobId(ids, url) {
  const { path, params } = namedByUrl(url);
  if (path.every((id) => ids.includes(id))) return false;
  const segments = pathSegments(url);
  const isOwn = (/** @type {string} */ segment) => ids.some((id) => segment === id || segment.startsWith(`${id}-`) || segmentIds(segment).includes(id));
  const jobs = segments.findIndex((segment) => JOB_SEGMENT_RE.test(segment));
  const jobIsNamed = jobs !== -1 && (segments.slice(jobs + 1).some(isOwn) || params.some((id) => ids.includes(id)));
  return segments.some((segment, i) => {
    const added = segmentIds(segment).some((id) => !ids.includes(id));
    if (!added || OWNER_SEGMENT_RE.test(segment) || (i > 0 && OWNER_LABEL_RE.test(segments[i - 1]))) return false;
    return !(jobIsNamed && i < jobs);
  });
}

/**
 * The path segments with a number in front and another behind it, 10000-engineer-100003:
 * those after /jobs/ (`underJobs`), or all of them when no id is there. A labelled one
 * after /jobs/, /jobs/company/10000-company-11111/, is left out when an unlabelled one
 * beside it has the same first number: that one is the job. `labelled` has every labelled
 * one with its label.
 * @param {URL} url
 */
function twoNumberSegments(url) {
  const segments = pathSegments(url);
  const jobs = segments.findIndex((segment) => JOB_SEGMENT_RE.test(segment));
  const named = segments.map((segment, i) => ({ segment, i, label: i > 0 && OWNER_LABEL_RE.test(segments[i - 1]) ? segments[i - 1] : '' }));
  const underJobs = jobs !== -1 && named.some(({ segment, i }) => i > jobs && segmentIds(segment).length > 0);
  const all = named.filter(({ segment }) => /^\d{5,}-.*\d{5,}/.test(segment));
  const after = all.filter(({ i }) => i > jobs);
  const isJob = (/** @type {{ segment: string, label: string }} */ one) => !one.label || !after.some((x) => !x.label && segmentIds(x.segment)[0] === segmentIds(one.segment)[0]);
  return { underJobs, list: (underJobs ? after.filter(isJob) : all).map(({ segment }) => segment), labelled: all.filter(({ label }) => label) };
}

/**
 * Whether two paths name two jobs behind one number: /jobs/10000-engineer-100003 and
 * /jobs/10000-engineer-100004. Only segments whose first number is in both paths are
 * compared, so a /20000-company-33333 the landing adds hides nothing. Each one after
 * /jobs/ must have its match. Elsewhere an employer's /10000-company-11111/ may stand in
 * front of the job on one side only, so those are paired from the end. Two under one label,
 * /location/10000-engineer-100003 and /location/10000-engineer-100004, are compared
 * too, once those that both paths have are set aside.
 * @param {URL} from @param {URL} to
 */
function sharesOnlyFirstNumber(from, to) {
  const [a, b] = [twoNumberSegments(from), twoNumberSegments(to)];
  const sameFirst = (/** @type {string} */ x, /** @type {string} */ y) => segmentIds(x)[0] === segmentIds(y)[0];
  const alone = (/** @type {typeof a.labelled} */ list, /** @type {typeof a.labelled} */ others) => list.filter((x) => !others.some((y) => x.label === y.label && sameFirst(x.segment, y.segment) && !numbersDiffer(x.segment, y.segment)));
  const landedAlone = alone(b.labelled, a.labelled);
  if (alone(a.labelled, b.labelled).some((x) => landedAlone.some((y) => x.label === y.label && sameFirst(x.segment, y.segment)))) return true;
  const shared = (/** @type {string[]} */ list, /** @type {string[]} */ others) => list.filter((x) => others.some((y) => sameFirst(x, y)));
  const [asked, landed] = [shared(a.list, b.list), shared(b.list, a.list)];
  const unmatched = (/** @type {string[]} */ list, /** @type {string[]} */ others) => list.some((x) => !others.some((y) => sameFirst(x, y) && !numbersDiffer(x, y)));
  if ((a.underJobs && unmatched(asked, landed)) || (b.underJobs && unmatched(landed, asked))) return true;
  const fromEnd = landed.reverse();
  return asked.reverse().some((x, i) => i < fromEnd.length && sameFirst(x, fromEnd[i]) && numbersDiffer(x, fromEnd[i]));
}

/**
 * Whether `toUrl` is shown to be the posting `fromUrl` names, for text that is
 * saved under `fromUrl` after a redirect. Every id in the posting's path and
 * posting parameters must be in the landing's, on the same host: on another, the
 * same number can be another employer's job, so there both must name one Greenhouse
 * job. Nor may the landing's path add an id that can be another job's (addsJobId()). A URL without an id, a bare slug, only counts at the same path and query,
 * give or take a language. Stricter than the absence of
 * namesAnotherPosting(): there a slug can lead anywhere. Pure — exported for tests.
 */
export function staysOnPosting(fromUrl, toUrl) {
  if (!URL.canParse(fromUrl) || !URL.canParse(toUrl)) return false;
  let { url: from, routed } = withHashRoute(fromUrl);
  let { url: to, routed: toRouted } = withHashRoute(toUrl);
  // A page may drop or add a route while it stays on the posting. Two routes are compared.
  if (routed !== toRouted && namedByUrl(from).ids.length === 0) [from, to] = [new URL(fromUrl), new URL(toUrl)];
  if (sameDocument(from.href, to.href)) return true;
  if (postingParamChanged(from, to)) return false;
  if (sameGreenhouseJob(fromUrl, toUrl)) return true;
  const [here, there] = [from, to].map((url) => url.hostname.replace(/^www\./, ''));
  if (here !== there) return false;
  const path = (/** @type {URL} */ url) => url.pathname.toLowerCase().replace(/\/+$/, '').replace(LOCALE_PREFIX_RE, '');
  const { ids } = namedByUrl(from);
  if (ids.length > 0) {
    if (addsJobId(ids, to)) return false;
    if (sharesOnlyFirstNumber(from, to)) return false;
    const landed = new Set(namedByUrl(to).ids);
    // An id too short for JOB_ID_PATTERN, `?id=42`: /jobs/42 and /jobs/42-engineer name it too.
    const isLong = (/** @type {string} */ id) => new RegExp(`^(?:${JOB_ID_PATTERN})$`, 'i').test(id);
    const inPath = (/** @type {string} */ id) => path(to).split('/').some((segment) => segment === id || segment.startsWith(`${id}-`));
    return ids.every((id) => (isLong(id) ? landed.has(id) : landed.has(id) || inPath(id)));
  }
  return path(from) === path(to)
    && [...from.searchParams].every(([key, value]) => TRACKING_PARAM_RE.test(key) || to.searchParams.getAll(key).includes(value));
}

// An address that says a posting is gone and names none: /closedjob, /job-not-found,
// /404. A whole path segment, so the slug closed-loop-engineer is not one, and
// beside it only segments that name no posting: /closed/jobs/analyst names one.
const CLOSURE_NOUN = '(?:job|position|posting|vacancy|requisition|opening|page)s?';
const CLOSURE_SEGMENT_RE = new RegExp(`^(?:${CLOSURE_NOUN}[-_]?)?(?:closed|expired|filled|removed|unavailable|not[-_]?(?:found|available)|no[-_]?longer[-_]?available|404|410)(?:[-_]?${CLOSURE_NOUN})?(?:\\.[a-z]+)?$`);

const GENERIC_SEGMENT_RE = new RegExp(`^(?:-|careers?|${CLOSURE_NOUN}|vacancies|job[-_]?(?:search|board|postings?|openings?)|recruiting|recruitment|search|external|errors?|status|index(?:\\.[a-z]+)?)$`);

/**
 * Whether a closure notice read at `toUrl` is about the posting `fromUrl` names:
 * the landing is that posting, or an address for closed postings that names no
 * other. The notice on any other page may be about another job. Pure — exported
 * for tests.
 */
export function closesPosting(fromUrl, toUrl) {
  if (staysOnPosting(fromUrl, toUrl)) return true;
  if (!URL.canParse(fromUrl) || !URL.canParse(toUrl)) return false;
  const { url: to } = withHashRoute(toUrl);
  if (namedByUrl(to).ids.length > 0) return false;
  // A language counts in front only: /closed/jobs/qa names a job.
  const segments = (/** @type {URL} */ url) => url.pathname.toLowerCase().replace(LOCALE_PREFIX_RE, '').split('/').filter(Boolean);
  // A segment of the posting's own URL, the employer's board say, names no other one.
  const own = new Set(segments(withHashRoute(fromUrl).url));
  const closure = segments(to).filter((segment) => CLOSURE_SEGMENT_RE.test(segment));
  return (closure.length > 0 || to.searchParams.get('error') === 'true')
    && segments(to).every((segment) => closure.includes(segment) || own.has(segment) || GENERIC_SEGMENT_RE.test(segment));
}

/**
 * Whether a page loaded as `loadedUrl` has since routed itself to another posting,
 * `shownUrl`. Only a different id says so, in place of the posting's or added to the
 * path: a page may also tidy its address, to a slug without the id say, and stay on
 * the posting.
 * @param {string} loadedUrl @param {string} shownUrl
 */
function routedToAnotherPosting(loadedUrl, shownUrl) {
  if (!URL.canParse(loadedUrl) || !URL.canParse(shownUrl)) return false;
  const [loaded, shown] = [new URL(loadedUrl), new URL(shownUrl)];
  if (postingParamChanged(loaded, shown)) return true;
  const { ids: before } = namedByUrl(loaded);
  const { ids: after } = namedByUrl(shown);
  if (before.length === 0) return false; // it named none to begin with
  return addsJobId(before, shown) || (after.some((id) => !before.includes(id)) && before.some((id) => !after.includes(id)));
}

/** Whether a parameter that names the posting has another value. @param {URL} from @param {URL} to */
function postingParamChanged(from, to) {
  const landed = new Map([...to.searchParams].map(([key, value]) => [key.toLowerCase(), value]));
  return [...from.searchParams].some(([key, value]) => {
    const now = landed.get(key.toLowerCase());
    return POSTING_PARAM_RE.test(key) && now !== undefined && now.toLowerCase() !== value.toLowerCase();
  });
}

/** @param {URL} url */
function decodedPath(url) {
  try { return decodeURIComponent(url.pathname); } catch { return url.pathname; } // a stray %: as written
}

/**
 * A URL's path and query, decoded, without tracking parameters. Not the host or
 * port, which can carry a digit run too.
 * @param {URL} url
 */
function postingAddress(url) {
  const query = [...url.searchParams].filter(([key]) => !TRACKING_PARAM_RE.test(key)).map((pair) => pair.join('='));
  return `${decodedPath(url)}?${query.join('&')}`.toLowerCase();
}

/** @param {URL} url @returns {string[]} */
const postingIds = (url) => postingAddress(url).match(new RegExp(JOB_ID_PATTERN, 'gi')) ?? [];

/** Whether `from` has id-shaped tokens and `to` has none of them. @param {URL} from @param {URL} to */
function postingIdsGone(from, to) {
  // Whole tokens: 100001 is not in 1000010.
  const ids = postingIds(from);
  const landed = new Set(postingIds(to));
  return ids.length > 0 && ids.every((id) => !landed.has(id));
}

/**
 * Whether a navigation from the posting's page to `toUrl` left the posting.
 * Pure — exported for tests.
 *
 * Only when the path changed and every id-shaped token in the posting URL's
 * path and query (liveness-core's JOB_ID_PATTERN: a 5+ digit run or a UUID)
 * is gone from the new URL's path and query. A reload, or a change to the query alone, stays on the posting; so
 * does a new path that keeps any of those tokens (a locale redirect).
 * Tracking parameters are not read for tokens. A posting URL with no
 * id-shaped token is never judged to have been left.
 */
export function leftPosting(fromUrl, toUrl) {
  let from;
  let to;
  try {
    from = new URL(fromUrl);
    to = new URL(toUrl);
  } catch {
    return false;
  }
  if (from.origin === to.origin && from.pathname === to.pathname) return false;
  return postingIdsGone(from, to);
}

/**
 * Why the page a posting navigated to on its own cannot be emitted as its JD,
 * or null when it can. Pure — exported for tests.
 *
 * jdFailure() reclassifies only text below the floor, because a full JD may
 * quote a closure phrase. A page the posting LEFT for (leftPosting()) is
 * different: a closed posting that redirects client-side (careers.ibm.com
 * sends it to /closedjob) lands on a closure page long enough to clear the
 * floor, which would otherwise be emitted as the JD. So that page is checked
 * whatever its length. A navigation that stays on the posting gets
 * jdFailure()'s rules alone, so a live JD quoting a closure phrase is not
 * refused.
 */
export function landedPageFailure(postingUrl, result, status = 0, documentUrl = result.url) {
  // Judged by the URL the landed document was loaded from, not the address
  // it shows: a replaceState() rewrite after loading (a slug without the id)
  // does not make the posting's own page a departure.
  if (!leftPosting(postingUrl, documentUrl)) return null;
  // The landed document's own HTTP status: a 403/429/503 or other 5xx page
  // is uncertain whatever its text, a 404/410 is gone.
  const verdict = classifyLiveness({
    status,
    requestedUrl: postingUrl,
    finalUrl: documentUrl,
    bodyText: `${result.text}\n${result.bodyText || ''}`,
  });
  if (isClosedPostingVerdict(verdict)) {
    return { error: `posting is no longer available (${verdict.reason})`, code: 'unavailable', url: result.url };
  }
  return null;
}

/**
 * Shape a listing-mode result: keep visible anchors that look like individual
 * job postings, deduped by resolved URL, capped at `max`. Pure — exported for
 * tests. Anchors are dropped when the label is empty/too short or a nav
 * stopword, or the href isn't a resolvable http(s) URL.
 * @param {Array<{ href?: string, label?: string }>} anchors
 * @param {string} finalUrl - the page URL, used as the base to resolve relatives
 * @param {number} [max]
 */
export function normalizeListing(anchors, finalUrl, max = DEFAULT_LISTING_MAX) {
  const jobs = [];
  if (!(max > 0)) return { url: finalUrl, jobs };
  const seen = new Set();
  for (const a of Array.isArray(anchors) ? anchors : []) {
    const label = String(a?.label ?? '').replace(/\s+/g, ' ').trim();
    if (label.length < 3 || NAV_LABEL_STOPWORDS.has(label.toLowerCase())) continue;

    let url;
    try {
      url = new URL(String(a?.href ?? ''), finalUrl).href;
    } catch {
      continue;
    }
    if (!/^https?:$/.test(new URL(url).protocol)) continue;
    if (seen.has(url)) continue;
    seen.add(url);
    jobs.push({ title: label, url });
    if (jobs.length >= max) break;
  }
  return { url: finalUrl, jobs };
}

const VALUE_FLAGS = ['--mode', '--max', '--max-chars', '--timeout'];
const KNOWN_FLAGS = [...VALUE_FLAGS, '--help', '-h'];

// One synopsis, used by both --help and the no_url error, so the two cannot
// drift apart: the error's own copy already omitted --timeout.
const USAGE_SYNOPSIS = 'browser-extract.mjs <url> [--mode jd|listing] [--max N] [--max-chars N] [--timeout MS]';

const USAGE = `Usage:
  node ${USAGE_SYNOPSIS}

  --mode jd|listing   jd (default) returns { url, title, text }; listing returns { url, jobs }
  --max N             listing: maximum postings to return (default ${DEFAULT_LISTING_MAX})
  --max-chars N       jd: text cap (default ${JD_TEXT_CAP}); raise it for a long JD
  --timeout MS        navigation timeout (default ${DEFAULT_TIMEOUT_MS})
  --help, -h          Show this help`;

/**
 * Run `fn` in the page, in a JavaScript world of its own, so the page's scripts
 * cannot change what it reads: which document this is decides whose text it is. A
 * page object without a DevTools session has only its own evaluate().
 * @param {any} page @param {Function} fn
 */
async function evaluateIn(page, fn) {
  return typeof page.context === 'function' ? evaluateIsolated(page, fn) : page.evaluate(fn);
}

/**
 * Parse CLI args into { url, mode, max, maxChars, timeout }.
 *
 * Value reads go through lib/cli-flags.mjs so BOTH accepted forms reach the
 * extractor. The hand-rolled loop this replaces matched tokens exactly against
 * its own `FLAGS` set, so `--max-chars=50000` was never recognized as a flag:
 * it fell to the `!tok.startsWith('--')` branch, was not the URL either, and
 * the run silently proceeded at the 12000 default — a JD truncated at the tail
 * for a caller who explicitly asked for more. Same silent-wrong-answer shape as
 * the `--from=…` class in #2401/#2402 that lib/cli-flags.mjs exists to end.
 *
 * The URL is still found positionally, and an explicit `0` is still honored
 * rather than silently replaced by the default.
 *
 * @param {string[]} argv - process.argv.slice(2)
 */
export function parseArgs(argv) {
  const args = Array.isArray(argv) ? argv : [];

  // A value token consumed by a space-separated flag is not the URL. Mirrors
  // validateFlags' own adjacency rule: only a token that does not itself start
  // with `--` is treated as a value, so `--mode --max 5` leaves `--max` to be
  // reported rather than swallowed as the mode.
  const consumed = new Set();
  args.forEach((a, i) => {
    if (VALUE_FLAGS.includes(a) && args[i + 1] !== undefined && !args[i + 1].startsWith('--')) {
      consumed.add(i + 1);
    }
  });

  let url;
  for (let i = 0; i < args.length; i++) {
    const tok = args[i];
    if (typeof tok !== 'string' || consumed.has(i)) continue;
    if (!tok.startsWith('-') && url === undefined) url = tok;
  }

  // Each numeric read keeps its own range rule: `--max` admits 0 (a listing
  // capped at nothing is a meaningful request), the other two do not.
  const num = (flag, ok, fallback) => {
    if (!hasFlag(args, flag)) return fallback;
    const raw = flagValue(args, flag);
    if (raw == null || typeof raw === 'boolean' || String(raw).trim() === '') return fallback;
    const n = Number(raw);
    return Number.isInteger(n) && ok(n) ? n : fallback;
  };

  const modeVal = hasFlag(args, '--mode') ? flagValue(args, '--mode') : undefined;

  return {
    url,
    mode: modeVal == null ? 'jd' : modeVal,
    max: num('--max', (n) => n >= 0, DEFAULT_LISTING_MAX),
    maxChars: num('--max-chars', (n) => n > 0, JD_TEXT_CAP),
    timeout: num('--timeout', (n) => n > 0, DEFAULT_TIMEOUT_MS),
  };
}

// Read the raw DOM inside the page: title, main visible text, and visible
// anchors. Runs in the browser context; returns plain data only.
export async function readDom(page) {
  return evaluateIn(page, () => {
    const title = (document.querySelector('h1')?.innerText || document.title || '').trim();

    // Main text: prefer <main>/[role=main]/<article>, else body; strip nav chrome.
    // Keep the candidate with the most text left after stripping, not the first
    // match: a board can lead with a short <article> (a share widget) ahead of
    // the one holding the posting, and a <main> that is mostly menu would
    // otherwise outrank it.
    // Read innerText from the live element: on a detached clone it degrades to
    // textContent, so CSS-hidden text would count and could outrank the posting.
    // The chrome is hidden only for the read and its style attribute restored.
    // script/style/noscript are never rendered, so innerText already skips them.
    const strippedText = (el) => {
      if (el.getClientRects().length === 0 && getComputedStyle(el).display !== 'contents') return '';
      const chrome = Array.from(el.querySelectorAll('nav, header, footer'));
      const saved = chrome.map((n) => n.getAttribute('style'));
      // Attribute writes only: setting a property through n.style leaves style=""
      // behind after removeAttribute. The prefix is the browser's serialized
      // cssText, not the raw attribute, so an unterminated token in the original
      // (an open /* comment) cannot swallow the appended display:none.
      chrome.forEach((n) => n.setAttribute('style', `${n.style.cssText} display: none !important;`));
      try {
        return el.innerText || '';
      } finally {
        chrome.forEach((n, i) => (saved[i] == null ? n.removeAttribute('style') : n.setAttribute('style', saved[i])));
      }
    };
    const candidates = Array.from(document.querySelectorAll('main, [role="main"], article'));
    let text = '';
    for (const el of candidates) {
      const t = strippedText(el);
      if (t.length > text.length) text = t;
    }
    if (candidates.length === 0 && document.body) text = strippedText(document.body);

    const anchors = Array.from(document.querySelectorAll('a[href]'))
      .filter((el) => {
        if (el.closest('nav, header, footer')) return false;
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') return false;
        return el.getClientRects().length > 0;
      })
      .map((el) => ({ href: el.getAttribute('href') || '', label: (el.innerText || '').trim() }));

    // schema.org JobPosting, if present. Returned as the raw description markup
    // so the shared jdHtmlToText() does the conversion, keeping one entity /
    // block-break implementation rather than a second one inside the page.
    let jsonLdDescription = '';
    let jsonLdTitle = '';
    // What tells the records apart (postingsAreAmbiguous()).
    const jobPostings = [];
    for (const el of document.querySelectorAll('script[type="application/ld+json"]')) {
      let parsed;
      try {
        parsed = JSON.parse(el.textContent || 'null');
      } catch {
        continue; // a malformed block must not cost us the well-formed one after it
      }
      // Publishers ship a bare object, an array, or an @graph wrapper.
      const candidates = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.['@graph'])
          ? parsed['@graph']
          : [parsed];
      // @type is the bare token in most feeds, but some publishers use the
      // absolute schema.org IRI instead — both forms occur in the wild.
      const isJobPostingType = (t) =>
        t === 'JobPosting' || t === 'http://schema.org/JobPosting' || t === 'https://schema.org/JobPosting';
      for (const node of candidates) {
        const type = node?.['@type'];
        const isJobPosting = Array.isArray(type) ? type.some(isJobPostingType) : isJobPostingType(type);
        if (!isJobPosting) continue;
        const desc = typeof node.description === 'string' ? node.description : '';
        jobPostings.push(Object.fromEntries(['title', 'description', 'url', '@id', 'identifier', 'hiringOrganization', 'jobLocation'].map((key) => [key, node[key]])));
        if (desc.length > jsonLdDescription.length) {
          jsonLdDescription = desc;
          // Always reset, never carry over: a stub JobPosting's title must not
          // survive onto the description of a later, longer JobPosting node.
          jsonLdTitle = typeof node.title === 'string' ? node.title : '';
        }
      }
    }

    // The unstripped body: `text` above removes nav/header/footer, where an
    // expired-posting banner often lives.
    // Head and tail, so a banner in the footer is still in the sample when the
    // leading content fills the first 4000 characters.
    const fullBody = document.body?.innerText || '';
    const bodyText = fullBody.length > 4000 ? `${fullBody.slice(0, 2000)}\n…\n${fullBody.slice(-2000)}` : fullBody;

    // The URL this document was loaded from and its HTTP status, from its own
    // Navigation Timing entry: read in the same evaluate() as the text, so
    // they describe the document read even when it replaced the posting's
    // page on its own, and whatever pushState()/replaceState() did to the URL
    // since. Absent when the browser does not expose them.
    let documentInfo = null;
    try {
      const entry = performance.getEntriesByType('navigation')[0];
      if (entry && typeof entry.name === 'string') {
        documentInfo = { url: entry.name, status: Number(entry.responseStatus) || 0, type: String(entry.type || ''), timeOrigin: performance.timeOrigin };
      }
    } catch { /* no Navigation Timing */ }

    // The document's own title, which `title` above passes over for an <h1>:
    // challengeFailure() reads it.
    // `href`: the address this text was shown at. page.url(), asked before or
    // after, can name another route of a single-page site.
    return { title, text, anchors, jsonLdDescription, jsonLdTitle, jobPostings, bodyText, pageTitle: document.title || '', href: location.href, document: documentInfo };
  });
}

/**
 * Open a posting and read its DOM.
 *
 * `unsettled(raw, stableMs)` says whether the page should be read again, given
 * the last read and for how long its text has not changed: the page is then
 * re-read every RENDER_POLL_MS, up to RENDER_WAIT_MS in all, and SETTLED_MS more
 * while `unsettled`, told how long it has been, still asks for it. Without it the
 * page is read once.
 */
async function loadAndRead(page, url, { timeout = DEFAULT_TIMEOUT_MS, unsettled = (/** @type {any} */ _raw, /** @type {number} */ _stableMs, /** @type {number} */ _waited) => false } = {}) {
  // Every document the page is served, for the headers of the one that is read.
  /** @type {any[]} */ const served = [];
  const onResponse = (/** @type {any} */ res) => {
    try {
      if (res.request().isNavigationRequest() && res.frame() === page.mainFrame()) served.push(res);
    } catch { /* a frame that is gone */ }
  };
  page.on?.('response', onResponse);
  try {
    return await loadAndReadServed(page, url, served, timeout, unsettled);
  } finally {
    page.off?.('response', onResponse);
  }
}

/** loadAndRead(), with the main-frame responses collected so far in `served`. */
async function loadAndReadServed(page, url, served, timeout, unsettled) {
  // Only a response that came before the first read of a document can be that
  // document: by its time origin, how many had come by then.
  /** @type {Map<number | undefined, number>} */ const servedBefore = new Map();
  const readNow = async () => {
    const before = served.length;
    const dom = await readDom(page);
    const origin = dom.document?.timeOrigin;
    if (!servedBefore.has(origin)) servedBefore.set(origin, before);
    return dom;
  };
  const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout });
  // The posting's page: the response goto() returned, after any server
  // redirects. Not page.url(): a script that redirects before
  // DOMContentLoaded has already moved the page on when goto() resolves.
  const postingUrl = response?.url() || page.url();
  // The posting document's time origin, which every new document resets: so
  // a page that reloads itself onto the same URL still reads as another
  // document. Null when it cannot be read; the URL comparison still applies.
  const postingTimeOrigin = await evaluateIn(page, () => performance.timeOrigin).catch(() => null);
  await page.waitForTimeout(HYDRATION_WAIT_MS); // let SPAs hydrate

  // Belt-and-suspenders: never read or emit content from a private final URL.
  const cannotRead = (finalUrl) => {
    // A navigation the network refused (DNS, reset, timeout, or a request the
    // route guard aborted) commits Chromium's own error page. That is a
    // failed navigation, worth another attempt, not an unsupported URL.
    if (/^chrome-error:/i.test(finalUrl)) {
      return { error: `navigation error: the page navigated to ${finalUrl}, which failed to load`, code: 'navigation_error' };
    }
    const finalGuard = rejectPrivateOrInvalid(finalUrl);
    return finalGuard ? { error: `blocked final URL: ${finalGuard.reason}`, code: finalGuard.code } : null;
  };
  let finalUrl = page.url();
  let failure = cannotRead(finalUrl);
  if (failure) return { failure };
  let raw;
  try {
    raw = await readNow();
  } catch (err) {
    // The page navigated mid-read. Read the page it landed on, once; a second
    // navigation fails as a navigation_error, as before. evaluate() waits for
    // the new document's context, and the hydration wait lets it render.
    if (!NAVIGATED_DURING_READ_RE.test(String(err?.message))) throw err;
    await page.waitForTimeout(HYDRATION_WAIT_MS);
    finalUrl = page.url();
    failure = cannotRead(finalUrl);
    if (failure) return { failure };
    raw = await readNow();
  }
  let stableMs = 0;
  let interrupted = false;
  for (let waited = HYDRATION_WAIT_MS; waited < RENDER_WAIT_MS + SETTLED_MS && (interrupted ? waited < RENDER_WAIT_MS : unsettled(raw, stableMs, waited)); waited += RENDER_POLL_MS) {
    await page.waitForTimeout(RENDER_POLL_MS);
    const nextUrl = page.url();
    failure = cannotRead(nextUrl);
    if (failure) return { failure };
    try {
      const next = await readNow();
      const same = next.text === raw.text && next.jsonLdDescription === raw.jsonLdDescription;
      stableMs = same ? stableMs + RENDER_POLL_MS : 0;
      [raw, finalUrl] = [next, nextUrl];
      interrupted = false;
    } catch (err) {
      // Navigating away mid-poll: the next round reads the page it lands on.
      if (!NAVIGATED_DURING_READ_RE.test(String(err?.message))) throw err;
      interrupted = true;
      stableMs = 0;
    }
  }
  if (interrupted) {
    // No round was left to read the page it landed on, and `raw` is the page it
    // left. Read the new one, once; another navigation fails as above.
    await page.waitForTimeout(HYDRATION_WAIT_MS);
    finalUrl = page.url();
    failure = cannotRead(finalUrl);
    if (failure) return { failure };
    raw = await readNow();
  }
  if (raw.href) {
    finalUrl = raw.href;
    failure = cannotRead(finalUrl);
    if (failure) return { failure };
  }
  // The document read, as it reports itself (readDom). It is another
  // document than the posting's when the page replaced itself: its URL
  // differs (a client-side redirect, landing mid-read, during the hydration
  // wait or before goto() resolved), its time origin does (a reload onto the
  // same URL after that baseline was read), or it is a reload at all, which
  // goto()'s own navigation never is (a reload before the baseline). A 204
  // or download never replaces the page, and pushState()/replaceState()
  // change none of these. Not caught: a same-URL non-reload navigation
  // (location.href = location.href) before the baseline, which is judged as
  // the posting's own page. Without the entry, the page is judged as before.
  const readDocument = raw.document;
  const documentStatus = readDocument?.status || (response?.status() ?? 0);
  const reloaded = typeof postingTimeOrigin === 'number' && typeof readDocument?.timeOrigin === 'number'
    && readDocument.timeOrigin !== postingTimeOrigin;
  const loadedAnotherDocument = Boolean(readDocument?.url)
    && (!sameDocumentUrl(readDocument.url, postingUrl) || reloaded || readDocument.type === 'reload');
  // The last response for the document read: a challenge the browser passed is
  // followed by the real page under the same URL. A reload that answers while
  // the page is being read does not speak for the text read.
  const own = readDocument?.url ? served.slice(0, servedBefore.get(readDocument.timeOrigin)).findLast((res) => res.status() === documentStatus && sameDocumentUrl(res.url(), readDocument.url)) : null;
  const headers = (own ?? (loadedAnotherDocument ? null : response))?.headers?.() ?? {};
  const mitigated = headers['cf-mitigated'] ?? '';
  // The address shown now when the fragment changed or it names another posting: a
  // single-page site changes route without loading a document.
  const landedAt = !readDocument?.url || sameDocumentUrl(readDocument.url, finalUrl) || routedToAnotherPosting(readDocument.url, finalUrl) ? finalUrl : readDocument.url;
  return { raw, finalUrl, postingUrl, documentStatus, mitigated, retryAfter: headers['retry-after'] ?? null, documentUrl: landedAt, loadedAnotherDocument };
}

/**
 * Whether the posting's URL names this Greenhouse job, as `?gh_jid=8411390` does
 * on an employer's own site. The same number elsewhere in the URL proves nothing,
 * nor does a gh_jid left over on a board whose links name their own postings:
 * resolveAtsApi() draws that line.
 */
function urlNamesGreenhouseJob(postingUrl, id) {
  const named = resolveAtsApi(postingUrl);
  return /^greenhouse(?:-embedded)?$/.test(named?.ats ?? '') && named.parts.id === String(id);
}

/**
 * Whether a framed Greenhouse job is the posting of the page around it. A page
 * can also frame another job, an open application say, so being the only frame
 * proves nothing, and nor does a shared title: two openings can have the same
 * one. Either of these does: the posting's URL names the job (gh_jid), or
 * Greenhouse says the job is published at that URL. Pure: exported for tests.
 *
 * @param {{ postingUrl: string, id: string, job: any }} subject
 *   `job`: the per-job endpoint's answer.
 */
export function framedJobIsPosting({ postingUrl, id, job }) {
  if (urlNamesGreenhouseJob(postingUrl, id)) return true;
  const published = typeof job?.absolute_url === 'string' ? job.absolute_url : '';
  if (!URL.canParse(published) || !URL.canParse(postingUrl)) return false;
  // Tracking parameters, a trailing slash and `www.` may differ. A fragment may
  // too, unless it is the route of a single-page site (#/jobs/1).
  const address = (/** @type {URL} */ url) => [
    url.hostname.replace(/^www\./, ''),
    postingAddress(url).replace(/\/+(?=\?)/, ''),
    /^#!?\//.test(url.hash) ? url.hash : '',
  ].join('\n');
  return address(new URL(published)) === address(new URL(postingUrl));
}

/** The one Greenhouse job a page embeds in an iframe, or null. */
function embeddedGreenhouseJob(page) {
  if (typeof page.frames !== 'function') return null;
  const jobs = new Set();
  for (const frame of page.frames()) {
    let address = '';
    try { address = frame.url(); } catch { continue; } // detached
    if (/^https:/i.test(address) && resolveAtsApi(address)?.ats === 'greenhouse') jobs.add(address);
  }
  return jobs.size === 1 ? [...jobs][0] : null;
}

/**
 * Read one posting's JD through an open page. Shared by this script's jd mode
 * and lib/read-jd.mjs.
 *
 * Text long enough on the first read is taken as it is, unless `settle` asks
 * for a page that has stopped changing: a JD saved for later has nobody
 * watching it, so half of one must not pass for all of it. `embeds: false` keeps
 * to the page: a Greenhouse job it frames is not read from Greenhouse's API.
 *
 * `onAnswer` hears how the site answered, for a caller that paces its requests.
 *
 * @returns {Promise<{ result?: any, failure?: { error: string, code: string, status?: number }, documentUrl?: string, documentStatus?: number, retryAfter?: string | null, ambiguous?: boolean }>}
 *   `ambiguous`: the page's JobPosting records name several jobs, or another one.
 */
export async function readPostingPage(page, url, { onAnswer = (/** @type {{ url: string, status: number, challenged: boolean, retryAfter: string | null }} */ _answer) => {}, maxChars = JD_TEXT_CAP, timeout = DEFAULT_TIMEOUT_MS, settle = false, embeds = true } = {}) {
  const framedJob = () => (embeds ? embeddedGreenhouseJob(page) : null);
  let late = settle;
  const jdText = (raw) => normalizeJd(raw, url, maxChars).text;
  const floor = Math.min(MIN_JD_TEXT_CHARS, maxChars);
  // The JD's length at each read, to tell a description that is still arriving from
  // a page where something small keeps changing.
  /** @type {number[]} */ const lengths = [];
  const growing = (/** @type {number} */ length) => length - (lengths.at(-SETTLED_MS / RENDER_POLL_MS) ?? lengths[0] ?? length) > GROWTH_SLACK_CHARS;
  const read = await loadAndRead(page, url, {
    timeout,
    unsettled: (raw, stableMs, waited) => {
      const { length } = jdText(raw);
      const grows = growing(length);
      lengths.push(length);
      if (length >= floor) return late && stableMs < SETTLED_MS && (waited < RENDER_WAIT_MS || grows);
      if (waited >= RENDER_WAIT_MS) return false;
      late = true;
      // Only the posting's own frame ends the wait: beside another job's, the
      // page may still be rendering this one.
      const address = framedJob();
      if (address && urlNamesGreenhouseJob(url, resolveAtsApi(address)?.parts.id)) return false;
      // Short, but already saying what it is: closed, or a bot check.
      return jdFailure(normalizeJd(raw, url, maxChars), maxChars)?.code === 'empty_text';
    },
  });
  if (read.failure) return { failure: read.failure };
  const { raw, finalUrl, postingUrl, documentStatus, mitigated, documentUrl, loadedAnotherDocument } = read;

  // A wall served in place of the posting: Cloudflare's, or LinkedIn's
  // sign-in page, judged by the URL the document read was loaded from.
  const signIn = linkedInWallFailure(url, documentUrl);
  if (signIn) return { failure: signIn };
  const wall = challengeFailure({ status: documentStatus, pageTitle: raw.pageTitle, text: `${raw.text}\n${raw.bodyText || ''}`, url: finalUrl, settled: settle, mitigated });
  const heard = (/** @type {{ code: string } | null} */ refusal) => onAnswer({ url: documentUrl, status: documentStatus, challenged: refusal?.code === 'bot_challenge', retryAfter: read.retryAfter });
  if (wall) {
    heard(wall);
    return { failure: wall, documentStatus, retryAfter: read.retryAfter };
  }
  const result = normalizeJd(raw, finalUrl, maxChars);

  // Judged whenever the page loaded another document on its own, whether
  // that landed during the hydration wait or mid-read, and whatever
  // history.replaceState() did to its URL since.
  const failure = (loadedAnotherDocument ? landedPageFailure(postingUrl, result, documentStatus, documentUrl) : null)
    || jdFailure(result, maxChars, loadedAnotherDocument ? documentStatus : 0);
  heard(failure);

  // The careers page is a frame around the employer's Greenhouse board
  // (hudsonrivertrading.com): the JD is in the frame, which readDom() does not see.
  // Not when the page says the posting is gone, answers with an error, or is not
  // the posting's page: what it frames then says nothing about this posting.
  // Nor when nothing shows that the framed job is this posting.
  const embedded = documentStatus < 400 && !namesAnotherPosting(url, documentUrl) && (!failure || failure.code === 'empty_text') ? framedJob() : null;
  if (embedded) {
    const { apiUrl, parts } = resolveAtsApi(embedded);
    const json = await fetchGreenhouseJson(apiUrl, timeout);
    const job = json && framedJobIsPosting({ postingUrl: url, id: parts.id, job: json })
      ? withApiTextClosure(normalizeGreenhouseJob(json, embedded, maxChars), embedded, 'greenhouse') : null;
    if (job?.closed) return { failure: { error: job.evidence, code: 'unavailable', url } };
    if (job && job.text.length > result.text.length) {
      const framed = { url: finalUrl, title: job.title || result.title, text: job.text, ...(job.header && { header: job.header }) };
      const short = jdFailure(framed, maxChars);
      return short ? { failure: short } : { result: framed, documentUrl };
    }
  }

  // The server's own error is the reason, not the rendering.
  if (failure?.code === 'empty_text' && documentStatus >= 400) {
    return { failure: { error: `HTTP ${documentStatus} instead of the posting`, code: 'http_error', status: documentStatus, url: finalUrl }, retryAfter: read.retryAfter };
  }
  // A closure notice on the server's own error page: the status goes with it, so a
  // caller can tell an outage's wording from a closed posting.
  const refusal = failure?.code === 'unavailable' && (documentStatus === 429 || documentStatus >= 500) ? { ...failure, status: documentStatus } : failure;
  const ambiguous = postingsAreAmbiguous(raw.jobPostings ?? [], url);
  // Half a description must not pass for all of it. `unsettled`: a caller that holds
  // a short description from an API does not settle for that one either.
  const partial = !failure && !ambiguous && documentStatus < 400 && late && growing(result.text.length)
    ? { error: 'the description was still growing when the wait for it ended', code: 'empty_text', url: finalUrl, unsettled: true } : null;
  const reason = refusal ?? partial;
  return { ...(reason ? { failure: reason } : { result }), documentUrl, documentStatus, retryAfter: read.retryAfter, ambiguous };
}

async function main() {
  const args = process.argv.slice(2);

  // Before anything launches a browser, because each of these used to fail in a
  // way that named the wrong thing (measured on 764f20f8):
  //   `--max-char 5000 <url>`  the typo was skipped, `5000` became the URL and
  //                            the real one was discarded — reported as
  //                            `invalid URL`, which is not what was wrong.
  //   `<url> --bogus`          skipped entirely; the scan ran and exited 0.
  //   `--help`                 exit 1 with a `no_url` error, never usage.
  //   `-h`                     one dash, so it was read AS the URL: `invalid URL`.
  // requireOperand: this script has nothing more specific to say about a missing
  // operand than the shared message, and without it `--max-chars --help` prints
  // usage and exits 0 with the malformed flag never reported (the ordering
  // CodeRabbit caught on #2961).
  validateFlags(args, KNOWN_FLAGS, USAGE, { valueFlags: VALUE_FLAGS, requireOperand: true });

  const { url, mode, max, maxChars, timeout } = parseArgs(args);

  if (!url) {
    console.error(JSON.stringify({ error: `usage: ${USAGE_SYNOPSIS}`, code: 'no_url' }));
    process.exit(1);
  }
  if (mode !== 'jd' && mode !== 'listing') {
    console.error(JSON.stringify({ error: `unknown mode "${mode}" (expected jd|listing)`, code: 'bad_mode' }));
    process.exit(1);
  }

  const guard = rejectPrivateOrInvalid(url);
  if (guard) {
    console.error(JSON.stringify({ error: guard.reason, code: guard.code }));
    process.exit(1);
  }

  // Known-ATS API first: Workday, Ashby, Greenhouse, and Lever all ship the
  // full JD body in a public JSON endpoint (see fetchJdViaKnownApi), so a
  // browser is never needed for those hosts. Workday additionally hydrates its
  // JD into a virtualized DOM the readDom() below cannot see at all, so this
  // isn't just an optimization for it — it's the only path that works.
  // Inconclusive -> fall through to Playwright, unchanged.
  if (mode === 'jd') {
    const apiResult = await fetchJdViaKnownApi(url, maxChars, timeout);
    // Jobicy exposes its description as structured data on the posting page.
    const result = apiResult ?? (isJobicyPosting(url) ? await fetchJdFromPage(url, maxChars, timeout) : null);
    // Closed by the ATS API or by the page: terminal either way, so no browser
    // read can return the JD as live.
    if (result?.closed) {
      console.error(JSON.stringify({ error: result.evidence, code: 'unavailable', url }));
      process.exitCode = 1;
      return;
    }
    if (result) {
      const emitted = apiResult ?? { url, title: result.title, text: result.text };
      const failure = jdFailure(emitted, maxChars);
      if (failure) {
        console.error(JSON.stringify(failure));
        process.exitCode = 1;
        return;
      }
      emitJd(emitted);
      return;
    }
  }

  let chromium;
  try {
    ({ chromium } = await import('./lib/hardened-chromium.mjs'));
  } catch {
    console.error(JSON.stringify({ error: 'playwright not installed', code: 'no_playwright' }));
    process.exit(1);
  }

  let browser;
  try {
    browser = await chromium.launch(browserLaunchOptions({ headless: true }));
    const context = await browser.newContext(LIVENESS_CONTEXT_OPTIONS);
    // Block every request (main navigation, redirect hop, or subresource) to a
    // private/loopback/link-local or non-http(s) host. Guarding only the initial
    // URL isn't enough once we return page CONTENT: a server-side redirect could
    // otherwise steer the browser at internal infrastructure (SSRF).
    await context.route('**/*', (route) => {
      if (rejectPrivateOrInvalid(route.request().url())) return route.abort('blockedbyclient');
      return route.continue();
    });
    const page = await context.newPage();
    const read = mode === 'listing'
      ? await loadAndRead(page, url, { timeout })
      : await readPostingPage(page, url, { maxChars, timeout });
    if (read.failure) {
      console.error(JSON.stringify(read.failure));
      process.exitCode = 1;
    } else if (read.ambiguous) {
      console.error(JSON.stringify({ error: 'the page describes several jobs, or another one', code: 'ambiguous', url }));
      process.exitCode = 1;
    } else if (mode === 'listing') {
      process.stdout.write(JSON.stringify(normalizeListing(read.raw.anchors, read.finalUrl, max)));
    } else {
      emitJd(read.result);
    }
  } catch (err) {
    console.error(JSON.stringify({ error: `navigation error: ${String(err.message).split('\n')[0]}`, code: 'navigation_error' }));
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

// Only run main() when invoked directly, not when imported by tests.
if (isMainModule(import.meta.url)) {
  main();
}
