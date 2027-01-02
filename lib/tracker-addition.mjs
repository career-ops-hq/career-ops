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
 * need. The two files it imports import nothing.
 */

import { asciiFold } from './ascii-fold.mjs';
import { JD_HEADING_RE, NEXT_REPORT_SECTION_RE } from './jd-archive-section.mjs';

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

// "Acme Inc." and "Acme" are one employer.
const CORPORATE_FORM_RE = /,? (?:inc|llc|ltd|limited|gmbh|ag|plc|co|corp|corporation)\.? ?$/i;

/**
 * Whether a text has a company's name in it, as words of its own: "metal" does not name "Meta".
 *
 * @param {string} text - A posting with its URL, or a CV.
 * @param {string} company
 * @returns {boolean}
 */
export function namesCompany(text, company) {
  // "Ørsted" is "orsted" in a URL. NFKD takes no "ø" or "ß" apart, asciiFold() does.
  const fold = (value) => value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[\u00df-\u017f]/g, (letter) => asciiFold(letter) || letter);
  // A URL writes "Café Nord" as "Caf%C3%A9%20Nord".
  const folded = fold(text.replace(/(?:%[\da-f]{2})+/gi, (escaped) => {
    try { return decodeURIComponent(escaped); } catch { /* Latin-1: "Caf%E9" */ }
    return escaped.replace(/%(..)/g, (_, code) => String.fromCharCode(parseInt(code, 16)));
  }));
  // Chinese, Japanese and Thai put no space around a name, and Korean adds its particle to the end.
  const edge = (letter, look) => (/[\p{sc=Han}\p{sc=Hira}\p{sc=Kana}\p{sc=Hang}\p{sc=Thai}]/u.test(letter) ? '' : look);
  const full = company.replace(/\s+/g, ' ');
  // Both forms, because "acmeinc.example" has the corporate form in it and "acme.example" does not.
  return [full, full.replace(CORPORATE_FORM_RE, '')].some((name) => {
    const letters = fold(name).match(/[\p{L}\p{N}]/gu);
    return letters !== null && new RegExp(edge(letters[0], '(?<![\\p{L}\\p{N}])') + letters.join('[^\\p{L}\\p{N}]*')
      + edge(letters.at(-1), '(?![\\p{L}\\p{N}])'), 'u').test(folded);
  });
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
  const denominator = clean.match(/\/\s*(\d+(?:[.,]\d+)?)/);
  const scale = denominator ? parseFloat(denominator[1].replace(',', '.')) : 5;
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

const SUMMARY_LINE = /^\s*(?:[-+\u2022]\s+|\*\s+)?[*_]*\s*(COMPANY|ROLE|SCORE|ARCHETYPE|LEGITIMACY)\s*[*_]*\s*:\s*[*_]*\s*(.*?)\s*[*_]*\s*$/i;

/**
 * Read the fields of a model's `---SCORE_SUMMARY---` block.
 *
 * Models often bold or bullet the keys (`**COMPANY:** Acme`, `- **SCORE**: 4.2/5`).
 * Those marks and a trailing `/5` on the score are dropped, so the values can
 * go straight into a report header and a tracker cell.
 *
 * @param {string} text - The model's whole reply.
 * @param {{keepScale?: boolean}} [options] - Preserve the full score for callers that validate the scale.
 * @returns {{company: string, role: string, score: string, archetype: string, legitimacy: string} | null}
 *   null when the reply has no block. A key the block does not carry is ''.
 */
export function parseScoreSummary(text, { keepScale = false } = {}) {
  const block = String(text ?? '').match(/---SCORE_SUMMARY---\s*([\s\S]*?)---END_SUMMARY---/);
  if (!block) return null;
  const fields = summaryFields(block[1].split('\n'));
  if (!keepScale) fields.score = fields.score.replace(/\s*\/\s*5(?!\d|[.,]\d)[.,;]?/, '');
  return fields;
}

function summaryFields(lines) {
  const fields = { company: '', role: '', score: '', archetype: '', legitimacy: '' };
  for (const line of lines) {
    const m = line.match(SUMMARY_LINE);
    const key = m?.[1].toLowerCase();
    if (key && !fields[key]) fields[key] = m[2];
  }
  return fields;
}

// The model's reasoning, and the posting when the model prints it back in the envelope it was sent in.
// Without its closing mark, either one runs to the end of the reply.
// A block inside another one opens on a line of its own.
const INNER_THINK = String.raw`\n[ \t]*<think(?:ing)?>(?:(?!<\/?think)[\s\S])*<\/think(?:ing)?>`;
const NOT_THE_REPORT = new RegExp(String.raw`<think(?:ing)?>(?:${INNER_THINK}|(?!<\/think)[\s\S])*<\/think(?:ing)?>|<think(?:ing)?>[\s\S]*?(?:<\/think(?:ing)?>|$)|\[UNTRUSTED INPUT START\][\s\S]*?(?:\[UNTRUSTED INPUT END\]|$)`, 'gi');
// The title every report format in modes/ opens with: "# Evaluation: Acme \u2014 Backend Engineer",
// "# Bewertung: ...", "# Evaluation : ...". Smaller models write it as "##".
const REPORT_TITLE = /^(#{1,3})\s+[*_]*\p{L}[\p{L}\p{M}]*[*_]*\s?:[*_]*\s+(.+)$/u;

// What a model writes for a company it does not know. A posting can hold the word itself.
const NO_COMPANY = /^[^\p{L}\p{N}]*(?:unknown|undisclosed|confidential|n\/a|not (?:stated|specified|disclosed|named|provided))(?: (?:company|employer|client))?[^\p{L}\p{N}]*$/iu;

// The scale in words, right behind the score or named as a scale: "4.2 out of 10", "4,2 von 10",
// "4.2 points out of 10", "4.2 on a scale of 1 to 10", "4.2 (scale: 0-10)". Any other "of N" is a
// remark: "4.2 (confidence of 95%)". normalizedTrackerScore() reads the one behind a slash.
const SCALE_OF = String.raw`(?:of|von|auf|sur|de|su|uit|av|af|z|na|из)`;
const WORDED_SCALE = new RegExp(String.raw`^\d+(?:[.,]\d+)?[\s*_([]*(?:(?:(?:points?|pts?|punkten?|puntos|punti|pontos|punten)\s+)?(?:out\s+)?${SCALE_OF}\s+|(?:\p{L}+\s+){0,3}(?:scale|s[ck]ala|schaal|escala|échelle|шкал\p{L}*)[\s:]+(?:${SCALE_OF}\s+)?)(?:[01]\s*(?:[-\u2013]|\p{L}+)\s*)?(\d+(?:[.,]\d+)?)`, 'iu');

/** The reply's own lines: without its reasoning and without the posting it copies. */
function reportLines(text, posting) {
  // SUMMARY_LINE is slow on a long run of blanks, which a model that loops can write.
  const plain = (raw) => raw.replace(/\s+/g, ' ').trim();
  // The score itself, so a copy still counts when the model bolds the key or adds a bullet.
  const scoreIn = (line) => {
    const [, key, value] = SUMMARY_LINE.exec(line) ?? [];
    return key?.toLowerCase() === 'score' ? value.replace(/[*_]+/g, '').toLowerCase() : null;
  };
  const posted = new Set(posting.split('\n').map((line) => scoreIn(plain(line))));
  let archived = false;
  return String(text ?? '').replace(NOT_THE_REPORT, '').split('\n').flatMap((raw) => {
    const line = plain(raw);
    archived = JD_HEADING_RE.test(line) || (archived && !NEXT_REPORT_SECTION_RE.test(line));
    if (archived) return [];
    // A score the posting has is copied from it, wherever the copy stands. A rule ends that group of lines.
    const score = scoreIn(line);
    return score !== null && posted.has(score) ? ['---'] : [line];
  });
}

/** Company and role of a title. Half the templates write the dash as "--". A model can write "-", which a name can hold too. */
function titleParts(title) {
  const dash = [/\s(?:[\u2013\u2014]|--)\s/, /\s-\s/].map((re) => re.exec(title)).find(Boolean);
  if (!dash) return {};
  const [company, role] = [title.slice(0, dash.index), title.slice(dash.index + dash[0].length)]
    .map((part) => part.replace(/^[\s*_]+|[*_]+$/g, '').trim());
  return { company, role };
}

/**
 * Read the verdict of a report that has no `---SCORE_SUMMARY---` block.
 *
 * Smaller local models leave out the markers, or the block, and still state the
 * company, the role and the score. Two places count: consecutive summary lines
 * without their markers, and the header the report format asks for, a title with
 * `**Score:**` under it. The lines come first, because a model can swap company
 * and role in the title.
 *
 * When a posting names no employer, the same models fill in one of their own,
 * often the candidate's last employer. That name would go into the tracker, so
 * it is dropped unless the posting has it.
 *
 * @param {string} text - The model's whole reply.
 * @param {string} posting - The posting, with its URL when there is one.
 * @returns {ReturnType<typeof parseScoreSummary>} null unless company, role and a
 *   score out of 5 are all there. The company is '' when the posting lacks it.
 */
export function parseReportVerdict(text, posting = '') {
  const lines = reportLines(text, posting);
  const complete = (fields) => {
    const scale = WORDED_SCALE.exec(fields.score)?.[1] ?? '5';
    const score = Number(scale.replace(',', '.')) === 5 ? normalizedTrackerScore(fields.score) : 'N/A';
    // A name in braces is the template's, not the report's.
    if (!fields.company || !fields.role || /[{}<>]/.test(fields.company + fields.role) || score === 'N/A') return null;
    return { ...fields, score: score.replace('/5', '') };
  };
  let verdict = null;
  for (let from = 0, to; from < lines.length; from = to + 1) {
    to = from;
    while (to < lines.length && (SUMMARY_LINE.test(lines[to]) || (to > from && !lines[to]))) to++;
    // The last ones count: a "Risk Summary" may give a few of them before the end.
    if (to > from) verdict = complete(summaryFields(lines.slice(from, to))) ?? verdict;
  }
  // The highest title first: a section can be named "## Match: Go services \u2014 Strong".
  const titles = lines.map((line, at) => ({ at, title: REPORT_TITLE.exec(line) })).filter(({ title }) => title)
    .sort((a, b) => a.title[1].length - b.title[1].length);
  for (const { at, title } of verdict ? [] : titles) {
    let to = at + 1;
    while (to < lines.length && !/^(?:#|---)/.test(lines[to])) to++;
    verdict = complete({ ...summaryFields(lines.slice(at + 1, to)), ...titleParts(title[2]) });
    if (verdict) break;
  }
  return verdict && (!NO_COMPANY.test(verdict.company) && namesCompany(posting, verdict.company) ? verdict : { ...verdict, company: '' });
}
