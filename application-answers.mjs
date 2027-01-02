#!/usr/bin/env node

import { createHash } from 'crypto';
import { readFileSync, writeFileSync } from 'fs';
import { resolve } from 'path';
import { isMainModule } from './lib/is-main-module.mjs';
import { flagValue, hasFlag, validateFlags } from './lib/cli-flags.mjs';
import { localToday } from './lib/local-today.mjs';
import { releaseOrWarn } from './lib/dir-lock.mjs';
import { JD_HEADING_RE, NEXT_REPORT_SECTION_RE } from './lib/jd-archive-section.mjs';
import { acquireReportLock } from './lib/report-lock.mjs';

export const APPLICATION_ANSWERS_HEADING = '## Application Answers';

// The exit code set-status.mjs uses when a row changed since it was read.
const EXIT_SECTION_CHANGED = 3;

const VALID_STATES = new Set(['filled', 'submitted']);
// A level-1/2 Markdown heading closes this section, including tabs, up to
// three leading spaces, and empty headings. Level-3 groups stay inside it.
const ANSWERS_SECTION_END_RE = /^ {0,3}#{1,2}(?:[ \t]+|$)/;

/** The marker of the code block that is open after `line`, or null outside one. */
function fenceAfter(line, fence) {
  if (fence) {
    const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
    return close && close[1][0] === fence[0] && close[1].length >= fence.length ? null : fence;
  }
  const open = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  return open && !(open[1][0] === '`' && open[2].includes('`')) ? open[1] : null;
}

function findUnfencedHeading(text, pattern) {
  let fence = null;
  for (const line of text.matchAll(/^.*$/gm)) {
    const before = fence;
    fence = fenceAfter(line[0], before);
    if (!before && !fence && pattern.test(line[0])) return line;
  }
  return null;
}

/** The marker of a code block that `text` opens and never closes, or null. */
function unclosedFence(text) {
  let fence = null;
  for (const [line] of text.matchAll(/^.*$/gm)) fence = fenceAfter(line, fence);
  return fence;
}

function inline(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function valueText(value) {
  if (Array.isArray(value)) return value.map(inline).filter(Boolean).join(', ');
  return String(value ?? '').trim();
}

function pick(object, keys) {
  for (const key of keys) {
    const value = object?.[key];
    if (Array.isArray(value)) {
      if (value.length > 0) return value;
      continue;
    }
    if (value !== undefined && value !== null && String(value).trim()) return value;
  }
  return '';
}

function list(value) {
  return Array.isArray(value) ? value : [];
}

function normalizeState(state) {
  const normalized = inline(state || 'filled').toLowerCase();
  if (!VALID_STATES.has(normalized)) {
    throw new Error(`Application answer state must be one of: ${[...VALID_STATES].join(', ')}`);
  }
  return normalized;
}

function normalizeDate(date) {
  // The LOCAL calendar day when the caller supplies none. This date is written
  // into the report's Application Answers section as the day the user answered
  // the form, and it sits beside tracker rows dated with localToday() by
  // set-status.mjs -- a UTC day put an evening answer a day ahead of the
  // application it belongs to.
  return inline(date || localToday());
}

function quoteBlock(value) {
  const text = String(value ?? '').replace(/\r\n/g, '\n').trim();
  if (!text) return '> Not recorded.';
  return text.split('\n').map((line) => `> ${line}`).join('\n');
}

function qaLines(entries, { labelKeys, valueKeys, fallback }) {
  if (entries.length === 0) return ['- None captured.'];

  return entries.flatMap((entry, index) => {
    const label = inline(pick(entry, labelKeys)) || `${fallback} ${index + 1}`;
    const answer = pick(entry, valueKeys);
    return [
      `${index + 1}. **${label}**`,
      '',
      quoteBlock(answer),
      '',
    ];
  }).slice(0, -1);
}

// The tab puts the text in column 4. A heading or a code fence may start at most
// three columns in, for this file and for the scripts that follow the code
// blocks of a whole report, so with the three spaces used before, a value with a
// `# ` line ended the section and one with an open code block hid the groups
// after it. An old line always starts with those spaces, so the two forms cannot
// be mistaken for each other, whatever the value starts with.
const COMPACT_CONTINUATION = '\t';
const OLD_COMPACT_CONTINUATION = '   ';
const COMPACT_ENTRY_RE = /^\d+\.\s+\*\*(.+):\*\*\s*(.*)$/;

/** The value text on a continuation line in either form, or null on any other line. */
function continuationText(line) {
  const indent = [COMPACT_CONTINUATION, OLD_COMPACT_CONTINUATION].find((form) => line.startsWith(form));
  return indent === undefined ? null : line.slice(indent.length);
}

function compactLines(entries, { labelKeys, valueKeys, fallback }, continuation) {
  if (entries.length === 0) return ['- None captured.'];

  return entries.map((entry, index) => {
    const label = inline(pick(entry, labelKeys)) || `${fallback} ${index + 1}`;
    const value = valueText(pick(entry, valueKeys)) || 'Not recorded';
    // A multi-line value keeps every line: continuation lines are indented so
    // the reader attaches them to this entry instead of dropping them.
    const [first, ...rest] = value.replace(/\r\n/g, '\n').split('\n');
    return [`${index + 1}. **${label}:** ${first}`, ...rest.map((line) => `${continuation}${line}`)].join('\n');
  });
}

function fileLines(entries) {
  if (entries.length === 0) return ['- None captured.'];

  return entries.map((entry, index) => {
    const label = inline(pick(entry, ['field', 'name', 'label', 'type'])) || `File ${index + 1}`;
    const file = inline(pick(entry, ['path', 'file', 'filename', 'url'])) || 'Not recorded';
    const version = inline(pick(entry, ['version', 'variant']));
    return `${index + 1}. **${label}:** ${version ? `${file} (${version})` : file}`;
  });
}

export function normalizeApplicationAnswersSnapshot(snapshot = {}) {
  return {
    date: normalizeDate(snapshot.date),
    state: normalizeState(snapshot.state),
    freeText: list(snapshot.freeText ?? snapshot.freeTextAnswers ?? snapshot.answers),
    selections: list(snapshot.selections ?? snapshot.selectedOptions),
    fieldValues: list(snapshot.fieldValues ?? snapshot.otherFields ?? snapshot.fields),
    files: list(snapshot.files ?? snapshot.uploads ?? snapshot.filesUsed),
  };
}

function formatSnapshotGroups(normalized, headingPrefix = '###', continuation = COMPACT_CONTINUATION) {
  const lines = [
    `${headingPrefix} Free-text answers`,
    '',
    ...qaLines(normalized.freeText, {
      labelKeys: ['question', 'field', 'label', 'prompt'],
      valueKeys: ['answer', 'response', 'value', 'text'],
      fallback: 'Answer',
    }),
    '',
    `${headingPrefix} Selections made`,
    '',
    ...compactLines(normalized.selections, {
      labelKeys: ['question', 'field', 'label', 'prompt'],
      valueKeys: ['selection', 'selected', 'answer', 'value', 'options'],
      fallback: 'Selection',
    }, continuation),
    '',
    `${headingPrefix} Other field values`,
    '',
    ...compactLines(normalized.fieldValues, {
      labelKeys: ['question', 'field', 'label', 'prompt'],
      valueKeys: ['answer', 'response', 'value', 'text'],
      fallback: 'Field',
    }, continuation),
    '',
    `${headingPrefix} Files used`,
    '',
    ...fileLines(normalized.files),
  ];

  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`;
}

export function formatApplicationAnswersSection(snapshot = {}) {
  const normalized = normalizeApplicationAnswersSnapshot(snapshot);
  const header = [
    APPLICATION_ANSWERS_HEADING,
    '',
    `**Date:** ${normalized.date}`,
    `**State:** ${normalized.state}`,
    '',
  ].join('\n');

  return `${header}\n${formatSnapshotGroups(normalized, '###')}`;
}

/**
 * Deterministic SHA-256 digest of a snapshot's canonical answer groups
 * (`freeText`, `selections`, `fieldValues`, `files`), independent of key aliases,
 * `date`, or `state`. Used to detect content changes across writes and bind
 * version history entries to what was actually written.
 *
 * Hashed with the old indent on purpose: a section sealed before the indent
 * changed keeps matching its stored Content-Hash. One whose value was cut short
 * at a heading or a code fence was sealed with the hash of the short text, and
 * does not match.
 *
 * @param {object} [snapshot]
 * @returns {string} `'sha256:<hex>'`
 */
export function applicationAnswersContentHash(snapshot = {}) {
  const canonicalInput = formatApplicationAnswersSection({
    ...snapshot,
    date: '1970-01-01',
    state: 'filled',
  });
  const { body } = extractSectionSpan(canonicalInput.replace(/\r\n/g, '\n'));
  const canonicalGroups = formatSnapshotGroups(hashedReading(body), '###', OLD_COMPACT_CONTINUATION);
  const hex = createHash('sha256').update(canonicalGroups, 'utf8').digest('hex');
  return `sha256:${hex}`;
}

/**
 * A section body read the way every stored Content-Hash was made: selections and
 * field values are split at the last `:**` on the line. That drops some spaces
 * and line breaks behind bold text in a value, so a hash of the reading that is
 * shown would not match, and an untouched report would look edited by hand.
 */
function hashedReading(body) {
  const groups = sliceGroups(body);
  return {
    ...parseBodySnapshot(body),
    selections: parseCompactEntries(groups.selections, 'question', 'selection', undefined, splitAtLastColon),
    fieldValues: parseCompactEntries(groups.fieldValues, 'question', 'answer', undefined, splitAtLastColon),
  };
}

// ---------------------------------------------------------------------------
// Reader. The formatter above has been write-only since it shipped: nothing in
// the tree could read a rendered section back, so `modes/apply.md` recovers
// previous answers by grepping reports for a company name. This closes that
// asymmetry so answers become addressable data, the way `contacts.mjs` and
// `assessment-log.mjs` already own both directions of their own formats.
//
// One property is deliberately NOT claimed: byte-equality with the input
// snapshot. The formatter is lossy by design -- `inline()` collapses
// whitespace in labels, `valueText()` joins arrays with ', ', `pick()` discards
// which of the four accepted key spellings was used, and empty values become
// the sentinels 'Not recorded' / '> Not recorded.'. What IS guaranteed, and
// what the tests pin, is that rendering is a fixed point after one pass:
//   parse(format(x)) === parse(format(parse(format(x))))
// ---------------------------------------------------------------------------

const FREE_TEXT_HEADING = '### Free-text answers';
const SELECTIONS_HEADING = '### Selections made';
const FIELD_VALUES_HEADING = '### Other field values';
const FILES_HEADING = '### Files used';
const VERSION_HISTORY_HEADING = '### Version history';

const NONE_CAPTURED = '- None captured.';
const NOT_RECORDED_BLOCK = 'Not recorded.';
const NOT_RECORDED_INLINE = 'Not recorded';

/**
 * `body` with every old-form line that parseCompactEntries attaches to a value
 * blanked out, at the same offsets, so that a heading or a code fence in the
 * user's own text is not taken for part of the section's structure.
 */
function maskOldValueLines(body) {
  let inValueGroup = false;
  let inValue = false;
  return body.split('\n').map((line) => {
    if (inValue && line.startsWith(OLD_COMPACT_CONTINUATION)) return ' '.repeat(line.length);
    if (line.startsWith('#')) {
      inValueGroup = /^### (?:Selections made|Other field values)[ \t]*$/.test(line);
      inValue = false;
    } else if (COMPACT_ENTRY_RE.test(line)) {
      inValue = inValueGroup;
    }
    return line;
  }).join('\n');
}

/**
 * Spans of the report that hold an archived posting (untrusted text). A
 * "## Application Answers" heading inside one is posting text, not the
 * candidate's saved answers (#2789): a markdown block in the verbatim posting
 * must not shadow the real section or be rewritten by an upsert.
 *
 * The archive normally ends at the next known report section. When the report
 * has no such section the archive writer appended the archive at the end of
 * the file, and the live answers section goes after it: the saved section is
 * the last versioned heading `upsert` wrote, and that heading ends the span
 * (else the span would run to EOF and the saved answers would count as posting
 * text).
 * @param {string} report
 * @returns {[number, number][]}
 */
function jdArchiveSpans(report) {
  const spans = [];
  for (const m of report.matchAll(new RegExp(JD_HEADING_RE.source, 'gim'))) {
    const start = m.index;
    const bodyStart = m.index + m[0].length;
    const rest = report.slice(bodyStart);
    const nextKnown = rest.search(NEXT_REPORT_SECTION_RE);
    const knownEnd = nextKnown === -1 ? report.length : bodyStart + nextKnown;
    // A known report section ends the archive. Only when there is none (the
    // archive writer appended the archive at EOF) can the saved section follow
    // it. The live answers section `upsert` or the legacy formatter wrote is
    // the last "## Application Answers" heading with Date/State metadata
    // (versioned sections also carry `**Version:**`, legacy ones do not), so
    // the last readable one is the real section; a block planted inside the
    // posting (followed by more posting text, or not a valid section) cannot
    // end the span.
    let end = knownEnd;
    if (nextKnown === -1) {
      for (const h of rest.matchAll(/^## Application Answers[ \t]*\n\n\*\*Date:\*\* [^\n]*\n\*\*State:\*\* [^\n]*\n(?:\*\*Version:\*\* [^\n]*\n|\n)/gm)) {
        const after = bodyStart + h.index + h[0].length;
        const nextHeading = /^##[ \t]/m.exec(report.slice(after));
        const body = report.slice(after, nextHeading ? after + nextHeading.index : report.length);
        if (isReadableAnswersBody(body)) end = bodyStart + h.index;
      }
    }
    spans.push([start, end]);
  }
  return spans;
}

function isReadableAnswersBody(body) {
  try {
    parseBodySnapshot(body, { strict: true, allowBlankQuestion: true, headingPrefix: '###' });
    return true;
  } catch {
    return false;
  }
}

function findAnswersHeading(report) {
  const spans = jdArchiveSpans(report);
  const inArchive = (index) => spans.some(([from, to]) => index >= from && index < to);
  let from = 0;
  for (;;) {
    const slice = report.slice(from);
    const heading = findUnfencedHeading(slice, /^## Application Answers[ \t]*$/);
    if (!heading) return null;
    const index = from + heading.index;
    if (!inArchive(index)) return { index, 0: heading[0] };
    from = index + heading[0].length;
  }
}

function extractSectionSpan(report) {
  const heading = findAnswersHeading(report);
  if (!heading) return null;
  const start = heading.index;
  const afterHeading = start + heading[0].length;
  const rest = report.slice(afterHeading);
  const endIn = (structure) => {
    const nextHeading = findUnfencedHeading(structure, ANSWERS_SECTION_END_RE);
    return nextHeading ? afterHeading + nextHeading.index : report.length;
  };
  const plainEnd = endIn(rest);
  let end = endIn(maskOldValueLines(rest));
  const past = report.slice(afterHeading, end);
  // The formatter puts the indent on an empty line of a value too. So a heading
  // after a line without it may start a section typed below the answers.
  const typed = plainEnd < end && /\n {0,2}\n {0,3}#{1,2}(?:[ \t]|$)/m.test(report.slice(plainEnd - 4, end));
  if (typed || !groupsPastOldValues(past) || unconsumedSectionLines(past).length > 0) end = plainEnd;
  return {
    start,
    afterHeading,
    end,
    body: report.slice(afterHeading, end),
  };
}

/**
 * SHA-256 of the whole `## Application Answers` section as it stands in the
 * report, or of nothing when there is none. A caller that builds a snapshot from
 * a read passes it as `--expect-section`, and the write is refused when another
 * save changed the section after that read. The other sections of the report and
 * its line endings do not count.
 *
 * @param {string} reportText
 * @returns {string} 64 lowercase hex characters
 */
export function applicationAnswersSectionIdentity(reportText) {
  const report = String(reportText ?? '').replace(/\r\n/g, '\n');
  const span = extractSectionSpan(report);
  const section = span ? report.slice(span.start, span.end).trimEnd() : '';
  return createHash('sha256').update(section, 'utf8').digest('hex');
}

/** Split a rendered section body into its four `###` groups (stopping before `### Version history`), at the headings found in `structure`. */
function cutGroups(body, structure, headingPrefix) {
  const order = [
    ['freeText', `${headingPrefix} Free-text answers`],
    ['selections', `${headingPrefix} Selections made`],
    ['fieldValues', `${headingPrefix} Other field values`],
    ['files', `${headingPrefix} Files used`],
  ];
  const groups = { freeText: '', selections: '', fieldValues: '', files: '', history: '' };

  const stopHeadings = [
    ...order,
    ...(headingPrefix === '###' ? [['history', VERSION_HISTORY_HEADING]] : []),
  ];

  const marks = stopHeadings
    .map(([key, heading]) => {
      const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const hit = findUnfencedHeading(structure, new RegExp(`^${escaped}[ \\t]*$`));
      return hit ? { key, start: hit.index, end: hit.index + hit[0].length } : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.start - b.start);

  marks.forEach((mark, i) => {
    const stop = i + 1 < marks.length ? marks[i + 1].start : body.length;
    groups[mark.key] = body.slice(mark.end, stop).trim();
  });

  return groups;
}

/**
 * The groups of a section whose old values hold lines that look like a heading
 * or a code fence, or null when it has no old value lines or does not read whole
 * that way: a line is left over, or the files group, which the formatter always
 * writes after the values, is missing or has a value after it. A section edited
 * by hand like that is read as its headings stand, because what looks like a
 * value's line there may be the start of the section after the answers.
 */
function groupsPastOldValues(body) {
  const masked = maskOldValueLines(body);
  if (masked === body) return null;
  const files = findUnfencedHeading(masked, /^### Files used[ \t]*$/);
  if (!files || masked.slice(files.index) !== body.slice(files.index)) return null;
  const groups = cutGroups(body, masked, '###');
  let whole = true;
  const onSkip = () => { whole = false; };
  parseQaEntries(groups.freeText, 'question', 'answer', onSkip);
  parseCompactEntries(groups.selections, 'question', 'selection', onSkip);
  parseCompactEntries(groups.fieldValues, 'question', 'answer', onSkip);
  parseFileEntries(groups.files, onSkip);
  return whole ? groups : null;
}

function sliceGroups(body, headingPrefix = '###') {
  return (headingPrefix === '###' && groupsPastOldValues(body)) || cutGroups(body, body, headingPrefix);
}

/**
 * Whether the answer groups of a section are, line for line, how this script
 * writes `normalized` now or wrote it before: until 2026-12-07 the further lines
 * of a value had no indent. Blank lines and trailing spaces do not count.
 */
function groupsHoldSnapshot(groups, normalized) {
  const lines = ({ freeText, selections, fieldValues, files }) => JSON.stringify(
    [freeText, selections, fieldValues, files].map((group) => group.split('\n').map((line) => line.trimEnd()).filter(Boolean)),
  );
  return [COMPACT_CONTINUATION, OLD_COMPACT_CONTINUATION, '']
    .some((indent) => lines(groups) === lines(sliceGroups(formatSnapshotGroups(normalized, '###', indent))));
}

const SECTION_META_LINE_RE = /^\*\*(?:Date|State|Version|Content-Hash|Observed-Hash|Provenance|Supersedes):\*\*/;

/**
 * Text in a rendered section body that the group parser never reads: lines
 * before the first `###` group other than the metadata lines, and anything in
 * the version history outside its `<details>` blocks. Rewriting the section
 * would drop it without a trace, so callers refuse instead.
 *
 * @param {string} body
 * @returns {string[]}
 */
function unconsumedSectionLines(body) {
  const headings = [
    '### Free-text answers', '### Selections made', '### Other field values', '### Files used', VERSION_HISTORY_HEADING,
  ];
  let first = body.length;
  for (const heading of headings) {
    const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const hit = findUnfencedHeading(body, new RegExp(`^${escaped}[ \\t]*$`));
    if (hit && hit.index < first) first = hit.index;
  }
  const lost = body.slice(0, first).split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !SECTION_META_LINE_RE.test(line));
  const history = sliceGroups(body, '###').history;
  if (history) {
    const rest = history.replace(/<details>\s*\n[\s\S]*?\n<\/details>/g, '');
    for (const line of rest.split('\n')) if (line.trim()) lost.push(line.trim());
  }
  return lost;
}

/**
 * `1. **Label**` followed by a `>` quote block. A label left blank by hand still
 * owns the answer below it: the entry is kept with an empty label, and its line
 * goes to `onBlank`. With no answer either, there is nothing to keep.
 */
function parseQaEntries(block, labelKey, valueKey, onSkip, onBlank) {
  if (!block || block === NONE_CAPTURED) return [];
  const lines = block.split('\n');
  const entries = [];
  let current = null;
  let currentLine = '';
  let quoted = [];

  const flush = () => {
    if (current === null) return;
    const text = quoted.join('\n').trim();
    const value = text === NOT_RECORDED_BLOCK ? '' : text;
    if (current || value) entries.push({ [labelKey]: current, [valueKey]: value });
    if (!current && value) onBlank?.(currentLine);
    current = null;
    quoted = [];
  };

  for (const line of lines) {
    const head = /^\d+\.\s+\*\*(.*)\*\*\s*$/.exec(line);
    if (head) {
      flush();
      current = head[1].trim();
      currentLine = line;
      continue;
    }
    if (current !== null && /^>/.test(line)) {
      quoted.push(line.replace(/^>\s?/, ''));
      continue;
    }
    // Anything else is unreadable: a heading that lost its numbering, or a
    // quote line with no heading to own it. The second case is the dangerous
    // one — those lines are either dropped (no current entry) or absorbed into
    // the PREVIOUS answer, which corrupts an answer the user really did give.
    if (line.trim()) onSkip?.(line);
  }
  flush();
  return entries;
}

/**
 * `1. **Label:** value` split at the `:**` that closes the label, or null on any
 * other line. The value may hold bold text that ends in a colon, and so may the
 * label: the label ends at the first `:**` that leaves its own `**` in pairs. If
 * none does, it ends at the first one. A label with a stray `**` can therefore
 * still be cut short; the line itself does not say where it ends.
 */
function splitCompactEntry(line) {
  const atLast = splitAtLastColon(line);
  if (!atLast) return null;
  const text = line.slice(line.indexOf('**') + 2);
  // The formatter writes no space before the `:**` that closes a label, and always one after it.
  const ends = [...text.matchAll(/(?<=\S):\*\*(?=\s|$)/g)].map((mark) => mark.index);
  let marks = 0;
  const end = ends.find((index, i) => {
    marks += text.slice(ends[i - 1] ?? 0, index).split('**').length - 1;
    return marks % 2 === 0;
  }) ?? ends[0];
  return end === undefined ? atLast : [text.slice(0, end), text.slice(end + 3).trimStart()];
}

/** The same, split at the last `:**` on the line, as every stored Content-Hash needs it (hashedReading). */
function splitAtLastColon(line) {
  const hit = COMPACT_ENTRY_RE.exec(line);
  return hit && [hit[1], hit[2]];
}

/** `1. **Label:** value`, with the further lines of the value below it. */
function parseCompactEntries(block, labelKey, valueKey, onSkip, split = splitCompactEntry) {
  if (!block || block === NONE_CAPTURED) return [];
  const entries = [];
  let continuation = null;
  const flush = () => {
    if (!continuation) return;
    const value = continuation.lines.join('\n').trim();
    entries.push({
      [labelKey]: continuation.label,
      [valueKey]: value === NOT_RECORDED_INLINE ? '' : value,
    });
    continuation = null;
  };
  for (const line of block.split('\n')) {
    const entry = split(line);
    if (entry) {
      flush();
      continuation = { label: entry[0].trim(), lines: [entry[1]] };
      continue;
    }
    // An indented line continues the previous value (see compactLines).
    const more = continuation ? continuationText(line) : null;
    if (more !== null) {
      continuation.lines.push(more);
      continue;
    }
    if (line.trim()) onSkip?.(line);
  }
  flush();
  return entries;
}

/** `1. **Label:** path` or `1. **Label:** path (version)`. */
function parseFileEntries(block, onSkip) {
  if (!block || block === NONE_CAPTURED) return [];
  const entries = [];
  for (const line of block.split('\n')) {
    const hit = COMPACT_ENTRY_RE.exec(line);
    if (!hit) { if (line.trim()) onSkip?.(line); continue; }
    const raw = hit[2].trim();
    const versioned = /^(.*\S)\s+\(([^()]*)\)$/.exec(raw);
    const file = versioned ? versioned[1].trim() : raw;
    const entry = {
      field: hit[1].trim(),
      path: file === NOT_RECORDED_INLINE ? '' : file,
    };
    if (versioned && versioned[2].trim()) entry.version = versioned[2].trim();
    entries.push(entry);
  }
  return entries;
}

/**
 * Read a rendered `## Application Answers` section back into a snapshot.
 *
 * Returns the same shape `normalizeApplicationAnswersSnapshot` produces, so the
 * result can be handed straight back to `formatApplicationAnswersSection` or
 * merged with a fresh snapshot. Entry keys are the primary spelling accepted by
 * the formatter (`question`/`answer`, `question`/`selection`, `field`/`path`),
 * which is what makes re-rendering a fixed point.
 *
 * @param {string} reportText Full report markdown.
 * @returns {{date: string, state: string, freeText: object[], selections: object[],
 *            fieldValues: object[], files: object[]} | null}
 *          `null` when the report has no Application Answers section.
 */
function parseBodySnapshot(body, { strict = false, allowBlankQuestion = false, headingPrefix = '###' } = {}) {
  const skipped = [];
  const onSkip = strict ? (line) => skipped.push(line.trim()) : undefined;
  const dateHit = /^\*\*Date:\*\*\s*(.*)$/m.exec(body);
  const stateHit = /^\*\*State:\*\*\s*(.*)$/m.exec(body);
  const groups = sliceGroups(body, headingPrefix);

  const snapshot = {
    date: dateHit ? dateHit[1].trim() : '',
    state: stateHit ? stateHit[1].trim().toLowerCase() : '',
    freeText: parseQaEntries(groups.freeText, 'question', 'answer', onSkip, allowBlankQuestion ? undefined : onSkip),
    selections: parseCompactEntries(groups.selections, 'question', 'selection', onSkip),
    fieldValues: parseCompactEntries(groups.fieldValues, 'question', 'answer', onSkip),
    files: parseFileEntries(groups.files, onSkip),
  };

  if (strict && skipped.length) {
    throw new Error(
      `Application Answers section has ${skipped.length} unreadable ` +
      `${skipped.length === 1 ? 'entry' : 'entries'}: ${skipped.join(' | ')}`,
    );
  }
  return snapshot;
}

export function parseApplicationAnswersSection(reportText, { strict = false } = {}) {
  const report = String(reportText ?? '').replace(/\r\n/g, '\n');
  const span = extractSectionSpan(report);
  if (!span) return null;
  return parseBodySnapshot(span.body, { strict, headingPrefix: '###' });
}

/**
 * The `(draft)` authoring marker, and the discriminator that replaced
 * `/^##\s+H\)\s*Draft Application Answers\s*$/m`.
 *
 * NEITHER the letter NOR the name identifies this block. Both move with the
 * locale: of the 19 evaluation modes, 3 write the English name under `H)`
 * (canonical, `ar`, `ja`), 5 write a translated name under `H)`
 * (`es ru tr zh zh-TW`), and 11 wrote a translated name under `G)`
 * (`da de fr hi id it ko nl pl pt ua`) until #5843 moved it to `H)`. Matching
 * one exact heading found the block in 3 of 19, so in sixteen languages
 * `modes/apply.md` silently regenerated every answer the evaluation had
 * already drafted and paid for.
 *
 * A trailing parenthetical marker is the signal instead, which is the
 * convention `web/src/lib/report-sections.mjs` already established for the
 * verdict callout: `(lead)` / `(verdict)` are stripped for display precisely
 * because they are deliberate authoring signals that read the same in every
 * language. `(draft)` is the same shape for the same reason; the evaluation
 * modes write it on this block (#4272).
 *
 * The English name is still accepted on its own, under any letter, for the
 * reports users already have on disk: those were written before any mode
 * emitted the marker, and they are the corpus `apply` reads from today.
 * A translated heading in an OLD report stays unreadable: no discriminator
 * can recover it without guessing, and guessing here re-submits a mispaired
 * answer to an employer. New evaluations in every language carry the marker.
 */
const DRAFT_ANSWERS_MARKER_RE = /\(draft\)\s*$/i;
const DRAFT_ANSWERS_NAME_RE = /^draft application answers$/i;
// Same grammar as report-sections.mjs' HEADING_PREFIX: a bare letter needs a
// real delimiter, or ordinary prose loses its first word.
const HEADING_PREFIX_RE = /^\s*(?:Block\s+([A-Z])(?:[).:]\s*|\s+(?:[—–-]+\s*)?)|([A-Z])[).:]\s*)/i;
// The draft-answers block's own marker. Deliberately tighter than
// HEADING_PREFIX_RE, which also accepts `H:` and `Block H`: every mode that
// defines this block writes `## H)`, so the wider grammar would only let an
// unrelated `H:` section be read as draft answers (#4400 review).
const DRAFT_ANSWERS_LETTER_RE = /^H\)\s*(.*)$/i;

/**
 * Locate the draft-answers heading: the first `## ` heading carrying the
 * `(draft)` marker, or failing that the first one whose name, with the author
 * letter and any marker stripped, is the canonical English one.
 * @param {string} report Report markdown, newlines already normalized.
 * @returns {{index:number, 0:string} | null} A match-like object, or null.
 */
function findDraftAnswersHeading(report) {
  /** @type {RegExpMatchArray[]} */
  // Horizontal whitespace only. `\s+` also matches the newline, so a bare `##`
  // line consumed it and captured the NEXT line as the heading text. With the
  // letter rule below, `##` followed by `H) Internal Notes` then read that
  // section's bold text as draft answers (#4400 review).
  const headings = [...report.matchAll(/^##[ \t]+(.+?)\s*$/gm)];
  const marked = headings.find(h => DRAFT_ANSWERS_MARKER_RE.test(h[1]));
  if (marked) return marked;
  const named = headings.find(h => DRAFT_ANSWERS_NAME_RE.test(
    h[1].replace(DRAFT_ANSWERS_MARKER_RE, '').replace(HEADING_PREFIX_RE, '').trim(),
  ));
  if (named) return named;
  // Last resort, and the only path that reads a TRANSLATED heading written
  // before the modes emitted the `(draft)` marker (#4272), which covers every
  // report already on disk (#4400). The name rule above is the English words,
  // which sixteen shipped modes translate (modes/es, modes/ru,
  // modes/tr, modes/zh, modes/zh-TW, and since #5843 the eleven that used to
  // write it under `G)`). For those the block silently returned null, which is
  // indistinguishable from a report that has no Block H.
  //
  // The letter is the structural part every mode keeps: `modes/oferta.md`
  // defines `H)` as the draft-answers block and each translation renders the
  // title only. It is deliberately LAST so the marker and the English name stay
  // authoritative where they apply, and it requires a non-empty title so a bare
  // `## H)` does not qualify.
  return headings.find(h => Boolean(DRAFT_ANSWERS_LETTER_RE.exec(h[1])?.[1]?.trim())) ?? null;
}

/**
 * The report above its archived posting. `## Job Description (archived
 * verbatim)` holds the posting's own text (#2789), which is untrusted: it can
 * carry a `## ... (draft)` or `## H) ...` heading of its own, and
 * modes/apply.md adapts what --read-draft returns into a real application.
 * Every evaluation mode writes Block H above that section, so nothing from its
 * heading down is searched. The heading pattern is the one check-jd-archive.mjs
 * reads the section by, tested one line at a time, since its `\s+` also matches
 * a newline: a bare `##` above a line starting "Job Description" in an answer
 * would otherwise end the answer there (#7805 review). Fenced lines are not
 * skipped: an unclosed fence above the archive would turn this bound off,
 * where a fenced heading above Block H only makes the read come back empty.
 *
 * @param {string} report Report markdown, newlines already normalized.
 * @returns {string}
 */
function beforeJdArchive(report) {
  for (const line of report.matchAll(/^.*$/gm)) {
    if (JD_HEADING_RE.test(line[0])) return report.slice(0, line.index);
  }
  return report;
}

/**
 * Read the evaluation mode's `## H) Draft Application Answers (draft)` block.
 *
 * A DIFFERENT producer and a different format from the section above.
 * `parseApplicationAnswersSection` reads a format this module also writes, so
 * the two halves are pinned to each other. Nothing writes Block H from code:
 * `modes/oferta.md:622` specifies its heading and nothing about its body, so
 * the bold-question-then-paragraph shape below is a CONVENTION the evaluation
 * happens to emit, not a contract. This reads the convention and degrades to an
 * empty list when it does not hold, rather than guessing: a mispaired
 * question/answer here would be re-submitted to an employer later.
 *
 * Worth reading despite that, because `modes/apply.md` already treats Block H
 * as a legitimate base for a real application ("If there is a Section H or
 * `## Application Answers` -> load previous answers as a base"), and until now
 * nothing in the tree could load it. An evaluated report is the one case where
 * answers exist before any form has been seen.
 *
 * Returns the primary key spelling (`question`/`answer`) and omits the keys
 * Block H cannot carry, so the result is a partial snapshot that
 * `normalizeApplicationAnswersSnapshot` accepts as-is.
 *
 * @param {string} reportText Full report markdown.
 * The heading's title may be in any language; only the `## H)` marker is
 * required. A heading with a marker and no title is not Block H.
 *
 * @returns {{freeText: object[]} | null} `null` when the report has no Block H
 * above its archived posting.
 */
export function parseDraftAnswersBlockH(reportText) {
  const report = beforeJdArchive(String(reportText ?? '').replace(/\r\n/g, '\n'));
  const heading = findDraftAnswersHeading(report);
  if (!heading) return null;

  const afterHeading = heading.index + heading[0].length;
  // Same grammar as the opener above. That one accepts `##` plus a tab, so a
  // terminator matching only `## ` let a later `##\tI) ...` section stay inside
  // Block H and its bold text come back as draft answers (#4400 review).
  const nextHeading = /^##[ \t]+.+$/m.exec(report.slice(afterHeading));
  const body = report.slice(
    afterHeading,
    nextHeading ? afterHeading + nextHeading.index : report.length,
  );

  // A question is a line that is ENTIRELY bold. Bold used mid-sentence inside an
  // answer therefore cannot be mistaken for the start of the next question, and
  // the italic parenthetical the mode emits under the heading is not a question.
  const questionLine = /^\*\*(.+?)\*\*\s*$/gm;
  const marks = [...body.matchAll(questionLine)];
  const freeText = [];
  for (const [index, mark] of marks.entries()) {
    const from = mark.index + mark[0].length;
    const to = index + 1 < marks.length ? marks[index + 1].index : body.length;
    const question = mark[1].trim();
    if (!question) continue;
    const answer = body
      .slice(from, to)
      // A trailing horizontal rule closes the report block, it is not an answer.
      .replace(/^\s*-{3,}\s*$/gm, '')
      .trim();
    freeText.push({ question, answer });
  }
  return { freeText };
}

function parseVersionMetadata(body) {
  const versionHit = /^\*\*Version:\*\*\s*(\d+)\s*$/m.exec(body);
  const contentHashHit = /^\*\*Content-Hash:\*\*\s*(sha256:[0-9a-f]+)\s*$/mi.exec(body);
  const observedHashHit = /^\*\*Observed-Hash:\*\*\s*(sha256:[0-9a-f]+)\s*$/mi.exec(body);
  const supersedesHit = /^\*\*Supersedes:\*\*\s*(.+?)\s*$/m.exec(body);
  const provenanceHit = /^\*\*Provenance:\*\*\s*(.+?)\s*$/m.exec(body);
  return {
    version: versionHit ? Number(versionHit[1]) : null,
    contentHash: contentHashHit ? contentHashHit[1].toLowerCase() : null,
    observedHash: observedHashHit ? observedHashHit[1].toLowerCase() : null,
    supersedes: supersedesHit ? supersedesHit[1].trim() : null,
    provenance: provenanceHit ? provenanceHit[1].trim() : null,
    hasVersionMeta: Boolean(versionHit || contentHashHit),
  };
}

function formatArchiveBlock({ version, date, state, contentHash, observedHash, provenance, supersedes, snapshot }) {
  const normalized = normalizeApplicationAnswersSnapshot({ ...snapshot, date, state: state || 'filled' });
  const hash = contentHash || observedHash || applicationAnswersContentHash(normalized);
  const shortHash = hash.slice(0, 'sha256:'.length + 12);
  const label = version !== null ? `Version ${version}` : 'Prior on disk (unsealed)';
  const metaLines = [
    `**Date:** ${normalized.date || 'Not recorded'}`,
    `**State:** ${normalized.state}`,
    ...(version !== null ? [`**Version:** ${version}`] : []),
    ...(contentHash ? [`**Content-Hash:** ${contentHash}`] : [`**Observed-Hash:** ${hash}`]),
    ...(provenance ? [`**Provenance:** ${provenance}`] : []),
    ...(supersedes ? [`**Supersedes:** ${supersedes}`] : []),
  ];
  return [
    '<details>',
    `<summary>${label} (${normalized.date || 'undated'}, ${normalized.state}, ${shortHash})</summary>`,
    '',
    ...metaLines,
    '',
    formatSnapshotGroups(normalized, '####').trimEnd(),
    '',
    '</details>',
  ].join('\n');
}

function splitHistoryDetailsBlocks(historyBody) {
  if (!historyBody) return [];
  const blocks = [];
  for (const match of historyBody.matchAll(/<details>\s*\n([\s\S]*?)\n<\/details>/g)) {
    blocks.push(`<details>\n${match[1].trimEnd()}\n</details>`);
  }
  return blocks;
}

/**
 * Parse archived previous versions from the collapsed `### Version history`
 * blocks inside `## Application Answers`. Returns `[]` when absent.
 *
 * @param {string} reportText
 * @returns {Array<{version: number|null, label: string, date: string, state: string, contentHash: string|null, observedHash: string|null, provenance: string|null, supersedes: string|null, freeText: object[], selections: object[], fieldValues: object[], files: object[]}>}
 */
export function parseApplicationAnswersHistory(reportText) {
  const report = String(reportText ?? '').replace(/\r\n/g, '\n');
  const span = extractSectionSpan(report);
  if (!span) return [];
  const groups = sliceGroups(span.body, '###');
  const blocks = splitHistoryDetailsBlocks(groups.history);
  return blocks.map((block) => {
    const summaryHit = /<summary>\s*(.+?)\s*<\/summary>/.exec(block);
    const meta = parseVersionMetadata(block);
    const snapshot = parseBodySnapshot(block, { strict: false, headingPrefix: '####' });
    return {
      version: meta.version,
      label: summaryHit ? summaryHit[1].trim() : (meta.version !== null ? `Version ${meta.version}` : 'Archived version'),
      date: snapshot.date,
      state: snapshot.state,
      contentHash: meta.contentHash,
      observedHash: meta.observedHash,
      provenance: meta.provenance,
      supersedes: meta.supersedes,
      freeText: snapshot.freeText,
      selections: snapshot.selections,
      fieldValues: snapshot.fieldValues,
      files: snapshot.files,
    };
  });
}

function renderFullSection({ normalized, version, contentHash, supersedes, historyBlocks }) {
  const metaLines = [
    APPLICATION_ANSWERS_HEADING,
    '',
    `**Date:** ${normalized.date}`,
    `**State:** ${normalized.state}`,
    `**Version:** ${version}`,
    `**Content-Hash:** ${contentHash}`,
    ...(supersedes ? [`**Supersedes:** ${supersedes}`] : []),
    '',
  ].join('\n');
  const currentBody = formatSnapshotGroups(normalized, '###').trimEnd();
  if (!historyBlocks.length) {
    return `${metaLines}\n${currentBody}`;
  }
  return `${metaLines}\n${currentBody}\n\n${VERSION_HISTORY_HEADING}\n\n${historyBlocks.join('\n\n')}`;
}

// A CRLF report is edited as LF and written back as CRLF, so saving the
// answers does not turn the whole report into LF.
export function upsertApplicationAnswersSection(reportText, snapshot = {}) {
  const updated = upsertAsLf(reportText, snapshot);
  return String(reportText ?? '').includes('\r\n') ? updated.replace(/\r?\n/g, '\r\n') : updated;
}

function upsertAsLf(reportText, snapshot) {
  const report = String(reportText ?? '').replace(/\r\n/g, '\n');
  const normalized = normalizeApplicationAnswersSnapshot(snapshot);
  const nextHash = applicationAnswersContentHash(normalized);
  const span = extractSectionSpan(report);

  if (!span) {
    const section = renderFullSection({
      normalized,
      version: 1,
      contentHash: nextHash,
      supersedes: null,
      historyBlocks: [],
    });
    // A code block left open runs to the end of the file. Close it first, or the
    // section would be part of it and no reader would find the saved answers.
    const body = report.trimEnd();
    const fence = unclosedFence(body);
    return `${body}\n${fence ? `${fence}\n` : ''}\n${section}\n`;
  }

  const before = report.slice(0, span.start).trimEnd();
  const after = report.slice(span.end);
  const existingGroups = sliceGroups(span.body, '###');
  const historyBlocks = splitHistoryDetailsBlocks(existingGroups.history);
  const existingMeta = parseVersionMetadata(span.body);
  const prevParsed = parseBodySnapshot(span.body, { strict: false, headingPrefix: '###' });

  // An answer whose question was left blank is archived whole, as `Answer N`, so
  // it does not make the section unreadable here. A reader that would show or
  // reuse it without its question is refused (parseApplicationAnswersSection).
  const strictRead = { strict: true, allowBlankQuestion: true, headingPrefix: '###' };
  let strictReadable = true;
  try {
    parseBodySnapshot(span.body, strictRead);
  } catch {
    strictReadable = false;
  }

  const prevState = prevParsed.state || 'filled';
  // The stored Content-Hash only identifies the body while the body still
  // hashes to it. A body edited by hand after sealing, or sealed by a version
  // that cut a value short (applicationAnswersContentHash), is archived under its own
  // observed hash, so replaying the sealed content is not mistaken for a no-op
  // and the edited text is never overwritten without a history entry.
  const observedBodyHash = strictReadable || prevState === 'submitted' ? applicationAnswersContentHash(prevParsed) : '';
  const bodyDiverged = Boolean(existingMeta.contentHash && strictReadable && observedBodyHash !== existingMeta.contentHash);
  const prevHash = bodyDiverged ? observedBodyHash : (existingMeta.contentHash || observedBodyHash);
  const sealedContentHash = bodyDiverged ? null : existingMeta.contentHash;
  const divergedProvenance = bodyDiverged ? 'edited after sealing, or sealed with a value cut short (body does not match the stored Content-Hash)' : null;

  // A blank question hashes like the `Answer N` it is written as, but is not the
  // same content: a replay would report success and leave it blank.
  const hasBlankQuestion = prevParsed.freeText.some((entry) => !entry.question);
  const sameContent = prevHash === nextHash && !hasBlankQuestion;

  // Guard against accidental replay without --state: keep existing 'submitted'
  // state when incoming content is identical and caller omitted state.
  const effectiveState = (snapshot?.state === undefined && prevState === 'submitted' && prevHash === nextHash)
    ? 'submitted'
    : normalized.state;
  const effectiveNormalized = effectiveState === normalized.state ? normalized : { ...normalized, state: effectiveState };

  // A pure replay (same content, same state) rewrites nothing.
  const isReplay = sameContent && (strictReadable || existingMeta.hasVersionMeta)
    && prevState === effectiveState && (existingMeta.hasVersionMeta || prevState === 'submitted');

  // A line that cannot be read back is in neither the archive nor the hashes, so
  // rewriting the section would drop it without a trace. Refuse, unless nothing
  // goes to the archive and this script wrote every line itself, in a form its
  // reader does not take. So such a filled form can still be marked submitted.
  if (!strictReadable && !isReplay) {
    const archives = prevState === 'submitted' || (existingMeta.hasVersionMeta && !sameContent);
    if (archives || !groupsHoldSnapshot(existingGroups, normalized)) parseBodySnapshot(span.body, strictRead);
  }

  // A submitted section is never demoted by a write that omits the state.
  if (snapshot?.state === undefined && prevState === 'submitted' && prevHash !== nextHash) {
    throw new Error('Application answers are submitted: pass an explicit state (for example --state filled) to change their content');
  }

  // Text outside the parsed groups would vanish from the rewritten section and
  // from the archive.
  // A stub with no group headings, no version metadata and no submission (the
  // pre-answers placeholder) has nothing structured to lose; replacing it is the
  // long-standing behavior.
  const hasStructure = existingMeta.hasVersionMeta || prevState === 'submitted'
    || /^### (?:Free-text answers|Selections made|Other field values|Files used)[ \t]*$/m.test(span.body);
  if (!isReplay && hasStructure) {
    const unconsumed = unconsumedSectionLines(span.body);
    if (unconsumed.length) {
      throw new Error(`Application Answers section has ${unconsumed.length} line${unconsumed.length === 1 ? '' : 's'} outside the answer groups that a rewrite would drop: ${unconsumed.join(' | ')}`);
    }
  }

  const currentVersion = existingMeta.version ?? 1;
  let nextVersion = currentVersion;
  let supersedes = existingMeta.supersedes;

  if (sameContent && (strictReadable || existingMeta.hasVersionMeta)) {
    if (prevState === effectiveState) {
      // Same content and same state is a replay: keep the original date and
      // version, for a sealed section or a legacy submitted one.
      if (existingMeta.hasVersionMeta || prevState === 'submitted') {
        return report;
      }
    } else if (prevState === 'filled' && effectiveState === 'submitted') {
      // Pure filled -> submitted promotion of identical content keeps version/hash in place.
    } else if (prevState === 'submitted' && effectiveState === 'filled') {
      // Explicit withdrawal from submitted preserves the submitted record in history.
      historyBlocks.push(formatArchiveBlock({
        version: existingMeta.hasVersionMeta ? currentVersion : null,
        date: prevParsed.date,
        state: prevState,
        contentHash: sealedContentHash,
        observedHash: sealedContentHash ? null : prevHash,
        provenance: divergedProvenance || (existingMeta.hasVersionMeta ? null : 'prior-on-disk (unsealed before versioning)'),
        supersedes: existingMeta.supersedes,
        snapshot: prevParsed,
      }));
      nextVersion = existingMeta.hasVersionMeta ? currentVersion + 1 : 1;
      supersedes = existingMeta.hasVersionMeta
        ? `Version ${currentVersion} (${sealedContentHash ?? prevHash})`
        : `prior-on-disk (${prevHash})`;
    }
  } else if (existingMeta.hasVersionMeta || strictReadable || prevState === 'submitted') {
    const prevObservedHash = prevHash || applicationAnswersContentHash(prevParsed);
    historyBlocks.push(formatArchiveBlock({
      version: existingMeta.hasVersionMeta ? currentVersion : null,
      date: prevParsed.date,
      state: prevState,
      contentHash: sealedContentHash,
      observedHash: sealedContentHash ? null : prevObservedHash,
      provenance: divergedProvenance || (existingMeta.hasVersionMeta ? null : 'prior-on-disk (unsealed before versioning)'),
      supersedes: existingMeta.supersedes,
      snapshot: prevParsed,
    }));
    nextVersion = existingMeta.hasVersionMeta ? currentVersion + 1 : 1;
    supersedes = existingMeta.hasVersionMeta
      ? `Version ${currentVersion} (${sealedContentHash ?? prevHash})`
      : `prior-on-disk (${prevObservedHash})`;
  } else {
    // An unsealed filled section with an unreadable line, let through above
    // because the new section holds the same answers: nothing to archive.
    nextVersion = 1;
    supersedes = null;
  }

  const section = renderFullSection({
    normalized: effectiveNormalized,
    version: nextVersion,
    contentHash: nextHash,
    supersedes,
    historyBlocks,
  });

  const updated = [before, section, after].filter(Boolean).join('\n\n');
  return updated.endsWith('\n') ? updated : `${updated}\n`;
}

const VALUE_FLAGS = ['--report', '--input', '--state', '--date', '--expect-section'];
const KNOWN_FLAGS = ['--help', '-h', '--read', '--read-draft', '--strict', ...VALUE_FLAGS];

// The shared validator rejects an unknown flag before --help, refuses a value
// flag with no value, and lets flagValue read `--report=x` as well as
// `--report x` (#5181). It prints and exits on its own, so main() only sees
// a valid command line.
function parseArgs(argv) {
  validateFlags(argv, KNOWN_FLAGS, usage(), { valueFlags: VALUE_FLAGS, requireOperand: true });
  const args = {};
  if (hasFlag(argv, '--read')) args.read = true;
  if (hasFlag(argv, '--read-draft')) args.readDraft = true;
  if (hasFlag(argv, '--strict')) args.strict = true;
  for (const flag of VALUE_FLAGS) {
    const value = flagValue(argv, flag);
    if (value !== undefined) args[flag.slice(2)] = value;
  }
  return args;
}

function usage() {
  return [
    'Usage: node application-answers.mjs --report <report.md> --input <answers.json> [--state filled|submitted] [--date YYYY-MM-DD] [--expect-section HASH]',
    '       node application-answers.mjs --report <report.md> --read [--strict]',
    '       node application-answers.mjs --report <report.md> --read-draft',
    '',
    'The input JSON may contain: freeText, selections, fieldValues, files, date, state.',
    '--expect-section requires the section to match this hash (applicationAnswersSectionIdentity in this file),',
    'checked under the report lock. If another save changed it, nothing is written and the exit code is 3.',
    '--read prints the parsed ## Application Answers snapshot as JSON (null when the section is absent).',
    '--strict makes --read refuse a partially unreadable section, naming every line it could not parse,',
    'instead of skipping it. Recovery callers (modes/apply.md) want the refusal; the default stays total.',
    '--read-draft prints the evaluation mode\'s ## H) Draft Application Answers block instead, as a partial',
    'snapshot ({"freeText": [...]}), or null when the report has no Block H. Best-effort by construction:',
    'modes/oferta.md fixes the heading and not the body, so an empty freeText means "drafted, unreadable",',
    'which is why --strict does not apply to it.',
  ].join('\n');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.strict && !args.read) {
    console.error(`--strict only applies to --read.\n\n${usage()}`);
    process.exitCode = 1;
    return;
  }
  if (args.read && args.readDraft) {
    console.error(`--read and --read-draft print different sections; pass one.\n\n${usage()}`);
    process.exitCode = 1;
    return;
  }
  const expected = args['expect-section'];
  if (expected !== undefined && (args.read || args.readDraft || !/^[a-f0-9]{64}$/.test(expected))) {
    console.error(`--expect-section only applies to a write and takes a lowercase SHA-256 hash (64 hex characters).\n\n${usage()}`);
    process.exitCode = 1;
    return;
  }
  if (args.readDraft) {
    if (args.input || args.state || args.date) {
      console.error(`--read-draft is read-only and takes no --input, --state or --date.\n\n${usage()}`);
      process.exitCode = 1;
      return;
    }
    if (!args.report) {
      console.error(usage());
      process.exitCode = 1;
      return;
    }
    // No strict counterpart on purpose. Block H's body is a convention, not a
    // format this module writes, so "I could not read a line" is an expected
    // outcome rather than a corrupted report worth refusing over.
    const reportText = readFileSync(resolve(args.report), 'utf-8');
    console.log(JSON.stringify(parseDraftAnswersBlockH(reportText), null, 2));
    return;
  }
  if (args.read) {
    if (args.input || args.state || args.date) {
      console.error(`--read is read-only and takes no --input, --state or --date.\n\n${usage()}`);
      process.exitCode = 1;
      return;
    }
    if (!args.report) {
      console.error(usage());
      process.exitCode = 1;
      return;
    }
    // strict throws with a message naming every unreadable line; main().catch
    // prints it to stderr and sets a non-zero exit code, which is the contract
    // modes/apply.md keys on. A report without the section prints null.
    const reportText = readFileSync(resolve(args.report), 'utf-8');
    const snapshot = parseApplicationAnswersSection(reportText, { strict: args.strict === true });
    console.log(JSON.stringify(snapshot, null, 2));
    return;
  }
  if (!args.report || !args.input) {
    console.error(usage());
    process.exitCode = 1;
    return;
  }

  const inputText = args.input === '-' ? readFileSync(0, 'utf-8') : readFileSync(resolve(args.input), 'utf-8');
  const input = JSON.parse(inputText);
  const snapshot = {
    ...input,
    date: args.date || input.date,
    state: args.state || input.state,
  };
  const reportPath = resolve(args.report);
  const lock = await acquireReportLock(reportPath);
  try {
    const report = readFileSync(reportPath, 'utf-8');
    if (expected !== undefined && applicationAnswersSectionIdentity(report) !== expected) {
      console.error(`the Application Answers section changed since it was read, so nothing was saved: ${reportPath}; read it again before retrying`);
      process.exitCode = EXIT_SECTION_CHANGED;
      return;
    }
    const updated = upsertApplicationAnswersSection(report, snapshot);
    writeFileSync(reportPath, updated, 'utf-8');
  } finally {
    releaseOrWarn(lock);
  }

  const normalized = normalizeApplicationAnswersSnapshot(snapshot);
  console.log(JSON.stringify({ report: reportPath, date: normalized.date, state: normalized.state }, null, 2));
}

if (isMainModule(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
