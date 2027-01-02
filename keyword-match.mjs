#!/usr/bin/env node
/**
 * keyword-match.mjs — ATS keyword coverage check for career-ops
 *
 * Closes the evaluation loop: given a report's keyword section (`## Keywords
 * extracted`, or the translated heading a localized evaluation mode writes) and
 * a CV, reports which JD keywords the CV actually covers — the way an ATS parser
 * would — so gaps can be closed before applying.
 *
 * DIAGNOSTIC ONLY. Never edits the CV or injects keywords. Upholds the project
 * rule: "Keywords get reformulated, never fabricated" (modes/_shared.md).
 *
 * Run: node keyword-match.mjs <report-file>             (markdown block to stdout)
 *      node keyword-match.mjs <report-file> --cv <path>  (override CV; .html is
 *                                                         text-extracted first —
 *                                                         use the tailored CV to
 *                                                         verify the sent document)
 *      node keyword-match.mjs <report-file> --json        (structured JSON)
 *      node keyword-match.mjs --url <posting-url> [--cv path] [--json]
 *      node keyword-match.mjs --jd-text <file> [--cv path] [--json]
 *      node keyword-match.mjs --self-test                 (built-in assertions)
 *      node keyword-match.mjs --help                      (this list, exit 0)
 *
 * Exactly one JD source per run: a report path, --url, or --jd-text. URL fetch
 * uses fetchJdViaKnownApi only (no browser). Thin / unreachable / zero-skill
 * bodies refuse to score (stderr + exit 1, no coverage on stdout).
 */

import { readFileSync, existsSync, statSync  } from 'fs';
import { join, isAbsolute, basename } from 'path';
import { isMainModule } from './lib/is-main-module.mjs';
import { getCareerOpsRoot, resolveUserPath } from './path-resolver.mjs';

export { resolveUserPath };
import { CANONICAL, canonicalize, extractSkills } from './skill-extract.mjs';
import { collapseMarkdownLinks } from './verify-cv-facts.mjs';
import { headingText, normalizePandocLine, toPlainText } from './lib/cv-markdown.mjs';
import { NEXT_REPORT_SECTION_RE } from './lib/jd-archive-section.mjs';
import { decodeEntities } from './providers/_html-entities.mjs';

// A normal path stays readable. A space or other shell syntax is quoted so the
// example stays one argument.
function shellExampleArg(value) {
  const text = String(value);
  if (!/[\s'"$`!*?;&|()<>#{}]/.test(text)) return text;
  return `'${text.replace(/'/g, "'\\''")}'`;
}

/**
 * Small, deliberately conservative map of interchangeable ATS surface forms.
 * Each inner array is one equivalence group; matching is bidirectional.
 */
export const SYNONYMS = [
  ['javascript', 'js'],
  ['typescript', 'ts'],
  ['kubernetes', 'k8s'],
  ['machine learning', 'ml'],
  ['ci/cd', 'cicd'],
  ['infrastructure as code', 'iac'],
  ['natural language processing', 'nlp'],
  ['large language model', 'large language models', 'llm'],
  ['amazon web services', 'aws'],
  ['google cloud platform', 'gcp'],
  ['postgresql', 'postgres'],
];

/**
 * Lowercase and collapse internal runs of whitespace to single spaces.
 *
 * @param {string} s - Raw text.
 * @returns {string} Normalized text.
 */
export function normalizeText(s) {
  return String(s).toLowerCase().normalize('NFC').replace(/\s+/g, ' ').trim();
}

/**
 * The boundary-delimited pattern for one normalized term. A space between two
 * words of the term also matches a hyphen in the text: the keyword "full
 * stack" finds "Full-Stack", which an exact match missed, telling the
 * candidate to add a keyword the CV already carries. The rule runs one way
 * only. A hyphenated spelling in the text is always the compound, but a spaced
 * one can be ordinary prose: "fine tuning the funnel" must not count as the
 * skill "Fine-tuning" (see AMBIGUOUS_LOWER_CANONICAL). So a hyphen in the term
 * stays a hyphen, and a missing separator ("fullstack") is still another word.
 *
 * "++" and "#" belong to the name in front of them, so "C" is not found in "C++"
 * or "C#", but "Python" is in "#Python#Java". An "&" between two single letters
 * makes one name as well: "R" is not found in "R&D", but it is in "R&Python".
 *
 * @param {string} t - A term already passed through normalizeText().
 * @returns {RegExp} A global pattern.
 */
function termPattern(t) {
  const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/(?<=[\p{L}\p{N}]) (?=[\p{L}\p{N}])/gu, '[ -]');
  const [joinedBefore, joinedAfter] = t.length === 1 ? ['|(?<![\\p{L}\\p{N}])[a-z]&', '|&[a-z](?![\\p{L}\\p{N}]|#(?!\\p{L})|\\+\\+)'] : ['', ''];
  return new RegExp(`(?<![a-z0-9]${joinedBefore})${escaped}(?![a-z0-9]|#(?!\\p{L})|\\+\\+${joinedAfter})`, 'gu');
}

/**
 * Count boundary-delimited occurrences of `term` in `text`, case-insensitively.
 * A boundary means the term is not flanked by an alphanumeric character, so
 * "java" does not match inside "javascript" yet "c++", "ci/cd" and "node.js"
 * still match around their symbols (see termPattern() for "c" next to "c++").
 *
 * @param {string} term - Surface form to find.
 * @param {string} text - Haystack.
 * @returns {number} Occurrence count.
 */
export function countOccurrences(term, text) {
  const t = normalizeText(term);
  if (!t) return 0;
  const hay = normalizeText(text);
  const matches = hay.match(termPattern(t));
  return matches ? matches.length : 0;
}

/**
 * Conservative singular/plural variants of a term. An "s" is never stripped
 * from a token of three characters or fewer (aws -> aw, k8s -> k8, js -> j are
 * meaningless), and one is appended only from three characters up: that is
 * where the acronyms a CV pluralizes sit (llm -> llms, api -> apis, gpu ->
 * gpus), while a two-letter "+s" is often another word (it -> its, hr -> hrs).
 * It only ever ADDS a candidate form; boundary-aware counting keeps these from
 * creating false positives (the "kubernete" form never hits "kubernetes").
 *
 * @param {string} term - Keyword or synonym.
 * @returns {string[]} Distinct candidate forms.
 */
export function variantForms(term) {
  const t = normalizeText(term);
  const forms = new Set([t]);
  if (t.length < 3) return [...forms];
  if (!t.endsWith('s')) forms.add(t + 's');
  else if (t.length > 3) forms.add(t.slice(0, -1));
  return [...forms];
}

// Build unambiguous reverse-alias equivalence groups from skill-extract's
// CANONICAL table so AT-least equivalent surface spellings (e.g. ".NET"<->"dotnet",
// "C#"<->"C Sharp", "scikit-learn"<->"sklearn", "Hugging Face"<->"HuggingFace")
// match consistently without duplicating synonym tables or pulling everyday verbs.
// 'fine-tuning': its "fine tuning" spelling is ordinary funnel/ops prose, and
// skill-extract only recognizes the skill in context (FINE_TUNING_PATTERN), so
// it never expands unconditionally.
const AMBIGUOUS_LOWER_CANONICAL = new Set(['go', 'excel', 'fine-tuning']);
// Skills whose bare display name is an everyday word ("programmatic access to
// the API"): their media aliases stay equivalent to each other, but the bare
// name itself is not added as a search term.
const BARE_NAME_EXCLUDED = new Set(['programmatic']);
const CANONICAL_GROUPS = new Map();
for (const [alias, canon] of Object.entries(CANONICAL)) {
  const canonKey = normalizeText(canon);
  if (AMBIGUOUS_LOWER_CANONICAL.has(canonKey)) continue;
  let group = CANONICAL_GROUPS.get(canonKey);
  if (!group) {
    group = new Set(BARE_NAME_EXCLUDED.has(canonKey) ? [] : [canonKey]);
    CANONICAL_GROUPS.set(canonKey, group);
  }
  group.add(normalizeText(alias));
}

/**
 * All surface forms to search for a keyword: its own plural variants plus the
 * variants of every member of any synonym group or canonical skill alias group
 * one of those forms belongs to, so `LLMs` reaches `LLM` and `scikit-learn`
 * reaches `sklearn`.
 *
 * @param {string} keyword - JD keyword.
 * @returns {string[]} Distinct surface forms.
 */
export function expandTerms(keyword) {
  const k = normalizeText(keyword);
  const forms = variantForms(k);
  const terms = new Set(forms);
  for (const group of SYNONYMS) {
    if (!forms.some((form) => group.includes(form))) continue;
    for (const member of group) {
      if (member === k) continue;
      for (const v of variantForms(member)) terms.add(v);
    }
  }
  const canonKey = normalizeText(canonicalize(k));
  if (canonKey === 'go') {
    terms.add('golang');
  } else {
    const aliasGroup = CANONICAL_GROUPS.get(canonKey);
    if (aliasGroup) {
      for (const member of aliasGroup) {
        if (member === k) continue;
        for (const v of variantForms(member)) terms.add(v);
      }
    }
  }
  return [...terms];
}

/**
 * Total boundary-aware occurrences of a keyword across all its surface forms.
 *
 * @param {string} keyword - JD keyword.
 * @param {string} text - CV text.
 * @returns {number} Occurrence count.
 */
export function keywordCount(keyword, text) {
  const hay = normalizeText(text);
  // Collect every match span across all surface forms, then count the spans
  // that do not overlap: "React.js" and its variant forms hit the same text.
  const spans = [];
  for (const term of expandTerms(keyword)) {
    const t = normalizeText(term);
    if (!t) continue;
    for (const m of hay.matchAll(termPattern(t))) spans.push([m.index, m.index + m[0].length]);
  }
  spans.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  let total = 0;
  let end = -1;
  for (const [from, to] of spans) {
    if (from >= end) { total++; end = to; }
  }
  return total;
}

// A skill qualifier can itself be a list. Split only between skills so a
// label such as "Measurement (oscilloscope, spectrum analyzer)" stays intact.
function splitCvSkillTerms(text) {
  const items = [];
  let start = 0;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')') depth = Math.max(0, depth - 1);
    else if (!depth && /[,;|]/.test(text[i])) {
      items.push(text.slice(start, i));
      start = i + 1;
    }
  }
  items.push(text.slice(start));
  return items;
}

// Read structure rather than delete selected HTML with filtering regexes. A
// raw-text body ends at an appropriate end tag even when that tag has stray
// attributes or a slash. Quotes in ordinary attributes can contain > and <.
// This is a text extractor for local CVs, not an HTML sanitizer.
function cvHtmlSections(html) {
  const source = String(html || '');
  const output = [];
  let heading = null;
  const emit = text => (heading ? heading.parts : output).push(text);
  const endHeading = () => {
    if (!heading) return;
    output.push(`\n${'#'.repeat(heading.level)} ${heading.parts.join('').replace(/\s+/g, ' ').trim()}\n`);
    heading = null;
  };
  let rawTag = null;
  let at = 0;
  while (at < source.length) {
    const open = source.indexOf('<', at);
    if (open === -1) {
      if (!rawTag) emit(source.slice(at).replace(/\s+/g, ' '));
      break;
    }
    if (!rawTag) emit(source.slice(at, open).replace(/\s+/g, ' '));
    if (!rawTag && source.startsWith('<!--', open)) {
      const end = /--!?>/g;
      end.lastIndex = open + 4;
      const match = end.exec(source);
      at = match ? end.lastIndex : source.length;
      continue;
    }
    // Only a name immediately after < or </ starts an element. In raw text,
    // unrelated < characters must not swallow the real closing tag later.
    const tag = /^<(\/?)([a-z][a-z0-9:-]*)(?=[\t\n\f\r />])/i.exec(source.slice(open));
    if (!tag) {
      if (!rawTag) emit('<');
      at = open + 1;
      continue;
    }
    const closing = Boolean(tag[1]);
    const name = tag[2].toLowerCase();
    if (rawTag && (!closing || name !== rawTag)) {
      at = open + 1;
      continue;
    }
    let quote = null;
    let end = open + tag[0].length;
    for (; end < source.length; end++) {
      const char = source[end];
      if (quote) {
        if (char === quote) quote = null;
      } else if (char === '"' || char === "'") quote = char;
      else if (char === '>') break;
    }
    if (end === source.length) break;
    at = end + 1;
    if (rawTag) {
      rawTag = null;
      emit(' ');
    } else if (!closing && (name === 'script' || name === 'style')) {
      rawTag = name;
      emit(' ');
    } else if (/^h[1-6]$/.test(name)) {
      endHeading();
      if (!closing) heading = { level: Number(name[1]), parts: [] };
    } else if (['br', 'p', 'li', 'div', 'ul', 'ol', 'section', 'article', 'header', 'footer', 'table', 'tr', 'td', 'th', 'dl', 'dt', 'dd', 'hr'].includes(name)) {
      emit('\n');
    }
    // Inline tags contribute no separator: Post<strong>gre</strong>SQL is
    // one word. Whitespace already present in the text is preserved.
  }
  endHeading();
  return output.join('').split('\n').map(line => htmlToText(line)).join('\n');
}

/**
 * CV skills not named by any JD keyword. This is a review list, never a score.
 * Read explicit Skills / Core Competencies sections, not terms inferred from
 * experience prose. Keep the CV's spelling, including non-vocabulary skills.
 *
 * @param {string[]} keywords
 * @param {string} cvText - Markdown, or HTML when options.html is true.
 * @param {{html?: boolean}} [options]
 * @returns {string[]}
 */
export function cvTermsNotInJd(keywords, cvText, { html = false } = {}) {
  const text = html ? cvHtmlSections(cvText) : collapseMarkdownLinks(
    String(cvText || '').replace(/<!--[\s\S]*?-->/g, ' '));
  const terms = new Map();
  let skillsLevel = null;
  let fence = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = normalizePandocLine(raw).trim();
    const marker = /^(`{3,}|~{3,})/.exec(line);
    if (marker) {
      const run = marker[1].trim();
      if (!fence) fence = run;
      else if (run[0] === fence[0] && run.length >= fence.length && !line.slice(run.length).trim()) fence = null;
      continue;
    }
    if (fence) continue;
    const headingMarker = /^(#{1,6})\s/.exec(line);
    if (headingMarker) {
      const level = headingMarker[1].length;
      const heading = headingText(line, level);
      // A trailing colon (`## Skills:`, `## Core Competencies：`) is punctuation,
      // not part of the name — the same reading isExperienceHeading() gives an
      // Experience heading (#9545). Without it the section was never read and
      // the review list came back empty, which reads as "nothing missing".
      // With the colon outside the emphasis (`## *Skills*:`) toPlainText left
      // the asterisks around the name, so a wrapper the colon removal exposes
      // is stripped too.
      const title = String(heading ?? '').normalize('NFC').trim().replace(/\s*[:\uFF1A]$/, '')
        .replace(/^(\*{1,3}|_{1,3})(\S(?:.*?\S)?)\1$/, '$2').trim();
      if (/^(?:skills?|technical skills|core competencies|competencies)$/i.test(title)) {
        skillsLevel = skillsLevel === null ? level : Math.min(skillsLevel, level);
      }
      else if (skillsLevel !== null && level <= skillsLevel) skillsLevel = null;
      continue;
    }
    if (skillsLevel === null || /^(?:[-*_]\s*){3,}$/.test(line)) continue;
    const visible = line.replace(/^(?:[-*+]\s+|\d+[.)]\s+)/, '')
      .replace(/(?<!\\)(\*\*|__)/g, '')
      .replace(/(`+)([^`]+)\1/g, '$2')
      .replace(/(?<![\w\\])([*_])(?=\S)(.+?\S|\S)\1(?!\w)/g, '$2');
    const items = toPlainText(visible).replace(/^[^:]+:\s*/, '');
    for (const item of splitCvSkillTerms(items)) {
      const term = item.trim();
      const key = normalizeText(term);
      if (key && !terms.has(key)) terms.set(key, term);
    }
  }
  // The review is the opposite direction from coverage: is this CV term
  // named within any one JD keyword? Do not join distinct JD keywords.
  return [...terms.values()].filter(term =>
    !keywords.some(keyword => keywordCount(term, keyword) > 0));
}

/**
 * Core coverage analysis. Pure: no I/O. One occurrence counts as present.
 *
 * @param {string[]} keywords - JD keywords (order preserved, case-insensitively de-duped).
 * @param {string} cvText - Raw CV text to scan.
 * @returns {{total:number, presentCount:number, coveragePct:number,
 *            present:string[], missing:string[]}}
 */
export function analyzeCoverage(keywords, cvText) {
  const seen = new Set();
  const cleaned = [];
  for (const raw of keywords || []) {
    const k = String(raw).trim();
    if (!k) continue;
    const key = normalizeText(k);
    if (seen.has(key)) continue;
    seen.add(key);
    cleaned.push(k);
  }

  const present = [];
  const missing = [];
  for (const k of cleaned) {
    if (keywordCount(k, cvText || '') > 0) present.push(k);
    else missing.push(k);
  }

  const total = cleaned.length;
  const presentCount = present.length;
  const coveragePct = total === 0 ? 0 : Math.round((presentCount / total) * 100);
  return { total, presentCount, coveragePct, present, missing };
}

/**
 * The keyword section's heading as each evaluation mode writes it. Only
 * modes/oferta.md, modes/ar/fursah.md and modes/ja/kyujin.md use the English
 * title; the other sixteen modes translate it, so their reports had no block
 * this reader could find and the coverage check modes/pdf.md runs on the
 * tailored CV exited 1 on every one of them.
 *
 * Each title is copied from the mode that writes it, never translated here, the
 * sourcing rule ARCHETYPE_LABELS in analyze-patterns.mjs follows. A title stays
 * after its mode changes, because reports already on disk carry it.
 * tests/keyword-match-localized-headings.test.mjs reads every evaluation mode
 * and fails on a keyword heading that is missing here.
 */
export const KEYWORDS_HEADINGS = [
  'Keywords extracted',             // en, ar, ja — modes/oferta.md, modes/ar/fursah.md, modes/ja/kyujin.md
  'Extracted Keywords',             // en — batch/batch-prompt.md (batch workers)
  'Udtrukne nøgleord',              // da — modes/da/oferta.md
  'Extraherade nyckelord',          // sv — modes/sv/annons.md
  'Uttrukne nøkkelord',             // nb — modes/nb/stilling.md
  'Extrahierte Keywords',           // de — modes/de/angebot.md
  'Palabras clave extraídas',       // es — modes/es/oferta.md
  'Mots-cles extraits',             // fr — modes/fr/offre.md
  'निकाले गए Keywords',             // hi — modes/hi/naukri.md
  'Kata kunci terekstraksi',        // id — modes/id/lowongan.md
  'Parole chiave estratte',         // it — modes/it/annuncio.md
  '추출한 키워드',                  // ko — modes/ko/gonggo.md
  'Geextraheerde trefwoorden',      // nl — modes/nl/vacature.md
  'Wyekstrahowane słowa kluczowe',  // pl — modes/pl/oferta.md
  'Keywords extraídas',             // pt — modes/pt/oferta.md
  'Извлечённые ключевые слова',     // ru — modes/ru/oferta.md
  'Çıkarılan Anahtar Kelimeler',    // tr — modes/tr/is-ilani.md
  'Витягнуті ключові слова',        // ua — modes/ua/oferta.md
  'ATS 关键词提取',                 // zh — modes/zh/oferta.md
  'ATS 關鍵字擷取',                 // zh-TW — modes/zh-TW/oferta.md
];

/**
 * Comparison key for a heading title: case, runs of whitespace and Latin or
 * Cyrillic accents are ignored. Accents matter in practice: modes/fr/offre.md
 * writes `Mots-cles`, which French spells with an accent that agents restore
 * (analyze-patterns.mjs meets the same slip as `Archétype`), and Russian is
 * often typed with `е` for `ё`. Only U+0300–U+036F is removed after NFD;
 * Devanagari vowel signs and Hangul jamo lie outside that block, so those
 * titles still compare exactly.
 *
 * @param {string} title - Heading text after the `##`.
 * @returns {string} Comparison key.
 */
function headingKey(title) {
  return normalizeText(title).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

const KEYWORDS_HEADING_KEYS = KEYWORDS_HEADINGS.map(headingKey);

/**
 * Whether a trimmed line opens the keyword section: a level-2 heading whose
 * title is one of KEYWORDS_HEADINGS and does not run on into a longer word, so
 * a suffix such as `(18)` is still accepted, as it always was for the English
 * title.
 *
 * @param {string} line - Trimmed markdown line.
 * @returns {boolean} True for a keyword-section heading.
 */
function isKeywordsHeading(line) {
  const m = /^##\s+(\S.*)$/.exec(line);
  if (!m) return false;
  const title = headingKey(m[1]);
  return KEYWORDS_HEADING_KEYS.some((key) =>
    title.startsWith(key) && !/^[\p{L}\p{N}]/u.test(title.slice(key.length)));
}

// CommonMark 0.31.2 §4.1: three or more of the same character, spaces and tabs
// permitted between them, nothing else on the line.
const THEMATIC_BREAK_RE = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
// CommonMark 0.31.2 §4.5: a fence is three or more backticks or tildes,
// indented no more than three spaces. Opened by one, closed by the same
// character with nothing but whitespace after it.
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

// A list marker on a keyword line: the three ASCII bullets, or an ordered
// marker's digits and its `.`/`)` (CommonMark §5.2 caps those at nine digits).
// The digits must be followed by the punctuation AND a space, so `3D modeling`
// and `Node.js tooling` keep the part a keyword rather than losing their head.
const BULLET_RE = /^(?:[-*+]|\d{1,9}[.)])\s+/;

// CJK ordered-list markers are written with NO space after them ("1、SQL"), so
// they cannot be a bullet and are stripped separately. Peeled from the line
// before splitting rather than dropped after, so the surviving `、` can still do
// its job as a separator on the rest of the line.
const CJK_MARKER_RE = /^(?:\d{1,9}|[〇一二三四五六七八九十百千万]+)\s*、\s*/;

// What separates one keyword from the next.
//
// ASCII comma plus the three non-Latin list commas. U+00B7 MIDDLE DOT is in
// the set ONLY when whitespace sits on both sides of it, because Unicode's
// NamesList records it inside words — a vowel length mark across much of
// Amerindian orthography, and Catalan writes `col·laboració` — so splitting on
// the bare character would break real keywords in half. Requiring the spaces
// keeps those one token and still splits the `SQL · Tableau` shape (#4842).
const LIST_SEPARATOR_RE = /[,、，،]|\s·\s/;

// Sentence-final punctuation a keyword may carry. The ASCII period was already
// stripped; these are the marks the CJK and Devanagari lists close a phrase with.
const TRAILING_PUNCT_RE = /[.。．।]+$/;
const TRAILING_BACKTICKS_RE = /`+$/;
const STARTING_BACKTICKS_RE = /^`+/;

// The line a fence opened at `start` closes on, or -1 when it never closes.
// A closer carries the same character, is AT LEAST as long as the opener, and
// has nothing but whitespace after it (CommonMark 0.31.2 §4.5). The length test
// is what keeps a shorter run of the same character — common inside a block
// that quotes code — from closing the fence early and letting the rest of the
// report leak into the keyword list.
//
// `indented` decides how the closer is matched, and it is the whole subtlety
// (found by CodeRabbit on #5362). A fence indented four or more spaces is an
// INDENTED CODE BLOCK (§4.9), not a fence, so matching the closer on a trimmed
// line made any indented run of the same character close a real fence early —
// and a `## ` heading after it then dropped out of the keyword list silently.
//
// But the two cases cannot both be served by one rule, because an indented
// code block's own closing delimiter is indented too:
//
//   ```            <- real fence (0-3 spaces): closer must be 0-3 spaces
//   SQL
//     ```          <- indented code block delimiter, NOT a closer
//   ## not a heading
//
//   ```            <- real fence
//     SQL          <- indented code block: its closer is indented as well
//     ```
//
// So the closer is matched on the same basis as the opener was: untrimmed when
// the opener sat in the fence's own indentation range, trimmed when the opener
// only matched after trimming (the indented-code-block case, where reading the
// delimiters as fences is what lets the contents through at all).
function indexOfFenceClose(lines, start, open, indented) {
  for (let i = start + 1; i < lines.length; i++) {
    const m = FENCE_RE.exec(indented ? lines[i].trim() : lines[i]);
    if (m && m[1][0] === open[0] && m[1].length >= open.length && !m[2].trim()) return i;
  }
  return -1;
}

/**
 * Pull keywords out of a report's keyword section, opened by any heading in
 * KEYWORDS_HEADINGS. Liberal: accepts bulleted, comma-separated, or
 * one-per-line entries; stops at the next level-2 heading; skips an
 * empty/placeholder parenthetical line. Returns [] if the block is absent.
 *
 * The list shape is whatever the agent that wrote the report chose, so this
 * reads the shapes that actually turn up (#4842): the ASCII comma, the CJK and
 * Arabic list commas, a spaced middle dot, ordered-list markers, a thematic
 * break, and a fenced code block. A fenced block is content rather than
 * structure — the delimiters are skipped and the lines between them are still
 * read — so a `## ` line inside the fence cannot close the section early.
 *
 * @param {string} reportText - Full report markdown.
 * @returns {string[]} Extracted keywords in order.
 */
export function extractKeywords(reportText) {
  const lines = String(reportText || '').split(/\r?\n/);
  const out = [];
  let inBlock = false;

  const collect = (line) => {
    if (!line || /^\(.*\)$/.test(line)) return;
    // Tested before BULLET_RE, or `- - -` would lose its first `- ` and become
    // the keyword "- -". Checked here rather than at the call site so a
    // thematic break inside a fenced list is skipped on the same terms as one
    // outside it — both are a keyword list an agent wrote, not a separator.
    if (THEMATIC_BREAK_RE.test(line)) return;
    const body = line.replace(BULLET_RE, '').replace(CJK_MARKER_RE, '');
    for (const part of body.split(LIST_SEPARATOR_RE)) {
      let kw = part.trim();
      let previous;
      do {
        previous = kw;
        kw = kw
          .replace(STARTING_BACKTICKS_RE, '')
          .replace(TRAILING_BACKTICKS_RE, '')
          .replace(TRAILING_PUNCT_RE, '')
          .trim();
      } while (kw !== previous);
      if (kw) out.push(kw);
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (isKeywordsHeading(line)) { inBlock = true; continue; }
    if (!inBlock) continue;
    if (/^##\s+/.test(line)) break;

    // Tested on the trimmed line so a `- - -` rule indented inside a fenced
    // list is recognised the same as one at the margin.
    if (THEMATIC_BREAK_RE.test(line)) continue;

    // A delimiter that matches on the RAW line sits in the fence's own 0-3
    // space range, so its closer must too. One that only matches after trimming
    // is an indented code block, whose closer is indented as well.
    const marker = FENCE_RE.exec(line);
    if (marker) {
      if (/^`{3,}.+`{3,}$/.test(line)) {
        collect(line);
        continue;
      }

      // The closer is looked up rather than tracked forward, so a fence the
      // report never closes cannot swallow every section after it: with no
      // closer the opener is skipped and the section still ends at
      // the next heading, as it did before.
      const close = indexOfFenceClose(lines, i, marker[1], !FENCE_RE.test(lines[i]));
      if (close > i) {
        for (let k = i + 1; k < close; k++) collect(lines[k].trim());
        i = close;
        continue;
      }
      continue;
    }

    collect(line);
  }
  return out;
}

/**
 * The report's archived job description: the text under
 * `## Job Description (archived verbatim)` up to the next report section, or
 * the `jds/` file that section points to (modes/oferta.md, JD archival).
 *
 * The section ends at a known report heading (NEXT_REPORT_SECTION_RE, the
 * boundary check-jd-archive.mjs uses), not at any `## ` line: a posting pasted
 * verbatim keeps its own `## Requirements` or `## Responsibilities` headings,
 * and cutting there dropped every skill listed under them.
 *
 * @param {string} reportText - Full report markdown.
 * @param {string} root - Directory that holds `jds/`.
 * @returns {string} The JD text, or '' when the report has no archive.
 */
export function archivedJdText(reportText, root) {
  const text = String(reportText || '');
  const m = /^## Job Description\b[^\n]*\n/m.exec(text);
  if (!m) return '';
  const rest = text.slice(m.index + m[0].length);
  const end = rest.search(NEXT_REPORT_SECTION_RE);
  const body = end === -1 ? rest : rest.slice(0, end);
  const section = body.trim();
  if (!/^See jds\/\S+ for the full archive\b/.test(section)) return body;
  const pointer = /^See (jds\/[A-Za-z0-9][\w.-]*) for the full archive\b/.exec(section);
  if (!pointer) return '';
  const jdPath = join(root, pointer[1]);
  return existsSync(jdPath) ? readFileSync(jdPath, 'utf-8') : '';
}

/**
 * Strip HTML to plain text (zero-dependency) so a tailored CV emitted as HTML
 * (e.g. /tmp/cv-{candidate}-{company}.html from pdf mode) can be scanned as the
 * final, sent document. Removes script/style blocks, drops tags, and decodes
 * character references in the remaining text.
 *
 * @param {string} html - HTML source.
 * @returns {string} Visible text.
 */
export function htmlToText(html) {
  const text = String(html || '')
    // Strip comments first so a comment can't shelter a tag from the strips below.
    .replace(/<!--[\s\S]*?-->/g, ' ')
    // Match the full opening tag (incl. attributes) before the lazy body, and
    // accept whitespace or attributes in the closing tag, as browsers do (</script\t\n bar>).
    // The {0,256} cap keeps a long run of unclosed end tags linear.
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\b[^>]{0,256}>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\b[^>]{0,256}>/gi, ' ')
    .replace(/<([^>]*)(>?)/g, (tag, body, close) => (close && body ? ' ' : tag));
  return decodeEntities(text).replace(/\s+/g, ' ').trim();
}

/**
 * Render an analyzeCoverage() result as a ready-to-paste report section.
 *
 * @param {ReturnType<typeof analyzeCoverage> & {cvTermsNotInJd?: string[]}} result - Coverage result.
 * @param {string} [sourceLabel] - Human label for the scanned document.
 * @returns {string} Markdown block.
 */
export function formatCoverageMarkdown(result, sourceLabel, keywordNote) {
  const { coveragePct, presentCount, total, present, missing } = result;
  const out = [
    '## Keyword Coverage',
    '',
    `**ATS coverage: ${coveragePct}%** (${presentCount}/${total} keywords present)`,
    '',
  ];
  if (sourceLabel) out.push(`_Scanned: ${sourceLabel}._`, '');
  if (keywordNote) out.push(`_${keywordNote}_`, '');
  out.push(`**Present (${present.length}):** ${present.join(', ') || '—'}`, '');
  out.push(
    `**Missing (${missing.length}):** ${missing.join(', ') || '—'}`,
    '',
    'Missing means the keyword was not matched by this check. Your CV may describe the skill in other words.',
    '',
    '> Diagnostic only. Add a missing keyword **only** if it reflects real ' +
      'experience — reformulated from your background, never fabricated.',
    '',
  );
  if (Array.isArray(result.cvTermsNotInJd)) {
    out.push(
      '### In your CV, not named in this JD (review, keep the differentiators)',
      '',
      result.cvTermsNotInJd.join(', ') || 'None found in the recognized skills / competencies sections.',
      '',
      'Informational only. These terms do not change coverage. Keep relevant strengths even when the JD does not name them.',
      '',
    );
  }
  return out.join('\n');
}

// Same caps as fetch-jd.mjs.
const TEXT_CAP = 20_000;
const TIMEOUT_MS = 15_000;

const USAGE =
  'Usage: node keyword-match.mjs <report-file> | --url <posting-url> | --jd-text <file> [--cv <path>] [--json]';

const MIXED_SOURCES =
  'use exactly one of <report>, --url, --jd-text';

const REFUSE_BETTER_SOURCE =
  'Provide a better link, or pass --jd-text <file> with the pasted description.';

/**
 * @typedef {{ kind: 'report', reportPath: string }
 *   | { kind: 'url', url: string }
 *   | { kind: 'jd-text', textPath: string }} MatchInput
 */

/**
 * @typedef {'report' | 'archived-jd' | 'url' | 'jd-text'} KeywordSource
 */

/**
 * @typedef {{ ok: true, text: string, title: string | null, ats: string | null }
 *   | { ok: false, code: 'fetch-miss' | 'insufficient' | 'unavailable' | 'empty-input',
 *       message: string, url?: string }} JdBody
 */

/**
 * @typedef {{
 *   input: MatchInput | null,
 *   cvPath: string | null,
 *   jsonMode: boolean,
 *   selfTest: boolean,
 * }} CliArgs
 */

/**
 * @param {string} jdText
 * @returns {string[]}
 */
export function keywordsFromJdText(jdText) {
  return [...extractSkills(jdText)].sort();
}

/**
 * @param {string} url
 * @param {null | { text: string, title?: string, ats?: string, closed?: boolean, evidence?: string }} fetchResult
 * @param {{ code: string, error?: string } | null} [failure]
 * @returns {JdBody}
 */
export function gateUrlJdResult(url, fetchResult, failure = null) {
  if (fetchResult?.closed) {
    return {
      ok: false,
      code: 'unavailable',
      url,
      message: `Posting looks unavailable (the ATS says it is closed: ${fetchResult.evidence}).`,
    };
  }
  if (!fetchResult) {
    return {
      ok: false,
      code: 'fetch-miss',
      url,
      message:
        'Could not read JD text from that link via a known ATS API. ' +
        'Provide a direct posting URL that serves JD text, or pass --jd-text <file>.',
    };
  }
  if (failure) {
    if (failure.code === 'unavailable') {
      return {
        ok: false,
        code: 'unavailable',
        url,
        message: `Posting looks unavailable (${failure.error}).`,
      };
    }
    return {
      ok: false,
      code: 'insufficient',
      url,
      message: `JD text from ${url} is too thin to score (${failure.error}). ${REFUSE_BETTER_SOURCE}`,
    };
  }
  return {
    ok: true,
    text: fetchResult.text,
    title: fetchResult.title || null,
    ats: fetchResult.ats || null,
  };
}

/**
 * Fetch JD body for a posting URL through the shared known-API dispatcher.
 * Applies the same sufficiency floor as jd mode (jdFailure). Never opens a browser.
 *
 * @param {string} url
 * @param {{ textCap?: number, timeoutMs?: number }} [opts]
 * @returns {Promise<JdBody>}
 */
export async function resolveUrlJdBody(url, { textCap = TEXT_CAP, timeoutMs = TIMEOUT_MS } = {}) {
  // Dynamic import: browser-extract pulls Playwright via liveness-browser.
  const { fetchJdViaKnownApi, jdFailure } = await import('./browser-extract.mjs');
  const result = await fetchJdViaKnownApi(url, textCap, timeoutMs);
  const failure = result && !result.closed ? jdFailure(result, textCap) : null;
  return gateUrlJdResult(url, result, failure);
}

/**
 * Load --jd-text from a file and apply the same char floor via jdFailure.
 *
 * @param {string} textPath
 * @param {{ textCap?: number }} [opts]
 * @returns {Promise<JdBody>}
 */
export async function resolveJdTextFile(textPath, { textCap = TEXT_CAP } = {}) {
  if (!existsSync(textPath) || !statSync(textPath).isFile()) {
    return {
      ok: false,
      code: 'empty-input',
      message: `JD text file not found: ${textPath}`,
    };
  }
  let text;
  try {
    text = readFileSync(textPath, 'utf-8');
  } catch {
    return {
      ok: false,
      code: 'empty-input',
      message: `Unable to read JD text file: ${textPath}`,
    };
  }
  if (!String(text).trim()) {
    return {
      ok: false,
      code: 'empty-input',
      message: `JD text file is empty: ${textPath}`,
    };
  }
  const { jdFailure } = await import('./browser-extract.mjs');
  const synthetic = { url: textPath, text, bodyText: text, title: '' };
  return gateUrlJdResult(textPath, synthetic, jdFailure(synthetic, textCap));
}

/**
 * @param {string} flag
 * @param {string[]} argv
 * @param {number} i
 * @returns {{ value: string, next: number }}
 */
function takeFlagValue(flag, argv, i) {
  const a = argv[i];
  const eq = a.indexOf('=');
  if (eq !== -1) {
    const value = a.slice(eq + 1);
    if (!value) throw new Error(`Missing value for ${flag}`);
    return { value, next: i };
  }
  const next = argv[i + 1];
  if (!next || next.startsWith('--')) throw new Error(`Missing value for ${flag}`);
  return { value: next, next: i + 1 };
}

/**
 * @param {string[]} argv
 * @returns {CliArgs}
 */
export function parseMatchArgs(argv) {
  let jsonMode = false;
  let cvPath = null;
  let selfTest = false;
  let reportPath = null;
  let url = null;
  let jdTextPath = null;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--self-test') {
      selfTest = true;
      continue;
    }
    if (a === '--json') {
      jsonMode = true;
      continue;
    }
    if (a === '--cv' || a.startsWith('--cv=')) {
      const got = takeFlagValue('--cv', argv, i);
      cvPath = got.value;
      i = got.next;
      continue;
    }
    if (a === '--url' || a.startsWith('--url=')) {
      const got = takeFlagValue('--url', argv, i);
      if (url !== null) throw new Error(MIXED_SOURCES);
      url = got.value;
      i = got.next;
      continue;
    }
    if (a === '--jd-text' || a.startsWith('--jd-text=')) {
      const got = takeFlagValue('--jd-text', argv, i);
      if (jdTextPath !== null) throw new Error(MIXED_SOURCES);
      jdTextPath = got.value;
      i = got.next;
      continue;
    }
    if (a.startsWith('--')) throw new Error(`Unknown option: ${a}`);
    if (reportPath !== null) throw new Error(`Unexpected argument: ${a}`);
    reportPath = a;
  }

  const sourceCount = [reportPath, url, jdTextPath].filter((v) => v != null).length;
  if (!selfTest) {
    if (sourceCount > 1) throw new Error(MIXED_SOURCES);
    if (sourceCount === 0) throw new Error(USAGE);
  }

  /** @type {MatchInput | null} */
  let input = null;
  if (reportPath != null) input = { kind: 'report', reportPath };
  else if (url != null) input = { kind: 'url', url };
  else if (jdTextPath != null) input = { kind: 'jd-text', textPath: jdTextPath };

  return { input, cvPath, jsonMode, selfTest };
}

/**
 * A refusal the CLI prints and exits 1 on. It is thrown rather than followed
 * by process.exit(1) because it can come right after the --url request, and
 * on Windows Node 24 aborts when process.exit() runs right after a request
 * (nodejs/node#56645, the crash in #3788): it prints a libuv assertion and
 * exits with a crash code instead of 1. The entry point prints the message
 * and sets process.exitCode. The refusals before any request keep
 * process.exit().
 */
class KeywordMatchRefusal extends Error {}

/**
 * @param {string} sourceLabel
 * @returns {never}
 */
function refuseNoSkills(sourceLabel) {
  throw new KeywordMatchRefusal(`No known skills found in JD text from ${sourceLabel}. ${REFUSE_BETTER_SOURCE}`);
}


/**
 * Resolve keywords + provenance for any MatchInput.
 *
 * @param {MatchInput} input
 * @param {string} root
 * @returns {Promise<{ keywords: string[], keywordSource: KeywordSource,
 *                     keywordNote: string | null, sourceUrl?: string,
 *                     reportArg?: string }>}
 */
export async function resolveKeywords(input, root) {
  if (input.kind === 'url') {
    const body = await resolveUrlJdBody(input.url);
    if (!body.ok) throw new KeywordMatchRefusal(body.message);
    const keywords = keywordsFromJdText(body.text);
    if (!keywords.length) refuseNoSkills(input.url);
    return {
      keywords,
      keywordSource: 'url',
      keywordNote:
        `Keywords: ${keywords.length} taken from the posting JD text (skill vocabulary).`,
      sourceUrl: input.url,
    };
  }

  if (input.kind === 'jd-text') {
    const textPath = resolveUserPath(input.textPath, root);
    const body = await resolveJdTextFile(textPath);
    if (!body.ok) {
      console.error(body.message);
      process.exit(1);
    }
    const keywords = keywordsFromJdText(body.text);
    if (!keywords.length) refuseNoSkills(textPath);
    return {
      keywords,
      keywordSource: 'jd-text',
      keywordNote:
        `Keywords: ${keywords.length} taken from pasted JD text (skill vocabulary).`,
    };
  }

  const reportArg = input.reportPath;
  const reportPath = resolveUserPath(reportArg, root);
  if (!existsSync(reportPath) || !statSync(reportPath).isFile()) {
    console.error(`Report not found: ${reportArg} (looked for ${reportPath}).`);
    if (!isAbsolute(reportArg) && !/^\.\.?(?:[\\/]|$)/.test(reportArg)) {
      console.error(`A relative path is read from the data root. For a file in the current directory, pass ./${reportArg}.`);
    }
    console.error(`Example: node keyword-match.mjs ${shellExampleArg(join(getCareerOpsRoot(), 'reports', '001-role.md'))}`);
    process.exit(1);
  }

  let reportText;
  try {
    reportText = readFileSync(reportPath, 'utf-8');
  } catch {
    console.error(`Unable to read report: ${reportArg}`);
    process.exit(1);
  }

  let keywords = extractKeywords(reportText);
  /** @type {KeywordSource} */
  let keywordSource = 'report';
  let keywordNote = null;

  if (keywords.length === 0) {
    keywords = keywordsFromJdText(archivedJdText(reportText, root));
    if (keywords.length === 0) {
      console.error(
        'No "## Keywords extracted" block found (or it is empty), and no known skills were found under ' +
        '"## Job Description (archived verbatim)". Add the 15-20 keyword section to the report and rerun.');
      process.exit(1);
    }
    keywordSource = 'archived-jd';
    keywordNote =
      `Keywords: ${keywords.length} taken from the archived job description, because the report has no ` +
      'keyword section. Only names in the skill vocabulary are found, so add the 15-20 keyword section to the report.';
    console.error(
      `⚠️  ${reportArg} has no "## Keywords extracted" section. Scoring ${keywords.length} skills read from the archived ` +
      'job description instead. Tell the user, and add the keyword section to the report.');
  }

  return { keywords, keywordSource, keywordNote, reportArg };
}

/**
 * Built-in deterministic assertions (no I/O, no network). Exits 0 on success,
 * 1 on failure. Used by CI via `node keyword-match.mjs --self-test`.
 */
function runSelfTest() {
  const cv = [
    'Senior engineer. Built Python services with FastAPI. Python remains my primary language.',
    'Deployed on k8s. Owned CI/CD pipelines. Wrote C++ modules and some JavaScript.',
    'Strong in machine  learning and PostgreSQL. Set up observability once.',
  ].join('\n');
  const keywords = ['Python', 'FastAPI', 'Kubernetes', 'CI/CD', 'C++',
    'Machine Learning', 'Postgres', 'observability', 'Java', 'gRPC'];
  const r = analyzeCoverage(keywords, cv);

  const failures = [];
  if (!r.present.includes('Python')) failures.push('exact hit (Python)');
  if (!r.present.includes('Kubernetes')) failures.push('synonym k8s->Kubernetes');
  if (!r.present.includes('Machine Learning')) failures.push('case/space variant');
  if (!r.present.includes('C++')) failures.push('symbol keyword C++');
  if (!r.present.includes('CI/CD')) failures.push('symbol keyword CI/CD');
  if (!r.present.includes('Postgres')) failures.push('synonym postgresql->Postgres');
  if (r.present.includes('Java')) failures.push('word boundary (Java matched JavaScript)');
  if (!r.missing.includes('Java')) failures.push('Java should be missing');
  if (!r.missing.includes('gRPC')) failures.push('gRPC should be missing');
  if (!r.present.includes('observability')) failures.push('one mention of observability must count as present');
  if (r.coveragePct !== 80) failures.push(`coverage % = ${r.coveragePct} (expected 80)`);
  if (variantForms('aws').includes('aw')) failures.push('variantForms truncated acronym aws->aw');
  if (htmlToText('<style>.x{}</style><p>Python &amp; <b>gRPC</b></p>') !== 'Python & gRPC') {
    failures.push('htmlToText strip/decode');
  }

  const fromJd = keywordsFromJdText('Experience with Python and Docker required.');
  if (!fromJd.includes('Python') || !fromJd.includes('Docker')) {
    failures.push('keywordsFromJdText misses known skills');
  }
  if (JSON.stringify(fromJd) !== JSON.stringify([...fromJd].sort())) {
    failures.push('keywordsFromJdText must sort');
  }

  const thinGate = gateUrlJdResult(
    'https://example.com/jobs/1',
    { text: 'x', title: '' },
    { code: 'empty_text', error: 'extracted 1 chars of JD text (minimum 200)' },
  );
  if (thinGate.ok || thinGate.code !== 'insufficient') failures.push('gateUrlJdResult must refuse thin body');
  if (!thinGate.ok && /ashby|greenhouse|lever/i.test(thinGate.message)) {
    failures.push('gate refuse copy must stay vendor-agnostic');
  }

  const nullGate = gateUrlJdResult('https://example.com/jobs/1', null, null);
  if (nullGate.ok || nullGate.code !== 'fetch-miss') failures.push('gateUrlJdResult must refuse null fetch');

  try {
    parseMatchArgs(['report.md', '--url', 'https://example.com/j']);
    failures.push('parseMatchArgs must reject mixed sources');
  } catch (err) {
    if (!/exactly one/i.test(err?.message || '')) failures.push('parseMatchArgs mixed-source message');
  }

  if (failures.length) {
    console.error(`keyword-match self-test FAILED: ${failures.join('; ')}`);
    process.exit(1);
  }
  console.log('keyword-match self-test OK');
  process.exit(0);
}

/**
 * @param {CliArgs} args
 * @returns {Promise<void>}
 */
async function runKeywordMatch(args) {
  if (args.selfTest) {
    runSelfTest();
    return;
  }
  if (!args.input) {
    console.error(USAGE);
    process.exit(1);
  }

  const resolved = await resolveKeywords(args.input, getCareerOpsRoot());
  const { keywords, keywordSource, keywordNote, sourceUrl } = resolved;

  const cvArg = args.cvPath;
  const cvPath = cvArg
    ? resolveUserPath(cvArg, getCareerOpsRoot())
    : join(getCareerOpsRoot(), 'cv.md');

  // Thrown, not process.exit(1): with --url this runs after the request.
  if (!existsSync(cvPath) || !statSync(cvPath).isFile()) {
    throw new KeywordMatchRefusal(`CV not found: ${cvPath}. Pass --cv <path> to point at your CV.`);
  }

  let rawCv;
  try {
    rawCv = readFileSync(cvPath, 'utf-8');
  } catch {
    throw new KeywordMatchRefusal(`Unable to read CV: ${cvPath}`);
  }
  // The words a reader sees. htmlToText() already drops an HTML CV's hrefs; a
  // markdown CV kept its link targets, so "[modules](https://…/terraform-modules)"
  // counted Terraform as present in cv.md and missing in the same CV as HTML.
  const cvText = /\.html?$/i.test(cvPath) ? htmlToText(rawCv) : collapseMarkdownLinks(rawCv);
  const sourceLabel = cvArg ? basename(cvPath) : 'cv.md (base CV, before per-role tailoring)';

  const result = {
    ...analyzeCoverage(keywords, cvText),
    cvTermsNotInJd: cvTermsNotInJd(keywords, rawCv, { html: /\.html?$/i.test(cvPath) }),
  };
  const payload = {
    ...result,
    keywordSource,
    ...(sourceUrl ? { sourceUrl } : {}),
  };
  console.log(args.jsonMode
    ? JSON.stringify(payload, null, 2)
    : formatCoverageMarkdown(result, sourceLabel, keywordNote));
}

if (isMainModule(import.meta.url)) {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(USAGE);
    process.exit(0);
  }
  let args;
  try {
    args = parseMatchArgs(argv);
  } catch (err) {
    console.error(err?.message || err);
    process.exit(1);
  }
  runKeywordMatch(args).catch((err) => {
    console.error(err instanceof KeywordMatchRefusal
      ? err.message
      : `keyword-match: unexpected error — ${err?.message || err}`);
    // process.exitCode, not process.exit(1), for the reason given at KeywordMatchRefusal.
    process.exitCode = 1;
  });
}
