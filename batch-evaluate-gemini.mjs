#!/usr/bin/env node

/**
 * batch-evaluate-gemini.mjs — Robust batch evaluator using Gemini SDK natively.
 * 
 * Replaces the fragile bash array + CLI agent approach.
 * Features:
 *  - Native Playwright JD extraction
 *  - Native Google Generative AI SDK calls (no subprocess overhead)
 *  - Strict Concurrency limit (p-limit style)
 *  - Exponential Backoff for 429/503 API limits
 *  - Inline updates of data/pipeline.md (marks [ ] as [x])
 */

import { lstatSync, readFileSync, existsSync, readdirSync, realpathSync } from 'fs';
import { basename, dirname, isAbsolute, join, relative } from 'path';
import { fileURLToPath } from 'url';
import { chromium } from './lib/hardened-chromium.mjs';
import { execFileSync } from 'child_process';
import { rejectPrivateOrInvalid, checkUrlLiveness, LIVENESS_CONTEXT_OPTIONS } from './liveness-browser.mjs';
import { isClosureEvidence } from './liveness-core.mjs';
import { getCareerOpsRoot, getProfilePath, resolvePipelinePath } from './path-resolver.mjs';
import { LOCAL_JD_REF, entryLocalRef, formatPipelineRow, parsePipelineEntry, pipelineEntries, setEntryChecked } from './lib/pipeline-md.mjs';
import { withPipelineLock } from './pipeline-lock.mjs';
import { replaceUserFile } from './tracker-utils.mjs';
import { localToday } from './lib/local-today.mjs';
import { untrustedInput } from './lib/untrusted-input.mjs';
import { flagValue, hasFlag, validateFlags } from './lib/cli-flags.mjs';
import { parseOutputLanguage } from './profile-language.mjs';
import { customRulesSection, evaluationRules, loadEvalContext } from './lib/eval-context.mjs';
import {
  isPostingUrl, normalizedTrackerScore, parseScoreSummary, slugifyCompany, trackerTsvLine, tsvSafe,
} from './lib/tracker-addition.mjs';
import { browserLaunchOptions, snapshotBrowserProcessEnv } from './lib/browser-launch.mjs';
const BROWSER_PROCESS_ENV = snapshotBrowserProcessEnv();
try {
  const { config } = await import('dotenv');
  // The data root's .env first: doctor.mjs, remember-cli.mjs, scan.mjs and the
  // plugin engine all read it there. The working directory's .env, the only one
  // read before, still supplies what the data root's leaves unset.
  config({ path: [join(getCareerOpsRoot(), '.env'), join(process.cwd(), '.env')] });
} catch {}

import { GoogleGenerativeAI } from '@google/generative-ai';
import { isMainModule } from './lib/is-main-module.mjs';
import { withJdArchiveSection } from './lib/jd-archive-section.mjs';
import { writeEvaluationArtifactPair } from './persist-evaluation-report.mjs';
import {
  formatReportNumber, releaseReportNumbers, reserveReportNumbers,
} from './reserve-report-num.mjs';
import { assertGoogleRequestAllowed } from './lib/llm-outbound.mjs';
import { guardPosting, withIntegrityLine } from './posting-guard.mjs';
import { QuotaExhaustedError, withLlmRetry } from './lib/llm-failure.mjs';
import { installPiiInterceptor } from './lib/pii-interceptor.mjs';
import { TokenAccumulator, formatBreakdown, normalizeGeminiUsage } from './utils/token-tracker.mjs';

// The Google SDK issues its own global fetch; this ambient install covers it.
// The explicit gate at evaluateWithRetry() is the primary layer.
installPiiInterceptor();

const ROOT = dirname(fileURLToPath(import.meta.url));
const DATA_ROOT = getCareerOpsRoot();
export const PATHS = {
  cv:          join(DATA_ROOT, 'cv.md'),
  // DATA_ROOT, not ROOT. modes/_profile.md is USER LAYER in the Data Contract
  // — doctor.mjs auto-copies it into the user's root from
  // modes/_profile.template.md — and it carries the archetypes and North Star
  // every A-F evaluation scores against.
  //
  // Read from the CODE root it resolves to the shipped template, which is the
  // exact failure AGENTS.md's `unpersonalized` warning exists to prevent:
  // "offers get scored against the template author's targeting rather than
  // yours". Silently, and for every offer in the batch.
  //
  // gemini-eval.mjs:89 and ollama-eval.mjs:56 both already use DATA_ROOT here.
  profile:     join(DATA_ROOT, 'modes', '_profile.md'),
  profileYml:  getProfilePath(),
  reports:     join(DATA_ROOT, 'reports'),
  // DATA_ROOT, matching gemini-eval.mjs:93. These TSVs are the batch's OUTPUT —
  // one per evaluated offer, for merge-tracker.mjs to fold into the tracker —
  // so they are user data living under a system-layer directory name.
  //
  // Written to the CODE root they land in the checkout while merge-tracker,
  // run normally, looks under the data root and finds nothing. The batch
  // reports success, the tracker gains no rows, and the evidence sits in a
  // directory the user has no reason to open.
  trackerAdditions: join(DATA_ROOT, 'batch', 'tracker-additions'),
  pipeline:    resolvePipelinePath(DATA_ROOT)
};

let apiKey;
let model;
let modelName;

function readSpendTier() {
  try {
    if (existsSync(PATHS.profileYml)) {
      const content = readFileSync(PATHS.profileYml, 'utf-8');
      const match = content.match(/^[ \t]*spend_tier[ \t]*:[ \t]*(.+)$/m);
      if (match) {
        return match[1].trim();
      }
    }
  } catch (err) {}
  return 'standard';
}


const EVAL_MODES = new Set(['full', 'match', 'single-pass']);

// `full` only when no --mode was given. An explicit --mode with no value or an
// unknown value is an error: falling back to `full` would silently run (and
// bill) the full evaluation for a user who asked for match mode.
export function parseCliMode(args = process.argv.slice(2)) {
  if (Array.isArray(args) && args.includes('--single-pass')) return 'match';
  if (!hasFlag(args, '--mode')) return 'full';
  const raw = flagValue(args, '--mode');
  const mode = typeof raw === 'string' ? raw.trim() : '';
  if (!mode || mode.startsWith('--')) {
    throw new Error('--mode requires a value: full or match');
  }
  if (!EVAL_MODES.has(mode)) {
    throw new Error(`Unknown --mode '${mode}'. Supported: full, match.`);
  }
  return mode === 'single-pass' ? 'match' : mode;
}

/**
 * Normalizes legitimacy tier to one of canonical states:
 * 'High Confidence', 'Proceed with Caution', or 'Suspicious'.
 * Defaults to 'Proceed with Caution' on unknown or ambiguous input.
 */
export function parseLegitimacy(raw) {
  if (!raw || typeof raw !== 'string') return 'Proceed with Caution';
  const clean = raw.trim().replace(/^[*_`"']+|[*_`"']+$/g, '');
  if (/^high(?:\s+confidence)?$/i.test(clean)) return 'High Confidence';
  if (/^proceed(?:\s+with\s+caution)?$/i.test(clean)) return 'Proceed with Caution';
  if (/^suspicious$/i.test(clean)) return 'Suspicious';
  if (/suspicious/i.test(clean)) return 'Suspicious';
  // "Not High Confidence" must not read as the label it negates.
  if (/\b(?:not|no|never)\b|n't\b/i.test(clean)) return 'Proceed with Caution';
  if (/proceed\s+with\s+caution/i.test(clean)) return 'Proceed with Caution';
  if (/high\s+confidence/i.test(clean)) return 'High Confidence';
  return 'Proceed with Caution';
}


// From 2026-12-01 Google routes gemini-2.5-flash to gemini-3.5-flash-lite and
// gemini-2.5-pro to gemini-3.8-flash, billed at the new model's rates, so the
// old ids printed one model and ran another. standard is gemini-eval.mjs's
// default; premium is the replacement the deprecations page names for 2.5 Pro.
// gemini-2.5-flash-lite is not deprecated.
export function spendTierToModel(tier) {
  switch (tier) {
    case 'economy': return 'gemini-2.5-flash-lite';
    case 'premium': return 'gemini-3.8-flash';
    case 'standard':
    default:
      return 'gemini-3.6-flash';
  }
}

const USAGE = `Usage: node batch-evaluate-gemini.mjs [--limit N] [--concurrency N] [--model NAME] [--mode full|match]

Evaluates the pending "- [ ]" offers in data/pipeline.md with Gemini, writes a
report and a tracker addition for each, then runs merge-tracker.mjs.
Needs GEMINI_API_KEY in .env. Every evaluation spends Gemini quota.

  --limit N        Evaluate only the first N pending offers (default: all)
  --concurrency N  Offers evaluated at the same time (default: 2)
  --model NAME     Gemini model (default: from spend_tier in config/profile.yml)
  --mode MODE      full (default) or match, the single-pass CV-match evaluation
  --single-pass    Same as --mode match
  --help, -h       Print this help and exit`;

const VALUE_FLAGS = ['--limit', '--concurrency', '--model', '--mode'];

/**
 * Read the CLI flags. `--flag N` and `--flag=N` mean the same; an unknown flag
 * or a count that is not a whole number above 0 exits with a usage error.
 *
 * @param {string[]} args - argv after the script path.
 * @returns {{limit: number, concurrency: number, model: string | undefined}}
 *   limit 0 means every pending offer.
 */
export function parseBatchArgs(args) {
  validateFlags(args, [...VALUE_FLAGS, '--single-pass', '--help', '-h'], USAGE, { valueFlags: VALUE_FLAGS, requireOperand: true });
  for (const flag of VALUE_FLAGS) {
    if (args.filter((a) => a === flag || a.startsWith(`${flag}=`)).length > 1) {
      console.error(`Error: ${flag} can be given only once`);
      process.exit(1);
    }
  }
  const count = (flag, fallback) => {
    const raw = flagValue(args, flag);
    if (raw === undefined) return fallback;
    const value = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isFinite(value) || value < 1) {
      console.error(`Error: ${flag} needs a whole number above 0, got "${raw}"`);
      process.exit(1);
    }
    return value;
  };
  return {
    limit: count('--limit', 0),
    concurrency: count('--concurrency', 2),
    model: flagValue(args, '--model'),
  };
}

/**
 * Line numbers of the pending `- [ ]` offers, the first `limit` of them when
 * limit is above 0.
 *
 * @param {string[]} pipelineLines - data/pipeline.md split into lines.
 * @param {number} limit - From parseBatchArgs; 0 means every pending offer.
 * @returns {number[]}
 */
export function pendingOfferIndices(pipelineLines, limit) {
  const indices = pipelineEntries(pipelineLines.join('\n'))
    .filter(entry => !entry.finished && !entry.expired && !entry.indented)
    .map(entry => entry.index);
  return limit > 0 ? indices.slice(0, limit) : indices;
}

function setupEnvironment(modelArg) {
  apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    console.error("❌ GEMINI_API_KEY not found in .env");
    process.exit(1);
  }

  const resolvedSpendTier = readSpendTier();
  modelName = modelArg || spendTierToModel(resolvedSpendTier);
  const genAI = new GoogleGenerativeAI(apiKey);
  model = genAI.getGenerativeModel({
    model: modelName,
    generationConfig: { temperature: 0.4, maxOutputTokens: 8192 },
  });
}

// --- File Helpers ---
function readFile(path, label) {
  if (!existsSync(path)) {
    console.error(`❌ Required context file missing: ${path} (${label})`);
    process.exit(1);
  }
  return readFileSync(path, 'utf-8').trim();
}

let systemPromptTemplate;
let currentEvalMode = 'full';

// Match mode never generates a PDF, so its reports say so instead of carrying
// a "pending" status that nothing will resolve (as batch/batch-prompt-match.md).
function isMatchMode() {
  return currentEvalMode === 'match' || currentEvalMode === 'single-pass';
}

export function loadContext(mode = 'full') {
  currentEvalMode = mode;
  if (mode === 'match' || mode === 'single-pass') {
    console.log('📂 Loading context for single-pass CV-match mode...');
    const cvContent = readFile(PATHS.cv, 'cv.md');
    // #5297: match mode never shows the model the user profile (_profile.md,
    // _custom.md, the targeting or compensation in profile.yml), so none of it
    // can move the score. The one setting it takes is language.output, which
    // decides the prose language and not the score.
    const languageSection = existsSync(PATHS.profileYml) ? `
═══════════════════════════════════════════════════════
OUTPUT LANGUAGE
═══════════════════════════════════════════════════════
Write all human-facing output (report prose and headings) in ${parseOutputLanguage(readFileSync(PATHS.profileYml, 'utf-8'))}, whatever the
language of the job description. Keep the SCORE_SUMMARY field names and the LEGITIMACY labels
exactly as specified below. The output language must not affect the match score.
` : '';

    systemPromptTemplate = `You are career-ops, an AI job search assistant evaluating a job offer in single-pass CV match mode.
Your objective is to extract candidate CV facts and evaluate candidate alignment with the Job Description in a single, fast inference call to minimize token overhead, bypassing the multi-step reasoning chain (Blocks A through G).

═══════════════════════════════════════════════════════
CANDIDATE RESUME (cv.md)
═══════════════════════════════════════════════════════
${cvContent}
${languageSection}
═══════════════════════════════════════════════════════
INSTRUCTIONS (CONDENSED SINGLE-PASS EVALUATION)
═══════════════════════════════════════════════════════
1. Extract candidate technical competencies, core domain experience, and seniority from the CV.
2. Extract the primary role requirements and must-have qualifications from the Job Description.
3. Compare the candidate's verified background directly to the requirements in a single pass:
   - Identify Strong Matches, Partial Matches, and Critical Gaps.
   - Calculate an overall Match Score from 1.0 to 5.0 (5.0 = ideal fit, 4.0 = strong match, 3.0 = acceptable, <3.0 = major gap).
   - Detect the closest role archetype.
   - Assess role legitimacy (High Confidence | Proceed with Caution | Suspicious):
     * High Confidence: direct company posting, verified employer, transparent requirements.
     * Proceed with Caution: agency/intermediary, missing company specifics, unstated compensation.
     * Suspicious: suspicious domain, unverified recruiter, unrealistic claims or scam indicators.
4. Output a concise markdown report with executive match summary, requirements matrix, and strengths/gaps.
5. End with the exact machine-readable summary block:

---SCORE_SUMMARY---
COMPANY: <company name>
ROLE: <role title>
SCORE: <global score as decimal, e.g. 3.8>
ARCHETYPE: <detected archetype>
LEGITIMACY: <High Confidence | Proceed with Caution | Suspicious>
---END_SUMMARY---
`;
    return systemPromptTemplate;
  }

  console.log('📂 Loading context files...');
  const cvContent      = readFile(PATHS.cv, 'cv.md');
  const profileContent = readFile(PATHS.profile, '_profile.md');
  const profileYml     = readFile(PATHS.profileYml, 'profile.yml');
  // Mode files, _custom.md and the output language: lib/eval-context.mjs, as for every engine.
  const evalContext = loadEvalContext({
    codeRoot: ROOT,
    dataRoot: DATA_ROOT,
    profileYml,
    readModeFile: (rel) => readFile(join(ROOT, rel), rel),
  });
  const customSection = customRulesSection(evalContext.customContent);

  systemPromptTemplate = `You are career-ops, an AI-powered job search assistant.
You evaluate job offers against the user's CV using a structured A-G scoring system.

═══════════════════════════════════════════════════════
SYSTEM CONTEXT (_shared.md)
═══════════════════════════════════════════════════════
${evalContext.sharedContent}

═══════════════════════════════════════════════════════
EVALUATION MODE (oferta.md)
═══════════════════════════════════════════════════════
${evalContext.evaluationContent}

═══════════════════════════════════════════════════════
CANDIDATE RESUME (cv.md)
═══════════════════════════════════════════════════════
${cvContent}

═══════════════════════════════════════════════════════
CANDIDATE PROFILE & TARGETS (config/profile.yml)
═══════════════════════════════════════════════════════
${profileYml}

═══════════════════════════════════════════════════════
USER ARCHETYPES & NARRATIVE (_profile.md)
═══════════════════════════════════════════════════════
${profileContent}

${[customSection, evaluationRules(evalContext.languageInstruction)].filter(Boolean).join('\n\n')}`;
  return systemPromptTemplate;
}

async function scrapeUrl(browser, url) {
  const rejected = rejectPrivateOrInvalid(url);
  if (rejected) {
    throw new Error(`Invalid or blocked URL: ${rejected.reason}`);
  }
  
  const page = await browser.newPage();
  try {
    await page.route('**/*', (route) => {
      const targetUrl = route.request().url();
      const interceptedRejected = rejectPrivateOrInvalid(targetUrl);
      if (interceptedRejected) {
        return route.abort('accessdenied');
      }
      return route.continue();
    });

    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    
    const finalRejected = rejectPrivateOrInvalid(page.url());
    if (finalRejected) {
      throw new Error(`Invalid or blocked URL after redirect: ${finalRejected.reason}`);
    }

    await page.waitForTimeout(2000); // wait for dynamic content
    const text = await page.evaluate(() => {
      document.querySelectorAll('script, style, noscript, iframe, svg, img').forEach(s => s.remove());
      return document.body.innerText;
    });
    return text.trim();
  } finally {
    await page.close();
  }
}

// Token usage of every Gemini call in the run, printed when the batch ends.
export const usageTracker = new TokenAccumulator();
usageTracker.recordZeroToken('scan');
usageTracker.recordZeroToken('pdf payload');

// `integrity` is guardPosting()'s Block G input. It goes ahead of the untrusted
// markers: inside them, a posting could forge its own integrity block.
// `retryOptions` is for tests (inject `sleep`); production callers omit it.
export async function evaluateWithRetry(jdText, retries = 5, generate = (parts) => model.generateContent(parts), tracker = usageTracker, integrity = '', retryOptions = {}) {
  // Failures are classified before any retry (lib/llm-failure.mjs): per-minute
  // 429s, 5xx and network errors wait and retry, honouring Gemini's RetryInfo
  // hint; a per-DAY quota throws QuotaExhaustedError at once so the batch can
  // stop; anything else (bad key, the privacy gate) fails on the first attempt.
  return withLlmRetry(async () => {
    // Privacy gate. `assertGoogleRequestAllowed` builds the body from the same
    // system + user parts passed to the SDK, so gate and call cannot drift.
    // Checked inside the retry loop so a protected value aborts rather than
    // being retried, and the ambient interceptor backstops the SDK's fetch.
    const userTurn = `${integrity}${untrustedInput(jdText)}`;
    assertGoogleRequestAllowed({
      systemInstruction: systemPromptTemplate,
      turns: [userTurn],
    });
    const result = await generate([
      { text: systemPromptTemplate },
      { text: userTurn },
    ]);
    tracker.record('evaluation', normalizeGeminiUsage(result.response.usageMetadata));
    return result.response.text();
  }, {
    attempts: typeof retries === 'number' && retries >= 1 ? retries : 1,
    baseMs: 5000,
    capMs: 60_000,
    onRetry: ({ attempt, delayMs, failure, error }) => {
      console.error(`⚠️ API Error (attempt ${attempt}/${retries}, ${failure.reason}): ${error?.message ?? error}`);
      console.log(`⏳ Waiting ${(delayMs / 1000).toFixed(1)}s before retry...`);
    },
    ...retryOptions,
  });
}

async function verifyPostingLiveness(browser, url) {
  const page = await browser.newPage(LIVENESS_CONTEXT_OPTIONS);
  try {
    return await checkUrlLiveness(page, url);
  } finally {
    await page.close();
  }
}

/**
 * The file a `local:jds/{name}.md` reference names, under the data root's
 * `jds/` folder. The reference form has no path separator (LOCAL_JD_REF), so
 * it can only ever name one file in that folder.
 *
 * @param {string} ref
 * @returns {string|null} null when the value is not a cached-JD reference.
 */
export function localJdPath(ref) {
  if (!LOCAL_JD_REF.test(String(ref ?? ''))) return null;
  return join(DATA_ROOT, 'jds', String(ref).slice('local:jds/'.length));
}

/**
 * Read a cached-JD capture, and only from inside the data root's `jds/`.
 *
 * The capture's text goes to the model, so the file has to be the capture: a
 * symlink planted at that name would otherwise send whatever it points at
 * (`~/.ssh/id_rsa`, a private repo checkout) to a third-party API. A symlink is
 * refused outright, and the resolved path must stay under `jds/` even for a
 * hard link or a path the reference could not express. The reference form
 * itself cannot contain a separator (LOCAL_JD_REF), so this is the belt to that
 * brace.
 *
 * @param {string} ref
 * @returns {string} The capture's text.
 * @throws {Error} When the reference is not a capture, or the file is not a
 *   regular file inside `jds/`.
 */
export function readLocalJd(ref) {
  const file = localJdPath(ref);
  if (!file) throw new Error(`not a cached-JD reference: ${ref}`);
  const stat = lstatSync(file);
  if (stat.isSymbolicLink()) throw new Error(`cached JD ${ref} is a symlink; refusing to read through it`);
  if (!stat.isFile()) throw new Error(`cached JD ${ref} is not a regular file`);
  const dir = realpathSync(join(DATA_ROOT, 'jds'));
  const real = realpathSync(file);
  const inside = relative(dir, real);
  // A parent segment, not any name that starts with two dots: `..capture.md` is
  // a legal capture name (LOCAL_JD_REF accepts it) and lives in jds/.
  if (!inside || /^\.\.(?:[\\/]|$)/.test(inside) || isAbsolute(inside)) {
    throw new Error(`cached JD ${ref} resolves outside ${basename(dir)}/`);
  }
  return readFileSync(real, 'utf-8');
}

/**
 * The job description inside a capture: what follows its provenance header.
 *
 * capture-jd.mjs writes a heading, a few `- **Field:** value` lines and a
 * `---` rule before the text it captured. Measuring the whole file let a
 * capture whose body was empty or one line pass the length check on its own
 * header, and the model then evaluated the header.
 *
 * Only a header that IS that provenance block is stripped. A hand-written
 * `local:jds/…` capture has no required shape (modes/_files.md: any filename is
 * valid behind the reference), and a `---` rule inside such a file is the
 * user's own separator: cutting at it would drop the requirements above it.
 *
 * @param {string} raw
 * @returns {string}
 */
export function captureJdBody(raw) {
  const text = String(raw ?? '').replace(/\r\n/g, '\n');
  const rule = /^---[ \t]*$/m.exec(text);
  if (!rule) return text.trim();
  const head = text.slice(0, rule.index);
  // capture-jd.mjs writes `**URL:**` for a fetched page and `**Source:**` for a
  // pasted one (there is no URL to record), and both carry `**Captured:**`.
  const provenance = /^#\s+\S/m.test(head)
    && /^- \*\*(?:URL|Source):\*\*/m.test(head)
    && /^- \*\*Captured:\*\*/m.test(head);
  return (provenance ? text.slice(rule.index + rule[0].length) : text).trim();
}

export async function processOffer(browser, line, idx, _evaluate = evaluateWithRetry, _checkLiveness = verifyPostingLiveness) {
  const entry = parsePipelineEntry(line);
  if (!entry || entry.checked || entry.expired) return { line, processed: false };

  // A row whose first cell is a cached-JD reference (`local:jds/{file}.md`) is
  // a real offer: capture-jd.mjs writes one for a pasted JD, and
  // modes/pipeline.md says to read the local file. It has no posting URL, so
  // there is nothing to scrape and nothing to check for liveness.
  const localRef = entryLocalRef(entry);
  const localRow = localRef !== null && entry.cells[0] === localRef;
  if (!localRow && !/^https?:\/\//i.test(entry.cells[0])) return { line, processed: false };

  const [url, company, title] = entry.cells;
  let companyHint = company || 'Unknown';
  let titleHint = title || 'Unknown';

  console.log(`\n========================================`);
  console.log(`🔄 Processing [${idx}]: ${companyHint} - ${titleHint}`);
  console.log(`🔗 ${localRow ? 'JD' : 'URL'}: ${url}`);

  async function resolveDeadPosting() {
    // Neither model output nor a failed scrape proves closure. Verify the URL
    // independently; active/uncertain results preserve pending work.
    const liveness = await _checkLiveness(browser, url);
    if (!isClosureEvidence(liveness, url)) {
      return { line, processed: false, outcome: 'unconfirmed-dead-posting' };
    }
    const label = company ? `${companyHint} | ${titleHint}` : url;
    const newLine = formatPipelineRow([`~~${label}~~ — oferta nieaktywna`], { checked: true });
    console.log(`⏭️ Closed posting: ${companyHint} - ${titleHint}`);
    return { line: newLine, processed: true, outcome: 'dead-posting' };
  }

  let reservedNumbers = [];
  try {
    let jdText;
    if (localRow) {
      // Read the capture. A reference whose file is missing, thin or outside
      // jds/ is a real failure of this offer, not a closed posting: there is no
      // URL to check and no evidence the posting went away, so the row stays
      // Pending. The body is measured after the capture's provenance header, so
      // a header-only file does not pass for a job description.
      let raw;
      try {
        raw = readLocalJd(localRef);
      } catch (err) {
        throw new Error(`cached JD ${localRef} could not be read (${err?.code ?? err?.message ?? 'error'})`);
      }
      jdText = captureJdBody(raw);
      if (jdText.length < 100) {
        throw new Error(`cached JD ${localRef} holds no usable job description`);
      }
    } else {
      try {
        jdText = await scrapeUrl(browser, url);
      } catch {
        return await resolveDeadPosting();
      }
      if (!jdText || jdText.length < 100) {
        return await resolveDeadPosting();
      }
    }

    // Posting integrity gate (#46): the model reads the guard's cleaned text, never
    // the raw scrape, and gets the guard's findings as Block G input.
    const posting = guardPosting(jdText);
    jdText = posting.clean;

    console.log(`🧠 Calling Gemini (${modelName})...`);
    let evaluationText = await _evaluate(`URL: ${url}\n\n${jdText}`, undefined, undefined, undefined, posting.blockG);

    // Parse output
    if (/^---DEAD_POSTING---\s*$/m.test(evaluationText)) {
      // A capture has no URL, so there is nothing to verify closure against:
      // the liveness checker answers `unsupported_protocol` for a `local:`
      // reference, which is not closure evidence. Fail the offer instead of
      // asking, so the row stays Pending and the run counts it honestly.
      if (localRow) throw new Error(`model reported the cached JD ${localRef} as a closed posting, and a capture has no URL to verify`);
      return await resolveDeadPosting();
    }


    // parseScoreSummary drops the bold and bullet marks a model puts on the
    // keys, as in the other evaluators (#6332). Matched with `^KEY:`, a bolded
    // summary wrote a tracker row for company and role "unknown".
    const summary = parseScoreSummary(evaluationText);
    if (!summary) {
      console.error('Missing SCORE_SUMMARY block from model output:\n' + evaluationText.slice(0, 500));
      throw new Error('Missing SCORE_SUMMARY block from model output');
    }

    const company = summary.company.trim();
    const role = summary.role.trim();
    // The tracker treats a matching URL as authoritative and can replace the
    // existing company and role. Leave incomplete evaluations pending for retry.
    if (!company || !role || company.toLowerCase() === 'unknown' || role.toLowerCase() === 'unknown') {
      throw new Error('SCORE_SUMMARY requires a company and role before saving the evaluation');
    }
    const score = summary.score || 'unknown';
    const archetype = summary.archetype || 'unknown';
    const legitimacy = parseLegitimacy(summary.legitimacy || 'unknown');

    // In-process, so the sentinel is released below. The CLI held it after it
    // exited: each success left NNN-RESERVED.md beside its report, and a failed
    // save left the number taken with no report.
    reservedNumbers = await reserveReportNumbers(1, { rootDir: DATA_ROOT, reportsDir: PATHS.reports });
    const num = formatReportNumber(reservedNumbers[0]);
    // LOCAL calendar day (#3070). This one value becomes three things that have to
    // agree with each other and with the user's calendar: the report FILENAME
    // ({num}-{slug}-{today}.md), the report's own `**Date:**` header, and the date
    // column of the tracker row written for it.
    //
    // On the UTC day an evaluation run on a Sunday evening in the Americas produces
    // 042-acme-2026-08-18.md, dated the 18th, in a tracker row dated the 18th —
    // while every other date the user sees, and every date the other scripts now
    // stamp, says the 17th. The filename is the part that cannot be corrected
    // later: reports are addressed by it.
    const today = localToday();
    const companySlug = slugifyCompany(company);
    const filename = `${num}-${companySlug}-${today}.md`;
    const reportPath = join(PATHS.reports, filename);

    // A capture has no posting URL. check-jd-archive.mjs reads this exact
    // wording as "no posting", and merge-tracker.mjs takes the row's identity
    // from the `JD:` note below instead (#7854).
    const urlHeader = localRow ? 'N/A (no posting)' : url;
    const reportContent = `# Evaluation: ${company} — ${role}\n
**Date:** ${today}
**URL:** ${urlHeader}
**Archetype:** ${archetype}
**Score:** ${score}
**Legitimacy:** ${legitimacy}
**PDF:** ${isMatchMode() ? '❌' : 'pending'}
**Tool:** Gemini (${modelName})\n
---\n
${withJdArchiveSection(withIntegrityLine(evaluationText.replace(/---SCORE_SUMMARY---[\s\S]*?---END_SUMMARY---/, '').trim(), posting.findings), jdText).trimEnd()}\n`;

    const trackerPath = join(PATHS.trackerAdditions, `${num}-${companySlug}.tsv`);
    // The posting URL puts the row on merge-tracker's URL tier, the one that
    // can tell two same-title openings apart (#3517). The report and the row
    // are written as a pair: a failed second write rolls back the first (#7954).
    const saved = writeEvaluationArtifactPair({
      reportPath,
      markdown: reportContent,
      tsvPath: trackerPath,
      tsv: trackerTsvLine({
        num,
        today,
        company: tsvSafe(company),
        role: tsvSafe(role),
        score: normalizedTrackerScore(score),
        reportFile: filename,
        // A pasted JD's reference is its identity, the same clause the web
        // writes (web/src/lib/report-persist.mjs, #7854).
        notes: localRow ? `Batch Gemini evaluation; JD: ${localRef}` : 'Batch Gemini evaluation',
        via: null,
        url: isPostingUrl(url) ? tsvSafe(url) : '',
      }),
    });
    if (!saved.ok) throw new Error(saved.error);

    console.log(`✅ Success: ${company} - ${role} | Score: ${score}/5 | Saved as ${filename}`);
    
    // Mark as checked
    const newLine = setEntryChecked(line, true);
    return { line: newLine, processed: true };

  } catch (err) {
    // Leave the line unchecked either way, so the next run picks it up.
    if (err instanceof QuotaExhaustedError) {
      console.error(`⛔ Daily Gemini quota used up at ${url}; it stays pending for the next run.`);
      return { line, processed: false, outcome: 'quota-exhausted' };
    }
    console.error(`❌ Failed processing ${url}: ${err.message}`);
    return { line, processed: false, outcome: 'failed', reason: err.message };
  } finally {
    if (reservedNumbers.length > 0) {
      try {
        await releaseReportNumbers(reservedNumbers, { rootDir: DATA_ROOT, reportsDir: PATHS.reports });
      } catch (err) {
        console.warn(`⚠️ Could not release report reservation: ${err.message}`);
      }
    }
  }
}

// Applies the processed results to the CURRENT text of pipeline.md. A run takes
// minutes and scan.mjs, plugins.mjs or agent-inbox.mjs may append to the file
// meanwhile, so each result replaces the first open Pending line that still
// equals the pending line it came from (`originals` is the start-of-run
// snapshot, indexed like `results`). An identical open row under Processed is
// never a match: pendingOfferIndices did not select it. Every other line is
// kept as it is; a pending line that was edited or removed during the run is
// reported in `unmatched`, not rewritten.
export function mergeProcessedLines(currentText, originals, results) {
  const lines = currentText.split('\n');
  const open = new Set(pendingOfferIndices(lines, 0));
  const unmatched = [];
  for (const [lineIdx, res] of results.entries()) {
    if (!res.processed) continue;
    const at = lines.findIndex((line, i) => open.has(i) && line === originals[lineIdx]);
    if (at === -1) {
      unmatched.push(originals[lineIdx].match(/https?:\/\/\S+/)?.[0] ?? originals[lineIdx].trim());
      continue;
    }
    lines[at] = res.line;
  }
  return { text: lines.join('\n'), unmatched };
}

// Reads, merges and writes pipeline.md under pipeline-lock.mjs, the lock every
// other writer of the file takes. Writing back the start-of-run snapshot erased
// anything appended during the run, and scan-history.tsv already counted it as seen.
export async function finishPipelineBatch(pipelinePath, originals, results) {
  await withPipelineLock(pipelinePath, () => {
    const { text, unmatched } = mergeProcessedLines(readFileSync(pipelinePath, 'utf-8'), originals, results);
    for (const url of unmatched) {
      console.error(`⚠️ pipeline.md changed during the run; left ${url} as it is`);
    }
    // A rename onto the path itself would swap a symlink for a regular file
    // and leave the inbox the scans share untouched.
    replaceUserFile(pipelinePath, text);
  });
}

/** Exit status when the daily quota stopped the run (sysexits EX_TEMPFAIL). */
export const EXIT_QUOTA = 75;

/**
 * Counts for the end-of-run summary, and the exit status they imply. Before,
 * the run exited 0 whatever happened to the offers, so a scheduler could not
 * tell a run that evaluated 15 offers from one where every call failed.
 *   0           every started offer was evaluated, closed, or left for a re-check
 *   EXIT_QUOTA  the daily quota stopped the run; the rest stays pending
 *   1           at least one offer failed for another reason
 *
 * @param {Map<number, {processed: boolean, outcome?: string}>} results
 * @param {number} pendingCount offers selected for this run
 */
export function summarizeBatch(results, pendingCount) {
  const counts = { evaluated: 0, closed: 0, failed: 0, recheck: 0, quotaHit: false };
  for (const res of results.values()) {
    if (res.outcome === 'dead-posting') counts.closed++;
    else if (res.processed) counts.evaluated++;
    else if (res.outcome === 'quota-exhausted') counts.quotaHit = true;
    else if (res.outcome === 'unconfirmed-dead-posting') counts.recheck++;
    else counts.failed++;
  }
  const notStarted = pendingCount - results.size;
  const exitCode = counts.failed > 0 ? 1 : counts.quotaHit ? EXIT_QUOTA : 0;
  return { ...counts, notStarted, exitCode };
}

async function main() {
  const { limit: limitCount, concurrency: CONCURRENCY, model } = parseBatchArgs(process.argv.slice(2));
  let evalMode;
  try {
    evalMode = parseCliMode();
  } catch (err) {
    console.error(`❌ ${err.message}`);
    process.exit(1);
  }
  setupEnvironment(model);
  loadContext(evalMode);

  if (!existsSync(PATHS.pipeline)) {
    console.log("No pipeline.md found.");
    return;
  }

  const pipelineLines = readFileSync(PATHS.pipeline, 'utf-8').split('\n');
  const pendingIndices = pendingOfferIndices(pipelineLines, limitCount);
  if (pendingIndices.length === 0) {
    console.log("No pending [-] offers found in pipeline.md.");
    return;
  }
  console.log(`Found ${pendingIndices.length} pending offers.`);
  const browser = await chromium.launch(browserLaunchOptions(
    { headless: true },
    { projectRoot: DATA_ROOT, processEnv: BROWSER_PROCESS_ENV },
  ));
  
  const results = await processPipelineBatch(pendingIndices, CONCURRENCY, (lineIdx, runIdx) => {
    return processOffer(browser, pipelineLines[lineIdx], runIdx);
  });

  await browser.close();
  console.log(formatBreakdown(usageTracker, modelName, 'gemini'));
  const summary = summarizeBatch(results, pendingIndices.length);
  console.log(`\n📋 Evaluated ${summary.evaluated}, closed ${summary.closed}, failed ${summary.failed}, ` +
    `left for re-check ${summary.recheck}, not started ${summary.notStarted}` +
    (summary.quotaHit ? ' (daily quota reached; the rest stays pending)' : ''));
  process.exitCode = summary.exitCode;

  // Rewrite pipeline.md inline
  await finishPipelineBatch(PATHS.pipeline, pipelineLines, results);

  console.log(`\n🎉 Batch processing complete! Merging tracker additions...`);
  try {
    const mergeOutput = execFileSync(process.execPath, [join(ROOT, 'merge-tracker.mjs')], { cwd: ROOT, encoding: 'utf-8' });
    console.log(mergeOutput.trim());
  } catch (err) {
    console.error(`⚠️ Failed to merge tracker: ${err.message}`);
  }
}

if (isMainModule(import.meta.url)) {
  main().catch(err => {
    console.error(err);
    process.exit(1);
  });
}

// Once one offer reports the daily quota used up, no further offer is
// started: each would spend its retries on requests that cannot succeed today.
// Offers already running finish; offers never started stay pending.
export async function processPipelineBatch(pendingIndices, concurrency, processorFn) {
  let active = 0;
  let index = 0;
  let stopped = false;
  const results = new Map();

  await new Promise((resolve) => {
    function next() {
      if ((stopped || index >= pendingIndices.length) && active === 0) {
        resolve();
        return;
      }
      while (!stopped && active < concurrency && index < pendingIndices.length) {
        active++;
        const currentIndex = index++;
        const lineIdx = pendingIndices[currentIndex];
        
        processorFn(lineIdx, currentIndex + 1)
          .then(res => {
            results.set(lineIdx, res);
            if (res?.outcome === 'quota-exhausted') stopped = true;
          })
          .catch(() => {})
          .finally(() => {
            active--;
            next();
          });
      }
    }
    next();
  });

  return results;
}
