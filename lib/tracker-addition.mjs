/**
 * lib/tracker-addition.mjs — the helpers every headless evaluator needs to emit
 * a tracker-addition row, in one place.
 *
 * Four evaluators grew private copies of `tsvSafe` / `normalizedTrackerScore`
 * (three of them also `slugifyCompany`), and the copies drifted
 * (career-ops-hq/career-ops#3796). `gemini-eval.mjs`'s version concatenated
 * rather than parsed, so a model answering `SCORE: 4.2 (strong fit)` wrote
 * `4.2 (strong fit)/5` — neither a score nor a sentinel, which is the
 * undecidable cell `merge-tracker.mjs` refuses outright. The evaluation was
 * skipped, loudly but wholly, while the sibling copy had been immune the whole
 * time for the same input. Neither file recorded that the other existed.
 *
 * A helper whose entire job is keeping one column parseable must not exist
 * four times: the failure mode is silent divergence, and each copy has to be
 * found before it can be fixed. Consolidating also makes the guard in
 * `tests/evaluator-score-cell.test.mjs` an assertion of single-sourcing rather
 * than a sweep for copies.
 *
 * Lives in lib/ rather than in `tracker-utils.mjs`, which pulls in js-yaml and
 * the writer-lock machinery — a dependency the evaluators otherwise do not
 * need. Its only import, lib/ascii-fold.mjs, imports nothing.
 */

import { asciiFold } from './ascii-fold.mjs';

/**
 * Flatten a value into something safe to place in a tab-separated cell.
 *
 * A raw tab or newline inside a field silently shifts every field after it into
 * the wrong column, so they collapse to a single space rather than being
 * escaped.
 *
 * @param {unknown} value - Raw field value.
 * @returns {string} The value with tabs/newlines collapsed to spaces, trimmed.
 */
export function tsvSafe(value) {
  return String(value ?? '').replace(/[\t\r\n]+/g, ' ').trim();
}

/**
 * Slugify a company name for report and addition filenames.
 *
 * @param {unknown} value - Raw company name.
 * @returns {string} Lowercase dash slug, or "unknown" when nothing survives.
 */
export function slugifyCompany(value) {
  return asciiFold(value)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'unknown';
}

/**
 * Whether a value is a complete http(s) URL, and so can become a dedup key.
 *
 * A value carrying whitespace (a newline, tab or space) is not a URL: it is
 * written into the report's `**URL:**` line and the TSV url cell, where an
 * embedded newline becomes a forged header field of its own.
 *
 * @param {unknown} value - Candidate posting URL.
 * @returns {boolean} True only for a parseable http/https URL with a host.
 */
export function isPostingUrl(value) {
  if (typeof value !== 'string' || /\s/.test(value)) return false;
  try {
    const parsed = new URL(value);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname !== '';
  } catch {
    return false;
  }
}

/**
 * Normalize a model-reported score into the tracker's score cell.
 *
 * Evaluators extract the whole rest of the `SCORE:` line and validate only its
 * numeric prefix, so `SCORE: 4.2 (strong fit)` passes validation and arrives
 * here intact.
 *
 * @param {unknown} value - Score as extracted from the model's summary block.
 * @returns {string} `X.X/5`, or the documented `N/A` sentinel (#1799).
 */
export function normalizedTrackerScore(value) {
  const clean = tsvSafe(value);
  // Parse, do not pattern-match the string. Two bugs lived in the old guard:
  // `/n\/?a/i` was unanchored with an optional slash, so bare `na` matched and a
  // real score with trailing prose -- `4.2 (final)`, `4.2 (internal)`,
  // `4.5 - strong signal` -- was recorded as `N/A`; and the `/5` early return kept
  // the whole string, so `4.2/10` became `4.2/5` and merged as a genuine score.
  // Trailing prose is tolerated because models produce it; a denominator that is
  // not 5, or a value outside 0..5, is refused rather than reinterpreted.
  // A decimal comma (4,2) is the nl, de and fr spelling. On a 0..5 scale it
  // cannot be a thousands separator.
  const parsed = clean.match(/^(\d+(?:[.,]\d+)?)/);
  if (!parsed) return 'N/A';
  const score = parseFloat(parsed[1].replace(',', '.'));
  // The denominator is load-bearing wherever it sits. Requiring it immediately
  // after the number read `4.2 (strong fit)/10` -- a ten-point score with an
  // annotation -- as a bare 4.2 and wrote `4.2/5`, the same wrong number
  // `8/10` used to produce. The first denominator in the cell is taken and must
  // be 5; absent one, the scale is the contract's. A cell that puts an unrelated
  // fraction first (`4.2 (fit 3/4 axes)`) is refused rather than guessed at --
  // N/A is recoverable, a wrong score is not.
  const denominator = clean.match(/\/\s*(\d+(?:\.\d+)?)/);
  const scale = denominator ? parseFloat(denominator[1]) : 5;
  if (!Number.isFinite(score) || scale !== 5 || score < 0 || score > 5) return 'N/A';
  return `${score}/5`;
}

/**
 * Header row plus one data row for a tracker addition.
 *
 * Labels match `TSV_ADDITION_HEADER` in tracker-parse.mjs, then `via` and
 * `url` only when set, in that order. An empty URL is omitted, not written
 * as a blank cell. persist-evaluation-report.mjs writes this text.
 * web/src/lib/report-persist.mjs keeps a matching copy because the Next
 * bundle cannot import this file. tests/persist-evaluation-report.test.mjs
 * fails if the two copies disagree.
 *
 * @param {{num: string, today: string, company: string, role: string, score: string, reportFile: string, notes: string, via: string|null, url: string}} row
 * @returns {string}
 */
export function trackerTsvLine({ num, today, company, role, score, reportFile, notes, via, url }) {
  const labels = ['num', 'date', 'company', 'role', 'status', 'score', 'pdf', 'report', 'notes'];
  const fields = [
    num, today, company, role, 'Evaluated', score, '❌',
    `[${num}](reports/${reportFile})`, notes,
  ];
  if (via) {
    labels.push('via');
    fields.push(via);
  }
  if (url) {
    labels.push('url');
    fields.push(url);
  }
  return `${labels.join('\t')}\n${fields.join('\t')}\n`;
}

// A fence followed by another opening fence was never closed, so it hides nothing.
const fenceSource = (opener = '') => String.raw`^[ \t]*(?=(?<fence>${'`'}{3,}|~{3,}))\k<fence>[^${'`'}\n]*(?=\n)(?:(?!\n[ \t]*\k<fence>${opener})[\s\S])*\n[ \t]*\k<fence>[${'`'}~]*[ \t]*$`;
const CLOSE_SOURCE = '(?<close><\\/think(?:ing)?>)';
// Finds the tag that closes the reasoning. The alternatives before it step over text that
// shows the tags: a code block, a code span and a pair of tags in one line.
// A pair whose opening tag starts a line is a block of its own, further down.
// A code span may wrap onto the next line, but a tag at either end of a line is a
// real one: reasoning can leave a backtick open.
const CLOSE_RE = new RegExp([
  fenceSource(),
  /(?<!`)(?<ticks>`+)(?!`)(?:(?!\n[^\S\n]*(?:\n|<\/think)|<\/think(?:ing)?>[^\S\n]*\n)[\s\S])*?(?<!`)\k<ticks>(?!`)/.source,
  /<think(?:ing)?>(?:(?!<think)[^\n])*?<\/think(?:ing)?>/.source,
  /^[ \t]*<think(?:ing)?>(?:(?!<think)[\s\S])*?<\/think(?:ing)?>/.source,
  CLOSE_SOURCE,
].join('|'), 'gim');

/** A tag that a sentence mentions or quotes: "models end with </think> here", "it ends with </think>." */
const isMentioned = (text, start, end) => {
  const before = text.slice(Math.max(0, start - 3), start);
  const after = text.slice(end, end + 20);
  return (/[\p{L}\p{N},:][ \t]$/u.test(before) && /^(?:[ \t]+[\p{Ll}\p{Lo}]|[.,;:!?)])/u.test(after))
    || (/["'`“‘«]$/.test(before) && /^["'`”’»]/.test(after));
};

// Where the reasoning did open and CLOSE_RE found no end, less counts as shown: a closed code block
// and a pair of tags inside a line. A fence right behind the tag, or after a blank line, opens the
// answer's own block, so the one before it was never closed. A fence on the next line can close a
// block that shows the tag as well, and then a refused reply is better than a draft saved as the answer.
const REAL_CLOSE_RE = new RegExp([
  fenceSource(String.raw`|<\/think(?:ing)?>(?:[ \t]*\n(?=[ \t]*\n)\s*|[ \t]*)\k<fence>`),
  /<think(?:ing)?>(?<=\S[ \t]*<think(?:ing)?>)(?:(?!<think)[^\n])*?<\/think(?:ing)?>/.source,
  CLOSE_SOURCE,
].join('|'), 'gim');

/**
 * The code spans in text.slice(from, to), as [start, end] in order. A backtick left open undoes the
 * spans of its own line only. Two neighbouring lines that each leave one open share a span: it wraps,
 * and which backtick of the paragraph is the stray one can't be told. With other lines between the
 * two it is a guess, so those stretches are kept apart.
 */
function codeSpans(text, from, to) {
  const spans = [];
  const guesses = [];
  const isOdd = (marks) => marks?.length % 2 === 1;
  const collect = (start, part, counts = () => true) => {
    const marks = {};
    for (const m of part.matchAll(/`+/g)) (marks[m[0]] ??= []).push(start + m.index);
    for (const m of part.matchAll(/(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g)) {
      if (!isOdd(marks[m[1]]) && counts(m[1])) spans.push([start + m.index, start + m.index + m[0].length]);
    }
    return marks;
  };
  const paragraph = text.slice(from, to);
  const all = collect(from, paragraph);
  let above = {};
  let open = {};
  for (const line of paragraph.matchAll(/[^\n]+/g)) {
    const found = collect(from + line.index, line[0], (run) => isOdd(all[run]));
    // A code fence wraps nothing. Indented by more than three spaces, a line is no fence.
    const isFence = /^ {0,3}(?:`{3}|~{3})/.test(line[0]);
    const marks = isFence ? {} : found;
    if (isFence) open = {};
    for (const run of Object.keys(marks)) {
      if (!isOdd(marks[run])) continue;
      const end = marks[run][0] + run.length;
      if (isOdd(all[run]) && isOdd(above[run])) spans.push([above[run].at(-1), end]);
      if (open[run]) open[run][1] = end;
      else guesses.push(open[run] = [marks[run].at(-1), 0]);
    }
    above = marks;
  }
  const inOrder = (list) => list.sort((a, b) => a[0] - b[0]);
  return [inOrder(spans), inOrder(guesses)];
}

/** Whether `index` is in one of the ordered spans. Those that end before it are dropped: tags come in order. */
function isInside(spans, index) {
  while (spans.length && spans[0][1] <= index) spans.shift();
  return spans.length > 0 && spans[0][0] <= index;
}

function closingTag(reply, opened) {
  // The patterns take a line to end at "\n". Same length, so a position in one is the same in the other.
  const text = reply.replace(/\r\n/g, ' \n');
  // A line of blanks parts two paragraphs as an empty one does.
  const breaks = [...text.matchAll(/\n[^\S\n]*(?=\n)/g)].map((m) => m.index + m[0].length);
  const firstReal = (tags) => {
    let from = 0;
    let end = -1;
    let next = 0;
    let spans = [];
    let guesses = [];
    for (const m of text.matchAll(tags)) {
      if (!m.groups.close || isMentioned(text, m.index, m.index + m[0].length)) continue;
      if (m.index > end) {
        while (next < breaks.length && breaks[next] < m.index) from = breaks[next++];
        end = breaks[next] ?? text.length;
        [spans, guesses] = codeSpans(text, from, end);
      }
      const before = text.slice(Math.max(0, m.index - 20), m.index);
      // At either end of a line the tag is real, as in CLOSE_RE.
      const alone = /(?:^|\n)[ \t]*$/.test(before) || /^[ \t]*(?:\n|$)/.test(text.slice(m.index + m[0].length, m.index + m[0].length + 20));
      if (alone) return m;
      if (isInside(spans, m.index)) continue;
      // Between two sentences it is more likely the end of the reasoning than part of a code span.
      if (/[.!?\u2026\u3002]["'\u2019\u201d)\]*_]*[ \t]*$/.test(before) || !isInside(guesses, m.index)) return m;
    }
    return null;
  };
  // Where the reasoning did open, an unclosed fence or backtick may have hidden the real tag.
  return firstReal(CLOSE_RE) ?? (opened ? firstReal(REAL_CLOSE_RE) : null);
}

/**
 * Split a reply's text into the model's reasoning and its answer.
 *
 * Some endpoints send the reasoning in a field of its own. Others leave it in
 * `content`, in <think> tags: Groq's `raw` reasoning format does, and so does a
 * local server with no reasoning parser. A chat template that opens the tag in
 * the prompt leaves only the closing one in the reply.
 *
 * Reasoning drafts the report and quotes its template, so nothing is read from
 * it and it is not saved as part of the answer. A block that never closes holds
 * no answer.
 *
 * @param {unknown} content - The reply's text. Anything else holds no answer, so
 *   the caller's check for an empty reply refuses it.
 * @param {{promptOpened?: boolean}} [options] - promptOpened: false when the endpoint
 *   sent the reasoning in its own field. A closing tag alone is then part of the answer.
 * @returns {{reasoning: string, answer: string}} Without the tags. With no
 *   reasoning, `answer` is the content as it came.
 */
export function splitReasoning(content, { promptOpened = true } = {}) {
  let answer = typeof content === 'string' ? content : '';
  const reasoning = [];
  for (;;) {
    const open = /^\s*<think(?:ing)?>/i.exec(answer);
    // Only the first block may have been opened in the prompt.
    if (!open && (!promptOpened || reasoning.length > 0)) break;
    const text = open ? answer.slice(open[0].length) : answer;
    const close = closingTag(text, Boolean(open));
    if (!open && !close) break;
    reasoning.push(text.slice(0, close?.index).trim());
    answer = close ? text.slice(close.index + close[0].length) : '';
  }
  return { reasoning: reasoning.filter(Boolean).join('\n\n'), answer: reasoning.length ? answer.trimStart() : answer };
}

/**
 * The reasoning that a message or a stream delta of a chat completion carries in
 * a field of its own: `reasoning_content` (DeepSeek) or `reasoning` (OpenRouter,
 * Groq). One that holds only blanks does not hide the other. '' when it has none.
 *
 * @param {any} message - `choices[0].message`, or a stream's `choices[0].delta`.
 * @returns {string}
 */
export function reasoningField(message) {
  const fields = [message?.reasoning_content, message?.reasoning].filter((text) => typeof text === 'string');
  return fields.find((text) => text.trim()) ?? fields.find(Boolean) ?? '';
}

/**
 * The answer in a whole (not streamed) chat completion message. With the
 * reasoning in its own field, a closing tag in `content` is the answer's own.
 *
 * @param {any} message - `choices[0].message`.
 * @returns {string}
 */
export function messageAnswer(message) {
  return splitReasoning(message?.content, { promptOpened: !reasoningField(message).trim() }).answer;
}

const SUMMARY_LINE = /^\s*(?:[-+\u2022]\s+|\*\s+)?[*_]*\s*(COMPANY|ROLE|SCORE|ARCHETYPE|LEGITIMACY)\s*[*_]*\s*:\s*[*_]*\s*(.*?)\s*[*_]*\s*$/i;

/**
 * Read the fields of a model's `---SCORE_SUMMARY---` block.
 *
 * Models often bold or bullet the keys (`**COMPANY:** Acme`, `- **SCORE**: 4.2/5`).
 * Those marks and a trailing `/5` on the score are dropped, so the values can
 * go straight into a report header and a tracker cell.
 *
 * @param {string} text - The model's answer, without its reasoning: the first
 *   block counts, and reasoning often drafts one.
 * @param {{keepScale?: boolean}} [options] - Preserve the full score for callers that validate the scale.
 * @returns {{company: string, role: string, score: string, archetype: string, legitimacy: string} | null}
 *   null when the reply has no block. A key the block does not carry is ''.
 */
export function parseScoreSummary(text, { keepScale = false } = {}) {
  const block = String(text ?? '').match(/---SCORE_SUMMARY---\s*([\s\S]*?)---END_SUMMARY---/);
  if (!block) return null;
  const fields = { company: '', role: '', score: '', archetype: '', legitimacy: '' };
  for (const line of block[1].split('\n')) {
    const m = line.match(SUMMARY_LINE);
    const key = m?.[1].toLowerCase();
    if (key && !fields[key]) fields[key] = m[2];
  }
  if (!keepScale) fields.score = fields.score.replace(/\s*\/\s*5(?!\d|\.\d)[.,;]?/, '');
  return fields;
}
