#!/usr/bin/env node
/**
 * openai-eval.mjs — OpenAI-compatible Job Offer Evaluator for career-ops
 *
 * Evaluate job offers with ANY OpenAI-compatible chat endpoint instead of Claude.
 * Works with OpenAI, OpenRouter, Requesty, Cheaper Inference, API Route, Runcrate, CloudGPU, cheapaimodel, UberLLM, Standard Compute, onomeo, TrustedRouter, Straitly, IteraCompute, airub, Hopscotch, Together, Groq, DeepSeek, Zhipu GLM,
 * MiniMax, Fireworks, and local servers that speak the OpenAI API (LM Studio, llama.cpp,
 * vLLM, Ollama's /v1). Point it at a base URL + model + key and go.
 *
 * Reads evaluation logic from modes/oferta.md + modes/_shared.md (plus the
 * market layers language.modes_dir selects, via lib/eval-mode-files.mjs), reads the
 * user's resume from cv.md, and evaluates a Job Description passed inline or
 * via --file. Mirrors ollama-eval.mjs / gemini-eval.mjs.
 *
 * Usage:
 *   node openai-eval.mjs "Paste full JD text here"
 *   node openai-eval.mjs --file ./jds/my-job.txt
 *   node openai-eval.mjs --url https://openrouter.ai/api/v1 --model meta-llama/llama-3.3-70b-instruct --file ./jds/job.txt
 *
 * Requires (for hosted endpoints):
 *   OPENAI_API_KEY (or --key)   — your provider key
 *   OPENAI_BASE_URL (or --url)  — the provider's OpenAI-compatible base, e.g.
 *                                 https://openrouter.ai/api/v1
 *   OPENAI_MODEL (or --model)   — the model id
 *
 * Privacy: your cv.md + the full JD are sent to the configured endpoint. Pick a
 * provider you trust; for fully local/private use, run a local server and point
 * --url at http://localhost:... (or use ollama-eval.mjs).
 */

import { readFileSync, existsSync, writeFileSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { randomUUID } from 'crypto';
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
import { buildCavemanOutputRule, resolveCavemanMode, resolveLlmProxy } from './lib/token-optimizer.mjs';
import { untrustedInput } from './lib/untrusted-input.mjs';
import { endpointHeaders, buildTokenLimit } from './lib/endpoint-headers.mjs';
import { redactKey as redactKeyWith } from './lib/redact-key.mjs';
import { assertLlmRequestAllowed } from './lib/llm-outbound.mjs';
import { guardPosting, withIntegrityLine } from './posting-guard.mjs';
import { installPiiInterceptor } from './lib/pii-interceptor.mjs';
import {
  isPostingUrl, normalizedTrackerScore, parseScoreSummary, slugifyCompany, tsvSafe,
} from './lib/tracker-addition.mjs';
import { NO_INVENTED_PAY_RULE, normalizeEvaluationText } from './lib/eval-evidence.mjs';

// Ambient guard over global fetch (idempotent); the explicit gate below is the
// primary layer, this covers anything the script hands to fetch directly.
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
  cv:        join(DATA_ROOT, 'cv.md'),
  profileYml: getProfilePath(),
  profile:    join(DATA_ROOT, 'modes', '_profile.md'),
  custom:     join(DATA_ROOT, 'modes', '_custom.md'),
  reports:    join(DATA_ROOT, 'reports'),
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
║       career-ops — OpenAI-compatible Evaluator (any endpoint)     ║
╚══════════════════════════════════════════════════════════════════╝

  Evaluate a job offer with any OpenAI-compatible chat API instead of Claude.

  USAGE
    node openai-eval.mjs "<JD text>"
    node openai-eval.mjs --file ./jds/my-job.txt
    node openai-eval.mjs --url <base> --model <id> --file ./jds/job.txt

  OPTIONS
    --file <path>    Read JD from a file instead of inline text
    --model <id>     Model id            (env OPENAI_MODEL; MiniMax direct default
                                         MiniMax-M3.1-Flash, otherwise gpt-4o-mini)
    --url <base>     OpenAI-compatible base URL, including any /v1
                     (env OPENAI_BASE_URL, default https://api.openai.com/v1)
    --key <key>      API key             (env OPENAI_API_KEY)
    --posting-url <url>  Posting URL, recorded in the report header and
                     used as the tracker's dedup key
    --no-save        Do not save report to reports/ directory
    --no-compress    Skip token budget compression (full context injection)
    --help           Show this help

  ENV
    OPENAI_API_KEY, OPENAI_BASE_URL, OPENAI_MODEL, OPENAI_TIMEOUT_MS
    CAREER_OPS_MAX_TOKENS  Output cap per evaluation (default 32768). Keeps a
                     gateway like OpenRouter from reserving credit for the
                     model's whole output window (HTTP 402 on a low balance).

  PROVIDER EXAMPLES (cheap / free-tier friendly — addresses token cost)
    OpenRouter:  --url https://openrouter.ai/api/v1   --model deepseek/deepseek-chat
    Requesty:    --url https://router.requesty.ai/v1  --model deepseek/deepseek-chat
    Cheaper Inference: --url https://api.cheaperinference.com/v1  --model gpt-5.4-mini
    API Route:   --url https://global.api-route.com/v1  --model gpt-5.5
    Runcrate:    --url https://api.runcrate.ai/v1  --model deepseek-ai/DeepSeek-V4.1-Flash
    CloudGPU:    --url https://cloudgpu.app/v1  --model deepseek-v4.1-flash
    cheapaimodel: --url https://api.cheapaimodel.ai/v1  --model deepseek-v4-1-flash
    UberLLM:     --url https://api.uberllm.dev/v1  --model deepseek/deepseek-v4-flash
    Standard Compute: --url https://api.stdcmpt.com/v1  --model StandardCompute
    onomeo:      --url https://onomeo.com/v1  --model deepseek-v4.1-flash
    TrustedRouter: --url https://api.trustedrouter.com/v1  --model deepseek/deepseek-v4-flash
    Straitly:    --url https://api.straitly.ai/v1        --model deepseek/deepseek-v4-1-flash-1017
    IteraCompute: --url https://api.iteracompute.com/v1  --model deepseek/deepseek-v4.1-flash-1017
    airub:       --url https://api.airub.ru/v1         --model gpt-5.4-mini
    Hopscotch:   --url https://api.hopscotchlabs.ai/v1  --model z-ai/glm-5.3
    Together:    --url https://api.together.xyz/v1     --model meta-llama/Llama-3.3-70B-Instruct-Turbo
    Groq:        --url https://api.groq.com/openai/v1  --model llama-3.3-70b-versatile
    DeepSeek:    --url https://api.deepseek.com/v1     --model deepseek-chat
    Zhipu GLM:   --url https://open.bigmodel.cn/api/paas/v4  --model glm-4-flash
    MiniMax:     --url https://api.minimax.io/v1       --model MiniMax-M3.1-Flash
                 --url https://api.minimax.cn/v1       --model MiniMax-M3
    LM Studio:   --url http://localhost:1234/v1        --model <loaded-model>   (no key)

  EXAMPLES
    OPENAI_API_KEY=sk-... node openai-eval.mjs --file ./jds/job.txt
    node openai-eval.mjs --url http://localhost:1234/v1 --model local "<JD text>"
`);
  process.exit(0);
}

// Parse flags
let jdText     = '';
let postingUrl = '';
let modelName  = process.env.OPENAI_MODEL || '';
let baseUrl    = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
let explicitUrl = false;
let apiKey     = process.env.OPENAI_API_KEY || '';
let saveReport = true;
let noCompress = false;

// Value flags are read through lib/cli-flags.mjs, which sees both
// `--flag value` and `--flag=value`. The loop that read them before matched each
// flag only as its own token, so `--url=http://127.0.0.1:4000/v1` was skipped
// and the JD and CV went to the default endpoint (api.openai.com) with
// OPENAI_API_KEY instead of the gateway asked for; `--model=...` and `--key=...`
// fell back to the environment the same way, each without a word. A flag with
// an empty or missing value was skipped too; it now stops the run before any
// request.
const VALUE_FLAGS = ['--file', '--model', '--url', '--key', '--posting-url'];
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
if (args.includes('--no-compress')) noCompress = true;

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
  else if (flag === '--url') { baseUrl = value.replace(/\/$/, ''); explicitUrl = true; }
  else if (flag === '--key') apiKey = value;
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

// Redact the API key from endpoint-derived text before printing it.
const redactKey = (text) => redactKeyWith(text, apiKey);

// ---------------------------------------------------------------------------
// Upstream endpoint + security guard, followed by optional local Headroom routing.
// cv.md + the full JD (and the API key) are sent to this endpoint, so:
//   - Non-loopback endpoints MUST use HTTPS (never leak credentials/data in
//     cleartext); plain http is allowed only for localhost dev servers.
//   - Hosted (non-loopback) endpoints require an API key.
//   - Provider-specific formatting (buildSystemMessage, buildTokenLimit,
//     endpointHeaders, MiniMax model default) preserves the upstream host even
//     when transport is routed via a local Headroom proxy.
// ---------------------------------------------------------------------------
let upstreamHost;
{
  let parsed;
  try {
    parsed = new URL(baseUrl);
  } catch {
    console.error(`❌  Invalid OPENAI_BASE_URL: "${baseUrl}"`);
    process.exit(1);
  }
  upstreamHost = parsed.hostname;
  if (!modelName) {
    const isMiniMax = ['https://api.minimax.io', 'https://api.minimax.cn'].includes(parsed.origin)
      && parsed.pathname === '/v1';
    modelName = isMiniMax ? 'MiniMax-M3.1-Flash' : 'gpt-4o-mini';
  }
  const isUpstreamLoopback = upstreamHost === 'localhost' || upstreamHost === '127.0.0.1' || upstreamHost === '::1';

  if (!isUpstreamLoopback && parsed.protocol !== 'https:') {
    console.error(`
❌  Refusing to use a non-HTTPS remote endpoint: ${baseUrl}

   Your CV, the job description, and your API key would be sent in cleartext.
   Use an https:// endpoint, or http://localhost:... for a local server.
`);
    process.exit(1);
  }

  if (!isUpstreamLoopback && !apiKey) {
    console.error(`
❌  No API key for ${upstreamHost}.

   Set one and re-run:
     OPENAI_API_KEY=your_key node openai-eval.mjs ...
   or pass --key <key>. (Local servers at localhost may not need one.)
`);
    process.exit(1);
  }
}

const proxyRoute = await resolveLlmProxy({
  protocol: 'openai',
  baseUrl,
  explicitUrl,
  workflow: 'evaluate',
  dataRoot: DATA_ROOT,
});
baseUrl = proxyRoute.baseUrl;

let endpointHost;
{
  let parsed;
  try {
    parsed = new URL(baseUrl);
  } catch {
    console.error(`❌  Invalid OPENAI_BASE_URL: "${baseUrl}"`);
    process.exit(1);
  }
  endpointHost = parsed.hostname;
  const isLoopback = endpointHost === 'localhost' || endpointHost === '127.0.0.1' || endpointHost === '::1';

  if (!isLoopback && parsed.protocol !== 'https:') {
    console.error(`
❌  Refusing to use a non-HTTPS remote endpoint: ${baseUrl}

   Your CV, the job description, and your API key would be sent in cleartext.
   Use an https:// endpoint, or http://localhost:... for a local server.
`);
    process.exit(1);
  }
}

// Build the chat-completions endpoint from the base URL (which already includes
// any provider version segment, e.g. ".../v1"), matching the OpenAI SDK convention.
const endpoint = `${baseUrl}/chat/completions`;

// ---------------------------------------------------------------------------
// File helpers
// ---------------------------------------------------------------------------
/**
 * Read a file and return its trimmed contents, or a placeholder if missing.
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
// Load context files
// ---------------------------------------------------------------------------
console.log('\n📂  Loading context files...');

const cvContent     = readFile(PATHS.cv,         'cv.md');
const profileYml    = readFile(PATHS.profileYml, 'config/profile.yml');
// language.modes_dir picks the market layers read on top of the English canon.
const modeFiles = resolveEvalModeFiles(ROOT, parseModesDir(profileYml));
for (const warning of modeFiles.warnings) console.warn(`⚠️   ${warning}`);
const { sharedContent: sharedContext, evaluationContent: ofertaLogic } = assembleEvalModeText(
  modeFiles,
  (rel) => readFile(join(ROOT, rel), rel),
);
console.log(`🧭  Mode files: ${describeEvalModeFiles(modeFiles)}`);
const profileContent = readFile(PATHS.profile,   'modes/_profile.md');
// _custom.md is optional: an absent file is a valid end state, so no warning.
const customContent = existsSync(PATHS.custom) ? readFileSync(PATHS.custom, 'utf-8').trim() : '';
const languageInstruction = outputLanguageInstruction(parseOutputLanguage(profileYml));

// Output cap. With no limit in the request, a gateway budgets the call for the
// model's whole output window: OpenRouter reserves prompt + max output at the
// model's price before generating anything, and answers HTTP 402 when the
// balance cannot cover that reservation, even when the report costs cents.
//
// 32768 holds a full A-G report (about 9K tokens at the 99th percentile) plus
// the reasoning a thinking model spends before it (up to ~26K seen), so the cap
// bounds the reservation without cutting a normal evaluation short.
const DEFAULT_MAX_TOKENS = 32768;

// Empty means unset, as for every other variable here. Digits only, so "8k"
// is refused instead of being read as 8.
const maxTokensEnv = process.env.CAREER_OPS_MAX_TOKENS?.trim();
const maxTokens = maxTokensEnv ? (/^\d+$/.test(maxTokensEnv) ? Number(maxTokensEnv) : NaN) : DEFAULT_MAX_TOKENS;
if (!(maxTokens > 0)) {
  console.error(`❌  Invalid CAREER_OPS_MAX_TOKENS: "${process.env.CAREER_OPS_MAX_TOKENS}" — must be a positive integer (output tokens).`);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Build system prompt with token budget management
// ---------------------------------------------------------------------------
const cavemanMode = noCompress ? 'off' : resolveCavemanMode();
const { contextBody, budgetReport } = buildBudgetedPrompt({
  sharedContent: sharedContext,
  ofertaContent: ofertaLogic,
  cvContent,
  profileYml,
  profileContent,
  customContent,
  jdText,
  jdInContext: false, // The user message carries the JD; still budget it once.
  noCompress,
  modelName,
  outputTokens: modelName === 'MiniMax-M4' ? maxTokens : undefined,
  cavemanMode,
  pruneGenerationSections: cavemanMode !== 'off',
  headlessToolless: cavemanMode !== 'off',
});

// Log token budget info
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
${buildCavemanOutputRule(cavemanMode)}`;

// ---------------------------------------------------------------------------
// Prompt caching (#1709) — engine 2 of the four from #1709, same shape as the
// OpenRouter runner. The static prefix (shared + oferta + cv, ~12K tokens) is
// byte-identical across every offer, yet was re-sent and re-billed each call.
//
// Host-gated on purpose: OpenAI-compatible gateways (OpenRouter, Requesty, DeepSeek, …)
// honor an ephemeral `cache_control` breakpoint on the prefix and reuse it
// across back-to-back calls within the cache TTL. api.openai.com instead caches
// long prefixes automatically and may reject the non-standard field, so it gets
// a plain-string system message. Either way the prompt TEXT is unchanged.
export function buildSystemMessage(prompt, host) {
  if (host === 'api.openai.com') return { role: 'system', content: prompt };
  return {
    role: 'system',
    content: [{ type: 'text', text: prompt, cache_control: { type: 'ephemeral' } }],
  };
}

// ---------------------------------------------------------------------------
// Ending a run after a request
// ---------------------------------------------------------------------------
// Once a request has been made, the run ends by setting the exit code and
// letting the event loop drain, not with process.exit(). On Windows, some Node
// versions can abort in process.exit() after a request (nodejs/node#56645), and
// the run then ends with exit code 3221226505 instead of 1; ollama-eval.mjs has
// the versions and the measurement (#7096).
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
// Call the OpenAI-compatible endpoint
// ---------------------------------------------------------------------------
// Digits only (parseInt read "300s" as a 300 ms timeout) and at most 2^31-1 ms:
// AbortSignal.timeout() fires a longer delay after 1 ms, and throws past 2^32-1.
const timeoutRaw = (process.env.OPENAI_TIMEOUT_MS || '300000').trim();
const timeoutMs = /^\d+$/.test(timeoutRaw) ? Number(timeoutRaw) : NaN;
if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) {
  console.error(`❌  Invalid OPENAI_TIMEOUT_MS: "${process.env.OPENAI_TIMEOUT_MS}" — must be a positive integer of at most 2147483647 (milliseconds).`);
  process.exit(1);
}

console.log(`\n🔒  Privacy: your cv.md + JD will be sent to ${endpointHost}.`);
console.log(`🤖  Calling ${modelName} via ${endpointHost} (output cap ${maxTokens} tokens)... this may take a minute.\n`);

// One evaluation is one conversation: a single id for every request in this run.
const SESSION_ID = randomUUID();
// VERSION may carry a release-please marker ("1.38.0 # x-release-please-version").
let careerOpsVersion;
try { careerOpsVersion = readFileSync(join(ROOT, 'VERSION'), 'utf-8').trim().split(/\s+/)[0] || undefined; } catch { /* default User-Agent version */ }

const headers = { 'Content-Type': 'application/json' };
if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;
// OpenCode Go asks for a session id and an own user agent (observed: HTTP 400 MissingSessionID without it):
// https://opencode.ai/v2/docs/console/go/#where-can-i-use-it
Object.assign(headers, endpointHeaders(upstreamHost, SESSION_ID, careerOpsVersion));
Object.assign(headers, proxyRoute.headers);

let evaluationText;
let evaluationUsage = null;
try {
  // Privacy gate: inspect the complete serialized request before it leaves the
  // machine. Shared boundary so openai-eval and openai-tailor cannot diverge.
  // The retry is a second body, so it is checked on its own.
  // Streaming (SSE): llama.cpp/Unsloth brauchen bei langen Generationen den
  // sofortigen Header; Non-Streaming läuft in Node/undici in den 5-Minuten-
  // Header-Timeout, bevor die erste Zeile ankommt (8 t/s × 22k-Prefill).
  const signal = AbortSignal.timeout(timeoutMs);
  const send = (withUsage) => {
    const requestBody = JSON.stringify({
      model:    modelName,
      messages: [
        buildSystemMessage(systemPrompt, upstreamHost),
        { role: 'user', content: `${posting.blockG}${untrustedInput(jdText)}` },
      ],
      stream:      true,
      ...(withUsage && { stream_options: { include_usage: true } }),
      temperature: 0.4,
      ...buildTokenLimit(maxTokens, upstreamHost),
    });
    assertLlmRequestAllowed(endpoint, requestBody);
    return fetch(endpoint, {
      method: 'POST',
      headers,
      body: requestBody,
      signal,
    });
  };

  let res = await send(true);
  let body = res.ok ? '' : await res.text();
  // Mistral, among others, answers an unknown field with 400/422 and names it.
  if ((res.status === 400 || res.status === 422) && /stream_options|include_usage/.test(body)) {
    res = await send(false);
    body = res.ok ? '' : await res.text();
  }

  if (!res.ok) {
    console.error(`❌  API error: HTTP ${res.status}`);
    // The body is the gateway's own text, and the one place this request's key
    // can come back out. gemini-eval.mjs redacts its key from error text the
    // same way; redact before truncating so a long key cannot survive in pieces.
    console.error(`    ${redactKey(body).slice(0, 300)}`);
    if (res.status === 401 || res.status === 403) {
      console.error(`    → Check your API key for ${endpointHost}.`);
    } else if (res.status === 402) {
      console.error(`    → Not enough credit at ${endpointHost} for the prompt plus the ${maxTokens}-token output cap.`);
      console.error(`      Top up, or lower CAREER_OPS_MAX_TOKENS.`);
    } else if (res.status === 404) {
      console.error(`    → Check --url (it should include any /v1 segment) and --model id.`);
    }
    await exitWhenDrained(1);
  }

  // Keep transport EOF distinct from a successfully completed generation.
  const parts = [];
  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  // Bound each decoded line and joined event to 1 Mi UTF-16 code units, not the
  // transport chunk or total reply: a chunk may contain many small events.
  const recordLimit = 1024 * 1024;
  let sseBuf = '';
  let thinkOpen = false;
  let streamDone = false;
  let finishReason = null;
  let answer = '';
  let eventData = [];
  let eventSize = 0;
  const consumeEvent = () => {
    if (!eventData.length) return;
    const payload = eventData.join('\n').trim();
    eventData = [];
    eventSize = 0;
    if (payload === '[DONE]') { streamDone = true; return; }
    let obj;
    try {
      obj = JSON.parse(payload);
    } catch {
      // Do not echo the payload: JSON.parse would quote its first characters, and a
      // key left as that prefix no longer matches the catch-level redaction. The
      // payload is not rewritten either — a key that collides with a field value
      // (finish_reason "stop", say) must not change what a valid event means.
      throw new Error('Malformed SSE payload from the endpoint (not valid JSON).');
    }
    // Redact before the cut: a key that straddles the 300-character boundary would
    // otherwise leave a fragment that the catch-level redaction can no longer match.
    if (obj.error) throw new Error(redactKey(obj.error.message || obj.error).slice(0, 300));
    // Some compatible endpoints report running totals or Groq-shaped usage.
    // Keep the latest complete counts, including a genuine measured zero.
    const usage = obj.usage ?? obj.x_groq?.usage;
    if (Number.isFinite(usage?.prompt_tokens) && usage.prompt_tokens >= 0
        && Number.isFinite(usage?.completion_tokens) && usage.completion_tokens >= 0) {
      evaluationUsage = {
        ...usage,
        total_tokens: usage.total_tokens ?? usage.prompt_tokens + usage.completion_tokens,
      };
    }
    const choice = obj.choices?.[0];
    if (choice?.finish_reason != null) {
      finishReason = choice.finish_reason;
      if (finishReason === 'length') {
        console.error(`⚠️   The reply stopped at the ${maxTokens}-token output cap, so the evaluation may be truncated (missing blocks or score summary).`);
        console.error(`    Raise CAREER_OPS_MAX_TOKENS to allow a longer reply.`);
      }
      if (finishReason !== 'stop') throw new Error(`Incomplete evaluation: finish_reason=${finishReason}`);
    }
    const d = choice?.delta ?? {};
    if (d.tool_calls?.length || d.function_call) {
      throw new Error('The endpoint returned an unsupported tool call instead of an evaluation.');
    }
    if (d.reasoning_content) {
      if (!thinkOpen) { parts.push('\n<think>\n'); thinkOpen = true; }
      parts.push(d.reasoning_content);
    }
    if (d.content) {
      if (thinkOpen) { parts.push('\n</think>\n\n'); thinkOpen = false; }
      parts.push(d.content);
      answer += d.content;
    }
  };
  const consumeLine = line => {
    if (line.length > recordLimit) throw new Error('Stream line exceeds the 1 Mi code-unit limit');
    line = line.replace(/\r$/, '');
    if (!line) consumeEvent();
    else if (line.startsWith('data:')) {
      const data = line.slice(5).replace(/^ /, '');
      eventSize += data.length + (eventData.length ? 1 : 0);
      if (eventSize > recordLimit) throw new Error('Stream event exceeds the 1 Mi code-unit limit');
      eventData.push(data);
    }
  };
  try {
    while (!streamDone) {
      const { done, value } = await reader.read();
      sseBuf += done ? decoder.decode() : decoder.decode(value, { stream: true });
      let nl;
      while (!streamDone && (nl = sseBuf.indexOf('\n')) >= 0) {
        consumeLine(sseBuf.slice(0, nl));
        sseBuf = sseBuf.slice(nl + 1);
      }
      if (!streamDone && sseBuf.length > recordLimit) throw new Error('Stream line exceeds the 1 Mi code-unit limit');
      if (done) {
        if (sseBuf) consumeLine(sseBuf);
        consumeEvent();
        break;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (!streamDone && finishReason !== 'stop') throw new Error('Incomplete evaluation: stream ended before completion');
  if (!answer.trim()) throw new Error('The endpoint returned an empty response.');
  if (thinkOpen) parts.push('\n</think>\n');
  evaluationText = parts.join('').trim();
  if (evaluationUsage) tracker.record('evaluation', normalizeOpenAIUsage(evaluationUsage));
} catch (err) {
  if (err.name === 'TimeoutError') {
    console.error(`❌  Request timed out after ${Math.round(timeoutMs / 1000)}s.`);
    console.error(`    Try a smaller/faster model, or increase OPENAI_TIMEOUT_MS.`);
  } else {
    console.error(`❌  API call failed: ${redactKey(err.message)}`);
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
console.log('  CAREER-OPS EVALUATION — powered by ' + modelName + ' (' + endpointHost + ')');
console.log('═'.repeat(66) + '\n');
console.log(evaluationText);

// ---------------------------------------------------------------------------
// Parse score summary
// ---------------------------------------------------------------------------
const summary    = parseScoreSummary(evaluationText);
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
**Tool:** OpenAI-compatible (${modelName} @ ${endpointHost})

---

${evaluationText.replace(/---SCORE_SUMMARY---[\s\S]*?---END_SUMMARY---/, '').trim()}
`;

    writeFileSync(reportPath, withJdArchiveSection(reportContent, jdText), 'utf-8');
    console.log(`\n✅  Report saved: reports/${filename}`);

    if (!trackable) {
      console.warn(`\n⚠️   The reply has no ${summary ? 'company and role in its SCORE_SUMMARY' : 'SCORE_SUMMARY block'}, so no tracker row was written.`);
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
        tsvSafe(`OpenAI-compatible evaluation (${modelName})`),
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
  ? formatBreakdown(tracker, modelName, 'openai')
  : `Token breakdown:\n  evaluation:    usage unavailable (endpoint did not report token counts)\n  (metadata: model=${modelName}, provider=openai)`);
