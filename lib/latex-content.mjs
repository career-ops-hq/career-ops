/**
 * Content-level extract/patch for user-owned LaTeX CV templates.
 * v1 families: resumeSubheading | tabularx-itemize
 */

import { escapeLatex } from './latex-escape.mjs';
import { definesTexCommand, texCode, texMask } from './tex-macros.mjs';

export const UNSUPPORTED_HINT =
  'Unsupported LaTeX CV layout. v1 supports \\resumeSubheading + \\resumeItem macros, ' +
  'or tabularx + itemize without resume macros. Use /career-ops latex (cv.md → career-ops template) instead.';

/**
 * @param {string} tex
 * @returns {number}
 */
export function findMatchingBrace(tex, openIdx) {
  if (tex[openIdx] !== '{') return -1;
  let depth = 0;
  let escaped = false;
  for (let i = openIdx; i < tex.length; i++) {
    const ch = tex[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '%') {
      // Braces in comments do not affect the group, but offsets still refer
      // to the original source so the patcher replaces the correct span.
      while (i + 1 < tex.length && tex[i + 1] !== '\n' && tex[i + 1] !== '\r') i++;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * @param {string} tex
 * @returns {'resumeSubheading'|'tabularx-itemize'|null}
 */
export function detectFamily(tex) {
  if (typeof tex !== 'string' || !tex.trim()) return null;
  // Ignore literal examples and comments while preserving escaped percent signs.
  const active = tex.replace(/\\verb\*?([^\sA-Za-z*])[^\r\n]*?\1|\\[\s\S]|%[^\r\n]*/g,
    (token, verbDelimiter) => {
      if (verbDelimiter) return ' '; // Keep adjacent tokens separate.
      return token[0] === '%' ? '' : token;
    });
  if (/\\resumeSubheading\b/.test(active) && /\\(resumeItem|resumeItemWithoutTitle|resumeSubItem)\b/.test(active)) {
    return 'resumeSubheading';
  }
  const packageLists = active.matchAll(/\\usepackage\s*(?:\[[^\]]*\]\s*)?\{([^}]*)\}/g);
  const hasTabularxPackage = Array.from(packageLists).some(([, names]) =>
    names.split(',').some((name) => name.trim() === 'tabularx'));
  const hasTabularx = hasTabularxPackage || /\\begin\{tabularx\}/.test(active);
  const hasItemize = /\\begin\{itemize\}/.test(active);
  if (hasTabularx && hasItemize && !/\\resumeSubheading\b/.test(active)) {
    return 'tabularx-itemize';
  }
  return null;
}

/**
 * Index where the document body starts, so extraction can skip macro
 * definitions in the preamble (e.g. `\newcommand{\resumeSubItem}[2]{\resumeItem{#1}{#2}}`
 * would otherwise be captured as a `#1` slot).
 *
 * @param {string} tex
 * @returns {number}
 */
function bodyStart(tex) {
  const marker = '\\begin{document}';
  let docStart = tex.indexOf(marker);
  while (docStart !== -1 && isInactiveAt(tex, docStart)) {
    docStart = tex.indexOf(marker, docStart + marker.length);
  }
  return docStart === -1 ? 0 : docStart;
}

/**
 * True when a candidate command starts inside a comment, inline verbatim,
 * or an already consumed control symbol such as a line break.
 *
 * @param {string} tex
 * @param {number} idx
 * @returns {boolean}
 */
function isInactiveAt(tex, idx) {
  const lineStart = tex.lastIndexOf('\n', idx - 1) + 1;
  const lineEnd = tex.indexOf('\n', idx);
  const line = tex.slice(lineStart, lineEnd === -1 ? tex.length : lineEnd);
  const offset = idx - lineStart;
  const tokens = /\\verb\*?([^\sA-Za-z*])[^\r\n]*?\1|%[^\r\n]*|\\[\s\S]/g;
  for (const match of line.matchAll(tokens)) {
    if (match.index >= offset) break;
    if (match.index + match[0].length > offset) return true;
  }
  return false;
}

/**
 * Extract macro argument bodies as editable slots. Spans are absolute
 * offsets into `tex`; scanning starts at the document body.
 *
 * `useNextGroupIfEmpty` handles the common `\resumeItemWithoutTitle{}{Text}`
 * pattern (one-parameter macro called with an empty first group followed by a
 * plain braced group): when the captured group is empty/whitespace, the slot
 * points at the immediately following braced group instead.
 *
 * @param {string} tex
 * @param {string} macroName
 * @param {string} kind
 * @param {{useNextGroupIfEmpty?: boolean}} [opts]
 * @returns {Array<{id: string, kind: string, text: string, span: {start: number, end: number}}>}
 */
function extractMacroBodies(tex, macroName, kind, { useNextGroupIfEmpty = false } = {}) {
  const slots = [];
  const needle = '\\' + macroName;
  let searchFrom = bodyStart(tex);
  while (searchFrom < tex.length) {
    const idx = tex.indexOf(needle, searchFrom);
    if (idx === -1) break;
    searchFrom = idx + needle.length;
    let openBrace = searchFrom;
    while (openBrace < tex.length && /\s/.test(tex[openBrace])) openBrace++;
    if (tex[openBrace] !== '{' || isInactiveAt(tex, idx)) continue;
    const closeBrace = findMatchingBrace(tex, openBrace);
    if (closeBrace === -1) break;
    let innerStart = openBrace + 1;
    let innerEnd = closeBrace;
    searchFrom = closeBrace + 1;

    if (useNextGroupIfEmpty && !tex.slice(innerStart, innerEnd).trim()) {
      let cursor = closeBrace + 1;
      while (cursor < tex.length && /\s/.test(tex[cursor])) cursor++;
      if (tex[cursor] !== '{') continue; // empty group with no follow-up group — nothing editable
      const openNext = cursor;
      const closeNext = findMatchingBrace(tex, openNext);
      if (closeNext === -1) break;
      innerStart = openNext + 1;
      innerEnd = closeNext;
      searchFrom = closeNext + 1;
    }

    slots.push({
      id: `${kind}-${slots.length}`,
      kind,
      text: tex.slice(innerStart, innerEnd),
      span: { start: innerStart, end: innerEnd },
    });
  }
  return slots;
}

/**
 * Extract the value argument of `\resumeSubItem{Category}{Items}` calls as
 * skill slots. The category (first group) is left untouched; only the second
 * group is editable.
 *
 * @param {string} tex
 * @returns {Array<{kind: string, text: string, span: {start: number, end: number}}>}
 */
function extractSubItemValues(tex) {
  const slots = [];
  const command = /\\resumeSubItem\s*\{/g;
  command.lastIndex = bodyStart(tex);
  let match;
  while ((match = command.exec(tex)) !== null) {
    if (isInactiveAt(tex, match.index)) continue;
    const openCat = command.lastIndex - 1;
    const closeCat = findMatchingBrace(tex, openCat);
    if (closeCat === -1) break;
    command.lastIndex = closeCat + 1;

    let cursor = closeCat + 1;
    while (cursor < tex.length && /\s/.test(tex[cursor])) cursor++;
    if (tex[cursor] !== '{') continue;
    const openVal = cursor;
    const closeVal = findMatchingBrace(tex, openVal);
    if (closeVal === -1) break;

    slots.push({
      kind: 'skill',
      text: tex.slice(openVal + 1, closeVal),
      span: { start: openVal + 1, end: closeVal },
    });
    command.lastIndex = closeVal + 1;
  }
  return slots;
}

/**
 * @param {string} tex
 * @returns {Array<{id: string, kind: string, text: string, span: {start: number, end: number}}>}
 */
function extractSkillValues(tex) {
  const slots = [];
  let searchFrom = bodyStart(tex);
  while (searchFrom < tex.length) {
    const idx = tex.indexOf('\\textbf{', searchFrom);
    if (idx === -1) break;
    if (isInactiveAt(tex, idx)) {
      searchFrom = idx + 8;
      continue;
    }
    const openCat = tex.indexOf('{', idx);
    const closeCat = findMatchingBrace(tex, openCat);
    if (closeCat === -1) break;

    let cursor = closeCat + 1;
    while (cursor < tex.length && /\s/.test(tex[cursor])) cursor++;
    if (tex[cursor] !== '{') {
      searchFrom = closeCat + 1;
      continue;
    }

    const openVal = cursor;
    const closeVal = findMatchingBrace(tex, openVal);
    if (closeVal === -1) break;

    const rawValue = tex.slice(openVal + 1, closeVal);
    const colon = rawValue.match(/^:\s*/);
    if (!colon) {
      searchFrom = closeVal + 1;
      continue;
    }

    const itemsStart = openVal + 1 + colon[0].length;
    const itemsText = tex.slice(itemsStart, closeVal);
    slots.push({
      kind: 'skill',
      text: itemsText,
      span: { start: itemsStart, end: closeVal },
    });
    searchFrom = closeVal + 1;
  }
  return slots;
}

function findItemLabelEnd(body, start) {
  // A closing bracket in a braced group, comment, or escaped token is literal.
  const tokens = /%[^\r\n]*|\\[\s\S]|[{\]]/g;
  tokens.lastIndex = start + 1;
  let match;
  while ((match = tokens.exec(body)) !== null) {
    if (match[0] === ']') return match.index;
    if (match[0] === '{') {
      const end = findMatchingBrace(body, match.index);
      if (end === -1) break;
      tokens.lastIndex = end + 1;
    }
  }
  return -1;
}

/**
 * @param {string} tex
 * @returns {Array<{id: string, kind: string, text: string, span: {start: number, end: number}}>}
 */
function extractItemizeItems(tex) {
  const offset = bodyStart(tex);
  const body = tex.slice(offset);
  const slots = [];
  const itemRe = /\\item\b/g;
  let match;
  while ((match = itemRe.exec(body)) !== null) {
    if (isInactiveAt(body, match.index)) continue;
    let i = match.index + match[0].length;
    while (i < body.length && /\s/.test(body[i])) i++;
    if (body[i] === '[') {
      const labelEnd = findItemLabelEnd(body, i);
      if (labelEnd === -1) continue;
      i = labelEnd + 1;
      itemRe.lastIndex = i;
      while (i < body.length && /\s/.test(body[i])) i++;
      if (body.startsWith('\\end{', i) || /^\\item\b/.test(body.slice(i))) continue;
    }

    if (body[i] === '{') {
      const openBrace = i;
      const closeBrace = findMatchingBrace(body, openBrace);
      if (closeBrace === -1) continue;
      slots.push({
        id: `item-${slots.length}`,
        kind: 'item',
        text: body.slice(openBrace + 1, closeBrace),
        span: { start: offset + openBrace + 1, end: offset + closeBrace },
      });
      continue;
    }

    const lineEnd = body.indexOf('\n', i);
    const end = lineEnd === -1 ? body.length : lineEnd;
    const text = body.slice(i, end)
      .replace(/\\verb\*?([^\sA-Za-z*])[^\r\n]*?\1|\\[\s\S]|%[^\r\n]*/g,
        (token) => token.startsWith('%') ? '' : token)
      .trimEnd();
    if (!text) continue;
    slots.push({
      id: `item-${slots.length}`,
      kind: 'item',
      text,
      span: { start: offset + i, end: offset + i + text.length },
    });
  }
  return slots;
}

/**
 * @param {string} tex
 * @param {'resumeSubheading'|'tabularx-itemize'} family
 * @returns {Array<{id: string, kind: string, text: string, span: {start: number, end: number}}>}
 */
export function extractSlots(tex, family) {
  // Match TeX tokens so comments, inline \verb and escaped backslashes cannot end the body.
  const tokens = /\\verb\*?([^\sA-Za-z*])[^\r\n]*?\1|%[^\r\n]*|\\(begin|end)\{document\}|\\[\s\S]/g;
  let inDocument = false;
  for (const match of tex.matchAll(tokens)) {
    if (match[2] === 'begin') inDocument = true;
    if (match[2] === 'end' && inDocument) {
      tex = tex.slice(0, match.index);
      break;
    }
  }
  if (family === 'resumeSubheading') {
    const byPosition = (a, b) => a.span.start - b.span.start;
    const dedupe = (list) => {
      const seen = new Set();
      return list.filter(s => {
        const key = `${s.span.start}-${s.span.end}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    };
    const bullets = dedupe([
      ...extractMacroBodies(tex, 'resumeItem', 'bullet'),
      ...extractMacroBodies(tex, 'resumeItemWithoutTitle', 'bullet', { useNextGroupIfEmpty: true }),
    ].sort(byPosition)).map((s, i) => ({ ...s, id: `bullet-${i}` }));
    const skills = dedupe([
      ...extractSkillValues(tex),
      ...extractSubItemValues(tex),
    ].sort(byPosition)).map((s, i) => ({ ...s, id: `skill-${i}` }));
    return [...bullets, ...skills];
  }
  if (family === 'tabularx-itemize') {
    return extractItemizeItems(tex);
  }
  return [];
}

/**
 * @param {string} texPath
 * @param {string} tex
 * @returns {{supported: boolean, family: string|null, source: string, slots: Array, error?: string, hint?: string}}
 */
export function buildManifest(texPath, tex) {
  const family = detectFamily(tex);
  if (!family) {
    return {
      supported: false,
      family: null,
      source: texPath,
      slots: [],
      error: UNSUPPORTED_HINT,
      hint: 'Place resume.tex in the project root or set latex.source in config/profile.yml.',
    };
  }

  const slots = extractSlots(tex, family);
  return {
    supported: true,
    family,
    source: texPath,
    slots,
  };
}

/**
 * @param {string} tex
 * @param {Array<{id: string, text: string}>} patches
 * @param {Array<{id: string, span: {start: number, end: number}}>} slots
 * @param {{escape?: boolean}} [opts]
 * @returns {string}
 */
export function applyPatches(tex, patches, slots, { escape = true } = {}) {
  const seen = new Set();
  for (const patch of patches) {
    if (seen.has(patch.id)) throw new Error(`Duplicate patch id: ${patch.id}`);
    seen.add(patch.id);
  }
  const slotById = new Map(slots.map(s => [s.id, s]));
  const ordered = [...patches]
    .map(p => {
      const slot = slotById.get(p.id);
      if (!slot) return null;
      return { slot, text: p.text };
    })
    .filter(Boolean)
    .sort((a, b) => b.slot.span.start - a.slot.span.start);

  let out = tex;
  for (const { slot, text } of ordered) {
    const replacement = escape ? escapeLatex(text) : text;
    out = out.slice(0, slot.span.start) + replacement + out.slice(slot.span.end);
  }
  return out;
}

// ── Layout fallback check (#9920) ─────────────────────────────────────────
//
// For a layout detectFamily() refuses, the agent edits a copy of the user's
// .tex directly instead of patching extracted slots. checkLayoutEdit() is the
// gate on that copy: the preamble must be untouched and an unescaped `%` after
// a number (which silently drops the rest of the line) blocks; everything else
// that looks like format drift is a warning. Only lines that differ from the
// source body are checked, so quirks already in the user's own file never
// fire.

const BEGIN_DOCUMENT = '\\begin{document}';
const END_DOCUMENT = '\\end{document}';

// Text-level LaTeX any edited bullet may use, whether or not the source does.
const LAYOUT_SAFE_COMMANDS = new Set([
  'textbf', 'textit', 'emph', 'underline', 'texttt', 'textsc', 'textsuperscript', 'textsubscript',
  'href', 'url', 'item', 'newline', 'linebreak', 'par', 'textbullet', 'textbar', 'textendash',
  'textemdash', 'textasciitilde', 'textasciicircum', 'textbackslash', 'ldots', 'dots', 'LaTeX', 'TeX',
  'begin', 'end',
]);
const LAYOUT_SAFE_ENVIRONMENTS = new Set(['itemize', 'enumerate']);
const TABLE_ENVIRONMENTS = /\\begin\s*\{(tabular\*?|tabularx|tabulary|longtable|array|align\*?)\}[\s\S]*?\\end\s*\{\1\}/g;
// Literal environments: their bodies print `%`, `&` and `\end{document}` as
// text (or, for `comment`, drop them unread), so nothing inside them is code.
const LITERAL_ENVIRONMENT = /%[^\n]*|\\verb\*?([^\sA-Za-z])[^\n]*?\1|\\begin\s*\{(verbatim\*?|Verbatim\*?|lstlisting|minted|comment)\}|\\[\s\S]/g;

/**
 * `tex` with the contents of every live literal environment blanked to
 * spaces (newlines kept, so offsets and line numbers hold). The \begin and
 * \end markers stay, so the drift check still sees the environment. The
 * scan reads tokens in order, as TeX does: a `% \begin{verbatim}` comment
 * opens nothing, and an `\iffalse` inside a `comment` environment never
 * reaches the conditional masking that runs after this.
 *
 * @param {string} tex
 * @returns {string}
 */
function blankLiteralEnvironments(tex) {
  const spans = [];
  LITERAL_ENVIRONMENT.lastIndex = 0;
  let match;
  while ((match = LITERAL_ENVIRONMENT.exec(tex)) !== null) {
    const name = match[2];
    if (!name) continue;
    const close = new RegExp(`\\\\end\\s*\\{${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\}`, 'g');
    close.lastIndex = LITERAL_ENVIRONMENT.lastIndex;
    const end = close.exec(tex);
    spans.push([LITERAL_ENVIRONMENT.lastIndex, end ? end.index : tex.length]);
    LITERAL_ENVIRONMENT.lastIndex = end ? close.lastIndex : tex.length;
  }
  let out = tex;
  for (const [from, to] of spans.reverse()) {
    out = out.slice(0, from) + out.slice(from, to).replace(/[^\n]/g, ' ') + out.slice(to);
  }
  return out;
}
// URL arguments may hold `%`, `#` and `_` unescaped.
const URL_ARGUMENT = /\\(?:href|url)\s*\{[^{}]*\}/g;

/**
 * Split at the first live `\begin{document}` and the first live
 * `\end{document}` after it.
 *
 * @param {string} tex
 * @returns {{preamble: string, body: string}|null}
 */
function documentParts(tex) {
  // Literal environments first, then texMask (comments, \verb, \iffalse
  // branches, definition bodies). Both keep the offsets of `tex`.
  const masked = texMask(blankLiteralEnvironments(tex));
  const at = masked.indexOf(BEGIN_DOCUMENT);
  if (at === -1) return null;
  const bodyFrom = at + BEGIN_DOCUMENT.length;
  const end = masked.indexOf(END_DOCUMENT, bodyFrom);
  return { preamble: tex.slice(0, bodyFrom), body: tex.slice(bodyFrom, end === -1 ? tex.length : end) };
}

/** Indices of the lines of `text` that fall inside a match of `re`. */
function linesInside(text, re) {
  const lines = new Set();
  for (const match of text.matchAll(re)) {
    const from = text.slice(0, match.index).split('\n').length - 1;
    const to = from + match[0].split('\n').length - 1;
    for (let line = from; line <= to; line++) lines.add(line);
  }
  return lines;
}

const normalizeLines = (text) => text.replace(/\r\n?/g, '\n').split('\n').map((line) => line.trimEnd());

/** Command names TeX reads in `code`; `\\` is consumed as one control symbol. */
function commandNames(code) {
  const names = new Set();
  for (const [, name] of code.matchAll(/\\(?:([A-Za-z@]+)|[\s\S])/g)) if (name) names.add(name);
  return names;
}

const environmentNames = (code) => new Set(Array.from(code.matchAll(/\\begin\s*\{([^}]+)\}/g), ([, name]) => name));
const sectionTitles = (code) => Array.from(
  code.matchAll(/\\[A-Za-z]*section\*?\s*(?:\[[^\]]*\]\s*)?\{((?:[^{}]|\{[^{}]*\})*)\}/g),
  ([, title]) => title.trim(),
);

/** Index of the first unescaped `%` that starts a comment, or -1. */
function commentStart(line) {
  for (const match of line.matchAll(/\\verb\*?([^\sA-Za-z])[^\r\n]*?\1|\\[\s\S]|%/g)) {
    if (match[0] === '%') return match.index;
  }
  return -1;
}

/**
 * Check a directly edited copy of a user-owned .tex against its source.
 *
 * @param {string} sourceTex - the user's own .tex (layout source of truth)
 * @param {string} editedTex - the tailored copy
 * @returns {{valid: boolean, errors: string[], warnings: string[]}}
 */
export function checkLayoutEdit(sourceTex, editedTex) {
  const errors = [];
  const warnings = [];
  const family = detectFamily(sourceTex);
  if (family) {
    errors.push(`The source layout is supported (${family}); tailor it with extract-latex-content.mjs and patch-latex-content.mjs instead.`);
    return { valid: false, errors, warnings };
  }
  const source = documentParts(String(sourceTex ?? ''));
  const edited = documentParts(String(editedTex ?? ''));
  if (!source) errors.push('The source .tex has no \\begin{document}.');
  if (!edited) errors.push('The edited .tex has no \\begin{document}.');
  if (!source || !edited) return { valid: false, errors, warnings };

  // 1. Preamble lock (blocks).
  const sourcePreamble = normalizeLines(source.preamble);
  const editedPreamble = normalizeLines(edited.preamble);
  if (sourcePreamble.join('\n') !== editedPreamble.join('\n')) {
    let i = 0;
    while (sourcePreamble[i] === editedPreamble[i]) i++;
    errors.push(`The preamble differs from the source at line ${i + 1}: `
      + `source "${sourcePreamble[i] ?? '<end>'}", edited "${editedPreamble[i] ?? '<end>'}". `
      + 'Only text after \\begin{document} may change.');
  }

  // 2. Line checks on what changed.
  // A line copied unchanged from live source text is exempt; one moved out of
  // a source verbatim block is not, since it now typesets.
  // Checks read live text only: literal environment contents are blanked, and
  // text after a closing \end{verbatim} on the same line is still checked.
  const sourceBody = blankLiteralEnvironments(source.body);
  const editedBody = blankLiteralEnvironments(edited.body);
  const sourceLines = new Set(normalizeLines(sourceBody).map((line) => line.trim()));
  const editedBodyLines = normalizeLines(editedBody);
  const firstBodyLine = editedPreamble.length; // the \begin{document} line holds the start of the body
  const editedCode = texCode(editedBody);
  const tableLines = linesInside(editedCode, TABLE_ENVIRONMENTS);
  editedBodyLines.forEach((line, i) => {
    if (!line.trim() || sourceLines.has(line.trim())) return;
    const lineNo = firstBodyLine + i;
    const withoutUrls = line.replace(URL_ARGUMENT, (url) => 'x'.repeat(url.length));
    const percent = commentStart(withoutUrls);
    if (percent > 0 && /\d[ \t]*$/.test(withoutUrls.slice(0, percent))) {
      errors.push(`Line ${lineNo}: unescaped "%" after a number drops the rest of the line. Write \\%.`);
    } else if (percent > 0 && /[A-Za-z]$/.test(withoutUrls.slice(0, percent)) && withoutUrls.slice(percent + 1).trim()) {
      // `half% of the cost` loses "of the cost"; a `%` after a space or a
      // closing brace is usually a deliberate comment or line join.
      warnings.push(`Line ${lineNo}: unescaped "%" after a word turns the rest of the line into a comment. Write \\% if it is text.`);
    }
    const code = texCode(withoutUrls).replace(/\$[^$]*\$|\\\([\s\S]*?\\\)/g, '');
    for (const [ch, fix] of [['#', '\\#'], ['_', '\\_'], ...(tableLines.has(i) ? [] : [['&', '\\&']])]) {
      if (new RegExp(`(^|[^\\\\])\\${ch}`).test(code)) warnings.push(`Line ${lineNo}: unescaped "${ch}". Write ${fix}.`);
    }
  });

  // 3. Format drift: commands, environments and sections the source never uses.
  const sourceCode = texCode(sourceBody);
  const knownCommands = new Set([...commandNames(sourceCode), ...LAYOUT_SAFE_COMMANDS]);
  const newCommands = [...commandNames(editedCode)]
    .filter((name) => !knownCommands.has(name) && !definesTexCommand(source.preamble, name));
  if (newCommands.length) {
    warnings.push(`Commands the source body never uses: ${newCommands.map((name) => `\\${name}`).join(', ')}. Reuse the source's own macros.`);
  }
  const knownEnvironments = new Set([...environmentNames(sourceCode), ...LAYOUT_SAFE_ENVIRONMENTS]);
  const newEnvironments = [...environmentNames(editedCode)].filter((name) => !knownEnvironments.has(name));
  if (newEnvironments.length) warnings.push(`Environments the source body never uses: ${newEnvironments.join(', ')}.`);
  const sourceSections = sectionTitles(sourceCode);
  const editedSections = sectionTitles(editedCode);
  const added = editedSections.filter((title) => !sourceSections.includes(title));
  const removed = sourceSections.filter((title) => !editedSections.includes(title));
  if (added.length) warnings.push(`Sections not in the source: ${added.join(', ')}.`);
  if (removed.length) warnings.push(`Sections removed from the source: ${removed.join(', ')}.`);

  return { valid: errors.length === 0, errors, warnings };
}
