/**
 * Content-level extract/patch for user-owned LaTeX CV templates.
 * v1 families: resumeSubheading | tabularx-itemize
 */

import { escapeLatex } from './latex-escape.mjs';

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

const LIST_ENV_RE = /^(?:itemize|enumerate|description|list|trivlist)\*?$/;
const ITEM_BOUNDARY_RE = /\\(?:(begin)|(end))\s*\{([^}\r\n%]+)\}|\\item\b|\}/y;
const TRAILING_LAYOUT_CMD_RE = /\\(?:vspace\*?|addvspace)\s*\{[^{}\r\n%]*\}|\\(?:small|med|big)skip\b|\\vfill?\b|\\(?:new|clear|cleardouble)page\b|\\(?:no)?pagebreak\b(?:\s*\[[^\]\r\n]*\])?/y;
const ITEM_TOKEN_RE = /\\verb\*?([^\sA-Za-z*])[^\r\n]*?\1|%[^\r\n]*|\\(begin|end)\s*\{([^}\r\n%]+)\}|(\\item\b)|([{}])|(\\[A-Za-z]+\*?)|\\[^\r\n]?|[^\s\\%{}]+/g;

function isItemBoundaryAt(body, pos) {
  if (pos >= body.length) return true;
  ITEM_BOUNDARY_RE.lastIndex = pos;
  const match = ITEM_BOUNDARY_RE.exec(body);
  if (!match) return false;
  if (match[1]) return LIST_ENV_RE.test(match[3].trim());
  return true;
}

function skipSpaceAndComments(body, pos) {
  let i = pos;
  while (i < body.length) {
    if (/\s/.test(body[i])) {
      i++;
      continue;
    }
    if (body[i] === '%') {
      while (i < body.length && body[i] !== '\n' && body[i] !== '\r') i++;
      continue;
    }
    break;
  }
  return i;
}

function skipTrailingLayoutAfter(body, fromPos) {
  let prevPos = fromPos;
  let pos = skipSpaceAndComments(body, fromPos);
  while (pos < body.length) {
    const nl = body.indexOf('\n', prevPos);
    if (nl === -1 || nl >= pos) break;
    let cursor = pos;
    let matched = false;
    while (cursor < body.length) {
      TRAILING_LAYOUT_CMD_RE.lastIndex = cursor;
      const layout = TRAILING_LAYOUT_CMD_RE.exec(body);
      if (!layout) break;
      matched = true;
      cursor = layout.index + layout[0].length;
      while (cursor < body.length && (body[cursor] === ' ' || body[cursor] === '\t')) cursor++;
    }
    if (!matched) break;
    if (isItemBoundaryAt(body, cursor)) return cursor;
    if (body[cursor] !== '\n' && body[cursor] !== '\r' && body[cursor] !== '%') {
      break;
    }
    prevPos = cursor;
    pos = skipSpaceAndComments(body, cursor);
  }
  return pos;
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
    let i = skipSpaceAndComments(body, match.index + match[0].length);
    if (body[i] === '[') {
      const labelEnd = findItemLabelEnd(body, i);
      if (labelEnd === -1) continue;
      i = labelEnd + 1;
      itemRe.lastIndex = i;
      i = skipSpaceAndComments(body, i);
    }

    if (isItemBoundaryAt(body, i)) {
      itemRe.lastIndex = i;
      continue;
    }

    if (body[i] === '{') {
      const openBrace = i;
      const closeBrace = findMatchingBrace(body, openBrace);
      if (closeBrace === -1) continue;
      const afterBrace = skipTrailingLayoutAfter(body, closeBrace + 1);
      if (isItemBoundaryAt(body, afterBrace)) {
        slots.push({
          id: `item-${slots.length}`,
          kind: 'item',
          text: body.slice(openBrace + 1, closeBrace),
          span: { start: offset + openBrace + 1, end: offset + closeBrace },
        });
        itemRe.lastIndex = afterBrace;
        continue;
      }
    }

    // Scan until the next item, list/enclosing environment, or enclosing-group
    // boundary while keeping balanced inline environments (such as math) inside
    // the item and trailing standalone layout commands or grouped next items
    // outside its span.
    ITEM_TOKEN_RE.lastIndex = i;
    let lastContentEnd = i;
    let lastProseEnd = i;
    let lastProseBeforeOuter = i;
    let stopIdx = body.length;
    let braceDepth = 0;
    let lineHasProse = true;
    let pendingCmd = null;
    const envStack = [];
    let tok;
    while ((tok = ITEM_TOKEN_RE.exec(body)) !== null) {
      if (tok[0][0] === '%') continue;

      const atTopLevel = braceDepth === 0 && envStack.length === 0;
      if (atTopLevel) {
        const nl = body.indexOf('\n', lastContentEnd);
        if (nl !== -1 && nl < tok.index) {
          lineHasProse = false;
        }
      }

      if (tok[4]) {
        if (!atTopLevel) {
          lastProseEnd = lastProseBeforeOuter;
        }
        stopIdx = tok.index;
        break;
      }

      if (tok[2] === 'begin') {
        const envName = tok[3].trim();
        if (LIST_ENV_RE.test(envName)) {
          if (!atTopLevel) {
            lastProseEnd = lastProseBeforeOuter;
          }
          stopIdx = tok.index;
          break;
        }
        if (atTopLevel) {
          lastProseBeforeOuter = lastProseEnd;
        }
        envStack.push(envName);
        lineHasProse = true;
        pendingCmd = null;
        lastContentEnd = tok.index + tok[0].length;
        lastProseEnd = lastContentEnd;
        continue;
      }

      if (tok[2] === 'end') {
        const envName = tok[3].trim();
        if (envStack.length > 0 && envStack[envStack.length - 1] === envName) {
          envStack.pop();
          lineHasProse = true;
          pendingCmd = null;
          lastContentEnd = tok.index + tok[0].length;
          lastProseEnd = lastContentEnd;
          continue;
        }
        stopIdx = tok.index;
        break;
      }

      if (tok[5] === '{') {
        if (atTopLevel) {
          lastProseBeforeOuter = pendingCmd && pendingCmd.end === tok.index
            ? pendingCmd.prevProseEnd
            : lastProseEnd;
        }
        braceDepth++;
        lineHasProse = true;
        pendingCmd = null;
        lastContentEnd = tok.index + 1;
        lastProseEnd = lastContentEnd;
        continue;
      }

      if (tok[5] === '}') {
        if (braceDepth === 0) {
          stopIdx = tok.index;
          break;
        }
        braceDepth--;
        lineHasProse = true;
        pendingCmd = null;
        lastContentEnd = tok.index + 1;
        lastProseEnd = lastContentEnd;
        continue;
      }

      if (atTopLevel && !lineHasProse && tok[6]) {
        TRAILING_LAYOUT_CMD_RE.lastIndex = tok.index;
        const layout = TRAILING_LAYOUT_CMD_RE.exec(body);
        if (layout) {
          const cmdEnd = layout.index + layout[0].length;
          ITEM_TOKEN_RE.lastIndex = cmdEnd;
          pendingCmd = null;
          lastContentEnd = cmdEnd;
          continue;
        }
      }

      const tokenEnd = tok.index + tok[0].length;
      pendingCmd = atTopLevel && tok[6]
        ? { end: tokenEnd, prevProseEnd: lastProseEnd }
        : null;
      lineHasProse = true;
      lastContentEnd = tokenEnd;
      lastProseEnd = tokenEnd;
    }
    itemRe.lastIndex = stopIdx;
    const text = body.slice(i, lastProseEnd);
    if (!text) continue;
    slots.push({
      id: `item-${slots.length}`,
      kind: 'item',
      text,
      span: { start: offset + i, end: offset + lastProseEnd },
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
    // Keep `\item` separate from letter-starting prose when the original slot
    // began directly with `{` or another command (e.g. `\item{\bfseries ...} text`).
    const needsSpace = slot.kind === 'item'
      && /\\item$/.test(out.slice(0, slot.span.start))
      && /^[A-Za-z]/.test(replacement);
    out = out.slice(0, slot.span.start) + (needsSpace ? ' ' : '') + replacement + out.slice(slot.span.end);
  }
  return out;
}
