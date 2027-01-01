import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { hasYamlContent, loadYaml } from "@/lib/core/yaml-document.mjs";
import { atomicWrite, resolveUserFileWriteTarget } from "@/lib/core/safe-write";
import { resolveDataRoot } from "@/lib/core/data-root.mjs";
import { getProfilePath } from "@/lib/core/profile-path.mjs";
import { portalsConfigPath as resolvePortalsPath } from "@/lib/portals-config.mjs";
import { readTrackerFile, resolveTrackerPath, trackerLinkDirs } from "@/lib/core/tracker-files.mjs";
import { cachedFileValue } from "@/lib/stat-file-cache.mjs";
import { resolveCodeRoot, resolveRootScript } from "@/lib/core/code-root.mjs";
import { resolveEvalModeFiles } from "@/lib/core/eval-mode-files.mjs";
import { carriesSampleEmail } from "@/lib/sample-profile.mjs";
import { classifyTracker, parseApplications } from "@/lib/tracker-table.mjs";
import { referencedByAnother, reportReferenceCounts } from "@/lib/report-references.mjs";
import { awaitingAge, agesByUrl, staleAfterDays, DEFAULT_STALE_AFTER_DAYS } from "@/lib/home/awaiting-age.mjs";
import { parseStatusLog } from "@/lib/pipeline-sankey.mjs";
import { appliedDatesByRow, lastStatusChangeByRow } from "@/lib/application-dates.mjs";
// Pipeline rows are parsed in a plain .mjs for the same reason as
// tracker-table.mjs: so `node --test` can exercise the real parser.
import { parseInbox, splitLines } from "@/lib/pipeline-table.mjs";
import { reconcileInbox, reportPostingUrls } from "@/lib/inbox-pending.mjs";
import { reportShift } from "@/lib/report-shift.mjs";
import { profileAuthorizedRegions, profileTargetSeniority } from "@/lib/profile-keywords.mjs";
import type { Seniority } from "@/lib/inbox";
// One definition of the `{n}-RESERVED.md` convention, shared with
// run-cli-support.mjs — see report-files.mjs for why it lives there.
import { isReservedReportFile } from "@/lib/report-files.mjs";
import { applyPostingUrl, firstMarkdownLinkTarget, postingHref, resolvePostingUrl, soleMarkdownLinkTarget } from "@/lib/posting-url.mjs";
import { COMMUTE_FILE, parseCommuteTsv, type CommuteIndex } from "@/lib/pipeline-commute.mjs";
import { resolvePdfIndexPath } from "@/lib/core/pdf-index";
// Pure parser, no I/O — shared with the apply flow's CV resolver so the two
// don't drift into two different definitions of "which report does this
// index row belong to" (#2599, #2008 review).
import { pdfIndexEntriesByReport, readyReportNumbers } from "@/lib/apply/cv-selection.mjs";
// The managed-block markers and the profile read live together in one plain
// module, so rememberFact() (the block's only WRITER) and readMemory() (its
// reader) cannot drift apart, and so the read rule is testable from web/tests.
import { NOTES_START, NOTES_END, findNotesBlock, profilePath as profileMemoryPath, readProfileMemory } from "@/lib/profile-memory.mjs";
import { normalizeMemoryFact } from "@/lib/memory-fact.mjs";

/**
 * Resolve the career-ops DATA root — the directory holding the user's files
 * (cv.md, data/, reports/). Same precedence as the core: CAREER_OPS_ROOT →
 * CAREER_OPS_DATA_DIR → `.career-ops-data` marker → `~/career-ops-data` when the
 * checkout is a Claude Code plugin install copy → the checkout itself. For
 * scripts, system modes and templates use resolveCodeRoot() (core/code-root.mjs).
 *
 * Throws UnsafeDataRootError (core/data-root.mjs) when an environment variable or
 * the marker names a folder inside a plugin install copy, as the core does: that
 * folder is deleted on the next plugin update. The error message is one line that
 * names the setting to change; callers that report a bad data root surface it.
 */
export function careerOpsRoot(): string {
  // `process.cwd()` is `<core>/web` for `next dev`/`next start`, so its parent is
  // the core checkout — the same directory `path-resolver.mjs` calls `__dirname`.
  // resolveDataRoot() needs it explicitly because relative env values and marker
  // contents resolve against it; see data-root.mjs for why that base matters.
  //
  // Via resolveCodeRoot(), NOT a hardcoded `..`, so this agrees with rootScript()
  // just below — which already resolves the checkout that way. With
  // CAREER_OPS_CODE_ROOT set and a RELATIVE data root, the two were computing
  // from different bases: the script came from the configured checkout and the
  // data root from the process's parent. Identical when the variable is unset,
  // which is every default install.
  const coreRoot = resolveCodeRoot(process.cwd(), process.env);
  return resolveDataRoot(
    coreRoot,
    (p) => {
      try {
        return fs.readFileSync(p, "utf8");
      } catch {
        return null; // absent, unreadable, or a directory — all mean "no marker"
      }
    },
    process.env,
    path.resolve,
    path.join,
    { homedir: os.homedir, realpath: fs.realpathSync, platform: process.platform },
  );
}

/**
 * Absolute path to a core root script (e.g. doctor, verify-portals). The `.mjs`
 * is assembled here from the bare name so the literal never appears as a direct
 * `execFile`/`spawn` argument — Next's bundler statically traces such literals
 * as module imports and fails the production build otherwise.
 *
 * Scripts live in the engine checkout — never in the data root. Under the #524
 * split layout (CAREER_OPS_ROOT pointing at a data-only directory) the data
 * root has no `.mjs` files, so resolving here made every script-driven endpoint
 * (Explore discovery, doctor, portals verify, followups, run) report the
 * checkout as missing. CAREER_OPS_CODE_ROOT selects the checkout explicitly.
 */
export function rootScript(nameNoExt: string): string {
  // resolveRootScript() already returns the absolute `<checkout>/<name>.mjs`, and
  // its path.join carries the Turbopack ignore: the core checkout is selected at
  // runtime and must not be bundled into the web server output.
  return resolveRootScript(resolveCodeRoot(process.cwd(), process.env), nameNoExt);
}

// Feature-detect the core's `tracker.mjs delete --num` row-delete (#1200) by probing
// the local script source — older checkouts lack it, so the delete UI hides itself.
export function trackerCanDelete(): boolean {
  try {
    const src = fs.readFileSync(rootScript("tracker"), "utf8");
    return src.includes("delete") && src.includes("--num");
  } catch {
    return false;
  }
}

function read(rel: string): string | null {
  try {
    return fs.readFileSync(path.join(careerOpsRoot(), rel), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

export type InboxFit = { score: number; reason: string };
export type InboxJob = { url: string; company: string; role: string; location?: string; compensation?: string; done: boolean; postedAt?: string; postedFromScan?: boolean; rankStamp?: string; needsUser?: boolean; expired?: boolean; note?: string; fit?: InboxFit | null; eligibility?: "ok" | "warn" | null };

/** Parse data/pipeline.md. The row grammar and its labeled-segment handling
 *  live in pipeline-table.mjs — see there for the column rules (#1015, #1017). */
export function readInbox(
  applications: (Pick<Application, "url"> & Partial<Pick<Application, "report">>)[] = readApplications(),
): InboxJob[] {
  const file = path.join(careerOpsRoot(), "data", "pipeline.md");
  // A missing pipeline.md is null here. Any other read error throws, so an
  // unreadable inbox does not show up as an empty one (web/AGENTS.md).
  const jobs = cachedFileValue(file, "inbox", (text) => parseInbox(text));
  if (!jobs) return [];
  // Copy each cached row before reconcile. reconcileInbox passes unmatched
  // jobs through as-is, so a caller editing one would edit the cache.
  const root = careerOpsRoot();
  const reportUrls = linkedReportUrlReader(root);
  return reconcileInbox(
    jobs.map((job) => ({ ...job })),
    applications.map((app) => ({ url: app.url, reportUrls: reportUrls(app) })),
  );
}

const warnedReports = new Set<string>();

/** Reads the posting URLs in the report a tracker row links to. Sole link
 *  only, as readLinkedReport: with two, which was evaluated is a guess.
 *  readInbox runs on several pages over every tracker row, so the link folders
 *  are resolved once and each report is cached: an unchanged one costs a stat.
 *  Containment is checked before the file is read, as readLinkedReport does:
 *  a link that resolves outside the project is never opened. A missing report
 *  adds no URL.
 *  So does one that cannot be read, with a warning: its posting stays in the
 *  inbox, and one bad file does not take the list down. */
function linkedReportUrlReader(root: string): (app: { report?: string }) => string[] {
  const read = linkedReportValueReader(root, "readInbox", "report-posting-urls", reportPostingUrls);
  return (app) => read(app) ?? [];
}

/** The shift each tracker row's own linked report records (#8281), or null.
 *  Read and cached per report as the posting URLs are, but from the link the
 *  report page opens, so the row shows the shift that page shows. */
export function linkedShiftReader(): (app: { report?: string }) => ReturnType<typeof reportShift> {
  return linkedReportValueReader(careerOpsRoot(), "pipeline", "report-shift", reportShift, firstMarkdownLinkTarget, true);
}

/** One cached value per linked report; the reading rules are on
 *  linkedReportUrlReader. `caller` names the reader in the warning. */
function linkedReportValueReader<V>(root: string, caller: string, kind: string, parse: (markdown: string) => V, readTarget = soleMarkdownLinkTarget, stopOnReadError = false): (app: { report?: string }) => V | null {
  const dirs = [...trackerLinkDirs(root), root];
  return (app) => {
    for (const file of linkedReportPaths(app, root, readTarget, dirs)) {
      try {
        // containedRealpath's check, inline as in readLinkedReport: only a
        // missing report is "not found"; any other resolution failure (EACCES,
        // ELOOP) reaches the warning below.
        let real: string;
        try {
          real = fs.realpathSync(file);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
          throw err;
        }
        if (!real.startsWith(fs.realpathSync(root) + path.sep)) continue;
        const value = cachedFileValue(file, kind, parse);
        // The first report read answers, as readLinkedReport does.
        return value;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        // Keyed by the row's link: a symlinked folder gives one report two paths.
        if (code === "ENOTDIR") continue;
        if (!warnedReports.has(`${root}\0${app.report}`)) {
          warnedReports.add(`${root}\0${app.report}`);
          console.warn(`${caller}: report ${path.relative(root, file)} could not be read (${code})`);
        }
        // The report page stops here too. ENOENT: gone between resolve and read.
        if (stopOnReadError && code !== "ENOENT") return null;
      }
    }
    return null;
  };
}

/**
 * Read data/scan-history.tsv → Map<url, first_seen(YYYY-MM-DD)>. The scanner
 * already stamps every discovered posting with the date it was first seen
 * (col 2), so we derive the inbox's freshness signal here WITHOUT touching the
 * core (see the inbox-triage build: freshness = option A, no scanner change).
 * Tolerant by construction: no file → empty map (freshness facet just hides);
 * a malformed row is skipped, never thrown (missing ≠ corrupt).
 */
export function readScanDates(): Map<string, string> {
  const file = path.join(careerOpsRoot(), "data", "scan-history.tsv");
  // Missing file: null, so an empty map. Other read errors throw.
  const dates = cachedFileValue(file, "scan-dates", (tsv) => {
    const parsed = new Map<string, string>();
    const lines = splitLines(tsv);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line || (i === 0 && line.startsWith("url\t"))) continue;
      const tab = line.indexOf("\t");
      if (tab < 1) continue;
      const url = line.slice(0, tab);
      const firstSeen = line.slice(tab + 1).split("\t")[0]?.trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(firstSeen) && !parsed.has(url)) parsed.set(url, firstSeen);
    }
    return parsed;
  });
  // Copy so a caller that mutates the Map cannot poison the cache.
  return dates ? new Map(dates) : new Map();
}

/** Raw scan-history lines, reused until the file's mtime or size changes.
 *  null when the file is absent. Other read errors throw, so a caller can
 *  tell a missing history from a broken one. */
export function readScanHistoryLines(): string[] | null {
  const file = path.join(careerOpsRoot(), "data", "scan-history.tsv");
  return cachedFileValue(file, "scan-lines", (text) => text.split("\n"));
}

/** data/pipeline.md text, reused until the file's mtime or size changes.
 *  null when the file is absent (nothing was triaged here yet). Other read
 *  errors throw, so a broken pipeline cannot read as "no processed rows". */
export function readPipelineText(): string | null {
  const file = path.join(careerOpsRoot(), "data", "pipeline.md");
  return cachedFileValue(file, "pipeline-text", (text) => text);
}

/** The commute plugin's data/commute.tsv, parsed (pipeline-commute.mjs).
 *  null when the file is absent: no plugin, so no column and no filter. Other
 *  read errors throw, so the caller can report a broken file. Reused until the
 *  file's mtime or size changes; callers must not mutate it. */
export function readCommuteIndex(): CommuteIndex | null {
  return cachedFileValue(path.join(careerOpsRoot(), COMMUTE_FILE), "commute", parseCommuteTsv);
}

type CloseDateModule = {
  closeDatesByUrl: (text: string) => Map<string, string>;
  closeDateForUrl: (index: Map<string, string>, url: string) => string;
};

let closeDateModule: CloseDateModule | null = null;

async function loadCloseDateModule(): Promise<CloseDateModule | null> {
  if (closeDateModule) return closeDateModule;
  const file = path.join(
    /* turbopackIgnore: true */ resolveCodeRoot(process.cwd(), process.env),
    "lib",
    "posting-close.mjs",
  );
  try {
    const mod = (await import(/* webpackIgnore: true */ pathToFileURL(file).href)) as Partial<CloseDateModule>;
    if (typeof mod.closeDatesByUrl !== "function" || typeof mod.closeDateForUrl !== "function") return null;
    closeDateModule = mod as CloseDateModule;
    return closeDateModule;
  } catch {
    return null;
  }
}

/** Join scan-history `closes_at` onto tracker rows by posting URL.
 *  Exact URL first, then the URL with the query string removed. A missing
 *  file or module leaves the rows unchanged. Any other read error is thrown.
 *  Success is cached. A failed import is not. */
export async function withCloseDates(applications: Application[]): Promise<Application[]> {
  const mod = await loadCloseDateModule();
  if (!mod) return applications;
  // Parsed once per scan-history version: the file can run to hundreds of MB,
  // and re-parsing it on every request made each page load take seconds.
  const file = path.join(careerOpsRoot(), "data", "scan-history.tsv");
  const index = cachedFileValue(file, "close-dates", (text) => (text ? mod.closeDatesByUrl(text) : null));
  if (!index) return applications;
  return applications.map((app) => {
    const href = postingHref(app.url);
    if (!href) return app;
    const day = mod.closeDateForUrl(index, href);
    return day ? { ...app, closesAt: day } : app;
  });
}

type AppliedDateModule = {
  statusLogAppliedDates: (text: string) => Map<number, string>;
  statusLogLastChanges: (text: string) => Map<number, string>;
  resolveAppliedDate: (app: Application, statusLogDate: string | null) => { appliedDate: string | null; appDateSource: string };
};

let appliedDateModule: AppliedDateModule | null = null;

async function loadAppliedDateModule(): Promise<AppliedDateModule | null> {
  if (appliedDateModule) return appliedDateModule;
  const file = path.join(
    /* turbopackIgnore: true */ resolveCodeRoot(process.cwd(), process.env),
    "followup-cadence.mjs",
  );
  try {
    const mod = (await import(/* webpackIgnore: true */ pathToFileURL(file).href)) as Partial<AppliedDateModule>;
    if (typeof mod.statusLogAppliedDates !== "function" || typeof mod.statusLogLastChanges !== "function" || typeof mod.resolveAppliedDate !== "function") return null;
    appliedDateModule = mod as AppliedDateModule;
    return appliedDateModule;
  } catch {
    return null;
  }
}

/** Join each row's application date, kept apart from its evaluation date
 *  (`date`). Read by the core's own rules, the ones the follow-up report uses:
 *  see application-dates.mjs. A row with no recorded application gets "". A
 *  missing core module leaves the rows unchanged, so the column shows "—".
 *  Success is cached. A failed import is not. */
export async function withAppliedDates(applications: Application[]): Promise<Application[]> {
  const mod = await loadAppliedDateModule();
  const log = readApplicationStatusLog();
  if (!mod) return applications;
  const dates = appliedDatesByRow(applications, log, mod);
  const changed = lastStatusChangeByRow(applications, log, mod);
  return applications.map((app) => ({ ...app, appliedDate: dates.get(app.n) ?? "", lastStatusChange: changed.get(app.n) ?? "" }));
}

type PostingFactsModule = {
  postingFactsIndex: (scanHistory: string, livenessLog: string, options?: { aggregators?: unknown; relisting?: boolean }) => Map<string, unknown>;
  loadAggregatorCompanies: (portalsPath: string, options?: { strict?: boolean }) => unknown;
  postingFactsForUrl: (index: Map<string, unknown>, url: string) => unknown;
};

let postingFactsModule: PostingFactsModule | null = null;

async function loadPostingFactsModule(): Promise<PostingFactsModule | null> {
  if (postingFactsModule) return postingFactsModule;
  const file = path.join(
    /* turbopackIgnore: true */ resolveCodeRoot(process.cwd(), process.env),
    "lib",
    "posting-facts.mjs",
  );
  try {
    const mod = (await import(/* webpackIgnore: true */ pathToFileURL(file).href)) as Partial<PostingFactsModule>;
    if (typeof mod.postingFactsIndex !== "function" || typeof mod.postingFactsForUrl !== "function" || typeof mod.loadAggregatorCompanies !== "function") return null;
    postingFactsModule = mod as PostingFactsModule;
    return postingFactsModule;
  } catch {
    return null;
  }
}

/** Aggregator flags from portals.yml. A file that is there but broken leaves
 *  them unknown, so the new-URL relisting marks are skipped rather than put on
 *  aggregator listings. The Today page reports the broken file itself, see
 *  readStaleThreshold. */
function relistingOptions(mod: PostingFactsModule, portals: string): { aggregators?: unknown; relisting?: boolean } {
  try {
    return { aggregators: mod.loadAggregatorCompanies(portals, { strict: true }) };
  } catch (error) {
    console.warn(`[posting-facts] portals.yml unusable, relisting marks skipped: ${(error as Error).message}`);
    return { relisting: false };
  }
}

/** Posting-facts index over scan-history.tsv and liveness-checks.tsv, built
 *  once per version of the two files and portals.yml (its aggregator flags).
 *  A missing scan history is not cached:
 *  the index is then built from the liveness log alone, which is small. The
 *  index is shared between requests, so callers only read it. */
function postingFacts(mod: PostingFactsModule): Map<string, unknown> {
  const data = path.join(careerOpsRoot(), "data");
  const liveness = path.join(data, "liveness-checks.tsv");
  const portals = portalsConfigPath();
  const index = cachedFileValue(
    path.join(data, "scan-history.tsv"),
    "posting-facts",
    (text) => mod.postingFactsIndex(text, read("data/liveness-checks.tsv") ?? "", relistingOptions(mod, portals)),
    [liveness, portals],
  );
  return index ?? mod.postingFactsIndex("", read("data/liveness-checks.tsv") ?? "");
}

/** Join the posted and reposted days from scan history onto tracker rows by
 *  posting URL, then the Apply Link, then `fallbackUrl` (the report's URL
 *  field), the first that yields a posting URL. A missing file or module
 *  leaves the rows unchanged. */
export async function withPostingDates(
  applications: Application[],
  fallbackUrl: (app: Application) => string = () => "",
): Promise<Application[]> {
  const mod = await loadPostingFactsModule();
  if (!mod) return applications;
  try {
    fs.statSync(path.join(careerOpsRoot(), "data", "scan-history.tsv"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return applications;
    throw error;
  }
  const index = postingFacts(mod);
  return applications.map((app) => {
    const href = resolvePostingUrl(app.url, app.applyLink) || applyPostingUrl(fallbackUrl(app), "", "");
    const facts = href ? (mod.postingFactsForUrl(index, href) as { postedAt?: string; repostedAt?: string; relisted?: boolean } | null) : null;
    if (!facts) return app;
    return { ...app, postedAt: facts.postedAt || undefined, repostedAt: facts.repostedAt || undefined, relisted: facts.relisted };
  });
}

export type AwaitingAge = ReturnType<typeof awaitingAge>;

export type StaleThreshold = {
  /** Days after which an open or unchecked posting reads "Stale"; 0 means never. */
  days: number;
  /** Why portals.yml could not be used, for the user to fix; null when it was read or is absent. */
  error: string | null;
};

/** Days after which a card reads "Stale": `max_posting_age_days` from
 *  portals.yml, or the default when the file or the key is absent or the
 *  value is not a positive whole number. A missing file is a valid setup and
 *  is not reported. A file that cannot be read or parsed is not the same as a
 *  missing one: the default still applies, so the page renders, and `error`
 *  says what is wrong so the page can show it. */
export function readStaleThreshold(): StaleThreshold {
  let read: StaleThreshold | null;
  try {
    read = cachedFileValue(portalsConfigPath(), "stale-after-days", (text): StaleThreshold => {
      // loadYaml reads a blank or comments-only file as null: not configured
      // yet, which onboarding reports, so it is not an error here.
      let doc: unknown;
      try {
        doc = loadYaml(text);
      } catch {
        return { days: DEFAULT_STALE_AFTER_DAYS, error: "portals.yml contains invalid YAML" };
      }
      if (doc === undefined || doc === null) return { days: DEFAULT_STALE_AFTER_DAYS, error: null };
      if (typeof doc !== "object" || Array.isArray(doc)) {
        return { days: DEFAULT_STALE_AFTER_DAYS, error: "portals.yml must contain a YAML mapping" };
      }
      return { days: staleAfterDays((doc as Record<string, unknown>).max_posting_age_days), error: null };
    });
  } catch (error) {
    // cachedFileValue returns null for ENOENT and rethrows every other failure.
    const code = (error as NodeJS.ErrnoException)?.code;
    return { days: DEFAULT_STALE_AFTER_DAYS, error: `could not read portals.yml${code ? ` (${code})` : ""}` };
  }
  return read ?? { days: DEFAULT_STALE_AFTER_DAYS, error: null };
}

/** Per tracker row: days since the scan first saw the posting, days since the
 *  board's posting date, the last still-open check (conclusive, or uncertain
 *  when no check could tell), and whether the posting is older than
 *  `max_posting_age_days`, keyed by row number. `fallbackUrl` supplies the
 *  posting URL when the tracker cell has none. Reads scan-history.tsv,
 *  liveness-checks.tsv and portals.yml only; never fetches. A missing file or
 *  module leaves every fact unknown ("unchecked"), never guessed. */
export async function readAwaitingAges(
  applications: Application[],
  today: string,
  fallbackUrl: (app: Application) => string = () => "",
  staleAfter: number = readStaleThreshold().days,
): Promise<Record<string, AwaitingAge>> {
  const mod = await loadPostingFactsModule();
  const index = mod ? postingFacts(mod) : null;
  const ages: Record<string, AwaitingAge> = {};
  for (const app of applications) {
    const href = postingHref(app.url) || fallbackUrl(app);
    const facts = mod && index && href ? mod.postingFactsForUrl(index, href) : null;
    ages[app.n] = awaitingAge(facts as Parameters<typeof awaitingAge>[0], today, app.closesAt ?? "", staleAfter);
  }
  return ages;
}

/** Same facts as readAwaitingAges, for raw inbox listings keyed by URL. */
export async function readInboxAges(urls: string[], today: string): Promise<Record<string, AwaitingAge>> {
  const mod = await loadPostingFactsModule();
  const index = mod ? postingFacts(mod) : null;
  return agesByUrl(
    urls,
    (url) => (mod && index ? (mod.postingFactsForUrl(index, url) as Parameters<typeof awaitingAge>[0]) : null),
    today,
    readStaleThreshold().days,
  );
}

export type Application = {
  n: string;
  /** Day the role was evaluated and entered in the tracker. */
  date: string;
  /** Day the application was sent, from the status log or an `applied` note. "" when none is recorded. Absent until `withAppliedDates()` runs. */
  appliedDate?: string;
  /** Day the status last moved, from the status log. "" when the log has no entry. Absent until `withAppliedDates()` runs. */
  lastStatusChange?: string;
  company: string;
  /** Intermediary channel (#1596): agency/recruiter firm, "—" for direct, "" when the tracker has no Via column. */
  via: string;
  role: string;
  /** Tracker's `Location` column — recognized by the alias table; "" when the tracker has no such column. */
  location: string;
  score: string;
  status: string;
  pdf: string;
  report: string;
  /** Tracker's `Apply Link` column — usually a markdown link to the original ad; "" when the column is absent. */
  applyLink: string;
  /** Tracker's `Follow-up` column — a date or "—"; "" when the column is absent. */
  followUp: string;
  notes: string;
  /** Tracker's `URL` column. A raw URL or a markdown link. "" when the column is absent. */
  url: string;
  /** Calendar day the posting closes, from scan history. Absent when that file has no day for this URL. */
  closesAt?: string;
  /** Board posting date from scan history (YYYY-MM-DD). Absent when the scan has none. */
  postedAt?: string;
  /** Newest relisting day from scan history, see lib/posting-facts.mjs. Absent when never relisted. */
  repostedAt?: string;
  /** The role was listed again under this row's newer URL (detect-reposts.mjs). */
  relisted?: boolean;
};

/**
 * Parse data/applications.md — the tracker table (source of truth).
 * The header-aware parsing lives in tracker-table.mjs, which resolves headers
 * through the SAME alias table the Node tooling uses (tracker-aliases.json,
 * exported by tracker-parse.mjs as HEADER_ALIASES) — one shared source, no
 * web-side mirror to drift (#954, PR #1598 review). A data-only root falls back
 * to the running system checkout for that system-layer alias table.
 */
export function readApplications(): Application[] {
  const root = careerOpsRoot();
  const file = resolveTrackerPath(root);
  const codeRoot = resolveCodeRoot(process.cwd(), process.env);
  // Parsed rows follow tracker-aliases.json as well as the tracker. A header
  // rename in that file must not keep serving the old columns.
  const aliasFiles = [...new Set([
    path.resolve(root, "tracker-aliases.json"),
    path.resolve(codeRoot, "tracker-aliases.json"),
  ])];
  const rows = cachedFileValue(file, "applications", (md) =>
    parseApplications(md, root, codeRoot) as unknown as Application[],
    aliasFiles,
  );
  // A new array of new row objects each call. The cache keeps the parsed rows;
  // a caller that pushes, splices or edits a field cannot poison the next read,
  // and each request gets its own list identity for React. Row fields are
  // strings, so a shallow copy is enough.
  return rows ? rows.map((row) => ({ ...row })) : [];
}

export type TrackerShape = "missing" | "empty" | "malformed" | "rows";

/** Same file readApplications uses. Missing, empty, and damaged stay distinct
 *  so the pipeline does not tell every zero-row case to clear the search. */
export function readTrackerShape(): TrackerShape {
  const md = readTrackerFile(careerOpsRoot());
  return classifyTracker(md, careerOpsRoot(), resolveCodeRoot(process.cwd(), process.env));
}

export type StatusLogRow = {
  num: number;
  date: string;
  from: string;
  to: string;
  source: string;
  note: string;
};

/** Append-only transitions beside the active tracker. A missing log is
 *  normal (no status change recorded yet) and yields []. Any other read failure
 *  is rethrown: an unreadable log must not pass for an empty one, which would
 *  silently drop recorded interview paths from the Sankey (web/AGENTS.md: a
 *  missing file is not a malformed file). */
export function readStatusLog(): StatusLogRow[] {
  return parseStatusLog(readApplicationStatusLog() ?? "");
}

/** Ledger sibling of the same tracker readApplications consumes. */
export function readApplicationStatusLog(): string | null {
  return readTrackerFile(careerOpsRoot(), "status-log.tsv");
}

/** Resolve the report-number cell in data/pdf-index.tsv for a given report id.
 *  Digits-only, full-string match — parseInt alone would let "12abc" resolve to
 *  report 12, matching the wrong index row. Returns null for anything malformed,
 *  so callers never have to re-validate. */
function pdfIndexTarget(n: string): number | null {
  const trimmed = n.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  return Number.parseInt(trimmed, 10);
}

export async function pdfReadyForReport(n: string): Promise<boolean> {
  return (await pdfPathForReport(n)) !== null;
}

export type PdfPathForReportResult =
  | { status: "found"; path: string; html: string | null }
  | { status: "not-found" }
  | { status: "invalid" }
  | { status: "rejected"; html: string | null };

/** The exact PDF path indexed for this report number, or null if none exists
 *  (malformed id, no index row, the indexed file is missing on disk, or the
 *  index resolved outside the workspace). Lets the viewer route serve the
 *  SPECIFIC report's PDF instead of guessing the newest file for the company —
 *  two applications at the same company have two different tailored CVs.
 *
 *  The manifest path comes from the core's resolvePdfIndexPath (ACL, honors
 *  CAREER_OPS_PDF_INDEX) rather than a hardcoded "data/pdf-index.tsv" literal
 *  — the exact class of bug that #2471 fixed in the core, once, for every
 *  reader. The parsing itself is pdfIndexEntriesByReport, a pure function
 *  shared with the apply flow's own CV resolver (cv-selection.mjs) so there
 *  is one definition of "which row matches this report", not two. */
export async function pdfPathStatusForReport(n: string, kind: "cv" | "cover" = "cv"): Promise<PdfPathForReportResult> {
  const target = pdfIndexTarget(n);
  if (target === null) return { status: "invalid" };
  const entries = await indexedPdfEntries(kind);
  if (!entries) return { status: "not-found" };
  const entry = entries.get(target);
  if (!entry) return { status: "not-found" };
  const root = careerOpsRoot();
  const outputDir = path.resolve(root, "output");
  // Studio can still open the recorded HTML when the PDF is unavailable.
  const html = entry.html ? containedOutputFile(root, outputDir, entry.html) : null;
  if (!entry.path) return { status: "rejected", html };
  const abs = containedOutputFile(root, outputDir, entry.path);
  if (!abs) return { status: "rejected", html };
  return { status: "found", path: abs, html };
}

/** The members of `reports` whose indexed CV PDF exists under output/ right
 *  now, i.e. every n in `reports` for which pdfPathStatusForReport(n) is
 *  "found". The pipeline list needs this for every tracker row: asking
 *  pdfPathStatusForReport once per row re-resolved the data root and re-read
 *  the manifest once per row, which took 8 s on a 5,000-row tracker (#6974).
 *  Here the manifest is read once, and only rows for the asked-about reports
 *  are stat'ed: manifest rows for reports no longer in the tracker cost
 *  nothing, and an empty tracker checks no files at all. */
export async function pdfReadyReportNumbers(reports: ReadonlySet<number>): Promise<Set<number>> {
  if (reports.size === 0) return new Set();
  const entries = await indexedPdfEntries("cv");
  if (!entries) return new Set();
  const root = careerOpsRoot();
  const outputDir = path.resolve(root, "output");
  return readyReportNumbers(entries, reports, (rel: string) => containedOutputFile(root, outputDir, rel) !== null);
}

/** Parsed manifest, report number -> first entry of that kind. Reused until
 *  the manifest's mtime or size changes; the entries are only read, never
 *  mutated, so callers share the cached Map. null when there is no manifest
 *  or it cannot be read (same answer the per-call read gave: "not found"). */
async function indexedPdfEntries(kind: "cv" | "cover"): Promise<Map<number, { path: string | null; html: string | null }> | null> {
  const indexPath = await resolvePdfIndexPath();
  if (!indexPath) return null;
  try {
    return cachedFileValue(indexPath, `pdf-index-${kind}`, (tsv) => pdfIndexEntriesByReport(tsv, kind));
  } catch {
    return null;
  }
}

/** Absolute path of a manifest-relative file, or null unless it is a regular
 *  file contained in output/.
 *
 *  The manifest is a user-layer file (generate-pdf.mjs writes it, but nothing
 *  stops a hand edit) turned into a filesystem read that the viewer route then
 *  serves — the path must be contained BY CONSTRUCTION, not by trusting the
 *  writer. Rows are written relative to the WORKSPACE root (careerOpsRoot()),
 *  not to the manifest's own data/ directory — same base the pre-ACL version
 *  of this lookup used — and must stay under the project's output/ tree.
 *  The realpath check is scoped to outputDir, not the broader root: the
 *  lexical startsWith check only rejects an unresolved path outside output/,
 *  but a symlink PLACED under output/ can still resolve to somewhere else
 *  inside root (e.g. reports/) and pass a root-scoped realpath check. */
function containedOutputFile(root: string, outputDir: string, rel: string): string | null {
  const abs = path.resolve(root, rel);
  if (!abs.startsWith(outputDir + path.sep)) return null;
  return isRegularContainedFile(abs, outputDir) ? abs : null;
}

export async function pdfPathForReport(n: string): Promise<string | null> {
  const result = await pdfPathStatusForReport(n);
  return result.status === "found" ? result.path : null;
}

/**
 * Server-side lifecycle of the user's setup — mirrors the prerequisite list that
 * doctor.mjs uses (cv.md, config/profile.yml, modes/_profile.md, portals.yml), by
 * plain file-stat (no subprocess). Drives the home branch: first-run (no CV) →
 * the CV takeover; in-between (CV but no profile) → gentle nudges; established.
 */
export type LifecyclePhase = "first-run" | "in-between" | "established";
/** Absolute portals.yml path: CAREER_OPS_PORTALS when set, else <root>/portals.yml. */
export function portalsConfigPath(root = careerOpsRoot(), env: NodeJS.ProcessEnv = process.env): string {
  return resolvePortalsPath(root, env);
}
/**
 * Server-side lifecycle, mirroring the core doctor.mjs prerequisite list with the
 * same missing-file and empty-YAML checks. The 4 user-layer prereqs: cv.md, config/profile.yml,
 * modes/_profile.md, portals.yml (or CAREER_OPS_PORTALS).
 *   - first-run  → a TRULY empty install (no cv AND no data): the CV takeover.
 *     CRITICAL back-compat (maintainer): NEVER force onboarding on a user who
 *     already has data (a full pipeline/tracker with no cv.md is valid).
 *   - in-between → has cv/data but setup incomplete: dashboard + the nudge banner.
 *   - established → all 4 prereqs present and both YAML files contain settings.
 */
export function doctorState(snapshot?: Pick<PipelineSummary, "applications" | "inbox">): {
  phase: LifecyclePhase;
  onboardingNeeded: boolean;
  missing: string[];
  /** config/profile.yml still carries the example's sample email (doctor's reason). */
  sampleProfile: boolean;
  hasCv: boolean;
  hasData: boolean;
} {
  const root = careerOpsRoot();
  // Keep this list shaped like doctor.mjs USER_LAYER_PREREQS so the #2369
  // freeze in test-all.mjs can grep the paths. portals.yml alone resolves
  // through portalsConfigPath (CAREER_OPS_PORTALS when set).
  const prereqs = [
    ["cv.md", "cv.md"],
    ["config/profile.yml", "config/profile.yml"],
    ["modes/_profile.md", "modes/_profile.md"],
    ["portals.yml", "portals.yml"],
  ];
  const missing: string[] = [];
  let emptyYaml = false;
  let sampleProfile = false;
  for (const [rel, label] of prereqs) {
    let file: string;
    try {
      if (rel === "portals.yml") file = portalsConfigPath(root);
      else if (rel === "config/profile.yml") file = getProfilePath(root);
      else file = path.join(root, rel);
    } catch {
      missing.push(label);
      continue;
    }
    if (!fs.existsSync(file)) {
      missing.push(label);
      continue;
    }
    if (rel === "config/profile.yml" || rel === "portals.yml") {
      try {
        // Malformed or unreadable files are diagnosed elsewhere and must not
        // be offered for replacement.
        const source = fs.readFileSync(file, "utf8");
        const hasContent = hasYamlContent(source);
        const value = loadYaml(source);
        emptyYaml ||= value == null || (Object.prototype.toString.call(value) === "[object Object]" && Object.keys(value as object).length === 0);
        // Mirror doctor's sample-profile check: still the example's email.
        if (rel === "config/profile.yml" && hasContent) {
          const example = path.join(resolveCodeRoot(process.cwd(), process.env), "config", "profile.example.yml");
          if (fs.existsSync(example)) sampleProfile = carriesSampleEmail(source, fs.readFileSync(example, "utf8"));
        }
      } catch {
        // Match doctor.mjs when a file exists but cannot be read.
      }
    }
  }
  const hasCv = !missing.includes("cv.md");
  // Home already reads these files. Reuse that snapshot so its setup check
  // neither parses the tracker twice nor disagrees with the rendered queue.
  const hasData = (snapshot?.applications ?? readApplications()).length > 0 ||
    (snapshot?.inbox ?? readInbox()).some((j) => !j.done);
  const onboardingNeeded = missing.length > 0 || emptyYaml || sampleProfile;
  const phase: LifecyclePhase = !hasCv && !hasData ? "first-run" : onboardingNeeded ? "in-between" : "established";
  return { phase, onboardingNeeded, missing, sampleProfile, hasCv, hasData };
}

export type PipelineSummary = {
  root: string;
  rootExists: boolean;
  inbox: InboxJob[];
  applications: Application[];
};

export function pipelineSummary(): PipelineSummary {
  const root = careerOpsRoot();
  const scanDates = readScanDates();
  const applications = readApplications();
  return {
    root,
    rootExists: fs.existsSync(root),
    // join the freshness date (first_seen) onto each raw posting — the inbox's
    // triage view orders/faceted-filters on it entirely client-side.
    inbox: readInbox(applications).map((j) => (j.postedAt ? j : { ...j, postedAt: scanDates.get(j.url), postedFromScan: scanDates.has(j.url) })),
    applications,
  };
}

export type ReportData = { content: string; file: string };

/** Locate the evaluation report for an application number.
 *  The tracker row's own report link is authoritative: report FILE numbers can
 *  differ from application numbers (e.g. app #309 → reports/308-…), so
 *  resolving only by leading filename number misses those. Links are
 *  normalized relative to the tracker file's directory (see #760). Falls back
 *  to the filename scan (reports/{n}-{slug}-{date}.md, possibly zero-padded)
 *  for rows without a usable link. That scan is skipped when another tracker
 *  row already references the same report number (#9113): the file would be
 *  that other application's report.
 *
 *  Both the linked lookup and the fallback scan skip `{n}-RESERVED.md`
 *  placeholder files.
 *  `reserve-report-num.mjs` writes an empty `NNN-RESERVED.md` sentinel to
 *  claim a report number before a worker has actually written the report;
 *  it's normally deleted once the real report lands (or GC'd after 4h if
 *  abandoned). But "RESERVED" sorts alphabetically before nearly every real
 *  slug (company names start with lowercase/uppercase letters after the
 *  number-dash, "R" often lands mid-alphabet or earlier), so if a sentinel
 *  outlives its report — e.g. a worker was driven directly instead of
 *  through the orchestrator that owns cleanup — `.find()` could return the
 *  empty sentinel instead of the real report, making the report body and the
 *  Apply/PDF-ready checks disappear. */
export function findReportFile(n: string): string | null {
  const target = reportNumber(n);
  if (target === null) return null;
  const root = careerOpsRoot();
  const apps = readApplications();
  const app = apps.find((a) => parseInt(a.n, 10) === target);
  return resolveReportFile(
    target,
    app,
    root,
    () => listReportFiles(root),
    reportReferenceCounts(apps),
  );
}

/** One report reader for a page. `applications` is the full tracker already
 *  in hand, notes included. The filename fallback refuses a number another
 *  row references, and the reader does not open the tracker again. */
export function requestReportReader(
  applications: readonly Pick<Application, "n" | "report" | "notes">[],
): (app: Pick<Application, "n" | "report" | "notes">) => ReportData | null {
  const root = careerOpsRoot();
  let files: string[] | null | undefined;
  const listReports = () => (files === undefined ? (files = listReportFiles(root)) : files);
  const references = reportReferenceCounts(applications);
  return (app) => {
    const target = reportNumber(app.n);
    return target === null
      ? null
      : readReportFile(
          resolveReportFile(target, app, root, listReports, references),
        );
  };
}

function reportNumber(n: string): number | null {
  return /^\d+$/.test(n) ? Number(n) : null;
}

function listReportFiles(root: string): string[] | null {
  try {
    return fs.readdirSync(path.join(root, "reports"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

function resolveReportFile(
  target: number,
  app: { report?: string; notes?: string } | undefined,
  root: string,
  listReports: () => string[] | null,
  references: ReadonlyMap<number, number>,
): string | null {
  const linked = linkedReportFile(app, root);
  if (linked) return linked;
  if (referencedByAnother(references, app, target)) return null;
  const match = listReports()?.find(
    (f) => f.endsWith(".md") && !isReservedReportFile(f) && parseInt(f, 10) === target,
  );
  if (!match) return null;
  const p = path.join(root, "reports", match);
  return containedRealpath(p, root) ? p : null;
}

/** The paths a tracker row's own Report link can name, in the order the core
 *  tries them (tracker-utils.mjs findDeadReportLink): from the tracker's own
 *  folder (#760), realpathed and then as given (#5374), then from the data
 *  root for legacy root-relative links. Empty when the cell has no link or the
 *  link is not a non-reserved `.md`. `readTarget` picks the link from the
 *  cell. Not checked for containment: callers do that. */
function linkedReportPaths(
  app: { report?: string } | undefined,
  root: string,
  readTarget: (cell: string | undefined) => string | null = firstMarkdownLinkTarget,
  dirs: string[] = [...trackerLinkDirs(root), root],
): string[] {
  const linked = readTarget(app?.report);
  if (!linked) return [];
  const paths = dirs.map((dir) => path.resolve(dir, linked));
  return [...new Set(paths)].filter((p) => p.endsWith(".md") && !isReservedReportFile(p));
}

/** The first of linkedReportPaths that resolves inside the project. */
function linkedReportFile(app: { report?: string } | undefined, root: string): string | null {
  // Containment: a hand-edited link must not resolve outside the project.
  return linkedReportPaths(app, root).find((p) => containedRealpath(p, root)) ?? null;
}

/** Text of the report a tracker row links to, or null. The What's New
 *  suppression reads its `**URL:**` (lib/whats-new-suppression.mjs). Link
 *  only, never findReportFile's number fallback: row and report numbers drift
 *  apart (#1733), and a guessed report would hand the row another posting's
 *  URL. For the same reason the cell must be exactly one link, as the core's
 *  `soleMarkdownLink` asks: with two, which one is the evaluated report is a
 *  guess. Null (no sole link, or the report is missing) means "URL unknown"
 *  there and falls back to the company + role match. Any other read failure
 *  throws: a report that exists but cannot be read is broken, and reading it
 *  as unknown would hide a second posting with the same title with no
 *  signal. */
export function readLinkedReport(app: { report?: string }): string | null {
  const root = careerOpsRoot();
  for (const file of linkedReportPaths(app, root, soleMarkdownLinkTarget)) {
    try {
      // containedRealpath's check, inline: it reads every resolution failure as
      // "not found", and here only ENOENT and ENOTDIR may. A reports dir
      // without traversal permission (EACCES) or a symlink loop (ELOOP) is
      // broken, not absent.
      if (!fs.realpathSync(file).startsWith(fs.realpathSync(root) + path.sep)) continue;
      // Reports live in the user's runtime checkout, outside the web build graph.
      return fs.readFileSync(/* turbopackIgnore: true */ file, "utf8");
    } catch (err) {
      // Not in this folder, or deleted since it resolved: try the next one.
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT" || code === "ENOTDIR") continue;
      // EISDIR's message names no file, so name it here.
      throw new Error(
        `report ${path.relative(root, file)} could not be read: ${(err as Error)?.message ?? "unknown error"}`,
        { cause: err },
      );
    }
  }
  // No link, or no folder holds the report: unknown.
  return null;
}

/** True containment check: resolves symlinks before comparing, so a link
 *  planted under data/ or reports/ can't leak files outside the project. */
function containedRealpath(p: string, root: string): boolean {
  try {
    return fs.realpathSync(p).startsWith(fs.realpathSync(root) + path.sep);
  } catch {
    return false; // missing file or unresolvable link — treat as not found
  }
}

export function isRegularContainedFile(p: string, root: string): boolean {
  try {
    return fs.statSync(p).isFile() && containedRealpath(p, root);
  } catch {
    return false;
  }
}

export function readReport(n: string): ReportData | null {
  return readReportFile(findReportFile(n));
}

function readReportFile(file: string | null): ReportData | null {
  if (!file) return null;
  try {
    // Reports live in the user's runtime checkout, outside the web build graph.
    return {
      content: fs.readFileSync(/* turbopackIgnore: true */ file, "utf8"),
      file: path.basename(file),
    };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    return null;
  }
}

/** Numeric match, same as findReportFile, so /pipeline/007 finds row 7. */
export function findApplication(n: string): Application | null {
  if (!/^\d+$/.test(n)) return null;
  const target = Number(n);
  return readApplications().find((a) => parseInt(a.n, 10) === target) ?? null;
}

/** The CANONICAL user-customization file the CLI/TUI reads. Durable facts the
 *  web assistant learns go HERE (single source of truth) inside a managed marker
 *  block — so the CLI sees them too. No web-only memory store (that would drift). */
export function profilePath(): string {
  return profileMemoryPath(careerOpsRoot());
}

/** Read modes/_profile.md back for injection into a prompt. profile-memory.mjs
 *  owns the rule and is where it is tested. */
export function readMemory(): string {
  return readProfileMemory(careerOpsRoot());
}

/** Append a durable fact to the canonical modes/_profile.md (creating the file +
 *  managed block if needed), PRESERVING existing user content.
 *
 *  "deduped" only when a line of the managed block is exactly this fact (or the
 *  fact is empty). One that is merely part of another note can mean the opposite:
 *  "I do not prefer remote work" contains "prefer remote work". */
export function rememberFact(fact: string): "ok" | "deduped" | "error" {
  const f = normalizeMemoryFact(fact);
  if (!f) return "deduped";
  const note = `- ${f}`;
  try {
    // The file a link leads to, so the save does not replace the link. Before the
    // read, so a link that changes meanwhile cannot send this text to another file.
    const p = resolveUserFileWriteTarget(profilePath());
    fs.mkdirSync(path.dirname(p), { recursive: true });
    let md = "";
    try {
      md = fs.readFileSync(p, "utf8");
    } catch (err) {
      // ENOENT is the only failure that honestly means "no profile yet", and it
      // has to keep working: a user who has never customised anything has no
      // modes/_profile.md and the first remembered fact creates it.
      //
      // Every OTHER error means the file is THERE and could not be read, and
      // md = "" is then catastrophic rather than merely wrong. The append path
      // below asks `md.trim() ? ... : "# Profile customization\n"`, so an
      // unreadable profile takes the "empty" branch and atomicWrite()s a
      // one-line stub OVER the user's hand-written archetypes, North Star,
      // negotiation scripts and proof points — the file AGENTS.md defines as
      // User Layer and says is NEVER auto-updated.
      //
      // Losing a read is recoverable; losing the file is not. So anything that
      // is not ENOENT refuses the write.
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") return "error";
    }
    const block = findNotesBlock(md);
    if (block) {
      // Trimmed on both sides: a CRLF file or an editor may change line ends.
      if (md.slice(block.start, block.end).split("\n").some((line) => line.trim() === note.trim())) return "deduped";
      // Follow a linked modes/_profile.md so the save updates the shared file
      // instead of replacing the link with a regular copy.
      atomicWrite(resolveUserFileWriteTarget(p), md.slice(0, block.end) + `${note}\n` + md.slice(block.end));
      return "ok";
    }
    const section = `\n\n## Notes from the web assistant\n${NOTES_START}\n${note}\n${NOTES_END}\n`;
    const base = md.trim() ? md.replace(/\n*$/, "\n") : "# Profile customization\n";
    atomicWrite(resolveUserFileWriteTarget(p), base + section);
    return "ok";
  } catch {
    return "error";
  }
}


/**
 * AGENTS.md's two language axes, resolved from config/profile.yml.
 *
 * `language.output` governs human-facing prose; `language.modes_dir` selects the
 * market vocabulary and local evaluation rules. They compose freely — English
 * output with DACH vocabulary is a valid configuration — so they are returned
 * as separate fields rather than collapsed into one "locale".
 */
export type LanguageConfig = {
  /** language.output — prose language for user-facing text. Default "en". */
  output: string;
  /**
   * language.modes_dir's PRIMARY declared market, normalized without a
   * trailing slash. Default "modes". When modes_dir is an array (#3793 —
   * multiple simultaneous target markets), this is `modesDirs[0]`: the
   * evaluation-mode file can only come from one market at a time.
   */
  modesDir: string;
  /**
   * Every market declared in language.modes_dir, primary first. A plain
   * string config normalizes to a single-element array; the default (no
   * modes_dir configured) is `["modes"]`. Prefer this over `modesDir` when a
   * caller needs to know about ALL declared candidate markets, not just the
   * primary one (#3793).
   */
  modesDirs: string[];
  /** The primary market's evaluation-mode file, repo-root-relative. Default "modes/oferta.md". */
  evalModeFile: string;
  /** modes/_shared.md, then each declared market's `_shared.md`, primary first. */
  sharedFiles: string[];
  /** modes/oferta.md, then the primary market's evaluation mode when it is not oferta.md. */
  evaluationFiles: string[];
};

/**
 * Read the language configuration. Never throws: a missing or malformed
 * profile.yml yields the English/global default, because a broken config
 * should degrade the market vocabulary, not block every evaluation.
 *
 * Which market directories and evaluation mode apply comes from
 * core/eval-mode-files.mjs, the byte copy of the resolver every CLI evaluation
 * engine uses, so the web and the engines score a posting under the same rules.
 */
export function readLanguageConfig(): LanguageConfig {
  // The profile is the user's (data root); the market mode directories it names
  // are system files and live in the code checkout.
  const root = careerOpsRoot();
  const codeRoot = resolveCodeRoot(process.cwd(), process.env);
  let modesDir: unknown;
  let output = "en";
  try {
    const parsed = loadYaml(fs.readFileSync(getProfilePath(root), "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const language = (parsed as Record<string, unknown>).language;
      if (language && typeof language === "object" && !Array.isArray(language)) {
        const l = language as Record<string, unknown>;
        if (typeof l.output === "string" && l.output.trim()) output = l.output.trim();
        modesDir = l.modes_dir;
      }
    }
  } catch {
    /* no profile yet, or malformed — defaults are correct */
  }
  const { markets, evalModeFile, sharedFiles, evaluationFiles, warnings } = resolveEvalModeFiles(codeRoot, modesDir);
  // A skipped modes_dir entry falls back to English; the server log says why.
  for (const warning of warnings) console.warn(`readLanguageConfig: language.${warning}`);
  return { output, modesDir: markets[0], modesDirs: markets, evalModeFile, sharedFiles, evaluationFiles };
}

export type TriageProfile = {
  /** regions the candidate may work from → the "location may not be eligible" warning */
  authorizedRegions: string[];
  /** least-senior level the candidate targets → the below-target warning */
  targetSeniority: Seniority | null;
};

/** The candidate's own triage config from config/profile.yml, so the inbox's
 *  zero-token warnings (location eligibility, seniority below target) reflect
 *  WHOEVER is using the app, never a hardcoded profile. They complement inbox
 *  fit (core/inbox-rank.mjs), which only ever adds points: these flag the rows
 *  fit cannot see are a poor match. Best-effort: a bare checkout or malformed
 *  profile yields no warnings (inbox fit reports profile errors already). */
export function readTriageProfile(): TriageProfile {
  try {
    const parsed = loadYaml(fs.readFileSync(getProfilePath(careerOpsRoot()), "utf8"));
    return {
      authorizedRegions: profileAuthorizedRegions(parsed),
      targetSeniority: profileTargetSeniority(parsed),
    };
  } catch {
    return { authorizedRegions: [], targetSeniority: null };
  }
}
