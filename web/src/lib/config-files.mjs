// Read-only view of the user's effective config files for the Config page.
// Plain .mjs so `node --test` covers the redaction and the data-root scoping.
import fs from "node:fs";
import path from "node:path";
import * as yaml from "js-yaml";
import { loadYaml } from "./core/yaml-document.mjs";
import { realInside, resolveInside } from "./safe-path.mjs";

export const REDACTED = "[redacted]";
export const FROM_ENV = "[set from environment]";

const SECRET_WORDS = new Set([
  "token", "tokens", "key", "keys", "apikey", "secret", "secrets",
  "password", "passwords", "passwd", "cookie", "cookies",
]);

/** True when a mapping key names a secret: a whole word of the key, so
 *  `api_key`, `apiKey` and `refresh_token` match and `keywords` does not. */
export function isSecretKey(key) {
  const words = String(key)
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/);
  return words.some((w) => SECRET_WORDS.has(w));
}

const ENV_REF = /\$\{[A-Za-z_][A-Za-z0-9_]*\}|^\$[A-Z_][A-Z0-9_]*$|^env:/;

function redactString(value) {
  if (ENV_REF.test(value)) return FROM_ENV;
  // A secret can ride in a URL query string (`?token=...`).
  return value.replace(/([?&])([^=&#\s]+)=([^&#\s]*)/g, (m, sep, name) =>
    isSecretKey(name) ? `${sep}${name}=${REDACTED}` : m,
  );
}

/** Deep copy of `value` with secret-named keys and env references redacted. */
export function redactConfig(value) {
  if (Array.isArray(value)) return value.map(redactConfig);
  if (value && typeof value === "object" && !(value instanceof Date)) {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = isSecretKey(k) && v !== null && v !== "" ? REDACTED : redactConfig(v);
    }
    return out;
  }
  if (typeof value === "string") return redactString(value);
  return value;
}

/**
 * Read one config file, confined to `root` (the user's data folder).
 * Returns { status: "ok", text, doc } | { status: "missing" | "outside" } | { status: "error", error }.
 * The text is the redacted document re-dumped as YAML, so comments in the
 * source (which can hold a pasted key) never reach the page.
 * @param {string} root
 * @param {string} file
 * @param {{ format?: string, pick?: string }} [opts]
 */
export function readConfigFile(root, file, { format = "yaml", pick } = {}) {
  if (!resolveInside(root, file)) return { status: "outside" };
  if (!fs.existsSync(path.resolve(root, file))) return { status: "missing" };
  const real = realInside(root, file);
  if (!real) return { status: "outside" };
  let doc;
  try {
    const text = fs.readFileSync(real, "utf8");
    doc = format === "json" ? JSON.parse(text) : loadYaml(text);
  } catch (e) {
    return { status: "error", error: e instanceof Error ? e.message.split("\n")[0] : String(e) };
  }
  if (pick && doc && typeof doc === "object") doc = { [pick]: doc[pick] ?? [] };
  const safe = redactConfig(doc ?? {});
  return { status: "ok", text: yaml.dump(safe, { lineWidth: 120, noRefs: true }), doc: safe };
}

/** Names of the CAREER_OPS_* environment flags that are set; values never leave the server. */
export function careerOpsEnvFlags(env = process.env) {
  return Object.keys(env)
    .filter((k) => k.startsWith("CAREER_OPS_") && env[k] !== undefined && env[k] !== "")
    .sort();
}
