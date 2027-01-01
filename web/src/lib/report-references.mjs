/**
 * Report numbers a tracker row references.
 *
 * The web build cannot import the core `tracker-parse.mjs` from outside
 * `web/`. `extractTrackerReportNumbers` below is the membership test from
 * that module: both the numeric markdown label and the local report filename,
 * with Notes used only when the Report cell names no report. A parity test
 * compares this copy with the core.
 *
 * Ownership is stricter than that fallback. A Report link and a Notes link
 * are independent references, so `rowReportReferences` reads each cell on
 * its own and unions the numbers. Counting and self-subtraction both use
 * that union, or a Notes mention beside a Report link would be invisible
 * and another row could open that report by filename.
 */

/**
 * Undo the destination escapes tracker-parse.mjs undoes.
 * @param {string} text
 * @returns {string}
 */
function unescapeDestination(text) {
  return text.replace(/\\([\\()<> ])/g, "$1");
}

/**
 * Markdown link destination, same rules as tracker-parse.mjs
 * `markdownLinkDestination`.
 * @param {string} raw
 * @returns {string|null}
 */
function markdownLinkDestination(raw) {
  const value = String(raw).trimStart();
  if (value.startsWith("<")) {
    for (let i = 1; i < value.length; i++) {
      if (value[i] === "\\") i++;
      else if (value[i] === ">") return unescapeDestination(value.slice(1, i));
    }
    return null;
  }

  let depth = 0;
  let end = value.length;
  for (let i = 0; i < value.length; i++) {
    if (value[i] === "\\") {
      i++;
      continue;
    }
    if (value[i] === "(") depth++;
    else if (value[i] === ")" && depth > 0) depth--;
    else if (/\s/.test(value[i]) && depth === 0) {
      end = i;
      break;
    }
  }
  const destination = value.slice(0, end).trim();
  return destination ? unescapeDestination(destination) : null;
}

/**
 * Every markdown link in a string, as `{label, target}` in encounter order.
 * The walk matches tracker-parse.mjs `scanMarkdownLinks`.
 * @param {string} value
 * @returns {{label: string, target: string}[]}
 */
function parseMarkdownLinks(value) {
  const links = [];
  let cursor = 0;
  while (cursor < value.length) {
    const labelStart = value.indexOf("[", cursor);
    if (labelStart === -1) break;

    let labelEnd = -1;
    for (let i = labelStart + 1; i < value.length; i++) {
      if (value[i] === "\\") i++;
      else if (value[i] === "]") {
        labelEnd = i;
        break;
      }
    }
    if (labelEnd === -1) break;
    if (value[labelEnd + 1] !== "(") {
      cursor = labelEnd + 1;
      continue;
    }

    let depth = 1;
    let linkEnd = -1;
    for (let i = labelEnd + 2; i < value.length; i++) {
      if (value[i] === "\\") i++;
      else if (value[i] === "(") depth++;
      else if (value[i] === ")" && --depth === 0) {
        linkEnd = i;
        break;
      }
    }
    if (linkEnd === -1) {
      cursor = labelEnd + 1;
      continue;
    }

    const target = markdownLinkDestination(value.slice(labelEnd + 2, linkEnd));
    if (target != null) links.push({ label: value.slice(labelStart + 1, labelEnd), target });
    cursor = linkEnd + 1;
  }
  return links;
}

/**
 * Report number a local report target names, or null.
 * Same rules as tracker-parse.mjs `reportNumberFromTarget`.
 * @param {string} rawTarget
 * @returns {number|null}
 */
function reportNumberFromTarget(rawTarget) {
  const target = String(rawTarget).trim().replace(/^<|>$/g, "");
  if (!target || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(target)) return null;
  const pathname = target.split(/[?#]/, 1)[0];
  const match = pathname.match(/(?:^|[\\/])reports[\\/]0*(\d+)-/i)
    || pathname.match(/(?:^|[\\/])0*(\d+)-[^\\/]*\.md$/i);
  if (!match) return null;
  const num = parseInt(match[1], 10);
  return Number.isInteger(num) && num > 0 ? num : null;
}

/**
 * Report links inside a free-form Notes cell.
 * Same rules as tracker-parse.mjs `scanNotesForReportLinks`: the path must
 * contain a `reports/` segment, and absolute URLs are ignored.
 * @param {string} [notesCell]
 * @returns {{target: number, label: null}[]}
 */
function scanNotesForReportLinks(notesCell) {
  const notes = String(notesCell ?? "").trim();
  if (!notes) return [];
  const seen = new Set();
  const links = [];
  for (const link of parseMarkdownLinks(notes)) {
    const target = String(link.target).trim().replace(/^<|>$/g, "");
    if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(target)) continue;
    const pathname = target.split(/[?#]/, 1)[0];
    if (!/(?:^|[\\/])reports[\\/]/i.test(pathname)) continue;
    const match = pathname.match(/(?:^|[\\/])reports[\\/]0*(\d+)-/i);
    if (!match) continue;
    const num = parseInt(match[1], 10);
    if (!Number.isInteger(num) || num <= 0 || seen.has(num)) continue;
    seen.add(num);
    links.push({ target: num, label: null });
  }
  return links;
}

/**
 * Report links a tracker row names. Notes are read only when the Report
 * cell names no report, matching tracker-parse.mjs `extractTrackerReportLinks`.
 * @param {string} reportCell
 * @param {string} [notesCell]
 * @returns {{target: number, label: number|null}[]}
 */
function extractTrackerReportLinks(reportCell, notesCell = "") {
  const value = String(reportCell ?? "").trim();
  if (!value || value === "-" || value === "—") return scanNotesForReportLinks(notesCell);

  const links = [];
  const markdownLinks = parseMarkdownLinks(value);
  for (const link of markdownLinks) {
    const target = reportNumberFromTarget(link.target);
    if (target == null) continue;
    const rawLabel = link.label.trim();
    const labelNum = /^\d+$/.test(rawLabel) ? parseInt(rawLabel, 10) : null;
    links.push({ target, label: labelNum != null && labelNum > 0 ? labelNum : null });
  }

  if (markdownLinks.length === 0) {
    const target = reportNumberFromTarget(value);
    if (target != null) links.push({ target, label: null });
  }
  return links.length > 0 ? links : scanNotesForReportLinks(notesCell);
}

/**
 * Report IDs referenced by one tracker Report cell, with the Notes fallback
 * used by the core. Same result as tracker-parse.mjs `extractTrackerReportNumbers`.
 * @param {string} reportCell
 * @param {string} [notesCell]
 * @returns {number[]}
 */
export function extractTrackerReportNumbers(reportCell, notesCell = "") {
  const numbers = new Set();
  for (const { target, label } of extractTrackerReportLinks(reportCell, notesCell)) {
    if (label != null) numbers.add(label);
    numbers.add(target);
  }
  return [...numbers];
}

/**
 * Report numbers one tracker row references, reading Report and Notes
 * independently and keeping each number once.
 * @param {string | undefined} reportCell
 * @param {string | undefined} notesCell
 * @returns {number[]}
 */
export function rowReportReferences(reportCell, notesCell) {
  const numbers = new Set(extractTrackerReportNumbers(reportCell ?? "", ""));
  for (const num of extractTrackerReportNumbers("", notesCell ?? "")) numbers.add(num);
  return [...numbers];
}

/**
 * How many tracker rows reference each report number. A row contributes a
 * number once, even when Report and Notes both name it.
 * @param {readonly { report?: string, notes?: string }[]} rows
 * @returns {Map<number, number>}
 */
export function reportReferenceCounts(rows) {
  const counts = new Map();
  for (const row of rows) {
    for (const num of rowReportReferences(row.report, row.notes)) {
      counts.set(num, (counts.get(num) ?? 0) + 1);
    }
  }
  return counts;
}

/**
 * True when a row other than this one references `target`. This row's own
 * Report and Notes mentions are subtracted, so a reference that belongs to
 * the row alone does not block its filename fallback. With no row, every
 * reference belongs to another row.
 * @param {ReadonlyMap<number, number>} counts
 * @param {{ report?: string, notes?: string } | undefined} row
 * @param {number} target
 * @returns {boolean}
 */
export function referencedByAnother(counts, row, target) {
  const own = row != null && rowReportReferences(row.report, row.notes).includes(target) ? 1 : 0;
  return (counts.get(target) ?? 0) - own > 0;
}
