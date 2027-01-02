// The other user-file saves: a linked file must stay a link after the web save
// (the same rule cv, profile, followups/cadence, page-format, portals and
// personalization already follow via resolveUserFileWriteTarget). These five
// routes still atomicWrite()/atomicWriteWithBackup() the resolved path directly,
// so a symlinked user file is replaced by a regular copy and the real target
// stops updating: memory (modes/_profile.md), followups/log DELETE
// (data/follow-ups.md), pipeline/archive (data/pipeline-archive.json),
// prep-progress (data/prep-progress.json), appearance (config/ui-appearance.json).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";
import { fileURLToPath } from "node:url";
import "../helpers/web-ts-alias-loader.mjs";

// The followups/log route finds followup-seed.mjs through CAREER_OPS_CODE_ROOT;
// without it the suite runs from the repo root and the delete answers "follow-ups
// lock unavailable" (same line as followup-delete-displayed.test.mjs).
const codeRoot = fileURLToPath(new URL("../../../", import.meta.url));

const adapter = "data:text/javascript,export const NextResponse = Response;";
register(`data:text/javascript,${encodeURIComponent(`
  export function resolve(specifier, context, nextResolve) {
    if (specifier === "next/server") return { url: ${JSON.stringify(adapter)}, shortCircuit: true };
    return nextResolve(specifier, context);
  }
`)}`, import.meta.url);
const { POST: saveMemory } = await import("../../src/app/api/memory/route.ts");
const { DELETE: deleteFollowup } = await import("../../src/app/api/followups/log/route.ts");
const { POST: archivePost } = await import("../../src/app/api/pipeline/archive/route.ts");
const { PUT: savePrepProgress } = await import("../../src/app/api/prep-progress/route.ts");
const { PUT: saveAppearance } = await import("../../src/app/api/appearance/route.ts");

function fixture(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "web-user-file-link-rest-"));
  const root = path.join(folder, "workspace");
  fs.mkdirSync(root);
  const previous = {};
  for (const name of ["CAREER_OPS_ROOT", "CAREER_OPS_PROFILE", "CAREER_OPS_FOLLOWUPS", "CAREER_OPS_CODE_ROOT", "CAREER_OPS_DATA_DIR"]) previous[name] = process.env[name];
  process.env.CAREER_OPS_ROOT = root;
  process.env.CAREER_OPS_CODE_ROOT = codeRoot;
  process.env.CAREER_OPS_DATA_DIR = root;
  delete process.env.CAREER_OPS_PROFILE;
  delete process.env.CAREER_OPS_FOLLOWUPS;
  t.after(() => {
    for (const [name, val] of Object.entries(previous)) {
      if (val === undefined) delete process.env[name];
      else process.env[name] = val;
    }
    fs.rmSync(folder, { recursive: true, force: true });
  });
  return { folder, root };
}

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

test("memory POST preserves a linked modes/_profile.md", async (t) => {
  const { folder, root } = fixture(t);
  const alias = path.join(root, "modes", "_profile.md");
  const target = path.join(folder, "shared-profile.md");
  fs.mkdirSync(path.dirname(alias), { recursive: true });
  fs.writeFileSync(target, "# Profile customization\n\n## Notes\n\nKept.\n");
  if (!link(t, target, alias)) return;
  const reply = await saveMemory(request("memory", { fact: "I prefer remote roles." }));
  assert.equal(reply.status, 200);
  assert.ok(fs.lstatSync(alias).isSymbolicLink(), "memory save replaced the linked _profile.md");
  assert.match(fs.readFileSync(target, "utf8"), /I prefer remote roles/);
});

test("pipeline/archive POST preserves a linked data/pipeline-archive.json", async (t) => {
  const { folder, root } = fixture(t);
  const alias = path.join(root, "data", "pipeline-archive.json");
  const target = path.join(folder, "shared-archive.json");
  fs.mkdirSync(path.dirname(alias), { recursive: true });
  fs.writeFileSync(target, '{"version":1,"archived":[]}\n');
  if (!link(t, target, alias)) return;
  const key = JSON.stringify(["1", "Acme", "Engineer", "", "https://x"]);
  const reply = await archivePost(request("pipeline/archive", { keys: [key], archived: true }));
  assert.equal(reply.status, 200);
  assert.ok(fs.lstatSync(alias).isSymbolicLink(), "archive save replaced the linked pipeline-archive.json");
  assert.match(fs.readFileSync(target, "utf8"), /Acme/);
});

test("prep-progress PUT preserves a linked data/prep-progress.json", async (t) => {
  const { folder, root } = fixture(t);
  const alias = path.join(root, "data", "prep-progress.json");
  const target = path.join(folder, "shared-prep.json");
  fs.mkdirSync(path.dirname(alias), { recursive: true });
  fs.writeFileSync(target, '{"ticks":{},"tasks":{}}\n');
  if (!link(t, target, alias)) return;
  const reply = await savePrepProgress(request("prep-progress", { ticks: {}, tasks: {} }, "PUT"));
  assert.equal(reply.status, 200);
  assert.ok(fs.lstatSync(alias).isSymbolicLink(), "prep-progress save replaced the linked prep-progress.json");
});

test("appearance PUT preserves a linked config/ui-appearance.json", async (t) => {
  const { folder, root } = fixture(t);
  const alias = path.join(root, "config", "ui-appearance.json");
  const target = path.join(folder, "shared-appearance.json");
  fs.mkdirSync(path.dirname(alias), { recursive: true });
  fs.writeFileSync(target, "{}\n");
  if (!link(t, target, alias)) return;
  const reply = await saveAppearance(request("appearance", {}, "PUT"));
  assert.equal(reply.status, 200);
  assert.ok(fs.lstatSync(alias).isSymbolicLink(), "appearance save replaced the linked ui-appearance.json");
});

test("followups/log DELETE preserves a linked data/follow-ups.md", async (t) => {
  const { folder, root } = fixture(t);
  const alias = path.join(root, "data", "follow-ups.md");
  const target = path.join(folder, "shared-follow-ups.md");
  fs.mkdirSync(path.dirname(alias), { recursive: true });
  fs.writeFileSync(target, [
    "# Follow-ups",
    "",
    "| num | appNum | date | company | role | channel | contact | notes |",
    "|---|---|---|---|---|---|---|---|",
    "| 1 | 1 | 2026-12-01 | Acme | Engineer | email | - | note |",
    "",
  ].join("\n"));
  if (!link(t, target, alias)) return;
  const reply = await deleteFollowup(request("followups/log", { num: 1 }, "DELETE"));
  assert.equal(reply.status, 200, await reply.text());
  assert.ok(fs.lstatSync(alias).isSymbolicLink(), "followups/log delete replaced the linked follow-ups.md");
});
