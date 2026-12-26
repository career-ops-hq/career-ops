/**
 * Where a report's own `## Machine Summary` section starts.
 *
 * The archived JD is pasted verbatim (#2789), and a posting is untrusted text:
 * it can carry its own "## Machine Summary" heading and YAML fence. A reader
 * that takes the first match in the file would read that block instead of the
 * report's, and debrief-sync.mjs would rewrite it.
 *
 * Reports put the real block in one of two places. Older reports have it
 * ahead of the archive (right after the header). Batch reports have it after
 * the archive, and since #6156 every report has it as the last section. So a
 * summary heading ahead of the first "## Job Description" heading is the real
 * one, and with none there, the real one is the last summary heading in the
 * report.
 *
 * Headings inside fenced code blocks are not the report's: an example of the
 * block is skipped (#6023). From the archive on, the last heading line is
 * taken whether or not it sits in a fence, and refused when it does. The JD
 * can open a fence it never closes; skipping fenced lines there would hide
 * the real heading and hand the choice to a heading the JD wrote. A line of
 * inline code is not an opening fence: a backtick fence cannot carry a
 * backtick in its info string, so ``` npm install ``` in a posting does not
 * hide the summary behind it.
 *
 * A heading the posting carries after that is refused too: the report's own
 * summary closes the report, so its YAML fence must be followed only by the
 * end of the report, a thematic break, the next template section (`## A)` to
 * `## H)`) or a section a workflow appends to the finished report
 * (`## Cover Letter Draft` from modes/oferta.md, `## HM Audit` from
 * modes/pdf/hm-audit.md, `## Application Answers` from modes/apply.md). A
 * posting's heading has posting text or a heading of its own after its fence
 * and never qualifies.
 *
 * Every reader takes the block through machineSummaryFence() below, so they
 * all accept the same block: the fence the report writers emit (```yaml;
 * ```yml and an untagged fence are read too). loadMachineSummary() parses it:
 * lib/machine-summary.mjs in core (through loadYaml), and
 * web/src/lib/machine-summary.mjs in the web app.
 *
 * web/src/lib/machine-summary-section.mjs is a byte-identical copy (the web
 * app cannot import core modules); tests/machine-summary-section.test.mjs
 * keeps the two in step.
 */

const SUMMARY_HEADING = /^##[ \t]*Machine Summary[ \t]*\r?$/i;
const JD_HEADING = /^##[ \t]+Job Description\b/i;
const FENCE_MARK = /^ {0,3}(`{3,}|~{3,})(.*?)\r?$/;
const YAML_OPEN = /^ {0,3}(`{3,})[ \t]*(?:ya?ml[ \t]*)?\r?$/i;
const CLOSE = /^ {0,3}(`{3,})[ \t]*\r?$/;
const SECTION_HEADING = /^##[ \t]+[A-H]\)/;
const APPENDED_SECTION = /^##[ \t]+(?:Cover Letter Draft|HM Audit|Application Answers)\b/i;
const THEMATIC_BREAK = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;

/**
 * Offset of the report's own `## Machine Summary` heading line, or -1.
 * @param {string} markdown
 * @returns {number}
 */
export function machineSummaryStart(markdown) {
  const text = String(markdown ?? '');
  let offset = 0;
  let fence = null;
  let afterArchive = false;
  let last = -1;
  let lastEnd = -1;
  let lastFenced = false;
  for (const line of text.split('\n')) {
    const mark = line.match(FENCE_MARK);
    if (afterArchive && SUMMARY_HEADING.test(line)) {
      last = offset;
      lastEnd = offset + line.length + 1;
      lastFenced = fence !== null;
    }
    if (fence) {
      if (mark && mark[1][0] === fence[0] && mark[1].length >= fence.length && !mark[2].trim()) fence = null;
    } else if (mark && !(mark[1][0] === '`' && mark[2].includes('`'))) {
      // A backtick fence's info string cannot carry a backtick: inline code.
      fence = mark[1];
    } else if (!afterArchive && SUMMARY_HEADING.test(line)) {
      return offset;
    } else if (JD_HEADING.test(line)) {
      afterArchive = true;
    }
    offset += line.length + 1;
  }
  if (last < 0 || lastFenced) return -1;
  return endsReport(text, lastEnd) ? last : -1;
}

/**
 * True when the report ends at the post-archive Machine Summary heading whose
 * line ends at `headingEnd`: the heading's YAML fence, then only the end of
 * the report, a thematic break, the next template section (`## A)` to
 * `## H)`) or a section appended to the finished report (`## Cover Letter
 * Draft`, `## HM Audit`, `## Application Answers`). A heading the archived
 * posting carries has posting text or a heading of its own after its fence,
 * and a fence still open at the end of the report is refused.
 * @param {string} text
 * @param {number} headingEnd
 * @returns {boolean}
 */
function endsReport(text, headingEnd) {
  const lines = text.slice(headingEnd).split('\n').map(line => line.replace(/\r$/, ''));
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i += 1;
  if (i >= lines.length) return false;
  const open = lines[i].match(YAML_OPEN);
  if (!open) return false;
  const mark = open[1];
  i += 1;
  while (i < lines.length) {
    const close = lines[i].match(CLOSE);
    if (close && close[1].length >= mark.length) break;
    i += 1;
  }
  if (i >= lines.length) return false;
  i += 1;
  while (i < lines.length && (!lines[i].trim() || THEMATIC_BREAK.test(lines[i]))) i += 1;
  return i >= lines.length || SECTION_HEADING.test(lines[i]) || APPENDED_SECTION.test(lines[i]);
}

/**
 * The report from its own `## Machine Summary` heading to the end, or '' when
 * it has none. The section starts with the heading, so a reader anchors its
 * fence pattern with `^` to read this block and no later one.
 * @param {string} markdown
 * @returns {string}
 */
export function machineSummarySection(markdown) {
  const start = machineSummaryStart(markdown);
  return start < 0 ? '' : String(markdown ?? '').slice(start);
}

/**
 * The YAML fence of the report's own Machine Summary: its body and the body's
 * offsets in markdown, or null when the report has none. Only blank lines may
 * sit between the heading and the fence, and the fence is ```yaml, ```yml or
 * untagged; any other tag (```json) is not the block. The body runs up to the
 * line before the closing fence, so a CRLF body keeps its trailing \r.
 * @param {string} markdown
 * @returns {{ body: string, start: number, end: number } | null}
 */
export function machineSummaryFence(markdown) {
  const text = String(markdown ?? '');
  const heading = machineSummaryStart(text);
  if (heading < 0) return null;
  let at = text.indexOf('\n', heading) + 1;
  let open = null;
  let start = -1;
  while (at > 0 && at <= text.length) {
    const eol = text.indexOf('\n', at);
    const line = text.slice(at, eol < 0 ? text.length : eol);
    if (open) {
      const close = line.match(CLOSE);
      if (close && close[1].length >= open.length) {
        const end = Math.max(start, at - 1);
        return { body: text.slice(start, end), start, end };
      }
    } else if (line.trim()) {
      const mark = line.match(YAML_OPEN);
      if (!mark) return null;
      open = mark[1];
      start = eol < 0 ? text.length : eol + 1;
    }
    if (eol < 0) break;
    at = eol + 1;
  }
  return null;
}

/**
 * A Machine Summary value as text: a trimmed non-empty string, or a finite
 * number in decimal. Anything else (null, a list, a map, a boolean) is null.
 * @param {unknown} value
 * @returns {string | null}
 */
export function summaryText(value) {
  if (typeof value === 'string') return value.trim() || null;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}
