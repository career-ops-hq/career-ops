// lib/latex-locked-sections.mjs — cv.locked_sections for a .tex CV (#10594).
//
// The HTML path compares a locked section word for word, in order. That rule
// cannot be reused as is: \resumeSubheading prints company, dates, role,
// location, while cv.md lists them in its own order, so an untouched section
// would be rejected. Here the section is compared entry by entry (a job, a
// project, a degree). Each entry must keep its own words, and each bullet must
// be one whole bullet of cv.md, in order. Only heading fields may move, and
// only within their entry. Text outside an entry is compared in order.
// A user's own .tex (latex-tex mode) has the same layout as its tailored copy,
// so those two are compared in order.

import { parseFragment } from 'parse5';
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
// Commands that start an entry, each with its heading fields.
const ENTRY_RE = /\\(?:resumeSubheading|resumeSubheadingContinue|resumeProjectHeading|resumeAwardHeading)(?![a-zA-Z])/g;
// Text commands escapeLatex() writes for characters LaTeX treats specially.
const TEXT_SYMBOLS = {
  textasciitilde: '~', textless: '<', textgreater: '>', textbar: '|',
  textbackslash: '\\', textasciicircum: '^',
};
const URL_RE = /https?:\/\/[^\s<>()\[\]{}"]+/gi;

/** The live document body: no preamble, no comments. */
function documentBody(tex) {
  const masked = texMask(tex);
  const open = /\\begin\{document\}/.exec(masked);
  const start = open ? open.index + open[0].length : 0;
  const close = /\\end\{document\}/.exec(masked.slice(start));
  return stripTexComments(tex.slice(start, close ? start + close.index : tex.length))
    .replace(/\\iffalse\b[\s\S]*?\\fi\b/g, ' ');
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
    if (Object.hasOwn(TEXT_SYMBOLS, name)) {
      out += TEXT_SYMBOLS[name];
      // As in TeX, a space after the command name is not printed.
      i += /^(?:\{\}|[ \t]*)/.exec(tex.slice(i))[0].length;
      continue;
    }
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

/** cv.md text as a reader sees it: no comments, tags, entities or link targets. */
function markdownToText(markdown, refs) {
  // Comments and code spans are read in order: a whole comment is hidden, and
  // a code span shows its text as written (`vector<T>` is not a tag). Code
  // spans, URLs and escaped characters wait behind placeholders, so a link
  // around one is still a link and `3\*4*5` or a `*` in a URL is not emphasis.
  const spans = [];
  const sources = [];
  const prose = markdown.replace(/<!--[\s\S]*?-->|\\[!-/:-@[-`{-~]|(`+)[^\n]*?\1|<(https?:\/\/[^<>\s]+)>|https?:\/\/[^\s<>()[\]{}"`]+/gi, (match, ticks, autolink) => {
    if (match.startsWith('<!--')) return ' ';
    sources.push(match);
    if (ticks || match.startsWith('\\')) spans.push(match);
    else spans.push(autolink ? ` ${decodeEntities(autolink)} ` : decodeEntities(match.replace(/\\([!-/:-@[-`{-~])/g, '$1')));
    return `\uE000${spans.length - 1}\uE001`;
  });
  // The ticks go when a span touches a word: "`API`s" is one word.
  const isRef = (label) => refs.has(refLabel(label.replace(/\uE000(\d+)\uE001/g, (_, i) => sources[i])));
  return markdownProse(prose, isRef)
    .replace(/(?<=[\p{L}\p{N}])\uE000(\d+)\uE001|\uE000(\d+)\uE001(?=[\p{L}\p{N}])/gu, (_, i, j) => spans[i ?? j].replace(/^`+|`+$/g, ''))
    .replace(/\uE000(\d+)\uE001/g, (_, i) => spans[i]);
}

// Tags that do not break a word, and those that do. Any other <name> is text,
// as in "std::vector<int>".
const INLINE_TAGS = /<\/?(?:a|abbr|b|big|cite|code|del|em|font|i|ins|kbd|mark|q|s|samp|small|span|strike|strong|sub|sup|tt|u|var|wbr)(?:\s+[\w:-]+\s*=[^<>\n]*)?\s*\/?>/gi;
const BLOCK_TAGS = /<\/?(?:article|blockquote|br|center|dd|details|div|dl|dt|footer|h[1-6]|header|hr|img|li|nav|ol|p|picture|pre|section|source|summary|svg|table|tbody|td|th|thead|tr|ul)(?:\s+[\w:-]+\s*=[^<>\n]*)?\s*\/?>/gi;

const decodeEntities = (text) => text.replace(/&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);/gi,
  (entity) => parseFragment(entity).childNodes[0]?.value ?? ' ');

const REF_DEFINITION = /^ {0,3}\[([^\]\n]+)\]:\s*\S+.*$/gm;
const refLabel = (label) => label.trim().replace(/\s+/g, ' ').toLowerCase();

/** The labels cv.md defines a link for, as in "[docs]: https://example.com". */
const linkRefs = (markdown) => new Set([...markdown.matchAll(REF_DEFINITION)].map((match) => refLabel(match[1])));

function markdownProse(markdown, isRef) {
  const prose = markdown
    .replace(REF_DEFINITION, ' ')
    // "[text][label]" is a link only when cv.md defines the label.
    .replace(/\[([^\]\n]+)\]\[([^\]\n]*)\]/g, (match, text, label) => (isRef(label.trim() || text) ? `[${text}]()` : match))
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    // Emphasis inside a word does not split it: "un**believ**able", "10**k**".
    // A single `*` needs a letter beside it: "3*4*5" is a product.
    .replace(/(?<=\p{L}|[\p{L}\p{N}](?=\*\*))(\*{1,3})([^*\s](?:[^*\n]*[^*\s])?)\1|(\*{1,3})([^*\s](?:[^*\n]*[^*\s])?)\3(?=\p{L}|(?<=\*\*)\p{N})/gu, (_, a, inner, b, lead) => inner ?? lead)
    // A link that opens a list item is its name: keep where the name ends.
    .replace(/^([ \t]*(?:[-*+]|\d{1,2}[.)])[ \t]+)\[((?:(?!\*\*|__)[^\]\n])+)\]\([^)\n]*\)(?![\p{L}\p{N}])/gmu, '$1**$2**')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(INLINE_TAGS, '')
    .replace(BLOCK_TAGS, ' ');
  return decodeEntities(prose);
}

/** The words of a text. URLs are left out: linkKeys() compares those. */
function toWords(text) {
  return text
    .normalize('NFC')
    .replace(URL_RE, ' ')
    .toLowerCase()
    .match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
}

/**
 * The URLs in a text, without a scheme, trailing slash or sentence punctuation.
 * Only the host is case-insensitive: /ABC and /abc can be different pages.
 */
function linkKeys(text) {
  return (text.match(URL_RE) ?? []).map((url) => {
    const rest = url.replace(/^https?:\/\//i, '').replace(/[.,;:!?*_'`/]+$/, '');
    const slash = rest.search(/[/?#]/);
    return slash < 0 ? rest.toLowerCase() : rest.slice(0, slash).toLowerCase() + rest.slice(slash);
  });
}

/**
 * The words of cv.md text, each with the list item it is in (null outside one).
 * `afterHead` marks a word that may open the description of an item, as in
 * "- **Name** (stack) -- description".
 */
function sourceWords(text) {
  const words = [];
  let item = null;
  let items = 0;
  for (const line of text.split(/\r?\n/)) {
    const marker = /^\s*(?:[-*+]|\d{1,2}[.)])\s+/.exec(line);
    if (marker) item = items++;
    else if (!line.trim() || /^\s{0,3}#{1,6}\s/.test(line)) item = null;
    const content = marker ? line.slice(marker[0].length) : line;
    const heads = marker ? itemHeadEnds(content).map((end) => toWords(content.slice(0, end)).length) : [];
    toWords(content).forEach((word, i) => words.push({ word, item, afterHead: heads.includes(i) }));
  }
  return words;
}

/**
 * Where the head of a list item may end, so where its description may start.
 * A bold, italic, code or linked start is the name, whatever it holds. A colon
 * closes the head: "**Name:** text". Otherwise it runs to the first
 * separator outside parentheses: "**Name - Pro** (Python (3.12)) -- text",
 * "**Name**, Go -- text". In "**Name** words -- text"
 * the words can be either, so both ends count.
 * @returns {number[]} empty when the item has no head
 */
function itemHeadEnds(content) {
  const name = /^(\*{1,3}|_{1,3}|`+)(.+?)\1/.exec(content);
  const start = name?.[0].length ?? 0;
  if (name?.[2].trimEnd().endsWith(':')) return [start];
  const separators = [];
  let depth = 0;
  for (let i = start; i < content.length; i++) {
    if (content[i] === '(') depth++;
    else if (content[i] === ')') depth = Math.max(0, depth - 1);
    else if (!depth) {
      if (/^(?:\s+(?:--|\u2014|\u2013|-)\s|:\s)/.test(content.slice(i))) separators.push(i);
    }
  }
  // A plain name has no mark of its end: "Ledger: Pro -- text" may be split at
  // either separator, and an unchanged CV must pass.
  if (!name) return separators;
  const [end] = separators;
  if (end === undefined) return [start];
  return /^\s+[^\s(\[|]/.test(content.slice(start, end)) ? [start, end] : [end];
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

/** The words of each \resumeItem{...} in a section, in order. */
function resumeItems(tex) {
  const items = [];
  const re = /\\resumeItem\s*\{/g;
  for (let match; (match = re.exec(tex));) {
    const open = match.index + match[0].length - 1;
    const close = findMatchingBrace(tex, open);
    const words = close > open ? toWords(texToText(tex.slice(open + 1, close))) : [];
    if (words.length) items.push(words);
  }
  return items;
}

/** Split a section at its entry headings; the first part is what precedes them. */
function splitEntries(tex) {
  const starts = [...tex.matchAll(ENTRY_RE)].map((match) => match.index);
  return [0, ...starts].map((start, i) => ({ tex: tex.slice(start, starts[i]), entry: i > 0 }));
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
const sameWords = (a, b) => a.length === b.length && a.every((word, i) => word === b[i]);

/**
 * Compare a rendered section with its cv.md source, given that both have the
 * same words. An entry that kept its content is a run of the source of the same
 * length, so the source is cut by the entries' lengths.
 * @returns {string|null} what differs
 */
function findMovedText(found, source) {
  let at = 0;
  for (const part of splitEntries(found)) {
    const words = toWords(texToText(part.tex));
    const segment = source.slice(at, at + words.length);
    const before = source[at - 1]?.item;
    at += words.length;
    const expected = segment.map(({ word }) => word);
    if (!part.entry) {
      if (!sameWords(words, expected)) return `The order of the words changed: ${excerpt(words)}`;
      continue;
    }
    if (wordsMissing(words, expected).length) {
      return `Content moved between entries. This entry differs: ${excerpt(words)}`;
    }
    // An entry opens with its heading. A bullet in front of it is the last one
    // of the entry before.
    let from = 1;
    let first = true;
    for (const bullet of resumeItems(part.tex)) {
      const start = segment.findIndex((_, i) => i >= from
        && sameWords(bullet, expected.slice(i, i + bullet.length))
        && isWholeItem(segment, i, i + bullet.length, first && before));
      if (start < 0) return `This bullet is reworded, split, merged or out of order: ${excerpt(bullet)}`;
      from = start + bullet.length;
      first = false;
    }
  }
  return null;
}

/**
 * Whether words start..end are one whole list item, or text outside any. The
 * first bullet of an entry may be the end of an item whose start is the entry's
 * heading, as in "- **Name** (stack) -- description": the builder prints the
 * name as the heading and the description as the bullet.
 * @param {false|null|number|undefined} headingItem - false for a later bullet,
 *   otherwise the list item of the word just before this entry
 */
function isWholeItem(segment, start, end, headingItem) {
  const { item } = segment[start];
  for (let i = start; i < end; i++) if (segment[i].item !== item) return false;
  if (item === null) return true;
  if (segment[end]?.item === item) return false;
  if (segment[start - 1]?.item !== item) return true;
  // The heading took the item's head, which must open this entry: the bullet
  // starts right after the separator.
  if (headingItem === false || headingItem === item) return false;
  return segment[0].item === item && segment[start].afterHead;
}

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
  const refs = linkRefs([...cvSections.values()].join('\n'));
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
    const sourceText = own ? texToText(own.get(key)) : markdownToText(cvSections.get(key), refs);
    const source = own ? toWords(sourceText).map((word) => ({ word })) : sourceWords(sourceText);
    const expected = source.map(({ word }) => word);
    const foundText = texToText(found);
    const words = toWords(foundText);
    const failed = `Locked section '${key}' was modified during tailoring.`;

    const missing = wordsMissing(expected, words);
    const added = wordsMissing(words, expected);
    // A URL cv.md shows may become the target of a link, but not disappear.
    const shown = linkKeys(foundText);
    const linked = [...shown, ...linkKeys(found.replace(/\\([%#~&_])/g, '$1'))];
    const lostLinks = linkKeys(sourceText).filter((url) => !linked.includes(url));
    const known = own ? linkKeys(own.get(key).replace(/\\([%#~&_])/g, '$1'))
      : [...linkKeys(cvSections.get(key)), ...linkKeys(sourceText)];
    const newLinks = shown.filter((url) => !known.includes(url));
    if (missing.length || added.length || lostLinks.length || newLinks.length) {
      throw new Error([failed,
        ...(rendered.has(key) ? [] : ['The .tex has no such section.']),
        ...(missing.length ? [`Missing words: ${excerpt(missing)}`] : []),
        ...(added.length ? [`Added words: ${excerpt(added)}`] : []),
        ...(lostLinks.length ? [`Missing links: ${lostLinks.join(', ')}`] : []),
        ...(newLinks.length ? [`Added links: ${newLinks.join(', ')}`] : [])].join('\n'));
    }
    if (own) {
      const bullets = (tex) => JSON.stringify(resumeItems(tex));
      if (!sameWords(expected, words) || bullets(own.get(key)) !== bullets(found)) {
        throw new Error(`${failed}\nThe words are the same, but their order or bullets changed.`);
      }
      continue;
    }
    const moved = findMovedText(found, source);
    if (moved) throw new Error(`${failed}\n${moved}`);
  }
  return unchecked;
}
