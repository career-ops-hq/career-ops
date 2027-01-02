// Confirming "Save your profile?" posts its roles and location to /api/portals
// with `onlyIfUnset`. It used to replace every saved job title and location with
// them. Now it fills in what the user has not set, and leaves the rest alone.

import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as yaml from "js-yaml";
import "../helpers/web-ts-alias-loader.mjs";

const codeRoot = fileURLToPath(new URL("../../../", import.meta.url));
const template = join(codeRoot, "templates", "portals.example.yml");
const dataRoot = mkdtempSync(join(tmpdir(), "co-portals-fill-"));
const file = join(dataRoot, "portals.yml");
Object.assign(process.env, {
  CAREER_OPS_CODE_ROOT: codeRoot,
  CAREER_OPS_ROOT: dataRoot,
  CAREER_OPS_DATA_DIR: dataRoot,
  // It wins over the data root, so an exported value would send the POST below to the real file.
  CAREER_OPS_PORTALS: file,
});
after(() => rmSync(dataRoot, { recursive: true, force: true }));
beforeEach(() => { for (const name of readdirSync(dataRoot)) rmSync(join(dataRoot, name), { recursive: true, force: true }); });

const { POST } = await import("../../src/app/api/portals/route.ts");
const { savePortalFilters } = await import("../../src/lib/portals-config.mjs");

const ROLES = ["Data Engineer"];
const LOCATION = ["Boston"];
const FILLED = { titles: true, locations: true };
const KEPT = { titles: false, locations: false };

async function fill(body = {}) {
  const res = await POST(new Request("http://127.0.0.1/api/portals", {
    method: "POST",
    body: JSON.stringify({ roles: ROLES, location: LOCATION, onlyIfUnset: true, ...body }),
  }));
  return { status: res.status, ...(await res.json()) };
}
const saved = () => yaml.load(readFileSync(file, "utf8"));

for (const [name, text] of [
  ["titles and locations", "title_filter:\n  positive: [Nurse, Midwife]\nlocation_filter:\n  allow: [Remote, New York]\n"],
  ["titles without locations", "title_filter:\n  positive: [Nurse]\n"],
  ["titles and an empty location list", "title_filter:\n  positive: [Nurse]\nlocation_filter:\n  allow: []\n"],
  ["one title written without a list", "title_filter:\n  positive: Nurse\n"],
  ["titles written straight under title_filter", "title_filter: [Nurse]\n"],
]) test(`saved scan targets stay byte for byte: ${name}`, async () => {
  writeFileSync(file, text);
  assert.deepEqual(await fill(), { status: 200, ok: true, filled: KEPT });
  assert.equal(readFileSync(file, "utf8"), text);
  assert.deepEqual(readdirSync(dataRoot), ["portals.yml"], "no backup, because nothing was written");
});

test("a missing portals.yml is made from the template with the card's roles and location", async () => {
  assert.deepEqual(await fill(), { status: 200, ok: true, filled: FILLED });
  assert.deepEqual(saved().title_filter.positive, ROLES);
  assert.deepEqual(saved().location_filter, { allow: LOCATION });
  assert.ok(saved().tracked_companies.length > 0);
});

for (const [name, text] of [
  ["no filter at all", "tracked_companies: []\n"],
  ["empty lists", "title_filter:\n  positive: []\nlocation_filter:\n  allow: []\n  block: []\n"],
  ["keys without a value", "title_filter:\n  positive:\nlocation_filter:\n"],
  ["blank entries", "title_filter:\n  positive: ['', null]\n"],
]) test(`empty scan targets are filled: ${name}`, async () => {
  writeFileSync(file, text);
  assert.deepEqual(await fill(), { status: 200, ok: true, filled: FILLED });
  assert.deepEqual(saved().title_filter.positive, ROLES);
  assert.deepEqual(saved().location_filter.allow, LOCATION);
});

test("an unedited copy of the template has no titles of the user's own", async () => {
  copyFileSync(template, file);
  assert.deepEqual(await fill(), { status: 200, ok: true, filled: FILLED });
  assert.deepEqual(saved().title_filter.positive, ROLES);
});

test("a template list the user changed by one title is theirs", async () => {
  const doc = yaml.load(readFileSync(template, "utf8"));
  doc.title_filter.positive.pop();
  const text = yaml.dump(doc);
  writeFileSync(file, text);
  assert.deepEqual(await fill(), { status: 200, ok: true, filled: KEPT });
  assert.equal(readFileSync(file, "utf8"), text);
});

for (const location of ["allow: [Remote]", "always_allow: [Remote]", "block: [Texas]", "strict: true"]) {
  test(`titles are filled next to a location filter the user has (${location})`, async () => {
    writeFileSync(file, `title_filter:\n  positive: []\n  negative: [Intern]\nlocation_filter:\n  ${location}\n`);
    assert.deepEqual(await fill(), { status: 200, ok: true, filled: { titles: true, locations: false } });
    assert.deepEqual(saved(), {
      title_filter: { positive: ROLES, negative: ["Intern"] },
      location_filter: yaml.load(location),
    });
  });
}

test("a profile without a location fills the titles only", async () => {
  writeFileSync(file, "tracked_companies: []\n");
  assert.deepEqual(await fill({ location: undefined }), { status: 200, ok: true, filled: { titles: true, locations: false } });
  assert.deepEqual(saved(), { tracked_companies: [], title_filter: { positive: ROLES } });
});

test("a portals.yml that cannot be read is refused and left as it is", async () => {
  const text = "title_filter: [Nurse\nlocation_filter: x";
  writeFileSync(file, text);
  assert.deepEqual(await fill(), { status: 409, error: "portals.yml contains invalid YAML" });
  assert.equal(readFileSync(file, "utf8"), text);
});

test("without a template to compare with, every saved title is the user's", async () => {
  copyFileSync(template, file);
  const before = readFileSync(file, "utf8");
  const result = await savePortalFilters(file, join(dataRoot, "gone.yml"), ROLES, LOCATION, { write: writeFileSync, onlyIfUnset: true });
  assert.deepEqual(result, { ok: true, filled: KEPT });
  assert.equal(readFileSync(file, "utf8"), before);
});

test("titles another command saves while the fill waits for the lock are kept", async () => {
  const lockModule = join(codeRoot, "pipeline-lock.mjs");
  const { withPipelineLock } = await import(pathToFileURL(lockModule).href);
  writeFileSync(file, "tracked_companies: []\n");
  const theirs = "title_filter:\n  positive: [Nurse]\n";
  let filling;
  await withPipelineLock(file, async () => {
    filling = fill();
    await new Promise((resolve) => setTimeout(resolve, 200));
    writeFileSync(file, theirs);
  }, { timeoutMs: 5_000, retryMs: 20 });
  assert.deepEqual(await filling, { status: 200, ok: true, filled: KEPT });
  assert.equal(readFileSync(file, "utf8"), theirs);
});

test("a save without the flag still replaces both lists", async () => {
  writeFileSync(file, "title_filter:\n  positive: [Nurse]\nlocation_filter:\n  allow: [Remote]\n");
  assert.deepEqual(await fill({ onlyIfUnset: undefined }), { status: 200, ok: true, roles: 1 });
  assert.deepEqual(saved(), { title_filter: { positive: ROLES }, location_filter: { allow: LOCATION } });
});
