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
//   • zero-key only: scan.mjs runs with --core-only, so a keyed plugin
//     provider (apify runs paid actors) never loads. An explicit `provider:`
//     is kept as the owner chose it: one the core does not have is refused as
//     an unknown provider and counted unreachable, never swapped for a
//     different provider whose read would pass for the board the owner picked.
//
// Plain .mjs so tests/lib/saved-boards.test.mjs can import it without a TS runner.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseScanJsonStdout } from "./scan-json.mjs";
import { stopChildOn } from "./child-stop.mjs";

/**
 * The tracked_companies entries scan.mjs would read: a named mapping that is
 * not turned off. Only a real `false` turns an entry off, as in scan.mjs.
 * Each copy leaves out its own title gate and its local parser (see above).
 * Any other explicit `provider:` stays (see above).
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
    .map(({ title_filter: _ownFilter, filter_on: _ownFields, parser: _localParser, ...entry }) => {
      if (entry.provider === "local-parser") delete entry.provider;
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

/**
 * Can this scan.mjs source run Explore's saved-boards search? web/ updates
 * apart from the core, so each feature the run relies on is probed:
 *   • added_offers: without it every saved board reads as empty;
 *   • '--core-only': an older scan.mjs refuses a flag it does not know;
 *   • posted_ms and a timestamp --posted-after: without them, the rolling
 *     "Posted within" cutoff cannot be held on the saved boards;
 *   • '--dated-only': without it an undated posting can claim a company+role
 *     key before Explore drops it, hiding a dated posting with the same key;
 *   • '--list-offers': the receipt lists added_offers only when asked.
 *
 * @param {string} src The text of the local scan.mjs.
 * @returns {boolean}
 */
export function scannerSourceListsOffers(src) {
  return typeof src === "string" && src.includes("added_offers") && src.includes("'--core-only'") && src.includes("posted_ms:") && src.includes("isValidIsoTimestamp") && src.includes("'--dated-only'") && src.includes("'--list-offers'");
}

/** Explore's ephemeral portals file: career-ops-explore-<owner>-<pid>-<uuid>.yml. */
// A complete UUID after the pid: a legacy career-ops-explore-<uuid>.yml can
// never read as an owner and a pid.
const EXPLORE_TEMP = /^career-ops-explore-([0-9a-f]{8})-(\d+)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.yml$/i;

/**
 * The pid namespace this process's pids are numbered in, as 8 hex characters:
 * the host name plus, on Linux, the pid namespace's inode. Web processes in
 * different containers that share a temp folder get different markers, so
 * neither judges the other's pids, which mean nothing across that boundary.
 * The same marker scan-ats-full.mjs puts on its Workable staging files.
 */
export function processOwner() {
  let ns = "";
  try {
    ns = fs.readlinkSync("/proc/self/ns/pid");
  } catch {
    /* not Linux */
  }
  return ownerMarker(os.hostname(), ns);
}

/** The marker for a host name and a pid namespace link ("" off Linux). */
export function ownerMarker(hostname, ns) {
  return createHash("sha256").update(`${hostname}\0${ns}`).digest("hex").slice(0, 8);
}

/** The name writeTempPortals gives a file, owned by this process. */
export function exploreTempName(uuid, pid = process.pid, owner = processOwner()) {
  return `career-ops-explore-${owner}-${pid}-${uuid}.yml`;
}

/**
 * Remove the Explore temp files of web processes that are gone. A crash or a
 * kill between writeTempPortals and its cleanup leaves the file, which with
 * saved boards holds the user's portals.yml entries, and the next search
 * writes under a new name. Only a file whose owner marker is this process's
 * pid namespace (processOwner()) and whose pid is gone is removed: a file
 * whose process still runs is that search's live copy, and a file from
 * another namespace, or a name without an owner, cannot be judged here and is
 * left alone. A symlinked folder is never cleaned through.
 *
 * @param {string} dir os.tmpdir()
 * @param {(pid: number) => boolean} [isAlive]
 * @param {string} [owner]
 */
export function reapAbandonedExploreFiles(dir, isAlive = processIsAlive, owner = processOwner()) {
  try {
    if (fs.lstatSync(dir).isSymbolicLink()) return;
  } catch {
    return;
  }
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const m = EXPLORE_TEMP.exec(name);
    if (!m || m[1].toLowerCase() !== owner) continue;
    const pid = Number(m[2]);
    if (!Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid || isAlive(pid)) continue;
    try {
      fs.unlinkSync(path.join(/* turbopackIgnore: true */ dir, name));
    } catch {
      /* already gone */
    }
  }
}

function processIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // Only ESRCH proves the process is gone. Anything else (EPERM: it runs
    // as someone else; an invalid pid) keeps the file: cleanup fails closed.
    return /** @type {any} */ (err)?.code !== "ESRCH";
  }
}

/** scan.mjs flags for the run. --dry-run is never optional, and --core-only
 *  keeps every enabled provider plugin from loading in the child. With
 *  cutoffMs, --posted-after carries the exact rolling cutoff in place of
 *  --since, so scan.mjs applies it before its company+role dedupe (an older
 *  posting outside the window can never suppress a newer one inside it), and
 *  no whole-day bound the child computes later, past a midnight, can narrow it. */
export function savedBoardsArgs(sinceDays, cutoffMs) {
  // --dated-only: Explore lists dated postings only, and dropping the others
  // before the dedupe keeps one from hiding a dated posting with its key.
  // --list-offers: the receipt carries added_offers, the rows Explore lists.
  const base = ["--dry-run", "--json", "--quiet", "--core-only", "--dated-only", "--list-offers"];
  if (Number.isFinite(cutoffMs)) return [...base, "--posted-after", new Date(/** @type {number} */ (cutoffMs)).toISOString()];
  return [...base, "--since", String(savedBoardsSinceDays(sinceDays))];
}

/** The "Posted within" window in whole days (7 when unset), as --since takes it
 *  and as the rolling cutoff in offersFromReceipt uses it. */
export function savedBoardsSinceDays(sinceDays) {
  return Number.isFinite(sinceDays) && sinceDays > 0 ? Math.max(1, Math.round(sinceDays)) : 7;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The receipt's added_offers as Explore offers. A row without a company, a
 * title or an http(s) URL is left out, and so is one posted before cutoffMs.
 * scan.mjs's --since cutoff is midnight UTC of the first day; Explore's ATS
 * path cuts at exactly now − N days, so the same rolling cutoff is applied here
 * to the exact time (posted_ms) before it is reduced to a calendar day.
 *
 * @param {unknown} receipt Parsed scan.mjs --json receipt.
 * @param {{ cutoffMs?: number }} [opts]
 */
export function offersFromReceipt(receipt, { cutoffMs } = {}) {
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
    if (cutoffMs !== undefined && Number.isFinite(row.posted_ms) && row.posted_ms < cutoffMs) continue;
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

/**
 * The offers Explore's "Posted within" window can vouch for. scan.mjs's
 * --since lets an undated posting through (it never penalizes missing data),
 * but the ATS path drops one, so a recent search never lists a posting with no
 * evidence that it is recent. The dropped count feeds the summary's
 * postingsDroppedNoDate, which Explore already explains.
 *
 * @template {{ postedAt: string }} T
 * @param {T[]} offers offersFromReceipt output.
 * @returns {{ offers: T[], droppedNoDate: number }}
 */
export function datedOffers(offers) {
  const dated = offers.filter((o) => ISO_DAY.test(o.postedAt));
  return { offers: dated, droppedNoDate: offers.length - dated.length };
}

/** The undated postings scan.mjs --dated-only dropped before its dedupe
 *  (the receipt's filtered_undated), 0 when absent. */
export function receiptUndatedCount(receipt) {
  const n = receipt && typeof receipt === "object" ? /** @type {any} */ (receipt).filtered_undated : undefined;
  return Number.isInteger(n) && n > 0 ? n : 0;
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
 *     never reached Explore's filters. It was read, so it is not unreachable.
 * A location or facet filter a board keeps in its own provider block (Amazon's
 * loc_query, WTTJ's filters, …) is applied upstream and has no receipt marker;
 * Explore says the saved boards were read as saved instead (explorer-view.tsx).
 * `unreachable` counts every board that was not read.
 *
 * @param {unknown} receipt
 * @returns {{ companiesScanned: number, unreachable: number, incomplete: boolean }}
 */
export function savedBoardsCoverage(receipt) {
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
    incomplete: unreachable > 0 || partlyRead > 0 || count("query_scoped") > 0,
  };
}

/**
 * Fold the saved-boards result into the ATS run's summary event, so the UI
 * still gets the single summary it reads (a second one would overwrite it).
 *
 * @param {Record<string, any> | null} atsSummary The ATS summary, or null when the ATS run sent none.
 * @param {{ coverage: ReturnType<typeof savedBoardsCoverage> | null, matches: number, sourceId: string, droppedNoDate?: number }} saved
 *   coverage is null when the saved-boards run returned no receipt. matches is
 *   the count of unique offers both sources returned, so an ATS offer kept
 *   from a child that sent no summary is still counted.
 */
export function mergeSavedBoardsSummary(atsSummary, { coverage, matches, sourceId, droppedNoDate = 0 }) {
  const base = atsSummary ?? { kind: "summary", companiesScanned: 0, unreachable: 0, matches: 0 };
  const incomplete = [...(Array.isArray(base.incomplete) ? base.incomplete : [])];
  if (!coverage || coverage.incomplete) incomplete.push(sourceId);
  return {
    ...base,
    kind: "summary",
    companiesScanned: (base.companiesScanned || 0) + (coverage?.companiesScanned ?? 0),
    unreachable: (base.unreachable || 0) + (coverage?.unreachable ?? 0),
    matches,
    ...(droppedNoDate > 0 ? { postingsDroppedNoDate: (base.postingsDroppedNoDate || 0) + droppedNoDate } : {}),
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
    let settled = false;
    // Deadline and abort share one idempotent stop (child-stop.mjs): SIGTERM,
    // then SIGKILL after a grace period, every timer cleared on settlement.
    const guard = stopChildOn(child, { timeoutMs, signal });
    const settle = (result) => {
      if (settled) return;
      settled = true;
      guard.dispose();
      resolve(result);
    };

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
      settle({ receipt: null, timedOut: guard.timedOut(), failed: e instanceof Error ? e.message : "scanner failed to start" });
    });
    child.on("close", () => {
      const parsed = parseScanJsonStdout(out);
      const receipt = parsed && parsed.version === "careerops.scan.receipt@1" ? parsed : null;
      settle({ receipt, timedOut: guard.timedOut() });
    });
  });
}
