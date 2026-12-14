import fs from "node:fs";
import path from "node:path";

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
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    if (key) vars[key] = value;
  }
  return vars;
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
  const envRoot = typeof env.CAREER_OPS_ROOT === "string" ? env.CAREER_OPS_ROOT.trim() : "";
  const cwdRoot = typeof options?.cwd === "string" ? options.cwd : "";
  const root = envRoot || cwdRoot;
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
