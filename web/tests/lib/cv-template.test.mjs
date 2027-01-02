// The dashboard and the CLI must fill the SAME CV template (#4034).
//
// The half that is easy to get wrong is not the lookup — that is delegated to the
// core's cv-templates.mjs — but the BASE a relative path resolves against.
// cv-templates.mjs reads CAREER_OPS_PROFILE relative to the cwd, and the cwd is
// `<core>` for the CLI and `<core>/web` for the dashboard. `config/profile.yml`
// therefore names two different files, one of which does not exist: the dashboard
// finds no profile, falls back to the base template, and the two agree on nothing
// while reporting no error. Same class of bug, same fix, as data-root.test.mjs.
//
// Every case runs against a REAL temporary checkout holding the real
// cv-templates.mjs, and drives the REAL `process.env` and `process.cwd()` rather
// than injected stand-ins. That is not ceremony: an injected env made the relative
// case pass against the UNFIXED code, because cv-templates.mjs reads
// `process.env.CAREER_OPS_PROFILE` itself, at module load, and never saw the
// stand-in. The test agreed with the bug.
//
// Run:  node --test tests/lib/cv-template.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveCvTemplate, resolveUserTemplatesDir } from "../../src/lib/core/cv-template.mjs";
import { BASE_CV_TEMPLATE, buildPrompt, cvTemplateAbsolute } from "../../src/lib/run-prompts.mjs";
import { linkCorePackage } from "../helpers/core-package.mjs";

const CORE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

// cv-templates.mjs imports js-yaml. A web-only install (web-ci.yml runs `npm ci`
// in web/ alone) has the file and not its dependencies, so probe importability
// rather than existence — existsSync would call that runnable and every case
// below would fail on ERR_MODULE_NOT_FOUND instead of skipping (mirrors
// followups-lock.test.mjs / #2922).
let coreUsable = true;
try {
  await import(path.join(CORE, "cv-templates.mjs"));
} catch {
  coreUsable = false;
}

/**
 * A throwaway career-ops checkout: the real cv-templates.mjs, a base template, a
 * named one, and a profile.yml selecting the named one. Each call gets its own
 * directory, which also gives cv-templates.mjs a fresh module URL — it caches its
 * default profile path at load, so a shared copy would freeze the first case's env.
 */
function fakeCheckout({ profileAt = "config/profile.yml", template = "mine", pack = null, named = true } = {}) {
  // realpath: macOS symlinks /var → /private/var, and path.relative() against an
  // unresolved base would compare two spellings of the same directory.
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cv-template-")));
  fs.copyFileSync(path.join(CORE, "cv-templates.mjs"), path.join(root, "cv-templates.mjs"));
  // cv-templates.mjs imports ./lib/is-main-module.mjs, ./lib/yaml-document.mjs, ./path-resolver.mjs (its
  // default profile path follows the data root), ./providers/_html-entities.mjs
  // (it decodes entities in a template meta block) and ./lib/template-manifest.mjs
  // (the manifest block and the section vocabulary) relative to itself. A missing
  // one throws at module load and every case below falls back to the base
  // template, which is the same silent pass the js-yaml link below prevents.
  fs.mkdirSync(path.join(root, "lib"), { recursive: true });
  fs.copyFileSync(
    path.join(CORE, "lib", "is-main-module.mjs"),
    path.join(root, "lib", "is-main-module.mjs"),
  );
  fs.copyFileSync(
    path.join(CORE, "lib", "template-manifest.mjs"),
    path.join(root, "lib", "template-manifest.mjs"),
  );
  fs.copyFileSync(
    path.join(CORE, "lib", "yaml-document.mjs"),
    path.join(root, "lib", "yaml-document.mjs"),
  );
  fs.copyFileSync(path.join(CORE, "path-resolver.mjs"), path.join(root, "path-resolver.mjs"));
  fs.mkdirSync(path.join(root, "providers"), { recursive: true });
  fs.copyFileSync(
    path.join(CORE, "providers", "_html-entities.mjs"),
    path.join(root, "providers", "_html-entities.mjs"),
  );
  fs.copyFileSync(
    path.join(CORE, "providers", "_html-entity-table.mjs"),
    path.join(root, "providers", "_html-entity-table.mjs"),
  );
  // js-yaml is a bare specifier: outside the checkout there is no node_modules on
  // the way up, the import throws, and EVERY case below would fall back to the
  // base template — i.e. pass for the reason the fix exists to remove.
  // Linked from wherever Node resolves it for the core, not from
  // `<core>/node_modules`: a git worktree has none of its own, so that link was
  // dangling there and every case failed on the base template.
  linkCorePackage(root, "js-yaml", CORE);
  // Every template must carry the placeholders validateTemplate() requires, or
  // resolveTemplate throws and the fallback would hide which case we are in.
  const body = "{{NAME}}{{EXPERIENCE}}{{EDUCATION}}";
  fs.mkdirSync(path.join(root, "templates"), { recursive: true });
  fs.writeFileSync(path.join(root, "templates", "cv-template.html"), body);
  // One home for the named template, never both: discover() throws on a name two
  // files claim, which would fail every case for an unrelated reason. `named:
  // false` leaves it out, for a case that puts it in the user layer instead.
  if (named) {
    const home = pack ? path.join(root, "templates", pack) : path.join(root, "templates");
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, `cv-template.${template}.html`), body);
  }
  const profile = path.resolve(root, profileAt);
  fs.mkdirSync(path.dirname(profile), { recursive: true });
  fs.writeFileSync(profile, `cv:\n  template: ${template}\n`);
  return root;
}

/**
 * Run `fn` as the dashboard does: cwd `<root>/web`, with this CAREER_OPS_PROFILE.
 *
 * And with no data-root override. The default profile path follows the data
 * root, so "the checkout's own config/profile.yml" is only the fake checkout's
 * while nothing points the root elsewhere — and an inherited CAREER_OPS_ROOT
 * does: the core suite pins one for every child it spawns, and a developer may
 * export their own (#5113). `dataRoot` sets one on purpose, for a case about a
 * data root that is not the checkout.
 */
async function asDashboard(root, profileEnv, fn, { dataRoot } = {}) {
  const priorCwd = process.cwd();
  const priorEnv = {};
  for (const name of ["CAREER_OPS_PROFILE", "CAREER_OPS_ROOT", "CAREER_OPS_DATA_DIR"]) {
    priorEnv[name] = process.env[name];
    delete process.env[name];
  }
  fs.mkdirSync(path.join(root, "web"), { recursive: true });
  process.chdir(path.join(root, "web"));
  if (profileEnv !== undefined) process.env.CAREER_OPS_PROFILE = profileEnv;
  if (dataRoot !== undefined) process.env.CAREER_OPS_ROOT = dataRoot;
  try {
    return await fn();
  } finally {
    process.chdir(priorCwd);
    for (const [name, value] of Object.entries(priorEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test("a RELATIVE CAREER_OPS_PROFILE resolves against the checkout, not the cwd", { skip: !coreUsable }, async () => {
  // Given a user who points CAREER_OPS_PROFILE at their profile the way the core
  // documents it — relative — and a dashboard whose cwd is `<core>/web`
  const root = fakeCheckout();

  const rel = await asDashboard(root, "config/profile.yml", () => resolveCvTemplate(root));

  // Then cv.template is honored, exactly as it is on the CLI. Resolved against the
  // cwd this reads `<core>/web/config/profile.yml`, finds nothing, and silently
  // returns the base template instead — the CLI and the dashboard disagreeing
  // with no error anywhere.
  assert.equal(rel, "templates/cv-template.mine.html");
});

test("a resolved profilePath stands in for a RELATIVE CAREER_OPS_PROFILE", { skip: !coreUsable }, async () => {
  // Given a split install: the checkout has no config/profile.yml, and the
  // relative override means the DATA root's profile, which the caller (the kit
  // PDF route) already resolved and reads its page format from
  const root = fakeCheckout({ profileAt: "elsewhere/unused.yml" });
  const dataRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cv-template-data-")));
  const dataProfile = path.join(dataRoot, "config", "profile.yml");
  fs.mkdirSync(path.dirname(dataProfile), { recursive: true });
  fs.writeFileSync(dataProfile, "cv:\n  template: mine\n");
  try {
    // Then the template comes from that same profile
    const rel = await asDashboard(root, "config/profile.yml", () => resolveCvTemplate(root, undefined, { profilePath: dataProfile }));
    assert.equal(rel, "templates/cv-template.mine.html");
    // and without it the override is resolved against the checkout, where
    // there is no profile, so cv.template is not seen
    const fallback = await asDashboard(root, "config/profile.yml", () => resolveCvTemplate(root));
    assert.equal(fallback, BASE_CV_TEMPLATE);
  } finally {
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }
});

test("an ABSOLUTE CAREER_OPS_PROFILE is left alone", { skip: !coreUsable }, async () => {
  // Given a profile kept outside the checkout entirely (#524's supported setup),
  // path.resolve must return it unchanged
  const abs = path.join(os.tmpdir(), `cv-template-profile-${process.pid}.yml`);
  const root = fakeCheckout({ profileAt: abs });

  const rel = await asDashboard(root, abs, () => resolveCvTemplate(root));

  assert.equal(rel, "templates/cv-template.mine.html");
  fs.rmSync(abs, { force: true });
});

test("no CAREER_OPS_PROFILE falls back to the checkout's own config/profile.yml", { skip: !coreUsable }, async () => {
  // Given the default install, where the core's own default is the right answer
  // and this module must not restate it
  const root = fakeCheckout();

  const rel = await asDashboard(root, undefined, () => resolveCvTemplate(root));

  assert.equal(rel, "templates/cv-template.mine.html");
});

test("a template pack survives BOTH halves: the resolver and the prompt's guard", { skip: !coreUsable }, async () => {
  // The seam this PR is about. resolveCvTemplate and safeCvTemplate live in
  // different modules and each looked right on its own, while the second silently
  // threw away what the first returned. Nothing pinned them together, so a pack
  // directory with a space resolved correctly and then fell back to the base
  // template one function call later, with no error on either side.
  const root = fakeCheckout({ pack: "My Pack" });

  const rel = await asDashboard(root, undefined, () => resolveCvTemplate(root));
  assert.equal(rel, "templates/My Pack/cv-template.mine.html");

  assert.equal(cvTemplateAbsolute({ cvTemplate: rel, codeRoot: root }), path.join(root, rel));
  const prompt = buildPrompt({ kind: "pdf", input: "018", memory: "", today: "2026-08-04", cvTemplate: rel });
  assert.ok(!prompt.includes(rel), "the prompt no longer names the template file");
});

test("an unresolvable checkout yields the base template rather than throwing", async () => {
  // Given a root with no cv-templates.mjs at all — an older checkout, or a
  // data-only install. A failed run is worse than an untailored CV.
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cv-template-empty-")));

  assert.equal(await resolveCvTemplate(root), BASE_CV_TEMPLATE);
});

test("a template in the data root's user layer reaches the prompt relative to the data root", { skip: !coreUsable }, async () => {
  // Given a data root kept apart from the checkout (#524's split layout), whose
  // user-template directory holds the named template (#5777) and whose profile
  // selects it. Where that directory sits is the core's rule, so it is asked for
  // here rather than spelled out: DEFAULT_USER_TEMPLATES_DIR() reads the data
  // root per call, so the env set around it is the one it uses.
  const dataRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cv-template-data-")));
  const root = fakeCheckout({ named: false, profileAt: path.join(dataRoot, "config", "profile.yml") });
  const { DEFAULT_USER_TEMPLATES_DIR } = await import(path.join(CORE, "cv-templates.mjs"));
  const userDir = await asDashboard(root, undefined, () => DEFAULT_USER_TEMPLATES_DIR(), { dataRoot });
  fs.mkdirSync(userDir, { recursive: true });
  fs.writeFileSync(path.join(userDir, "cv-template.mine.html"), "{{NAME}}{{EXPERIENCE}}{{EDUCATION}}");
  const expected = path.relative(dataRoot, path.join(userDir, "cv-template.mine.html")).split(path.sep).join("/");

  // When the dashboard resolves it the way the route does
  const rel = await asDashboard(root, undefined, () => resolveCvTemplate(root, dataRoot), { dataRoot });

  // Then the path is relative to the data root, which is the worker's cwd, and
  // not a `../` climb out of the checkout that the prompt's guard refuses
  assert.equal(rel, expected);

  // And the directory the prompt checks it against is the core's, relativized the same way
  const userTemplatesDir = await asDashboard(root, undefined, () => resolveUserTemplatesDir(root, dataRoot), { dataRoot });
  assert.equal(userTemplatesDir, path.posix.dirname(expected));

  const prompt = buildPrompt({ kind: "pdf", input: "018", memory: "", today: "2026-08-04", cvTemplate: rel, userTemplatesDir, codeRoot: root });
  assert.equal(
    cvTemplateAbsolute({ cvTemplate: rel, userTemplatesDir, codeRoot: root, dataRoot }),
    path.join(dataRoot, expected),
  );
  assert.ok(!prompt.includes(expected), "the prompt must not name the template file");
  assert.ok(!prompt.includes(`${root}/${expected}`), "a user template must not be anchored to the checkout");
  fs.rmSync(dataRoot, { recursive: true, force: true });
});
