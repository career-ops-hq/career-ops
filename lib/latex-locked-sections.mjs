// lib/latex-locked-sections.mjs — cv.locked_sections for a .tex CV (#10594).
//
// The HTML path compares a locked section word for word, in order. That rule
// cannot be reused as is: \resumeSubheading prints company, dates, role,
// location, while cv.md lists them in its own order, so an untouched section
// would be rejected. Here a locked section passes when
//   1. it has the same words, the same number of times, and
//   2. every \resumeItem bullet appears word for word, in the source's order.
// A user's own .tex (latex-tex mode) has the same layout as its tailored copy,
// so those two are compared in order.

import { findMatchingBrace } from './latex-content.mjs';
import { stripTexComments, texMask } from './tex-macros.mjs';

// Commands whose arguments are layout or a link target, not text the CV shows,
// with the number of brace groups to drop.
const LAYOUT_ARGS = {
  vspace: 1, hspace: 1, setlength: 2, addtolength: 2, raisebox: 1, fontsize: 2,
  color: 1, textcolor: 1, rule: 2, label: 1, href: 1, begin: 1, end: 1,
};
// Environments that take layout groups of their own after \begin{name}.
const ENV_ARGS = { tabular: 1, 'tabular*': 2, tabularx: 2 };

/** The live document body: no preamble, no comments. */
function documentBody(tex) {
  const masked = texMask(tex);
  const open = /\\begin\{document\}/.exec(masked);
  const start = open ? open.index + open[0].length : 0;
  const close = /\\end\{document\}/.exec(masked.slice(start));
  return stripTexComments(tex.slice(start, close ? start + close.index : tex.length));
}

/** Index just past `count` brace groups that start at `at`. */
function skipGroups(tex, at, count) {
  for (let n = 0; n < count; n++) {
    const gap = /^\s*(?:\[[^\]]*\]\s*)?/.exec(tex.slice(at))[0].length;
    if (tex[at + gap] !== '{') return at;
    const close = findMatchingBrace(tex, at + gap);
    if (close < 0) return at;
    at = close + 1;
  }
  return at;
}

/** The text a LaTeX fragment shows, without commands and layout arguments. */
export function texToText(tex) {
  let out = '';
  for (let i = 0; i < tex.length;) {
    if (tex[i] !== '\\') {
      out += '{}~'.includes(tex[i]) ? ' ' : tex[i];
      i++;
      continue;
    }
    const command = /^\\([a-zA-Z]+)\*?/.exec(tex.slice(i));
    if (!command) {
      // `\&` and `\%` are the character; `\\[4pt]` is a line break.
      const lineBreak = /^\\\\\*?(?:\[[^\]]*\])?/.exec(tex.slice(i));
      out += lineBreak ? ' ' : tex[i + 1] ?? '';
      i += lineBreak ? lineBreak[0].length : 2;
      continue;
    }
    i += command[0].length;
    const name = command[1];
    if (name === 'begin') {
      const env = /^\s*\{([^}]*)\}/.exec(tex.slice(i))?.[1];
      i = skipGroups(tex, i, 1 + (ENV_ARGS[env] ?? 0));
      i += /^\s*(?:\[[^\]]*\])?/.exec(tex.slice(i))[0].length;
    } else if (name === 'hskip' || name === 'vskip') {
      i += /^\s*-?[\d.]+\s*[a-z]{2}/.exec(tex.slice(i))?.[0].length ?? 0;
    } else {
      i += /^\[[^\]]*\]/.exec(tex.slice(i))?.[0].length ?? 0;
      i = skipGroups(tex, i, Object.hasOwn(LAYOUT_ARGS, name) ? LAYOUT_ARGS[name] : 0);
    }
    out += ' ';
  }
  return out;
}

/** cv.md text without link targets, which a PDF does not show as text. */
function markdownToText(markdown) {
  return markdown.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1');
}

function toWords(text) {
  return text
    .normalize('NFC')
    .replace(/https?:\/\/[^\s<>)\]]+/gi, ' ')
    .toLowerCase()
    .match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
}

/**
 * The \section blocks of a .tex document, by section key. A title used twice
 * keeps both bodies, so a second one cannot hide a change to the first.
 * @param {string} tex
 * @param {(title: string) => string} sectionKey
 * @returns {Map<string, string>}
 */
export function texSections(tex, sectionKey) {
  const body = documentBody(tex);
  const heads = [];
  const re = /\\section\*?\s*(?:\[[^\]]*\]\s*)?\{/g;
  for (let match; (match = re.exec(body));) {
    const open = match.index + match[0].length - 1;
    const close = findMatchingBrace(body, open);
    if (close < 0) continue;
    heads.push({ at: match.index, start: close + 1, key: sectionKey(texToText(body.slice(open + 1, close))) });
  }
  const sections = new Map();
  heads.forEach((head, i) => {
    const text = body.slice(head.start, heads[i + 1]?.at);
    sections.set(head.key, `${sections.get(head.key) ?? ''}${text}`);
  });
  return sections;
}

/** The text of each \resumeItem{...} in a section, in order. */
function resumeItems(tex) {
  const items = [];
  const re = /\\resumeItem\s*\{/g;
  for (let match; (match = re.exec(tex));) {
    const open = match.index + match[0].length - 1;
    const close = findMatchingBrace(tex, open);
    if (close > open) items.push(texToText(tex.slice(open + 1, close)));
  }
  return items;
}

/** The words of `a` that `b` does not have, counting repeats. */
function wordsMissing(a, b) {
  const left = new Map();
  for (const word of b) left.set(word, (left.get(word) ?? 0) + 1);
  return a.filter((word) => {
    const count = left.get(word) ?? 0;
    if (count > 0) left.set(word, count - 1);
    return count === 0;
  });
}

const excerpt = (words) => words.slice(0, 20).join(' ') + (words.length > 20 ? '…' : '');

/**
 * Check every locked section of a .tex CV against its source.
 * @param {string} tex - the tailored document
 * @param {object} options
 * @param {string[]} options.lockedKeys - folded section keys
 * @param {Map<string, string>} options.cvSections - cv.md bodies by key
 * @param {string[]} [options.texSources] - the user's own .tex (latex-tex mode), compared instead of cv.md
 * @param {(title: string) => string} options.sectionKey
 * @returns {string[]} locked keys left unchecked: in cv.md, but never in the user's own .tex
 * @throws {Error} naming the first locked section that changed
 */
export function validateLatexLockedSections(tex, { lockedKeys, cvSections, texSources = [], sectionKey }) {
  const unchecked = [];
  if (!lockedKeys?.length) return unchecked;
  const rendered = texSections(tex, sectionKey);
  const ownTex = texSources.map((source) => texSections(source, sectionKey));

  for (const key of lockedKeys) {
    const own = ownTex.find((sections) => sections.has(key));
    if (!own && !cvSections.has(key)) {
      const available = [...new Set([...cvSections.keys(), ...ownTex.flatMap((s) => [...s.keys()])])];
      throw new Error(`Configured locked_section '${key}' not found in the CV source. Available sections: ${available.map((k) => `'${k}'`).join(', ')}`);
    }
    if (!own && ownTex.length && !rendered.has(key)) {
      unchecked.push(key);
      continue;
    }
    const found = rendered.get(key) ?? '';
    const source = toWords(own ? texToText(own.get(key)) : markdownToText(cvSections.get(key)));
    const words = toWords(texToText(found));
    const failed = `Locked section '${key}' was modified during tailoring.`;

    const missing = wordsMissing(source, words);
    const added = wordsMissing(words, source);
    if (missing.length || added.length) {
      throw new Error([failed,
        ...(missing.length ? [`Missing words: ${excerpt(missing)}`] : []),
        ...(added.length ? [`Added words: ${excerpt(added)}`] : [])].join('\n'));
    }
    if (own) {
      if (source.join(' ') !== words.join(' ')) throw new Error(`${failed}\nThe words are the same, but their order changed.`);
      continue;
    }
    const text = ` ${source.join(' ')} `;
    let from = 0;
    for (const item of resumeItems(found)) {
      const bullet = toWords(item);
      if (!bullet.length) continue;
      const at = text.indexOf(` ${bullet.join(' ')} `, from);
      if (at < 0) throw new Error(`${failed}\nThis bullet is reworded or out of order: ${excerpt(bullet)}`);
      from = at + bullet.join(' ').length + 1;
    }
  }
  return unchecked;
}
