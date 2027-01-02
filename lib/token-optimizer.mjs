/**
 * lib/token-optimizer.mjs — Opt-in local Caveman prompt & output compression
 *
 * Cuts input and output token consumption across career-ops evaluators and
 * runners via two strictly local, zero-API-call mechanisms (off by default):
 *
 *   1. Caveman Markdown Compression — Deterministic prompt compaction for
 *      system instructions (`modes/_shared.md`, `modes/oferta.md`,
 *      `modes/_writing.md`, `modes/pdf.md`). Strips ceremonial prose, filler
 *      adverbs, verbose phrasing, and decorative divider bloat while preserving
 *      100% of YAML frontmatter, fenced code blocks (LF and CRLF, column-0 and
 *      indented), inline code, URLs, quoted literals, headings, table
 *      structure, numbers, and negations. Candidate data (`cv.md`,
 *      `config/profile.yml`) and raw job descriptions are NEVER rewritten,
 *      preserving anti-fabrication and provenance rules.
 *
 *   2. Caveman Output Discipline — Optional compact prompt directive (`caveman`
 *      or `ultracave`) that cuts completion token bloat in narrative prose
 *      while keeping all required report headings (Blocks A-H), `SCORE_SUMMARY`,
 *      `Machine Summary` YAML, and verbatim quotes/metrics intact.
 */

import { estimateTokens } from './context-budget.mjs';
import { MARKET_CONTEXT_MARK } from './eval-mode-files.mjs';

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
 *   - fenced code blocks (``` ... ``` and ~~~ ... ~~~, LF or CRLF, indented or column 0)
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
  const beforeTokens = estimateTokens(input);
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
  // LF and CRLF line endings, matching backtick/tilde delimiters of >= opening length).
  work = stashFencedCodeBlocks(work, stash);

  // 2. Preserve HTML comments and machine envelopes.
  work = work.replace(/<!--[\s\S]*?-->/g, stash);
  work = work.replace(/---SCORE_SUMMARY---[\s\S]*?---END_SUMMARY---/g, stash);

  // 3. Match whole runs of equal length, across the soft line breaks of a block. A
  // span on one line is kept too when a stray backtick above it pairs with its opener.
  work = markdownBlocks(work).map(block => stashCodeSpans(block, stash)).join('\n');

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

  const afterTokens = estimateTokens(restored);
  const savedTokens = Math.max(0, beforeTokens - afterTokens);
  const savedPct = beforeTokens > 0 ? Number(((savedTokens / beforeTokens) * 100).toFixed(1)) : 0;

  return { text: restored, beforeTokens, afterTokens, savedTokens, savedPct };
}

const CODE_SPAN_RE = /(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g;
// "- item", "2) item": the marker with the blanks behind it, or alone on its line.
const LIST_ITEM_RE = /^ {0,3}(?:[-+*]|(\d{1,9})[.)])(?: {1,4}(?! )| (?= )|(?=$))/;
// Blocks of one line: a blank line, a heading, a rule, and a stashed fence, comment or envelope.
const ONE_LINE_BLOCK_RE = /^ *(?:$|#{1,6}(?: |$)|(?:\* *){3,}$|(?:_ *){3,}$|(?:- *){3,}$|\x00CAVE\d+\x00 *$)/;
const HEADING_UNDERLINE_RE = /^ {0,3}(?:-+|=+) *$/;
const TABLE_DELIMITER_RE = /^ *(?=[^|]*\|)(?:\| *)?:?-+:? *(?:\| *:?-+:? *)*(?:\| *)?$/;
const MAX_NESTING = 20; // Each level reads the rest of its line again.
const tableCells = (row) => row.trim().replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/).length;

/**
 * Split Markdown into the pieces a code span can lie in: one paragraph with its soft
 * line breaks, in the quotes and list items it stands in, or one line of anything
 * else. Join with "\n" to get the input back.
 */
function markdownBlocks(input) {
  const blocks = [];
  let open = []; // What the last block stands in: '>' for a quote, the width of its marker for a list item.
  let paragraph = null; // Its last line.
  let table = false;
  for (const line of input.split('\n')) {
    let text = expandTabs(line.replace(/\r$/, ''));
    const inside = [];
    for (const container of open) {
      const goesOn = container === '>' ? /^ {0,3}> ?/.exec(text)?.[0].length
        : (!text.trim() || text.search(/[^ ]/) >= container) && container;
      if (!goesOn) break;
      text = text.slice(goesOn);
      inside.push(container);
    }
    const kept = inside.length;
    let same = kept === open.length;
    for (let marker; inside.length < MAX_NESTING && (marker = opensContainer(text, paragraph !== null && same)); same = false) {
      inside.push(marker.container);
      text = text.slice(marker.width);
    }
    if (same && paragraph !== null && TABLE_DELIMITER_RE.test(text) && tableCells(text) === tableCells(paragraph)) {
      table = true;
      blocks.push([blocks.at(-1).pop()]); // The header row above it.
    } else {
      table = table && same && text.trim() !== '';
    }
    const oneLine = table || ONE_LINE_BLOCK_RE.test(text) || (same && paragraph !== null && HEADING_UNDERLINE_RE.test(text));
    // A line without the marks of its quote or list item still goes on with the paragraph.
    if (paragraph !== null && inside.length === kept && !oneLine) {
      blocks.at(-1).push(line);
    } else {
      blocks.push([line]);
      open = inside;
    }
    paragraph = oneLine || (paragraph === null && /^ {4}/.test(text)) ? null : text;
  }
  return blocks.filter(block => block.length).map(block => block.join('\n'));
}

/** The quote or list item that opens at the start of a line, or null. */
function opensContainer(text, inParagraph) {
  const quote = /^ {0,3}> ?/.exec(text);
  if (quote) return { container: '>', width: quote[0].length };
  const item = !ONE_LINE_BLOCK_RE.test(text) && LIST_ITEM_RE.exec(text);
  if (!item) return null;
  const [{ length: width }, number = '1'] = item;
  const empty = width === text.length;
  // In the middle of a paragraph only an item with text starts a list, and a numbered one only at 1.
  if (inParagraph && (empty || Number(number) !== 1)) return null;
  return { container: empty ? width + 1 : width, width };
}

function expandTabs(line) {
  let shift = 0;
  return line.replace(/\t/g, (_tab, at) => {
    const width = 4 - ((at + shift) % 4);
    shift += width - 1;
    return ' '.repeat(width);
  });
}

function stashCodeSpans(block, stash) {
  const spans = [...block.matchAll(CODE_SPAN_RE)];
  let from = 0;
  for (const line of block.split('\n')) {
    if (line.length < block.length) for (const span of line.matchAll(CODE_SPAN_RE)) spans.push({ 0: span[0], index: from + span.index });
    from += line.length + 1;
  }
  spans.sort((a, b) => a.index - b.index);
  let out = '';
  let end = 0;
  for (let i = 0; i < spans.length;) {
    const start = spans[i].index;
    let stop = start;
    for (; i < spans.length && (stop === start || spans[i].index < stop); i++) stop = Math.max(stop, spans[i].index + spans[i][0].length);
    out += block.slice(end, start) + stash(block.slice(start, stop));
    end = stop;
  }
  return out + block.slice(end);
}

function stashFencedCodeBlocks(input, stash) {
  const lines = input.split('\n');
  const out = [];
  let open = null;

  for (const line of lines) {
    // Strip a trailing CR when matching so CRLF openers/closers match cleanly,
    // while keeping the original line intact inside the stashed block.
    const matchLine = line.endsWith('\r') ? line.slice(0, -1) : line;
    if (!open) {
      const m = matchLine.match(/^[ \t]*(`{3,}|~{3,})(.*)$/);
      const isBacktickWithBacktickInfo = m && m[1][0] === '`' && m[2].includes('`');
      if (m && !isBacktickWithBacktickInfo) {
        open = { char: m[1][0], len: m[1].length, lines: [line] };
        continue;
      }
      out.push(line);
      continue;
    }

    open.lines.push(line);
    const closeRe = new RegExp(`^[ \\t]*${open.char}{${open.len},}[ \\t]*$`);
    if (closeRe.test(matchLine)) {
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
// Integrity gate, Dealbreaker gate, Blacklist gate, and Agency confirmation gate
// are kept intact; Liveness gate keeps its compact ---DEAD_POSTING--- handoff.
const HEADLESS_TOOLLESS_OFERTA_H2 = new Set([
  'local public facts reuse (#1025)',
  'github evidence freshness',
  'bounded research budget',
]);

const DEAD_POSTING_HANDOFF = [
  '## Liveness gate (URL inputs)',
  '',
  'If the posting text contains confirmed closed posting evidence (expired/closed/"no longer accepting applications", missing JD with only nav/footer, hard redirect to a generic careers/search page, or 404/410), **stop before Block A** and output `---DEAD_POSTING---` on its own line (do not generate an evaluation, report, or CV). The host evaluator treats `---DEAD_POSTING---` as a request to run an independent deterministic liveness check.',
].join('\n');

/**
 * Strip browser/bash/filesystem-only sections from `modes/oferta.md` for
 * headless tool-less evaluators (`openai-eval.mjs`, `gemini-eval.mjs`,
 * `ollama-eval.mjs`, `openrouter-runner.mjs`, `batch-evaluate-gemini.mjs`).
 *
 * Preserves Integrity gate, Dealbreaker gate, Blacklist gate, Agency
 * confirmation gate, the `---DEAD_POSTING---` closure handoff, Step 0 Archetype
 * Detection, all Blocks A-H, Verdict, Risk Summary, Score Evidence, Report
 * format template, Decision line, and Machine Summary rules. When a market
 * overlay is appended after `MARKET_CONTEXT_MARK`, pruning stops at that
 * delimiter so the market header and regional rules are never truncated.
 *
 * @param {string} ofertaContent
 * @returns {{ text: string, prunedSections: string[] }}
 */
export function pruneHeadlessOfertaSections(ofertaContent) {
  if (typeof ofertaContent !== 'string' || !ofertaContent) {
    return { text: ofertaContent || '', prunedSections: [] };
  }

  // Never prune past the canonical/market layer boundary.
  const marketMarker = MARKET_CONTEXT_MARK.trim();
  const marketIdx = ofertaContent.indexOf(marketMarker);
  const canonicalPart = marketIdx === -1 ? ofertaContent : ofertaContent.slice(0, marketIdx).trimEnd();
  const marketTail = marketIdx === -1 ? '' : '\n\n' + ofertaContent.slice(marketIdx);

  const prunedSections = [];
  // Split line-by-line while tracking matched ``` / ~~~ fences so headings
  // inside example blocks are never mistaken for top-level mode sections.
  const lines = canonicalPart.split(/\r?\n/);
  const sections = [];
  let current = { heading: '', lines: [] };
  let openFence = null;

  for (const line of lines) {
    if (!openFence) {
      const m = line.match(/^[ \t]*(`{3,}|~{3,})(.*)$/);
      const isBacktickWithBacktickInfo = m && m[1][0] === '`' && m[2].includes('`');
      if (m && !isBacktickWithBacktickInfo) {
        openFence = { char: m[1][0], len: m[1].length };
      } else if (/^##\s+/.test(line)) {
        sections.push(current);
        current = { heading: line.replace(/^##\s+/, '').trim(), lines: [line] };
        continue;
      }
    } else {
      const closeRe = new RegExp(`^[ \\t]*${openFence.char}{${openFence.len},}[ \\t]*$`);
      if (closeRe.test(line)) {
        openFence = null;
      }
    }
    current.lines.push(line);
  }
  sections.push(current);

  const keptBlocks = [];
  for (const sec of sections) {
    const normHeading = sec.heading.toLowerCase();
    const hasAgencyGuardrail = sec.lines.some((l) => l.includes('<!-- guardrail:agency-confirmation -->'));
    if (normHeading === 'liveness gate (url inputs)' && !hasAgencyGuardrail) {
      prunedSections.push(sec.heading);
      keptBlocks.push(DEAD_POSTING_HANDOFF);
      continue;
    }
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

  return { text: keptBlocks.join('\n') + marketTail, prunedSections };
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
