// Explore's saved-boards source (#9444): the enabled tracked_companies of the
// user's portals.yml, read by the core scanner scan.mjs in a dry run, next to
// the reverse ATS directories scan-ats-full.mjs reads.
//
// The same guarantees as the ATS path in scan.ts:
//   • free: scan.mjs only does HTTP + JSON, and the index (the Map) is off;
//   • no writes: --dry-run leaves pipeline.md, scan-history.tsv, the HTTP and
//     provider-id caches untouched, and the user's portals.yml is only read;
//   • the Explore filters apply: the ephemeral portals file carries Explore's
//     title and location chips, and the copied entries drop their own
//     title_filter, which would otherwise replace those chips for that entry.
//
// Plain .mjs so tests/lib/saved-boards.test.mjs can import it without a TS runner.

import { spawn } from "node:child_process";
import { parseScanJsonStdout } from "./scan-json.mjs";

/**
 * The tracked_companies entries scan.mjs would read: a named mapping that is
 * not turned off. Only a real `false` turns an entry off, as in scan.mjs.
 *
 * @param {unknown} portals Parsed portals.yml.
 * @returns {Record<string, unknown>[]}
 */
export function enabledSavedBoards(portals) {
  const list =
    portals && typeof portals === "object" && Array.isArray(/** @type {any} */ (portals).tracked_companies)
      ? /** @type {any} */ (portals).tracked_companies
      : [];
  return list
    .filter(
      (entry) =>
        entry &&
        typeof entry === "object" &&
        !Array.isArray(entry) &&
        typeof entry.name === "string" &&
        entry.name.trim() &&
        entry.enabled !== false,
    )
    .map(({ title_filter: _ownFilter, ...entry }) => entry);
}

/**
 * The ephemeral portals.yml for the saved-boards run: Explore's filters (the
 * text serializePortals wrote), then the entries as JSON, which YAML reads as a
 * flow sequence, so no value can break out of the document.
 *
 * @param {string} filtersYaml serializePortals output.
 * @param {Record<string, unknown>[]} entries enabledSavedBoards output.
 * @returns {string}
 */
export function savedBoardsPortalsYaml(filtersYaml, entries) {
  const head = filtersYaml.endsWith("\n") || filtersYaml === "" ? filtersYaml : `${filtersYaml}\n`;
  return `${head}index: "off"\njob_boards: []\ntracked_companies: ${JSON.stringify(entries)}\n`;
}

/** scan.mjs flags for the run. --dry-run is never optional. */
export function savedBoardsArgs(sinceDays) {
  const days = Number.isFinite(sinceDays) && sinceDays > 0 ? Math.round(sinceDays) : 7;
  return ["--dry-run", "--json", "--quiet", "--since", String(days)];
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The receipt's added_offers as Explore offers. A row without a company, a
 * title or an http(s) URL is left out.
 *
 * @param {unknown} receipt Parsed scan.mjs --json receipt.
 */
export function offersFromReceipt(receipt) {
  const rows = receipt && typeof receipt === "object" && Array.isArray(/** @type {any} */ (receipt).added_offers)
    ? /** @type {any} */ (receipt).added_offers
    : [];
  const offers = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const url = typeof row.url === "string" ? row.url.trim() : "";
    const company = typeof row.company === "string" ? row.company.trim() : "";
    const title = typeof row.title === "string" ? row.title.trim() : "";
    if (!/^https?:\/\//i.test(url) || !company || !title) continue;
    const source = typeof row.source === "string" && row.source ? row.source : "portals";
    offers.push({
      company,
      title,
      location: typeof row.location === "string" ? row.location : "",
      postedAt: typeof row.posted_at === "string" && ISO_DAY.test(row.posted_at) ? row.posted_at : "",
      ats: source.replace(/-api$/, ""),
      source,
      url,
    });
  }
  return offers;
}

/**
 * What the receipt says about coverage. A board that failed, or that a page cap
 * or fetch error left partly read, makes the source incomplete, never "all
 * caught up". A board that returned every posting without its description
 * (`descriptions-omitted`, lib/board-truncation.mjs) is complete: Explore
 * lists postings, not descriptions.
 *
 * @param {unknown} receipt
 * @returns {{ companiesScanned: number, unreachable: number, incomplete: boolean }}
 */
export function savedBoardsCoverage(receipt) {
  const r = /** @type {any} */ (receipt && typeof receipt === "object" ? receipt : {});
  const count = (key) => (Array.isArray(r[key]) ? r[key].length : 0);
  const scanned = typeof r.scanned === "number" && r.scanned > 0 ? r.scanned : 0;
  const unreachable = count("failed_boards");
  const partlyRead = Array.isArray(r.partial) ? r.partial.filter((p) => p?.reason !== "descriptions-omitted").length : 0;
  return {
    companiesScanned: scanned,
    unreachable,
    incomplete: unreachable > 0 || partlyRead > 0,
  };
}

/**
 * Fold the saved-boards result into the ATS run's summary event, so the UI
 * still gets the single summary it reads (a second one would overwrite it).
 *
 * @param {Record<string, any> | null} atsSummary The ATS summary, or null when the ATS run sent none.
 * @param {{ coverage: ReturnType<typeof savedBoardsCoverage> | null, offerCount: number, sourceId: string }} saved
 *   coverage is null when the saved-boards run returned no receipt.
 */
export function mergeSavedBoardsSummary(atsSummary, { coverage, offerCount, sourceId }) {
  const base = atsSummary ?? { kind: "summary", companiesScanned: 0, unreachable: 0, matches: 0 };
  const incomplete = [...(Array.isArray(base.incomplete) ? base.incomplete : [])];
  if (!coverage || coverage.incomplete) incomplete.push(sourceId);
  return {
    ...base,
    kind: "summary",
    companiesScanned: (base.companiesScanned || 0) + (coverage?.companiesScanned ?? 0),
    unreachable: (base.unreachable || 0) + (coverage?.unreachable ?? 0),
    matches: (base.matches || 0) + offerCount,
    ...(incomplete.length ? { incomplete } : {}),
  };
}

const PROGRESS_RE = /scan: (\d+)\/(\d+) sources done/;

/**
 * Run scan.mjs once, stopped after timeoutMs (SIGTERM, then SIGKILL after a
 * grace period) or when `signal` aborts.
 *
 * @param {{ script: string, args: string[], cwd: string, env: Record<string, string | undefined>,
 *   timeoutMs: number, signal?: AbortSignal, onProgress?: (done: number, total: number) => void,
 *   spawnFn?: typeof spawn }} opts
 * @returns {Promise<{ receipt: Record<string, unknown> | null, timedOut: boolean, failed?: string }>}
 */
export function runSavedBoardsScan({ script, args, cwd, env, timeoutMs, signal, onProgress, spawnFn = spawn }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnFn(process.execPath, [script, ...args], {
        cwd,
        env,
        // windowsHide: see api/doctor/route.ts — a stale inherited console kills
        // every child with 0xC0000142 on Windows; never inherit one.
        windowsHide: true,
      });
    } catch (e) {
      resolve({ receipt: null, timedOut: false, failed: e instanceof Error ? e.message : "scanner failed to start" });
      return;
    }
    let out = "";
    let errBuf = "";
    let timedOut = false;
    let settled = false;
    let hardKiller;
    const kill = (sig) => {
      try {
        child.kill(sig);
      } catch {
        /* already gone */
      }
    };
    const stop = () => {
      kill("SIGTERM");
      hardKiller = setTimeout(() => kill("SIGKILL"), 5_000);
    };
    const killer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutMs);
    const onAbort = () => stop();
    signal?.addEventListener("abort", onAbort, { once: true });
    const settle = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(killer);
      if (hardKiller) clearTimeout(hardKiller);
      signal?.removeEventListener("abort", onAbort);
      resolve(result);
    };
    if (signal?.aborted) onAbort();

    child.stdout.on("data", (d) => {
      out += d.toString();
    });
    child.stderr.on("data", (d) => {
      errBuf += d.toString();
      const lines = errBuf.split(/\r?\n/);
      errBuf = lines.pop() ?? "";
      for (const line of lines) {
        const m = line.match(PROGRESS_RE);
        if (m && onProgress) onProgress(Number(m[1]), Number(m[2]));
      }
    });
    child.on("error", (e) => {
      settle({ receipt: null, timedOut, failed: e instanceof Error ? e.message : "scanner failed to start" });
    });
    child.on("close", () => {
      const parsed = parseScanJsonStdout(out);
      const receipt = parsed && parsed.version === "careerops.scan.receipt@1" ? parsed : null;
      settle({ receipt, timedOut });
    });
  });
}
