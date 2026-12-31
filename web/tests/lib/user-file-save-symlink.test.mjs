import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";

// Core CI installs root dependencies only. Use the real route handlers and
// filesystem and supply just the framework's JSON response adapter.
const adapter = "data:text/javascript,export const NextResponse = Response;";
register(`data:text/javascript,${encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === "next/server") return { url: ${JSON.stringify(adapter)}, shortCircuit: true };
    return nextResolve(specifier, context);
  }
`)}`, import.meta.url);
const { POST: saveCv } = await import("../../src/app/api/cv/route.ts");
const { POST: saveProfile } = await import("../../src/app/api/profile/route.ts");
const { POST: saveCadence } = await import("../../src/app/api/followups/cadence/route.ts");
const { POST: savePageFormat } = await import("../../src/app/api/page-format/route.ts");
const { POST: savePortals } = await import("../../src/app/api/portals/route.ts");
const { POST: savePersonalization } = await import("../../src/app/api/personalization/route.ts");
const { POST: saveFact } = await import("../../src/app/api/memory/route.ts");
const { PUT: saveAppearance } = await import("../../src/app/api/appearance/route.ts");
const { PUT: savePrepProgress } = await import("../../src/app/api/prep-progress/route.ts");
const { normalizeProgress } = await import("../../src/lib/prep.mjs");
const { resolveUserFileWriteTarget } = await import("../../src/lib/core/safe-write.ts");

function fixture(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "web-user-file-link-"));
  const root = path.join(folder, "workspace");
  fs.mkdirSync(root);
  const previousRoot = process.env.CAREER_OPS_ROOT;
  const previousProfile = process.env.CAREER_OPS_PROFILE;
  process.env.CAREER_OPS_ROOT = root;
  delete process.env.CAREER_OPS_PROFILE;
  t.after(() => {
    if (previousRoot === undefined) delete process.env.CAREER_OPS_ROOT;
    else process.env.CAREER_OPS_ROOT = previousRoot;
    if (previousProfile === undefined) delete process.env.CAREER_OPS_PROFILE;
    else process.env.CAREER_OPS_PROFILE = previousProfile;
    fs.rmSync(folder, { recursive: true, force: true });
  });
  return { folder, root };
}

const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");

function link(t, target, alias) {
  try {
    fs.symlinkSync(target, alias, "file");
    return true;
  } catch (error) {
    if (process.platform !== "win32" || error.code !== "EPERM") throw error;
    t.skip("symlink creation requires Windows Developer Mode or elevation");
    return false;
  }
}

function request(route, body, method = "POST") {
  return new Request(`http://fixture.invalid/api/${route}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("a linked documents directory resolves to the physical save location", (t) => {
  const { root } = fixture(t);
  const targetDir = path.join(root, "documents");
  const aliasDir = path.join(root, "shared-documents");
  fs.mkdirSync(targetDir);
  fs.symlinkSync(targetDir, aliasDir, "junction");
  const filename = "cv.md";
  const target = path.join(fs.realpathSync.native(targetDir), filename);

  assert.equal(resolveUserFileWriteTarget(path.join(aliasDir, filename)), target);
  fs.writeFileSync(target, "# Fictional candidate\n");
  assert.equal(resolveUserFileWriteTarget(path.join(aliasDir, filename)), target);
});

test("saving a CV updates the shared file without replacing its link", async (t) => {
  const { folder, root } = fixture(t);
  const alias = path.join(root, "cv.md");
  const target = path.join(folder, "shared-cv.md");
  const original = "# Fictional candidate\n";
  fs.writeFileSync(target, original);
  if (!link(t, target, alias)) return;

  const updated = original + "\n## Skills\n- Research\n";
  const saved = await saveCv(request("cv", {
    content: updated, expected: { exists: true, hash: sha256(original) },
  }));
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { ok: true, backedUp: true, hash: sha256(updated) });
  assert.ok(fs.lstatSync(alias).isSymbolicLink(), "save replaced the shared CV link");
  assert.equal(fs.readFileSync(target, "utf8"), updated);
  const backups = fs.readdirSync(folder).filter((name) => name.startsWith("shared-cv.md.bak-"));
  assert.equal(backups.length, 1);
  assert.equal(fs.readFileSync(path.join(folder, backups[0]), "utf8"), original);

  const autosaved = updated + "- Testing\n";
  const reply = await saveCv(request("cv", {
    backup: false, content: autosaved, expected: { exists: true, hash: sha256(updated) },
  }));
  assert.equal(reply.status, 200);
  assert.deepEqual(await reply.json(), { ok: true, backedUp: false, hash: sha256(autosaved) });
  assert.ok(fs.lstatSync(alias).isSymbolicLink());
  assert.equal(fs.readFileSync(target, "utf8"), autosaved);
});

test("saving a selected profile preserves the link and updates the shared configuration", async (t) => {
  const { folder, root } = fixture(t);
  fs.mkdirSync(path.join(root, "config"));
  const defaultProfile = path.join(root, "config", "profile.yml");
  const alias = path.join(root, "active.yml");
  const target = path.join(folder, "shared-profile.yml");
  const original = "# shared settings\ncandidate:\n  full_name: Original Candidate\nlanguage:\n  output: de\n";
  fs.writeFileSync(defaultProfile, "candidate:\n  full_name: Default Candidate\n");
  fs.writeFileSync(target, original);
  if (!link(t, target, alias)) return;
  process.env.CAREER_OPS_PROFILE = "active.yml";

  const reply = await saveProfile(request("profile", { name: "Edited Candidate" }));
  assert.equal(reply.status, 200);
  assert.ok(fs.lstatSync(alias).isSymbolicLink(), "save replaced the selected profile link");
  assert.equal(fs.readFileSync(target, "utf8"), original.replace("Original Candidate", '"Edited Candidate"'));
  const cadence = await saveCadence(request("followups/cadence", { applied_first_days: 9 }));
  assert.equal(cadence.status, 200);
  assert.ok(fs.lstatSync(alias).isSymbolicLink());
  assert.match(fs.readFileSync(target, "utf8"), /applied_first_days: 9/);
  assert.match(fs.readFileSync(defaultProfile, "utf8"), /Default Candidate/);
});

test("a first CV save through a dangling file link creates its target", async (t) => {
  const { folder, root } = fixture(t);
  const alias = path.join(root, "cv.md");
  const target = path.join(folder, "future-cv.md");
  if (!link(t, path.relative(root, target), alias)) return;
  const created = "# Fictional candidate\n";
  const reply = await saveCv(request("cv", {
    content: created, expected: { exists: false, hash: "" },
  }));
  assert.equal(reply.status, 200);
  assert.deepEqual(await reply.json(), { ok: true, backedUp: false, hash: sha256(created) });
  assert.ok(fs.lstatSync(alias).isSymbolicLink(), "first save replaced the CV link");
  assert.equal(fs.readFileSync(target, "utf8"), created);
});

const CODE_ROOT = fileURLToPath(new URL("../../..", import.meta.url));

// The settings saves read rules and templates from the engine checkout.
function settingsFixture(t) {
  const { folder, root } = fixture(t);
  const before = { ...process.env };
  t.after(() => {
    for (const name of ["CAREER_OPS_CODE_ROOT", "CAREER_OPS_PORTALS", "CAREER_OPS_WEB_LOCK_TIMEOUT_MS"]) {
      if (before[name] === undefined) delete process.env[name];
      else process.env[name] = before[name];
    }
  });
  process.env.CAREER_OPS_CODE_ROOT = CODE_ROOT;
  delete process.env.CAREER_OPS_PORTALS;
  delete process.env.CAREER_OPS_WEB_LOCK_TIMEOUT_MS;
  return { root, shared: path.join(folder, "shared") };
}

const settingsSaves = [
  {
    name: "the page format",
    file: "config/profile.yml",
    original: "# shared settings\ncandidate:\n  full_name: Fictional Candidate\n",
    save: () => savePageFormat(request("page-format", { page_format: "letter" })),
    saved: /^page_format: "?letter"?$/m,
  },
  {
    name: "the scan targets",
    file: "portals.yml",
    original: "# shared targets\ntitle_filter:\n  positive:\n    - \"Old Title\"\ntracked_companies: []\n",
    save: () => savePortals(request("portals", { roles: ["New Title"] })),
    saved: /^ {4}- "New Title"$/m,
  },
  {
    name: "the personalization",
    file: "modes/_profile.md",
    original: "# Shared profile\n\n## Your Target Roles\n\nOld roles.\n\n## My own notes\n\nKept.\n",
    save: () => savePersonalization(request("personalization", { targetRoles: [{ archetype: "New Role", axes: "Research", buys: "Clarity" }] })),
    saved: /New Role/,
  },
  {
    name: "a remembered fact",
    file: "modes/_profile.md",
    original: "# Shared profile\n\n## My own notes\n\nKept.\n",
    save: () => saveFact(request("memory", { fact: "prefers remote work" })),
    saved: /^- prefers remote work$/m,
    backup: false,
  },
  {
    name: "the appearance settings",
    file: "config/ui-appearance.json",
    original: '{ "uiSize": 90 }\n',
    save: () => saveAppearance(request("appearance", { uiSize: 120 }, "PUT")),
    saved: /"uiSize": 120/,
    backup: false,
    unresolved: 409,
  },
  {
    name: "the interview prep progress",
    file: "data/prep-progress.json",
    original: '{ "ticks": { "old": true }, "tasks": {} }\n',
    // The page sends the version it loaded, and the save compares it with the file.
    save: (loaded = "{}") => savePrepProgress(request("prep-progress", {
      ticks: { new: true }, tasks: {}, revision: sha256(JSON.stringify(normalizeProgress(JSON.parse(loaded)))),
    }, "PUT")),
    saved: /"new": true/,
    backup: false,
    // Read once for the size limit before the upload is read, then again for the save.
    reads: 2,
  },
];

const readOnlyFolder = { skip: (process.platform === "win32" || process.getuid?.() === 0) && "needs a folder the test cannot write to" };

for (const { name, file, original, save, saved, backup = true, unresolved = 500, reads = 1 } of settingsSaves) {
  test(`saving ${name} updates the shared file without replacing its link`, async (t) => {
    const { root, shared } = settingsFixture(t);
    const alias = path.join(root, file);
    const target = path.join(shared, path.basename(file));
    fs.mkdirSync(path.dirname(alias), { recursive: true });
    fs.mkdirSync(shared);
    fs.writeFileSync(target, original);
    if (!link(t, target, alias)) return;

    const reply = await save(original);
    assert.equal(reply.status, 200, await reply.clone().text());
    assert.ok(fs.lstatSync(alias).isSymbolicLink(), `save replaced the link at ${file}`);
    assert.match(fs.readFileSync(target, "utf8"), saved);
    const backups = fs.readdirSync(shared).filter((entry) => entry !== path.basename(file));
    assert.equal(backups.length, backup ? 1 : 0);
    if (!backup) return;
    assert.ok(backups[0].startsWith(`${path.basename(file)}.bak-`));
    assert.equal(fs.readFileSync(path.join(shared, backups[0]), "utf8"), original);
  });

  test(`a first save of ${name} through a dangling link creates its target`, async (t) => {
    const { root, shared } = settingsFixture(t);
    const alias = path.join(root, file);
    const target = path.join(shared, path.basename(file));
    fs.mkdirSync(path.dirname(alias), { recursive: true });
    if (!link(t, path.relative(path.dirname(alias), target), alias)) return;

    const reply = await save();
    assert.equal(reply.status, 200, await reply.clone().text());
    assert.ok(fs.lstatSync(alias).isSymbolicLink(), `first save replaced the link at ${file}`);
    assert.match(fs.readFileSync(target, "utf8"), saved);
  });

  test(`a link changed while saving ${name} leaves the file it now points to alone`, async (t) => {
    const { root, shared } = settingsFixture(t);
    const alias = path.join(root, file);
    const target = path.join(shared, path.basename(file));
    const other = path.join(shared, `other-${path.basename(file)}`);
    fs.mkdirSync(path.dirname(alias), { recursive: true });
    fs.mkdirSync(shared);
    fs.writeFileSync(target, original);
    fs.writeFileSync(other, "ANOTHER FILE\n");
    if (!link(t, target, alias)) return;

    // The link moves right after the save has read the file it will replace.
    const real = fs.realpathSync.native(target);
    const read = fs.readFileSync;
    let left = reads;
    t.mock.method(fs, "readFileSync", (from, ...args) => {
      const isTarget = left > 0 && typeof from === "string" && fs.existsSync(from) && fs.realpathSync.native(from) === real;
      const content = read(from, ...args);
      if (isTarget && --left === 0) {
        fs.unlinkSync(alias);
        fs.symlinkSync(other, alias, "file");
      }
      return content;
    });
    const reply = await save(original);
    assert.equal(left, 0);
    assert.equal(reply.status, 200, await reply.clone().text());
    assert.equal(read(other, "utf8"), "ANOTHER FILE\n");
    assert.match(read(target, "utf8"), saved);
  });

  test(`${name} cannot be saved to a read-only folder, and the save says so`, readOnlyFolder, async (t) => {
    const { root, shared } = settingsFixture(t);
    const alias = path.join(root, file);
    const target = path.join(shared, path.basename(file));
    fs.mkdirSync(path.dirname(alias), { recursive: true });
    fs.mkdirSync(shared);
    fs.writeFileSync(target, original);
    if (!link(t, target, alias)) return;
    fs.chmodSync(shared, 0o500);
    let reply;
    try {
      reply = await save(original);
    } finally {
      fs.chmodSync(shared, 0o700); // or the folder could not be removed afterwards
    }
    assert.equal(reply.status, 500, await reply.clone().text());
    assert.ok((await reply.json()).error);
    assert.ok(fs.lstatSync(alias).isSymbolicLink(), `the failed save replaced the link at ${file}`);
    assert.equal(fs.readFileSync(target, "utf8"), original);
  });

  test(`${name} cannot be saved through a link to itself, and the save says so`, async (t) => {
    const { root } = settingsFixture(t);
    const alias = path.join(root, file);
    fs.mkdirSync(path.dirname(alias), { recursive: true });
    if (!link(t, path.basename(file), alias)) return;

    const reply = await save();
    assert.equal(reply.status, unresolved, await reply.clone().text());
    assert.ok((await reply.json()).error);
    assert.ok(fs.lstatSync(alias).isSymbolicLink());
  });
}

test("prep progress is not saved when its link starts to lead nowhere during the upload", async (t) => {
  const { root, shared } = settingsFixture(t);
  const alias = path.join(root, "data/prep-progress.json");
  const target = path.join(shared, "prep-progress.json");
  const original = '{ "ticks": { "old": true }, "tasks": {} }\n';
  fs.mkdirSync(path.dirname(alias), { recursive: true });
  fs.mkdirSync(shared);
  fs.writeFileSync(target, original);
  if (!link(t, target, alias)) return;

  const body = new ReadableStream({
    pull(controller) {
      fs.unlinkSync(alias);
      fs.symlinkSync(path.basename(alias), alias, "file");
      controller.enqueue(new TextEncoder().encode('{ "ticks": { "new": true }, "tasks": {} }'));
      controller.close();
    },
  }, { highWaterMark: 0 });
  const reply = await savePrepProgress(new Request("http://fixture.invalid/api/prep-progress", { method: "PUT", body, duplex: "half" }));
  assert.equal(reply.status, 500, await reply.clone().text());
  assert.ok((await reply.json()).error);
  assert.ok(fs.lstatSync(alias).isSymbolicLink());
  assert.equal(fs.readFileSync(target, "utf8"), original);
});

// realpath cannot follow this link while its target is missing, and the lock's own
// fallback reads "bridge/.." as text: a folder up from the link, not from the target.
const followsDotDot = { skip: process.platform === "win32" && "Windows drops \"..\" before it follows a link" };
test("the scan targets are locked at the file they are saved to", followsDotDot, async (t) => {
  const { root, shared } = settingsFixture(t);
  const target = path.join(shared, "future", "portals.yml");
  fs.mkdirSync(path.join(shared, "inner"), { recursive: true });
  fs.mkdirSync(path.dirname(target));
  const bridge = path.join(path.dirname(root), "bridge");
  fs.symlinkSync(path.join(shared, "inner"), bridge, "junction");
  if (!link(t, `${bridge}${path.sep}..${path.sep}future${path.sep}portals.yml`, path.join(root, "portals.yml"))) return;
  process.env.CAREER_OPS_WEB_LOCK_TIMEOUT_MS = "50";

  const { withPipelineLock } = await import(pathToFileURL(path.join(CODE_ROOT, "pipeline-lock.mjs")).href);
  const save = () => savePortals(request("portals", { roles: ["New Title"] }));
  const blocked = await withPipelineLock(target, save);
  assert.equal(blocked.status, 409);
  assert.equal(fs.existsSync(target), false);
  assert.equal((await save()).status, 200);
  assert.match(fs.readFileSync(target, "utf8"), /"New Title"/);
});
