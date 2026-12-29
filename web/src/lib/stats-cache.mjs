import fs from "node:fs";
import path from "node:path";

/**
 * Reuse the result of an expensive run until its inputs change.
 *
 * `token()` describes the current inputs (file stamps, the date, ...). A
 * result is reused while the token stays the same. Calls that arrive while a
 * run for the same token is going share that run. A run that throws answers
 * `fallback(err)`, which is never kept. Any other result is kept only when
 * `keep(result)` is true and the token is still the same once the run
 * finishes, so an input that changed during the run is read again next call.
 *
 * @template T
 * @param {{ keep?: (value: T) => boolean, fallback: (err: unknown) => T }} options
 * @returns {(token: () => string, run: () => Promise<T>) => Promise<T>}
 */
export function createRunCache({ keep = () => true, fallback }) {
  /** @type {{ token: string, value: T } | null} */
  let cached = null;
  /** @type {{ token: string, value: Promise<T> } | null} */
  let inFlight = null;

  return function get(token, run) {
    const current = token();
    if (cached && cached.token === current) return Promise.resolve(cached.value);
    if (!inFlight || inFlight.token !== current) {
      /** @type {{ token: string, value: Promise<T> }} */
      const entry = { token: current, value: Promise.resolve() };
      // The run is recorded before its result reaches any caller, so a call
      // made right after awaiting it already sees the cached result.
      let failed = false;
      entry.value = Promise.resolve()
        .then(run)
        .catch((err) => {
          failed = true;
          return fallback(err);
        })
        .then((value) => {
          if (inFlight === entry) inFlight = null;
          try {
            if (!failed && keep(value) && token() === current) cached = { token: current, value };
          } catch {
            // An input that cannot be stamped now: leave the result uncached.
          }
          return value;
        });
      inFlight = entry;
    }
    return inFlight.value;
  };
}

// Relative specifiers in static imports, re-exports, side-effect imports and
// dynamic imports with a literal path. Package and node: imports are skipped:
// they change only when dependencies are reinstalled.
const RELATIVE_IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*)(["'])(\.{1,2}\/[^"']+)\1/g;

/**
 * The entry file and every local module it loads, following relative imports
 * through the whole graph. A module that cannot be read is listed but not
 * followed, so its later appearance still changes a token built from the list.
 *
 * @param {string} entry Absolute path to an .mjs/.js file.
 * @returns {string[]} Absolute paths, entry first, each once.
 */
export function localModules(entry) {
  const seen = new Set([entry]);
  const queue = [entry];
  while (queue.length > 0) {
    const file = /** @type {string} */ (queue.shift());
    let text;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    for (const match of text.matchAll(RELATIVE_IMPORT)) {
      const dep = path.resolve(path.dirname(file), match[2]);
      if (!seen.has(dep)) {
        seen.add(dep);
        queue.push(dep);
      }
    }
  }
  return [...seen];
}

/** @type {Map<string, { modules: string[], token: string }>} */
const graphs = new Map();

/**
 * A token for the current version of `entry` and every local module it loads.
 * The import graph is walked again only when one of those files changes; on
 * other calls this costs one stat per module.
 *
 * @param {string} entry
 * @param {(files: string[]) => string} filesToken Stamps for a list of files.
 * @returns {string}
 */
export function localModulesToken(entry, filesToken) {
  const known = graphs.get(entry);
  if (known) {
    const token = filesToken(known.modules);
    if (token === known.token) return token;
  }
  const modules = localModules(entry);
  const token = filesToken(modules);
  graphs.set(entry, { modules, token });
  return token;
}
