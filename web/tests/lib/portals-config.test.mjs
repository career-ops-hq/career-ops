import { after, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as yaml from "js-yaml";
import {
  loadPortalsDocument,
  mergePortalFilters,
  patchPortalFiltersText,
  PortalsConfigError,
  savePortalFilters,
  watchedCompanies,
} from "../../src/lib/portals-config.mjs";

const TEMPLATE = fileURLToPath(new URL("../../../templates/portals.example.yml", import.meta.url));

const LOCK = fileURLToPath(new URL("../../../pipeline-lock.mjs", import.meta.url));
const HAS_LOCK = existsSync(LOCK);
const writeText = (file, text) => writeFileSync(file, text, "utf8");

const fixtureDirs = [];

function fixture() {
  const dir = mkdtempSync(path.join(tmpdir(), "career-ops-portals-"));
  fixtureDirs.push(dir);
  const file = path.join(dir, "portals.yml");
  const template = path.join(dir, "portals.example.yml");
  writeFileSync(template, "title_filter:\n  positive: [Template Role]\nsources:\n  acme: true\n", "utf8");
  return { file, template };
}

after(() => {
  for (const dir of fixtureDirs) rmSync(dir, { recursive: true, force: true });
});

test("a missing user config seeds from the shipped template", () => {
  const { file, template } = fixture();
  const result = loadPortalsDocument(file, template);

  assert.equal(result.seeded, true);
  assert.deepEqual(result.doc.title_filter, { positive: ["Template Role"] });
  assert.deepEqual(result.doc.sources, { acme: true });
});

test("malformed user YAML is rejected instead of replaced with the template", () => {
  const { file, template } = fixture();
  const malformed = "tracked_companies: [Acme\ntitle_filter: custom";
  writeFileSync(file, malformed, "utf8");

  assert.throws(
    () => loadPortalsDocument(file, template),
    (error) => error instanceof PortalsConfigError && error.kind === "invalid-user-config",
  );
  assert.equal(readFileSync(file, "utf8"), malformed);
});

test("a scalar user document is rejected as an invalid mapping", () => {
  const { file, template } = fixture();
  writeFileSync(file, "just-a-string\n", "utf8");

  assert.throws(
    () => loadPortalsDocument(file, template),
    (error) => error instanceof PortalsConfigError && error.kind === "invalid-user-config",
  );
});

test("a YAML timestamp scalar is rejected as an invalid mapping", () => {
  const { file, template } = fixture();
  writeFileSync(file, "2024-01-01\n", "utf8");

  assert.throws(
    () => loadPortalsDocument(file, template),
    (error) => error instanceof PortalsConfigError && error.kind === "invalid-user-config",
  );
});

test("valid custom blocks survive the web-owned filter update", () => {
  const original = {
    tracked_companies: [{ name: "Acme", careers_url: "https://example.com/jobs" }],
    title_filter: { positive: ["Old Role"], negative: ["Intern"] },
    location_filter: { allow: ["Old City"], remote: true },
    sources: { custom: { enabled: true } },
  };

  const merged = mergePortalFilters(original, ["ML Engineer", "AI Engineer"], ["Cairo", "Remote"]);

  assert.deepEqual(merged.title_filter, {
    positive: ["ML Engineer", "AI Engineer"],
    negative: ["Intern"],
  });
  assert.deepEqual(merged.location_filter, { allow: ["Cairo", "Remote"], remote: true });
  assert.deepEqual(merged.tracked_companies, original.tracked_companies);
  assert.deepEqual(merged.sources, original.sources);
  assert.deepEqual(original.title_filter.positive, ["Old Role"], "input must not be mutated");
});

test("an invalid seed template is an installation error, not a user conflict", () => {
  const { file, template } = fixture();
  writeFileSync(template, "title_filter: [broken\n", "utf8");

  assert.throws(
    () => loadPortalsDocument(file, template),
    (error) => error instanceof PortalsConfigError && error.kind === "invalid-template",
  );
});

test("watchedCompanies lists scanned companies first, then paused ones, with the careers host", () => {
  const doc = {
    tracked_companies: [
      { name: "Globex", careers_url: "https://jobs.example.test/globex", enabled: false },
      { name: "Acme AI", careers_url: "https://careers.acme.example/jobs" },
      { name: "Initech", api: "https://boards-api.example.test/initech" },
      { careers_url: "https://nameless.example" },
      "not a company",
    ],
  };
  assert.deepEqual(watchedCompanies(doc), [
    { name: "Acme AI", enabled: true, host: "careers.acme.example" },
    { name: "Initech", enabled: true, host: "boards-api.example.test" },
    { name: "Globex", enabled: false, host: "jobs.example.test" },
  ]);
  assert.deepEqual(watchedCompanies({ title_filter: {} }), []);
});

test("watchedCompanies lists job_boards too, which the page hid until a health check", () => {
  // #9751: the /portals list is built from tracked_companies only, so every
  // job_boards entry is invisible until "Check portal health" runs, and the
  // list resets on the next visit. A scan reads both sections (scan.mjs and
  // verify-portals.mjs), so the page must list both.
  const doc = {
    tracked_companies: [{ name: "Acme AI", careers_url: "https://careers.acme.example/jobs" }],
    job_boards: [
      { name: "Remotive", provider: "remotive", enabled: true },
      { name: "Platsbanken", provider: "platsbanken", enabled: false },
      { name: "The Hub", url: "https://thehub.example/boards" },
      { name: "Jobindex search", query: "site:jobindex.dk engineer" },
      { enabled: true },
      "not a board",
    ],
  };
  assert.deepEqual(watchedCompanies(doc), [
    { name: "Acme AI", enabled: true, host: "careers.acme.example" },
    { name: "Remotive", enabled: true, host: "remotive" },
    { name: "The Hub", enabled: true, host: "thehub.example" },
    { name: "Jobindex search", enabled: true, host: "" },
    { name: "Platsbanken", enabled: false, host: "platsbanken" },
  ]);
});

// /api/portals used to write yaml.dump(doc), which drops every comment and
// every commented-out "# - name:" company block a user enables by uncommenting.
const commentLines = (text) => text.split("\n").filter((l) => l.trim().startsWith("#"));
const expectPatched = (source, roles, locations) => {
  const text = patchPortalFiltersText(source, roles, locations);
  assert.ok(text, "the text edit should apply");
  assert.deepEqual(yaml.load(text), mergePortalFilters(yaml.load(source), roles, locations));
  return text;
};

test("the shipped template keeps every comment and commented-out company when roles are set", () => {
  const source = readFileSync(TEMPLATE, "utf8");
  const text = expectPatched(source, ["Data Engineer", "Analytics: Lead"], undefined);
  assert.deepEqual(commentLines(text), commentLines(source));
  assert.ok(commentLines(source).some((l) => /^\s*#\s*- name:/.test(l)), "fixture has commented-out companies");
});

test("adding a location allow-list to the template keeps its commented example block", () => {
  const source = readFileSync(TEMPLATE, "utf8");
  const text = expectPatched(source, ["Data Engineer"], ["United States", "Remote"]);
  assert.deepEqual(commentLines(text), commentLines(source));
});

test("an existing allow list is replaced and the other location tiers stay", () => {
  const source = [
    "# my notes",
    "title_filter:",
    "  positive:",
    "    - \"Old\"  # was here",
    "    # - \"Maybe later\"",
    "  negative: [Intern]",
    "location_filter:",
    "  block: [Moon]",
    "  allow:",
    "    - Berlin",
    "    - Paris",
    "  # trailing note",
    "tracked_companies:",
    "  # - name: Paused Co",
    "  - name: Acme",
    "",
  ].join("\n");
  const text = expectPatched(source, ["New"], ["Lisbon"]);
  assert.deepEqual(commentLines(text), commentLines(source));
  // A note after the last item (a commented-out suggestion) stays after the new items.
  assert.match(text, /  positive:\n    - "New"\n    # - "Maybe later"\n  negative: \[Intern\]/);
  assert.match(text, /  allow:\n    - "Lisbon"\n  # trailing note\n/);
});

test("flow-style and same-indent lists are rewritten in place", () => {
  expectPatched("title_filter:\n  positive: [A, B]  # inline\n  negative: []\n", ["C"], undefined);
  const sameIndent = expectPatched("title_filter:\n  positive:\n  - A\n  - B\n  negative:\n  - X\n", ["C"], undefined);
  assert.match(sameIndent, /  positive:\n  - "C"\n  negative:/);
});

test("missing sections and keys are added", () => {
  expectPatched("# only a note\ntracked_companies:\n  - name: Acme\n", ["A"], ["Berlin"]);
  expectPatched("title_filter:\n  negative:\n    - Junior\n", ["A"], undefined);
});

test("CRLF line endings are kept", () => {
  const text = expectPatched("title_filter:\r\n  positive:\r\n    - A\r\n# note\r\nother: 1\r\n", ["B"], undefined);
  assert.ok(!/[^\r]\n/.test(text), "every line ends with CRLF");
});

test("shapes the line edit cannot place return null so the route falls back", () => {
  assert.equal(patchPortalFiltersText("title_filter: { positive: [A] }\n", ["B"], undefined), null);
  assert.equal(patchPortalFiltersText("title_filter:\n  positive: A\n", ["B"], undefined), null);
});

// Another writer (the employer picker, discover-ats) reads portals.yml, works,
// then writes it back under the portals.yml lock. A filter save that lands in
// between must wait for it, or one of the two writes is lost (#9872).
const SEEDED = "tracked_companies:\n  - name: Acme\n    careers_url: https://example.com/jobs\ntitle_filter:\n  positive: [Old Role]\n";

async function otherWriterHoldsLock(file, lockModule) {
  const { withPipelineLock } = await import(pathToFileURL(lockModule).href);
  let started;
  const ready = new Promise((resolve) => { started = resolve; });
  const done = withPipelineLock(file, async () => {
    const before = readFileSync(file, "utf8");
    started();
    await new Promise((resolve) => setTimeout(resolve, 300));
    writeText(file, before.replace("tracked_companies:\n", "tracked_companies:\n  - name: Globex\n    careers_url: https://example.org/careers\n"));
  }, { timeoutMs: 5_000, retryMs: 20 });
  await ready;
  return { done };
}

test("a filter save waits for another portals.yml writer and keeps its company", { skip: HAS_LOCK ? false : "pipeline-lock.mjs not resolvable" }, async () => {
  const { file, template } = fixture();
  writeText(file, SEEDED);
  const other = await otherWriterHoldsLock(file, LOCK);
  const saved = await savePortalFilters(file, template, ["New Role"], [], { write: writeText, lockModule: LOCK, timeoutMs: 5_000 });
  await other.done;

  assert.deepEqual(saved, { ok: true });
  const doc = yaml.load(readFileSync(file, "utf8"));
  assert.deepEqual(doc.tracked_companies.map((c) => c.name), ["Globex", "Acme"]);
  assert.deepEqual(doc.title_filter.positive, ["New Role"]);
});

test("a filter save reports busy when the portals.yml lock is not released in time", { skip: HAS_LOCK ? false : "pipeline-lock.mjs not resolvable" }, async () => {
  const { file, template } = fixture();
  writeText(file, SEEDED);
  const other = await otherWriterHoldsLock(file, LOCK);
  const saved = await savePortalFilters(file, template, ["New Role"], [], { write: writeText, lockModule: LOCK, timeoutMs: 50 });
  await other.done;

  assert.deepEqual(saved, { ok: false, error: "busy" });
  const doc = yaml.load(readFileSync(file, "utf8"));
  assert.deepEqual(doc.title_filter.positive, ["Old Role"]);
  assert.deepEqual(doc.tracked_companies.map((c) => c.name), ["Globex", "Acme"]);
});

test("without a lock module the filter save still writes", async () => {
  const { file, template } = fixture();
  writeText(file, SEEDED);
  const saved = await savePortalFilters(file, template, ["New Role"], ["Remote"], { write: writeText });

  assert.deepEqual(saved, { ok: true });
  const doc = yaml.load(readFileSync(file, "utf8"));
  assert.deepEqual(doc.title_filter.positive, ["New Role"]);
  assert.deepEqual(doc.tracked_companies.map((c) => c.name), ["Acme"]);
});
