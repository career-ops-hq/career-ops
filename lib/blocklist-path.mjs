/**
 * Where the user's do-not-apply list lives (#8638).
 *
 * The list was called "blacklist" everywhere: `data/blacklist.md`,
 * `CAREER_OPS_BLACKLIST` and `--include-blacklisted`. "Blocklist" says the same
 * thing without the loaded term, so the file, the variable and the flag gain a
 * second spelling. Nothing is renamed for anyone: the old names keep working,
 * and a user who never touches the file keeps the same behaviour, because
 * `data/blacklist.md` is still what is read when no `data/blocklist.md` exists.
 *
 * Order, the same for every reader:
 *   1. `CAREER_OPS_BLOCKLIST`, then `CAREER_OPS_BLACKLIST` (an explicit path
 *      wins over the data root, as it always did);
 *   2. `<data root>/data/blocklist.md`, when it exists;
 *   3. `<data root>/data/blacklist.md`, the name every existing install has.
 *
 * Resolution is a pure path decision: it never creates, moves or renames a
 * file, so a reader that resolves the path and finds nothing still means "no
 * do-not-apply list", exactly as before. A link whose target is gone is not
 * nothing: it resolves like any other list, so the reader can say it is broken.
 */
import { lstatSync } from 'node:fs';
import { join } from 'node:path';

export const BLOCKLIST_FILENAME = 'blocklist.md';
export const LEGACY_BLOCKLIST_FILENAME = 'blacklist.md';

/**
 * Whether a run should let do-not-apply matches through for auditing.
 * `--include-blocklisted` is the same switch under the list's newer name, so
 * both scanners read it here instead of repeating the pair (#8638).
 *
 * @param {string[]} argv command-line arguments
 * @returns {boolean}
 */
export function includeBlocklisted(argv) {
  return argv.includes('--include-blacklisted') || argv.includes('--include-blocklisted');
}

/** Whether anything is at the path, a link whose target is gone included. */
function entryExists(path) {
  try {
    return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
  } catch {
    return false;
  }
}

/**
 * Resolve the user's do-not-apply list for one data root.
 *
 * @param {string} dataRoot - Career-ops root; the list lives under `<dataRoot>/data`.
 * @param {{env?: Record<string, string|undefined>, exists?: (p: string) => boolean}} [options]
 *   `env` defaults to `process.env`; `exists` is there so a test can
 *   describe a data root without writing one.
 * @returns {string} The path to read. It may not exist.
 */
export function resolveBlocklistPath(dataRoot, { env = process.env, exists = entryExists } = {}) {
  const override = env.CAREER_OPS_BLOCKLIST || env.CAREER_OPS_BLACKLIST;
  if (override) return override;
  const dataDir = join(dataRoot, 'data');
  const preferred = join(dataDir, BLOCKLIST_FILENAME);
  if (exists(preferred)) return preferred;
  return join(dataDir, LEGACY_BLOCKLIST_FILENAME);
}
