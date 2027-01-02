#!/usr/bin/env node
/**
 * persist-evaluation-report.mjs
 *
 * Write one evaluation report and one headed tracker-addition TSV, or a
 * dealbreaker stop's SKIP tracker-addition TSV.
 * Stdin is one JSON object:
 * { markdown, num, today, company, role, score, via, url, notes, reportFile }
 * or { kind: "dealbreaker-skip", num, today, company, role, rule, jdLine, url, jdReference, slug }
 *
 * The web app validates the report, reserves the number, and merges.
 * This script does neither. It writes under the process cwd, which the
 * caller sets to the data root.
 *
 * Success prints {"ok":true} and exits 0. Failure prints on stderr and
 * exits 1. A failed write removes only files this call created.
 */
import fs from "node:fs";
import { tryAcquireDirLockSync, releaseOrWarn } from "./lib/dir-lock.mjs";
import path from "node:path";
import { isMainModule } from "./lib/is-main-module.mjs";
import { dealbreakerSkipTsv, isPostingUrl, trackerTsvLine, tsvSafe } from "./lib/tracker-addition.mjs";

const ISO_DATE_RE = /^20\d{2}-\d{2}-\d{2}$/;
const NUM_RE = /^\d{3,}$/;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SCORE_RE = /^\d+\.\d\/5$/;
const TSV_BREAK = /[\t\r\n]/;

function fail(error) {
  return { ok: false, error };
}

/** The evaluation writer refuses tabs and newlines in its cells; SKIP text fields normalize through tsvSafe. */
function textProblem(name, value) {
  if (typeof value !== "string") return `${name} must be a string`;
  if (TSV_BREAK.test(value)) return `${name} has a tab or newline`;
  return null;
}

/**
 * @param {string} root
 * @param {object} payload
 * @param {Pick<typeof fs, "mkdirSync"|"mkdtempSync"|"openSync"|"closeSync"|"fstatSync"|"lstatSync"|"writeFileSync"|"linkSync"|"unlinkSync"|"rmSync">} [fsImpl]
 * @returns {{ok: true} | {ok: false, error: string}}
 */
export function writeEvaluationArtifacts(root, payload, fsImpl = fs) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return fail("expected one JSON object");
  }
  const { markdown, num, today, company, role, score, notes, reportFile } = payload;
  const via = payload.via == null || payload.via === "" ? null : payload.via;
  const url = payload.url == null || payload.url === "" ? "" : payload.url;

  if (typeof markdown !== "string" || markdown.length === 0) return fail("markdown is required");
  if (typeof num !== "string" || !NUM_RE.test(num)) return fail(`unusable report number "${num}"`);
  if (typeof today !== "string" || !ISO_DATE_RE.test(today)) return fail(`invalid evaluation date "${today}"`);
  if (typeof reportFile !== "string" || path.basename(reportFile) !== reportFile || reportFile.includes("..")) {
    return fail(`refusing to write report "${reportFile}"`);
  }
  for (const [name, value] of [["num", num], ["today", today], ["company", company], ["role", role], ["score", score], ["notes", notes]]) {
    const problem = textProblem(name, value);
    if (problem) return fail(problem);
  }
  if (!company || !role) return fail("company and role are required");
  if (via != null) {
    const problem = textProblem("via", via);
    if (problem) return fail(problem);
  }
  if (url !== "") {
    const problem = textProblem("url", url);
    if (problem) return fail(problem);
    if (!isPostingUrl(url)) return fail("url is not an http(s) posting URL");
  }
  if (!SCORE_RE.test(score)) return fail(`score is not an X.X/5 cell: "${score}"`);
  const scoreN = Number(score.slice(0, score.length - 2));
  if (!Number.isFinite(scoreN) || scoreN < 0 || scoreN > 5) return fail(`score is out of range: "${score}"`);

  const prefix = `${num}-`;
  const suffix = `-${today}.md`;
  if (!reportFile.startsWith(prefix) || !reportFile.endsWith(suffix)) {
    return fail("reportFile does not match the report number and date");
  }
  const slug = reportFile.slice(prefix.length, reportFile.length - suffix.length);
  if (!SLUG_RE.test(slug)) return fail(`report slug is not a single path segment: "${slug}"`);

  const reportsDir = path.join(root, "reports");
  const additionsDir = path.join(root, "batch", "tracker-additions");
  const reportPath = path.join(reportsDir, reportFile);
  const tsvPath = path.join(additionsDir, `${num}-${slug}.tsv`);
  if (path.dirname(reportPath) !== reportsDir || path.dirname(tsvPath) !== additionsDir) {
    return fail("refusing to persist outside reports/ or batch/tracker-additions/");
  }

  const tsv = trackerTsvLine({ num, today, company, role, score, reportFile, notes, via, url });
  return writeEvaluationArtifactPair({ reportPath, markdown, tsvPath, tsv }, fsImpl);
}

/**
 * Write one dealbreaker SKIP tracker-addition TSV. The web app validates the
 * stop, reserves the number, and merges; this script owns the file write so
 * the web bundle keeps no direct tracker writes.
 *
 * @param {string} root
 * @param {object} payload
 * @param {Pick<typeof fs, "mkdirSync"|"mkdtempSync"|"openSync"|"closeSync"|"fstatSync"|"lstatSync"|"writeFileSync"|"linkSync"|"unlinkSync"|"rmSync">} [fsImpl]
 * @returns {{ok: true} | {ok: false, error: string}}
 */
export function writeDealbreakerSkipArtifact(root, payload, fsImpl = fs) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return fail("expected one JSON object");
  }
  const { num, today, company, role, rule, jdLine, slug } = payload;
  const url = payload.url == null || payload.url === "" ? "" : payload.url;
  const jdReference = payload.jdReference == null || payload.jdReference === "" ? "" : payload.jdReference;

  if (typeof num !== "string" || !NUM_RE.test(num)) return fail(`unusable report number "${num}"`);
  if (typeof today !== "string" || !ISO_DATE_RE.test(today)) return fail(`invalid evaluation date "${today}"`);
  if (typeof slug !== "string" || !SLUG_RE.test(slug)) return fail(`slug is not a single path segment: "${slug}"`);
  for (const [name, value] of [["company", company], ["role", role], ["rule", rule], ["jdLine", jdLine]]) {
    if (typeof value !== "string") return fail(`${name} must be a string`);
    if (!tsvSafe(value)) return fail(`${name} is required`);
  }
  for (const [name, value] of [["url", url], ["jdReference", jdReference]]) {
    if (value === "") continue;
    const problem = textProblem(name, value);
    if (problem) return fail(problem);
  }
  if (url !== "" && !isPostingUrl(url)) return fail("url is not an http(s) posting URL");

  const additionsDir = path.join(root, "batch", "tracker-additions");
  const tsvPath = path.join(additionsDir, `${num}-${slug}.tsv`);
  if (path.dirname(tsvPath) !== additionsDir) return fail("refusing to persist outside batch/tracker-additions/");

  const tsv = dealbreakerSkipTsv({ num, today, company: tsvSafe(company), role: tsvSafe(role), rule: tsvSafe(rule), jdLine: tsvSafe(jdLine), url, jdReference });
  const attempted = [];
  try {
    fsImpl.mkdirSync(additionsDir, { recursive: true });
    writeNew(fsImpl, tsvPath, tsv, attempted);
  } catch (err) {
    const cleanupError = cleanupNew(fsImpl, attempted);
    const message = `Could not write the SKIP row: ${err.message}`;
    return fail(cleanupError ? `${message} ${cleanupError}` : message);
  } finally {
    for (const { staging } of attempted) removeStaging(fsImpl, staging);
  }
  return { ok: true };
}

/** Save a prepared report and tracker addition without replacing existing files. */
export function writeEvaluationArtifactPair({ reportPath, markdown, tsvPath, tsv }, fsImpl = fs) {
  const attempted = [];
  let lock;
  try {
    fsImpl.mkdirSync(path.dirname(reportPath), { recursive: true });
    fsImpl.mkdirSync(path.dirname(tsvPath), { recursive: true });
    lock = tryAcquireDirLockSync(`${reportPath}.lock`, { staleMs: 30_000, createParent: true });
    if (!lock) throw new Error(`report is busy: ${reportPath}; retry the save`);
    writeNew(fsImpl, reportPath, markdown, attempted);
    writeNew(fsImpl, tsvPath, tsv, attempted);
  } catch (err) {
    const cleanupError = cleanupNew(fsImpl, attempted);
    const message = `Could not save the evaluation report: ${err.message}`;
    return fail(cleanupError ? `${message} ${cleanupError}` : message);
  } finally {
    try {
      for (const { staging } of attempted) removeStaging(fsImpl, staging);
    } finally {
      if (lock) releaseOrWarn(lock);
    }
  }
  return { ok: true };
}

function writeNew(fsImpl, filePath, content, attempted) {
  // Keep failures before identity capture off the final artifact path, so a
  // failed fstat cannot leave an orphan that blocks the next save with EEXIST.
  const staging = fsImpl.mkdtempSync(path.join(path.dirname(filePath), ".evaluation-"));
  const stagedPath = path.join(staging, path.basename(filePath));
  let retained = false;
  try {
    const fd = fsImpl.openSync(stagedPath, "wx");
    let identity;
    try {
      fsImpl.writeFileSync(fd, content, "utf8");
      identity = fsImpl.fstatSync(fd, { bigint: true });
    } finally {
      fsImpl.closeSync(fd);
    }
    // A hard link publishes complete bytes exclusively on the same filesystem.
    // A concurrent save at filePath wins without being overwritten or removed.
    attempted.push({ filePath, identity, staging });
    retained = true;
    fsImpl.linkSync(stagedPath, filePath);
  } finally {
    if (!retained) removeStaging(fsImpl, staging);
  }
}

function removeStaging(fsImpl, staging) {
  try {
    fsImpl.rmSync(staging, { recursive: true, force: true });
  } catch (err) {
    console.error(`Warning: evaluation staging cleanup failed at ${staging}: ${err.message}`);
  }
}

function cleanupNew(fsImpl, attempted) {
  const problems = [];
  for (const { filePath, identity } of attempted) {
    try {
      // The private staging link pins our inode until rollback has finished:
      // a replacement cannot reuse it, even if birth time falls back to ctime
      // (which creating a hard link changes on some filesystems).
      const current = fsImpl.lstatSync(filePath, { bigint: true });
      if (!current.isFile() || current.dev !== identity.dev || current.ino !== identity.ino) continue;
      fsImpl.unlinkSync(filePath);
    } catch (err) {
      if (err?.code !== "ENOENT") problems.push(err.message);
    }
  }
  return problems.join("; ");
}

function readStdin() {
  return new Promise((resolve, reject) => {
    const chunks = [];
    process.stdin.on("data", (chunk) => chunks.push(chunk));
    process.stdin.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    process.stdin.on("error", reject);
  });
}

const USAGE_LINES = [
  "Usage: node persist-evaluation-report.mjs < payload.json",
  "",
  "Read one JSON object on stdin and write the evaluation report plus a",
  "headed tracker-addition TSV under the process cwd (the data root).",
  "Does not reserve a report number and does not merge the tracker.",
  "",
  "  --help, -h    print this help and exit",
];

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write(`${USAGE_LINES.join("\n")}\n`);
    return;
  }
  if (args.length > 0) {
    process.stderr.write(`persist-evaluation-report: unrecognized argument: ${args[0]}\n${USAGE_LINES.join("\n")}\n`);
    process.exitCode = 1;
    return;
  }
  let payload;
  try {
    payload = JSON.parse(await readStdin());
  } catch {
    process.stderr.write("stdin is not one JSON object\n");
    process.exitCode = 1;
    return;
  }
  const result = payload?.kind === "dealbreaker-skip"
    ? writeDealbreakerSkipArtifact(process.cwd(), payload)
    : writeEvaluationArtifacts(process.cwd(), payload);
  if (!result.ok) {
    process.stderr.write(`${result.error}\n`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write(`${JSON.stringify({ ok: true })}\n`);
}

if (isMainModule(import.meta.url)) {
  main().catch((err) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  });
}
