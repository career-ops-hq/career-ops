/**
 * pipeline-md.mjs — the one parser for data/pipeline.md.
 *
 * The inbox is a checklist, one posting per line:
 *
 *   - [ ] {url} | {company} | {role} [| {location}] [| {compensation}] [| label: …]*
 *
 * Six line shapes are documented across the modes, and only the one
 * `appendToPipeline` writes leads with the URL. The others lead with a report
 * number (`#NNN`, `modes/pipeline.md`), a report link (`[NNN](reports/…)`,
 * `reconcile-pipeline.mjs`), a pre-screen marker (`#--`, `modes/pipeline.md`),
 * or a strikethrough (`~~…~~`, `modes/pipeline.md` and `modes/oferta.md`).
 * A cached-JD row carries `local:jds/{file}.md` where the URL would be.
 *
 * Every reader of the file parses rows here, so two scripts cannot disagree on
 * which line is a posting, where its URL sits, or which rows are finished.
 * A URL comes back without the markdown escapes scan.mjs writes into it.
 * The path comes from `resolvePipelinePath` in path-resolver.mjs.
 */

import { sectionKind } from './pipeline-sections.mjs';

/**
 * The leading checkbox of an entry.
 *
 * Only ` `, `x` and `X` are recognized. `- [!]` marks a URL that could not be
 * fetched, which is not evidence a posting was surfaced.
 *
 * Anchored, because the URL it guards is then matched anywhere in the entry: a
 * hand-written note that happens to contain checkbox syntax mid-sentence and a
 * link would otherwise seed that link and silently bury a live posting. Any
 * leading whitespace (a no-break space or a BOM included) is tolerated and
 * reported as `indented`.
 */
const CHECKBOX_RE = /^(\s*)- \[([ xX])\]\s+/;

/**
 * A labeled trailing segment, as written by `formatPipelineOffer` in scan.mjs
 * (`posted:`, `trust:`, `yrs:`, `note:`) and `appendRankAnnotation` in
 * rank-pipeline.mjs (`rank:`).
 *
 * Labeled segments are appended after the positional columns, so one slides into
 * the location column whenever an offer has neither a location nor a
 * compensation. Used only to reject such a cell as a location.
 *
 * The label set is an ALLOW-LIST. "Any word followed by a colon" does not
 * separate metadata from locations: `Remote: EMEA` / `Remote: Southeast US` are
 * ordinary location values, and reading one as metadata drops it to the bare
 * wildcard key, which then suppresses every city-specific variant of the same
 * role. `score:` is deliberately absent: rank-pipeline.mjs uses that word only
 * in its LLM prompt. Extend this list only alongside a writer that emits the
 * label.
 */
const LABELED_SEGMENT_RE = /^(?:posted|trust|yrs|apply|note|rank):\s/iu;
const APPLY_CELL_RE = /^apply:\s*(https?:\/\/[^\s|]+)\s*$/iu;

/**
 * The `~~…~~` wrapper an expired entry is written with.
 *
 * Matched only at the start of the entry body. `~` is a legal URL character and
 * a `note:` column may carry its own strikethrough, so a line-wide search both
 * truncates real URLs and strips live entries of their pair.
 */
const STRIKETHROUGH_RE = /^~~([\s\S]*?)~~/;

/**
 * A URL inside an entry.
 *
 * Terminates on whitespace and `|` only. `|` cannot appear unencoded in a URL
 * and is this format's cell separator; `~` and `)` must not terminate it, or
 * `~user` paths and parenthesised region suffixes are truncated, and a
 * truncated URL both stops deduping and seeds a bare-origin key.
 *
 * `local:` refs are not matched here; see LOCAL_JD_REF.
 */
const URL_RE = /https?:\/\/[^\s|]+/;

/**
 * A cached-JD reference in place of the posting URL. Only this exact shape
 * counts: any other non-http(s) cell is not a reference.
 */
export const LOCAL_JD_REF = /^local:jds\/[A-Za-z0-9._-]+\.md$/;

/**
 * Parse one line of pipeline.md.
 *
 * The body is whatever follows the checkbox, unwrapped when the entry is struck
 * out, so every caller sees the same cell sequence either way. An unclosed
 * wrapper still reads as expired: the opening `~~` is the marker.
 *
 * @param {string} line - One raw line (a trailing `\r` is tolerated).
 * @returns {{indented: boolean, checked: boolean, expired: boolean, body: string, cells: string[]}|null}
 *   Null when the line is not an entry.
 */
export function parsePipelineEntry(line) {
  const checkbox = CHECKBOX_RE.exec(String(line ?? ''));
  if (!checkbox) return null;
  const rest = line.slice(checkbox[0].length).replace(/\r$/, '');
  let body = rest;
  let expired = false;
  if (rest.startsWith('~~')) {
    const closed = STRIKETHROUGH_RE.exec(rest);
    body = closed ? closed[1] : rest.slice(2);
    expired = true;
  }
  return {
    indented: checkbox[1] !== '',
    checked: checkbox[2] !== ' ',
    expired,
    body,
    cells: body.split('|').map((cell) => cell.trim()),
  };
}

/**
 * The http(s) URL of an entry, wherever it sits. An expired entry still has one.
 *
 * @param {ReturnType<typeof parsePipelineEntry>} entry
 * @returns {string|null}
 */
export function entryUrl(entry) {
  const url = entry ? URL_RE.exec(entry.body)?.[0] : null;
  return url ? unescapeMarkdownField(url) : null;
}

/**
 * The optional `apply: {url}` segment of an entry, unescaped, or null.
 *
 * @param {ReturnType<typeof parsePipelineEntry>} entry
 * @returns {string|null}
 */
export function entryApplicationUrl(entry) {
  if (!entry) return null;
  for (const cell of entry.cells) {
    const match = APPLY_CELL_RE.exec(cell);
    if (match) return unescapeMarkdownField(match[1]);
  }
  return null;
}

/**
 * A cell without the markdown escapes scan.mjs writes into it (`\\`, `\[`,
 * `\]`; `sanitizeMarkdownField`, `sanitizePipelineUrl`), for a reader that
 * matches it against the text the scanner saw. Left in a URL, they name another
 * page, since a URL parser reads `\` as `/`, and give the row a dedup key the
 * posting never has. The `|` → `/` swap in a text cell cannot be undone.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function unescapeMarkdownField(value) {
  return String(value ?? '').replace(/\\([\\[\]])/g, '$1');
}

/**
 * The `local:jds/…` cell of an entry, or null.
 *
 * @param {ReturnType<typeof parsePipelineEntry>} entry
 * @returns {string|null}
 */
export function entryLocalRef(entry) {
  return entry?.cells.find((cell) => LOCAL_JD_REF.test(cell)) ?? null;
}

/**
 * The posting an entry names: its URL (or local ref) and the company, role and
 * location cells after it.
 *
 * Company and role are the two cells *after* the URL cell, not cells 1 and 2,
 * since most documented shapes do not lead with the URL. Three shapes yield
 * nothing:
 *
 * - **Indented lines.** One role key suppresses every posting that shares it, so
 *   this stays as strict as the `^- \[` anchor it replaced.
 * - **Expired entries** (`~~…~~`). Strikethrough records the state scan-history
 *   records as `skipped_expired`; seeding a dead posting's role key would let a
 *   dead SF URL bury a live NY req.
 * - **Pre-screen discards** (`#-- | {url} | skipped (…)`). The cell after the
 *   URL is a discard reason, not a company.
 *
 * `location` is the third cell after the URL only in the URL-first shape that
 * `appendToPipeline` writes, and only when that cell is not a labeled segment.
 * A report-led processed entry puts the score there. Otherwise it is `''`
 * (location unknown), which `companyRoleDedupKey` reads as "matches every city".
 *
 * The URL comes back unescaped, like {@link entryUrl}'s; company, role and
 * location come back as written (see {@link unescapeMarkdownField}).
 *
 * @param {ReturnType<typeof parsePipelineEntry>} entry
 * @returns {{url: string, company: string, role: string, location: string}|null}
 */
export function entryPosting(entry) {
  if (!entry || entry.indented || entry.expired) return null;
  const { cells } = entry;
  if (cells[0].startsWith('#--')) return null;
  const urlIndex = cells.findIndex((cell) => URL_RE.test(cell) || LOCAL_JD_REF.test(cell));
  if (urlIndex === -1) return null;
  const [company = '', role = '', third = ''] = cells.slice(urlIndex + 1);
  const location = urlIndex === 0 && !LABELED_SEGMENT_RE.test(third) ? third : '';
  return { url: unescapeMarkdownField(cells[urlIndex]), company, role, location };
}

/**
 * The section a heading line leaves the reader in.
 *
 * Heading depth decides what a heading does. `##` opens a section (Pending,
 * Processed, or one this file does not know, `null`); a deeper heading is a
 * subdivision inside the current section; a shallower one (`#`) outranks a
 * section and ends it. Section names are the localized pairs in
 * pipeline-sections.mjs.
 *
 * @param {string} line
 * @param {'pending'|'processed'|null} current
 * @returns {'pending'|'processed'|null}
 */
function sectionAfter(line, current) {
  const heading = /^(#+)[ \t]/.exec(line);
  if (!heading || heading[1].length > 2) return current;
  return heading[1].length === 2 ? sectionKind(line) : null;
}

/**
 * Every entry of a pipeline.md text, in file order.
 *
 * `finished` is true for a checked row and for any row under the Processed
 * heading: no queue entry is left to duplicate. An open row anywhere else is
 * still actionable.
 *
 * @param {string} text
 * @returns {Array<ReturnType<typeof parsePipelineEntry> & {index: number, line: string, section: 'pending'|'processed'|null, finished: boolean}>}
 */
export function pipelineEntries(text) {
  const out = [];
  let section = null;
  const lines = String(text ?? '').split('\n');
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    section = sectionAfter(line, section);
    const entry = parsePipelineEntry(line);
    if (!entry) continue;
    out.push({ ...entry, index, line, section, finished: entry.checked || section === 'processed' });
  }
  return out;
}

/**
 * The http(s) URLs of every entry, once each, in file order.
 *
 * @param {string} text
 * @returns {string[]}
 */
export function pipelineUrls(text) {
  return [...new Set(pipelineEntries(text).map(entryUrl).filter(Boolean))];
}
