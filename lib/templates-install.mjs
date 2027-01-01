// @ts-check
// lib/templates-install.mjs — install, list and remove template packs (#5951,
// #1778). The analog of plugin-install.mjs plus plugins/_lock.mjs, for passive
// data: it reads the files a validated pack declares and copies them into
// templates/<id>/, the one-level pack directory cv-templates.mjs already
// discovers (#3202). Nothing from the pack is executed.
//
// templates.lock is a USER-layer, gitignored file. Like plugins.lock it is
// tamper-evidence, not containment: it records a sha256 per installed file so
// `list` can say a file changed and `remove` can refuse to delete an edit.
//
// The lock lives in the data root and the pack files live in a checkout, and
// several checkouts can share one data root. Records are therefore grouped by
// checkout, and a command reads and writes only its own group.

import { createHash } from 'node:crypto';
import { accessSync, chmodSync, closeSync, constants as fsConstants, copyFileSync, existsSync, fchmodSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { releaseOrWarn, tryAcquireDirLockSync } from './dir-lock.mjs';
import { canonicalLockPath } from './lock-path.mjs';
import { renameSyncWithRetry } from './rename-retry.mjs';
import { listTemplates } from '../cv-templates.mjs';
import { isPluginInstallCopy } from '../path-resolver.mjs';
import { validatePack, ID_RE } from '../validate-template-pack.mjs';
import { NAME_PREFIX, REPO_RE, expandKinds } from './templates-registry.mjs';

const LOCK_VERSION = 1;
const SHA_RE = /^[0-9a-f]{40}$/;

export const lockPath = (root) => path.join(root, 'templates.lock');
// Absolute, so a relative root still compares equal to the path.resolve()d lock paths.
const templatesDir = (root) => path.resolve(root, 'templates');
const isSymlink = (file) => Boolean(lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink());
const sha256 = (buf) => 'sha256-' + createHash('sha256').update(buf).digest('hex');

/**
 * The lock's name for a checkout: its path from the data root, "." when they are
 * one folder, so that folder can move without losing its records.
 */
function checkoutKey(root, lockRoot) {
  // .native gives the on-disk letter case, so one checkout typed two ways is one
  // key. A folder that is not there yet, or a volume without it, falls back.
  const real = (dir) => { try { return realpathSync.native(dir); } catch { return canonicalLockPath(dir); } };
  return path.relative(real(lockRoot), real(root)).split(path.sep).join('/') || '.';
}

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/**
 * Read templates.lock as seen from the checkout `root`: `packs` is that
 * checkout's records and `checkouts` is everything, to be written back. Only an
 * absent file is an empty lock: a corrupt or unreadable one, or a symlink that
 * leads nowhere, is an error, because the next write would replace it and every
 * installed pack would lose its attribution.
 */
export function readLock(lockRoot, root = lockRoot) {
  const key = checkoutKey(root, lockRoot);
  const view = (checkouts) => ({ lockfileVersion: LOCK_VERSION, checkouts, key, packs: Object.hasOwn(checkouts, key) ? checkouts[key] : {} });
  let text;
  try {
    text = readFileSync(lockPath(lockRoot), 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT' && !isSymlink(lockPath(lockRoot))) return view({});
    throw new Error(`templates.lock is unreadable (${err.message}); fix or move it aside`);
  }
  let p;
  try {
    p = JSON.parse(text);
  } catch (err) {
    throw new Error(`templates.lock is not valid JSON (${err.message}); fix or move it aside`);
  }
  if (!isObject(p) || !isObject(p.checkouts) || !Object.values(p.checkouts).every(isObject)) {
    throw new Error('templates.lock has an unexpected shape (no "checkouts" object of pack records); fix or move it aside');
  }
  // A record with no usable files map would read as a pack with nothing on disk,
  // so `remove` would drop its entry and leave the files behind. An explicitly
  // empty map is a valid record; a missing or malformed one is not.
  for (const [id, rec] of Object.values(p.checkouts).flatMap((packs) => Object.entries(packs))) {
    // The id becomes a path (templates/<id>/) and a registry key, so it gets the
    // same shape a pack id must have everywhere else.
    if (!ID_RE.test(id)) throw new Error(`templates.lock has an invalid pack id ${JSON.stringify(id)}; fix or move it aside`);
    const files = isObject(rec) ? rec.files : undefined;
    if (!isObject(files) || Object.values(files).some((h) => typeof h !== 'string')) {
      throw new Error(`templates.lock has an invalid record for pack "${id}" (no valid "files" map); fix or move it aside`);
    }
  }
  return view(p.checkouts);
}

const LOCK_STALE_MS = 30_000;

/**
 * Take the lock that serializes every read-modify-write of templates.lock, so
 * two processes cannot both read the old lock and let the later write drop the
 * other's entry. Not a queue: a live holder is answered with an error, and
 * nothing has been changed by then.
 */
function acquireLock(root) {
  let held;
  try {
    held = tryAcquireDirLockSync(`${canonicalLockPath(lockPath(root))}.lock`, { staleMs: LOCK_STALE_MS, createParent: true });
    // A folder the lock cannot be made in can answer like a busy one.
    if (!held) accessSync(root, fsConstants.W_OK);
  } catch (err) {
    throw new Error(`cannot lock templates.lock: ${err.message}`, { cause: err });
  }
  if (!held) throw new Error('templates.lock is in use by another templates.mjs command, a backup, an update or a rollback; try again in a moment');
  return held;
}

// The lock file and the pack files can live apart: one data root serves several
// checkouts, and one checkout several data roots. So a change holds both, each
// under the same name, and one lock when they are one folder. A symlinked
// templates.lock is refused before anything changes: a lock is named after the
// file the link leads to, and rewriting the record would replace the link.
function acquireLocks(root, lockRoot) {
  const held = [];
  const dirs = new Set([canonicalLockPath(lockRoot), canonicalLockPath(root)]);
  for (const file of [...dirs].map(lockPath)) {
    if (isSymlink(file)) throw new Error(`templates.lock is a symlink, so nothing was changed: ${file}. Put the file itself there instead, or delete the link if it leads nowhere and no pack is installed`);
  }
  try {
    for (const dir of dirs) held.push(acquireLock(dir));
  } catch (err) {
    held.forEach(releaseOrWarn);
    throw err;
  }
  return held;
}

/**
 * For a backup: the lock a change to this data root holds, and the one each
 * checkout inside it holds, so no pack file is deleted, copied or replaced while
 * the backup lists and copies them. Packs in a checkout outside the data root are
 * not copied, so that checkout is not locked and need not be writable. The data root is taken first and the
 * checkouts are read under it, so the set cannot change in between. Not a
 * queue: a holder in the way is answered with an error and nothing is held.
 * A lock that cannot be read leaves only the data root's own, and the backup
 * reports the unreadable lock itself. Release with `releaseTemplateLocks`.
 */
export function acquireTemplateLocks(lockRoot) {
  const base = canonicalLockPath(lockRoot);
  const held = [acquireLock(base)];
  try {
    let keys = [];
    try { keys = Object.keys(readLock(lockRoot).checkouts); } catch { /* the backup reports it */ }
    for (const dir of new Set(keys.map((key) => canonicalLockPath(path.resolve(base, key))))) {
      const rel = path.relative(base, dir);
      if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) continue;
      // A checkout that is gone has nothing to protect, and locking it would create it.
      if (dir !== base && existsSync(dir)) held.push(acquireLock(dir));
    }
  } catch (err) {
    held.forEach(releaseOrWarn);
    throw err;
  }
  return held;
}

export function releaseTemplateLocks(held) {
  held.forEach(releaseOrWarn);
}

// Written through a temp file in the same directory and renamed into place, so
// a crash or a concurrent `list` never sees a partial file. The new file takes
// the old one's permissions, from its creation on.
function writeLock(root, lock) {
  // This checkout's group is replaced and every other one is written back as read.
  const { [lock.key]: _replaced, ...others } = lock.checkouts;
  const checkouts = Object.keys(lock.packs).length ? { ...others, [lock.key]: lock.packs } : others;
  // The lock lives in the data root, which a fresh install may not have created yet.
  mkdirSync(root, { recursive: true });
  const mode = lstatSync(lockPath(root), { throwIfNoEntry: false })?.mode;
  const tmp = `${lockPath(root)}.${process.pid}.tmp`;
  // 'wx' fails on anything already at the path, a symlink included, so the write
  // never goes through one. Past this line the file is ours to clean up.
  const fd = openSync(tmp, 'wx', mode === undefined ? 0o666 : mode & 0o777);
  try {
    try {
      writeFileSync(fd, JSON.stringify({ lockfileVersion: LOCK_VERSION, checkouts }, null, 2) + '\n', 'utf8');
      // The umask can have taken bits the old file had.
      if (mode !== undefined) fchmodSync(fd, mode & 0o777);
    } finally { closeSync(fd); }
    renameSyncWithRetry(tmp, lockPath(root));
  } catch (err) {
    // Best effort: a cleanup that fails too must not replace the write's own error.
    try { rmSync(tmp, { force: true, recursive: false }); } catch { /* leave it; the write error is the one to report */ }
    throw err;
  }
}

/** `https://github.com/<owner>/career-ops-template-<id>` -> `{url, id}`; throws otherwise. */
export function parseRepoUrl(arg) {
  const url = String(arg || '').replace(/\.git$/, '');
  if (!REPO_RE.test(url)) throw new Error(`refusing a non-GitHub repo URL: ${arg} (expected https://github.com/<owner>/${NAME_PREFIX}<id>)`);
  const repo = url.split('/').pop() || '';
  if (!repo.startsWith(NAME_PREFIX) || repo.length === NAME_PREFIX.length) {
    throw new Error(`repo must be named "${NAME_PREFIX}<id>" (got "${repo}")`);
  }
  return { url, id: repo.slice(NAME_PREFIX.length) };
}

/** Names a pack's templates would claim, per kind. */
function claims(pack) {
  const out = { cv: [], cover: [] };
  for (const t of pack.templates) {
    if (t.kind === 'cv' || t.kind === 'both') out.cv.push(t.id);
    if (t.kind === 'cover' || t.kind === 'both') out.cover.push(t.id);
  }
  return out;
}

function checkAgainstRegistry(entry, pack) {
  const themes = pack.templates.length;
  const kinds = new Set(pack.templates.flatMap((t) => (t.kind === 'both' ? ['cv', 'cover'] : [t.kind])));
  const problems = [];
  if (pack.id !== entry.id) problems.push(`id: registry "${entry.id}", pack.json "${pack.id}"`);
  if (pack.version !== entry.version) problems.push(`version: registry "${entry.version}", pack.json "${pack.version}"`);
  if (themes !== entry.themes) problems.push(`themes: registry ${entry.themes}, pack.json ${themes}`);
  if (pack.templates.every((t) => t.ats === true) !== entry.ats) problems.push(`ats: registry ${entry.ats}, pack.json disagrees`);
  if ([...kinds].sort().join() !== expandKinds(entry.kind).sort().join()) problems.push(`kind: registry ${JSON.stringify(entry.kind)}, pack.json ${JSON.stringify([...kinds])}`);
  if (pack.license !== entry.license) problems.push(`license: registry "${entry.license}", pack.json "${pack.license}"`);
  if (problems.length) throw new Error(`the pack at the pinned commit disagrees with its registry entry:\n  ✗ ${problems.join('\n  ✗ ')}`);
}

/**
 * Install a pack. Pass a registry `entry` (its repo and sha are used) or a
 * `repoUrl` plus `sha` for an unregistered pack. `clone(url, sha)` returns a
 * temp directory holding the pack at exactly that commit.
 * @returns {{id: string, version: string, sha: string, source: string, files: string[], kept: string[]}}
 *   `kept`: where files that may be the user's were moved, see deleteLockedFiles().
 */
export function installPack(root, { entry = null, repoUrl = null, sha = null, clone, force = false, lockRoot = root }) {
  const url = entry ? entry.repo : repoUrl;
  const pin = entry ? entry.sha : sha;
  const source = entry ? 'registry' : 'unverified';
  const parsed = parseRepoUrl(url);
  if (!SHA_RE.test(pin || '')) throw new Error(`a 40-hex commit sha is required (got ${JSON.stringify(pin)})`);
  if (isPluginInstallCopy(root)) {
    throw new Error('career-ops runs as a Claude Code plugin here, and a plugin update replaces templates/; add template packs in a git checkout instead');
  }

  const dir = clone(parsed.url, pin);
  let held = [];
  try {
    const problems = validatePack(dir);
    if (problems.length) throw new Error(`the pack failed validation:\n  ✗ ${problems.join('\n  ✗ ')}`);
    const pack = JSON.parse(readFileSync(path.join(dir, 'pack.json'), 'utf8'));
    if (pack.id !== parsed.id) throw new Error(`repo "${parsed.url}" is named for id "${parsed.id}" but pack.json says "${pack.id}"`);
    if (entry) checkAgainstRegistry(entry, pack);

    const id = pack.id;
    // The clone and the validation above need no lock. From here to the lock
    // write, the lock this call read must be the lock it replaces.
    held = acquireLocks(root, lockRoot);
    const lock = readLock(lockRoot, root);
    const dest = path.join(templatesDir(root), id);
    const lockedHere = Object.hasOwn(lock.packs, id);
    if (existsSync(dest) && !lockedHere) throw new Error(`templates/${id}/ exists and was not installed by templates.mjs; move it aside first`);
    if (lockedHere && !force) throw new Error(`pack "${id}" is already installed; pass --force to replace it`);

    // Before anything reads the pack's files (discovery below opens each one): a
    // symlink or special file in place of a locked file would be read through, or
    // block, and the copy further down would write through it.
    const previous = lockedHere ? lock.packs[id] : null;
    if (previous) {
      for (const { rel, abs } of lockTargets(root, id, previous)) {
        let st = null;
        try { st = lstatSync(abs); } catch (err) {
          if (err?.code !== 'ENOENT') throw new Error(`${rel} could not be inspected (${err.message}); nothing was replaced`);
        }
        if (st?.isSymbolicLink()) throw new Error(`${rel} is a symlink, not the file the pack installed; move it aside first`);
        // A FIFO or device would block or misread when it is read.
        if (st && !st.isFile()) throw new Error(`${rel} is not a regular file, not the file the pack installed; move it aside first`);
      }
    }

    // The collision check ignores this pack's own previous files, so a forced
    // reinstall can be checked before anything is deleted.
    for (const kind of /** @type {const} */ (['cv', 'cover'])) {
      const taken = new Set(listTemplates(kind, { dir: templatesDir(root) }).filter((t) => t.pack !== id).map((t) => t.name));
      for (const name of claims(pack)[kind]) {
        if (taken.has(name)) throw new Error(`${kind} template name "${name}" is already taken; discovery would reject two files with one name`);
      }
    }

    // A forced reinstall removes only the files the old lock lists, so a file
    // the user put in templates/<id>/ survives it. The new pack must therefore
    // not write over one: refuse before anything is deleted.
    const owned = new Set(Object.keys(previous?.files || {}));
    for (const t of pack.templates) {
      for (const kind of t.kind === 'both' ? ['cv', 'cover'] : [t.kind]) {
        const rel = `templates/${id}/${path.basename(t.files[kind])}`;
        const abs = path.join(dest, path.basename(t.files[kind]));
        const present = (() => { try { lstatSync(abs); return true; } catch { return false; } })();
        if (present && !owned.has(rel)) throw new Error(`${rel} exists and is not owned by the installed pack; move it aside first`);
      }
    }

    // A symlinked templates/ (or templates/<id>) would carry the copy below
    // outside the install; the locked-file checks above only cover a reinstall.
    refuseSymlinkedAncestors(root, path.join(dest, 'pack-file'));

    const incoming = [];
    for (const t of pack.templates) {
      for (const kind of t.kind === 'both' ? ['cv', 'cover'] : [t.kind]) {
        const base = path.basename(t.files[kind]);
        incoming.push({ from: path.join(dir, t.files[kind]), to: path.join(dest, base), rel: `templates/${id}/${base}` });
      }
    }
    const files = Object.fromEntries(incoming.map(({ from, rel }) => [rel, sha256(readFileSync(from))]));
    const record = { repo: parsed.url, sha: pin, version: pack.version, source, files };

    // A forced reinstall removes the old files only after snapshotting them, so
    // any later failure can put the previous version back.
    const snapshot = {};
    if (previous) {
      const unreadable = [];
      const targets = lockTargets(root, id, previous);
      for (const { rel, abs } of targets) {
        try { snapshot[rel] = { buf: readFileSync(abs), mode: lstatSync(abs).mode & 0o7777 }; } catch (err) {
          // Gone is nothing to restore; a file that exists but cannot be read could not be put back.
          if (err?.code !== 'ENOENT') unreadable.push(`${rel}: ${err.message}`);
        }
      }
      if (unreadable.length) throw new Error(`cannot back up the installed pack, so nothing was replaced:\n  ${unreadable.join('\n  ')}`);
    }
    const destMode = previous && existsSync(dest) ? lstatSync(dest).mode & 0o7777 : null;
    const makeDest = () => {
      mkdirSync(dest, { recursive: true });
      if (destMode !== null && (lstatSync(dest).mode & 0o7777) !== destMode) chmodSync(dest, destMode);
    };

    // Recorded before any pack file changes, old names and new, so an install
    // killed partway leaves no file `add --force` and `remove` do not know. It is
    // `pending` until the last write: until then a file at one of the names may be
    // half a copy, or one the user put there after the kill (deleteLockedFiles).
    const hadLockFile = existsSync(lockPath(lockRoot));
    lock.packs[id] = { ...record, files: { ...previous?.files, ...files }, pending: true };
    writeLock(lockRoot, lock);
    const undoRecord = () => {
      if (previous) lock.packs[id] = previous; else delete lock.packs[id];
      if (hadLockFile) writeLock(lockRoot, lock); else rmSync(lockPath(lockRoot), { force: true });
    };

    let kept = [];
    if (previous) {
      const gone = deleteLockedFiles(root, id, previous);
      kept = gone.kept;
      if (gone.failed.length) {
        // A file whose removal failed still holds its old contents; only the
        // removed ones need putting back.
        const restored = restoreFiles(root, Object.fromEntries(gone.removed.map((rel) => [rel, snapshot[rel]])));
        const restoreFailed = restored.failed;
        try { undoRecord(); } catch (e) { restoreFailed.push(`templates.lock: ${e.message}`); }
        throw new Error(`could not replace the installed pack:\n  ${gone.failed.map((f) => `${f.rel}: ${f.message}`).join('\n  ')}`
          + (restoreFailed.length ? `\nrestore incomplete:\n  ${restoreFailed.join('\n  ')}` : '')
          + keptNote(restored.kept));
      }
    }

    const written = [];
    /** @type {string | null} */
    let halfCopied = null;
    // Someone can save a file at one of these paths while this runs. Only a copy
    // of the pack's own file is this call's to undo: a whole one, or the start of
    // one where the copy itself failed.
    const isOurs = (/** @type {string} */ abs) => incoming.some(({ from, to }) => to === abs
      && (written.includes(to) || to === halfCopied) && isCopyOf(abs, from, { cutShort: to === halfCopied }));
    try {
      makeDest();
      for (const { from, to } of incoming) {
        try { copyFileSync(from, to, fsConstants.COPYFILE_EXCL); } catch (err) {
          // EEXIST: the file there is someone else's, and the copy never began.
          if (err?.code !== 'EEXIST') halfCopied = to;
          throw err;
        }
        written.push(to);
      }
      lock.packs[id] = record;
      writeLock(lockRoot, lock);
      return { id, version: pack.version, sha: pin, source, files: Object.keys(files), kept };
    } catch (err) {
      // Undo exactly what this call wrote, never a recursive delete of dest:
      // a user may have put their own file next to the pack's.
      // Every undo step runs on its own: one that throws must not skip the
      // restore, and the install error stays the one that surfaces.
      const rollbackFailures = [];
      const setAsideNow = [];
      for (const { to: f, rel } of incoming) {
        try {
          if (isOurs(f)) rmSync(f, { force: true });
          // Someone else's file, saved here during this run, that restoreFiles() will
          // not find because the old version had no such file. With no old version to go
          // back to, it stays put and stays recorded, so `add --force` can finish;
          // otherwise it is moved out of the way.
          else if (!Object.hasOwn(snapshot, rel) && lstatSync(f, { throwIfNoEntry: false })) {
            if (previous) setAsideNow.push(rel + setAside(f));
            else rollbackFailures.push(`${rel}: added or changed while the install ran, so it was left in place; run the same add command again with --force to finish`);
          }
        } catch (e) { rollbackFailures.push(`${f}: ${e.message}`); }
      }
      try { rmdirSync(dest); } catch { /* not empty, or already gone */ }
      if (destMode !== null) {
        try { makeDest(); } catch (e) { rollbackFailures.push(`templates/${id}/: ${e.message}`); }
      }
      const restored = restoreFiles(root, snapshot, isOurs);
      rollbackFailures.push(...restored.failed);
      // After an incomplete undo the wider record stays: it names what is left.
      if (!rollbackFailures.length) {
        try { undoRecord(); } catch (e) { rollbackFailures.push(`templates.lock: ${e.message}`); }
      }
      if (rollbackFailures.length && err instanceof Error) {
        err.message += `\nrollback incomplete:\n  ${rollbackFailures.join('\n  ')}`;
        err.rollbackFailures = rollbackFailures;
      }
      if (err instanceof Error) err.message += keptNote([...setAsideNow, ...restored.kept]);
      throw err;
    }
  } finally {
    held.forEach(releaseOrWarn);
    // The install's outcome is already decided: a clone left behind is a warning,
    // not a failure, and never replaces the error that is unwinding.
    try { rmSync(dir, { recursive: true, force: true }); } catch (err) {
      console.error(`Warning: could not remove the temporary clone ${dir}: ${err.message}`);
    }
  }
}

/**
 * Every file templates.lock records, in each checkout it names, for a backup.
 * A path that leaves its pack directory, or runs through a symlinked one, is
 * returned in `refused` with its checkout and the reason, and never as a file.
 * `pending` lists the packs whose install or replacement was cut off.
 */
export function recordedFiles(lockRoot) {
  const base = canonicalLockPath(lockRoot);
  const files = [];
  const refused = [];
  const pending = [];
  for (const [key, packs] of Object.entries(readLock(lockRoot).checkouts)) {
    const checkout = path.resolve(base, key);
    for (const [id, record] of Object.entries(packs)) {
      if (record.pending === true) pending.push({ checkout, id });
      for (const rel of Object.keys(record.files)) {
        try { files.push({ checkout, abs: lockTarget(checkout, id, rel).abs }); } catch (err) { refused.push({ checkout, rel, message: err.message }); }
      }
    }
  }
  return { base, files, refused, pending };
}

/** Installed packs, each with the lock-attributed files that changed or vanished. */
export function installedPacks(root, { lockRoot = root } = {}) {
  return Object.entries(readLock(lockRoot, root).packs).map(([id, p]) => {
    // A path that leaves the pack directory, or runs through a symlinked
    // directory, is reported as changed without being read.
    const modified = Object.entries(p.files || {})
      .filter(([rel, hash]) => {
        try { return fileChanged(lockTarget(root, id, rel).abs, hash, { absentIsChange: true }); } catch { return true; }
      })
      .map(([rel]) => rel);
    return { id, version: p.version, sha: p.sha, source: p.source, repo: p.repo, files: Object.keys(p.files || {}), modified };
  });
}

/** Whether `abs` is a regular file holding what `from` holds, or with `cutShort` the start of it. Throws when it cannot tell. */
function isCopyOf(abs, from, { cutShort }) {
  const st = lstatSync(abs, { throwIfNoEntry: false });
  if (!st?.isFile()) return false;
  const have = readFileSync(abs);
  const whole = readFileSync(from);
  return (cutShort ? whole.subarray(0, have.length) : whole).equals(have);
}

const keptNote = (/** @type {string[]} */ kept) => kept.map((rel) => `\nkept a file that may be yours as ${rel}`).join('');

/**
 * Put snapshotted files back, each attempt on its own. A file already at the path
 * that `isOurs` does not claim was put there by someone else, so it is moved to a
 * .bak name, listed in `kept`. `failed` has one line per file not restored.
 */
function restoreFiles(root, snapshot, isOurs = (/** @type {string} */ _abs) => false) {
  const failed = [];
  const kept = [];
  for (const [rel, { buf, mode }] of Object.entries(snapshot)) {
    try {
      const abs = path.resolve(root, rel);
      mkdirSync(path.dirname(abs), { recursive: true });
      // Created with the mode it had, so a private file is never readable by others;
      // the umask can only take bits away, and the chmod puts those back. A copy the
      // undo could not delete is still there with its own mode, so it is closed first.
      let leftover = false;
      try { leftover = isOurs(abs); } catch { /* cannot tell, so it is kept */ }
      if (leftover) chmodSync(abs, 0o600);
      else if (lstatSync(abs, { throwIfNoEntry: false })) kept.push(rel + setAside(abs));
      writeFileSync(abs, buf, { mode, flag: leftover ? 'w' : 'wx' });
      chmodSync(abs, mode);
    } catch (err) {
      failed.push(`${rel}: ${err.message}`);
    }
  }
  return { failed, kept };
}

/** A symlinked directory between root and the file would carry a read or delete outside root. */
function refuseSymlinkedAncestors(root, abs) {
  const rootAbs = path.resolve(root);
  for (let cur = path.dirname(abs); cur !== rootAbs && cur !== path.dirname(cur); cur = path.dirname(cur)) {
    let st;
    try { st = lstatSync(cur); } catch (err) {
      if (err?.code === 'ENOENT') continue;
      throw err;
    }
    if (st.isSymbolicLink()) throw new Error(`refusing to touch files through a symlinked directory: ${cur}`);
  }
}

/** Absolute, bounds-checked targets for a lock entry; throws on a path that leaves templates/<id>/. */
function lockTarget(root, id, rel) {
  const base = path.join(templatesDir(root), id);
  const abs = path.resolve(root, rel);
  if (!abs.startsWith(base + path.sep)) throw new Error(`refusing a lock path outside templates/${id}/: ${rel}`);
  refuseSymlinkedAncestors(root, abs);
  return { rel, abs };
}

function lockTargets(root, id, entry) {
  return Object.entries(entry.files || {}).map(([rel, hash]) => ({ ...lockTarget(root, id, rel), hash }));
}

/**
 * Whether the file at `abs` is no longer what the pack installed. Only ENOENT
 * means absent, and `absentIsChange` says what absent counts as: a vanished file
 * is a change for `list`, and nothing left to delete for `remove`. Any other
 * failure to inspect the file is a change, because it cannot be shown to be the
 * installed file. A symlink is a change however it resolves: the pack installed
 * regular files, and a link to identical content (or to nothing) is a different
 * directory entry.
 */
function fileChanged(abs, hash, { absentIsChange }) {
  let st;
  try { st = lstatSync(abs); } catch (err) { return err?.code === 'ENOENT' ? absentIsChange : true; }
  if (!st.isFile()) return true;
  try { return sha256(readFileSync(abs)) !== hash; } catch (err) { return err?.code === 'ENOENT' ? absentIsChange : true; }
}

/** Move a file to the first free `<name>.bak`, `<name>.bak.1`, ... and return that name's suffix. */
function setAside(abs) {
  for (let n = 0; ; n++) {
    const suffix = n ? `.bak.${n}` : '.bak';
    if (lstatSync(abs + suffix, { throwIfNoEntry: false })) continue;
    renameSyncWithRetry(abs, abs + suffix);
    return suffix;
  }
}

/**
 * Delete a lock entry's files one by one; a failure on one does not stop the
 * rest. In a pending record, a file that is not what the record says may be the
 * user's, so it is moved to a .bak name, listed in `kept`, instead.
 */
function deleteLockedFiles(root, id, entry) {
  const kept = [];
  const removed = [];
  const failed = [];
  for (const { rel, abs, hash } of lockTargets(root, id, entry)) {
    // lstat, not existsSync: a dangling symlink in place of a locked file reads as
    // absent through existsSync, and the copy that follows would write through it.
    // Only ENOENT is absent: a file that cannot be inspected may still be there.
    let present = true;
    try { lstatSync(abs); } catch (err) {
      if (err?.code === 'ENOENT') present = false;
      else { failed.push({ rel, message: err.message }); continue; }
    }
    try {
      if (present && entry.pending === true && fileChanged(abs, hash, { absentIsChange: false })) kept.push(rel + setAside(abs));
      else if (present) rmSync(abs);
      if (present) removed.push(rel);
    } catch (err) {
      failed.push({ rel, message: err.message });
    }
  }
  const base = path.join(templatesDir(root), id);
  try { if (existsSync(base) && readdirSync(base).length === 0) rmdirSync(base); } catch { /* keep a directory we cannot empty */ }
  return { removed, failed, kept };
}

/** Remove exactly the files the lock attributes to a pack. */
export function removePack(root, id, { force = false, lockRoot = root } = {}) {
  // Checked before the lock is read: templates/<id>/ is the bounds every lock
  // path is held to, so an id of `..` would make the root itself that bound.
  if (typeof id !== 'string' || !ID_RE.test(id)) throw new Error(`invalid pack id ${JSON.stringify(id)}`);
  const held = acquireLocks(root, lockRoot);
  try {
    return removeLocked(root, id, { force, lockRoot });
  } finally {
    held.forEach(releaseOrWarn);
  }
}

function removeLocked(root, id, { force, lockRoot }) {
  const lock = readLock(lockRoot, root);
  const p = Object.hasOwn(lock.packs, id) ? lock.packs[id] : null;
  if (!p) {
    const elsewhere = Object.entries(lock.checkouts)
      .filter(([, packs]) => Object.hasOwn(packs, id))
      .map(([key]) => path.resolve(canonicalLockPath(lockRoot), key));
    throw new Error(elsewhere.length
      ? `pack "${id}" is not installed in this checkout; templates.lock records it for ${elsewhere.join(', ')}`
      : `pack "${id}" is not installed`);
  }
  // A file already gone is nothing to delete; one that exists but cannot be read,
  // or that a symlink replaced, cannot be shown unmodified, so it needs --force.
  const modified = lockTargets(root, id, p).filter(({ abs, hash }) => fileChanged(abs, hash, { absentIsChange: false })).map(({ rel }) => rel);
  if (modified.length && !force) throw new Error(`these files were modified since install; pass --force to delete them:\n  ${modified.join('\n  ')}`);

  const { removed, failed, kept } = deleteLockedFiles(root, id, p);
  if (failed.length) {
    // Keep the lock entry for what is still on disk, so a retry finishes the job.
    const left = new Set(failed.map((f) => f.rel));
    p.files = Object.fromEntries(Object.entries(p.files).filter(([rel]) => left.has(rel)));
    writeLock(lockRoot, lock);
    throw new Error(`could not remove ${failed.length} file(s) of "${id}"; the rest were removed:\n  ${failed.map((f) => `${f.rel}: ${f.message}`).join('\n  ')}`);
  }
  delete lock.packs[id];
  writeLock(lockRoot, lock);
  return { id, removed, kept };
}
