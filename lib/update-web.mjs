// @ts-check
/**
 * lib/update-web.mjs — `update-system.mjs apply --include-web --confirm` (#3269).
 *
 * `web/` is its own release component and is in no updater manifest, so a plain
 * `apply` leaves it alone. This module is the opt-in path that updates it, and
 * the decisions it makes are the ones the maintainers set in #3269:
 *
 *   - web/ is one unit. It is replaced as a whole tree, never merged file by
 *     file: a local edit cannot be kept without mixing two web versions, so a
 *     web/ with local changes is left as it is and the update is deferred.
 *   - The source is the commit the core update pinned, so core and web come
 *     from the same tree. Nothing here resolves a ref of its own.
 *   - Nothing changes for anyone who does not ask for it. update-system.mjs
 *     imports this module only on that request (and for `recover-web`, and to
 *     notice a pending journal).
 *
 * The transaction, in order:
 *
 *   1. plan      read-only: what the target ships, local changes, the untracked
 *                and ignored files under web/ and whether any collides with a
 *                file the target ships. Any reason to stop is found here, before
 *                a service is stopped or a file is moved.
 *   2. quiesce   take the scheduled-scan runner's lock (a scan that is running
 *                defers the update) and stop the dashboard service if it runs.
 *   3. stage     write the target's web/ into a run directory under the git
 *                directory, through a temporary index, so it is written exactly
 *                as a checkout would write it.
 *   4. carry     move the untracked and ignored files the user keeps under web/
 *                (`.env.local`, for one) into the staged tree. Build and install
 *                output (node_modules, .next, …) stays with the old tree.
 *   5. swap      two renames: web/ to the run directory, the staged tree to
 *                web/. At no point is there a web/ holding files of two versions.
 *   6. commit    one commit that replaces web/ and nothing else, made from a
 *                temporary index, so the user's own staged work is not swept in.
 *   7. prepare   `npm ci` and `npm run build` in the new web/, through the
 *                target's own web-service-prepare.mjs, so the dashboard service
 *                finds its stamps current and does not rebuild again.
 *   8. resume    start the dashboard service again if it was running before.
 *
 * A failure in steps 3 to 7 rolls the component back: the old tree (with its own
 * node_modules and build, kept in the run directory for exactly this) is renamed
 * back, the commit is undone with a compare-and-swap on HEAD, and the service is
 * started again on the old tree. No network is needed for that.
 *
 * A journal under the git directory records each step before it runs. An update
 * that was interrupted (killed, power loss) leaves it behind; `update-system.mjs
 * recover-web` reads it and restores the previous web/ from the filesystem
 * evidence, and apply/rollback refuse to run until that is done.
 *
 * Every OS and git access goes through `ctx`, so the e2e tests drive it with real
 * git and a preload standing in for npm and the service managers.
 */

import { spawnSync } from 'child_process';
import * as fs from 'fs';
import { closeSync, copyFileSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync, writeSync } from 'fs';
import { basename, dirname, isAbsolute, join, resolve, sep, win32 } from 'path';
import { createHash, randomBytes } from 'crypto';
import { homedir } from 'os';
import { pathToFileURL } from 'url';
// Ships with the core beside this module (lib/update-manifest.mjs), as dir-lock.mjs does.
import { renameSyncWithRetry } from './rename-retry.mjs';
import { tryAcquireDirLockSync, releaseOrWarn } from './dir-lock.mjs';

export const WEB_DIR = 'web';
export const INCLUDE_WEB_FLAG = '--include-web';

/**
 * apply()'s exit code when the core update finished but the requested web/
 * update did not (deferred, rolled back, or the service did not start again).
 * The re-exec'd child exits with it after its commit, so the parent, which
 * treats any other failure as "put the updater files back", leaves the core
 * update in place, as it does for UPDATE_APPLIED_INSTALL_FAILED_EXIT.
 */
export const WEB_UPDATE_INCOMPLETE_EXIT = 4;

/** The dashboard service web/scripts/web-service.mjs installs (web/src/lib/web-service.mjs SERVICE). */
export const WEB_SERVICE = Object.freeze({
  launchdLabel: 'io.career-ops.web',
  systemdUnit: 'career-ops-web.service',
  taskName: 'career-ops web',
});

/** The scheduled-scan job's names (web/scripts/install-scan-schedule.sh and .ps1). */
export const SCAN_SCHEDULE = Object.freeze({
  launchdLabel: 'io.career-ops.scheduled-scan',
  cronMarker: '# career-ops recurring scan',
  taskName: 'career-ops recurring scan',
});

/** Commit subject prefix: the one locallyModifiedSystemFiles() attributes to the updater. */
const COMMIT_PREFIX = 'chore: auto-update system files';
// update-system.mjs reads it too (linkRetryBackup tells the update's own web/
// commit by it) without importing this file: tests/updater-retry-link-web-commit.test.mjs
// keeps the two in step.
export const RUN_TRAILER = 'Career-Ops-Web-Update: ';
const JOURNAL = 'journal.json';
const PHASES = ['staging', 'carrying', 'swapping', 'swapped', 'committing', 'committed', 'preparing', 'prepared', 'done'];

// Install and build output under web/: left with the old tree, so a rollback
// gets a dashboard that runs without a network, and the new tree installs and
// builds from its own lockfile. Everything else the user keeps there is carried.
const RETAINED_NAMES = new Set(['node_modules', 'out', 'dist', '.turbo', 'next-env.d.ts']);

/**
 * Whether an untracked or ignored entry at the top of web/ is install or build
 * output, which stays with the tree it was produced for.
 *
 * @param {string} rel - Path relative to web/, a directory with a trailing slash.
 * @returns {boolean}
 */
export function isRetainedOutput(rel) {
  const bare = rel.endsWith('/') ? rel.slice(0, -1) : rel;
  if (bare.includes('/')) return false;
  return RETAINED_NAMES.has(bare) || bare.startsWith('.next') || bare.endsWith('.tsbuildinfo');
}

/**
 * Whether an entry under web/ is install or build output, or inside it. Git
 * lists an ignored directory as one entry, but its ignored files one by one
 * once anything in it is tracked: those stay with the old tree like the rest.
 *
 * @param {string} rel - Path relative to web/, a directory with a trailing slash.
 * @returns {boolean}
 */
function inRetainedOutput(rel) {
  const slash = rel.indexOf('/');
  return isRetainedOutput(slash === -1 || slash === rel.length - 1 ? rel : rel.slice(0, slash + 1));
}

/**
 * Whether a path of the user's is on disk, a symlink whose target is missing
 * included. Only "no such file" means it is not: a path that cannot be looked
 * at (EACCES, ELOOP, EIO) throws, so a plan defers on it instead of taking a
 * file it cannot see for one that is not there.
 *
 * @param {string} root
 * @param {string} path - Repo-relative.
 * @param {string} [what] - What the path is to the user, for the error.
 * @returns {boolean}
 */
function isOnDisk(root, path, what = '') {
  try {
    lstatSync(join(root, ...path.split('/').filter(Boolean)));
    return true;
  } catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return false;
    throw new Error(`could not look at ${path}${what} (${err.message})`);
  }
}

const nul = (text) => String(text || '').split('\0').filter(Boolean);
const phaseIndex = (phase) => PHASES.indexOf(phase);

/**
 * The paths under web/ a tree ships, or null when it ships no web/.
 *
 * @param {Ctx} ctx
 * @param {string} rev
 * @returns {{tree: string, files: string[]} | null}
 */
function webTreeAt(ctx, rev) {
  // ls-tree names web/ when the commit has it, and prints nothing when it does
  // not. A rev that does not resolve, or a git that fails, throws: a lookup that
  // failed is not read as "ships no web/".
  const entry = nul(ctx.gitRaw('ls-tree', '-z', rev, '--', WEB_DIR))[0];
  if (!entry) return null;
  const match = /^\d+ (\w+) ([0-9a-f]+)\t/.exec(entry);
  if (!match || match[1] !== 'tree') return null;
  const tree = match[2];
  const files = nul(ctx.gitRaw('ls-tree', '-r', '-z', '--name-only', rev, '--', `${WEB_DIR}/`));
  return { tree, files };
}

/** The X.Y.Z in a web/package.json blob, or ''. */
function webVersionAt(ctx, rev) {
  try {
    const pkg = JSON.parse(ctx.gitRaw('show', `${rev}:${WEB_DIR}/package.json`));
    return typeof pkg?.version === 'string' ? pkg.version.trim() : '';
  } catch {
    return '';
  }
}

function webVersionOnDisk(root) {
  try {
    const pkg = JSON.parse(readFileSync(join(root, WEB_DIR, 'package.json'), 'utf-8'));
    return typeof pkg?.version === 'string' ? pkg.version.trim() : '';
  } catch {
    return '';
  }
}

/**
 * Whether an untracked entry under web/ would sit where the target ships a
 * file: the same path, a file below a directory entry, or a file at one of its
 * parents. Folded on a case-insensitive filesystem, where two spellings are one
 * file.
 *
 * @param {string} entry - Repo-relative, a directory with a trailing slash.
 * @param {{files: Set<string>, dirs: Set<string>}} target - folded keys.
 * @param {(path: string) => string} key
 * @returns {boolean}
 */
export function collidesWithTarget(entry, target, key) {
  const isDir = entry.endsWith('/');
  const bare = key(isDir ? entry.slice(0, -1) : entry);
  if (target.files.has(bare) || target.dirs.has(bare)) return true;
  const segments = bare.split('/');
  for (let length = segments.length - 1; length > 0; length--) {
    if (target.files.has(segments.slice(0, length).join('/'))) return true;
  }
  return false;
}

function targetIndex(files, key) {
  const fileSet = new Set();
  const dirSet = new Set();
  for (const file of files) {
    const folded = key(file);
    fileSet.add(folded);
    const segments = folded.split('/');
    for (let length = 1; length < segments.length; length++) dirSet.add(segments.slice(0, length).join('/'));
  }
  return { files: fileSet, dirs: dirSet };
}

/**
 * Tracked files under web/ with uncommitted changes, staged or not. A file that
 * was only deleted is left out: replacing web/ puts it back and loses nothing.
 *
 * @param {Ctx} ctx
 * @returns {Set<string>}
 */
function uncommittedWebChanges(ctx) {
  const fields = nul(ctx.gitRaw('status', '--porcelain=v1', '-z', '--untracked-files=no', '--', `${WEB_DIR}/`));
  const changed = new Set();
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i];
    const xy = field.slice(0, 2);
    const path = field.slice(3);
    const [x, y] = xy;
    // A rename or copy carries its origin in the next field. A rename staged
    // in the index also removes that origin from it: the user's change, like
    // a staged deletion, so it is checked against the target the same way.
    if (/[RC]/.test(xy)) {
      const origin = fields[++i];
      if (x === 'R' && origin) changed.add(origin);
    }
    // X is the index, Y the working tree. A file only missing on disk (" D")
    // is repaired by the update and lost nothing; a deletion staged in the
    // index ("D ") is the user's change, like any other staged one.
    if (x !== ' ' || (y !== ' ' && y !== 'D')) changed.add(path);
  }
  return changed;
}

/**
 * The user-owned paths (DATA_CONTRACT.md "The Rule") among entries of web/ the
 * update would not keep in place: install and build output, which is deleted
 * with the old tree, ignored files the target ships a file over, which are
 * saved elsewhere and replaced, and tracked files the target changes or drops.
 *
 * A declared path inside an entry (a directory, or a symlink to one) counts
 * only when it is there. Whether it is
 * must be known: anything but "no such file" is thrown, so a path that cannot
 * be looked at defers the update instead of passing for one that is absent.
 *
 * @param {string} root
 * @param {string[]} userPaths - Repo-relative; a trailing slash is a directory prefix, anything else one exact path.
 * @param {string[]} entries - Repo-relative entries under web/, a directory with a trailing slash.
 * @param {(path: string) => string} fold - Case folding for the filesystem.
 * @param {(declared: string) => boolean} [present] - Whether a declared path inside an entry is on disk;
 *   under `root` unless given (cleanup looks in a tree that is no longer at web/).
 * @returns {string[]} The entry itself where a user path covers it, else each user path inside it that exists.
 */
export function userOwnedAmong(root, userPaths, entries, fold, present = (declared) => isOnDisk(root, declared, ', which is declared as yours')) {
  const found = new Set();
  // Declared, and not there (`present`): nothing of the user's to lose.
  for (const declared of userPaths) {
    const key = fold(declared);
    for (const entry of entries) {
      const at = fold(entry);
      // An exact path names the entry itself, a directory included: `web/.next`
      // is the directory git lists as `web/.next/`.
      if (declared.endsWith('/') ? at.startsWith(key) : (at.endsWith('/') ? at.slice(0, -1) : at) === key) found.add(entry);
      // Inside the entry. One without a trailing slash can still be a
      // directory to the filesystem: git lists a symlink as a file, and a
      // declared path reached through a symlinked `web/node_modules` is lost
      // with the link. `present` settles it, since under a real file nothing is.
      else if (key.startsWith(at.endsWith('/') ? at : `${at}/`) && present(declared)) found.add(declared);
    }
  }
  return [...found].sort();
}

/**
 * What updating web/ to `source` would do, without changing anything.
 *
 *   none      the target ships no web/: nothing to install
 *   current   web/ already holds exactly what the target ships
 *   blocked   something under web/ cannot be preserved; `reason` and the lists say what
 *   ready     the update can run
 *
 * @param {Ctx} ctx
 * @param {string} source - The pinned commit to take web/ from.
 * @param {{rollback?: boolean}} [options] - rollback: `source` is a backup web/ is put back to.
 */
export function planWebUpdate(ctx, source, { rollback = false } = {}) {
  const root = ctx.root;
  const target = webTreeAt(ctx, source);
  const head = webTreeAt(ctx, 'HEAD');
  const onDisk = existsSync(join(root, WEB_DIR));
  if (!target) {
    // For an update, a target without web/ has nothing to install. A backup
    // without one would mean removing the web/ installed since, which this
    // does not do: that is reported, not passed off as a finished rollback.
    if (!rollback || (!head && !onDisk)) return { action: 'none', reason: rollback ? 'the backup has no web/, and neither does this checkout' : 'the target ships no web/' };
    const installed = onDisk ? webVersionOnDisk(root) : '';
    return {
      action: 'blocked',
      reason: `the backup has no web/, and the updater does not remove one, so the web/ installed since${installed ? ` (web ${installed})` : ''} stays; `
        + 'delete it yourself (git rm -r web) if you no longer want it',
      localChanges: [],
      untrackedCollisions: [],
    };
  }
  const to = webVersionAt(ctx, source);
  const from = onDisk ? webVersionOnDisk(root) : '';
  const base = { from, to, hadWeb: onDisk, sourceTree: target.tree };

  if (onDisk && !lstatSync(join(root, WEB_DIR)).isDirectory()) {
    return { ...base, action: 'blocked', reason: 'web is not a directory', localChanges: [WEB_DIR], untrackedCollisions: [] };
  }
  const inProgress = gitOperationInProgress(ctx);
  if (inProgress) {
    return { ...base, action: 'blocked', reason: `a ${inProgress} is in progress in this checkout; finish or abort it first`, localChanges: [], untrackedCollisions: [] };
  }
  if (!head && onDisk) {
    return {
      ...base,
      action: 'blocked',
      reason: 'web/ exists here but is not tracked by git, so the updater cannot tell your files from shipped ones',
      localChanges: [],
      untrackedCollisions: [`${WEB_DIR}/`],
    };
  }

  // Tracked files whose content on disk differs from the target's, and those
  // whose staged content does. They are read apart: the update ends by setting
  // the index's web/ entries to the target, so content staged for a file is
  // lost even when the file on disk already matches the target.
  const differs = new Set(nul(ctx.gitRaw('diff', '--name-only', '-z', '--no-renames', source, '--', `${WEB_DIR}/`)));
  const stagedDiffers = new Set(nul(ctx.gitRaw('diff', '--cached', '--name-only', '-z', '--no-renames', source, '--', `${WEB_DIR}/`)));
  // lstat, not existsSync: a symlink whose target is missing is still a file
  // of the user's on disk, with a local change or a declaration like any other.
  // And a file that cannot be looked at throws (isOnDisk): read as absent, an
  // edit to it would drop out of the local changes and be swapped away.
  const onDiskFile = (file) => isOnDisk(root, file);
  let localChanges = [];
  if (head && (differs.size > 0 || stagedDiffers.size > 0)) {
    const uncommitted = uncommittedWebChanges(ctx);
    const attributed = new Set(ctx.locallyModified([`${WEB_DIR}/`], source));
    // A file only deleted on disk loses nothing when web/ is replaced; one
    // with staged content does, wherever its working copy went.
    localChanges = [...new Set([...differs, ...stagedDiffers])]
      .filter((file) => (onDiskFile(file) || stagedDiffers.has(file)) && (uncommitted.has(file) || attributed.has(file)))
      .sort();
  }

  // Edits git has been told not to look at: `git diff` cannot see them, so
  // they cannot be told apart from shipped content and would be replaced.
  const hidden = head ? hiddenFromGit(ctx) : [];
  if (hidden.length > 0) {
    return {
      ...base,
      action: 'blocked',
      reason: `${hidden.length} file(s) under web/ are marked assume-unchanged or skip-worktree, so the updater cannot tell whether you changed them`
        + ' (git update-index --no-assume-unchanged <file>, or --no-skip-worktree, clears the mark)',
      localChanges: hidden,
      untrackedCollisions: [],
    };
  }

  // Untracked and ignored entries. `--directory` collapses a directory nothing
  // in which is tracked (node_modules/) to one entry, so nothing walks it.
  const ls = (...flags) => nul(ctx.gitRaw('ls-files', '-z', '--others', ...flags, '--directory', '--', `${WEB_DIR}/`));
  const untracked = ls('--exclude-standard');
  const ignored = ls('--ignored', '--exclude-standard');
  const fold = ctx.caseInsensitive ? (/** @type {string} */ p) => p.toLowerCase() : (/** @type {string} */ p) => p;
  const index = targetIndex(target.files, fold);
  const untrackedCollisions = untracked.filter((entry) => collidesWithTarget(entry, index, fold)).sort();
  const rel = (entry) => entry.slice(WEB_DIR.length + 1);
  const carried = [];
  const retained = [];
  const ignoredCollisions = [];
  // Install and build output is output whether or not an ignore rule covers
  // it: carried, it would be moved into the tree `npm ci` and the build clear.
  for (const entry of untracked) {
    if (untrackedCollisions.includes(entry)) continue;
    if (inRetainedOutput(rel(entry))) retained.push(rel(entry));
    else carried.push(rel(entry));
  }
  for (const entry of ignored) {
    if (inRetainedOutput(rel(entry))) retained.push(rel(entry));
    else if (collidesWithTarget(entry, index, fold)) ignoredCollisions.push(rel(entry));
    else carried.push(rel(entry));
  }

  // None of these is kept in place: output and replaced ignored files are not
  // carried, and a tracked file on disk that differs from the target's is
  // replaced by it, or dropped where the target has none. A tracked file
  // inside install or build output goes with it even when the target ships it
  // unchanged, since the install and the build clear those directories. A path
  // among them the user declared as their own makes the update wait instead.
  const replaced = [...new Set([...differs, ...stagedDiffers])].filter(onDiskFile);
  const trackedOutput = (head?.files || []).filter((file) => inRetainedOutput(rel(file)) && onDiskFile(file));
  const userOwned = userOwnedAmong(
    root,
    ctx.userPaths(),
    [...new Set([...[...retained, ...ignoredCollisions].map((entry) => `${WEB_DIR}/${entry}`), ...replaced, ...trackedOutput])],
    fold,
  );

  const full = { ...base, localChanges, untrackedCollisions, userOwned, carried: carried.sort(), retained: retained.sort(), ignoredCollisions: ignoredCollisions.sort() };
  if (localChanges.length > 0 || untrackedCollisions.length > 0) {
    return {
      ...full,
      action: 'blocked',
      reason: localChanges.length > 0
        ? `${localChanges.length} file(s) under web/ have local changes`
        : `${untrackedCollisions.length} untracked file(s) under web/ are where the target ships files`,
    };
  }
  if (head && head.tree === target.tree && differs.size === 0) return { ...full, action: 'current' };
  if (userOwned.length > 0) {
    return { ...full, action: 'blocked', reason: `${userOwned.length} path(s) under web/ that are declared as yours are where the update would delete or replace them` };
  }
  return { ...full, action: 'ready' };
}

/** The git operation a commit now would land in the middle of, or ''. */
function gitOperationInProgress(ctx) {
  const markers = [['MERGE_HEAD', 'merge'], ['CHERRY_PICK_HEAD', 'cherry-pick'], ['REVERT_HEAD', 'revert'], ['rebase-merge', 'rebase'], ['rebase-apply', 'rebase or git am']];
  for (const [marker, name] of markers) {
    const path = ctx.git('rev-parse', '--git-path', marker);
    if (existsSync(resolve(ctx.root, path))) return name;
  }
  return '';
}

/** Tracked web/ files flagged assume-unchanged (lower-case tag) or skip-worktree (S/s). */
function hiddenFromGit(ctx) {
  return nul(ctx.gitRaw('ls-files', '-v', '-z', '--', `${WEB_DIR}/`))
    .filter((line) => /^([a-z]|S) /.test(line))
    .map((line) => line.slice(2))
    .sort();
}

// ── run directory and journal ──────────────────────────────────

/** `<git dir>/career-ops/web-update`: the journal and each run's trees. */
export function webUpdateDir(ctx) {
  return join(ctx.gitDir(), 'career-ops', 'web-update');
}

/**
 * The journal an unfinished web/ update left, or null. One that cannot be
 * parsed still counts: it is evidence of an update that did not finish, and
 * recover-web reports it rather than ignoring it.
 *
 * @param {Ctx} ctx
 * @returns {Journal | {unreadable: true, path: string} | null}
 */
export function readWebJournal(ctx) {
  let dir;
  try {
    dir = webUpdateDir(ctx);
  } catch {
    return null;
  }
  const path = join(dir, JOURNAL);
  // Only a journal that is not there is absent, as apply and rollback read
  // it: one that cannot be checked (a folder without permission) might be
  // there, and is reported rather than taken for nothing to recover.
  try {
    lstatSync(path);
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
    return { unreadable: true, path, problem: `it could not be checked (${err.code || err.message})` };
  }
  let text;
  try {
    text = readFileSync(path, 'utf-8');
  } catch (err) {
    return { unreadable: true, path, problem: `it could not be read (${err.code || err.message})` };
  }
  let journal;
  try {
    journal = JSON.parse(text);
  } catch {
    return { unreadable: true, path, problem: 'it is not valid JSON' };
  }
  const problem = journalProblem(journal, ctx.platform);
  return problem ? { unreadable: true, path, problem } : journal;
}

const RUN_NAME = /^run-\d{8}T\d{6}Z-[0-9a-f]{6}$/;
const OBJECT_ID = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

/** A relative path under web/ that stays under it: no absolute path, drive, `..` or empty segment. */
function safeRelative(entry, platform) {
  if (typeof entry !== 'string' || entry === '' || entry.includes('\0') || isAbsolute(entry)) return false;
  // `a:b.txt` and `a\b` are ordinary file names on POSIX, and git lists them as
  // such; on Windows they are a drive and a separator.
  if (platform === 'win32' && (entry.includes('\\') || win32.isAbsolute(entry) || /^[A-Za-z]:/.test(entry))) return false;
  const bare = entry.endsWith('/') ? entry.slice(0, -1) : entry;
  return bare.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

/**
 * Why a journal read back from disk cannot be acted on, or '' when it can.
 * Its fields become paths to rename and delete and refs to move, so each is
 * held to the shape this module writes.
 */
export function journalProblem(journal, platform = process.platform) {
  if (!journal || typeof journal !== 'object') return 'it is not an object';
  if (typeof journal.run !== 'string' || !RUN_NAME.test(journal.run)) return 'its run name is not one this updater writes';
  if (!PHASES.includes(journal.phase)) return `its phase ${JSON.stringify(journal.phase)} is unknown`;
  if (typeof journal.headBefore !== 'string' || !OBJECT_ID.test(journal.headBefore)) return 'its headBefore is not a commit id';
  if (journal.newCommit !== undefined && (typeof journal.newCommit !== 'string' || !OBJECT_ID.test(journal.newCommit))) return 'its newCommit is not a commit id';
  // Every field below decides what is moved back or deleted. A journal missing
  // one (cut short, or written by hand) is not guessed at: with hadWeb absent a
  // restore would leave web/ out, and with source absent the new tree's files
  // would not be told from the user's.
  if (typeof journal.source !== 'string' || !OBJECT_ID.test(journal.source)) return 'its source is not a commit id';
  if (typeof journal.hadWeb !== 'boolean') return 'it does not record whether web/ existed before';
  for (const key of ['carried', 'ignoredCollisions']) {
    const list = journal[key];
    if (!Array.isArray(list)) return `it has no ${key} list`;
    if (!list.every((entry) => safeRelative(entry, platform))) return `its ${key} list names a path outside web/`;
  }
  if (!journal.service || typeof journal.service !== 'object' || typeof journal.service.running !== 'boolean') return 'it does not record the dashboard service\'s state';
  if (journal.indexLock !== undefined) {
    // Recovery removes both files this names: only git's index lock, and
    // beside it a file under the name this module makes for it (takeIndexLock).
    const held = journal.indexLock;
    // Shape only: git's lock is its index path plus `.lock`, and that path is
    // not always `index` (GIT_INDEX_FILE). Whether it is this checkout's is
    // checked against the live index path before anything is removed
    // (releaseRunIndexLock).
    if (!held || typeof held !== 'object' || typeof held.path !== 'string' || !isAbsolute(held.path) || !/^.+\.lock$/.test(basename(held.path))) {
      return 'its index lock record does not name a lock file';
    }
    if (held.own !== undefined && (typeof held.own !== 'string' || !isAbsolute(held.own) || dirname(held.own) !== dirname(held.path) || !OWN_LOCK_NAME.test(basename(held.own)))) {
      return 'its index lock record names a second file that is not one the updater makes beside the index';
    }
  }
  return '';
}

/** The run's own name for its index lock file: career-ops-index-lock-<pid>-<6 hex>. */
const OWN_LOCK_PREFIX = 'career-ops-index-lock-';
const OWN_LOCK_NAME = /^career-ops-index-lock-\d+-[0-9a-f]{6}$/;

/**
 * Write the journal so a power loss leaves the old one or the new one, never a
 * mix or an empty file: the bytes are synced before the rename, and the
 * directory after it (POSIX; Windows cannot open a directory to sync it, and
 * NTFS logs the rename). An empty or cut-off journal is still refused by
 * readWebJournal, never acted on.
 */
function writeJournal(ctx, journal) {
  writeDurable(ctx, JOURNAL, journal);
}

function writeDurable(ctx, name, value) {
  const dir = webUpdateDir(ctx);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  const tmp = `${path}.${process.pid}.tmp`;
  const fd = openSync(tmp, 'w');
  try {
    // writeSync may write less than asked without throwing: write until it is
    // all there. A write that fails throws before the rename, so the last
    // complete record stays in place.
    const bytes = Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
    for (let off = 0; off < bytes.length;) {
      const n = writeSync(fd, bytes, off, bytes.length - off);
      if (n <= 0) throw new Error(`could not write ${tmp}`);
      off += n;
    }
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSyncWithRetry(tmp, path);
  syncDirectory(dir);
}

/**
 * The dashboard service a web/ update stopped and still owes a start. Written
 * once web/ is settled and before the journal goes, so an updater killed
 * between removing its journal and starting the service leaves this behind,
 * and recover-web (or the next `--include-web` run) starts it again. Cleared
 * once the service was started.
 */
const RESTART_PENDING = 'restart-pending.json';

/** @returns {object | null} the record, `{}` when it cannot be read: a restart is owed either way. */
export function readRestartPending(ctx) {
  let path;
  try {
    path = join(webUpdateDir(ctx), RESTART_PENDING);
  } catch {
    return null;
  }
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf-8')) || {};
  } catch {
    return {};
  }
}

function writeRestartPending(ctx, journal) {
  writeDurable(ctx, RESTART_PENDING, { version: 1, run: journal.run, manager: journal.service.manager ?? null, at: new Date().toISOString() });
}

/**
 * Start the dashboard service and clear the owed start only once its state
 * says it runs: a start command that returns but leaves it stopped, or only
 * about to run (systemd activating, a queued task), keeps the record, so
 * recover-web can try again. Throws when it is not running. Returns false
 * when there is nothing left to start (the record is dropped, with a note).
 */
function startAndConfirm(ctx) {
  try {
    startDashboardService(ctx);
  } catch (err) {
    if (!err?.gone) throw err;
    // This checkout's dashboard is no longer installed, or the per-user
    // service now runs another checkout's web/ (left alone): the start it was
    // owed can never be made, so the record goes, and that is said.
    clearRestartPending(ctx);
    ctx.warn(`Dropped the dashboard start the web/ update owed: ${err.message.replace(/^the dashboard service was not started: /, '')}. Nothing was started.`);
    return false;
  }
  confirmStarted(ctx, 'the start command returned, but the dashboard service is not running');
  return true;
}

/**
 * Settle an owed start for a service its manager already has (loaded,
 * activating, queued): no second start command, and the record is cleared
 * only once it actually runs.
 */
function confirmStarted(ctx, failure = 'the dashboard service is about to run but has not started') {
  for (let attempt = 0; ; attempt++) {
    if (dashboardServiceState(ctx).started) break;
    if (attempt >= START_CONFIRM_ATTEMPTS) throw new Error(failure);
    ctx.sleep(500);
  }
  clearRestartPending(ctx);
}

/** How many half-second waits a started service gets to show as running. */
const START_CONFIRM_ATTEMPTS = 10;

function clearRestartPending(ctx) {
  rmSync(join(webUpdateDir(ctx), RESTART_PENDING), { force: true });
  syncDirectory(webUpdateDir(ctx));
}

/**
 * Start a dashboard an earlier, interrupted run stopped and did not start
 * again, unless it is running already. Never throws.
 *
 * @returns {{serviceError?: string, restarted?: boolean, dropped?: boolean}}
 *   restarted: started here; dropped: nothing was left to start (startAndConfirm
 *   said why), which is not the same as finding it running.
 */
function resumeOwedDashboard(ctx) {
  try {
    let restarted = false;
    let dropped = false;
    if (!dashboardServiceState(ctx).running) {
      restarted = startAndConfirm(ctx);
      dropped = !restarted;
      if (restarted) ctx.log('Started the dashboard service again: an earlier web/ update stopped it and was interrupted before starting it.');
    } else {
      confirmStarted(ctx);
    }
    return { restarted, dropped };
  } catch (err) {
    return { serviceError: err.message };
  }
}

/** Make a rename or removal in `dir` durable, where the platform allows it. */
function syncDirectory(dir) {
  if (process.platform === 'win32') return;
  let fd;
  try {
    fd = openSync(dir, 'r');
    fsyncSync(fd);
  } catch { /* best effort: some filesystems refuse to sync a directory */ } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * Record a phase. The in-memory journal changes only once the write succeeded,
 * so a restore that follows a failed write acts on the last durable phase, and
 * never stamps one that recovery would read as further along than it was.
 */
function setPhase(ctx, journal, phase, extra = {}) {
  const next = { ...journal, ...extra, phase };
  writeJournal(ctx, next);
  Object.assign(journal, next);
}

function removeJournal(ctx) {
  rmSync(join(webUpdateDir(ctx), JOURNAL), { force: true });
  syncDirectory(webUpdateDir(ctx));
}

/**
 * Run directories under the web/ update directory, whether or not a journal
 * names them. Nothing deletes one without a journal that names it: a run
 * directory left without its journal may hold the only copy of files of yours.
 *
 * @param {Ctx} ctx
 * @returns {string[]} absolute paths
 */
export function leftoverRunDirs(ctx) {
  let dir;
  try {
    dir = webUpdateDir(ctx);
    return readdirSync(dir).filter((name) => RUN_NAME.test(name)).sort().map((name) => join(dir, name));
  } catch {
    return [];
  }
}

function runPaths(ctx, run) {
  const dir = join(webUpdateDir(ctx), run);
  return {
    dir,
    stage: join(dir, 'stage'),
    staged: join(dir, 'stage', WEB_DIR),
    previous: join(dir, 'previous'),
    failed: join(dir, 'failed'),
    index: join(dir, 'index'),
    saved: join(webUpdateDir(ctx), 'saved', run),
  };
}

const exists = (path) => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

/**
 * A whole tree renamed: renameSyncWithRetry's short retries, then a few longer
 * waits, since an antivirus scanner or indexer holding any one file under a
 * directory blocks renaming the directory (EBUSY/EPERM/EACCES on Windows).
 */
function renameRetry(ctx, from, to) {
  for (let attempt = 0; ; attempt++) {
    try {
      renameSyncWithRetry(from, to);
      return;
    } catch (err) {
      if (attempt >= 4 || !['EBUSY', 'EPERM', 'EACCES'].includes(err?.code)) throw err;
      ctx.sleep(250 * (attempt + 1));
    }
  }
}

/** Move each entry (relative to web/) from one web tree to another, skipping any already moved. */
function moveEntries(entries, fromDir, toDir) {
  const moved = [];
  for (const rel of entries) {
    const bare = rel.endsWith('/') ? rel.slice(0, -1) : rel;
    const from = join(fromDir, ...bare.split('/'));
    const to = join(toDir, ...bare.split('/'));
    if (!exists(from) || exists(to)) continue;
    mkdirSync(dirname(to), { recursive: true });
    renameSyncWithRetry(from, to);
    moved.push(rel);
  }
  return moved;
}

// ── services ───────────────────────────────────────────────────

/**
 * The dashboard service's state: whether one is installed and whether it is
 * running now. The updater never installs, enables or disables it; it only
 * stops one that runs and starts it again.
 *
 * @param {Ctx} ctx
 * @returns {{manager: 'launchd'|'systemd'|'task'|null, installed: boolean, running: boolean, detail?: string}}
 */
export function dashboardServiceState(ctx) {
  const { platform, run } = ctx;
  const manager = platform === 'darwin' ? 'launchd' : platform === 'linux' ? 'systemd' : platform === 'win32' ? 'task' : null;
  if (!manager) return { manager: null, installed: false, running: false, detail: `no service support on ${platform}` };
  const definition = dashboardDefinition(ctx);
  if (!definition) {
    // launchd keeps a job loaded after its plist is deleted, until it is
    // booted out or the session ends: a dashboard may still be running on
    // web/. With the plist gone, whose web/ it runs cannot be told and nothing
    // could start it again, so a loaded job throws (defers) instead of
    // counting as "not installed". Only launchd's own "no such job" is an
    // absent one (113, or no such service or session to hold it; a Mac with
    // no launchctl at all has no launchd job): a query that timed out or
    // failed some other way says nothing, and defers too.
    if (platform === 'darwin') {
      const result = run('launchctl', ['print', `gui/${ctx.uid}/${WEB_SERVICE.launchdLabel}`]);
      if (result.status === 0) {
        throw new Error(`launchd still has the dashboard job ${WEB_SERVICE.launchdLabel} loaded, but its plist is gone, so which web/ it runs cannot be told; `
          + `stop it with \`launchctl bootout gui/${ctx.uid}/${WEB_SERVICE.launchdLabel}\`, or install the dashboard again`);
      }
      if (!result.missing && result.status !== 113 && !/could not find (service|domain)/i.test(`${result.stderr}\n${result.stdout}`)) {
        throw new Error(`launchctl print did not say whether the dashboard job ${WEB_SERVICE.launchdLabel} is loaded (${describe(result)})`);
      }
    }
    return { manager, installed: false, running: false };
  }
  // One name per user, so the dashboard installed may be another checkout's.
  // Replacing this web/ does not touch it, and the update leaves it alone.
  const other = otherCheckoutDashboard(ctx, definition);
  if (platform === 'darwin') {
    const result = run('launchctl', ['print', `gui/${ctx.uid}/${WEB_SERVICE.launchdLabel}`]);
    if (result.status === 0) {
      // launchd runs the job as it was when loaded, and stop acts on that
      // job by its label. An install interrupted between writing the plist
      // and loading it leaves the two apart, so the web/ the loaded job runs
      // in is read from launchd's own report. Where the report has no such
      // line, nothing says whose web/ the job runs in, and the plist does not
      // stand in for it, whichever checkout it names: under one that names
      // this checkout the loaded job may be another's, which a stop by label
      // would reach, and under one that names another it may be this
      // checkout's, with web/ replaced under it. Neither is done on a guess.
      const loaded = (/^\s*working directory = (.+?)\s*$/m.exec(String(result.stdout || '')) || [])[1] || '';
      if (!loaded) {
        throw new Error(`launchd has the dashboard job ${WEB_SERVICE.launchdLabel} loaded but does not say which folder it runs in`
          + `${other ? `, and ${definition.where} names ${definition.workDir}` : ''}, so whether it runs this checkout's web/ cannot be told; `
          + `if it is this checkout's dashboard, stop it with \`launchctl bootout gui/${ctx.uid}/${WEB_SERVICE.launchdLabel}\` and run the same command again; `
          // That run finds no job loaded, so it records no start and makes
          // none: without this step the dashboard stays down until the next
          // login. An install from this checkout loads this checkout's web/.
          + 'that run finds the dashboard stopped and does not start it, so start it afterwards with `node web/scripts/web-service.mjs install`, run in this checkout');
      }
      const loadedOther = otherCheckoutDashboard(ctx, { where: 'launchd', workDir: loaded });
      if (!other && loadedOther) {
        // Another checkout's dashboard is the one running: left alone.
        return { manager, installed: true, running: false, detail: `the dashboard job launchd has loaded runs ${loaded}, not this checkout's web/ (${definition.where} names this checkout, but is not what was loaded)` };
      }
      if (other && !loadedOther) {
        // This checkout's dashboard runs, and the plist would start another's.
        throw new Error(`launchd runs the dashboard job ${WEB_SERVICE.launchdLabel} in this checkout's web/, but ${definition.where} now names ${definition.workDir}, so it could not be started again after a stop; `
          + 'install the dashboard again from the checkout that should run it');
      }
      if (other) return { manager, installed: true, running: false, detail: other };
      // `running` (loaded, so it may run on web/) decides the stop; `started`,
      // which needs launchd to report the job running, confirms a start.
      return { manager, installed: true, running: true, started: /^\s*state = running\s*$/m.test(String(result.stdout || '')) };
    }
    // 113: launchd has no such job loaded. Any other failure says nothing
    // about whether it runs, so it is not read as "stopped".
    if (result.status === 113 || /could not find service/i.test(`${result.stderr}\n${result.stdout}`)) {
      return other ? { manager, installed: true, running: false, detail: other } : { manager, installed: true, running: false };
    }
    // That holds under a plist that names another checkout too: the loaded
    // job may still be this checkout's (an install writes the plist before
    // it unloads the job), and only launchd can say.
    throw new Error(`launchctl print failed (${describe(result)})`);
  }
  if (other) return { manager, installed: true, running: false, detail: other };
  if (platform === 'linux') {
    const result = run('systemctl', ['--user', 'is-active', WEB_SERVICE.systemdUnit]);
    const state = String(result.stdout || '').trim();
    // `activating` covers Restart=always between two runs: it is about to run
    // on whatever web/ holds, so it is stopped and started like a running one.
    // `deactivating` is still running; stop waits for it.
    if (['active', 'activating', 'reloading', 'refreshing', 'deactivating'].includes(state)) {
      return { manager, installed: true, running: true, started: ['active', 'reloading', 'refreshing'].includes(state) };
    }
    if (['inactive', 'failed', 'unknown'].includes(state)) return { manager, installed: true, running: false };
    // No state on stdout: systemctl could not ask the user manager (no D-Bus
    // session, for one), which is not an answer.
    throw new Error(`systemctl --user is-active gave no state (${describe(result)})`);
  }
  // Queued: about to run, so treated as running.
  return { manager, installed: true, running: definition.state === TASK_STATE_RUNNING || definition.state === TASK_STATE_QUEUED, started: definition.state === TASK_STATE_RUNNING };
}

/**
 * The installed dashboard service's definition: where it is and the web/ it
 * runs in (its WorkingDirectory, which web/scripts/web-service.mjs sets to the
 * web/ that installed it), or null when none is installed. Throws when it
 * cannot be read.
 *
 * @param {Ctx} ctx
 * @returns {{where: string, workDir: string, state?: number} | null}
 */
function dashboardDefinition(ctx) {
  if (ctx.platform === 'darwin') {
    const file = join(ctx.home, 'Library', 'LaunchAgents', `${WEB_SERVICE.launchdLabel}.plist`);
    // Only a plist that is not there is "not installed". One that cannot be
    // looked at (no access to the folder, say) may be a dashboard launchd
    // still runs, so that throws (defers) like any other unreadable state.
    const unreadable = (err) => new Error(`the dashboard service definition (${file}) could not be read (${err.message})`);
    try {
      lstatSync(file);
    } catch (err) {
      if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return null;
      throw unreadable(err);
    }
    let text;
    try {
      text = readFileSync(file, 'utf-8');
    } catch (err) {
      throw unreadable(err);
    }
    const match = /<key>WorkingDirectory<\/key>\s*<string>([^<]*)<\/string>/.exec(text);
    return { where: file, workDir: match ? xmlUnescape(match[1]) : '' };
  }
  if (ctx.platform === 'linux') {
    // The user manager's loaded unit, not a file under this shell's
    // XDG_CONFIG_HOME: is-active, stop and start act on what the manager has
    // loaded, which may come from another config directory or another
    // checkout. Only a known absence is "not installed": a manager that
    // cannot be asked may still run the dashboard, so that throws (defers).
    const shown = ctx.run('systemctl', ['--user', 'show', '-p', 'LoadState', '-p', 'FragmentPath', '-p', 'WorkingDirectory', WEB_SERVICE.systemdUnit]);
    // No systemctl, or no systemd at all: no user service can be running.
    if (shown.missing || /not been booted with systemd/i.test(String(shown.stderr || ''))) return null;
    const prop = (name) => (new RegExp(`^${name}=(.*)$`, 'm').exec(String(shown.stdout || '')) || [])[1]?.trim() || '';
    const load = prop('LoadState');
    if (shown.status === 0 && load === 'not-found') return null;
    if (shown.status === 0 && load === 'loaded') {
      return { where: prop('FragmentPath') || `the user unit ${WEB_SERVICE.systemdUnit}`, workDir: prop('WorkingDirectory').replace(/^-/, '') };
    }
    throw new Error(`the systemd user manager did not say whether ${WEB_SERVICE.systemdUnit} is installed (${shown.status === 0 ? `LoadState=${load || 'none'}` : describe(shown)})`);
  }
  if (ctx.platform === 'win32') {
    const task = windowsTaskInfo(ctx, WEB_SERVICE.taskName);
    return task && { where: `the task "${WEB_SERVICE.taskName}"`, workDir: task.workDir, state: task.state };
  }
  return null;
}

/** Why the installed dashboard is not this checkout's (a sentence), or '' when it is. Throws when that cannot be told. */
function otherCheckoutDashboard(ctx, definition) {
  if (!definition.workDir) {
    throw new Error(`the dashboard service definition (${definition.where}) does not say which web/ it runs, so whether it is this checkout's cannot be told`);
  }
  const fold = (path) => (ctx.caseInsensitive ? path.toLowerCase() : path);
  const forms = (path) => {
    const out = [resolve(path)];
    try {
      out.push(realpathSync(path));
    } catch { /* not there now (web/ mid-swap): its resolved form stands */ }
    return out.map((p) => fold(p.length > 1 && p.endsWith(sep) ? p.slice(0, -1) : p));
  };
  const ours = [join(ctx.root, WEB_DIR)];
  try {
    ours.push(join(realpathSync(ctx.root), WEB_DIR));
  } catch { /* the root resolves as given */ }
  const ourForms = new Set(ours.flatMap(forms));
  if (forms(definition.workDir).some((form) => ourForms.has(form))) return '';
  return `the dashboard service installed (${definition.where}) runs ${definition.workDir}, not this checkout's web/`;
}

/** Microsoft.Management.Infrastructure TaskState: Unknown 0, Disabled 1, Queued 2, Ready 3, Running 4. */
const TASK_STATE_RUNNING = 4;
const TASK_STATE_QUEUED = 2;

/** Run a PowerShell command, without a profile, a prompt or a window. */
function powershell(ctx, script) {
  return ctx.run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script]);
}

/** A task name as a single-quoted PowerShell string. */
const psQuote = (value) => `'${String(value).replace(/'/g, "''")}'`;

/**
 * A Task Scheduler task's state as a number, or null when no such task exists.
 * `schtasks /Query` prints its status in the system's language ("Running",
 * "En cours d'exécution", …); the TaskState enum read as an integer is the same
 * everywhere. Throws when the state cannot be read at all, so the caller defers
 * rather than guessing that a task is not running.
 *
 * @returns {number | null}
 */
export function windowsTaskState(ctx, taskName) {
  return windowsTaskInfo(ctx, taskName)?.state ?? null;
}

/**
 * A task's state and its action's working directory (one PowerShell call), or
 * null when no such task exists. Throws when the state cannot be read.
 *
 * Only Task Scheduler's own "no such task" (an ObjectNotFound error) is an
 * absent task. Any other error from the query (the service cannot be asked,
 * access is refused) says nothing about whether the task exists, so the script
 * exits 1 with it and this throws.
 *
 * @returns {{state: number, workDir: string} | null}
 */
function windowsTaskInfo(ctx, taskName) {
  const result = powershell(ctx, windowsTaskQuery(taskName));
  const out = String(result.stdout || '').trim();
  const [first = '', second = ''] = out.split(/\r?\n/).map((line) => line.trim());
  if (result.status === 0 && first === 'none') return null;
  if (result.status === 0 && /^\d+$/.test(first)) return { state: Number(first), workDir: second };
  throw new Error(`could not read the state of the task "${taskName}" (${String(result.stderr || out || `exit ${result.status}`).trim().split(/\r?\n/)[0]})`);
}

/** The PowerShell script windowsTaskInfo runs for a task. */
export function windowsTaskQuery(taskName) {
  return `$t = Get-ScheduledTask -TaskName ${psQuote(taskName)} -ErrorAction SilentlyContinue -ErrorVariable e; `
    + "if ($null -eq $t) { $bad = @($e | Where-Object { $_.CategoryInfo.Category -ne 'ObjectNotFound' }); "
    + "if ($bad.Count -gt 0) { [Console]::Error.WriteLine([string]$bad[0]); exit 1 }; 'none' } "
    + 'else { [int]$t.State; $t.Actions[0].WorkingDirectory }';
}

const describe = (result) => String(result.stderr || result.stdout || `exit ${result.status}`).trim().split(/\r?\n/)[0];

/** Stop the running dashboard service. Throws when it may still be running. */
export function stopDashboardService(ctx) {
  const { platform, run } = ctx;
  let result;
  if (platform === 'darwin') result = run('launchctl', ['bootout', `gui/${ctx.uid}/${WEB_SERVICE.launchdLabel}`]);
  else if (platform === 'linux') result = run('systemctl', ['--user', 'stop', WEB_SERVICE.systemdUnit]);
  else result = run('schtasks', ['/End', '/TN', WEB_SERVICE.taskName]);
  if (result.status !== 0) throw new Error(`could not stop the dashboard service: ${describe(result)}`);
}

/**
 * Start the dashboard service again, from its existing definition. Throws on
 * failure, and before starting anything when that definition no longer runs
 * this checkout's web/ (it was reinstalled from another checkout meanwhile).
 */
export function startDashboardService(ctx) {
  const { platform, run } = ctx;
  const definition = dashboardDefinition(ctx);
  if (['darwin', 'linux', 'win32'].includes(platform)) {
    // Known answers that no start can change: `gone` tells the caller the
    // start owed to this checkout's dashboard has nothing left to start.
    if (!definition) throw Object.assign(new Error('the dashboard service was not started: its definition is no longer installed'), { gone: true });
    const other = otherCheckoutDashboard(ctx, definition);
    if (other) throw Object.assign(new Error(`the dashboard service was not started: ${other}`), { gone: true });
  }
  let result;
  if (platform === 'darwin') {
    const plist = join(ctx.home, 'Library', 'LaunchAgents', `${WEB_SERVICE.launchdLabel}.plist`);
    // bootout can return before launchd drops the job (web-service-ops.mjs retries the same way).
    for (let attempt = 1; attempt <= 5; attempt++) {
      result = run('launchctl', ['bootstrap', `gui/${ctx.uid}`, plist]);
      if (result.status === 0 || attempt === 5) break;
      ctx.sleep(1000);
    }
  } else if (platform === 'linux') {
    result = run('systemctl', ['--user', 'start', WEB_SERVICE.systemdUnit]);
  } else {
    result = run('schtasks', ['/Run', '/TN', WEB_SERVICE.taskName]);
  }
  if (!result || result.status !== 0) throw new Error(`could not start the dashboard service: ${describe(result || { status: null })}`);
}

// ── scheduled-scan runner lock ─────────────────────────────────

/**
 * The scheduled-scan runner's lock directory: web/src/lib/scheduled-runner-path.mjs
 * resolves the store the same way (tests/updater-web-component.test.mjs keeps the
 * two in step). It is in the data root, not under web/.
 *
 * @param {{dataRoot: string, env: NodeJS.ProcessEnv}} ctx
 */
export function scheduledRunnerLockDir(ctx) {
  return `${scheduledStore(ctx.dataRoot, ctx.env.CAREER_OPS_SCHEDULED_JOBS_PATH)}.runner.lock`;
}

/** The scan store under `dataRoot`, as web/src/lib/scheduled-runner-path.mjs's scheduledStorePath gives it. */
function scheduledStore(dataRoot, configured) {
  if (configured) return isAbsolute(configured) ? configured : resolve(dataRoot, configured);
  return join(dataRoot, 'data', 'scheduled-jobs.json');
}

const xmlUnescape = (text) => text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/**
 * The installed scheduled-scan job and the store it runs on, read from the
 * job's own definition rather than from this process's environment: the
 * installer bakes CAREER_OPS_ROOT, CAREER_OPS_DATA_DIR and
 * CAREER_OPS_SCHEDULED_JOBS_PATH into the job as they were set then, and an
 * update run from another shell may have different values.
 *
 *   launchd / cron  the command touches `<store>.tick` before each run
 *   Task Scheduler  the arguments carry `--env NAME=value`; the store is
 *                   resolved with them, the way the installer resolved it
 *
 * The launchd and cron commands name the store as it was resolved when the
 * job was installed (the tick file's). The runner resolves its store again
 * each time it starts, from the path variables it is started with, so `runs`
 * carries those and the checkout the command changes into (runnerStoreNow):
 * the ones the command pins, over the ones its scheduler hands it (crontab
 * lines above the job, a plist's EnvironmentVariables).
 *
 * @param {Ctx} ctx
 * @returns {{installed: false} | {installed: true, store: string, where: string, runs?: {env: Record<string, string>, root: string}} | {installed: true, error: string, where: string}}
 */
export function scheduledScanJob(ctx) {
  const fromTick = (text, where) => {
    const match = /touch '([^']+)\.tick'/.exec(text);
    return match ? { installed: true, store: match[1], where, runs: scanCommandRun(text) } : { installed: true, error: 'its command does not name the store it runs on', where };
  };
  if (ctx.platform === 'darwin') {
    const plist = join(ctx.home, 'Library', 'LaunchAgents', `${SCAN_SCHEDULE.launchdLabel}.plist`);
    if (!existsSync(plist)) return { installed: false };
    try {
      // A comment is nothing launchd reads: a command or a variable left in one is not the job's.
      const raw = withoutXmlComments(readFileSync(plist, 'utf-8'));
      // An EnvironmentVariables entry reaches the runner too; the command's own pins win.
      return inheriting(fromTick(xmlUnescape(raw), plist), plistPathVariables(raw));
    } catch (err) {
      return { installed: true, error: `it cannot be read (${err.message})`, where: plist };
    }
  }
  if (ctx.platform === 'win32') {
    const where = `the task "${SCAN_SCHEDULE.taskName}"`;
    let args;
    try {
      const result = powershell(ctx, `$t = Get-ScheduledTask -TaskName ${psQuote(SCAN_SCHEDULE.taskName)} -ErrorAction SilentlyContinue; if ($null -eq $t) { 'none' } else { $t.Actions[0].Arguments }`);
      if (result.status !== 0) return { installed: true, error: `it cannot be read (${String(result.stderr || '').trim().split(/\r?\n/)[0] || `exit ${result.status}`})`, where };
      args = String(result.stdout || '').trim();
    } catch (err) {
      return { installed: true, error: `it cannot be read (${err.message})`, where };
    }
    if (args === 'none') return { installed: false };
    // Each argument is double-quoted by the installer, which refuses quotes inside values.
    const env = {};
    for (const match of args.matchAll(/"--env"\s+"(CAREER_OPS_ROOT|CAREER_OPS_DATA_DIR|CAREER_OPS_SCHEDULED_JOBS_PATH)=([^"]*)"/g)) {
      // The installer doubles a trailing run of backslashes so it does not escape the closing quote.
      env[match[1]] = match[2].replace(/(\\+)$/, (run) => run.slice(0, run.length / 2));
    }
    if (!('CAREER_OPS_SCHEDULED_JOBS_PATH' in env)) return { installed: true, error: 'its arguments do not carry the environment it runs with', where };
    const store = resolveStoreWith(ctx, env);
    return store ? { installed: true, store, where } : { installed: true, error: 'the store it runs on cannot be resolved', where };
  }
  if (ctx.platform === 'linux' || ctx.platform === 'freebsd' || ctx.platform === 'openbsd') {
    const result = ctx.run('crontab', ['-l']);
    if (result.status !== 0) {
      // No crontab for this user, or no cron here: no job can be installed.
      if (/no crontab|ENOENT|not found/i.test(String(result.stderr || ''))) return { installed: false };
      return { installed: true, error: `crontab -l failed (${String(result.stderr || '').trim().split(/\r?\n/)[0] || `exit ${result.status}`})`, where: 'your crontab' };
    }
    const lines = String(result.stdout || '').split(/\r?\n/);
    const at = lines.findIndex((entry) => entry.includes(SCAN_SCHEDULE.cronMarker));
    if (at < 0) return { installed: false };
    // cron hands the job every `NAME = value` line above it; the command's own pins win.
    return inheriting(fromTick(lines[at].replace(/\\%/g, '%'), 'your crontab'), crontabPathVariables(lines.slice(0, at)));
  }
  return { installed: false };
}

const PATH_VARIABLE = 'CAREER_OPS_ROOT|CAREER_OPS_DATA_DIR|CAREER_OPS_SCHEDULED_JOBS_PATH';

/**
 * `text` as an XML parser reads it past its comments: each one cut out, from
 * its `<!--` to the next `-->`, in one pass from the start. A comment that
 * never ends takes the rest of the text with it.
 */
function withoutXmlComments(text) {
  let out = '';
  let at = 0;
  for (;;) {
    const open = text.indexOf('<!--', at);
    if (open < 0) return out + text.slice(at);
    out += text.slice(at, open);
    const close = text.indexOf('-->', open + 4);
    if (close < 0) return out;
    at = close + 3;
  }
}

/** A scan job read from its command, with the path variables its scheduler hands it besides those the command pins. */
function inheriting(job, inherited) {
  if (job.runs) job.runs.env = { ...inherited, ...job.runs.env };
  return job;
}

/** The path variables set by crontab lines (`NAME = value`, the value optionally in matching quotes); a later line replaces an earlier one. */
function crontabPathVariables(lines) {
  const env = {};
  for (const line of lines) {
    const match = new RegExp(`^\\s*(${PATH_VARIABLE})\\s*=\\s*(.*?)\\s*$`).exec(line);
    if (match) env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return env;
}

/**
 * The path variables a launchd plist sets: those in the EnvironmentVariables
 * dictionary of its root dictionary only, which is the one launchd hands the
 * job. The same key deeper in the plist, or a path variable in any other
 * dictionary, is not. `raw` has its comments removed.
 */
function plistPathVariables(raw) {
  const env = {};
  let depth = 0;
  let wanted = false;
  let from = -1;
  let body = '';
  for (const tag of raw.matchAll(/<(\/?)(dict|array)\s*(\/?)>|<key>([^<]*)<\/key>/g)) {
    if (tag[4] !== undefined) {
      // A key of the root dictionary: the value that follows is its own.
      if (from < 0) wanted = depth === 1 && tag[4] === 'EnvironmentVariables';
    } else if (tag[3]) {
      wanted = false; // an empty container
    } else if (!tag[1]) {
      depth += 1;
      if (wanted && tag[2] === 'dict') from = tag.index + tag[0].length;
      wanted = false;
    } else {
      depth -= 1;
      if (from >= 0 && depth === 1) {
        body = raw.slice(from, tag.index);
        break;
      }
    }
  }
  for (const match of body.matchAll(new RegExp(`<key>(${PATH_VARIABLE})</key>\\s*<string>([^<]*)</string>`, 'g'))) env[match[1]] = xmlUnescape(match[2]);
  return env;
}

/** The path variables launchd reports for a loaded job (`NAME => value`: inherited, then the job's own). */
function launchdPathVariables(report) {
  const env = {};
  for (const match of report.matchAll(new RegExp(`^\\s*(${PATH_VARIABLE}) => (.*?)\\s*$`, 'gm'))) env[match[1]] = match[2];
  return env;
}

/**
 * What a launchd or cron scan command starts the runner with: the path
 * variables the installer pinned into it (web/scripts/install-scan-schedule.sh
 * writes `NAME='value' ` before the node command, for those set at install
 * time) and the checkout it changes into.
 */
function scanCommandRun(text) {
  const env = {};
  for (const match of text.matchAll(/(CAREER_OPS_ROOT|CAREER_OPS_DATA_DIR|CAREER_OPS_SCHEDULED_JOBS_PATH)='([^']*)' /g)) env[match[1]] = match[2];
  return { env, root: (/cd '([^']+)' &&/.exec(text) || [])[1] || '' };
}

/**
 * The store this checkout's scan runner would use if it started now, for a
 * launchd or cron command (`runs`). The command's tick file names the store
 * as resolved at install time, but the runner resolves it again on every
 * start: with no data root pinned into the command, a `.career-ops-data`
 * marker changed since the install sends it to another store, which neither
 * the tick's lock nor this process's own (resolved in this shell, perhaps
 * under an override) need be.
 *
 * '' for a job of another checkout: its runner is that checkout's web/, which
 * this update does not replace. Unknown when the store cannot be resolved.
 *
 * @returns {string | {unknown: string}}
 */
function runnerStoreNow(ctx, runs, where) {
  if (runs.root) {
    const fold = (path) => (ctx.caseInsensitive ? path.toLowerCase() : path);
    const forms = (path) => {
      const out = [resolve(path)];
      try {
        out.push(realpathSync(path));
      } catch { /* not there: its resolved form stands */ }
      return out.map(fold);
    };
    const ours = new Set(forms(ctx.root));
    if (!forms(runs.root).some((form) => ours.has(form))) return '';
  }
  let store = '';
  try {
    store = resolveStoreWith(ctx, runs.env);
  } catch { /* unknown, below */ }
  return store || { unknown: `a scheduled scan is installed (${where}), but the store its runner would use now could not be resolved, so whether one is running cannot be told` };
}

/**
 * The store path a scan job's runner uses under the job's `env`: the data root
 * as path-resolver gives it there, then the store rule above. Only core code
 * is loaded, never web/: recover-web calls this while web/ may be missing
 * (moved aside mid-swap), and a lookup that needed it could never succeed.
 */
function resolveStoreWith(ctx, jobEnv) {
  const env = { ...ctx.env };
  for (const name of ['CAREER_OPS_ROOT', 'CAREER_OPS_DATA_DIR', 'CAREER_OPS_SCHEDULED_JOBS_PATH']) {
    if (jobEnv[name]) env[name] = jobEnv[name];
    else delete env[name];
  }
  const script = [
    "import { pathToFileURL } from 'node:url';",
    `const root = ${JSON.stringify(ctx.root)};`,
    "const { getCareerOpsRoot } = await import(pathToFileURL(root + '/path-resolver.mjs'));",
    'process.stdout.write(getCareerOpsRoot());',
  ].join('\n');
  const result = ctx.run(ctx.execPath, ['--input-type=module', '-e', script], { env });
  const dataRoot = result.status === 0 ? String(result.stdout || '').trim() : '';
  return dataRoot ? scheduledStore(dataRoot, jobEnv.CAREER_OPS_SCHEDULED_JOBS_PATH) : '';
}

/**
 * The runner locks to hold for the scan job as it is installed now: this
 * process's own store's, and every other store a tick of the job could run
 * on. That is the store its command names (as resolved at install time), the
 * one its runner would resolve if it started now (runnerStoreNow), and both
 * again for the job launchd has loaded when that is not the plist's.
 *
 * @param {Ctx} ctx
 * @returns {{dirs: string[]} | {unknown: string}}
 */
function runnerLockDirs(ctx) {
  const job = scheduledScanJob(ctx);
  if (job.installed && 'error' in job) {
    return { unknown: `a scheduled scan is installed (${job.where}), but ${job.error}, so whether one is running cannot be told` };
  }
  const loaded = loadedScanJob(ctx);
  if (loaded && 'unknown' in loaded) return loaded;
  const stores = [];
  const resolved = new Map();
  for (const one of [job.installed && 'store' in job ? job : null, loaded]) {
    if (!one) continue;
    stores.push(one.store);
    if (!one.runs) continue;
    const key = JSON.stringify(one.runs);
    if (!resolved.has(key)) resolved.set(key, runnerStoreNow(ctx, one.runs, one.where));
    const now = resolved.get(key);
    if (typeof now !== 'string') return now;
    stores.push(now);
  }
  const own = scheduledRunnerLockDir(ctx);
  const dirs = [own];
  const fold = (path) => (ctx.caseInsensitive ? path.toLowerCase() : path);
  for (const store of stores) {
    if (!store) continue;
    const jobLock = `${resolve(store)}.runner.lock`;
    if (!dirs.some((dir) => fold(resolve(dir)) === fold(jobLock))) dirs.push(jobLock);
  }
  return { dirs: dirs.sort() };
}

/**
 * The scan job launchd has loaded, from the command launchd itself reports. launchd runs the job as it was when loaded: an install
 * interrupted between writing the new plist and loading it leaves the old
 * job ticking on the old store, which the plist no longer names.
 *
 * null only on launchd's own "no such job" (113, no such service or session,
 * or no launchctl at all). A query that failed any other way, and a loaded
 * job whose command names no store, say nothing about which lock a tick
 * would take: that is `unknown`, and the update defers on it.
 *
 * @param {Ctx} ctx
 * @returns {null | {store: string, where: string, runs: {env: Record<string, string>, root: string}} | {unknown: string}}
 */
function loadedScanJob(ctx) {
  if (ctx.platform !== 'darwin') return null;
  const label = SCAN_SCHEDULE.launchdLabel;
  let result;
  try {
    result = ctx.run('launchctl', ['print', `gui/${ctx.uid}/${label}`]);
  } catch (err) {
    return { unknown: `launchd could not be asked about the scheduled-scan job ${label} (${err.message}), so whether one is running cannot be told` };
  }
  if (result.status === 0) {
    const text = String(result.stdout || '');
    const store = (/touch '([^']+)\.tick'/.exec(text) || [])[1] || '';
    if (!store) return { unknown: `launchd has the scheduled-scan job ${label} loaded, but its command does not name the store it runs on, so whether a scan is running cannot be told` };
    return inheriting({ store, where: `the job launchd has loaded as ${label}`, runs: scanCommandRun(text) }, launchdPathVariables(text));
  }
  if (result.missing || result.status === 113 || /could not find (service|domain)/i.test(`${result.stderr}\n${result.stdout}`)) return null;
  return { unknown: `launchctl print did not say whether the scheduled-scan job ${label} is loaded (${describe(result)}), so whether one is running cannot be told` };
}

// Longer than any scan the runner allows (SCAN_TIMEOUT_MS x MAX_ATTEMPTS), so a
// lock whose owner cannot be read is never taken from a scan still running. A
// lock whose owner is a dead process is reclaimed at once whatever this says.
const RUNNER_LOCK_STALE_MS = 3 * 60 * 60 * 1000;

/**
 * Hold the runner locks for the swap: this process's own store's, and the
 * installed scan job's when that runs on another store. A scan that starts
 * meanwhile finds its lock taken and exits (the job stays due for the next
 * tick); one that is running makes the update wait, then defer. An installed
 * job whose store cannot be read defers too: it might be running.
 *
 * The job is read again once its locks are held. The scan installer can put
 * the job on another store while this waits, and a tick on that store takes
 * a lock this never asked for: the locks are then given back and taken again
 * with the new store's added. The earlier store's is kept, since a tick
 * started before the job moved may still be on its way to that lock. A job
 * installed again after that, while web/ is replaced, is not seen: these
 * locks cover the job as it stood each time it was read.
 *
 * @param {Ctx} ctx
 * @returns {{release: () => void} | {busy: true} | {unknown: string}}
 */
function holdScheduledRunner(ctx) {
  let wanted = runnerLockDirs(ctx);
  if ('unknown' in wanted) return wanted;
  // Every lock is taken, even where the store's directory does not exist yet:
  // a scan that starts during the swap creates it (for its tick file) and takes
  // the lock there. The directory is created for the lock, as the runner would;
  // one that cannot be created throws, and the update defers.
  const deadline = Date.now() + ctx.lockWaitMs;
  for (let moved = 0; ;) {
    const present = wanted.dirs;
    const held = [];
    try {
      for (const dir of present) {
        const lock = tryAcquireDirLockSync(dir, { staleMs: RUNNER_LOCK_STALE_MS, createParent: true, owner: { holder: 'update-system.mjs apply --include-web' } });
        if (!lock) break;
        held.push(lock);
      }
    } catch (err) {
      // Taken so far, given back: the caller never gets a release for them.
      for (const lock of held.reverse()) releaseOrWarn(lock);
      throw err;
    }
    if (held.length === present.length) {
      let now;
      try {
        now = runnerLockDirs(ctx);
      } catch (err) {
        for (const lock of held.reverse()) releaseOrWarn(lock);
        throw err;
      }
      if ('dirs' in now && now.dirs.every((dir) => present.includes(dir))) {
        return { release: () => { for (const lock of held.reverse()) releaseOrWarn(lock); } };
      }
      for (const lock of held.reverse()) releaseOrWarn(lock);
      if ('unknown' in now) return now;
      if (++moved > 3) return { unknown: 'the scheduled scan job keeps being installed on another store, so which lock a scan would take cannot be told' };
      wanted = { dirs: [...new Set([...present, ...now.dirs])].sort() };
      continue;
    }
    for (const lock of held.reverse()) releaseOrWarn(lock);
    if (Date.now() >= deadline) return { busy: true };
    ctx.sleep(Math.min(1000, Math.max(0, deadline - Date.now())));
  }
}

// ── processes using web/ ───────────────────────────────────────

/**
 * Processes of this user whose working directory is in one of `dirs`: an
 * `npm ci` or `npm run build` the interrupted update started (they outlive an
 * updater killed on its own), the build's workers, or a dashboard run by hand
 * in web/. A tree renamed under them keeps them writing into it, wherever it
 * went, so recovery moves nothing while one runs.
 *
 *   Linux     /proc/<pid>/cwd
 *   others    lsof, for this user's processes
 *   Windows   not listed: Windows refuses to rename a directory that is a
 *             running process's working directory, so the restore's first
 *             rename fails before any tree moves
 *
 * @param {Ctx} ctx
 * @param {string[]} dirs
 * @returns {{pids: number[], unchecked?: string} | {unknown: string}}
 */
export function processesUsing(ctx, dirs) {
  const listed = ctx.processDirs();
  if ('unknown' in listed) return listed;
  if ('unchecked' in listed) return { pids: [], unchecked: listed.unchecked };
  const fold = (path) => (ctx.caseInsensitive ? path.toLowerCase() : path);
  const wanted = dirs.filter((dir) => exists(dir)).map((dir) => {
    try {
      return fold(realpathSync(dir));
    } catch {
      return fold(resolve(dir));
    }
  });
  const pids = new Set();
  for (const { pid, cwd } of listed.entries) {
    if (pid === process.pid) continue;
    const at = fold(cwd);
    if (wanted.some((dir) => at === dir || at.startsWith(dir.endsWith(sep) ? dir : `${dir}${sep}`))) pids.add(pid);
  }
  return { pids: [...pids].sort((a, b) => a - b) };
}

/** Each process's working directory, from the OS (createWebUpdateContext's processDirs). */
function listProcessDirs(uid) {
  if (process.platform === 'win32') return { unchecked: 'Windows keeps a directory in use from being renamed' };
  if (process.platform === 'linux') {
    let names;
    try {
      names = readdirSync('/proc');
    } catch (err) {
      return { unknown: `/proc cannot be read (${err.message})` };
    }
    const entries = [];
    for (const name of names) {
      if (!/^\d+$/.test(name)) continue;
      try {
        entries.push({ pid: Number(name), cwd: readlinkSync(`/proc/${name}/cwd`) });
      } catch { /* gone, or another user's: not one this user's update started */ }
    }
    // This process is always there: without it, /proc is not the real one.
    if (!entries.some((entry) => entry.pid === process.pid)) return { unknown: '/proc does not list this process' };
    return { entries };
  }
  const result = spawnSync('lsof', ['-n', '-P', '-w', '-a', '-d', 'cwd', ...(uid === undefined ? [] : ['-u', String(uid)]), '-F', 'pn'], {
    encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024, timeout: 60_000, windowsHide: true,
  });
  const entries = [];
  let pid = 0;
  for (const line of String(result.stdout || '').split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (line.startsWith('n') && pid) entries.push({ pid, cwd: line.slice(1) });
  }
  // A timeout or a signal leaves a list cut short; and this process is always
  // listed, so an empty list means lsof did not run.
  if (result.error || result.signal || entries.length === 0) {
    return { unknown: `lsof could not list processes (${result.error?.message || result.signal || String(result.stderr || '').trim().split(/\r?\n/)[0] || `exit ${result.status}`})` };
  }
  return { entries };
}

// ── install and build ──────────────────────────────────────────

/**
 * How to run npm without a shell (web/src/lib/web-service-prepare.mjs
 * npmInvocation, inlined for a target web/ that predates it).
 */
export function npmInvocation({ platform, execPath, exists: has }) {
  if (platform !== 'win32') return { command: 'npm', prefix: [], shell: false };
  const cli = win32.join(win32.dirname(execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  if (has(cli)) return { command: execPath, prefix: [cli], shell: false };
  return { command: 'npm.cmd', prefix: [], shell: true };
}

/**
 * `npm ci` and `npm run build` in the new web/. Through the target's own
 * prepareService() when it has one, with the fingerprint the dashboard service
 * computes, so the stamps it writes are the ones the service reads and the
 * service does not install and build a second time when it starts.
 *
 * @param {Ctx} ctx
 * @returns {Promise<void>} Throws on any failure.
 */
async function prepareWeb(ctx) {
  const webDir = join(ctx.root, WEB_DIR);
  if (!existsSync(join(webDir, 'package-lock.json'))) {
    throw new Error('web/package-lock.json is missing, so dependencies cannot be installed from the lockfile');
  }
  const env = { ...ctx.env };
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
  env[pathKey] = [dirname(ctx.execPath), env[pathKey]].filter(Boolean).join(ctx.platform === 'win32' ? ';' : ':');
  let failure = '';
  const runNpm = (/** @type {string[]} */ args) => {
    const timeout = args[0] === 'ci' ? ctx.installTimeoutMs : ctx.buildTimeoutMs;
    const result = ctx.runNpm(args, { cwd: webDir, env, timeout });
    if (result.error) {
      failure = /ETIMEDOUT/.test(String(result.error.code || result.error.message))
        ? `npm ${args.join(' ')} timed out after ${Math.round(timeout / 1000)}s`
        : `could not run npm: ${result.error.message}`;
    }
    return result.status;
  };
  const log = (line) => ctx.log(`  ${line}`);
  const preparePath = join(webDir, 'src', 'lib', 'web-service-prepare.mjs');
  try {
    if (existsSync(preparePath)) {
      const prepare = await import(pathToFileURL(preparePath).href);
      const git = (/** @type {string[]} */ args) => {
        try {
          return ctx.gitRaw(...args);
        } catch {
          return null;
        }
      };
      prepare.prepareService({
        webDir,
        runtime: `${process.version} ${process.platform} ${process.arch}`,
        env,
        fs,
        fingerprint: () => prepare.sourceFingerprint({
          git,
          walk: () => '',
          untracked: () => prepare.untrackedSignature({ fs, git, repoRoot: ctx.root }),
        }),
        runNpm,
        log,
      });
      return;
    }
    for (const [step, args] of [['npm ci', ['ci']], ['npm run build', ['run', 'build']]]) {
      log(`${step}...`);
      const status = runNpm(args);
      if (status !== 0) throw new Error(`${step} failed (exit ${status ?? 'unknown'})`);
    }
  } catch (err) {
    throw new Error(failure ? `${err.message}: ${failure}` : err.message);
  }
}

// ── commit hooks ───────────────────────────────────────────────

/** The hooks `git commit` runs, in its order. */
const COMMIT_HOOKS = ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit'];

/**
 * The commit hooks this repository has. Where git can list them (`git hook
 * list`), it is asked, so hooks defined in config (`hook.<name>.event`, in any
 * scope) count as well as hook files. Otherwise a hook is a file where git looks
 * (honouring core.hooksPath), executable outside Windows, as git requires.
 *
 * @param {Ctx} ctx
 */
export function presentCommitHooks(ctx) {
  if (ctx.gitHookRunSupported() && ctx.gitHookListSupported()) {
    return COMMIT_HOOKS.filter((name) => {
      const listed = ctx.gitHookList(name);
      if (listed.status === 0) return listed.stdout.trim() !== '';
      if (/no hooks found/i.test(listed.stderr)) return false;
      throw new Error(`git hook list ${name} failed: ${listed.stderr.trim().split(/\r?\n/)[0] || `exit ${listed.status}`}`);
    });
  }
  return COMMIT_HOOKS.filter((name) => {
    try {
      const path = resolve(ctx.root, ctx.git('rev-parse', '--git-path', `hooks/${name}`));
      const stat = statSync(path);
      return stat.isFile() && (ctx.platform === 'win32' || (stat.mode & 0o111) !== 0);
    } catch {
      return false;
    }
  });
}

/**
 * Why the web/ commit cannot go through this repository's commit hooks, or ''.
 * The commit is made with `git commit-tree` (so it never builds on a commit
 * made meanwhile and never consumes a merge in progress), which runs no hook
 * itself; `git hook run` (git 2.36 and later) runs them the way `git commit`
 * would. A git without it, in a repository that has commit hooks, defers the
 * update rather than commit around them.
 *
 * @param {Ctx} ctx
 */
export function commitHooksProblem(ctx) {
  let present;
  try {
    present = presentCommitHooks(ctx);
  } catch (err) {
    return `this repository's commit hooks cannot be listed (${err.message}), so the web/ commit cannot go through them`;
  }
  if (present.length === 0 || ctx.gitHookRunSupported()) return '';
  return `this repository has commit hooks (${present.join(', ')}), and this git cannot run them for the web/ commit (git 2.36 or later can); update git, then run the same command again`;
}

/** Run one hook the way `git commit` does: its output on stderr, a failure stops the commit. */
function runCommitHook(ctx, name, args, env) {
  const status = ctx.runGitHook(name, args, env);
  if (status !== 0) throw new Error(`the ${name} hook failed (exit ${status ?? 'unknown'}), so the web/ commit was not made`);
}

/** `git commit`'s default cleanup for a message it does not open in an editor. */
const cleanMessage = (text) => `${text.split(/\r?\n/).map((line) => line.replace(/\s+$/, '')).join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`;

// ── the transaction ────────────────────────────────────────────

/**
 * Commit web/ at `source` on top of `headBefore`, changing nothing else. The
 * tree is built in a temporary index (the user's index and anything staged in
 * it are not touched); `git commit-tree` makes the commit with `headBefore` as
 * its only parent, signed when commit.gpgSign asks for it, and HEAD moves to it
 * only if it is still `headBefore` (update-ref's compare-and-swap), so a commit
 * made meanwhile is never built on or reverted, and no in-progress merge state
 * is consumed. The real index then takes the new web/ entries only.
 */
/** One digest of web/ entries (mode, object, stage, path), in a stable order. */
function webEntriesDigest(entries) {
  return createHash('sha256').update(entries.sort().join('\0')).digest('hex');
}

/** The live index's web/ entries, as one digest: staged content and modes alike. */
function indexWebDigest(ctx) {
  return webEntriesDigest(nul(ctx.gitRaw('ls-files', '-s', '-z', '--', `${WEB_DIR}/`)).map((line) => {
    const tab = line.indexOf('\t');
    const [mode, object, stage] = line.slice(0, tab).split(' ');
    return `${mode} ${object} ${stage}\t${line.slice(tab + 1)}`;
  }));
}

/**
 * The live index's path, refused when it is a symbolic link: git locks and
 * replaces the file the link points to, and replacing the link itself would
 * cut the index loose from that file.
 */
function liveIndexPath(ctx) {
  const indexPath = resolve(ctx.root, ctx.git('rev-parse', '--git-path', 'index'));
  let link = false;
  try {
    link = lstatSync(indexPath).isSymbolicLink();
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  if (link) throw new Error(`the index (${indexPath}) is a symbolic link, which the updater does not write through`);
  return indexPath;
}

/**
 * Read and set the live index's web/ entries the way git writes its index:
 * under git's own lock (index.lock, taken exclusively), from the reading to
 * the write. A git add, reset or commit that starts meanwhile finds the lock
 * taken and stops, instead of writing entries that are then replaced.
 *
 * The lock is recorded before git can see it: the file is made under a name
 * of this run's, that name goes to `recordLock` (the journal, so a recovery
 * removes the lock if the process dies holding it), and only then is it linked
 * as index.lock, which fails as git's own lock does when one is held. The
 * run's name stays for as long as the lock is held: index.lock is this run's
 * exactly while the two are one file (lockIsOwn), and nothing else is removed.
 * Once the lock was not taken after all, or is released without having become
 * the index, `recordLock(null)` takes the record back: one still in a journal
 * is then a run that died somewhere in here.
 *
 * `decide` runs once the lock is held and reads the index: it returns the
 * commit whose web/ entries the index takes, or '' to leave it as it is.
 * Before the write, `beforeIndexWrite` runs, then `whileLocked` (the HEAD move);
 * the new index is built in a copy, written in full into the lock file and
 * renamed into place. Anything that throws first leaves the index as it was.
 * `busy` is the error for a lock another git command holds.
 */
function withIndexLock(ctx, { decide, recordLock = () => {}, beforeIndexWrite = () => {}, whileLocked = () => {}, busy }) {
  const indexPath = liveIndexPath(ctx);
  const lockPath = `${indexPath}.lock`;
  const forget = () => {
    try {
      recordLock(null);
    } catch { /* the record stays: a recovery looks at the lock again */ }
  };
  let lock;
  try {
    lock = takeIndexLock(lockPath, recordLock, busy);
  } catch (err) {
    // Not taken, so there is no lock to remember, unless one was left behind.
    if (!err?.lockLeft) forget();
    throw err;
  }
  let { fd } = lock;
  const temp = join(dirname(indexPath), `career-ops-web-index-${process.pid}-${randomBytes(3).toString('hex')}`);
  let placed = false;
  let failed;
  try {
    const commit = decide();
    if (!commit) return false;
    beforeIndexWrite();
    whileLocked();
    if (existsSync(indexPath)) copyFileSync(indexPath, temp);
    ctx.gitEnv({ GIT_INDEX_FILE: temp }, 'reset', '-q', commit, '--', WEB_DIR);
    const data = readFileSync(temp);
    for (let offset = 0; offset < data.length;) {
      const written = writeSync(fd, data, offset, data.length - offset);
      if (!(written > 0)) throw new Error(`the new index could not be written in full to ${lockPath}`);
      offset += written;
    }
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameRetry(ctx, lockPath, indexPath);
    placed = true;
    return true;
  } catch (err) {
    failed = err;
    throw err;
  } finally {
    // A lock taken in place has no second name: only its open descriptor
    // keeps its inode from being reused, so it is compared with index.lock
    // before the descriptor is closed. Undefined: that could not be told (the
    // check failed, or the descriptor was already closed for a rename that
    // then failed).
    let inPlace;
    let unchecked;
    if (!placed && !lock.own && fd !== undefined) {
      try {
        inPlace = isOpenFile(lockPath, fd);
      } catch (err) {
        unchecked = err;
      }
    }
    if (fd !== undefined) closeSync(fd);
    // Settled: the lock is the index now, is removed, or is no longer the file
    // taken here (removed by hand meanwhile, and taken by a git command since).
    // A lock that cannot be told either way is left, with its record.
    let settled = placed;
    try {
      if (!placed && (lock.own || inPlace !== undefined)) {
        if (lock.own ? lockIsOwn(lockPath, lock.own) : inPlace) rmSync(lockPath, { force: true });
        settled = true;
      }
    } finally {
      // The run's name goes only once the lock is settled. While index.lock
      // could not be checked or removed, the name stays with the record: it is
      // what lets a recovery prove the lock is the update's and remove it.
      // Placed, it is a second name for the live index, and a failure to
      // remove it does not undo an index written.
      if (lock.own && settled) {
        try {
          rmSync(lock.own, { force: true, maxRetries: 3, retryDelay: 50 });
        } catch (err) {
          if (!placed) throw err;
        }
      }
      if (settled && !placed) forget();
      rmSync(temp, { force: true });
    }
    // The lock was left, with its record, because it could not be compared.
    // That is said even when nothing else went wrong (an undo that had no
    // index to write returns normally otherwise, and its caller would then
    // drop the record and the journal with index.lock still in place).
    if (unchecked) {
      throw Object.assign(new Error(`${lockPath} was taken for the update and could not be checked before it was released (${unchecked.message}), so it was left`
        + `${failed ? `; this followed: ${failed.message}` : ''}. Remove it once no git command is running in this checkout, then run \`node update-system.mjs recover-web\``),
      { indexPending: true, lockUnresolved: true });
    }
  }
}

/** A file's identity (device and inode), or null when there is none at `path`. */
function fileIdentity(path) {
  try {
    const stat = lstatSync(path, { bigint: true });
    return { dev: stat.dev, ino: stat.ino };
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
}

/** Whether `path` is the file open at `fd`. While the descriptor is open, its inode is in use and cannot be another file's. */
function isOpenFile(path, fd) {
  const at = fileIdentity(path);
  if (!at) return false;
  const open = fs.fstatSync(fd, { bigint: true });
  return at.ino === open.ino && at.dev === open.dev;
}

/**
 * Whether index.lock is the lock file this update made: it is when it and
 * `own`, the run's own name for that file, are one file. While that name is
 * there the inode is in use, so a lock git made later can never pass for the
 * update's, as it could by an inode number alone (numbers are reused once a
 * file is gone).
 */
function lockIsOwn(lockPath, own) {
  const lock = fileIdentity(lockPath);
  const pin = lock && fileIdentity(own);
  return Boolean(pin) && lock.ino === pin.ino && lock.dev === pin.dev;
}

/** No hard links on this filesystem (FAT, some network shares). */
const NO_LINKS = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS']);

/**
 * index.lock, taken as withIndexLock describes.
 *
 * @returns {{fd: number, ino: string, own?: string}} its open descriptor, and
 *   the run's own name for the file (kept until the lock is released or placed)
 */
function takeIndexLock(lockPath, recordLock, busy) {
  const own = join(dirname(lockPath), `${OWN_LOCK_PREFIX}${process.pid}-${randomBytes(3).toString('hex')}`);
  const fd = openSync(own, 'wx');
  const ino = fstatIno(fd);
  let held = false;
  try {
    recordLock({ path: lockPath, ino, own });
    try {
      fs.linkSync(own, lockPath);
      held = true;
    } catch (err) {
      if (err?.code === 'EEXIST') throw busy(lockPath);
      if (!NO_LINKS.has(err?.code)) throw err;
    }
  } finally {
    if (!held) {
      closeSync(fd);
      rmSync(own, { force: true });
    }
  }
  if (held) return { fd, ino, own };
  // Without hard links the lock is created in place. The journal already
  // holds a lock record by now (written above, before any lock existed), so a
  // run killed anywhere from here leaves a journal that says a lock may be
  // held. Nothing can prove later that an index.lock is this run's, so a
  // recovery never removes it: it stops on it, journal kept, and says so
  // (releaseRunIndexLock).
  let direct;
  try {
    direct = openSync(lockPath, 'wx');
  } catch (err) {
    if (err?.code === 'EEXIST') throw busy(lockPath);
    throw err;
  }
  let directIno = '';
  try {
    directIno = fstatIno(direct);
    recordLock({ path: lockPath, ino: directIno });
    return { fd: direct, ino: directIno };
  } catch (err) {
    // Removed only while it is still the file opened here, which the open
    // descriptor can tell (withIndexLock's cleanup has the reasoning): one
    // removed by hand and taken by a git command since is that command's.
    let ours;
    let left = '';
    try {
      ours = isOpenFile(lockPath, direct);
    } catch (checkErr) {
      left = `checked before it was released (${checkErr.message})`;
    }
    closeSync(direct);
    if (ours) {
      try {
        rmSync(lockPath, { force: true });
      } catch (rmErr) {
        left = `removed (${rmErr.message})`;
      }
    }
    if (left) {
      // The lock is still there, or may be. It stays on record (written again
      // here, in case the journal can take it now; the record from before the
      // lock existed says the same), and `lockLeft` keeps withIndexLock from
      // taking that record back: the undo then stops on the lock, with the
      // journal kept, instead of reporting an update undone with git unable
      // to write the index.
      try {
        recordLock({ path: lockPath, ino: directIno });
      } catch { /* the earlier record stands */ }
      throw Object.assign(new Error(`${lockPath} was created for the update and could be neither recorded (${err.message}) nor ${left}; `
        + 'remove it once no git command is running in this checkout, then run `node update-system.mjs recover-web`'), { indexPending: true, lockUnresolved: true, lockLeft: true });
    }
    throw err;
  }
}

/**
 * The web/ commit's index handoff: under the index lock, the entries must
 * still be `indexWeb`, what they were when the update started. Anything
 * staged under web/ since is the user's, and the commit is not made.
 */
function setIndexWebLocked(ctx, commit, indexWeb, { recordLock, beforeIndexWrite, whileLocked }) {
  withIndexLock(ctx, {
    recordLock,
    beforeIndexWrite,
    whileLocked,
    busy: (lockPath) => new Error(`another git command is writing the index (${lockPath} exists), so the web/ commit was not made; run the same command again once it has finished`),
    decide: () => {
      let now;
      try {
        now = indexWebDigest(ctx);
      } catch (err) {
        throw new Error(`the index's web/ entries could not be read, so the web/ commit was not made (${err.message})`);
      }
      if (now !== indexWeb) {
        throw new Error('files under web/ were staged while the update ran, so the web/ commit was not made and they are left staged; '
          + 'commit or unstage them, then run the same command again');
      }
      return commit;
    },
  });
}

function fstatIno(fd) {
  return String(fs.fstatSync(fd, { bigint: true }).ino);
}

/**
 * The index.lock a run took (journal.indexLock) and died holding: removed, so
 * git and the index reset below can write the index again. Only when it is
 * provably that run's: index.lock and the run's own name for it (still there,
 * since the run died before removing it) are one file.
 *
 * Any other index.lock found while the journal still holds the record is left,
 * and recovery stops on it (lockUnresolved) with the journal kept: it may be
 * a lock another git command holds, or the update's own, taken where it could
 * keep no second name (no hard links) and so beyond proof. Finishing with it
 * in place would report a recovery that leaves git unable to write the index.
 *
 * The record is checked first: it must name this checkout's index.lock, and
 * its second file one of the updater's beside it (journalProblem), so a
 * journal edited by hand cannot point the removals below anywhere else.
 *
 * Between the ownership check and the removal, index.lock could in principle
 * be removed by hand and taken by a git command: no filesystem call removes a
 * name only if it is still a given file, and a rename in either direction
 * between the lock and the run's own name would itself move a lock that is
 * not the run's. It takes a hand removal while this runs, so docs/SCRIPTS.md
 * says not to make one until the update or recover-web has exited.
 */
function releaseRunIndexLock(ctx, journal) {
  const held = journal.indexLock;
  if (!held?.path) return;
  const pending = (what, err) => Object.assign(new Error(`${what} (${err.message})`), { indexPending: true });
  let expected;
  try {
    expected = `${liveIndexPath(ctx)}.lock`;
  } catch (err) {
    throw pending('this checkout\'s index lock could not be located', err);
  }
  if (!sameDirectory(dirname(held.path), dirname(expected)) || basename(held.path) !== basename(expected)) {
    throw Object.assign(new Error(`the update journal records an index lock at ${held.path}, which is not this checkout's (${expected}), so nothing there was removed; `
      + 'correct or remove the journal\'s indexLock entry, then run recover-web again'), { indexPending: true });
  }
  let ours;
  let there;
  try {
    ours = Boolean(held.own) && lockIsOwn(held.path, held.own);
    there = ours || fileIdentity(held.path) !== null;
  } catch (err) {
    throw pending(`the index lock the update held (${held.path}) could not be checked`, err);
  }
  if (ours) {
    try {
      rmSync(held.path, { force: true });
    } catch (err) {
      throw pending(`the index lock the update held (${held.path}) could not be removed`, err);
    }
  }
  // The run's own name for the lock file (killed before it was linked, while
  // it held the lock, or once the lock had become the index): this run's
  // alone, so it goes either way, after the lock it vouched for.
  if (held.own) {
    try {
      rmSync(held.own, { force: true });
    } catch (err) {
      throw pending(`the update's temporary lock file (${held.own}) could not be removed`, err);
    }
  }
  if (there && !ours) {
    throw Object.assign(new Error(`${held.path} exists and cannot be shown to be the lock the interrupted update held, so it was left. `
      + 'If a git command is running in this checkout, let it finish; if none is, remove that file. Then run `node update-system.mjs recover-web` again.'),
    { indexPending: true, lockUnresolved: true });
  }
}

/** Two spellings of one directory: the same path, or the same place once links are resolved. */
function sameDirectory(a, b) {
  if (resolve(a) === resolve(b)) return true;
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
}

function commitWeb(ctx, paths, source, headBefore, message, { indexWeb, recordLock, beforeIndexWrite }) {
  const env = { GIT_INDEX_FILE: paths.index };
  ctx.gitEnv(env, 'read-tree', headBefore);
  ctx.gitEnv(env, 'rm', '-r', '--cached', '-q', '--ignore-unmatch', '--', WEB_DIR);
  ctx.gitEnv(env, 'read-tree', `--prefix=${WEB_DIR}/`, `${source}:${WEB_DIR}`);
  // HEAD already records this web/ (only the directory on disk was missing or
  // incomplete): there is nothing to commit, and the index takes HEAD's entries.
  if (ctx.gitEnv(env, 'write-tree') === ctx.git('rev-parse', `${headBefore}^{tree}`)) {
    rmSync(paths.index, { force: true });
    setIndexWebLocked(ctx, headBefore, indexWeb, { recordLock, beforeIndexWrite });
    return '';
  }
  const tree = ctx.gitEnv(env, 'write-tree');
  // The repository's commit hooks, as `git commit` would run them: pre-commit
  // sees the commit's index (GIT_INDEX_FILE), the message hooks its message.
  const hooks = presentCommitHooks(ctx);
  if (hooks.length > 0) {
    const hookEnv = { GIT_INDEX_FILE: resolve(paths.index), GIT_EDITOR: ':' };
    if (hooks.includes('pre-commit')) {
      runCommitHook(ctx, 'pre-commit', [], hookEnv);
      // web/ is taken whole from the target: a hook that changes what is
      // committed would leave HEAD:web different from it.
      const rewritten = nul(ctx.gitEnvRaw(env, 'diff', '--name-only', '-z', '--no-renames', '--', `${WEB_DIR}/`));
      if (ctx.gitEnv(env, 'write-tree') !== tree || rewritten.length > 0) {
        throw new Error('the pre-commit hook changed the files being committed, so the web/ commit was not made (web/ is taken from the target unchanged)'
          + (rewritten.length > 0 ? `; it rewrote ${rewritten[0]}${rewritten.length > 1 ? ` and ${rewritten.length - 1} more` : ''}` : ''));
      }
    }
    const messageFile = join(paths.dir, 'COMMIT_EDITMSG');
    writeFileSync(messageFile, `${message}\n`);
    if (hooks.includes('prepare-commit-msg')) runCommitHook(ctx, 'prepare-commit-msg', [messageFile, 'message'], hookEnv);
    if (hooks.includes('commit-msg')) runCommitHook(ctx, 'commit-msg', [messageFile], hookEnv);
    const edited = cleanMessage(readFileSync(messageFile, 'utf-8'));
    rmSync(messageFile, { force: true });
    if (!edited.trim()) throw new Error('a commit hook left the commit message empty, so the web/ commit was not made');
    // The run trailer is how recovery recognises this commit: kept even if a hook dropped it.
    const trailer = message.slice(message.lastIndexOf(RUN_TRAILER));
    message = edited.includes(trailer) ? edited : `${edited.trimEnd()}\n\n${trailer}\n`;
  }
  rmSync(paths.index, { force: true });
  let sign = [];
  try {
    if (ctx.git('config', '--type=bool', 'commit.gpgSign') === 'true') sign = ['-S'];
  } catch { /* unset */ }
  const commit = ctx.git('commit-tree', tree, '-p', headBefore, ...sign, '-m', message);
  setIndexWebLocked(ctx, commit, indexWeb, {
    recordLock,
    beforeIndexWrite,
    whileLocked: () => {
      try {
        ctx.git('update-ref', '-m', 'career-ops: web/ update', 'HEAD', commit, headBefore);
      } catch (err) {
        throw new Error(`HEAD moved during the web/ update (it is no longer ${headBefore}), so the web/ commit was not made: ${err.message}`);
      }
    },
  });
  // As after `git commit`: notification only, its status changes nothing.
  if (hooks.includes('post-commit')) ctx.runGitHook('post-commit', [], {});
  return commit;
}

const headMovedOnNote = (head) => `Left the index's web/ entries as they are: HEAD moved on to ${head} while the web/ commit was being undone, `
  + 'so what is staged under web/ is left to you (`git status -- web/` shows it).';

/** HEAD back to `headBefore` if it is still `commit`, and the index's web/ entries with it. */
function undoCommit(ctx, journal) {
  // A run killed while it held index.lock left it: no index write below (nor
  // the user's git) can be made until it goes.
  releaseRunIndexLock(ctx, journal);
  // The index's web/ entries already what they were before the update: there
  // is nothing of the run's in them to put back, whatever path brought them
  // there (the user's own staging of the target's web/ included).
  const indexAsBefore = () => Boolean(journal.indexWeb) && indexWebDigest(ctx) === journal.indexWeb;
  // The index's web/ read and, when `decide` names a commit, reset to it, all
  // under git's index lock, so nothing the user stages between the two is
  // replaced. Any failure keeps the journal (indexPending) for the next run.
  const undoIndexLocked = (decide, failure) => {
    try {
      return withIndexLock(ctx, {
        decide,
        recordLock: (indexLock) => setPhase(ctx, journal, journal.phase, { indexLock: indexLock || undefined }),
        busy: (lockPath) => new Error(`another git command is writing the index (${lockPath} exists); if none is running, that lock is stale: remove it and run recover-web again`),
      });
    } catch (err) {
      if (err?.indexPending || err?.headPending) throw err;
      throw Object.assign(new Error(`${failure} (${err.message})`), { indexPending: true });
    }
  };
  let head;
  try {
    head = ctx.git('rev-parse', 'HEAD');
  } catch (err) {
    // Where HEAD is cannot be told, so whether the commit is undone cannot
    // either: the journal stays for the next run.
    throw Object.assign(new Error(`HEAD could not be read, so the web/ update commit may still be on it (${err.message})`), { headPending: true });
  }
  let commit = journal.newCommit || '';
  if (!commit && head !== journal.headBefore) {
    // Interrupted between the commit and recording it: the commit is ours only
    // when it is on top of headBefore and names this run. Only an answer git
    // gives settles that. A git error leaves it open whether the run's commit
    // is on HEAD, so it is thrown and the journal stays for the next run.
    const unsettled = (err) => Object.assign(
      new Error(`whether HEAD ${head} holds the web/ update commit could not be told, so the commit may still be on it (${err.message})`),
      { headPending: true },
    );
    // `rev-list --parents` answers for a root commit too, where `<sha>^` fails.
    const firstParent = (sha) => ctx.git('rev-list', '--parents', '-n', '1', sha).split(/\s+/)[1] || '';
    try {
      if (firstParent(head) === journal.headBefore
        && ctx.git('log', '-1', '--format=%B', head).includes(`${RUN_TRAILER}${journal.run}`)) commit = head;
    } catch (err) {
      throw unsettled(err);
    }
    if (!commit) {
      // Committed on since: the run's commit, if it was made, is the child of
      // headBefore on HEAD's history that names this run. Exit 1 from
      // --is-ancestor is git's "no": headBefore is not under HEAD, so nothing
      // of this run is on it. Any other failure is not an answer.
      let under = true;
      try {
        ctx.git('merge-base', '--is-ancestor', journal.headBefore, head);
      } catch (err) {
        if (err?.status !== 1) throw unsettled(err);
        under = false;
      }
      if (under) {
        try {
          const named = ctx.git('rev-list', '--ancestry-path', '--fixed-strings', `--grep=${RUN_TRAILER}${journal.run}`, `${journal.headBefore}..${head}`)
            .split('\n').filter(Boolean);
          const ours = named.find((sha) => firstParent(sha) === journal.headBefore);
          if (ours) commit = ours;
        } catch (err) {
          throw unsettled(err);
        }
      }
    }
  }
  if (!commit && !journal.newCommit && head === journal.headBefore && journal.indexWrite) {
    // HEAD is at headBefore, but the run had reached its index reset (marked
    // just before it) and may have made it before being killed, and HEAD was
    // then moved back by hand (git reset --soft, update-ref): the commit is out
    // of reach, and the index may hold the source's web/. Put back only that,
    // and only when the index did not already hold the source's web/ before
    // the update (staged by the user, then theirs). Entries that are neither
    // the previous nor the source's are the user's too. A run that never got
    // to the reset never wrote the index, and has nothing to put back.
    let staged = [];
    let theirs = false;
    let movedTo = '';
    const reset = undoIndexLocked(() => {
      let fromRun;
      try {
        // Read again under the lock: a HEAD that moved since it was read
        // above is the user's, and so is the index it left. This narrows the
        // window and cannot close it: a ref update takes no index lock, so
        // one that lands after this reading and before the new index is in
        // place is not seen.
        const now = ctx.git('rev-parse', 'HEAD');
        if (now !== journal.headBefore) {
          movedTo = now;
          return '';
        }
        staged = nul(ctx.gitRaw('diff', '--cached', '--name-only', '-z', '--no-renames', journal.headBefore, '--', `${WEB_DIR}/`));
        fromRun = staged.length > 0
          && nul(ctx.gitRaw('diff', '--cached', '--name-only', '-z', '--no-renames', journal.source, '--', `${WEB_DIR}/`)).length === 0
          && !indexAsBefore();
      } catch (err) {
        throw Object.assign(new Error(`HEAD is at ${journal.headBefore}, but the index's web/ entries could not be compared with it (${err.message})`), { indexPending: true });
      }
      theirs = staged.length > 0 && !fromRun;
      return fromRun ? journal.headBefore : '';
    }, `HEAD is at ${journal.headBefore}, but the index's web/ entries, still the update's, could not be reset`);
    if (theirs) {
      ctx.warn(`Left the index's web/ entries as they are: ${staged.length} file(s) are staged under web/ that this update did not stage (for example ${staged[0]}).`);
    }
    if (movedTo) ctx.warn(headMovedOnNote(movedTo));
    // The lock taken for this is released or is the index now: not the run's to remove.
    setPhase(ctx, journal, journal.phase, { indexLock: undefined });
    return reset ? 'undone' : 'none';
  }
  if (commit && head === commit) {
    // Recorded before HEAD moves: a restore killed between moving HEAD and
    // resetting the index would otherwise find HEAD at headBefore on its next
    // run, take the commit as undone, and leave the new web/ in the index.
    // HEAD has not moved yet, so the undo is still owed: a failed write keeps
    // the journal (as it stands) for the next recover-web to make it.
    try {
      setPhase(ctx, journal, journal.phase, { newCommit: commit, indexRestore: true });
    } catch (err) {
      throw Object.assign(new Error(`HEAD is still the web/ update commit ${commit}: the undo could not be recorded before moving it back to ${journal.headBefore} (${err.message})`), { headPending: true });
    }
    try {
      ctx.git('update-ref', '-m', 'career-ops: undo web/ update', 'HEAD', journal.headBefore, commit);
    } catch (err) {
      let now = '';
      try {
        now = ctx.git('rev-parse', 'HEAD');
      } catch { /* unreadable: taken as still the commit */ }
      // Still on the run's commit (a ref lock left by another git, say): the
      // undo is owed, and the journal stays so the next recover-web makes it.
      // A HEAD the user moved on meanwhile is theirs, and only reported below.
      if (!now || now === commit) {
        throw Object.assign(new Error(`HEAD is still the web/ update commit ${commit}: it could not be moved back to ${journal.headBefore} (${err.message})`), { headPending: true });
      }
      head = now;
    }
    if (head === commit) head = journal.headBefore;
  }
  if (journal.indexRestore && journal.newCommit && head === journal.headBefore) {
    // Only while the index's web/ is still what the commit put there: anything
    // staged under web/ since is the user's, and is left as it is.
    // Killed before the commit's own index reset, the index still holds the
    // previous web/: there is nothing to put back.
    let staged = [];
    let movedTo = '';
    undoIndexLocked(() => {
      let alreadyBack;
      try {
        // Read again under the lock: a commit made since HEAD was moved back
        // is the user's, and resetting the index under it would stage the
        // previous web/ against that commit. (A ref update takes no index
        // lock, so one landing after this reading and before the new index
        // is in place is still not seen: the window is narrowed, not closed.)
        const now = ctx.git('rev-parse', 'HEAD');
        if (now !== journal.headBefore) {
          movedTo = now;
          return '';
        }
        alreadyBack = indexAsBefore()
          || nul(ctx.gitRaw('diff', '--cached', '--name-only', '-z', '--no-renames', journal.headBefore, '--', `${WEB_DIR}/`)).length === 0;
        staged = alreadyBack ? [] : nul(ctx.gitRaw('diff', '--cached', '--name-only', '-z', '--no-renames', journal.newCommit, '--', `${WEB_DIR}/`));
      } catch (err) {
        // Without the comparison it cannot be told whether the index still
        // holds the new web/: the journal stays, so the next run looks again.
        throw Object.assign(new Error(`HEAD is back at ${journal.headBefore}, but the index's web/ entries could not be compared with it (${err.message})`), { indexPending: true });
      }
      // Already back: nothing to reset. Staged since: the user's, left alone.
      return !alreadyBack && staged.length === 0 ? journal.headBefore : '';
    }, `HEAD is back at ${journal.headBefore}, but the index's web/ entries could not be reset`);
    if (staged.length > 0) ctx.warn(`Left the index's web/ entries as they are: ${staged.length} file(s) under web/ were staged after the update (for example ${staged[0]}).`);
    if (movedTo) ctx.warn(headMovedOnNote(movedTo));
    setPhase(ctx, journal, journal.phase, { indexRestore: false, indexLock: undefined });
    return 'undone';
  }
  if (commit && head !== journal.headBefore) {
    // The user moved HEAD on: theirs, so it is only reported.
    throw Object.assign(new Error(`HEAD is ${head}, neither the web/ update commit ${commit} nor the commit before it; leaving it alone`), { headMoved: true });
  }
  return 'none';
}

/**
 * Put the previous web/ back, from whatever state an attempt reached. Each step
 * looks at the filesystem as well as the phase, so it can be run again after it
 * was itself interrupted: carried entries are looked for wherever an earlier
 * attempt may have left them (the staged tree, or the failed new one), and the
 * `restoring` mark tells a finished rename of the old tree back into place from
 * a run directory that went missing.
 *
 * Files come first. A HEAD that cannot be put back (it moved on from the web/
 * commit while the update ran) does not stop them; it is returned as `headNote`.
 *
 * @param {Ctx} ctx
 * @param {Journal} journal
 * @returns {{headNote: string}}
 */
function restorePrevious(ctx, journal) {
  const paths = runPaths(ctx, journal.run);
  const web = join(ctx.root, WEB_DIR);
  const carried = journal.carried || [];
  const phase = phaseIndex(journal.phase);
  let headNote = '';
  const backInto = (dir) => {
    moveEntries(carried, paths.staged, dir);
    for (const failed of failedTrees(paths)) moveEntries(carried, failed, dir);
  };

  if (journal.hadWeb) {
    if (exists(paths.previous)) {
      if (exists(web)) {
        // The new tree, kept aside (never deleted while it may hold carried entries).
        renameRetry(ctx, web, exists(paths.failed) ? `${paths.failed}-${Date.now()}` : paths.failed);
      }
      backInto(paths.previous);
      setPhase(ctx, journal, journal.phase, { restoring: true });
      renameRetry(ctx, paths.previous, web);
    } else if (phase >= phaseIndex('swapped') && !journal.restoring) {
      throw new Error(`the previous web/ (${paths.previous}) is missing, so it cannot be put back; web/ holds the new tree. `
        + `Check it (git status -- web/) and remove ${join(webUpdateDir(ctx), JOURNAL)} once it is right`);
    } else {
      // The swap never started, or an earlier attempt already put the old tree
      // back: web/ is the original, minus what was carried out of it.
      backInto(web);
    }
  } else if (phase >= phaseIndex('swapping') && exists(web) && !journal.restoring) {
    renameRetry(ctx, web, exists(paths.failed) ? `${paths.failed}-${Date.now()}` : paths.failed);
    setPhase(ctx, journal, journal.phase, { restoring: true });
  }
  // Last, once the files are back, so a restore that stops on a file step
  // leaves HEAD and web/ as they were together. Whatever the recorded phase:
  // the journal can lag the commit, and undoCommit finds the run's commit by
  // its trailer, or nothing. A re-run after a stop here still finds it.
  try {
    undoCommit(ctx, journal);
  } catch (err) {
    // Only a HEAD the user moved on is a note. Anything else (an index reset
    // or a HEAD move owed, a journal write that failed) leaves the restore
    // unfinished, and the journal stays for the next recover-web.
    if (!err?.headMoved) throw err;
    headNote = err.message;
  }
  return { headNote };
}

/** The new trees a restore set aside: `failed/`, and `failed-<time>/` when that was taken. */
function failedTrees(paths) {
  let names = [];
  try {
    names = readdirSync(paths.dir);
  } catch {
    return [];
  }
  return names.filter((name) => name === 'failed' || name.startsWith('failed-')).sort().map((name) => join(paths.dir, name));
}

/**
 * Carried entries still sitting in a run directory: in the staged or a failed
 * tree, or in the previous tree while web/ itself is missing (a restore that
 * stopped before renaming it back).
 */
function strandedCarried(ctx, journal) {
  const paths = runPaths(ctx, journal.run);
  const at = (dir, rel) => exists(join(dir, ...rel.replace(/\/$/, '').split('/')));
  const dirs = [paths.staged, ...failedTrees(paths)];
  if (!exists(join(ctx.root, WEB_DIR))) dirs.push(paths.previous);
  return (journal.carried || []).filter((rel) => dirs.some((dir) => at(dir, rel)));
}

/**
 * Whether `rel` is on disk inside `tree`, a web/ tree that now sits in a run
 * directory, reading every symlink on the way as it led while the tree was
 * web/. A relative link moved with the tree and still leads where it did. An
 * absolute one into web/ leads to the new web/ now, so its target is taken
 * inside `tree` instead; that target can be a link again (`node_modules ->
 * .next`, `.next -> <root>/web/dist`), so the path is walked one name at a
 * time. A link that leads out of web/ puts the path outside this tree: deleting
 * the tree does not delete what it points to.
 *
 * Throws when the path cannot be followed (a loop, a link that cannot be
 * read): the caller keeps the tree rather than take the file for absent.
 *
 * @param {Ctx} ctx
 * @param {string} tree
 * @param {string} rel - Relative to web/.
 * @returns {boolean}
 */
function onDiskInTree(ctx, tree, rel) {
  const fold = (path) => (ctx.caseInsensitive ? path.toLowerCase() : path);
  // web/ as its path is written and as the filesystem resolves it (/var and
  // /private/var): a link can be written with either.
  const webRoots = [join(ctx.root, WEB_DIR)];
  try {
    const real = realpathSync(webRoots[0]);
    if (real !== webRoots[0]) webRoots.push(real);
  } catch { /* no web/ now: the path as written is the only one */ }
  const inWeb = (target) => {
    const full = resolve(target);
    for (const root of webRoots) {
      if (fold(full) === fold(root)) return [];
      if (fold(full).startsWith(fold(`${root}${sep}`))) return full.slice(root.length + 1).split(sep).filter(Boolean);
    }
    return null;
  };
  let pending = rel.split('/').filter(Boolean);
  let at = [];
  for (let hops = 0; pending.length > 0;) {
    const name = /** @type {string} */ (pending.shift());
    if (name === '.') continue;
    if (name === '..') {
      if (at.length === 0) return false; // above the tree: out of web/
      at.pop();
      continue;
    }
    let stat;
    try {
      stat = lstatSync(join(tree, ...at, name));
    } catch (err) {
      if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return false;
      throw new Error(`could not look at ${[...at, name].join('/')}, which is on the way to a path declared as yours (${err.message})`);
    }
    // The declared path itself, link or not, is there.
    if (!stat.isSymbolicLink() || pending.length === 0) {
      at.push(name);
      continue;
    }
    if (++hops > 40) throw new Error(`too many links on the way to ${rel}, which is declared as yours`);
    const target = readlinkSync(join(tree, ...at, name));
    if (isAbsolute(target)) {
      const within = inWeb(target);
      if (!within) return false;
      at = [];
      pending = [...within, ...pending];
    } else {
      // On POSIX a backslash is a character of the name (`.next\\cache` is one
      // directory); only Windows reads it as a separator.
      pending = [...target.split(sep === '\\' ? /[\\/]/ : '/').filter(Boolean), ...pending];
    }
  }
  return true;
}

/** Remove a run directory. A leftover is reported, never fatal: the update itself is settled. */
/**
 * Files in the run directory's trees (the previous web/, the staged one, the
 * failed ones) that are in neither web/ version: written or edited while the
 * update ran, after its plan was made (during the build, or between a crash and
 * recover-web). Install and build output, which stays with its tree, and the
 * carried entries, reported on their own, are left out. A path inside that
 * output that is declared as the user's own is not: it is reported like the rest.
 *
 * @returns {string[]} paths relative to the run directory
 */
function unexpectedInRunDir(ctx, journal) {
  const paths = runPaths(ctx, journal.run);
  const trees = [paths.previous, paths.staged, ...failedTrees(paths)].filter((dir) => exists(dir));
  if (trees.length === 0) return [];
  const carried = new Set((journal.carried || []).map((rel) => rel.replace(/\/$/, '')));
  const versions = [journal.headBefore, journal.source].filter(Boolean);
  const index = join(paths.dir, 'check-index');
  // Whether `entry` is in a set: the same path, under a directory entry of it,
  // or a directory holding one of its paths. Indexed once per set, not scanned
  // per entry (a run folder can hold thousands of paths).
  const coverIndex = (set) => {
    const dirs = new Set();
    const prefixes = new Set();
    for (const other of set) {
      if (other.endsWith('/')) dirs.add(other);
      const parts = other.split('/');
      for (let i = 1; i < parts.length; i++) prefixes.add(`${parts.slice(0, i).join('/')}/`);
    }
    return { set, dirs, prefixes };
  };
  const covered = (entry, { set, dirs, prefixes }) => {
    if (set.has(entry) || (entry.endsWith('/') && prefixes.has(entry))) return true;
    const parts = entry.split('/');
    for (let i = 1; i < parts.length; i++) if (dirs.has(`${parts.slice(0, i).join('/')}/`)) return true;
    return false;
  };
  const found = [];
  try {
    for (const dir of trees) {
      // Per version: what in this tree differs from it, or is not in it at all.
      const unlike = versions.map((version) => {
        const env = { GIT_INDEX_FILE: index, GIT_WORK_TREE: dir };
        rmSync(index, { force: true });
        if (webTreeAt(ctx, version)) ctx.gitEnv(env, 'read-tree', `${version}:${WEB_DIR}`);
        else ctx.gitEnv(env, 'read-tree', '--empty');
        return new Set([
          ...nul(ctx.gitEnvRaw(env, 'diff', '--name-only', '-z', '--no-renames', '--diff-filter=d')),
          ...nul(ctx.gitEnvRaw(env, 'ls-files', '-z', '--others', '--directory')),
        ]);
      });
      const [first, ...rest] = unlike;
      const restIndex = rest.map(coverIndex);
      for (const entry of first) {
        const top = entry.split('/')[0];
        if (isRetainedOutput(entry.includes('/') ? `${top}/` : entry)) continue;
        // A carried entry was moved out of the previous tree into the new one,
        // so the same name in previous/ is a later write (made in web/ between
        // the carry and the swap), not the copy that was kept.
        if (dir !== paths.previous && (carried.has(entry.replace(/\/$/, '')) || carried.has(top))) continue;
        if (restIndex.every((index) => covered(entry, index))) found.push(`${dir.slice(paths.dir.length + 1)}/${entry}`);
      }
    }
    // Install and build output is skipped above: it stays with its tree and
    // is deleted with it, which is right for what an install or a build
    // wrote. Output that a declaration of the user's covers is not that. The
    // plan refuses to start while any is there, so what is found here was
    // written after web/ was last listed (before the swap, or in a tree whose
    // build then failed), and the tree holding it is kept like any other late
    // write. The plan's own matching decides what is covered (userOwnedAmong):
    // a declaration inside the output, one that names it, or a directory above
    // it (`web/`), with the filesystem's case folding. The staged tree is a
    // checkout nobody has worked in.
    const userPaths = ctx.userPaths();
    const fold = ctx.caseInsensitive ? (/** @type {string} */ p) => p.toLowerCase() : (/** @type {string} */ p) => p;
    for (const dir of trees) {
      if (dir === paths.staged || userPaths.length === 0) continue;
      const output = readdirSync(dir, { withFileTypes: true })
        .filter((entry) => isRetainedOutput(entry.name))
        .map((entry) => `${WEB_DIR}/${entry.name}${entry.isDirectory() ? '/' : ''}`);
      // A declaration inside an output directory counts when it is there, in
      // this tree, with every link on the way followed as it led while the
      // tree was web/ (onDiskInTree).
      const inTree = (declared) => onDiskInTree(ctx, dir, declared.slice(WEB_DIR.length + 1));
      const owned = userOwnedAmong(ctx.root, userPaths, output, fold, inTree);
      for (const path of owned) found.push(`${dir.slice(paths.dir.length + 1)}/${path.slice(WEB_DIR.length + 1)}`);
    }
  } finally {
    rmSync(index, { force: true });
  }
  return found;
}

function removeRunDir(ctx, journal) {
  const { dir, previous } = runPaths(ctx, journal.run);
  // Only when there was a web/ before: otherwise a tree here is the new one.
  if (journal.hadWeb && !exists(join(ctx.root, WEB_DIR)) && [previous, ...failedTrees(runPaths(ctx, journal.run))].some((tree) => exists(tree))) {
    // web/ is missing and a tree of it is here: that tree may be the only copy.
    ctx.warn(`Kept ${dir}: web/ is missing and this holds a copy of it. Move the copy you want back to web/, then delete it.`);
    return;
  }
  const stranded = strandedCarried(ctx, journal);
  if (stranded.length > 0) {
    ctx.warn(`Kept ${dir}: it still holds ${stranded.length} file(s) of yours from web/ (for example ${stranded[0]}). Move them back into web/, then delete it.`);
    return;
  }
  let unexpected;
  try {
    unexpected = unexpectedInRunDir(ctx, journal);
  } catch (err) {
    ctx.warn(`Kept ${dir}: could not check it for files of yours (${err.message}). Look through it, move anything you want into web/, then delete it.`);
    return;
  }
  if (unexpected.length > 0) {
    ctx.warn(`Kept ${dir}: it holds ${unexpected.length} file(s) that are in neither web/ version, written or edited while the update ran `
      + `(for example ${unexpected[0]}). Move any you want into web/, then delete it.`);
    return;
  }
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  } catch (err) {
    ctx.warn(`Could not remove ${dir} (${err.message}); it holds only an old copy of web/ and can be deleted.`);
  }
}

/** Keep the ignored files the new tree replaced, before the old tree is deleted. */
function saveReplacedIgnored(ctx, journal) {
  const collisions = journal.ignoredCollisions || [];
  if (collisions.length === 0) return '';
  const paths = runPaths(ctx, journal.run);
  const moved = moveEntries(collisions, paths.previous, paths.saved);
  return moved.length > 0 ? paths.saved : '';
}

/**
 * Replace web/ with the tree `source` ships, as one unit. See the file comment
 * for the steps. Never throws: every outcome is returned, because the caller
 * runs after the core update has been committed and must not be unwound by an
 * exception from here.
 *
 * A dashboard start an earlier, interrupted run still owed (readRestartPending)
 * is made here too, whatever this run does, unless the run starts the service
 * itself.
 *
 * @param {Ctx} ctx
 * @param {{source: string, message: (plan: object) => string, label: string, rollback?: boolean}} options
 *   rollback: `source` is the backup a rollback restores web/ from.
 * @returns {Promise<WebResult>}
 */
export async function updateWebComponent(ctx, options) {
  let owed = false;
  try {
    owed = readRestartPending(ctx) !== null;
  } catch { /* no git directory to read it from: nothing is owed there */ }
  const { resumedService, ...result } = await transactWeb(ctx, { ...options, owed });
  if (!owed || resumedService || result.status === 'unrecovered') return result;
  // An unrecovered run leaves its journal, and recover-web makes the start.
  const resumed = resumeOwedDashboard(ctx);
  return resumed.serviceError ? { ...result, serviceError: resumed.serviceError } : result;
}

/**
 * @param {Ctx} ctx
 * @param {{source: string, message: (plan: object) => string, label: string, rollback?: boolean, owed: boolean}} options
 * @returns {Promise<WebResult & {resumedService?: boolean}>}
 */
async function transactWeb(ctx, { source, message, label, rollback = false, owed }) {
  // What the index's web/ holds before anything is looked at: the plan checks
  // it, and the commit is made only if it still holds it at the handoff, so
  // nothing staged during the plan or the waits below goes unchecked.
  // The index is written only through git's lock on its own path: a
  // symlinked index defers before anything is stopped or moved.
  let indexWeb;
  try {
    liveIndexPath(ctx);
    indexWeb = indexWebDigest(ctx);
  } catch (err) {
    return { status: 'deferred', reason: `could not use the index: ${err.message}` };
  }
  let plan;
  try {
    plan = planWebUpdate(ctx, source, { rollback });
  } catch (err) {
    return { status: 'deferred', reason: `could not inspect web/: ${err.message}` };
  }
  if (plan.action === 'none') return { status: 'current', reason: plan.reason };
  if (plan.action === 'current') return { status: 'current', from: plan.from, to: plan.to };
  if (plan.action === 'blocked') return { status: 'deferred', reason: plan.reason, plan };

  // Same filesystem for the run directory and web/: the swap is two renames.
  let gitDir;
  try {
    gitDir = ctx.gitDir();
    mkdirSync(webUpdateDir(ctx), { recursive: true });
    if (statSync(webUpdateDir(ctx)).dev !== statSync(ctx.root).dev) {
      return { status: 'deferred', reason: `${gitDir} is on a different filesystem from web/, so web/ cannot be swapped in one step` };
    }
  } catch (err) {
    return { status: 'deferred', reason: `could not prepare ${gitDir || 'the git directory'}: ${err.message}` };
  }

  const hooksProblem = commitHooksProblem(ctx);
  if (hooksProblem) return { status: 'deferred', reason: hooksProblem };

  let runner;
  try {
    runner = holdScheduledRunner(ctx);
  } catch (err) {
    runner = { unknown: `the scheduled-scan lock could not be taken (${err.message})` };
  }
  if ('busy' in runner) {
    return { status: 'deferred', reason: 'a scheduled scan is running; web/ is updated when none is (run the same command again later)' };
  }
  if ('unknown' in runner) return { status: 'deferred', reason: runner.unknown };
  const releaseRunner = runner.release;

  // The dashboard service's state, before anything changes: one whose state
  // cannot be read might be running, and replacing web/ under it is what this
  // must not do.
  let service;
  try {
    service = dashboardServiceState(ctx);
  } catch (err) {
    releaseRunner();
    return { status: 'deferred', reason: `whether the dashboard service is running cannot be told: ${err.message}` };
  }
  if (service.installed && service.detail) ctx.log(`Leaving the dashboard service alone: ${service.detail}.`);

  let headBefore;
  try {
    headBefore = ctx.git('rev-parse', 'HEAD');
  } catch (err) {
    releaseRunner();
    return { status: 'deferred', reason: `could not read HEAD: ${err.message}` };
  }
  /** @type {Journal} */
  const journal = {
    version: 1,
    run: `run-${new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}-${randomBytes(3).toString('hex')}`,
    label,
    phase: 'staging',
    source,
    headBefore,
    indexWeb,
    hadWeb: plan.hadWeb,
    from: plan.from,
    to: plan.to,
    carried: plan.carried,
    ignoredCollisions: plan.ignoredCollisions,
    service: { running: false },
    startedAt: new Date().toISOString(),
  };
  const paths = runPaths(ctx, journal.run);
  // Recorded before the stop, so an update interrupted right after it still
  // starts the service again on recovery. A start an earlier run still owed
  // is carried into this run's journal: this run then makes it.
  journal.service = { manager: service.manager, running: service.running || owed };

  let outcome;
  try {
    writeJournal(ctx, journal);
    if (service.running) {
      try {
        stopDashboardService(ctx);
        ctx.log('Stopped the dashboard service for the update.');
      } catch (err) {
        // A stop that failed or timed out may still have stopped it: the start
        // owed is kept on record until the service is seen running again.
        try {
          writeRestartPending(ctx, journal);
          removeJournal(ctx);
        } catch (settleErr) {
          // The journal stays: recover-web starts the service again from it.
          return { status: 'deferred', reason: `${err.message}; the update journal could not be settled (${settleErr.message}), run \`node update-system.mjs recover-web\`` };
        }
        try {
          if (!dashboardServiceState(ctx).running) startAndConfirm(ctx);
          else confirmStarted(ctx);
        } catch (startErr) {
          ctx.warn(`The dashboard service may be stopped (${startErr.message}); \`node update-system.mjs recover-web\` starts it again.`);
        }
        return { status: 'deferred', reason: err.message };
      }
    }
    try {
      // 3. stage
      mkdirSync(paths.stage, { recursive: true });
      const indexEnv = { GIT_INDEX_FILE: paths.index };
      ctx.gitEnv(indexEnv, 'read-tree', '--empty');
      ctx.gitEnv(indexEnv, 'read-tree', `--prefix=${WEB_DIR}/`, `${source}:${WEB_DIR}`);
      // Forward slashes: git reads the prefix as a path it appends file names to.
      ctx.gitEnv(indexEnv, 'checkout-index', '-a', '-f', `--prefix=${paths.stage.replace(/\\/g, '/')}/`);
      rmSync(paths.index, { force: true });
      // 4. carry
      // The plan was made before the waits above (the scan locks, the stop,
      // the checkout of the new tree), and a file written to web/ meanwhile
      // (a new .env.local) is in no list of it: it would be swapped away with
      // the old tree, and the build and the start would run without it. So
      // web/ is read again here, with nothing moved yet, and the files to
      // carry are the ones it holds now. A web/ the update can no longer keep
      // whole (an edit to a tracked file, a file where the target ships one)
      // undoes the run, as the first plan would have refused it.
      const now = planWebUpdate(ctx, source, { rollback });
      if (now.action !== 'ready' || now.hadWeb !== plan.hadWeb) {
        throw new Error(`web/ changed while the update was starting (${now.action === 'ready' ? 'web/ itself was added or removed' : now.reason || 'it already holds what the target ships'}), and nothing in it was moved`);
      }
      plan = { ...plan, carried: now.carried, ignoredCollisions: now.ignoredCollisions, retained: now.retained };
      setPhase(ctx, journal, 'carrying', { carried: plan.carried, ignoredCollisions: plan.ignoredCollisions });
      if (plan.hadWeb) moveEntries(plan.carried, join(ctx.root, WEB_DIR), paths.staged);
      // 5. swap
      setPhase(ctx, journal, 'swapping');
      if (plan.hadWeb) renameRetry(ctx, join(ctx.root, WEB_DIR), paths.previous);
      renameRetry(ctx, paths.staged, join(ctx.root, WEB_DIR));
      setPhase(ctx, journal, 'swapped');
      // 6. commit
      setPhase(ctx, journal, 'committing');
      const body = `${message(plan)}\n\n${RUN_TRAILER}${journal.run}`;
      const commit = commitWeb(ctx, paths, source, journal.headBefore, body, {
        indexWeb: journal.indexWeb,
        recordLock: (indexLock) => setPhase(ctx, journal, journal.phase, { indexLock: indexLock || undefined }),
        beforeIndexWrite: () => setPhase(ctx, journal, journal.phase, { indexWrite: true }),
      });
      // The lock it held is the index now: no longer this run's to remove.
      setPhase(ctx, journal, 'committed', { ...(commit ? { newCommit: commit } : {}), indexLock: undefined });
      // 7. prepare
      setPhase(ctx, journal, 'preparing');
      ctx.log('Installing web/ dependencies (npm ci) and building it (npm run build). This can take a few minutes.');
      await prepareWeb(ctx);
      setPhase(ctx, journal, 'prepared');
    } catch (err) {
      ctx.warn(`web/ update failed: ${err.message}`);
      try {
        const { headNote } = restorePrevious(ctx, journal);
        outcome = { status: 'rolled-back', reason: err.message, from: plan.from, to: plan.to, ...(headNote ? { headNote, commit: journal.newCommit } : {}) };
      } catch (restoreErr) {
        ctx.warn(`Could not restore the previous web/ (${restoreErr.message}).`);
        return {
          status: 'unrecovered',
          reason: `${err.message}; restoring the previous web/ also failed (${restoreErr.message})`,
          from: plan.from,
          to: plan.to,
        };
      }
    }

    if (!outcome) {
      // web/ is installed, committed and built: whatever goes wrong from here
      // is cleanup, and the update stands.
      outcome = { status: 'updated', from: plan.from, to: plan.to, commit: journal.newCommit, saved: '', carried: plan.carried };
      try {
        setPhase(ctx, journal, 'done');
        outcome.saved = saveReplacedIgnored(ctx, journal);
      } catch (err) {
        outcome.cleanupError = `${err.message} (the previous web/ is still in ${paths.previous})`;
        ctx.warn(`web/ was updated, but cleaning up after it failed: ${outcome.cleanupError}`);
      }
    }
    if (!outcome.cleanupError) removeRunDir(ctx, journal);
    try {
      // The start still owed outlives the journal, until it is made.
      if (journal.service.running) writeRestartPending(ctx, journal);
      removeJournal(ctx);
    } catch (err) {
      // The new web/ and its commit stand, but the journal is still there: the
      // next update would stop on it. Said so, and the run does not count as done.
      outcome = { ...outcome, settleError: err.message };
    }
  } finally {
    releaseRunner();
  }

  // 8. resume, on whichever tree is now in place.
  if (journal.service.running) {
    outcome = { ...outcome, resumedService: true };
    try {
      // False: there was nothing left to start, and startAndConfirm said so.
      if (startAndConfirm(ctx)) ctx.log('Started the dashboard service again.');
    } catch (err) {
      outcome = { ...outcome, serviceError: err.message };
    }
  }
  return outcome;
}

/**
 * Finish what an interrupted web/ update left: restore the previous web/ (or,
 * for one that completed and was interrupted while cleaning up, just clean up),
 * then start the dashboard service again if the update had stopped it.
 *
 * Nothing moves while web/ may be in use. Before a restore, the scheduled-scan
 * locks are held (as the update holds them), a running dashboard service is
 * stopped (and its state must be readable), and no process may be working in
 * web/ or the run directory. Cleaning up after a completed update leaves web/
 * alone, so it checks only the run directory. A check that fails, or cannot be
 * made, stops recovery before anything changed, with the service as it was.
 *
 * @param {Ctx} ctx
 * @returns {{status: 'none', leftovers?: string[]} | {status: 'restarted', restarted: boolean, dropped?: boolean, leftovers?: string[], serviceError?: string}
 *   | {status: 'restored'|'finished', journal: Journal, serviceError?: string, headNote?: string}}
 */
export function recoverWebUpdate(ctx) {
  const journal = readWebJournal(ctx);
  if (!journal) {
    const leftovers = leftoverRunDirs(ctx);
    const extra = leftovers.length > 0 ? { leftovers } : {};
    // web/ is settled, but the run that stopped the dashboard was interrupted
    // before starting it again: only that start is left to do.
    if (readRestartPending(ctx) !== null) {
      const { serviceError, restarted, dropped } = resumeOwedDashboard(ctx);
      return { status: 'restarted', restarted: Boolean(restarted), ...(dropped ? { dropped: true } : {}), ...extra, ...(serviceError ? { serviceError } : {}) };
    }
    return { status: 'none', ...extra };
  }
  if ('unreadable' in journal) {
    throw new Error(`${journal.path} cannot be read (${journal.problem}), so the interrupted web/ update cannot be recovered automatically. Nothing was changed. `
      + `web/ is as that update left it, and the run folders beside the journal (previous/ is the old web/) are kept; `
      + `compare web/ with HEAD (git status -- web/), move back anything you want, then remove ${journal.path}.`);
  }
  // The run is gone (this runs under the update lock): an index.lock it died
  // holding is released first, so a recovery refused below still leaves the
  // user's git able to write the index. An index.lock that cannot be shown to
  // be the run's stops recovery here, with the journal kept.
  try {
    releaseRunIndexLock(ctx, journal);
  } catch (err) {
    if (err?.lockUnresolved) err.message += ' Nothing else was changed.';
    throw err;
  }
  const forward = (journal.phase === 'done' || journal.phase === 'prepared') && !journal.restoring;
  const paths = runPaths(ctx, journal.run);

  let runner = { release: () => {} };
  let stoppedHere = false;
  // Before anything is carried out of it and with no restore begun, web/ is
  // still the tree the dashboard ran on. From `carrying` on, files of the
  // user's may be out of it, or it may be the new tree, unbuilt, or partly
  // restored: the start stays owed in the journal until web/ is settled.
  // The phase is recorded before its first move, so a run stopped right
  // there has an intact web/ and is still held to this.
  const webUntouched = phaseIndex(journal.phase) >= 0 && phaseIndex(journal.phase) < phaseIndex('carrying') && !journal.restoring;
  const giveBack = () => {
    runner.release();
    if (!stoppedHere) return;
    if (!webUntouched) {
      ctx.warn('The dashboard service was left stopped: web/ is not settled yet, and `node update-system.mjs recover-web` starts it once web/ is restored.');
      return;
    }
    try {
      startDashboardService(ctx);
    } catch (err) {
      ctx.warn(`The dashboard service could not be started again: ${err.message}`);
    }
  };
  if (!forward) {
    try {
      runner = holdScheduledRunner(ctx);
    } catch (err) {
      runner = { unknown: `the scheduled-scan lock could not be taken (${err.message})` };
    }
    if ('busy' in runner) throw new Error('A scheduled scan is running. Nothing was changed; run recover-web again once it has finished.');
    if ('unknown' in runner) throw new Error(`Recovery waits: ${runner.unknown}. Nothing was changed.`);
    let service;
    try {
      service = dashboardServiceState(ctx);
    } catch (err) {
      giveBack();
      throw new Error(`Whether the dashboard service is running cannot be told (${err.message}). Nothing was changed.`);
    }
    if (service.running) {
      try {
        // The start this stop makes owed goes into the journal first, so an
        // interrupted or failed recovery leaves it on record; it is made only
        // once web/ is settled.
        if (!journal.service?.running) setPhase(ctx, journal, journal.phase, { service: { ...journal.service, running: true } });
        stoppedHere = true;
        stopDashboardService(ctx);
        ctx.log('Stopped the dashboard service for the recovery.');
      } catch (err) {
        giveBack();
        throw new Error(`${err.message}. Nothing was changed.`);
      }
    }
  }
  const watched = forward ? [paths.dir] : [join(ctx.root, WEB_DIR), paths.dir];
  let using;
  try {
    using = processesUsing(ctx, watched);
    // A service stopped just now can take a moment to exit (launchd's bootout
    // returns before the job is gone).
    for (let wait = 0; stoppedHere && 'pids' in using && using.pids.length > 0 && wait < 10; wait++) {
      ctx.sleep(500);
      using = processesUsing(ctx, watched);
    }
  } catch (err) {
    using = { unknown: `looking for them failed (${err.message})` };
  }
  if ('unknown' in using || using.pids.length > 0) {
    giveBack();
    // A dashboard stopped above on a web/ that is not settled stays stopped
    // (giveBack): no file moved, but that is not "nothing".
    const leftStopped = stoppedHere && !webUntouched;
    const unchanged = leftStopped
      ? 'No file was changed. The dashboard service was stopped for the recovery and stays stopped until recover-web has restored web/'
      : 'Nothing was changed';
    if ('unknown' in using) {
      throw new Error(`Whether a process is still working in web/ cannot be told: ${using.unknown}. ${unchanged}. `
        + `Make sure no npm install, build or dashboard is running in web/, then ${leftStopped ? 'run recover-web again, or restore it by hand' : 'restore it by hand'}: ${paths.previous} is the previous web/.`);
    }
    throw new Error(`Process${using.pids.length > 1 ? 'es' : ''} ${using.pids.join(', ')} ${using.pids.length > 1 ? 'are' : 'is'} working in web/ `
      + '(an npm install or build the interrupted update started, or a dashboard started by hand). '
      + `${unchanged}; run recover-web again once they have ended.`);
  }

  let status;
  let headNote = '';
  try {
    if (forward) {
      // Installed, committed and built before the interruption, and no restore
      // had begun: finish forward. A restore that had begun is finished instead.
      saveReplacedIgnored(ctx, journal);
      status = 'finished';
    } else {
      ({ headNote } = restorePrevious(ctx, journal));
      status = 'restored';
    }
    removeRunDir(ctx, journal);
    // The start still owed outlives the journal, until it is made.
    if (journal.service.running || stoppedHere) writeRestartPending(ctx, journal);
    removeJournal(ctx);
  } catch (err) {
    // Part of the restore may have happened: the service is not started on a
    // web/ in between, and the journal stays for the next attempt.
    if (['EBUSY', 'EPERM', 'EACCES'].includes(err?.code)) {
      err.message += ' A program may be working in web/ (Windows keeps a folder in use from being renamed): close it and run recover-web again.';
    }
    if (stoppedHere) err.message += ' The dashboard service was stopped for the recovery and is left stopped.';
    throw err;
  } finally {
    runner.release();
  }
  let serviceError;
  if (journal.service.running || stoppedHere) {
    try {
      if (!dashboardServiceState(ctx).running) startAndConfirm(ctx);
      else confirmStarted(ctx);
    } catch (err) {
      serviceError = err.message;
    }
  }
  return { status, journal, ...(serviceError ? { serviceError } : {}), ...(headNote ? { headNote } : {}) };
}

// Deadlines for the commands the transaction and recover-web wait on, so a
// hung one cannot hold .update-lock for ever (recover-web has no parent with a
// timeout of its own). Generous: hooks may run linters, and a service manager
// can take TimeoutStopSec (90 s by default) to stop a dashboard.
const GIT_TIMEOUT_MS = 5 * 60_000;
const HOOK_TIMEOUT_MS = 15 * 60_000;
const RUN_TIMEOUT_MS = 3 * 60_000;

/** The commit subject for a web/ update that took web/ from a target or a backup. */
export function webCommitMessage({ coreVersion, from, to, rollbackFrom = '' }) {
  const range = `web/ ${from || 'none'} -> ${to || 'unknown'}`;
  return rollbackFrom
    ? `${COMMIT_PREFIX}: restore ${range} from ${rollbackFrom}`
    : `${COMMIT_PREFIX} to v${coreVersion}: ${range}`;
}

/**
 * The context update-system.mjs passes in: every git and OS access.
 *
 * @param {{root: string, dataRoot: string, env?: NodeJS.ProcessEnv, locallyModified: (paths: string[], ref: string) => string[],
 *   userPaths?: () => string[], installTimeoutMs: number, buildTimeoutMs: number, lockWaitMs: number, log?: (line: string) => void, warn?: (line: string) => void}} options
 * @returns {Ctx}
 */
export function createWebUpdateContext(options) {
  const root = options.root;
  const env = options.env || process.env;
  const timedOut = (result) => /ETIMEDOUT/.test(String(result.error?.code || result.error?.message || ''));
  const gitBase = (/** @type {Record<string, string>} */ extraEnv, /** @type {string[]} */ args) => {
    const result = spawnSync('git', args, {
      cwd: root,
      env: { ...env, ...extraEnv },
      encoding: 'utf-8',
      maxBuffer: 256 * 1024 * 1024,
      timeout: GIT_TIMEOUT_MS,
      windowsHide: true,
    });
    if (timedOut(result)) throw new Error(`git ${args[0]} did not finish within ${GIT_TIMEOUT_MS / 1000}s`);
    if (result.error) throw result.error;
    if (result.status !== 0) {
      throw Object.assign(new Error(`git ${args.join(' ')} failed: ${String(result.stderr || '').trim().split(/\r?\n/)[0] || `exit ${result.status}`}`), { status: result.status });
    }
    return result.stdout;
  };
  let gitDirCache = '';
  const sleeper = new Int32Array(new SharedArrayBuffer(4));
  return {
    root,
    dataRoot: options.dataRoot,
    env,
    platform: process.platform,
    uid: process.getuid?.(),
    home: homedir(),
    execPath: process.execPath,
    caseInsensitive: process.platform === 'darwin' || process.platform === 'win32',
    git: (...args) => gitBase({}, args).trim(),
    gitRaw: (...args) => gitBase({}, args),
    gitEnv: (extraEnv, ...args) => gitBase(extraEnv, args).trim(),
    gitEnvRaw: (extraEnv, ...args) => gitBase(extraEnv, args),
    gitDir: () => {
      if (!gitDirCache) gitDirCache = gitBase({}, ['rev-parse', '--absolute-git-dir']).trim();
      return gitDirCache;
    },
    gitHookRunSupported: () => {
      const result = spawnSync('git', ['hook', '-h'], { cwd: root, env, encoding: 'utf-8', timeout: GIT_TIMEOUT_MS, windowsHide: true });
      return /git hook run/.test(`${result.stdout || ''}${result.stderr || ''}`);
    },
    gitHookListSupported: () => {
      const result = spawnSync('git', ['hook', '-h'], { cwd: root, env, encoding: 'utf-8', timeout: GIT_TIMEOUT_MS, windowsHide: true });
      return /git hook list/.test(`${result.stdout || ''}${result.stderr || ''}`);
    },
    gitHookList: (name) => {
      const result = spawnSync('git', ['hook', 'list', name], { cwd: root, env, encoding: 'utf-8', timeout: GIT_TIMEOUT_MS, windowsHide: true });
      const stderr = timedOut(result) ? `did not finish within ${GIT_TIMEOUT_MS / 1000}s` : result.stderr || result.error?.message || '';
      return { status: result.status ?? 1, stdout: result.stdout || '', stderr };
    },
    runGitHook: (name, hookArgs, extraEnv) => {
      const result = spawnSync('git', ['hook', 'run', '--ignore-missing', name, ...(hookArgs.length ? ['--', ...hookArgs] : [])], {
        cwd: root, env: { ...env, ...extraEnv }, stdio: ['ignore', 2, 2], timeout: HOOK_TIMEOUT_MS, windowsHide: true,
      });
      return result.error ? null : result.status;
    },
    run: (command, args, { env: runEnv } = {}) => {
      const result = spawnSync(command, args, { encoding: 'utf-8', timeout: RUN_TIMEOUT_MS, windowsHide: true, ...(runEnv ? { env: runEnv } : {}) });
      // A command that timed out may have done part of its work: it is a
      // failure, never an answer, and the caller keeps its journal.
      const stderr = timedOut(result) ? `${command} did not finish within ${RUN_TIMEOUT_MS / 1000}s` : result.stderr || result.error?.message || '';
      return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr, missing: result.error?.code === 'ENOENT' };
    },
    runNpm: (args, { cwd, env: npmEnv, timeout }) => {
      const npm = npmInvocation({ platform: process.platform, execPath: process.execPath, exists: existsSync });
      const result = spawnSync(npm.command, [...npm.prefix, ...args], {
        cwd, env: npmEnv, timeout, stdio: ['ignore', 'inherit', 'inherit'], shell: npm.shell, windowsHide: true,
      });
      return { status: result.status, error: result.error };
    },
    processDirs: () => listProcessDirs(process.getuid?.()),
    sleep: (ms) => { Atomics.wait(sleeper, 0, 0, ms); },
    locallyModified: options.locallyModified,
    // Read when a plan is made, not here: recover-web builds this context too,
    // and a declaration file that cannot be read must not stop a recovery.
    userPaths: options.userPaths || (() => []),
    installTimeoutMs: options.installTimeoutMs,
    buildTimeoutMs: options.buildTimeoutMs,
    lockWaitMs: options.lockWaitMs,
    log: options.log || ((line) => console.log(line)),
    warn: options.warn || ((line) => console.error(line)),
  };
}

/**
 * @typedef {object} Ctx
 * @property {string} root
 * @property {string} dataRoot
 * @property {NodeJS.ProcessEnv} env
 * @property {string} platform
 * @property {number|undefined} uid
 * @property {string} home
 * @property {string} execPath
 * @property {boolean} caseInsensitive
 * @property {(...args: string[]) => string} git
 * @property {(...args: string[]) => string} gitRaw
 * @property {(env: Record<string, string>, ...args: string[]) => string} gitEnv
 * @property {(env: Record<string, string>, ...args: string[]) => string} gitEnvRaw
 * @property {() => string} gitDir
 * @property {() => boolean} gitHookRunSupported
 * @property {() => boolean} gitHookListSupported
 * @property {(name: string) => {status: number, stdout: string, stderr: string}} gitHookList
 * @property {(name: string, args: string[], env: Record<string, string>) => number|null} runGitHook
 * @property {(command: string, args: string[], options?: {env?: NodeJS.ProcessEnv}) => {status: number, stdout: string, stderr: string}} run
 * @property {(args: string[], options: {cwd: string, env: NodeJS.ProcessEnv, timeout: number}) => {status: number|null, error?: Error}} runNpm
 * @property {() => {entries: {pid: number, cwd: string}[]} | {unknown: string} | {unchecked: string}} processDirs
 * @property {(ms: number) => void} sleep
 * @property {(paths: string[], ref: string) => string[]} locallyModified
 * @property {() => string[]} userPaths - user-layer paths; throws when the declaration file is invalid
 * @property {number} installTimeoutMs
 * @property {number} buildTimeoutMs
 * @property {number} lockWaitMs
 * @property {(line: string) => void} log
 * @property {(line: string) => void} warn
 */

/**
 * @typedef {object} Journal
 * @property {number} version
 * @property {string} run
 * @property {string} label
 * @property {string} phase
 * @property {string} source
 * @property {string} headBefore
 * @property {string} [newCommit]
 * @property {boolean} hadWeb
 * @property {string} from
 * @property {string} to
 * @property {string[]} carried
 * @property {string[]} ignoredCollisions
 * @property {{running: boolean, manager?: string|null}} service
 * @property {string} startedAt
 * @property {boolean} [indexRestore] - HEAD is being moved back; the index's web/ entries follow it
 * @property {string} [indexWeb] - the index's web/ entries when the update started (indexWebDigest)
 * @property {boolean} [indexWrite] - the run reached its index reset, so the index may hold its web/ entries
 * @property {{path: string, ino: string, own?: string}} [indexLock] - the index.lock it took, and the run's own name for that file:
 *   recovery removes index.lock only while the two are one file
 */

/**
 * @typedef {{status: 'updated'|'current'|'deferred'|'rolled-back'|'unrecovered', reason?: string, from?: string, to?: string,
 *   commit?: string, saved?: string, carried?: string[], serviceError?: string, plan?: object}} WebResult
 */
