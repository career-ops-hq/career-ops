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
//     title_filter and filter_on, which would otherwise replace those chips
//     (a filter_on naming a field also needs a field_filters block the
//     ephemeral file does not have, and scan.mjs refuses to start without it);
//   • network only: a copied entry drops its local parser (`parser`, and
//     `provider: local-parser`), so a search never runs a configured local
//     command. The entry falls back to the provider its careers_url detects,
//     the rule audit-portals.mjs and confirm-at-employer.mjs follow with
//     skipIds: ['local-parser'];
//   • zero-key only: an explicit `provider:` is kept only when it names a core
//     provider in providers/. A keyed plugin provider (apify runs paid actors)
//     is never what a free search calls; the entry falls back to detection.
//
// Plain .mjs so tests/lib/saved-boards.test.mjs can import it without a TS runner.

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseScanJsonStdout } from "./scan-json.mjs";

/**
 * The ids of the core, zero-key providers: the files loadProviders reads from
 * providers/ (`*.mjs`, not `_*`), whose ids are their file names. Keyed
 * plugin providers live in plugins/ and are not listed. Unreadable → none.
 *
 * @param {string} codeRoot
 * @returns {Set<string>}
 */
export function coreProviderIds(codeRoot) {
  try {
    const dir = path.join(/* turbopackIgnore: true */ codeRoot, "providers");
    return new Set(
      fs.readdirSync(dir).filter((f) => f.endsWith(".mjs") && !f.startsWith("_")).map((f) => f.slice(0, -".mjs".length)),
    );
  } catch {
    return new Set();
  }
}

/**
 * The tracked_companies entries scan.mjs would read: a named mapping that is
 * not turned off. Only a real `false` turns an entry off, as in scan.mjs.
 * Each copy leaves out its own title gate and its local parser (see above).
 * With coreProviders, an explicit `provider:` not in it is left out as well.
 *
 * @param {unknown} portals Parsed portals.yml.
 * @param {{ coreProviders?: Set<string> }} [opts]
 * @returns {Record<string, unknown>[]}
 */
export function enabledSavedBoards(portals, { coreProviders } = {}) {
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
    .map(({ title_filter: _ownFilter, filter_on: _ownFields, parser: _localParser, ...entry }) => {
      if (
        entry.provider !== undefined &&
        (entry.provider === "local-parser" || (coreProviders && !coreProviders.has(String(entry.provider))))
      )
        delete entry.provider;
      return entry;
    });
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
    const evidence = row.geography_evidence;
    offers.push({
      company,
      title,
      location: typeof row.location === "string" ? row.location : "",
      postedAt: typeof row.posted_at === "string" && ISO_DAY.test(row.posted_at) ? row.posted_at : "",
      // Kept for the workplace-policy check the "Add to pipeline" write repeats.
      ...(evidence && typeof evidence === "object" && !Array.isArray(evidence) ? { geographyEvidence: evidence } : {}),
      ats: source.replace(/-api$/, ""),
      source,
      url,
    });
  }
  return offers;
}

/** True for a non-empty string, a non-empty array, or any other set value. */
const isSet = (v) => v != null && v !== "" && !(Array.isArray(v) && v.length === 0);

/**
 * The saved entries that read only a saved view of their board, one the
 * receipt does not mark: scan.mjs reports a keyword scope (query_scoped) but
 * not a location or facet scope, so the board finishes looking complete.
 *   • amazon: every key of the `amazon:` block is a search parameter, and any
 *     set one but base_query (reported) and sort narrows the global board;
 *   • google: the `google:` block (it is how the provider is chosen) always
 *     applies a location, United States when none is set;
 *   • beesite: `searchCriteria` pins facets such as the country.
 * Postings outside such a view never reach Explore's filters.
 *
 * @param {Record<string, unknown>[]} entries enabledSavedBoards output.
 * @returns {string[]} The names of those entries.
 */
export function savedViewScopes(entries) {
  const block = (entry, key) => {
    const b = /** @type {any} */ (entry)[key];
    return b && typeof b === "object" && !Array.isArray(b) ? b : null;
  };
  return entries
    .filter((entry) => {
      const amazon = block(entry, "amazon");
      if (amazon && Object.entries(amazon).some(([k, v]) => k !== "base_query" && k !== "sort" && isSet(v))) return true;
      if (block(entry, "google") || entry.provider === "google") return true;
      return isSet(block(entry, "beesite")?.searchCriteria);
    })
    .map((entry) => String(entry.name));
}

/** The receipt error scan.mjs adds when a local parser failed and the API
 *  fallback then read the board: that board was read. */
const RECOVERED_BY_FALLBACK = /^local parser failed, used API fallback/;
/** The one resolver error (providers/_registry.mjs): the entry never became a
 *  scan target, so it is never in failed_boards, whatever its name. */
const UNRESOLVED = /^unknown provider:/;

/**
 * What the receipt says about coverage. These make the source incomplete,
 * never "all caught up":
 *   • a board that failed (failed_boards);
 *   • a board a page cap or fetch error left partly read. A board that
 *     returned every posting without its description (`descriptions-omitted`,
 *     lib/board-truncation.mjs) is complete: Explore lists postings;
 *   • an entry that never became a scan target: an unknown provider (in
 *     `errors`, never in failed_boards), or an entry no provider claims
 *     (`skipped`);
 *   • a board whose requests all failed and that came back empty
 *     (`unverified_zero`). A board that answered with no postings is `empty`;
 *   • a board read only through its own saved keyword queries
 *     (`query_scoped`, e.g. Amazon's base_query): postings outside that slice
 *     never reached Explore's filters. It was read, so it is not unreachable;
 *   • a board read only through a saved location or facet view (scopedViews,
 *     from savedViewScopes), which the receipt does not mark.
 * `unreachable` counts every board that was not read.
 *
 * @param {unknown} receipt
 * @param {{ scopedViews?: string[] }} [opts]
 * @returns {{ companiesScanned: number, unreachable: number, incomplete: boolean }}
 */
export function savedBoardsCoverage(receipt, { scopedViews = [] } = {}) {
  const r = /** @type {any} */ (receipt && typeof receipt === "object" ? receipt : {});
  const count = (key) => (Array.isArray(r[key]) ? r[key].length : 0);
  const scanned = typeof r.scanned === "number" && r.scanned > 0 ? r.scanned : 0;
  const failed = Array.isArray(r.failed_boards) ? r.failed_boards : [];
  const failedNames = new Set(failed.map((b) => b?.company));
  const unresolved = (Array.isArray(r.errors) ? r.errors : []).filter((e) => {
    const text = String(e?.error ?? "");
    if (UNRESOLVED.test(text)) return true;
    // Other errors are fetch failures, already in failed_boards, or a recovered fallback.
    return !failedNames.has(e?.company) && !RECOVERED_BY_FALLBACK.test(text);
  }).length;
  const skipped = typeof r.skipped === "number" && r.skipped > 0 ? r.skipped : 0;
  const partlyRead = Array.isArray(r.partial) ? r.partial.filter((p) => p?.reason !== "descriptions-omitted").length : 0;
  const unreachable = count("failed_boards") + unresolved + skipped + count("unverified_zero");
  return {
    companiesScanned: scanned,
    unreachable,
    incomplete: unreachable > 0 || partlyRead > 0 || count("query_scoped") > 0 || scopedViews.length > 0,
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
