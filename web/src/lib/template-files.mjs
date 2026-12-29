import { randomUUID } from "node:crypto";
import { constants, copyFileSync, linkSync, lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { loadResolver } from "./template-resolver.mjs";
import { TemplateRefusal, refusalFrom } from "./template-refusal.mjs";
import { assertInsideUserDir } from "./template-ownership.mjs";

// Duplicate, rename and delete of the user's own templates (#1692). They live in
// data/templates/ under the data root, the directory cv-templates.mjs searches
// for the user layer (#5777), so the updater never touches them. Which templates
// exist and whether one still resolves stay the core's; this module only moves
// files and then asks the resolver whether the result is usable.
//
// A name is listed as soon as its file exists, so a file only gets its final name
// once it is complete. Interrupted at any point, a copy or a rename leaves no
// partial template under the new name, and the same request finishes the job or
// finds it done. The one exception is a disk without hard links: createTemplateFile.

const NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MAX_NAME = 40;
const BASE_NAME = "standard";

/** @param {unknown} name */
export function isValidTemplateName(name) {
  return typeof name === "string" && name.length <= MAX_NAME && name !== BASE_NAME && NAME_RE.test(name);
}

/** @param {string} name */
function assertValidName(name) {
  if (!isValidTemplateName(name)) {
    throw new TemplateRefusal(
      `Template name must be lowercase letters and digits joined by single hyphens, at most ${MAX_NAME} characters, and not "${BASE_NAME}".`,
    );
  }
}

/** @param {any} resolver @param {string} kind @param {string} userDir */
function listing(resolver, kind, userDir) {
  return resolver.listTemplates(kind, { userDir });
}

/**
 * @param {any} resolver @param {string} kind @param {string} userDir @param {string} name
 * @param {{ user?: boolean }} [need]
 */
function findEntry(resolver, kind, userDir, name, { user = false } = {}) {
  const entry = listing(resolver, kind, userDir).find((t) => t.name === name);
  if (!entry) throw new TemplateRefusal(`Template not found: ${String(name).slice(0, 80)}`, 404);
  if (user && entry.layer !== "user") throw new TemplateRefusal("Only your own templates can be changed. Duplicate this one first.");
  return entry;
}

/** @param {any} resolver @param {string} kind @param {string} userDir @param {string} name */
function assertNameFree(resolver, kind, userDir, name) {
  if (listing(resolver, kind, userDir).some((t) => t.name === name)) {
    throw new TemplateRefusal(`A template named "${name}" already exists.`);
  }
}

/**
 * Write a template file under a name nothing uses. The complete text is linked to
 * its final name, which fails if any file is there: one another program has just
 * made, or, on a case-insensitive disk, a "cv-template.Mine.html" the resolver
 * does not list. atomicWrite would replace it. Synchronous, so no other request
 * can take the name between the listing check and the write.
 * @param {any} resolver @param {string} kind @param {string} userDir @param {string} name
 * @param {string} file @param {string} text
 */
function createTemplateFile(resolver, kind, userDir, name, file, text) {
  assertNameFree(resolver, kind, userDir, name);
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${randomUUID()}.tmp`);
  try {
    writeFileSync(tmp, text);
    try {
      linkSync(tmp, file);
    } catch (e) {
      if (e.code === "EEXIST") throw e;
      // No hard links here (exFAT, some network drives). This never replaces a
      // file either, but a server killed during it can leave a partial one.
      copyFileSync(tmp, file, constants.COPYFILE_EXCL);
    }
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
    throw new TemplateRefusal(`A file for a template named "${name}" already exists in your templates.`);
  } finally {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // Hidden and never listed, so it must not hide the outcome of the write.
    }
  }
}

/**
 * Point the manifest header's `name:` at the new template name when it still
 * shows the old one, so two cards are not both called "Modern".
 * @param {string} text @param {string} from @param {string} to @param {(n: string) => string} prettify
 */
function retitle(text, from, to, prettify) {
  return text.replace(/(<!--\s*career-ops-template[\s\S]*?^name:[ \t]*)(.*)$/m, (all, head, shown) =>
    shown.trim() === prettify(from) ? `${head}${prettify(to)}` : all,
  );
}

/**
 * Copy a template, shipped or yours, into the user's templates directory.
 * A pack copies its template file and its sections/. A flat template copies its
 * single file.
 * @param {string} codeRoot core checkout
 * @param {{kind: "cv"|"cover", from: string, name: string, userDir: string}} opts
 */
export async function duplicateTemplate(codeRoot, { kind, from, name, userDir }) {
  assertValidName(name);
  const resolver = await loadResolver(codeRoot);
  const source = findEntry(resolver, kind, userDir, from);
  // Throws for a source that does not resolve itself (missing placeholders, a
  // declared section with no partial), so a broken template is not copied.
  try {
    resolver.resolveTemplate(kind, from, { userDir });
  } catch (e) {
    throw refusalFrom(e, "That template cannot be copied because it does not resolve: ");
  }
  assertNameFree(resolver, kind, userDir, name);

  const prefix = resolver.KINDS[kind].prefix;
  const file = `${prefix}.${name}.html`;
  const text = retitle(await fs.readFile(source.path, "utf8"), from, name, resolver.prettify);

  await fs.mkdir(userDir, { recursive: true });
  if (!source.pack) {
    createTemplateFile(resolver, kind, userDir, name, path.join(userDir, file), text);
    return { name };
  }

  // Build the pack one level further down than the resolver looks for packs, so
  // it is not listed until it is whole, then move it into place in one step.
  const stage = await fs.mkdtemp(path.join(userDir, `.${name}.tmp-`));
  try {
    const staged = path.join(stage, name);
    await fs.mkdir(staged);
    await fs.writeFile(path.join(staged, file), text);
    const sections = path.join(path.dirname(source.path), "sections");
    await fs.cp(sections, path.join(staged, "sections"), { recursive: true }).catch((e) => {
      if (e.code !== "ENOENT") throw e;
    });
    // Checked again with no await from here to the move, so no other request can
    // take the name. A folder under this name that holds no template is not
    // listed, and is never merged into or replaced.
    assertNameFree(resolver, kind, userDir, name);
    const dest = path.join(userDir, name);
    const assertNoFolder = () => {
      if (lstatSync(dest, { throwIfNoEntry: false })) throw new TemplateRefusal(`A folder named "${name}" already exists in your templates.`);
    };
    assertNoFolder();
    try {
      renameSync(staged, dest);
    } catch (e) {
      assertNoFolder(); // another program made it just now
      throw e;
    }
  } finally {
    // A leftover here is hidden and never listed, so failing to remove it must
    // not hide the outcome of the copy.
    await fs.rm(stage, { recursive: true, force: true }).catch(() => {});
  }
  return { name };
}

/**
 * The default the profile names. A profile that cannot be read or parsed does not
 * say, so that is a refusal and not "no default": answering with the base
 * template would let a delete remove the named default, or a rename skip the
 * profile update. A missing profile is still "no default". The refusal carries the
 * original error as its `cause`; only the cause holds a path.
 * @param {any} resolver @param {string} kind @param {string} profilePath
 */
function defaultName(resolver, kind, profilePath) {
  let configured;
  try {
    configured = resolver.loadProfileDefault(kind, { ...(profilePath ? { profilePath } : {}), strict: true });
  } catch (cause) {
    throw new TemplateRefusal("Your profile could not be read, so the default template is unknown. Fix the profile and try again.", 409, { cause });
  }
  return configured ? resolver.kebab(configured) : BASE_NAME;
}

/**
 * Whether the template `to` is already what a rename would write. That is how an
 * interrupted rename looks: the new file is complete and listed, and the old one
 * is still there. Only a regular file counts, because a link could lead back to
 * the template being renamed.
 * @param {any} resolver @param {string} kind @param {string} userDir @param {string} to
 * @param {string} next @param {string} text
 */
function alreadyWritten(resolver, kind, userDir, to, next, text) {
  const listed = listing(resolver, kind, userDir).find((t) => t.name === to);
  return listed?.path === next && lstatSync(next).isFile() && readFileSync(next, "utf8") === text;
}

/**
 * Rename one of the user's own templates. Returns whether it was the default, so
 * the caller can point the profile at the new name.
 * @param {string} codeRoot
 * @param {{kind: "cv"|"cover", name: string, to: string, userDir: string, profilePath?: string}} opts
 * @returns {Promise<{wasDefault: boolean}>}
 */
export async function renameTemplate(codeRoot, opts) {
  return renameTemplateAndFollow(codeRoot, opts, () => {});
}

/**
 * Rename a template and, when it was the default, run `updateProfile` so the
 * profile follows. The order is new file, profile, old file: wherever it stops,
 * the profile names a template that exists, and the same rename finishes the job.
 * If the profile update fails, a new file this call made is removed again. The
 * failure is a 409 refusal that carries the original error as its `cause`; only
 * the cause holds a path.
 * @param {string} codeRoot
 * @param {{kind: "cv"|"cover", name: string, to: string, userDir: string, profilePath?: string}} opts
 * @param {() => Promise<void> | void} updateProfile
 * @returns {Promise<{wasDefault: boolean}>}
 */
export async function renameTemplateAndFollow(codeRoot, { kind, name, to, userDir, profilePath }, updateProfile) {
  assertValidName(to);
  const resolver = await loadResolver(codeRoot);
  const entry = findEntry(resolver, kind, userDir, name, { user: true });
  await assertInsideUserDir(entry, userDir);

  // No await from here on, except for the profile update, so another request
  // cannot take the new name or change the default in between. An unreadable
  // profile refuses here, before anything is written.
  const wasDefault = defaultName(resolver, kind, profilePath) === name;
  const next = path.join(path.dirname(entry.path), `${resolver.KINDS[kind].prefix}.${to}.html`);
  const text = retitle(readFileSync(entry.path, "utf8"), name, to, resolver.prettify);
  const resuming = to !== name && alreadyWritten(resolver, kind, userDir, to, next, text);
  if (!resuming) createTemplateFile(resolver, kind, userDir, to, next, text);
  if (wasDefault) {
    try {
      await updateProfile();
    } catch (cause) {
      try {
        if (!resuming) rmSync(next);
      } catch {
        throw new TemplateRefusal(`The profile could not be updated and still names "${name}". A copy named "${to}" was left behind.`, 409, { cause });
      }
      throw new TemplateRefusal("Nothing was renamed: the profile could not be updated.", 409, { cause });
    }
  }
  try {
    rmSync(entry.path, { force: true });
  } catch (cause) {
    const done = wasDefault ? `"${to}" is now your default template` : `"${to}" was created`;
    throw new TemplateRefusal(`${done}, but "${name}" could not be removed. Delete "${name}" once nothing has it locked or open.`, 409, { cause });
  }
  return { wasDefault };
}

/**
 * Delete one of the user's own templates. The template the profile names as the
 * default is refused: removing it would leave the profile naming a template that
 * falls back to the base one without anyone choosing that.
 * @param {string} codeRoot
 * @param {{kind: "cv"|"cover", name: string, userDir: string, profilePath?: string}} opts
 */
export async function deleteTemplate(codeRoot, { kind, name, userDir, profilePath }) {
  const resolver = await loadResolver(codeRoot);
  const entry = findEntry(resolver, kind, userDir, name, { user: true });
  await assertInsideUserDir(entry, userDir);
  if (defaultName(resolver, kind, profilePath) === name) {
    throw new TemplateRefusal("This is your default template. Make another one the default first.");
  }
  // No await between the default check and this, so a rename that finishes onto
  // this template cannot remove the other copy in between.
  rmSync(entry.path);
  const dir = path.dirname(entry.path);
  if (entry.pack && path.resolve(dir) !== path.resolve(userDir)) {
    const left = (await fs.readdir(dir)).some((f) => /^(cv-template|cover-letter-template)(\.|$)/.test(f));
    if (!left) {
      // Take only what the pack owns: its own sections/ folder. Anything else in
      // the folder (a note, or the shared partials when the template was filed in
      // <userDir>/sections itself) is not ours to erase, so the folder goes only
      // if that leaves it empty.
      await fs.rm(path.join(dir, "sections"), { recursive: true, force: true });
      await fs.rmdir(dir).catch((e) => {
        if (e.code !== "ENOTEMPTY" && e.code !== "EEXIST") throw e;
      });
    }
  }
}
