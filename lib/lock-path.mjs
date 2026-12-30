// lib/lock-path.mjs — the real file a lock path names, so two spellings of one
// file share one lock.
//
// A lock is a sibling directory: `<file>.lock`. Two spellings of the same file
// therefore produce two different lock directories, and two processes that both
// "hold the lock" perform the read-modify-write they were serializing. Resolving
// the path first is what makes the lock name a function of the file rather than
// of how the caller wrote it down.
//
// The case that forced this (pipeline-lock, #4957/#5358): a symlink to the
// pipeline locked beside the link (`alias.md.lock`) while the real path locked
// beside the file (`pipeline.md.lock`), so two scans both wrote and one offer
// disappeared. A symlink in a parent directory already shared an inode;
// resolving the file makes the file-symlink case do the same.
//
// A file that is not there yet resolves the parent that does exist and keeps its
// own name, so a lock can be taken before the guarded file is created. A
// dangling link follows its link text until the chain ends.
//
// A `..` after a linked folder means the parent of the folder the link points
// to. path.resolve() and Node's own realpathSync() drop `..` as text before they
// follow the link, and so name another file than the one that gets opened. Only
// the filesystem may resolve it. Windows is the exception: it drops `..` as text
// itself when it opens a path, so the text rule is the right one there.
//
// A save that replaces a file by renaming over it needs the same answer: a
// rename does not follow a link, so it has to name the file the link opens.
// canonicalSavePath() is that name. It is stricter: a lock can be named before its
// file and folder are made, and a save needs them to be there.

import { lstatSync, readlinkSync, realpathSync, statSync } from 'fs';
import { basename, dirname, isAbsolute, join, resolve } from 'path';

const WINDOWS = process.platform === 'win32';
const realpath = WINDOWS ? realpathSync : realpathSync.native;

/**
 * `path` as seen from the folder `base`, with its `..` left for the filesystem.
 *
 * @param {string} base
 * @param {string} path
 * @returns {string}
 */
function pathFrom(base, path) {
  if (WINDOWS) return resolve(base, path);
  return isAbsolute(path) ? path : `${base}/${path}`;
}

/**
 * The real path of a folder. Of one that is not there yet, the real path of the
 * nearest folder that is, plus the missing names.
 *
 * The result has to be the same after a caller creates the missing folders,
 * which it may do while it holds the lock. So the path is resolved again once a
 * missing name is known: a `..` behind it leads back to folders that do exist.
 * A link to a folder that is not there cannot be named that way. It throws
 * ENOENT, as opening a file through it would.
 *
 * @param {string} dir
 * @returns {string}
 */
function realFolder(dir) {
  try {
    return realpath(dir);
  } catch (err) {
    const parent = dirname(dir);
    if (err.code !== 'ENOENT' || parent === dir) throw err;
    const rebuilt = join(realFolder(parent), basename(dir));
    if (rebuilt !== dir) return realFolder(rebuilt);
    if (lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) throw err;
    return dir;
  }
}

/**
 * Follow a chain of symbolic links on `start`, stopping at the first path that
 * is not a link (or does not exist).
 *
 * @param {string} start
 * @param {(dir: string) => string} folderOf - The real path of a folder.
 * @returns {string}
 */
function followSymlinks(start, folderOf) {
  let next = start;
  const seen = new Set();
  for (let hop = 0; hop <= 16; hop++) {
    // A link to `name/` asks for a folder. No file can be made under that name.
    // Never true on Windows, where resolve() has dropped the slash.
    if (next.endsWith('/')) return folderOf(next);
    const current = join(folderOf(dirname(next)), basename(next));
    if (seen.has(current)) return current;
    seen.add(current);
    let stat;
    try {
      stat = lstatSync(current);
    } catch (err) {
      if (err.code === 'ENOENT') return current;
      throw err;
    }
    if (!stat.isSymbolicLink()) return current;
    if (hop === 16) {
      throw new Error(`lock path has more than 16 symbolic links: ${start}`);
    }
    next = pathFrom(dirname(current), readlinkSync(current));
  }
  return next;
}

function realFile(filePath, folderOf) {
  const path = pathFrom('.', filePath);
  try {
    return realpath(path);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  return followSymlinks(path, folderOf);
}

/**
 * The real path of the file a lock guards.
 *
 * @param {string} filePath
 * @returns {string}
 */
export function canonicalLockPath(filePath) {
  return realFile(filePath, realFolder);
}

/**
 * The real path of the file a save replaces: the one that opening `filePath`
 * reads. A file that is not there throws ENOENT, unless the save may `create` it.
 *
 * Where opening it fails because a folder on the way is not there, or is a file,
 * this throws the same error. A `..` behind it can lead to a file that exists,
 * and the save would replace it although nobody opened it.
 *
 * @param {string} filePath
 * @param {{create?: boolean}} [options]
 * @returns {string}
 */
export function canonicalSavePath(filePath, { create = false } = {}) {
  try {
    // macOS resolves `file/..` in realpath(), and refuses it in stat() and open().
    statSync(pathFrom('.', filePath));
  } catch (err) {
    if (err.code !== 'ENOENT' || !create) throw err;
  }
  return realFile(filePath, realpath);
}
