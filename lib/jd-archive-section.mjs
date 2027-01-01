/**
 * lib/jd-archive-section.mjs — the embedded JD archive section of a report.
 *
 * Every report must carry the posting's verbatim text under
 * `## Job Description (archived verbatim)` (#2789); check-jd-archive.mjs
 * enforces it. The evaluators that call a model API directly already hold that
 * text in memory, so they write the section themselves instead of asking the
 * model to copy it: a model can truncate, paraphrase, or leave the template
 * placeholder, and any of those defeats the archive.
 *
 * The heading and section-boundary patterns live here so the writer and
 * check-jd-archive.mjs, the reader, agree on what the section is.
 */

import { machineSummaryStart } from './machine-summary-section.mjs';

export const JD_ARCHIVE_HEADING = '## Job Description (archived verbatim)';

// Matches "## Job Description", with or without a parenthetical/suffix (the
// canonical heading is JD_ARCHIVE_HEADING). Content is read up to the next
// KNOWN report-section heading or end of file — not any "## " line, because a
// JD pasted verbatim can itself contain markdown-style sub-headings (e.g.
// "## Responsibilities"), which would otherwise truncate the section and
// falsely report a real archive as missing (CodeRabbit, PR #2791). The
// allowlist below is every section name modes/oferta.md's report template
// actually uses; a real JD's own text is vanishingly unlikely to collide with
// one verbatim.
export const JD_HEADING_RE = /^##\s+Job Description\b.*$/im;
export const NEXT_REPORT_SECTION_RE =
  /^##\s+(?:Machine Summary|Keywords extracted|[A-Z]\)|Block\s[A-Z]\b|Risk Summary|Cover Letter Draft|Post-evaluation|Liveness gate|Blacklist gate|Bounded Research Budget|Step 0\b)/im;

const FENCE_LINE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

/** The fence of a code block `text` opens and never closes (CommonMark), or null. */
function openFence(text) {
  let fence = null;
  for (const line of text.split('\n')) {
    const mark = FENCE_LINE.exec(line);
    if (!mark) continue;
    const [, run, info] = mark;
    if (!fence) fence = run[0] === '`' && info.includes('`') ? null : run;
    else if (run[0] === fence[0] && run.length >= fence.length && !info.trim()) fence = null;
  }
  return fence;
}

// A line such as "```npm install``` sets it up": inline code in CommonMark, an
// opening fence to machineSummaryStart() (machine-summary-section.mjs).
const INLINE_CODE_LINE = /^ {0,3}`{3,}[^`\n]+`/m;

/**
 * `jd` inside a fence longer than any run of backticks in it, which no line of
 * the posting can close, however a reader takes the posting's own fences.
 */
function fenced(jd) {
  const longest = (jd.match(/`+/g) ?? []).reduce((max, run) => Math.max(max, run.length), 2);
  const fence = '`'.repeat(longest + 1);
  return `${fence}\n${jd}\n${fence}`;
}

/**
 * Return `report` with the verbatim JD archived in it.
 *
 * check-jd-archive.mjs reads the FIRST "## Job Description" section, so a
 * section the model wrote itself (an evaluator whose prompt is
 * modes/oferta.md is told to) is replaced in place rather than left ahead of
 * this one. Without a model-written section, the archive is appended at the
 * end. An empty `jdText` leaves the report unchanged: there is nothing to
 * archive, and an empty section would only hide that from the check.
 *
 * The posting goes in unchanged, unless its code fences could run on over the
 * Machine Summary after it, or the summary reader would take a block of the
 * posting for the report's own summary (a report without one). Then the whole
 * posting goes inside a fence, where the reader refuses a summary heading. A
 * code block the report's own text leaves open can undo that, so the reader is
 * asked about the finished report, and that block is closed when it has to be.
 *
 * The posting's line endings become LF, like the report's: a reader that splits
 * on "\n" does not see a fence line that ends in CRLF.
 */
export function withJdArchiveSection(report, jdText) {
  const body = String(report ?? '');
  const jd = String(jdText ?? '').replace(/\r\n?/g, '\n').trim();
  if (!jd) return body;

  const m = JD_HEADING_RE.exec(body);
  let before = `${body.trimEnd()}\n\n`;
  let after = '';
  if (m) {
    before = body.slice(0, m.index);
    const rest = body.slice(m.index + m[0].length);
    const next = rest.search(NEXT_REPORT_SECTION_RE);
    if (next !== -1) after = `\n${rest.slice(next)}`;
  }

  const open = openFence(before);
  const closed = open ? `${before}${open}\n\n` : before;
  const block = fenced(jd);
  const tries = [[before, jd], [before, block], [closed, block]];
  if (openFence(jd) || INLINE_CODE_LINE.test(jd)) tries.shift();

  let archived;
  for (const [head, text] of tries) {
    const upToPosting = `${head}${JD_ARCHIVE_HEADING}\n\n${text}\n`;
    archived = `${upToPosting}${after}`;
    const start = machineSummaryStart(archived);
    if (start < head.length || start >= upToPosting.length) break;
  }
  return archived;
}
