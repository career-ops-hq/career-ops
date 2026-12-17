/**
 * The parts of cv.md the Studio compares a tailored CV against: the summary
 * paragraph and each experience entry's bullets.
 *
 * cv.md's shape knowledge lives in the core's lib/cv-markdown.mjs, which the
 * caller passes in. The web app cannot import core modules statically, and a
 * second copy of the Pandoc rules would drift from the checks that use them.
 *
 * @typedef {{company: string, bullets: string[]}} BaseEntry
 * @typedef {{summary: string|null, entries: BaseEntry[]}} BaseCv
 * @typedef {typeof import("../../../../lib/cv-markdown.mjs")} CvMarkdown
 */

const SUMMARY_HEADING = /^(professional\s+)?(summary|profile|about( me)?)$/i;
const BULLET = /^\s*[-*+]\s+(.*)$/;
// A line that starts a Markdown block of its own, so it ends the bullet above
// it instead of continuing it. The same boundary sourceBlocks() in
// cv-from-json.mjs uses, plus code fences: that reader returns whole blocks
// for the PDF fact gate, while this one needs each bullet on its own, so the
// boundary is shared but the block reader is not. Numbered and unicode
// markers only end a bullet here; they do not start one, as before.
const BLOCK_START = /^\s*(?:[-*+•‣◦⁃∙]\s|\d+[.)]\s|#|\||>|<|```|~~~)/u;
// A thematic break, contiguous or spaced ("---", "* * *", "_ _ _"). Checked
// before BULLET: "- - -" and "* * *" would otherwise start a false bullet.
const THEMATIC_BREAK = /^\s*(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/;

/**
 * @param {string} md
 * @param {CvMarkdown} cvMarkdown
 * @returns {BaseCv}
 */
export function parseBaseCv(md, cvMarkdown) {
  const { findExperienceSections, parseCompanyHeading, headingText, normalizePandocLine, toPlainText, boldLineText } = cvMarkdown;
  /** @type {BaseEntry[]} */
  const entries = [];
  for (const lines of findExperienceSections(md)) {
    let current = null;
    // A cv.md converted with Pandoc wraps at 72 columns, so a longer bullet
    // continues on the next line. Keep the Markdown fragments and join them
    // before toPlainText(), so emphasis split across the wrap still reads as
    // one span. The bullet ends at a blank line or the next block.
    let bullet = null;
    const flush = () => {
      if (bullet && current) current.bullets.push(toPlainText(joinWrapped(bullet)));
      bullet = null;
    };
    for (const line of lines) {
      const heading = parseCompanyHeading(line) ?? (headingText(line, 3) !== null ? { company: toPlainText(headingText(line, 3)) } : null);
      if (heading) {
        flush();
        current = { company: toPlainText(heading.company), bullets: [] };
        entries.push(current);
        continue;
      }
      if (!line.trim()) {
        flush();
        continue;
      }
      if (THEMATIC_BREAK.test(line)) {
        flush();
        continue;
      }
      const start = BULLET.exec(line);
      if (start) {
        flush();
        if (current) bullet = [start[1].trim()];
        continue;
      }
      // A bold title or dates line under a bullet is the next role's header,
      // not the end of the bullet's sentence.
      if (BLOCK_START.test(line) || boldLineText(line) !== null) {
        flush();
        continue;
      }
      if (bullet) bullet.push(line.trim());
    }
    flush();
  }
  return { summary: summaryOf(md, headingText, normalizePandocLine, toPlainText), entries };
}

// Soft wraps join with a space, except a word split at its hyphen
// ("real-" / "time"), which was one word before the wrap. A spaced dash
// ("cost -" / "benefit") keeps its spaces, and so does a suspended hyphen
// ("front-" / "and back-end"), where the conjunction shows the fragment was
// never joined to what follows.
function joinWrapped(parts) {
  let text = "";
  for (const part of parts) {
    if (!text) text = part;
    else if (/[\p{L}\p{N}]-$/u.test(text) && /^\p{Ll}/u.test(part) && !/^(?:and|or)(?:\s|$)/u.test(part)) text += part;
    else text += ` ${part}`;
  }
  return text;
}

function summaryOf(md, headingText, normalizePandocLine, toPlainText) {
  const lines = md.replace(/\r\n/g, "\n").split("\n").map(normalizePandocLine);
  const start = lines.findIndex((l) => {
    const h = headingText(l, 2);
    return h !== null && SUMMARY_HEADING.test(toPlainText(h).trim());
  });
  if (start < 0) return null;
  const body = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,2}\s/.test(line)) break;
    if (line.trim()) body.push(line.trim());
    else if (body.length) break;
  }
  return body.length ? toPlainText(body.join(" ")) : null;
}
