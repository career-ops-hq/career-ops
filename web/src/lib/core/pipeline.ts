import { coreProfileEnv } from "@/lib/core/profile-path.mjs";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { careerOpsRoot, portalsConfigPath, rootScript } from "@/lib/career-ops";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";
import { postingUrl } from "@/lib/inbox-skip.mjs";
import type { DiscoveredOffer } from "./scan";
import { pipelineWriterResult } from "./pipeline-writer-result.mjs";

/**
 * "Add to pipeline" — appends user-selected discovered offers to data/pipeline.md
 * AND records them in data/scan-history.tsv (so future scans dedup them). We reuse
 * the CANONICAL writers exported by the core's scan.mjs (`appendToPipeline`,
 * `appendToScanHistory`) instead of re-implementing the line format / section
 * markers — single source of truth, per the web↔core contract. We invoke them in
 * a short-lived node process (cwd = the user's career-ops root) so the core's own
 * code does the writing; the web never owns a parallel copy of that logic.
 *
 * Discovered-but-not-added offers stay "new" (a dry-run scan writes nothing);
 * only an explicit add records them as seen. No tokens are spent here.
 */
function toCorePostedAt(value: unknown): number | undefined {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return undefined;
  }

  const ms = Date.parse(`${value}T00:00:00Z`);
  if (
    !Number.isFinite(ms) ||
    ms <= 0 ||
    new Date(ms).toISOString().slice(0, 10) !== value
  ) {
    return undefined;
  }
  return ms;
}

export type AddResult = { added: number; error?: string };

export function addOffersToPipeline(offers: DiscoveredOffer[]): Promise<AddResult> {
  const clean = offers
    .filter((o) => o && typeof o.url === "string" && /^https?:\/\//i.test(o.url))
    .map((o) => ({
      url: o.url,
      company: o.company || "",
      title: o.title || "",
      location: o.location || "",
      ...(o.geographyEvidence ? { geographyEvidence: o.geographyEvidence } : {}),
      postedAt: toCorePostedAt(o.postedAt),
      source: o.source || o.ats || "explorer",
      // Preserve the optional per-offer signal so it survives to pipeline.md.
      // The core writer treats an empty note as absent (byte-identical output).
      note: o.note || "",
    }));
  if (clean.length === 0) return Promise.resolve({ added: 0 });

  // Data-only / pre-scan-ats checkout has no scan.mjs writers → fail with an
  // actionable message instead of a silent added:0.
  if (!fs.existsSync(rootScript("scan"))) {
    return Promise.resolve({ added: 0, error: "This checkout is data-only — the pipeline writer (scan.mjs) isn't available." });
  }

  const scanUrl = pathToFileURL(rootScript("scan")).href;
  const localTodayUrl = pathToFileURL(path.join(resolveCodeRoot(process.cwd(), process.env), "lib", "local-today.mjs")).href;
  const code = `
import { appendToPipeline, appendToScanHistory } from ${JSON.stringify(scanUrl)};
import { localToday } from ${JSON.stringify(localTodayUrl)};
import { readFileSync } from "node:fs";
import { loadYaml } from ${JSON.stringify(new URL("lib/yaml-document.mjs", scanUrl).href)};
import { buildWorkplacePolicy, workplacePolicyFromConfig } from ${JSON.stringify(new URL("providers/_country.mjs", scanUrl).href)};
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => { input += d; });
process.stdin.on("end", async () => {
  try {
    const requested = JSON.parse(input);
    let config = {};
    try { config = loadYaml(readFileSync(${JSON.stringify(portalsConfigPath(careerOpsRoot()))}, "utf8")); }
    catch (e) { if (e.code !== "ENOENT") throw e; }
    const policy = buildWorkplacePolicy(workplacePolicyFromConfig(config));
    const offers = requested.filter(o => policy(o.location, o.title, o).eligible);
    if (offers.length !== requested.length) {
      process.stdout.write(JSON.stringify({ added: 0, error: "Nothing was added: some selected roles do not meet your workplace geography policy. Add a role with an allowed location separately, after checking its hiring eligibility." }));
      return;
    }
    // LOCAL calendar day, not the UTC one — west of Greenwich, an evening
    // add would otherwise stamp scan-history.tsv's first_seen a day ahead,
    // opening scan.mjs's recheck/cooldown gate a day late for this row (#3070).
    const date = localToday();
    await appendToPipeline(offers);
    await appendToScanHistory(offers, date, "added");
    process.stdout.write(JSON.stringify({ added: offers.length }));
  } catch (e) {
    process.stdout.write(JSON.stringify({ added: 0, error: String((e && e.message) || e) }));
  }
});
`;

  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", code], {
      cwd: resolveCodeRoot(process.cwd(), process.env),
      env: coreProfileEnv(careerOpsRoot()),
      // windowsHide: see api/doctor/route.ts — a stale inherited console kills
      // every child with 0xC0000142 on Windows; never inherit one.
      windowsHide: true,
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    child.stderr.on("data", (d: Buffer) => (err += d.toString()));
    child.on("error", (e) => resolve({ added: 0, error: e instanceof Error ? e.message : "spawn failed" }));
    child.on("close", (code, signal) => resolve(pipelineWriterResult(out, err, { code, signal })));
    child.stdin.write(JSON.stringify(clean));
    child.stdin.end();
  });
}

/** One pipeline row a Skip closed: its URL (or `local:jds/` reference — the
 *  row's own spelling) and the line as the Skip wrote it, so the undo reopens
 *  that row — and not another one that happens to carry the same URL, nor
 *  whatever row moved into its line number afterwards. */
export type SkipRow = { url: string; row: string };
export type SkipResult = { skipped: number; rows: SkipRow[]; error?: string; code?: string };

function skipRows(value: unknown): SkipRow[] {
  if (!Array.isArray(value)) return [];
  const rows: SkipRow[] = [];
  for (const row of value) {
    if (!row || typeof row !== "object") continue;
    const { url, row: text } = row as { url?: unknown; row?: unknown };
    if (typeof url === "string" && typeof text === "string" && text !== "") {
      rows.push({ url, row: text });
    }
  }
  return rows;
}

/**
 * "Skip" from Explore — the third answer to a discovered offer, next to
 * "Add to pipeline" and "Evaluate". A skipped role leaves the results card and
 * lands in data/pipeline.md as a closed row (`- [x]`), the state the Inbox's
 * Skip writes, so later scans treat it as seen. No scan-history row and no
 * tokens: Explore stays a dry run, and only the click writes.
 *
 * Same shape as addOffersToPipeline: the core's own writers do the writing,
 * called from a short-lived node child in the user's career-ops root. Rows are
 * matched by posting identity (canonicalJobKey), not by the spelling of the
 * link, so a posting already in the pipeline under another URL — `?gh_src=…`
 * and the like — has that row closed instead of a second one added. A row
 * already closed, struck through included, counts as skipped and is left
 * alone. The workplace-geography policy does not apply: it decides what may be
 * added, not whether a role can be ruled out.
 */
export function skipOffersToPipeline(offers: DiscoveredOffer[]): Promise<SkipResult> {
  // The core's posting-URL rule (lib/inbox-skip.mjs postingUrl, the same one the
  // Inbox Skip applies): an http(s) URL with a host and no credentials.
  const clean = offers
    .filter((o) => o && typeof o.url === "string" && postingUrl(o.url) !== null)
    .map((o) => ({
      url: o.url,
      company: o.company || "",
      title: o.title || "",
      location: o.location || "",
      ...(o.geographyEvidence ? { geographyEvidence: o.geographyEvidence } : {}),
      postedAt: toCorePostedAt(o.postedAt),
      source: o.source || o.ats || "explorer",
      note: o.note || "",
    }));
  if (clean.length === 0) return Promise.resolve({ skipped: 0, rows: [] });

  if (!fs.existsSync(rootScript("scan"))) {
    return Promise.resolve({ skipped: 0, rows: [], error: "This checkout is data-only — the pipeline writer (scan.mjs) isn't available." });
  }

  const codeRoot = resolveCodeRoot(process.cwd(), process.env);
  const scanUrl = pathToFileURL(rootScript("scan")).href;
  const pipelineMdUrl = pathToFileURL(path.join(codeRoot, "lib", "pipeline-md.mjs")).href;
  const inboxSkipUrl = pathToFileURL(path.join(codeRoot, "lib", "inbox-skip.mjs")).href;
  const lockUrl = pathToFileURL(path.join(codeRoot, "pipeline-lock.mjs")).href;
  const urlKeyUrl = pathToFileURL(path.join(codeRoot, "url-key.mjs")).href;
  const code = `
import { appendToPipeline, PIPELINE_PATH, localJdPostingUrl } from ${JSON.stringify(scanUrl)};
import { pipelineEntries, entryUrl, entryLocalRef } from ${JSON.stringify(pipelineMdUrl)};
import { canonicalJobKey } from ${JSON.stringify(urlKeyUrl)};
import { inboxRowTarget, setInboxSkip, skipScope } from ${JSON.stringify(inboxSkipUrl)};
import { withPipelineLock } from ${JSON.stringify(lockUrl)};
import { existsSync, readFileSync } from "node:fs";
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => { input += d; });
process.stdin.on("end", async () => {
  try {
    const offers = JSON.parse(input);
    const read = () => (existsSync(PIPELINE_PATH) ? readFileSync(PIPELINE_PATH, "utf8") : "");
    const keyOf = (url) => canonicalJobKey(url || "");
    // A row names its posting either by its http(s) URL or, for a cached-JD
    // row (local:jds/...), by the URL that file's frontmatter records — the
    // same rule the scanner's own dedup uses (keysInPipeline in scan.mjs).
    const rowUrl = (row) => entryUrl(row) || (entryLocalRef(row) ? localJdPostingUrl(entryLocalRef(row)) : null);
    const isClosed = (row) => row.finished || row.expired;
    // What the writer can flip: a row in the Skip scope lib/inbox-skip.mjs
    // edits (the first Pending section — skipScope) whose checkbox cell names
    // the posting (inboxRowTarget, the writer's own match). The same scope
    // decides which rows count as open here, so the selection, the write and
    // the result cannot disagree: an unchecked row outside the Pending section
    // is not a row this Skip can close.
    const rowTarget = (row) => inboxRowTarget(row.cells[0]) || "";
    const rowsFor = (text, key) => (key ? pipelineEntries(text).filter((e) => keyOf(rowUrl(e)) === key) : []);
    const openRows = (rows, scope) => rows.filter((row) => scope[row.index] && !isClosed(row));

    const before = read();
    const scopeBefore = skipScope(before);
    const append = [];
    let skipped = 0;
    for (const offer of offers) {
      const rows = rowsFor(before, keyOf(offer.url));
      if (rows.length === 0) { append.push(offer); continue; }
      const inScope = rows.filter((row) => scopeBefore[row.index]);
      // Closed in the scope the writer edits is skipped; with no row there, a
      // posting closed elsewhere (under Processed, struck through) counts as
      // skipped too, and one still open elsewhere is left for the final error.
      if (inScope.length > 0 ? inScope.every(isClosed) : rows.every(isClosed)) skipped += 1;
    }
    if (append.length) await appendToPipeline(append);

    // Re-read: an appended row carries the writer's own spelling of the URL.
    const after = read();
    const scopeAfter = skipScope(after);
    const close = new Map();
    for (const offer of offers) {
      for (const row of openRows(rowsFor(after, keyOf(offer.url)), scopeAfter)) {
        const target = rowTarget(row);
        if (!target) continue;
        if (!close.has(target)) close.set(target, []);
        close.get(target).push(row.index);
      }
    }
    let closed = 0;
    const closedLines = [];
    // rows lists what an undo has to reopen: the row's own spelling of its URL
    // and the line as the Skip wrote it (- [x] ...). The line text is the
    // identity the undo matches on, not the line number: a row removed above
    // (reconcile) would move another row — a same-URL twin — into the old index.
    const rowsClosed = () => {
      const lines = read().split("\\n");
      return closedLines
        .map(({ url, line }) => ({ url, row: (lines[line] || "").replace(/\\r$/, "") }))
        .filter((row) => row.row !== "");
    };
    for (const [target, lines] of close) {
      const out = await setInboxSkip(PIPELINE_PATH, target, true, withPipelineLock);
      if (!out.ok) {
        const error = out.error === "busy"
          ? "Your pipeline file is being updated. Try Skip again in a moment."
          : "could not close " + target + ": " + out.error;
        // Rows an earlier target closed stay undoable: they travel with the
        // error, so the notice can offer "Move to Inbox" for them.
        process.stdout.write(JSON.stringify({ skipped: closed + skipped, rows: rowsClosed(), error, code: out.error }));
        return;
      }
      if (out.changed > 0) {
        closed += out.changed;
        for (const line of lines) closedLines.push({ url: target, line });
      }
    }
    if (closed === 0 && skipped === 0) {
      process.stdout.write(JSON.stringify({ skipped: 0, rows: [], error: "could not close " + offers[0].url + ": no Pending pipeline row to close" }));
      return;
    }
    process.stdout.write(JSON.stringify({ skipped: skipped + closed, rows: rowsClosed() }));
  } catch (e) {
    process.stdout.write(JSON.stringify({ skipped: 0, rows: [], error: String((e && e.message) || e) }));
  }
});
`;

  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", code], {
      cwd: codeRoot,
      env: coreProfileEnv(careerOpsRoot()),
      // windowsHide: see api/doctor/route.ts — a stale inherited console kills
      // every child with 0xC0000142 on Windows; never inherit one.
      windowsHide: true,
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    child.stderr.on("data", (d: Buffer) => (err += d.toString()));
    child.on("error", (e) => resolve({ skipped: 0, rows: [], error: e instanceof Error ? e.message : "spawn failed" }));
    child.on("close", (code, signal) => {
      const last = out.trim().split("\n").pop()?.trim() ?? "";
      try {
        const answer = JSON.parse(last) as { skipped?: unknown; rows?: unknown; error?: unknown; code?: unknown };
        if (typeof answer.skipped === "number") {
          const rows = skipRows(answer.rows);
          const code = typeof answer.code === "string" ? answer.code : undefined;
          resolve({
            skipped: answer.skipped,
            rows,
            ...(answer.error ? { error: String(answer.error) } : {}),
            ...(code ? { code } : {}),
          });
          return;
        }
      } catch {
        // Not the writer's answer; the exit status below reports it.
      }
      // A child that died before answering (scan.mjs failed to import, killed,
      // out of memory) must read as a failure, never as "skipped 0".
      const failed = pipelineWriterResult(out, err, { code, signal });
      resolve({ skipped: 0, rows: [], error: failed.error ?? "skip failed" });
    });
    child.stdin.write(JSON.stringify(clean));
    child.stdin.end();
  });
}
