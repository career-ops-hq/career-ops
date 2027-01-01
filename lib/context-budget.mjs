/**
 * context-budget.mjs — Token budget management for career-ops evaluators
 *
 * Provides lightweight token estimation and priority-based compression of
 * _shared.md context sections. Keeps evaluation-critical sections (P0:
 * scoring, archetypes, legitimacy, source-of-truth rules, global rules) intact while trimming
 * generation-oriented sections (P2: voice DNA, writing style, ATS rules)
 * when the prompt approaches the model's context limit.
 *
 * Zero external dependencies — uses character-based estimation (~4 chars/token
 * for English text, fewer for other scripts) with a safety margin to stay within
 * model context windows.
 */

import { MARKET_CONTEXT_MARK } from './eval-mode-files.mjs';
import { cavemanCompressMarkdown, pruneHeadlessOfertaSections } from './token-optimizer.mjs';

// ---------------------------------------------------------------------------
// Token estimation
// ---------------------------------------------------------------------------

// Four characters per token is the rate of English. Tokenizers cut other scripts finer: about
// one token per Chinese, Japanese or Korean character, the Japanese length mark included, and one
// per two letters in Cyrillic, Arabic, Devanagari or accented Latin. An emoji is a token or more,
// also one that is drawn in colour only when U+FE0F follows it (\u2764, \u26a0), and so is any
// other character past U+FFFF, such as the bold letters some postings are set in.
const ONE_TOKEN_RE = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\u30fc\uff70\p{Extended_Pictographic}\u{10000}-\u{10ffff}]/gu;
const NON_ASCII_LETTER_RE = /(?![A-Za-z])[\p{L}\p{M}]/gu;

/**
 * Estimate the number of tokens in a text string.
 *
 * Uses a character-based heuristic with one rate per kind of script: a CJK
 * character, an emoji or a character past U+FFFF is a token, any other non-ASCII
 * letter half a token, and everything else a quarter. Whitespace is collapsed before counting. This is ~12% accurate
 * for English prose, which is sufficient when combined with a safety margin.
 *
 * @param {string} text - The text to estimate tokens for.
 * @returns {number} Estimated token count (always ≥ 0).
 */
export function estimateTokens(text) {
  if (typeof text !== 'string' || text.length === 0) return 0;
  // Collapse whitespace (tokens aren't sensitive to repeated spaces/newlines)
  const effective = text.replace(/\s+/g, ' ');
  // Counted as matches, not as the length removed: a rare Han character is two UTF-16 units.
  const whole = effective.match(ONE_TOKEN_RE)?.length ?? 0;
  const rest = effective.replace(ONE_TOKEN_RE, '');
  const letters = rest.match(NON_ASCII_LETTER_RE)?.length ?? 0;
  const other = rest.replace(NON_ASCII_LETTER_RE, '').length;
  return Math.ceil(whole + letters / 2 + other / 4);
}

// ---------------------------------------------------------------------------
// Section priority classification
// ---------------------------------------------------------------------------

/**
 * Priority map for _shared.md sections.
 *
 * P0 (never compress): Scoring System, Archetype Detection, Posting Legitimacy,
 *   Sources of Truth, Global Rules — these directly determine evaluation quality.
 * P1 (compress when budget tight): Company Type taxonomy, Spend Tier routing —
 *   useful but the model often has this knowledge baked in.
 * P2 (prefer to compress): Voice DNA, Writing Style Calibration, Professional
 *   Writing & ATS — these serve text generation, not scoring.
 *
 * Sections not listed default to P2 (safe to compress), except in a market's own
 * _shared.md: see marketPriority().
 *
 * Keys are lowercase for case-insensitive matching against `## Section Name` headers.
 *
 * @type {Record<string, number>}
 */
export const SECTION_PRIORITY = {
  // P0 — evaluation-critical (never compress)
  'scoring system': 0,
  'archetype detection': 0,
  'posting legitimacy': 0,
  'global rules': 0,
  'data root & path resolution': 0,
  'sources of truth': 0,

  // P1 — useful but non-critical (compress when budget tight)
  'company type and posted pay': 1,
  // Translated copies (modes/tr) still name the section this way.
  'company type and compensation reliability': 1,
  'spend tier': 1,

  // P2 — generation-oriented (prefer to compress)
  'voice dna': 2,
  'writing style calibration': 2,
  'writing style': 2,
  'professional writing & ats compatibility': 2,
};

// Known generation-only sections safe to prune proactively when requested
// (never infer unknown market/custom headings from DEFAULT_PRIORITY = 2).
const GENERATION_ONLY_SECTIONS = new Set([
  'voice dna',
  'writing style calibration',
  'writing style',
  'professional writing & ats compatibility',
]);

function normalizeSectionKey(sectionName) {
  return String(sectionName || '')
    .toLowerCase()
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Default priority for sections not explicitly listed in SECTION_PRIORITY.
 * Conservative: unknown sections are treated as safe to compress (P2).
 *
 * @type {number}
 */
export const DEFAULT_PRIORITY = 2;

// ---------------------------------------------------------------------------
// Context budget defaults
// ---------------------------------------------------------------------------

/**
 * Default maximum prompt tokens (GPT-4o-mini context window).
 * @type {number}
 */
export const DEFAULT_MAX_TOKENS = 128000;

const MODEL_CONTEXT_WINDOWS = new Map(Object.entries({
  'MiniMax-M4': 1000000,
  'MiniMax-M3.1-Flash': 1000000,
  'MiniMax-M3': 1000000,
  'MiniMax-M2.7': 204800,
}));

/** Return the known model context window, or the existing default. */
export function contextWindowForModel(modelName) {
  return MODEL_CONTEXT_WINDOWS.get(modelName) ?? DEFAULT_MAX_TOKENS;
}

/**
 * Safety margin reserved for the model's maxOutputTokens / response.
 * @type {number}
 */
export const DEFAULT_SAFETY_MARGIN = 8192;

/** The label above modes/_custom.md, here and in the engines that lay out their own prompt. */
export const CUSTOM_RULES_LABEL = 'USER HOUSE RULES & SCORING RULES (_custom.md)';

// ---------------------------------------------------------------------------
// Section parsing helpers
// ---------------------------------------------------------------------------

/**
 * Split the shared content into an array of { name, content, market } section objects.
 *
 * modes/_shared.md comes first and each declared market's _shared.md follows
 * its own MARKET_CONTEXT_MARK. The mark and the file label after it open that
 * market's preamble, so they stay when the section before them is removed.
 *
 * @param {string} sharedContent - Raw _shared.md content, market layers included.
 * @returns {Array<{ name: string, content: string, market: boolean }>}
 */
function parseSections(sharedContent) {
  const [canonical, ...markets] = sharedContent.split(MARKET_CONTEXT_MARK);
  return [
    ...parseLayer(canonical).map((section) => ({ ...section, market: false })),
    ...markets.flatMap((layer) => parseLayer(MARKET_CONTEXT_MARK + layer).map((section) => ({ ...section, market: true }))),
  ];
}

/**
 * Split one file into { name, content } section objects.
 *
 * Sections are delimited by `## Section Name` headers. Content before the
 * first `## ` header is treated as a preamble (name = '').
 *
 * @param {string} sharedContent - One _shared.md file.
 * @returns {Array<{ name: string, content: string }>}
 */
function parseLayer(sharedContent) {
  const sections = [];
  const lines = sharedContent.split(/(?<=\n)/);
  let openFence = null;
  let currentName = '';
  let currentParts = [];

  for (const line of lines) {
    const bare = line.replace(/\r?\n$/, '');
    if (!openFence) {
      const fenceMatch = bare.match(/^[ \t]*(`{3,}|~{3,})(.*)$/);
      const isBacktickWithBacktickInfo = fenceMatch && fenceMatch[1][0] === '`' && fenceMatch[2].includes('`');
      if (fenceMatch && !isBacktickWithBacktickInfo) {
        openFence = { char: fenceMatch[1][0], len: fenceMatch[1].length };
        currentParts.push(line);
        continue;
      }
      const h2Match = bare.match(/^## (.+)$/);
      if (h2Match) {
        const content = currentParts.join('');
        if (currentName || content.trim()) {
          sections.push({ name: currentName, content });
        }
        currentName = h2Match[1].trim();
        currentParts = [line];
        continue;
      }
      currentParts.push(line);
      continue;
    }

    currentParts.push(line);
    const closeRe = new RegExp(`^[ \\t]*${openFence.char}{${openFence.len},}[ \\t]*$`);
    if (closeRe.test(bare)) {
      openFence = null;
    }
  }

  const tail = currentParts.join('');
  if (currentName || tail.trim()) {
    sections.push({ name: currentName, content: tail });
  }

  return sections;
}

/** @type {Set<string>} Tracks already-warned section names to avoid log spam. */
const _warnedSections = new Set();

/**
 * Look up the priority of a section by its header name.
 *
 * Emits a warning when a section falls through to DEFAULT_PRIORITY so drift
 * between _shared.md headings and SECTION_PRIORITY is observable.
 *
 * @param {string} sectionName - The section header text (e.g., "Scoring System").
 * @returns {number} 0 (P0), 1 (P1), or 2 (P2 / default).
 */
function getPriority(sectionName) {
  const key = normalizeSectionKey(sectionName);
  if (!(key in SECTION_PRIORITY) && !_warnedSections.has(key)) {
    _warnedSections.add(key);
    console.warn(`⚠️  Unrecognized _shared.md section "${sectionName}" → defaulting to P${DEFAULT_PRIORITY} (compressible). Update SECTION_PRIORITY in lib/context-budget.mjs if this section is evaluation-critical.`);
  }
  return SECTION_PRIORITY[key] ?? DEFAULT_PRIORITY;
}

/**
 * Look up the priority of a section in a market's own _shared.md.
 *
 * Those headings are in the market's language, and what they hold is why the
 * user chose the market: its scoring, its labour law, its pay terms. So a
 * heading nobody classified is kept here. Only one that names a known section
 * can be removed: as its heading, in parentheses ("写作风格校准 (Writing Style
 * Calibration)"), or by "ATS", which every translation of "Professional
 * Writing & ATS Compatibility" keeps.
 *
 * @param {string} sectionName - The section header text.
 * @returns {number} 0 (P0), 1 (P1), or 2 (P2).
 */
function marketPriority(sectionName) {
  const names = [
    sectionName.replace(/\s*\([^)]*\)\s*/g, ' '),
    ...[...sectionName.matchAll(/\(([^)]*)\)/g)].flatMap((m) => m[1].split(/[,\u2014]/)),
  ].map((name) => name.toLowerCase().replace(/\s+/g, ' ').trim());
  const known = names.filter((name) => Object.hasOwn(SECTION_PRIORITY, name)).map((name) => SECTION_PRIORITY[name]);
  if (known.length) return Math.min(...known);
  return /\bATS\b/.test(sectionName) ? SECTION_PRIORITY['professional writing & ats compatibility'] : 0;
}

// ---------------------------------------------------------------------------
// Compression
// ---------------------------------------------------------------------------

/**
 * Compress _shared.md content by removing lower-priority sections.
 *
 * Sections are identified by `## Section Name` headers and removed in
 * priority order (P2 first, then P1) until the target token reduction
 * is met or no more removable sections remain.
 *
 * P0 sections (scoring, archetypes, legitimacy, global rules) are never removed,
 * nor are a market's own rules.
 *
 * @param {string} sharedContent - Raw _shared.md content, market layers included.
 * @param {number} targetReduction - Target number of tokens to remove.
 * @returns {{ compressed: string, removed: string[] }}
 *   compressed — the content with sections removed.
 *   removed — list of section names that were removed.
 */
export function compressSharedContext(sharedContent, targetReduction) {
  if (!sharedContent || targetReduction <= 0) {
    return { compressed: sharedContent || '', removed: [] };
  }

  const sections = parseSections(sharedContent);
  if (sections.length === 0) {
    return { compressed: sharedContent, removed: [] };
  }

  // Classify each section
  const classified = sections.map(s => ({
    ...s,
    priority: s.name ? (s.market ? marketPriority : getPriority)(s.name) : -1, // preamble: never remove
    tokens: estimateTokens(s.content),
  }));

  // Collect removable sections (P2 first, then P1), sorted by priority descending (2 before 1)
  const removable = classified
    .map((section, index) => ({ section, index }))
    .filter(({ section }) => section.priority >= 1)
    .sort((a, b) => b.section.priority - a.section.priority); // P2 before P1

  let tokensRemoved = 0;
  const removed = [];
  const removedIndexes = new Set();

  for (const { section, index } of removable) {
    if (tokensRemoved >= targetReduction) break;
    tokensRemoved += section.tokens;
    removed.push(section.name);
    removedIndexes.add(index);
  }

  // Build compressed output: keep sections not in the removed set
  const compressed = classified
    .filter((_, index) => !removedIndexes.has(index))
    .map(s => s.content)
    .join('');

  return { compressed, removed };
}

// ---------------------------------------------------------------------------
// Prompt assembly
// ---------------------------------------------------------------------------

/**
 * Build a token-budgeted context body for job offer evaluation.
 *
 * Assembles the context sections from _shared.md, oferta.md, cv.md, and
 * optional profile files. If the total estimated tokens exceed the available
 * budget, lower-priority sections of _shared.md are compressed.
 *
 * The returned `contextBody` is inserted between the evaluator's header
 * and operating rules — each evaluator (Gemini, OpenAI) keeps its own
 * framing text.
 *
 * @param {object} opts
 * @param {string} opts.sharedContent   - Raw _shared.md content.
 * @param {string} opts.ofertaContent   - Raw oferta.md content (evaluation mode).
 * @param {string} opts.cvContent       - Raw cv.md content (candidate resume).
 * @param {string} [opts.profileYml]    - Raw profile.yml content (optional).
 * @param {string} [opts.profileContent] - Raw _profile.md content (optional).
 * @param {string} [opts.customContent] - Raw _custom.md content (optional): user
 *   house rules and Scoring Rules. Never compressed.
 * @param {string} opts.jdText          - The job description text to evaluate.
 * @param {boolean} [opts.jdInContext=true] - Include JD in contextBody. Set false
 *   when the caller sends it separately; its tokens still count toward the budget.
 * @param {string} [opts.modelName]     - Model id for context window lookup.
 * @param {number} [opts.maxTokens]     - Explicit context window override.
 * @param {number} [opts.safetyMargin]  - Reserved tokens (default 8192). Covers framing when outputTokens is supplied.
 * @param {number} [opts.outputTokens]  - Requested output cap, if budgeted separately from framing and token-estimation error.
 * @param {boolean} [opts.noCompress]   - If true, skip compression entirely.
 * @param {'off' | 'caveman' | 'ultracave'} [opts.cavemanMode='off'] - Opt-in deterministic
 *   Caveman compression applied to system instructions (`_shared.md`, `oferta.md`) only.
 *   Never rewrites `cv.md`, `config/profile.yml`, `modes/_profile.md`, `modes/_custom.md`, or `JD`.
 * @param {boolean} [opts.pruneGenerationSections=false] - If true, drop P2 generation-only
 *   sections (`Voice DNA`, `Writing Style`, `ATS Compatibility`) even when under budget.
 * @param {boolean} [opts.headlessToolless=false] - If true, strip browser/shell/filesystem-only
 *   sections from `oferta.md` while keeping safety gates and Blocks A-H rules intact.
 * @returns {{ contextBody: string, budgetReport: object }}
 *   contextBody — the assembled context sections string.
 *   budgetReport — { totalTokens, budget, compressed, removed, beforeTokens,
 *     afterTokens, overBudget, neededMaxTokens, cavemanMode?, cavemanSavedTokens? }.
 *   neededMaxTokens is the smallest window that would fit afterTokens, from
 *   the same formula as budget. A caller that stops on overBudget prints it,
 *   so the refusal names the setting that would fit instead of only saying no.
 */
export function buildBudgetedPrompt(opts = {}) {
  const safeOpts = opts ?? {};
  const {
    sharedContent = '',
    ofertaContent = '',
    cvContent = '',
    profileYml = '',
    profileContent = '',
    customContent = '',
    jdText = '',
    jdInContext = true,
    modelName,
    maxTokens = contextWindowForModel(modelName),
    safetyMargin = DEFAULT_SAFETY_MARGIN,
    outputTokens,
    noCompress = false,
    cavemanMode = 'off',
    pruneGenerationSections = false,
    headlessToolless = false,
  } = safeOpts;

  // With an explicit output cap, keep the margin for framing and leave 12% of
  // the remaining input window for error in the character-based estimator.
  const budget = outputTokens === undefined
    ? maxTokens - safetyMargin
    : Math.floor((maxTokens - outputTokens - safetyMargin) * 0.88);

  // The inverse of the line above: the smallest maxTokens whose budget covers
  // a given prompt. Kept next to the formula so the two cannot drift.
  const windowFor = (promptTokens) => (outputTokens === undefined
    ? promptTokens + safetyMargin
    : Math.ceil(promptTokens / 0.88) + outputTokens + safetyMargin);

  const rawBaselineSections = [
    { name: '_shared.md', content: sharedContent },
    { name: 'oferta.md', content: ofertaContent },
    { name: 'cv.md', content: cvContent },
    ...(profileYml ? [{ name: 'profile.yml', content: profileYml }] : []),
    ...(profileContent ? [{ name: '_profile.md', content: profileContent }] : []),
    ...(customContent ? [{ name: '_custom.md', content: customContent }] : []),
    { name: 'JD', content: jdText },
  ];
  const rawTotalTokens = rawBaselineSections.reduce((sum, s) => sum + estimateTokens(s.content), 0);

  // Optional proactive reductions for system instructions only (never CV/profile/JD).
  let effectiveShared = sharedContent;
  let effectiveOferta = ofertaContent;
  const proactivelyRemoved = [];
  let cavemanSavedTokens = 0;

  if (!noCompress && pruneGenerationSections && effectiveShared) {
    const parsed = parseSections(effectiveShared);
    const kept = [];
    for (const sec of parsed) {
      if (sec.name && GENERATION_ONLY_SECTIONS.has(normalizeSectionKey(sec.name))) {
        proactivelyRemoved.push(sec.name);
      } else {
        kept.push(sec.content);
      }
    }
    if (proactivelyRemoved.length > 0) {
      effectiveShared = kept.join('');
    }
  }

  if (!noCompress && headlessToolless && effectiveOferta) {
    const pruned = pruneHeadlessOfertaSections(effectiveOferta);
    effectiveOferta = pruned.text;
    for (const sec of pruned.prunedSections) {
      proactivelyRemoved.push(`oferta.md:${sec}`);
    }
  }

  if (!noCompress && cavemanMode !== 'off') {
    if (effectiveShared) {
      const res = cavemanCompressMarkdown(effectiveShared, { mode: cavemanMode });
      effectiveShared = res.text;
      cavemanSavedTokens += res.savedTokens;
    }
    if (effectiveOferta) {
      const res = cavemanCompressMarkdown(effectiveOferta, { mode: cavemanMode });
      effectiveOferta = res.text;
      cavemanSavedTokens += res.savedTokens;
    }
  }

  // Build the ordered section list (matches the evaluator prompt structure)
  const sectionDefs = [
    { name: '_shared.md', content: effectiveShared, compressible: true },
    { name: 'oferta.md', content: effectiveOferta, compressible: false },
    { name: 'cv.md', content: cvContent, compressible: false },
  ];

  if (profileYml) {
    sectionDefs.push({ name: 'profile.yml', content: profileYml, compressible: false });
  }
  if (profileContent) {
    sectionDefs.push({ name: '_profile.md', content: profileContent, compressible: false });
  }
  if (customContent) {
    sectionDefs.push({ name: '_custom.md', content: customContent, compressible: false });
  }

  // Always budget the non-compressible JD, even when sent in a separate message.
  sectionDefs.push({ name: 'JD', content: jdText, compressible: false });

  // Calculate per-section tokens
  const sections = sectionDefs.map(s => ({
    ...s,
    tokens: estimateTokens(s.content),
  }));

  const estimatedTotal = sections.reduce((sum, s) => sum + s.tokens, 0);
  const proactivelyCompressed = proactivelyRemoved.length > 0 || cavemanSavedTokens > 0;

  // Build the budget report
  const report = {
    totalTokens: estimatedTotal,
    budget,
    compressed: proactivelyCompressed,
    removed: [...proactivelyRemoved],
    beforeTokens: proactivelyCompressed ? rawTotalTokens : estimatedTotal,
    afterTokens: estimatedTotal,
    overBudget: false,
    ...(cavemanMode !== 'off' ? { cavemanMode, cavemanSavedTokens } : {}),
  };

  // If under budget or compression disabled, assemble as-is
  if (estimatedTotal <= budget || noCompress) {
    report.overBudget = estimatedTotal > budget;
    report.neededMaxTokens = windowFor(report.afterTokens);
    const contextBody = assembleContext(sections.filter(s => jdInContext || s.name !== 'JD').map(s => ({
      name: s.name,
      content: s.content,
    })));
    return { contextBody, budgetReport: report };
  }

  // Need to compress _shared.md
  const reductionNeeded = estimatedTotal - budget;
  const sharedSection = sections.find(s => s.name === '_shared.md');
  const { compressed, removed } = compressSharedContext(sharedSection.content, reductionNeeded);

  report.compressed = proactivelyCompressed || removed.length > 0;
  report.removed = [...proactivelyRemoved, ...removed];

  // Rebuild sections with compressed _shared.md
  const compressedSections = sections.map(s => {
    if (s.name === '_shared.md') {
      const compressedTokens = estimateTokens(compressed);
      return { ...s, content: compressed, tokens: compressedTokens };
    }
    return s;
  });

  report.afterTokens = compressedSections.reduce((sum, s) => sum + s.tokens, 0);
  report.overBudget = report.afterTokens > budget;
  report.neededMaxTokens = windowFor(report.afterTokens);

  const contextBody = assembleContext(compressedSections.filter(s => jdInContext || s.name !== 'JD').map(s => ({
    name: s.name,
    content: s.content,
  })));

  return { contextBody, budgetReport: report };
}

// ---------------------------------------------------------------------------
// Internal: assemble context sections into the prompt body
// ---------------------------------------------------------------------------

/**
 * @param {Array<{ name: string, content: string }>} sections
 * @returns {string}
 */
function assembleContext(sections) {
  const labels = {
    '_shared.md':   'SYSTEM CONTEXT (_shared.md)',
    'oferta.md':    'EVALUATION MODE (oferta.md)',
    'cv.md':        'CANDIDATE RESUME (cv.md)',
    'profile.yml':  'CANDIDATE PROFILE & TARGETS (config/profile.yml)',
    '_profile.md':  'USER ARCHETYPES & NARRATIVE (_profile.md)',
    '_custom.md':   CUSTOM_RULES_LABEL,
    'JD':           'JOB DESCRIPTION',
  };

  const parts = [];
  for (const s of sections) {
    if (!s.content) continue;
    const label = labels[s.name] || s.name;
    parts.push(
      `═══════════════════════════════════════════════════════\n` +
      `${label}\n` +
      `═══════════════════════════════════════════════════════\n` +
      `${s.content}`
    );
  }

  return parts.join('\n\n');
}
