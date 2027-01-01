/**
 * report-persist.mjs: persist a web evaluate run's report and tracker row.
 *
 * The evaluate agent used to hold Write and Bash so it could run
 * reserve-report-num.mjs, write reports/, write a TSV, and merge-tracker.mjs.
 * Those tools are unscoped, so a posting in its context could aim them anywhere.
 * The agent now emits the report in a <<report-md>> envelope. This module
 * reserves a number, asks persist-evaluation-report.mjs to write the report
 * and the headed addition, merges, then releases the sentinel. A save that was
 * cut short before the merge is finished by the next evaluation of the posting.
 *
 * spawnFn / execPath / root are injected so tests substitute a fake child
 * process and never touch the real allocator or tracker.
 */
import path from "node:path";
import fs from "node:fs";
import { slugify } from "./pdf-paths.mjs";
import { setInboxSkip } from "./inbox-skip.mjs";
import { isJdRef } from "./jd-source.mjs";
import { postingUrlRelation } from "./core/url-key.mjs";
import { readTrackerFile } from "./core/tracker-files.mjs";
import { parseApplications } from "./tracker-table.mjs";
import { parseEvaluationOptions } from "./evaluation-options.mjs";
import { summaryText } from "./machine-summary-section.mjs";
import { loadMachineSummary } from "./machine-summary.mjs";
import { classifyEvaluationGate, evaluationGateConflictsWithReport } from "./evaluation-gate.mjs";
import { APPLY_LINE } from "./report-sections.mjs";

const ISO_DATE_RE = /^20\d{2}-\d{2}-\d{2}$/;
const POSTED_NOTE_RE = /^; posted: \d{4}-\d{2}-\d{2}/;
const TITLE_RE = /^#\s+Evaluation:\s+(.+?)\s+(?:—|--|–|-)\s+(.+)$/m;

/**
 * Did this evaluate run produce a report worth persisting?
 *
 * Pure, and here rather than in the route, because it is the decision point
 * for the backend evaluate pipeline: nothing is written unless this says yes.
 *
 * @param {{envelope: object|undefined, noOutputMessage: string|null, sawError: boolean, cleanExit: boolean, text?: string}} signals
 * @returns {{ok: true} | {ok: false, message: string, gated?: true, reason?: string, confirmationRequired?: true, company?: string, role?: string, rule?: string, jdLine?: string}}
 */
export function evaluateRunOutcome({ envelope, noOutputMessage, sawError, cleanExit, text }) {
  if (noOutputMessage) return { ok: false, message: noOutputMessage };
  if (cleanExit && !sawError && envelope?.ok === true && evaluationGateConflictsWithReport(text)) {
    return { ok: false, message: "The evaluation returned both a report and a confirmation stop, so nothing was saved. Review the output before running it again." };
  }
  // Real process/stream failures remain authoritative even if partial output
  // happened to contain a gate declaration before the failure.
  if (cleanExit && !sawError && envelope?.ok === false
      && envelope.error === "The agent emitted no <<report-md>> envelope, so there is no report to save.") {
    const stopped = classifyEvaluationGate(text);
    if (stopped) return { ok: false, gated: true, ...stopped };
  }
  // A clean exit with no envelope at all is the agent's own decision (e.g. it
  // could not read the posting): say so and point at what the job page shows,
  // instead of asking for a plain re-run. A malformed envelope (unclosed,
  // duplicated, missing sections) is not a decision and keeps the re-run advice.
  // The message names no internal markers: the envelope error is not screen text.
  if (envelope?.ok === false && cleanExit && !sawError
      && envelope.error === "The agent emitted no <<report-md>> envelope, so there is no report to save.") {
    return {
      ok: false,
      message: "This evaluation didn't produce a report, so it isn't in your tracker. To see why, read the steps listed above and the Output section below. If the agent could not read the posting, paste the job text or give the employer's link, then run it again. Running it unchanged will most likely stop the same way.",
    };
  }
  if (envelope?.ok !== true || !cleanExit || sawError) {
    const why = envelope && envelope.ok === false ? ` (${envelope.error})` : "";
    return {
      ok: false,
      message: `This evaluation didn't produce a report to save, so it isn't in your tracker — re-run it to verify.${why}`,
    };
  }
  return { ok: true };
}

/** Map an unpersisted terminal outcome to the route's event contract.
 * Report success stays with the persistence coordinator, never this helper.
 * @param {ReturnType<typeof evaluateRunOutcome>} outcome
 * @param {{tokens?: number, costUsd?: number|null}} usage
 */
export function evaluationOutcomeEvent(outcome, { tokens, costUsd } = {}) {
  if (outcome.ok) return null;
  if (outcome.gated) return { type: "gated", reason: outcome.reason, message: outcome.message, confirmationRequired: outcome.confirmationRequired, tokens, costUsd };
  return { type: "error", msg: outcome.message };
}

/**
 * Score as the tracker writes it (`X.X/5`). Null unless the value is a finite
 * number in 0..5. A trailing `/5` does not skip that range check.
 * @param {string|null} raw
 * @returns {string|null}
 */
export function formatScore(raw) {
  const s = String(raw ?? "").trim();
  const m = s.match(/^(\d+(?:\.\d+)?)(?:\/5)?$/);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n < 0 || n > 5) return null;
  return `${oneDecimalScore(n)}/5`;
}

function oneDecimalScore(n) {
  const rounded = n.toFixed(1);
  if (n < APPLY_LINE && Number(rounded) >= APPLY_LINE) {
    return (Math.floor(n * 10) / 10).toFixed(1);
  }
  return rounded;
}

/**
 * Company, role, score, via from the report. Machine Summary wins; the
 * `# Evaluation: Company — Role` title is the fallback for company/role.
 *
 * @param {string} markdown
 * @returns {{ok: true, company: string, role: string, score: string, via: string|null} | {ok: false, error: string}}
 */
const TSV_BREAK = /[\t\r\n]/;

/** Model-derived tracker cells cannot carry TSV control characters. */
function tsvUnsafe(value) {
  return typeof value === "string" && TSV_BREAK.test(value);
}

export function parseReportMeta(markdown) {
  const summary = loadMachineSummary(markdown) ?? {};
  const title = String(markdown ?? "").match(TITLE_RE);
  const company = summaryText(summary.company) || title?.[1]?.trim() || null;
  const role = summaryText(summary.role) || title?.[2]?.trim() || null;
  const score = formatScore(summaryText(summary.score));
  const via = summaryText(summary.via);
  if (!company || !role) {
    return { ok: false, error: "The report's Machine Summary is missing company or role, so the tracker row cannot be built." };
  }
  if (!score) {
    return { ok: false, error: "The report's Machine Summary is missing a numeric score, so the tracker row cannot be built." };
  }
  for (const [field, value] of [["company", company], ["role", role], ["score", score], ["via", via]]) {
    if (tsvUnsafe(value)) {
      return { ok: false, error: `The report's Machine Summary has a tab or newline in ${field}, so the tracker row cannot be built.` };
    }
  }
  return { ok: true, company, role, score, via };
}

/**
 * Filename slug for a report. `?` (unknown end employer, #1596) becomes
 * `confidential` or `confidential-{agency}`. Empty after slugify → `company`.
 * @param {string} company
 * @param {string|null} via
 * @returns {string}
 */
export function reportSlug(company, via) {
  if (company === "?") {
    const agency = via ? slugify(via) : "";
    return agency ? `confidential-${agency}` : "confidential";
  }
  return slugify(company) || "company";
}

/**
 * Labels for the required-plus-notes prefix. Same spelling and order as
 * `TSV_ADDITION_HEADER` in tracker-parse.mjs. merge-tracker resolves a headed
 * addition by name, so a cell with no label is dropped and a cell under the
 * wrong label is stored as that column.
 *
 * The file bytes are written by persist-evaluation-report.mjs, which builds
 * the same row from lib/tracker-addition.mjs. This copy stays here because
 * the Next bundle cannot import that file. The parity test locks them.
 */
const ADDITION_LABELS = ["num", "date", "company", "role", "status", "score", "pdf", "report", "notes"];

/**
 * Header row plus one data row. `via` and `url` are appended only when set,
 * in that order, so the URL stays under `url` and the agency stays under `via`.
 * The via cell is the agency name. The headed parser strips a `via=` prefix
 * if one is present. An empty URL is omitted, not written as a blank cell.
 *
 * @param {{num: string, today: string, company: string, role: string, score: string, reportFile: string, notes: string, via: string|null, url: string}} row
 * @returns {string}
 */
export function trackerTsvLine({ num, today, company, role, score, reportFile, notes, via, url }) {
  const labels = [...ADDITION_LABELS];
  const fields = [
    num, today, company, role, "Evaluated", score, "❌",
    `[${num}](reports/${reportFile})`, notes,
  ];
  if (via) {
    labels.push("via");
    fields.push(via);
  }
  if (url) {
    labels.push("url");
    fields.push(url);
  }
  return `${labels.join("\t")}\n${fields.join("\t")}\n`;
}

/**
 * One SKIP tracker row, in the same shape the headless CLI/batch dealbreaker
 * gate writes (modes/oferta.md): score N/A, report `-`, and the broken rule
 * plus the JD sentence that breaks it in the notes. Tabs and newlines collapse
 * to spaces so the row stays one TSV line.
 *
 * @param {{num: string, today: string, company: string, role: string, rule: string, jdLine: string, url: string, jdReference: string}} row
 * @returns {string}
 */
export function dealbreakerSkipTsv({ num, today, company, role, rule, jdLine, url, jdReference }) {
  const clean = (value) => String(value ?? "").replace(/[\t\r\n]+/g, " ").trim();
  const labels = ["num", "date", "company", "role", "status", "score", "pdf", "report", "notes"];
  // The writer-owned JD reference leads the cell, ahead of the quoted rule and
  // JD sentence: quoted evidence copied from the posting can itself mention a
  // `JD: local:jds/…` reference, and posting identity must never come from it.
  const notes = (jdReference ? `JD: ${jdReference}; ` : "")
    + `Dealbreaker: "${clean(rule)}" vs "${clean(jdLine)}"`;
  const fields = [num, today, clean(company), clean(role), "SKIP", "N/A", "❌", "-", notes];
  if (url) {
    labels.push("url");
    fields.push(url);
  }
  return `${labels.join("\t")}\n${fields.join("\t")}\n`;
}

/**
 * Persist a dealbreaker stop as the tracker SKIP row the headless run writes.
 * Reserves a number, writes the tracker addition, merges, releases the
 * sentinel, and completes the inbox item once the row is in the tracker.
 * Never throws: the route keeps the stop and reports any failure as a warning.
 *
 * @param {{spawnFn: Function, execPath: string, root: string, coreRoot?: string, url: string, today: string, company: string, role: string, rule: string, jdLine: string}} args
 * @returns {Promise<{ok: true, num: string, warnings: string[], trackerRow: boolean} | {ok: false, error: string, trackerRow: boolean}>}
 */
export async function persistDealbreakerSkip({ spawnFn, execPath, root, coreRoot = root, url, today, company, role, rule, jdLine }) {
  const failed = (error) => ({ ok: false, error, trackerRow: false });
  if (!ISO_DATE_RE.test(String(today ?? ""))) {
    return failed(`Invalid evaluation date "${today}" — expected YYYY-MM-DD.`);
  }
  for (const [name, value] of [["company", company], ["role", role], ["rule", rule], ["jd line", jdLine]]) {
    if (typeof value !== "string" || !value.replace(/[\t\r\n]+/g, " ").trim()) {
      return failed(`The dealbreaker stop did not name its ${name}, so no SKIP row was written.`);
    }
  }
  if (tsvUnsafe(String(url ?? ""))) {
    return failed("The posting URL has a tab or newline, so the SKIP row cannot be built.");
  }
  const postingUrl = /^https?:\/\//i.test(String(url ?? "")) ? String(url) : "";
  const jdReference = isJdRef(url) ? String(url) : "";

  const reserved = await spawnScript({ spawnFn, execPath, root: coreRoot, cwd: root, script: "reserve-report-num.mjs" });
  if (!reserved.ok) {
    return failed(`Could not reserve a report number: ${reserved.stderr || "reserve-report-num.mjs failed"}.`);
  }
  const num = reserved.stdout.trim();
  if (!/^\d{3,}$/.test(num)) {
    return failed(`reserve-report-num.mjs returned an unusable number: "${num}".`);
  }
  const release = () => spawnScript({
    spawnFn, execPath, root: coreRoot, cwd: root, script: "reserve-report-num.mjs", args: ["--release", num],
  });
  const finish = async (error, trackerRow = false) => {
    const released = await release();
    if (!released.ok) {
      const releaseError = `The reservation ${num} was not released: ${released.stderr || "reserve-report-num.mjs --release failed"}.`;
      if (error) return { ok: false, error: `${error} ${releaseError}`, trackerRow };
      return { ok: false, error: `The SKIP row was saved but the reservation was not released. ${releaseError}`, trackerRow };
    }
    if (error) return { ok: false, error, trackerRow };
    return null;
  };

  const slug = slugify(String(company)) || "company";
  const additionsDir = path.join(root, "batch", "tracker-additions");
  const tsvPath = path.join(additionsDir, `${num}-${slug}.tsv`);
  if (path.dirname(tsvPath) !== additionsDir) {
    return finish("Refusing to persist outside batch/tracker-additions/.");
  }
  const written = await spawnScript({
    spawnFn, execPath, root: coreRoot, cwd: root,
    script: "persist-evaluation-report.mjs",
    input: JSON.stringify({
      kind: "dealbreaker-skip",
      num,
      today,
      company,
      role,
      rule,
      jdLine,
      url: postingUrl,
      jdReference,
      slug,
    }),
  });
  if (!written.ok) {
    return finish(`Could not write the SKIP row: ${written.stderr || "persist-evaluation-report.mjs failed"}.`);
  }

  const merged = await spawnScript({ spawnFn, execPath, root: coreRoot, cwd: root, script: "merge-tracker.mjs" });
  if (!merged.ok) {
    return finish(`The SKIP row was written but merge-tracker.mjs failed: ${merged.stderr || "non-zero exit"}.`);
  }
  const pending = fs.existsSync(tsvPath);
  const held = await finish(null, !pending);
  if (held) return held;
  const warnings = [];
  if (merged.stderr) warnings.push(merged.stderr);
  if (pending) {
    warnings.push(
      `The SKIP row was written but merge-tracker.mjs did not add it to the tracker: `
      + `batch/tracker-additions/${path.basename(tsvPath)} is still waiting${merged.stderr ? " (see the warning above)" : ""}.`,
    );
    return { ok: true, num, warnings, trackerRow: false };
  }
  const pipelinePath = path.join(root, "data", "pipeline.md");
  const inboxTarget = postingUrl || jdReference;
  if (inboxTarget && fs.existsSync(pipelinePath)) {
    try {
      const completed = await setInboxSkip(pipelinePath, inboxTarget, true, {
        lockModule: path.join(coreRoot, "pipeline-lock.mjs"),
      });
      if (!completed.ok && !["unmatched", "not-found"].includes(completed.error)) {
        warnings.push("SKIP row saved, but the inbox checkbox could not be updated.");
      }
    } catch {
      warnings.push("SKIP row saved, but the inbox checkbox could not be updated.");
    }
  }
  return { ok: true, num, warnings, trackerRow: true };
}

// Scripts live in the checkout (`root` here is where the script is) but run
// with the data root as cwd: persist-evaluation-report.mjs writes under its
// cwd, and a relative override such as CAREER_OPS_ADDITIONS resolves against
// it in every step, so the writer and merge-tracker.mjs agree on one folder.
function spawnScript({ spawnFn, execPath, root, cwd = root, script, args = [], input = null }) {
  return new Promise((resolve) => {
    // windowsHide: see api/doctor/route.ts — a stale inherited console kills
    // every child with 0xC0000142 on Windows; never inherit one.
    const child = spawnFn(execPath, [path.join(root, script), ...args], { cwd, windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (d) => { stdout += d.toString(); });
    child.stderr?.on("data", (d) => { stderr += d.toString(); });
    child.on("close", (code) => resolve({ ok: code === 0, stdout: stdout.trim(), stderr: stderr.trim() }));
    child.on("error", (e) => resolve({ ok: false, stdout: "", stderr: `${script} failed to start: ${e.message}` }));
    if (input != null) {
      child.stdin?.write(input);
      child.stdin?.end();
    }
  });
}

/**
 * One posting, also when only a tracking parameter differs. A URL with a
 * fragment has to be equal: some boards name the posting there, and the URL key
 * drops it.
 */
function samePosting(a, b) {
  return a === b || (!`${a}${b}`.includes("#") && postingUrlRelation(a, b) === "same");
}

/** The tracker's rows. An unreadable tracker reads as none: merge-tracker.mjs reports it. */
function trackerRows(root, coreRoot) {
  try {
    return parseApplications(readTrackerFile(root) ?? "", root, coreRoot);
  } catch {
    return [];
  }
}

/**
 * The reports a row links, oldest first: the ones in its Report cell, or in
 * Notes when that has none, where merge-tracker.mjs writes the link of a tracker
 * without a Report column. Each starts with the report's number: a file name, or
 * only the number for a link's label. A web address is not a report, and neither
 * is a file named by its date, such as a scan digest.
 */
function rowReports({ report, notes }) {
  const inReports = /\breports[\\/]+(?!\d{4}-\d\d-\d\d)(\d+[-.][^\\/\s()<>|]*)/gi;
  // A Report cell can leave out the folder. In Notes, only reports/ says it is one.
  const bare = /(?:^|[\\/(<[])(?!\d{4}-\d\d-\d\d)(\d+(?:[-.][^\\/\s()<>|]*\.md|(?=\])))/gi;
  for (const [cell, link] of [[report, inReports], [report, bare], [notes, inReports]]) {
    // The label of a web link counts only when the address is that of a report.
    const local = cell
      .replace(/\[[^\]]*\]\(\s*<?https?:(?![^)]*\/reports\/)[^)]*\)/gi, " ")
      .replace(/(?:[a-z][a-z\d+.-]*:|(?<=^|[\s(<]))\/\/[^\s)>]*/gi, " ");
    const reports = [...local.matchAll(link)].map((match) => match[1]);
    if (reports.length) return reports;
  }
  return [];
}

/**
 * Every report the tracker links. merge-tracker.mjs also reads rows that
 * parseApplications leaves out, such as one with fewer cells than the header, so
 * the links to reports/ are read from the whole file as well.
 */
function trackerReports(root, coreRoot) {
  let text = "";
  try {
    text = readTrackerFile(root) ?? "";
  } catch {}
  return [...trackerRows(root, coreRoot).flatMap(rowReports), ...rowReports({ report: "", notes: text })];
}

/** The highest report number among `reports`, 0 when there is none. */
function highestNumber(reports) {
  return Math.max(0, ...reports.map((report) => Number.parseInt(report, 10)));
}

/**
 * The tracker additions earlier saves of this evaluation left waiting, lowest
 * number first. Such a save wrote its report and its addition, then stopped
 * before the merge took them.
 *
 * Only saves newer than every report the tracker links. Report numbers only go
 * up, and a merge takes every addition that is waiting, so one with a lower
 * number was refused, or its row was written already. Merging such an older one
 * by itself could move a row back from a newer report, and only
 * merge-tracker.mjs knows which row that is. For the same reason an addition
 * the merge takes first counts as linked: a batch run names its additions by
 * job, not by report.
 *
 * Posting and scope have to match; the posting date in the notes may differ.
 * `meta` is null when the report is gone. An addition whose report is there has
 * to be the one written here for that report, so one another tool left for the
 * same posting is not taken over.
 *
 * An addition that cannot be read is passed over, not reported: stopping here
 * would lose the report this run just produced.
 *
 * @param {string} root
 * @param {{url: string, notes: string}} evaluation
 * @param {string[]} linked the reports the tracker links
 * @returns {{file: string, num: string, reportFile: string, tsvPath: string, date: string, meta: {score: string} | null}[]}
 */
function interruptedSaves(root, { url, notes }, linked) {
  const additionsDir = path.join(root, "batch", "tracker-additions");
  let files = [];
  try {
    files = fs.readdirSync(additionsDir).filter((file) => file.endsWith(".tsv"));
  } catch {}
  // merge-tracker.mjs takes additions by the number their file name starts with.
  const order = (file) => Number.parseInt(file, 10) || 0;
  const saves = [];
  const additions = [];
  for (const file of files) {
    const tsvPath = path.join(additionsDir, file);
    try {
      const content = fs.readFileSync(tsvPath, "utf8");
      additions.push({ file, reports: rowReports({ report: "", notes: content }) });
      const [labels, cells] = content.split(/\r?\n/).map((line) => line.split("\t"));
      const cell = (label) => cells?.[labels.indexOf(label)] ?? "";
      const [, num, reportFile] = cell("report").match(/^\[(\d+)\]\(reports\/([^/\\()]+\.md)\)$/) ?? [];
      if (!num || !samePosting(cell("url"), url) || cell("notes").replace(POSTED_NOTE_RE, "") !== notes) continue;
      const reportPath = path.join(root, "reports", reportFile);
      let meta = null;
      if (fs.existsSync(reportPath)) {
        meta = parseReportMeta(fs.readFileSync(reportPath, "utf8"));
        if (!meta.ok || content !== trackerTsvLine({
          ...meta, num, reportFile, today: cell("date"), notes: cell("notes"), url: cell("url"),
        })) continue;
      }
      saves.push({ file, num, reportFile, tsvPath, date: cell("date"), meta });
    } catch {}
  }
  return saves
    .filter(({ file, num }) => Number(num) > highestNumber([
      ...linked,
      ...additions.filter((other) => other.file !== file && order(other.file) <= order(file)).flatMap(({ reports }) => reports),
    ]))
    .sort((a, b) => Number(a.num) - Number(b.num));
}

/**
 * Reserve a report number, write the report + TSV, merge the tracker, release
 * the sentinel. When an earlier save of the same evaluation was cut short,
 * finish that one instead: its report is kept and this one is not saved. A
 * warning says so, and `verdict` is the kept report's verdict line.
 *
 * Never throws: the caller routes `{ok:false}` through the same honesty gate as
 * every other evaluate failure.
 *
 * @param {{spawnFn: Function, execPath: string, root: string, coreRoot?: string, markdown: string, url: string, today: string, postedAt?: string, evaluationSections?: string[]}} args
 * @returns {Promise<{ok: true, num: string, reportFile: string, warnings: string[], verdict?: string} | {ok: false, error: string}>}
 */
export async function persistEvaluation({ spawnFn, execPath, root, coreRoot = root, markdown, url, today, postedAt, evaluationSections = undefined }) {
  const evaluation = parseEvaluationOptions(evaluationSections);
  if (!evaluation.ok) return { ok: false, error: evaluation.error };
  if (!evaluation.full) {
    // Scope is user-selected request data, never a model-inferred claim.
    const scope = evaluation.sections.join(", ") || "fit score only";
    // Only normalize the report header; matching text in the archived JD is data.
    const bodyStart = markdown.search(/^##\s|^---\s*$/m);
    const cut = bodyStart < 0 ? markdown.length : bodyStart;
    const header = markdown.slice(0, cut)
      .replace(/^\*\*Evaluation scope:\*\*[^\n]*\n?/gmi, "")
      .replace(/^(# .+)$/m, `$1\n\n**Evaluation scope:** Focused — ${scope}.`);
    markdown = header + markdown.slice(cut);
  }
  if (!ISO_DATE_RE.test(String(today ?? ""))) {
    return { ok: false, error: `Invalid evaluation date "${today}" — expected YYYY-MM-DD.` };
  }
  const meta = parseReportMeta(markdown);
  if (!meta.ok) return meta;

  const postingUrl = /^https?:\/\//i.test(String(url ?? "")) ? String(url) : "";
  // A pasted JD (#7854) has no posting URL, so the TSV's url field stays empty:
  // it is the key merge-tracker dedupes on, and a file path there would key to
  // nothing. The reference goes in the notes instead, where outcome.mjs looks
  // for a `local:jds/…` capture before it tries to re-archive a live URL.
  const jdReference = isJdRef(url) ? String(url) : "";
  const evaluationNotes = (!evaluation.full ? `; Focused evaluation: ${evaluation.sections.join(", ") || "fit score only"}` : "")
    + (jdReference ? `; JD: ${jdReference}` : "");
  const notes = (ISO_DATE_RE.test(String(postedAt ?? "")) ? `; posted: ${postedAt}` : "") + evaluationNotes;

  const reportsDir = path.join(root, "reports");
  const additionsDir = path.join(root, "batch", "tracker-additions");
  const merge = () => spawnScript({
    spawnFn, execPath, root: coreRoot, cwd: root, script: "merge-tracker.mjs",
  });

  // Complete the discovery only after the report and tracker row were saved.
  // A direct URL evaluation may have no inbox entry. Failure here must not
  // turn a saved evaluation into a failed one; readInbox also reconciles
  // against the tracker, so an old checkbox cannot resurrect the posting.
  const completeInbox = async (warnings) => {
    const pipelinePath = path.join(root, "data", "pipeline.md");
    const inboxTarget = postingUrl || jdReference;
    if (!inboxTarget || !fs.existsSync(pipelinePath)) return;
    try {
      const completed = await setInboxSkip(pipelinePath, inboxTarget, true, {
        lockModule: path.join(coreRoot, "pipeline-lock.mjs"),
      });
      if (!completed.ok && !["unmatched", "not-found"].includes(completed.error)) {
        warnings.push("Evaluation saved, but the inbox checkbox could not be updated.");
      }
    } catch {
      warnings.push("Evaluation saved, but the inbox checkbox could not be updated.");
    }
  };

  // A second report and addition would merge as a re-evaluation of the save
  // that was cut short, and leave its report linked from nowhere. A URL the
  // save below refuses finishes nothing either.
  const interrupted = (postingUrl || jdReference) && !tsvUnsafe(String(url))
    ? interruptedSaves(root, { url: postingUrl, notes: evaluationNotes }, trackerReports(root, coreRoot))
    : [];
  if (interrupted.length) {
    const warnings = [];
    // A save the app was closed on still holds its number, which its report has
    // taken. Before the merge, so a stop after it leaves nothing held.
    for (const { num } of interrupted.filter(({ meta }) => meta)) {
      const released = await spawnScript({
        spawnFn, execPath, root: coreRoot, cwd: root, script: "reserve-report-num.mjs", args: ["--release", num],
      });
      if (!released.ok) warnings.push(`Could not release report number ${num}: ${released.stderr || "non-zero exit"}`);
    }
    const merged = await merge();
    // The merge takes every waiting addition, and a later one for this posting
    // (another scope, a batch run) takes the row. Then, or when the report is
    // gone, there is nothing to finish, and this run's report is saved below.
    const rows = trackerRows(root, coreRoot);
    const finished = interrupted.find(({ reportFile, meta }) => meta
      && rows.some((row) => rowReports(row).at(-1) === reportFile));
    if (finished) {
      const { num, reportFile, tsvPath, date, meta: { score } } = finished;
      warnings.unshift(
        `An earlier evaluation of this posting was saved as report ${num} (${date}, ${score}) but had not reached the tracker. `
        + "It is in the tracker now, and this run's report was not saved. Evaluate the posting again for a new report.",
      );
      if (merged.stderr) warnings.push(merged.stderr);
      // As below: not while the addition is still waiting.
      if (!fs.existsSync(tsvPath)) await completeInbox(warnings);
      return { ok: true, num, reportFile, warnings, verdict: `VERDICT: ${score} — Earlier evaluation kept, report ${num}` };
    }
    const kept = interrupted.filter(({ meta, tsvPath }) => meta && fs.existsSync(tsvPath)).at(-1);
    if (kept && !merged.ok) {
      return {
        ok: false,
        error: "This run's report was not saved: an earlier evaluation of this posting is saved as report "
          + `${kept.num}, and merge-tracker.mjs failed without adding it to the tracker: ${merged.stderr || "non-zero exit"}.`,
      };
    }
  }

  const reserved = await spawnScript({
    spawnFn, execPath, root: coreRoot, cwd: root, script: "reserve-report-num.mjs",
  });
  if (!reserved.ok) {
    return { ok: false, error: `Could not reserve a report number: ${reserved.stderr || "reserve-report-num.mjs failed"}.` };
  }
  const num = reserved.stdout.trim();
  if (!/^\d{3,}$/.test(num)) {
    return { ok: false, error: `reserve-report-num.mjs returned an unusable number: "${num}".` };
  }

  const release = () => spawnScript({
    spawnFn, execPath, root: coreRoot, cwd: root, script: "reserve-report-num.mjs", args: ["--release", num],
  });

  // One release. A failed --release is not success: the sentinel would stay
  // held and the next evaluate could not take a number. When the save also
  // failed, both errors come back. When only the release failed, say the
  // report was saved.
  let released = false;
  const finish = async (error) => {
    if (!released) {
      released = true;
      const releasedResult = await release();
      if (!releasedResult.ok) {
        const releaseError = `The report reservation ${num} was not released: ${releasedResult.stderr || "reserve-report-num.mjs --release failed"}.`;
        if (error) return { ok: false, error: `${error} ${releaseError}` };
        return { ok: false, error: `The report was saved but the sentinel was not released. ${releaseError}` };
      }
    }
    if (error) return { ok: false, error };
    return null;
  };

  // A tab or newline in the URL would split the tracker row. Refuse before
  // any write, and release the number. Do not blank the URL and continue.
  if (tsvUnsafe(String(url ?? ""))) {
    return finish("The posting URL has a tab or newline, so the tracker row cannot be built.");
  }

  const slug = reportSlug(meta.company, meta.via);
  const reportFile = `${num}-${slug}-${today}.md`;
  // The backend owns the path. A slug of `..` cannot happen (slugify strips
  // non-alphanumerics) but a report written outside reports/ would be the
  // original hole this module exists to close — refuse rather than join.
  if (path.basename(reportFile) !== reportFile || reportFile.includes("..")) {
    return finish(`Refusing to write report "${reportFile}" — the filename is not a single path segment.`);
  }

  const reportPath = path.join(reportsDir, reportFile);
  const tsvPath = path.join(additionsDir, `${num}-${slug}.tsv`);
  if (path.dirname(reportPath) !== reportsDir || path.dirname(tsvPath) !== additionsDir) {
    return finish("Refusing to persist outside reports/ or batch/tracker-additions/.");
  }

  const written = await spawnScript({
    spawnFn, execPath, root: coreRoot, cwd: root,
    script: "persist-evaluation-report.mjs",
    input: JSON.stringify({
      markdown,
      num,
      today,
      company: meta.company,
      role: meta.role,
      score: meta.score,
      via: meta.via,
      url: postingUrl,
      notes,
      reportFile,
    }),
  });
  if (!written.ok) {
    return finish(written.stderr || "Could not save the evaluation report: persist-evaluation-report.mjs failed.");
  }

  const merged = await merge();
  if (!merged.ok) {
    return finish(`The report was saved but merge-tracker.mjs failed: ${merged.stderr || "non-zero exit"}.`);
  }
  const held = await finish(null);
  if (held) return held;
  const warnings = [];
  if (merged.stderr) warnings.push(merged.stderr);
  // merge-tracker.mjs exits 0 when it skips an addition it will not merge
  // (a report number batch-state.tsv marks failed, a row it cannot parse),
  // and it leaves that file in batch/tracker-additions/ for a re-run. Its
  // warning is in merged.stderr above. The addition is the tracker's record
  // of this evaluation, so while it is still waiting, the discovery is not
  // done: leave its inbox checkbox open.
  if (fs.existsSync(tsvPath)) {
    warnings.push(
      `Report ${num} was saved, but merge-tracker.mjs did not add it to the tracker: `
      + `batch/tracker-additions/${path.basename(tsvPath)} is still waiting${merged.stderr ? " (see the warning above)" : ""}. `
      + "The inbox item was left open.",
    );
    return { ok: true, num, reportFile, warnings };
  }
  await completeInbox(warnings);
  return { ok: true, num, reportFile, warnings };
}
