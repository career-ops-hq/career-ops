/**
 * lib/token-optimizer.mjs — Local Caveman compression + Headroom proxy layer
 *
 * Cuts input and output token consumption across career-ops evaluators, batch
 * runners, and spawned agent CLIs via three strictly local-first mechanisms:
 *
 *   1. Caveman Markdown Compression — Deterministic, zero-API-call prompt
 *      compaction for system instructions (`modes/_shared.md`, `modes/oferta.md`,
 *      `modes/_writing.md`, `modes/pdf.md`, `batch/batch-prompt.md`). Strips
 *      ceremonial prose, filler adverbs, verbose phrasing, and decorative divider
 *      bloat while preserving 100% of YAML frontmatter, fenced code blocks,
 *      inline code, URLs, quoted literals, headings, table structure, numbers,
 *      and negations. Candidate data (`cv.md`, `config/profile.yml`) and raw job
 *      descriptions are NEVER rewritten, preserving anti-fabrication and
 *      provenance rules.
 *
 *   2. Caveman Output Discipline — Optional compact prompt directive (`caveman`
 *      or `ultracave`) that cuts completion token bloat in narrative prose
 *      while keeping all required report headings (Blocks A-H), `SCORE_SUMMARY`,
 *      `Machine Summary` YAML, and verbatim quotes/metrics intact.
 *
 *   3. Local Headroom Proxy Routing — Opt-in routing for OpenAI, OpenRouter,
 *      Anthropic, Gemini, and spawned CLI traffic through a user-run local
 *      Headroom proxy (`HEADROOM_PROXY_URL` or live `127.0.0.1:8787`). No data
 *      is sent to any third-party cloud gateway.
 */

import { accessSync, constants, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, extname, join, win32 } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { resolveCliLaunch } from './agent-launch.mjs';

export const DEFAULT_HEADROOM_HOST = '127.0.0.1';
export const DEFAULT_HEADROOM_PORT = 8787;

function isOpenRouterUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/\.+$/, '');
    return host === 'openrouter.ai' || host.endsWith('.openrouter.ai');
  } catch {
    return false;
  }
}

/**
 * Estimate token count (~4 effective chars per token, matching context-budget.mjs).
 * @param {string} text
 * @returns {number}
 */
export function estimatePromptTokens(text) {
  if (typeof text !== 'string' || text.length === 0) return 0;
  return Math.ceil(text.replace(/\s+/g, ' ').length / 4);
}

/**
 * Resolve active Caveman mode from environment variables.
 *
 * Opt-in by default (`'off'`) so existing installs and golden evaluations keep
 * byte-identical prompts unless explicitly enabled.
 *
 * Priority: CAREER_OPS_CAVEMAN > CAVEMAN_DEFAULT_MODE > default ('off').
 * Values:
 *   - unset, '', '0', 'false', 'off', 'none', 'disabled', 'no', 'manual' -> 'off'
 *   - 'ultra', 'ultracave' -> 'ultracave'
 *   - '1', 'true', 'on', 'caveman', 'full', 'lite' -> 'caveman'
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {'off' | 'caveman' | 'ultracave'}
 */
export function resolveCavemanMode(env = process.env) {
  const raw = String(env.CAREER_OPS_CAVEMAN ?? env.CAVEMAN_DEFAULT_MODE ?? 'off')
    .trim()
    .toLowerCase();
  if (!raw || ['0', 'false', 'off', 'none', 'disabled', 'no', 'manual'].includes(raw)) {
    return 'off';
  }
  if (['ultra', 'ultracave'].includes(raw)) {
    return 'ultracave';
  }
  if (['1', 'true', 'on', 'caveman', 'full', 'lite'].includes(raw)) {
    return 'caveman';
  }
  return 'off';
}

/**
 * Whether Caveman prompt/output compression is active.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {boolean}
 */
export function isCavemanEnabled(env = process.env) {
  return resolveCavemanMode(env) !== 'off';
}

// Phrase-level replacements safe outside code blocks, inline code, URLs, and quotes.
// None of these drop negations (not, never, no, only, except, without, cannot, must).
const PROSE_PHRASE_RULES = [
  [/\bin order to\b/gi, 'to'],
  [/\bfor the purpose of\b/gi, 'for'],
  [/\bdue to the fact that\b/gi, 'because'],
  [/\bthe reason is because\b/gi, 'because'],
  [/\bin the event that\b/gi, 'if'],
  [/\bat this point in time\b/gi, 'now'],
  [/\bwith regard to\b/gi, 'for'],
  [/\bwith respect to\b/gi, 'for'],
  [/\bin terms of\b/gi, 'for'],
  [/\bmake sure (?:to|that)\b/gi, 'ensure'],
  [/\bplease ensure that\b/gi, 'ensure'],
  [/\bit is important to note that\s+/gi, ''],
  [/\bplease note that\s+/gi, ''],
  [/\bkeep in mind that\s+/gi, ''],
  [/\byou should always\s+/gi, ''],
  [/\byou should\s+(?!not\b|never\b)/gi, ''],
  [/\bremember to\s+/gi, ''],
  [/\bas mentioned (?:above|earlier|previously),?\s*/gi, ''],
  [/\b(?:basically|essentially|simply|actually),?\s+/gi, ''],
  [/\b(?:furthermore|moreover|additionally|in addition),\s+/gi, ''],
  [/\bis responsible for ([a-z]+ing)\b/gi, '$1'],
  [/\bare responsible for ([a-z]+ing)\b/gi, '$1'],
  [/\butilizing\b/gi, 'using'],
  [/\butilize\b/gi, 'use'],
  [/\butilizes\b/gi, 'uses'],
  [/\bfacilitate\b/gi, 'help'],
  [/\bsubsequently\b/gi, 'then'],
  [/\bapproximately\b/gi, '~'],
];

/**
 * Deterministically compress Markdown instruction prose using Caveman rules
 * while keeping every technical payload verbatim:
 *   - YAML frontmatter
 *   - fenced code blocks (``` ... ``` and ~~~ ... ~~~)
 *   - HTML comments and ---SCORE_SUMMARY--- envelopes
 *   - inline code (`...`)
 *   - URLs (https://...)
 *   - double-quoted literals ("...")
 *   - markdown headings (# ... ###### ...)
 *   - negation/constraint words (not, never, no, only, except, must, without)
 *
 * @param {string} input
 * @param {{ mode?: 'off' | 'caveman' | 'ultracave', stripArticles?: boolean }} [options]
 * @returns {{ text: string, beforeTokens: number, afterTokens: number, savedTokens: number, savedPct: number }}
 */
export function cavemanCompressMarkdown(input, options = {}) {
  if (typeof input !== 'string' || input.length === 0) {
    return { text: input || '', beforeTokens: 0, afterTokens: 0, savedTokens: 0, savedPct: 0 };
  }
  const mode = options.mode ?? 'caveman';
  const beforeTokens = estimatePromptTokens(input);
  if (mode === 'off') {
    return { text: input, beforeTokens, afterTokens: beforeTokens, savedTokens: 0, savedPct: 0 };
  }

  const protectedSpans = [];
  const stash = (match) => {
    const idx = protectedSpans.length;
    protectedSpans.push(match);
    return `\x00CAVE${idx}\x00`;
  };

  let work = input;

  // 0. Preserve YAML frontmatter at file start if present.
  work = work.replace(/^---\r?\n[\s\S]*?\r?\n---(?=\r?\n|$)/, stash);

  // 1. Preserve fenced code blocks verbatim (both column-0 and indented fences,
  // matching backtick/tilde delimiters of at least opening length).
  work = stashFencedCodeBlocks(work, stash);

  // 2. Preserve HTML comments and machine envelopes.
  work = work.replace(/<!--[\s\S]*?-->/g, stash);
  work = work.replace(/---SCORE_SUMMARY---[\s\S]*?---END_SUMMARY---/g, stash);

  // 3. Preserve inline code spans verbatim.
  work = work.replace(/`[^`\n]+`/g, stash);

  // 4. Preserve URLs verbatim.
  work = work.replace(/https?:\/\/[^\s)>\]"']+/g, stash);

  // 5. Preserve double-quoted literals (exact report labels, status strings, headers).
  work = work.replace(/"[^"\n]{1,140}"/g, stash);

  const stripArticles = options.stripArticles ?? true;
  const lines = work.split('\n');
  const outLines = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();

    // Collapse heavy decorative divider banners (18-55 tokens each) to compact ASCII.
    if (/^[═─━]{8,}$/.test(trimmed)) {
      outLines.push('---');
      continue;
    }

    // Preserve headings, table separator lines, and pure stashed blocks verbatim.
    if (
      /^#{1,6}\s+/.test(trimmed) ||
      /^\s*\|[\s:|-]+\|\s*$/.test(rawLine) ||
      /^\x00CAVE\d+\x00$/.test(trimmed)
    ) {
      outLines.push(rawLine);
      continue;
    }

    let line = rawLine;
    for (const [pattern, replacement] of PROSE_PHRASE_RULES) {
      line = line.replace(pattern, replacement);
    }

    if (stripArticles) {
      // Drop non-load-bearing articles in prose while keeping leading indentation
      // and bullet markers intact, and never touching stashed spans or negations.
      line = line.replace(/(^|[\s([:;,—–-])(?:the|a|an)\s+(?=[a-z]{3,}\b)/gi, '$1');
    }

    if (mode === 'ultracave') {
      line = line
        .replace(/\b(?:that|which)\s+(?=(?:is|are|was|were)\b)/gi, '')
        .replace(/\b(?:is|are)\s+able\s+to\b/gi, 'can');
    }

    // Collapse repeated inline spaces (preserving leading indentation).
    const indent = line.match(/^[ \t]*/)?.[0] ?? '';
    const body = line.slice(indent.length).replace(/[ \t]{2,}/g, ' ').trimEnd();
    outLines.push(body ? indent + body : '');
  }

  // Collapse 3+ consecutive blank lines to a single blank line.
  let restored = outLines.join('\n').replace(/\n{3,}/g, '\n\n');

  // Restore protected spans in reverse order in case a span nested an earlier token.
  for (let i = protectedSpans.length - 1; i >= 0; i--) {
    restored = restored.split(`\x00CAVE${i}\x00`).join(protectedSpans[i]);
  }

  const afterTokens = estimatePromptTokens(restored);
  const savedTokens = Math.max(0, beforeTokens - afterTokens);
  const savedPct = beforeTokens > 0 ? Number(((savedTokens / beforeTokens) * 100).toFixed(1)) : 0;

  return { text: restored, beforeTokens, afterTokens, savedTokens, savedPct };
}

function stashFencedCodeBlocks(input, stash) {
  const lines = input.split('\n');
  const out = [];
  let open = null;

  for (const line of lines) {
    if (!open) {
      const m = line.match(/^[ \t]*(`{3,}|~{3,})(.*)$/);
      const isBacktickWithBacktickInfo = m && m[1][0] === '`' && m[2].includes('`');
      if (m && !isBacktickWithBacktickInfo) {
        open = { char: m[1][0], len: m[1].length, lines: [line] };
        continue;
      }
      out.push(line);
      continue;
    }

    open.lines.push(line);
    const closeRe = new RegExp(`^[ \\t]*${open.char}{${open.len},}[ \\t]*\\r?$`);
    if (closeRe.test(line)) {
      out.push(stash(open.lines.join('\n')));
      open = null;
    }
  }

  if (open) {
    out.push(stash(open.lines.join('\n')));
  }
  return out.join('\n');
}
// Sections in modes/oferta.md that exclusively instruct interactive browser,
// shell, or filesystem tool calls which headless tool-less evaluators explicitly
// forbid (and execute themselves in Node after the model responds).
// Integrity gate, Dealbreaker gate, and Agency confirmation gate are kept intact.
const HEADLESS_TOOLLESS_OFERTA_H2 = new Set([
  'liveness gate (url inputs)',
  'local public facts reuse (#1025)',
  'blacklist gate (#1742)',
  'github evidence freshness',
  'bounded research budget',
]);

/**
 * Strip browser/bash/filesystem-only sections from `modes/oferta.md` for
 * headless tool-less evaluators (`openai-eval.mjs`, `gemini-eval.mjs`,
 * `ollama-eval.mjs`, `openrouter-runner.mjs`, `batch-evaluate-gemini.mjs`).
 *
 * Preserves Integrity gate, Dealbreaker gate, Agency confirmation gate, Step 0
 * Archetype Detection, all Blocks A-H, Verdict, Risk Summary, Score Evidence,
 * Report format template, Decision line, and Machine Summary rules while
 * removing bash/Playwright/WebSearch sections that waste ~4,000+ input tokens
 * and tempt models to output shell commands.
 *
 * @param {string} ofertaContent
 * @returns {{ text: string, prunedSections: string[] }}
 */
export function pruneHeadlessOfertaSections(ofertaContent) {
  if (typeof ofertaContent !== 'string' || !ofertaContent) {
    return { text: ofertaContent || '', prunedSections: [] };
  }

  const prunedSections = [];
  // Split line-by-line while tracking ``` / ~~~ fences so `## A) Role Summary`
  // .. `## Machine Summary` inside the report-format code block are never
  // mistaken for top-level mode sections.
  const lines = ofertaContent.split(/\r?\n/);
  const sections = [];
  let current = { heading: '', lines: [] };
  let inFence = false;

  for (const line of lines) {
    if (/^(?:`{3,}|~{3,})/.test(line.trim())) {
      inFence = !inFence;
    }
    if (!inFence && /^##\s+/.test(line)) {
      sections.push(current);
      current = { heading: line.replace(/^##\s+/, '').trim(), lines: [line] };
    } else {
      current.lines.push(line);
    }
  }
  sections.push(current);

  const keptBlocks = [];
  for (const sec of sections) {
    const normHeading = sec.heading.toLowerCase();
    const hasAgencyGuardrail = sec.lines.some((l) => l.includes('<!-- guardrail:agency-confirmation -->'));
    if (normHeading && HEADLESS_TOOLLESS_OFERTA_H2.has(normHeading) && !hasAgencyGuardrail) {
      prunedSections.push(sec.heading);
      continue;
    }

    if (normHeading === 'post-evaluation') {
      const cutIdx = sec.lines.findIndex((l) => l.startsWith('**JD archival (required'));
      if (cutIdx !== -1) {
        prunedSections.push('Post-evaluation CLI shell steps (1b, 2, 3)');
        keptBlocks.push(sec.lines.slice(0, cutIdx).join('\n'));
        continue;
      }
    }

    keptBlocks.push(sec.lines.join('\n'));
  }

  return { text: keptBlocks.join('\n'), prunedSections };
}

/**
 * Build the Caveman output-token discipline instruction for evaluation prompts.
 *
 * Preserves every required section header, score summary, YAML block, and quote
 * so report validators pass unchanged, while cutting verbose prose filler from
 * completion tokens.
 *
 * @param {'off' | 'caveman' | 'ultracave'} [mode]
 * @returns {string}
 */
export function buildCavemanOutputRule(mode = 'off') {
  if (mode === 'off') return '';
  const density = mode === 'ultracave'
    ? 'Use ultracave telegraphic fragments inside bullet explanations (<=14 words/bullet).'
    : 'Use terse Caveman prose inside bullet/paragraph explanations (<=20 words/sentence, answer first, zero filler/hedging/ceremony).';
  return [
    'TOKEN EFFICIENCY (Caveman Output Rule):',
    `- ${density}`,
    '- Keep ALL required section headings (Blocks A-G/H), table columns, Machine Summary YAML, SCORE_SUMMARY fields, numbers, negations (not/never/no/only), and verbatim JD/CV quotes exact.',
  ].join('\n');
}

/**
 * Path to the managed Headroom daemon metadata file under DATA_ROOT/data/.
 * @param {string} dataRoot
 * @returns {string}
 */
export function headroomStatePath(dataRoot) {
  return join(dataRoot, 'data', 'headroom-proxy.json');
}

/**
 * Read managed Headroom proxy metadata if written by `token-proxy.mjs start`.
 * @param {string} [dataRoot]
 * @returns {{ host?: string, port?: number, baseUrl?: string, pid?: number, openaiUpstream?: string, mode?: string } | null}
 */
export function readHeadroomState(dataRoot) {
  if (!dataRoot) return null;
  const p = headroomStatePath(dataRoot);
  if (!existsSync(p)) return null;
  try {
    const parsed = JSON.parse(readFileSync(p, 'utf-8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Return true if hostname refers to local loopback.
 * @param {string} hostname
 * @returns {boolean}
 */
export function isLoopbackHostname(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.+$/, '');
  if (!host) return false;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host === '::1' || host === '[::1]') return true;
  if (/^127\.(?:0|[1-9]\d{0,2})\.(?:0|[1-9]\d{0,2})\.(?:0|[1-9]\d{0,2})$/.test(host)) {
    return host.split('.').map(Number).every((n) => n >= 0 && n <= 255);
  }
  if (/^\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]$/.test(host)) return true;
  return false;
}

/**
 * Validate a Headroom proxy URL before routing credentials/payloads through it:
 *   - Must be http(s) without embedded username/password credentials
 *   - Plain http: is permitted ONLY for loopback hosts; remote hosts require https:
 *
 * @param {string} rawUrl
 * @param {string} [label='HEADROOM_PROXY_URL']
 * @returns {string}
 */
export function assertSafeProxyUrl(rawUrl, label = 'HEADROOM_PROXY_URL') {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid ${label}: "${rawUrl}"`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`Refusing ${label} with embedded credentials`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported scheme in ${label}: "${parsed.protocol}" (expected http: or https:)`);
  }
  if (!isLoopbackHostname(parsed.hostname) && parsed.protocol !== 'https:') {
    throw new Error(`Refusing non-HTTPS remote ${label} "${rawUrl}" — use https:// or a loopback address`);
  }
  return String(rawUrl).trim().replace(/\/$/, '');
}

/**
 * Query a Headroom proxy's `/health` endpoint and verify its JSON identity
 * (never accepting 404 responses or raw TCP ports).
 *
 * @param {string} [baseUrl]
 * @param {number} [timeoutMs=500]
 * @returns {Promise<{ ok: boolean, openaiUpstream: string | null }>}
 */
export async function inspectHeadroomHealth(
  baseUrl = `http://${DEFAULT_HEADROOM_HOST}:${DEFAULT_HEADROOM_PORT}`,
  timeoutMs = 500
) {
  let cleanBase;
  try {
    cleanBase = assertSafeProxyUrl(baseUrl);
  } catch {
    return { ok: false, openaiUpstream: null };
  }
  try {
    const resp = await fetch(`${cleanBase}/health`, {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!resp.ok) return { ok: false, openaiUpstream: null };
    const data = await resp.json().catch(() => null);
    if (!data || typeof data !== 'object' || Array.isArray(data) || data.error) {
      return { ok: false, openaiUpstream: null };
    }
    const looksLikeHeadroom =
      data.service === 'headroom' ||
      data.status === 'healthy' ||
      data.status === 'ok' ||
      'backend' in data ||
      'providers' in data ||
      'openai_api_url' in data ||
      'mode' in data;
    if (!looksLikeHeadroom) {
      return { ok: false, openaiUpstream: null };
    }
    const advertisedUpstream =
      typeof data.openai_api_url === 'string' && data.openai_api_url.trim()
        ? data.openai_api_url.trim()
        : data.backend === 'openrouter'
          ? 'https://openrouter.ai/api/v1'
          : null;
    return { ok: true, openaiUpstream: advertisedUpstream };
  } catch {
    return { ok: false, openaiUpstream: null };
  }
}

/**
 * Probe whether a Headroom proxy HTTP endpoint is alive and verified via `/health`.
 *
 * @param {string} [baseUrl]
 * @param {number} [timeoutMs=500]
 * @returns {Promise<boolean>}
 */
export async function probeHeadroomProxy(
  baseUrl = `http://${DEFAULT_HEADROOM_HOST}:${DEFAULT_HEADROOM_PORT}`,
  timeoutMs = 500
) {
  const { ok } = await inspectHeadroomHealth(baseUrl, timeoutMs);
  return ok;
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Verify that `pid` is live AND its process command line identifies `headroom`
 * (preventing PID-reuse races from targeting an unrelated process).
 *
 * @param {number} pid
 * @returns {boolean}
 */
export function isHeadroomProcess(pid) {
  if (!isPidAlive(pid)) return false;
  try {
    if (process.platform === 'win32') {
      const cmdLine = execFileSync(
        'powershell.exe',
        ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid)}").CommandLine`],
        { encoding: 'utf-8', timeout: 2000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
      );
      return /\bheadroom\b/i.test(cmdLine);
    }
    const cmdLine = execFileSync(
      'ps',
      ['-p', String(pid), '-o', 'args='],
      { encoding: 'utf-8', timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'] }
    );
    return /\bheadroom\b/i.test(cmdLine);
  } catch {
    return false;
  }
}

/**
 * Check if a CLI binary (`headroom`, `caveman`) is installed on PATH.
 * Uses fast filesystem lookup (<1ms) rather than spawning heavy Python/Node CLIs.
 *
 * @param {string} bin
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [platform]
 * @returns {{ installed: boolean, command: string | null }}
 */
export function detectInstalledTool(bin, env = process.env, platform = process.platform) {
  const isExecFile = (p) => {
    try {
      if (!statSync(p).isFile()) return false;
      if (platform !== 'win32') accessSync(p, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  };

  if (/[\\/]/.test(bin)) {
    return isExecFile(bin) ? { installed: true, command: bin } : { installed: false, command: null };
  }

  const pathRaw = env.PATH ?? env.Path ?? '';
  if (platform === 'win32') {
    const winExts = ['.com', '.exe', '.bat', '.cmd', '.ps1'];
    const pathext = (env.PATHEXT || '.COM;.EXE;.BAT;.CMD;.PS1')
      .split(';')
      .map((e) => e.trim().toLowerCase())
      .filter((e) => winExts.includes(e));
    for (const ext of winExts) {
      if (!pathext.includes(ext)) pathext.push(ext);
    }
    const candidates = winExts.includes(extname(bin).toLowerCase())
      ? [bin]
      : pathext.map((e) => bin + e);
    for (const dir of pathRaw.split(win32.delimiter).filter(Boolean)) {
      for (const name of candidates) {
        const full = join(dir, name);
        if (isExecFile(full)) return { installed: true, command: full };
      }
    }
    return { installed: false, command: null };
  }

  for (const dir of pathRaw.split(delimiter).filter(Boolean)) {
    const full = join(dir, bin);
    if (isExecFile(full)) return { installed: true, command: full };
  }
  return { installed: false, command: null };
}

/**
 * Start a background `headroom proxy` daemon if not already running and wait
 * until it accepts connections.
 *
 * @param {{
 *   host?: string,
 *   port?: number,
 *   mode?: 'cache' | 'token',
 *   lossless?: boolean,
 *   openrouter?: boolean,
 *   dataRoot?: string,
 *   env?: NodeJS.ProcessEnv,
 *   waitMs?: number,
 * }} [opts]
 * @returns {Promise<{ running: boolean, started: boolean, baseUrl: string, pid?: number, openaiUpstream: string | null, reason?: string }>}
 */
export async function ensureHeadroomProxy(opts = {}) {
  const env = opts.env ?? process.env;
  const host = opts.host || env.HEADROOM_HOST || DEFAULT_HEADROOM_HOST;
  const port = Number(opts.port || env.HEADROOM_PORT || DEFAULT_HEADROOM_PORT);
  const rawBaseUrl = env.HEADROOM_PROXY_URL || `http://${host}:${port}`;
  let baseUrl;
  try {
    baseUrl = assertSafeProxyUrl(rawBaseUrl);
  } catch (err) {
    return {
      running: false,
      started: false,
      baseUrl: String(rawBaseUrl).replace(/\/$/, ''),
      openaiUpstream: null,
      reason: err?.message || String(err),
    };
  }

  const envConfiguredUpstream =
    env.HEADROOM_BACKEND === 'openrouter'
      ? 'https://openrouter.ai/api/v1'
      : String(env.OPENAI_TARGET_API_URL || '').trim() || null;

  const existingHealth = await inspectHeadroomHealth(baseUrl, 450);
  if (existingHealth.ok) {
    const existingState = readHeadroomState(opts.dataRoot);
    return {
      running: true,
      started: false,
      baseUrl,
      pid: existingState?.pid,
      // Never infer upstream from the caller's requested backend unless health
      // metadata, workspace state, or explicit proxy config establishes it.
      openaiUpstream:
        existingHealth.openaiUpstream ||
        existingState?.openaiUpstream ||
        envConfiguredUpstream ||
        null,
    };
  }

  const useOpenRouter = Boolean(
    opts.openrouter ??
    (env.HEADROOM_BACKEND === 'openrouter' ||
      isOpenRouterUrl(env.OPENAI_TARGET_API_URL) ||
      (env.OPENROUTER_API_KEY && !env.OPENAI_API_KEY))
  );
  const openaiUpstream = useOpenRouter ? 'https://openrouter.ai/api/v1' : 'https://api.openai.com/v1';

  const tool = detectInstalledTool('headroom', env);
  if (!tool.installed) {
    return {
      running: false,
      started: false,
      baseUrl,
      openaiUpstream,
      reason: 'headroom binary not found on PATH (install with: pip install "headroom-ai[all]")',
    };
  }

  const mode = opts.mode || (env.HEADROOM_MODE === 'token' ? 'token' : 'cache');
  const proxyArgs = ['proxy', '--host', host, '--port', String(port), '--mode', mode, '--no-telemetry'];
  if (opts.lossless || env.HEADROOM_LOSSLESS === '1') {
    proxyArgs.push('--lossless');
  }
  if (useOpenRouter) {
    proxyArgs.push('--openai-api-url', 'https://openrouter.ai/api/v1', '--provider-name', 'OpenRouter');
  }

  const launch = resolveCliLaunch('headroom', proxyArgs, { env });
  let spawnErr = null;
  let child;
  try {
    child = spawn(launch.command, launch.args, {
      env,
      stdio: 'ignore',
      detached: process.platform !== 'win32',
      windowsHide: true,
    });
    child.once('error', (err) => {
      spawnErr = err;
    });
    child.unref();
  } catch (err) {
    return {
      running: false,
      started: false,
      baseUrl,
      openaiUpstream,
      reason: `failed to spawn headroom: ${err?.message || err}`,
    };
  }

  const deadline = Date.now() + (opts.waitMs ?? 8000);
  let alive = false;
  while (Date.now() < deadline) {
    if (spawnErr || child.exitCode !== null) break;
    if (await probeHeadroomProxy(baseUrl, 400)) {
      alive = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  if (spawnErr) {
    return {
      running: false,
      started: false,
      baseUrl,
      openaiUpstream,
      reason: `failed to launch headroom (${spawnErr.code || spawnErr.message})`,
    };
  }

  if (!alive) {
    if (child.pid) {
      try { process.kill(child.pid, 'SIGTERM'); } catch {}
    }
    return {
      running: false,
      started: false,
      baseUrl,
      openaiUpstream,
      reason: `headroom proxy did not become ready on ${baseUrl} within timeout`,
    };
  }

  if (opts.dataRoot) {
    try {
      const stateFile = headroomStatePath(opts.dataRoot);
      mkdirSync(join(opts.dataRoot, 'data'), { recursive: true });
      writeFileSync(
        stateFile,
        JSON.stringify(
          {
            host,
            port,
            baseUrl,
            pid: child.pid,
            mode,
            openaiUpstream,
            startedAt: new Date().toISOString(),
          },
          null,
          2
        ),
        'utf-8'
      );
    } catch (err) {
      if (child.pid) {
        try { process.kill(child.pid, 'SIGTERM'); } catch {}
      }
      return {
        running: false,
        started: false,
        baseUrl,
        openaiUpstream,
        reason: `started headroom proxy but failed to write ${headroomStatePath(opts.dataRoot)}: ${err?.message || err}`,
      };
    }
  }

  return {
    running: true,
    started: true,
    baseUrl,
    pid: child.pid,
    openaiUpstream,
  };
}

/**
 * Stop a managed Headroom proxy daemon recorded in DATA_ROOT/data/headroom-proxy.json.
 * Verifies process identity before signaling and waits briefly for exit before
 * removing the metadata file.
 *
 * @param {string} dataRoot
 * @returns {Promise<{ stopped: boolean, pid?: number, detail: string }>}
 */
export async function stopHeadroomProxy(dataRoot) {
  const state = readHeadroomState(dataRoot);
  const stateFile = dataRoot ? headroomStatePath(dataRoot) : null;
  if (!state?.pid) {
    return { stopped: false, detail: 'No managed Headroom proxy PID recorded in data/headroom-proxy.json.' };
  }

  if (!isPidAlive(state.pid)) {
    if (stateFile && existsSync(stateFile)) {
      try { rmSync(stateFile, { force: true }); } catch {}
    }
    return { stopped: true, pid: state.pid, detail: `Process ${state.pid} was already stopped.` };
  }

  if (!isHeadroomProcess(state.pid)) {
    if (stateFile && existsSync(stateFile)) {
      try { rmSync(stateFile, { force: true }); } catch {}
    }
    return {
      stopped: true,
      pid: state.pid,
      detail: `PID ${state.pid} no longer belongs to headroom; cleared stale data/headroom-proxy.json without signaling.`,
    };
  }

  try {
    process.kill(state.pid, 'SIGTERM');
  } catch (err) {
    if (err?.code === 'ESRCH') {
      if (stateFile && existsSync(stateFile)) {
        try { rmSync(stateFile, { force: true }); } catch {}
      }
      return { stopped: true, pid: state.pid, detail: `Process ${state.pid} was already stopped.` };
    }
    return {
      stopped: false,
      pid: state.pid,
      detail: `Could not signal Headroom PID ${state.pid}: ${err?.message || err}`,
    };
  }

  const deadline = Date.now() + 2500;
  while (Date.now() < deadline && isPidAlive(state.pid)) {
    await new Promise((r) => setTimeout(r, 100));
  }

  if (isPidAlive(state.pid)) {
    return {
      stopped: false,
      pid: state.pid,
      detail: `Sent SIGTERM to Headroom PID ${state.pid}, but process has not exited yet; keeping metadata.`,
    };
  }

  if (stateFile && existsSync(stateFile)) {
    try { rmSync(stateFile, { force: true }); } catch {}
  }
  return {
    stopped: true,
    pid: state.pid,
    detail: `Stopped Headroom proxy (PID ${state.pid}).`,
  };
}

/**
 * Resolve outbound LLM endpoint & headers through a local Headroom proxy.
 *
 * Rules:
 *   1. If `explicitUrl` is true (user passed `--url` on CLI), return direct target untouched.
 *   2. If Headroom is disabled (`CAREER_OPS_HEADROOM=0|false|off`), return direct.
 *   3. Reject unsafe non-loopback `http://` proxy URLs (require HTTPS or loopback).
 *   4. Probe local Headroom via `/health` only when explicitly configured (`HEADROOM_*`),
 *      opted in (`CAREER_OPS_HEADROOM=1|auto|autostart`), or managed `data/headroom-proxy.json` exists.
 *   5. OpenRouter is only routed through Headroom when Headroom is confirmed to target
 *      OpenRouter (`HEADROOM_OPENROUTER_URL`, `HEADROOM_BACKEND=openrouter`, `OPENAI_TARGET_API_URL`,
 *      or verified metadata/health), preventing `sk-or-v1` keys from hitting `api.openai.com`.
 *
 * @param {{
 *   protocol: 'openai' | 'openrouter' | 'anthropic' | 'gemini',
 *   baseUrl: string,
 *   explicitUrl?: boolean,
 *   workflow?: string,
 *   dataRoot?: string,
 *   env?: NodeJS.ProcessEnv,
 *   allowAmbientProbe?: boolean,
 * }} opts
 * @returns {Promise<{
 *   via: 'direct' | 'headroom-proxy',
 *   baseUrl: string,
 *   headers: Record<string, string>,
 *   workflow?: string,
 * }>}
 */
export async function resolveLlmProxy(opts) {
  const {
    protocol,
    baseUrl,
    explicitUrl = false,
    workflow = 'evaluate',
    dataRoot,
    env = process.env,
  } = opts;
  const cleanBase = String(baseUrl || '').replace(/\/$/, '');

  if (explicitUrl) {
    return { via: 'direct', baseUrl: cleanBase, headers: {} };
  }

  const headroomToggle = String(env.CAREER_OPS_HEADROOM ?? '').trim().toLowerCase();
  if (['0', 'false', 'off', 'disabled', 'no'].includes(headroomToggle)) {
    return { via: 'direct', baseUrl: cleanBase, headers: {} };
  }

  const rawExplicitHeadroomUrl = String(
    protocol === 'openrouter'
      ? (env.HEADROOM_OPENROUTER_URL || env.HEADROOM_PROXY_URL || '')
      : protocol === 'gemini'
        ? (env.HEADROOM_GEMINI_URL || env.HEADROOM_PROXY_URL || '')
        : (env.HEADROOM_PROXY_URL || '')
  ).trim().replace(/\/$/, '');

  const explicitHeadroomUrl = rawExplicitHeadroomUrl
    ? assertSafeProxyUrl(
        rawExplicitHeadroomUrl,
        protocol === 'openrouter' && env.HEADROOM_OPENROUTER_URL ? 'HEADROOM_OPENROUTER_URL' : 'HEADROOM_PROXY_URL'
      )
    : '';

  const autostart = env.CAREER_OPS_HEADROOM_AUTOSTART === '1' || headroomToggle === 'autostart';
  const forceProbe = ['1', 'true', 'on', 'yes', 'auto'].includes(headroomToggle) || Boolean(explicitHeadroomUrl);

  let headroomBase = explicitHeadroomUrl;
  let state = readHeadroomState(dataRoot);
  let healthUpstream = null;

  if (!headroomBase && autostart) {
    const ensured = await ensureHeadroomProxy({
      dataRoot,
      env,
      openrouter: protocol === 'openrouter' || isOpenRouterUrl(cleanBase),
    });
    if (ensured.running) {
      headroomBase = ensured.baseUrl;
      state = { ...(state || {}), openaiUpstream: ensured.openaiUpstream };
    }
  }

  const shouldProbe = opts.allowAmbientProbe === true || forceProbe || Boolean(state?.baseUrl);
  if (!headroomBase && shouldProbe) {
    const candidate = (
      state?.baseUrl ||
      `http://${env.HEADROOM_HOST || DEFAULT_HEADROOM_HOST}:${env.HEADROOM_PORT || DEFAULT_HEADROOM_PORT}`
    ).replace(/\/$/, '');
    const health = await inspectHeadroomHealth(candidate, 350);
    if (health.ok) {
      headroomBase = assertSafeProxyUrl(candidate);
      healthUpstream = health.openaiUpstream;
    }
  }

  if (!headroomBase) {
    return { via: 'direct', baseUrl: cleanBase, headers: {} };
  }

  // Re-validate final proxy URL before returning it for credential attachment.
  headroomBase = assertSafeProxyUrl(headroomBase);

  const wantsOpenRouter = protocol === 'openrouter' || isOpenRouterUrl(cleanBase);
  if (wantsOpenRouter && !env.HEADROOM_OPENROUTER_URL) {
    const upstreamConfiguredForOpenRouter =
      env.HEADROOM_BACKEND === 'openrouter' ||
      isOpenRouterUrl(env.OPENAI_TARGET_API_URL) ||
      isOpenRouterUrl(healthUpstream) ||
      isOpenRouterUrl(state?.openaiUpstream);
    if (!upstreamConfiguredForOpenRouter) {
      return { via: 'direct', baseUrl: cleanBase, headers: {} };
    }
  }

  const headers = {};
  if (dataRoot) {
    headers['x-headroom-cwd'] = dataRoot;
  }

  if (protocol === 'openai' || protocol === 'openrouter') {
    const v1Base = headroomBase.endsWith('/v1') ? headroomBase : `${headroomBase}/v1`;
    return { via: 'headroom-proxy', baseUrl: v1Base, headers, workflow };
  }
  if (protocol === 'anthropic' || protocol === 'gemini') {
    const rootBase = headroomBase.replace(/\/v1$/, '');
    return { via: 'headroom-proxy', baseUrl: rootBase, headers, workflow };
  }

  return { via: 'direct', baseUrl: cleanBase, headers: {} };
}

/**
 * Synchronously build local Headroom proxy & Caveman environment variables for
 * spawned agent CLIs (`claude`, `codex`, `opencode`, `gemini`, ...).
 *
 * Uses explicit env config (`HEADROOM_PROXY_URL`) or a verified live managed
 * `data/headroom-proxy.json` record so sync spawn sites never block.
 *
 * @param {NodeJS.ProcessEnv} [baseEnv]
 * @param {{ dataRoot?: string }} [opts]
 * @returns {NodeJS.ProcessEnv}
 */
export function buildAgentProxyEnv(baseEnv = process.env, opts = {}) {
  const out = { ...baseEnv };

  const cavemanMode = resolveCavemanMode(baseEnv);
  if (cavemanMode !== 'off' && !out.CAVEMAN_DEFAULT_MODE) {
    out.CAVEMAN_DEFAULT_MODE = cavemanMode;
  }

  const headroomToggle = String(baseEnv.CAREER_OPS_HEADROOM ?? '').trim().toLowerCase();
  if (['0', 'false', 'off', 'disabled', 'no'].includes(headroomToggle)) {
    return out;
  }

  let headroomUrl = String(baseEnv.HEADROOM_PROXY_URL || '').trim().replace(/\/$/, '');
  if (!headroomUrl && opts.dataRoot) {
    const state = readHeadroomState(opts.dataRoot);
    if (state?.pid && state?.baseUrl && isHeadroomProcess(state.pid)) {
      headroomUrl = String(state.baseUrl).replace(/\/$/, '');
    }
  }

  if (headroomUrl) {
    const safeUrl = assertSafeProxyUrl(headroomUrl);
    const rootUrl = safeUrl.replace(/\/v1$/, '');
    if (!out.ANTHROPIC_BASE_URL) out.ANTHROPIC_BASE_URL = rootUrl;
    if (!out.OPENAI_BASE_URL) out.OPENAI_BASE_URL = `${rootUrl}/v1`;
  }

  return out;
}
