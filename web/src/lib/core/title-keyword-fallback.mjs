/**
 * Fallback title-keyword matching for a scanner that predates `matchedKeyword`
 * (#10610). Mirrors the core's title-keywords.mjs (foldTitle accents + whitespace,
 * `word:`/`stem:` prefixes, 2-3 letter acronyms on word edges, " + " AND groups).
 *
 * Turbopack cannot import the core file from web/, so this is a copy; the parity
 * test in web/tests/lib/title-keyword-fallback-parity.test.mjs runs the same
 * titles and keywords through both and fails when they drift.
 */
const NON_DECOMPOSING_LATIN = [
  [/ø/g, "o"], [/æ/g, "ae"], [/œ/g, "oe"], [/ß/g, "ss"],
  [/đ/g, "d"], [/ł/g, "l"], [/þ/g, "th"], [/ð/g, "d"],
  [/ħ/g, "h"], [/ı/g, "i"], [/ŋ/g, "ng"], [/ŧ/g, "t"],
  [/ĸ/g, "k"], [/ſ/g, "s"],
];

/**
 * Lowercase, fold accents/letters without a combining mark and collapse
 * whitespace runs, exactly as title-keywords.mjs `foldTitle`.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function foldTitle(value) {
  let out = String(value ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  for (const [re, to] of NON_DECOMPOSING_LATIN) out = out.replace(re, to);
  return out.replace(/\s+/g, " ");
}

const WORD_CHAR = "(?:(?![\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}])[\\p{L}\\p{M}\\p{N}_])";
const escapeForRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function compileTitleTerm(kw) {
  if (kw.startsWith("word:")) {
    const bare = kw.slice("word:".length).trim();
    if (!bare) return () => false;
    const re = new RegExp(`(?<!${WORD_CHAR})${escapeForRegExp(bare)}(?!${WORD_CHAR})`, "u");
    return (lower) => re.test(lower);
  }
  if (kw.startsWith("stem:")) {
    const bare = kw.slice("stem:".length).trim();
    if (!bare) return () => false;
    const re = new RegExp(`(?<!${WORD_CHAR})${escapeForRegExp(bare)}`, "u");
    return (lower) => re.test(lower);
  }
  if (/^[a-z]{2,3}$/.test(kw)) {
    const re = new RegExp(`(?<!${WORD_CHAR})${escapeForRegExp(kw)}(?!${WORD_CHAR})`, "u");
    return (lower) => re.test(lower);
  }
  return (lower) => lower.includes(kw);
}

/**
 * Compile one already folded, trimmed `title_filter.positive` entry into a
 * matcher, exactly as title-keywords.mjs `compilePositiveKeyword`.
 *
 * @param {string} keyword
 * @returns {(lower: string) => boolean}
 */
export function compilePositiveKeyword(keyword) {
  if (!/\s+\+\s+/.test(keyword)) return compileTitleTerm(keyword);
  const terms = keyword.split(/\s+\+\s+/).map((t) => t.trim()).filter(Boolean);
  if (terms.length === 0) return compileTitleTerm(keyword);
  const matchers = terms.map(compileTitleTerm);
  return (lower) => matchers.every((m) => m(lower));
}

/**
 * The first keyword in `positives` that matches `title` under the scanner's
 * title_filter rules, or undefined.
 *
 * @param {string} title
 * @param {string[]} positives
 * @returns {string | undefined}
 */
export function firstMatch(title, positives) {
  const lower = foldTitle(title);
  for (const k of positives) {
    if (typeof k !== "string" || !k.trim()) continue;
    if (compilePositiveKeyword(foldTitle(k).trim())(lower)) return k;
  }
  return undefined;
}
