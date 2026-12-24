// Duplicate, rename and delete of the user's own templates (#1692). Every case
// runs against the REAL core in this checkout and a scratch data/templates
// directory, because "does the copy still resolve" is the whole point and a
// stand-in resolver would only agree with itself.
//
// Run:  node --test tests/lib/template-files.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { walkTree } from "../../../lib/walk-tree.mjs";
import { atomicWrite } from "../../src/lib/core/safe-write.ts";
import { listTemplatesOfKind } from "../../src/lib/template-gallery.mjs";
import {
  duplicateTemplate,
  renameTemplate,
  renameTemplateAndFollow,
  deleteTemplate,
  isValidTemplateName,
} from "../../src/lib/template-files.mjs";
import { loadResolver } from "../../src/lib/template-resolver.mjs";
import { TemplateRefusal, refusalFrom } from "../../src/lib/template-refusal.mjs";

const CORE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const { listTemplates } = await loadResolver(CORE);

function scratch() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "template-files-"));
  const userDir = path.join(root, "data", "templates");
  const profilePath = path.join(root, "profile.yml");
  return { root, userDir, profilePath };
}

const names = async (s, kind = "cv") =>
  (await listTemplatesOfKind(CORE, kind, { profilePath: s.profilePath, userDir: s.userDir })).templates;

test("template names are lowercase words joined by single hyphens, and never the base", () => {
  for (const ok of ["mine", "my-cv", "v2", "a1-b2"]) assert.ok(isValidTemplateName(ok), ok);
  for (const bad of ["", "Mine", "my cv", "a--b", "-a", "a-", "../x", "a/b", "a.b", "standard", "x".repeat(41)]) {
    assert.ok(!isValidTemplateName(bad), JSON.stringify(bad));
  }
});

test("duplicating a shipped template writes a user copy that lists and resolves", async () => {
  const s = scratch();

  await duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "my-modern", userDir: s.userDir });

  const mine = (await names(s)).find((t) => t.name === "my-modern");
  assert.equal(mine?.layer, "user");
  assert.ok(fs.existsSync(path.join(s.userDir, "cv-template.my-modern.html")));
});

test("duplicating a pack carries its sections, so the copy still resolves", async () => {
  const s = scratch();

  await duplicateTemplate(CORE, { kind: "cv", from: "ats", name: "my-ats", userDir: s.userDir });

  assert.ok(fs.existsSync(path.join(s.userDir, "my-ats", "cv-template.my-ats.html")));
  assert.ok(fs.existsSync(path.join(s.userDir, "my-ats", "sections", "experience.html")));
  assert.equal((await names(s)).find((t) => t.name === "my-ats")?.layer, "user");
});

test("a duplicate of a flat template that declares sections is refused loudly, not left broken", async () => {
  const s = scratch();
  fs.mkdirSync(s.userDir, { recursive: true });
  fs.writeFileSync(
    path.join(s.userDir, "cv-template.declares.html"),
    "<!-- career-ops-template\nname: D\nsections: all\n-->{{NAME}}{{EXPERIENCE}}{{EDUCATION}}",
  );

  await assert.rejects(
    duplicateTemplate(CORE, { kind: "cv", from: "declares", name: "copy-of-it", userDir: s.userDir }),
    /sections/i,
  );
  assert.ok(!fs.existsSync(path.join(s.userDir, "cv-template.copy-of-it.html")));
});

test("a cover-letter template can be duplicated too", async () => {
  const s = scratch();

  await duplicateTemplate(CORE, { kind: "cover", from: "standard", name: "warm", userDir: s.userDir });

  assert.ok(fs.existsSync(path.join(s.userDir, "cover-letter-template.warm.html")));
  assert.equal((await names(s, "cover")).find((t) => t.name === "warm")?.layer, "user");
});

test("duplicate refuses a bad name, an existing name, and an unknown source", async () => {
  const s = scratch();
  await duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "taken", userDir: s.userDir });

  await assert.rejects(duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "../x", userDir: s.userDir }), /name/i);
  await assert.rejects(duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "taken", userDir: s.userDir }), /already/i);
  await assert.rejects(duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "compact", userDir: s.userDir }), /already/i);
  await assert.rejects(duplicateTemplate(CORE, { kind: "cv", from: "nope", name: "fresh", userDir: s.userDir }), /not found/i);
});

test("renaming a user template moves its file and keeps it resolvable", async () => {
  const s = scratch();
  await duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "before", userDir: s.userDir });

  await renameTemplate(CORE, { kind: "cv", name: "before", to: "after", userDir: s.userDir, profilePath: s.profilePath });

  const listed = (await names(s)).map((t) => t.name);
  assert.ok(listed.includes("after") && !listed.includes("before"));
});

test("a shipped template cannot be renamed, and a rename cannot land on an existing name", async () => {
  const s = scratch();
  await duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "mine", userDir: s.userDir });

  await assert.rejects(renameTemplate(CORE, { kind: "cv", name: "compact", to: "x1", userDir: s.userDir, profilePath: s.profilePath }), /your own|user/i);
  await assert.rejects(renameTemplate(CORE, { kind: "cv", name: "mine", to: "compact", userDir: s.userDir, profilePath: s.profilePath }), /already/i);
});

test("deleting a user template removes it, and a pack's directory goes with its only template", async () => {
  const s = scratch();
  await duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "flat-one", userDir: s.userDir });
  await duplicateTemplate(CORE, { kind: "cv", from: "ats", name: "pack-one", userDir: s.userDir });

  await deleteTemplate(CORE, { kind: "cv", name: "flat-one", userDir: s.userDir, profilePath: s.profilePath });
  await deleteTemplate(CORE, { kind: "cv", name: "pack-one", userDir: s.userDir, profilePath: s.profilePath });

  assert.ok(!fs.existsSync(path.join(s.userDir, "cv-template.flat-one.html")));
  assert.ok(!fs.existsSync(path.join(s.userDir, "pack-one")));
  assert.ok(!(await names(s)).some((t) => ["flat-one", "pack-one"].includes(t.name)));
});

test("a shipped template cannot be deleted", async () => {
  const s = scratch();

  await assert.rejects(deleteTemplate(CORE, { kind: "cv", name: "modern", userDir: s.userDir, profilePath: s.profilePath }), /your own|user/i);
});

test("the template the profile names as default cannot be deleted", async () => {
  const s = scratch();
  await duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "favorite", userDir: s.userDir });
  fs.writeFileSync(s.profilePath, "cv:\n  template: favorite\n");

  await assert.rejects(deleteTemplate(CORE, { kind: "cv", name: "favorite", userDir: s.userDir, profilePath: s.profilePath }), /default/i);
  assert.ok(fs.existsSync(path.join(s.userDir, "cv-template.favorite.html")));
});

test("a duplicate's card is not named like its source", async () => {
  const s = scratch();

  await duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "my-modern", userDir: s.userDir });

  const t = await names(s);
  assert.equal(t.find((x) => x.name === "modern").displayName, "Modern");
  assert.equal(t.find((x) => x.name === "my-modern").displayName, "My Modern");
});

test("renaming the default reports it, so the profile can follow", async () => {
  const s = scratch();
  await duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "was-default", userDir: s.userDir });
  fs.writeFileSync(s.profilePath, "cv:\n  template: was-default\n");

  const out = await renameTemplate(CORE, { kind: "cv", name: "was-default", to: "now-default", userDir: s.userDir, profilePath: s.profilePath });

  assert.deepEqual(out, { wasDefault: true });
});

test("duplicating a pack never removes a folder that was already there under the new name", async () => {
  const s = scratch();
  // A user folder that happens to carry the name, holding something else.
  fs.mkdirSync(path.join(s.userDir, "my-ats"), { recursive: true });
  fs.writeFileSync(path.join(s.userDir, "my-ats", "notes.txt"), "keep me");

  await assert.rejects(duplicateTemplate(CORE, { kind: "cv", from: "ats", name: "my-ats", userDir: s.userDir }), /folder|already/i);

  assert.equal(fs.readFileSync(path.join(s.userDir, "my-ats", "notes.txt"), "utf8"), "keep me");
});

test("caller-correctable refusals are typed, with the status they deserve", async () => {
  const s = scratch();
  await duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "fav", userDir: s.userDir });
  fs.writeFileSync(s.profilePath, "cv:\n  template: fav\n");
  const refusal = async (p) => p.then(() => assert.fail("expected a refusal"), (e) => e);

  const badName = await refusal(duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "Bad Name", userDir: s.userDir }));
  const missing = await refusal(duplicateTemplate(CORE, { kind: "cv", from: "nope", name: "fresh", userDir: s.userDir }));
  const taken = await refusal(duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "fav", userDir: s.userDir }));
  const shipped = await refusal(deleteTemplate(CORE, { kind: "cv", name: "modern", userDir: s.userDir, profilePath: s.profilePath }));
  const isDefault = await refusal(deleteTemplate(CORE, { kind: "cv", name: "fav", userDir: s.userDir, profilePath: s.profilePath }));

  for (const e of [badName, missing, taken, shipped, isDefault]) assert.ok(e instanceof TemplateRefusal, e.message);
  assert.equal(missing.status, 404);
  assert.deepEqual([badName, taken, shipped, isDefault].map((e) => e.status), [422, 422, 422, 422]);
});

test("an operating-system failure is not a refusal", async () => {
  const s = scratch();
  fs.mkdirSync(path.dirname(s.userDir), { recursive: true });
  fs.writeFileSync(s.userDir, "a file where the templates folder should be");

  const err = await duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "mine", userDir: s.userDir }).then(() => null, (e) => e);

  assert.ok(err);
  assert.ok(!(err instanceof TemplateRefusal));
});

test("only validation errors become refusals; an operating-system error passes through untouched", () => {
  const validation = new Error("Template x missing required placeholders: {{NAME}}");
  const os = Object.assign(new Error("ENOENT: no such file or directory, open '/home/someone/data/templates/x'"), { code: "ENOENT", syscall: "open" });

  assert.ok(refusalFrom(validation) instanceof TemplateRefusal);
  assert.equal(refusalFrom(os), os);
});

test("renaming a template and renaming it back restores the original file exactly", async () => {
  const s = scratch();
  await duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "first", userDir: s.userDir });
  const before = fs.readFileSync(path.join(s.userDir, "cv-template.first.html"), "utf8");

  await renameTemplate(CORE, { kind: "cv", name: "first", to: "second", userDir: s.userDir, profilePath: s.profilePath });
  await renameTemplate(CORE, { kind: "cv", name: "second", to: "first", userDir: s.userDir, profilePath: s.profilePath });

  assert.equal(fs.readFileSync(path.join(s.userDir, "cv-template.first.html"), "utf8"), before);
  assert.ok(!fs.existsSync(path.join(s.userDir, "cv-template.second.html")));
});

test("when the profile update fails, a renamed default is put back and the failure is a 409 refusal", async () => {
  const s = scratch();
  await duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "favorite", userDir: s.userDir });
  fs.writeFileSync(s.profilePath, "cv:\n  template: favorite\n");
  const before = fs.readFileSync(path.join(s.userDir, "cv-template.favorite.html"), "utf8");
  let calls = 0;
  const failing = async () => {
    calls += 1;
    throw new Error("EACCES: permission denied, open '/home/someone/config/profile.yml'");
  };

  const err = await renameTemplateAndFollow(CORE, { kind: "cv", name: "favorite", to: "renamed", userDir: s.userDir, profilePath: s.profilePath }, failing)
    .then(() => null, (e) => e);

  assert.equal(calls, 1);
  assert.ok(err instanceof TemplateRefusal);
  assert.equal(err.status, 409);
  assert.match(err.message, /Nothing was renamed/);
  assert.ok(!/someone/.test(err.message), "the operating-system message is not returned");
  assert.match(err.cause.message, /EACCES/);
  assert.equal(fs.readFileSync(path.join(s.userDir, "cv-template.favorite.html"), "utf8"), before);
  assert.ok(!fs.existsSync(path.join(s.userDir, "cv-template.renamed.html")));
});

test("a rename of a template that is not the default never touches the profile", async () => {
  const s = scratch();
  await duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "plain", userDir: s.userDir });
  let calls = 0;

  const out = await renameTemplateAndFollow(CORE, { kind: "cv", name: "plain", to: "plainer", userDir: s.userDir, profilePath: s.profilePath }, async () => { calls += 1; });

  assert.deepEqual(out, { wasDefault: false });
  assert.equal(calls, 0);
});

test("a successful rename of the default runs the profile update once", async () => {
  const s = scratch();
  await duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "fav", userDir: s.userDir });
  fs.writeFileSync(s.profilePath, "cv:\n  template: fav\n");
  let calls = 0;

  const out = await renameTemplateAndFollow(CORE, { kind: "cv", name: "fav", to: "fav2", userDir: s.userDir, profilePath: s.profilePath }, async () => { calls += 1; });

  assert.deepEqual(out, { wasDefault: true });
  assert.equal(calls, 1);
  assert.ok(fs.existsSync(path.join(s.userDir, "cv-template.fav2.html")));
});

// A profile that cannot be read or parsed does not say which template is the
// default. Treating it as "no default" would let a delete remove the template the
// profile names, or let a rename skip the profile update and leave it pointing at
// a name that no longer exists.
const BROKEN_PROFILE = "cv:\n  template: favorite\n  : [unclosed\n";

test("delete refuses, and removes nothing, when the profile cannot be parsed", async () => {
  const s = scratch();
  await duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "favorite", userDir: s.userDir });
  fs.writeFileSync(s.profilePath, BROKEN_PROFILE);

  const err = await deleteTemplate(CORE, { kind: "cv", name: "favorite", userDir: s.userDir, profilePath: s.profilePath }).then(() => null, (e) => e);

  assert.ok(err instanceof TemplateRefusal, String(err));
  assert.equal(err.status, 409);
  assert.ok(!err.message.includes(s.root), "the message names no path");
  assert.ok(fs.existsSync(path.join(s.userDir, "cv-template.favorite.html")));
});

test("delete refuses when the profile exists but cannot be read", async () => {
  const s = scratch();
  await duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "favorite", userDir: s.userDir });
  fs.mkdirSync(s.profilePath); // reading a directory fails with EISDIR, not ENOENT

  const err = await deleteTemplate(CORE, { kind: "cv", name: "favorite", userDir: s.userDir, profilePath: s.profilePath }).then(() => null, (e) => e);

  assert.ok(err instanceof TemplateRefusal, String(err));
  assert.equal(err.status, 409);
  assert.ok(fs.existsSync(path.join(s.userDir, "cv-template.favorite.html")));
});

test("rename refuses before moving anything when the profile cannot be parsed", async () => {
  const s = scratch();
  await duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "favorite", userDir: s.userDir });
  fs.writeFileSync(s.profilePath, BROKEN_PROFILE);

  const err = await renameTemplate(CORE, { kind: "cv", name: "favorite", to: "renamed", userDir: s.userDir, profilePath: s.profilePath }).then(() => null, (e) => e);

  assert.ok(err instanceof TemplateRefusal, String(err));
  assert.equal(err.status, 409);
  assert.ok(fs.existsSync(path.join(s.userDir, "cv-template.favorite.html")));
  assert.ok(!fs.existsSync(path.join(s.userDir, "cv-template.renamed.html")));
});

test("a profile that does not exist yet is still just 'no default'", async () => {
  const s = scratch();
  await duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "plain", userDir: s.userDir });

  const out = await renameTemplate(CORE, { kind: "cv", name: "plain", to: "plainer", userDir: s.userDir, profilePath: s.profilePath });

  assert.deepEqual(out, { wasDefault: false });
});

test("the rollback restores the file even when the failed profile update left the profile unreadable", async () => {
  const s = scratch();
  await duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "favorite", userDir: s.userDir });
  fs.writeFileSync(s.profilePath, "cv:\n  template: favorite\n");

  const err = await renameTemplateAndFollow(CORE, { kind: "cv", name: "favorite", to: "renamed", userDir: s.userDir, profilePath: s.profilePath }, () => {
    fs.writeFileSync(s.profilePath, BROKEN_PROFILE);
    throw new Error("disk full");
  }).then(() => null, (e) => e);

  assert.ok(err instanceof TemplateRefusal, String(err));
  assert.match(err.message, /Nothing was renamed/);
  assert.ok(fs.existsSync(path.join(s.userDir, "cv-template.favorite.html")));
  assert.ok(!fs.existsSync(path.join(s.userDir, "cv-template.renamed.html")));
});


// Real layouts, not mocks. Flat templates read their partials from
// <userDir>/sections/, shared by all of them. A pack is any folder under userDir
// that holds a template file, so a template filed inside that very folder makes a
// pack named "sections" out of the shared partials' directory. Deleting its last
// template must remove the template, never the partials beside it.
function sharedPartials(s) {
  const dir = path.join(s.userDir, "sections");
  fs.mkdirSync(dir, { recursive: true });
  const files = ["experience.html", "education.html"];
  for (const f of files) fs.writeFileSync(path.join(dir, f), `<section>${f}</section>`);
  return { dir, files };
}

test("deleting the only template filed inside the shared sections folder keeps the partials", async () => {
  const s = scratch();
  await duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "flat-user", userDir: s.userDir });
  const shared = sharedPartials(s);
  fs.copyFileSync(path.join(s.userDir, "cv-template.flat-user.html"), path.join(shared.dir, "cv-template.misfiled.html"));
  assert.ok((await names(s)).some((t) => t.name === "misfiled"), "the misfiled file lists as a template");

  await deleteTemplate(CORE, { kind: "cv", name: "misfiled", userDir: s.userDir, profilePath: s.profilePath });

  assert.ok(!fs.existsSync(path.join(shared.dir, "cv-template.misfiled.html")));
  for (const f of shared.files) assert.ok(fs.existsSync(path.join(shared.dir, f)), `${f} survives`);
  assert.ok(fs.existsSync(path.join(s.userDir, "cv-template.flat-user.html")), "the flat template survives");
});

test("deleting a pack's only template keeps a file in the pack folder that is not the pack's own", async () => {
  const s = scratch();
  await duplicateTemplate(CORE, { kind: "cv", from: "ats", name: "pack-notes", userDir: s.userDir });
  fs.writeFileSync(path.join(s.userDir, "pack-notes", "notes.txt"), "keep me");

  await deleteTemplate(CORE, { kind: "cv", name: "pack-notes", userDir: s.userDir, profilePath: s.profilePath });

  assert.equal(fs.readFileSync(path.join(s.userDir, "pack-notes", "notes.txt"), "utf8"), "keep me");
  assert.ok(!fs.existsSync(path.join(s.userDir, "pack-notes", "cv-template.pack-notes.html")));
});

test("a pack with another template left keeps its sections for that one", async () => {
  const s = scratch();
  await duplicateTemplate(CORE, { kind: "cv", from: "ats", name: "pack-a", userDir: s.userDir });
  fs.copyFileSync(path.join(s.userDir, "pack-a", "cv-template.pack-a.html"), path.join(s.userDir, "pack-a", "cv-template.pack-b.html"));

  await deleteTemplate(CORE, { kind: "cv", name: "pack-a", userDir: s.userDir, profilePath: s.profilePath });

  assert.ok(fs.existsSync(path.join(s.userDir, "pack-a", "cv-template.pack-b.html")));
  assert.ok(fs.existsSync(path.join(s.userDir, "pack-a", "sections")));
});

// The core resolver follows a symlinked pack folder, so a template can be listed
// from a directory that lives outside the user's templates directory. That
// folder's files are not the web's to change: delete, rename and the cleanup
// after them would all land in the symlink target.
function linkedPack(s, name = "linked-pack") {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), "template-link-target-"));
  const file = path.join(target, `cv-template.${name}.html`);
  fs.copyFileSync(path.join(CORE, "templates", "cv-template.modern.html"), file);
  fs.mkdirSync(path.join(target, "sections"));
  fs.writeFileSync(path.join(target, "sections", "experience.html"), "<section>mine</section>");
  fs.mkdirSync(s.userDir, { recursive: true });
  try {
    fs.symlinkSync(target, path.join(s.userDir, name), "dir");
  } catch (err) {
    // Windows refuses a symlink to an account without SeCreateSymbolicLinkPrivilege.
    // A junction needs no privilege, and lstat reports it as a symbolic link and
    // realpath resolves it, so the cases below still run.
    if (process.platform !== "win32" || err.code !== "EPERM") throw err;
    fs.symlinkSync(target, path.join(s.userDir, name), "junction");
  }
  return { target, file, partial: path.join(target, "sections", "experience.html") };
}

test("a template in a symlinked pack folder is listed, but delete refuses and touches nothing in the target", async () => {
  const s = scratch();
  const link = linkedPack(s);
  assert.ok((await names(s)).some((t) => t.name === "linked-pack"), "the linked template lists");

  const err = await deleteTemplate(CORE, { kind: "cv", name: "linked-pack", userDir: s.userDir, profilePath: s.profilePath }).then(() => null, (e) => e);

  assert.ok(err instanceof TemplateRefusal, String(err));
  assert.ok(!err.message.includes(link.target), "the message names no path");
  assert.ok(fs.existsSync(link.file), "the template file in the target survives");
  assert.ok(fs.existsSync(link.partial), "the target's sections survive");
  assert.ok(fs.lstatSync(path.join(s.userDir, "linked-pack")).isSymbolicLink(), "the link survives");
});

test("rename refuses a template in a symlinked pack folder and writes nothing into the target", async () => {
  const s = scratch();
  const link = linkedPack(s);

  const err = await renameTemplate(CORE, { kind: "cv", name: "linked-pack", to: "moved", userDir: s.userDir, profilePath: s.profilePath }).then(() => null, (e) => e);

  assert.ok(err instanceof TemplateRefusal, String(err));
  assert.ok(fs.existsSync(link.file));
  assert.deepEqual(fs.readdirSync(link.target).sort(), ["cv-template.linked-pack.html", "sections"]);
});

test("duplicating a template from a symlinked pack folder still works and writes into the user's own directory", async () => {
  const s = scratch();
  const link = linkedPack(s);

  await duplicateTemplate(CORE, { kind: "cv", from: "linked-pack", name: "copy-of-linked", userDir: s.userDir });

  assert.ok((await names(s)).some((t) => t.name === "copy-of-linked"));
  assert.ok(fs.existsSync(link.file), "the source is untouched");
});

// A copy or rename can stop anywhere: the server is killed, or the disk fills.
// Rather than pick a moment, stop at every file operation in turn, half-writing
// the file when it is a write and copying one file when it is a folder copy.
// "killed" lets nothing run afterwards, not even the cleanup; "failed" throws once
// and lets the code clean up.
const FILE_OPS = ["writeFile", "rename", "rm", "unlink", "rmdir", "mkdir", "mkdtemp", "cp", "copyFile", "link"];

async function stopAt(at, mode, run) {
  const real = FILE_OPS.map((op) => [op, fs[`${op}Sync`], fsp[op]]);
  const { writeFileSync: writeHalf, cpSync: copyPart } = fs;
  let count = 0;
  let stopped = null;
  const gate = (op, args) => {
    if (stopped && mode === "killed") throw new Error("the process is gone");
    if (stopped || count++ !== at) return;
    stopped = op;
    if (op === "writeFile") writeHalf(args[0], String(args[1]).slice(0, String(args[1]).length / 2));
    if (op === "cp") {
      const one = fs.readdirSync(args[0])[0];
      copyPart(path.join(args[0], one), path.join(args[1], one));
    }
    throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC", syscall: "write" });
  };
  for (const [op, sync, promised] of real) {
    fs[`${op}Sync`] = (...args) => { gate(op, args); return sync(...args); };
    fsp[op] = async (...args) => { gate(op, args); return promised(...args); };
  }
  syncBuiltinESMExports();
  try {
    await run();
  } catch (e) {
    if (!stopped) throw e;
  } finally {
    for (const [op, sync, promised] of real) {
      fs[`${op}Sync`] = sync;
      fsp[op] = promised;
    }
    syncBuiltinESMExports();
  }
  return stopped;
}

const mineIn = async (s) => (await names(s)).filter((t) => t.layer === "user").map((t) => t.name).sort();
const leftovers = (s) => {
  if (!fs.existsSync(s.userDir)) return [];
  const dirs = [];
  const files = walkTree(s.userDir, { onDir: (dir) => dirs.push(dir) });
  return [...dirs, ...files].map((f) => path.relative(s.userDir, f)).filter((f) => f.includes(".tmp"));
};
const profileNames = (s, name) => atomicWrite(s.profilePath, `cv:\n  template: ${name}\n`);
const renameOneToTwo = (s) =>
  renameTemplateAndFollow(CORE, { kind: "cv", name: "one", to: "two", userDir: s.userDir, profilePath: s.profilePath }, () => profileNames(s, "two"));

const INTERRUPTED = [
  { what: "copying a template", from: "modern", act: (s) => duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "two", userDir: s.userDir }) },
  { what: "copying a pack", from: "ats", act: (s) => duplicateTemplate(CORE, { kind: "cv", from: "ats", name: "two", userDir: s.userDir }) },
  { what: "renaming a template", from: "modern", rename: true, act: renameOneToTwo },
  { what: "renaming a pack's template", from: "ats", rename: true, act: renameOneToTwo },
  { what: "renaming the default template", from: "modern", rename: true, isDefault: true, act: renameOneToTwo },
];

for (const { what, from, rename, isDefault, act } of INTERRUPTED) {
  for (const mode of ["killed", "failed"]) {
    test(`${what}: ${mode} at any point, it leaves only whole templates and can be done again`, async () => {
      const partials = (dir) => (fs.existsSync(path.join(dir, "sections")) ? fs.readdirSync(path.join(dir, "sections")).sort() : []);
      const shipped = path.join(CORE, "templates", ...(from === "ats" ? ["ats"] : []));
      const seen = [];
      for (let at = 0; ; at++) {
        assert.ok(at < 60, "the operation ends");
        const s = scratch();
        try {
          if (rename) await duplicateTemplate(CORE, { kind: "cv", from, name: "one", userDir: s.userDir });
          if (isDefault) profileNames(s, "one");

          const stopped = await stopAt(at, mode, () => act(s));
          if (stopped) seen.push(stopped);
          const where = `${mode} at step ${at} (${stopped ?? "ran to the end"})`;

          const left = await mineIn(s);
          for (const t of listTemplates("cv", { userDir: s.userDir }).filter((e) => e.layer === "user")) {
            assert.match(fs.readFileSync(t.path, "utf8"), /<\/html>\s*$/, `${where}: ${t.name} is whole`);
            if (from === "ats") assert.deepEqual(partials(path.dirname(t.path)), partials(shipped), `${where}: ${t.name} has every section`);
          }
          if (rename) assert.ok(left.length > 0, `${where}: a template is left`);
          if (isDefault) {
            const wanted = /template: (\S+)/.exec(fs.readFileSync(s.profilePath, "utf8"))[1];
            assert.ok(left.includes(wanted), `${where}: the profile names ${wanted}, which exists`);
          }
          if (stopped && mode === "failed" && stopped !== "rm") assert.deepEqual(leftovers(s), [], `${where}: nothing half-made is left`);

          // The same request again either finishes the job or finds it already done.
          const done = left.length === 1 && left[0] === "two";
          if (done) await assert.rejects(act(s), rename ? /not found/i : /already exists/i, where);
          else await act(s);
          assert.deepEqual(await mineIn(s), ["two"], `${where}: the second try ends in the finished state`);
          if (isDefault) assert.match(fs.readFileSync(s.profilePath, "utf8"), /template: two/, where);
          if (!stopped) break;
        } finally {
          fs.rmSync(s.root, { recursive: true, force: true });
        }
      }
      // The sweep means nothing if it never reached the steps that matter.
      for (const op of ["writeFile", ...(from === "ats" && !rename ? ["cp", "rename"] : ["link", "rm"])]) assert.ok(seen.includes(op), `a stop at ${op} was tried`);
    });
  }
}

test("the profile moves to the new name while the old file is still there", async () => {
  const s = scratch();
  await duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "one", userDir: s.userDir });
  profileNames(s, "one");
  let during;

  await renameTemplateAndFollow(CORE, { kind: "cv", name: "one", to: "two", userDir: s.userDir, profilePath: s.profilePath }, async () => {
    during = await mineIn(s);
    profileNames(s, "two");
  });

  assert.deepEqual(during, ["one", "two"]);
  assert.deepEqual(await mineIn(s), ["two"]);
});

test("a rename onto its own name is refused and keeps the template", async () => {
  const s = scratch();
  await duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "one", userDir: s.userDir });

  await assert.rejects(renameTemplate(CORE, { kind: "cv", name: "one", to: "one", userDir: s.userDir, profilePath: s.profilePath }), /already/i);

  assert.deepEqual(await mineIn(s), ["one"]);
});

test("a rename onto a template with other text is refused and changes neither", async () => {
  const s = scratch();
  await duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "one", userDir: s.userDir });
  await duplicateTemplate(CORE, { kind: "cv", from: "one", name: "two", userDir: s.userDir });
  const file = (name) => path.join(s.userDir, `cv-template.${name}.html`);
  fs.appendFileSync(file("two"), "<!-- my edit -->");
  const before = ["one", "two"].map((n) => fs.readFileSync(file(n), "utf8"));

  await assert.rejects(renameTemplate(CORE, { kind: "cv", name: "one", to: "two", userDir: s.userDir, profilePath: s.profilePath }), /already/i);

  assert.deepEqual(["one", "two"].map((n) => fs.readFileSync(file(n), "utf8")), before);
});

test("a rename onto a link back to the same template is refused, so its only text is not removed", async (t) => {
  const s = scratch();
  await duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "one", userDir: s.userDir });
  const file = path.join(s.userDir, "cv-template.one.html");
  // A title of the user's own is not rewritten by a rename, so both names read the same.
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^name:.*$/m, "name: My Layout"));
  try {
    fs.symlinkSync(file, path.join(s.userDir, "cv-template.two.html"));
  } catch (e) {
    if (process.platform === "win32" && e.code === "EPERM") return t.skip("this account cannot create symlinks");
    throw e;
  }

  await assert.rejects(renameTemplate(CORE, { kind: "cv", name: "one", to: "two", userDir: s.userDir, profilePath: s.profilePath }), /already/i);

  assert.match(fs.readFileSync(file, "utf8"), /My Layout/);
});

test("a failed profile update keeps a new file that this rename did not make", async () => {
  const s = scratch();
  await duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "one", userDir: s.userDir });
  await duplicateTemplate(CORE, { kind: "cv", from: "one", name: "two", userDir: s.userDir });
  profileNames(s, "one");

  await assert.rejects(
    renameTemplateAndFollow(CORE, { kind: "cv", name: "one", to: "two", userDir: s.userDir, profilePath: s.profilePath }, () => { throw new Error("disk full"); }),
    /Nothing was renamed/,
  );

  assert.deepEqual(await mineIn(s), ["one", "two"]);
});

test("two renames of the same template at once leave one file, not two", async () => {
  const s = scratch();
  await duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "one", userDir: s.userDir });
  const to = (name) => renameTemplate(CORE, { kind: "cv", name: "one", to: name, userDir: s.userDir, profilePath: s.profilePath });

  const results = await Promise.allSettled([to("two"), to("three")]);

  assert.deepEqual(results.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
  assert.equal((await mineIn(s)).length, 1);
});

// The resolver lists lowercase names only. On a case-insensitive disk (macOS and
// Windows by default) a file the user named "cv-template.Mine.html" is not listed,
// yet it is the file that writing "cv-template.mine.html" would replace.
for (const [what, custom] of [["with other text", false], ["with the same text", true]]) {
  test(`an unlisted file ${what} that differs only in case is refused and never replaced or removed`, async (t) => {
    const s = scratch();
    await duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "one", userDir: s.userDir });
    const one = path.join(s.userDir, "cv-template.one.html");
    const unlisted = path.join(s.userDir, "cv-template.Mine.html");
    fs.writeFileSync(one, fs.readFileSync(one, "utf8").replace(/^name:.*$/m, "name: My Layout"));
    fs.writeFileSync(unlisted, custom ? fs.readFileSync(one, "utf8") : "my own work");
    if (!fs.existsSync(path.join(s.userDir, "cv-template.mine.html"))) return t.skip("this disk tells the two names apart");
    const before = fs.readFileSync(unlisted, "utf8");
    profileNames(s, "one");
    const opts = { kind: "cv", name: "one", to: "mine", userDir: s.userDir, profilePath: s.profilePath };

    await assert.rejects(duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "mine", userDir: s.userDir }), TemplateRefusal);
    await assert.rejects(renameTemplate(CORE, opts), TemplateRefusal);
    await assert.rejects(renameTemplateAndFollow(CORE, opts, () => { throw new Error("disk full"); }), /already exists/);

    assert.equal(fs.readFileSync(unlisted, "utf8"), before);
    assert.deepEqual(await mineIn(s), ["one"]);
  });
}

test("a refused copy onto a used name creates nothing", async () => {
  const s = scratch();

  await assert.rejects(duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "compact", userDir: s.userDir }), /already/i);

  assert.ok(!fs.existsSync(s.userDir));
});

// Another program (an editor, a sync client) can take the name after it was
// checked. `op` is the call that publishes the copy; `before` runs just ahead of it.
async function justBefore(op, before, run) {
  const real = fs[op];
  fs[op] = (...args) => { before(...args); return real(...args); };
  syncBuiltinESMExports();
  try {
    return await run();
  } finally {
    fs[op] = real;
    syncBuiltinESMExports();
  }
}
const noHardLinks = () => { throw Object.assign(new Error("EPERM: operation not permitted, link"), { code: "EPERM", syscall: "link" }); };

for (const links of [true, false]) {
  const disk = links ? "" : ", on a disk without hard links";
  test(`a file that appears while a template is written is kept, and the copy or rename is refused${disk}`, async () => {
    const s = scratch();
    await duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "one", userDir: s.userDir });
    const file = path.join(s.userDir, "cv-template.two.html");
    const write = fs.writeFileSync;
    const appears = () => { if (!fs.existsSync(file)) write(file, "someone else's work"); };
    const during = (run) => justBefore("writeFileSync", appears, () => (links ? run() : justBefore("linkSync", noHardLinks, run)));

    for (const act of [INTERRUPTED[0].act, renameOneToTwo]) {
      await assert.rejects(during(() => act(s)), (e) => e instanceof TemplateRefusal && /already exists/.test(e.message));
      assert.equal(fs.readFileSync(file, "utf8"), "someone else's work");
      assert.ok(fs.existsSync(path.join(s.userDir, "cv-template.one.html")), "the template being renamed stays");
      assert.deepEqual(leftovers(s), []);
      fs.rmSync(file);
    }
  });
}

test("a copy and a rename work on a disk without hard links", async () => {
  const s = scratch();
  await justBefore("linkSync", noHardLinks, async () => {
    await duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "one", userDir: s.userDir });
    await renameOneToTwo(s);
  });

  assert.deepEqual(await mineIn(s), ["two"]);
  assert.match(fs.readFileSync(path.join(s.userDir, "cv-template.two.html"), "utf8"), /<\/html>\s*$/);
  assert.deepEqual(leftovers(s), []);
});

test("a folder that appears while a pack is copied is kept, and the copy is refused", async () => {
  const s = scratch();
  const note = path.join(s.userDir, "two", "note.txt");

  await assert.rejects(
    justBefore("renameSync", () => { fs.mkdirSync(path.dirname(note)); fs.writeFileSync(note, "mine"); }, () => INTERRUPTED[1].act(s)),
    (e) => e instanceof TemplateRefusal && /already exists/.test(e.message),
  );

  assert.equal(fs.readFileSync(note, "utf8"), "mine");
  assert.deepEqual(leftovers(s), []);
});

test("a template copied to the same name while a pack is copied is kept, and the pack is refused", async () => {
  const s = scratch();
  const real = fsp.cp;
  fsp.cp = async (...args) => { await INTERRUPTED[0].act(s); return real(...args); };
  try {
    await assert.rejects(INTERRUPTED[1].act(s), (e) => e instanceof TemplateRefusal && /already exists/.test(e.message));
  } finally {
    fsp.cp = real;
  }

  assert.deepEqual(await mineIn(s), ["two"]);
  assert.ok(!fs.existsSync(path.join(s.userDir, "two")), "no pack folder beside the template");
  assert.deepEqual(leftovers(s), []);
});

test("deleting a copy while a rename finishes onto it never leaves neither", async () => {
  const s = scratch();
  await duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "one", userDir: s.userDir });
  await duplicateTemplate(CORE, { kind: "cv", from: "one", name: "two", userDir: s.userDir });
  profileNames(s, "one");
  // Hold back any removal that does not happen in the same step as its check.
  const real = fsp.rm;
  let renamed;
  fsp.rm = async (...args) => { await renamed; return real(...args); };
  try {
    const deleted = deleteTemplate(CORE, { kind: "cv", name: "two", userDir: s.userDir, profilePath: s.profilePath });
    renamed = renameOneToTwo(s).catch(() => {});
    await Promise.allSettled([deleted, renamed]);
  } finally {
    fsp.rm = real;
  }

  const wanted = /template: (\S+)/.exec(fs.readFileSync(s.profilePath, "utf8"))[1];
  assert.ok((await mineIn(s)).includes(wanted), `the profile names ${wanted}, which exists`);
});

test("when the old file cannot be removed, the refusal says what changed and deleting it finishes the job", async () => {
  const s = scratch();
  await duplicateTemplate(CORE, { kind: "cv", from: "modern", name: "one", userDir: s.userDir });
  profileNames(s, "one");
  const locked = (file) => { if (/one\.html$/.test(file)) throw Object.assign(new Error(`EBUSY: resource busy, unlink '${file}'`), { code: "EBUSY", syscall: "unlink" }); };

  const err = await justBefore("rmSync", locked, () => renameOneToTwo(s)).then(() => null, (e) => e);

  assert.ok(err instanceof TemplateRefusal, String(err));
  assert.equal(err.status, 409, "the page reloads its list on a 409");
  assert.match(err.message, /"two" is now your default template, but "one" could not be removed/);
  assert.ok(!err.message.includes(s.userDir), "the message names no path");
  await deleteTemplate(CORE, { kind: "cv", name: "one", userDir: s.userDir, profilePath: s.profilePath });
  assert.deepEqual(await mineIn(s), ["two"]);
});
