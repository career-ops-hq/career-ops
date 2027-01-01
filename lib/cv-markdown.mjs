/**
 * lib/cv-markdown.mjs — read cv.md's structure through Pandoc-flavored
 * Markdown (#4879).
 *
 * cv-title-check.mjs, verify-cv-structure.mjs and jd-skill-gap.mjs each find
 * cv.md's sections and entries with regexes. Those regexes were written
 * against examples/cv-example.md, and a cv.md converted from a Word file with
 * Pandoc carries the same content in a different shape:
 *
 *   ## **[Professional Experience]{.smallcaps}**
 *
 *   ### **Acme Health, Inc.** --- New York, NY (Remote)
 *
 *   **Senior Director, Platform Engineering**\
 *   **09/2021 -- Present**
 *
 * Every check read that as "no Experience section" and degraded without a
 * word: cv-title-check compared 0 entries and still printed ✅. This module is
 * the one place that knows how to see through that shape, so the three checks
 * cannot drift apart again.
 *
 * Normalization is deliberately split in two:
 *   - normalizePandocLine() keeps structure: it drops hard breaks, unwraps
 *     `[text]{.class}` spans and turns Pandoc's `---` / `--` into the em / en
 *     dash they render as, but leaves `**bold**` and backslash escapes alone,
 *     so a caller can still ask "is this whole line bold?".
 *   - toPlainText() is for a value the caller has already located (a heading,
 *     a title, a dates line): it removes emphasis markers and unescapes.
 * Unescaping last matters: `\*\*` is a literal pair of asterisks, and turning
 * it into `**` before the bold test would invent emphasis that isn't there.
 *
 * Imports only lib/cv-section-aliases.mjs, a table with no imports of its
 * own, so doctor.mjs can use it without pulling in a check.
 */
import { aliasSectionKey } from './cv-section-aliases.mjs';

// A whole line of three or more `-`, `*` or `_` is a thematic break (or YAML
// front matter), and a line starting with `|` is a table row. Neither is prose
// Pandoc would have smartened, so their dashes are left alone.
const THEMATIC_BREAK_RE = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
const TABLE_ROW_RE = /^\s*\|/;

/**
 * Unwrap Pandoc spans and hard breaks while preserving emphasis and punctuation.
 *
 * @param {string} line
 * @returns {string}
 */
export function unwrapPandocLine(line) {
  let s = String(line ?? '').replace(/\r$/, '');
  // Hard line break: a single trailing backslash. `\\` at the end is an
  // escaped literal backslash, not a break.
  s = s.replace(/(?<!\\)((?:\\\\)*)\\\s*$/, '$1');
  // Bracketed span with attributes: `[Experience]{.smallcaps}` → `Experience`.
  return s.replace(/\[([^\]\n]*)\]\{[^}\n]*\}/g, '$1');
}

/** Normalize one line of Pandoc Markdown, including its smart dashes. */
export function normalizePandocLine(line) {
  let s = unwrapPandocLine(line);
  if (!THEMATIC_BREAK_RE.test(s) && !TABLE_ROW_RE.test(s)) {
    // Pandoc's smart typography: `---` is an em dash, `--` an en dash.
    s = s.replace(/(?<!-)---(?!-)/g, '—').replace(/(?<!-)--(?!-)/g, '–');
  }
  return s;
}

/** Decode Markdown punctuation escapes after structural markers are removed. */
export function unescapeMarkdownPunctuation(text) {
  return text.replace(/\\([!-/:-@[-`{-~])/g, '$1');
}

/**
 * Plain text of an already-located value: emphasis markers removed, backslash
 * escapes (`\|`, `\$`, `\*`, ...) resolved, whitespace collapsed.
 *
 * @param {string} text
 * @returns {string}
 */
export function toPlainText(text) {
  const unbolded = String(text ?? '')
    // Underscores inside a word (acme__labs) are literal, even in a bold span.
    .replace(/(?<![\\\p{L}\p{N}_])__(?!\s)(.+?)(?<![\\\s])__(?![\p{L}\p{N}_])/gu, '$1')
    .replace(/(?<!\\)\*\*/g, '')
    .trim();
  return unescapeMarkdownPunctuation(stripItalicWrapper(unbolded))
    .replace(/\s+/g, ' ')
    .trim();
}

// A value italic from end to end (`*September 2024 - Present*`, `_2020_`, or
// what `***x***` leaves once the bold pair is gone) loses its wrapper. Only a
// single run is stripped: `*A* and *B*`, an escaped closer (`*x\*`) and a
// marker touching whitespace (`* x *`) are not emphasis spans, so they stay.
function stripItalicWrapper(s) {
  const m = s.match(/^([*_])(?!\s)(.*?)(?<![\s\\])\1$/s);
  if (!m || m[2] === '') return s;
  const inner = m[2];
  if (new RegExp(`(?<!\\\\)\\${m[1]}`).test(inner)) return s;
  return inner;
}

// The Markdown source of an ATX heading of exactly `level`, or null when
// `line` is not one. Pandoc's trailing attribute block
// (`{#experience .unnumbered}`) and optional closing hashes are dropped;
// links, emphasis and backslash escapes are left as written.
function headingSource(line, level) {
  const m = String(line ?? '').match(new RegExp(`^ {0,3}#{${level}}\\s+(.+?)\\s*$`));
  if (!m) return null;
  return m[1]
    .replace(/\s*\{[^}]*\}\s*$/, '')
    .replace(/\s+#+\s*$/, '');
}

/**
 * The plain text of an ATX heading of exactly `level`, or null when `line` is
 * not one. Pandoc's trailing attribute block (`{#experience .unnumbered}`) and
 * optional closing hashes are dropped.
 *
 * @param {string} line a line already passed through normalizePandocLine()
 * @param {number} level
 * @returns {string|null}
 */
export function headingText(line, level) {
  const source = headingSource(line, level);
  return source === null ? null : toPlainText(source);
}

/**
 * headingText() with each markdown link read as its text:
 * `### [Acme](https://acme.example) — Remote` reads as `Acme — Remote`.
 *
 * Links are read from the heading's source. The closing hashes and the
 * attribute block are gone by then, so a link label ending in `#` or `{US}`
 * keeps it. Backslash escapes are still unresolved, as in cv-title-check.mjs:
 * once `\[Acme\]` is unescaped it reads as a link.
 *
 * @param {string} line a line already passed through normalizePandocLine()
 * @param {number} level
 * @returns {string|null}
 */
export function headingTextWithoutLinks(line, level) {
  const source = headingSource(line, level);
  return source === null ? null : toPlainText(stripMarkdownLinks(source));
}

/**
 * The plain text of a line that is bold from end to end (`**Job Title**`), or
 * null. A line that is only partly bold (`**Title** · 2020`) is not a title
 * line.
 *
 * A trailing italic qualifier (`**Lyon | 2021 – 2025** *(contract signed in
 * October 2020)*`) is a note about the bold block, not prose mixed into it,
 * so the bold block still reads on its own and the note is dropped with the
 * markup. Before this, that one qualifier sent the whole line to null and the
 * entry it belonged to was never parsed at all.
 *
 * @param {string} line a line already passed through normalizePandocLine()
 * @returns {string|null}
 */
export function boldLineText(line) {
  const m = String(line ?? '').match(/^(\*\*|__)(.+?)\1(?:\s+(?:\*[^*\s][^*]*\*|_[^_\s][^_]*_))?\s*$/);
  if (!m) return null;
  // The lazy group grows past a closing marker to reach the last one on the
  // line, so `**Title** · **2020**` matched as a single span. An unescaped
  // marker of the same kind inside means the line holds several bold runs.
  if (new RegExp(`(?<!\\\\)${m[1] === '**' ? '\\*\\*' : '__'}`).test(m[2])) return null;
  return toPlainText(m[2]);
}

// The Experience section names the checks accept. Matched against the plain
// heading text, so `## **[Professional Experience]{.smallcaps}**` qualifies.
//
// The Spanish aliases close the same gap the English list once had for the
// Spanish market: a cv.md whose Experience section is `## Experiencia Laboral`
// was read as "no Experience section" by every check built on this module
// (cv-title-check, verify-cv-structure), which degraded them to a silent
// non-comparison. `modes/es/` makes the Spanish market a supported one, so
// the section name a Spanish CV actually uses belongs here.
//
// The Chinese names do the same for `modes/zh/` and `modes/zh-TW/`. They are
// the ones generate-pdf.mjs's SECTION_ALIASES already maps to `experience`, in
// both scripts, so a section the PDF build reads as Experience is one these
// checks read too.
//
// The Polish, Portuguese and Italian names follow the same rule: they are the
// ones SECTION_ALIASES maps to `experience` for modes/pl, modes/pt and
// modes/it. A letter written with or without its accent counts, as it does
// there, since that table folds diacritics.
//
// Every other language reads the table itself (lib/cv-section-aliases.mjs):
// isExperienceHeading() also accepts any title it maps to `experience`, so a
// language added there is read here without a second list to keep in step.
// The names below stay for the English variants the table does not carry
// ("Employment History") and for the forms the earlier languages accept.
const EXPERIENCE_HEADING_RE = /^(?:(?:work|professional)\s+)?experience$|^(?:employment|work)\s+history$|^(?:experiencia(?:\s+(?:laboral|profesional))?)$|^(?:工作|专业)(?:经历|经验)$|^(?:工作|專業)(?:經歷|經驗)$|^(?:do[śs]wiadczenie(?:\s+zawodowe)?|przebieg\s+kariery)$|^(?:experi[êe]ncias?(?:\s+profissiona(?:l|is))?|hist[óo]rico\s+profissional)$|^(?:esperienz[ae](?:\s+(?:professional[ei]|lavorativ[ae]))?|percorso\s+professionale)$/i;

/**
 * Human-readable list of names, for warnings and usage text. Not exhaustive:
 * isExperienceHeading() also accepts every title SECTION_ALIASES maps to
 * `experience` (German, French, Dutch, Japanese…), which would make this list
 * too long to print.
 */
export const EXPERIENCE_HEADING_NAMES = [
  'Experience', 'Work Experience', 'Professional Experience', 'Employment History', 'Work History',
  'Experiencia', 'Experiencia Laboral', 'Experiencia Profesional',
  '工作经历', '工作经验', '专业经历', '工作經歷', '工作經驗', '專業經歷',
  'Doświadczenie', 'Doświadczenie zawodowe', 'Przebieg kariery',
  'Experiência', 'Experiência Profissional', 'Experiências Profissionais', 'Histórico Profissional',
  'Esperienza', 'Esperienza professionale', 'Esperienze professionali', 'Esperienza lavorativa', 'Esperienze lavorative', 'Percorso professionale',
];

/**
 * @param {string} text plain heading text
 * @returns {boolean}
 */
export function isExperienceHeading(text) {
  // NFC, so a heading written with combining accents ("Experie\u0302ncia")
  // matches the precomposed names below, as SECTION_ALIASES folds both.
  // A trailing colon ("## Experience:") is punctuation, not part of the name.
  const title = String(text ?? '').normalize('NFC').trim().replace(/\s*[:\uFF1A]$/, '');
  return EXPERIENCE_HEADING_RE.test(title) || aliasSectionKey(title) === 'experience';
}

/**
 * `[text](url)` and `[text](url "title")` → `text`. Only inline links are
 * rewritten; brackets without a following `(…)` stay as written. The rule
 * cv-title-check.mjs uses (#8515), except that an escaped `\[text\](url)`,
 * which Markdown renders as literal text, is left alone.
 *
 * A bracket is escaped when an odd run of backslashes precedes it. In
 * `\\[text](url)` the pair is a literal backslash, so the link still counts.
 *
 * @param {string} text
 * @returns {string}
 */
export function stripMarkdownLinks(text) {
  return String(text ?? '').replace(/(?<!(?<!\\)(?:\\\\)*\\)\[([^\]]*)(?<!(?<!\\)(?:\\\\)*\\)\]\((?:[^()\s]|\([^()\s]*\))*(?:\s+"[^"]*")?\)/g, '$1');
}

/**
 * Split a `### Company {—|–|---|--|-} Location[ · descriptor]` entry heading into
 * its parts, or null when the heading has no separator. `line` is a raw
 * normalized line; anything that is not a level-3 heading returns null.
 *
 * A linked company or location (`### [Acme](https://acme.example) — Remote`)
 * is read as its link text: the markup is not part of the name a payload,
 * an ATS form or the CV studio shows.
 *
 * @param {string} line a line already passed through normalizePandocLine()
 * @returns {{company: string, location: string}|null}
 */
export function parseCompanyHeading(line) {
  const header = headingTextWithoutLinks(line, 3);
  if (header === null) return null;
  // The documented format is `Company — Location[ · descriptor]`, and the
  // descriptor can carry dashes of its own ("… · Series B — fintech"). A `·`
  // is a descriptor boundary only after the company/location separator;
  // before one it is part of the company name ("Acme · Labs — Berlin").
  // Company and location are cut from the original heading so the spacing
  // around `·` stays as written ("Acme·Labs" is not rebuilt as "Acme · Labs").
  const parts = header.split('·');
  let offset = 0;
  for (let i = 0; i < parts.length; i++) {
    const raw = parts[i];
    const start = offset;
    offset += raw.length + 1;
    const part = raw.trim();
    // An em or en dash is the heading's separator; a spaced hyphen can sit
    // inside the company name ("Acme - Health"), so prefer the dash when the
    // part has one and split on a hyphen only otherwise.
    const match = part.match(/^(.+?)\s+(?:—|–)\s+(.+)$/)
      ?? part.match(/^(.+?)\s+-{1,3}\s+(.+)$/);
    if (!match) continue;
    const base = start + (raw.length - raw.trimStart().length);
    return {
      company: header.slice(0, base + match[1].length).trim(),
      location: header.slice(base + part.length - match[2].length).trim(),
    };
  }
  return null;
}

/**
 * Every recognized `## Experience`-style section of cv.md, as arrays of
 * normalized lines (heading excluded). A section runs to the next level-2
 * heading; `###` entries and level-1 headings do not end it.
 *
 * @param {string} cvText raw cv.md content
 * @returns {string[][]}
 */
export function findExperienceSections(cvText) {
  const lines = String(cvText ?? '').replace(/\r\n/g, '\n').split('\n').map(normalizePandocLine);
  const sections = [];
  let current = null;
  for (const line of lines) {
    // A linked heading ("## [Experience](#experience)", as a table-of-contents
    // export writes it) is read as its link text.
    const h2 = headingTextWithoutLinks(line, 2);
    if (h2 !== null) {
      current = isExperienceHeading(h2) ? [] : null;
      if (current) sections.push(current);
      continue;
    }
    if (current) current.push(line);
  }
  return sections;
}
