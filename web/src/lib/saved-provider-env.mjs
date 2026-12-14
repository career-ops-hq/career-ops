import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveCodeRoot } from "./core/code-root.mjs";
import { resolveDataRoot } from "./core/data-root.mjs";

/** @type {Record<string, string>} */
export const ALLOWED_PROVIDERS = Object.freeze({
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  google: "GEMINI_API_KEY",
  gemini: "GEMINI_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
});

export const ALLOWED_PROVIDER_ENV_KEYS = Object.freeze(
  Array.from(new Set(Object.values(ALLOWED_PROVIDERS))),
);

/**
 * Extract the key name from an env line using the exact whitespace/comment
 * rules of `parseEnvFile`, or `null` for blanks/comments/invalid lines.
 *
 * @param {string} rawLine
 * @returns {string | null}
 */
function parsedAssignmentKey(rawLine) {
  const line = rawLine.trim();
  if (!line || line.startsWith("#")) return null;
  const eq = line.indexOf("=");
  if (eq <= 0) return null;
  const key = line.slice(0, eq).trim();
  return key || null;
}

/**
 * Parse simple KEY=VALUE lines from `.career-ops.env`.
 *
 * @param {string} content
 * @returns {Record<string, string>}
 */
export function parseEnvFile(content) {
  /** @type {Record<string, string>} */
  const vars = Object.create(null);
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    const key = parsedAssignmentKey(rawLine);
    if (!key) continue;
    const eq = line.indexOf("=");
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    vars[key] = value;
  }
  return vars;
}

/**
 * Replace every assignment that `parseEnvFile` recognizes for `keyName` with a
 * single canonical `${keyName}=${value}` line (removing duplicate assignments),
 * or append one when absent.
 *
 * @param {string} existingContent
 * @param {string} keyName
 * @param {string} value
 * @returns {string}
 */
export function upsertEnvVar(existingContent, keyName, value) {
  const lines = existingContent
    .split(/\r?\n/)
    .filter((l, idx, arr) => idx < arr.length - 1 || l.length > 0);
  const replacement = `${keyName}=${value}`;
  let replaced = false;
  /** @type {string[]} */
  const nextLines = [];
  for (const line of lines) {
    if (parsedAssignmentKey(line) === keyName) {
      if (!replaced) {
        nextLines.push(replacement);
        replaced = true;
      }
      continue;
    }
    nextLines.push(line);
  }
  if (!replaced) {
    nextLines.push(replacement);
  }
  return nextLines.join("\n") + "\n";
}

function resolveSavedEnvRoot(options, env) {
  const cwdRoot = typeof options?.cwd === "string" ? options.cwd.trim() : "";
  if (cwdRoot) return cwdRoot;
  const coreRoot = resolveCodeRoot(process.cwd(), env);
  return resolveDataRoot(
    coreRoot,
    (p) => {
      try {
        return fs.readFileSync(p, "utf8");
      } catch {
        return null;
      }
    },
    env,
    path.resolve,
    path.join,
    { homedir: os.homedir, realpath: fs.realpathSync, platform: process.platform },
  );
}

/**
 * Load saved provider API keys from `<root>/.career-ops.env` into `options.env`
 * for any allowed provider env var not already set cleanly in `env`.
 *
 * @template {{ cwd?: string | URL, env?: NodeJS.ProcessEnv }} T
 * @param {T} options
 * @returns {T}
 */
export function withSavedProviderEnv(options) {
  const env = options?.env ?? process.env;
  const root = resolveSavedEnvRoot(options, env);
  if (!root) return options;

  const envPath = path.join(root, ".career-ops.env");
  let content;
  try {
    content = fs.readFileSync(envPath, "utf8");
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err)?.code === "ENOENT") return options;
    const message = err instanceof Error ? err.message : "could not read .career-ops.env";
    throw new Error(`saved_provider_env: ${envPath}: ${message}`);
  }

  const fileVars = parseEnvFile(content);
  /** @type {Record<string, string>} */
  const additions = {};
  for (const key of ALLOWED_PROVIDER_ENV_KEYS) {
    const existing = typeof env[key] === "string" ? env[key].trim() : "";
    const saved = typeof fileVars[key] === "string" ? fileVars[key].trim() : "";
    if (!existing && saved) {
      additions[key] = saved;
    }
  }
  if (Object.keys(additions).length === 0) return options;
  return { ...options, env: { ...env, ...additions } };
}
