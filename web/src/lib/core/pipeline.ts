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

/** `historyError`: the pipeline write went through, the scan-history one did not. */
export type AddResult = { added: number; error?: string; historyError?: string };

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
    // The rows that landed (#7740): the core's dedup may write fewer than sent.
    const added = await appendToPipeline(offers);
    // Those rows are saved now. A history write that fails is reported beside
    // the count, as linkedin-import.mjs does, not as an add that failed.
    let historyError;
    try { await appendToScanHistory(offers, date, "added"); }
    catch (e) { historyError = String((e && e.message) || e); }
    process.stdout.write(JSON.stringify({ added, historyError }));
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
    // A child that closes stdin early (EPIPE) must not crash the server: the
    // message joins stderr, so the close handler reports the failure.
    child.stdin.on("error", (e: Error) => { err += `${err ? "\n" : ""}stdin: ${e.message}`; });
    child.on("error", (e) => resolve({ added: 0, error: e instanceof Error ? e.message : "spawn failed" }));
    child.on("close", (code, signal) => resolve(pipelineWriterResult(out, err, { code, signal })));
    child.stdin.write(JSON.stringify(clean));
    child.stdin.end();
  });
}

/** One pipeline row a Skip closed: its URL (or `local:jds/` reference — the
 *  row's own spelling), the line as the Skip wrote it, `at` — which of
 *  identical rows (same text) it is, 0-based — and `of`, how many identical
 *  rows there were in the file when it was closed. The undo reopens that row —
 *  not another one that happens to carry the same URL, not an identical twin
 *  and not whatever row moved into its line number afterwards; `of` is what
 *  tells the writer the twin count is unchanged (a twin added or removed
 *  elsewhere moves the ordinal, so the handle is refused as stale). */
export type SkipRow = { url: string; row: string; at: number; of?: number };
export type SkipResult = { skipped: number; rows: SkipRow[]; error?: string; code?: string };

function skipRows(value: unknown): SkipRow[] {
  if (!Array.isArray(value)) return [];
  const rows: SkipRow[] = [];
  for (const row of value) {
    if (!row || typeof row !== "object") continue;
    const { url, row: text, at, of } = row as { url?: unknown; row?: unknown; at?: unknown; of?: unknown };
    if (typeof url === "string" && typeof text === "string" && text !== "") {
      const atValue = Number.isInteger(at) && (at as number) >= 0 ? (at as number) : 0;
      // `of` is passed on only when the writer reported it: a made-up count
      // would refuse a good handle as stale.
      const ofValue = Number.isInteger(of) && (of as number) >= atValue + 1 ? (of as number) : undefined;
      rows.push({ url, row: text, at: atValue, ...(ofValue === undefined ? {} : { of: ofValue }) });
    }
  }
  return rows;
}

/** The core modules a child loads by URL, and the root it runs in. */
type CoreChildPaths = {
  codeRoot: string;
  scanUrl: string;
  pipelineMdUrl: string;
  inboxSkipUrl: string;
  lockUrl: string;
  urlKeyUrl: string;
};

/**
 * Where the children run and which core modules they import — the core's own
 * files, in the user's checkout, never a copy of them here (the web↔core
 * contract). null when the checkout has no scan.mjs to import at all.
 */
function coreChildPaths(): CoreChildPaths | null {
  if (!fs.existsSync(rootScript("scan"))) return null;
  const codeRoot = resolveCodeRoot(process.cwd(), process.env);
  return {
    codeRoot,
    scanUrl: pathToFileURL(rootScript("scan")).href,
    pipelineMdUrl: pathToFileURL(path.join(codeRoot, "lib", "pipeline-md.mjs")).href,
    inboxSkipUrl: pathToFileURL(path.join(codeRoot, "lib", "inbox-skip.mjs")).href,
    lockUrl: pathToFileURL(path.join(codeRoot, "pipeline-lock.mjs")).href,
    urlKeyUrl: pathToFileURL(path.join(codeRoot, "url-key.mjs")).href,
  };
}

/**
 * What every child reads a pipeline row the same way with: which posting a row
 * names, and whether the file still holds that posting closed.
 *
 * Both children (Skip, and the read the Explore restore reconciles its Skip
 * markers with) share this text, so a marker cannot be judged closed by one
 * rule and closed by another: a row names its posting by its http(s) URL — the
 * stored spelling, its markdown escapes undone — or, for a cached-JD row
 * (`local:jds/…`), by the URL that file's frontmatter records, the same rule
 * the scanner's own dedup uses (keysInPipeline in scan.mjs). The posting cell
 * is entryPostingRef's — the first cell holding a URL or a local ref — so a
 * URL quoted in a note cell names nothing. The key is the core's
 * canonicalJobKey, so `?gh_src=…` and the like name the same posting as the
 * link without it. A row counts as closed when it is checked, struck through
 * (expired), or filed under Processed (finished).
 *
 * The scope rule is Skip's own: rows in the section the writer edits (the first
 * Pending section, lib/inbox-skip.mjs skipScope) decide, and a posting with no
 * row there is closed only when every row it has anywhere is closed — the same
 * question `skipped` answers in the Skip child below.
 */
function postingRowsCode(): string {
  return `
const read = () => (existsSync(PIPELINE_PATH) ? readFileSync(PIPELINE_PATH, "utf8") : "");
// The writer stores a pipe in a URL as %7C (scan.mjs sanitizePipelineUrl) and
// keys both spellings alike (sameJobWriteKey applies the same pipe encoding):
// the lookup does too, so a pipe in an offer matches its %7C row.
const keyOf = (url) => canonicalJobKey((url || "").replace(/\\|/g, "%7C"));
// The stored URL is the escaped spelling the row was written with (its
// brackets backslash-escaped), while an offer carries the plain URL, so the
// inverse (scan.mjs unescapeMarkdownField) is applied before the key is
// computed. Only the row's posting cell counts (entryPostingRef): a URL
// quoted in a note cell names nothing. The row's own stored text is left
// alone: the close writer compares that cell exactly.
const rowUrl = (row) => {
  const ref = entryPostingRef(row);
  if (!ref) return null;
  return LOCAL_JD_REF.test(ref) ? localJdPostingUrl(ref) : unescapeMarkdownField(ref);
};
const isClosed = (row) => row.finished || row.expired;
const rowsFor = (text, key) => (key ? pipelineEntries(text).filter((e) => keyOf(rowUrl(e)) === key) : []);
const postingClosed = (text, scope, url) => {
  const rows = rowsFor(text, keyOf(url));
  if (rows.length === 0) return false;
  const inScope = rows.filter((row) => scope[row.index]);
  // Closed in the scope the writer edits is closed; with no row there, a
  // posting closed elsewhere (under Processed, struck through) counts as
  // closed too, and one still open elsewhere is not.
  return inScope.length > 0 ? inScope.every(isClosed) : rows.every(isClosed);
};
`;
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

  const paths = coreChildPaths();
  if (!paths) {
    return Promise.resolve({ skipped: 0, rows: [], error: "This checkout is data-only — the pipeline writer (scan.mjs) isn't available." });
  }

  const { codeRoot, scanUrl, pipelineMdUrl, inboxSkipUrl, lockUrl, urlKeyUrl } = paths;
  const code = `
import { appendToPipeline, atomicWriteFile, formatPipelineOffer, PIPELINE_PATH, localJdPostingUrl, pipelineUrlCellLength, unescapeMarkdownField } from ${JSON.stringify(scanUrl)};
import { pipelineEntries, entryPostingRef, LOCAL_JD_REF } from ${JSON.stringify(pipelineMdUrl)};
import { canonicalJobKey } from ${JSON.stringify(urlKeyUrl)};
import { inboxRowTarget, MAX_URL_LEN, removeRows, setInboxSkip, skipScope } from ${JSON.stringify(inboxSkipUrl)};
import { withPipelineLock } from ${JSON.stringify(lockUrl)};
import { existsSync, readFileSync } from "node:fs";
${postingRowsCode()}
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => { input += d; });
process.stdin.on("end", async () => {
  // Shared with the catch: rows closed before a throw stay undoable.
  let skipped = 0;
  let closed = 0;
  const rowsClosed = [];
  // What a Skip writes, in one pipeline lock: the rows appended for postings
  // with no row yet, the re-read, and the closes. The lock is not reentrant,
  // so both core writers run unlocked inside it — the append (alreadyLocked)
  // and setInboxSkip (the unlocked lock passed below). Held across all three, a
  // Skip either lands whole or writes nothing: a locked pipeline file stops the
  // click before a row is queued, and no half-done Skip (a newly queued open
  // row whose close failed) is left in the Inbox.
  const unlocked = (_path, run) => run();
  const run = async () => {
    const offers = JSON.parse(input);
    // A row's URL cell is the stored spelling (scan.mjs sanitizePipelineUrl):
    // a bracket gains a backslash and the characters a row cannot hold (a
    // backtick, less-than, greater-than, pipe) are percent-encoded, so the cell
    // is longer than the offer's URL. The writer reads a cell back through its
    // own 2048-character cap, so a cell over it could never be matched to the
    // offer that wrote it. Refused here, before any read or write: the skip
    // lands whole or writes nothing.
    const tooLong = offers.find((o) => pipelineUrlCellLength(o.url) > MAX_URL_LEN);
    if (tooLong) {
      process.stdout.write(JSON.stringify({
        skipped: 0,
        rows: [],
        error: "This posting's link is too long to store in pipeline.md: its row would hold "
          + pipelineUrlCellLength(tooLong.url) + " characters, the limit is " + MAX_URL_LEN + ".",
        code: "url-too-long",
      }));
      return;
    }
    // What the writer can flip: a row in the Skip scope lib/inbox-skip.mjs
    // edits (the first Pending section — skipScope) whose checkbox cell names
    // the posting (inboxRowTarget, the writer's own match). The same scope
    // decides which rows count as open here, so the selection, the write and
    // the result cannot disagree: an unchecked row outside the Pending section
    // is not a row this Skip can close.
    // The cell is the stored spelling (markdown-escaped); the URL it was
    // written from is that text with the escapes undone, and the length cap
    // and the writer's match both apply to the URL, not to the escaped cell.
    const rowTarget = (row) => inboxRowTarget(unescapeMarkdownField(row.cells[0])) || "";
    const openRows = (rows, scope) => rows.filter((row) => scope[row.index] && !isClosed(row));

    const before = read();
    const scopeBefore = skipScope(before);
    const append = [];
    for (const offer of offers) {
      const rows = rowsFor(before, keyOf(offer.url));
      if (rows.length === 0) { append.push(offer); continue; }
      // A posting the pipeline already holds closed is skipped; one still open
      // anywhere is left for the final error (postingClosed, the same rule the
      // marker reconciliation asks of a posting).
      if (postingClosed(before, scopeBefore, offer.url)) skipped += 1;
    }
    // The rows this Skip already wrote and may take back (formatPipelineOffer
    // is the formatter appendToPipeline writes every row with). onWritten
    // names the offers the append really wrote — a row it refused as a
    // duplicate never enters the rollback set, so a failed Skip cannot remove
    // a row the user already had. A Skip that cannot close what it queued
    // takes its own new rows out again: it lands whole or writes nothing. Only
    // the rows still open go — a row an earlier target closed keeps its state
    // and its undo handle.
    const proposedRows = append.map(formatPipelineOffer).filter(Boolean);
    let appendedRows = [];
    let appendCompleted = false;
    // The sentence an error carries when those rows could not be taken back
    // out: one may be left open in the file, and the user is told so. The
    // failure that brought us here is still the one reported; a row left open
    // is closable by skipping again.
    const strandedNote = " A new row for this posting may remain open in the Inbox. Skip again to close it.";
    const dropAppended = (unreported = false) => {
      let mine = appendedRows;
      if (mine.length === 0 && unreported) {
        // The append threw before onWritten could name its rows (its rename
        // landed, the directory sync failed): take back only proposed rows the
        // file did not hold before this Skip wrote them.
        const countLines = (text) => {
          const counts = new Map();
          for (const line of String(text).split(/\\r?\\n/)) counts.set(line, (counts.get(line) ?? 0) + 1);
          return counts;
        };
        const begin = countLines(before);
        let now;
        try {
          now = countLines(read());
        } catch {
          // A re-read that fails cannot prove the rows are gone: keep the
          // stranded-row warning rather than hide it.
          return true;
        }
        const left = new Map();
        for (const row of proposedRows) {
          if (!left.has(row)) left.set(row, Math.max(0, (now.get(row) ?? 0) - (begin.get(row) ?? 0)));
          const n = left.get(row);
          if (n > 0) { mine.push(row); left.set(row, n - 1); }
        }
      }
      if (mine.length === 0) return false;
      appendedRows = [];
      try {
        const gone = removeRows(read(), mine);
        if (gone.removed > 0) atomicWriteFile(PIPELINE_PATH, gone.text);
        return false;
      } catch {
        return true;
      }
    };

    try {
      if (append.length) {
        await appendToPipeline(append, {
          alreadyLocked: true,
          onWritten: (written) => {
            for (const offer of written) {
              const line = formatPipelineOffer(offer);
              if (line) appendedRows.push(line);
            }
          },
        });
      }
      appendCompleted = true;
      // Re-read: an appended row carries the writer's own spelling of the URL.
      const after = read();
      const scopeAfter = skipScope(after);
      const targets = new Set();
      for (const offer of offers) {
        for (const row of openRows(rowsFor(after, keyOf(offer.url)), scopeAfter)) {
          const target = rowTarget(row);
          if (target) targets.add(target);
        }
      }
      for (const target of targets) {
        const out = await setInboxSkip(PIPELINE_PATH, target, true, unlocked);
        if (!out.ok) {
          const stranded = dropAppended();
          const error = (out.error === "busy"
            ? "Your pipeline file is being updated. Try Skip again in a moment."
            : "could not close " + target + ": " + out.error) + (stranded ? strandedNote : "");
          // Rows an earlier target closed stay undoable: they travel with the
          // error, so the notice can offer "Move to Inbox" for them.
          process.stdout.write(JSON.stringify({ skipped: closed + skipped, rows: rowsClosed, error, code: out.error }));
          return;
        }
        // The writer hands back the lines it changed — read and flipped under the
        // lock this child already holds — so the handle names the row it really
        // closed (its text, its ordinal among identical rows and how many there
        // are), and rows closed before a later failure keep their undo handle.
        if (out.changed > 0) {
          closed += out.changed;
          for (const row of out.rows) {
            rowsClosed.push({ url: target, row: row.row, at: row.at, ...(row.of === undefined ? {} : { of: row.of }) });
          }
        }
        // Closed in the file — the handles are real — but the rename could not
        // be synced to the directory: an error, not a success, and the handles
        // travel with it.
        if (out.durabilityError) {
          // Rows appended for targets the loop has not reached stay open in
          // the file: remove those, keep the closed one and its handle — and
          // say so when even that cannot be written.
          const stranded = dropAppended();
          process.stdout.write(JSON.stringify({
            skipped: skipped + closed,
            rows: rowsClosed,
            error: "closed " + target + " but the pipeline file could not be synced to disk: "
              + out.durabilityError + (stranded ? strandedNote : ""),
          }));
          return;
        }
      }
      // Every offer must be closed in the file now: a batch that closed one
      // posting and left another without a Pending row is an error naming the
      // first unclosed offer, not a success. The rows appended for the rest are
      // taken back, while the rows already closed keep their undo handles.
      const final = read();
      const scopeFinal = skipScope(final);
      const unclosed = offers.find((offer) => !postingClosed(final, scopeFinal, offer.url));
      if (unclosed) {
        const stranded = dropAppended();
        process.stdout.write(JSON.stringify({
          skipped: skipped + closed,
          rows: rowsClosed,
          error: "could not close " + unclosed.url + ": no Pending pipeline row to close"
            + (stranded ? strandedNote : ""),
        }));
        return;
      }
      process.stdout.write(JSON.stringify({ skipped: skipped + closed, rows: rowsClosed }));
    } catch (e) {
      // A throw after the append may have left the new row in the file: take
      // it back out, and say so when that cannot be written either.
      if (!dropAppended(!appendCompleted)) throw e;
      const error = e instanceof Error ? e : new Error(String(e));
      error.message = String(error.message || error) + strandedNote;
      throw error;
    }
  };
  try {
    await withPipelineLock(PIPELINE_PATH, run);
  } catch (e) {
    // The lock was not ours to take: nothing was read or written.
    if (e && e.name === "LockTimeoutError") {
      process.stdout.write(JSON.stringify({ skipped: 0, rows: [], error: "Your pipeline file is being updated. Try Skip again in a moment.", code: "busy" }));
      return;
    }
    process.stdout.write(JSON.stringify({ skipped: closed + skipped, rows: rowsClosed, error: String((e && e.message) || e) }));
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
    // A child that closes stdin early (EPIPE) must not crash the server: the
    // message joins stderr, so the close handler reports the failure.
    child.stdin.on("error", (e: Error) => { err += `${err ? "\n" : ""}stdin: ${e.message}`; });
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

export type ClosedResult = { closed: string[]; error?: string };

/**
 * Which of these postings the pipeline still holds closed — the read Explore's
 * snapshot restore reconciles its sessionStorage Skip markers with.
 *
 * A Skip marker means one thing: the posting's row is closed in the pipeline. A
 * row reopened outside Explore (the Inbox toggle, another tab, an edit of the
 * file) is not skipped anymore, and a marker the file no longer answers for
 * would keep the card hidden and make skipOffer refuse the posting for the rest
 * of the tab session. So after restoring the markers the provider asks here
 * which ones the file still holds closed and drops the rest.
 *
 * This is the core's own answer, read in a short-lived child in the user's
 * checkout — not the Inbox list: the Inbox reader drops a struck-through row
 * and matches the stored URL string, while a Skip closes a posting by its
 * identity (canonicalJobKey) and counts a struck-through row as closed. A
 * posting that arrived with `?gh_src=…` on one side only, a cached-JD
 * `local:jds/…` row, and a row `~~struck through~~` once it expired are all
 * rows Skip leaves closed, and a literal comparison gets all three wrong.
 *
 * The URLs come back as they were asked about: the marker stays the offer's
 * own URL. A read that fails answers an error, never a made-up closed set — the
 * caller keeps nothing hidden then, so a failed read cannot hide a posting for
 * the rest of the tab session either.
 */
export function closedOffersInPipeline(urls: string[]): Promise<ClosedResult> {
  const asked = urls.filter((url) => typeof url === "string" && url !== "");
  if (asked.length === 0) return Promise.resolve({ closed: [] });

  const paths = coreChildPaths();
  if (!paths) {
    return Promise.resolve({ closed: [], error: "This checkout is data-only — the pipeline reader (scan.mjs) isn't available." });
  }

  const { codeRoot, scanUrl, pipelineMdUrl, inboxSkipUrl, urlKeyUrl } = paths;
  const code = `
import { PIPELINE_PATH, localJdPostingUrl, unescapeMarkdownField } from ${JSON.stringify(scanUrl)};
import { pipelineEntries, entryPostingRef, LOCAL_JD_REF } from ${JSON.stringify(pipelineMdUrl)};
import { canonicalJobKey } from ${JSON.stringify(urlKeyUrl)};
import { skipScope } from ${JSON.stringify(inboxSkipUrl)};
import { existsSync, readFileSync } from "node:fs";
${postingRowsCode()}
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => { input += d; });
process.stdin.on("end", () => {
  let asked = [];
  try {
    const parsed = JSON.parse(input);
    asked = Array.isArray(parsed && parsed.urls) ? parsed.urls.filter((u) => typeof u === "string" && u !== "") : [];
  } catch {
    process.stdout.write(JSON.stringify({ error: "bad request" }));
    return;
  }
  const text = read();
  const scope = skipScope(text);
  const closed = asked.filter((url) => postingClosed(text, scope, url));
  process.stdout.write(JSON.stringify({ closed }));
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
    // A child that closes stdin early (EPIPE) must not crash the server: the
    // message joins stderr, so the close handler reports the failure.
    child.stdin.on("error", (e: Error) => { err += `${err ? "\n" : ""}stdin: ${e.message}`; });
    child.on("error", (e) => resolve({ closed: [], error: e instanceof Error ? e.message : "spawn failed" }));
    child.on("close", (exit, signal) => {
      const last = out.trim().split("\n").pop()?.trim() ?? "";
      try {
        const answer = JSON.parse(last) as { closed?: unknown };
        if (Array.isArray(answer.closed)) {
          resolve({ closed: answer.closed.filter((url): url is string => typeof url === "string") });
          return;
        }
      } catch {
        // Not the reader's answer; the exit status below reports it.
      }
      // A child that died before answering must read as a failed read, never
      // as "nothing is closed".
      const failed = pipelineWriterResult(out, err, { code: exit, signal });
      resolve({ closed: [], error: failed.error ?? "pipeline read failed" });
    });
    child.stdin.write(JSON.stringify({ urls: asked }));
    child.stdin.end();
  });
}
