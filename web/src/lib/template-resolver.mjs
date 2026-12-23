import path from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Load the core cv-templates.mjs module.
 * @param {string} codeRoot absolute path to the career-ops checkout
 */
export async function loadResolver(codeRoot) {
  return import(/* webpackIgnore: true */ pathToFileURL(path.join(codeRoot, "cv-templates.mjs")).href);
}
