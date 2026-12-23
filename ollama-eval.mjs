#!/usr/bin/env node
/**
 * ollama-eval.mjs — Ollama-powered Job Offer Evaluator for career-ops
 *
 * Local, free, private alternative to the Claude-based pipeline.
 * Reads evaluation logic from modes/oferta.md + modes/_shared.md (plus the
 * market layers language.modes_dir selects, via lib/eval-mode-files.mjs),
 * reads the user's resume from cv.md, and evaluates a Job Description
 * passed as a CLI argument or file.
 *
 * Usage:
 *   node ollama-eval.mjs "Paste full JD text here"
 *   node ollama-eval.mjs --file ./jds/my-job.txt
 *   node ollama-eval.mjs --model qwen2.5:72b --file ./jds/my-job.txt
 *
 * Requires:
 *   Ollama running locally — https://ollama.com
 *   A model pulled:  ollama pull llama3.3
 *
 * Context window guidance:
 *   The prompt (cv + modes + JD) is ~10K-15K tokens.
 *   Recommended models (32K+ context): llama3.3, mistral-nemo, qwen2.5, gemma3
 *   Smaller models (llama3.2:3b, phi3) may produce incomplete evaluations.
 */

import { readFileSync, existsSync, writeFileSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { getCareerOpsRoot, getProfilePath } from './path-resolver.mjs';
import { flagValue, hasFlag } from './lib/cli-flags.mjs';
import { localToday } from './lib/local-today.mjs';
import { withJdArchiveSection } from './lib/jd-archive-section.mjs';
import { TSV_ADDITION_HEADER } from './tracker-parse.mjs';
import { outputLanguageInstruction, parseModesDir, parseOutputLanguage } from './profile-language.mjs';
import { assembleEvalModeText, describeEvalModeFiles, resolveEvalModeFiles } from './lib/eval-mode-files.mjs';
import {
  formatReportNumber, releaseReportNumbers, reserveReportNumbers,
} from './reserve-report-num.mjs';
import { TokenAccumulator, formatBreakdown, normalizeOpenAIUsage } from './utils/token-tracker.mjs';
import { buildBudgetedPrompt } from './lib/context-budget.mjs';
import { untrustedInput } from './lib/untrusted-input.mjs';
import { assertLlmRequestAllowed } from './lib/llm-outbound.mjs';
import { guardPosting, withIntegrityLine } from './posting-guard.mjs';
import { installPiiInterceptor } from './lib/pii-interceptor.mjs';
import { parseReportVerdict } from './lib/tracker-addition.mjs';
import {
  isPostingUrl, normalizedTrackerScore, parseScoreSummary, slugifyCompany, tsvSafe,
} from './lib/tracker-addition.mjs';
import { NO_INVENTED_PAY_RULE, normalizeEvaluationText } from './lib/eval-evidence.mjs';

// Ambient guard over global fetch (idempotent); the explicit gate below is the
// primary layer.
installPiiInterceptor();

const tracker = new TokenAccumulator();
tracker.recordZeroToken('scan');
tracker.recordZeroToken('pdf payload');

try {
  const { config } = await import('dotenv');
  // The data root's .env first: doctor.mjs, remember-cli.mjs, scan.mjs and the
  // plugin engine all read it there. The working directory's .env, the only one
  // read before, still supplies what the data root's leaves unset.
  config({ path: [join(getCareerOpsRoot(), '.env'), join(process.cwd(), '.env')] });
} catch { /* dotenv optional */ }

const ROOT = dirname(fileURLToPath(import.meta.url));
const DATA_ROOT = getCareerOpsRoot();

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------
const PATHS = {
  cv:      join(DATA_ROOT, 'cv.md'),
  profile: join(DATA_ROOT, 'modes', '_profile.md'),
  custom:  join(DATA_ROOT, 'modes', '_custom.md'),
  profileYml: getProfilePath(),
  reports: join(DATA_ROOT, 'reports'),
  // CAREER_OPS_ADDITIONS mirrors merge-tracker.mjs:43. Writing under DATA_ROOT
  // regardless would drop the addition somewhere the merge it instructs never
  // looks, so the evaluation would sit there unread.
  trackerAdditions: process.env.CAREER_OPS_ADDITIONS
    ? process.env.CAREER_OPS_ADDITIONS
    : join(DATA_ROOT, 'batch', 'tracker-additions'),
};

// ---------------------------------------------------------------------------
// CLI argument parsing
// ---------------------------------------------------------------------------
const args = process.argv.slice(2);

if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
  console.log(`
╔══════════════════════════════════════════════════════════════════╗
║           career-ops — Ollama Evaluator (local / free)          ║
╚══════════════════════════════════════════════════════════════════╝

  Evaluate a job offer using a local Ollama model instead of Claude.

  USAGE
    node ollama-eval.mjs "<JD text>"
    node ollama-eval.mjs --file ./jds/my-job.txt
    node ollama-eval.mjs --model qwen2.5:72b "<JD text>"

  OPTIONS
    --file <path>    Read JD from a file instead of inline text
    --model <name>   Ollama model to use (default: llama3.3)
    --url <url>      Ollama base URL (default: http://localhost:11434)
    --posting-url <url>  Posting URL, recorded in the report header and
                     used as the tracker's dedup key
    --no-save        Do not save report to reports/ directory
    --help           Show this help

  SETUP
    1. Install Ollama:  https://ollama.com
    2. Pull a model:    ollama pull llama3.3
    3. Start server:    ollama serve   (or it auto-starts)
    4. Run this script

  EXAMPLES
    node ollama-eval.mjs "We are looking for a Senior AI Engineer..."
    node ollama-eval.mjs --file ./jds/openai-swe.txt
    OLLAMA_MODEL=mistral-nemo node ollama-eval.mjs --file ./jds/job.txt
`);
  process.exit(0);
}

// Parse flags
let jdText    = '';
let postingUrl = '';
let modelName = process.env.OLLAMA_MODEL || 'llama3.3';
let baseUrl   = (process.env.OLLAMA_BASE_URL || 'http://localhost:11434').replace(/\/$/, '');
// Context window for the request AND the prompt budget. Defaults to the previous hardcoded
// 32768, so behaviour is unchanged unless OLLAMA_NUM_CTX is set. Raise it for a model with a
// bigger window; `ollama show` reports each model's ceiling (qwen2.5 caps at 32768).
// Digits only: parseInt read "32k" as 32, a 32-token context, and the prompt was
// cut to fit it.
const numCtxRaw = (process.env.OLLAMA_NUM_CTX || '32768').trim();
const numCtx = /^\d+$/.test(numCtxRaw) ? Number(numCtxRaw) : NaN;
if (!Number.isSafeInteger(numCtx) || numCtx <= 0) {
  console.error(`❌  Invalid OLLAMA_NUM_CTX: "${process.env.OLLAMA_NUM_CTX}" — must be a positive integer (tokens).`);
  process.exit(1);
}
// Checked here, with the other settings, before the server is contacted. Digits
// only (parseInt read "5m" as a 5 ms timeout) and at most 2^31-1 ms:
// AbortSignal.timeout() fires a longer delay after 1 ms, and throws past 2^32-1.
const timeoutRaw = (process.env.OLLAMA_TIMEOUT_MS || '300000').trim();
const timeoutMs = /^\d+$/.test(timeoutRaw) ? Number(timeoutRaw) : NaN;
if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) {
  console.error(`❌  Invalid OLLAMA_TIMEOUT_MS: "${process.env.OLLAMA_TIMEOUT_MS}" — must be a positive integer of at most 2147483647 (milliseconds).`);
  process.exit(1);
}
let saveReport = true;

// Value flags are read through lib/cli-flags.mjs, which sees both
// `--flag value` and `--flag=value`. The loop that read them before matched each
// flag only as its own token, so `--model=qwen3:8b` was skipped and the run used
// the default model, `--url=...` the default server and `--posting-url=...` no
// URL at all, each without a word. A flag with an empty or missing value was
// skipped the same way; it now stops the run before the server is contacted.
const VALUE_FLAGS = ['--file', '--model', '--url', '--posting-url'];
// Every occurrence is checked before any is used, so in `--model=a --model` the
// second flag's missing value stops the run rather than going unnoticed.
args.forEach((arg, i) => {
  const flag = VALUE_FLAGS.find((name) => hasFlag([arg], name));
  if (!flag) return;
  const value = arg === flag ? args[i + 1] : flagValue([arg], flag);
  if (value === undefined || !value.trim() || value.startsWith('--')) {
    console.error(`❌  ${flag} requires a value`);
    process.exit(1);
  }
});
if (args.includes('--no-save')) saveReport = false;

// One pass in argument order, as the loop this replaces made: each occurrence
// is read for its own value, so a later `--model` overrides an earlier one and
// `--file a.txt --file b.txt` reads b.txt. The JD is the --file contents and the
// words that are not a flag's value; the word after a value flag in the space
// form is that flag's value, not JD text.
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  const flag = VALUE_FLAGS.find((name) => hasFlag([arg], name));
  if (!flag) {
    if (!arg.startsWith('--')) jdText += (jdText ? '\n' : '') + arg;
    continue;
  }
  const value = arg === flag ? args[++i] : flagValue([arg], flag);
  if (flag === '--model') modelName = value;
  else if (flag === '--url') baseUrl = value.replace(/\/$/, '');
  else if (flag === '--posting-url') postingUrl = value;
  else {
    const filePath = value;
    if (!existsSync(filePath)) {
      console.error(`❌  File not found: ${filePath}`);
      process.exit(1);
    }
    try {
      jdText = readFileSync(filePath, 'utf-8').trim();
    } catch (err) {
      console.error(`❌  Could not read file: ${filePath}`);
      console.error(`    ${err.message}`);
      process.exit(1);
    }
  }
}

if (!jdText) {
  console.error('❌  No Job Description provided. Run with --help for usage.');
  process.exit(1);
}

// Posting integrity gate (#46): the model reads the guard's cleaned text, never
// the raw posting, and gets the guard's findings as Block G input.
const posting = guardPosting(jdText);
jdText = posting.clean;

// A posting URL is the tracker's deterministic dedup key, so it is taken only in
// a form that can actually become one. Parsed, not prefix-matched: `https://`
// satisfies a prefix test and merge-tracker.mjs:697 would then classify it as
// the URL extra, but normalizeUrl yields no key for it -- so it would sit in the
// URL column looking like a key while deduping nothing. A placeholder written
// there would be worse still, handing every such row the same key.
if (postingUrl && !isPostingUrl(postingUrl)) {
  console.error(`❌  --posting-url must be a complete http(s) URL: "${postingUrl}"`);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// File helpers
// ---------------------------------------------------------------------------
/**
 * Read a file and return its trimmed contents, or a placeholder if missing.
 * Emits a console warning when the file is absent so the user knows context is incomplete.
 * @param {string} path - Absolute path to the file.
 * @param {string} label - Human-readable label used in the warning and placeholder.
 * @returns {string} File contents or a "[label not found]" placeholder.
 */
function readFile(path, label) {
  if (!existsSync(path)) {
    console.warn(`⚠️   ${label} not found at: ${path}`);
    return `[${label} not found — skipping]`;
  }
  return readFileSync(path, 'utf-8').trim();
}

// ---------------------------------------------------------------------------
// Loopback guard — cv.md + full JD are sent to this endpoint.
// A remote URL would silently exfiltrate private data.
// ---------------------------------------------------------------------------
{
  let hostname;
  try {
    hostname = new URL(baseUrl).hostname;
  } catch {
    console.error(`❌  Invalid OLLAMA_BASE_URL: "${baseUrl}"`);
    process.exit(1);
  }
  const isLoopback = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
  if (!isLoopback && process.env.OLLAMA_ALLOW_REMOTE !== '1') {
    console.error(`
❌  Remote Ollama endpoint detected: ${baseUrl}

   Your CV and job description would be sent to a remote server.
   This tool is designed for local use only.

   If you intentionally want to use a remote endpoint (e.g. tunnelled
   Ollama on a home server), set:
     OLLAMA_ALLOW_REMOTE=1 node ollama-eval.mjs ...
`);
    process.exit(1);
  }
}

// ---------------------------------------------------------------------------
// Ending a run after a request
// ---------------------------------------------------------------------------
// Once a request has been made, the run ends by setting the exit code and
// letting the event loop drain, not with process.exit(). On Windows, Node 23,
// 25, and 24.x and 26.x before 24.20.0 and 26.7.0 can abort in process.exit()
// after a request (nodejs/node#56645), and the run ends with exit code
// 3221226505 instead of 1. Measured 2026-11-14 on Node 24.14.1: a stream record
// over the size cap aborted 8 runs out of 8.
//
// This is top-level code, so the caller awaits the promise returned here. It
// never settles, so nothing after the await runs, and Node exits with
// process.exitCode once nothing else is pending: an exit code that is already
// set wins over the unsettled-await code 13. The unref'd timer still ends a run
// that something holds open, without holding the process open itself.
function exitWhenDrained(code) {
  process.exitCode = code;
  setTimeout(() => process.exit(code), 5_000).unref();
  return new Promise(() => {});
}

// ---------------------------------------------------------------------------
// Check Ollama is reachable before burning time on prompt assembly
// ---------------------------------------------------------------------------
try {
  const probe = await fetch(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(5_000) });
  if (!probe.ok) throw new Error(`HTTP ${probe.status}`);
} catch (err) {
  console.error(`
❌  Ollama not reachable at ${baseUrl}

   1. Install Ollama: https://ollama.com
   2. Start server:   ollama serve
   3. Pull a model:   ollama pull ${modelName}
`);
  await exitWhenDrained(1);
}

// ---------------------------------------------------------------------------
// Load context files
// ---------------------------------------------------------------------------
console.log('\n📂  Loading context files...');

const cvContent     = readFile(PATHS.cv,     'cv.md');
const profileContent = readFile(PATHS.profile, 'modes/_profile.md');
// _custom.md is optional: an absent file is a valid end state, so no warning.
const customContent = existsSync(PATHS.custom) ? readFileSync(PATHS.custom, 'utf-8').trim() : '';
const profileYml    = readFile(PATHS.profileYml, 'config/profile.yml');
// language.modes_dir picks the market layers read on top of the English canon.
const modeFiles = resolveEvalModeFiles(ROOT, parseModesDir(profileYml));
for (const warning of modeFiles.warnings) console.warn(`⚠️   ${warning}`);
const { sharedContent: sharedContext, evaluationContent: ofertaLogic } = assembleEvalModeText(
  modeFiles,
  (rel) => readFile(join(ROOT, rel), rel),
);
console.log(`🧭  Mode files: ${describeEvalModeFiles(modeFiles)}`);
const languageInstruction = outputLanguageInstruction(parseOutputLanguage(profileYml));

// ---------------------------------------------------------------------------
// Build system prompt with token budget management
// ---------------------------------------------------------------------------
const { contextBody, budgetReport } = buildBudgetedPrompt({
  sharedContent: sharedContext,
  ofertaContent: ofertaLogic,
  cvContent,
  profileYml,
  profileContent,
  customContent,
  jdText,
  jdInContext: false, // The user message carries the JD; still budget it once.
  maxTokens: numCtx, // matches options.num_ctx below
});

if (budgetReport.compressed) {
  console.log(`📊  Token budget: ${budgetReport.beforeTokens} → ${budgetReport.afterTokens} tokens (saved ${budgetReport.beforeTokens - budgetReport.afterTokens})`);
  console.log(`    Trimmed sections: ${budgetReport.removed.join(', ')}`);
  if (budgetReport.overBudget) {
    console.log(`    ⚠️  Still ${budgetReport.afterTokens - budgetReport.budget} tokens over budget after compression`);
  }
} else if (budgetReport.overBudget) {
  console.log(`⚠️  Token budget: ${budgetReport.totalTokens} tokens exceeds ${budgetReport.budget} limit by ${budgetReport.totalTokens - budgetReport.budget}`);
} else {
  console.log(`📊  Token budget: ${budgetReport.totalTokens} tokens (within ${budgetReport.budget} limit)`);
}

// An over-budget prompt is a request Ollama truncates: the report comes back
// short or missing blocks, and it reads as a bad model rather than a bad
// setting. Stop before the chat request and name the setting that would fit.
// numCtx is also options.num_ctx below, so the window printed is the one sent.
if (budgetReport.overBudget) {
  console.error(`❌  The prompt is ${budgetReport.afterTokens} tokens after compression, ${budgetReport.afterTokens - budgetReport.budget} over the ${budgetReport.budget}-token budget.`);
  console.error(`    OLLAMA_NUM_CTX is ${numCtx}; set it to at least ${budgetReport.neededMaxTokens}, or shorten the CV, the JD, or the mode files.`);
  process.exit(1);
}

const systemPrompt = `You are career-ops, an AI-powered job search assistant.
You evaluate job offers against the user's CV using a structured A-G scoring system.

Your evaluation methodology is defined below. Follow it exactly.

${contextBody}

═══════════════════════════════════════════════════════
IMPORTANT OPERATING RULES FOR THIS SESSION
═══════════════════════════════════════════════════════
1. You do NOT have access to WebSearch, Playwright, or file writing tools.
   - ${NO_INVENTED_PAY_RULE}
   - Block G (Legitimacy): analyze JD text only; skip URL/page freshness checks.
   - Post-evaluation file saving is handled by the script, not by you.
2. ${languageInstruction}
3. Generate Blocks A through G in full.
4. At the very end, output this exact machine-readable block:

---SCORE_SUMMARY---
COMPANY: <company name or "Unknown">
ROLE: <role title>
SCORE: <global score as decimal, e.g. 3.8>
ARCHETYPE: <detected archetype>
LEGITIMACY: <High Confidence | Proceed with Caution | Suspicious>
---END_SUMMARY---
`;

// ---------------------------------------------------------------------------
// Call Ollama
// ---------------------------------------------------------------------------
const endpoint = `${baseUrl}/api/chat`;

console.log(`🤖  Calling Ollama (${modelName})... this may take a minute.\n`);

let evaluationText;
let evaluationUsage = null;
try {
  // Privacy gate: inspect the complete serialized request before the network
  // call. Ollama may be local, but it may equally be a remote host set via
  // OLLAMA_BASE_URL — either way the payload is checked.
  const requestBody = JSON.stringify({
    model:    modelName,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user',   content: `${posting.blockG}${untrustedInput(jdText)}` },
    ],
    // stream:true so response headers arrive with the FIRST token. With stream:false
    // Ollama sends nothing until the whole report is generated, and Node's undici client
    // gives up at its own 300s headersTimeout — a deadline neither OLLAMA_TIMEOUT_MS nor
    // AbortSignal.timeout controls, which surfaced as a bare "fetch failed" at 5:01.
    stream: true,
    // Ollama's native /api/chat reads generation params from `options` only.
    // This call targets that endpoint (NOT the OpenAI-compatible /v1 route,
    // which ignores `options` and has no num_ctx equivalent), so both the
    // deterministic temperature and the enlarged context window actually take
    // effect. Without num_ctx here Ollama defaults to a 2048-token context and
    // silently truncates the prompt; without temperature it runs at 0.8.
    options: { temperature: 0.4, num_ctx: numCtx },
  });
  assertLlmRequestAllowed(endpoint, requestBody);
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: requestBody,
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!res.ok) {
    const body = await res.text();
    console.error(`❌  Ollama API error: HTTP ${res.status}`);
    console.error(`    ${body.slice(0, 300)}`);
    await exitWhenDrained(1);
  }

  // Streamed /api/chat is newline-delimited JSON: one object per token, the last carrying
  // done:true and the token counts.
  let acc = '', buf = '';
  let completed = false;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  // Cap each decoded NDJSON record at 1 Mi UTF-16 code units, not the whole
  // transport chunk or reply, which may contain many small records.
  const recordLimit = 1024 * 1024;
  const consumeLine = line => {
    if (line.length > recordLimit) throw new Error('Stream record exceeds the 1 Mi code-unit limit');
    if (!line.trim()) return;
    const obj = JSON.parse(line);
    if (obj.error) throw new Error(String(obj.error).slice(0, 300));
    if (completed) throw new Error('Unexpected data after completed evaluation');
    if (obj.message?.tool_calls?.length) throw new Error('Ollama returned an unsupported tool call instead of an evaluation.');
    if (obj.message?.content) acc += obj.message.content;
    if (obj.done === true) {
      if (obj.done_reason && obj.done_reason !== 'stop') {
        throw new Error(`Incomplete evaluation: done_reason=${obj.done_reason}`);
      }
      completed = true;
      if (Number.isFinite(obj.prompt_eval_count) && obj.prompt_eval_count >= 0
          && Number.isFinite(obj.eval_count) && obj.eval_count >= 0) {
        evaluationUsage = normalizeOpenAIUsage({
          prompt_tokens: obj.prompt_eval_count,
          completion_tokens: obj.eval_count,
          total_tokens: obj.prompt_eval_count + obj.eval_count,
        });
      }
    }
  };
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      consumeLine(line);
    }
    if (buf.length > recordLimit) throw new Error('Stream record exceeds the 1 Mi code-unit limit');
  }
  consumeLine(buf + decoder.decode());
  if (!completed) throw new Error('Incomplete evaluation: stream ended before done:true');
  evaluationText = acc.trim();
  if (!evaluationText) throw new Error('Ollama returned an empty response.');
  if (evaluationUsage) tracker.record('evaluation', evaluationUsage);
} catch (err) {
  if (err.name === 'TimeoutError') {
    console.error(`❌  Request timed out after ${Math.round(timeoutMs / 1000)}s.`);
    console.error(`    Try a smaller/faster model, or increase OLLAMA_TIMEOUT_MS.`);
  } else {
    console.error(`❌  Ollama API call failed: ${err.message}`);
  }
  await exitWhenDrained(1);
}

// ---------------------------------------------------------------------------
// Display evaluation
// ---------------------------------------------------------------------------
evaluationText = normalizeEvaluationText(evaluationText, jdText);
// The saved Block G carries the guard's verdict, whatever line the model wrote (#46).
evaluationText = withIntegrityLine(evaluationText, posting.findings);

console.log('\n' + '═'.repeat(66));
console.log('  CAREER-OPS EVALUATION — powered by Ollama (' + modelName + ')');
console.log('═'.repeat(66) + '\n');
console.log(evaluationText);

// ---------------------------------------------------------------------------
// Parse score summary
// ---------------------------------------------------------------------------
const block      = parseScoreSummary(evaluationText);
const summary    = block ?? parseReportVerdict(evaluationText, `${postingUrl}\n${jdText}`);
if (summary && !block) {
  console.log(`\nℹ️   The reply has no SCORE_SUMMARY block, so ${summary.company ? 'company, role' : 'role'} and score were read from the report.`);
  if (!summary.company) console.log('    The posting does not name the company the report gives, so that was left out.');
}
const company    = summary?.company    || 'unknown';
const role       = summary?.role       || 'unknown';
const score      = summary?.score      || '?';
const archetype  = summary?.archetype  || 'unknown';
const legitimacy = summary?.legitimacy || 'unknown';
// An addition for company and role "unknown" would merge as a real application.
const trackable  = Boolean(summary?.company && summary.role && summary.role.toLowerCase() !== 'unknown');

// ---------------------------------------------------------------------------
// Save report
// ---------------------------------------------------------------------------
if (saveReport) {
  let reservedNumbers = [];
  let saveStage = 'report';
  try {
    if (!existsSync(PATHS.reports)) {
      mkdirSync(PATHS.reports, { recursive: true });
    }

    reservedNumbers   = await reserveReportNumbers(1, { rootDir: DATA_ROOT, reportsDir: PATHS.reports });
    const num         = formatReportNumber(reservedNumbers[0]);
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
    const today       = localToday();
    const companySlug = slugifyCompany(company);
    const filename    = `${num}-${companySlug}-${today}.md`;
    const reportPath  = join(PATHS.reports, filename);

    const reportContent = `# Evaluation: ${company} — ${role}

**Date:** ${today}
**Archetype:** ${archetype}
**Score:** ${score}/5
**URL:** ${postingUrl || '(pasted)'}
**Legitimacy:** ${legitimacy}
**PDF:** pending
**Tool:** Ollama (${modelName})

---

${evaluationText.replace(/---SCORE_SUMMARY---[\s\S]*?---END_SUMMARY---/, '').trim()}
`;

    writeFileSync(reportPath, withJdArchiveSection(reportContent, jdText), 'utf-8');
    console.log(`\n✅  Report saved: reports/${filename}`);

    if (!trackable) {
      console.warn(`\n⚠️   The reply has no ${block ? 'company and role in its SCORE_SUMMARY' : 'SCORE_SUMMARY block'}, so no tracker row was written.`);
      console.warn('    Re-run the evaluation, or use a model that follows the report format.');
    } else {
      // AGENTS.md Pipeline Integrity rule 1: never hand the user a row to paste
      // into data/applications.md. Evaluations persist as a tracker addition and
      // merge-tracker.mjs applies dedup, status validation, report-link
      // normalization and the tracker lock. A pasted literal skipped all of that,
      // and at 8 cells it was also silently dropped by every reader's width guard.
      // Field order is the TSV contract's -- status BEFORE score; merge-tracker
      // swaps them into the tracker's own column order, resolved by name.
      const additionName = `${num}-${companySlug}.tsv`;
      const trackerFields = [
        String(parseInt(num, 10)),
        today,
        tsvSafe(company),
        tsvSafe(role),
        'Evaluated',
        normalizedTrackerScore(score),
        '❌',
        `[${num}](reports/${filename})`,
        tsvSafe(`Ollama evaluation (${modelName})`),
      ];
      // Optional tenth field, labelled in the header below so it resolves by name.
      // Pass 0 can then match on it instead of waiting for --backfill-urls.
      if (postingUrl) trackerFields.push(tsvSafe(postingUrl));
      // Header row first (#3517/#3706): merge-tracker resolves the fields by name,
      // so this row cannot be ingested into the wrong columns. The optional URL
      // needs its own label -- values are read BY label, so a tenth field the
      // header does not name is not mis-mapped, it is dropped.
      const additionHeader = postingUrl ? `${TSV_ADDITION_HEADER}\turl` : TSV_ADDITION_HEADER;
      saveStage = 'tracker addition';
      mkdirSync(PATHS.trackerAdditions, { recursive: true });
      writeFileSync(
        join(PATHS.trackerAdditions, additionName),
        `${additionHeader}\n${trackerFields.join('\t')}\n`,
        'utf-8',
      );
      console.log(`\n📊  Tracker addition saved: batch/tracker-additions/${additionName}`);
      console.log('    Run `node merge-tracker.mjs` to merge it into the tracker.');
    }
  } catch (err) {
    console.warn(`⚠️   Could not save evaluation (${saveStage}): ${err.message}`);
    process.exitCode = 1;
  } finally {
    if (reservedNumbers.length > 0) {
      try {
        await releaseReportNumbers(reservedNumbers, { reportsDir: PATHS.reports });
      } catch (err) {
        console.warn(`⚠️   Could not release report reservation: ${err.message}`);
      }
    }
  }
}

console.log('\n' + '─'.repeat(66));
console.log(`  Score: ${score}/5  |  Archetype: ${archetype}  |  Legitimacy: ${legitimacy}`);
console.log('─'.repeat(66) + '\n');

console.log(evaluationUsage
  ? formatBreakdown(tracker, modelName, 'ollama')
  : `Token breakdown:\n  evaluation:    usage unavailable (endpoint did not report token counts)\n  (metadata: model=${modelName}, provider=ollama)`);
