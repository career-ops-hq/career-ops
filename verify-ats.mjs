#!/usr/bin/env node

/**
 * verify-ats.mjs — Score a generated CV's ATS-friendliness (deterministic, read-only).
 *
 * The twin of verify-cv-facts.mjs: that gate guards *what* a CV claims; this one
 * guards *whether an ATS can parse it at all*. No LLM, no network, no writes — it
 * reads one CV HTML (the output of `pdf` mode, before PDF rendering) and reports a
 * 0-100 structural score, a letter grade, and a list of concrete, fixable issues.
 *
 * Usage:
 *   node verify-ats.mjs <generated-cv.html>
 *   node verify-ats.mjs <generated-cv.html> --keywords "python,kubernetes,rag"
 *   node verify-ats.mjs <generated-cv.html> --role "Senior Backend Engineer"
 *   node verify-ats.mjs <generated-cv.html> --min-score 80 --json
 *   node verify-ats.mjs --self-test
 *
 * Exit code: 0 when the structural score >= --min-score (default 70) and no
 * critical issue is present; 1 otherwise. Keyword coverage is reported but never
 * changes the structural score (it is advisory and only computed when supplied).
 */

import { readFileSync, statSync } from 'fs';
import { isAbsolute, join, basename } from 'path';
import { fileURLToPath } from 'url';
import { isMainModule } from './lib/is-main-module.mjs';
import { asciiFold } from './lib/ascii-fold.mjs';
import { HEADING_LANGUAGES, headingPatterns, htmlLangAttribute, languageFromHtml } from './cv-lexicons.mjs';

const DEFAULT_MIN_SCORE = 70;

// Weights sum to 100. Kept explicit so the score is auditable and the self-test
// can pin each check independently.
const WEIGHTS = {
  text: 15,        // real, selectable text present (not image-only / rasterized)
  sections: 20,    // standard, recognizable section headings
  contact: 15,     // email (+ phone) reachable in the body
  layout: 20,      // single-column, no layout tables / multi-column CSS
  images: 10,      // no CV text baked into images
  fonts: 10,       // standard, embeddable fonts
  charset: 5,      // UTF-8 declared
  hidden: 5,       // no hidden text / keyword stuffing
};

const TEXT_MIN_CHARS = 300;      // below this, the CV likely has no real text layer
const TEXT_LOW_WITH_IMG = 800;   // images + this little text ⇒ text probably baked in

// Both thresholds above count CHARACTERS, which is not a language-neutral
// measure of how much text a document holds. A Japanese or Chinese CV states
// the same content in roughly a third of the characters — the two fixtures in
// tests/fixtures/ carry identical content and come out at 884 (de) and 392
// (ja) — so an ordinary CJK CV looks to these checks like a nearly empty one:
// it tripped the "text baked into images" critical outright, and a shorter one
// would trip "very little selectable text" as well.
//
// So each CJK/Hangul character counts for CJK_CHAR_WEIGHT. 3 is what makes the
// two fixtures comparable (173 + 219x3 = 830, against the German 884) and sits
// inside the usual 2.5-3x range for CJK information density. It is deliberately
// not higher: a CJK document still needs ~100 real characters to clear
// TEXT_MIN_CHARS, so a genuinely image-based CV is still caught.
const CJK_CHAR_WEIGHT = 3;
const CJK_CHAR_RE = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]/gu;

// Fonts that ATS PDF text extractors handle reliably (all widely available and
// embeddable). Lowercased. Anything outside this list (and the generic families
// below) is flagged — not because it always fails, but because it is a risk worth
// surfacing. Includes the CJK/Arabic fallbacks the shipped template ships with, so
// a truthful multilingual CV is never penalised.
const ATS_SAFE_FONTS = new Set([
  'arial', 'helvetica', 'helvetica neue', 'liberation sans', 'dejavu sans',
  'calibri', 'candara', 'corbel', 'segoe ui', 'tahoma', 'verdana', 'trebuchet ms',
  'times new roman', 'times', 'georgia', 'cambria', 'garamond', 'book antiqua',
  'palatino', 'palatino linotype', 'lato', 'roboto', 'open sans', 'noto sans',
  'source sans pro', 'pt sans',
  // CJK / Arabic fallbacks used by templates/cv-template.html.
  'hiragino sans', 'hiragino kaku gothic pron', 'yu gothic', 'yugothic',
  'noto sans cjk jp', 'noto sans jp', 'meiryo', 'ms pgothic', 'pingfang sc',
  'hiragino sans gb', 'microsoft yahei', 'noto sans cjk sc', 'noto sans sc',
  'source han sans sc',
  // Korean (html[lang="ko"]) and Traditional Chinese (html[lang="zh-TW"]) — the
  // template declares these stacks unconditionally, so omitting them docked the
  // full fonts weight from every CV, English ones included.
  'apple sd gothic neo', 'malgun gothic', 'noto sans cjk kr', 'noto sans kr',
  'nanum gothic', 'pingfang tc', 'microsoft jhenghei', 'noto sans cjk tc',
  'noto sans tc', 'source han sans tc',
  // Han-coverage fallback the template declares unconditionally (#6184), so the
  // same reasoning as the Korean and Traditional Chinese stacks above applies.
  'arial unicode ms',
]);

// Generic CSS families — always valid, never "non-standard", so skip them.
const GENERIC_FAMILIES = new Set([
  'sans-serif', 'serif', 'monospace', 'cursive', 'fantasy', 'system-ui',
  'ui-sans-serif', 'ui-serif', 'ui-monospace', 'ui-rounded', 'math', 'emoji',
  '-apple-system', 'blinkmacsystemfont', 'inherit', 'initial', 'unset',
]);

// The lookbehind starts a match only at the beginning of a run of address characters, so a
// long run with no @ is scanned once. The result is the same: this is only ever tested for a match.
const EMAIL_RE = /(?<![a-z0-9._%+-])[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
// A run of phone-shaped characters. The length is bounded ({7,24}), so the regex
// itself is ReDoS-safe; the >= 9-digit rule that separates a real number from a
// CV date range like "2019 - 2024" (8 digits) is enforced in hasPhoneNumber, not
// in the pattern (counting digits in a regex without an ambiguous quantifier is
// awkward, so we keep the pattern simple and count afterwards).
const PHONE_CANDIDATE_RE = /\+?\(?\d[\d\s().-]{6,23}\d/g;
const PHONE_MIN_DIGITS = 9;
const PHONE_MAX_CANDIDATES = 50;   // bound the work on adversarial digit-heavy input

/**
 * Collapse all runs of whitespace to single spaces and trim the ends.
 * @param {string} text
 * @returns {string}
 */
function collapse(text) {
  return text.replace(/\s+/g, ' ').trim();
}

// The named entities a generated CV actually carries: the Latin-1 letters an
// accented heading is written with, plus the five markup ones, plus the curly
// quotes a CV written by hand or exported from an editor spells by name.
// Anything else arrives numeric, which is handled generically below.
const NAMED_ENTITIES = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  agrave: 'à', aacute: 'á', acirc: 'â', atilde: 'ã', auml: 'ä', aring: 'å', aelig: 'æ',
  ccedil: 'ç', egrave: 'è', eacute: 'é', ecirc: 'ê', euml: 'ë',
  igrave: 'ì', iacute: 'í', icirc: 'î', iuml: 'ï', ntilde: 'ñ',
  ograve: 'ò', oacute: 'ó', ocirc: 'ô', otilde: 'õ', ouml: 'ö', oslash: 'ø',
  ugrave: 'ù', uacute: 'ú', ucirc: 'û', uuml: 'ü', yacute: 'ý', yuml: 'ÿ',
  szlig: 'ß', thorn: 'þ', eth: 'ð', scaron: 'š', zcaron: 'ž', oelig: 'œ',
};

/**
 * Decode the HTML entities a generated CV carries, in ONE pass.
 *
 * Single-pass is what makes this safe. Chained `.replace()` calls have to
 * decode `&amp;` last, or `&amp;lt;` becomes `&lt;` and then `<`, unescaping
 * text that was never an entity. Here each match is replaced once and the
 * replacement is never rescanned, so `&amp;lt;` yields `&lt;` whatever order
 * the table is written in, and the ordering constraint disappears.
 *
 * Case-insensitive for named entities because generated markup is not
 * consistent about it; numeric and hex forms are decoded generically.
 * @param {string} text
 * @returns {string}
 */
function decodeEntities(text) {
  return text.replace(/&(#\d+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X'
        ? parseInt(body.slice(2), 16)
        : parseInt(body.slice(1), 10);
      // Lone surrogates and out-of-range values are not text; leave them literal.
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return whole;
      if (code >= 0xd800 && code <= 0xdfff) return whole;
      return String.fromCodePoint(code);
    }
    const named = NAMED_ENTITIES[body.toLowerCase()];
    return named === undefined ? whole : named;
  });
}

/**
 * Strip a fragment of inner tags to a plain-text label.
 *
 * Entities are decoded, because this produces the section headings the scorer
 * matches against. `Exp&eacute;rience` reached the matcher as
 * `exp eacute rience` and matched nothing, so a French CV was reported as
 * missing the Experience section it plainly has (#4261).
 */
function stripInline(fragment) {
  return collapse(decodeEntities(fragment.replace(/<[^>]+>/g, ' ')));
}

/**
 * Resolve one `font-family` declaration to the family names it actually asks
 * for, lowercased.
 *
 * A `var(--x)` reference is not a font name, so it must not be reported as a
 * "non-standard font" — but its fallback slot can hold one (`var(--x, Georgia)`),
 * and that name has to survive or a genuinely risky font would hide behind a
 * custom property. So the reference itself is dropped and everything it wrapped
 * is kept. The custom property's *definition* (`--font-family: "Liberation
 * Sans", …`) is scanned separately: the caller's pattern is unanchored, so it
 * matches the declaration and the real faces are still checked.
 * @param {string} declaration The text after `font-family:`, up to the `;`.
 * @returns {string[]} Lowercased family names, empty entries removed.
 */
function parseFontFamilies(declaration) {
  return declaration
    // `var(--name` plus the comma before its fallback; the orphaned `)` that
    // closed the reference is removed with the remaining punctuation below.
    // The name is "any run that is not a separator", not `[\w-]+`: a custom
    // property may be non-ASCII (`--字体`, `--police-caractères`) or carry a
    // CSS escape, and an ASCII-only class stops at the first such character —
    // leaving its tail behind to be reported as a font the CV never named.
    //
    // The separator set is CSS whitespace, spelled out rather than `\s`. The
    // two disagree on U+00A0: JavaScript calls it whitespace, CSS calls it an
    // ordinary identifier character (it is >= U+0080), so `\s` ended the name
    // early on `var(--font family)` and reported `family` as a font.
    .replace(/var\([ \t\n\f\r]*--(?:\\[\s\S]|[^ \t\n\f\r,()])*[ \t\n\f\r]*,?/gi, ' ')
    .split(',')
    // cssTrim, not `.trim()`, for the same JS-vs-CSS disagreement as above but
    // at the ends of the name: `.trim()` also strips U+00A0, so the quoted
    // family `" Arial"` — which is NOT Arial, and resolves to nothing —
    // became `arial`, matched ATS_SAFE_FONTS, and passed silently.
    .map(raw => cssTrim(raw.replace(/['"()]/g, '')).toLowerCase())
    .filter(Boolean);
}

/**
 * Trim CSS whitespace, and only CSS whitespace.
 *
 * `String.prototype.trim()` strips every Unicode space, which is wrong here:
 * CSS whitespace is just these five characters, and everything else it would
 * remove (U+00A0, U+2000-U+200A, U+3000, …) is an ordinary identifier
 * character that belongs to the family name.
 * @param {string} text
 * @returns {string}
 */
function cssTrim(text) {
  // Two scans from the ends. A `[ws]+$` regex retries from every start of a
  // long whitespace run, which is quadratic.
  let start = 0;
  let end = text.length;
  while (start < end && isCssSpaceCode(text.charCodeAt(start))) start++;
  while (end > start && isCssSpaceCode(text.charCodeAt(end - 1))) end--;
  return text.slice(start, end);
}

/**
 * A declaration value without a trailing `! important`, case-insensitive, with
 * any whitespace around the "!". One scan back from the end.
 * @param {string} value
 * @returns {string}
 */
function stripImportant(value) {
  let end = value.length;
  while (end > 0 && isCssSpaceCode(value.charCodeAt(end - 1))) end--;
  if (end < 9 || value.slice(end - 9, end).toLowerCase() !== 'important') return value;
  let bang = end - 9;
  while (bang > 0 && isCssSpaceCode(value.charCodeAt(bang - 1))) bang--;
  if (bang === 0 || value.charCodeAt(bang - 1) !== 0x21) return value;
  bang--;
  while (bang > 0 && isCssSpaceCode(value.charCodeAt(bang - 1))) bang--;
  return value.slice(0, bang);
}

/**
 * A font name made safe to print. Anything that renders as blank but is not a
 * plain space — every other Unicode space separator, plus control and format
 * characters — is shown as an escape, so a name flagged *because* of such a
 * character does not read as an ordinary one the reader cannot tell apart.
 * @param {string} name
 * @returns {string}
 */
function describeFontName(name) {
  return name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Zs}]/gu, ch => {
    if (ch === ' ') return ch;
    const code = ch.codePointAt(0);
    // `\uXXXX` is only unambiguous up to U+FFFF. Above it the escape runs to
    // five or six hex digits, and the reader has no way to tell where it ends:
    // U+E0001 printed bare is `1`, which reads as `` followed by a
    // literal "1", naming a different character than the one that was flagged.
    // The braced form is the spelling that terminates itself.
    return code > 0xffff
      ? `\\u{${code.toString(16)}}`
      : `\\u${code.toString(16).padStart(4, '0')}`;
  });
}

/**
 * Remove the regions an ATS text extractor never sees as content — `<script>`
 * and `<style>` bodies and HTML comments — while leaving element tags in place.
 * Used both for visible-text extraction and for link parsing, so a `mailto:`/
 * `tel:` hidden in a comment or script cannot masquerade as reachable contact
 * info.
 * @param {string} html
 * @returns {string}
 */
function stripCommentScriptRegions(html) {
  return stripMarkupRegions(html, false);
}

/**
 * Like stripCommentScriptRegions, and `<style>` elements go too.
 * @param {string} html
 * @returns {string}
 */
function stripNonContentRegions(html) {
  return stripMarkupRegions(html, true);
}

/**
 * @param {string} html
 * @param {boolean} dropStyle
 * @returns {string}
 */
function stripMarkupRegions(html, dropStyle) {
  const out = [];
  let cursor = 0;
  for (const ev of scanMarkup(html)) {
    if (ev.kind === 'comment' || ev.kind === 'junk' || (ev.kind === 'raw' && (ev.name === 'script' || dropStyle))) {
      out.push(html.slice(cursor, ev.start), ' ');
      cursor = ev.end;
    }
  }
  out.push(html.slice(cursor));
  return out.join('');
}

const isTagSpace = c => c === 9 || c === 10 || c === 12 || c === 13 || c === 32;
const COMMENT_END = /--!?>/g;
// Elements whose content the tokenizer reads as plain text (RCDATA / RAWTEXT),
// so a "<" inside is not markup. `plaintext` never ends.
const TEXT_MODE_CLOSE = new Map();
function textModeClose(name) {
  let re = TEXT_MODE_CLOSE.get(name);
  if (!re) {
    re = new RegExp('</' + name + '(?=[\\t\\n\\f\\r />])', 'gi');
    TEXT_MODE_CLOSE.set(name, re);
  }
  return re;
}
const TEXT_MODE_ELEMENTS = new Set(['title', 'textarea', 'xmp', 'iframe', 'noembed', 'noframes', 'plaintext']);

/**
 * Read one tag the way the HTML tokenizer does, from just after its name.
 * Returns the index past the closing `>` and whether the tag is self-closing
 * (`/>` outside any attribute value), or end -1 when the input ends inside the
 * tag. A quote opens a value only straight after `=`; a `/` inside an unquoted
 * value is part of the value; whitespace is the five ASCII characters.
 * @param {string} html
 * @param {number} from
 * @returns {{end:number, selfClosing:boolean}}
 */
function scanTag(html, from) {
  const n = html.length;
  const BEFORE_NAME = 0, NAME = 1, AFTER_NAME = 2, BEFORE_VALUE = 3, DQ = 4, SQ = 5, UQ = 6, AFTER_Q = 7, SELF = 8;
  let st = BEFORE_NAME;
  for (let j = from; j < n; j++) {
    const c = html.charCodeAt(j);
    switch (st) {
      case BEFORE_NAME:
        if (isTagSpace(c)) break;
        if (c === 47) st = SELF;
        else if (c === 62) return { end: j + 1, selfClosing: false };
        else st = NAME;
        break;
      case NAME:
        if (isTagSpace(c)) st = AFTER_NAME;
        else if (c === 47) st = SELF;
        else if (c === 62) return { end: j + 1, selfClosing: false };
        else if (c === 61) st = BEFORE_VALUE;
        break;
      case AFTER_NAME:
        if (isTagSpace(c)) break;
        if (c === 47) st = SELF;
        else if (c === 61) st = BEFORE_VALUE;
        else if (c === 62) return { end: j + 1, selfClosing: false };
        else st = NAME;
        break;
      case BEFORE_VALUE:
        if (isTagSpace(c)) break;
        if (c === 34) st = DQ;
        else if (c === 39) st = SQ;
        else if (c === 62) return { end: j + 1, selfClosing: false };
        else st = UQ;
        break;
      case DQ:
        if (c === 34) st = AFTER_Q;
        break;
      case SQ:
        if (c === 39) st = AFTER_Q;
        break;
      case UQ:
        if (isTagSpace(c)) st = BEFORE_NAME;
        else if (c === 62) return { end: j + 1, selfClosing: false };
        break;
      case AFTER_Q:
        if (isTagSpace(c)) st = BEFORE_NAME;
        else if (c === 47) st = SELF;
        else if (c === 62) return { end: j + 1, selfClosing: false };
        else { st = BEFORE_NAME; j--; }
        break;
      default: // SELF: "/" seen
        if (c === 62) return { end: j + 1, selfClosing: true };
        st = BEFORE_NAME;
        j--;
    }
  }
  return { end: -1, selfClosing: false };
}

// Start tags that leave SVG/MathML content (HTML parsing: "in foreign content").
const FOREIGN_BREAKOUT = new Set([
  'b', 'big', 'blockquote', 'body', 'br', 'center', 'code', 'dd', 'div', 'dl', 'dt', 'em', 'embed',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'head', 'hr', 'i', 'img', 'li', 'listing', 'menu', 'meta',
  'nobr', 'ol', 'p', 'pre', 'ruby', 's', 'small', 'span', 'strong', 'strike', 'sub', 'sup', 'table',
  'tt', 'u', 'ul', 'var',
]);
const hasFontBreakoutAttribute = tag => ['color', 'face', 'size'].some(a => tagAttributes(tag).has(a));
const SVG_INTEGRATION = new Set(['foreignobject', 'desc', 'title']);
const MATH_TEXT_INTEGRATION = new Set(['mi', 'mo', 'mn', 'ms', 'mtext']);

/**
 * The attributes of one start tag, read the way the tokenizer reads them: a name
 * runs to whitespace, "/", ">" or "=", the value is quoted or bare, and the
 * first of two equal names wins. Text inside another attribute's quoted value is
 * never an attribute. One forward pass over the tag.
 * @param {string} tag the tag source, `<name ...>`
 * @returns {Map<string,string>} lowercased name to raw value
 */
function tagAttributes(tag) {
  const attrs = new Map();
  const n = tag.length;
  let i = 1;
  while (i < n && !isTagSpace(tag.charCodeAt(i)) && tag[i] !== '/' && tag[i] !== '>') i++;
  while (i < n) {
    while (i < n && (isTagSpace(tag.charCodeAt(i)) || tag[i] === '/')) i++;
    if (i >= n || tag[i] === '>') break;
    const nameStart = i++;
    while (i < n) {
      const c = tag.charCodeAt(i);
      if (isTagSpace(c) || c === 47 || c === 62 || c === 61) break;
      i++;
    }
    const name = tag.slice(nameStart, i).toLowerCase();
    let j = i;
    while (j < n && isTagSpace(tag.charCodeAt(j))) j++;
    let value = '';
    if (tag[j] === '=') {
      j++;
      while (j < n && isTagSpace(tag.charCodeAt(j))) j++;
      const quote = tag[j];
      if (quote === '"' || quote === "'") {
        const close = tag.indexOf(quote, j + 1);
        value = tag.slice(j + 1, close === -1 ? n : close);
        i = close === -1 ? n : close + 1;
      } else {
        let e = j;
        while (e < n && !isTagSpace(tag.charCodeAt(e)) && tag[e] !== '>') e++;
        value = tag.slice(j, e);
        i = e;
      }
    }
    if (!attrs.has(name)) attrs.set(name, value);
  }
  return attrs;
}

/**
 * End of a `<script>` element's content: the index of its closing tag's `<`,
 * or -1. Follows the tokenizer's script-data escape states, so a `</script>`
 * inside `<!-- <script> ... </script> -->` does not end the element.
 * @param {string} html
 * @param {number} from
 * @param {{dash:number}} cache next "-->" seen so far, shared by every script in
 *   one scan (-2 not looked up, -1 none), so a failed search is never repeated
 * @returns {number}
 */
function scriptEnd(html, from, cache) {
  const n = html.length;
  let state = 0; // 0 data, 1 escaped, 2 double escaped
  let i = from;
  let lt = html.indexOf('<', i);
  while (i < n) {
    if (lt !== -1 && lt < i) lt = html.indexOf('<', i);
    // "-->" only matters inside an escape, so it is looked up only then.
    let dash = -1;
    if (state !== 0) {
      if (cache.dash !== -1 && cache.dash < i) cache.dash = html.indexOf('-->', i);
      dash = cache.dash;
    }
    // In the tokenizer only "-->" leaves the escaped states (script data escaped
    // dash dash state); "--!>" closes a comment, not script text.
    if (dash !== -1 && (lt === -1 || dash < lt)) {
      state = 0;
      i = dash + 3;
      continue;
    }
    if (lt === -1) return -1;
    if (html.startsWith('<!--', lt)) {
      if (state === 0) state = 1;
      i = lt + 2; // the dashes may also start a "-->"
    } else if (matchesTagWord(html, lt + 1, 'script')) {
      if (state === 1) state = 2;
      i = lt + 7;
    } else if (html[lt + 1] === '/' && matchesTagWord(html, lt + 2, 'script')) {
      if (state !== 2) return lt;
      state = 1;
      i = lt + 8;
    } else {
      i = lt + 1;
    }
  }
  return -1;
}

/**
 * Whether `word` (any case) sits at `at` and is followed by whitespace, "/" or ">".
 * @param {string} html
 * @param {number} at
 * @param {string} word
 * @returns {boolean}
 */
function matchesTagWord(html, at, word) {
  if (html.slice(at, at + word.length).toLowerCase() !== word) return false;
  const c = html.charCodeAt(at + word.length);
  return isTagSpace(c) || c === 47 || c === 62;
}

// HTML elements the parser treats as "special": an end tag for another element
// does not pass through them, and they bound a search for its start tag.
const HTML_SPECIAL = new Set([
  'address', 'applet', 'area', 'article', 'aside', 'base', 'basefont', 'bgsound', 'blockquote', 'body', 'br',
  'button', 'caption', 'center', 'col', 'colgroup', 'dd', 'details', 'dir', 'div', 'dl', 'dt', 'embed',
  'fieldset', 'figcaption', 'figure', 'footer', 'form', 'frame', 'frameset', 'h1', 'h2', 'h3', 'h4', 'h5',
  'h6', 'head', 'header', 'hgroup', 'hr', 'html', 'iframe', 'img', 'input', 'keygen', 'li', 'link', 'listing',
  'main', 'marquee', 'menu', 'meta', 'nav', 'noembed', 'noframes', 'noscript', 'object', 'ol', 'p', 'param',
  'plaintext', 'pre', 'script', 'search', 'section', 'select', 'source', 'style', 'summary', 'table', 'tbody',
  'td', 'template', 'textarea', 'tfoot', 'th', 'thead', 'title', 'tr', 'track', 'ul', 'wbr', 'xmp',
]);
const HTML_VOID = new Set([
  'area', 'base', 'basefont', 'bgsound', 'br', 'col', 'embed', 'frame', 'hr', 'img', 'input', 'keygen', 'link',
  'meta', 'param', 'source', 'track', 'wbr',
]);

/**
 * The open elements that matter to the tokenizer: SVG and MathML elements, and
 * the HTML elements inside their integration points. Entries are `{name, ns,
 * integration, barrier}` where `barrier` marks an element an HTML end tag cannot
 * pass (an HTML special element, or any foreign one). Names are indexed so an
 * end tag that matches nothing costs one lookup, and every push and pop is O(1),
 * so a run of unmatched or ignored end tags stays linear.
 */
class OpenForeign {
  constructor() {
    this.items = [];
    this.byName = new Map(); // name -> indexes into items, innermost last
    this.barriers = [];      // indexes of barrier entries
    this.foreign = [];       // indexes of SVG/MathML entries
    this.htmlEntries = [];   // indexes of HTML entries
  }

  get size() { return this.items.length; }

  get top() { return this.items[this.items.length - 1]; }

  /** The tokenizer's "adjusted current node is a foreign element": CDATA is a section. */
  get inForeignElement() { return this.size > 0 && this.top.ns !== 'html'; }

  /** Foreign content rules apply: the innermost element is foreign and not an integration point. */
  get inForeignContent() { return this.size > 0 && this.top.ns !== 'html' && !this.top.integration; }

  push(name, ns, integration = false) {
    const barrier = ns !== 'html' || HTML_SPECIAL.has(name);
    const at = this.items.length;
    this.items.push({ name, ns, integration, barrier });
    let list = this.byName.get(name);
    if (!list) this.byName.set(name, list = []);
    list.push(at);
    if (barrier) this.barriers.push(at);
    (ns === 'html' ? this.htmlEntries : this.foreign).push(at);
  }

  truncate(length) {
    while (this.items.length > length) {
      const at = this.items.length - 1;
      const item = this.items.pop();
      this.byName.get(item.name).pop();
      if (item.barrier) this.barriers.pop();
      (item.ns === 'html' ? this.htmlEntries : this.foreign).pop();
    }
  }

  /** Foreign content ends at a breakout tag: pop to an integration point or an HTML element. */
  leaveForeign() {
    while (this.size > 0 && this.top.ns !== 'html' && !this.top.integration) this.truncate(this.size - 1);
  }

  /** A start tag that ends an open paragraph, list item or definition, as the HTML parser does. */
  implyEnd(name) {
    const top = this.top;
    if (!top || top.ns !== 'html') return;
    if ((top.name === 'p' && P_CLOSERS.has(name))
      || (name === 'li' && top.name === 'li')
      || ((name === 'dd' || name === 'dt') && (top.name === 'dd' || top.name === 'dt'))) {
      this.truncate(this.size - 1);
    }
  }

  /**
   * An end tag. With a foreign element innermost, the nearest open element of
   * that name closes, integration points included (`<svg><foreignObject></svg>`
   * closes both), until an HTML element is reached. With an HTML element
   * innermost, the HTML rules apply: the search stops at an integration point,
   * and a non-special name also stops at a special element, so `</svg>` inside
   * `<foreignObject><div>` is ignored, and so is `</foreignObject>` around it.
   */
  close(name) {
    const list = this.byName.get(name);
    if (!list || list.length === 0) return;
    const at = list[list.length - 1];
    const lastHtml = this.htmlEntries.length ? this.htmlEntries[this.htmlEntries.length - 1] : -1;
    if (this.top.ns !== 'html') {
      if (lastHtml < at) this.truncate(at);
      return;
    }
    const lastForeign = this.foreign.length ? this.foreign[this.foreign.length - 1] : -1;
    if (at < lastForeign || this.items[at].ns !== 'html') return;
    if (!HTML_SPECIAL.has(name)) {
      const lastBarrier = this.barriers.length ? this.barriers[this.barriers.length - 1] : -1;
      if (lastBarrier > at) return;
    }
    this.truncate(at);
  }
}

/**
 * One linear pass over the markup, following the HTML tokenizer. Yields:
 * - `comment`: `<!-- -->`, including `<!-->`, `<!--->` and `--!>` endings;
 * - `decl`: a bogus comment or declaration (`<!DOCTYPE ...>`, `<!x>`, `<?xml?>`,
 *   `</>`, `</ x>`, CDATA outside SVG/MathML), which ends at the first ">", or
 *   at the end of the input when there is none; CDATA inside SVG/MathML runs
 *   to "]]>";
 * - `tag`: an ordinary start or end tag (quoted values never end it);
 * - `raw`: a whole `<script>` or `<style>` element, body included;
 * - `junk`: a tag the input ends inside, which the browser drops.
 * `<title>`, `<textarea>`, `<xmp>`, `<iframe>`, `<noembed>` and `<noframes>`
 * contents are plain text. A "<" before anything else is text. Each position is
 * read once, so every unfinished form costs the length of the input once.
 * @param {string} html
 * @returns {Generator<{kind:'comment'|'decl'|'tag'|'raw'|'junk', start:number, end:number, name?:string, close?:boolean, selfClosing?:boolean, bodyStart?:number, bodyEnd?:number, closed?:boolean}>}
 */
function* scanMarkup(html) {
  const n = html.length;
  const scriptCache = { dash: -2 };
  // Raw text, RCDATA and the self-closing flag are HTML rules. They apply when
  // there is no foreign element open, or the innermost one is an integration
  // point (SVG foreignObject/desc/title, MathML mi/mo/mn/ms/mtext and an
  // annotation-xml carrying HTML), whose children are HTML again.
  const open = new OpenForeign();
  let i = 0;
  while (i < n) {
    const idx = html.indexOf('<', i);
    if (idx === -1) return;
    const next = html[idx + 1];
    if (html.startsWith('<!--', idx)) {
      let end;
      if (html[idx + 4] === '>') end = idx + 5;
      else if (html.startsWith('->', idx + 4)) end = idx + 6;
      else {
        COMMENT_END.lastIndex = idx + 4;
        const m = COMMENT_END.exec(html);
        end = m ? m.index + m[0].length : n;
      }
      yield { kind: 'comment', start: idx, end };
      i = end;
      continue;
    }
    const close = next === '/';
    if (next === '!' || next === '?' || (close && html[idx + 2] !== undefined && !/[a-zA-Z]/.test(html[idx + 2]))) {
      let end;
      if (close && html[idx + 2] === '>') {
        end = idx + 3;
      } else if (open.inForeignElement && html.startsWith('<![CDATA[', idx)) {
        const cdataEnd = html.indexOf(']]>', idx + 9);
        end = cdataEnd === -1 ? n : cdataEnd + 3;
      } else {
        const gt = html.indexOf('>', idx + 2);
        end = gt === -1 ? n : gt + 1;
      }
      yield { kind: 'decl', start: idx, end };
      i = end;
      continue;
    }
    const nameStart = idx + (close ? 2 : 1);
    const first = html.charCodeAt(nameStart) | 32;
    if (!(first >= 97 && first <= 122)) { i = idx + 1; continue; }
    let nameEnd = nameStart + 1;
    while (nameEnd < n && !isTagSpace(html.charCodeAt(nameEnd)) && html[nameEnd] !== '/' && html[nameEnd] !== '>') nameEnd++;
    const name = html.slice(nameStart, nameEnd).toLowerCase();
    const { end, selfClosing } = scanTag(html, nameEnd);
    if (end === -1) {
      yield { kind: 'junk', start: idx, end: n };
      return;
    }
    // HTML start tags that end foreign content and are read as HTML again.
    if (open.inForeignContent && (close ? name === 'br' || name === 'p'
      : FOREIGN_BREAKOUT.has(name) || (name === 'font' && hasFontBreakoutAttribute(html.slice(idx, end))))) {
      open.leaveForeign();
    }
    const foreign = open.inForeignContent;
    if (!close && (name === 'style' || name === 'script') && !(foreign && selfClosing)) {
      let bodyEnd;
      if (name === 'script') {
        bodyEnd = scriptEnd(html, end, scriptCache);
      } else {
        const re = /<\/style(?=[\t\n\f\r />])/gi;
        re.lastIndex = end;
        const m = re.exec(html);
        bodyEnd = m ? m.index : -1;
      }
      if (bodyEnd === -1) {
        yield { kind: 'raw', name, start: idx, bodyStart: end, bodyEnd: n, end: n, closed: false };
        return;
      }
      const closeTag = scanTag(html, bodyEnd + 2 + name.length);
      const rawEnd = closeTag.end === -1 ? n : closeTag.end;
      yield { kind: 'raw', name, start: idx, bodyStart: end, bodyEnd, end: rawEnd, closed: true };
      i = rawEnd;
      continue;
    }
    if (close) {
      open.close(name);
    } else if (name === 'svg' || name === 'math') {
      if (!selfClosing) open.push(name, name);
    } else if (foreign) {
      if (!selfClosing) {
        const ns = open.top.ns;
        let integration = ns === 'svg' ? SVG_INTEGRATION.has(name) : MATH_TEXT_INTEGRATION.has(name);
        if (ns === 'math' && name === 'annotation-xml') {
          const encoding = (tagAttributes(html.slice(idx, end)).get('encoding') ?? '').toLowerCase();
          integration = encoding === 'text/html' || encoding === 'application/xhtml+xml';
        }
        open.push(name, ns, integration);
      }
    } else if (open.size > 0) {
      // HTML inside an integration point: tracked so an end tag cannot pass it.
      // The self-closing flag is ignored in HTML, so only void elements stay closed.
      open.implyEnd(name);
      if (!HTML_VOID.has(name)) open.push(name, 'html');
    }
    yield { kind: 'tag', start: idx, end, name, close, selfClosing };
    i = end;
    // The self-closing flag only counts in foreign content: `<title/>` and
    // `<textarea/>` in HTML still open their text mode.
    if (!close && !foreign && TEXT_MODE_ELEMENTS.has(name)) {
      if (name === 'plaintext') return;
      const re = textModeClose(name);
      re.lastIndex = end;
      const m = re.exec(html);
      if (!m) return; // the rest is text
      i = m.index;
    }
  }
}

/**
 * Decode text fragments once, keeping only rendered block boundaries as newlines.
 * @param {string} html
 * @returns {string}
 */
function visibleTextWithBreaks(html) {
  const out = [];
  let cursor = 0;
  const fragment = end => decodeEntities(html.slice(cursor, end)).replace(/[\r\n]/g, ' ');
  for (const ev of scanMarkup(html)) {
    if (ev.kind === 'comment') continue;
    const boundary = /^(?:br|p|div|li|h[1-6]|section|header|footer|tr|address)$/.test(ev.name);
    out.push(fragment(ev.start), boundary ? '\n' : ' ');
    cursor = ev.end;
  }
  out.push(fragment(html.length));
  return out.join('');
}

/**
 * Extract the human-visible text of the CV: drop script/style/comments, unwrap
 * tags, decode the handful of entities that appear in these documents, collapse
 * whitespace. This is what an ATS text extractor is (roughly) left with.
 * @param {string} html
 * @returns {string}
 */
function extractVisibleText(html) {
  // decodeEntities is one pass, so "&amp;lt;" stays the text "&lt;". All of them
  // matter here: build-cv-html writes every apostrophe as &#39;, so a keyword
  // like "Master's degree" read as missing from a CV that says it.
  return collapse(visibleTextWithBreaks(stripNonContentRegions(html)));
}

/**
 * Text volume in units comparable across scripts: plain character count, with
 * each CJK/Hangul character weighted by CJK_CHAR_WEIGHT. Used for the two
 * "is there real text here?" thresholds, never for anything user-facing that
 * claims to be a literal character count.
 *
 * @param {string} text
 * @returns {number}
 */
function weightedTextLength(text) {
  const cjk = (text.match(CJK_CHAR_RE) || []).length;
  return text.length + cjk * (CJK_CHAR_WEIGHT - 1);
}

/**
 * Whether `text` contains something that looks like a real phone number: a
 * bounded phone-shaped run carrying at least PHONE_MIN_DIGITS digits. Only the
 * first PHONE_MAX_CANDIDATES runs are inspected, so pathological digit-heavy
 * input can't blow up. Short numeric spans such as the date range "2019 - 2024"
 * (8 digits) are rejected.
 * @param {string} text
 * @returns {boolean}
 */
function hasPhoneNumber(text) {
  const candidates = text.match(PHONE_CANDIDATE_RE);
  if (!candidates) return false;
  for (const candidate of candidates.slice(0, PHONE_MAX_CANDIDATES)) {
    if ((candidate.match(/\d/g) || []).length >= PHONE_MIN_DIGITS) return true;
  }
  return false;
}

// Updates can preserve an older ats-payload.mjs independently. Keep the stricter
// free-text grammar local and check shared date forms against countDateRanges in tests.
const OPEN_END = 'present|current|now|ongoing|date';
const DATE_SEPARATOR = '\\s*(?:[-–—]{1,2}|\\bto\\b|\\buntil\\b|\\bthrough\\b)\\s*';
const CV_MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?'
  + '|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const CV_DATE = '(?:' + CV_MONTH + "\\.? *(?:, *)?(?:\\d{4}|['’]\\d{2})"
  + '|(?:0?[1-9]|1[0-2]) *[/.] *\\d{4}'
  + '|\\d{4}(?:-(?:0[1-9]|1[0-2]))?)';
const CV_DATE_RANGE_RE = new RegExp(
  // A country calling code can precede a subscriber number shaped like two years.
  '(?<!\\+\\d{1,3} )(?<![\\w./-])(' + CV_DATE + ')' + DATE_SEPARATOR
    + '(' + CV_DATE + '|' + OPEN_END + ')(?!\\w|[./-]\\d)', 'gi',
);

function dateRangeFormats(text) {
  const formats = new Set();
  let count = 0;
  for (const [, start, end] of text.matchAll(CV_DATE_RANGE_RE)) {
    count++;
    for (const point of [start, end]) {
      if (!/\d/.test(point)) continue; // Open end, such as Present.
      if (/^[a-z]/i.test(point)) formats.add(/['’]/.test(point) ? "Mon 'YY" : 'Mon YYYY');
      else if (point.includes('-')) formats.add('YYYY-MM');
      else if (/[/.]/.test(point)) formats.add('MM/YYYY');
      else formats.add('YYYY');
    }
  }
  return count >= 2 ? [...formats] : [];
}

function hasContactGlyph(line) {
  // Limit this to pictograms. Script characters and Unicode punctuation are valid CV text.
  if (!/[☎☏📞📱📲✆✉📧📨📩📬📍🌐🔗]/u.test(line)) return false;
  // A numeric date range beside a location pin can look like a phone number.
  return EMAIL_RE.test(line) || hasPhoneNumber(collapse(line).replace(CV_DATE_RANGE_RE, ' '));
}

/**
 * Parse actual `<a href>` targets (both quote forms), ignoring script/style/
 * comment regions, and report whether a reachable `mailto:`/`tel:` link exists.
 * This is the fallback for contact info whose visible text isn't the address
 * itself (e.g. `<a href="mailto:…">Email me</a>`), without letting raw-HTML
 * noise satisfy the check.
 * @param {string} html
 * @returns {{email:boolean, phone:boolean}}
 */
function linkContacts(html) {
  let email = false, phone = false;
  for (const ev of scanMarkup(html)) {
    if (ev.kind !== 'tag' || ev.close) continue;
    const raw = tagAttributes(html.slice(ev.start, ev.end)).get('href');
    if (raw === undefined) continue;
    const href = raw.trim();
    if (/^mailto:.+@.+/i.test(href)) email = true;
    else if (/^tel:.*\d/i.test(href)) phone = true;
  }
  return { email, phone };
}

/**
 * Whether a CSS declaration blob asks for two or more columns, via either
 * `column-count: N` (N >= 2, any number of digits) or the `columns` shorthand
 * (a bare integer token >= 2). Values carrying a unit like `11px` are column
 * widths, not counts, so they are deliberately not treated as multi-column.
 * @param {string} blob
 * @returns {boolean}
 */
function parseCssDeclaration(decl) {
  const colon = decl.indexOf(':');
  if (colon === -1) return null;
  const prop = cssTrim(decl.slice(0, colon)).toLowerCase();
  if (!prop) return null;
  const rawVal = cssTrim(decl.slice(colon + 1));
  const val = stripImportant(rawVal);
  return { prop, val };
}

function isMultiColumnDecl({ prop, val }) {
  if (prop === 'column-count') {
    const clean = cssTrim(val);
    return /^\d+$/.test(clean) && Number(clean) >= 2;
  }
  if (prop === 'columns') {
    for (const token of cssTrim(val).split(/[ \t\n\f\r]+/)) {
      if (/^\d+$/.test(token) && Number(token) >= 2) return true;
    }
  }
  return false;
}

function hasMultiColumn(blob, blocks = false) {
  for (const raw of cssDeclarations(blob, { blocks })) {
    const parsed = parseCssDeclaration(raw);
    if (parsed && isMultiColumnDecl(parsed)) return true;
  }
  return false;
}

/**
 * Concatenated text of every `<style>` block.
 * @param {string} html
 * @returns {string}
 */
/**
 * The markup with every `<style>` element's contents removed.
 * @param {string} html
 * @returns {string}
 */
function stripStyleBodies(html) {
  let out = '';
  let cursor = 0;
  for (const blk of scanStyleBlocks(html)) {
    out += html.slice(cursor, blk.bodyStart) + html.slice(blk.bodyEnd, blk.end);
    cursor = blk.end;
  }
  return out + html.slice(cursor);
}

/**
 * Locate each real `<style>` element. Walks the markup tag by tag, so a
 * `<style>` or `</style>` written inside a quoted attribute value or a comment
 * is skipped instead of being taken as a stylesheet boundary.
 * @param {string} html
 * @returns {{bodyStart:number, bodyEnd:number, end:number}[]}
 */
function scanStyleBlocks(html) {
  const blocks = [];
  for (const ev of scanMarkup(html)) {
    if (ev.kind === 'raw' && ev.name === 'style' && ev.closed) {
      blocks.push({ bodyStart: ev.bodyStart, bodyEnd: ev.bodyEnd, end: ev.end });
    }
  }
  return blocks;
}

function extractStyleText(html) {
  return extractStyleBodies(html).join('\n');
}

/**
 * Each `<style>` body on its own, so an unfinished comment in one stylesheet
 * cannot swallow the next one.
 * @param {string} html
 * @returns {string[]}
 */
function extractStyleBodies(html) {
  return scanStyleBlocks(html).map(blk => html.slice(blk.bodyStart, blk.bodyEnd));
}

/**
 * Every inline `style="…"` / `style='…'` attribute value. Both quote forms are
 * accepted so hidden-text and keyword-stuffing detection cannot be bypassed by
 * switching quote styles.
 * @param {string} html
 * @returns {string[]}
 */
function extractInlineStyles(html) {
  const styles = [];
  for (const ev of scanMarkup(html)) {
    if (ev.kind !== 'tag' || ev.close) continue;
    const style = tagAttributes(html.slice(ev.start, ev.end)).get('style');
    if (style !== undefined) styles.push(style);
  }
  return styles;
}

// UTF-16 code units for the punctuation `cssDeclarations` reacts to.
const BACKSLASH = 0x5c;
const SLASH = 0x2f;
const STAR = 0x2a;
const SEMICOLON = 0x3b;
const DOUBLE_QUOTE = 0x22;
const SINGLE_QUOTE = 0x27;
const LPAREN = 0x28;
const RPAREN = 0x29;
const LBRACKET = 0x5b;
const RBRACKET = 0x5d;
const LBRACE = 0x7b;
const RBRACE = 0x7d;
const LF = 0x0a;
const CR = 0x0d;
const FF = 0x0c;
// Lowercase ASCII letters, for the `| 32` case fold that finds `url`.
const LOWER_U = 0x75;
const LOWER_R = 0x72;
const LOWER_L = 0x6c;
// CSS whitespace is five characters, not `\s`: U+00A0 is whitespace to
// JavaScript and an ordinary character to CSS.
const isCssSpaceCode = c => c === 0x20 || c === 0x09 || c === LF || c === CR || c === FF;
// What may not immediately precede `url` for it to name the function: a
// character that would make it part of a longer identifier.
const CUSTOM_PROPERTY_HEAD = /^[ \t\n\f\r]*--[^\s:;{}()]*[ \t\n\f\r]*:/;
const URL_TAIL_BREAK = /[\w\u0080-\uffff-]/;

/**
 * Split an inline style into its declarations the way a browser reads them. A
 * `;` ends a declaration only outside a quoted string, a comment, and any open
 * parentheses, brackets or braces. A backslash escapes the next character (CRLF
 * counts as one), a comment counts as whitespace, and a raw newline ends a
 * string early, as CSS does with a bad string. The body of an unquoted `url(` is
 * raw text up to the first unescaped `)`, so a quote inside it opens nothing.
 * One forward pass, so it stays linear on any input, including an unterminated
 * string, comment, block or url.
 * @param {string} style
 * @returns {string[]}
 */
/**
 * Whether every comma-separated selector in a rule prelude ends in an unescaped
 * `:empty` pseudo-class. Such a rule can only match an element with no content,
 * so its `display:none` / `visibility:hidden` / `font-size:0` declarations cannot
 * hide text (for example the shipped template's `.cv-consent:empty { display: none; }`).
 * Commas inside quoted strings, parentheses or brackets do not split selectors,
 * and an escaped colon (e.g. `.kw\\:empty`) is part of an identifier, not `:empty`.
 * @param {string} selectorList
 * @returns {boolean}
 */
function isEmptyOnlySelectorList(selectorList) {
  const selectors = [];
  const n = selectorList.length;
  let start = 0;
  let quote = 0;
  let depth = 0;
  for (let i = 0; i < n; i++) {
    const c = selectorList.charCodeAt(i);
    if (c === BACKSLASH && i + 1 < n) {
      i += selectorList.charCodeAt(i + 1) === CR && selectorList.charCodeAt(i + 2) === LF ? 2 : 1;
      continue;
    }
    if (quote) {
      if (c === quote || c === LF || c === CR || c === FF) quote = 0;
      continue;
    }
    if (c === DOUBLE_QUOTE || c === SINGLE_QUOTE) quote = c;
    else if (c === LPAREN || c === LBRACKET) depth++;
    else if ((c === RPAREN || c === RBRACKET) && depth > 0) depth--;
    else if (c === 44 /* ',' */ && depth === 0) {
      selectors.push(selectorList.slice(start, i));
      start = i + 1;
    }
  }
  selectors.push(selectorList.slice(start));
  if (selectors.length === 0) return false;
  return selectors.every(raw => {
    const sel = cssTrim(raw);
    if (!/:empty$/i.test(sel)) return false;
    const colonIdx = sel.length - 6;
    let slashes = 0;
    for (let k = colonIdx - 1; k >= 0 && sel.charCodeAt(k) === BACKSLASH; k--) slashes++;
    return (slashes & 1) === 0;
  });
}

function cssDeclarations(style, { blocks = false, skipEmptyRules = false } = {}) {
  const declarations = [];
  // Characters are compared as UTF-16 code units, not as one-character strings.
  // `style[i]` allocates a fresh string per position; on the 400,000-character
  // run the self-test uses, comparing strings and the `current += c` that
  // followed each one were the bulk of the check's cost (38% of the audit in
  // the loop, 29% in GC, before this rewrite).
  const n = style.length;
  // Open `(`/`[`/`{` as a depth-indexed stack of the code unit that closes each
  // one. `Array#push`/`#pop` on this input cost 22 ms of the audit's 33 ms even
  // though the stack only ever grows, so it is a preallocated buffer with an
  // integer depth instead. Nothing can nest deeper than the string is long.
  const closers = new Uint8Array(n + 1);
  let depth = 0;
  // The declaration being read is a run of characters copied verbatim. It ends
  // only where something must be substituted: a `;` that closes a declaration,
  // or a comment, which collapses to one space. So the scan keeps `start` and
  // pushes slices instead of appending per character. `parts` stays null until
  // the first substitution, and the common no-substitution case is one slice.
  let start = 0;
  let parts = null;
  let quote = 0;
  let customValue = false;
  const emptyBlockStack = [];
  const isEmptyDisplayNone = (decl) => {
    const parsed = parseCssDeclaration(decl);
    return parsed !== null && parsed.prop === 'display' && /^none$/i.test(cssTrim(parsed.val));
  };
  for (let i = 0; i < n; i++) {
    const c = style.charCodeAt(i);
    if (c === BACKSLASH && i + 1 < n) {
      i += style.charCodeAt(i + 1) === CR && style.charCodeAt(i + 2) === LF ? 2 : 1;
      continue;
    }
    if (quote) {
      if (c === quote || c === LF || c === CR || c === FF) quote = 0;
      continue;
    }
    if (c === SLASH && style.charCodeAt(i + 1) === STAR) {
      const end = style.indexOf('*/', i + 2);
      parts ??= [];
      if (i > start) parts.push(style.slice(start, i));
      parts.push(' ');
      i = end === -1 ? n : end + 1;
      start = i + 1;
      continue;
    }
    // A `{` that follows `--name:` belongs to that custom property's value, not
    // to a rule: its block and the declarations inside it stay in one
    // declaration. Decided once per declaration, since `start` does not move
    // while the value runs.
    if (blocks && c === LBRACE && depth === 0 && !customValue) {
      const head = parts === null ? style.slice(start, i) : parts.join('') + style.slice(start, i);
      if (CUSTOM_PROPERTY_HEAD.test(head)) customValue = true;
      else {
        if (skipEmptyRules) emptyBlockStack.push(isEmptyOnlySelectorList(head));
        parts = null;
        start = i + 1;
        continue;
      }
    }
    if ((c === SEMICOLON || (blocks && c === RBRACE)) && depth === 0) {
      let decl;
      if (parts === null) {
        decl = style.slice(start, i);
      } else {
        if (i > start) parts.push(style.slice(start, i));
        decl = parts.join('');
        parts = null;
      }
      const inEmptyBlock = skipEmptyRules && emptyBlockStack.length > 0 && emptyBlockStack[emptyBlockStack.length - 1];
      if (!inEmptyBlock || !isEmptyDisplayNone(decl)) {
        declarations.push(decl);
      }
      if (blocks && c === RBRACE && skipEmptyRules && emptyBlockStack.length > 0) {
        emptyBlockStack.pop();
      }
      start = i + 1;
      customValue = false;
      continue;
    }
    // A `(` opening an unquoted `url(`. The three letters before it are
    // compared directly, with `| 32` folding ASCII case: the regex this
    // replaces allocated a four-character slice and entered the regex engine
    // for every open paren, which is the other half of the paren check's cost.
    if (
      c === LPAREN && i >= 3
      && (style.charCodeAt(i - 1) | 32) === LOWER_L
      && (style.charCodeAt(i - 2) | 32) === LOWER_R
      && (style.charCodeAt(i - 3) | 32) === LOWER_U
      && (i - 4 < 0 || !URL_TAIL_BREAK.test(style[i - 4]))
    ) {
      let bodyStart = i + 1;
      while (bodyStart < n && isCssSpaceCode(style.charCodeAt(bodyStart))) bodyStart++;
      const bodyFirst = style.charCodeAt(bodyStart);
      if (bodyFirst !== DOUBLE_QUOTE && bodyFirst !== SINGLE_QUOTE) {
        let end = i + 1;
        while (end < n && style.charCodeAt(end) !== RPAREN) {
          end += style.charCodeAt(end) === BACKSLASH ? 2 : 1;
        }
        // The body is copied through as it stands, so `start` stays where it is
        // and the run simply skips past it.
        i = Math.min(end, n - 1);
        continue;
      }
    }
    if (c === DOUBLE_QUOTE || c === SINGLE_QUOTE) quote = c;
    else if (c === LPAREN) closers[depth++] = RPAREN;
    else if (c === LBRACKET) closers[depth++] = RBRACKET;
    else if (c === LBRACE) closers[depth++] = RBRACE;
    else if (depth > 0 && c === closers[depth - 1]) depth--;
  }
  {
    let decl;
    if (parts === null) {
      decl = style.slice(start);
    } else {
      if (n > start) parts.push(style.slice(start));
      decl = parts.join('');
    }
    const inEmptyBlock = skipEmptyRules && emptyBlockStack.length > 0 && emptyBlockStack[emptyBlockStack.length - 1];
    if (!inEmptyBlock || !isEmptyDisplayNone(decl)) {
      declarations.push(decl);
    }
  }
  return declarations;
}

/**
 * Candidate section headings: the template's `.section-title` divs plus any
 * generic <h1>–<h6>. Lowercased so downstream matching is case-insensitive.
 * @param {string} html
 * @returns {string[]}
 */
// Tags that end an open <p> without an explicit </p> (the HTML parser closes
// the paragraph at the next block boundary; cv-templates.mjs models the same).
const P_CLOSERS = new Set([
  'p', 'div', 'section', 'article', 'aside', 'header', 'footer', 'main', 'nav', 'address', 'blockquote', 'pre',
  'ul', 'ol', 'li', 'dl', 'dd', 'dt', 'table', 'tr', 'td', 'th', 'thead', 'tbody', 'tfoot', 'form', 'fieldset',
  'figure', 'figcaption', 'hr', 'details', 'summary', 'menu', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'body', 'html',
]);

/**
 * The text of every `.section-title` element, found in ONE pass over the tags.
 * Opening and closing tags are matched per tag name, and an open `<p>` ends at
 * the next block boundary. Text between tags is collected once, so a deeply
 * nested run of headings costs the size of its text, not its depth squared.
 * @param {string} contentHtml
 * @returns {string[]}
 */
function sectionTitleTexts(contentHtml) {
  // A tag starts with `<` or `</` and a letter; any other `<` is text ("< 10 years").
  // pieces[k] is the text before tag k; pieces[tags.length] is the tail.
  const pieces = [];
  const tags = [];
  let last = 0;
  for (const ev of scanMarkup(contentHtml)) {
    if (ev.kind !== 'tag') continue;
    pieces.push(contentHtml.slice(last, ev.start));
    tags.push({ index: ev.start, text: contentHtml.slice(ev.start, ev.end) });
    last = ev.end;
  }
  pieces.push(contentHtml.slice(last));
  const stacks = new Map(); // tag name -> open entries, innermost last
  const spans = [];         // { tag, open, k0, k1, order } k0/k1: tag indexes bounding the body
  const headingOpens = [];  // { tag, order, matched }
  let openP = null;
  const finishP = (k1) => {
    if (!openP) return;
    if (openP.entry) { openP.entry.matched = true; spans.push({ tag: 'p', k0: openP.entry.k0, k1, order: openP.entry.order }); }
    openP = null;
  };
  for (let k = 0; k < tags.length; k++) {
    const t = tags[k].text;
    const nm = /^<(\/?)([a-z][a-z0-9]*)/i.exec(t);
    if (!nm) continue;
    const closing = nm[1] === '/';
    const name = nm[2].toLowerCase();
    const after = t.charCodeAt(nm[0].length);
    const delimOpen = after === 0x3e || isCssSpaceCode(after) || after === 0x2f;
    const delimClose = after === 0x3e || isCssSpaceCode(after);
    if (P_CLOSERS.has(name) && (closing ? delimClose : delimOpen) && name !== 'p' && openP) finishP(k);
    if (closing) {
      if (!delimClose) continue;
      if (name === 'p') { finishP(k); continue; }
      const st = stacks.get(name);
      if (st && st.length) {
        const e = st.pop();
        if (e.heading) { e.matched = true; spans.push({ tag: name, k0: e.k0, k1: k, order: e.order }); }
      }
      continue;
    }
    if (!delimOpen && !/^<[a-z][a-z0-9]*\b/i.test(t)) continue;
    const classes = tagAttributes(t).get('class');
    const heading = classes !== undefined && /(?:^|[ \t\n\f\r])section-title(?:[ \t\n\f\r]|$)/.test(classes);
    const entry = { heading, k0: k + 1, order: headingOpens.length, matched: false };
    if (heading) headingOpens.push({ tag: name, order: entry.order, entry });
    if (name === 'p') {
      finishP(k);
      if (delimOpen) openP = { entry: heading ? entry : null };
      continue;
    }
    if (!delimOpen) continue;
    if (!stacks.has(name)) stacks.set(name, []);
    stacks.get(name).push(entry);
  }
  // EOF closes an open paragraph, as the HTML parser does.
  finishP(tags.length);
  // A heading whose tag never closes hides itself and every later heading of
  // the same tag name (the old per-tag "unclosed" rule).
  const firstUnclosed = new Map();
  for (const h of headingOpens) {
    if (!h.entry.matched && !firstUnclosed.has(h.tag)) firstUnclosed.set(h.tag, h.order);
  }
  spans.sort((x, y) => x.order - y.order);
  const nonEmpty = [];
  for (let q = 0; q < pieces.length; q++) if (pieces[q].trim() !== '') nonEmpty.push(q);
  const out = [];
  for (const sp of spans) {
    const cut = firstUnclosed.get(sp.tag);
    if (cut !== undefined && sp.order >= cut) continue;
    // Text pieces k0..k1 with a space where each tag was (stripInline's rule).
    // Only non-empty pieces are joined (found by binary search), so empty
    // nesting levels add nothing; collapse() erases the extra spaces anyway.
    let lo = 0, hi = nonEmpty.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (nonEmpty[mid] < sp.k0) lo = mid + 1; else hi = mid; }
    const parts = [];
    for (let q = lo; q < nonEmpty.length && nonEmpty[q] <= sp.k1; q++) parts.push(pieces[nonEmpty[q]]);
    out.push(stripInline(parts.join(' ')));
  }
  return out;
}

function extractHeadings(html) {
  const contentHtml = stripNonContentRegions(html);
  const out = [...sectionTitleTexts(contentHtml)];
  // Generic <h1>-<h6>: each open heading tag pairs with the next `</hN>`. One
  // forward pass over the tags, so an unclosed run of headings stays linear.
  const hTags = [...scanMarkup(contentHtml)].filter(ev => ev.kind === 'tag' && /^h[1-6]$/.test(ev.name));
  for (let k = 0; k < hTags.length; k++) {
    if (hTags[k].close) continue;
    let c = k + 1;
    while (c < hTags.length && !(hTags[c].close && /^<\/h[1-6]>$/i.test(contentHtml.slice(hTags[c].start, hTags[c].end)))) c++;
    if (c >= hTags.length) break;
    out.push(stripInline(contentHtml.slice(hTags[k].end, hTags[c].start)));
    k = c;
  }
  // Folded to ASCII, because the patterns matched against these are ASCII by
  // construction. Without it `Compétences` never matches `competenc` and
  // `Expérience` never matches `experience`, so an accented heading reads
  // as a missing section (#4261). Same fix lib/ascii-fold.mjs documents for
  // verify-portals.mjs and providers/_trust-validator.mjs; this was the third
  // instance. The unfolded text is kept too: folding is lossy for scripts with
  // no ASCII base letter (スキル, مهارات), whose patterns must match the original.
  return out
    .flatMap(s => [s.toLowerCase(), asciiFold(s).toLowerCase()])
    .filter(Boolean);
}

/**
 * Which language's heading vocabulary to check this document against.
 *
 * English is always included — a CV may keep English headings whatever language
 * its prose is in, and including it can only ever RECOGNISE a section, never
 * cause one to be reported missing.
 *
 * `<html lang>` is the primary signal and is authoritative when present:
 * build-cv-html.mjs writes it from the payload's `lang` field on every CV this
 * tool generates, so the common case is exact. Falling back to every supported
 * language for a document that declares none is deliberate — hand-authored HTML
 * with no `lang` was the case that produced "[critical] Missing standard
 * section heading(s): Experience, Education, Skills" on a perfectly good German
 * CV. The cost of the wide net is that a genuinely missing section can be
 * matched by an unrelated language's stem; the cost of the narrow one was
 * failing every non-English CV, which is far worse for a check whose whole
 * purpose is to flag real parse risks.
 *
 * @param {string} html
 * @returns {string[]}
 */
function headingLanguageFromHtml(html) {
  const supported = languageFromHtml(html);
  if (supported) return supported;
  const rawAttr = htmlLangAttribute(html);
  if (!rawAttr) return null;
  const raw = rawAttr.trim().replace(/_/g, '-').toLowerCase();
  const primary = raw.split('-')[0];
  return HEADING_LANGUAGES.find((code) => code.toLowerCase() === raw)
    ?? HEADING_LANGUAGES.find((code) => code.toLowerCase() === primary)
    ?? null;
}

function headingLanguages(html) {
  const declared = headingLanguageFromHtml(html);
  if (declared) return declared === 'en' ? ['en'] : ['en', declared];
  return HEADING_LANGUAGES;
}

/**
 * Whether any of `patterns` matches the heading blob.
 *
 * Tested against the raw blob AND an asciiFold()ed copy, so Latin-script
 * lexicon entries can be written accent-free ("experience" matching
 * "Expérience", "egitim" matching "Eğitim") while Cyrillic, Arabic, Devanagari,
 * CJK and Hangul entries — which asciiFold() folds away entirely — still match
 * the raw text.
 *
 * @param {RegExp[]} patterns
 * @param {string} raw lowercased heading blob
 * @param {string} folded asciiFold(raw)
 * @returns {boolean}
 */
function matchesHeading(patterns, raw, folded) {
  return patterns.some(re => re.test(raw) || (folded && re.test(folded)));
}

// Conjunctions a compound ROLE TITLE splits on, across the markets this
// project's mode sets already target (see modes/_shared.md's language.modes_dir
// — DACH/German is the one this list was actually caught missing for: a
// German CV's `--role "Commercial Manager und Teamleiter"` matched neither
// half, because only the English "and" was recognized, and the unsplit
// German phrase then had to match the CV text verbatim — which it never will,
// so a role check on a non-English title silently reported 0% coverage
// instead of splitting the same way an English title does).
//
// A data reference, not instruction logic: extending it for another market
// never requires touching normalizeKeywords itself, same as the jurisdiction
// tables in modes/oferta.md. Multi-letter words only — a single-letter
// conjunction (Italian/Portuguese "e") is one word-boundary regex away from
// also matching a stray initial or a "Bereich E" style job-family label
// inside a role title, which would silently mis-split something that was
// never a conjunction at all. Add a new language's conjunction here only
// when it is unambiguously multi-letter, or gate it with more context than
// a bare word-boundary can provide.
const ROLE_CONJUNCTIONS = ['and', 'und'];
const ROLE_SPLIT_RE = new RegExp(`[,/]|\\b(?:${ROLE_CONJUNCTIONS.join('|')})\\b`, 'i');

/**
 * Build the target keyword set for the advisory coverage check. `--keywords` is
 * split on commas; `--role` is split only on commas, slashes, and a conjunction
 * from ROLE_CONJUNCTIONS, so a plain title like "Senior Backend Engineer" stays
 * a single phrase matched verbatim against the CV text (it is NOT tokenized
 * into words).
 * @param {string|string[]|undefined} keywords
 * @param {string|undefined} role
 * @returns {string[]} De-duplicated, trimmed keyword phrases (length >= 2).
 */
function normalizeKeywords(keywords, role) {
  const list = [];
  if (Array.isArray(keywords)) list.push(...keywords);
  else if (typeof keywords === 'string') list.push(...keywords.split(','));
  if (role) list.push(...String(role).split(ROLE_SPLIT_RE));
  return [...new Set(list.map(k => k.trim()).filter(k => k.length >= 2))];
}

/**
 * Map a 0-100 structural score to a letter grade.
 * @param {number} score
 * @returns {string} One of A, B, C, D, F.
 */
function gradeFor(score) {
  if (score >= 90) return 'A';
  if (score >= 80) return 'B';
  if (score >= 70) return 'C';
  if (score >= 60) return 'D';
  return 'F';
}

// What each check needs in order to be judged (#5940). `structural` is valid on
// an unrendered template: it reads markup and styling. `content` depends on what
// the render payload fills in, so on a template it has no answer. The same two
// scopes templates/ats-rules.yml gives atsLint's rules.
const CHECK_SCOPE = {
  'text-layer': 'content',
  'section-headings': 'content',
  'email-in-header-footer': 'content',
  'email-missing': 'content',
  'phone-missing': 'content',
  'contact-glyphs': 'content',
  'date-format-consistency': 'content',
  'layout-tables': 'structural',
  'multi-column': 'structural',
  'absolute-positioning': 'structural',
  'images-text-baked': 'content',
  'images-non-photo': 'structural',
  'fonts': 'structural',
  'charset': 'structural',
  'hidden-text': 'structural',
};

/**
 * Score a CV HTML string for ATS-friendliness.
 * @param {string} html
 * @param {{keywords?: string|string[], role?: string}} [opts]
 * @returns {{score:number, grade:string, issues:{id:string,scope:'structural'|'content',severity:string,message:string}[], keywordCoverage:null|{total:number,found:number,percent:number,missing:string[]}}}
 */
function auditAts(html, opts = {}) {
  const htmlNoCS = stripCommentScriptRegions(html);
  const contentHtml = stripNonContentRegions(htmlNoCS);
  const visibleLines = visibleTextWithBreaks(contentHtml);
  const text = collapse(visibleLines);
  const css = extractStyleText(htmlNoCS);
  // Stylesheet bodies are CSS, not markup: a `style="…"` inside a CSS comment is not a rendered span.
  const inlineStyles = extractInlineStyles(stripStyleBodies(htmlNoCS));
  const styleBodies = extractStyleBodies(htmlNoCS);
  const cssParsedDecls = styleBodies
    .flatMap(body => cssDeclarations(body, { blocks: true }))
    .map(parseCssDeclaration).filter(Boolean);
  const inlineParsedLists = inlineStyles.map(s => cssDeclarations(s).map(parseCssDeclaration).filter(Boolean));
  const allParsedDecls = [...cssParsedDecls, ...inlineParsedLists.flat()];
  const issues = [];
  let score = 0;

  const add = (id, severity, message) => issues.push({ id, scope: CHECK_SCOPE[id], severity, message });

  // 1. Real, selectable text. Measured script-weighted, so a CJK CV is not
  // mistaken for an empty one — see CJK_CHAR_WEIGHT.
  const textVolume = weightedTextLength(text);
  const volumeNote = textVolume === text.length
    ? `${text.length} chars`
    : `${text.length} chars, ${textVolume} script-weighted`;
  if (textVolume >= TEXT_MIN_CHARS) {
    score += WEIGHTS.text;
  } else {
    add('text-layer', 'critical', `Very little selectable text (${volumeNote}, expected >= ${TEXT_MIN_CHARS}). The CV may be image-based or rasterized; ATS parsers need a real text layer.`);
  }

  // 2. Standard section headings, in the document's own language.
  const headingBlob = extractHeadings(contentHtml).join(' | ');
  const foldedBlob = asciiFold(headingBlob);
  const languages = headingLanguages(html);
  const required = [
    { name: 'Experience', concept: 'experience' },
    { name: 'Education', concept: 'education' },
    { name: 'Skills', concept: 'skills' },
  ];
  const missing = [];
  for (const s of required) {
    if (matchesHeading(headingPatterns(s.concept, languages), headingBlob, foldedBlob)) score += 5;
    else missing.push(s.name);
  }
  const bonus = ['summary', 'projects', 'certifications']
    .filter(concept => matchesHeading(headingPatterns(concept, languages), headingBlob, foldedBlob)).length;
  score += Math.min(5, bonus * 2);
  if (missing.length) {
    add('section-headings', missing.length >= 2 ? 'critical' : 'warning',
      `Missing standard section heading(s): ${missing.join(', ')}. ATS parsers key off recognizable headings (Experience, Education, Skills).`);
  }

  // 3. Contact info reachable in the body. We strip only *semantic* <header>/
  // <footer> elements: those map to the PDF page header/footer regions ATS
  // extractors routinely discard. The generated template's contact block sits in
  // a plain <div class="header"> in the normal document flow, which parses fine —
  // so it is deliberately NOT stripped (doing so would false-positive every
  // shipped CV). This warning therefore targets hand-authored / alternate HTML
  // that puts contact details inside real <header>/<footer> tags.
  const bodyOnlyHtml = contentHtml
    .replace(/<header\b[\s\S]*?<\/header>/gi, ' ')
    .replace(/<footer\b[\s\S]*?<\/footer>/gi, ' ');
  const bodyText = extractVisibleText(bodyOnlyHtml);
  const links = linkContacts(contentHtml);
  const bodyLinks = linkContacts(bodyOnlyHtml);
  const hasEmail = EMAIL_RE.test(text) || links.email;
  const emailInBody = EMAIL_RE.test(bodyText) || bodyLinks.email;
  const hasPhone = hasPhoneNumber(text) || links.phone;
  // The 10 email points are contingent on the address being reachable in the
  // body: an email that survives only inside a semantic <header>/<footer> is
  // effectively invisible to the ATS, so it earns no points and is a critical
  // (a bare warning would be ignored by isPass and let the CV pass anyway).
  if (emailInBody) {
    score += 10;
  } else if (hasEmail) {
    add('email-in-header-footer', 'critical', 'Contact email appears only inside a semantic <header>/<footer> element; ATS routinely drop those regions, so the address is effectively unreachable. Move contact details into the main document body.');
  } else {
    add('email-missing', 'critical', 'No email address found. ATS and recruiters need a parseable contact email in the body of the CV.');
  }
  if (hasPhone) score += 5;
  else add('phone-missing', 'info', 'No phone number detected (optional, but many ATS intake forms expect one).');

  // 4. Single-column, no layout tables. `display:table` on a single element does
  // not reorder content, so it is deliberately NOT flagged (the template's
  // definition-list-style certifications block uses it and parses fine).
  let layout = WEIGHTS.layout;
  const contentTags = [...scanMarkup(contentHtml)].filter(ev => ev.kind === 'tag' && !ev.close);
  const tableTags = contentTags.filter(ev => ev.name === 'table').length;
  const multiColumn = allParsedDecls.some(isMultiColumnDecl);
  const absPos = cssParsedDecls.filter(d => d.prop === 'position' && /^absolute$/i.test(cssTrim(d.val))).length
    + inlineParsedLists.filter(list => list.some(d => d.prop === 'position' && /^absolute$/i.test(cssTrim(d.val)))).length;
  if (tableTags > 0) {
    layout -= 12;
    add('layout-tables', 'critical', `Found ${tableTags} <table> element(s). Table-based layouts scramble the reading order ATS extractors follow; use a single-column flow.`);
  }
  if (multiColumn) {
    layout -= 8;
    add('multi-column', 'warning', 'CSS multi-column layout detected (column-count/columns). Single-column content parses most reliably.');
  }
  if (absPos > 0) {
    layout -= 4;
    add('absolute-positioning', 'warning', `Found ${absPos} absolutely-positioned element(s); absolute positioning can break ATS reading order.`);
  }
  score += Math.max(0, layout);

  // 5. No CV text baked into images. Scanned over the CONTENT regions only:
  // templates/cv-template.html documents its optional profile photo in a CSS
  // comment that contains the literal text "<img>", so a scan of the raw HTML
  // found a phantom image in every CV the tool generates — a permanent -5 and a
  // warning nobody could act on, which escalated to a critical on a CJK CV
  // because the low-text threshold was also being missed (above).
  let imageScore = WEIGHTS.images;
  // Scanned on the content regions only: an `<img>` written inside a comment or
  // a `<style>` body renders nothing. The shipped templates/cv-template.html
  // documents its photo slot with the literal text "<img> is emitted" in a CSS
  // comment, which the raw scan counted as a rendered image and docked every CV
  // built from the base template 5 points for.
  const imgs = contentTags.filter(ev => ev.name === 'img').map(ev => contentHtml.slice(ev.start, ev.end));
  const contentImgs = imgs.filter(tag => !/(?:^|[ \t\n\f\r])cv-photo(?:[ \t\n\f\r]|$)/.test(tagAttributes(tag).get('class') ?? ''));
  if (contentImgs.length > 0 && textVolume < TEXT_LOW_WITH_IMG) {
    imageScore = 0;
    add('images-text-baked', 'critical', `Found ${contentImgs.length} content image(s) with little surrounding text (${volumeNote}). Text baked into images is invisible to ATS.`);
  } else if (contentImgs.length > 0) {
    imageScore -= 5;
    add('images-non-photo', 'warning', `Found ${contentImgs.length} non-photo image(s). Ensure no CV text (skills, headings, contact) is baked into images — ATS cannot read image text.`);
  }
  score += Math.max(0, imageScore);

  // 6. Standard, embeddable fonts. Scan both <style> blocks and inline styles so
  // an inline font-family is scored the same as one in a stylesheet.
  const families = new Set();
  for (const { prop, val } of allParsedDecls) {
    if (prop !== 'font-family' && !(prop.startsWith('--') && prop.endsWith('font-family'))) continue;
    for (const fam of parseFontFamilies(val)) {
      if (!GENERIC_FAMILIES.has(fam)) families.add(fam);
    }
  }
  const unsafeFonts = [...families].filter(f => !ATS_SAFE_FONTS.has(f));
  if (unsafeFonts.length === 0) {
    score += WEIGHTS.fonts;
  } else {
    score += Math.max(0, WEIGHTS.fonts - unsafeFonts.length * 3);
    add('fonts', 'warning', `Non-standard font(s): ${unsafeFonts.map(describeFontName).join(', ')}. Prefer widely-supported, embeddable fonts (Arial, Helvetica, Calibri, Times New Roman, Georgia) for reliable ATS text extraction.`);
  }

  // 7. UTF-8 declared.
  if (contentTags.some(ev => ev.name === 'meta' && /charset\s*=\s*["']?\s*utf-8/i.test(contentHtml.slice(ev.start, ev.end)))) {
    score += WEIGHTS.charset;
  } else {
    add('charset', 'warning', 'No <meta charset="utf-8"> declared. Declare UTF-8 so accented characters and symbols survive ATS text extraction.');
  }

  // 8. No hidden text / keyword stuffing. display:none / visibility:hidden /
  // font-size:0 are scanned across both <style> blocks and inline styles.
  // CSS comments are not declarations, and a rule whose every selector ends in
  // `:empty` only applies to an element with no content, so it cannot hide any
  // text. The shipped templates collapse the optional consent footer that way
  // (`.cv-consent:empty { display: none; }`), which docked them otherwise.
  const hiddenCssDecls = styleBodies.some(body => /:empty/i.test(body))
    ? styleBodies
      .flatMap(body => cssDeclarations(body, { blocks: true, skipEmptyRules: true }))
      .map(parseCssDeclaration).filter(Boolean)
    : cssParsedDecls;
  const hiddenParsedDecls = [...hiddenCssDecls, ...inlineParsedLists.flat()];
  const hiddenSignals = [];
  if (hiddenParsedDecls.some(d => d.prop === 'display' && /^none$/i.test(cssTrim(d.val)))) hiddenSignals.push('display:none');
  if (hiddenParsedDecls.some(d => d.prop === 'visibility' && /^hidden$/i.test(cssTrim(d.val)))) hiddenSignals.push('visibility:hidden');
  if (hiddenParsedDecls.some(d => d.prop === 'font-size' && /^[+-]?(?:0+(?:\.0+)?|\.0+)(?:[a-z%]+)?$/i.test(cssTrim(d.val)))) hiddenSignals.push('font-size:0');
  // White text is checked on INLINE styles only, by design: a white color in a
  // <style> block is overwhelmingly legitimate (white-on-colored badges, section
  // headers, the header gradient), so scanning stylesheets for it would flag
  // normal templates. Inline `style="color:#fff"` on a text span is the classic
  // white-on-white stuffing trick and is the reliable signal.
  // The property must start its declaration, so `background-color:#fff` (a
  // visible badge) is not read as `color:#fff`. `-webkit-text-fill-color` paints
  // the glyph fill and overrides `color`, so it counts. A regex over the raw
  // style cannot tell a real declaration from text inside a string or comment,
  // so cssDeclarations splits the style first and each piece is tested alone.
  // Whitespace is CSS's five characters, not `\s`: U+00A0 is whitespace to
  // JavaScript and an ordinary character to CSS, so `\u00A0color:#fff` names a
  // property a browser drops.
  const ws = '[ \\t\\n\\f\\r]*';
  const whiteDeclaration = new RegExp(
    `^${ws}(?:-webkit-text-fill-)?color${ws}:${ws}(?:#fff(?:fff)?\\b|white\\b|rgb\\(${ws}255${ws},${ws}255${ws},${ws}255${ws}\\))`,
    'i',
  );
  if (inlineStyles.some(s => cssDeclarations(s).some(d => whiteDeclaration.test(d)))) {
    hiddenSignals.push('white-on-white text');
  }
  if (hiddenSignals.length === 0) {
    score += WEIGHTS.hidden;
  } else {
    add('hidden-text', 'warning', `Possible hidden text / keyword stuffing (${hiddenSignals.join(', ')}). Hidden keywords are penalised by modern ATS and by recruiters who read the extracted text.`);
  }

  const formats = dateRangeFormats(text.replace(/&(?:ndash|mdash);/gi, '–'));
  if (formats.length > 1) {
    add('date-format-consistency', 'warning',
      `Date ranges mix ${formats.join(', ')}. Use one format throughout, preferably Mon YYYY (Jan 2020 – Mar 2023).`);
  }
  if (visibleLines.split(/[\r\n]+/).some(hasContactGlyph)) {
    add('contact-glyphs', 'warning', 'Decorative contact icons may disappear during ATS extraction. Use plain text for contact details.');
  }

  // Optional, advisory keyword coverage — never folded into the structural score.
  let keywordCoverage = null;
  const keywords = normalizeKeywords(opts.keywords, opts.role);
  if (keywords.length) {
    const haystack = text.toLowerCase();
    const found = keywords.filter(k => haystack.includes(k.toLowerCase()));
    const missingKeywords = keywords.filter(k => !haystack.includes(k.toLowerCase()));
    keywordCoverage = {
      total: keywords.length,
      found: found.length,
      percent: Math.round((found.length / keywords.length) * 100),
      missing: missingKeywords,
    };
  }

  score = Math.max(0, Math.min(100, Math.round(score)));
  return { score, grade: gradeFor(score), issues, keywordCoverage };
}

/**
 * Whether a result passes the gate: score at or above the threshold and no
 * critical issue.
 * @param {{score:number, issues:{severity:string}[]}} result
 * @param {number} minScore
 * @returns {boolean}
 */
function isPass(result, minScore) {
  return result.score >= minScore && !result.issues.some(i => i.severity === 'critical');
}

export {
  extractVisibleText,
  extractHeadings,
  auditAts,
  CHECK_SCOPE,
  gradeFor,
  isPass,
  normalizeKeywords,
  DEFAULT_MIN_SCORE,
};

// ── Self-test ────────────────────────────────────────────────────────

/**
 * Build a clean, ATS-friendly CV HTML fixture for the self-test, with hooks to
 * override individual pieces (font, email, charset, sections, extra body) so a
 * single check can be regressed in isolation.
 * @param {{font?:string, email?:string, charset?:string, experience?:string, education?:string, skills?:string, extraBody?:string}} [overrides]
 * @returns {string} A full HTML document.
 */
function buildCleanHtml(overrides = {}) {
  const {
    font = "'Liberation Sans', Arial, sans-serif",
    email = '<a href="mailto:jane@example.com">jane@example.com</a>',
    charset = '<meta charset="UTF-8">',
    experience = '<div class="section"><div class="section-title">Work Experience</div>\n    <p>Staff Engineer, Acme Corp (2020-present). Built and operated the core payments platform,\n    reducing incident rates and improving deployment cadence across multiple engineering teams.</p></div>',
    education = '<div class="section"><div class="section-title">Education</div><p>B.S. Computer Science, State University, 2018. Graduated with honors.</p></div>',
    skills = '<div class="section"><div class="section-title">Skills</div><p>Python, Kubernetes, Docker, PostgreSQL, distributed systems, CI/CD pipelines.</p></div>',
    extraBody = '',
    lang = 'en',
  } = overrides;
  return `<!DOCTYPE html><html lang="${lang}"><head>${charset}
<style>body{font-family:${font};font-size:11px;} .section-title{font-weight:700;text-transform:uppercase;}</style>
</head><body>
  <div class="header">
    <h1>Jane Smith</h1>
    <div class="contact-row">${email} | +1 415 555 0100 | San Francisco, CA</div>
  </div>
  <div class="section"><div class="section-title">Professional Summary</div>
    <p>Senior backend engineer with a decade of experience designing reliable, high-throughput
    distributed systems. Led platform teams delivering resilient services on Kubernetes, with a
    focus on observability, cost efficiency, and clean, well-tested Python codebases used daily
    across the organization.</p></div>
  ${experience}
  <div class="section"><div class="section-title">Projects</div>
    <p>Open-source tracing toolkit adopted by several teams for latency debugging.</p></div>
  ${education}
  ${skills}
  <div class="section"><div class="section-title">Certifications</div>
    <p>Certified Kubernetes Administrator (CNCF), 2022.</p></div>
  ${extraBody}
</body></html>`;
}

/**
 * Run the built-in regression suite over inline fixtures and print a pass/fail
 * summary. Exits with status 1 if any assertion fails.
 * @returns {void}
 */
function runSelfTest() {
  let passed = 0, failed = 0;
  const check = (label, cond) => {
    if (cond) { passed++; } else { failed++; console.log(`  FAIL: ${label}`); }
  };
  const hasIssue = (issues, substr) => issues.some(i => i.message.toLowerCase().includes(substr.toLowerCase()));
  const hasCritical = issues => issues.some(i => i.severity === 'critical');
  // Checks that auditing grows with the input, not with its square, by timing
  // one audit of the full input against four audits of a quarter of it. That is
  // the same work for a linear scan and about four times less on the quarter
  // side for a quadratic one. Both are timed in this run, so the runner's speed
  // cancels out, where a fixed millisecond budget measured it. Equal durations
  // leave both sides equally exposed to a GC pause or a descheduled process, the
  // fastest of several rounds drops those, and the floor keeps timer noise on a
  // very short run from deciding the ratio.
  const checkLinear = (label, htmlOfSize, size) => {
    const timed = (html, times) => {
      const started = performance.now();
      for (let i = 0; i < times; i++) auditAts(html);
      return performance.now() - started;
    };
    const quarter = htmlOfSize(size / 4);
    const full = htmlOfSize(size);
    timed(quarter, 4); // warm-up
    let fastestQuarters = Infinity;
    let fastestFull = Infinity;
    for (let round = 0; round < 7; round++) {
      fastestQuarters = Math.min(fastestQuarters, timed(quarter, 4));
      fastestFull = Math.min(fastestFull, timed(full, 1));
    }
    check(
      `${label} (four audits of a quarter ${fastestQuarters.toFixed(1)} ms, one of the whole ${fastestFull.toFixed(1)} ms)`,
      fastestFull < 2.5 * Math.max(fastestQuarters, 4),
    );
  };

  // Baseline: a clean, single-column CV with every standard section scores top marks.
  const clean = auditAts(buildCleanHtml());
  check('clean CV scores A (>=90)', clean.score >= 90 && clean.grade === 'A');
  check('clean CV has no critical issues', !hasCritical(clean.issues));
  check('clean CV passes the default gate', isPass(clean, DEFAULT_MIN_SCORE));

  // Missing two required headings ⇒ critical, and both names surfaced.
  const noSections = auditAts(buildCleanHtml({ education: '', skills: '' }));
  check('missing Education+Skills is flagged', hasIssue(noSections.issues, 'Education') && hasIssue(noSections.issues, 'Skills'));
  check('missing two required sections is critical', hasCritical(noSections.issues));

  // A CV in any language career-ops ships a mode for must clear the gate on the
  // same structure an English one clears it on. Before #4261 every one of these
  // was reported as missing all three sections, which is critical, so a
  // structurally perfect non-English CV did not merely score lower: it FAILED.
  {
    const localized = {
      fr: ['Expérience professionnelle', 'Formation', 'Compétences'],
      de: ['Berufserfahrung', 'Ausbildung', 'Kenntnisse'],
      es: ['Experiencia profesional', 'Formación', 'Competencias'],
      it: ['Esperienza professionale', 'Istruzione', 'Competenze'],
      pt: ['Experiência profissional', 'Formação', 'Habilidades'],
      nl: ['Werkervaring', 'Opleiding', 'Vaardigheden'],
      pl: ['Doświadczenie zawodowe', 'Wykształcenie', 'Umiejętności'],
      tr: ['İş deneyimi', 'Eğitim', 'Beceriler'],
      da: ['Erhvervserfaring', 'Uddannelse', 'Kompetencer'],
      nb: ['Arbeidserfaring', 'Utdanning', 'Kompetanse'],
      id: ['Pengalaman kerja', 'Pendidikan', 'Keahlian'],
      ja: ['職務経歴', '学歴', 'スキル'],
      ko: ['경력', '학력', '역량'],
      ru: ['Опыт работы', 'Образование', 'Навыки'],
      ua: ['Досвід роботи', 'Освіта', 'Навички'],
      ar: ['الخبرات المهنية', 'التعليم', 'مهارات'],
      hi: ['करियर इतिहास', 'शिक्षा', 'कौशल'],
      zh: ['工作经历', '教育背景', '技能'],
      'zh-TW': ['工作經歷', '學歷', '專業技能'],
      vi: ['Kinh nghiệm làm việc', 'Học vấn', 'Kỹ năng'],
    };
    const failing = Object.entries(localized)
      .filter(([lang, [exp, edu, skl]]) => {
        // Each localized heading REPLACES the English one, so the English fallback
        // cannot satisfy the requirement on the localized heading's behalf.
        const cv = auditAts(buildCleanHtml({
          lang,
          experience: `<div class="section"><div class="section-title">${exp}</div><p>Senior Engineer, Acme, 2019 - 2024.</p></div>`,
          education: `<div class="section"><div class="section-title">${edu}</div><p>B.S. Computer Science, State University, 2018. Graduated with honors.</p></div>`,
          skills: `<div class="section"><div class="section-title">${skl}</div><p>Python, Kubernetes, Docker, PostgreSQL, distributed systems, CI/CD pipelines.</p></div>`,
        }));
        return hasIssue(cv.issues, 'missing standard section');
      })
      .map(([lang]) => lang);
    check(`every localized mode's CV headings are recognized (${Object.keys(localized).length} languages)`,
      failing.length === 0);
  }

  // The entity form of the same heading must read the same as the literal one:
  // `Exp&eacute;rience` reached the matcher as `exp eacute rience`.
  const entityHeading = auditAts(buildCleanHtml({
    education: '<div class="section"><div class="section-title">&Eacute;ducation</div><p>B.S. Computer Science, State University, 2018. Graduated with honors.</p></div>',
  }));
  check('an HTML-entity heading is decoded before matching', !hasIssue(entityHeading.issues, 'missing standard section'));

  // A term must start a word: `Personal Information` contains `formation` and
  // `Informacion personal` contains `formacion`, and neither is an Education
  // heading. A CV with no Education section must still be told so.
  for (const heading of ['Personal Information', 'Informations personnelles', 'Información personal']) {
    const noEdu = auditAts(buildCleanHtml({ education: `<div class="section"><div class="section-title">${heading}</div><p>Based in San Francisco.</p></div>` }));
    check(`"${heading}" does not pass for Education`, hasIssue(noEdu.issues, 'missing standard section'));
  }
  // ...while the compounds that put the key word last are still recognized.
  for (const [heading, lang] of [
    ['Berufserfahrung', 'de'],
    ['Werkervaring', 'nl'],
    ['Erhvervserfaring', 'da'],
    ['Arbeidserfaring', 'nb'],
    ['Yrkeserfaring', 'nb'],
  ]) {
    const compound = auditAts(buildCleanHtml({
      lang,
      experience: `<div class="section"><div class="section-title">${heading}</div><p>Senior Engineer, Acme, 2019 - 2024.</p></div>`,
    }));
    check(`compound heading "${heading}" is recognized for Experience`, !hasIssue(compound.issues, 'missing standard section'));
  }

  // Decoding must not double-unescape: `&amp;lt;` is the literal text "&lt;",
  // not "<". A single pass gives that for free, whatever order the table is in.
  check('decodeEntities does not double-unescape', decodeEntities('&amp;lt;') === '&lt;');
  check('decodeEntities reads decimal and hex forms', decodeEntities('&#233;&#xe9;&#XE9;') === 'ééé');
  // An unknown or malformed entity is text, and must survive untouched.
  check('decodeEntities leaves an unknown entity alone', decodeEntities('&nosuch; &#xZZ; R&D') === '&nosuch; &#xZZ; R&D');

  // Table-based layout ⇒ critical, reading order warning.
  const tableCv = auditAts(
    '<html><head><meta charset="utf-8"></head><body><table><tr><td>' +
    'Experience</td><td>Education</td></tr><tr><td>Skills: Python, Kubernetes and a long ' +
    'description of responsibilities to provide enough selectable text for the parser to read ' +
    'without tripping the low-text image heuristic here.</td><td>jane@example.com</td></tr></table></body></html>'
  );
  check('table layout is flagged', hasIssue(tableCv.issues, '<table>'));
  check('table layout is critical', hasCritical(tableCv.issues));

  // Content image with almost no text ⇒ text-baked-into-image critical.
  const imgCv = auditAts('<html><head><meta charset="utf-8"></head><body><img src="resume.png"><p>Resume</p></body></html>');
  check('content image with low text is flagged', hasIssue(imgCv.issues, 'image'));
  check('content image with low text is critical', hasCritical(imgCv.issues));

  // An <img> that only appears in a comment or a <style> body renders nothing,
  // so it must not be counted. templates/cv-template.html documents its photo
  // slot with the literal text "<img> is emitted" in a CSS comment.
  const documentedImg = auditAts(buildCleanHtml({
    extraBody: '<style>/* with no candidate.photo no <img> is emitted */</style>' +
      '<!-- the photo slot emits an <img src="me.jpg"> when opted in -->',
  }));
  check('an <img> inside a comment or <style> is not counted', !hasIssue(documentedImg.issues, 'image'));

  // …but a real <img> in the body still is — the strip above must not hide one.
  const realImg = auditAts(buildCleanHtml({ extraBody: '<img src="chart.png">' }));
  check('a rendered <img> is still counted', hasIssue(realImg.issues, 'non-photo image'));

  // Non-standard font ⇒ warning naming the font.
  const badFont = auditAts(buildCleanHtml({ font: "'Comic Sans MS', cursive" }));
  check('non-standard font is flagged', hasIssue(badFont.issues, 'comic sans ms'));

  // A var() reference is not a font name and must not be reported as one.
  const varFont = auditAts(buildCleanHtml({ font: 'var(--font-family), Arial, sans-serif' }));
  check('a var() reference is not reported as a font', !hasIssue(varFont.issues, 'non-standard font'));

  // …but a font named in var()'s fallback slot must not hide behind it.
  const varFallback = auditAts(buildCleanHtml({ font: "var(--font-family, 'Comic Sans MS'), sans-serif" }));
  check('a font in a var() fallback is still flagged', hasIssue(varFallback.issues, 'comic sans ms'));

  // A custom property is not restricted to ASCII. An ASCII-only name class
  // stops at the first such character and leaves the tail behind as a "font":
  // `var(--police-caractères)` reported `ères`, and `var(--字体, Arial)`
  // reported `字体` — names the CV never asked for.
  const varNonAscii = auditAts(buildCleanHtml({ font: 'var(--字体, Arial), var(--police-caractères), sans-serif' }));
  check('a non-ASCII custom-property name is consumed whole', !hasIssue(varNonAscii.issues, 'non-standard font'));

  // An escaped character inside the name is part of the name, not a separator.
  const varEscaped = auditAts(buildCleanHtml({ font: 'var(--a\\,b), Arial, sans-serif' }));
  check('an escaped character in a custom-property name is consumed', !hasIssue(varEscaped.issues, 'non-standard font'));

  // U+00A0 is whitespace to JavaScript but an ordinary identifier character to
  // CSS, so a `\s`-based name class ended early here and reported `family`.
  const varNbsp = auditAts(buildCleanHtml({ font: 'var(--font family), Arial, sans-serif' }));
  check('U+00A0 inside a custom-property name is not a separator', !hasIssue(varNbsp.issues, 'non-standard font'));

  // …while real CSS whitespace around the name is still skipped.
  const varSpaced = auditAts(buildCleanHtml({ font: 'var( --font-family ), Arial, sans-serif' }));
  check('CSS whitespace around a custom-property name is skipped', !hasIssue(varSpaced.issues, 'non-standard font'));

  // The same JS-vs-CSS disagreement at the ENDS of a family name. `.trim()`
  // strips U+00A0, so the quoted family " Arial" — which is not Arial and
  // resolves to nothing — trimmed onto the allowlist and passed silently. A
  // false negative: the check said a CV was fine when its font was broken.
  const nbspFont = auditAts(buildCleanHtml({ font: "' Arial', sans-serif" }));
  check('a leading U+00A0 does not trim a family onto the safe list', hasIssue(nbspFont.issues, 'non-standard font'));

  // …and the warning has to name it in a form the reader can act on, or it
  // reports a font that looks exactly like the one they meant to use.
  check('an invisible character in a flagged font is shown as an escape', hasIssue(nbspFont.issues, '\\u00a0arial'));

  // Real CSS whitespace around a family name is still trimmed, so the ordinary
  // `'  Arial  '` spelling gains no warning from the above.
  const paddedFont = auditAts(buildCleanHtml({ font: "'  Arial  ', sans-serif" }));
  check('CSS whitespace around a family name is still trimmed', !hasIssue(paddedFont.issues, 'non-standard font'));

  // A font that was already flagged must now be named correctly rather than
  // under the plain name its invisible prefix trimmed onto.
  const nbspUnsafe = auditAts(buildCleanHtml({ font: "' Comic Sans MS', sans-serif" }));
  check('a flagged font keeps its real name', hasIssue(nbspUnsafe.issues, '\\u00a0comic sans ms'));

  // Above the BMP a bare `\uXXXXX` does not say where it ends: U+E0001 printed
  // as `1` reads as `` then "1", which is a different character.
  const astralFont = auditAts(buildCleanHtml({ font: "'\u{E0001}Arial', sans-serif" }));
  check('a format character above the BMP is escaped in braces', hasIssue(astralFont.issues, '\\u{e0001}arial'));

  // …and the BMP spelling stays the familiar four-digit one, so the common
  // case is not churned for the sake of the rare one.
  check('a BMP character keeps the bare four-digit escape', hasIssue(nbspFont.issues, '\\u00a0arial'));

  // The Korean and Traditional Chinese stacks the template declares
  // unconditionally must not penalise a CV that never renders them.
  const cjkFallbacks = auditAts(buildCleanHtml({
    font: "var(--font-family), 'Apple SD Gothic Neo', 'Malgun Gothic', 'Noto Sans CJK KR', " +
      "'Noto Sans KR', 'Nanum Gothic', 'PingFang TC', 'Microsoft JhengHei', " +
      "'Noto Sans CJK TC', 'Noto Sans TC', 'Source Han Sans TC', sans-serif",
  }));
  check('Korean/Traditional Chinese fallbacks are not flagged', !hasIssue(cjkFallbacks.issues, 'non-standard font'));

  // No email anywhere ⇒ critical.
  const noEmail = auditAts(buildCleanHtml({ email: 'San Francisco' }));
  check('missing email is flagged', hasIssue(noEmail.issues, 'no email'));
  check('missing email is critical', hasCritical(noEmail.issues));

  // Hidden white-on-white text ⇒ stuffing warning.
  const hidden = auditAts(buildCleanHtml({ extraBody: '<span style="color:#ffffff">python kubernetes aws rust golang</span>' }));
  check('hidden white text is flagged', hasIssue(hidden.issues, 'hidden text'));

  // Single-quoted inline styles must not bypass hidden-text detection.
  const hiddenSingleQuote = auditAts(buildCleanHtml({ extraBody: "<span style='color:#ffffff'>python rust golang aws terraform</span>" }));
  check('single-quoted white text is flagged', hasIssue(hiddenSingleQuote.issues, 'hidden text'));

  // A white VALUE on a property that merely ends in `color` is visible text
  // (a badge, a bordered callout), not white-on-white stuffing. `color:#fff`
  // is a substring of `background-color:#fff`, so the signal is anchored on
  // the start of a declaration. This mirrors atsLint in cv-templates.mjs.
  for (const [label, style] of [
    ['white background-color with dark text', 'background-color:#fff; color:#111'],
    ['named white background-color with dark text', 'background-color:white;color:#222'],
    ['white border-color with dark text', 'border-color:#fff; color:#000'],
  ]) {
    const visible = auditAts(buildCleanHtml({ extraBody: `<span style="${style}">Senior engineer</span>` }));
    check(`${label} is not flagged as hidden text`, !hasIssue(visible.issues, 'hidden text'));
  }
  // U+00A0 is whitespace to JavaScript's \s but an ordinary character to CSS, so
  // a non-breaking space in a declaration makes a browser drop it. Chromium
  // paints none of these white; the form-feed and space-padded controls it does.
  for (const [label, style] of [
    ['a no-break space before the property', '\u00A0color:#fff'],
    ['a no-break space after the colon', 'color:\u00A0#fff'],
    ['a no-break space before the colon', 'color\u00A0:#fff'],
    ['a no-break space inside rgb()', 'color:rgb(255,\u00A0255,255)'],
  ]) {
    const inert = auditAts(buildCleanHtml({ extraBody: `<span style="${style}">Senior engineer</span>` }));
    check(`${label} is not flagged as hidden text`, !hasIssue(inert.issues, 'hidden text'));
  }
  for (const [label, style] of [
    ['a form feed before the property', '\fcolor:#fff'],
    ['spaces around the colon', 'color : #fff'],
    ['spaces inside rgb()', 'color:rgb( 255 , 255 , 255 )'],
  ]) {
    const stuffed = auditAts(buildCleanHtml({ extraBody: `<span style="${style}">python kubernetes aws rust golang</span>` }));
    check(`${label} still flags as hidden text`, hasIssue(stuffed.issues, 'hidden text'));
  }
  // The anchor must not disable the detector: genuine white text still flags,
  // including after another declaration and when no declaration precedes it.
  for (const [label, style] of [
    ['bare color:#fff', 'color:#fff'],
    ['color:#ffffff after another declaration', 'font-weight:bold;color:#ffffff'],
    ['color:white after a space', 'font-weight:bold; color:white'],
    ['color:rgb(255,255,255)', 'color:rgb(255, 255, 255)'],
  ]) {
    const stuffed = auditAts(buildCleanHtml({ extraBody: `<span style="${style}">python kubernetes aws rust golang</span>` }));
    check(`${label} is still flagged as hidden text`, hasIssue(stuffed.issues, 'hidden text'));
  }
  // -webkit-text-fill-color paints the glyph fill and overrides `color`, so a
  // white fill is white text. A CSS comment is whitespace to a browser, so a
  // declaration behind one is still a declaration.
  for (const [label, style] of [
    ['-webkit-text-fill-color:#fff over dark color', '-webkit-text-fill-color:#fff;color:#111'],
    ['-webkit-text-fill-color:white after another declaration', 'font-weight:bold;-webkit-text-fill-color:white;color:#111'],
    ['color:#fff after a comment following a declaration', 'background:red;/**/color:#fff'],
    ['color:#fff after a leading comment', '/**/color:#fff'],
  ]) {
    const stuffed = auditAts(buildCleanHtml({ extraBody: `<span style="${style}">python kubernetes aws rust golang</span>` }));
    check(`${label} is flagged as hidden text`, hasIssue(stuffed.issues, 'hidden text'));
  }
  // A comment inside a non-color declaration must not create a false positive.
  const commentedBackground = auditAts(buildCleanHtml({ extraBody: '<span style="background-color:/**/#fff;color:#111">Senior engineer</span>' }));
  check('white background-color with an inner comment is not flagged as hidden text', !hasIssue(commentedBackground.issues, 'hidden text'));
  // A comment splits a CSS identifier in two, so `col/**/or` is not `color`. A
  // browser drops that declaration, so it must not read as white text.
  const splitIdent = auditAts(buildCleanHtml({ extraBody: '<span style="col/**/or:#fff">Senior engineer</span>' }));
  check('a comment splitting the property name is not flagged as hidden text', !hasIssue(splitIdent.issues, 'hidden text'));
  // Comment markers inside a quoted value belong to the string, not a comment.
  // Reading them as one would delete the real declaration that sits between.
  const quotedMarkers = auditAts(buildCleanHtml({ extraBody: `<span style="font-family:'/*';color:#fff;font-family:'*/'">python kubernetes aws rust golang</span>` }));
  check('comment markers inside quoted values do not hide a real white declaration', hasIssue(quotedMarkers.issues, 'hidden text'));
  // A quoted value can hold text that looks like a declaration. Here the real
  // color is #111; the white one is inside a string, and the browser ignores it.
  const quotedFake = auditAts(buildCleanHtml({ extraBody: `<span style="font-family:';color/**/:#fff';color:#111">Senior engineer</span>` }));
  check('a white declaration inside a quoted value is not flagged as hidden text', !hasIssue(quotedFake.issues, 'hidden text'));
  // The comment pattern must not match across a `*/`. If it could, a run of
  // comments splits exponentially many ways, and a style that fails to match
  // at its end backtracks through every one of them.
  const manyComments = `<span style=";${'/**/'.repeat(30)}colour:#fff">Senior engineer</span>`;
  const auditStarted = performance.now();
  auditAts(buildCleanHtml({ extraBody: manyComments }));
  check('a long run of comments does not backtrack catastrophically', performance.now() - auditStarted < 1000);
  // Looking back for `url` on every open paren must not flatten the text built
  // so far each time: that made a long run of `(` quadratic, seconds at 400k.
  checkLinear(
    'a long run of open parentheses stays linear',
    n => buildCleanHtml({ extraBody: `<span style="${'('.repeat(n)}">Senior engineer</span>` }),
    400000,
  );
  // An unterminated comment must not be rescanned from every semicolon. That
  // made a long `;/*;/*` run quadratic: seconds at 100k characters.
  checkLinear(
    'a long run of unterminated comments stays linear',
    n => buildCleanHtml({ extraBody: `<span style="${';/*'.repeat(n)}colour:#fff">Senior engineer</span>` }),
    33334,
  );
  // A semicolon inside a string or a comment does not end a declaration, so
  // white text written inside either one is never applied by the browser.
  for (const [label, style] of [
    ['inside a quoted value', `--x:'/*;color:#fff';color:#111`],
    ['inside a comment', 'color:#111;/*;color:#fff*/'],
  ]) {
    const inert = auditAts(buildCleanHtml({ extraBody: `<span style="${style}">Senior engineer</span>` }));
    check(`white text ${label} is not flagged as hidden text`, !hasIssue(inert.issues, 'hidden text'));
  }
  // An unterminated string runs to the end, and an escaped `;` is part of a
  // value. Either way the white declaration after it is never applied.
  for (const [label, style] of [
    ['after an unterminated string', `font-family:'abc;color:#fff`],
    ['after an escaped semicolon', 'a:b\\;color:#fff'],
  ]) {
    const swallowed = auditAts(buildCleanHtml({ extraBody: `<span style="${style}">Senior engineer</span>` }));
    check(`white text ${label} is not flagged as hidden text`, !hasIssue(swallowed.issues, 'hidden text'));
  }
  // A raw newline ends a quoted string early: CSS reads it as a bad string, so
  // the declaration after it is real. Every CSS newline form counts.
  for (const [label, nl] of [['LF', '\n'], ['CR', '\r'], ['FF', '\f'], ['CRLF', '\r\n']]) {
    const broken = auditAts(buildCleanHtml({ extraBody: `<span style="font-family:'x${nl};color:white">python kubernetes aws rust golang</span>` }));
    check(`white text after a string broken by ${label} is flagged as hidden text`, hasIssue(broken.issues, 'hidden text'));
  }
  // An escaped newline inside a string is a continuation, and CRLF is one
  // newline, so the backslash takes both characters. Taking only the CR left
  // the LF to end the string early, and the quote after it opened a new one
  // that swallowed the real declaration behind it.
  for (const [label, nl] of [['LF', '\n'], ['CR', '\r'], ['FF', '\f'], ['CRLF', '\r\n']]) {
    const continued = auditAts(buildCleanHtml({ extraBody: `<span style="font-family:'x\\${nl}';color:white">python kubernetes aws rust golang</span>` }));
    check(`white text after a string continued over an escaped ${label} is flagged as hidden text`, hasIssue(continued.issues, 'hidden text'));
  }
  // A style holding a double quote has to sit in a single-quoted attribute,
  // or the attribute ends at that quote and the CSS under test is never seen.
  const attrQuote = style => (style.includes('"') ? "'" : '"');
  // The body of an unquoted url() is raw text up to the first `)`, so a quote
  // inside it does not open a string. A browser treats that as a bad url and
  // resumes after the `)`; reading the quote as a string swallowed everything
  // after it, white declaration included.
  for (const [label, style] of [
    ['a double quote in an unquoted url()', 'background:url(foo";x);color:white'],
    ['a single quote in an unquoted url()', "background:url(foo';x);color:white"],
    ['an uppercase URL() with a quote in it', 'background:URL(foo";x);color:white'],
    ['an escaped paren inside an unquoted url()', 'background:url(a\\);b";x);color:white'],
    ['a stray open paren in an unquoted url()', 'background:url(a(b";x);color:white'],
  ]) {
    const badUrl = auditAts(buildCleanHtml({ extraBody: `<span style=${attrQuote(style)}${style}${attrQuote(style)}>python kubernetes aws rust golang</span>` }));
    check(`white text after ${label} is flagged as hidden text`, hasIssue(badUrl.issues, 'hidden text'));
  }
  // The same raw-text rule must not release a `;` that really is inside the
  // url, nor treat a quoted url() argument or a lookalike name as unquoted.
  for (const [label, style] of [
    ['inside an unquoted url()', 'background:url(data:x;color:white)'],
    ['inside a quoted url()', `background:url("data:x;color:white")`],
    ['inside an unterminated unquoted url()', 'background:url(foo;color:white'],
    ['after a function whose name only ends in url', 'background:myurl(foo";x);color:white'],
  ]) {
    const inertUrl = auditAts(buildCleanHtml({ extraBody: `<span style=${attrQuote(style)}${style}${attrQuote(style)}>Senior engineer</span>` }));
    check(`white text ${label} is not flagged as hidden text`, !hasIssue(inertUrl.issues, 'hidden text'));
  }
  // url() with whitespace and a quote after the paren is a normal function
  // with a string argument, not an unquoted url. The `)` inside the string is
  // what tells the two readings apart: read as raw text, the url would end at
  // that `)` and the rest of the string would open a new one.
  const spacedQuoted = auditAts(buildCleanHtml({ extraBody: `<span style="background:url(  'a)b'  );color:white">python kubernetes aws rust golang</span>` }));
  check('white text after a quoted url() argument with leading space is flagged as hidden text', hasIssue(spacedQuoted.issues, 'hidden text'));
  // A `;` inside parentheses or brackets belongs to that value, not to the
  // declaration list, so it cannot start a new declaration.
  for (const [label, style] of [
    ['inside url()', 'background:url(data:x;color:white)'],
    ['inside a function', 'background:foo(abc;color:white)'],
    ['inside brackets', 'grid-template-areas:[a;color:white]'],
  ]) {
    const nested = auditAts(buildCleanHtml({ extraBody: `<span style="${style}">Senior engineer</span>` }));
    check(`white text ${label} is not flagged as hidden text`, !hasIssue(nested.issues, 'hidden text'));
  }
  // A comment may sit on either side of the colon, and the declaration applies.
  for (const [label, style] of [
    ['a comment before the colon', 'color/**/:#fff'],
    ['a comment after the colon', 'color:/**/#fff'],
  ]) {
    const commented = auditAts(buildCleanHtml({ extraBody: `<span style="${style}">python kubernetes aws rust golang</span>` }));
    check(`white text with ${label} is still flagged as hidden text`, hasIssue(commented.issues, 'hidden text'));
  }

  // Inline font-family is scored the same as a stylesheet font-family.
  const inlineFont = auditAts(buildCleanHtml({ extraBody: '<p style="font-family:\'Comic Sans MS\'">extra line</p>' }));
  check('inline non-standard font is flagged', hasIssue(inlineFont.issues, 'comic sans ms'));

  // PHONE_RE must not treat a bare year range as a phone number.
  const yearRangeOnly = auditAts(
    '<html><head><meta charset="utf-8"></head><body>' +
    '<div class="section-title">Work Experience</div><div class="section-title">Education</div>' +
    '<div class="section-title">Skills</div>' +
    '<p>Reach me at jane@example.com. Employed 2019 - 2024 building reliable, high-throughput ' +
    'distributed systems on Kubernetes, with clean, well-tested Python services used daily across ' +
    'the whole organization and its many engineering teams.</p></body></html>'
  );
  check('a bare year range is not counted as a phone', hasIssue(yearRangeOnly.issues, 'no phone number'));
  check('a real phone number is detected', !hasIssue(auditAts(buildCleanHtml()).issues, 'no phone number'));

  // Email only inside a semantic <header> is unreachable ⇒ critical (a warning
  // alone would be ignored by isPass and let the CV pass anyway).
  const headerOnlyEmail = auditAts(
    '<html><head><meta charset="utf-8"></head><body>' +
    '<header><div>jane@example.com | +1 415 555 0100</div></header>' +
    '<div class="section-title">Work Experience</div>' +
    '<div class="section-title">Education</div><div class="section-title">Skills</div>' +
    '<p>Built and operated reliable, high-throughput distributed systems on Kubernetes with ' +
    'clean, well-tested Python services used daily across many engineering teams, focusing on ' +
    'observability, cost efficiency, and resilient delivery pipelines shipped safely to ' +
    'production several times per day for years.</p></body></html>'
  );
  check('email only in a semantic <header> is critical', hasCritical(headerOnlyEmail.issues) && hasIssue(headerOnlyEmail.issues, '<header>'));
  check('email only in a semantic <header> fails the gate', !isPass(headerOnlyEmail, DEFAULT_MIN_SCORE));

  // A mailto:/tel: buried in a comment or <script> must NOT satisfy detection…
  const buriedContact = auditAts(
    '<html><head><meta charset="utf-8"></head><body>' +
    '<!-- <a href="mailto:ghost@example.com">x</a> --><script>var t = "tel:+15551234567";</script>' +
    '<div class="section-title">Work Experience</div><div class="section-title">Education</div>' +
    '<div class="section-title">Skills</div>' +
    '<p>Built and operated reliable, high-throughput distributed systems on Kubernetes with clean, ' +
    'well-tested Python services used daily across many engineering teams for years and years now.</p>' +
    '</body></html>'
  );
  check('mailto/tel in a comment or script is not a reachable email', hasIssue(buriedContact.issues, 'no email'));

  // …but a mailto: href whose visible text is not the address itself does count.
  const mailtoHrefOnly = auditAts(buildCleanHtml({ email: '<a href="mailto:jane@example.com">Email me</a>' }));
  check('mailto: href with non-email link text still counts', !hasIssue(mailtoHrefOnly.issues, 'no email'));

  // Multi-column layout is flagged for two-digit counts and for inline styles.
  const twoDigitCols = auditAts(buildCleanHtml({ extraBody: '<style>.grid{column-count:10;}</style>' }));
  check('two-digit column-count is flagged', hasIssue(twoDigitCols.issues, 'multi-column'));
  const inlineCols = auditAts(buildCleanHtml({ extraBody: '<div style="columns: 2">a b</div>' }));
  check('inline columns shorthand is flagged', hasIssue(inlineCols.issues, 'multi-column'));

  // Keyword coverage is opt-in and never touches the structural score.
  const withKeywords = auditAts(buildCleanHtml(), { keywords: 'python, kubernetes, rust' });
  check('keyword coverage computed when supplied', withKeywords.keywordCoverage !== null);
  check('keyword coverage percent is correct (2/3)', withKeywords.keywordCoverage.percent === 67);
  check('missing keyword is listed', withKeywords.keywordCoverage.missing.includes('rust'));
  check('supplying keywords does not change the score', withKeywords.score === clean.score);
  check('no keyword coverage without --keywords/--role', clean.keywordCoverage === null);

  console.log(`\nverify-ats self-test: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

// ── CLI ──────────────────────────────────────────────────────────────

/**
 * Print a human-readable ATS report (score, grade, issues, keyword coverage,
 * pass/fail) to stdout.
 * @param {{score:number, grade:string, issues:{severity:string,message:string}[], keywordCoverage:null|{found:number,total:number,percent:number,missing:string[]}}} result
 * @param {string} file - Display name for the checked file.
 * @param {number} minScore
 * @returns {void}
 */
function printHuman(result, file, minScore) {
  const pass = isPass(result, minScore);
  console.log(`ATS check: ${file}`);
  console.log(`Score: ${result.score}/100 (${result.grade})   Threshold: ${minScore}`);
  if (result.issues.length) {
    console.log('\nIssues:');
    for (const i of result.issues) console.log(`  [${i.severity}] ${i.message}`);
  }
  if (result.keywordCoverage) {
    const k = result.keywordCoverage;
    console.log(`\nKeyword coverage: ${k.found}/${k.total} (${k.percent}%)`);
    if (k.missing.length) console.log(`  Missing: ${k.missing.join(', ')}`);
  }
  console.log(`\nATS check ${pass ? 'passed' : 'failed'}: ${file}`);
  if (!pass) {
    console.log('Fix the critical/warning items above, or lower the bar with --min-score if you accept the risk.');
  }
}

if (isMainModule(import.meta.url)) {
  const args = process.argv.slice(2);

  if (args.includes('--self-test')) {
    runSelfTest();
  } else {
    let targetArg = '';
    let keywords = '';
    let role = '';
    let minScore = DEFAULT_MIN_SCORE;
    let asJson = false;

    // A value is "missing" if there is no next token or the next token is itself
    // an option flag (e.g. `--keywords --json` must error, not swallow --json).
    const missingValue = (t) => t === undefined || t.startsWith('-');

    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === '--keywords') {
        if (missingValue(args[i + 1])) { console.error('ERROR: --keywords requires a comma-separated list'); process.exit(1); }
        keywords = args[++i];
      } else if (arg === '--role') {
        if (missingValue(args[i + 1])) { console.error('ERROR: --role requires a value'); process.exit(1); }
        role = args[++i];
      } else if (arg === '--min-score') {
        if (!args[i + 1]) { console.error('ERROR: --min-score requires a number'); process.exit(1); }
        minScore = Number(args[++i]);
        if (!Number.isFinite(minScore) || minScore < 0 || minScore > 100) {
          console.error('ERROR: --min-score must be a number between 0 and 100');
          process.exit(1);
        }
      } else if (arg === '--json') {
        asJson = true;
      } else if (arg === '--help' || arg === '-h') {
        // handled below
      } else if (arg.startsWith('--')) {
        console.error(`ERROR: unknown option: ${arg}`);
        process.exit(1);
      } else if (!targetArg) {
        targetArg = arg;
      } else {
        console.error(`ERROR: unexpected extra positional argument: ${arg}`);
        process.exit(1);
      }
    }

    const helpRequested = args.includes('--help') || args.includes('-h');
    if (!targetArg || helpRequested) {
      console.log(`Usage: node verify-ats.mjs <generated-cv.html> [--keywords "a,b,c"] [--role "..."] [--min-score N] [--json]

Scores a generated CV's HTML for ATS parseability (0-100 + letter grade) and lists
concrete, fixable issues. Deterministic, read-only. Exits 0 when score >= --min-score
(default ${DEFAULT_MIN_SCORE}) and no critical issue is present, else 1.

Keyword coverage (--keywords / --role) is advisory and never changes the score.`);
      // An explicit --help is a success; a missing target is a usage error.
      process.exit(helpRequested ? 0 : 1);
    }

    const targetPath = isAbsolute(targetArg) ? targetArg : join(process.cwd(), targetArg);
    let html;
    try {
      if (!statSync(targetPath).isFile()) throw new Error('not a regular file');
      html = readFileSync(targetPath, 'utf-8');
    } catch (err) {
      console.error(`ERROR: cannot read target file: ${targetArg} (${err.code || err.message})`);
      process.exit(1);
    }
    const result = auditAts(html, { keywords, role });
    const pass = isPass(result, minScore);
    const file = basename(targetPath);

    if (asJson) {
      console.log(JSON.stringify({ file, pass, minScore, ...result }, null, 2));
    } else {
      printHuman(result, file, minScore);
    }
    // Set exitCode (don't process.exit) so buffered stdout drains before exit.
    process.exitCode = pass ? 0 : 1;
  }
}
