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

function secretQueryName(name) {
  if (isSecretKey(name)) return true;
  try {
    return isSecretKey(decodeURIComponent(name));
  } catch {
    return true; // a malformed escape hides what the name is
  }
}

function redactString(value) {
  if (ENV_REF.test(value)) return FROM_ENV;
  // Credentials in the user part of a URL (`https://user:pass@host/`).
  let out = value.replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^/?#\s]+@/gi, `$1${REDACTED}@`);
  // A secret can ride in a URL query string (`?token=...`).
  out = out.replace(/([?&])([^=&#\s]+)=([^&#\s]*)/g, (m, sep, name) =>
    secretQueryName(name) ? `${sep}${name}=${REDACTED}` : m,
  );
  return out;
}

/** Deep copy of `value` with secret-named keys and env references redacted. */
export function redactConfig(value, seen = new Set()) {
  if (Array.isArray(value) || (value && typeof value === "object" && !(value instanceof Date))) {
    if (seen.has(value)) throw new RangeError("config contains a self-referencing alias");
    seen.add(value);
    let out;
    if (Array.isArray(value)) {
      out = value.map((v) => redactConfig(v, seen));
    } else {
      out = {};
      for (const [k, v] of Object.entries(value)) {
        out[k] = isSecretKey(k) && v !== null && v !== "" ? REDACTED : redactConfig(v, seen);
      }
    }
    seen.delete(value);
    return out;
  }
  if (typeof value === "string") return redactString(value);
  return value;
}

/**
 * Fields the Config page may show from a section of profile.yml. A section
 * named here keeps only its listed keys, so the walk-away minimum and the
 * current package (and any field added later) stay on the server.
 */
export const PROFILE_ALLOW = Object.freeze({
  compensation: Object.freeze(["target_range", "currency", "location_flexibility"]),
});

function applyAllow(doc, allow) {
  const out = { ...doc };
  for (const [section, keys] of Object.entries(allow)) {
    if (!(section in out)) continue;
    const value = out[section];
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      delete out[section];
      continue;
    }
    out[section] = Object.fromEntries(Object.entries(value).filter(([k]) => keys.includes(k)));
  }
  return out;
}

// Open the checked path without following a final symlink, then confirm that the
// handle is the file the path still resolves to inside `root`, and read the handle.
function readConfined(root, file, real) {
  const fd = fs.openSync(real, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const opened = fs.fstatSync(fd);
    const again = realInside(root, file);
    if (!again) return null;
    const now = fs.statSync(again);
    if (now.ino !== opened.ino || now.dev !== opened.dev) return null;
    return fs.readFileSync(fd, "utf8");
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Read one config file, confined to `root` (the user's data folder).
 * Returns { status: "ok", text, doc } | { status: "missing" | "outside" } | { status: "error", error }.
 * The text is the redacted document re-dumped as YAML, so comments in the
 * source (which can hold a pasted key) never reach the page.
 * @param {string} root
 * @param {string} file
 * @param {{ format?: string, pick?: string, allow?: Record<string, readonly string[]> }} [opts]
 */
export function readConfigFile(root, file, { format = "yaml", pick, allow } = {}) {
  if (!resolveInside(root, file)) return { status: "outside" };
  if (!fs.existsSync(path.resolve(root, file))) return { status: "missing" };
  const real = realInside(root, file);
  if (!real) return { status: "outside" };
  let safe;
  try {
    const text = readConfined(root, file, real);
    if (text === null) return { status: "outside" };
    let doc = format === "json" ? JSON.parse(text) : loadYaml(text);
    if (pick && doc && typeof doc === "object") doc = { [pick]: doc[pick] ?? [] };
    if (allow && doc != null) {
      // An allowlist only filters a mapping, so any other root would show unfiltered.
      if (typeof doc !== "object" || Array.isArray(doc)) return { status: "error", error: "Could not show this file: its top level is not a mapping." };
      doc = applyAllow(doc, allow);
    }
    safe = redactConfig(doc ?? {});
  } catch (e) {
    // A parser message can quote a piece of the file, so only the line number is kept.
    const line = Number.isInteger(e?.mark?.line) ? e.mark.line + 1 : null;
    return { status: "error", error: `Could not parse this file.${line ? ` Check line ${line}.` : ""}` };
  }
  return { status: "ok", text: yaml.dump(safe, { lineWidth: 120, noRefs: true }), doc: safe };
}

/** Path of config/privacy.yml for a data root, as lib/privacy-guard.mjs resolves it. */
export function privacyConfigPath(root, env = process.env) {
  const override = env.CAREER_OPS_PRIVACY?.trim();
  if (!override) return path.join(root, "config", "privacy.yml");
  return path.isAbsolute(override) ? override : path.resolve(root, override);
}

/** Names of the CAREER_OPS_* environment flags that are set; values never leave the server. */
export function careerOpsEnvFlags(env = process.env) {
  return Object.keys(env)
    .filter((k) => k.startsWith("CAREER_OPS_") && env[k] !== undefined && env[k] !== "")
    .sort();
}
