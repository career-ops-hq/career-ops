/**
 * Pipeline archive: tracker rows the user has put away so they stop showing on
 * the ALL tab. Archiving is a VIEW flag, not a status: the tracker row, its
 * canonical status and its report stay exactly as they are. The flag lives in
 * `data/pipeline-archive.json` (user layer), keyed by applicationKey() so a
 * reused tracker number never inherits another application's archive flag.
 *
 * File shape: {"version": 1, "archived": ["<applicationKey>", ...]}
 */
import { ARCHIVE_MAX_KEYS } from "./pipeline-archive-view.mjs";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

export const ARCHIVE_FILE = path.join("data", "pipeline-archive.json");
const MAX_KEYS = ARCHIVE_MAX_KEYS;
const MAX_KEY_LENGTH = 2000;

/** An applicationKey is a JSON array of five strings. Anything else is refused.
 * @param {unknown} key
 * @returns {key is string}
 */
export function isArchiveKey(key) {
  if (typeof key !== "string" || key.length === 0 || key.length > MAX_KEY_LENGTH) return false;
  try {
    const parsed = JSON.parse(key);
    return Array.isArray(parsed) && parsed.length === 5 && parsed.every((part) => typeof part === "string");
  } catch {
    return false;
  }
}

/** Archived keys from the file's text. An empty file is an empty archive.
 * Malformed content throws: returning [] would let the next archive click
 * overwrite the file with only the new keys and drop everything else.
 * @param {string | null | undefined} text
 * @returns {string[]}
 */
export function parseArchive(text) {
  if (typeof text !== "string" || text.trim() === "") return [];
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`${ARCHIVE_FILE} is not valid JSON`);
  }
  const list = Array.isArray(data) ? data : Array.isArray(data?.archived) ? data.archived : null;
  if (!list) throw new Error(`${ARCHIVE_FILE} has no "archived" list`);
  return [...new Set(list.filter(isArchiveKey))];
}

/** @param {string[]} keys */
export function serializeArchive(keys) {
  return `${JSON.stringify({ version: 1, archived: keys }, null, 2)}\n`;
}

/**
 * @param {string[]} current
 * @param {string[]} keys
 * @param {boolean} archived true = archive, false = restore
 * @returns {{ keys: string[], changed: number }}
 */
export function applyArchive(current, keys, archived) {
  const set = new Set(current);
  let changed = 0;
  for (const key of keys) {
    if (archived && !set.has(key)) {
      set.add(key);
      changed += 1;
    } else if (!archived && set.delete(key)) {
      changed += 1;
    }
  }
  return { keys: [...set], changed };
}

/** A missing file is an empty archive. Any other failure (unreadable file,
 * malformed content) throws so a write can never run on a wrong snapshot.
 * @param {string} root data root
 * @returns {string[]}
 */
export function readArchivedKeys(root) {
  let text;
  try {
    text = fs.readFileSync(path.join(root, ARCHIVE_FILE), "utf8");
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error)?.code === "ENOENT") return [];
    throw error;
  }
  return parseArchive(text);
}

/** Same read for display: keeps the page usable when the file is broken and
 * returns the reason so the page can show it. Writes use readArchivedKeys and refuse.
 * @param {string} root data root
 * @returns {{ keys: string[], error: string | null }}
 */
export function readArchiveForView(root) {
  try {
    return { keys: readArchivedKeys(root), error: null };
  } catch (error) {
    return { keys: [], error: error instanceof Error ? error.message : String(error) };
  }
}

// One server process writes this file; chaining keeps two quick clicks from
// reading the same snapshot and dropping each other's change.
let queue = Promise.resolve();

/**
 * @param {string} root data root
 * @param {unknown} keys
 * @param {boolean} archived
 * @returns {Promise<{ ok: true, changed: number, archived: string[] } | { ok: false, error: "invalid-keys" }>}
 */
export function setArchived(root, keys, archived) {
  if (!Array.isArray(keys) || keys.length === 0 || keys.length > MAX_KEYS || !keys.every(isArchiveKey)) {
    return Promise.resolve({ ok: false, error: "invalid-keys" });
  }
  const run = async () => {
    const file = path.join(root, ARCHIVE_FILE);
    const result = applyArchive(readArchivedKeys(root), /** @type {string[]} */ (keys), archived);
    if (result.changed > 0) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp-${process.pid}-${randomUUID()}`;
      fs.writeFileSync(tmp, serializeArchive(result.keys), "utf8");
      fs.renameSync(tmp, file);
    }
    return /** @type {const} */ ({ ok: true, changed: result.changed, archived: result.keys });
  };
  const next = queue.then(run, run);
  queue = next.catch(() => undefined);
  return next;
}
