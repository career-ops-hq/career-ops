import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import * as yaml from "js-yaml";
import { loadYaml } from "./core/yaml-document.mjs";

/**
 * A configuration error that lets the route distinguish a broken user-layer
 * file (409: the user must repair it) from an installation/read failure (500).
 */
export class PortalsConfigError extends Error {
  /**
   * @param {string} message
   * @param {"invalid-user-config" | "read-failed" | "invalid-template"} kind
   * @param {unknown} [cause]
   */
  constructor(message, kind, cause) {
    super(message, { cause });
    this.name = "PortalsConfigError";
    this.kind = kind;
  }
}

/**
 * Absolute portals.yml path: CAREER_OPS_PORTALS when set, else <root>/portals.yml.
 * Plain .mjs so the .mjs readers (workplace-policy.mjs) share it with career-ops.ts.
 *
 * @param {string} root Absolute data root (careerOpsRoot()).
 * @param {Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function portalsConfigPath(root, env = process.env) {
  const override = env.CAREER_OPS_PORTALS?.trim();
  return override ? path.resolve(override) : path.join(root, "portals.yml");
}

/**
 * Env for a child process spawned from a different cwd: resolve a relative
 * CAREER_OPS_PORTALS against the web process's cwd so both read the same file.
 *
 * @param {string} cwd
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {NodeJS.ProcessEnv}
 */
export function portalsChildEnv(cwd, env = process.env) {
  const override = env.CAREER_OPS_PORTALS?.trim();
  if (!override || path.isAbsolute(override)) return env;
  return { ...env, CAREER_OPS_PORTALS: path.resolve(cwd, override) };
}

/** @param {unknown} value */
export function isMapping(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Load portals.yml without treating parse/read failures as a missing file.
 * The shipped template is used only when the user-layer file is absent.
 *
 * @param {string} file
 * @param {string} templateFile
 * @returns {{ doc: Record<string, unknown>, seeded: boolean, source: string }}
 */
export function loadPortalsDocument(file, templateFile) {
  let source;
  let seeded = false;

  try {
    source = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (!error || typeof error !== "object" || error.code !== "ENOENT") {
      throw new PortalsConfigError("could not read portals.yml", "read-failed", error);
    }

    seeded = true;
    try {
      source = fs.readFileSync(templateFile, "utf8");
    } catch (templateError) {
      throw new PortalsConfigError("could not read portals template", "read-failed", templateError);
    }
  }

  let parsed;
  try {
    parsed = loadYaml(source);
  } catch (error) {
    throw new PortalsConfigError(
      seeded ? "portals template contains invalid YAML" : "portals.yml contains invalid YAML",
      seeded ? "invalid-template" : "invalid-user-config",
      error,
    );
  }

  if (!isMapping(parsed)) {
    throw new PortalsConfigError(
      seeded ? "portals template must contain a YAML mapping" : "portals.yml must contain a YAML mapping",
      seeded ? "invalid-template" : "invalid-user-config",
    );
  }

  return { doc: parsed, seeded, source };
}

/**
 * Return a merge-safe document that changes only the filters owned by the web
 * onboarding flow. All scanner sources and user customizations are preserved.
 *
 * @param {Record<string, unknown>} doc
 * @param {string[]} roles
 * @param {string[] | undefined} locations
 */
export function mergePortalFilters(doc, roles, locations) {
  const merged = { ...doc };
  const titleFilter = isMapping(doc.title_filter) ? { ...doc.title_filter } : {};
  titleFilter.positive = [...roles];
  merged.title_filter = titleFilter;

  if (locations?.length) {
    const locationFilter = isMapping(doc.location_filter) ? { ...doc.location_filter } : {};
    locationFilter.allow = [...locations];
    merged.location_filter = locationFilter;
  }

  return merged;
}

const isBlank = (value) => value === undefined || value === null
  || (typeof value === "string" && value.trim() === "")
  || (Array.isArray(value) && value.every(isBlank))
  || (isMapping(value) && Object.values(value).every(isBlank));

/**
 * Which scan targets a save may set without replacing one the user has.
 *
 * Titles are free when title_filter.positive holds nothing, or exactly the list
 * the shipped template holds: a copied, unedited example, not a choice. Any
 * other value is the user's, also a shape the scanner does not read. The
 * location filter is free under the same rule, but only together with the
 * titles: no location filter means "everywhere", so adding one next to titles
 * the user chose would hide jobs they see today.
 *
 * @param {Record<string, unknown>} doc portals.yml
 * @param {Record<string, unknown>} template the shipped example; {} when it cannot be read
 * @returns {{ titles: boolean, locations: boolean }}
 */
export function unsetPortalFilters(doc, template) {
  const titlesOf = (from) => (isMapping(from.title_filter) ? from.title_filter.positive : from.title_filter);
  const free = (value, example) => isBlank(value) || isDeepStrictEqual(value, example);
  const titles = free(titlesOf(doc), titlesOf(template));
  return { titles, locations: titles && free(doc.location_filter, template.location_filter) };
}

/** @param {string} templateFile */
function readTemplateDocument(templateFile) {
  try {
    const parsed = loadYaml(fs.readFileSync(templateFile, "utf8"));
    return isMapping(parsed) ? parsed : {};
  } catch {
    return {}; // Nothing to compare with, so every saved value counts as the user's.
  }
}

const isTopLevelKey = (line) => /^[^\s#-]/.test(line);
const isNote = (line) => line.trim() === "" || line.trim().startsWith("#");
const indentOf = (line) => line.length - line.trimStart().length;

/**
 * Replace (or add) one list, `section.key`, in portals.yml text, line by line,
 * so every other line, comments included, stays byte-for-byte. Returns null
 * for a shape this edit does not handle (a flow-style section, a scalar
 * value), so the caller can fall back. The new text is built as an array: a
 * long list spread into push() or splice() exceeds the engine's argument limit.
 *
 * @param {string[]} lines
 * @param {string} section
 * @param {string} key
 * @param {string[]} items
 * @returns {string[] | null}
 */
function setListInText(lines, section, key, items) {
  const head = lines.findIndex((l) => new RegExp(`^${section}:\\s*(#.*)?$`).test(l));
  if (head < 0) {
    if (lines.some((l) => l.startsWith(`${section}:`))) return null; // flow style or a value on the same line
    while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
    return [...lines, `${section}:`, `  ${key}:`, ...items.map((i) => `    - ${JSON.stringify(i)}`), ""];
  }
  let end = head + 1;
  while (end < lines.length && !isTopLevelKey(lines[end])) end++;
  const child = lines.slice(head + 1, end).find((l) => !isNote(l));
  const childIndent = child ? " ".repeat(indentOf(child)) : "  ";
  const at = lines.findIndex((l, i) => i > head && i < end && l.startsWith(`${childIndent}${key}:`));
  if (at < 0) {
    return [
      ...lines.slice(0, head + 1),
      `${childIndent}${key}:`,
      ...items.map((i) => `${childIndent}  - ${JSON.stringify(i)}`),
      ...lines.slice(head + 1),
    ];
  }
  const value = lines[at].slice(childIndent.length + key.length + 1).replace(/\s+#.*$/, "").trim();
  if (value !== "" && !/^\[.*\]$/.test(value)) return null;
  // The list's own lines: everything more indented than the key, up to its last
  // item. Notes between items stay (ahead of the new items, as onboard-write.mjs
  // keeps them); notes after the last item are left where they are.
  let last = at;
  for (let i = at + 1; i < end; i++) {
    if (isNote(lines[i])) continue;
    const sameIndentItem = indentOf(lines[i]) === childIndent.length && lines[i].trimStart().startsWith("- ");
    if (indentOf(lines[i]) <= childIndent.length && !sameIndentItem) break;
    last = i;
  }
  const body = lines.slice(at + 1, last + 1);
  const firstItem = body.find((l) => !isNote(l));
  const itemIndent = firstItem ? " ".repeat(indentOf(firstItem)) : `${childIndent}  `;
  return [
    ...lines.slice(0, at),
    `${childIndent}${key}:`,
    ...body.filter(isNote),
    ...items.map((i) => `${itemIndent}- ${JSON.stringify(i)}`),
    ...lines.slice(last + 1),
  ];
}

/**
 * portals.yml text with the web-owned filters replaced, keeping every comment
 * and every commented-out company block. A round-trip through yaml.dump would
 * drop all of them (fix-slugs.mjs edits this file as text for the same reason).
 * The result must parse to exactly `mergePortalFilters(doc, ...)`; when it does
 * not, or the file uses a shape the line edit does not handle, this returns
 * null and the caller falls back to serializing the merged document.
 *
 * @param {string} source - the text loadPortalsDocument parsed.
 * @param {string[]} roles
 * @param {string[] | undefined} locations
 * @returns {string | null}
 */
export function patchPortalFiltersText(source, roles, locations) {
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  let lines = source.split(/\r?\n/);
  lines = setListInText(lines, "title_filter", "positive", roles);
  if (lines && locations?.length) lines = setListInText(lines, "location_filter", "allow", locations);
  if (!lines) return null;
  const text = lines.join(eol);
  try {
    const expected = mergePortalFilters(/** @type {Record<string, unknown>} */ (loadYaml(source)), roles, locations);
    return isDeepStrictEqual(loadYaml(text), expected) ? text : null;
  } catch {
    return null;
  }
}

/**
 * @typedef {{ name: string, enabled: boolean, host: string }} WatchedCompany
 */

/**
 * The entries in tracked_companies and job_boards, scanned ones first, so the
 * Portals page can list everything a scan reads before any health check runs.
 *
 * Both sections feed scan.mjs and the verify-portals.mjs sweep, so listing only
 * tracked_companies hid every job_boards entry (Remotive, Platsbanken, The Hub)
 * until "Check portal health" replaced the list, and it reset on the next visit
 * (#9751). `host` is the board's URL host when the entry has one, otherwise the
 * provider id a job_boards entry names, so a provider board is not a blank cell.
 *
 * @param {Record<string, unknown>} doc
 * @returns {WatchedCompany[]}
 */
export function watchedCompanies(doc) {
  const list = [
    ...(Array.isArray(doc.tracked_companies) ? doc.tracked_companies : []),
    ...(Array.isArray(doc.job_boards) ? doc.job_boards : []),
  ];
  /**
   * @param {Record<string, unknown>} entry
   * @returns {string}
   */
  const hostOf = (entry) => {
    for (const url of [entry.careers_url, entry.api, entry.url]) {
      try {
        const host = new URL(String(url)).host;
        if (host) return host;
      } catch {
        // Not a URL: try the next field, then the provider id.
      }
    }
    return typeof entry.provider === "string" ? entry.provider.trim() : "";
  };
  return list
    .filter((c) => isMapping(c) && typeof c.name === "string" && c.name.trim())
    .map((c) => ({ name: c.name.trim(), enabled: c.enabled !== false, host: hostOf(c) }))
    .sort((a, b) => Number(b.enabled) - Number(a.enabled));
}

/**
 * Save the web-owned filters: read portals.yml, patch them in, write it back.
 * With `lockModule` (the core's pipeline-lock.mjs) all three run under the
 * lock `employers-pick --write` and `discover-ats --write` hold on
 * portals.yml, so a board one of them adds between this read and this write
 * is not lost. Without it (a code root with no pipeline-lock.mjs, where no
 * core writer can run), the save runs unlocked, as before.
 *
 * With `onlyIfUnset`, a filter the user already has is left as it is
 * (unsetPortalFilters), decided from the same read the write is based on.
 * `filled` then says which ones were written; when it is neither, the file is
 * not touched.
 *
 * @param {string} file portals.yml
 * @param {string} templateFile the template seeded when portals.yml is absent
 * @param {string[]} roles
 * @param {string[] | undefined} locations
 * @param {{ write: (file: string, text: string) => unknown, lockModule?: string, timeoutMs?: number, onlyIfUnset?: boolean }} options
 * @returns {Promise<{ ok: true, filled?: { titles: boolean, locations: boolean } } | { ok: false, error: "busy" }>} Throws what
 *   loadPortalsDocument() throws, and the write's own error.
 */
export async function savePortalFilters(file, templateFile, roles, locations, { write, lockModule, timeoutMs, onlyIfUnset = false } = {}) {
  const save = () => {
    const { doc, source } = loadPortalsDocument(file, templateFile);
    let filled;
    if (onlyIfUnset) {
      const unset = unsetPortalFilters(doc, readTemplateDocument(templateFile));
      filled = { titles: unset.titles, locations: unset.locations && Boolean(locations?.length) };
      if (!filled.titles) return { ok: /** @type {const} */ (true), filled };
      if (!filled.locations) locations = undefined;
    }
    const text = patchPortalFiltersText(source, roles, locations)
      ?? yaml.dump(mergePortalFilters(doc, roles, locations), { lineWidth: 100, noRefs: true });
    write(file, text);
    return { ok: /** @type {const} */ (true), ...(filled && { filled }) };
  };
  if (!lockModule) return save();
  const mod = await import(/* webpackIgnore: true */ pathToFileURL(lockModule).href);
  if (typeof mod.withPipelineLock !== "function") throw new Error("pipeline-lock.mjs has no withPipelineLock");
  try {
    return await mod.withPipelineLock(file, save, {
      timeoutMs: timeoutMs ?? (Number(process.env.CAREER_OPS_WEB_LOCK_TIMEOUT_MS) || 5_000),
      retryMs: 50,
    });
  } catch (error) {
    if (error && error.name === "LockTimeoutError") return { ok: false, error: "busy" };
    throw error;
  }
}
