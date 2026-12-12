/**
 * Where a report's own `## Machine Summary` section starts, and the block it
 * carries.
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
 * the real heading and hand the choice to a heading the JD wrote.
 *
 * web/src/lib/machine-summary-section.mjs is a byte-identical copy (the web
 * app cannot import core modules); tests/machine-summary-section.test.mjs
 * keeps the two in step.
 */

import { hasYamlContent, loadYaml } from './yaml-document.mjs';

const SUMMARY_HEADING = /^##[ \t]*Machine Summary[ \t]*\r?$/i;
const JD_HEADING = /^##[ \t]+Job Description\b/i;
const FENCE_MARK = /^ {0,3}(`{3,}|~{3,})(.*)$/;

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
  let lastFenced = false;
  for (const line of text.split('\n')) {
    const mark = line.match(FENCE_MARK);
    if (afterArchive && SUMMARY_HEADING.test(line)) {
      last = offset;
      lastFenced = fence !== null;
    }
    if (fence) {
      if (mark && mark[1][0] === fence[0] && mark[1].length >= fence.length && !mark[2].trim()) fence = null;
    } else if (mark) {
      fence = mark[1];
    } else if (!afterArchive && SUMMARY_HEADING.test(line)) {
      return offset;
    } else if (JD_HEADING.test(line)) {
      afterArchive = true;
    }
    offset += line.length + 1;
  }
  return lastFenced ? -1 : last;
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

/** Info strings a summary fence may carry. An empty one is the untagged form. */
const SUMMARY_FENCE_INFO = new Set(['', 'yaml', 'yml', 'json']);

/**
 * The report's own Machine Summary fence: the body between the fences, and the
 * offsets a caller needs to rewrite it where it stands.
 *
 * Every reader takes its block from here, so one report cannot give one script
 * a summary another never sees (#8733). The tag is whatever a writer has used:
 * `yaml` (batch/batch-prompt.md and modes/oferta.md), `yml`, `json`, or none at
 * all. A fence of any length opens the block, so the four-backtick form a
 * report uses when its YAML holds a fence reads too; the closing fence has to
 * use the same character and be at least as long.
 *
 * Between the heading and the fence, prose is skipped, and so is any fenced
 * block whose tag is not one of those four: a `bash` example ahead of the
 * summary is not the summary. The search stops at the next section heading, so
 * a summary section with no fence cannot borrow one from the section below it.
 *
 * @param {string} markdown
 * @returns {{ body: string, start: number, end: number, tag: string, fence: string } | null}
 *   `body` is the fence's contents without the line break before the closing
 *   fence, `start` and `end` are its offsets in `markdown`, `tag` is the
 *   opening fence's info string lowercased ('' when untagged), and `fence` is
 *   its backtick run.
 */
export function machineSummaryBlock(markdown) {
  const text = String(markdown ?? '');
  const heading = machineSummaryStart(text);
  if (heading < 0) return null;
  let offset = text.indexOf('\n', heading);
  if (offset < 0) return null;
  offset += 1;
  let open = null;
  let skipped = null;
  while (offset < text.length) {
    const eol = text.indexOf('\n', offset);
    const lineEnd = eol < 0 ? text.length : eol;
    const line = text.slice(offset, lineEnd).replace(/\r$/, '');
    const mark = line.match(FENCE_MARK);
    if (skipped) {
      if (mark && mark[1][0] === skipped[0] && mark[1].length >= skipped.length && !mark[2].trim()) skipped = null;
    } else if (open) {
      if (mark && mark[1][0] === open.fence[0] && mark[1].length >= open.fence.length && !mark[2].trim()) {
        let end = offset;
        if (end > open.start && text[end - 1] === '\n') end -= 1;
        if (end > open.start && text[end - 1] === '\r') end -= 1;
        return { body: text.slice(open.start, end), start: open.start, end, tag: open.tag, fence: open.fence };
      }
    } else if (mark) {
      const tag = mark[2].trim().toLowerCase();
      if (SUMMARY_FENCE_INFO.has(tag)) {
        open = { fence: mark[1], tag, start: Math.min(lineEnd + 1, text.length) };
      } else {
        skipped = mark[1];
      }
    } else if (/^ {0,3}#{2,6}[ \t]/.test(line)) {
      // The summary section ends at the next heading. A fence past it belongs to
      // that section: the archived JD carries its own Machine Summary block, and
      // reading it would report the posting's numbers as the report's (#8921).
      break;
    }
    if (eol < 0) break;
    offset = eol + 1;
  }
  return null;
}

/**
 * The report's Machine Summary, parsed, with the block's offsets.
 *
 * A body of only blank lines and comments is no summary and returns null, and
 * so does malformed YAML: a reader that cannot parse the block has nothing to
 * report, and the callers that fall back (a title, the header score) do that
 * themselves. JSON is a YAML subset, so a `json` fence parses here too.
 *
 * @param {string} markdown
 * @param {{ schema?: unknown, load?: (text: string) => unknown }} [options]
 *   `schema` picks the js-yaml schema (evaluation-cache.mjs reads with
 *   JSON_SCHEMA so a date stays a string); `load` replaces the parser outright.
 *   Parsing goes through loadYaml, as every other reader of a user file does.
 * @returns {{ summary: unknown, body: string, start: number, end: number, tag: string, fence: string } | null}
 */
export function parseMachineSummaryBlock(markdown, options = {}) {
  const block = machineSummaryBlock(markdown);
  if (!block || !hasYamlContent(block.body)) return null;
  const load = options.load ?? ((text) => loadYaml(text, options.schema ? { schema: options.schema } : undefined));
  try {
    return { ...block, summary: load(block.body) };
  } catch {
    return null;
  }
}
