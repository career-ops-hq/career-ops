// Explore's saved-boards source (#9444): the enabled tracked_companies of
// portals.yml, scanned by scan.mjs in a dry run beside the ATS network.
//
// Run:  node --experimental-strip-types --test tests/lib/saved-boards.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadYaml } from "../../src/lib/core/yaml-document.mjs";
import { serializePortals } from "../../src/lib/core/portals-serialize.mjs";
import {
  datedOffers,
  receiptUndatedCount,
  enabledSavedBoards,
  exploreTempName,
  processOwner,
  ownerMarker,
  reapAbandonedExploreFiles,
  mergeSavedBoardsSummary,
  offersFromReceipt,
  runSavedBoardsScan,
  savedBoardsArgs,
  savedBoardsCoverage,
  savedBoardsPortalsYaml,
  savedBoardsSinceDays,
  scannerSourceListsOffers,
} from "../../src/lib/core/saved-boards.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, "..", "..", "src");
const SCAN = join(HERE, "..", "..", "..", "scan.mjs");
const NO_FILTERS = { positive: [], negative: [], allow: [], block: [], alwaysAllow: [], blockHard: [] };

test("only named entries that are not turned off are saved boards, without their own title_filter", () => {
  const boards = enabledSavedBoards({
    tracked_companies: [
      { name: "Acme", careers_url: "https://job-boards.greenhouse.io/acme", title_filter: { positive: ["Designer"] } },
      { name: "Off", careers_url: "https://jobs.lever.co/off", enabled: false },
      { name: "Kept", careers_url: "https://jobs.lever.co/kept", enabled: "false" },
      { name: "   ", careers_url: "https://jobs.lever.co/blank" },
      { careers_url: "https://jobs.lever.co/nameless" },
      "not a mapping",
      null,
      ["a list"],
    ],
  });
  assert.deepEqual(boards, [
    { name: "Acme", careers_url: "https://job-boards.greenhouse.io/acme" },
    // scan.mjs turns an entry off only for a real boolean false.
    { name: "Kept", careers_url: "https://jobs.lever.co/kept", enabled: "false" },
  ]);
});

test("a saved board is copied without its own title gate or local parser", () => {
  const [copy, parserOnly, otherProvider] = enabledSavedBoards({
    tracked_companies: [
      {
        name: "Acme",
        careers_url: "https://job-boards.greenhouse.io/acme",
        filter_on: ["title", "department"],
        parser: { command: "node", script: "parsers/acme.mjs" },
        provider: "local-parser",
        workplace: "remote",
      },
      { name: "Parser only", parser: { command: "python", script: "parsers/p.py" } },
      { name: "Lever co", careers_url: "https://jobs.lever.co/co", provider: "lever" },
    ],
  });
  // filter_on: [department] needs a field_filters block the ephemeral file
  // does not have; scan.mjs would refuse to start. parser would run a command.
  assert.deepEqual(copy, { name: "Acme", careers_url: "https://job-boards.greenhouse.io/acme", workplace: "remote" });
  assert.deepEqual(parserOnly, { name: "Parser only" }, "left to the network providers, which claim nothing here");
  assert.equal(otherProvider.provider, "lever", "a network provider stays");
});

test("an explicit provider is kept as the owner chose it", () => {
  const boards = enabledSavedBoards({
    tracked_companies: [
      // Apify is a keyed plugin: --core-only never loads it, so the core refuses the pin.
      { name: "Paid", provider: "apify", careers_url: "https://job-boards.greenhouse.io/paid", apify: { actor: "x/y" } },
      { name: "Lever co", provider: "lever", careers_url: "https://jobs.lever.co/co" },
      { name: "Typo", provider: "greenhose", careers_url: "https://job-boards.greenhouse.io/typo" },
    ],
  });
  assert.deepEqual(boards.map((b) => b.provider), ["apify", "lever", "greenhose"], "never swapped for the provider the URL detects");
});

test("a portals.yml without usable tracked_companies has no saved boards", () => {
  for (const doc of [null, undefined, "text", [], {}, { tracked_companies: "x" }, { tracked_companies: null }]) {
    assert.deepEqual(enabledSavedBoards(doc), [], JSON.stringify(doc));
  }
});

test("the ephemeral file carries the Explore filters, the boards, and keeps the index off", () => {
  const entries = [
    { name: 'Evil: "co"\n- injected', careers_url: "https://job-boards.greenhouse.io/evil", api: "x: y" },
    { name: "Plain", careers_url: "https://jobs.lever.co/plain" },
  ];
  const filters = serializePortals({ ...NO_FILTERS, positive: ["Engineer"], allow: ["Berlin"] });
  const doc = loadYaml(savedBoardsPortalsYaml(filters, entries));
  assert.deepEqual(doc.title_filter, { positive: ["Engineer"] });
  assert.deepEqual(doc.location_filter, { allow: ["Berlin"] });
  assert.equal(doc.index, "off");
  assert.deepEqual(doc.job_boards, []);
  assert.deepEqual(doc.tracked_companies, entries);
  // With no filter lines at all, the document is still well formed.
  assert.deepEqual(loadYaml(savedBoardsPortalsYaml("", entries)).tracked_companies, entries);
});

test("an Explore temp file a dead web process left is reclaimed, a live one's never", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "career-ops-explore-reap-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [dead, live] = [process.pid + 1001, process.pid + 2002];
  const uuid = "0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d";
  const names = {
    dead: exploreTempName(uuid, dead),
    live: exploreTempName(uuid, live),
    own: exploreTempName(uuid),
    // Another pid namespace (a container sharing the temp folder): its pid means nothing here.
    foreign: exploreTempName(uuid, dead, "0f0f0f0f"),
    // A name from before the owner marker.
    unmarked: `career-ops-explore-${dead}-${uuid}.yml`,
    legacy: `career-ops-explore-${uuid}.yml`,
    // A legacy name whose UUID starts with eight digits: not a pid.
    legacyDigits: "career-ops-explore-12345678-9abc-4def-8123-456789abcdef.yml",
    other: "career-ops-explore-date-test-abc",
  };
  for (const name of Object.values(names)) writeFileSync(join(dir, name), "x");
  const checked = [];
  reapAbandonedExploreFiles(dir, (pid) => { checked.push(pid); return pid === live; });
  assert.deepEqual(readdirSync(dir).sort(), [names.foreign, names.unmarked, names.legacy, names.legacyDigits, names.live, names.other, names.own].sort());
  assert.deepEqual(checked.sort(), [dead, live].sort(), "only this namespace's pids are checked");
  assert.match(processOwner(), /^[0-9a-f]{8}$/);
  // The marker depends on both inputs, and processOwner() reads the real ones.
  const base = ownerMarker("host-a", "pid:[4026531836]");
  assert.notEqual(ownerMarker("host-b", "pid:[4026531836]"), base, "another host, another marker");
  assert.notEqual(ownerMarker("host-a", "pid:[4026532001]"), base, "another pid namespace, another marker");
  assert.equal(ownerMarker("host-a", "pid:[4026531836]"), base, "stable for the same inputs");
  let ns = "";
  try { ns = readlinkSync("/proc/self/ns/pid"); } catch { /* not Linux */ }
  assert.equal(processOwner(), ownerMarker(hostname(), ns));
  assert.equal(names.own, `career-ops-explore-${processOwner()}-${process.pid}-${uuid}.yml`);
  reapAbandonedExploreFiles(join(dir, "missing")); // not an error
  // The real liveness check fails closed: a pid process.kill cannot even take is kept.
  const huge = exploreTempName(uuid, 99999999999);
  writeFileSync(join(dir, huge), "x");
  reapAbandonedExploreFiles(dir);
  assert.ok(readdirSync(dir).includes(huge), "only ESRCH proves a process is gone");
});

test("the scan.mjs flags always include --dry-run and --json", () => {
  assert.deepEqual(savedBoardsArgs(14), ["--dry-run", "--json", "--quiet", "--core-only", "--dated-only", "--list-offers", "--since", "14"]);
  // The exact rolling cutoff replaces --since, whose later-computed whole day could narrow it past midnight.
  assert.deepEqual(savedBoardsArgs(14, Date.parse("2026-12-10T12:34:56.789Z")), ["--dry-run", "--json", "--quiet", "--core-only", "--dated-only", "--list-offers", "--posted-after", "2026-12-10T12:34:56.789Z"]);
  for (const bad of [undefined, NaN, 0, -3]) assert.deepEqual(savedBoardsArgs(bad).slice(-1), ["7"]);
});

test("receipt offers become Explore offers, and a row missing a field is left out", () => {
  const offers = offersFromReceipt({
    added_offers: [
      { url: "https://job-boards.greenhouse.io/acme/jobs/1", company: "Acme", title: "Data Engineer", location: "Berlin", posted_at: "2026-12-20", source: "greenhouse-api" },
      { url: "https://jobs.example.com/2", company: "Beta", title: "PM", location: "", posted_at: "", source: "" },
      { url: "javascript:alert(1)", company: "Bad", title: "Bad" },
      { url: "https://jobs.example.com/3", company: "", title: "No company" },
      { url: "https://jobs.example.com/4", company: "No title", title: " " },
      { url: "https://jobs.example.com/5", company: "Odd date", title: "Role", posted_at: "yesterday", geography_evidence: ["not", "a", "mapping"] },
      { url: "https://jobs.example.com/6", company: "Evidence", title: "Role", geography_evidence: { description: "You can work remotely from Spain." } },
      null,
    ],
  });
  assert.deepEqual(offers, [
    { company: "Acme", title: "Data Engineer", location: "Berlin", postedAt: "2026-12-20", ats: "greenhouse", source: "greenhouse-api", url: "https://job-boards.greenhouse.io/acme/jobs/1" },
    { company: "Beta", title: "PM", location: "", postedAt: "", ats: "portals", source: "portals", url: "https://jobs.example.com/2" },
    { company: "Odd date", title: "Role", location: "", postedAt: "", ats: "portals", source: "portals", url: "https://jobs.example.com/5" },
    // Kept for the workplace-policy check that "Add to pipeline" repeats.
    { company: "Evidence", title: "Role", location: "", postedAt: "", geographyEvidence: { description: "You can work remotely from Spain." }, ats: "portals", source: "portals", url: "https://jobs.example.com/6" },
  ]);
  assert.deepEqual(offersFromReceipt(null), []);
  assert.deepEqual(offersFromReceipt({ added_urls: ["https://x.example/1"] }), [], "an older scan.mjs without added_offers");
});

test("a failed or partly read board makes the saved boards incomplete", () => {
  assert.deepEqual(savedBoardsCoverage({ scanned: 3, failed_boards: [], partial: [] }), { companiesScanned: 3, unreachable: 0, incomplete: false });
  assert.deepEqual(savedBoardsCoverage({ scanned: 3, failed_boards: [{ company: "A" }], partial: [] }), { companiesScanned: 3, unreachable: 1, incomplete: true });
  assert.deepEqual(savedBoardsCoverage({ scanned: 3, failed_boards: [], partial: [{ company: "B", reason: "page-cap" }] }), { companiesScanned: 3, unreachable: 0, incomplete: true });
  // Every posting came back, only without descriptions: nothing is missing.
  assert.deepEqual(
    savedBoardsCoverage({ scanned: 1, failed_boards: [], partial: [{ company: "Anthropic", reason: "descriptions-omitted", fetched: 0, total: 736 }] }),
    { companiesScanned: 1, unreachable: 0, incomplete: false },
  );
  assert.equal(savedBoardsCoverage({ scanned: 2, partial: [{ reason: "descriptions-omitted" }, { reason: "cap-or-fetch-error" }] }).incomplete, true);
  // An entry that never became a scan target was not searched either.
  assert.deepEqual(
    savedBoardsCoverage({ scanned: 1, skipped: 0, failed_boards: [], partial: [], errors: [{ company: "Typo", error: "unknown provider: greenhose" }] }),
    { companiesScanned: 1, unreachable: 1, incomplete: true },
  );
  assert.deepEqual(savedBoardsCoverage({ scanned: 1, skipped: 2, failed_boards: [], partial: [], errors: [] }), { companiesScanned: 1, unreachable: 2, incomplete: true });
  // Two entries may share a name: the unknown provider still counts.
  assert.deepEqual(
    savedBoardsCoverage({ scanned: 1, failed_boards: [{ company: "Acme" }], errors: [{ company: "Acme", error: "HTTP 503" }, { company: "Acme", error: "unknown provider: greenhose" }] }),
    { companiesScanned: 1, unreachable: 2, incomplete: true },
  );
  // Every request failed and the board came back empty: it was not read.
  assert.deepEqual(savedBoardsCoverage({ scanned: 2, failed_boards: [], partial: [], unverified_zero: ["Built In"] }), { companiesScanned: 2, unreachable: 1, incomplete: true });
  // Read only through its own saved keywords: read, but not every posting.
  assert.deepEqual(
    savedBoardsCoverage({ scanned: 1, failed_boards: [], partial: [], query_scoped: [{ company: "Amazon", provider: "amazon", config: "amazon.base_query", queries: ["engineering"] }] }),
    { companiesScanned: 1, unreachable: 0, incomplete: true },
  );
  // A fetch failure is counted once, through failed_boards.
  assert.deepEqual(
    savedBoardsCoverage({ scanned: 1, failed_boards: [{ company: "Down" }], errors: [{ company: "Down", error: "HTTP 503" }] }),
    { companiesScanned: 1, unreachable: 1, incomplete: true },
  );
  // The API fallback read the board: nothing is missing.
  assert.deepEqual(
    savedBoardsCoverage({ scanned: 1, failed_boards: [], partial: [], errors: [{ company: "Acme", error: "local parser failed, used API fallback: exit 1" }] }),
    { companiesScanned: 1, unreachable: 0, incomplete: false },
  );
  assert.deepEqual(savedBoardsCoverage(null), { companiesScanned: 0, unreachable: 0, incomplete: false });
});

test("a saved-board posting is held to the same rolling cutoff as the ATS path", () => {
  const now = Date.parse("2026-12-24T12:00:00Z");
  const cutoffMs = now - savedBoardsSinceDays(1) * 86_400_000; // 2026-12-23T12:00Z
  const row = (n, iso) => ({ url: `https://x.test/${n}`, company: "Acme", title: n, posted_at: iso.slice(0, 10), posted_ms: Date.parse(iso), source: "greenhouse-api" });
  const offers = offersFromReceipt(
    { added_offers: [row("before", "2026-12-23T06:00:00Z"), row("after", "2026-12-23T18:00:00Z"), { url: "https://x.test/old-core", company: "Acme", title: "old-core", posted_at: "2026-12-23", source: "greenhouse-api" }] },
    { cutoffMs },
  );
  // scan.mjs's midnight-UTC cutoff lets "before" through; the same calendar day cannot tell them apart.
  assert.deepEqual(offers.map((o) => o.title), ["after", "old-core"]);
  assert.equal("posted_ms" in offers[0], false, "the exact time stays out of the offer");
  assert.deepEqual([savedBoardsSinceDays(undefined), savedBoardsSinceDays(0.4), savedBoardsSinceDays(14)], [7, 1, 14]);
});

test("only a scan.mjs with offer rows, --core-only and exact posting times runs the saved boards", () => {
  const current = "  added_offers: x,\n  '--since', '--core-only', '--dated-only', '--list-offers',\n  posted_ms: offer.postedAt,\n  const isValidIsoTimestamp = (s) =>";
  assert.equal(scannerSourceListsOffers(current), true);
  assert.equal(scannerSourceListsOffers(readFileSync(SCAN, "utf8")), true, "the core scanner this web ships with");
  assert.equal(scannerSourceListsOffers("  '--since', '--json',"), false, "no offer rows");
  assert.equal(scannerSourceListsOffers("  added_offers: x,\n  posted_ms: y,"), false, "no --core-only");
  assert.equal(scannerSourceListsOffers("  added_offers: x,\n  '--core-only',\n  isValidIsoTimestamp"), false, "no exact posting times");
  assert.equal(scannerSourceListsOffers("  added_offers: x,\n  '--core-only',\n  posted_ms: y,"), false, "no timestamp --posted-after");
  assert.equal(scannerSourceListsOffers(current.replace("'--dated-only',", "")), false, "no --dated-only");
  assert.equal(scannerSourceListsOffers(current.replace("'--list-offers',", "")), false, "no --list-offers");
  assert.equal(scannerSourceListsOffers(""), false);
  assert.equal(scannerSourceListsOffers(undefined), false);
});

test("an undated saved-board posting is left out of a Posted-within search and counted", () => {
  const offers = offersFromReceipt({
    added_offers: [
      { url: "https://x.test/1", company: "Acme", title: "Dated", posted_at: "2026-12-20", source: "greenhouse-api" },
      { url: "https://x.test/2", company: "Acme", title: "Undated", posted_at: null, source: "greenhouse-api" },
      { url: "https://x.test/3", company: "Acme", title: "Misread", posted_at: "Dec 20", source: "greenhouse-api" },
    ],
  });
  const { offers: kept, droppedNoDate } = datedOffers(offers);
  assert.deepEqual(kept.map((o) => o.title), ["Dated"]);
  assert.equal(droppedNoDate, 2);
  // The count joins the ATS one, so Explore explains the skip instead of saying "all caught up".
  const base = { kind: "summary", companiesScanned: 10, unreachable: 0, matches: 1, postingsDroppedNoDate: 3 };
  const merged = mergeSavedBoardsSummary(base, { coverage: { companiesScanned: 1, unreachable: 0, incomplete: false }, matches: 1, sourceId: "portals", droppedNoDate });
  assert.equal(merged.postingsDroppedNoDate, 5);
  // The undated postings scan.mjs --dated-only dropped itself.
  assert.deepEqual([receiptUndatedCount({ filtered_undated: 4 }), receiptUndatedCount({}), receiptUndatedCount({ filtered_undated: -1 }), receiptUndatedCount(null)], [4, 0, 0, 0]);
  const none = mergeSavedBoardsSummary({ ...base, postingsDroppedNoDate: undefined }, { coverage: null, matches: 1, sourceId: "portals" });
  assert.equal(none.postingsDroppedNoDate, undefined);
});

test("one summary covers both sources and keeps the ATS health signals", () => {
  const ats = { kind: "summary", companiesScanned: 100, unreachable: 2, matches: 7, capHit: true, datasetStatus: { lever: "ok" }, companiesAvailable: 900 };
  assert.deepEqual(
    mergeSavedBoardsSummary(ats, { coverage: { companiesScanned: 4, unreachable: 0, incomplete: false }, matches: 10, sourceId: "portals" }),
    { ...ats, companiesScanned: 104, unreachable: 2, matches: 10 },
  );
  assert.deepEqual(
    mergeSavedBoardsSummary({ ...ats, incomplete: ["workday"] }, { coverage: { companiesScanned: 4, unreachable: 1, incomplete: true }, matches: 7, sourceId: "portals" }).incomplete,
    ["workday", "portals"],
  );
  // No receipt at all: the saved boards are named as incomplete, the ATS counts stay.
  const noReceipt = mergeSavedBoardsSummary(ats, { coverage: null, matches: 7, sourceId: "portals" });
  assert.deepEqual([noReceipt.companiesScanned, noReceipt.matches, noReceipt.incomplete], [100, 7, ["portals"]]);
  // No ATS summary: the saved boards still report.
  const alone = mergeSavedBoardsSummary(null, { coverage: { companiesScanned: 2, unreachable: 0, incomplete: false }, matches: 1, sourceId: "portals" });
  assert.deepEqual(alone, { kind: "summary", companiesScanned: 2, unreachable: 0, matches: 1 });
});

test("the Explore address keeps saved boards off only when they were turned off", async () => {
  const { DEFAULT_FILTERS, filtersToParams, paramsToFilters, parseExplorePatch } = await import("../../src/lib/explore.ts");
  assert.equal(filtersToParams(DEFAULT_FILTERS), "", "the default search needs no parameter");
  const off = { ...DEFAULT_FILTERS, savedBoards: false };
  assert.equal(filtersToParams(off), "saved=0");
  assert.equal(paramsToFilters(new URLSearchParams("saved=0")).savedBoards, false);
  assert.equal(paramsToFilters(new URLSearchParams("")).savedBoards, undefined);
  // The route reads the posted filters through the same codec.
  assert.equal(parseExplorePatch({ savedBoards: false }).savedBoards, false);
  assert.equal("savedBoards" in parseExplorePatch({ savedBoards: true }, off), false, "turned back on");
});

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), "career-ops-saved-boards-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "data"), { recursive: true });
  mkdirSync(join(root, "config"), { recursive: true });
  writeFileSync(join(root, "config", "profile.yml"), "{}\n");
  return root;
}

function env(root, portals, extra = {}) {
  return {
    ...process.env,
    CAREER_OPS_ROOT: root,
    CAREER_OPS_PORTALS: portals,
    CAREER_OPS_PROFILE: join(root, "config", "profile.yml"),
    CAREER_OPS_PIPELINE: join(root, "data", "pipeline.md"),
    CAREER_OPS_SCAN_HISTORY: join(root, "data", "scan-history.tsv"),
    ...extra,
  };
}

test("scan.mjs reads a saved board with the Explore filters and writes nothing", async (t) => {
  const root = workspace(t);
  const unexpected = join(root, "unexpected-hosts.txt");
  const preload = join(root, "fetch.mjs");
  const recent = new Date(Date.now() - 86_400_000).toISOString();
  // Inside --since 7's whole-day window, outside the exact cutoff Explore passes.
  const pastCutoff = new Date(Date.now() - 40 * 3_600_000).toISOString();
  // An undated and a stale "Data Engineer" come first, with the same company+role key as the fresh one.
  const jobs = [
    { id: 5, title: "Data Engineer", absolute_url: "https://job-boards.greenhouse.io/acme/jobs/5", location: { name: "Berlin" } },
    { id: 4, title: "Data Engineer", absolute_url: "https://job-boards.greenhouse.io/acme/jobs/4", location: { name: "Berlin" }, first_published: pastCutoff },
    { id: 1, title: "Data Engineer", absolute_url: "https://job-boards.greenhouse.io/acme/jobs/1", location: { name: "Berlin" }, first_published: recent },
    { id: 2, title: "Product Designer", absolute_url: "https://job-boards.greenhouse.io/acme/jobs/2", location: { name: "Berlin" }, first_published: recent },
    { id: 3, title: "Platform Engineer", absolute_url: "https://job-boards.greenhouse.io/acme/jobs/3", location: { name: "Tokyo" }, first_published: recent },
  ];
  writeFileSync(preload, `import { appendFileSync } from "node:fs";
globalThis.fetch = async (input) => {
  const url = new URL(input);
  if (url.hostname === "boards-api.greenhouse.io") return Response.json({ jobs: ${JSON.stringify(jobs)}, meta: { total: ${jobs.length} } });
  appendFileSync(${JSON.stringify(unexpected)}, url.hostname + "\\n");
  throw new Error("unexpected request: " + url.href);
};
`);
  // The saved entry's own title_filter would keep only designers; Explore's chips win.
  const boards = enabledSavedBoards({
    tracked_companies: [
      // filter_on naming a field made scan.mjs exit before any request.
      { name: "Acme", careers_url: "https://job-boards.greenhouse.io/acme", title_filter: { positive: ["Designer"] }, filter_on: ["department"] },
      { name: "Paused", careers_url: "https://job-boards.greenhouse.io/paused", enabled: false },
    ],
  });
  const portals = join(root, "explore-portals.yml");
  writeFileSync(portals, savedBoardsPortalsYaml(serializePortals({ ...NO_FILTERS, positive: ["Engineer"], allow: ["Berlin"] }), boards));
  const progress = [];
  const run = await runSavedBoardsScan({
    script: SCAN,
    args: savedBoardsArgs(7, Date.now() - 36 * 3_600_000),
    cwd: root,
    env: env(root, portals, { NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` }),
    timeoutMs: 60_000,
    onProgress: (done, total) => progress.push([done, total]),
  });
  assert.equal(run.timedOut, false);
  assert.ok(run.receipt, "scan.mjs returned its receipt");
  assert.equal(run.receipt.dry_run, true);
  // Without a cutoff here, so the exact --posted-after (stale) and --dated-only (undated) are
  // what kept the others out, before either could claim the key and suppress the fresh one.
  assert.deepEqual(
    offersFromReceipt(run.receipt).map((o) => [o.company, o.title, o.location, o.source, o.url]),
    [["Acme", "Data Engineer", "Berlin", "greenhouse-api", "https://job-boards.greenhouse.io/acme/jobs/1"]],
  );
  assert.equal(receiptUndatedCount(run.receipt), 1, "the undated posting is counted, not lost silently");
  assert.deepEqual(savedBoardsCoverage(run.receipt), { companiesScanned: 1, unreachable: 0, incomplete: false });
  assert.ok(progress.length > 0 && progress.at(-1)[0] === progress.at(-1)[1], `progress reached the end: ${JSON.stringify(progress)}`);
  assert.deepEqual(readdirSync(join(root, "data")), [], "a dry run leaves the data folder empty");
  assert.equal(existsSync(unexpected), false, existsSync(unexpected) ? `unexpected hosts: ${readFileSync(unexpected, "utf8")}` : "");
});

test("a board pinned to a provider free Explore cannot run is unreachable, never read by another", async (t) => {
  const root = workspace(t);
  const hosts = join(root, "hosts.txt");
  const preload = join(root, "fetch.mjs");
  writeFileSync(preload, `import { appendFileSync } from "node:fs";
globalThis.fetch = async (input) => {
  appendFileSync(${JSON.stringify(hosts)}, new URL(input).hostname + "\\n");
  return Response.json({ jobs: [], meta: { total: 0 } });
};
`);
  const boards = enabledSavedBoards({
    tracked_companies: [{ name: "Paid", provider: "apify", careers_url: "https://job-boards.greenhouse.io/paid", apify: { actor: "x/y" } }],
  });
  const portals = join(root, "explore-portals.yml");
  writeFileSync(portals, savedBoardsPortalsYaml(serializePortals({ ...NO_FILTERS }), boards));
  const run = await runSavedBoardsScan({
    script: SCAN,
    args: savedBoardsArgs(7, Date.now() - 36 * 3_600_000),
    cwd: root,
    env: env(root, portals, { NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` }),
    timeoutMs: 60_000,
  });
  assert.ok(run.receipt, "scan.mjs returned its receipt");
  const coverage = savedBoardsCoverage(run.receipt);
  assert.equal(coverage.unreachable, 1, JSON.stringify(run.receipt.errors));
  assert.equal(coverage.incomplete, true, "the saved boards are not all caught up");
  assert.equal(existsSync(hosts), false, existsSync(hosts) ? `requested: ${readFileSync(hosts, "utf8")}` : "");
});

test("a scan that outlives its budget is stopped and reported as timed out", async (t) => {
  const root = workspace(t);
  const slow = join(root, "slow.mjs");
  writeFileSync(slow, "setTimeout(() => {}, 60_000);\n");
  const started = Date.now();
  const run = await runSavedBoardsScan({ script: slow, args: [], cwd: root, env: process.env, timeoutMs: 300 });
  assert.deepEqual([run.receipt, run.timedOut], [null, true]);
  assert.ok(Date.now() - started < 20_000, "the child was killed, not waited out");
});

test("an aborted request stops the scan", async (t) => {
  const root = workspace(t);
  const slow = join(root, "slow.mjs");
  writeFileSync(slow, "setTimeout(() => {}, 60_000);\n");
  const abort = new AbortController();
  setTimeout(() => abort.abort(), 200);
  const run = await runSavedBoardsScan({ script: slow, args: [], cwd: root, env: process.env, timeoutMs: 60_000, signal: abort.signal });
  assert.deepEqual([run.receipt, run.timedOut], [null, false]);
});

test("output that is not a scan receipt yields no receipt", async (t) => {
  const root = workspace(t);
  const other = join(root, "other.mjs");
  writeFileSync(other, 'process.stdout.write(JSON.stringify({ version: "something-else", added_offers: [] }));\n');
  const run = await runSavedBoardsScan({ script: other, args: [], cwd: root, env: process.env, timeoutMs: 10_000 });
  assert.equal(run.receipt, null);
});

test("Explore runs the saved boards beside the ATS network and never writes from the scan route", () => {
  const route = readFileSync(join(SRC, "app/api/explore/route.ts"), "utf8");
  const scan = readFileSync(join(SRC, "lib/core/scan.ts"), "utf8");
  assert.match(route, /runExploreDiscovery\(filters, .*\{ signal: abort\.signal \}\)/);
  assert.match(scan, /args: savedBoardsArgs\(filters\.sinceDays, cutoffMs\)/, "the saved-boards child takes its flags, and the exact cutoff, from savedBoardsArgs");
  assert.match(scan, /const savedRun = runSavedBoards\(filters, saved, onEvent, signal\)\.then\(\(run\) => \{\n    for \(const o of run\.offers\) emit\(o\);/, "saved-board offers go out when their scan finishes");
  assert.match(scan, /Promise\.all\(\[ats, savedRun\]\)/, "both sources run side by side");
  // A request the browser left stops the ATS children too, not only the saved-boards child.
  assert.match(scan, /\}, signal, saved\)\.catch\(/, "the combined run hands its signal and its snapshot to the ATS run");
  assert.equal((scan.match(/roleTargets, signal\)/g) || []).length, 2, "every ATS child gets the signal");
  // stopChildOn's behaviour is tested in child-stop.test.mjs; each ATS child goes through it.
  assert.match(scan, /const guard = stopChildOn\(child, \{ timeoutMs, signal \}\);/);
  assert.match(scan, /guard\.dispose\(\);/);
  // The count is the unique offers both sources returned, with or without an ATS summary.
  assert.match(scan, /matches: offers\.length, sourceId: SAVED_BOARDS_SOURCE/);
  assert.match(scan, /datedOffers\(\s*offersFromReceipt\(run\.receipt, \{ cutoffMs \}\)/, "saved-board offers pass the ATS date rule and cutoff");
  // The cutoff is fixed before the child starts, as scan-ats-full.mjs fixes its own at launch.
  const savedFn = scan.slice(scan.indexOf("async function runSavedBoards("), scan.indexOf("export async function runExploreDiscovery("));
  assert.ok(savedFn.indexOf("const cutoffMs = Date.now()") > -1 && savedFn.indexOf("const cutoffMs = Date.now()") < savedFn.indexOf("runSavedBoardsScan("), "cutoff captured before the scan");
  assert.match(scan, /return scannerSourceListsOffers\(fs\.readFileSync\(rootScript\("scan"\), "utf8"\)\);/);
  // A board's own region or facet filter has no receipt marker: the result says it covers the boards as saved.
  const view = readFileSync(join(SRC, "components/explore/explorer-view.tsx"), "utf8");
  assert.match(view, /sources\[SAVED_BOARDS_SOURCE\] \? " " \+ t\("Your saved boards were read as saved in portals\.yml, including any region or filter kept on a board\."\)/);
  assert.match(scan, /filters\.savedBoards === false \|\| !scannerListsOffers\(\) \? null : readSavedBoardsSnapshot\(\)/);
  // One read of portals.yml gives the saved-board child both its boards and its policy.
  assert.match(scan, /tempPortals = writeTempPortals\(filters, saved\);/);
  // The copy holds the user's portals.yml entries; os.tmpdir() can be shared.
  const portals = readFileSync(join(SRC, "lib/core/portals.ts"), "utf8");
  assert.match(portals, /saved && boards \? savedBoardsPortalsYaml\(filters, saved\.boards\) : filters, \{ encoding: "utf8", mode: 0o600 \}\)/);
  // The ATS scan beside the saved boards runs under the same snapshot's policy, never a re-read.
  assert.match(scan, /const tempPortals = writeTempPortals\(filters, policyFrom \?\? undefined, \{ boards: false \}\);/);
  assert.match(scan, /if \(!saved\?\.boards\.length\) return runDiscovery\(filters, onEvent, signal, saved\);/);
  // A broken portals.yml is an error naming it; only a missing one is an empty snapshot.
  const snapFn = portals.slice(portals.indexOf("export function readSavedBoardsSnapshot("), portals.indexOf("export function cleanupTempPortals("));
  assert.match(snapFn, /if \(\(error as NodeJS\.ErrnoException\)\.code === "ENOENT"\) return \{ boards: \[\] \};\n    throw new Error\(`portals\.yml could not be read/);
  assert.doesNotMatch(snapFn, /readYamlMapping/, "the snapshot never swallows a read or parse error");
  // A scalar or empty file is checked by the policy reader too, so it fails the search as before.
  assert.match(snapFn, /const policy = workplacePolicyConfig\(parsed\)/);
  assert.doesNotMatch(snapFn, /if \(!doc\) return/, "no early return skips the policy check");
  assert.match(portals, /if \(saved\) \{\n    if \(saved\.policyError\) throw new Error\(saved\.policyError\);\n    policy = saved\.policy;/, "with saved boards the policy is the snapshot's, never a second read");
  assert.match(portals, /reapAbandonedExploreFiles\(os\.tmpdir\(\)\);\n  const file = path\.join\(os\.tmpdir\(\), exploreTempName\(randomUUID\(\)\)\);/, "a crashed process's copy is reclaimed before each write");
  assert.match(readFileSync(SCAN, "utf8"), /added_offers:/, "the core scanner this web ships with lists its offers");
  assert.match(readFileSync(SCAN, "utf8"), /if \(!coreOnly\) await mergeProviderPlugins\(/, "--core-only loads no provider plugin");
});
