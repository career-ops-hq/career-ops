import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { resolveCodeRoot } from "./core/code-root.mjs";
import { parseEnvFile } from "./saved-provider-env.mjs";

/**
 * Dynamically load core plugin modules from `codeRoot` so Turbopack builds keep
 * root `.mjs` modules external while `node --test` and Next.js server routes
 * call `plugins/_engine.mjs`, `plugins/_lock.mjs`, and `plugins.mjs` directly.
 *
 * @param {string} [codeRoot]
 */
async function loadCorePluginModules(codeRoot = resolveCodeRoot(process.cwd(), process.env)) {
  const engineFile = path.join(/* turbopackIgnore: true */ codeRoot, "plugins", "_engine.mjs");
  const lockFile = path.join(/* turbopackIgnore: true */ codeRoot, "plugins", "_lock.mjs");
  const cliFile = path.join(/* turbopackIgnore: true */ codeRoot, "plugins.mjs");

  const [engine, lock, cli] = await Promise.all([
    import(/* webpackIgnore: true */ pathToFileURL(engineFile).href),
    import(/* webpackIgnore: true */ pathToFileURL(lockFile).href),
    import(/* webpackIgnore: true */ pathToFileURL(cliFile).href),
  ]);
  return { engine, lock, cli };
}

function readPluginsConfigError(dataRoot, pluginConfigListError) {
  const rel = path.join("config", "plugins.yml");
  const file = path.join(dataRoot, rel);
  let raw = null;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (err) {
    if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
      return null;
    }
    return `Failed to read config/plugins.yml: ${err instanceof Error ? err.message : String(err)}`;
  }
  return pluginConfigListError(raw, "config/plugins.yml");
}

/**
 * Read `<dataRoot>/.env` fresh on each request without mutating `process.env`.
 * Existing process environment variables keep precedence over file values.
 *
 * @param {string} dataRoot
 * @param {Record<string, string | undefined>} [baseEnv]
 * @returns {Record<string, string | undefined>}
 */
export function readPluginRequestEnv(dataRoot, baseEnv = process.env) {
  const envFile = path.join(dataRoot, ".env");
  /** @type {Record<string, string>} */
  let fileVars = {};
  try {
    fileVars = parseEnvFile(fs.readFileSync(envFile, "utf8"));
  } catch {
    // Missing or unreadable .env leaves baseEnv untouched.
  }
  return { ...fileVars, ...baseEnv };
}

/**
 * Determine whether a plugin has already been consented/approved in the CLI
 * (`node plugins.mjs enable <id> --confirm` or `trust <id>`), recorded in
 * `plugins.lock` without unapproved capability expansion or local tampering.
 *
 * @param {object} manifest
 * @param {object | undefined} lockEntry
 * @param {{ diffPlugin: Function }} lock
 * @param {"bundled" | "local"} source
 */
export function isPluginApprovedForEnable(manifest, lockEntry, lock, source) {
  if (!lockEntry || typeof lockEntry !== "object") return false;
  if (!lockEntry.consent || typeof lockEntry.consent.acceptedAt !== "string" || !lockEntry.consent.acceptedAt.trim()) {
    return false;
  }
  try {
    const diff = lock.diffPlugin(manifest, lockEntry);
    if (diff.status === "unpinned" || diff.status === "surface-widened") {
      return false;
    }
    if (diff.status === "drift-nobump" && source === "local") {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Read discovered plugins, `config/plugins.yml` state via `pluginStatus()`,
 * live `<dataRoot>/.env` status, CLI approval state from `plugins.lock`, and
 * read-only runtime integrity refusals via `checkPluginIntegrity()`.
 *
 * @param {{ dataRoot: string; codeRoot?: string }} opts
 */
export async function listPluginStatuses({
  dataRoot,
  codeRoot = resolveCodeRoot(process.cwd(), process.env),
}) {
  const { engine, lock, cli } = await loadCorePluginModules(codeRoot);
  const configError = readPluginsConfigError(dataRoot, cli.pluginConfigListError);
  if (configError) {
    return { ok: false, status: 500, error: configError };
  }

  const requestEnv = readPluginRequestEnv(dataRoot, process.env);
  const cfg = await engine.loadPluginConfig(dataRoot);
  const overridden = engine.resolveSuccessorIds(codeRoot, dataRoot);
  const manifests = engine.discoverPlugins(engine.pluginRoots(codeRoot, dataRoot), overridden);
  const lockData = lock.readLock(dataRoot, codeRoot);

  const plugins = manifests.map((manifest) => {
    const status = engine.pluginStatus(manifest, cfg, requestEnv);
    const source = engine.pluginSource(manifest, codeRoot);
    const lockEntry = lockData.plugins?.[manifest.id];
    const approved = isPluginApprovedForEnable(manifest, lockEntry, lock, source);
    const integrity = status.enabled
      ? engine.checkPluginIntegrity(manifest, codeRoot, dataRoot)
      : { eligible: true, reason: null };
    const active = status.enabled && integrity.eligible;
    return {
      id: manifest.id,
      name: manifest.name,
      description: manifest.description,
      enabled: status.configured,
      active,
      hooks: manifest.hooks,
      requiredEnv: manifest.requiredEnv,
      missingEnv: status.missingEnv,
      configured: status.missingEnv.length === 0,
      approved,
      blockedReason: status.enabled && !integrity.eligible ? integrity.reason : null,
    };
  });

  return { ok: true, plugins };
}

/**
 * Persist a plugin's enabled flag to `config/plugins.yml` via `setPluginEnabled()`
 * from `plugins.mjs`. Disabling is always allowed; enabling from the web requires
 * prior CLI approval recorded in `plugins.lock`.
 *
 * @param {{ dataRoot: string; codeRoot?: string; pluginId: string; enabled: boolean }} opts
 */
export async function setPluginEnabledState({
  dataRoot,
  codeRoot = resolveCodeRoot(process.cwd(), process.env),
  pluginId,
  enabled,
}) {
  const { engine, lock, cli } = await loadCorePluginModules(codeRoot);
  const configError = readPluginsConfigError(dataRoot, cli.pluginConfigListError);
  if (configError) {
    return { ok: false, status: 500, error: configError };
  }

  const overridden = engine.resolveSuccessorIds(codeRoot, dataRoot);
  const manifests = engine.discoverPlugins(engine.pluginRoots(codeRoot, dataRoot), overridden);
  const manifest = manifests.find((m) => m.id === pluginId);
  if (!manifest) {
    return { ok: false, status: 400, error: `Unknown plugin ID: ${pluginId}` };
  }

  if (enabled) {
    const source = engine.pluginSource(manifest, codeRoot);
    const lockData = lock.readLock(dataRoot, codeRoot);
    const lockEntry = lockData.plugins?.[manifest.id];
    if (!isPluginApprovedForEnable(manifest, lockEntry, lock, source)) {
      return {
        ok: false,
        status: 403,
        error: `Plugin "${pluginId}" is not approved yet. Run \`node plugins.mjs enable ${pluginId}\` in the command line first.`,
      };
    }
  }

  // Delegate config/plugins.yml update to plugins.mjs:setPluginEnabled
  // (merges per-plugin settings, preserves symlinks/mode, and writes atomically).
  cli.setPluginEnabled(dataRoot, pluginId, enabled);

  return { ok: true, pluginId, enabled };
}
