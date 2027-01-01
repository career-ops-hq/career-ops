/**
 * lib/report-envelope.mjs — the evaluate worker's output channel, for core
 * spawners.
 *
 * A read-only evaluation worker cannot save its report. It prints the report
 * between two marker lines and the spawner writes it. The web's evaluate worker
 * has worked this way since #2185, and capture-server.mjs uses the same
 * contract (#9223).
 *
 * This is a copy of the contract half of web/src/lib/report-envelope.mjs. Core
 * cannot import web/: update-system.mjs ships no web/ (#3269).
 * tests/report-envelope-parity.test.mjs fails when the two copies disagree.
 *
 * Fail-closed: a marker counts only on a line of its own, and there must be
 * exactly one opener and one closer. A second of either is refused rather than
 * guessed at.
 */
export const OPEN_MARK = "<<report-md>>";
export const CLOSE_MARK = "<</report-md>>";

const OPENER = /^<<report-md>>[ \t]*$/gm;
const CLOSER_ALL = /^<<\/report-md>>[ \t]*$/gm;

/**
 * The envelope contract, as the worker is told it. The markers are described
 * mid-line, inside backticks: `codex exec` echoes its prompt to stdout, and a
 * marker at the start of a line in that echo would parse as a second envelope.
 */
export const REPORT_ENVELOPE_INSTRUCTION =
  `Do NOT save or edit any file, and do not run reserve-report-num.mjs or merge-tracker.mjs — the platform persists your output for you. Instead OUTPUT the finished report markdown inline, between two marker lines. The first line contains only \`${OPEN_MARK}\`, then the complete report (header, blocks A–G and the sections after them, Machine Summary YAML fence last), then a final line containing only \`${CLOSE_MARK}\`. Each marker appears exactly once. Emit the WHOLE report — never abbreviate, summarize, or write "unchanged"; the platform writes exactly these bytes to reports/.`;

/**
 * Extract the evaluation report from a worker's full output.
 *
 * @param {string} text - Everything the worker printed.
 * @returns {{ok: true, markdown: string} | {ok: false, error: string}}
 */
export function parseReportEnvelope(text) {
  if (typeof text !== "string") {
    return { ok: false, error: "No agent output to read a report envelope from." };
  }
  const normalized = text.replace(/\r\n/g, "\n");

  const openers = [...normalized.matchAll(OPENER)];
  if (openers.length === 0) {
    return { ok: false, error: "The agent emitted no <<report-md>> envelope, so there is no report to save." };
  }
  if (openers.length > 1) {
    return { ok: false, error: `Found ${openers.length} <<report-md>> envelopes; refusing to guess which is the real report.` };
  }

  const opener = openers[0];
  const afterOpener = normalized.slice(opener.index + opener[0].length);
  const closers = [...afterOpener.matchAll(CLOSER_ALL)];
  if (closers.length === 0) {
    return { ok: false, error: "The <<report-md>> envelope was never closed — the report output is incomplete." };
  }
  if (closers.length !== 1) {
    return { ok: false, error: `Found ${closers.length} <<report-md>> closers; refusing to guess where the report ends.` };
  }
  const closer = closers[0];

  const markdown = afterOpener.slice(0, closer.index).replace(/^\n/, "").replace(/\n$/, "");
  if (!markdown.trim()) {
    return { ok: false, error: "The <<report-md>> envelope was empty — no report was written." };
  }
  if (!/^#\s/m.test(markdown)) {
    return { ok: false, error: "The report has no markdown title — the output is incomplete." };
  }
  if (!/##\s*Machine Summary/i.test(markdown)) {
    return { ok: false, error: "The report has no Machine Summary — the tracker row cannot be built from it." };
  }

  return { ok: true, markdown };
}
