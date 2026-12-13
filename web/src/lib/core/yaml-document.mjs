/**
 * yaml-document.mjs — the web's copy of the core's lib/yaml-document.mjs.
 *
 * js-yaml 5 throws on empty and comment-only text, where js-yaml 4 returned
 * undefined. A comment-only config/profile.yml or portals.yml is an empty
 * config, not a parse error, so every YAML read under web/ goes through
 * loadYaml() below. tests/yaml-empty-document.test.mjs in the root suite fails
 * when a tracked file under web/ calls js-yaml's load directly, and checks this
 * copy against the core helper.
 *
 * A copy, not an import: Turbopack's root is pinned to web/ and refuses modules
 * outside it (see next.config.mjs and profile-path.mjs's header).
 */
import * as yaml from "js-yaml";

/**
 * True when `text` holds anything besides blank lines and comments.
 *
 * @param {string | null | undefined} text
 * @returns {boolean}
 */
export function hasYamlContent(text) {
  return String(text ?? "").split(/\r\n?|\n/).some((line) => {
    const t = line.trim();
    return t !== "" && !t.startsWith("#");
  });
}

/**
 * Parse one YAML document. Empty and comment-only text yields null; malformed
 * YAML still throws.
 *
 * @param {string | null | undefined} text
 * @param {import("js-yaml").LoadOptions} [options]
 * @returns {unknown}
 */
export function loadYaml(text, options) {
  return hasYamlContent(text) ? yaml.load(String(text), options) : null;
}
