#!/usr/bin/env node

/**
 * update-system.mjs — Safe auto-updater for career-ops
 *
 * Updates system-layer files (modes, scripts, dashboard, templates) plus the
 * exact system-owned `.gitkeep` scaffolds listed in DATA_CONTRACT.md. It never
 * touches user-owned data (cv.md, profile.yml, _profile.md, or user files in
 * data/, reports/, output/, and jds/).
 *
 * Usage:
 *   node update-system.mjs check      # Check if a newer release is published
 *                                     # (merges to main between releases
 *                                     # never prompt; see checkStatus())
 *   node update-system.mjs status     # Print installed version (with short SHA)
 *   node update-system.mjs check --force
 *                                     # …even for a release the user dismissed
 *   node update-system.mjs apply --confirm
 *                                     # Apply update after explicit confirmation.
 *                                     # Default channel: the newest published
 *                                     # release tag, not main's current tip.
 *   node update-system.mjs apply --confirm --expect-ref career-ops-v2.0.0
 *                                     # Stop if the offered target changed.
 *   node update-system.mjs apply --force --confirm
 *                                     # …and overwrite system files this
 *                                     # install edited locally (#2337). Without
 *                                     # it those files are kept and listed.
 *   node update-system.mjs apply --channel main --confirm
 *                                     # …track main instead: every merge,
 *                                     # including whatever's mid-flight
 *                                     # between a bad one and its fix.
 *   node update-system.mjs apply --commit-on-branch --confirm
 *                                     # …and commit even when HEAD is not on
 *                                     # the default branch (#3846). Without it
 *                                     # the update is applied and staged there,
 *                                     # and the commit is left to you.
 *   node update-system.mjs apply --include-web --confirm
 *                                     # …and replace web/ with the target's as
 *                                     # one unit, then install and build it
 *                                     # (#3269). Without it web/ is unchanged.
 *   node update-system.mjs recover-web
 *                                     # Restore the web/ an interrupted
 *                                     # web/ update left (lib/update-web.mjs).
 *   node update-system.mjs rollback   # Rollback last update; refuses over
 *                                     # uncommitted edits to the files it
 *                                     # restores
 *   node update-system.mjs rollback --force
 *                                     # …and overwrite them, saving a copy in
 *                                     # .git/career-ops/rollback/<run>/
 *   node update-system.mjs rollback --include-web --confirm
 *                                     # …and restore web/ from the backup as
 *                                     # one unit (#3269).
 *   node update-system.mjs dismiss [--version X.Y.Z]
 *                                     # Don't ask again about this release;
 *                                     # a newer one asks again
 *
 * From a linked git worktree (an agent's default session layout), every
 * subcommand re-runs in the checkout that has `main` checked out, so the
 * update lands on main rather than the worktree's branch. Set
 * CAREER_OPS_UPDATE_IN_WORKTREE=1 to update the worktree's branch instead.
 *
 * See DATA_CONTRACT.md for the full system/user layer definitions.
 */

import { execFile, execFileSync, execSync, spawnSync } from 'child_process';
import { copyFileSync, readFileSync, writeFileSync, existsSync, unlinkSync, rmSync, lstatSync, statSync, mkdtempSync, mkdirSync, readdirSync, realpathSync, writeSync, readlinkSync, symlinkSync, chmodSync, renameSync, rmdirSync, openSync, closeSync, fstatSync, fchmodSync, ftruncateSync, constants as fsConstants } from 'fs';
import { join, dirname, basename, resolve, posix as pathPosix } from 'path';
import { hostname, tmpdir } from 'os';
import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { fileURLToPath, pathToFileURL } from 'url';

// NOTE: this file must stay *self-loading* — no static (top-level) relative
// imports. A pre-#1245 client's apply() self-reexec checks out ONLY
// update-system.mjs before re-execing the target updater, so a static top-level
// relative import here crashes that re-exec with ERR_MODULE_NOT_FOUND on the
// old→new jump, before the fuller checkout that would materialize the imported
// module ever runs (#1706). Local modules (e.g. the skill-entrypoints helper
// under scaffolder/) are instead pulled in lazily at their point of use, by
// which time the full update stage has already checked them out. The
// updater-migration and test-all suites enforce this invariant.

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = __dirname;

export function createReexecMarker() {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-reexec-')));
  const path = join(directory, 'marker');
  const token = randomBytes(32).toString('hex');
  writeFileSync(path, token, { encoding: 'utf8', mode: 0o600 });
  return { path, token };
}

export function consumeReexecMarker() {
  const suppliedPath = process.env.CAREER_OPS_UPDATE_REEXEC_MARKER;
  const token = process.env.CAREER_OPS_UPDATE_REEXEC_TOKEN;
  if (!suppliedPath || !token) {
    return false;
  }
  try {
    const tmpRoot = realpathSync(tmpdir());
    const path = resolve(suppliedPath);
    const parent = dirname(path);
    if (dirname(parent) !== tmpRoot || !basename(parent).startsWith('career-ops-reexec-') || basename(path) !== 'marker') {
      return false;
    }
    if (realpathSync(parent) !== parent || !lstatSync(parent).isDirectory() ||
        realpathSync(path) !== path || !lstatSync(path).isFile()) {
      return false;
    }
    const expected = readFileSync(path, 'utf8');
    const expectedBuffer = Buffer.from(expected);
    const tokenBuffer = Buffer.from(token);
    const valid = expectedBuffer.length === tokenBuffer.length && timingSafeEqual(expectedBuffer, tokenBuffer);
    unlinkSync(path);
    rmSync(dirname(path), { recursive: true, force: true });
    return valid;
  } catch {
    return false;
  }
}

const BACKUP_BRANCH_RE = /^backup-pre-update-\d+\.\d+\.\d+-\d{8}T\d{6}Z$/;

/**
 * Claim `.update-lock` atomically. `flag: 'wx'` is O_EXCL, so the kernel picks
 * one winner when two `apply` runs start together; a check-then-write let both
 * observe no lock and both proceed to mutate the same checkout.
 * @param {string} root
 * @returns {boolean} true when this run now holds the lock
 */
export function claimUpdateLock(root) {
  const path = join(root, '.update-lock');
  // Line 1 stays the ISO timestamp older updaters wrote and read
  // (legacyLockLooksLive); line 2 names the processes that hold the lock, so a
  // lock they left behind when killed can be told from one still in use.
  const content = `${new Date().toISOString()}\n${JSON.stringify({ pids: [process.pid], host: hostname() })}\n`;
  try {
    writeFileSync(path, content, { flag: 'wx' });
    return true;
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code !== 'EEXIST') throw err;
  }
  return reclaimStaleUpdateLock(root, content);
}

/**
 * Is a process with this id running? Only ESRCH says it is not: EPERM is a
 * process under another user, and any other error (an id out of range) proves
 * nothing, so it counts as running, which never removes a lock.
 */
function processRunning(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return /** @type {NodeJS.ErrnoException} */ (err).code !== 'ESRCH';
  }
}

/**
 * What `.update-lock` says about its holder.
 *
 *   free     there is no lock
 *   live     a process it names is running on this machine
 *   stale    it names processes on this machine and none of them is running
 *   unknown  it names no process (written by an updater from before this
 *            record, or unreadable), or it was written on another machine
 *
 * Only `stale` licenses removing it: a process that holds the lock is one of
 * the ids it names, and an id that is not running cannot be holding anything.
 * An id reused by an unrelated process reads as live, the safe direction.
 *
 * @param {string} root
 * @returns {{state: 'free'|'live'|'stale'|'unknown', started?: string, pids?: number[], host?: string}}
 */
export function updateLockState(root) {
  let text;
  try {
    text = readFileSync(join(root, '.update-lock'), 'utf8');
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') return { state: 'free' };
    return { state: 'unknown' };
  }
  return lockStateOf(text);
}

/** updateLockState() for lock content already read. */
function lockStateOf(text) {
  const [first = '', second = ''] = text.split(/\r?\n/);
  const started = first.trim();
  let owner;
  try {
    owner = JSON.parse(second);
  } catch {
    return { state: 'unknown', started };
  }
  const pids = Array.isArray(owner?.pids) ? owner.pids.filter((pid) => Number.isInteger(pid) && pid > 0) : [];
  if (pids.length === 0 || typeof owner.host !== 'string') return { state: 'unknown', started };
  if (owner.host !== hostname()) return { state: 'unknown', started, pids, host: owner.host };
  return { state: pids.some(processRunning) ? 'live' : 'stale', started, pids, host: owner.host };
}

/**
 * A guard that names no owner (its reclaimer was killed between creating it and
 * writing the owner, a matter of microseconds) is taken as abandoned after
 * this long. A guard that names its owner is abandoned only once that process
 * is gone, however long it has been held.
 */
const UPDATE_LOCK_RECLAIM_GUARD_STALE_MS = 60_000;

/** How many 50 ms tries a joining child gives a reclaimer to finish. */
const JOIN_GUARD_TRIES = 40;

/** This host, as a short tag that fits in a file name. */
const GUARD_HOST_TAG = createHash('sha256').update(hostname()).digest('hex').slice(0, 16);

/**
 * The name of an owner record: `owner-<token>.<pid>.<host tag>`. Everything
 * the record says is in its name, which an exclusive create makes appear
 * whole: there is no record that a reader can catch half-written and that
 * becomes another later. The token is a name no other holder shares, so a
 * step aimed at one owner's record can never land on another's.
 */
export function guardRecordName(token, pid = process.pid, hostTag = GUARD_HOST_TAG) {
  return `owner-${token}.${pid}.${hostTag}`;
}

function guardOwnerFile(guard, token) {
  return join(guard, guardRecordName(token));
}

const GUARD_RECORD = /^owner-([0-9A-Za-z]+)\.([1-9][0-9]*)\.([0-9a-f]{16})$/;

/**
 * The owner records in the guard: `[{name, token, pid, hostTag}]`. A file of
 * another shape (none this updater writes) names no process and is judged by
 * its age, like a nameless guard.
 */
function guardOwners(guard) {
  let names;
  try {
    names = readdirSync(guard);
  } catch {
    return [];
  }
  return names.filter((name) => name.startsWith('owner-')).map((name) => {
    const match = GUARD_RECORD.exec(name);
    if (match) return { name, token: match[1], pid: Number(match[2]), hostTag: match[3] };
    let mtimeMs = Date.now();
    try {
      mtimeMs = statSync(join(guard, name)).mtimeMs;
    } catch { /* gone meanwhile: young, so held */ }
    return { name, token: name, mtimeMs };
  });
}

/**
 * Who holds the reclaim guard: 'live', 'fresh' (nameless and young), or 'dead'
 * with the record names of the gone owners to clear (none for a nameless
 * guard that has aged out).
 */
function guardHolder(guard) {
  const owners = guardOwners(guard);
  if (owners.length === 0) {
    try {
      return Date.now() - statSync(guard).mtimeMs > UPDATE_LOCK_RECLAIM_GUARD_STALE_MS ? { state: 'dead', records: [] } : { state: 'fresh' };
    } catch {
      return { state: 'fresh' };
    }
  }
  // Two records come only from a reclaimer stalled for a minute between making
  // the guard and naming itself; neither holder goes on with two. Held while
  // any of them runs.
  const gone = (owner) => (owner.pid
    ? owner.hostTag === GUARD_HOST_TAG && !processRunning(owner.pid)
    : Date.now() - owner.mtimeMs > UPDATE_LOCK_RECLAIM_GUARD_STALE_MS);
  return owners.every(gone) ? { state: 'dead', records: owners.map((owner) => owner.name) } : { state: 'live' };
}

/** True while `token`'s record is the guard's only owner record. */
function ownsGuard(guard, token) {
  const owners = guardOwners(guard);
  return owners.length === 1 && owners[0].token === token;
}

/**
 * Break the guard of owners that are gone, so this process can take it.
 *
 * Every step names what it removes, and each fails rather than touch anything
 * else: a gone owner's record is unlinked by its own name (one breaker
 * wins; a record already gone, or a live owner's, is never hit), and the guard
 * directory is removed with rmdir, which refuses a directory a live reclaimer
 * has meanwhile written its record into.
 *
 * One gone owner: its record is unlinked and this process writes its own into
 * the same directory. Otherwise (nameless, or several gone owners) the records
 * go, then the directory, and the caller takes a fresh guard.
 *
 * @returns {'held' | 'cleared' | 'lost'}
 */
export function breakDeadGuard(guard, deadRecords, token) {
  if (deadRecords.length === 1) {
    try {
      unlinkSync(join(guard, deadRecords[0]));
    } catch {
      return 'lost';
    }
    try {
      writeFileSync(guardOwnerFile(guard, token), '', { flag: 'wx' });
    } catch {
      return 'lost';
    }
    return ownsGuard(guard, token) ? 'held' : 'lost';
  }
  for (const dead of deadRecords) {
    try {
      unlinkSync(join(guard, dead));
    } catch { /* another breaker removed it */ }
  }
  // Anything else left in an abandoned guard (an earlier format's `owner`
  // file, a stray file) would keep rmdir from ever succeeding. Owner records
  // are left: one there now is a live reclaimer's, and rmdir then refuses.
  let leftovers = [];
  try {
    leftovers = readdirSync(guard).filter((name) => !name.startsWith('owner-'));
  } catch { /* gone: rmdir says so */ }
  for (const name of leftovers) {
    try {
      rmSync(join(guard, name), { recursive: true, force: true });
    } catch { /* rmdir refuses below */ }
  }
  try {
    rmdirSync(guard);
  } catch {
    return 'lost';
  }
  return 'cleared';
}

/**
 * Replace a stale `.update-lock` with this process's claim. Reclaimers take a
 * guard directory first, so two of them cannot both judge the same stale lock
 * and one delete the claim the other has just written; the state is read again
 * inside the guard. The guard names its owner: it is taken from a reclaimer
 * only once that process is gone, never for having been held long, and the
 * owner removes it only while it is still its own. A plain claim never deletes
 * anything, so it needs no guard.
 */
export function reclaimStaleUpdateLock(root, content, { lockState = updateLockState, takeGuard = takeReclaimGuard } = {}) {
  const path = join(root, '.update-lock');
  if (lockState(root).state !== 'stale') return false;
  const token = takeGuard(root);
  if (!token) return false;
  try {
    // Ownership first, then the lock. Another reclaimer whose record shares
    // the guard (it broke a guard taken for abandoned, as a wall clock that
    // jumps ahead can make a young one look) takes its record out only after
    // its own claim is written. So once this record is the only one, a lock
    // read now shows that claim as live; read before, it could still look
    // stale, and the claim would be deleted.
    if (!ownsGuard(`${path}.reclaim`, token)) return false;
    const stale = lockState(root);
    if (stale.state !== 'stale') return false;
    unlinkSync(path);
    writeFileSync(path, content, { flag: 'wx' });
    console.error(`Removed a stale .update-lock: the update that held it (process ${stale.pids.join(', ')}, started ${stale.started || 'at an unknown time'}) is no longer running.`);
    return true;
  } catch {
    return false;
  } finally {
    releaseReclaimGuard(root, token);
  }
}

/**
 * Take the reclaim guard (`.update-lock.reclaim`), breaking it only from owners
 * that are gone. Held by reclaimers, and by a re-executed child while it adds
 * itself to its parent's claim, so neither runs beside the other.
 *
 * @returns {string} this holder's token, or '' when the guard is held
 */
export function takeReclaimGuard(root, { clock = () => performance.now(), afterMake = () => {} } = {}) {
  const guard = join(root, '.update-lock.reclaim');
  const token = randomBytes(8).toString('hex');
  const takeGuard = () => {
    // The guard is made, then named. Until its record is written it is
    // nameless, and another reclaimer takes a nameless guard for abandoned
    // only once it is UPDATE_LOCK_RECLAIM_GUARD_STALE_MS old. So a take that
    // finished well inside that window wrote its record into the guard it
    // made. One that took longer (this process stalled between the two
    // steps) may have written it into a guard another reclaimer made after
    // breaking this one: its record comes back out, and the guard is not held.
    const started = clock();
    mkdirSync(guard);
    afterMake();
    writeFileSync(guardOwnerFile(guard, token), '', { flag: 'wx' });
    if (clock() - started > UPDATE_LOCK_RECLAIM_GUARD_STALE_MS / 2) {
      try {
        unlinkSync(guardOwnerFile(guard, token));
      } catch { /* already gone with the guard it was in */ }
      throw Object.assign(new Error('the reclaim guard took too long to name, so it may not be this process\'s'), { code: 'ESTALLED' });
    }
  };
  try {
    takeGuard();
    return token;
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code !== 'EEXIST') return '';
  }
  const holder = guardHolder(guard);
  if (holder.state !== 'dead') return '';
  const broken = breakDeadGuard(guard, holder.records, token);
  if (broken === 'held') return token;
  if (broken === 'lost') return '';
  try {
    takeGuard();
    return token;
  } catch {
    return '';
  }
}

/** Give the guard up, only while it is still this holder's; otherwise take back only this holder's own record. */
function releaseReclaimGuard(root, token) {
  const guard = join(root, '.update-lock.reclaim');
  try {
    if (ownsGuard(guard, token)) rmSync(guard, { recursive: true, force: true });
    else unlinkSync(guardOwnerFile(guard, token));
  } catch { /* its owner (this process) is gone once this exits, so the next reclaimer removes it */ }
}

/**
 * The re-executed child adds its own id to its parent's claim, so the lock
 * stays live for as long as either runs: a child left running after its parent
 * was killed still holds it. The child joins only a lock that names its parent
 * (CAREER_OPS_UPDATE_LOCK_PID, else its parent process) while that parent is
 * running: a parent already gone may have had its lock reclaimed by another
 * update, and this run must then not go on beside it. A lock that names no
 * process was written by an older parent, the one that started this child.
 *
 * @param {string} root
 * @returns {boolean} false when the lock is not this run's
 */
export function joinUpdateLock(root, { parentPid = Number(process.env.CAREER_OPS_UPDATE_LOCK_PID) || process.ppid, write = writeSync } = {}) {
  const path = join(root, '.update-lock');
  if (parentPid === 1) return false;
  // Under the reclaim guard, so no reclaimer judges the parent-only record
  // stale and removes it while this child adds itself. A guard held by a live
  // reclaimer for more than a moment: not joined, which stops this run.
  let token = '';
  for (let tries = 0; !token && tries < JOIN_GUARD_TRIES; tries++) {
    token = takeReclaimGuard(root);
    // Held only as the guard's sole record: a second record means another
    // holder believes it holds it too.
    if (token && !ownsGuard(join(root, '.update-lock.reclaim'), token)) {
      releaseReclaimGuard(root, token);
      token = '';
    }
    if (!token) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
  if (!token) return false;
  // One open file for the read, the check and the write, so the claim checked
  // is the claim written to ('r+': never recreates a lock released meanwhile).
  let fd;
  try {
    fd = openSync(path, 'r+');
  } catch {
    releaseReclaimGuard(root, token);
    return false;
  }
  let original = null;
  try {
    const before = readFileSync(fd);
    const text = before.toString('utf8');
    if (!processRunning(parentPid)) return false;
    const [first = ''] = text.split(/\r?\n/);
    const lock = lockStateOf(text);
    if (lock.pids && (lock.host !== hostname() || !lock.pids.includes(parentPid))) return false;
    const all = [...new Set([...(lock.pids || []), parentPid, process.pid])];
    // The record only gains ids, so it only grows and leaves no stale tail; a
    // reader that catches it half-written reads "unknown", which removes nothing.
    const record = Buffer.from(`${first.trim()}\n${JSON.stringify({ pids: all, host: hostname() })}\n`);
    // A short write returns a count without throwing: anything less than the
    // whole record is not a join, and the parent's record is put back below.
    original = before;
    if (write(fd, record, 0, record.length, 0) !== record.length) throw new Error('short write');
    original = null;
    // Reclaimed while this ran (the parent died between the read and the
    // write): the write went to the file that was removed, and the lock at the
    // path now is another update's. Not this run's, so it stops.
    const written = fstatSync(fd);
    const now = statSync(path);
    return written.ino === now.ino && written.dev === now.dev;
  } catch {
    // Not recorded: if the parent died now, the lock would look stale while
    // this child still works. Stop instead, with the parent's record as it
    // was, so the lock stays the parent's and is reclaimed once it is gone.
    if (original) restoreLockRecord(fd, original);
    return false;
  } finally {
    closeSync(fd);
    releaseReclaimGuard(root, token);
  }
}

/** Put back the record a failed join began to overwrite. Best effort. */
function restoreLockRecord(fd, original) {
  try {
    for (let off = 0; off < original.length;) {
      const n = writeSync(fd, original, off, original.length - off, off);
      if (n <= 0) return;
      off += n;
    }
    ftruncateSync(fd, original.length);
  } catch { /* the record is left as it is: a reader takes it as unknown, which removes nothing */ }
}

/**
 * Release `.update-lock`, tolerating one that is already gone.
 * @param {string} root
 */
export function releaseUpdateLock(root) {
  try {
    unlinkSync(join(root, '.update-lock'));
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code !== 'ENOENT') throw err;
  }
}

/** Why `.update-lock` could not be claimed, for the user. */
export function updateLockBusyMessage(root) {
  const lock = updateLockState(root);
  if (lock.state === 'live') {
    return `Update already in progress: process ${lock.pids.join(', ')} on this machine holds .update-lock (since ${lock.started || 'an unknown time'}).`;
  }
  if (lock.host) {
    return `Update already in progress (.update-lock was written on ${lock.host}). If no update is running there, delete .update-lock.`;
  }
  return 'Update already in progress (.update-lock exists, and it does not name a process this updater can check). '
    + 'If no update is running, delete .update-lock.';
}

/**
 * How recent `.update-lock` has to be to count as a live parent.
 *
 * Generous on purpose: an apply that installs a dependency set can run for
 * minutes, and the point is to exclude a lock left behind by a crashed update
 * hours or days ago, not to time a healthy one.
 */
const LEGACY_REEXEC_MAX_LOCK_AGE_MS = 30 * 60_000;
/** Clock skew tolerated on a lock stamped slightly in the future. */
const LEGACY_REEXEC_FUTURE_SKEW_MS = 60_000;

/**
 * Does this `.update-lock` content belong to an update that could still be
 * running? The file holds the ISO timestamp the claimer wrote.
 *
 * Unreadable content answers no: a lock this function cannot date is not
 * evidence of a live parent, and the caller falls back to asking for
 * confirmation.
 *
 * @param {string} lockText
 * @param {number} [now]
 * @returns {boolean}
 */
export function legacyLockLooksLive(lockText, now = Date.now()) {
  // The first line: later updaters add a second line naming the holder.
  const started = Date.parse(String(lockText ?? '').trim().split(/\r?\n/)[0]);
  if (!Number.isFinite(started)) return false;
  const age = now - started;
  return age >= -LEGACY_REEXEC_FUTURE_SKEW_MS && age <= LEGACY_REEXEC_MAX_LOCK_AGE_MS;
}

function isLegacyReexec() {
  if (process.env.CAREER_OPS_UPDATE_REEXEC !== '1') {
    return false;
  }
  // A matching backup branch is durable state, not proof that a parent updater
  // is currently running. Legacy children have no authenticated marker, so the
  // parent's update lock is the remaining proof — and the lock has to look live.
  //
  // Merely existing is not enough: the lock survives a crash (one exit path even
  // leaks it, see the note in apply()), so a stale file plus any old backup
  // branch armed this path, after which CAREER_OPS_UPDATE_REEXEC=1 alone skipped
  // --confirm, created no backup branch, and trusted the _TARGET_REF/_SHA in the
  // environment without the identity check.
  let lockText;
  try {
    lockText = readFileSync(join(ROOT, '.update-lock'), 'utf8');
  } catch {
    return false;
  }
  if (!legacyLockLooksLive(lockText)) {
    return false;
  }
  const backupBranch = process.env.CAREER_OPS_UPDATE_BACKUP_BRANCH || '';
  if (!BACKUP_BRANCH_RE.test(backupBranch)) {
    return false;
  }
  try {
    execFileSync('git', [
      'show-ref', '--verify', '--quiet', `refs/heads/${backupBranch}`,
    ], { cwd: ROOT, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const CANONICAL_REPO = 'https://github.com/career-ops-hq/career-ops.git';
// Local snapshot of a withheld update's index, including preserved files.
// A ref stays out of git status and contributor branches; trust it only while
// its content matches the queried paths (see stagedUpdateBaseline).
export const STAGED_UPDATE_REF = 'refs/career-ops/staged-update';
const RAW_VERSION_URL = 'https://raw.githubusercontent.com/career-ops-hq/career-ops/main/VERSION';
const RELEASES_API = 'https://api.github.com/repos/career-ops-hq/career-ops/releases/latest';
// The authoritative answer to "what commit does this upstream ref name?".
// check() has always read it for main; apply() now reads it for the ref it is
// installing, so the tree is checked against the ref it claims to be (#3052).
const UPSTREAM_REF_API = 'https://api.github.com/repos/career-ops-hq/career-ops/git/ref';

// Matches a semver, with or without a leading `v` and an optional
// Release Please component prefix (e.g. `career-ops-v1.9.0` → `1.9.0`).
// Anchoring on `(?:^|-)` lets the releases-API fallback parse our tags,
// which Release Please always prefixes with the component name.
export const SEMVER_RE = /(?:^|-)v?(\d+\.\d+\.\d+)$/i;
// 120s: local git commands are normally instant, but a cloud-evicted working
// tree (iCloud "optimize storage", OneDrive dehydration) can stall a plain
// `git status` for a minute of pure I/O wait re-materializing files (#1393).
export const DEFAULT_GIT_TIMEOUT_MS = parsePositiveInt(process.env.CAREER_OPS_GIT_TIMEOUT_MS, 120000);
export const DEFAULT_GIT_FETCH_TIMEOUT_MS = parsePositiveInt(
  process.env.CAREER_OPS_GIT_FETCH_TIMEOUT_MS,
  Math.max(DEFAULT_GIT_TIMEOUT_MS, 300000),
);
export const NPM_INSTALL_TIMEOUT_MS = parsePositiveInt(process.env.CAREER_OPS_NPM_INSTALL_TIMEOUT_MS, 60000);
export const PLAYWRIGHT_INSTALL_TIMEOUT_MS = parsePositiveInt(process.env.CAREER_OPS_PLAYWRIGHT_INSTALL_TIMEOUT_MS, 120000);
export const DASHBOARD_REBUILD_TIMEOUT_MS = parsePositiveInt(process.env.CAREER_OPS_DASHBOARD_REBUILD_TIMEOUT_MS, 60000);
export const UPDATE_PATH_CHECKOUT_BUDGET_MS = parsePositiveInt(process.env.CAREER_OPS_UPDATE_PATH_CHECKOUT_BUDGET_MS, 5000);
export const REEXEC_BUFFER_TIMEOUT_MS = parsePositiveInt(process.env.CAREER_OPS_REEXEC_BUFFER_TIMEOUT_MS, 60000);
// apply()'s exit code when the update was applied but `npm install` failed.
// The re-exec'd child exits with it after its commit, so the parent can tell
// "finished, with a follow-up step for the user" from a child that failed
// partway, which still needs the parent to put its updater files back.
export const UPDATE_APPLIED_INSTALL_FAILED_EXIT = 3;
// apply()'s exit code when the core update finished but the web/ update asked
// for with --include-web did not (deferred, undone, or the dashboard service
// did not start again). Like the code above, the parent reads it as "the child
// committed", not as a failure to unwind. lib/update-web.mjs exports the same
// value (WEB_UPDATE_INCOMPLETE_EXIT); it is repeated here because this file
// must stay self-loading (see the note above), and a test keeps the two equal.
export const WEB_UPDATE_INCOMPLETE_EXIT = 4;
export const INCLUDE_WEB_FLAG = '--include-web';
// Budgets for the opt-in web/ update (#3269): `npm ci` and `next build` in web/
// take minutes, not the seconds the core's install does. Waiting for a running
// scheduled scan to finish is bounded too; past it the web update is deferred.
export const WEB_INSTALL_TIMEOUT_MS = parsePositiveInt(process.env.CAREER_OPS_WEB_INSTALL_TIMEOUT_MS, 15 * 60_000);
export const WEB_BUILD_TIMEOUT_MS = parsePositiveInt(process.env.CAREER_OPS_WEB_BUILD_TIMEOUT_MS, 15 * 60_000);
export const WEB_LOCK_WAIT_MS = parsePositiveInt(process.env.CAREER_OPS_WEB_LOCK_WAIT_MS, 10_000);
// Stopping, starting and inspecting the dashboard service, and the swap itself.
const WEB_SERVICE_BUDGET_MS = 2 * 60_000;

// The only byte-exact files the system deliberately owns inside user-layer
// directories. Keep this escape hatch small and reviewable: aliases, parents,
// children, and case/Unicode variants are not overlaps.
//
// Rollback reads this list, and apply() does too when refusing user-layer
// entries: the exact overlaps stay allowed while any other user-layer entry
// in a target manifest is refused on its own, out loud, and the rest of the
// update completes (#3782). The re-exec import closure stays fatal - a
// refused import cannot be skipped.
export const MANIFEST_USER_PATH_OVERLAPS = Object.freeze([
  'writing-samples/README.md',
  'interview-prep/sessions/.gitkeep',
  'interview-prep/sessions/README.md',
  'documents/.gitkeep',
  'documents/README.md',
  // Empty placeholders in otherwise user-owned directories (#4708).
  'data/.gitkeep',
  'data/offers/.gitkeep',
  'data/parser-output/.gitkeep',
  'jds/.gitkeep',
  'output/.gitkeep',
  'reports/.gitkeep',
]);

// System layer paths — ONLY these files get updated. The list lives in
// lib/update-manifest.mjs (#5554), so a PR that ships a new file edits that
// list rather than this file; see its header for the rules an entry follows.
//
// It is read from source, not imported: this file must stay self-loading
// (see the note above). A pre-#1245 parent checks out only this file before
// re-execing it, and a v1.14–v1.37 parent checks out only its import closure,
// so on the first upgrade to this layout the child runs with no manifest file
// on disk. That is the one case where the local list is empty, and apply()
// does not need the file then: it reads the target release's list from the
// pinned commit (manifestSystemPathsAt) and adopts it as its own
// (adoptTargetManifest), which is what the child's list always was. What else
// reads the local list fails closed without it (see requireLocalSystemPaths).
export const MANIFEST_MODULE = 'lib/update-manifest.mjs';
const LOCAL_MANIFEST = readLocalManifest();
const SYSTEM_PATHS = LOCAL_MANIFEST.paths;

function readLocalManifest(root = ROOT) {
  let source;
  try {
    source = readFileSync(join(root, ...MANIFEST_MODULE.split('/')), 'utf-8');
  } catch (err) {
    return { paths: [], problem: `${MANIFEST_MODULE} is unreadable (${err.code || err.message})` };
  }
  const paths = extractArrayFromSource(source, 'SYSTEM_PATHS');
  if (paths.length === 0) return { paths, problem: `${MANIFEST_MODULE} has no readable SYSTEM_PATHS` };
  return { paths, problem: '' };
}

/**
 * The local system manifest, for a caller that cannot fall back to the
 * target's. Throws when lib/update-manifest.mjs is missing or unparseable:
 * an empty list would read as "nothing is a system file", and a pathspec
 * diff over no paths is a diff over the whole tree.
 * @param {string} what - The operation, for the error message.
 * @returns {string[]}
 */
function requireLocalSystemPaths(what) {
  if (LOCAL_MANIFEST.problem) {
    // A HEAD from before #5554 has no module to restore: that state is a
    // failed first upgrade that left this updater on disk. Its own updater
    // holds the whole list inline, so the fix is to put that file back.
    let restore = `git checkout HEAD -- ${MANIFEST_MODULE}`;
    try {
      gitQuiet('cat-file', '-e', `HEAD:${MANIFEST_MODULE}`);
    } catch {
      restore = 'git checkout HEAD -- update-system.mjs';
    }
    throw new Error(
      `${what} needs the local system manifest, but ${LOCAL_MANIFEST.problem}. `
      + `Restore it with \`${restore}\`, then run this again.`,
    );
  }
  return SYSTEM_PATHS;
}

/**
 * Fill the local list from the target's when lib/update-manifest.mjs is not on
 * disk. Only apply() calls it, with the list it read from the pinned commit.
 *
 * Before #5554 the child's local list was the target's by construction: the
 * child IS the target updater, and the list was in its source. On the first
 * upgrade to this layout an older parent does not check the module out, so
 * the child starts with an empty list. This gives it back the list its own
 * release ships, so the LOCAL_PATHS_FILE collision check in localUserPaths()
 * and every merge below see what they saw before the split. It never replaces
 * a list that was read from disk.
 * @param {string[]} paths - The target's SYSTEM_PATHS, already validated.
 */
function adoptTargetManifest(paths) {
  if (!LOCAL_MANIFEST.problem || SYSTEM_PATHS.length > 0) return;
  SYSTEM_PATHS.push(...paths);
}

/**
 * What an installed v1.37 updater reads as this release's SYSTEM_PATHS.
 *
 * Unlike every earlier release, v1.37's apply() parses the TARGET's manifest
 * in the parent, before the re-exec: it extracts the SYSTEM_PATHS array literal
 * from the target's update-system.mjs, refuses the update when that comes back
 * empty, and requires the target updater's import closure to be covered by the
 * merged manifest. Since #5554 the real list is in lib/update-manifest.mjs,
 * which that parser never opens, so this function holds the first SYSTEM_PATHS
 * declaration in this file for it to find. The list only needs to
 * cover what the parent checks out to start the child: the import closure
 * below. The child is this file, and it reads the complete manifest itself.
 *
 * Nothing in this file calls it. tests/update-manifest.test.mjs holds it to
 * the closure (resolveReexecCheckout) and to the real manifest. Remove it once
 * v1.37 installs no longer need to upgrade straight to a current release; a
 * v1.37 parent that finds no list refuses the update cleanly, with nothing
 * checked out.
 * @returns {string[]}
 */
export function legacyParentManifest() {
  const SYSTEM_PATHS = [
    'update-system.mjs',
    'lib/update-manifest.mjs',
    'scaffolder/bin/skill-entrypoints.mjs',
    'cv-templates.mjs',
    'path-resolver.mjs',
    'providers/_html-entities.mjs',
    'providers/_html-entity-table.mjs',
    'lib/is-main-module.mjs',
    'lib/yaml-document.mjs',
    'lib/template-manifest.mjs',
  ];
  return SYSTEM_PATHS;
}

const BOOTSTRAP_PATHS = [
  '.agents/',
  '.opencode/skills/',
  '.antigravitycli/skills/',
  '.grok/skills/',
  '.kimi/skills/',
  'providers/',
  'liveness-browser.mjs',
  'tracker-links.mjs',
  'role-matcher.mjs',
  'tracker-utils.mjs',
  'tracker-parse.mjs',
  'tracker-aliases.json',
  'scaffolder/',
  'reserve-report-num.mjs',
  'updater-migration-tests.mjs',
  'validate-portals.mjs',
  'plugins/',
  'plugins.mjs',
  'plugins-registry/',
  'plugin-install.mjs',
  'plugin-audit.mjs',
  'validate-plugin-registry.mjs',
  'config/plugins.example.yml',
  'agent-inbox.mjs',
  'tests/agent-inbox.test.mjs',
];

// User layer paths — never touch user-owned files under these paths (safety
// check). Exact system-owned scaffold files are explicit SYSTEM_PATHS entries.
/**
 * Files and directories whose user-owned contents the updater must never touch
 * — the USER layer of the data contract (DATA_CONTRACT.md). Exported so other
 * tooling can derive the same boundary instead of re-listing it: a hardcoded
 * second copy is how a fourth user file eventually gets policed by something
 * that has no business having an opinion about it (#2480).
 */
export const USER_PATHS = [
  '.career-ops-web/',
  '.env',
  'cv.md',
  'config/profile.yml',
  'config/privacy.yml',
  'modes/_profile.md',
  'modes/_custom.md',
  'modes/_brief.md',
  'voice-dna.md',
  'portals.yml',
  'article-digest.md',
  'interview-prep/',
  'documents/',
  'data/',
  'reports/',
  'output/',
  'jds/',
  'writing-samples/',
  'config/plugins.yml',
  'plugins.local/',
  'plugins.lock',
  'opencode.json',
  '.claude/settings.json',
  '.claude/hooks/',
];

// Local user layer — a fork's own files, declared OUTSIDE the system layer.
//
// USER_PATHS lives in this file, which `apply` overwrites and which git
// re-merges on every sync, so "this file is mine" was previously a statement
// you could only make inside the thing that keeps overwriting it (#2421). The
// declaration file is gitignored and read at runtime instead: one repo-relative
// path per line, `#` comments, trailing `/` for a directory prefix — the same
// shape as the arrays above. Absent file means no extra paths, which is the
// behaviour every existing install already has.
export const LOCAL_PATHS_FILE = 'config/local-paths.txt';

/**
 * Parse a declaration file's contents into a de-duplicated path list.
 * Pure and tolerant of CRLF: Windows forks are the population this exists
 * for, and a stray \r would make every entry miss its match.
 * @param {string} text - Raw file contents.
 * @returns {string[]} Declared paths, in file order, without duplicates.
 */
export function parseLocalPaths(text) {
  const seen = new Set();
  for (const rawLine of String(text).split('\n')) {
    const line = rawLine.replace(/\r$/, '').trim();
    if (!line || line.startsWith('#')) continue;
    seen.add(line);
  }
  return [...seen];
}

/**
 * Read + validate the local declaration file.
 *
 * Refuses rather than honours anything ambiguous: a path the system layer
 * already ships would silently stop updating, and a path that escapes the
 * checkout would widen the "never touch" set over files the updater does not
 * own. Both throw, naming the offending entry.
 *
 * @param {string} [root=ROOT] - Repo root to read from.
 * @returns {string[]} Extra user-layer paths. Empty when the file is absent.
 */
export function localUserPaths(root = ROOT) {
  const file = join(root, LOCAL_PATHS_FILE);
  // Only a file that is known not to be there means "no declarations". One
  // that cannot be reached (an unreadable config/, say) throws like one that
  // cannot be read: taking it for absent would lift every protection it holds.
  let text;
  try {
    text = readFileSync(file, 'utf-8');
  } catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return [];
    throw err;
  }

  const declared = parseLocalPaths(text);
  const reject = (path, why) => {
    throw new Error(`${LOCAL_PATHS_FILE}: refusing "${path}" — ${why}`);
  };

  for (const path of declared) {
    if (path === LOCAL_PATHS_FILE) {
      reject(path, 'the declaration file cannot list itself (it is gitignored, so nothing updates it)');
    }
    if (path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\')) {
      reject(path, 'paths must be repo-relative, not absolute');
    }
    if (path.split(/[\\/]/).includes('..')) {
      reject(path, 'paths must stay inside the repo');
    }
    // Canonical spelling, required BEFORE the collision check below.
    //
    // That check compares canonical path segments, while
    // userLayerViolations() later compares against git's changed-path format,
    // which is always canonical. A non-canonical spelling could otherwise
    // evade one or both checks: `./merge-tracker.mjs` is never recognised as
    // the file it names when the safety check runs. The declaration silently
    // protects nothing while the updater overwrites the file — the data loss
    // this feature exists to prevent, reachable from a plausible typo.
    //
    // Rejected rather than normalised, deliberately. Normalising would accept
    // several spellings for one path and leave this file disagreeing with what
    // git reports; refusing keeps one path to one spelling, and says so.
    if (path.includes('\\')) {
      reject(path, 'paths use forward slashes, matching how git reports them');
    }
    // A single trailing slash is the documented directory-prefix form, so it is
    // dropped before the segment check rather than read as an empty segment.
    const segments = (path.endsWith('/') ? path.slice(0, -1) : path).split('/');
    if (segments.includes('')) {
      reject(path, 'paths must not contain an empty segment (a repeated separator)');
    }
    if (segments.includes('.')) {
      reject(path, 'paths must be written plainly, with no "." segment (use "merge-tracker.mjs", not "./merge-tracker.mjs")');
    }
    const pathSegments = manifestPathSegments(path);
    // A declaration from an older install may repeat a built-in USER_PATHS
    // directory (for example `documents/`). It became a SYSTEM_PATHS collision
    // only when that directory gained a tracked scaffold. The built-in path
    // already protects the declaration's complete scope, so ignore the
    // redundant line rather than making apply()/rollback fail on upgrade.
    const alreadyProtected = USER_PATHS.some((userPath) =>
      userPathCoversDeclaration(userPath, path),
    );
    if (alreadyProtected) continue;

    const collision = SYSTEM_PATHS.find((sys) => {
      const systemSegments = manifestPathSegments(sys);
      const shared = Math.min(pathSegments.length, systemSegments.length);
      return pathSegments.slice(0, shared).every((segment, index) => segment === systemSegments[index]);
    });
    if (collision) {
      reject(
        path,
        `the system layer ships it (SYSTEM_PATHS entry "${collision}"). `
        + 'Remove this line if USER_PATHS already protects it, or narrow it to a fork-owned path upstream does not ship.',
      );
    }
  }
  return declared.filter((path) => !USER_PATHS.some((userPath) =>
    userPathCoversDeclaration(userPath, path),
  ));
}

/** Whether a built-in user path fully covers a local declaration's scope. */
function userPathCoversDeclaration(userPath, declaration) {
  const userSegments = manifestPathSegments(userPath);
  const declaredSegments = manifestPathSegments(declaration);
  if (userPath.endsWith('/')) {
    return userSegments.length <= declaredSegments.length
      && userSegments.every((segment, index) => segment === declaredSegments[index]);
  }
  return userSegments.length === declaredSegments.length
    && userSegments.every((segment, index) => segment === declaredSegments[index]);
}

/**
 * USER_PATHS plus whatever the local declaration file adds. This is what the
 * safety check compares against — the built-in list alone would report a
 * fork's own files as violations.
 * @param {string} [root=ROOT] - Repo root to read from.
 * @returns {string[]} User-layer paths whose user-owned contents are protected.
 */
export function effectiveUserPaths(root = ROOT) {
  return [...USER_PATHS, ...localUserPaths(root)];
}

/** A path folded segment by segment the way manifest screening folds it. */
function foldedPath(path) {
  return path.split('/').map((segment) =>
    segment.normalize('NFC').toLowerCase().toUpperCase().toLowerCase()).join('/');
}

// Local system-file overlays (#4326). A file listed here stays a system file
// and keeps receiving upstream changes, but through a three-way merge with this
// install's edits instead of the checkout's raw overwrite (or, without
// `--force`, instead of being frozen at the local version). Same file shape as
// LOCAL_PATHS_FILE; it lives under the data root with the other config files.
export const SYSTEM_OVERLAY_FILE = 'config/system-overlay.txt';
// Merge ancestors, per file: a commit whose tree holds, for each overlaid
// file, the upstream blob its content last absorbed. A file an update kept at
// its local version keeps its older entry, so the changes it skipped are not
// later read as local reverts. A file with no entry falls back to history.
export const OVERLAY_BASE_REF = 'refs/career-ops/overlay-base';
const OVERLAY_BASE_BACKUP_PREFIX = 'refs/backup-pre-update-overlay-base/';
// The commit an update's core commit made, keyed by its backup; and, for a
// second run of that update, the backup it continues (#3269 retry).
const BACKUP_INSTALLED_PREFIX = 'refs/backup-pre-update-installed/';
const BACKUP_CONTINUES_PREFIX = 'refs/backup-pre-update-continues/';
// Marks an update commit that wrote merged content into these files, so the
// history fallback in overlayBaseBlob() never mistakes it for upstream's blob.
const OVERLAY_MERGED_TRAILER = 'Career-Ops-Overlay-Merged: ';
// rollback()'s commit subject, followed by the backup branch it restored.
const ROLLBACK_COMMIT_SUBJECT = 'chore: rollback system files from ';
// A merge that could not record its bases saves them here for the next run.
const OVERLAY_BASE_RETRY_FILE = 'base-retry.json';
// The base commits are bookkeeping, not the user's work: a fixed identity
// keeps them from depending on, or reading as, the user's git config.
const OVERLAY_COMMIT_IDENTITY = {
  GIT_AUTHOR_NAME: 'career-ops updater',
  GIT_AUTHOR_EMAIL: 'updater@career-ops.invalid',
  GIT_COMMITTER_NAME: 'career-ops updater',
  GIT_COMMITTER_EMAIL: 'updater@career-ops.invalid',
};
const OVERLAY_PENDING_FILE = 'pending.json';
const BLOB_ID_RE = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

/**
 * Read + validate SYSTEM_OVERLAY_FILE. Each entry must be one file the system
 * layer ships: a directory would make every file under it an extension point
 * (a non-goal of #4326), and a user-layer path never needs merging.
 *
 * @param {string} [root=ROOT] - Checkout the listed files belong to.
 * @param {string[]} [systemPaths=SYSTEM_PATHS] - Manifest the entries must fall under.
 * @param {string} [dataRoot=root] - Data root holding the declaration (the
 *   checkout unless CAREER_OPS_ROOT or a marker file moves the user layer).
 * @param {(path: string) => boolean} [shipped] - Whether a release ever
 *   shipped the file as a file. apply() checks the installed and target
 *   trees, so a file upstream has since removed still passes; a name that was
 *   only ever a directory, or a file under a shipped prefix that no release
 *   had, is refused.
 * @returns {string[]} Overlaid files. Empty when the file is absent.
 */
export function localOverlayPaths(root = ROOT, systemPaths = SYSTEM_PATHS, dataRoot = root, shipped = null) {
  const file = join(dataRoot, SYSTEM_OVERLAY_FILE);
  if (!existsSync(file)) return [];
  const declared = parseLocalPaths(readFileSync(file, 'utf-8'));
  const userPaths = effectiveUserPaths(root);
  for (const path of declared) {
    let reason = path.endsWith('/')
      ? 'list files one per line, not directories'
      : unsafeManifestPathReason(path, userPaths);
    if (!reason && !systemPaths.some((entry) => pathMatchesManifest(path, entry))) {
      reason = 'it is not a system file, so updates never touch it and there is nothing to merge';
    }
    if (!reason) {
      const absolute = join(root, ...path.split('/'));
      if (systemPaths.includes(`${path}/`) || (existsSync(absolute) && statSync(absolute).isDirectory())) {
        reason = 'it is a directory; list files one per line';
      } else if (shipped && !shipped(path)) {
        reason = 'neither the installed version nor the update ships it as a file, so there is nothing to merge with';
      }
    }
    if (reason) throw new Error(`${SYSTEM_OVERLAY_FILE}: refusing "${path}" — ${reason}`);
  }
  return declared;
}

/** The ref that pairs an updater backup branch with the overlay base it replaced. */
export function overlayBaseRefForBackup(backupBranch) {
  return `${OVERLAY_BASE_BACKUP_PREFIX}${backupBranch}`;
}

/**
 * Where the updater keeps overlay copies, conflict files and the pending
 * resolutions: inside the git directory, which holds no user-layer file, so
 * none of these writes can replace one. Copies go in one directory per run,
 * named after its backup branch, which the re-exec'd child shares.
 *
 * @param {string} [root=ROOT]
 * @returns {string} Absolute directory (not created here).
 */
export function overlayArtifactRoot(root = ROOT) {
  return join(gitIn(root, 'rev-parse', '--absolute-git-dir'), 'career-ops', 'overlay');
}

/**
 * Save one overlay artifact under `dir`, at the file's own relative path.
 * Exclusive creation: an existing file is never replaced.
 *
 * @param {string} dir - A run directory under overlayArtifactRoot().
 * @param {string} file - Repo-relative path the artifact belongs to.
 * @param {{from?: string, content?: Buffer|string, suffix?: string}} what -
 *   copy `from`, or write `content`; `suffix` is appended to the name.
 * @returns {string} The absolute path written.
 */
export function saveOverlayArtifact(dir, file, { from, content, suffix = '' }) {
  const dest = join(dir, ...`${file}${suffix}`.split('/'));
  mkdirSync(dirname(dest), { recursive: true });
  if (content !== undefined) writeFileSync(dest, content, { flag: 'wx' });
  else copyFileSync(from, dest, fsConstants.COPYFILE_EXCL);
  return dest;
}

/**
 * Conflicts the user was asked to resolve, by file: the local blob at the
 * time, the upstream blob it conflicted with, and the conflict file (`merge`).
 * Once the user resolves that file, a later run merges the resolution against
 * that upstream blob, which it already contains, instead of conflicting again.
 *
 * @param {string} artifactRoot - overlayArtifactRoot().
 * @returns {Record<string, {local: string, upstream: string, merge?: string}>}
 */
export function readOverlayPending(artifactRoot) {
  try {
    const parsed = JSON.parse(readFileSync(join(artifactRoot, OVERLAY_PENDING_FILE), 'utf-8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** Replace the pending resolutions; an empty map removes the file. */
export function writeOverlayPending(artifactRoot, pending) {
  const path = join(artifactRoot, OVERLAY_PENDING_FILE);
  if (Object.keys(pending).length === 0) {
    rmSync(path, { force: true });
    return;
  }
  mkdirSync(artifactRoot, { recursive: true });
  writeFileSync(path, `${JSON.stringify(pending, null, 2)}\n`);
}

/**
 * The commit an install started from, for the question "did this install
 * change the file": the commit it shares with upstream, or, when the two
 * histories share nothing at all (a fresh `git init` copy, a shallow clone),
 * the install's own first commit. `baseline` is null when neither can be read;
 * `mergeBase` is null whenever the histories share nothing.
 * @returns {{mergeBase: string|null, baseline: string|null}}
 */
function installBaseline(upstreamRef, runGit) {
  let mergeBase = null;
  try {
    mergeBase = runGit('merge-base', 'HEAD', upstreamRef) || null;
  } catch {
    mergeBase = null;
  }
  if (mergeBase) return { mergeBase, baseline: mergeBase };
  try {
    const first = runGit('rev-list', '--max-parents=0', 'HEAD')
      .split('\n').map((l) => l.trim()).filter(Boolean)[0] || null;
    return { mergeBase, baseline: first };
  } catch {
    return { mergeBase, baseline: null };
  }
}

/**
 * The merge ancestor of an overlaid file: the upstream blob its content last
 * absorbed, before the install's own edits.
 *
 * OVERLAY_BASE_REF's entry for the file answers that once an update has
 * recorded one. Without an entry (the first update that knows about overlays,
 * a file listed since, or a rollback past them), the attribution
 * locallyModifiedSystemFiles() relies on: the last update commit that changed
 * the file installed upstream's blob, unless it is one that merged an overlay
 * into it. Failing that, the commit the install shares with upstream; an
 * install that shares none has no ancestor.
 *
 * @param {string} file - Repo-relative path.
 * @param {string} upstreamRef - The pinned target commit.
 * @param {{git?: Function}} [ctx] - Injectable git runner, for tests.
 * @returns {string|null} Blob id, or null when no ancestor has the file.
 */
export function overlayBaseBlob(file, upstreamRef, ctx = {}) {
  const runGit = ctx.git || git;
  const blobAt = (rev) => {
    try {
      return runGit('rev-parse', '--verify', '--quiet', `${rev}:${file}`) || null;
    } catch {
      return null;
    }
  };
  blobAt.commit = (ref) => {
    try {
      return runGit('rev-parse', '--verify', '--quiet', `${ref}^{commit}`) || null;
    } catch {
      return null;
    }
  };
  const recorded = blobAt(OVERLAY_BASE_REF);
  if (recorded) return recorded;
  try {
    // A rollback commit put the file back as it was on its backup branch, so
    // the update it undid is no ancestor of what is on disk: the walk goes on
    // from that branch, past it. With the branch gone, the starting point is
    // the only safe answer.
    let rev = 'HEAD';
    for (let hops = 0; rev && hops < 32; hops++) {
      const log = runGit(
        'log', '--format=%x1e%H%n%B', '--grep=^chore: auto-update system files',
        `--grep=^${ROLLBACK_COMMIT_SUBJECT}`, rev, '--', file,
      );
      let next = null;
      for (const entry of log.split('\x1e').slice(1)) {
        const [commit, subject = '', ...body] = entry.trim().split('\n');
        if (subject.startsWith(ROLLBACK_COMMIT_SUBJECT)) {
          const branch = subject.slice(ROLLBACK_COMMIT_SUBJECT.length).trim();
          next = BACKUP_BRANCH_RE.test(branch) ? blobAt.commit(`refs/heads/${branch}`) : null;
          break;
        }
        const trailer = body.find((line) => line.startsWith(OVERLAY_MERGED_TRAILER));
        let merged = [];
        try {
          merged = trailer ? JSON.parse(trailer.slice(OVERLAY_MERGED_TRAILER.length)) : [];
        } catch {
          continue; // An unreadable trailer cannot vouch for upstream's blob.
        }
        if (!merged.includes(file)) return blobAt(commit.trim());
      }
      rev = next;
    }
  } catch {
    // Unreadable history: fall back to the starting point.
  }
  // Only a commit shared with upstream. With unrelated histories, the
  // install's own first commit may already hold the customization, which
  // would then read as "no local edit" and be checked out over: with no
  // ancestor, the file is kept instead.
  const { mergeBase } = installBaseline(upstreamRef, runGit);
  return mergeBase ? blobAt(mergeBase) : null;
}

/**
 * Whether text still carries any line of a diff3 conflict block. Each marker
 * counts on its own: a resolution that removed only some of them is still
 * unresolved. `=======` counts only as a whole line, as merge-file writes it.
 */
function hasConflictMarkers(text) {
  return /^(?:<{7}|\|{7}|>{7})(?: |\r?$)|^={7}\r?$/m.test(text);
}

/**
 * What a checkout of `content` (git's stored form, LF for text) writes at
 * `file` under the attributes in force now, so a path a checkout gives CRLF
 * (`eol=crlf`, `core.autocrlf=true`) keeps CRLF on disk.
 *
 * @param {string} file - Repo-relative path whose attributes apply.
 * @param {Buffer|string} content
 * @param {{root?: string}} [ctx]
 * @returns {Buffer}
 */
export function overlayCheckoutForm(file, content, ctx = {}) {
  const root = ctx.root || ROOT;
  const id = execFileSync('git', ['hash-object', '-w', '--no-filters', '--stdin'], {
    cwd: root, input: content, encoding: 'utf-8', timeout: gitTimeoutMs(['hash-object']),
  }).trim();
  return execFileSync('git', ['cat-file', '--filters', `--path=${file}`, id], {
    cwd: root, timeout: gitTimeoutMs(['cat-file']), maxBuffer: 256 * 1024 * 1024,
  });
}

/**
 * The conflict file a pending entry names, once the user has resolved it: a
 * regular file with no conflict markers left. Null while it is unresolved or
 * gone, so the conflict is reported again.
 *
 * @param {{merge?: string}} pending - A readOverlayPending() entry.
 * @returns {string|null}
 */
function resolvedOverlayMerge(pending) {
  if (typeof pending?.merge !== 'string' || pending.merge === '') return null;
  try {
    if (!lstatSync(pending.merge).isFile()) return null;
    return hasConflictMarkers(readFileSync(pending.merge, 'utf-8')) ? null : pending.merge;
  } catch {
    return null;
  }
}

/**
 * Write merged text over an overlaid file after the checkout, never through a
 * link: the path must still be a regular file under no symlinked directory.
 * The bytes go to a sibling first and replace the file by rename, which keeps
 * its mode and never follows the destination.
 *
 * @param {string} file - Repo-relative path.
 * @param {Buffer|string} content
 * @param {{root?: string, rename?: Function}} [ctx] - `rename` replaces the
 *   file (renameSyncWithRetry in apply(), for Windows sharing contention).
 */
export function writeOverlayFile(file, content, ctx = {}) {
  const root = ctx.root || ROOT;
  const linked = symlinkedAncestor(file, root);
  if (linked) throw new Error(`${linked} is a symlink; not writing ${file} through it`);
  const destination = join(root, ...file.split('/'));
  const stat = lstatSync(destination);
  if (!stat.isFile()) throw new Error(`${file} is not a regular file after the checkout; not writing to it`);
  const temp = `${destination}.career-ops-merge-${process.pid}`;
  try {
    writeFileSync(temp, content, { flag: 'wx' });
    chmodSync(temp, stat.mode & 0o777);
    // apply() passes renameSyncWithRetry (#3046), which it lazy-imports.
    (ctx.rename || renameSync)(temp, destination);
  } catch (err) {
    rmSync(temp, { force: true });
    throw err;
  }
}

/**
 * Three-way merge each overlaid file with the target's version (#4326).
 *
 * It runs before the checkout and writes nothing in the worktree, so a
 * conflict can stop the update while every file is still as the user left it.
 * The local side is the worktree file as git would store it (`hash-object
 * --path` applies the same line-ending conversion a commit would), so
 * uncommitted edits count and a CRLF checkout does not conflict on every line.
 *
 * Results, per file (each carries `base`, the ancestor used, when known):
 *   - `none`: nothing to merge (no local edit, or the file is gone locally).
 *     The ordinary update path handles it.
 *   - `changed`: with `planOnly` (`--force`), a local edit no merge was run for.
 *   - `merged`: `content` is the clean merge in git's stored form, to convert
 *     (overlayCheckoutForm) and write after the checkout.
 *   - `conflict`: `content` carries diff3 conflict markers, and `worktree` is
 *     the file's own blob (`local` is the merge input, which an accepted
 *     resolution replaces); without `content`, the file still holds the
 *     markers of an earlier conflict (`reason`).
 *   - `kept`: no merge is possible (`reason`); the caller treats the file like
 *     any other local edit, so it is kept unless `--force` is given.
 *
 * @param {string[]} files - localOverlayPaths() entries in this update.
 * @param {string} targetRef - The pinned target commit.
 * @param {{root?: string, localSources?: Map<string, string>,
 *   pending?: Record<string, {local: string, upstream: string, merge?: string}>,
 *   planOnly?: boolean, retired?: Set<string>}} [ctx] -
 *   `root` is a test seam. `localSources` maps a file to the path holding this
 *   install's version when the worktree no longer does (the self-bootstrap
 *   checkout replaced it). `pending` is readOverlayPending(). `planOnly` skips
 *   running merges. `retired` lists files the update no longer manages: an
 *   edited one is kept, never merged, since nothing would stage the result.
 * @returns {{file: string, status: string, base?: string|null, local?: string,
 *   upstream?: string, worktree?: string, content?: Buffer, conflicts?: number,
 *   reason?: string}[]}
 */
export function mergeSystemOverlays(files, targetRef, ctx = {}) {
  const root = ctx.root || ROOT;
  const runGit = (...args) => gitIn(root, ...args);
  const blob = (id) => execFileSync('git', ['cat-file', 'blob', id], {
    cwd: root, timeout: gitTimeoutMs(['cat-file']), maxBuffer: 256 * 1024 * 1024,
  });
  const readable = (id) => {
    try {
      runGit('cat-file', '-e', `${id}^{blob}`);
      return true;
    } catch {
      return false;
    }
  };
  const scratch = mkdtempSync(join(tmpdir(), 'career-ops-overlay-'));
  try {
    return files.map((file) => {
      const source = ctx.localSources?.get(file) || join(root, ...file.split('/'));
      let base = overlayBaseBlob(file, targetRef, { git: runGit });
      let sourceStat = null;
      try {
        sourceStat = lstatSync(source);
      } catch (err) {
        if (err?.code !== 'ENOENT') throw err;
      }
      if (!sourceStat) return { file, status: 'none', base };
      // Merged text is only ever written to a regular file: a link would send
      // the write to whatever it points at.
      if (!sourceStat.isFile()) return { file, status: 'kept', base, reason: 'it is not a regular file' };
      let local = runGit('hash-object', '-w', `--path=${file}`, '--', source);
      // What the file holds now. `local` becomes the resolution when one is
      // accepted; a new conflict records this one, so the next run still
      // accepts the file as the user left it.
      const worktree = local;
      const pending = ctx.pending?.[file];
      if (pending) {
        if (hasConflictMarkers(readFileSync(source, 'utf-8'))) {
          return { file, status: 'conflict', base, local, reason: 'it still holds the conflict markers of the last update' };
        }
        // A resolution counts only when the user resolved the conflict file
        // the last run wrote: an edit to the file itself says nothing about the
        // conflicting lines. Once accepted, it already holds that upstream
        // version, so it is merged against it, not the older ancestor.
        const resolution = resolvedOverlayMerge(pending);
        if (resolution && BLOB_ID_RE.test(String(pending.upstream)) && readable(pending.upstream)) {
          const resolved = runGit('hash-object', '-w', `--path=${file}`, '--', resolution);
          if (local !== pending.local && local !== resolved) {
            return {
              file, status: 'conflict', base, local,
              reason: `it changed since the conflict, and your resolution in ${resolution} does not have those changes: `
                + 'add them there, or undo them in the file',
            };
          }
          local = resolved;
          base = pending.upstream;
        }
      }
      if (!base) return { file, status: 'kept', base, reason: 'no earlier upstream version to merge against' };
      if (local === base) return { file, status: 'none', base };
      if (ctx.retired?.has(file)) {
        return { file, status: 'kept', base, local, reason: 'upstream no longer ships it as a system file' };
      }
      let upstream = null;
      let upstreamMode = null;
      try {
        // The parent tree's own listing, matched by name: ls-tree reads path
        // arguments as patterns.
        const slash = file.lastIndexOf('/');
        const name = file.slice(slash + 1);
        for (const entry of runGit('ls-tree', '-z', `${targetRef}:${slash === -1 ? '' : file.slice(0, slash)}`).split('\0')) {
          const tab = entry.indexOf('\t');
          const [mode, type, id] = entry.slice(0, tab).split(' ');
          if (tab !== -1 && type === 'blob' && entry.slice(tab + 1) === name) [upstream, upstreamMode] = [id, mode];
        }
      } catch {
        upstream = null;
      }
      if (!upstream) return { file, status: 'kept', base, local, reason: 'upstream no longer ships it' };
      if (upstreamMode !== '100644' && upstreamMode !== '100755') {
        return { file, status: 'kept', base, local, reason: 'upstream ships it as a symbolic link, not a regular file' };
      }
      if (ctx.planOnly) return { file, status: 'changed', base, local, upstream };

      const sides = ['local', 'base', 'upstream'].map((name) => join(scratch, name));
      [local, base, upstream].forEach((id, i) => writeFileSync(sides[i], blob(id)));
      const args = [
        'merge-file', '-p', '--diff3',
        '-L', 'yours', '-L', 'previous upstream', '-L', 'new upstream', ...sides,
      ];
      const result = spawnSync('git', args, {
        cwd: root, timeout: gitTimeoutMs(args), maxBuffer: 256 * 1024 * 1024,
      });
      if (result.error) throw result.error;
      // merge-file exits with the number of conflicts (at most 127), or a
      // negative value on error, which a binary file produces.
      const sideIds = { base, local, upstream };
      // A clean merge stays in git's stored form: the checkout may install new
      // attributes for the file, so it is converted when written, after it
      // (overlayCheckoutForm). A conflict is written now, for the user.
      if (result.status === 0) return { file, status: 'merged', ...sideIds, content: result.stdout };
      if (result.status > 0 && result.status < 128) {
        return {
          file, status: 'conflict', ...sideIds, worktree, content: overlayCheckoutForm(file, result.stdout, { root }), conflicts: result.status,
        };
      }
      return { file, status: 'kept', ...sideIds, reason: `git merge-file could not merge it (${String(result.stderr).trim() || `exit ${result.status}`})` };
    });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * Which local copy holds an overlaid updater file's local version, once the
 * self-bootstrap checkout has replaced the worktree file with the target's.
 *
 * A parent that knows about overlays lists the files it saved (`handoff`, the
 * CAREER_OPS_UPDATE_OVERLAY_SOURCES value) into the run directory. A parent
 * from before overlays passes nothing, but it saved a locally edited updater
 * file to `<file>.bak` (#2337) before its checkout. That copy is used only when
 * this run wrote it: no older than the run's backup branch, with the worktree
 * now holding the target's version. An older `.bak` is never merged.
 *
 * That parent goes on with its checkout even when the `.bak` copy fails. A
 * file it replaced that way, holding a committed customization (HEAD's blob
 * is neither the target's nor the merge base), is reported in `lost`: merging
 * the checkout would silently drop the customization, so the caller stops.
 *
 * @param {string[]} files - Overlaid files.
 * @param {{handoff?: string, runDir: string, backupBranch: string,
 *   targetRef: string, root?: string}} ctx
 * @returns {{sources: Map<string, string>, lost: string[]}} `sources`: file →
 *   absolute path of its local version.
 */
export function bootstrapOverlaySources(files, ctx) {
  const root = ctx.root || ROOT;
  const sources = new Map();
  const lost = [];
  if (ctx.handoff !== undefined) {
    let listed = [];
    try {
      listed = JSON.parse(ctx.handoff);
    } catch {
      listed = [];
    }
    for (const file of files) {
      if (Array.isArray(listed) && listed.includes(file)) sources.set(file, join(ctx.runDir, ...file.split('/')));
    }
    return { sources, lost };
  }
  const since = backupTimestamp(ctx.backupBranch);
  const runGit = (...args) => gitIn(root, ...args);
  const blobAt = (rev, file) => {
    try {
      return runGit('rev-parse', '--verify', '--quiet', `${rev}:${file}`) || null;
    } catch {
      return null;
    }
  };
  for (const file of files) {
    const absolute = join(root, ...file.split('/'));
    const target = blobAt(ctx.targetRef, file);
    if (!target || !existsSync(absolute)) continue;
    if (runGit('hash-object', `--path=${file}`, '--', absolute) !== target) continue;
    const bak = join(root, ...`${file}.bak`.split('/'));
    // The branch name keeps whole seconds, so `since` is at or before the
    // moment the branch, and then the copy, were written.
    if (since && existsSync(bak) && statSync(bak).mtimeMs >= since) {
      sources.set(file, bak);
      continue;
    }
    const head = blobAt('HEAD', file);
    if (head && head !== target && head !== overlayBaseBlob(file, ctx.targetRef, { git: runGit })) lost.push(file);
  }
  return { sources, lost };
}

/**
 * The merge bases the next update should use: the target's blob for each
 * overlaid file that received it, and the previous base for one this update
 * kept at its local version.
 *
 * @param {{file: string, base?: string|null}[]} results - mergeSystemOverlays().
 * @param {Set<string>} preserved - Files the update kept out of its checkout.
 * @param {string} targetRef - The commit installed.
 * @param {{git?: Function}} [ctx]
 * @returns {Map<string, string>} file → blob id.
 */
export function nextOverlayBase(results, preserved, targetRef, ctx = {}) {
  const runGit = ctx.git || git;
  const next = new Map();
  for (const { file, base } of results) {
    let blob = null;
    if (preserved.has(file)) {
      blob = base || null;
    } else {
      try {
        blob = runGit('rev-parse', '--verify', '--quiet', `${targetRef}:${file}`) || null;
      } catch {
        blob = null;
      }
    }
    if (blob) next.set(file, blob);
  }
  return next;
}

/** A commit whose tree holds exactly `entries` (file → blob id). */
function overlayBaseCommit(entries, root) {
  const scratch = mkdtempSync(join(tmpdir(), 'career-ops-overlay-index-'));
  try {
    const env = { ...process.env, ...OVERLAY_COMMIT_IDENTITY, GIT_INDEX_FILE: join(scratch, 'index') };
    const run = (args, input) => execFileSync('git', args, {
      cwd: root, env, encoding: 'utf-8', input, timeout: gitTimeoutMs(args),
    }).trim();
    run(['read-tree', '--empty']);
    const records = [...entries]
      .filter(([, blob]) => BLOB_ID_RE.test(blob))
      .map(([file, blob]) => `100644 ${blob}\t${file}\0`).join('');
    if (records) run(['update-index', '--add', '-z', '--index-info'], records);
    return run(['commit-tree', run(['write-tree']), '-m', 'career-ops overlay merge bases']);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * Record the merge bases for the next update (nextOverlayBase()), after a
 * successful one.
 *
 * @param {Map<string, string>} entries - file → blob id.
 * @param {{root?: string}} [ctx]
 * @returns {string} The commit OVERLAY_BASE_REF now names.
 */
export function writeOverlayBase(entries, ctx = {}) {
  const root = ctx.root || ROOT;
  const commit = overlayBaseCommit(entries, root);
  gitIn(root, 'update-ref', OVERLAY_BASE_REF, commit);
  return commit;
}

/**
 * writeOverlayBase() after an update committed, made retryable: the entries
 * are saved under the artifact root first and removed once the ref holds
 * them. If the ref write fails, the next update writes them before it merges
 * anything (settleOverlayBase()); merging against the older bases would read
 * this update's upstream changes as local edits.
 *
 * @param {Map<string, string>} entries - file → blob id.
 * @param {{root?: string}} [ctx]
 * @returns {{saved: boolean, error?: Error}} `error` when the ref was not
 *   written; `saved` whether a later run can retry it.
 */
export function recordOverlayBase(entries, ctx = {}) {
  const root = ctx.root || ROOT;
  let retryFile = null;
  try {
    const artifacts = overlayArtifactRoot(root);
    mkdirSync(artifacts, { recursive: true });
    retryFile = join(artifacts, OVERLAY_BASE_RETRY_FILE);
    writeFileSync(retryFile, `${JSON.stringify(Object.fromEntries(entries), null, 2)}\n`);
  } catch {
    retryFile = null;
  }
  try {
    writeOverlayBase(entries, { root });
  } catch (error) {
    return { saved: retryFile !== null, error };
  }
  if (retryFile) rmSync(retryFile, { force: true });
  return { saved: retryFile !== null };
}

/**
 * Write the bases an earlier update saved but could not record. Throws when
 * that still fails: apply() then stops before it pairs its backup with stale
 * bases, and rollback reports the merge base as not restored.
 *
 * @param {{root?: string, hint?: string}} [ctx] - `hint` ends the error message.
 * @returns {boolean} Whether a saved set was written.
 */
export function settleOverlayBase(ctx = {}) {
  const root = ctx.root || ROOT;
  const retryFile = join(overlayArtifactRoot(root), OVERLAY_BASE_RETRY_FILE);
  if (!existsSync(retryFile)) return false;
  try {
    const saved = JSON.parse(readFileSync(retryFile, 'utf-8'));
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw new Error('not a file → blob map');
    writeOverlayBase(new Map(Object.entries(saved)), { root });
  } catch (err) {
    throw new Error(
      `The last update could not record ${OVERLAY_BASE_REF}, and writing it now failed too (${err.message}). `
      + `${ctx.hint ? `${ctx.hint} ` : ''}The bases it needs are in ${retryFile}.`,
    );
  }
  rmSync(retryFile, { force: true });
  return true;
}

/**
 * Pair this run's backup branch with the overlay base in force before it, so
 * rollback can put that one back. Written as soon as the backup is paired
 * with its target, before anything can make rollback select it. "No base yet"
 * is recorded too, as an empty tree, so rollback never has to guess.
 *
 * @param {string} backupBranch
 * @param {{root?: string}} [ctx]
 */
export function pairOverlayBase(backupBranch, ctx = {}) {
  const root = ctx.root || ROOT;
  const runGit = ctx.git || ((...args) => gitIn(root, ...args));
  // An error (a timeout, a locked repository) is not "no base": it throws,
  // stopping the update before checkout, instead of pairing an empty
  // ancestor that rollback would then restore over the real one.
  const current = overlayRefTarget(OVERLAY_BASE_REF, runGit);
  runGit('update-ref', overlayBaseRefForBackup(backupBranch), current || overlayBaseCommit(new Map(), root));
}

/**
 * The object `ref` names, or null only when for-each-ref confirms it is
 * absent. Lookup errors propagate.
 */
function overlayRefTarget(ref, runGit) {
  for (const line of runGit('for-each-ref', '--format=%(objectname) %(refname)', ref).split('\n')) {
    const [object, name] = line.trim().split(' ');
    if (name === ref) return object;
  }
  return null;
}

/**
 * Put back the overlay base paired with the backup rollback restored. A
 * backup with no pair predates overlays, so no base existed then: the ref is
 * deleted, but only once the lookup confirms the pair is absent: a lookup or
 * write that fails throws, so rollback can say so (and be retried) instead of
 * reporting a clean finish over the wrong ancestor.
 *
 * A file rollback could not restore still holds the update's content, so it
 * keeps its current base (`keep`): its base must match what is on disk.
 *
 * @param {string} backupBranch - The backup branch rollback restored.
 * @param {{git?: Function, root?: string, keep?: string[]}} [ctx] - `git` and
 *   `root` are test seams; `keep` lists files rollback left as they were.
 * @returns {string|null} The commit OVERLAY_BASE_REF now names, or null when removed.
 */
export function restoreOverlayBase(backupBranch, ctx = {}) {
  const runGit = ctx.git || git;
  const lookup = (ref) => overlayRefTarget(ref, runGit);
  let restored = lookup(overlayBaseRefForBackup(backupBranch));
  const keep = (ctx.keep || []).filter(Boolean);
  if (keep.length > 0) {
    const entriesOf = (commit) => new Map(commit
      ? runGit('ls-tree', '-r', '-z', commit).split('\0').filter(Boolean).map((line) => {
        const tab = line.indexOf('\t');
        return [line.slice(tab + 1), line.slice(0, tab).split(' ')[2]];
      })
      : []);
    const current = entriesOf(lookup(OVERLAY_BASE_REF));
    const next = entriesOf(restored);
    for (const file of keep) {
      if (current.has(file)) next.set(file, current.get(file));
      else next.delete(file);
    }
    restored = overlayBaseCommit(next, ctx.root || ROOT);
  }
  if (restored) {
    runGit('update-ref', OVERLAY_BASE_REF, restored);
    return restored;
  }
  runGit('update-ref', '-d', OVERLAY_BASE_REF);
  return null;
}

/**
 * Remove overlay run directories whose backup branch is gone, the way
 * pruneStaleTargetRefs() removes their paired refs.
 *
 * @param {{root?: string, git?: Function}} [ctx]
 * @returns {string[]} Run directories removed (their backup branch names).
 */
export function pruneOverlayRuns(ctx = {}) {
  const root = ctx.root || ROOT;
  const runGit = ctx.git || ((...args) => gitIn(root, ...args));
  const dir = overlayArtifactRoot(root);
  if (!existsSync(dir)) return [];
  const branches = new Set(
    runGit('for-each-ref', '--format=%(refname:short)', 'refs/heads/backup-pre-update-*')
      .split('\n').filter(Boolean),
  );
  const pruned = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !BACKUP_BRANCH_RE.test(entry.name) || branches.has(entry.name)) continue;
    rmSync(join(dir, entry.name), { recursive: true, force: true });
    pruned.push(entry.name);
  }
  return pruned;
}

/**
 * Put each overlay's saved local version back over the worktree file, after a
 * failed update restored system paths from HEAD: an uncommitted overlay edit
 * is in no commit, only in its saved copy (#4326).
 *
 * @param {{file: string, copy?: string}[]} overlays - Planned merges with their copies.
 * @param {{root?: string}} [ctx]
 * @returns {string[]} Files that could not be put back.
 */
export function restoreOverlayCopies(overlays, ctx = {}) {
  const root = ctx.root || ROOT;
  const failed = [];
  for (const { file, copy } of overlays) {
    if (!copy) continue;
    try {
      // As restoreBytesWithoutFollowingLinks(): a link the checkout left at the
      // path is replaced, and a symlinked parent is refused.
      const linked = symlinkedAncestor(file, root);
      if (linked) throw new Error(`${linked} is a symlink; not writing through it`);
      const destination = join(root, ...file.split('/'));
      try {
        if (lstatSync(destination).isSymbolicLink()) unlinkSync(destination);
      } catch (err) {
        if (err?.code !== 'ENOENT') throw err;
      }
      copyFileSync(copy, destination);
      console.error(`Put back your local version of ${file} (the copy in ${copy} stays).`);
    } catch (err) {
      failed.push(file);
      console.error(`Could not put back your local version of ${file} (${err.message}); it is in ${copy}.`);
    }
  }
  return failed;
}

// Names the commit a core update installed (coreUpdateCommitParent reads it
// back). In the body, so a commit-message hook that rewrites the subject keeps it.
const UPDATE_TARGET_TRAILER = 'Career-Ops-Update-Target: ';

/** The update commit message, naming any file it merged an overlay into and the commit it installed. */
export function updateCommitMessage(version, overlayMerged = [], targetCommit = '') {
  const trailers = [
    ...(overlayMerged.length > 0 ? [`${OVERLAY_MERGED_TRAILER}${JSON.stringify([...overlayMerged].sort())}`] : []),
    ...(targetCommit ? [`${UPDATE_TARGET_TRAILER}${targetCommit}`] : []),
  ];
  const subject = `chore: auto-update system files to v${version}`;
  return trailers.length > 0 ? `${subject}\n\n${trailers.join('\n')}` : subject;
}

function manifestPathSegments(path) {
  const withoutTrailingSlash = path.endsWith('/') ? path.slice(0, -1) : path;
  return withoutTrailingSlash.split('/').map((segment) =>
    // Uppercasing after the first lowercase expansion approximates Unicode case
    // folding where JavaScript has no caseFold(): ß → ss, final sigma → σ,
    // and the long s → s. Extra aliases reject declarations/manifest paths
    // conservatively, which is safe on case-sensitive filesystems too.
    segment.normalize('NFC').toLowerCase().toUpperCase().toLowerCase(),
  );
}

function unsafeManifestPathReason(path, userPaths) {
  if (typeof path !== 'string' || path.length === 0) return 'it is not a non-empty string';
  if (path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\')) {
    return 'absolute, drive-qualified, and UNC paths are forbidden';
  }
  if (path.startsWith('./')) return 'leading "./" aliases are forbidden';
  if (path.includes('\\')) return 'backslashes are forbidden';
  if (path.includes('//')) return 'repeated separators and multiple trailing slashes are forbidden';
  if (/[\u0000-\u001f\u007f-\u009f]/u.test(path)) return 'control characters are forbidden';
  if (/[:*?\[\]]/u.test(path)) return 'git pathspec magic is forbidden';

  const segments = manifestPathSegments(path);
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return 'empty, ".", and ".." path segments are forbidden';
  }
  if (segments.some((segment) => segment === '.git')) return 'the git metadata directory is forbidden';

  // The system-owned scaffolds are exceptions only in their exact byte
  // spelling. Testing this before the protected-boundary comparison allows the
  // documented files while ensuring no alias, parent, or child inherits it.
  if (MANIFEST_USER_PATH_OVERLAPS.includes(path)) return null;

  for (const userPath of userPaths) {
    if (typeof userPath !== 'string' || userPath.length === 0) continue;
    const protectedSegments = manifestPathSegments(userPath);
    const common = Math.min(segments.length, protectedSegments.length);
    let prefix = true;
    for (let i = 0; i < common; i++) {
      if (segments[i] !== protectedSegments[i]) {
        prefix = false;
        break;
      }
    }
    if (prefix) {
      return `it overlaps protected user path "${userPath}"`;
    }
  }
  return null;
}

/**
 * Whether a manifest entry is canonical and cannot address user data.
 * Comparisons against protected paths are segment-based, NFC-normalized, and
 * case-folded so filesystem aliases fail closed on macOS and Windows.
 *
 * Trust model:
 * A self-updater that re-execs the fetched update-system.mjs trusts upstream,
 * and no guard changes that. The manifest guards defend against a mis-authored
 * or corrupted manifest and against user-layer paths ever entering the write
 * set, not against an adversarial release. .env is protected as user-owned in
 * practice even though only .env.example is shipped in SYSTEM_PATHS.
 */
export function isSafeManifestPath(path, userPaths = USER_PATHS) {
  return unsafeManifestPathReason(path, userPaths) === null;
}

function filterSafeManifestPaths(paths, userPaths, onRejected = () => {}) {
  const safe = [];
  const seen = new Set();
  for (const path of Array.isArray(paths) ? paths : []) {
    const reason = unsafeManifestPathReason(path, userPaths);
    if (reason) {
      onRejected(path, reason);
      continue;
    }
    if (!seen.has(path)) {
      seen.add(path);
      safe.push(path);
    }
  }
  return safe;
}

export function assertSafeManifestPaths(paths, userPaths, label) {
  if (!Array.isArray(paths) || paths.length === 0) {
    throw new Error(`${label} is missing or empty; refusing to update`);
  }
  const rejected = [];
  const safe = filterSafeManifestPaths(paths, userPaths, (path, reason) => rejected.push({ path, reason }));
  if (rejected.length > 0) {
    const detail = rejected.map(({ path, reason }) => `${JSON.stringify(path)} (${reason})`).join(', ');
    throw new Error(`${label} contains unsafe manifest path(s): ${detail}`);
  }
  return safe;
}

// Canonical form only: no protected-path comparison. apply() uses this before
// the self-bootstrap checkout, where a malformed spelling would reach git.
function assertCanonicalManifestPaths(paths, label) {
  return assertSafeManifestPaths(paths, [], label);
}

/**
 * Which of the files an update touched belong to the user layer.
 *
 * Pure so the rule can be pinned without driving apply(), which is ROOT-bound
 * and full of side effects.
 *
 * @param {string[]} changedFiles - Paths the update modified.
 * @param {string[]} updatePaths - Paths this update was allowed to write.
 *   An explicit entry here wins over a user-layer prefix match, e.g.
 *   writing-samples/README.md is a system-owned doc inside a user directory.
 * @param {string[]} userPaths - User-layer paths, normally effectiveUserPaths().
 *   A trailing `/` means directory prefix; anything else matches exactly. Bare
 *   `startsWith` over-matched neighbours that merely share a prefix —
 *   `cv.md` claimed `cv.md.bak`, and a declared `run-nightly.ps1` claimed
 *   `run-nightly.ps1.old` — reporting files the user never declared as
 *   violations. The declaration syntax has always said trailing `/` is what
 *   makes an entry a prefix; this makes the matcher agree with it.
 * @returns {string[]} Violating files, each listed once.
 */
export function userLayerViolations(changedFiles, updatePaths, userPaths) {
  const violations = [];
  for (const file of changedFiles) {
    if (updatePaths.includes(file)) continue;
    if (userPaths.some((userPath) => (userPath.endsWith('/') ? file.startsWith(userPath) : file === userPath))) {
      violations.push(file);
    }
  }
  return violations;
}

/**
 * Does the ref ship files BENEATH this path, i.e. is the entry a directory?
 *
 * The manifest's own spelling cannot answer this — `documents` and `documents/`
 * are the same pathspec to git — and the update is about to check this path out
 * of `ref`, so `ref` is the authority on what it actually is.
 *
 * -z and --literal-pathspecs for the reasons expandStagingPaths documents: raw
 * NUL-separated names survive core.quotePath, and no name is reinterpreted as a
 * glob. An unreadable ref answers "not a subtree" rather than throwing — the
 * caller then falls back to the single-file rule, which is the stricter branch.
 *
 * @param {string} path - Manifest entry, without a trailing slash.
 * @param {string} [ref='FETCH_HEAD'] - Tree to interrogate.
 * @returns {boolean} True when at least one file sits strictly under `path`.
 */
function upstreamShipsUnder(path, ref = 'FETCH_HEAD') {
  try {
    const listed = gitQuiet('--literal-pathspecs', 'ls-tree', '-r', '--name-only', '-z', ref, '--', path);
    return listed.split('\0').filter(Boolean).some((file) => file.startsWith(`${path}/`));
  } catch {
    return false;
  }
}

/**
 * Build the local-state probes rejectUserLayerPaths() asks its three questions of.
 *
 * Extracted and exported rather than inlined at the call site for the reason
 * userLayerViolations() gives for being pure: apply() is ROOT-bound and full of
 * side effects, so anything left inside it can only be checked by pattern-matching
 * the source — and a source pattern cannot tell `trackedFiles.has(path)` from
 * `() => true`. Gutting the probes that way disables the whole named-file half of
 * the guard while every structural check still passes, which is precisely what
 * happened before this was pulled out.
 *
 * Takes raw git output rather than parsed collections so the NUL parsing is part
 * of what gets tested: `-z` is what makes a non-ASCII name survive
 * core.quotePath, and both probes key on exact membership and prefix.
 *
 * @param {object} args
 * @param {string} args.trackedOutput - Raw `git ls-files -z` output.
 * @param {string} args.upstreamOutput - Raw `git ls-tree -r --name-only -z <ref>` output.
 * @param {string} [args.root=ROOT] - Checkout the `exists` probe resolves against.
 * @returns {{tracked: Function, exists: Function, claimsSubtree: Function}}
 */
export function manifestProbes({ trackedOutput, upstreamOutput, root = ROOT }) {
  const trackedFiles = new Set(String(trackedOutput).split('\0').filter(Boolean));
  const upstreamFiles = String(upstreamOutput).split('\0').filter(Boolean);
  return {
    tracked: (path) => trackedFiles.has(path),
    exists: (path) => existsSync(join(root, path)),
    claimsSubtree: (path) => {
      if (path.endsWith('/')) return true;
      const prefix = `${path}/`;
      return upstreamFiles.some((file) => file.startsWith(prefix));
    },
  };
}

/**
 * Is this manifest entry a plain, canonical, repo-relative path?
 *
 * Every comparison the guard makes is literal string work on segments, so a path
 * that means the user layer without spelling it that way slips past all of it:
 * `./data/` is not `data/`, yet `git checkout <ref> -- ./data` resolves to the
 * same directory. Backslashes, doubled separators, a leading `/`, and git's own
 * pathspec magic (`:(glob)`, `:!`) do the same in their own ways — and the
 * checkout does not pass --literal-pathspecs, so magic would be honoured.
 *
 * Normalizing instead of refusing would mean reimplementing git's pathspec
 * resolution and staying bug-compatible with it. A manifest entry has no reason
 * to be spelled any way but plainly, so anything else is refused as malformed.
 * Every entry the real manifest ships is canonical, so nothing legitimate is lost.
 *
 * @param {string} path - Raw manifest entry, trailing slash allowed.
 * @returns {boolean} True when the entry is a plain relative path.
 */
function isCanonicalManifestPath(path) {
  if (typeof path !== 'string' || path === '') return false;
  // A NUL never reaches git: child_process rejects the argument with
  // ERR_INVALID_ARG_VALUE first, so apply() would die on an opaque runtime error
  // instead of naming the malformed entry. It is also the delimiter both probes
  // parse their git output on, so such a path could never match anything anyway.
  if (path.includes('\0')) return false;
  // Windows separators and absolute paths.
  if (path.includes('\\') || path.startsWith('/')) return false;
  // Any colon, not just a leading one. It is git pathspec magic at the front
  // (`:(glob)`, `:!`), a drive on Windows whether absolute (`C:/x`) or
  // drive-relative (`C:x`), and an NTFS alternate data stream in the middle
  // (`file.txt:stream`). A colon is not legal in a Windows filename either, and
  // no entry the manifest ships contains one, so the whole character goes.
  if (path.includes(':')) return false;
  // Wildcards are pathspec magic too, without the `:` that announces it, and the
  // checkout cannot defuse them: it builds :(exclude) specs for preserved paths,
  // so --literal-pathspecs would disable the very magic it depends on. A default
  // pathspec wildcard also matches `/`, so `modes/*` claims modes/_profile.md
  // while matching none of the segment comparisons below. Refusing here is the
  // only place this can be stopped.
  if (/[*?[]/.test(path)) return false;
  // One trailing slash is the directory spelling this file uses; anything else
  // empty is a doubled separator.
  const segments = (path.endsWith('/') ? path.slice(0, -1) : path).split('/');
  return !segments.some((segment) => segment === '' || segment === '.' || segment === '..');
}

/**
 * Split a manifest into entries apply() may write and entries it must refuse.
 *
 * A manifest entry naming a user path is a data-loss bug regardless of intent: the
 * per-path `git checkout FETCH_HEAD -- <dir>` writes upstream's files over the user's,
 * and an UNTRACKED user file the install has no history for is invisible to the
 * #2337 local-edit detector, so it gets no .bak and is not preserved. The abort path
 * then deletes it as an addition HEAD lacks, while reporting "your content was NOT
 * overwritten". Refusing the entry up front is what keeps that sequence from starting.
 *
 * Apply this to the MERGED manifest, never to the fetched half alone. apply()
 * self-bootstraps — it checks the fetched update-system.mjs and lib/update-manifest.mjs
 * out and re-execs it — so by the time the merge runs, the local SYSTEM_PATHS IS
 * upstream's list (or empty, under a parent too old to check the manifest out).
 * There is no local half left to trust, and filtering only `remoteSystemPaths`
 * lets the identical entry back in through the "local" one.
 *
 * Comparison is on path SEGMENTS, and a trailing slash carries no meaning here.
 * `git checkout <ref> -- documents` and `-- documents/` name the same tree, so a
 * rule keyed on the slash is bypassed by omitting one character. Two claims are
 * refused however they are spelled: an entry equal to a declared user path, and an
 * entry that is an ANCESTOR of one (`modes` would claim the user's
 * modes/_profile.md; `documents` would claim everything under documents/).
 *
 * An entry INSIDE a user directory splits two ways. A SUBTREE claim is refused
 * outright: its contents are whatever upstream decides, now and in every later
 * release, so it is an open-ended claim over user territory that cannot be
 * adjudicated once. Directory-ness is read from upstream's own tree rather than a
 * trailing slash, for the same reason the slash is ignored above.
 *
 * A single FILE inside a user directory cannot be judged by shape at all:
 * writing-samples/README.md is a system-owned doc that must keep arriving, while
 * interview-prep/story-bank.md is the user's own work. So the test is recoverability
 * rather than intent — refuse only when the entry would land on a file this install
 * does not track. Untracked-and-present is exactly the case the update cannot undo:
 * the #2337 detector is diff-based and never sees such a file, so no .bak is written,
 * `git stash create` captures nothing, and the backup branch holds only committed
 * state. A tracked file is restorable from git, and a path absent locally has nothing
 * to lose — refusing that one would block new upstream files, which is #958.
 *
 * @param {string[]} manifestPaths - The merged manifest apply() is about to write.
 * @param {string[]} userPaths - User-layer paths, normally effectiveUserPaths().
 * @param {object} [probes] - Seams for the three state questions, so the rule stays
 *   unit-testable without a repo. Default to the real checkout and FETCH_HEAD.
 * @param {(path: string) => boolean} [probes.tracked] - Is the path in the index?
 * @param {(path: string) => boolean} [probes.exists] - Is it on disk?
 * @param {(path: string) => boolean} [probes.claimsSubtree] - Does upstream ship files
 *   beneath it, i.e. is this entry a directory rather than a single file?
 * @returns {{kept: string[], refused: string[]}} Entries to check out, and entries to
 *   report and drop. Order within each list follows the input.
 */
export function rejectUserLayerPaths(manifestPaths, userPaths, probes = {}) {
  const tracked = probes.tracked || ((path) => isTracked(path));
  const exists = probes.exists || ((path) => existsSync(join(ROOT, path)));
  // Default to the tree apply() is about to check out. A path that is a directory
  // on disk counts too, so an entry naming a user directory the install already has
  // is refused even when upstream ships nothing under it yet.
  const claimsSubtree = probes.claimsSubtree || ((path) => {
    if (path.endsWith('/')) return true;
    try {
      if (existsSync(join(ROOT, path)) && statSync(join(ROOT, path)).isDirectory()) return true;
    } catch { /* unreadable: fall through to the upstream tree */ }
    return upstreamShipsUnder(path);
  });
  // A trailing slash is a spelling, not a fact about the path — strip it on both
  // sides so `documents` and `documents/` are the same claim.
  const trimSlash = (path) => (path.endsWith('/') ? path.slice(0, -1) : path);
  // Segment-boundary containment: `cv` must not claim `cv.md`, and `cv.md` must
  // not claim `cv.md.bak` (the over-match userLayerViolations documents at :655).
  const isUnder = (child, parent) => child.startsWith(`${parent}/`);
  // Compare case-folded keys, the same normalization userPathCoversDeclaration
  // already applies through manifestPathSegments(): on a case-insensitive
  // filesystem a case variant (.ENV, DATA/cv.md) writes the same inode as the
  // user path it varies, so it must refuse the same way. The probes below keep
  // the raw spelling — tracked/exists/claimsSubtree describe the real tree.
  const foldKey = (path) => manifestPathSegments(path).join('/');
  const declared = userPaths.map(foldKey);

  const kept = [];
  const refused = [];
  for (const path of manifestPaths) {
    // Before any comparison: a non-canonical spelling means the same tree while
    // matching none of the checks below, so it is refused as malformed rather
    // than normalized.
    if (!isCanonicalManifestPath(path)) {
      refused.push(path);
      continue;
    }
    const entry = trimSlash(path);
    const key = foldKey(path);
    // Names a user path, or stands above one and would sweep it up.
    if (declared.some((userPath) => key === userPath || isUnder(userPath, key))) {
      refused.push(path);
      continue;
    }
    // A child of a declaration, matched against EVERY ancestor declaration,
    // slashed or not — never just the first match. A fixed user file (.env,
    // cv.md) has no children — a target spelling one would make git replace
    // the file with a directory at checkout — so the child is refused
    // outright. An overlapping subtree claim listed EARLIER (data/ before
    // data/secrets) must not soften that refusal; only an unbroken chain of
    // subtree claims adjudicates the child below. The segment boundary in
    // isUnder() keeps a sibling like .env.example eligible. A declaration
    // claims a subtree by the trailing-slash spelling, or a directory on disk
    // or upstream.
    const ancestors = declared
      .map((userPath, i) => (isUnder(key, userPath) ? userPaths[i] : null))
      .filter(Boolean);
    if (ancestors.length > 0) {
      const allSubtree = ancestors.every(
        (declaration) => declaration.endsWith('/') || claimsSubtree(declaration),
      );
      if (!allSubtree) {
        refused.push(path);
        continue;
      }
      // A subtree claim inside user territory is open-ended — upstream decides its
      // contents in this release and every later one — so it cannot be adjudicated
      // once and is refused outright.
      if (claimsSubtree(path)) {
        refused.push(path);
        continue;
      }
      // A single file is a bounded claim: keep it only if losing it is recoverable.
      if (!tracked(entry) && exists(entry)) {
        refused.push(path);
        continue;
      }
    }
    kept.push(path);
  }
  return { kept, refused };
}

function parseVersionFile(raw) {
  // VERSION may carry a release-please marker, e.g. "1.6.0 # x-release-please-version".
  // Take the first whitespace-delimited token so the marker doesn't break semver parsing.
  return raw.trim().split(/\s+/)[0] || '';
}

function localShortSha(root = ROOT) {
  if (gitToplevelMismatch(root)) return '';
  try {
    return gitQuietIn(root, 'rev-parse', '--short', 'HEAD') || '';
  } catch {
    return '';
  }
}

function formatVersionWithSha(version, sha) {
  return sha ? `${version} (${sha})` : version;
}

function localVersion(root = ROOT) {
  const vPath = join(root, 'VERSION');
  return existsSync(vPath) ? parseVersionFile(readFileSync(vPath, 'utf-8')) : '0.0.0';
}

export function formatLocalVersion(root = ROOT) {
  const version = localVersion(root);
  const sha = localShortSha(root);
  return formatVersionWithSha(version, sha);
}

function compareVersions(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) < (pb[i] || 0)) return -1;
    if ((pa[i] || 0) > (pb[i] || 0)) return 1;
  }
  return 0;
}

/**
 * Whether `compareVersions` can actually compare this string.
 *
 * `compareVersions` is a NOTIFY-path helper and coerces like one: `Number()`
 * with `|| 0` turns every unparseable component into zero, and the loop stops
 * at three components. Both are harmless when the answer only decides whether
 * to print a banner, and neither is harmless when the answer decides whether to
 * overwrite the installation. `999.bad.0` compares as `999.0.0`, `999.0.0-rc`
 * as `999.0.0`, and `1.32.0.1` drops its fourth component entirely — three
 * strings the guard would read as "at least as new as installed" while having
 * understood none of them.
 *
 * So the guard asks this first. A shape it cannot parse is not evidence about
 * direction, and apply() treats absence of evidence as a refusal.
 *
 * @param {string} version - A VERSION string, already stripped of its marker.
 * @returns {boolean} True only for exactly three dot-separated integers.
 */
export function isComparableVersion(version) {
  return typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version);
}

/**
 * Pin a moving ref to the immutable commit SHA it names right now.
 *
 * `FETCH_HEAD` is a pseudo-ref, not a snapshot: every read re-resolves whatever
 * the last fetch wrote, and apply() read it more than a dozen times across
 * bootstrap, checkout, prune, .gitignore reconciliation and staging. Nothing
 * tied those reads together, so a single apply run had no guarantee that the
 * tree it inspected was the tree it checked out. Resolving once and passing the
 * resulting SHA down makes the whole run address one immutable commit.
 *
 * @param {string} [ref='FETCH_HEAD'] - Ref to resolve.
 * @param {{git?: Function}} [ctx] - Test seam; defaults to the ROOT-bound runner.
 * @returns {string} A 40-hex commit SHA.
 */
export function pinRefToCommit(ref = 'FETCH_HEAD', ctx = {}) {
  // gitQuiet: an unresolvable ref is reported by the throw below, so git's own
  // "fatal: Needed a single revision" on inherited stderr is duplicate noise.
  const runGit = ctx.git || gitQuiet;
  const sha = runGit('rev-parse', '--verify', `${ref}^{commit}`).trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) {
    throw new Error(`Could not pin ${ref} to a commit (git rev-parse returned ${JSON.stringify(sha)}).`);
  }
  return sha;
}

/**
 * Pin the SHA a re-exec'd child inherited from its parent. Unlike
 * pinRefToCommit, the INPUT must already be a full commit SHA: rev-parse
 * resolves any commit-ish (`HEAD~5`, `refs/heads/side`), and an inherited
 * value skips the identity check, so anything but the parent's exact SHA is
 * refused rather than resolved.
 *
 * @param {string} sha - The inherited CAREER_OPS_UPDATE_TARGET_SHA value.
 * @param {{git?: Function}} [ctx] - Test seam; defaults to the ROOT-bound runner.
 * @returns {string} The same 40-hex SHA, confirmed to exist locally as a commit.
 */
export function pinInheritedTarget(sha, ctx = {}) {
  if (!/^[0-9a-f]{40}$/.test(sha)) {
    throw new Error(`CAREER_OPS_UPDATE_TARGET_SHA is not a commit SHA: ${JSON.stringify(sha)}.`);
  }
  return pinRefToCommit(sha, ctx);
}

/**
 * The VERSION a ref ships, or '' when the ref carries none.
 *
 * @param {string} ref - Any commit-ish.
 * @param {{git?: Function}} [ctx] - Test seam; defaults to the ROOT-bound runner.
 * @returns {string} Parsed version string, or '' if unreadable.
 */
export function versionAtRef(ref, ctx = {}) {
  const runGit = ctx.git || gitQuiet;
  try {
    return parseVersionFile(runGit('show', `${ref}:VERSION`));
  } catch {
    return '';
  }
}

/**
 * Why apply() must refuse this target, or null when it may proceed.
 *
 * apply() never checked what it was about to install. `compareVersions` exists
 * and is called twice — both times inside check(), which only decides whether
 * to NOTIFY. The install path itself checked out whatever the fetch produced,
 * so any target that turned out to be older than the installed tree was written
 * over the current system files with no comparison, no warning, and a "Update
 * complete: vX -> vY" banner where Y < X.
 *
 * Fail closed on every input the comparison cannot actually read. An unreadable
 * target VERSION is not evidence of a newer target, and neither is one whose
 * shape `compareVersions` only appears to understand: `999.bad.0` coerces to
 * `999.0.0` and would sail past a guard that compared first and asked
 * questions never. The installed side is checked for the same reason — a
 * direction computed from a string nobody could parse is not a direction.
 * Same-version targets stay allowed: re-applying the current release is a
 * legitimate repair path (#1998).
 *
 * @param {string} installedVersion - VERSION on disk before the update.
 * @param {string} targetVersion - VERSION shipped by the pinned target ref.
 * @returns {string|null} Refusal reason, or null when the target is acceptable.
 */
export function downgradeRefusal(installedVersion, targetVersion) {
  if (!targetVersion) {
    return `could not read VERSION from the update target, refusing to apply an unverifiable target`;
  }
  if (!isComparableVersion(targetVersion)) {
    return `target VERSION ${JSON.stringify(targetVersion)} is not a comparable MAJOR.MINOR.PATCH version, refusing to apply an unverifiable target`;
  }
  if (!isComparableVersion(installedVersion)) {
    return `installed VERSION ${JSON.stringify(installedVersion)} is not a comparable MAJOR.MINOR.PATCH version, so the update direction cannot be established`;
  }
  if (compareVersions(targetVersion, installedVersion) < 0) {
    return `target VERSION ${targetVersion} is older than installed ${installedVersion}, refusing`;
  }
  return null;
}

/**
 * Why the pinned target is not the upstream ref this update asked for, or
 * null when it is (or when nothing authoritative was available to say).
 *
 * The version guard above verifies a DIRECTION; this one verifies an IDENTITY.
 * They are different questions, and #3052's expected-behaviour item 1 is this
 * one: a tree that ships a VERSION at or above the installed one still is not
 * necessarily the ref of the canonical repo that was requested —
 * `refs/heads/main` on `--channel main`, `refs/tags/career-ops-vX.Y.Z` on the
 * default release channel. check() has always resolved main's authoritative
 * SHA from the GitHub ref API and apply() never consulted it; this is the
 * consumer, for whichever ref apply() is installing.
 *
 * Equality is the normal answer. Ancestry is the second accepted answer,
 * because `main` genuinely moves: the authoritative SHA is read BEFORE the
 * fetch, so a push landing in that window leaves the fetched tip a DESCENDANT
 * of it, which is still the requested branch. The reverse — the authoritative
 * commit sitting ahead of the target, as it does when the target is an older
 * auto-followed tag — is exactly what must be refused. For a release tag the
 * two sides should simply be the same commit; an annotated tag's object name
 * is peeled by merge-base, so it lands on the ancestry check and passes there.
 *
 * Two deliberate edges:
 *  - No authoritative SHA (offline, API rate limit, unparseable body) means no
 *    identity claim was available, so this returns null and the explicit
 *    refspec remains what ties the target to the ref. A rate limit is not
 *    evidence of a rogue target.
 *  - A git failure — including an authoritative commit missing from a shallow
 *    clone's object store — is a refusal, not a pass. It is the rare case (the
 *    fetch-window race above), and refusing asks for a retry rather than
 *    installing a tree nothing could vouch for.
 *
 * @param {string} targetSha - The commit apply() pinned and is about to install.
 * @param {string} authoritativeSha - The requested ref per the GitHub ref API, or ''.
 * @param {string} refspec - The ref that was requested (see refspecForTarget()),
 *   named in the refusal.
 * @param {{git?: Function}} [ctx] - Test seam; defaults to the ROOT-bound runner.
 * @returns {string|null} Refusal reason, or null when the target is acceptable.
 */
export function targetIdentityRefusal(targetSha, authoritativeSha, refspec, ctx = {}) {
  if (!authoritativeSha) return null;
  if (targetSha === authoritativeSha) return null;
  const runGit = ctx.git || gitQuiet;
  const name = String(refspec || '').replace(/^refs\/(heads|tags)\//, '');
  try {
    // Exit 0 ⇒ authoritative is an ancestor: main moved forward, target is main.
    runGit('merge-base', '--is-ancestor', authoritativeSha, targetSha);
    return null;
  } catch {
    return `target ${targetSha.slice(0, 12)} does not descend from upstream ${name} ${authoritativeSha.slice(0, 12)}, refusing to install a tree that is not the requested ref`;
  }
}

/**
 * The text apply() prints when it refuses a target, told from the right stage.
 *
 * The claim "No system files were changed" is true of the parent, which refuses
 * before its first write, and false of the re-exec'd child: by then the parent
 * has already checked the self-bootstrap closure out from the target. Printing
 * the parent's sentence in the child would send someone looking for an
 * untouched tree that is not there.
 *
 * @param {string} targetSha - The refused commit.
 * @param {string} reason - Why it was refused.
 * @param {boolean} isReexec - Whether this is the re-exec'd child.
 * @returns {string} A message describing the actual state of the install.
 */
/**
 * `apply --expect-sha <sha>`: refuse when the commit this run pinned is not the
 * one the caller previewed. apply() fetches the target again, so without this
 * a push between the preview and the apply installs something the user never
 * saw. Pinned once per run, the SHA is exact: no window is left between the
 * comparison and the install.
 *
 * @param {string} targetSha - Commit apply() pinned from its own fetch.
 * @param {string|null|undefined} expected - Flag value; undefined means unset.
 * @returns {string|null} Reason to refuse, or null to continue.
 */
export function expectedShaRefusal(targetSha, expected) {
  if (expected === undefined) return null;
  if (typeof expected !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(expected)) {
    return '--expect-sha needs a full commit SHA';
  }
  if (expected.toLowerCase() !== targetSha.toLowerCase()) {
    return `the target moved since the preview (previewed ${expected.slice(0, 12)}, upstream is now ${targetSha.slice(0, 12)}); review the new version and run the update again`;
  }
  return null;
}

export function refusalMessage(targetSha, reason, isReexec) {
  const state = isReexec
    ? 'The self-bootstrap files (update-system.mjs and its import closure) were already\n' +
      '    checked out from this target before the refusal; no other system file was changed.\n' +
      '    `node update-system.mjs rollback` restores them along with the rest of the tree.'
    : 'No system files were changed. To go back to an earlier state deliberately,\n' +
      '    use `node update-system.mjs rollback`, which restores the backup branch\n' +
      '    this installation made rather than overwriting it with an older upstream tree.';
  return `Refusing to update from ${targetSha.slice(0, 12)}: ${reason}.\n    ${state}`;
}

/**
 * linkRetryBackup for apply(), called before the run's backup is paired with
 * its target. A run that continues nothing goes on as an update of its own. A
 * run known to continue an earlier one whose link could not be written stops,
 * and so does one where git could not say whether it continues one: going on
 * could finish the update with rollback pointed at this run's backup, taken
 * after the first run. The backup is not paired by then.
 *
 * @param {string} backupBranch
 * @param {string} targetCommit
 * @param {boolean} isReexec - Whether this is the re-exec'd child.
 * @returns {string} The backup this run continues, or ''.
 */
function linkRetryBeforePairing(backupBranch, targetCommit, isReexec) {
  try {
    const continued = linkRetryBackup(backupBranch, targetCommit);
    if (continued) console.log(`This run continues the update backed up in ${continued}: rollback goes back to that backup.`);
    return continued;
  } catch (err) {
    if (!err?.continues) {
      throw new Error(refusalMessage(
        targetCommit,
        `could not tell whether this run continues an earlier update (${err.message.split('\n')[0]}); run the same command again`,
        isReexec,
      ));
    }
    throw new Error(
      `This run continues the update backed up in ${err.continues}, but that could not be recorded (${err.message}).\n` +
      `    No system files were changed, and ${backupBranch} was not made a rollback point. Run the same command again.`,
    );
  }
}

/**
 * `rollback --expect-backup <sha>`: refuse when the backup this run selected is
 * not the commit the caller looked at. A caller that compares web/ with the
 * backup before it asks whether to restore web/ too (modes/update.md Step 5)
 * selects the backup itself, before rollback holds the update lock: an update
 * or rollback in between changes which backup is restored, and the answer was
 * given about another one.
 *
 * @param {string} backupCommit - Commit of the backup rollback selected.
 * @param {string} backupBranch - Its branch, for the message.
 * @param {string|null|undefined} expected - Flag value; undefined means unset.
 * @returns {string|null} Reason to refuse, or null to continue.
 */
export function expectedBackupRefusal(backupCommit, backupBranch, expected) {
  if (expected === undefined) return null;
  if (typeof expected !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(expected)) {
    return '--expect-backup needs the full commit SHA of the backup';
  }
  if (expected.toLowerCase() !== backupCommit.toLowerCase()) {
    return `the backup it would restore is now ${backupBranch} (${backupCommit.slice(0, 12)}), not the one expected (${expected.slice(0, 12)}): `
      + 'an update or a rollback ran in this checkout meanwhile. Look at that backup and decide again';
  }
  return null;
}

/**
 * `rollback --expect-head <sha>`: refuse when the checkout is no longer on the
 * commit the caller compared the backup with. --expect-backup pins one side
 * of that comparison only: a retry linked to the same backup can install
 * another web/ in between, and the answer to "restore web/ too?" (or the
 * decision not to ask) was about the web/ that was there before it.
 *
 * @param {string} headCommit - HEAD, read under the update lock.
 * @param {string|null|undefined} expected - Flag value; undefined means unset.
 * @returns {string|null} Reason to refuse, or null to continue.
 */
export function expectedHeadRefusal(headCommit, expected) {
  if (expected === undefined) return null;
  if (typeof expected !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(expected)) {
    return '--expect-head needs the full commit SHA of HEAD';
  }
  if (expected.toLowerCase() !== headCommit.toLowerCase()) {
    return `this checkout is now on ${headCommit.slice(0, 12)}, not on the commit expected (${expected.slice(0, 12)}): `
      + 'an update, a rollback or a commit happened here meanwhile. Compare the backup with it and decide again';
  }
  return null;
}

function updateBackupBranchName(version, date = new Date()) {
  const stamp = date.toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
  return `backup-pre-update-${version}-${stamp}`;
}

/** Map a strict updater backup branch to its durable attempted-target ref. */
export function targetRefForBackup(backupBranch) {
  if (!BACKUP_BRANCH_RE.test(backupBranch)) {
    throw new Error(`Invalid updater backup branch: ${backupBranch}`);
  }
  return `refs/backup-pre-update-target/${backupBranch}`;
}

/**
 * Remove target refs whose strict updater backup branch has been deleted.
 * Paired refs remain for every existing backup so rollback can still identify
 * target-only files; unrecognised/manual names in this namespace are retained.
 * @param {{git?: Function}} [ctx] - Test seam; defaults to the ROOT-bound runner.
 * @returns {string[]} Pruned ref names.
 */
export function pruneStaleTargetRefs(ctx = {}) {
  const runGit = ctx.git || git;
  const branches = new Set(
    runGit('for-each-ref', '--format=%(refname)', 'refs/heads/backup-pre-update-*')
      .split('\n').filter(Boolean),
  );
  const pruned = [];
  // The overlay base a backup replaced (#4326) is paired the same way.
  // So are the retry links: a continues ref is named <backup>/<earlier backup>.
  for (const prefix of ['refs/backup-pre-update-target/', OVERLAY_BASE_BACKUP_PREFIX, BACKUP_INSTALLED_PREFIX, BACKUP_CONTINUES_PREFIX]) {
    const targetRefs = runGit('for-each-ref', '--format=%(refname)', prefix)
      .split('\n').filter(Boolean);
    for (const targetRef of targetRefs) {
      const backupBranch = targetRef.slice(prefix.length).split('/')[0];
      if (!BACKUP_BRANCH_RE.test(backupBranch)) continue;
      if (branches.has(`refs/heads/${backupBranch}`)) continue;
      runGit('update-ref', '-d', targetRef);
      pruned.push(targetRef);
    }
  }
  return pruned;
}

/** Newest updater backup branches kept after a finished update. */
const BACKUP_BRANCH_RETENTION = 3;

/**
 * Delete the updater's own backup branches beyond the newest `keep`, then the
 * target refs paired with them. A name that is not strictly the updater's, a
 * branch checked out in any worktree, and the branch rollback would restore are
 * never deleted.
 * @param {{git?: Function}} [ctx] - Test seam; defaults to the ROOT-bound runner.
 * @param {number} [keep] - How many newest backups to retain (minimum 1).
 * @returns {string[]} Deleted branch names.
 */
export function pruneOldBackupBranches(ctx = {}, keep = BACKUP_BRANCH_RETENTION) {
  const runGit = ctx.git || git;
  const backups = runGit('for-each-ref', '--sort=-committerdate', '--format=%(refname:lstrip=2)%09%(worktreepath)', 'refs/heads/backup-pre-update-*')
    .split('\n')
    .map((line) => line.split('\t'))
    .filter(([name]) => BACKUP_BRANCH_RE.test(name));
  // A stable sort, so equal timestamps keep the order rollback() lists them in.
  backups.sort(([a], [b]) => backupTimestamp(b) - backupTimestamp(a));
  const rollbackTarget = rollbackBackupBranch(backups.map(([name]) => name).join('\n'), runGit);
  const deleted = [];
  for (const [name, checkedOutAt] of backups.slice(Math.max(1, keep))) {
    if (checkedOutAt || name === rollbackTarget) continue;
    runGit('branch', '-D', name);
    deleted.push(name);
  }
  if (deleted.length > 0) pruneStaleTargetRefs(ctx);
  return deleted;
}

function backupTimestamp(branchName) {
  const match = branchName.match(/-(\d{8}T\d{6}Z)$/);
  if (!match) return 0;
  const [date, time] = match[1].split('T');
  return Date.parse(
    `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T${time.slice(0, 2)}:${time.slice(2, 4)}:${time.slice(4, 6)}Z`,
  ) || 0;
}

function orderedBackupBranches(branches) {
  const branchList = branches.split('\n').map(b => b.trim()).filter(Boolean);

  // Prefer timestamped backup branches created by current versions. Older
  // backups are still accepted below for rollback compatibility.
  const timestamped = branchList
    .map(branch => ({ branch, timestamp: backupTimestamp(branch) }))
    .filter(entry => entry.timestamp > 0)
    .sort((a, b) => b.timestamp - a.timestamp);

  return timestamped.length > 0
    ? timestamped.map(entry => entry.branch)
    : branchList;
}

function newestBackupBranch(branches, accept = () => true) {
  return orderedBackupBranches(branches).find(accept) || null;
}

// A newer backup with no paired target (a retry that died before the fetch
// pinned one) must not hide an older backup that still can name its release.
//
// A backup linked to an earlier one (linkRetryBackup) was taken by a second run
// of that same update (the --include-web retry after an updater that predates
// the flag): it holds the core the first run installed. Rollback follows the
// link back to the state before the first run, so it undoes the core update the
// user confirmed. A backup with no link is a rollback point of its own.
function rollbackBackupBranch(branches, runGit = git) {
  const paired = newestBackupBranch(branches, (branch) => {
    try {
      runGit('show-ref', '--verify', '--quiet', targetRefForBackup(branch));
      return branch;
    } catch {
      // This backup has no paired target. Try the next older one.
    }
  });
  if (!paired) return newestBackupBranch(branches);
  const present = new Set(orderedBackupBranches(branches));
  let pick = paired;
  const seen = new Set([pick]);
  for (;;) {
    const earlier = continuedBackup(pick, runGit);
    if (!earlier || seen.has(earlier) || !present.has(earlier)) return pick;
    seen.add(earlier);
    pick = earlier;
  }
}

/**
 * The commits a rollback needs from the backup it chose, read once when it
 * starts: an update in another checkout of this repository (it has a lock of
 * its own) can prune the branch and its refs, and any git command can move it.
 */
function pinBackup(branch, commit, runGit = git) {
  // targetRefForBackup() throws for a legacy or manual name, which has no pairing.
  const strict = BACKUP_BRANCH_RE.test(branch);
  return {
    branch,
    commit,
    target: strict ? overlayRefTarget(targetRefForBackup(branch), runGit) : null,
    overlayBase: strict ? overlayRefTarget(overlayBaseRefForBackup(branch), runGit) : null,
  };
}

/**
 * Make the backup a rollback is about to restore the newest paired one, by
 * recording it again under a new name when it is not. The rollback puts back
 * the backup's updater, and if it is cut short after that, that updater
 * finishes the job: one from before the links takes the newest paired backup,
 * which could be a retry's, holding the core the first run installed. Nothing
 * is removed, so every other backup keeps its own target. The backups are
 * listed again here, for one made or pruned since the rollback started.
 *
 * @param {{branch: string, commit: string, target: ?string, overlayBase: ?string}} pinned - pinBackup().
 * @returns {string} The branch that now holds the backup.
 */
function recordBackupAgain(pinned, runGit = git) {
  // Not paired itself: it was not chosen over the others by its pairing.
  if (!pinned.target) return pinned.branch;
  const branches = runGit('for-each-ref', '--format=%(refname:short)', 'refs/heads/backup-pre-update-*');
  const paired = new Set(runGit('for-each-ref', '--format=%(refname)', 'refs/backup-pre-update-target/').split('\n'));
  const newest = newestBackupBranch(branches, (branch) => BACKUP_BRANCH_RE.test(branch) && paired.has(targetRefForBackup(branch)));
  if (newest === pinned.branch) return pinned.branch;
  const version = pinned.branch.match(/^backup-pre-update-(.+)-\d{8}T\d{6}Z$/)[1];
  const present = new Set(orderedBackupBranches(branches));
  let time = Math.max(Date.now(), (newest ? backupTimestamp(newest) : 0) + 1000);
  while (present.has(updateBackupBranchName(version, new Date(time)))) time += 1000;
  const again = updateBackupBranchName(version, new Date(time));
  // One transaction: a branch left without its pairing would be no rollback
  // point, yet count toward the backups a later update keeps.
  const refs = [[`refs/heads/${again}`, pinned.commit], [targetRefForBackup(again), pinned.target]];
  if (pinned.overlayBase) refs.push([overlayBaseRefForBackup(again), pinned.overlayBase]);
  execFileSync('git', ['update-ref', '--stdin'], {
    cwd: ROOT, input: refs.map(([ref, commit]) => `create ${ref} ${commit}\n`).join(''), encoding: 'utf-8', timeout: gitTimeoutMs(['update-ref']),
  });
  console.log(`Recorded ${pinned.branch} again as ${again}, so that running rollback again returns to it too.`);
  return again;
}

/** The backup `branch` continues (a second run of the same update), or ''. Throws when git cannot list the links. */
function continuedBackup(branch, runGit = git) {
  const refs = runGit('for-each-ref', '--format=%(refname)', `${BACKUP_CONTINUES_PREFIX}${branch}/`).split('\n').filter(Boolean);
  const earlier = refs.length === 1 ? refs[0].slice(`${BACKUP_CONTINUES_PREFIX}${branch}/`.length) : '';
  return BACKUP_BRANCH_RE.test(earlier) ? earlier : '';
}

/**
 * The commit `ref` (a full ref name) names, or '' when there is no such ref.
 * Anything else is thrown, so a ref git could not read is never taken for one
 * that is not there. rev-parse alone cannot tell: it exits 1 for a missing
 * ref, for one whose object is missing and for a malformed ref file.
 */
function commitAtRefOrEmpty(ref, ctx = {}) {
  const runGit = ctx.git || git;
  try {
    return runGit('rev-parse', '--verify', '--quiet', `${ref}^{commit}`);
  } catch (err) {
    if (err?.status !== 1) throw err;
  }
  // The listing shows a ref whose object is missing, packed or not, but skips a
  // malformed one with a warning: that one is a file of its own (packed-refs
  // with a bad line fails every command), so the file is looked for. git's own
  // `show-ref --exists` needs 2.43.
  let there = runGit('for-each-ref', '--format=%(refname)', ref).split('\n').includes(ref);
  if (!there) {
    try {
      there = !lstatSync(resolve(ctx.root || ROOT, runGit('rev-parse', '--git-path', ref))).isDirectory();
    } catch (err) {
      if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') throw err;
    }
  }
  if (!there) return '';
  // A broken ref stays broken: the message says how to get past it. git deletes
  // one whose object is missing, but not one whose file is malformed.
  throw new Error(`git could not read the commit at ${ref}; if that repeats, the ref is broken: delete it `
    + `(\`git update-ref -d ${ref}\`, or the file of that name in the git directory) to update without that backup's record`);
}

/** The web/ tree of `commit`, or '' when it has none. Throws when git cannot read the commit's tree. */
function webTreeOrEmpty(commit, runGit) {
  return runGit('ls-tree', '--full-tree', commit, '--', 'web').split(/\s+/)[2] || '';
}

/**
 * Link this run's backup to the one it continues: the newest earlier backup
 * paired with the same target, whose run committed the very commit this run
 * starts from (its installed ref: that run's core commit, or its web/ commit
 * on top; or that web/ commit itself where the run died before recording it,
 * told by its parent: the commit that run recorded, or the one its backup
 * holds when its core update had nothing to commit).
 * That is a second run of the same update, with nothing of anyone
 * else's committed in between; anything else is an update of its own.
 * The link names the first run's backup, following that backup's own link.
 * Throws, with `continues` set to that backup, when the run is such a second
 * run and the link could not be written; and without it when git failed while
 * this was being worked out, so the answer is not known.
 * @returns {string} The backup linked to, or ''.
 */
export function linkRetryBackup(backupBranch, targetCommit, ctx = {}) {
  const runGit = ctx.git || git;
  const commitOf = (ref) => commitAtRefOrEmpty(ref, ctx);
  const branches = runGit('for-each-ref', '--format=%(refname:short)', 'refs/heads/backup-pre-update-*');
  // That listing skips a branch whose ref file is malformed. Its paired target
  // still names it, and reading it throws; a deleted branch reads as ''.
  const listed = new Set(branches.split('\n'));
  const paired = 'refs/backup-pre-update-target/';
  for (const ref of runGit('for-each-ref', '--format=%(refname)', paired).split('\n').filter(Boolean)) {
    const branch = ref.slice(paired.length);
    if (!listed.has(branch)) commitOf(`refs/heads/${branch}`);
  }
  const start = commitOf(`refs/heads/${backupBranch}`);
  if (!start) return '';
  // A run records its web/ commit only once the web/ step has returned. One
  // that died after that commit was made and kept (during cleanup, with
  // recover-web then finishing it, or while the dashboard was starting) left
  // its installed ref on the core commit, one below where this run starts.
  // The commit graph says the same thing the ref would have: this run starts
  // on the update's own web/ commit for this target, made right on the commit
  // that run installed.
  const webCommitOn = webUpdateCommitParent(start, targetCommit, runGit);
  // The same for a core commit that was never recorded: where the update's
  // own core commit (this run's start, or the one under its web/ commit) was made.
  const coreCommitOn = coreUpdateCommitParent(webCommitOn || start, targetCommit, runGit);
  // The newest backup that is both: an attempt in between that never
  // committed (refused, or to another target) does not hide it.
  const earlier = newestBackupBranch(branches, (branch) => {
    if (branch === backupBranch || !BACKUP_BRANCH_RE.test(branch) || commitOf(targetRefForBackup(branch)) !== targetCommit) return false;
    const installed = commitOf(`${BACKUP_INSTALLED_PREFIX}${branch}`);
    if (installed) return installed === start || installed === webCommitOn;
    // No commit recorded at all. Either that run's core update had nothing to
    // commit (the target changed only web/), so it left HEAD on the commit its
    // backup holds and made its web/ commit right there. Or it made its core
    // commit and stopped before the ref was written (killed, or the write
    // failed): the core commit then sits right on the commit the backup holds,
    // under this run's start or under the web/ commit this run starts on. A
    // commit of anyone's in between puts either on another parent, and nothing
    // is linked.
    const backedUp = commitOf(`refs/heads/${branch}`);
    return (webCommitOn !== '' && backedUp === webCommitOn) || (coreCommitOn !== '' && backedUp === coreCommitOn);
  });
  if (!earlier) return '';
  // Linked to the first run's backup, not the previous retry's: every link is
  // one step, so pruning the backups in between cannot break a chain.
  const present = new Set(orderedBackupBranches(branches));
  let first = earlier;
  for (const seen = new Set([first]); ;) {
    const before = continuedBackup(first, runGit);
    if (!before || seen.has(before) || !present.has(before)) break;
    seen.add(before);
    first = before;
  }
  try {
    runGit('update-ref', `${BACKUP_CONTINUES_PREFIX}${backupBranch}/${first}`, `refs/heads/${first}`);
  } catch (err) {
    // Already there (a re-exec's parent wrote it): nothing was left to record.
    if (continuedBackup(backupBranch, runGit) === first) return first;
    // Recognised and not recorded: the caller must not go on as if this run
    // were an update of its own, so the error says which backup it continues.
    throw Object.assign(new Error(err.message.split('\n')[0]), { continues: first });
  }
  return first;
}

// The trailer lib/update-web.mjs ends its web/ commit with (RUN_TRAILER there:
// that file is not imported here, since an updater from before --include-web
// has none). tests/updater-retry-link-web-commit.test.mjs keeps the two in step.
const WEB_RUN_TRAILER = 'Career-Ops-Web-Update: ';

/**
 * The parent of `commit` when `commit` is the updater's own web/ commit for
 * `targetCommit`: one parent, the run trailer the web/ update signs its commit
 * with, the target's web/ as its web/, and nothing outside web/ changed. ''
 * for any other commit, a commit of the user's included.
 */
function webUpdateCommitParent(commit, targetCommit, runGit = git) {
  const parents = runGit('rev-list', '--parents', '-n', '1', commit).split(/\s+/).filter(Boolean).slice(1);
  if (parents.length !== 1) return '';
  const message = runGit('log', '-1', '--format=%B', commit);
  if (!message.split('\n').some((line) => line.startsWith(`${WEB_RUN_TRAILER}run-`))) return '';
  const web = webTreeOrEmpty(commit, runGit);
  if (!web || web !== webTreeOrEmpty(targetCommit, runGit)) return '';
  const outside = runGit('diff', '--name-only', '--no-renames', parents[0], commit, '--', '.', ':(exclude)web').trim();
  return outside === '' ? parents[0] : '';
}

/**
 * The parent of `commit` when `commit` is the core commit of an update to
 * `targetCommit`: one parent, and the trailer the updater commits with
 * (updateCommitMessage), which the command it prints for the user to commit
 * with carries too. '' for any other commit, an update to another target
 * included. The subject is not read: it names a version, which two targets can
 * share, and a commit-message hook may rewrite it.
 */
function coreUpdateCommitParent(commit, targetCommit, runGit = git) {
  const parents = runGit('rev-list', '--parents', '-n', '1', commit).split(/\s+/).filter(Boolean).slice(1);
  if (parents.length !== 1) return '';
  const message = runGit('log', '-1', '--format=%B', commit);
  return message.split('\n').some((line) => line.trim() === `${UPDATE_TARGET_TRAILER}${targetCommit}`) ? parents[0] : '';
}

/**
 * Record the commit this run left HEAD on, for linkRetryBackup: the one its
 * core update made, then the web/ commit on top of it when --include-web made one.
 */
function recordInstalledCommit(backupBranch, commit, ctx = {}) {
  const runGit = ctx.git || git;
  runGit('update-ref', `${BACKUP_INSTALLED_PREFIX}${backupBranch}`, commit);
}

/**
 * What an apply can change in the checkout, to tell whether a failed one put
 * everything back: HEAD, the tracked files and the index (`git stash create`
 * prints nothing when both are HEAD's), the names of the untracked files other
 * than the .bak copies the updater saves, and the contents of those the target
 * ships, ignored ones included: an untracked file it overwrote and could not
 * restore keeps its name.
 */
function checkoutState(targetCommit) {
  const list = (...args) => gitRaw(...args).split('\0').filter(Boolean);
  const wip = git('stash', 'create');
  const trees = wip ? git('rev-parse', `${wip}^{tree}`, `${wip}^2^{tree}`) : '';
  const untracked = gitStatusEntries().filter((entry) => entry.code === '??' && !entry.path.endsWith('.bak')).map((entry) => entry.path).sort();
  const tracked = new Set(list('ls-files', '-z'));
  const shipped = list('ls-tree', '-r', '--name-only', '-z', targetCommit)
    .filter((file) => !tracked.has(file) && lstatSync(join(ROOT, file), { throwIfNoEntry: false }))
    .map((file) => [file, gitQuiet('hash-object', '--no-filters', '--', file)]);
  return JSON.stringify([git('rev-parse', 'HEAD'), trees, untracked, shipped]);
}

/**
 * HEAD, read right after a commit, when it is the commit just made on
 * `parent`; '' otherwise (a commit of someone else's in between, or HEAD
 * unreadable), so a commit this run did not make is never recorded as its own.
 */
function commitMadeOn(parent) {
  try {
    const made = git('rev-parse', 'HEAD');
    return made !== parent && git('rev-parse', `${made}^`) === parent ? made : '';
  } catch {
    return '';
  }
}

export function parsePositiveInt(value, fallback) {
  const parsed = Number.parseInt(String(value || ''), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function gitTimeoutMs(args) {
  return args[0] === 'fetch' ? DEFAULT_GIT_FETCH_TIMEOUT_MS : DEFAULT_GIT_TIMEOUT_MS;
}

export function reexecTimeoutMs(updatePathCount = SYSTEM_PATHS.length + BOOTSTRAP_PATHS.length, { includeWeb = false } = {}) {
  // The child runs the web/ update too when asked (#3269): a budget that ignored
  // it would kill the child in the middle of `npm ci` or the build.
  const web = includeWeb
    ? WEB_INSTALL_TIMEOUT_MS + WEB_BUILD_TIMEOUT_MS + WEB_LOCK_WAIT_MS + WEB_SERVICE_BUDGET_MS
    : 0;
  return Math.max(
    120000,
    DEFAULT_GIT_FETCH_TIMEOUT_MS +
      DEFAULT_GIT_TIMEOUT_MS * 3 +
      UPDATE_PATH_CHECKOUT_BUDGET_MS * Math.max(0, updatePathCount) +
      NPM_INSTALL_TIMEOUT_MS +
      PLAYWRIGHT_INSTALL_TIMEOUT_MS +
      DASHBOARD_REBUILD_TIMEOUT_MS +
      REEXEC_BUFFER_TIMEOUT_MS +
      web,
  );
}

function describeGitCommand(args) {
  return `git ${args.join(' ')}`;
}

function isTimeoutLikeError(err) {
  return err?.code === 'ETIMEDOUT' || err?.signal === 'SIGTERM';
}

function timeoutSeconds(timeout) {
  return Math.round(timeout / 1000);
}

function gitTimeoutEnvVar(args) {
  return args[0] === 'fetch' ? 'CAREER_OPS_GIT_FETCH_TIMEOUT_MS' : 'CAREER_OPS_GIT_TIMEOUT_MS';
}

/**
 * gitIn without the trailing/leading trim.
 *
 * Needed for output where whitespace is significant: `--name-only -z` emits
 * NUL-delimited paths, and a path may legitimately begin or end with a space.
 * Trimming the whole buffer would rewrite such a path into a different one.
 * Everything else should keep using gitIn.
 */
export function gitRawIn(root, ...args) {
  const timeout = gitTimeoutMs(args);
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf-8', timeout });
  } catch (err) {
    if (isTimeoutLikeError(err)) {
      throw new Error(`${describeGitCommand(args)} timed out after ${timeoutSeconds(timeout)}s. If your network is slow, retry or set ${gitTimeoutEnvVar(args)} to a larger value.`);
    }
    throw err;
  }
}

export function gitIn(root, ...args) {
  return gitRawIn(root, ...args).trim();
}

function git(...args) {
  return gitIn(ROOT, ...args);
}

function gitRaw(...args) {
  return gitRawIn(ROOT, ...args);
}

/**
 * git(), but with the child's stderr piped instead of inherited.
 *
 * execFileSync inherits stderr by default, so a command whose failure is
 * expected and handled still prints git's raw error to the console. Use this
 * where a non-zero exit is a normal outcome the caller reports itself.
 *
 * @param {...string} args - git arguments.
 * @returns {string} Trimmed stdout.
 */
export function gitQuietIn(root, ...args) {
  const timeout = gitTimeoutMs(args);
  try {
    return execFileSync('git', args, {
      cwd: root, encoding: 'utf-8', timeout, stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
  } catch (err) {
    if (isTimeoutLikeError(err)) {
      throw new Error(`${describeGitCommand(args)} timed out after ${timeoutSeconds(timeout)}s. If your network is slow, retry or set ${gitTimeoutEnvVar(args)} to a larger value.`);
    }
    throw err;
  }
}

function gitQuiet(...args) {
  return gitQuietIn(ROOT, ...args);
}

/**
 * The enclosing repository's toplevel when ROOT is not a git toplevel itself,
 * or null when ROOT is its own toplevel (or not inside any worktree at all).
 *
 * Every git call in this file runs with `cwd: ROOT` and assumes that resolves
 * to the career-ops checkout. An install with no `.git` of its own that sits
 * INSIDE another repository — a ZIP unpacked into an existing project — breaks
 * that silently: git walks up, finds the outer repo, and every rev-parse,
 * fetch, branch and checkout lands there, with pathspecs failing because at
 * that root the files are prefixed by the install's subpath (#3334). Callers
 * use this to refuse before the first side effect.
 *
 * A ROOT inside no worktree at all returns null: that layout has no foreign
 * repo to damage, and each command already has its own handling for git
 * being unavailable.
 *
 * @param {string} [root=ROOT] - Directory to test.
 * @returns {string|null} The foreign toplevel path, or null.
 */
export function gitToplevelMismatch(root = ROOT) {
  let toplevel;
  try {
    toplevel = gitQuietIn(root, 'rev-parse', '--show-toplevel');
  } catch {
    return null;
  }
  if (!toplevel) return null;
  // Realpath both sides: git resolves symlinks and reports on-disk casing
  // (macOS /tmp -> /private/tmp; Windows 8.3 names), while `root` keeps
  // whatever spelling the process was launched with. Same policy as the CLI
  // guard at the bottom of this file. On a realpath failure fall back to
  // resolve(): a false MISMATCH refuses an update, a false match fetches into
  // a stranger's repo, so the fallback only ever errs toward refusing.
  const canonicalize = realpathSync.native ?? realpathSync;
  let same;
  try {
    same = canonicalize(toplevel) === canonicalize(root);
  } catch {
    same = resolve(toplevel) === resolve(root);
  }
  return same ? null : toplevel;
}

/**
 * True when ROOT is not a git checkout at all: it has no `.git` of its own and
 * git finds no repository from it either — a ZIP download unpacked on its own,
 * or a copy made without its `.git` directory. The nested variant, where git
 * DOES find a repository by walking up, is gitToplevelMismatch()'s case.
 *
 * Requiring both keeps a checkout git cannot read right now (`.git` present,
 * but git missing or refusing the directory) on its existing error paths.
 *
 * @param {string} [root=ROOT] - Directory to test.
 * @returns {boolean}
 */
export function outsideGitCheckout(root = ROOT) {
  if (existsSync(join(root, '.git'))) return false;
  try {
    gitQuietIn(root, 'rev-parse', '--show-toplevel');
    return false;
  } catch {
    return true;
  }
}

/**
 * Throw when ROOT is not a git checkout of its own: git operations would land
 * in an enclosing repository, or there is no repository for them at all.
 * First statement of apply() and rollback(); check() reports a status instead.
 */
function assertOwnGitToplevel() {
  const reclone = `Nothing was changed. To make updates work, clone career-ops fresh (git clone ${CANONICAL_REPO}) and move your user-layer files (cv.md, config/, data/, reports/ — see DATA_CONTRACT.md) into the new clone.`;
  const foreignToplevel = gitToplevelMismatch();
  if (foreignToplevel) {
    throw new Error(
      `career-ops at ${ROOT} is not a git checkout of its own, so git operations would land in the enclosing repository at ${foreignToplevel} — this happens when the install was unpacked from a ZIP or copied without its .git directory. ${reclone}`,
    );
  }
  if (outsideGitCheckout()) {
    throw new Error(
      `career-ops at ${ROOT} is not a git checkout, and updates are installed with git — this happens when the install was downloaded as a ZIP or copied without its .git directory. ${reclone}`,
    );
  }
}

// ── WORKTREE REDIRECT ───────────────────────────────────────────

// The branch an update is meant to land on. The canonical repo's default
// branch, which is what a fresh clone checks out.
const UPDATE_BRANCH = 'main';

// Subcommands whose state lives in the checkout: the commit apply makes, the
// branch rollback restores, the VERSION check reads and the marker dismiss
// writes. All four have to agree on one checkout, or check keeps offering an
// update that apply installed somewhere else.
const REDIRECTED_COMMANDS = new Set(['check', 'apply', 'rollback', 'rollback-pinned', 'dismiss', 'recover-web']);

/**
 * Parse `git worktree list --porcelain` into one record per worktree.
 *
 * @param {string} porcelain - The command's stdout.
 * @returns {{path: string, branch: string|null, bare: boolean, prunable: boolean}[]}
 *   `branch` is the full ref (`refs/heads/main`), or null when detached.
 */
export function parseWorktreeList(porcelain) {
  const worktrees = [];
  let current = null;
  for (const line of String(porcelain).split(/\r?\n/)) {
    if (line.startsWith('worktree ')) {
      current = { path: line.slice('worktree '.length), branch: null, bare: false, prunable: false };
      worktrees.push(current);
    } else if (!current) {
      continue;
    } else if (line.startsWith('branch ')) {
      current.branch = line.slice('branch '.length);
    } else if (line === 'bare') {
      current.bare = true;
    } else if (line === 'prunable' || line.startsWith('prunable ')) {
      current.prunable = true;
    }
  }
  return worktrees;
}

function samePath(a, b) {
  const canonicalize = realpathSync.native ?? realpathSync;
  try {
    return canonicalize(a) === canonicalize(b);
  } catch {
    return resolve(a) === resolve(b);
  }
}

/**
 * Where an update run from `root` has to happen, when that is not `root`.
 *
 * Agents such as Claude Code run each session in a linked git worktree on a
 * throwaway branch. Every git call here runs with `cwd: ROOT`, so an update
 * started there committed to that branch: the user's `main` stayed on the old
 * release, the next session's fresh worktree prompted for the same update, and
 * the installed one vanished with the worktree. The update belongs on `main`,
 * in whichever checkout has it.
 *
 * Returns null when `root` is not a linked worktree, or is one that already
 * has `main` checked out: run here, exactly as before. A main checkout on
 * some other branch is not redirected either; that is the user's own choice
 * of where to run. Returns `{path}` for the checkout to run in instead, or
 * `{error}` when no usable checkout has `main`.
 *
 * @param {string} [root=ROOT] - The install the updater was started from.
 * @param {(...args: string[]) => string} [run] - git runner bound to `root`.
 * @returns {null | {path: string, branch: string} | {error: string, branch: string}}
 */
export function worktreeUpdateTarget(root = ROOT, run = (...args) => gitIn(root, ...args)) {
  let gitDir;
  let commonDir;
  try {
    [gitDir, commonDir] = run('rev-parse', '--git-dir', '--git-common-dir').split(/\r?\n/);
  } catch {
    return null;
  }
  // Both come back relative to `root` unless git chose an absolute spelling.
  if (!gitDir || !commonDir || samePath(resolve(root, gitDir), resolve(root, commonDir))) return null;

  let branch = '(detached HEAD)';
  try {
    branch = run('rev-parse', '--abbrev-ref', 'HEAD') || branch;
  } catch {
    // Unborn or unreadable HEAD: keep the placeholder for the message.
  }

  let worktrees;
  try {
    worktrees = parseWorktreeList(run('worktree', 'list', '--porcelain'));
  } catch {
    return null;
  }
  const primary = worktrees.find(wt => !wt.bare)?.path || worktrees[0]?.path || '';
  const target = worktrees.find(wt => wt.branch === `refs/heads/${UPDATE_BRANCH}` && !wt.bare);

  if (target && samePath(target.path, root)) return null;

  const override = 'set CAREER_OPS_UPDATE_IN_WORKTREE=1 to update this worktree\'s branch instead';
  if (!target || target.prunable || !existsSync(target.path)) {
    return {
      branch,
      error: `This is a linked git worktree on branch '${branch}', and no checkout has '${UPDATE_BRANCH}' checked out, so there is no main checkout to update. Nothing was changed. Check out ${UPDATE_BRANCH} in your main checkout${primary ? ` (git -C "${primary}" checkout ${UPDATE_BRANCH})` : ''} and re-run, or ${override}.`,
    };
  }
  if (!existsSync(join(target.path, 'update-system.mjs'))) {
    return {
      branch,
      error: `This is a linked git worktree on branch '${branch}'. The checkout with '${UPDATE_BRANCH}' (${target.path}) has no update-system.mjs, so it cannot be updated from here. Nothing was changed. Run the update from that checkout, or ${override}.`,
    };
  }
  return { path: target.path, branch };
}

/**
 * Re-run this command in the checkout that has `main`, when started from a
 * linked worktree (see worktreeUpdateTarget()).
 *
 * The child is that checkout's own update-system.mjs, so every ROOT-bound path
 * in it — lock file, backup branch, VERSION, dismiss marker — resolves there
 * with no changes to the rest of this file. That copy may be an older release
 * without this redirect; it still runs against its own checkout, which is the
 * point.
 *
 * @param {string} cmd - The subcommand.
 * @param {string[]} [argv]
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {number|null} The child's exit status, or null to run here.
 */
function redirectToMainCheckout(cmd, argv = process.argv, env = process.env) {
  if (!REDIRECTED_COMMANDS.has(cmd)) return null;
  // The user's explicit opt-out, and the loop guard for the child below.
  if (env.CAREER_OPS_UPDATE_IN_WORKTREE === '1' || env.CAREER_OPS_UPDATE_REDIRECTED === '1') return null;
  // A nested .git-less install has its own guards and messages (#3334);
  // its enclosing repo's worktrees are not ours to pick from.
  if (gitToplevelMismatch()) return null;
  // No repository at all: no worktrees to redirect to.
  if (outsideGitCheckout()) return null;

  const target = worktreeUpdateTarget();
  if (!target) return null;
  if (target.error) {
    if (cmd === 'check') {
      // Agents stay quiet on unknown statuses (AGENTS.md); `apply` carries the
      // actionable message.
      console.log(JSON.stringify({ status: 'worktree-without-main', local: localVersion(), worktree_branch: target.branch, detail: target.error }));
      return 0;
    }
    throw new Error(target.error);
  }

  // apply and rollback commit into a checkout the user is not looking at from
  // here, so refuse while it carries tracked edits rather than build on them.
  // Untracked files are left out: the user layer lives there, and a direct
  // run in that checkout never refuses over them either.
  const commits = cmd === 'apply' || cmd === 'rollback' || cmd === 'rollback-pinned';
  if (commits) {
    const dirty = gitIn(target.path, 'status', '--porcelain', '--untracked-files=no');
    if (dirty) {
      throw new Error(
        `The ${UPDATE_BRANCH} checkout at ${target.path} has uncommitted changes to tracked files. Nothing was changed. Commit or stash them there, then re-run ${cmd} from this worktree.`,
      );
    }
  }

  // check's stdout is one JSON object; keep it that way.
  const chatty = commits;
  if (chatty) {
    console.log(`This is a linked git worktree on branch '${target.branch}'. Running ${cmd} in the ${UPDATE_BRANCH} checkout at ${target.path} instead.`);
  }
  const res = spawnSync(process.execPath, ['update-system.mjs', ...argv.slice(2)], {
    cwd: target.path,
    stdio: 'inherit',
    env: { ...env, CAREER_OPS_UPDATE_REDIRECTED: '1' },
  });
  if (res.error) throw res.error;
  const status = res.status ?? 1;
  if (chatty && status === 0) {
    console.log(`To bring this worktree up to date: git merge ${UPDATE_BRANCH} (or git rebase ${UPDATE_BRANCH}) from inside it.`);
  }
  return status;
}

/**
 * Paths the target manifest ships that did not materialize on disk.
 *
 * apply() reports success without checking that the checkout loop actually
 * produced a coherent install, so a client whose local manifest predates the
 * target's silently ends up missing every path added since — and only finds
 * out when the next script crashes with ERR_MODULE_NOT_FOUND (#1998).
 *
 * @param {string[]} targetPaths - SYSTEM_PATHS read from the target updater.
 * @param {string} targetRef - The pinned target commit, not a moving pseudo-ref.
 * @returns {string[]} Entries present in the target tree but absent locally.
 */
function missingFromTargetManifest(targetPaths, targetRef) {
  const missing = [];
  for (const path of targetPaths) {
    const spec = path.endsWith('/') ? path.slice(0, -1) : path;

    // Directory entries need a RECURSIVE check: a pre-existing directory
    // (`.gemini/commands/`, `docs/`) can still be missing files the target
    // added under it, and `existsSync` on the directory would wrongly call it
    // materialized — masking the very partial update this verification exists
    // to catch. Compare the target tree's files beneath the entry against disk.
    if (path.endsWith('/')) {
      let treeFiles = [];
      try {
        treeFiles = gitQuiet('ls-tree', '-r', '--name-only', targetRef, '--', spec)
          .split('\n').map(s => s.trim()).filter(Boolean);
      } catch {
        continue; // target tree unreadable for this spec — treat as stale, not missing
      }
      // Empty tree ⇒ the target ships nothing here (stale manifest entry).
      if (treeFiles.some(f => !existsSync(join(ROOT, f)))) missing.push(path);
      continue;
    }

    if (existsSync(join(ROOT, spec))) continue;
    // Only count it as missing when the target actually ships it — a manifest
    // entry the target no longer carries is a stale entry, not a failed update.
    try {
      gitQuiet('cat-file', '-e', `${targetRef}:${spec}`);
      missing.push(path);
    } catch { /* absent upstream too — nothing to materialize */ }
  }
  return missing;
}

// Parses the NUL-delimited output of `git status --porcelain -z`. `-z` is the
// only form that round-trips every path byte-for-byte, which is what the
// user-layer safety checks depend on — they compare the parsed `path` against
// real files on disk, and a mangled path is a blind spot (#3048, and the
// follow-up this replaces):
//   - never quoted: the newline form C-quotes any path with a space, a quote,
//     a control char, or (under git's default core.quotepath) a non-ASCII
//     byte, e.g. ` M "data/my notes.md"` / ` M "data/caf\303\251.md"`. `-z`
//     emits the raw path, so no dequoting is needed.
//   - renames/copies as two fields, not one line: the newline form writes
//     `R  old -> new` on a single line, so a naive slice yields the blob
//     `old -> new` as the "path". `-z` writes the destination and origin as
//     two separate NUL-delimited fields; both are surfaced as their own entry
//     below so the safety check sees every path the move touched.
//   - no CRLF: `-z` suppresses git's line-ending translation, so there is no
//     trailing CR to strip on Windows.
//
// gitRawIn (not gitIn) because a `-z` field may legitimately begin or end with
// a space, and trimming the buffer would rewrite it into a different path.
export function parsePorcelainStatus(status) {
  if (!status) return [];
  const fields = status.split('\0');
  const entries = [];
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i];
    if (!field) continue;
    const code = field.slice(0, 2);
    entries.push({ code, path: field.slice(3) });
    // R (rename) and C (copy) always sit in the first status column and are
    // followed by one extra field — the origin path. Emit it too. A rename's
    // origin is marked: it is gone from the index and the disk, which a
    // restore has to put back, where a copy's origin still exists.
    if (code[0] === 'R' || code[0] === 'C') {
      const origin = fields[++i];
      if (origin) entries.push(code[0] === 'R' ? { code, path: origin, renameOrigin: true } : { code, path: origin });
    }
  }
  return entries;
}

export function gitStatusEntries(root = ROOT) {
  // Git collapses an untracked directory to a single entry by default. When
  // apply() checks out a tracked scaffold there, the next snapshot expands it
  // to the scaffold plus each user file. Comparing snapshots would report the
  // unchanged user files as new updater output, so keep the granularity stable.
  return parsePorcelainStatus(gitRawIn(root, 'status', '--porcelain', '-z', '--untracked-files=all'));
}

export function extractArrayFromSource(source, name) {
  source = source.replace(/(['"])(?:\\.|(?!\1)[\s\S])*\1|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g, (token) => (
    /^['"]/.test(token) ? token : token.replace(/[^\n]/g, ' ')
  ));
  const match = source.match(new RegExp(`const\\s+${name}\\s*=\\s*\\[([\\s\\S]*?)\\];`));
  if (!match) return [];
  return Array.from(match[1].matchAll(/['"]([^'"]+)['"]/g), (entry) => entry[1]);
}

/**
 * The SYSTEM_PATHS a commit ships, read from that commit's tree.
 *
 * Since #5554 the list lives in lib/update-manifest.mjs. A commit that has the
 * file is read from it and from nothing else: its update-system.mjs still
 * carries legacyParentManifest()'s short list, which is not the manifest.
 * A commit without the file predates the split, and its update-system.mjs
 * holds the whole list. An empty result is returned as-is so the caller's
 * missing-or-empty check refuses it; it never falls back to the other file,
 * and it throws when update-system.mjs turns out to hold the short list.
 *
 * @param {string} ref - A commit, branch or ref whose tree to read.
 * @param {{has?: (path: string) => boolean, show?: (path: string) => string}} [ctx]
 *   Test seams. `has` answers whether the tree has the file; `show` returns
 *   its contents and throws when it cannot.
 * @returns {{file: string, paths: string[]}} The file read, and its list.
 */
export function manifestSystemPathsAt(ref, ctx = {}) {
  const has = ctx.has ?? ((path) => {
    try {
      gitQuiet('cat-file', '-e', `${ref}:${path}`);
      return true;
    } catch {
      return false;
    }
  });
  const show = ctx.show ?? ((path) => git('show', `${ref}:${path}`));
  const file = has(MANIFEST_MODULE) ? MANIFEST_MODULE : 'update-system.mjs';
  const paths = extractArrayFromSource(show(file), 'SYSTEM_PATHS');
  // `has` answers false on any git error, not only on a missing file. A
  // pre-split update-system.mjs never lists the module, so one that does is
  // legacyParentManifest()'s short list on a commit whose module could not be
  // read. Throw: apply() and rollback() turn that into their fail-closed path.
  if (file !== MANIFEST_MODULE && paths.includes(MANIFEST_MODULE)) {
    throw new Error(`${ref} ships ${MANIFEST_MODULE} but it could not be read; refusing the short list in update-system.mjs`);
  }
  return { file, paths };
}

function mergePathLists(...lists) {
  const merged = [];
  const seen = new Set();
  for (const list of lists) {
    for (const path of list) {
      if (seen.has(path)) continue;
      seen.add(path);
      merged.push(path);
    }
  }
  return merged;
}

function normalizeRepoPath(value) {
  return String(value || '').replace(/\\/g, '/').replace(/^\.\//, '');
}

function pathMatchesManifest(file, entry) {
  const normalizedFile = normalizeRepoPath(file);
  const normalizedEntry = normalizeRepoPath(entry).replace(/\/$/, '');
  return normalizedFile === normalizedEntry || normalizedFile.startsWith(`${normalizedEntry}/`);
}

// Per-application generated CVs/cover letters that some installs save
// directly under `templates/` (the documented `templates/cv-{candidate}-
// {company-slug}.html` / `templates/cover-{candidate}-{company-slug}.html`
// convention — see modes/pdf.md / modes/_custom.md, #3636). These are user
// data, not system template files, but they sit inside the SAME directory as
// the real shipped templates (`cv-template.html`, `cv-template.zh-minimal.html`,
// `cover-letter-template.html`, ...), so the `templates/` directory-prefix
// entry in SYSTEM_PATHS can't tell them apart, and USER_PATHS' plain
// prefix/exact matching (pathMatchesManifest) can't either — both sides share
// the `templates/` prefix, so a prefix-based carve-out for one would swallow
// the other. This checks the basename shape instead of the directory.
//
// Every real system template file under templates/ is named `cv-template*`
// or `cover-letter-template*`; nothing generated from a real candidate/company
// slug collides with that, because the slug is never literally "template" /
// "letter-template". The one theoretical miss — a company slug that itself
// starts with "template" (e.g. "Template Corp") — leaves that one generated
// file classified as a system file, i.e. still exposed to the pre-#3636
// behavior. That is a no-op for safety (unchanged, not worsened) rather than
// a new failure mode, so it is an acceptable trade-off for a heuristic that
// needs no maintenance when new system template variants ship.
const GENERATED_CV_ARTIFACT_RE = /^templates\/cv-(?!template(?:[.-]|$))[^/]+\.html$/;
const GENERATED_COVER_ARTIFACT_RE = /^templates\/cover-(?!letter-template(?:[.-]|$))[^/]+\.html$/;

export function isGeneratedTemplateArtifact(file) {
  const normalized = normalizeRepoPath(file);
  return GENERATED_CV_ARTIFACT_RE.test(normalized) || GENERATED_COVER_ARTIFACT_RE.test(normalized);
}

// A user-authored named template variant, per cv-templates.mjs's own naming
// convention (KINDS.cv.prefix = 'cv-template', KINDS.cover.prefix =
// 'cover-letter-template'; parseFilename() there recognizes exactly this
// `<prefix>.<name>.<html|tex>` shape).
// Variants may be flat or live one level down in a template pack (#3202).
// Deliberately do not recurse further: cv-templates.mjs discovers packs only
// one level deep, and pack sections must not be classified as templates.
const TEMPLATE_VARIANT_RE = /^templates\/(?:[^/]+\/)?(cv-template|cover-letter-template)\.([a-z0-9-]+)\.(html|tex)$/;
const TEMPLATE_VARIANT_KIND = { 'cv-template': 'cv', 'cover-letter-template': 'cover' };

/**
 * Is `file` a named template variant this install's config/profile.yml has
 * configured as the active default?
 *
 * @param {string} file - repo-relative path.
 * @param {{cv?: string, cover?: string}} configuredVariants - kebab-case
 *   variant names read from config/profile.yml.
 */
export function isUserConfiguredTemplateVariant(file, configuredVariants = {}) {
  const match = normalizeRepoPath(file).match(TEMPLATE_VARIANT_RE);
  if (!match) return false;
  const kind = TEMPLATE_VARIANT_KIND[match[1]];
  const name = match[2];
  // One name per kind, or a list of them when several profiles are in play.
  const configured = [configuredVariants?.[kind]].flat();
  // "standard" resolves to the base template (without a named suffix), so
  // a leftover cv-template.standard.* / cover-letter-template.standard.* is
  // inactive and must remain eligible for stale-file pruning.
  return configured.some((candidate) => Boolean(candidate) && candidate !== 'standard' && candidate === name);
}

/**
 * Read the two profile keys needed by the updater without requiring js-yaml.
 * The self-reexec stage deliberately runs before dependencies are installed,
 * so this strict fallback must remain self-contained. Unsupported or ambiguous
 * syntax throws instead of silently disabling user-file protection.
 *
 * @param {string} source
 * @returns {{cv?: string, cover?: string}}
 */
export function configuredTemplateVariantsFromProfileSource(source) {
  const lines = String(source).replace(/\r\n/g, '\n').split('\n');
  const configuredVariants = {};

  const parseScalar = (raw, label) => {
    let value = raw.trim();
    if (!value) return null;
    let quote = null;
    for (let i = 0; i < value.length; i++) {
      const char = value[i];
      if (quote === '"' && char === '\\') {
        i++;
        continue;
      }
      if (char === quote) {
        if (quote === "'" && value[i + 1] === "'") {
          i++;
          continue;
        }
        quote = null;
        continue;
      }
      if (!quote && (char === '"' || char === "'")) {
        quote = char;
        continue;
      }
      if (!quote && char === '#' && (i === 0 || /\s/.test(value[i - 1]))) {
        value = value.slice(0, i).trimEnd();
        break;
      }
    }
    if (quote) throw new Error(`Unterminated quoted value for ${label}`);
    if (!value) return null;
    if (value.startsWith('"')) {
      try {
        const parsed = JSON.parse(value);
        if (typeof parsed !== 'string') throw new Error('not a string');
        return parsed;
      } catch (err) {
        throw new Error(`Unsupported quoted value for ${label}`, { cause: err });
      }
    }
    if (value.startsWith("'")) {
      if (!value.endsWith("'")) throw new Error(`Unterminated quoted value for ${label}`);
      return value.slice(1, -1).replace(/''/g, "'");
    }
    if (/^[\[\]{ }&*!|>@`]/.test(value)) {
      throw new Error(`Unsupported YAML value for ${label}`);
    }
    if (/^(?:null|~|true|false|yes|no|on|off|[-+]?\d+(?:\.\d+)?)$/i.test(value)) return null;
    return value;
  };

  for (const [section, kind] of [['cv', 'cv'], ['cover_letter', 'cover']]) {
    const header = new RegExp(`^${section}\\s*:(.*)$`);
    const starts = lines
      .map((line, index) => (header.test(line) ? index : -1))
      .filter((index) => index >= 0);
    if (starts.length > 1) throw new Error(`Duplicate top-level ${section} section`);
    if (starts.length === 0) continue;
    const start = starts[0];
    const headerTail = lines[start].match(header)[1].trim();
    if (headerTail && !headerTail.startsWith('#')) {
      throw new Error(`Unsupported inline YAML mapping for ${section}`);
    }
    const entries = [];
    for (let i = start + 1; i < lines.length; i++) {
      const line = lines[i];
      if (!line.trim() || line.trimStart().startsWith('#')) continue;
      if (/^\s*\t/.test(line)) throw new Error(`Unsupported tab indentation in ${section}`);
      const indent = line.match(/^ */)[0].length;
      if (indent === 0) break;
      const mapping = line.match(/^\s*([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
      if (mapping) entries.push({ indent, key: mapping[1], value: mapping[2] });
    }
    if (entries.length === 0) continue;
    const childIndent = Math.min(...entries.map((entry) => entry.indent));
    const templateEntries = entries.filter(
      (entry) => entry.indent === childIndent && entry.key === 'template',
    );
    if (templateEntries.length > 1) throw new Error(`Duplicate ${section}.template value`);
    if (templateEntries.length === 0) continue;
    const configured = parseScalar(templateEntries[0].value, `${section}.template`);
    if (!configured) continue;
    const normalized = String(configured)
      .trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    if (normalized && normalized !== 'standard') configuredVariants[kind] = normalized;
  }
  return configuredVariants;
}

/**
 * Resolve the user's configured named-template variants through the same
 * lazy import used by apply(). When the old-to-new self-reexec has no installed
 * js-yaml package yet, use the strict zero-dependency reader above rather than
 * degrading to an empty exemption set.
 *
 * @param {{profilePath?: string}} [options]
 * @returns {Promise<{cv?: string, cover?: string}>}
 */
export async function loadConfiguredTemplateVariants({ profilePath } = {}) {
  const configuredVariants = {};
  let templateModule;
  try {
    templateModule = await import('./cv-templates.mjs');
  } catch (err) {
    const expectedUrl = new URL('./cv-templates.mjs', import.meta.url).href;
    if (err?.code === 'ERR_MODULE_NOT_FOUND' && err?.url === expectedUrl) {
      // Very old targets may not ship cv-templates.mjs. Preserve the historical
      // no-exemption behavior only for that exact compatibility case.
      return configuredVariants;
    }
    // A local module cv-templates.mjs imports can be missing too. The re-exec
    // checkout list is built by the CLIENT updater, and one released before the
    // fallback-closure walk (#4999) checks out the new cv-templates.mjs without
    // the files it newly imports. The normal checkout supplies them, so read
    // the profile without cv-templates.mjs for this pass.
    const missingLocalModule = err?.code === 'ERR_MODULE_NOT_FOUND'
      && String(err?.url || '').startsWith('file:');
    if (missingLocalModule || (err?.code === 'ERR_MODULE_NOT_FOUND'
        && /Cannot find package ['"]js-yaml['"]/.test(err?.message || ''))) {
      if (!profilePath || !existsSync(profilePath)) return configuredVariants;
      return configuredTemplateVariantsFromProfileSource(readFileSync(profilePath, 'utf8'));
    }
    throw err;
  }
  const { loadProfileDefault, kebab } = templateModule;
  for (const kind of ['cv', 'cover']) {
    const options = profilePath ? { profilePath, strict: true } : { strict: true };
    const configured = loadProfileDefault(kind, options);
    const normalized = configured ? kebab(configured) : '';
    if (normalized && normalized !== 'standard') configuredVariants[kind] = normalized;
  }
  return configuredVariants;
}

/**
 * Find configured template variants whose local content would be overwritten
 * by the incoming tree. A configured name is not enough on its own: if the
 * local and upstream blobs are identical, checkout is harmless and should be
 * allowed to update the index normally.
 *
 * @param {string[]} localFiles - repo-relative files currently present locally.
 * @param {string[]} remoteFiles - repo-relative files present in upstream.
 * @param {{cv?: string, cover?: string}} configuredVariants - active defaults.
 * @param {Record<string, string>} localContents - local file contents.
 * @param {Record<string, string>} remoteContents - upstream file contents;
 *   a missing entry is treated as unsafe to overwrite.
 * @returns {string[]} configured variant paths to exclude from checkout.
 */
export function configuredTemplateVariantPathsToPreserve(
  localFiles,
  remoteFiles,
  configuredVariants = {},
  localContents = {},
  remoteContents = {},
) {
  const remote = new Set([...remoteFiles].map(normalizeRepoPath));
  const normalizeContent = (content) => String(content).replace(/\r\n/g, '\n');
  return [...new Set(localFiles.map(normalizeRepoPath))]
    .filter((file) => isUserConfiguredTemplateVariant(file, configuredVariants))
    .filter((file) => remote.has(file))
    .filter((file) => Object.prototype.hasOwnProperty.call(localContents, file))
    .filter((file) => !Object.prototype.hasOwnProperty.call(remoteContents, file)
      || normalizeContent(localContents[file]) !== normalizeContent(remoteContents[file]))
    .sort();
}

/**
 * Snapshot configured variant files from the user data root before checkout.
 * The callback keeps Git access in apply() while making the data-root read
 * directly testable without mutating the real repository.
 *
 * `profilePath` names the profile outright (apply() passes the one
 * CAREER_OPS_PROFILE selects); without it the profile is the one under `dataRoot`.
 * An unparsable profile stops the update, unless `tolerateUnreadableProfile` says
 * this one is not the profile in force: then it is skipped and reported in `warnings`.
 *
 * @param {{dataRoot?: string, profilePath?: string, tolerateUnreadableProfile?: boolean, remoteFiles?: string[], readRemoteContent?: (path: string) => string,
 *   readLocalContent?: (path: string) => string, localPathExists?: (path: string) => boolean}} options
 * @returns {Promise<{configuredVariants: object, warnings: string[], localFiles: string[], localContents: object, remoteContents: object, preservedPaths: string[]}>}
 */
export async function snapshotConfiguredTemplateVariants({
  dataRoot = ROOT,
  profilePath,
  tolerateUnreadableProfile = false,
  remoteFiles = [],
  readRemoteContent = () => null,
  readLocalContent = (path) => readFileSync(path, 'utf8'),
  localPathExists = existsSync,
} = {}) {
  let resolvedProfilePath = profilePath;
  if (!resolvedProfilePath) {
    try {
      resolvedProfilePath = (await import('./path-resolver.mjs')).getProfilePath(dataRoot);
    } catch {
      // Same compatibility case as apply(): without path-resolver.mjs the
      // profile falls through to cv-templates.mjs's own default.
    }
  }
  let configuredVariants;
  const warnings = [];
  try {
    configuredVariants = await loadConfiguredTemplateVariants({
      profilePath: resolvedProfilePath,
    });
  } catch (err) {
    if (!tolerateUnreadableProfile) throw err;
    configuredVariants = {};
    // The real reason, not "could not be parsed": a file-system error has a code
    // (EACCES) and a YAML error has its line and column in the first message line.
    const cause = err?.cause ?? err;
    const reason = cause?.code || String(cause?.message ?? cause).split('\n')[0];
    warnings.push(`The profile at ${resolvedProfilePath} could not be loaded (${reason}), so the template variants it names are not protected by this update.`);
  }
  const configuredVariantPaths = [];
  for (const [kind, name] of Object.entries(configuredVariants)) {
    const prefix = kind === 'cv' ? 'cv-template' : 'cover-letter-template';
    for (const extension of ['html', 'tex']) {
      configuredVariantPaths.push(`templates/${prefix}.${name}.${extension}`);
    }
  }
  // A configured template can live in a one-level pack. Remote paths are the
  // authoritative candidates that checkout could overwrite; include matching
  // packed variants alongside the historical flat fallback paths.
  for (const file of remoteFiles) {
    const normalized = normalizeRepoPath(file);
    if (isUserConfiguredTemplateVariant(normalized, configuredVariants)) {
      configuredVariantPaths.push(normalized);
    }
  }
  const uniqueConfiguredVariantPaths = [...new Set(configuredVariantPaths)];
  const localContents = {};
  const remoteContents = {};
  const localFiles = uniqueConfiguredVariantPaths.filter((file) => {
    const localPath = join(dataRoot, ...file.split('/'));
    try {
      localContents[file] = readLocalContent(localPath);
      return true;
    } catch (err) {
      if (localPathExists(localPath)) {
        throw new Error(
          `Configured template variant is unreadable: ${file}. Refusing to update because checkout could overwrite it.`,
          { cause: err },
        );
      }
      return false;
    }
  });
  for (const file of localFiles) {
    if (!remoteFiles.includes(file)) continue;
    try {
      const content = readRemoteContent(file);
      if (content !== null && content !== undefined) remoteContents[file] = content;
    } catch {
      // An unreadable blob is unsafe to overwrite. Its missing remoteContents
      // entry makes configuredTemplateVariantPathsToPreserve() fail closed.
    }
  }
  return {
    configuredVariants,
    warnings,
    localFiles,
    localContents,
    remoteContents,
    preservedPaths: configuredTemplateVariantPathsToPreserve(
      localFiles, remoteFiles, configuredVariants, localContents, remoteContents,
    ),
  };
}

/**
 * Environment for the self-reexec child. It runs with the checkout as its cwd, so
 * a relative CAREER_OPS_PROFILE would name another file there than in the user's
 * shell; the parent resolves it here and passes the absolute path.
 *
 * @returns {Promise<{CAREER_OPS_PROFILE?: string}>}
 */
export async function reexecProfileEnv() {
  try {
    const { hasProfileOverride, getProfilePath } = await import('./path-resolver.mjs');
    return hasProfileOverride() ? { CAREER_OPS_PROFILE: getProfilePath() } : {};
  } catch {
    return {}; // a target without path-resolver.mjs has no override to resolve
  }
}

/**
 * snapshotConfiguredTemplateVariants() for every profile that can choose a
 * variant. The templates directory belongs to the data root, but the profile in
 * force may be one CAREER_OPS_PROFILE names elsewhere while the data root keeps
 * its own, so a variant either of them selects has to survive the checkout.
 *
 * @param {{profilePaths: string[]}} options profile files to read, in order;
 *   the first is the profile in force and must parse, a later one that does not
 *   is skipped with a warning; the rest is snapshotConfiguredTemplateVariants()'s options
 * @returns {Promise<{configuredVariants: {cv?: string[], cover?: string[]}, warnings: string[], localFiles: string[], localContents: object, remoteContents: object, preservedPaths: string[]}>}
 */
export async function snapshotConfiguredTemplateVariantsAcrossProfiles({ profilePaths = [], ...options } = {}) {
  const merged = { configuredVariants: {}, warnings: [], localFiles: [], localContents: {}, remoteContents: {}, preservedPaths: [] };
  // No paths (path-resolver.mjs absent in an old target): one pass, the historical default.
  const distinct = [...new Set(profilePaths.length ? profilePaths : [undefined])];
  for (const [index, profilePath] of distinct.entries()) {
    const snapshot = await snapshotConfiguredTemplateVariants({ ...options, profilePath, tolerateUnreadableProfile: index > 0 });
    merged.warnings.push(...snapshot.warnings);
    for (const [kind, name] of Object.entries(snapshot.configuredVariants)) {
      merged.configuredVariants[kind] = [...new Set([...(merged.configuredVariants[kind] ?? []), name])];
    }
    merged.localFiles = [...new Set([...merged.localFiles, ...snapshot.localFiles])];
    Object.assign(merged.localContents, snapshot.localContents);
    Object.assign(merged.remoteContents, snapshot.remoteContents);
    merged.preservedPaths = [...new Set([...merged.preservedPaths, ...snapshot.preservedPaths])].sort();
  }
  return merged;
}

export function staleSystemFiles(localFiles, remoteFiles, systemPaths, userPaths = USER_PATHS, configuredVariants = {}) {
  const remote = new Set([...remoteFiles].map(normalizeRepoPath));
  if (remote.size === 0) return [];
  return [...localFiles]
    .map(normalizeRepoPath)
    .filter((file) => !remote.has(file))
    .filter((file) => systemPaths.some((entry) => pathMatchesManifest(file, entry)))
    .filter((file) => !userPaths.some((entry) => pathMatchesManifest(file, entry)))
    .filter((file) => !isGeneratedTemplateArtifact(file))
    .filter((file) => !isUserConfiguredTemplateVariant(file, configuredVariants));
}

// A stale-file prune candidate can still be load-bearing for a file this same
// run just decided to KEEP because the user modified it (see
// `locallyModifiedSystemFiles` + the `preservedPaths` handling in `apply()`) —
// e.g. a user's custom CV template referencing a font file upstream no longer
// ships. Deleting the referenced asset out from under a preserved file leaves
// the preserved file silently broken (missing font, broken image) even though
// the file itself survived. Scoped to preserved HTML/CSS/TeX files' on-disk
// content, since those are the only preserved file types known to reference
// other system files by relative path. `roots` lets apply() inspect both the
// code checkout and an external CAREER_OPS_ROOT without treating a missing
// directory in either location as fatal.
export function isReferencedByPreservedFile(
  candidatePath,
  preservedPaths,
  readFile = (path) => readFileSync(path, 'utf-8'),
  roots = [ROOT],
) {
  const basename = normalizeRepoPath(candidatePath).split('/').pop();
  if (!basename) return false;
  return preservedPaths.some((preservedPath) => {
    if (!/\.(html|css|tex)$/i.test(preservedPath)) return false;
    return roots.some((root) => {
      try {
        return readFile(join(root, ...preservedPath.split('/'))).includes(basename);
      } catch {
        return false;
      }
    });
  });
}

// A stale-file prune candidate may never have been an upstream file at all.
// `staleSystemFiles()` selects on "absent from upstream's CURRENT tree", which
// cannot tell a file upstream retired from a file upstream never carried — a
// provider, test or registry entry a fork added under one of the ~50
// directory-prefix SYSTEM_PATHS entries (`providers/`, `tests/`, `templates/`,
// `docs/`, `modes/*/`, ...). Both are "local, not in the new tree", and the
// prune deleted both (#3971; same root cause as #3636 and #3696 on a third
// surface, where no USER_PATHS carve-out applies because the file genuinely IS
// system-layer, and no filename shape distinguishes it — a fork's
// `providers/acme.mjs` is spelled exactly like a shipped provider).
//
// Upstream's HISTORY settles it, and `apply()` already fetched it: a path that
// appears in no commit reachable from the fetched ref was never shipped, so its
// absence from the current tree is not evidence of anything. A path that DOES
// appear there, but is gone now, is a real removal and still prunes — including
// the case of a file upstream MOVED (its old path is in history), which is why
// this does not simply disable the feature.
//
// Fails safe: pruning requires positive proof the file was shipped. On a
// shallow clone the walk returns empty, and on a broken ref it throws; both
// answer "not proven", so the file is kept.
// Keeping a retired file is a cosmetic regression (#2532); deleting a fork's
// source file is not recoverable from the update itself.
export function wasEverShippedUpstream(candidatePath, ref = 'FETCH_HEAD', revList = (...args) => gitQuiet(...args)) {
  const file = normalizeRepoPath(candidatePath);
  if (!file) return false;
  try {
    // --literal-pathspecs: `-- <path>` is a PATHSPEC, so a tracked filename
    // containing glob metacharacters would be matched as a pattern. A local
    // `modes/_share[a-z].md` matches upstream's `modes/_shared.md`, reads as
    // "shipped", and is pruned — the exact deletion this function prevents.
    return revList('--literal-pathspecs', 'rev-list', '--max-count=1', ref, '--', file) !== '';
  } catch {
    // No evidence either way. The caller prunes only on a TRUE return, so
    // false is the safe answer: pruning requires positive proof the file was
    // shipped, never the mere absence of a usable answer.
    return false;
  }
}

// Files the self-reexec stage must check out so the TARGET update-system.mjs
// and its pre-checkout dynamic imports can load. resolveReexecCheckout derives
// static imports from the fetched source; this list covers literal dynamic
// imports and their local dependencies because the parser cannot see them,
// and the manifest the target reads from disk at load (MANIFEST_MODULE), so
// the child's local SYSTEM_PATHS is the target's own list.
export const REEXEC_FALLBACK_FILES = [
  'update-system.mjs',
  'lib/update-manifest.mjs',
  'scaffolder/bin/skill-entrypoints.mjs',
  'cv-templates.mjs',
  'lib/is-main-module.mjs',
  'path-resolver.mjs',
];

// Extracts static relative import/export specifiers ('./x.mjs', '../y.mjs')
// from ESM source. Bare ('node:fs') and package ('js-yaml') specifiers are
// ignored — only on-disk relative modules need to exist before re-exec.
export function relativeImportSpecifiers(source) {
  const specs = new Set();
  const fromRe = /\b(?:import|export)\b[^;]*?\bfrom\s*['"]([^'"]+)['"]/g;
  const bareRe = /\bimport\s*['"]([^'"]+)['"]/g;
  let match;
  while ((match = fromRe.exec(source))) specs.add(match[1]);
  while ((match = bareRe.exec(source))) specs.add(match[1]);
  return [...specs].filter((spec) => spec.startsWith('.'));
}

// Resolves the relative-import closure of `entry` within a git ref and returns
// the repo-relative paths (forward-slash, Windows-safe) the re-exec stage must
// check out. Only files actually present in the ref are returned; the known
// fallback files are appended defensively. This generalizes the previously
// hardcoded checkout list so a future new top-level import can't reintroduce
// the self-reexec ERR_MODULE_NOT_FOUND crash (issue #1245).
//
// The fallback files are WALKED, not just appended: they are loaded by the target
// updater too, so their own static imports must be on disk before the re-exec.
// Appending them unwalked crashed the v1.35.0 → v1.36.0 jump, when cv-templates.mjs
// gained `import … from './lib/template-manifest.mjs'` (#4999).
//
// `readAt(file)` returns the file's source in `ref` and throws when it is absent;
// it is a seam so the closure rule is unit-testable without a repo.
export function resolveReexecCheckout(ref, entry, readAt = (file) => git('show', `${ref}:${file}`)) {
  const visited = new Set();
  const order = [];
  // Popped last-in-first-out: the entry's closure first, then each fallback's, in list order.
  const stack = [...REEXEC_FALLBACK_FILES].reverse();
  stack.push(entry);
  while (stack.length) {
    const file = stack.pop();
    if (visited.has(file)) continue;
    visited.add(file);
    let source;
    try {
      source = readAt(file);
    } catch {
      continue; // absent in this ref (e.g. a fallback an older version lacks) — nothing to check out
    }
    order.push(file);
    const dir = pathPosix.dirname(file);
    for (const spec of relativeImportSpecifiers(source)) {
      stack.push(pathPosix.join(dir, spec));
    }
  }
  return order;
}

function repoPath(root, path) {
  return join(root, ...path.split('/'));
}

export function prepareMaterializedSkillEntrypointsForStage(paths, root = ROOT) {
  const prepared = [];
  for (const path of paths) {
    const entry = gitIn(root, 'ls-files', '-s', '--', path);
    if (!entry) continue;

    const mode = entry.split(/\s+/, 1)[0];
    if (mode === '120000') {
      gitIn(root, 'rm', '--cached', '-f', '--', path);
    }
    prepared.push(path);
  }
  return prepared;
}

/**
 * Does the COMMITTED system tree differ between `upstreamRef` and HEAD?
 *
 * check() needs this to tell two apart-shaped situations that both look like
 * "HEAD ≠ upstream main":
 *
 *   1. apply() ran successfully at the current version. It checks out
 *      upstream content and commits it as a NEW local commit, so HEAD can
 *      never equal upstream main's SHA again — SHA inequality alone is the
 *      steady state of every healthy install, not drift.
 *   2. Upstream changed system files this install has not adopted. That is
 *      real drift worth surfacing (#2630).
 *
 * Only content settles it: a ref-to-ref diff scoped to the system paths.
 * Compared against the COMMITTED state (HEAD), deliberately not the working
 * tree — uncommitted local edits to system files are the preserved-edit case
 * apply() already handles with .bak + messaging (#2337), not an update
 * waiting to happen.
 *
 * `--ignore-cr-at-eol`: a file whose only difference is a CRLF/LF line ending
 * must not read as drift. Installs that last synced before `.gitattributes`
 * was introduced carry pre-renormalization blobs that differ from upstream by
 * line endings alone (#2817 — same rationale as locallyModifiedSystemFiles).
 *
 * Failure is conservative by design: an unreadable ref or a git error throws
 * inside the diff and reads as drift, which preserves the pre-fix behavior
 * whenever content cannot be verified.
 *
 * @param {string[]} systemPaths - Pathspecs scoping the diff (SYSTEM_PATHS).
 * @param {string} [upstreamRef='FETCH_HEAD'] - Ref holding upstream content.
 * @param {{git?: (...args: string[]) => string}} [ctx] - Test seam: override
 *   the git runner (defaults to the module-level git() against ROOT).
 * @returns {boolean} True when committed system content differs (or cannot
 *   be proven identical); false when the trees match.
 */
export function systemTreeDiffers(systemPaths, upstreamRef = 'FETCH_HEAD', ctx = {}) {
  const runGit = ctx.git || git;
  if (!systemPaths || systemPaths.length === 0) return false;
  try {
    // --quiet: exit 0 when identical; exit 1 when they differ, which
    // execFileSync surfaces as a throw — indistinguishable here from any
    // other failure, and every throw lands on the conservative answer.
    runGit('diff', '--quiet', '--ignore-cr-at-eol', upstreamRef, 'HEAD', '--', ...systemPaths);
    return false;
  } catch {
    return true;
  }
}

/**
 * Pathspecs for systemTreeDiffers()'s drift diff, with the CLI skill
 * entrypoints excluded (#3149, second cause).
 *
 * Upstream ships those entrypoints (`.claude/skills/career-ops/SKILL.md` and
 * its siblings) as symlinks (git mode 120000) pointing at
 * `.agents/skills/career-ops/SKILL.md`. On a filesystem without symlink
 * support (core.symlinks=false — mostly Windows), apply() materializes a
 * REAL copy of that file's content in their place and commits it (logged as
 * "Materialized N skill entrypoint(s)..."), because the install genuinely
 * needs a real file there — see ensureSkillEntrypoints(). That materialized
 * blob's mode and content can then never equal upstream's symlink blob
 * again: the two are, by design, different git objects forever after. A
 * plain content diff over SYSTEM_PATHS therefore reported drift on every
 * such install, on every check, permanently — the false positive never
 * clears, unlike ordinary drift which a re-`apply()` resolves.
 *
 * Excluding these paths from the comparison hides nothing: the materialized
 * content is a byte-for-byte copy of `.agents/skills/career-ops/SKILL.md`,
 * which SYSTEM_PATHS already covers via the `.agents/` entry, so a genuine
 * upstream change to the skill document still surfaces there. A change to
 * the entrypoint MECHANISM itself (the pointer paths in
 * scaffolder/bin/skill-entrypoints.mjs) is caught too, via the `scaffolder/`
 * SYSTEM_PATHS entry.
 *
 * Uses git's `:(exclude)` pathspec magic rather than dropping the parent
 * directory entries (e.g. `.claude/skills/`) wholesale, so a real change to
 * some OTHER file added later under one of those directories still reports
 * as drift.
 *
 * @param {string[]} systemPaths - SYSTEM_PATHS (or a test's substitute).
 * @param {{path: string}[]} skillEntrypoints - SKILL_ENTRYPOINTS-shaped list.
 * @returns {string[]} systemPaths with one `:(exclude)<path>` pathspec
 *   appended per entrypoint.
 */
export function driftPathspecExcludingSkillEntrypoints(systemPaths, skillEntrypoints) {
  const excludes = (skillEntrypoints || []).map((entry) => `:(exclude)${entry.path}`);
  return [...systemPaths, ...excludes];
}

/**
 * Use the pending snapshot only while it matches the queried index or worktree
 * paths. Manual discard must fall back to normal local-edit attribution.
 * Keep a mismatched ref: a stash/pop round trip can restore the snapshot after
 * an intervening updater run. Commit and rollback clear it instead.
 *
 * @param {Function} runGit - Git runner (injectable for tests).
 * @param {string[]} paths - Pathspecs the caller is asking about.
 * @returns {string|null} Commit to use as the baseline, or null.
 */
export function stagedUpdateBaseline(runGit, paths) {
  let ref;
  try {
    ref = runGit('rev-parse', '--verify', '--quiet', `${STAGED_UPDATE_REF}^{commit}`).trim();
  } catch {
    return null; // No withheld update recorded — the normal case.
  }
  if (!ref) return null;
  // Scope checks to the queried paths so unrelated staged work is ignored.
  // Index match permits later worktree edits; worktree match permits stash pop
  // to restore the snapshot unstaged. Either suffices for attribution below.
  for (const check of [
    () => runGit('diff-index', '--cached', '--quiet', ref, '--', ...paths),
    () => runGit('diff', '--quiet', ref, '--', ...paths),
  ]) {
    try {
      check();
      return ref;
    } catch {
      // Try the next one.
    }
  }
  // Neither matches; retain the ref for a possible stash pop.
  return null;
}

/**
 * System-layer files this install changed locally that the update is about to
 * overwrite (#2337).
 *
 * apply() checks out every SYSTEM_PATHS entry from the upstream ref — a raw
 * checkout, not a merge — so a local fix to a system file is discarded with no
 * diff, no warning, and no list. The system layer stays system-owned (this is
 * NOT a merge, by design); the point is telling people what they are about to
 * lose.
 *
 * A file is reported only when it can be ATTRIBUTED to a local edit, which
 * takes two steps:
 *
 *   1. The candidate set is the difference from the last state the install is
 *      known to have started from: the commit it shares with upstream
 *      (merge-base), or, when the two histories share nothing at all (a fresh
 *      `git init` copy, a shallow clone), the install's own first commit. A
 *      copy with no local edits therefore reports nothing, even though every
 *      file upstream has changed since differs from upstream.
 *   2. Each candidate is attributed to whichever side last wrote it, by two
 *      batched history lookups:
 *      - an update commit that changed the file: reported only while the
 *        worktree still differs from the version that update installed. Equal
 *        content is upstream's own version, so the checkout costs nothing
 *        (#3094); a preserved customization is folded into the update commit
 *        WITHOUT a change, which is why the comparison is per file and not per
 *        update (#4170);
 *      - no update commit ever changed the file: reported unless upstream
 *        published that exact content for the path since the merge-base. That
 *        is a fix upstream adopted identically and has since moved past, where
 *        the content is upstream's now and the file must keep updating instead
 *        of staying pinned. Anything else is the user's.
 *
 * @param {string[]} paths - manifest entries (files or `dir/` prefixes).
 * @param {string} upstreamRef - Ref being checked out; apply passes its pinned target commit.
 * @param {{git?: Function}} [ctx] - injectable git runner, for tests.
 * @returns {string[]} repo-relative file paths, sorted.
 */
export function locallyModifiedSystemFiles(paths, upstreamRef = 'FETCH_HEAD', ctx = {}) {
  const runGit = ctx.git || git;
  if (!paths || paths.length === 0) return [];

  const diffNames = (ref) => {
    try {
      // `--ignore-cr-at-eol`: a file whose only difference is a CRLF/LF line
      // ending must not read as a local edit. Installs that last synced before
      // `.gitattributes` was introduced (80d104f9) have a merge-base predating
      // it, so every text file not renormalized in that commit differs from the
      // baseline by line endings alone — which otherwise flags ~150 untouched
      // files and silently no-ops the whole update (#2817). This ignores only
      // the carriage return at end of line, so a genuine trailing-whitespace or
      // content edit is still detected.
      //
      // `--numstat`, deliberately, NOT `--name-only`: `--name-only` can list a
      // path on the blob-OID comparison alone, before the textual diff runs, so
      // a CRLF/LF-only file survives `--ignore-cr-at-eol` and the guard leaks
      // right back. `--numstat` forces the textual diff, so the ignore rule is
      // actually applied and a CR-only file drops out of the output entirely.
      // The path is field 3 (a binary file renders as `-\t-\tpath`, still field
      // 3). Reads less obviously than `--name-only`; keep it as-is.
      return runGit('diff', '--ignore-cr-at-eol', '--numstat', ref, '--', ...paths)
        .split('\n').map((l) => l.trim()).filter(Boolean)
        .map((l) => l.split('\t')[2]).filter(Boolean);
    } catch {
      // An unreadable ref (shallow clone, unrelated histories) must never abort
      // the update — it degrades the warning, not the checkout.
      return [];
    }
  };

  // The baseline has to answer "did this install change the file", not "did
  // anything change since the last update". merge-base is the exact answer
  // while the two histories share commits. When they share nothing at all (a
  // fresh `git init` copy, a shallow clone) the install's own first commit is
  // what it started from, and is used instead. The upstream difference is NOT
  // a usable fallback here: in a copy with no local edits every file upstream
  // has touched since reads as different from upstream, gets preserved, and
  // never updates again without `--force`. installBaseline() is shared with
  // the overlay merge's last-resort ancestor (#4326).
  const { mergeBase, baseline } = installBaseline(upstreamRef, runGit);
  // A pending snapshot identifies files delivered by the withheld update,
  // not a replacement for the install's history baseline. Preserved local
  // customizations must remain candidates even when the snapshot carries them.
  const stagedBaseline = stagedUpdateBaseline(runGit, paths);

  const differsFromUpstream = new Set(diffNames(upstreamRef));
  // No readable history at all leaves the previous `HEAD` fallback: it diffs
  // against the working tree, so it finds uncommitted edits only, and the
  // attribution below then has no history to consult.
  const changedLocally = new Set(diffNames(baseline || 'HEAD'));

  if (changedLocally.size > 0) {
    const localRange = baseline ? `${baseline}..HEAD` : 'HEAD';

    // One walk of the install's own history answers, for every candidate at
    // once, which update commit (if any) last CHANGED the file. A preserved
    // path is skipped by the checkout, so an update commit that changed a file
    // installed upstream's content there; one that merely carried the user's
    // file along does not list it (#4170).
    const deliveredBy = new Map();
    try {
      const log = runGit(
        'log', '--name-only', '--format=%x1e%H',
        '--grep=^chore: auto-update system files', localRange, '--', ...paths,
      );
      let commit = null;
      for (const raw of log.split('\n')) {
        const line = raw.trim();
        if (!line) continue;
        if (line.startsWith('\x1e')) {
          commit = line.slice(1).trim() || null;
          continue;
        }
        if (commit && changedLocally.has(line) && !deliveredBy.has(line)) {
          deliveredBy.set(line, commit);
        }
      }
    } catch {
      // Unreadable history (shallow clone): report the candidates rather than
      // guess, same degradation contract as diffNames.
    }

    if (stagedBaseline) {
      try {
        const message = runGit('log', '-1', '--format=%B', stagedBaseline);
        const marker = message.split('\n').find(line => line.startsWith('Career-Ops-Preserved: '));
        const preserved = new Set(marker ? JSON.parse(marker.slice('Career-Ops-Preserved: '.length)) : []);
        const delivered = runGit(
          'diff-tree', '--no-commit-id', '--name-only', '-r', stagedBaseline, '--', ...paths,
        ).split('\n').map(line => line.trim()).filter(Boolean);
        for (const file of delivered) {
          if (changedLocally.has(file) && !preserved.has(file)) deliveredBy.set(file, stagedBaseline);
        }
      } catch {
        // Unreadable snapshot metadata keeps the ordinary attribution.
      }
    }

    // Compare each candidate against the update commit that installed it,
    // grouped so the number of diffs is the number of DISTINCT update commits,
    // not the number of files. Identical content means the merge-base
    // difference is the update's own work, not a local edit.
    const byCommit = new Map();
    for (const [file, commit] of deliveredBy) {
      if (!byCommit.has(commit)) byCommit.set(commit, []);
      byCommit.get(commit).push(file);
    }
    for (const [commit, files] of byCommit) {
      try {
        // Batched: one update commit can deliver over a thousand files, and
        // naming them all in one call overflows a Windows command line (#5103).
        const stat = argvBatches(files)
          .map((batch) => runGit('diff', '--ignore-cr-at-eol', '--numstat', commit, '--', ...batch))
          .join('\n');
        const stillDiffers = new Set(
          stat.split('\n').map((l) => l.trim()).filter(Boolean)
            .map((l) => l.split('\t')[2]).filter(Boolean),
        );
        for (const file of files) {
          if (!stillDiffers.has(file)) changedLocally.delete(file);
        }
      } catch {
        // An unreadable comparison keeps the candidates: over-report.
      }
    }

    // Files an update delivered that still differ from what it delivered. The
    // content is upstream's when upstream published it AFTER the delivered
    // version: the install took a newer upstream file ahead of a release, in a
    // commit of its own. Reporting it preserves it, the next update commit then
    // does not change it, and the delivered version stays the reference on
    // every later update, so the file never updates again. The direction
    // matters: content upstream published BEFORE the delivered version is a
    // revert the user chose, and stays reported (#3129).
    const deliveredDiffers = [...changedLocally].filter((file) => deliveredBy.has(file));
    if (deliveredDiffers.length > 0) {
      try {
        // Mode and blob each update commit installed, per file. A version is
        // matched on both, so upstream's content with a mode upstream never
        // shipped (a local chmod) stays the user's (#6891 review).
        const deliveredVersion = new Map();
        for (const [commit, files] of byCommit) {
          const pending = files.filter((file) => changedLocally.has(file));
          for (const batch of argvBatches(pending)) {
            for (const line of runGit('ls-tree', '-r', '--full-tree', commit, '--', ...batch).split('\n')) {
              const tab = line.indexOf('\t');
              if (tab < 0) continue;
              const [mode, , sha] = line.slice(0, tab).split(' ');
              deliveredVersion.set(line.slice(tab + 1), `${mode} ${sha}`);
            }
          }
        }
        // `mode sha` of the new side of a `--raw` line, or null for a zero sha:
        // a deletion, or a worktree file git did not hash, which stays reported.
        const rawVersion = (line) => {
          const parts = line.slice(0, line.indexOf('\t')).split(' ');
          return parts[3] && !/^0+$/.test(parts[3]) ? `${parts[1]} ${parts[3]}` : null;
        };
        const worktreeVersion = new Map();
        for (const batch of argvBatches(deliveredDiffers)) {
          for (const line of runGit('diff', '--raw', '--no-abbrev', '--no-renames', upstreamRef, '--', ...batch).split('\n')) {
            if (!line.startsWith(':')) continue;
            const version = rawVersion(line);
            if (version) worktreeVersion.set(line.slice(line.indexOf('\t') + 1), version);
          }
        }
        // The commits that published each version of each path upstream. A
        // merge is diffed against its first parent, so a version that exists
        // only as a merge's resolution is attributed to that merge. Git older
        // than 2.31 has no --diff-merges, and the throw keeps the candidates.
        const publishedRange = mergeBase ? `${mergeBase}..${upstreamRef}` : upstreamRef;
        const publishedBy = new Map();
        for (const batch of argvBatches(deliveredDiffers)) {
          const log = runGit('log', '--diff-merges=first-parent', '--raw', '--no-abbrev', '--no-renames', '--format=%x1e%H', publishedRange, '--', ...batch);
          let commit = null;
          for (const line of log.split('\n')) {
            if (line.startsWith('\x1e')) {
              commit = line.slice(1).trim();
              continue;
            }
            if (!commit || !line.startsWith(':')) continue;
            const version = rawVersion(line);
            if (!version) continue;
            const path = line.slice(line.indexOf('\t') + 1);
            if (!publishedBy.has(path)) publishedBy.set(path, new Map());
            const byVersion = publishedBy.get(path);
            if (!byVersion.has(version)) byVersion.set(version, new Set());
            byVersion.get(version).add(commit);
          }
        }
        const isAncestor = (older, newer) => {
          try {
            runGit('merge-base', '--is-ancestor', older, newer);
            return true;
          } catch {
            return false;
          }
        };
        for (const file of deliveredDiffers) {
          // Both versions must be found upstream: without the delivered one,
          // newer and older cannot be told apart, and over-reporting is the
          // safe side.
          const versions = publishedBy.get(file);
          const delivered = versions?.get(deliveredVersion.get(file));
          const taken = versions?.get(worktreeVersion.get(file));
          if (!delivered || !taken) continue;
          // Newer means published on history that already held the delivered
          // version: a commit that published it is an ancestor of one that
          // published the worktree's. Position in a log listing cannot say
          // this once a merge joins two lines of history (#6891 review).
          const newer = [...taken].some((t) => [...delivered].some((d) => d !== t && isAncestor(d, t)));
          if (newer) changedLocally.delete(file);
        }
      } catch {
        // Unreadable history keeps the candidates: over-report.
      }
    }

    // Files no update commit ever changed. Upstream's own history decides
    // whether the current content is still attributable to the user: content
    // that upstream published for the path since the merge-base is upstream's
    // (a fix it adopted identically and has since moved past), and only
    // content upstream never shipped is the user's.
    const undelivered = [...changedLocally].filter((file) => !deliveredBy.has(file));
    if (undelivered.length > 0) {
      const publishedRange = mergeBase ? `${mergeBase}..${upstreamRef}` : upstreamRef;
      // `path -> Set<blob sha>` from a raw diff/log dump. Field 3 is the new
      // side: the worktree for `git diff`, the commit's own version for
      // `git log --raw`. `--no-abbrev` because the two dumps are compared
      // against each other, and abbreviated shas are only comparable within
      // one dump. Zero shas (additions and deletions) are skipped.
      const rawShas = (text) => {
        const map = new Map();
        for (const raw of text.split('\n')) {
          if (!raw.startsWith(':')) continue;
          const parts = raw.split('\t')[0].split(' ');
          const path = raw.slice(raw.indexOf('\t') + 1);
          const sha = parts[3];
          if (!path || !sha || /^0+$/.test(sha)) continue;
          if (!map.has(path)) map.set(path, new Set());
          map.get(path).add(sha);
        }
        return map;
      };
      let worktreeShas = null;
      let publishedShas = null;
      // Both dumps are batched for the same reason as the numstat above
      // (#5103); rawShas accumulates per path, so joined output parses whole.
      const batches = argvBatches(undelivered);
      try {
        worktreeShas = rawShas(batches.map((batch) => runGit(
          'diff', '--raw', '--no-abbrev', '--no-renames', upstreamRef, '--', ...batch,
        )).join('\n'));
      } catch {
        worktreeShas = null;
      }
      try {
        publishedShas = rawShas(batches.map((batch) => runGit(
          'log', '--raw', '--no-abbrev', '--no-renames', '--format=%x1e%H', publishedRange, '--', ...batch,
        )).join('\n'));
      } catch {
        publishedShas = null;
      }
      if (worktreeShas && publishedShas) {
        for (const file of undelivered) {
          const worktree = worktreeShas.get(file);
          const published = publishedShas.get(file);
          if (!worktree || !published) continue;
          for (const sha of worktree) {
            if (published.has(sha)) {
              changedLocally.delete(file);
              break;
            }
          }
        }
      }
    }
  }

  const atRisk = [...changedLocally].filter((file) => differsFromUpstream.has(file));

  // `git diff` never lists untracked files, and --exclude-standard also hides
  // ignored ones even though checkout overwrites them too. Enumerate only
  // upstream filenames, then subtract the index: this finds both kinds of
  // collision without walking large ignored directories such as node_modules.
  try {
    const tracked = new Set(runGit('ls-files', '-z', '--', ...paths).split('\0').filter(Boolean));
    const upstreamFiles = runGit('ls-tree', '-r', '--name-only', '-z', upstreamRef, '--', ...paths)
      .split('\0').filter(Boolean);
    for (const file of upstreamFiles) {
      if (!tracked.has(file)) atRisk.push(file);
    }
  } catch {
    // Same degradation contract as diffNames: a warning we cannot compute must
    // never abort the update.
  }

  // A path that is not on disk cannot be overwritten, so it is not at risk.
  // `git diff --name-only` lists DELETIONS, so a system file the user removed
  // landed in both sets above and was then "preserved" — excluded from the
  // checkout, which is exactly what stops it being restored. The update printed
  // `Keeping your versions` about a file that does not exist, failed to write
  // its `.bak` with ENOENT, and exited 1 telling the user to run apply again;
  // re-running reproduces the same state, so the install stayed stuck. Filtering
  // here also gives the `.bak` failure branch back its single meaning: a backup
  // that genuinely could not be written (permissions, full disk).
  //
  // A generated per-application CV/cover-letter under templates/ (#3636) has
  // no upstream counterpart by construction, so it always "differs from
  // upstream" here — without this filter every one of a user's generated CVs
  // would be reported as a locally-modified system file about to be
  // overwritten and get a needless `.bak` copy written next to it.
  const root = ctx.root || ROOT;
  return [...new Set(atRisk)]
    .filter((file) => existsSync(join(root, ...file.split('/'))))
    .filter((file) => !isGeneratedTemplateArtifact(file))
    .sort();
}

/**
 * True when checking out `path` from upstream with `preservedPaths` excluded
 * would leave nothing to check out — i.e. `path` itself is (for a single
 * file) or entirely consists of (for a `dir/`-suffixed directory) preserved
 * content. apply()'s checkout loop uses this to skip such an entry outright:
 * `git checkout <target-ref> -- <path> :(exclude)<path>` errors with "did not
 * match any file(s)" when the exclusions cancel the whole pathspec, and that
 * error is indistinguishable from a genuine checkout failure at the call
 * site, so it would abort the entire update over a file the user asked to
 * keep.
 *
 * A single-file `path` that exactly matches a preserved entry is fully
 * preserved by definition — the match IS the file's only content, so no
 * upstream lookup can add information. Only a directory `path` needs the
 * upstream ls-tree lookup, to confirm EVERY file it would check out is
 * preserved.
 *
 * Tri-state, because for a directory the ls-tree lookup can fail and `false`
 * would then mean two different things (#3824):
 *
 *   - `true`    — nothing is left to check out; apply() skips the entry.
 *   - `false`   — real upstream content is not preserved; apply() checks it
 *                 out and any error it hits is a genuine failure.
 *   - `'unknown'` — the directory's upstream content could not be enumerated
 *                 (unreadable ls-tree). apply() still checks it out, but a
 *                 "did not match any file(s)" cancel-out error is then benign:
 *                 the directory may in fact have been fully preserved, and
 *                 that is not distinguishable here from a real failure without
 *                 matching git's stderr at the call site.
 *
 * One limit is deliberate, raised in review of #3781: the single-file
 * shortcut diverges from the pre-extraction inline check for a preserved file
 * ABSENT from the target tree (that check fell through to the real checkout and
 * listed the path in apply()'s "Skipped N path(s) absent upstream" summary;
 * this returns true and skips it silently). Unreachable while preserved paths
 * come from `locallyModifiedSystemFiles`, which only reports files that exist
 * upstream, but a future caller sourcing preservedPaths another way would hit
 * it.
 *
 * @param {string} path - a SYSTEM_PATHS entry, file or `dir/`-suffixed directory.
 * @param {string[]} preservedPaths - files this run is keeping local content for.
 * @param {Set<string>} preservedSet - the same paths, as a Set, for lookup.
 * @param {string} ref - the commit the caller is checking out from. Required and
 *   without a default on purpose: this predicate decides whether to skip a
 *   checkout, so it has to read the very tree that checkout would read. A
 *   `'FETCH_HEAD'` default would let a caller silently ask a different tree than
 *   the one it installs (#3052).
 * @param {{git?: Function}} [ctx] - injection point for tests; defaults to gitQuiet.
 * @returns {boolean | 'unknown'}
 */
export function pathFullyPreserved(path, preservedPaths, preservedSet, ref, ctx = {}) {
  if (preservedSet.size === 0) return false;
  const runGitQuiet = ctx.git || gitQuiet;
  const isDirectory = path.endsWith('/');
  // A slashless entry can still claim a directory: the validators accept that
  // spelling, so a preserved file under `entry/` marks the directory case,
  // while an exact match marks the file case. preservedPaths describe the
  // LOCAL tree; when the TARGET ships the other kind, the caller's
  // preservedCheckoutCollision() check has already refused the entry before
  // this skip can hide it.
  const preservedHere = isDirectory
    ? preservedPaths.filter((f) => f.startsWith(path))
    : preservedPaths.filter((f) => f === path || f.startsWith(`${path}/`));
  if (preservedHere.length === 0) return false;
  // An exactly preserved file skips WITHOUT an upstream lookup: the string
  // match already proves the local content stays, and the lookup both cost a
  // round-trip per preserved file and broke the update when it failed (#2337
  // / test 9b). A target directory in the file's place never reaches here —
  // the collision check runs first at every call site that holds the listing.
  if (!isDirectory && preservedHere.includes(path)) return true;
  let upstreamFiles = [];
  try {
    upstreamFiles = runGitQuiet('ls-tree', '-r', '--name-only', ref, '--', path)
      .split('\n').map((f) => f.trim()).filter(Boolean);
  } catch {
    // Can't enumerate the directory's upstream content: it might be fully
    // preserved (skip) or not (check out). The call site checks it out and
    // treats a cancel-out error as benign — see checkoutErrorIsBenign.
    return 'unknown';
  }
  return upstreamFiles.length > 0 && upstreamFiles.every((f) => preservedSet.has(f));
}

// git's pathspec cancel-out message. `git checkout <ref> -- <dir>/ :(exclude)…`
// prints `error: pathspec '<dir>/' did not match any file(s) known to git` when
// the exclusions leave nothing to check out. Match loosely: the wording has
// been stable for years but the quoting and the "known to git" tail vary.
const PATHSPEC_CANCELLED_RE = /did not match any file/i;

/**
 * Whether a checkout error thrown inside apply()'s per-path loop is a benign
 * skip rather than a real failure that must abort the update.
 *
 * Two benign shapes:
 *   - `absentUpstream` — the path is genuinely gone from the target tree (a stale
 *     SYSTEM_PATHS entry such as an old `.gemini/commands/` directory).
 *   - a `pathFullyPreserved` result of `'unknown'` paired with git's pathspec
 *     cancel-out message — the directory's upstream content could not be
 *     enumerated up front, the exclusion pathspecs cancelled the whole
 *     checkout out, and nothing was left to install (#3824).
 *
 * Anything else — timeouts, permission errors, repo corruption — is a real
 * failure and is rethrown by the caller.
 *
 * @param {unknown} err - the error execFileSync threw.
 * @param {{absentUpstream: boolean, preservedState: boolean | 'unknown'}} opts
 * @returns {boolean}
 */
export function checkoutErrorIsBenign(err, { absentUpstream, preservedState }) {
  // absentUpstream/preservedState prove WHY a checkout of this path would
  // legitimately have nothing to check out — they say nothing about whether
  // THIS error is that. Requiring git's own pathspec-cancellation message
  // first (CodeRabbit, #3955) means an absent path with an unrelated real
  // failure — a corrupted index, a permissions error, a timeout — still
  // rethrows instead of being swallowed just because the path happens to be
  // gone from the target tree too.
  const text = `${(err && err.stderr) || ''}\n${(err && err.message) || ''}`;
  if (!PATHSPEC_CANCELLED_RE.test(text)) return false;
  return absentUpstream || preservedState === 'unknown';
}

/**
 * Whether `spec` is absent from the target tree — the answer that makes a
 * checkout failure in apply()'s per-path loop a benign skip rather than a real
 * error to rethrow (#1998, #3824).
 *
 * Only a SUCCESSFUL empty `git ls-tree --name-only <ref> -- <spec>` counts:
 * ls-tree prints the entry when the path is in the tree and nothing when it is
 * not, both at exit 0. A THROW (bad ref, unreadable repo, timeout) is the probe
 * failing to run, not an answer — return false so the checkout error rethrows
 * instead of being masked as a skip. Extracted from apply()'s catch so the
 * throwing-probe path is testable without running apply() (#3955 review).
 *
 * @param {string} spec - path to probe; a `dir/` entry is passed without its trailing slash.
 * @param {string} ref - the commit the failed checkout read from. Required and
 *   without a default for the same reason as pathFullyPreserved()'s: the
 *   answer is only meaningful about the tree that checkout used (#3052).
 * @param {{git?: Function}} [ctx] - injection point for tests; defaults to gitQuiet.
 * @returns {boolean}
 */
export function probeAbsentUpstream(spec, ref, ctx = {}) {
  const runGitQuiet = ctx.git || gitQuiet;
  try {
    return runGitQuiet('ls-tree', '--name-only', ref, '--', spec).trim() === '';
  } catch {
    return false;
  }
}

/**
 * Sort apply()'s system paths into the ones one batched checkout can take and
 * the ones it must leave out, from a single listing of the target tree.
 *
 * apply() used to run one `git checkout <target> -- <path>` per manifest entry,
 * roughly 360 git processes per update. The per-path loop let git's own error
 * say which entries were absent upstream or cancelled out by their exclusions.
 * With the whole target tree in hand both are known up front, by the same rules
 * the loop applies: a path whose upstream content is all preserved is skipped
 * silently (pathFullyPreserved), and a path the target tree does not contain is
 * the "absent upstream" skip (probeAbsentUpstream). Everything else matches at
 * least one upstream file and can share one checkout.
 *
 * @param {string[]} updatePaths - Manifest entries (`dir/` or a file).
 * @param {string[]} preservedPaths - Files the update keeps out of the checkout.
 * @param {string[]} upstreamFiles - Every file in the target tree (`ls-tree -r --name-only`).
 * @returns {{checkout: string[], absent: string[], preserved: string[]}}
 */
export function planSystemCheckout(updatePaths, preservedPaths, upstreamFiles) {
  const preservedSet = new Set(preservedPaths);
  const plan = { checkout: [], absent: [], preserved: [] };
  for (const path of updatePaths) {
    const spec = path.endsWith('/') ? path.slice(0, -1) : path;
    const upstream = upstreamFiles.filter((f) => f === spec || f.startsWith(`${spec}/`));
    // A cross-version file/directory collision is classified before the
    // fully-preserved shortcut, so the exact-preserve skip can never hide a
    // shipped directory. The entry routes to checkout, where
    // checkoutSystemPathsBatched() refuses it before any git run.
    if (preservedCheckoutCollision(path, preservedPaths, upstreamFiles)) {
      plan.checkout.push(path);
      continue;
    }
    // The loop's rule, fed this listing instead of a per-directory ls-tree.
    const fullyPreserved = pathFullyPreserved(path, preservedPaths, preservedSet, '', { git: () => upstream.join('\n') });
    if (fullyPreserved === true) plan.preserved.push(path);
    else if (upstream.length === 0) plan.absent.push(path);
    else plan.checkout.push(path);
  }
  return plan;
}

const foldedUpstreamCache = new WeakMap();
/** Folded copy of an upstream listing, computed once per listing (callers pass the same array for every manifest entry). */
function foldedListing(files) {
  let folded = foldedUpstreamCache.get(files);
  if (!folded) {
    folded = files.map(foldedPath);
    foldedUpstreamCache.set(files, folded);
  }
  return folded;
}

/**
 * Whether a manifest entry cannot be checked out safely because the LOCAL
 * preserved layout and the TARGET tree disagree about what the entry is: one
 * side holds a file where the other holds a directory. preservedPaths
 * describe the local tree, upstreamFiles the target's, and across versions an
 * entry can change kind. Neither checkout resolution is acceptable — naming
 * the bare entry would write the target's content over the preserved side,
 * and expanding would silently skip what the target ships — so the caller
 * refuses before any git run. Returns a short reason string, or null when the
 * entry is safe to check out. An empty listing bounds the guarantee: a
 * genuinely empty target tree and an unavailable listing are indistinguishable
 * here, so no collision is asserted then and the entry proceeds under the
 * caller's existing absent-upstream handling.
 *
 * @param {string} path - Manifest entry (`dir/` or a file, either spelling).
 * @param {string[]} preservedPaths - Files the update keeps out of the checkout.
 * @param {string[]} upstreamFiles - Every file in the target tree (`ls-tree -r --name-only`).
 * @returns {string | null}
 */
export function preservedCheckoutCollision(path, preservedPaths, upstreamFiles) {
  if (upstreamFiles.length === 0) return null;
  // Folded like manifest screening: on a case-insensitive filesystem
  // `lib/Local` and `lib/local` are one location. The folding is conservative
  // (it can only add aliases), which is safe on case-sensitive ones too.
  const fold = foldedPath;
  const dir = fold(path.endsWith('/') ? path : `${path}/`);
  const spec = fold(path.endsWith('/') ? path.slice(0, -1) : path);
  const preservedChildren = preservedPaths.some((file) => fold(file).startsWith(dir));
  const preservedExact = preservedPaths.some((file) => fold(file) === spec);
  const foldedUpstream = foldedListing(upstreamFiles);
  const targetFile = foldedUpstream.some((file) => file === spec);
  const targetDir = foldedUpstream.some((file) => file.startsWith(dir));
  if (preservedChildren && targetFile && !targetDir) {
    return `the target ships ${spec} as a file but preserved local files sit under it as a directory`;
  }
  if (preservedExact && targetDir && !targetFile) {
    return `the target ships ${spec} as a directory but a preserved local file stands in its place`;
  }
  return null;
}

/**
 * Whether ONE concrete checkout spec cannot be written safely because the
 * preserved local layout disagrees about its shape — the entry-level
 * preservedCheckoutCollision() check applied at the depth the checkout
 * actually writes. A manifest entry can be clean at the top while a target
 * file sits where preserved local files form a directory (`lib/nested` shipped
 * as a file, `lib/nested/local.md` preserved), or a target directory sits on a
 * preserved local file's place. Git resolves either by deleting the preserved
 * side, so both planners refuse the entry before any git run. Ordinary
 * siblings share neither prefix and still update.
 *
 * @param {string} spec - Concrete target file the checkout would write.
 * @param {string[]} preservedPaths - Files the update keeps out of the checkout.
 * @returns {string | null}
 */
export function preservedSpecCollision(spec, preservedPaths) {
  const file = spec.endsWith('/') ? spec.slice(0, -1) : spec;
  const foldedFile = foldedPath(file);
  for (const preserved of preservedPaths) {
    const foldedPreserved = foldedPath(preserved);
    if (foldedPreserved === foldedFile) continue;
    if (foldedPreserved.startsWith(`${foldedFile}/`)) {
      return `the target ships ${file} as a file but preserved local files sit under it as a directory`;
    }
    if (foldedFile.startsWith(`${foldedPreserved}/`)) {
      return `the target ships files under ${preserved} but a preserved local file stands in its place`;
    }
  }
  return null;
}

/**
 * The pathspecs apply()'s per-path fallback checkout names for one manifest
 * entry, by the same rule checkoutSystemPathsBatched() plans the batched run:
 * a directory entry with preserved files under it, spelled `dir/` or `dir`,
 * expands to its upstream files minus the preserved ones; every other entry
 * names itself. The
 * fallback passes --literal-pathspecs, so no `:(exclude)` spec can reach it —
 * there it would be read as a literal filename, fail the checkout, and abort
 * the update (#3825 review). An empty result means the entry's upstream
 * content is all preserved and there is nothing to check out. An empty
 * upstreamFiles means the target tree listing is unavailable or the tree is
 * empty; the entry then names itself and the loop's absent-upstream handling
 * decides.
 *
 * @param {string} path - Manifest entry (`dir/` or a file).
 * @param {string[]} preservedPaths - Files the update keeps out of the checkout.
 * @param {string[]} upstreamFiles - Every file in the target tree (`ls-tree -r --name-only`).
 * @returns {string[]}
 */
export function fallbackCheckoutSpecs(path, preservedPaths, upstreamFiles) {
  if (upstreamFiles.length === 0) return [path];
  // A directory entry need not end in '/': the manifest validators accept the
  // slashless spelling, so directory-ness is read from the TARGET listing —
  // the entry claims a directory exactly when the listing ships children
  // under `dir/`. preservedPaths describe the local tree; when the two trees
  // disagree about the entry's kind the entry names itself here and
  // preservedCheckoutCollision() makes the caller refuse. Matching `dir/`
  // with its slash keeps `mode` from claiming `modes/`.
  const dir = path.endsWith('/') ? path : `${path}/`;
  const targetChildren = upstreamFiles.filter((file) => file.startsWith(dir));
  if (targetChildren.length === 0) return [path];
  if (!preservedPaths.some((file) => file.startsWith(dir))) return [path];
  const preservedSet = new Set(preservedPaths);
  return targetChildren.filter((file) => !preservedSet.has(file));
}

/**
 * The fallback's literal checkout for one manifest entry, in argvBatches()
 * runs under the same ARGV_BUDGET rule checkoutSystemPathsBatched() uses: a
 * directory entry with preserved files under it can expand to thousands of
 * filenames, and one git call carrying all of them outgrows a Windows
 * command line, aborting an update that batching would have completed. The
 * fixed arguments (including the pinned target and the '--' separator)
 * count against each batch's budget. Throws on the first failed batch; the
 * caller's per-path restore then covers whatever earlier batches wrote.
 *
 * @param {string[]} fallbackSpecs - Output of fallbackCheckoutSpecs() for the entry.
 * @param {string} targetCommit
 * @param {{git?: Function}} [ctx] - `git` is a test seam.
 */
export function fallbackCheckoutBatched(fallbackSpecs, targetCommit, ctx = {}) {
  const runGitQuiet = ctx.git || gitQuiet;
  const fixedArgs = ['--literal-pathspecs', 'checkout', targetCommit, '--'];
  const fixed = fixedArgs.reduce((total, arg) => total + arg.length + 1, 0);
  for (const batch of argvBatches(fallbackSpecs, { budget: ARGV_BUDGET - fixed })) {
    runGitQuiet(...fixedArgs, ...batch);
  }
}

/**
 * apply()'s batched system checkout: every path planSystemCheckout() says needs
 * one, in argvBatches() runs so no single git call outgrows a Windows command
 * line, the fixed git arguments counted in the budget. A directory with
 * preserved files under it is named file by file, its upstream files minus the
 * preserved ones, instead of as `dir/` plus one `:(exclude)` per preserved
 * file: a long preserved list would otherwise ride on the command line however
 * the paths were split. `git checkout <tree> -- <paths>` only adds and updates,
 * so the two name the same files. Throws on the first failed run;
 * `ctx.attempted` then holds every manifest entry a run was started for, which
 * is what the caller has to restore.
 *
 * @param {string[]} updatePaths
 * @param {string[]} preservedPaths
 * @param {string[]} upstreamFiles - Every file in the target tree.
 * @param {string} targetCommit
 * @param {{git?: Function, attempted?: string[]}} [ctx] - `git` is a test seam.
 * @returns {{updated: string[], skipped: string[]}} Checked-out paths, and paths absent upstream.
 */
export function checkoutSystemPathsBatched(updatePaths, preservedPaths, upstreamFiles, targetCommit, ctx = {}) {
  const runGitQuiet = ctx.git || gitQuiet;
  const attempted = ctx.attempted || [];
  const plan = planSystemCheckout(updatePaths, preservedPaths, upstreamFiles);
  const preservedSet = new Set(preservedPaths);
  // Refuse a cross-version file/directory collision before any git run: the
  // checkout would either write the target over the preserved local side or
  // silently skip what the target ships. Every entry is preflighted before
  // the first batch writes anything, so a collision late in the list cannot
  // leave a partial primary write behind. In normal apply the fallback
  // loop's own collision check runs before the pathFullyPreserved skip, so
  // the refusal speaks there too.
  for (const path of plan.checkout) {
    const collision = preservedCheckoutCollision(path, preservedPaths, upstreamFiles);
    if (collision) throw new Error(`Cannot check out ${path}: ${collision}`);
  }
  // Each pathspec, and the manifest entry it came from. A file entry that is
  // itself preserved reaches plan.checkout only in the collision shape just
  // refused, so below only a directory entry can have preserved files under
  // it.
  const entryOf = new Map();
  for (const path of plan.checkout) {
    // Either directory spelling: a slashless entry with preserved files under
    // it must expand the same way, or the bare-directory checkout would write
    // upstream's files over the preserved ones.
    const dir = path.endsWith('/') ? path : `${path}/`;
    const hasPreserved = preservedPaths.some((file) => file.startsWith(dir));
    const specs = hasPreserved ? upstreamFiles.filter((file) => file.startsWith(dir) && !preservedSet.has(file)) : [path];
    // The entry-level collision check above looks at the entry itself; a
    // collision can also sit BELOW it, between a concrete target file and the
    // preserved local layout. Refuse here too, still before the first write.
    for (const spec of specs) {
      const specCollision = preservedSpecCollision(spec, preservedPaths);
      if (specCollision) throw new Error(`Cannot check out ${path}: ${specCollision}`);
    }
    for (const spec of specs) entryOf.set(spec, path);
  }
  // Literal: with no `:(exclude)` magic left, a file name from the target tree
  // can never be read as a glob.
  const fixedArgs = ['--literal-pathspecs', 'checkout', targetCommit, '--'];
  const fixed = fixedArgs.reduce((total, arg) => total + arg.length + 1, 0);
  for (const batch of argvBatches([...entryOf.keys()], { budget: ARGV_BUDGET - fixed })) {
    attempted.push(...new Set(batch.map((spec) => entryOf.get(spec))));
    runGitQuiet(...fixedArgs, ...batch);
  }
  return { updated: plan.checkout, skipped: plan.absent };
}

/**
 * Preserve byte-for-byte copies of system files before an unavoidable
 * overwrite. The self-bootstrap stage cannot use the normal "keep local"
 * path: it must load the fetched updater to remain forward-compatible. A
 * sibling .bak makes that exceptional overwrite recoverable instead.
 *
 * @param {string[]} files - Repo-relative files already proven at risk.
 * @param {{root?: string, copyFile?: Function}} [ctx] - Test seams.
 * @returns {{file: string, backup: string, error?: string}[]}
 */
export function backupSystemFiles(files, ctx = {}) {
  const root = ctx.root || ROOT;
  const copyFile = ctx.copyFile || copyFileSync;
  return files.map((file) => {
    const source = join(root, ...file.split('/'));
    const backup = `${source}.bak`;
    try {
      copyFile(source, backup);
      return { file, backup: `${file}.bak` };
    } catch (err) {
      return { file, backup: `${file}.bak`, error: err.message };
    }
  });
}

/**
 * Return system paths an update had changed to their pre-update state.
 *
 * @param {string[]} paths - SYSTEM_PATHS entries (files or directories) to restore.
 * @param {Set<string>} protectedPaths - Paths dirty before the update (initialStatusPaths).
 * @param {{git?: Function, root?: string, exclude?: string[]}} [ctx] - `git` and
 *   `root` are test seams. `exclude` lists the files the update kept out of its
 *   checkout (preservedPaths): they still hold the user's version, so they stay
 *   as they are.
 */
export function revertPaths(paths, protectedPaths = new Set(), ctx = {}) {
  const runGit = ctx.git || git;
  const root = ctx.root || ROOT;
  const exclude = ctx.exclude || [];
  if (paths.length === 0) return;
  const stranded = [];
  const unchecked = [];
  const unrestored = [];
  // A file the update kept out is never one of its additions either.
  if (exclude.length > 0) protectedPaths = new Set([...protectedPaths, ...exclude]);
  // Must restore from HEAD, not from the index (#915 bug 1). After
  // `git checkout <target-ref> -- <path>` leaves the index holding the new
  // content, so `git checkout -- <path>` (index→worktree) is a no-op.
  // `git checkout HEAD -- <path>` resets both the index and the worktree
  // to the pre-update commit, which is the correct rollback target.
  for (const p of paths) {
    const pathspec = p.endsWith('/') ? p.slice(0, -1) : p;
    // The update checked a directory out with `:(exclude)` for each preserved
    // file under it (#2337), so a preserved file with an uncommitted edit kept
    // that edit. A bare `git checkout HEAD -- <dir>` would reset it to HEAD:
    // restore with the same exclusions. When they leave nothing of the
    // directory in HEAD, git fails with "did not match any file(s)", so skip
    // the checkout; the additions below are still removed.
    const kept = exclude.filter((file) => file === pathspec || file.startsWith(`${pathspec}/`));
    if (kept.includes(pathspec)) continue;
    if (kept.length === 0 || headHasFilesBesides(pathspec, kept, runGit)) {
      try {
        // literal: a kept file is a real filename, and one like `docs/[x].md`
        // read as a glob would exclude the wrong files and reset this one.
        runGit('checkout', 'HEAD', '--', p, ...kept.map((file) => `${LITERAL_EXCLUDE_PATHSPEC_PREFIX}${file}`));
      } catch (err) {
        // Only remove if the path genuinely doesn't exist in HEAD.
        let existsInHead = true;
        try { runGit('cat-file', '-e', `HEAD:${pathspec}`); } catch { existsInHead = false; }
        if (existsInHead) {
          // A persistent write blocker (an unwritable directory, a file held
          // open) can defeat the HEAD checkout itself: the old behaviour
          // rethrew here, which skipped the additions cleanup below and every
          // path after this one. Record the failure with its specific error
          // and fall through instead - the update's additions under the path
          // are still removed, the remaining paths are still restored, and
          // the caller hears the honest failure once everything was tried.
          unrestored.push(`${pathspec} (${String(err.message).split('\n')[0]})`);
        } else {
          // A file newly introduced by the update is removed so the working tree
          // matches HEAD. A directory is not removed wholesale: it may already have
          // held the user's own untracked files before the update created it
          // upstream, and deleting it took those along. removeAdditionsNotInHead()
          // below deletes only what the update added to it.
          if (!isDirectoryPath(p, join(root, pathspec))) {
            try { runGit('rm', '-f', '--ignore-unmatch', '--', pathspec); } catch { /* ignore */ }
            try { rmSync(join(root, pathspec), { force: true }); } catch { /* already gone */ }
          }
        }
      }
    }
    // A directory pathspec that exists in HEAD checks out cleanly above, so the
    // catch never runs — but `git checkout HEAD -- docs/` only restores files
    // HEAD already knows about. Files the update introduced *under* that
    // directory are not in HEAD, so they survive the rollback as staged
    // additions and the tree is left dirtier than before the update (#2015).
    try {
      stranded.push(...removeAdditionsNotInHead(p, protectedPaths, ctx));
    } catch {
      unchecked.push(p);
    }
  }
  // An addition that could not be unstaged, or a path whose additions could not
  // even be listed, leaves the tree possibly short of HEAD. The other paths are
  // restored first; then the caller hears it failed, so it does not report a
  // full restore and points at `rollback` instead.
  const problems = [];
  if (unrestored.length > 0) problems.push(`could not restore from HEAD: ${unrestored.join(', ')}`);
  if (stranded.length > 0) problems.push(`could not remove ${stranded.length} file(s) the update added: ${stranded.join(', ')}`);
  if (unchecked.length > 0) problems.push(`could not list what the update added under ${unchecked.join(', ')}`);
  if (problems.length > 0) throw new Error(problems.join('; '));
}

/**
 * Does HEAD hold any file under a pathspec other than the excluded ones?
 * An unreadable tree answers yes, so the checkout runs and reports the real error.
 */
function headHasFilesBesides(pathspec, excluded, runGit) {
  let files;
  try {
    files = runGit('ls-tree', '-r', '-z', '--name-only', 'HEAD', '--', pathspec).split('\0').filter(Boolean);
  } catch {
    return true;
  }
  const skip = new Set(excluded);
  return files.some((file) => !skip.has(file));
}

/** A SYSTEM_PATHS entry that names a directory: by its trailing slash, or on disk. */
function isDirectoryPath(entry, absolute) {
  if (entry.endsWith('/')) return true;
  try {
    return lstatSync(absolute).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Put back the system paths an update had checked out before it failed.
 *
 * An update checks files out one path at a time and commits them at the end, so
 * a failure in between (a file another program holds open, a path too long for
 * Windows) leaves the earlier paths at the new version, uncommitted, while
 * VERSION still names the old one. Both callers rethrow afterwards; this only
 * stops them leaving the install half-updated, and says so either way.
 *
 * @param {string[]} paths - Paths the failed update had checked out.
 * @param {Set<string>} protectedPaths - Paths dirty before the update, as for revertPaths().
 * @param {{what: string, git?: Function, root?: string, exclude?: string[]}} options -
 *   `what` names the paths in the message; `exclude` (the preserved files) and the
 *   `git` and `root` test seams go to revertPaths().
 * @returns {boolean} false when the restore itself failed.
 */
export function restoreAfterFailedUpdate(paths, protectedPaths, { what, ...ctx }) {
  if (paths.length === 0) return true;
  try {
    revertPaths(paths, protectedPaths, ctx);
    console.error(`Restored ${paths.length} ${what} from HEAD.`);
    return true;
  } catch (err) {
    console.error(`Could not restore the ${what} (${err.message}).`);
    console.error('Run `node update-system.mjs rollback` to return to the version before this update.');
    return false;
  }
}

/**
 * Put a saved copy's bytes back at a worktree path without following a link.
 *
 * A forced checkout can replace a user's file with a symlink (upstream tracks
 * some paths as mode 120000). copyFileSync() follows a symlink at its
 * destination, so a plain copy would write the user's bytes into the link's
 * referent, a different file. A symlink at the destination is removed first so
 * the copy recreates a regular file at the path; a symlinked parent directory
 * is refused, since the write would land outside the path's own directory.
 * The source copy is never touched, so a failure leaves the .bak in place.
 *
 * @param {string} root - Repo root.
 * @param {string} backup - Repo-relative source copy.
 * @param {string} file - Repo-relative destination.
 * @param {Function} copyFile - copyFileSync or a test seam.
 */
function restoreBytesWithoutFollowingLinks(root, backup, file, copyFile) {
  const linked = symlinkedAncestor(file, root);
  if (linked) throw new Error(`${linked} is a symlink; not writing through it`);
  const destination = join(root, ...file.split('/'));
  let isLink = false;
  try {
    isLink = lstatSync(destination).isSymbolicLink();
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  if (isLink) unlinkSync(destination);
  copyFile(join(root, ...backup.split('/')), destination);
}

/**
 * Put an install's own edits to updater files back after a failed self-reexec.
 *
 * The self-bootstrap overwrites updater files this install had changed, after
 * saving each one as a .bak (backupSystemFiles). When the update then fails,
 * restoreAfterFailedUpdate() returns them to HEAD, which is not what the user
 * had: their edit would survive only in the .bak. Copy each saved backup back
 * over its file. The .bak stays, as the update promised it would.
 *
 * @param {{file: string, backup: string}[]} backups - Successful backupSystemFiles() results.
 * @param {{root?: string, copyFile?: Function}} [ctx] - Test seams.
 * @returns {string[]} Files whose local version could not be put back.
 */
export function restoreBootstrapBackups(backups, ctx = {}) {
  const root = ctx.root || ROOT;
  const copyFile = ctx.copyFile || copyFileSync;
  const failed = [];
  for (const { file, backup } of backups) {
    try {
      restoreBytesWithoutFollowingLinks(root, backup, file, copyFile);
      console.error(`Put back your local version of ${file} (the copy in ${backup} stays).`);
    } catch (err) {
      failed.push(file);
      console.error(`Could not put back your local version of ${file} (${err.message}); it is in ${backup}.`);
    }
  }
  return failed;
}

/**
 * The pre-update index entry (mode + blob) for every path that was STAGED
 * before apply() ran, read from the porcelain snapshot already taken at the
 * start. Unstaged and untracked paths need no record: restoring them means
 * returning the index to HEAD's entry, which `git reset -q HEAD -- <path>`
 * does without any saved state.
 *
 * @param {{code: string, path: string}[]} statusEntries - parsePorcelainStatus() output.
 * @param {{gitRaw?: Function, root?: string}} [ctx] - Test seams.
 * @returns {Map<string, {mode: string, sha: string}>}
 */
export function capturePreUpdateIndex(statusEntries, ctx = {}) {
  const root = ctx.root || ROOT;
  const runRaw = ctx.gitRaw || ((...args) => gitRawIn(root, ...args));
  const staged = new Set(
    statusEntries
      .filter((entry) => entry.code[0] !== ' ' && entry.code[0] !== '?' && entry.code[0] !== '!')
      .map((entry) => entry.path),
  );
  const state = new Map();
  // The index and the worktree are recorded apart, because a deletion can be
  // in either one alone:
  // - `D ` + `?? path`: the entry was removed from the index and a new file
  //   put on disk. The index has no entry; the file stays (deleted: false).
  // - `MD` / `AD`: an edit was staged, then the file deleted. The staged blob
  //   is recorded below; the file is absent (deleted: true).
  // - ` D`: an unstaged deletion. The index is HEAD's; the file is absent.
  // - a rename's origin: the entry moved to the destination and the file with
  //   it. It is the staged deletion's shape, or a checkout that recreates it
  //   is undone as a HEAD reset — which resurrects the file and degrades the
  //   staged rename to a copy.
  // A checkout that recreated an absent file is then undone as a deletion
  // instead of being reset to HEAD's entry (which would resurrect the file).
  const untracked = new Set(statusEntries.filter((entry) => entry.code === '??').map((entry) => entry.path));
  for (const entry of statusEntries) {
    const stagedDeletion = entry.code[0] === 'D' || entry.renameOrigin === true;
    if (stagedDeletion || entry.code[1] === 'D') {
      state.set(entry.path, { deleted: !untracked.has(entry.path), stagedDeletion });
      if (stagedDeletion) staged.delete(entry.path);
    }
  }
  if (staged.size === 0) return state;
  // ls-files -s records mode and blob for every index entry; -z keeps quoting
  // out of unusual names, the same reason the status parse uses it.
  for (const record of runRaw('ls-files', '-s', '-z').split('\0')) {
    if (!record) continue;
    const tab = record.indexOf('\t');
    const [mode, sha] = record.slice(0, tab).split(' ');
    const path = record.slice(tab + 1);
    if (!staged.has(path)) continue;
    const entry = { ...state.get(path), mode, sha };
    // The worktree state is a third fact, independent of HEAD and the staged
    // blob: one edit can be staged while the disk holds other content — bytes
    // the local-edit detector credits to upstream (taken ahead of a release,
    // or a reverted edit), so no .bak protects them. Record what the disk
    // held so a failed update restores exactly that state:
    // - a symlink is recorded by its TARGET and recreated, never followed:
    //   hashing it would read the referent, and writing the staged blob would
    //   materialize a regular file over the link;
    // - a regular file's RAW bytes and exec bit, read straight from disk: a
    //   git blob round trip would run the clean and smudge filters
    //   (autocrlf, eol attributes, custom filters), which are not byte-exact;
    //   the path instead of guessing the disk held the staged blob.
    const diskPath = join(root, ...path.split('/'));
    let stat = null;
    try {
      stat = lstatSync(diskPath);
    } catch (err) {
      // ENOENT is the staged-then-deleted shape: nothing on disk to record,
      // and the restore removes what the checkout recreated.
      if (err?.code !== 'ENOENT') entry.worktreeCaptureFailed = true;
    }
    if (stat?.isSymbolicLink()) {
      try {
        entry.worktreeSymlink = readlinkSync(diskPath);
      } catch {
        entry.worktreeCaptureFailed = true;
      }
    } else if (stat?.isFile()) {
      entry.worktreePerms = stat.mode & 0o7777;
      try {
        entry.worktreeBytes = readFileSync(diskPath);
      } catch {
        entry.worktreeCaptureFailed = true;
      }
    } else if (stat) {
      // A directory, FIFO, socket or device is not a regular file: reading it
      // would block or return nothing meaningful, so the path is reported as
      // unrecorded and its bytes are left as the checkout wrote them.
      entry.worktreeCaptureFailed = true;
    }
    state.set(path, entry);
  }
  return state;
}

/**
 * Re-take the pre-update snapshot at a write boundary: after the fetch and the
 * other network waits, immediately before updater or system files are backed
 * up and checked out. The snapshot apply() takes at its start predates those
 * waits. A path the user edited or staged during them is not in it, so a
 * failed update would reset that edit to HEAD (it is not "protected") and a
 * restaged blob would come back as the older entry. Both the dirty-path set and
 * the staged-entry map are rebuilt in place from current status, so every
 * holder of them (protected set, restore exclusions, dirty-state restore)
 * sees the same, current picture. The user-layer violation check still
 * compares against this snapshot, so only changes made AFTER the boundary
 * can be attributed to the update.
 *
 * @param {Set<string>} statusPaths - initialStatusPaths, rebuilt in place.
 * @param {Map<string, object>} indexState - initialIndexState, rebuilt in place.
 * @param {{statusEntries?: {code: string, path: string}[], gitRaw?: Function, root?: string}} [ctx] - Test seams.
 * @returns {string[]} Paths dirty now that were not in the snapshot being replaced.
 */
export function refreshPreUpdateSnapshot(statusPaths, indexState, ctx = {}) {
  // Read first: a failed status leaves the snapshot being replaced untouched.
  const entries = ctx.statusEntries || gitStatusEntries(ctx.root || ROOT);
  const fresh = capturePreUpdateIndex(entries, ctx);
  const added = entries.map((entry) => entry.path).filter((file) => !statusPaths.has(file));
  statusPaths.clear();
  for (const entry of entries) statusPaths.add(entry.path);
  indexState.clear();
  for (const [file, value] of fresh) indexState.set(file, value);
  return added;
}

/**
 * Create a short-named sibling (`.cor-<8 hex>`) with `create(path)`, an
 * exclusive create (symlinkSync, or openSync with 'wx') that fails rather than
 * overwrite. Ownership is explicit, not inferred from an error code: the
 * sibling is ours only once `create` has returned, and we then record its
 * device/inode. A failure inside `create` never makes the path ours, so
 * nothing is removed (EEXIST retries under a new name; any other error
 * propagates with the path untouched). Limit: a path race by another process
 * between the identity check and rmSync is not prevented.
 * @param {string} dir
 * @param {(path: string) => (number|void)} create - May return an open fd it created.
 * @param {{tempSuffix?: () => string}} [ctx] - Test seam for the random suffix.
 * @returns {{path: string, dev: bigint, ino: bigint}} The path this call created.
 */
function createRestoreSibling(dir, create, ctx = {}) {
  const suffix = ctx.tempSuffix || (() => randomBytes(4).toString('hex'));
  for (let attempt = 0; attempt < 16; attempt++) {
    const path = join(dir, `.cor-${suffix()}`);
    let fd;
    try {
      fd = create(path);
    } catch (err) {
      if (err && err.code === 'EEXIST') continue;
      throw err;
    }
    // Identity of the object we created: the open descriptor when we hold one.
    const st = typeof fd === 'number' ? fstatSync(fd, { bigint: true }) : lstatSync(path, { bigint: true });
    return { path, fd, dev: st.dev, ino: st.ino };
  }
  throw new Error('could not find an unused temporary name for the restore');
}

/**
 * Remove a sibling this restore created, but only if the path still is that
 * same object (device and inode): if something replaced it since, it is not
 * ours and stays.
 * @param {{path: string, dev: bigint, ino: bigint}} sibling
 */
function removeOwnedSibling(sibling) {
  try {
    const st = lstatSync(sibling.path, { bigint: true });
    if (st.dev === sibling.dev && st.ino === sibling.ino) rmSync(sibling.path, { force: true });
  } catch { /* already gone: nothing to remove */ }
}

/**
 * Return every pre-update-dirty path a failed update's checkouts wrote to its
 * exact pre-update state, where revertPaths() deliberately leaves them alone
 * (resetting them to HEAD would destroy an edit the checkout left
 * byte-identical, and a preserved file was never written at all). For each
 * written dirty file:
 * - the worktree gets the local edit back from its .bak when the checkout
 *   overwrote different bytes (the --force shape backupSystemFiles() covers);
 *   an equal-content edit needs no copy, since the checkout wrote the same
 *   bytes it found;
 * - the index gets its pre-update entry back: the recorded mode+blob for an
 *   edit staged before apply, HEAD's entry for an unstaged one (or no entry,
 *   when HEAD does not track the path), so `git status` after the restore
 *   shows exactly what the user had rather than the blob the checkout staged.
 * Failures are reported, not thrown: every other path still gets its restore,
 * matching revertPaths()'s record-and-continue contract.
 *
 * @param {string[]} entries - Manifest entries the update's checkouts wrote.
 * @param {{initialStatusPaths: Set<string>, initialIndexState: Map<string, {mode: string, sha: string}>, backupByFile?: Map<string, string>, preservedSet?: Set<string>}} state
 * @param {{git?: Function, root?: string, copyFile?: Function}} [ctx] - Test seams.
 * @returns {string[]} Files whose pre-update state could not be fully restored.
 */
export function restoreWrittenDirtyState(entries, state, ctx = {}) {
  const root = ctx.root || ROOT;
  const copyFile = ctx.copyFile || copyFileSync;
  const runGit = ctx.git || gitQuiet;
  const backupByFile = state.backupByFile || new Map();
  const preservedSet = state.preservedSet || new Set();
  // A forced-overwritten IGNORED file is at-risk and backed up like any
  // untracked one (#5088), but `git status --untracked-files=all` does not
  // report ignored paths, so initialStatusPaths never names it: only its .bak
  // records that the update wrote over pre-update local content. Include the
  // backed-up files, or the restore drops the staged blob the checkout wrote
  // without putting the user's bytes back.
  const dirtyCandidates = new Set([...state.initialStatusPaths, ...backupByFile.keys()]);
  const writtenDirty = [...dirtyCandidates].filter((file) =>
    !preservedSet.has(file) && entries.some((entry) => pathMatchesManifest(file, entry)));
  const unrestored = [];
  for (const file of writtenDirty) {
    const backup = backupByFile.get(file);
    if (!backup) continue;
    try {
      restoreBytesWithoutFollowingLinks(root, backup, file, copyFile);
      console.error(`Put back your local version of ${file} (the copy in ${backup} stays).`);
    } catch (err) {
      unrestored.push(`${file} (${String(err.message).split('\n')[0]})`);
    }
  }
  for (const file of writtenDirty) {
    const staged = state.initialIndexState.get(file);
    const backup = backupByFile.get(file);
    try {
      // The file the checkout recreated is removed below, and a symlinked
      // parent would point that delete outside the worktree: refuse it here,
      // before the index changes, as restoreBytesWithoutFollowingLinks does.
      const linked = staged?.deleted ? symlinkedAncestor(file, root) : null;
      if (linked) throw new Error(`${linked} is a symlink; the recreated file was left in place`);
      // The index first, independently of what is on disk: a staged deletion
      // had no entry (update-index removes it whatever the file holds, where
      // `git rm --cached` refuses content that differs from HEAD and the
      // index), a staged edit had its recorded blob, anything else HEAD's.
      if (staged?.stagedDeletion) runGit('update-index', '--force-remove', '--', file);
      else if (staged?.sha) {
        runGit('update-index', '--cacheinfo', `${staged.mode},${staged.sha},${file}`);
        // The worktree goes back to its own recorded pre-update bytes, not
        // assumed to be the staged blob: the .bak put back above covers an
        // at-risk edit, but an edit the local-edit detector credits to a
        // previous update gets no backup, and its on-disk bytes can be the
        // staged edit, the update's own content taken ahead of a release, or
        // a reverted edit. The recorded raw bytes (or symlink target) are
        // written back directly, never through git's clean and smudge
        // filters, which are not byte-exact. Skipped when the disk already
        // matches, and refused through a symlinked parent for
        // restoreBytesWithoutFollowingLinks()'s reason.
        if (!backup) {
          const linkedParent = symlinkedAncestor(file, root);
          if (linkedParent) throw new Error(`${linkedParent} is a symlink; the pre-update worktree state was not put back`);
          if (staged.worktreeCaptureFailed) throw new Error('the pre-update worktree state could not be recorded, so the checkout\'s bytes were left as they are');
          const diskPath = join(root, ...file.split('/'));
          if (staged.worktreeSymlink !== undefined) {
            // The path was itself a symlink: put the link back, never its referent's bytes.
            let current = null;
            try {
              current = lstatSync(diskPath).isSymbolicLink() ? readlinkSync(diskPath) : null;
            } catch { /* absent: recreate below */ }
            if (current !== staged.worktreeSymlink) {
              // Create the replacement first, then rename it over the path, so a
              // failed symlink creation leaves the checkout's file in place.
              const linkTmp = createRestoreSibling(dirname(diskPath), (p) => symlinkSync(staged.worktreeSymlink, p), ctx);
              try {
                (ctx.rename || renameSync)(linkTmp.path, diskPath);
              } catch (err) {
                removeOwnedSibling(linkTmp);
                throw err;
              }
            }
          } else if (staged.worktreeBytes) {
            // Raw bytes back, written directly: `git restore` would pass them
            // through the smudge filter. A symlink the checkout left at the
            // path is unlinked first so the write cannot follow it.
            let current = null;
            let currentPerms = null;
            let isLink = false;
            try {
              const st = lstatSync(diskPath);
              isLink = st.isSymbolicLink();
              currentPerms = st.mode & 0o7777;
              if (!isLink) current = readFileSync(diskPath);
            } catch { /* absent: written below */ }
            const wantedPerms = staged.worktreePerms ?? 0o644;
            if (!(current && current.equals(staged.worktreeBytes) && currentPerms === wantedPerms)) {
              // Replace rather than overwrite, and only after a complete write:
              // the checkout's file may be more readable than the user's was,
              // so the bytes go into a new sibling created with the recorded
              // permissions, then renamed over the path. A failed write leaves
              // the existing file in place (rename also replaces a symlink
              // itself without following it).
              // A short basename in the same directory: appending to the file's own name
              // can exceed NAME_MAX for a long path component.
              // Exclusive create (no overwrite); the bytes are then written
              // without following a symlink swapped in at that name.
              const tmp = createRestoreSibling(
                dirname(diskPath),
                (p) => openSync(p, 'wx', 0o600),
                ctx,
              );
              try {
                // Write and chmod through the descriptor we created, never by
                // reopening the pathname.
                (ctx.writeFile || ((_p, data, fd) => writeFileSync(fd, data)))(tmp.path, staged.worktreeBytes, tmp.fd);
                fchmodSync(tmp.fd, wantedPerms);
                closeSync(tmp.fd);
                tmp.fd = undefined;
                (ctx.rename || renameSync)(tmp.path, diskPath);
              } catch (err) {
                if (tmp.fd !== undefined) { try { closeSync(tmp.fd); } catch { /* ignore */ } }
                removeOwnedSibling(tmp);
                throw err;
              }
            }
          }
          // No record and no capture failure: the path was absent before the
          // update (a staged edit then deleted); it is removed again below.
        }
      } else runGit('--literal-pathspecs', 'reset', '-q', 'HEAD', '--', file);
      // Then the worktree: a file absent before the update is removed again.
      // An untracked replacement (deleted: false) was put back from its .bak.
      if (staged?.deleted) rmSync(join(root, ...file.split('/')), { force: true });
    } catch (err) {
      unrestored.push(`${file} (${String(err.message).split('\n')[0]})`);
    }
  }
  if (unrestored.length > 0) {
    console.error(`Could not fully restore the pre-update state of: ${unrestored.join(', ')}`);
    console.error('Run `node update-system.mjs rollback` to return to the version before this update.');
  }
  return unrestored;
}

/**
 * Delete files staged as additions relative to HEAD under a pathspec.
 *
 * Complements `git checkout HEAD -- <path>`, which restores tracked content but
 * never removes paths HEAD does not contain. Only additions are considered, so
 * a user file that merely changed is untouched.
 *
 * @param {string} pathspec - SYSTEM_PATHS entry (file or directory).
 * @param {Set<string>} protectedPaths - Paths already dirty/staged BEFORE the
 *   update ran; never deleted, so a rollback cannot destroy the user's own
 *   pre-existing staged work under a system pathspec (#2015).
 * @param {{git?: typeof git, root?: string}} [ctx] - Testability seam: the git
 *   runner (defaults to the module `git`, bound to ROOT) and the working-tree
 *   root used for filesystem deletes. Production always uses the defaults; only
 *   the behavioral rollback test overrides them to drive a throwaway repo.
 * @returns {string[]} Additions that could not be unstaged, left in place.
 * @throws When the additions cannot be listed: that is not proof there are none.
 */
export function removeAdditionsNotInHead(pathspec, protectedPaths = new Set(), ctx = {}) {
  const runGit = ctx.git || git;
  const root = ctx.root || ROOT;
  const spec = pathspec.endsWith('/') ? pathspec.slice(0, -1) : pathspec;
  let added = '';
  try {
    // -z: NUL-delimited, unquoted output, so paths containing spaces or even
    // newlines survive intact — `split('\n').trim()` would mangle them.
    added = runGit('diff', '--cached', '-z', '--name-only', '--diff-filter=A', 'HEAD', '--', spec);
  } catch (err) {
    // Nothing is deleted without the list, but an unreadable index or HEAD is
    // not "the update added nothing": the caller has to know it was not checked.
    throw new Error(`could not list the additions under ${spec} (${err.message})`, { cause: err });
  }
  const stranded = [];
  for (const file of added.split('\0').filter(Boolean)) {
    // Never touch something the user already had staged before the update —
    // only additions THIS update introduced (#2015 review: no data loss).
    if (protectedPaths.has(file)) continue;
    let removed = false;
    try {
      runGit('rm', '-f', '--ignore-unmatch', '--', file);
      removed = true;
    } catch {
      // Index removal failed (lock/permission). Leave both the index entry AND
      // the worktree file in place and keep rolling back the rest — deleting
      // the worktree copy now would strand a staged addition with no file.
      console.error(`Rollback: could not unstage ${file}; leaving it untouched.`);
      stranded.push(file);
    }
    if (removed) {
      try { rmSync(join(root, file), { force: true }); } catch { /* already gone */ }
    }
  }
  return stranded;
}

/**
 * Is a repo-relative path present in the index?
 *
 * Used to tell "tracked but ignored" (stageable, and `-f` will do it) apart from
 * "never tracked" (a deleted one is an unmatched pathspec, which no flag fixes).
 *
 * Expects a literal single-file path: it reports whether `ls-files` matched
 * anything, not whether it matched this exact entry. A directory pathspec would
 * report true for any tracked file beneath it, and a wrong-case path reports
 * false even on a case-insensitive filesystem, since `ls-files` does not fold.
 *
 * @param {string} path - Repo-relative path.
 * @param {{git?: Function}} [ctx] - Test seam; defaults to the ROOT-bound runner.
 * @returns {boolean}
 */
export function isTracked(path, ctx = {}) {
  const runGit = ctx.git || git;
  // Deliberately uncaught. `ls-files` exits 0 with empty output for a path it
  // does not know, so the untracked case never throws — which means a throw
  // here is a real failure (unreadable repo, timeout, launch error), and
  // reporting it as "untracked" would silently drop a genuine deletion from the
  // update commit. --literal-pathspecs so a name containing pathspec syntax
  // cannot answer this question about some other file.
  return runGit('--literal-pathspecs', 'ls-files', '--', path).trim().length > 0;
}

/**
 * Resolve staging pathspecs to the concrete files the target tree ships.
 *
 * The staging list is the update manifest, and 53 of its 283 entries are
 * DIRECTORIES (`modes/de/`, `docs/`, `tests/`, …). That distinction decides
 * whether the force-add below is safe: `git add -f -- docs/` stages every
 * ignored file underneath it, so a user's `career-dashboard` binary, `.DS_Store`
 * or `.env` lands in the update commit. Plain `git add -- docs/` skips them.
 *
 * Expanding here removes the hazard at the source rather than guarding it
 * downstream — a `-f` on an explicit filename cannot sweep a sibling. It also
 * cannot reach a user file at all, because every name comes out of the TARGET
 * TREE: by construction each one is a file upstream ships. That is the property
 * that matters, and it is why the expansion asks the target ref rather than the
 * user's index — `ls-files`/`status` read the user's checkout to decide what to
 * force into a commit, which is the same class of mistake in the other
 * direction. A status-based guard cannot even see the problem: `git status`
 * does not list ignored files.
 *
 * Non-directory entries pass through untouched: manifest file entries, pruned
 * deletions (already absent from the target tree, so nothing to expand), and
 * materialized skill entrypoints, which may have just been `git rm --cached`ed
 * and can only be restaged by name.
 *
 * @param {string[]} paths - Staging pathspecs; directory entries end in '/'.
 * @param {string} [ref] - Tree to resolve against.
 * @param {{git?: Function}} [ctx] - Test seam; defaults to the ROOT-bound runner.
 * @returns {string[]} De-duplicated file paths, never a directory.
 */
export function expandToShippedFiles(paths, ref = 'FETCH_HEAD', ctx = {}) {
  const runGit = ctx.git || gitRaw;
  const seen = new Set();
  const files = [];
  const take = (p) => { if (p && !seen.has(p)) { seen.add(p); files.push(p); } };
  // Deliberately uncaught, for the same reason as isTracked: `ls-tree --
  // absent/` exits 0 with empty output, so a stale manifest entry needs no
  // handling here. A throw is therefore a real failure — an unreadable ref,
  // a timeout, a corrupt object store — and swallowing it would report "this
  // directory ships nothing" and drop every file under it from staging.
  //
  // -z: raw, NUL-separated names. Without it git quotes anything non-ASCII
  // per core.quotePath, and a quoted name is not a usable pathspec.
  // --literal-pathspecs: a directory prefix still resolves, but no name is
  // ever reinterpreted as a glob.
  const expandDir = (dir) => {
    const listed = runGit('--literal-pathspecs', 'ls-tree', '-r', '--name-only', '-z', ref, '--', dir);
    for (const file of listed.split('\0')) take(file);
  };

  // A slashless entry can still name a directory in the target tree (#7250):
  // passed through as a filename it reaches addPaths, whose rejectDirectories
  // guard throws on it, and the update stops at staging. Probe every slashless
  // entry in ONE ls-tree so ordinary file entries stay a single extra call for
  // the whole manifest; only actual directories pay for a recursive listing.
  const slashless = paths.filter((path) => !path.endsWith('/'));
  const slashlessSet = new Set(slashless);
  const slashlessDirs = new Set();
  if (slashless.length > 0) {
    // -t: a probe covering both `lib` and `lib/nested` descends into lib for
    // the nested pathspec, and without -t git drops the lib tree record from
    // the output. The parent then reads as an ordinary file below, a bare
    // directory reaches addPaths, and its guard stops the update at staging.
    // argvBatches with the fixed arguments counted: several hundred slashless
    // entries in one call can outgrow a Windows command line, and this probe
    // is deliberately uncaught (see above), so it must not be able to throw
    // for that reason outside the staging try.
    const fixedArgs = ['--literal-pathspecs', 'ls-tree', '-z', '-t', ref, '--'];
    const fixed = fixedArgs.reduce((total, arg) => total + arg.length + 1, 0);
    let probed = '';
    for (const batch of argvBatches(slashless, { budget: ARGV_BUDGET - fixed })) {
      probed += runGit(...fixedArgs, ...batch);
    }
    for (const record of probed.split('\0')) {
      if (!record) continue;
      const tab = record.indexOf('\t');
      if (tab === -1) continue;
      // "<mode> SP <type> SP <sha> TAB <name>"; a prefix pathspec could match
      // a longer name, so only an exact hit on a probed entry counts.
      if (record.slice(0, tab).split(' ')[1] === 'tree' && slashlessSet.has(record.slice(tab + 1))) {
        slashlessDirs.add(record.slice(tab + 1));
      }
    }
  }

  for (const path of paths) {
    if (path.endsWith('/')) { expandDir(path); continue; }
    if (slashlessDirs.has(path)) { expandDir(`${path}/`); continue; }
    take(path);
  }
  return files;
}

/**
 * Expand safe manifest coverage to concrete files that actually exist in a
 * tree. Unlike expandToShippedFiles(), absent direct entries are dropped: this
 * helper drives rollback deletion, where passing through a manifest spelling
 * that was never in the paired target would manufacture authority to remove it.
 */
export function manifestTreeFiles(paths, ref, userPaths = USER_PATHS, ctx = {}) {
  const runGit = ctx.git || gitRaw;
  const onRejected = ctx.onRejected || (() => {});
  const safePaths = filterSafeManifestPaths(paths, userPaths, onRejected);
  const seen = new Set();
  const files = [];
  for (const path of safePaths) {
    const listed = runGit('--literal-pathspecs', 'ls-tree', '-r', '--name-only', '-z', ref, '--', path);
    for (const file of listed.split('\0').filter(Boolean)) {
      const reason = unsafeManifestPathReason(file, userPaths);
      if (reason) {
        onRejected(file, reason);
        continue;
      }
      if (seen.has(file)) continue;
      seen.add(file);
      files.push(file);
    }
  }
  return files;
}

/**
 * Cap on the argv bytes of file paths handed to one git call.
 *
 * Expanding directories multiplies the pathspec count (283 manifest entries →
 * 817 files, ~22 KB of argv today), and Windows caps a whole command line at
 * 32,767 characters. Left as one call, this fix would carry the updater to
 * roughly two-thirds of that ceiling on the day it lands and grow with every
 * release — failing, eventually, inside the one tool a user cannot easily
 * repair by hand. Batching is a consequence of the expansion, not a flourish.
 */
const ARGV_BUDGET = 8000;

/**
 * Split file paths into runs whose joined length stays within ARGV_BUDGET, for
 * any git call that names files one by one. A single path wider than the
 * budget still goes out on its own.
 *
 * `cost` is what one path adds to the command line (by default the path and a
 * separator), and `budget` what the paths may use, for a caller whose command
 * also carries fixed arguments or per-path extras.
 *
 * @param {string[]} paths
 * @param {{cost?: (path: string) => number, budget?: number}} [options]
 * @returns {string[][]}
 */
function argvBatches(paths, { cost = (path) => path.length + 1, budget: limit = ARGV_BUDGET } = {}) {
  const batches = [];
  let batch = [];
  let budget = 0;
  for (const path of paths) {
    const size = cost(path);
    if (batch.length > 0 && budget + size > limit) {
      batches.push(batch);
      batch = [];
      budget = 0;
    }
    batch.push(path);
    budget += size;
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
}

/**
 * Stage the update's own system-layer files.
 *
 * `-f` is required, not defensive. Every path here is one the updater just
 * wrote from the target tree, but `git add` refuses an explicitly-named ignored
 * path and exits 1 — and because .gitignore is intentionally not in
 * SYSTEM_PATHS, a user's own rule can shadow a system file at any time.
 *
 * The trigger is specifically a DIRECTORY-level rule. git skips ignore rules for
 * an already-tracked file, so `writing-samples/README.md` under a `writing-
 * samples/README.md` rule stages fine — but under a blanket `writing-samples/`
 * it does not, because the match comes from the ignored directory. That blanket
 * shape is the one users reach for when hardening a checkout.
 *
 * The failure is quiet in the worst way: git stages the paths it accepted and
 * still exits non-zero, so apply() aborts before committing and leaves the
 * update on disk, staged, uncommitted — and repeats it on every later release.
 *
 * Callers must pass files, not directory pathspecs — see expandToShippedFiles.
 *
 * @param {string[]} paths - Repo-relative FILE paths to stage.
 * @param {{git?: Function}} [ctx] - Test seam; defaults to the ROOT-bound runner.
 */
export function addPaths(paths, ctx = {}) {
  if (paths.length === 0) return;
  // Enforced, not merely documented. Two call sites feed this function and both
  // build their list from SYSTEM_PATHS, so "callers must pass files" is exactly
  // the kind of precondition that holds until someone adds a third caller — and
  // the failure is a user's ignored files committed silently, which nothing
  // downstream reports. A comment could not have caught rollback(); this does.
  // Validate the WHOLE list before staging any of it. Checking inside the batch
  // loop meant a directory in a late batch was caught only after earlier batches
  // had already been added — the refusal would report a problem it had partly
  // committed to.
  rejectDirectories(paths, ctx.root || ROOT);
  const runGit = ctx.git || git;
  // --literal-pathspecs: these are filenames, and a name like `docs/[x].env`
  // read as a glob would force-add an ignored sibling `docs/x.env`. `--` ends
  // option parsing but does not stop pathspec interpretation.
  for (const batch of argvBatches(paths)) {
    runGit('--literal-pathspecs', 'add', '-f', '--', ...batch);
  }
}

/** Where a scoped update commit reads its pathspecs from, under the git dir. */
const COMMIT_PATHSPEC_FILE = 'career-ops-update-pathspecs';

/**
 * Write `paths` NUL-delimited to a file in the git dir, for
 * `git commit --pathspec-from-file=<file> --pathspec-file-nul`.
 *
 * A scoped commit cannot be split into batches — one commit per batch is a
 * different history — so the list leaves argv instead. The file is the same
 * one the failure message points at, so the recovery command it prints stays
 * runnable on Windows too, where the argv form of it is not (#5103).
 *
 * Each call gets its own file. A failed commit leaves its file for the
 * recovery command, and a later scoped commit must not overwrite or delete it.
 *
 * @param {string[]} paths
 * @param {{ git?: Function, root?: string }} [ctx]
 * @returns {string} The file's path as git printed it, relative to root.
 */
export function writePathspecFile(paths, ctx = {}) {
  const runGit = ctx.git || git;
  const name = `${COMMIT_PATHSPEC_FILE}-${randomBytes(6).toString('hex')}`;
  const file = runGit('rev-parse', '--git-path', name).trim();
  writeFileSync(resolve(ctx.root || ROOT, file), paths.map((p) => `${p}\0`).join(''));
  return file;
}

/**
 * `git commit -m <message> -- <paths>`, without putting <paths> on argv.
 *
 * Same commit, same `--only` semantics as the pathspec arguments it replaces:
 * git reads `--pathspec-from-file` as if each entry had been passed after
 * `--`. The file is removed on success and left in place on failure, where the
 * caller's recovery hint names it: the thrown error carries it as `pathspecFile`.
 *
 * @param {string} message
 * @param {string[]} paths - Must be non-empty; an empty list would commit the whole index.
 * @param {{ git?: Function, root?: string, literal?: boolean }} [ctx]
 */
export function commitPathspecs(message, paths, ctx = {}) {
  if (paths.length === 0) throw new Error('commitPathspecs needs at least one path');
  const runGit = ctx.git || git;
  const file = writePathspecFile(paths, ctx);
  try {
    runGit(
      ...(ctx.literal ? ['--literal-pathspecs'] : []),
      'commit', '-m', message, `--pathspec-from-file=${file}`, '--pathspec-file-nul',
    );
  } catch (err) {
    err.pathspecFile = file;
    throw err;
  }
  rmSync(resolve(ctx.root || ROOT, file), { force: true });
}

/**
 * Refuse anything that would make `git add -f` recurse.
 *
 * A trailing slash is the shape SYSTEM_PATHS uses, but it is not the hazard —
 * `git add -f -- docs` sweeps exactly as `docs/` does, and rollback() builds a
 * `removed` list in precisely that slash-stripped form a few lines from a call
 * site. Checking the string alone would guard the spelling and miss the bug.
 *
 * The question reduces to one `lstat`, because a path that is NOT on disk
 * cannot sweep anything: `git add -f` on an absent path can only stage
 * deletions of entries already in the index, and an ignored file cannot be one.
 * So the whole hazard is "does this name resolve to a directory right now".
 *
 * Asking the filesystem rather than the index also settles three cases an
 * index-descendant test gets wrong: a directory replaced by a regular file of
 * the same name (stale index entries below it would read as a directory), a
 * non-canonical spelling like `./docs` or `docs/.` (whose ls-files output is
 * canonical and never prefix-matches), and an untracked directory such as
 * `node_modules` (no index entries at all, yet fully sweepable).
 *
 * @param {string[]} paths - Repo-relative paths about to be force-added.
 * @param {string} root - Repository root; injectable so the test seam resolves
 *   against its fixture instead of the module-level ROOT.
 */
function rejectDirectories(paths, root) {
  const dirs = paths.filter(p => {
    if (p.endsWith('/')) return true;
    try {
      return lstatSync(join(root, p)).isDirectory();
    } catch {
      // Absent from the worktree: a staged deletion, or a file this run is
      // about to create. Neither can recurse.
      return false;
    }
  });
  if (dirs.length > 0) {
    throw new Error(
      `addPaths received directory pathspec(s), which -f would sweep ignored files from: ` +
      `${dirs.join(', ')}. Resolve them with expandToShippedFiles() first.`
    );
  }
}

// Git's "exclude this from the pathspec" magic prefix. Preserved files are held
// out of the checkout, the staging and the scoped commit with it, so the one
// place that has to recognise such an entry again — the index-commit guard —
// reads the prefix from here rather than re-spelling it.
const EXCLUDE_PATHSPEC_PREFIX = ':(exclude)';
const LITERAL_EXCLUDE_PATHSPEC_PREFIX = ':(exclude,literal)';

/**
 * The concrete FILE list to stage and scope-commit for an update.
 *
 * `pathsToStage` is a git PATHSPEC list: positive manifest entries (files, and
 * directory entries ending in '/') plus `:(exclude)<path>` specs for files this
 * install preserved (#2337). Two consumers need a plain file list, not that
 * pathspec list:
 *
 *   - addPaths force-adds under `--literal-pathspecs`, where a `:(exclude)`
 *     spec is read as a LITERAL, nonexistent filename. git aborts with "pathspec
 *     did not match any files" and the whole update commit dies half-done — the
 *     exact break a preserved local edit (a Docker/sandbox `Dockerfile`) hit in
 *     the field. The exclude specs simply must not reach it.
 *   - the scoped commit is clearest, and mode-safe, naming exactly what staged.
 *
 * So expand only the positive specs against the target tree, then SUBTRACT the
 * preserved files. Subtraction is what the exclude spec was meant to do and,
 * during staging, never did: a preserved file living under a positive DIRECTORY
 * entry (`providers/` over a preserved `providers/acme.mjs`) is pulled in by the
 * expansion and has to be removed here, not merely appended as a spec the
 * expansion ignores.
 *
 * @param {string[]} pathsToStage - positive specs + `:(exclude)<path>` specs.
 * @param {string[]|Set<string>} [preserved] - exact preserved file paths.
 * @param {string} [ref] - tree the directory entries resolve against.
 * @param {{git?: Function}} [ctx] - test seam; defaults to the ROOT-bound runner.
 * @returns {string[]} concrete file paths, preserved files removed, no exclusions.
 */
export function stagingFileList(pathsToStage, preserved = [], ref = 'FETCH_HEAD', ctx = {}) {
  const preservedSet = preserved instanceof Set ? preserved : new Set(preserved);
  const positives = pathsToStage.filter((spec) => !spec.startsWith(EXCLUDE_PATHSPEC_PREFIX));
  return expandToShippedFiles(positives, ref, ctx).filter((path) => !preservedSet.has(path));
}

/**
 * Staged paths that are NOT covered by `owned`.
 *
 * Used to decide whether committing the whole index is equivalent to a
 * pathspec-scoped commit. Entries in `owned` may be directories (`providers/`,
 * `tests/`), which cover everything beneath them, or exact file paths.
 *
 * `preserved` is the update's preserved-file list (#2337): system files THIS
 * install modified locally, which the update deliberately leaves alone. They are
 * not the update's to commit, so a staged preserved path is reported as
 * unrelated even when an owned DIRECTORY contains it — `providers/acme.mjs` is
 * unrelated although `providers/` is owned.
 *
 * It has to be passed separately rather than inferred from `owned`, because the
 * caller expresses preservation as `:(exclude)<path>` git pathspecs and those
 * never match a staged path: the `providers/` entry would still claim the file,
 * the guard would wave the bare index commit through, and the content the user
 * asked to keep would be swept into it — #915 bug 2, reintroduced through the
 * guard that exists to prevent it.
 *
 * Deliberately reads `--cached` rather than `git status`: only what is STAGED
 * can end up in a commit, and an unstaged working-tree edit is irrelevant to
 * that question.
 *
 * Takes the git runner as a seam (defaulting to the ROOT-bound one) so it can be
 * driven against a throwaway repo, matching removeAdditionsNotInHead and
 * tests/updater-rollback-behavior.test.mjs.
 *
 * Takes a RAW git runner — one that does not trim — because a path may
 * legitimately begin or end with a space and trimming would rewrite it.
 *
 * @param {string[]} owned
 * @param {string[]} [preserved] exact paths the update leaves to the user
 * @param {(...args: string[]) => string} [run] raw git runner; defaults to ROOT
 * @returns {string[]} staged paths the update does not own (empty ⇒ safe to commit the index)
 */
export function stagedPathsOutside(owned, preserved = [], run = (...args) => gitRawIn(ROOT, ...args)) {
  // -z, and no trimming. Without it git quotes any path holding a space, quote
  // or newline, and trimming would additionally rewrite a legitimate name: a
  // staged ` scan.mjs` (leading space) becomes `scan.mjs`, matches an owned
  // entry, and is silently treated as the update's own file — sweeping a user's
  // work into the commit, which is the exact #915 bug 2 regression this guard
  // exists to prevent. NUL-delimited output is unambiguous and unquoted.
  const staged = run('diff', '--cached', '--name-only', '-z');
  return pathsOutsideUpdate(staged, owned, preserved);
}

/** Unstaged tracked paths that must be isolated before switching branches. */
export function unstagedPathsOutside(owned, preserved = [], run = (...args) => gitRawIn(ROOT, ...args)) {
  return pathsOutsideUpdate(run('diff', '--name-only', '-z'), owned, preserved);
}

function pathsOutsideUpdate(listed, owned, preserved) {
  if (!listed) return [];

  const files = new Set();
  const dirs = [];
  for (const entry of owned) {
    if (entry.endsWith('/')) dirs.push(entry);
    else files.add(entry);
  }
  // Preservation wins over ownership, hence the check BEFORE the owned lookups:
  // being inside an owned directory is exactly the case that would otherwise
  // claim a preserved file. Exact paths only — the preserved list comes from
  // `git diff --name-only` / `git ls-files`, which never emit directories.
  const preservedFiles = new Set(preserved);

  return listed.split('\0')
    .filter(path => path !== '')
    .filter(path => preservedFiles.has(path)
      || (!files.has(path) && !dirs.some(dir => path.startsWith(dir))));
}

/**
 * Whether any of these paths is an input to the compiled dashboard: a Go
 * source, or the go.mod/go.sum that pin its dependencies. A dependency bump
 * changes only those two files, and a binary built before it keeps the old
 * dependency code until something rebuilds it.
 *
 * @param {string[]} paths - Changed paths, relative to the install root.
 * @returns {boolean}
 */
export function dashboardBuildInputsChanged(paths) {
  return paths.some((path) => path.startsWith('dashboard/')
    && (path.endsWith('.go') || path === 'dashboard/go.mod' || path === 'dashboard/go.sum'));
}

/**
 * The dashboard binary's filename, as build-dashboard.mjs names it. `go build
 * -o` uses the name exactly as given, so on Windows it must carry the `.exe`:
 * without it Go writes an extension-less file beside the career-dashboard.exe
 * the user runs, and that one stays stale.
 *
 * @param {string} [platform]
 * @returns {string}
 */
export function dashboardBinaryName(platform = process.platform) {
  return platform === 'win32' ? 'career-dashboard.exe' : 'career-dashboard';
}

function dashboardInputsChangedSinceHead() {
  try {
    const changed = git('diff', '--name-only', 'HEAD', '--', 'dashboard');
    return dashboardBuildInputsChanged(changed.split('\n'));
  } catch {
    return false;
  }
}

function rebuildDashboardBinaryIfNeeded() {
  if (!dashboardInputsChangedSinceHead()) return;

  const binary = dashboardBinaryName();
  try {
    execFileSync('go', ['build', '-o', binary, '.'], {
      cwd: join(ROOT, 'dashboard'),
      timeout: DASHBOARD_REBUILD_TIMEOUT_MS,
      stdio: 'pipe',
    });
    console.log(`dashboard binary rebuilt (dashboard/${binary})`);
  } catch {
    console.log('dashboard binary rebuild skipped -- run `npm run build:dashboard` manually');
  }
}

// ── CHECK ───────────────────────────────────────────────────────

// Session-start latency budget for check(): AGENTS.md runs the check on the
// first message of every session, so its worst case is user-visible dead time
// before the first interaction. The default channel makes one curl call, so
// its worst case is the curl JS backstop (12s). `--channel main` runs its curl
// calls in parallel (one wall-clock leg) and the git probe after them, so its
// worst case is the backstop + CHECK_GIT_PROBE_TIMEOUT_MS = 17s, paid
// ONLY when curl hangs (black-hole egress that swallows packets):
// deterministic failures — DNS, connection refused, curl missing from PATH —
// exit immediately regardless of the budget. The curl budget is deliberately
// not shortened to pay for the probe: on a slow-but-working connection with
// the git transport blocked, a shorter curl hangs up on an answer that was
// about to arrive and reports a false "offline" — the bug the git fallback
// exists to kill, one network over (#2550 review). (The stderr retry notice in
// checkMainChannel() serves direct terminal invocation; agent harnesses
// buffer stderr and surface it only after the process exits.)
const CHECK_CURL_MAX_TIME_S = 10;
const CHECK_CURL_BACKSTOP_MS = CHECK_CURL_MAX_TIME_S * 1000 + 2000;
const CHECK_GIT_PROBE_TIMEOUT_MS = 5000;

// curl helper used by check() — curl works inside the Claude Code sandbox
// where Node's built-in fetch() fails (ENOTFOUND) because the sandbox
// routes network traffic through an HTTP/HTTPS proxy that fetch() does
// not respect but curl handles transparently.  The --silent / --fail flags
// match the failure-handling already used throughout apply().
//
// Resolves the body, or null on any failure. `onError` receives the failure
// reason, so an "offline" answer can say what failed: ENOENT (curl not on
// PATH), HTTP 403 (--fail, e.g. API rate limit), a proxy/TLS failure and a
// real outage all land there. Exported for tests: the broken-curl guard is
// verified behaviorally by invoking this with a sabotaged PATH.
export function curlGet(url, extraArgs = [], onError = () => {}) {
  return new Promise((resolve) => {
    const failed = (detail) => { onError(detail); resolve(null); };
    // A corrupt or non-executable curl on PATH makes execFile throw
    // synchronously on Windows (spawn EFTYPE) instead of calling back —
    // catch that too, so a broken curl degrades to null instead of crashing
    // check(), which runs silently at the start of every session.
    try {
      execFile(
        'curl',
        ['--silent', '--fail', '--max-time', String(CHECK_CURL_MAX_TIME_S), ...extraArgs, url],
        { encoding: 'utf-8', timeout: CHECK_CURL_BACKSTOP_MS },
        (error, stdout) => {
          if (!error) return resolve(stdout.trim());
          // Killed by the JS backstop: error.code is null and the message is
          // the whole command line. curl hitting its own --max-time exits 28.
          // Name both, or the rendered detail is a bare "28" or a tautology.
          if (error.killed) return failed(`timeout (${CHECK_CURL_BACKSTOP_MS / 1000}s)`);
          if (error.code === 28) return failed(`timeout (${CHECK_CURL_MAX_TIME_S}s)`);
          failed(String(error.code || error.message.split('\n')[0]));
        }
      );
    } catch (error) {
      failed(String(error.code || error.message.split('\n')[0]));
    }
  });
}

/**
 * The commit SHA carried by a GitHub ref-API body, or '' when it carries none.
 *
 * A body that parses is not a body that answered. `object.sha` is a string the
 * far side chose, and a captive portal, a proxied error page or a truncated
 * response can all put something else there. Whatever comes back is handed
 * straight to `git merge-base --is-ancestor` by targetIdentityRefusal(), which
 * throws on a value git cannot resolve — and the caller reports that throw as
 * "does not descend from upstream main". That sentence is a claim about the
 * TARGET, and it is false: nothing was ever learned about the target, because
 * the authoritative side never produced a commit to compare it against.
 *
 * So the shape is checked here, at the boundary, and anything that is not a
 * full 40-hex object name becomes '' — the same "no answer available" both
 * callers already handle for offline and rate-limited runs. That is deliberately
 * not a refusal: per the second edge documented on targetIdentityRefusal(), a
 * body nobody could read is no more evidence of a rogue target than a rate limit
 * is, and the explicit refspec still ties the target to the requested ref.
 * apply() prints its "could not be cross-checked" note instead of asserting
 * something about the target that was never checked.
 *
 * @param {string} raw - The raw response body from the GitHub ref API.
 * @returns {string} A 40-hex object name, or '' when the body carries none.
 */
export function authoritativeShaFromRefBody(raw) {
  let sha;
  try {
    sha = String(JSON.parse(raw)?.object?.sha || '').trim();
  } catch {
    return ''; // malformed API response
  }
  return /^[0-9a-f]{40}$/.test(sha) ? sha : '';
}

/**
 * The object GitHub reports for an upstream ref, or '' when it cannot be read.
 *
 * The single source of the authoritative SHA, so check() and apply() cannot
 * drift into asking different questions about the same ref. '' means "no
 * answer available" (offline, rate limited, unparseable body) and is never a
 * claim about any commit — both callers treat it that way. For an annotated
 * tag this is the tag object rather than the commit it points at; git peels it
 * where targetIdentityRefusal() consults it, since the fetch brought the tag
 * object in with the ref.
 *
 * @param {string} refspec - A full upstream ref, e.g. `refs/heads/main` or
 *   `refs/tags/career-ops-v1.34.0` (see refspecForTarget()).
 * @param {typeof curlGet} [runCurlGet] - injection seam for check()'s tests.
 * @returns {Promise<string>} An object SHA, or '' when unavailable.
 */
async function upstreamRefCommit(refspec, runCurlGet = curlGet) {
  const raw = await runCurlGet(`${UPSTREAM_REF_API}/${refspec.replace(/^refs\//, '')}`, [
    '--header', 'Accept: application/vnd.github+json',
    '--header', 'User-Agent: career-ops-update-checker',
  ]);
  if (raw === null) return '';
  return authoritativeShaFromRefBody(raw);
}

/**
 * The full upstream ref apply() fetches for a resolved target: `main` becomes
 * `refs/heads/main` and a career-ops release tag becomes `refs/tags/<tag>`.
 *
 * A bare name is a shorthand the remote resolves, and it is what let a plain
 * `git fetch <repo> main` leave a tag in FETCH_HEAD (#3052). Spelling the ref
 * out also makes the answer unambiguous if a branch and a tag ever share a
 * name. Anything else is refused rather than guessed at: resolveTargetRef()
 * only ever produces these two shapes, so a third one reaching here (a
 * tampered CAREER_OPS_UPDATE_TARGET_REF, say) is not something to fetch.
 *
 * @param {string} targetRef - what resolveTargetRef() returned.
 * @returns {string}
 */
export function refspecForTarget(targetRef) {
  if (targetRef === 'main') return 'refs/heads/main';
  if (releaseTagVersion(targetRef)) return `refs/tags/${targetRef}`;
  throw new Error(`Refusing to fetch '${targetRef}': not main and not a career-ops release tag.`);
}

// ── CHANNEL RESOLUTION ──────────────────────────────────────────

/**
 * Value of a value-taking flag in either `--flag value` or `--flag=value`
 * form; `undefined` when the flag is absent, `null` when it is present with
 * no value after it. Same reading as lib/cli-flags.mjs's flagValue()/hasFlag(),
 * kept local because this file must stay self-loading (see the NOTE at the
 * top). An `argv.indexOf('--flag')` lookup cannot see the `=` form, so
 * `apply --channel=main` silently installed the release channel and
 * `--channel=mian` skipped the unknown-channel check below.
 *
 * @param {string[]} argv
 * @param {string} flag - Flag name including leading dashes.
 * @returns {string|null|undefined}
 */
function argvFlagValue(argv, flag) {
  const eq = argv.find((a) => typeof a === 'string' && a.startsWith(`${flag}=`));
  if (eq !== undefined) return eq.slice(flag.length + 1);
  const idx = argv.indexOf(flag);
  if (idx === -1) return undefined;
  return argv[idx + 1] ?? null;
}

/** Whether `flag` was given more than once, in either form: argvFlagValue reads only one of them. */
function argvFlagRepeated(argv, flag) {
  return argv.filter((a) => a === flag || (typeof a === 'string' && a.startsWith(`${flag}=`))).length > 1;
}

/**
 * Which channel apply() should fetch from: the `--channel` flag wins over
 * CAREER_OPS_UPDATE_CHANNEL (the re-exec'd child's copy of the parent's
 * resolved choice — see resolveTargetRef()'s callers). Unset means the
 * default, 'release'. Anything else is a typo, not a third channel, so it
 * throws before any lock or network call rather than silently doing
 * something the caller didn't ask for.
 *
 * @param {string[]} argv - process.argv (or a test double).
 * @param {NodeJS.ProcessEnv} env - process.env (or a test double).
 * @returns {'release'|'main'}
 */
function resolveChannel(argv, env) {
  const fromFlag = argvFlagValue(argv, '--channel');
  const requested = fromFlag !== undefined ? fromFlag : env.CAREER_OPS_UPDATE_CHANNEL;
  if (requested === undefined || requested === null || requested === 'release') return 'release';
  if (requested === 'main') return 'main';
  throw new Error(`Unknown --channel '${requested}'. Supported channels: release (default), main.`);
}

// release-please-config.json also releases a sibling `web` component, tagged
// `web-vX.Y.Z` — see resolveTargetRef()'s doc comment for why this matters.
const RELEASE_TAG_PREFIX = 'career-ops-v';

// The whole tag, anchored at both ends. SEMVER_RE is suffix-anchored (it has
// to be, to read `career-ops-v1.9.0` and `v1.9.0` alike), so the prefix check
// plus SEMVER_RE on its own let `career-ops-vpreview-v1.32.0` through: right
// prefix, and a valid `-v1.32.0` suffix. A release tag is exactly the prefix
// followed by X.Y.Z, nothing between.
export const RELEASE_TAG_RE = new RegExp(`^${RELEASE_TAG_PREFIX}(\\d+\\.\\d+\\.\\d+)$`);

/**
 * The version a career-ops release tag names (`career-ops-v1.33.0` → `1.33.0`),
 * or '' for anything that is not exactly such a tag. Shared by apply()'s
 * resolveTargetRef() and check()'s latestRelease(), so the prompt and the
 * install agree on what counts as a release.
 *
 * @param {string} tagName
 * @returns {string}
 */
export function releaseTagVersion(tagName) {
  const match = String(tagName || '').trim().match(RELEASE_TAG_RE);
  return match ? match[1] : '';
}

/**
 * The highest career-ops release named in raw `git ls-remote --tags` output,
 * or '' when there is none. Each tag goes through releaseTagVersion(), so the
 * git fallback and the releases API agree on what counts as a release: the
 * sibling `web-v*` component, historical bare tags and malformed
 * `career-ops-v…` tags are all ignored. Peeled `^{}` refs collapse onto their
 * tag; a stray \r from a CRLF-translating wrapper is stripped before matching.
 *
 * @param {string} lsRemoteOutput
 * @returns {string}
 */
export function highestReleaseTag(lsRemoteOutput) {
  let best = '';
  for (const line of String(lsRemoteOutput || '').split('\n')) {
    const tag = (line.split('\t')[1] || '')
      .replace(/\r$/, '')
      .replace(/^refs\/tags\//, '')
      .replace(/\^\{\}$/, '');
    const version = releaseTagVersion(tag);
    if (version && (!best || compareVersions(version, best) > 0)) best = version;
  }
  return best;
}

/**
 * The latest career-ops release as seen over git, the transport apply() uses
 * on `--channel main`. Consulted by checkMainChannel() only when both curl
 * sources failed: curl failing is not proof of being offline — curl may be
 * missing from PATH, the proxy may be configured only in git config
 * (http.proxy), or raw.githubusercontent.com / api.github.com may be filtered
 * while github.com is reachable. In all of those, apply would succeed, so
 * check must not report "offline".
 *
 * Returns { ok: true, version } when upstream answered (version is '' when it
 * carries no release tag) and { ok: false, detail } when git failed too.
 * Never throws.
 *
 * @param {string} [repoUrl] - fixture injection only (a deterministic failing
 *   remote); the production caller always uses CANONICAL_REPO.
 * @returns {{ok: true, version: string} | {ok: false, detail: string}}
 */
export function gitRemoteVersion(repoUrl = CANONICAL_REPO) {
  try {
    // Direct execFileSync rather than gitQuiet: this probe runs at session
    // start, so it takes the check's tight budget, not the general git one.
    // GIT_TERMINAL_PROMPT=0 suppresses terminal credential prompts, but on
    // Windows Git Credential Manager pops a GUI dialog that flag does not
    // cover — `-c credential.helper=` disables helpers entirely (safe: an
    // anonymous read of a public repo) and GCM_INTERACTIVE=never covers
    // gitconfigs that force GCM some other way.
    const out = execFileSync('git', ['-c', 'credential.helper=', 'ls-remote', '--tags', repoUrl], {
      cwd: ROOT,
      encoding: 'utf-8',
      timeout: CHECK_GIT_PROBE_TIMEOUT_MS,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
    });
    return { ok: true, version: highestReleaseTag(out) };
  } catch (error) {
    // Keep the reason. A non-zero git exit sets error.status, not error.code,
    // and leaves the diagnosis ("fatal: unable to access …") in stderr; the
    // message is only the "Command failed: git …" tautology. error.code covers
    // spawn-level failures with empty stderr (ENOENT, ETIMEDOUT).
    const stderrLine = String(error.stderr || '').trim().split('\n')[0].replace(/\r$/, '');
    return { ok: false, detail: stderrLine || error.code || String(error.message || error).split('\n')[0] };
  }
}

/**
 * The release version apply() would go BACK to, or '' when there is nothing
 * to refuse. On the default channel an install can sit ahead of the latest
 * release (VERSION bumped on main while the tag is still being published, a
 * fork, a hand-edited VERSION). Installing that older tag would bootstrap an
 * older updater — one that predates the release channel and fetches main —
 * so the command would install main's tree while claiming a release (#3845
 * review). check() already reports such an install as up-to-date; apply()
 * now agrees and installs nothing. The same version is not refused: re-applying
 * the release you are on is how its files are restored.
 *
 * @param {string} local - the installed VERSION.
 * @param {string} targetRef - what resolveTargetRef() returned.
 * @returns {string}
 */
export function newerThanTarget(local, targetRef) {
  const target = releaseTagVersion(targetRef);
  return target && compareVersions(local, target) > 0 ? target : '';
}

/**
 * Resolve the git ref apply() should fetch from CANONICAL_REPO.
 *
 * Default channel ('release'): the newest published career-ops release tag,
 * read from RELEASES_API. main's tip is not a safe default — release-please
 * can bump VERSION on main hours before the matching tag lands, so a
 * same-moment `main` checkout can carry a version string with none of that
 * release's guarantees (an intermediate commit, not a reproducible one).
 * `--channel main` opts back into the old behavior: every merge, including
 * whatever's mid-flight between a bad one and its fix.
 *
 * Fails loudly on the default channel instead of falling back to 'main' —
 * a silent fallback would reintroduce the exact bug this exists to close,
 * and on exactly the network blip that makes it matter most. This includes
 * a tag returned by GitHub that isn't ours: this is a manifest-mode
 * monorepo (release-please-config.json also releases a `web` component,
 * tagged `web-vX.Y.Z`), and RELEASES_API's `/releases/latest` returns
 * whichever release was created most recently across BOTH components —
 * correct only because release.yml's "Keep the career-ops release marked
 * as Latest" step re-asserts it on every push. If that step ever silently
 * stopped running, this would otherwise fetch and install a `web` tag
 * without complaint; the RELEASE_TAG_PREFIX + SEMVER_RE check makes that
 * fail loudly and diagnosably instead, naming the unexpected tag rather
 * than silently installing it or fetching a ref that doesn't exist.
 *
 * @param {string[]} argv - process.argv (or a test double).
 * @param {NodeJS.ProcessEnv} env - process.env (or a test double).
 * @param {{curlGet?: typeof curlGet}} [ctx] - injection seam for tests.
 * @returns {Promise<string>} A ref fetchable from CANONICAL_REPO: a release
 *   tag verbatim (e.g. `career-ops-v1.32.0`) or the literal `main`.
 */
export async function resolveTargetRef(argv, env, ctx = {}) {
  // A session offer can go stale before confirmation. Compare it with the
  // normal channel resolution so the flag can never select a tag to install.
  const expected = argvFlagValue(argv, '--expect-ref');
  if (expected !== undefined) {
    if (argvFlagRepeated(argv, '--expect-ref')) {
      throw new Error('Supply --expect-ref only once.');
    }
    if (expected !== 'main' && !RELEASE_TAG_RE.test(expected)) {
      throw new Error('--expect-ref needs main or a career-ops-vX.Y.Z release tag.');
    }
  }
  const checkOffer = (resolved) => {
    if (expected !== undefined && expected !== resolved) {
      throw new Error(`Update target changed from ${expected} to ${resolved}. Check again and confirm the new target.`);
    }
    return resolved;
  };

  const runCurlGet = ctx.curlGet || curlGet;
  if (resolveChannel(argv, env) === 'main') {
    return checkOffer('main');
  }

  const releaseRaw = await runCurlGet(RELEASES_API, [
    '--header', 'Accept: application/vnd.github.v3+json',
    '--header', 'User-Agent: career-ops-update-checker',
  ]);
  if (releaseRaw === null) {
    throw new Error(
      `Could not reach ${RELEASES_API} to resolve the latest career-ops release. ` +
      'Retry, or run with --channel main to update from the latest commit on main instead.',
    );
  }

  let tagName = '';
  try {
    tagName = String(JSON.parse(releaseRaw)?.tag_name || '').trim();
  } catch {
    // Unparseable body; tagName stays empty and falls through to the throw below.
  }
  if (!tagName) {
    throw new Error(
      `GitHub returned no usable release tag from ${RELEASES_API}. ` +
      'Retry, or run with --channel main to update from the latest commit on main instead.',
    );
  }
  // Prefix AND shape, as one anchored match: 'career-ops-vnot-a-version'
  // passes a prefix-only check, and 'career-ops-vpreview-v1.32.0' passes a
  // prefix check plus the suffix-anchored SEMVER_RE — neither is a release.
  if (!releaseTagVersion(tagName)) {
    // Almost certainly the sibling `web` component's tag surfacing because
    // release.yml's Latest-reassignment step didn't run (wrong prefix) — see
    // the doc comment above — or a malformed tag (right prefix, no valid
    // version). Fetching either anyway would silently install the wrong
    // content or crash on a nonexistent ref; naming it here turns that into
    // an actionable report instead.
    throw new Error(
      `${RELEASES_API} returned '${tagName}', which is not a valid ${RELEASE_TAG_PREFIX}X.Y.Z release tag — ` +
      `likely the sibling 'web' component's release surfacing instead of career-ops's, or a malformed tag. ` +
      'Retry, or run with --channel main to update from the latest commit on main instead.',
    );
  }
  return checkOffer(tagName);
}

// ── DISMISS MARKER ──────────────────────────────────────────────

const DISMISS_FILE = '.update-dismissed';

/**
 * Read the dismiss marker. dismiss() writes JSON naming the release the user
 * declined: {"version":"1.34.0","at":"<ISO>"}. Installs that dismissed before
 * that hold a bare ISO timestamp instead: when they said no, release unknown.
 *
 * @param {string|null} text - the marker's contents, or null when absent.
 * @returns {{version: string, at: string}|null}
 */
export function parseDismissMarker(text) {
  if (text === null || text === undefined) return null;
  const raw = String(text).trim();
  let parsed = null;
  try { parsed = JSON.parse(raw); } catch { /* legacy marker: a bare timestamp */ }
  if (parsed && typeof parsed === 'object') {
    const version = typeof parsed.version === 'string' && /^\d+\.\d+\.\d+$/.test(parsed.version) ? parsed.version : '';
    const at = typeof parsed.at === 'string' && !Number.isNaN(Date.parse(parsed.at)) ? parsed.at : '';
    return { version, at };
  }
  return { version: '', at: Number.isNaN(Date.parse(raw)) ? '' : raw };
}

/**
 * Whether a "no" still covers the release on offer. A "no" answers one
 * release, not updates in general: before, any marker silenced check() for
 * good, so declining one prompt meant never hearing about a release again.
 *
 *   - A marker naming a version covers that release and older ones; a newer
 *     release asks again.
 *   - A legacy timestamp marker covers releases published up to that moment;
 *     one published later asks again.
 *   - A "no" we cannot place (no version, no usable timestamps) keeps
 *     covering: better to miss one prompt than overrule the user's answer.
 *
 * @param {{version: string, at: string}|null} marker
 * @param {string} remote - the offered release's version, X.Y.Z.
 * @param {string} publishedAt - the offered release's published_at (ISO).
 * @returns {boolean}
 */
export function dismissalCovers(marker, remote, publishedAt) {
  if (!marker) return false;
  if (marker.version) return compareVersions(remote, marker.version) <= 0;
  const at = Date.parse(marker.at || '');
  const published = Date.parse(publishedAt || '');
  if (Number.isNaN(at) || Number.isNaN(published)) return true;
  return published <= at;
}

function readDismissMarker() {
  const path = join(ROOT, DISMISS_FILE);
  return existsSync(path) ? readFileSync(path, 'utf-8') : null;
}

// ── WEB COMPONENT (#3269) ───────────────────────────────────────
//
// web/ is a release component of its own (the `web` package in
// release-please-config.json, tagged web-vX.Y.Z) and is deliberately in no
// updater manifest, so a plain apply() never touches it: an install keeps the
// web/ it was cloned with while the core moves on, and the scheduled-scan service
// keeps running that web/'s runner. Updating web/ is a separate decision, made
// with `apply --include-web --confirm` (lib/update-web.mjs). check() only
// reports it, by comparing the version in the installed web/package.json
// with the one the target ref ships. release-please writes that field for each
// web release, so it names the web release, unlike VERSION or HEAD.

const RAW_REPO_BASE = 'https://raw.githubusercontent.com/career-ops-hq/career-ops';
const WEB_PACKAGE_JSON = 'web/package.json';

/**
 * The X.Y.Z version a web/package.json text declares, or '' when it declares
 * none that compareVersions() can read (unparseable JSON, no version, a
 * pre-release or any other shape).
 *
 * @param {string|null} text
 * @returns {string}
 */
export function webPackageVersion(text) {
  let pkg = null;
  try { pkg = JSON.parse(String(text)); } catch { return ''; }
  const version = typeof pkg?.version === 'string' ? pkg.version.trim() : '';
  return isComparableVersion(version) ? version : '';
}

/**
 * The web/ installed in a code root: absent, present with a readable version,
 * or present with a `detail` saying why its version cannot be read. The code
 * root, never the data root: web/ ships with the code (#3269).
 *
 * @param {string} [root]
 * @returns {{present: false} | {present: true, version: string, detail?: string}}
 */
export function installedWebVersion(root = ROOT) {
  if (!existsSync(join(root, 'web'))) return { present: false };
  const file = join(root, WEB_PACKAGE_JSON);
  let text;
  try {
    text = readFileSync(file, 'utf-8');
  } catch (err) {
    return { present: true, version: '', detail: `${WEB_PACKAGE_JSON}: ${err.code || err.message}` };
  }
  const version = webPackageVersion(text);
  return version ? { present: true, version } : { present: true, version: '', detail: `${WEB_PACKAGE_JSON} declares no X.Y.Z version` };
}

/**
 * Whether the installed web/ is behind the web/ that `targetRef` ships.
 *
 *   absent   no web/ in the code root (an install from before web/ existed,
 *            or one without it): nothing to report, and no network call
 *   current  the installed version is the one the target ships
 *   stale    the installed version is older: apply() will not change that
 *   ahead    the installed version is newer (a checkout ahead of the target)
 *   unknown  a version could not be read on one side; `detail` says which.
 *            Never reported as stale: there is no evidence either way.
 *
 * One read of the target's web/package.json, over the same curl check() uses.
 * Never throws.
 *
 * @param {string} targetRef - `main` or a career-ops release tag.
 * @param {{root?: string, curlGet?: typeof curlGet}} [ctx] - test seams.
 * @returns {Promise<{status: 'absent'} | {status: 'current'|'stale'|'ahead', local: string, remote: string, ref: string}
 *   | {status: 'unknown', ref: string, local?: string, detail: string}>}
 */
export async function webComponentStatus(targetRef, ctx = {}) {
  const installed = installedWebVersion(ctx.root || ROOT);
  if (!installed.present) return { status: 'absent' };
  const ref = targetRef;
  if (!installed.version) return { status: 'unknown', ref, detail: installed.detail };
  const local = installed.version;
  let url;
  try {
    url = `${RAW_REPO_BASE}/${refspecForTarget(targetRef)}/${WEB_PACKAGE_JSON}`;
  } catch (err) {
    return { status: 'unknown', ref, local, detail: err.message };
  }
  let failure = '';
  const raw = await (ctx.curlGet || curlGet)(url, [], (reason) => { failure = reason; });
  if (raw === null) return { status: 'unknown', ref, local, detail: `curl ${WEB_PACKAGE_JSON}: ${failure || 'failed'}` };
  const remote = webPackageVersion(raw);
  if (!remote) return { status: 'unknown', ref, local, detail: `${WEB_PACKAGE_JSON} at ${ref} declares no X.Y.Z version` };
  const order = compareVersions(local, remote);
  return { status: order < 0 ? 'stale' : (order > 0 ? 'ahead' : 'current'), local, remote, ref };
}

/**
 * The stderr notice check() prints when web/ is stale, or '' otherwise.
 * stdout stays the single JSON line agents parse; this is for a person who
 * ran the command in a terminal.
 *
 * @param {{web?: {status: string, local?: string, remote?: string, ref?: string}}} result
 * @returns {string}
 */
export function webStaleNotice(result) {
  const web = result?.web;
  if (web?.status !== 'stale') return '';
  return `career-ops update check: web/ is behind. Installed web ${web.local}; ${web.ref} ships web ${web.remote}.\n` +
    `A plain update-system.mjs apply leaves web/ at ${web.local} (#3269); \`apply --include-web --confirm\` updates it too.\n` +
    'Details: docs/SCRIPTS.md, sections update:check and update.\n';
}

// ── WEB/ COMPONENT UPDATE (opt-in) ──────────────────────────────
//
// `apply --include-web --confirm` and `rollback --include-web --confirm`
// replace web/ as one unit (#3269). The work is in lib/update-web.mjs, imported
// only when one of them asks for it (or for `recover-web`), so a plain apply
// loads none of it and changes nothing under web/.

/**
 * The journal an interrupted web/ update left in the git directory, or ''.
 * Read without importing lib/update-web.mjs: on an upgrade to the release that
 * adds it, the child checks this before that file is checked out.
 *
 * @param {string} [root]
 * @returns {string}
 */
/** The record of a dashboard start a web/ update still owes, or ''. */
export function pendingDashboardRestart(root = ROOT) {
  try {
    const path = join(gitIn(root, 'rev-parse', '--absolute-git-dir'), 'career-ops', 'web-update', 'restart-pending.json');
    return existsSync(path) ? path : '';
  } catch {
    return '';
  }
}

export function pendingWebUpdateJournal(root = ROOT) {
  let path;
  try {
    path = join(gitIn(root, 'rev-parse', '--absolute-git-dir'), 'career-ops', 'web-update', 'journal.json');
  } catch {
    // No git dir to read: apply and rollback stop on their own git calls.
    return '';
  }
  try {
    lstatSync(path);
    return path;
  } catch (err) {
    // Only a journal that is not there is absent. One that cannot be checked
    // (a folder without permission) might be there: report it as pending, so
    // apply and rollback stop before writing anything.
    return /** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT' || /** @type {NodeJS.ErrnoException} */ (err).code === 'ENOTDIR' ? '' : path;
  }
}

/**
 * apply and rollback do not start while an interrupted web/ update is pending:
 * web/ may be missing or hold the new tree uncommitted, and building on that
 * would make it harder to put back. recover-web restores it first.
 *
 * @param {string} cmd
 * @param {string} [note] - Added after the retry instruction.
 */
function assertNoPendingWebUpdate(cmd, note = '') {
  const journal = pendingWebUpdateJournal();
  if (!journal) return;
  throw new Error(
    `An interrupted web/ update was found (${journal}). Nothing was changed. `
    + 'Run `node update-system.mjs recover-web` to restore the web/ you had before it, '
    + `then run ${cmd} again.${note}`,
  );
}

/**
 * The line a plain apply prints when it leaves web/ behind the target, or ''.
 * Text only; the behaviour of a plain apply is unchanged.
 *
 * @param {string} targetCommit
 * @param {{legacyParent?: boolean, root?: string}} [options]
 * @returns {string}
 */
export function webLeftBehindNotice(targetCommit, { legacyParent = false, root = ROOT } = {}) {
  const installed = installedWebVersion(root);
  if (!installed.present || !installed.version) return '';
  let remote = '';
  try {
    remote = webPackageVersion(gitShowRaw(`${targetCommit}:${WEB_PACKAGE_JSON}`));
  } catch {
    return '';
  }
  if (!remote || compareVersions(installed.version, remote) >= 0) return '';
  const lines = [
    `web/ was not updated: it is at web ${installed.version}, and the target ships web ${remote}.`,
    `To update it too: node update-system.mjs apply ${INCLUDE_WEB_FLAG} --confirm (docs/SCRIPTS.md, section update).`,
  ];
  if (legacyParent) {
    lines.push(`The updater that started this run predates ${INCLUDE_WEB_FLAG}, so the flag, if you gave it, did not reach this step.`);
  }
  return lines.join('\n');
}

/**
 * The line a plain rollback prints when the backup's web/ differs from HEAD's,
 * or ''. Text only; a plain rollback leaves web/ alone.
 *
 * @param {string} backupBranch
 * @param {string} [root]
 * @returns {string}
 */
export function webRollbackNotice(backupBranch, root = ROOT) {
  try {
    const head = gitIn(root, 'rev-parse', '--verify', '--quiet', 'HEAD:web');
    const backup = gitIn(root, 'rev-parse', '--verify', '--quiet', `${backupBranch}:web`);
    if (head === backup) return '';
  } catch {
    // One side has no web/ tree: nothing a notice can point at.
    return '';
  }
  // The updater this rollback just restored is the one a second command runs:
  // one from before --include-web cannot restore web/, so it is not offered.
  let restoredKnowsFlag = true;
  try {
    restoredKnowsFlag = readFileSync(join(root, 'update-system.mjs'), 'utf8').includes(INCLUDE_WEB_FLAG);
  } catch { /* unreadable: the command is still the one to name */ }
  if (!restoredKnowsFlag) {
    return `web/ was left as it is, and the updater restored from ${backupBranch} predates ${INCLUDE_WEB_FLAG}, so it cannot restore web/. `
      + `web/ stays at its newer version until an update with ${INCLUDE_WEB_FLAG} brings it in step.`;
  }
  return `web/ was left as it is. To restore it from ${backupBranch} too: node update-system.mjs rollback ${INCLUDE_WEB_FLAG} --confirm`;
}

/** The context lib/update-web.mjs works through, for this checkout. */
async function webUpdateContext(dataRoot) {
  const mod = await import('./lib/update-web.mjs');
  const ctx = mod.createWebUpdateContext({
    root: ROOT,
    dataRoot,
    env: process.env,
    locallyModified: (paths, ref) => locallyModifiedSystemFiles(paths, ref),
    // The user layer, with what this install declares in LOCAL_PATHS_FILE: a
    // path in it under web/ is never deleted or replaced by the web/ step.
    userPaths: () => effectiveUserPaths(),
    installTimeoutMs: WEB_INSTALL_TIMEOUT_MS,
    buildTimeoutMs: WEB_BUILD_TIMEOUT_MS,
    lockWaitMs: WEB_LOCK_WAIT_MS,
  });
  return { mod, ctx };
}

/** The data root apply() resolves, for the commands that do not resolve one themselves. */
async function resolvedDataRoot() {
  try {
    const { getCareerOpsRoot } = await import('./path-resolver.mjs');
    return getCareerOpsRoot();
  } catch (err) {
    if (err?.name === 'UnsafeDataRootError') throw err;
    return ROOT;
  }
}

/**
 * Run the web/ transaction and report it. Never throws: it runs after a
 * committed core update (or rollback), which an exception must not unwind.
 *
 * @param {{source: string, coreVersion: string, dataRoot: string, label: string, rollbackFrom?: string, rollback?: boolean}} options
 * @returns {Promise<boolean>} true when web/ ended where it was asked to be.
 */
async function runWebUpdate({ source, coreVersion, dataRoot, label, rollbackFrom = '', rollback = false }) {
  console.log('');
  console.log(rollbackFrom ? `Restoring web/ from ${rollbackFrom}...` : 'Updating web/ as one unit...');
  let result;
  try {
    const { mod, ctx } = await webUpdateContext(dataRoot);
    result = await mod.updateWebComponent(ctx, {
      source,
      label,
      rollback,
      message: (plan) => mod.webCommitMessage({ coreVersion, from: plan.from, to: plan.to, rollbackFrom }),
    });
  } catch (err) {
    result = { status: 'deferred', reason: `the web/ update could not start (${err.message})` };
  }
  // The commit is the one the transaction made and kept: an update it undid,
  // or refused because HEAD had moved, names none.
  return { ok: reportWebResult(result), commit: result.status === 'updated' ? result.commit || '' : '' };
}

/** The web/ files were put back, but HEAD moved on from the web/ commit and was left alone. */
function webHeadNote(note, commit) {
  console.error(`HEAD was not changed back: ${note}.`);
  if (commit) {
    console.error(`The web/ commit ${commit.slice(0, 12)} stays in history, so web/ now shows as changed (git status -- web/).`);
    console.error(`To drop it: git revert ${commit.slice(0, 12)}. To keep it: git checkout HEAD -- web, then install and build it`);
    console.error('(node web/scripts/web-service.mjs restart for the service, or npm ci && npm run build in web/).');
  }
}

// The start a web/ update owes is kept on record (restart-pending.json) until
// the service runs, and recover-web makes it the way the update does: it checks
// the installed definition still runs this checkout's web/, then loads and
// starts it. `web-service.mjs restart` only restarts a job the manager still
// has, and on macOS the update unloaded it (launchctl bootout).
const DASHBOARD_START_HINT = 'Once the cause is fixed, start it with: node update-system.mjs recover-web';

/**
 * Print what the web/ transaction did, in the terms the user acts on.
 *
 * @param {{status: string, reason?: string, from?: string, to?: string, saved?: string, carried?: string[], serviceError?: string,
 *   plan?: {localChanges?: string[], untrackedCollisions?: string[], userOwned?: string[]}}} result
 * @returns {boolean} true when complete.
 */
export function reportWebResult(result) {
  const version = (v) => (v ? `web ${v}` : 'no web/');
  const listed = (label, files = []) => {
    if (files.length === 0) return;
    console.error(`  ${label}:`);
    for (const file of files.slice(0, 20)) console.error(`    ${file}`);
    if (files.length > 20) console.error(`    … and ${files.length - 20} more`);
  };
  switch (result.status) {
    case 'current':
      console.log(result.reason ? `web/ left as it is: ${result.reason}.` : `web/ is already what the target ships (${version(result.to)}).`);
      if (result.serviceError) {
        console.error(`An earlier web/ update stopped the dashboard service, and it could not be started again: ${result.serviceError}`);
        console.error(DASHBOARD_START_HINT);
        return false;
      }
      return true;
    case 'updated':
      console.log(`web/ updated: ${version(result.from)} → ${version(result.to)}.`);
      if (result.carried?.length) console.log(`Kept ${result.carried.length} untracked or ignored file(s) you had under web/ (for example ${result.carried[0]}).`);
      if (result.saved) console.log(`Ignored files the new web/ ships in their place were saved in ${result.saved}.`);
      if (result.cleanupError) console.error(`Cleaning up after the update failed: ${result.cleanupError}. It can be deleted once you have checked web/.`);
      if (result.settleError) {
        console.error(`web/ is updated and committed, but its update journal could not be removed (${result.settleError}).`);
        console.error('Run `node update-system.mjs recover-web` to finish it: it keeps the new web/ and only cleans up.');
        return false;
      }
      if (result.serviceError) {
        console.error(`The dashboard service was running before the update and could not be started again: ${result.serviceError}`);
        console.error(DASHBOARD_START_HINT);
        return false;
      }
      return true;
    case 'deferred':
      console.error(`web/ was not updated: ${result.reason}. Nothing under web/ was changed.`);
      listed('Local changes the update would replace', result.plan?.localChanges);
      listed('Untracked files where the target ships files', result.plan?.untrackedCollisions);
      if (result.plan?.localChanges?.length || result.plan?.untrackedCollisions?.length) {
        console.error('web/ is replaced as one unit, so these cannot be kept. Commit them somewhere else or remove them');
        console.error('(git status -- web/ lists them), then run the same command again.');
      }
      listed(`Paths declared as yours (${LOCAL_PATHS_FILE}) that the update would delete or replace`, result.plan?.userOwned);
      if (result.plan?.userOwned?.length) {
        console.error('web/ is replaced as one unit: a tracked file becomes the target\'s (or goes where the target has none), install and build');
        console.error('output is deleted with the old tree, and an ignored file is replaced where the target ships one.');
        console.error('Move these out of there, or remove the declaration of a file the target ships, then run the same command again.');
      }
      if (result.serviceError) {
        // A start an earlier run still owed, tried here and failed: it stays on
        // record, and recover-web makes it.
        console.error(`The dashboard service could not be started again: ${result.serviceError}`);
        console.error(DASHBOARD_START_HINT);
      }
      return false;
    case 'rolled-back':
      console.error(`web/ update failed and was undone: ${result.reason}`);
      console.error(`web/ is back at ${version(result.from)}, with the dependencies and build it had before.`);
      if (result.headNote) webHeadNote(result.headNote, result.commit);
      if (result.serviceError) {
        console.error(`The dashboard service could not be started again: ${result.serviceError}`);
        console.error(DASHBOARD_START_HINT);
      }
      console.error('Fix the cause and run the same command again.');
      return false;
    default:
      console.error(`web/ update failed and could not be undone: ${result.reason}`);
      console.error('Run `node update-system.mjs recover-web` to restore the web/ you had before it.');
      return false;
  }
}

/**
 * `update-system.mjs recover-web`: restore the web/ an interrupted update left,
 * and start the dashboard service again if that update stopped it. Changes
 * nothing else, and needs no network. Refuses before changing anything while a
 * scheduled scan, the dashboard service (whose state must be readable) or any
 * process working in web/ may be using it (lib/update-web.mjs recoverWebUpdate).
 */
async function recoverWeb() {
  assertOwnGitToplevel();
  if (!claimUpdateLock(ROOT)) {
    console.error(updateLockBusyMessage(ROOT));
    process.exit(1);
  }
  try {
    const { mod, ctx } = await webUpdateContext(await resolvedDataRoot());
    const result = mod.recoverWebUpdate(ctx);
    if (result.status === 'restarted') {
      console.log(result.serviceError
        ? 'No interrupted web/ update was found, but an earlier one had stopped the dashboard service and was interrupted before starting it again.'
        : `No interrupted web/ update was found. An earlier one had stopped the dashboard service and was interrupted before starting it again: ${
          result.restarted ? 'started it' : result.dropped ? 'this checkout has no dashboard service left to start, so nothing was started' : 'it is running again'}.`);
      if (result.serviceError) {
        console.error(`The dashboard service could not be started again: ${result.serviceError}`);
        console.error(DASHBOARD_START_HINT);
        process.exitCode = 1;
      }
    }
    if (result.status === 'none' || result.status === 'restarted') {
      if (result.status === 'none') console.log('No interrupted web/ update was found. Nothing to recover.');
      if (result.leftovers?.length) {
        // No journal names them, so nothing here deletes them: one may hold
        // the only copy of a file of the user's.
        console.log(`${result.leftovers.length} folder(s) from an earlier web/ update are left, with no journal to say what they hold:`);
        for (const dir of result.leftovers) console.log(`  ${dir}`);
        console.log('A previous/ folder in one is web/ as it was before that update; failed/ and stage/ hold the new web/ it tried. Move anything you want into web/, then delete them.');
      }
      return;
    }
    const { journal } = result;
    if (result.status === 'finished') {
      console.log(`The interrupted web/ update had finished (web ${journal.to}); cleaned up what it left.`);
    } else {
      console.log(`Restored the web/ you had before the interrupted update (${journal.from ? `web ${journal.from}` : 'no web/'}).`);
      console.log('The core files were not changed. Run the update again when you are ready.');
      if (result.headNote) webHeadNote(result.headNote, journal.newCommit);
    }
    if (result.serviceError) {
      console.error(`The dashboard service could not be started again: ${result.serviceError}`);
      console.error(DASHBOARD_START_HINT);
      process.exitCode = 1;
    }
  } finally {
    releaseUpdateLock(ROOT);
  }
}

// ── CHECK ───────────────────────────────────────────────────────

/**
 * The newest published career-ops release: the same RELEASES_API lookup
 * resolveTargetRef() makes for apply(), held to the same tag shape, so the
 * prompt names exactly the release an update would install. Never throws:
 * check() runs silently at the start of every session and answers with a
 * status instead.
 *
 * @param {typeof curlGet} runCurlGet
 * @returns {Promise<{status: 'ok', tagName: string, version: string, publishedAt: string, changelog: string}
 *   | {status: 'offline'|'no-remote-version', tag?: string, detail?: string}>}
 */
async function latestRelease(runCurlGet) {
  let detail = '';
  const releaseRaw = await runCurlGet(RELEASES_API, [
    '--header', 'Accept: application/vnd.github.v3+json',
    '--header', 'User-Agent: career-ops-update-checker',
  ], (reason) => { detail = reason; });
  // No git fallback here, unlike checkMainChannel(): on this channel apply()
  // resolves its target through the same releases API (resolveTargetRef) and
  // refuses when it cannot, so a version found over git would offer an update
  // that apply then declines. The reason still travels, so "offline" says why.
  if (releaseRaw === null) return { status: 'offline', ...(detail ? { detail: `curl releases: ${detail}` } : {}) };
  let release = null;
  try { release = JSON.parse(releaseRaw); } catch { /* unparseable body */ }
  const tagName = String(release?.tag_name || '').trim();
  const version = releaseTagVersion(tagName);
  // A web-v* tag, a malformed one or no tag at all: apply() would refuse it
  // (resolveTargetRef), so check() must not offer it either.
  if (!version) return { status: 'no-remote-version', ...(tagName ? { tag: tagName } : {}) };
  return { status: 'ok', tagName, version, publishedAt: String(release.published_at || ''), changelog: String(release.body || '') };
}

/**
 * What check() reports, as data (check() prints it; tests call it directly).
 *
 * Default channel ('release'): an update is offered only when a newer
 * career-ops release is published. apply() installs that release, not main's
 * tip (#3845), so merges landing on main between releases never prompt — the
 * version number decides when users are asked (#3203, #3583). The local side
 * is VERSION: an install that tracked main before this change reads as its
 * last release, and is offered the next one.
 *
 * `--channel main` keeps the previous behaviour for installs that follow
 * main: main's VERSION (or the release, whichever is higher) plus system-file
 * drift against main's tip (#2630).
 *
 * `--force` ignores the dismiss marker: the user asked to check.
 *
 * Whenever a target was resolved (up-to-date, dismissed, update-available),
 * the answer also carries `web`: webComponentStatus() for the same target
 * (#3269). `status` stays about the core; `web` says whether web/ is behind.
 * An offer names its own target_ref even without web/. On main the latest
 * release notes can describe a different target entirely.
 *
 * @param {string[]} argv
 * @param {NodeJS.ProcessEnv} env
 * @param {{curlGet?: typeof curlGet, gitRemoteVersion?: typeof gitRemoteVersion, localVersion?: () => string, readMarker?: () => (string|null), root?: string}} [ctx] - test seams; `root` is the code root whose web/ is compared.
 */
export async function checkStatus(argv, env, ctx = {}) {
  const runCurlGet = ctx.curlGet || curlGet;
  const local = (ctx.localVersion || localVersion)();
  const localSha = (ctx.localShortSha || localShortSha)();
  const marker = argv.includes('--force') ? null : parseDismissMarker((ctx.readMarker || readDismissMarker)());
  const webCtx = { root: ctx.root, curlGet: runCurlGet };
  if (resolveChannel(argv, env) === 'main') return checkMainChannel(local, marker, runCurlGet, localSha, ctx.gitRemoteVersion || gitRemoteVersion, webCtx);

  const latest = await latestRelease(runCurlGet);
  if (latest.status !== 'ok') return { status: latest.status, local, ...(localSha ? { local_sha: localSha } : {}), ...(latest.tag ? { tag: latest.tag } : {}), ...(latest.detail ? { detail: latest.detail } : {}) };
  const remote = latest.version;
  const web = await webComponentStatus(latest.tagName, webCtx);
  if (compareVersions(local, remote) >= 0) return { status: 'up-to-date', local, remote, ...(localSha ? { local_sha: localSha } : {}), web };
  if (dismissalCovers(marker, remote, latest.publishedAt)) return { status: 'dismissed', local, remote, ...(localSha ? { local_sha: localSha } : {}), web };
  return {
    status: 'update-available', local, remote, ...(localSha ? { local_sha: localSha } : {}),
    target_ref: latest.tagName, reason: 'version-changed', changelog: latest.changelog.slice(0, 500), web,
  };
}

/**
 * check() for `--channel main`: the pre-#3845 logic, apart from returning its
 * answer, honouring a per-release dismissal, and asking git (the transport
 * apply() uses on this channel) before reporting "offline".
 *
 * @param {(() => ReturnType<typeof gitRemoteVersion>)} runGitProbe - gitRemoteVersion, or a test double.
 * @param {{root?: string, curlGet?: typeof curlGet}} [webCtx] - passed to webComponentStatus().
 */
async function checkMainChannel(local, marker, runCurlGet, localSha, runGitProbe, webCtx = {}) {
  let remote = '';
  let releaseVersion = '';
  let changelog = '';
  let localCommit = '';
  const failed = { version: 'failed', releases: 'failed' };

  // Use curl instead of fetch() so the check works inside the Claude Code
  // sandbox (see curlGet() above for rationale).  Two sources are tried;
  // both failing sends the check to the git fallback below.
  //
  // VERSION is release metadata, not a complete description of the system
  // tree. Compare the installed commit with main as well, so same-version
  // manifest/file drift is visible (#2630). A failed commit lookup in a git
  // checkout reports update-available (reason main-commit-unresolved), never
  // up-to-date (#7095): the user asked for main, and an unknown main commit is
  // not proof the install matches it. The main-ref lookup runs alongside the
  // version sources, not after them: sequentially, a black-holed network paid
  // the curl budget twice before the git fallback even started. main's
  // web/package.json (#3269) is read alongside them for the same reason.
  const [rawVersion, releaseRaw, remoteCommit, web] = await Promise.all([
    runCurlGet(RAW_VERSION_URL, [], (reason) => { failed.version = reason; }),
    runCurlGet(RELEASES_API, [
      '--header', 'Accept: application/vnd.github.v3+json',
      '--header', 'User-Agent: career-ops-update-checker',
    ], (reason) => { failed.releases = reason; }),
    upstreamRefCommit('refs/heads/main', runCurlGet),
    webComponentStatus('main', webCtx),
  ]);
  try { localCommit = gitQuiet('rev-parse', 'HEAD'); } catch { /* no git checkout */ }

  if (rawVersion !== null) {
    try {
      const raw = parseVersionFile(rawVersion);
      const match = raw.match(SEMVER_RE);
      remote = match ? match[1] : '';
    } catch {
      // Unparseable body; treat as no VERSION source
    }
  }

  if (releaseRaw !== null) {
    try {
      const release = JSON.parse(releaseRaw);
      changelog = release.body || '';
      // Only a career-ops release counts, the same test apply() and the release
      // channel's latestRelease() use. SEMVER_RE alone takes any `-v<semver>`
      // tag, so a sibling `web-v2.0.0` release read as career-ops 2.0.0 (#7329).
      releaseVersion = releaseTagVersion(release.tag_name);
    } catch {
      // Unparseable body; treat as no release source
    }
  }

  if (!remote && !releaseVersion) {
    // If one call answered but was unparseable, remote/releaseVersion are
    // empty strings and this is no-remote-version — the conservative answer
    // (no version = can't determine status), and no reason to probe further.
    // Both calls failing is a curl-level failure, not yet proof of being
    // offline: apply() on this channel fetches over git, so ask git before
    // saying "offline" to a machine whose apply would succeed.
    const bothNetworkFailed = rawVersion === null && releaseRaw === null;
    let gitProbe = null;
    if (bothNetworkFailed) {
      // Progress goes to stderr: stdout carries the single JSON line the
      // agent parses, and a silent multi-second retry looks like a hang.
      // writeSync, not console.error: on Windows, stderr writes to a pipe are
      // async, and the execFileSync probe blocks the event loop — a queued
      // console.error would flush only AFTER the wait it announces.
      writeSync(
        process.stderr.fd,
        `career-ops update check: GitHub unreachable over curl (VERSION: ${failed.version}; ` +
        `releases: ${failed.releases}) — retrying over git, ≤${CHECK_GIT_PROBE_TIMEOUT_MS / 1000}s…\n`,
      );
      gitProbe = runGitProbe();
      if (gitProbe.ok) remote = gitProbe.version;
    }
    if (!remote) {
      // git failed too → offline. git reached upstream but found no release
      // tag → the network is fine, the version is what's missing.
      const gitFailed = gitProbe !== null && !gitProbe.ok;
      const result = { status: gitFailed ? 'offline' : 'no-remote-version', local, ...(localSha ? { local_sha: localSha } : {}) };
      if (bothNetworkFailed) {
        result.detail = `curl VERSION: ${failed.version}; curl releases: ${failed.releases}; ` +
          (gitFailed ? `git ls-remote also failed: ${gitProbe.detail}` : 'git ls-remote reachable but returned no career-ops release tags');
      }
      return result;
    }
  }

  // Use the higher version between VERSION file and GitHub Release
  // (handles cases where VERSION file is not bumped after a release,
  // or the raw host is unreachable but the API is).
  if (!remote) {
    remote = releaseVersion;
  } else if (releaseVersion && compareVersions(releaseVersion, remote) > 0) {
    remote = releaseVersion;
  }

  // SHA inequality alone is NOT drift. apply() commits upstream content as a
  // NEW local commit on the install's own history, so after any successful
  // update HEAD never equals upstream main again — treating SHA mismatch as
  // drift made every post-apply check report system-files-changed forever.
  // Settle it on CONTENT instead: fetch upstream (exactly what apply() does)
  // and diff the committed system tree (#2630's same-version drift intent).
  // Computed after the offline early-return above, so a machine with no
  // network never pays for a doomed git fetch. Fetch/diff failure stays
  // conservative (drift reported), matching the failed-commit-lookup policy
  // at the top of this function.
  let systemTreeDrift = false;
  if (localCommit && remoteCommit && localCommit !== remoteCommit) {
    try {
      // Same explicit refspec as apply() on this channel: `main` alone lets git
      // auto-follow a tag into FETCH_HEAD, and the diff below reads FETCH_HEAD
      // — the drift answer would then be about the wrong tree (#3052).
      gitQuiet('fetch', '--quiet', '--no-tags', CANONICAL_REPO, 'refs/heads/main');
      // Lazy import: keep update-system.mjs self-loading (see apply()'s note
      // on the same import). Exclude the materialized CLI skill entrypoints
      // from the drift diff — see driftPathspecExcludingSkillEntrypoints()
      // for why (#3149, second cause: permanent false drift on a
      // core.symlinks=false install).
      const { SKILL_ENTRYPOINTS } = await import('./scaffolder/bin/skill-entrypoints.mjs');
      // Without the local manifest there is no pathspec to scope the diff, and
      // the throw lands in the catch below: drift, the conservative answer.
      systemTreeDrift = systemTreeDiffers(
        driftPathspecExcludingSkillEntrypoints(requireLocalSystemPaths('The drift check'), SKILL_ENTRYPOINTS),
        'FETCH_HEAD',
      );
    } catch {
      systemTreeDrift = true;
    }
  }

  // In a git checkout, a failed main-ref lookup (rate limit, filtered API host)
  // leaves drift unknown (#7095). Saying up-to-date would end the update flow
  // before the main preview the user asked for, so report the conservative
  // answer instead. With no checkout (localCommit empty) there is no drift
  // check to run, and the version comparison alone decides, as before.
  const mainCommitUnresolved = Boolean(localCommit) && !remoteCommit;

  if (compareVersions(local, remote) >= 0 && !systemTreeDrift && !mainCommitUnresolved) {
    return { status: 'up-to-date', local, remote, local_commit: localCommit || undefined, ...(localSha ? { local_sha: localSha } : {}), remote_commit: remoteCommit || undefined, web };
  }

  // A "no" to v{remote} (drift at the same version included) holds until a
  // newer version; no release date on this channel, so a legacy timestamp
  // marker keeps covering.
  if (dismissalCovers(marker, remote, '')) return { status: 'dismissed', local, remote, ...(localSha ? { local_sha: localSha } : {}), web };

  return {
    status: 'update-available',
    local,
    remote,
    target_ref: 'main',
    reason: systemTreeDrift
      ? 'system-files-changed'
      : (compareVersions(local, remote) < 0 ? 'version-changed' : 'main-commit-unresolved'),
    local_commit: localCommit || undefined,
    ...(localSha ? { local_sha: localSha } : {}),
    remote_commit: remoteCommit || undefined,
    changelog: changelog.slice(0, 500),
    web,
  };
}

async function check() {
  // Before any git call: on an install nested inside a foreign repository the
  // rev-parse below reads the OUTER repo's HEAD and the drift fetch writes the
  // OUTER repo's FETCH_HEAD, so check reports a phantom system-files-changed
  // forever on a byte-identical install (#3334). Report the layout as its own
  // status instead; agents ignore unknown statuses by contract (AGENTS.md),
  // and apply() refuses the same layout with the actionable message.
  const foreignToplevel = gitToplevelMismatch();
  if (foreignToplevel) {
    console.log(JSON.stringify({ status: 'not-a-git-toplevel', local: localVersion(), toplevel: foreignToplevel }));
    return;
  }
  // No repository at all: apply() cannot install anything here, so reporting
  // update-available would only lead the agent to offer an update that fails.
  if (outsideGitCheckout()) {
    console.log(JSON.stringify({ status: 'not-a-git-checkout', local: localVersion() }));
    return;
  }
  // A checkout git cannot read: git missing, or refusing the directory (a
  // container running git as a user other than the checkout's owner gets
  // "detected dubious ownership"). Both channels would answer without the
  // local commit, up-to-date included, while apply() fails here.
  try {
    gitQuiet('rev-parse', 'HEAD');
  } catch (err) {
    const detail = String(err.stderr || '').trim().split(/\r?\n/)[0] || err.message;
    console.log(JSON.stringify({ status: 'checkout-unreadable', local: localVersion(), detail }));
    return;
  }

  const result = await checkStatus(process.argv, process.env);
  console.log(JSON.stringify(result));
  const webNotice = webStaleNotice(result);
  if (webNotice) writeSync(process.stderr.fd, webNotice);
  // stderr only, like the notice above: the JSON contract is unchanged.
  const webJournal = pendingWebUpdateJournal();
  if (webJournal) {
    writeSync(process.stderr.fd, `career-ops update check: an interrupted web/ update was found (${webJournal}). `
      + 'Run `node update-system.mjs recover-web` to restore the web/ you had before it.\n');
  }
}

// ── .gitignore RECONCILE ────────────────────────────────────────

// The header the appended block is written under. Purely cosmetic: the
// reconciler keys off pattern presence, never off this marker, so a user who
// deletes or moves it loses nothing.
const GITIGNORE_BLOCK_HEADER = [
  '# Added by career-ops update-system.mjs.',
  '# System-owned ignore rules that were missing from this file. Your own rules',
  '# are never modified, reordered or removed: the updater only appends patterns',
  '# it cannot already find somewhere in this file. Reordering these lines, or',
  '# moving them elsewhere in the file, is safe and will not bring them back.',
  '# Deleting or commenting one out is not: they are system-owned, several of',
  '# them guard files holding personal data, and the next update re-adds any',
  '# that is no longer present as a live pattern.',
];

/**
 * Read a blob from a git ref verbatim, with no trimming.
 *
 * `gitQuiet()` calls `.trim()` on stdout, which is right for the SHAs and
 * pathspecs every other caller reads and wrong for file CONTENT: it strips a
 * significant backslash-escaped trailing space from the blob's final line, and
 * the final newline with it. For .gitignore that silently defeats the verbatim
 * guarantee reconcileGitignore() is built on, at the one line most likely to be
 * a freshly appended rule.
 *
 * @param {string} spec - A `<ref>:<path>` blob spec, e.g. `FETCH_HEAD:.gitignore`.
 * @returns {string} The blob's exact bytes as UTF-8, untrimmed.
 */
function gitShowRaw(spec) {
  const args = ['show', spec];
  const timeout = gitTimeoutMs(args);
  try {
    return execFileSync('git', args, {
      cwd: ROOT, encoding: 'utf-8', timeout, stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (err) {
    if (isTimeoutLikeError(err)) {
      throw new Error(`${describeGitCommand(args)} timed out after ${timeoutSeconds(timeout)}s. If your network is slow, retry or set ${gitTimeoutEnvVar(args)} to a larger value.`);
    }
    throw err;
  }
}

/**
 * Write .gitignore atomically: temp file on the same filesystem, then rename.
 *
 * writeFileSync opens with O_TRUNC, so a crash or I/O error partway through
 * leaves the file empty or half-written. For most files that is an annoyance.
 * For this one it un-ignores everything the truncated portion covered, turning
 * a failed update into exactly the exposure the file exists to prevent, and
 * doing it silently. Mirrors discover-ats.mjs and followup-seed.mjs.
 *
 * Lazy-imports `renameSyncWithRetry` (see the top-of-file self-loading note —
 * a static import here would crash a pre-#1245 client's old→new re-exec the
 * same way a static scaffolder/ import would, #1706). It comes from
 * lib/rename-retry.mjs, not the tracker-utils.mjs re-export: apply() runs this
 * before refreshDependencies(), and tracker-utils.mjs needs js-yaml.
 *
 * @param {string} filePath - Absolute path to write.
 * @param {string} content - Full file content.
 * @returns {Promise<void>}
 */
async function writeGitignoreAtomic(filePath, content) {
  const { renameSyncWithRetry } = await import('./lib/rename-retry.mjs');
  const tmpPath = `${filePath}.tmp-${process.pid}`;
  try {
    writeFileSync(tmpPath, content);
    renameSyncWithRetry(tmpPath, filePath);
  } catch (err) {
    // The original is still intact: the rename either happened or it did not.
    try { rmSync(tmpPath, { force: true }); } catch { /* already gone */ }
    throw err;
  }
}

/**
 * Reconcile a local .gitignore against the upstream one by appending only the
 * system-owned patterns it is missing.
 *
 * .gitignore cannot join SYSTEM_PATHS: unlike every other system file it is
 * co-owned. Users add their own rules to it, and the raw `git checkout` the
 * update stage performs would delete those silently, which is a worse bug than
 * the one this fixes. So it gets the append-if-missing treatment
 * agent-inbox.mjs:ensureGitignored() already applies to its own single rule,
 * generalized to the whole upstream rule set.
 *
 * Deliberately append-only. An upstream rule that was REMOVED or REWRITTEN
 * (e.g. `*.bak` becoming `*.bak*`) leaves the superseded line in place, because
 * there is no way to tell a stale system rule from a user rule the same shape.
 * A redundant ignore rule is harmless; deleting a user's is not.
 *
 * Ordering caveat: missing patterns are appended at the end in upstream order,
 * which preserves each negation's position relative to the pattern it negates
 * *within the appended block*. A user-authored negation earlier in the file can
 * still be overridden by a newly appended pattern, since later lines win in
 * .gitignore. That is the correct precedence for a system rule, and it is the
 * only ordering that does not require rewriting lines we do not own.
 *
 * @param {string} localText - Current .gitignore content.
 * @param {string} upstreamText - Upstream .gitignore content from the target tree.
 * @returns {{ text: string, added: string[] }} Reconciled content and the
 *   patterns appended. `added` is empty and `text` is byte-identical to
 *   `localText` when nothing was missing, which is what makes repeated runs
 *   idempotent and keeps a no-op update out of the commit.
 */
export function reconcileGitignore(localText, upstreamText) {
  // One set for both patterns and comments. A comment can never collide with a
  // pattern (only comments start with '#'), so membership answers both "does
  // this install already have this rule?" and "has this rationale block already
  // been copied by an earlier update?" with no second structure to keep in sync.
  const localLines = new Set(localText.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== ''));
  const seen = new Set(localLines);

  const upstreamLines = upstreamText.split(/\r?\n/);
  const block = [];
  const added = [];
  let pendingComments = [];
  for (const raw of upstreamLines) {
    const line = raw.trim();
    if (line === '') { pendingComments = []; continue; }
    if (line.startsWith('#')) { pendingComments.push([raw, line]); continue; }
    if (seen.has(line)) {
      pendingComments = [];
      // Restore the precedence upstream gave its own negations. `!test-fixtures/**` sits
      // AFTER `applications.md` in upstream's .gitignore so that it wins; an install that
      // already had the negation but not the newer pattern skipped it as present and got
      // the pattern appended after it, which inverted that and re-ignored files upstream's
      // own suite requires to be committed (#4127). Repeating it HERE, at the point
      // upstream lists it, is what keeps the interleaving intact: a negation upstream puts
      // between two appended rules must land between them, not after both.
      //
      // Only a negation the local file ALREADY has needs this: one it lacks was appended
      // by this same loop, in upstream's own order. And only after something has been
      // appended — before that there is nothing to outrank, so repeating it would hand it
      // a win upstream never gave it. Repeating a line is not the same as rewriting one,
      // so the promise never to modify a local line still holds, and a duplicate negation
      // is a no-op to git.
      if (added.length > 0 && line.startsWith('!') && localLines.has(line)) block.push(raw);
      continue;
    }
    // Carry the rule's own rationale across with it. Several of these comments
    // are the only record of WHY a path is ignored (which ones hold PII, why a
    // glob has a trailing `*`), and an install that gets the pattern without
    // the reason is one edit away from removing it as noise.
    for (const [rawComment, comment] of pendingComments) {
      if (!seen.has(comment)) { block.push(rawComment); seen.add(comment); }
    }
    pendingComments = [];
    // Emitted verbatim, compared normalized. A pattern whose trailing space is
    // backslash-escaped (`secret\ `) is significant in .gitignore and would be
    // corrupted by writing back the trimmed form used for matching.
    block.push(raw);
    added.push(line);
    // Guard against an upstream file that lists the same pattern twice.
    seen.add(line);
  }

  if (added.length === 0) return { text: localText, added };

  // Match the local file's dominant line ending. A checkout on Windows under
  // `core.autocrlf=true` leaves CRLF on disk, and appending LF-only lines to it
  // makes `git diff` show the whole file as changed.
  const crlfCount = (localText.match(/\r\n/g) || []).length;
  const lfCount = (localText.match(/\n/g) || []).length - crlfCount;
  const eol = crlfCount > lfCount ? '\r\n' : '\n';
  const body = [...GITIGNORE_BLOCK_HEADER, ...block].join(eol);
  // localText is concatenated verbatim, never trimmed. A local rule whose
  // trailing space is backslash-escaped is significant, and stripping it would
  // MODIFY a user's line, which is the one thing this function promises not to
  // do. Only the separator varies: none for an empty file, one EOL when the
  // file already ends in a newline, two when it does not.
  const separator = localText === ''
    ? ''
    : (/\r?\n$/.test(localText) ? eol : `${eol}${eol}`);
  return { text: `${localText}${separator}${body}${eol}`, added };
}

// ── BRANCH SAFETY (#3846) ───────────────────────────────────────

// Separate from --force, which permits overwriting locally edited system files.
export const COMMIT_ON_BRANCH_FLAG = '--commit-on-branch';

export function commitOnBranchOptIn(argv = process.argv, env = process.env) {
  return argv.includes(COMMIT_ON_BRANCH_FLAG) ||
    env.CAREER_OPS_UPDATE_COMMIT_ON_BRANCH === '1';
}

/** Checked-out branch, or null for detached HEAD / unavailable git. */
export function currentBranchIn(root = ROOT) {
  try {
    return gitQuietIn(root, 'symbolic-ref', '--quiet', '--short', 'HEAD') || null;
  } catch {
    return null;
  }
}

/**
 * Resolve origin/HEAD, falling back to a local main/master. Return null when
 * unknown so the caller retains the existing commit behavior.
 */
export function defaultBranchIn(root = ROOT) {
  try {
    const ref = gitQuietIn(root, 'symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD');
    if (ref.startsWith('origin/') && ref.length > 'origin/'.length) {
      return ref.slice('origin/'.length);
    }
  } catch {
    // No origin/HEAD (never set, pruned, or no remote). Fall through.
  }
  for (const name of ['main', 'master']) {
    try {
      gitQuietIn(root, 'show-ref', '--verify', '--quiet', `refs/heads/${name}`);
      return name;
    } catch {
      // Not this one.
    }
  }
  return null;
}

/**
 * Withhold only on a known non-default branch without opt-in (#3846).
 * Default-branch and uncertain cases retain the existing commit behavior.
 *
 * @param {{currentBranch: string|null, defaultBranch: string|null, optIn?: boolean}} params
 * @returns {{commit: boolean, reason: string}} Decision and why.
 */
export function updateCommitBranchDecision({ currentBranch, defaultBranch, optIn = false }) {
  if (optIn) return { commit: true, reason: 'opt-in' };
  if (!currentBranch) return { commit: true, reason: 'detached-head' };
  if (!defaultBranch) return { commit: true, reason: 'unknown-default-branch' };
  if (currentBranch === defaultBranch) return { commit: true, reason: 'on-default-branch' };
  return { commit: false, reason: 'non-default-branch' };
}

/**
 * Shared entry point for apply() and tests using real repositories.
 *
 * @param {string} [root=ROOT] - Repository to read.
 * @param {{optIn?: boolean, updatePaths?: string[]}} [options] - Optional concrete update paths restrict withholding to pending changes.
 * @returns {{commit: boolean, reason: string, currentBranch: string|null, defaultBranch: string|null}}
 */
export function resolveUpdateCommitBranch(root = ROOT, options = {}) {
  const optIn = options.optIn ?? commitOnBranchOptIn();
  const currentBranch = currentBranchIn(root);
  const defaultBranch = defaultBranchIn(root);
  const decision = {
    ...updateCommitBranchDecision({ currentBranch, defaultBranch, optIn }),
    currentBranch,
    defaultBranch,
  };
  if (!decision.commit && options.updatePaths) {
    const staged = new Set(gitRawIn(root, 'diff', '--cached', '--name-only', '-z').split('\0'));
    if (!options.updatePaths.some(path => staged.has(path))) {
      // Nothing to commit for this update; leave unrelated staged work alone.
      return { ...decision, commit: false, reason: 'no-staged-update' };
    }
  }
  return decision;
}

/**
 * Quote POSIX shell arguments: valid Git branch names can contain shell syntax.
 * Leave plain tokens bare for readability.
 */
export function shellQuoteArg(value) {
  const text = String(value);
  if (/^[A-Za-z0-9._@+/-]+$/.test(text)) return text;
  return `'${text.replace(/'/g, "'\\''")}'`;
}

/**
 * Format recovery using the selected commit form. Pathspec commits can lose
 * staged mode bits with core.fileMode=false, so do not substitute for index form.
 *
 * @param {string} version - Target version for the commit message.
 * @param {boolean} usedIndexCommit - Whether the index form is safe here.
 * @param {string[]} expandedPathsToStage - Concrete staged file list.
 * @param {{git?: Function, root?: string, pathspecFile?: string, targetCommit?: string}} [ctx] - Reuse a failed commit's file, or configure the shared writer; the commit being installed, for the message's trailer.
 * @returns {string} A runnable git command.
 */
export function updateCommitCommand(version, usedIndexCommit, expandedPathsToStage, ctx = {}) {
  // The target trailer in a second -m, which git sets apart as updateCommitMessage does.
  const message = [updateCommitMessage(version), ...(ctx.targetCommit ? [`${UPDATE_TARGET_TRAILER}${ctx.targetCommit}`] : [])]
    .map((part) => `-m "${part}"`).join(' ');
  if (usedIndexCommit) return `git commit ${message}`;
  // --literal-pathspecs is a GLOBAL git option (commitPathspecs passes it the
  // same way): ahead of the subcommand, so an expanded filename holding
  // brackets can never glob-match a different tracked file. Behind `commit`
  // the flag does not exist and the command fails outright.
  const literal = 'git --literal-pathspecs commit';
  // Reuse the scoped commit's file on failure. Withheld commits need their own
  // file, written by the same helper: large updates exceed Windows argv limits.
  let pathspecArgs;
  try {
    const file = ctx.pathspecFile ?? writePathspecFile(expandedPathsToStage, ctx);
    pathspecArgs = `"--pathspec-from-file=${file}" --pathspec-file-nul`;
  } catch {
    // Match main's recovery fallback if the git directory is not writable.
    pathspecArgs = `-- ${expandedPathsToStage.map(p => `'${p.replace(/'/g, "'\\''")}'`).join(' ')}`;
  }
  return `${literal} ${message} ${pathspecArgs}`;
}

/**
 * Best-effort snapshot of the index, parented to HEAD, for next-run attribution.
 * Ref-write failure must not turn an applied update into a reported failure.
 *
 * @param {string} version - Target version, for the recorded commit's message.
 * @param {object} [ctx] - Git runner override and preservedPaths excluded from update attribution.
 */
export function recordStagedUpdate(version, ctx = {}) {
  // Suppress stderr from non-fatal bookkeeping failures.
  const runGit = ctx.git || gitQuiet;
  try {
    const tree = runGit('write-tree');
    const commit = runGit(
      // commit-tree needs an identity even on fresh installs; this is a
      // synthetic snapshot, not a user-authored commit.
      '-c', 'user.name=career-ops updater',
      '-c', 'user.email=updater@career-ops.invalid',
      'commit-tree', tree, '-p', runGit('rev-parse', 'HEAD'),
      '-m', `career-ops staged update to v${version} (uncommitted)`,
      // The snapshot includes the whole index, including preserved user work.
      // Record its exclusions so it cannot claim those paths as delivered.
      '-m', `Career-Ops-Preserved: ${JSON.stringify(ctx.preservedPaths || [])}`,
    );
    runGit('update-ref', STAGED_UPDATE_REF, commit);
  } catch {
    // Non-fatal, see above.
  }
}

/** Clear the pending snapshot after commit or rollback; best-effort. */
export function clearStagedUpdate(ctx = {}) {
  const runGit = ctx.git || git;
  try {
    (ctx.git || gitQuiet)('rev-parse', '--verify', '--quiet', `${STAGED_UPDATE_REF}^{commit}`);
  } catch {
    return; // Nothing recorded.
  }
  try {
    runGit('update-ref', '-d', STAGED_UPDATE_REF);
  } catch {
    // Non-fatal, see above.
  }
}

/**
 * Explain the staged state and offer keep / move / rollback commands (#3846).
 * apply() has already created the backup used by rollback.
 *
 * @param {object} params
 * @param {string} params.currentBranch
 * @param {string} params.defaultBranch
 * @param {string} params.version
 * @param {string} params.commitCommand - From updateCommitCommand().
 * @param {string[]} [params.unrelatedStaged] - Paths from stagedPathsOutside().
 * @param {string[]} [params.unrelatedUnstaged] - Unstaged tracked paths outside the update.
 * @returns {string} Multi-line notice.
 */
export function skippedBranchCommitNotice({
  currentBranch, defaultBranch, version, commitCommand, unrelatedStaged = [], unrelatedUnstaged = [],
}) {
  const branch = shellQuoteArg(defaultBranch);
  const stashMessage = shellQuoteArg(`career-ops v${version}`);
  const ownWorkMessage = shellQuoteArg('my work');
  const ownWorkPaths = [...new Set([...unrelatedStaged, ...unrelatedUnstaged])];
  return [
    '',
    `Update applied but NOT committed: you are on '${currentBranch}', not '${defaultBranch}'.`,
    'The refreshed system files are staged in your working tree. Committing them here',
    'would put a full system snapshot on your branch, which is how a small pull request',
    'turns into an unreviewable one (#3846).',
    '',
    'Pick one:',
    '  1. Keep the update on this branch:',
    `       ${commitCommand}`,
    `  2. Move it to '${defaultBranch}' (git 2.35+ for --staged):`,
    `       git stash push --staged -m ${stashMessage}`,
    `       git switch ${branch} && git stash pop --index && ${commitCommand}`,
    // --staged takes the whole index and leaves unstaged work behind. Isolate
    // unrelated work by path before switching; unstaging alone is insufficient.
    // Quote every path and keep the full list so the printed command is runnable.
    ...(unrelatedStaged.length > 0 ? [
      `       NOTE: ${unrelatedStaged.length === 1 ? 'one other path is' : `${unrelatedStaged.length} other paths are`} staged besides this update. \`stash push --staged\``,
      '       takes the whole index, so option 2 would move them too. Take them out of',
      '       the index first, scoped to their own paths — unstaging is not enough:',
    ] : []),
    ...(unrelatedUnstaged.length > 0 ? [
      '       NOTE: unrelated unstaged changes remain in the working tree after',
      '       `stash push --staged`. Stash or commit them before switching branches.',
    ] : []),
    ...(ownWorkPaths.length > 0 ? [
      `         git stash push -m ${ownWorkMessage} -- ${ownWorkPaths.map(shellQuoteArg).join(' ')}`,
    ] : []),
    '  3. Undo the update entirely:',
    '       node update-system.mjs rollback',
    '',
    `Always want it committed here? Re-run with ${COMMIT_ON_BRANCH_FLAG}, or set`,
    'CAREER_OPS_UPDATE_COMMIT_ON_BRANCH=1.',
  ].join('\n');
}

// ── APPLY ───────────────────────────────────────────────────────

/**
 * Whether apply() should trust CAREER_OPS_UPDATE_TARGET_REF from the
 * environment for this invocation, rather than resolving a fresh ref via
 * resolveTargetRef(). True only when reexec status was actually PROVEN: a
 * cryptographically authenticated marker (consumeReexecMarker()) or the more
 * heavily guarded legacy path (isLegacyReexec(): a real lock file plus a
 * really-existing, correctly-named backup branch).
 *
 * Deliberately narrower than isReexec as a whole: isReexec's own third,
 * unauthenticated disjunct (`--confirm` in argv plus a bare
 * CAREER_OPS_UPDATE_REEXEC=1 in env — no marker, no lock, no backup branch)
 * proves nothing and is satisfiable from a clean state with one stray env
 * var. Letting THAT alone reach this fallback would skip resolveTargetRef()
 * entirely on what looks like a fresh invocation, silently reverting to
 * 'main' regardless of channel — the exact bug this file exists to close.
 *
 * Extracted as its own function (rather than inlined in apply()'s targetRef
 * ternary) so the decision is unit-testable without spawning apply() itself:
 * apply() has real git/network side effects and no ctx-injection seam, so a
 * subprocess-level test needing this gate's THREE inputs to differ (marker,
 * lock file, backup branch) is disproportionately heavy machinery for what
 * is, underneath, one boolean expression.
 *
 * @param {boolean} authenticatedReexec - consumeReexecMarker()'s result.
 * @param {boolean} legacyReexec - isLegacyReexec()'s result.
 * @returns {boolean}
 */
export function trustsEnvTargetRef(authenticatedReexec, legacyReexec) {
  return authenticatedReexec || legacyReexec;
}

async function apply() {
  assertOwnGitToplevel();
  const local = localVersion();
  // Environment variables are a private one-use channel for the self-reexec;
  // they must not authorize the initial invocation (#2866).
  const authenticatedReexec = consumeReexecMarker();
  const legacyReexec = isLegacyReexec();
  const isReexec = authenticatedReexec || legacyReexec;
  const updateForce = process.argv.includes('--force') ||
    (isReexec && process.env.CAREER_OPS_UPDATE_FORCE === '1');
  const commitOnBranch = commitOnBranchOptIn();
  const updateConfirmed = process.argv.includes('--confirm') ||
    (isReexec && (process.env.CAREER_OPS_UPDATE_CONFIRM === '1' || legacyReexec));
  // The opt-in web/ update (#3269) is requested on the command line only: the
  // parent forwards the flag to the child in argv. The environment twin never
  // requests it; it only tells a child whether its parent knew the flag, so a
  // child started by an older updater can say the flag did not reach it.
  const includeWeb = process.argv.includes(INCLUDE_WEB_FLAG);
  const legacyWebParent = isReexec && process.env.CAREER_OPS_UPDATE_WEB_REQUEST === undefined;
  const initialStatusEntries = gitStatusEntries();
  const initialStatusPaths = new Set(initialStatusEntries.map(entry => entry.path));
  // The pre-update index entry for every staged path, so a failed update can
  // put the index back exactly: a staged edit stays staged, an unstaged one
  // returns to HEAD's entry, and neither inherits the blob a checkout staged
  // over it.
  const initialIndexState = capturePreUpdateIndex(initialStatusEntries);
  // Backups created by this apply run are expected updater output, not user
  // files the checkout modified. Record only successful copies so an unrelated
  // pre-existing .bak can never receive this exemption.
  const generatedBackupPaths = new Set();

  if (!updateConfirmed) {
    throw new Error(
      `Installation requires explicit confirmation. Re-run with ` +
      `\`node update-system.mjs apply${updateForce ? ' --force' : ''}${includeWeb ? ` ${INCLUDE_WEB_FLAG}` : ''} --confirm\`. ` +
      'A scheduled update check never installs files.',
    );
  }

  // Which ref to fetch from CANONICAL_REPO. Resolved once — a real network
  // call on the default channel — and threaded to the re-exec'd child via
  // CAREER_OPS_UPDATE_TARGET_REF below, so both fetches in a self-reexec pair
  // land on the exact same content; resolving independently in each process
  // would leave a window where a new release lands between the two fetches.
  //
  // See trustsEnvTargetRef()'s doc comment for why this is gated on that
  // function rather than the broader isReexec.
  //
  // A legacy parent (pre-dating this env var) leaves it unset — falling back
  // to 'main' there matches what that parent itself did, since it never
  // resolved a channel either. An authenticated reexec missing the env var
  // shouldn't happen in practice (this process always sets it when it spawns
  // one), but the same fallback covers it as a safety net rather than crashing
  // mid-update.
  const targetRef = trustsEnvTargetRef(authenticatedReexec, legacyReexec)
    ? (process.env.CAREER_OPS_UPDATE_TARGET_REF || 'main')
    : await resolveTargetRef(process.argv, process.env);

  const olderTarget = newerThanTarget(local, targetRef);
  if (olderTarget) {
    console.log(`Installed v${local} is newer than the latest release v${olderTarget}. Nothing to install.`);
    console.log('To install the latest commit on main instead (one-off; checks keep following releases): node update-system.mjs apply --channel main --confirm');
    if (includeWeb) console.log('web/ was not changed either: there is no newer target to take it from.');
    return;
  }

  // Claim the lock atomically: two concurrent applies must not both win.
  if (!isReexec && !claimUpdateLock(ROOT)) {
    console.error(updateLockBusyMessage(ROOT));
    process.exit(1);
  }
  // The child runs under its parent's claim: it adds itself, so a child left
  // running after its parent was killed keeps the lock live.
  if (isReexec && !joinUpdateLock(ROOT)) {
    console.error('The updater that started this run no longer holds .update-lock, so this run stops before changing anything.');
    console.error(updateLockBusyMessage(ROOT));
    process.exit(1);
  }

  try {
    // An interrupted web/ update is put back before anything else changes.
    // The retry repeats what was asked: --include-web too, when it was given.
    assertNoPendingWebUpdate(includeWeb
      ? `\`node update-system.mjs apply ${INCLUDE_WEB_FLAG} --confirm\``
      : '`node update-system.mjs apply --confirm`');

    // 1. Backup: create branch + stash uncommitted work (#915 bug 3).
    // The branch only captures committed state; any uncommitted edits are
    // invisible to `git branch` and can be lost if the update aborts.
    // `git stash create` builds a stash object without touching the stash
    // stack, giving a recoverable ref for WIP even if the update fails.
    const inheritedBackupBranch = process.env.CAREER_OPS_UPDATE_BACKUP_BRANCH || '';
    const backupBranch = isReexec ? inheritedBackupBranch : updateBackupBranchName(local);
    // Validate before any backup side effect. A malformed local VERSION must not
    // leave an unpaired branch behind when targetRefForBackup() rejects it later.
    const pairedTargetRef = targetRefForBackup(backupBranch);
    if (!isReexec) {
      try {
        const wip = git('stash', 'create');
        if (wip) {
          git('update-ref', `refs/backup-pre-update-wip/${local}`, wip);
          console.log(`WIP stash ref saved: refs/backup-pre-update-wip/${local} (recover with: git stash apply refs/backup-pre-update-wip/${local})`);
        }
      } catch {
        // Non-fatal: stash creation can fail in bare repos or empty trees.
      }
      git('branch', backupBranch);
      console.log(`Backup branch created: ${backupBranch}`);
    }

    // 2. Fetch from canonical repo.
    //
    // targetRef names WHAT to install (a release tag, or main on
    // `--channel main`); targetCommit below pins WHICH commit that is. The
    // re-exec'd child re-fetches, so without the parent's SHA it would pin its
    // own target and then install a tree different from the one the parent
    // verified and bootstrapped from. The env value is a hint, not an
    // authorization (#2866): it is read under the same trustsEnvTargetRef()
    // gate as CAREER_OPS_UPDATE_TARGET_REF, never on isReexec's bare
    // CAREER_OPS_UPDATE_REEXEC=1 disjunct, since an inherited SHA also skips
    // the identity check below. pinInheritedTarget() accepts only a full SHA
    // and then confirms the local object store has it as a commit.
    const inheritedTarget = trustsEnvTargetRef(authenticatedReexec, legacyReexec)
      ? (process.env.CAREER_OPS_UPDATE_TARGET_SHA || '')
      : '';
    const targetRefspec = refspecForTarget(targetRef);

    // Read the authoritative SHA BEFORE fetching, not after. The two reads race
    // whenever someone pushes to main in between, and the order decides which
    // way the race resolves: read first and the fetched tip is a DESCENDANT of
    // the authoritative commit, which targetIdentityRefusal accepts; read after
    // and it would be an ancestor, which is indistinguishable from the stale
    // target this whole guard exists to catch. '' is "no claim available",
    // never "no such ref" — including the child's case, which inherits a SHA
    // the parent already cleared and so has nothing left to ask.
    const authoritativeCommit = inheritedTarget ? '' : await upstreamRefCommit(targetRefspec);

    console.log(`Fetching ${targetRef} from upstream...`);
    // A bare `main` or tag name is a shorthand the remote resolves, and plain
    // `git fetch` then auto-follows tags that point into the fetched history —
    // writing them into FETCH_HEAD alongside the requested ref. That is the
    // mechanism #3052 reports: FETCH_HEAD named `career-ops-v1.25.0` rather
    // than main's tip. Name the ref outright (refs/heads/main or
    // refs/tags/<release>) and turn tag-following off, so the only thing this
    // fetch can leave in FETCH_HEAD is the ref this run asked for.
    git('fetch', '--no-tags', CANONICAL_REPO, targetRefspec);

    // 2a. Resolve the target ONCE, then address it by SHA for the rest of the
    // run. `FETCH_HEAD` is re-resolved on every read, so the dozen reads this
    // function used to make were a dozen independent questions about a ref that
    // is free to move between them — the bootstrap checkout, the manifest read,
    // the per-path checkout loop, the stale-file prune, the .gitignore
    // reconciliation and the staging expansion could each have seen a different
    // tree. Pinning makes one apply run mean one commit.
    //
    // Neither branch has a fallback, and the inherited one especially must not:
    // a child that cannot resolve its parent's SHA is already running bootstrap
    // files the parent checked out from that SHA, so quietly re-pinning its own
    // FETCH_HEAD would assemble an install from two different trees — the mixed
    // state #3052 describes. An unresolvable target ends the run instead.
    const targetCommit = inheritedTarget
      ? pinInheritedTarget(inheritedTarget)
      : pinRefToCommit('FETCH_HEAD');

    // Overlay merge bases an earlier update saved but could not record (#4326)
    // are the bases in force: write them before this backup is paired with
    // the current one, or rollback would restore the bases from before that
    // update under its files. Failing that, stop before anything is paired.
    if (settleOverlayBase({ hint: 'Overlaid files are not merged until it is: nothing was changed.' })) {
      console.log(`Recorded the overlay merge bases the last update could not (${OVERLAY_BASE_REF}).`);
    }

    // A second run of the update that just installed this target's core (the
    // --include-web retry) is linked to that run's backup, so rollback goes
    // back to before the first run. Without the link it is an update of its own.
    // The link is written before this backup is paired: rollback selects only
    // a paired backup, so a run that stops anywhere before the pairing (killed,
    // or the link could not be written) leaves a backup rollback passes over,
    // and one that got as far as the pairing is already linked. Paired first,
    // a run killed in between would leave rollback pointed at this backup,
    // which was taken after the first run.
    const continuedBranch = linkRetryBeforePairing(backupBranch, targetCommit, isReexec);

    // Pair the target with this run's backup. Rollback reads this durable ref;
    // FETCH_HEAD is process-global and any later fetch can move it. With the
    // overlay merge base in force before it (#4326), before anything can make
    // rollback select this backup.
    //
    // Rollback selects the newest paired backup, so pairing says that this run
    // supersedes the update before it. A target refused below has not: the
    // parent pairs right before it writes its first file. A re-exec starts with
    // files already written and inherits its parent's commit, so it re-pairs
    // the same one here (its parent may be an updater that paired nothing).
    const pairBackup = () => {
      git('update-ref', pairedTargetRef, targetCommit);
      pairOverlayBase(backupBranch);
    };
    if (isReexec) pairBackup();

    // 2b. Verify the target before touching a single file, on both axes.
    //
    // IDENTITY: is this commit the ref we asked for? Only the parent asks.
    // The child inherits a SHA the parent already cleared, and main may well
    // have advanced in the seconds since — re-asking there would abort a
    // half-finished update over a push that has nothing to do with it.
    //
    // DIRECTION: is this commit's VERSION at least the installed one?
    // newerThanTarget() above answers that from the release tag's NAME before
    // anything is fetched; this answers it from the pinned tree itself, on
    // both channels. compareVersions() is otherwise called only from check(),
    // which decides whether to NOTIFY. An unreadable or unparseable target
    // VERSION is refused too: an unverifiable target is not a verified one.
    if (!inheritedTarget) {
      const identity = targetIdentityRefusal(targetCommit, authoritativeCommit, targetRefspec);
      if (identity) throw new Error(refusalMessage(targetCommit, identity, isReexec));
      const moved = expectedShaRefusal(targetCommit, argvFlagValue(process.argv, '--expect-sha'));
      if (moved) throw new Error(refusalMessage(targetCommit, moved, isReexec));
      if (!authoritativeCommit) {
        console.error(`Note: could not reach the GitHub ref API, so the target could not be cross-checked against upstream ${targetRefspec}.`);
        console.error(`It is still the commit this run fetched from ${CANONICAL_REPO} ${targetRefspec}.`);
      }
    }
    const targetVersion = versionAtRef(targetCommit);
    const refusal = downgradeRefusal(local, targetVersion);
    if (refusal) {
      throw new Error(refusalMessage(targetCommit, refusal, isReexec));
    }

    // The data root holds the user layer, including config/system-overlay.txt
    // and the profile whose template variants step 3b preserves.
    let dataRoot = ROOT;
    let profilePaths = [];
    try {
      const { getCareerOpsRoot, getProfilePath } = await import('./path-resolver.mjs');
      dataRoot = getCareerOpsRoot();
      // The override's profile and the data root's own: the templates directory
      // is the data root's, so a variant either one selects must survive.
      profilePaths = [getProfilePath(), getProfilePath(dataRoot)];
    } catch (err) {
      // A refused root is a misconfiguration the resolver exists to report:
      // falling back would read the overlay list and profile from the code
      // root without a word.
      if (err?.name === 'UnsafeDataRootError') throw err;
      // Very old targets may not have path-resolver.mjs yet; ROOT is the
      // historical data root and remains the safe compatibility fallback.
    }
    if (!isReexec) {
      try {
        pruneStaleTargetRefs();
        pruneOverlayRuns();
      } catch (err) {
        // Retention housekeeping must not prevent an otherwise safe update.
        console.error(`Updater warning: could not prune stale backup target refs (${err.message}).`);
      }
    }

    // The fetched manifest is trusted updater code, but its paths still reach
    // git. Validate their canonical form before even the self-bootstrap
    // checkout, and fail closed when the target updater or its manifest is
    // missing/corrupt. Once effectiveUserPaths() is available below, the same
    // lists are validated against it too, and the outcomes differ by kind:
    // a malformed (non-canonical) entry aborts before the self-bootstrap, a
    // user-layer entry in the target updater's re-exec import closure is fatal
    // because a refused import cannot be skipped, and an ordinary user-layer
    // manifest entry is refused per entry, out loud, before any system
    // checkout, with the rest of the update completing (#3782).
    try {
      git('show', `${targetCommit}:update-system.mjs`);
    } catch (err) {
      throw new Error(`Target updater is unreadable; refusing to update (${err.message})`);
    }
    // lib/update-manifest.mjs when the target has it (#5554), its updater otherwise.
    let remoteSystemPaths;
    let remoteManifestFile;
    try {
      ({ file: remoteManifestFile, paths: remoteSystemPaths } = manifestSystemPathsAt(targetCommit));
    } catch (err) {
      throw new Error(`Target manifest is unreadable; refusing to update (${err.message})`);
    }
    remoteSystemPaths = assertCanonicalManifestPaths(remoteSystemPaths, `Target SYSTEM_PATHS (${remoteManifestFile})`);
    // Before effectiveUserPaths(): its LOCAL_PATHS_FILE collision check reads
    // the local list, which must not be empty on the first upgrade to this layout.
    adoptTargetManifest(remoteSystemPaths);
    const manifestUserPaths = effectiveUserPaths();
    // Overlay declarations are checked against the installed and the target
    // manifest together (#4326): a listed file upstream has since dropped must
    // reach the ordinary deletion handling, not a "not a system file" refusal.
    let installedSystemPaths = [];
    try {
      installedSystemPaths = manifestSystemPathsAt('HEAD').paths;
    } catch {
      // Unreadable: the two lists below still cover every current file.
    }
    const overlayManifest = mergePathLists(SYSTEM_PATHS, remoteSystemPaths, installedSystemPaths);
    // ...and each must be a file the installed tree or the target tree holds.
    const overlayShipped = (path) => ['HEAD', targetCommit].some((rev) => {
      try {
        return gitQuiet('cat-file', '-t', `${rev}:${path}`) === 'blob';
      } catch {
        return false;
      }
    });
    // A target manifest entry naming the user layer (cv.md, data/, .env) is a
    // manifest error, but refusing it must not abort the update (#3782): the
    // merged-list refusal below drops the entry out loud before any checkout,
    // so one bad entry never bricks every install's updates. The re-exec
    // import closure below stays fatal - a refused import cannot be skipped
    // without breaking the target updater. MANIFEST_USER_PATH_OVERLAPS keeps
    // the byte-exact system scaffolds (.gitkeep keepers, dir READMEs) inside
    // user directories allowed through the refusal's overlap rules.
    const validatedManifestPaths = assertCanonicalManifestPaths(
      mergePathLists(SYSTEM_PATHS, remoteSystemPaths, BOOTSTRAP_PATHS),
      'Merged updater manifest',
    );

    if (!isReexec) {
      // The child installs and builds web/ when asked to; its budget covers that.
      const timeout = reexecTimeoutMs(undefined, { includeWeb });
      // Whether the target's updater knows --include-web. One that does not
      // ignores the flag and reports nothing about web/, so this process does,
      // once the child has returned.
      let targetKnowsWeb = true;
      if (includeWeb) {
        try {
          targetKnowsWeb = gitShowRaw(`${targetCommit}:update-system.mjs`).includes(INCLUDE_WEB_FLAG);
        } catch {
          // Unreadable: the child reports for itself.
          targetKnowsWeb = true;
        }
        if (!targetKnowsWeb) {
          console.log(`The target updater predates ${INCLUDE_WEB_FLAG}: this update leaves web/ as it is.`);
        }
      }
      // The .bak copies of updater files this install had edited, for the catch:
      // restoring from HEAD alone would leave those edits only in the .bak.
      const bootstrapBackups = [];
      // The same for overlaid updater files (#4326), copied under the git dir.
      const overlayCopies = [];
      // The checkout right before the first write, or '' when it could not be read.
      let startState = '';
      // What this process checked out for the child, declared outside the try so
      // the catch can put it back: a child that fails would otherwise leave the
      // target's updater files in place over the old system files.
      let checkedOutForReexec = [];
      try {
        // The re-exec runs the TARGET updater, so every local module it imports
        // at load time must exist first. Resolve the fetched update-system.mjs's
        // relative-import closure and check out exactly those files, so a future
        // new top-level import can't reintroduce the self-reexec crash (#1245).
        const reexecFiles = assertCanonicalManifestPaths(
          resolveReexecCheckout(targetCommit, 'update-system.mjs'),
          'Target updater import closure',
        );
        const uncoveredReexecFiles = reexecFiles.filter(
          (file) => !validatedManifestPaths.some((path) => pathMatchesManifest(file, path)),
        );
        if (uncoveredReexecFiles.length > 0) {
          throw new Error(
            `Target updater import closure is outside the validated manifest: ${uncoveredReexecFiles.join(', ')}`,
          );
        }
        // This checkout runs before the re-exec'd updater reaches 3a, so the
        // closure gets the same user-layer decision here. A refused manifest
        // entry is skipped; a refused import cannot be, because the target
        // updater would not load without it.
        const { refused: refusedReexecFiles } = rejectUserLayerPaths(
          reexecFiles,
          manifestUserPaths,
          manifestProbes({
            trackedOutput: git('ls-files', '-z'),
            upstreamOutput: git('ls-tree', '-r', '--name-only', '-z', targetCommit),
          }),
        );
        if (refusedReexecFiles.length > 0) {
          throw new Error(
            `Target updater imports file(s) naming the user layer: ${refusedReexecFiles.join(', ')}. `
            + 'Your files were NOT touched. Please report this — it is a manifest error.',
          );
        }
        // Same boundary for the self-bootstrap checkout the parent runs first.
        refreshPreUpdateSnapshot(initialStatusPaths, initialIndexState);
        const bootstrapAtRisk = locallyModifiedSystemFiles(reexecFiles, targetCommit);
        if (bootstrapAtRisk.length > 0) {
          console.log('');
          console.log(`${bootstrapAtRisk.length} self-bootstrap file(s) differ from upstream because THIS install changed them:`);
          for (const result of backupSystemFiles(bootstrapAtRisk)) {
            if (result.error) {
              console.log(`  ${result.file}  (could not write ${result.backup}: ${result.error})`);
            } else {
              console.log(`  ${result.file}  (local copy saved: ${result.backup})`);
              bootstrapBackups.push(result);
            }
          }
          console.log('Self-bootstrap must load the upstream versions; the local versions remain in the backups above.');
          console.log('');
        }
        // An overlaid updater file (#4326) is replaced here too, before the
        // child can merge it. Copy each one into this run's artifact directory,
        // flagged above or not (a merged overlay is committed, so attribution
        // reads it as upstream's), and tell the child to merge from the copy.
        // A copy that fails stops the update: the checkout below would leave
        // the local version nowhere.
        const declaredOverlays = localOverlayPaths(ROOT, overlayManifest, dataRoot, overlayShipped);
        const overlayRunDir = join(overlayArtifactRoot(), backupBranch);
        const overlaySources = [];
        for (const file of reexecFiles.filter((f) => declaredOverlays.includes(f))) {
          const source = join(ROOT, ...file.split('/'));
          if (!existsSync(source)) continue;
          try {
            overlayCopies.push({ file, copy: saveOverlayArtifact(overlayRunDir, file, { from: source }) });
            overlaySources.push(file);
          } catch (err) {
            throw new Error(`Could not save your overlaid ${file} before loading the new updater (${err.message}). Nothing was changed.`);
          }
        }
        try {
          startState = checkoutState(targetCommit);
        } catch {
          // Not known: a failure below leaves the backup a rollback point.
        }
        pairBackup();
        checkedOutForReexec = reexecFiles;
        git('--literal-pathspecs', 'checkout', targetCommit, '--', ...reexecFiles);
        const marker = createReexecMarker();
        execFileSync(process.execPath, [
          'update-system.mjs',
          'apply',
          '--confirm',
          ...(updateForce ? ['--force'] : []),
          // Forward opt-in to the committing child; the env twin covers older targets.
          ...(commitOnBranch ? [COMMIT_ON_BRANCH_FLAG] : []),
          // The web/ opt-in survives the self-refresh the same way (#3269).
          ...(includeWeb ? [INCLUDE_WEB_FLAG] : []),
        ], {
          cwd: ROOT,
          stdio: 'inherit',
          timeout,
          env: {
            ...process.env,
            ...await reexecProfileEnv(),
            CAREER_OPS_UPDATE_REEXEC_MARKER: marker.path,
            CAREER_OPS_UPDATE_REEXEC_TOKEN: marker.token,
            // Compatibility for target updaters before the authenticated
            // marker was introduced; only the authenticated child receives it.
            CAREER_OPS_UPDATE_REEXEC: '1',
            CAREER_OPS_UPDATE_BACKUP_BRANCH: backupBranch,
            CAREER_OPS_UPDATE_TARGET_REF: targetRef,
            // The child must install the tree this parent pinned and verified,
            // not whatever its own fetch of targetRef happens to resolve.
            CAREER_OPS_UPDATE_TARGET_SHA: targetCommit,
            CAREER_OPS_UPDATE_OVERLAY_SOURCES: JSON.stringify(overlaySources),
            ...(updateForce ? { CAREER_OPS_UPDATE_FORCE: '1' } : {}),
            ...(commitOnBranch ? { CAREER_OPS_UPDATE_COMMIT_ON_BRANCH: '1' } : {}),
            // Tells the child this parent knows --include-web; it requests nothing.
            CAREER_OPS_UPDATE_WEB_REQUEST: includeWeb ? '1' : '0',
            // The process that holds .update-lock for this run: the child joins its claim only.
            CAREER_OPS_UPDATE_LOCK_PID: String(process.pid),
            // Keep the legacy confirmation channel for older target updaters;
            // this process still requires the authenticated marker above.
            CAREER_OPS_UPDATE_CONFIRM: '1',
          },
        });
        // The core update finished and the web/ update asked for never ran:
        // the same exit as any other web/ step left undone.
        if (includeWeb && !targetKnowsWeb) {
          console.error(`web/ was not updated: the target's updater predates ${INCLUDE_WEB_FLAG}. Nothing under web/ was changed.`);
          process.exitCode = WEB_UPDATE_INCOMPLETE_EXIT;
        }
        return;
      } catch (err) {
        // The child committed the update and already said what is left to do.
        // Restoring "the updater files loaded to run the new version" now would
        // copy the pre-update versions over the committed ones.
        if (err?.status === UPDATE_APPLIED_INSTALL_FAILED_EXIT) {
          process.exitCode = UPDATE_APPLIED_INSTALL_FAILED_EXIT;
          return;
        }
        // Likewise when the core update was committed and only web/ is left.
        if (err?.status === WEB_UPDATE_INCOMPLETE_EXIT) {
          process.exitCode = WEB_UPDATE_INCOMPLETE_EXIT;
          return;
        }
        const timedOut = isTimeoutLikeError(err);
        if (pendingWebUpdateJournal()) {
          // A web/ journal is written only after the child committed the core
          // update: the updater files on disk are the committed ones, and the
          // restores below would copy the pre-update versions over them.
          console.error('The core update was applied, but the web/ update was interrupted.');
          console.error('Run `node update-system.mjs recover-web` to restore the web/ you had before it.');
          if (timedOut) console.error(`(The updater timed out after ${timeoutSeconds(timeout)}s.)`);
          process.exitCode = WEB_UPDATE_INCOMPLETE_EXIT;
          return;
        }
        if (timedOut) {
          console.error(`Updater self-reexec timed out after ${timeoutSeconds(timeout)}s.`);
        } else {
          console.error(`Updater self-reexec failed: ${err.message}`);
        }
        // The child restores what it checked out itself; the files it was
        // loaded from are this process's to put back.
        // Pre-update-dirty updater files are excluded from the HEAD reset: a
        // genuine local edit has a .bak that restoreBootstrapBackups() puts
        // back, and an edit whose content already matched the target was no
        // edit the checkout changed — resetting it to HEAD would lose it.
        restoreAfterFailedUpdate(checkedOutForReexec, initialStatusPaths, { what: 'updater file(s) loaded to run the new version', exclude: [...initialStatusPaths] });
        restoreBootstrapBackups(bootstrapBackups);
        // restoreBootstrapBackups() returns the worktree bytes; the index can
        // still hold the blob the bootstrap checkout staged over a pre-update
        // edit. Put the pre-update index entries back too.
        restoreWrittenDirtyState(checkedOutForReexec, { initialStatusPaths, initialIndexState });
        // The guarded restore: a link the checkout or the restores above left
        // at the path is replaced, never written through, and a symlinked
        // parent is refused.
        restoreOverlayCopies(overlayCopies);
        if (timedOut) {
          // A killed child may have stopped between two checkouts without
          // restoring anything of its own.
          console.error('Run `node update-system.mjs rollback` to return every system file to the version before '
            + (continuedBranch ? `the first run of this update (${continuedBranch}).` : 'this update.'));
        } else if (startState !== '') {
          // Everything was put back: this run installed nothing, so its backup
          // must not hide the one of the update before it. Anything left
          // different keeps the pairing, and rollback undoes it.
          try {
            if (checkoutState(targetCommit) === startState) {
              git('update-ref', '-d', pairedTargetRef);
              console.error('This attempt changed nothing: everything was put back, so there is nothing of it to roll back, and its backup is not recorded as a rollback point.');
            }
          } catch {
            // Not known to be as it was: the backup stays a rollback point.
          }
        }
        throw err;
      }
    }

    // 3. Checkout system files only
    console.log('Updating system files...');
    const updated = [];

    // 3a. Keep bootstrap paths as a fallback for very old targets, but the
    // target's SYSTEM_PATHS is now the source of truth for new files.
    // Being the source of truth stops at the user layer. The filter runs over the
    // MERGED list, not just remoteSystemPaths: by the time this code executes it is
    // itself the fetched updater (apply() self-bootstraps and re-execs, step 2), so
    // the local SYSTEM_PATHS is upstream's list too. Filtering only
    // the remote half would leave the identical entry to walk in through the "local"
    // one. Refuse loudly rather than aborting — one bad manifest entry must not
    // brick every install's updates, but staying silent is what would keep the
    // mistake invisible.
    // One `ls-files` and one `ls-tree` for the whole manifest rather than one per
    // entry: the merged list is ~340 paths, and the per-path defaults would spawn
    // git that many times each.
    // -z on both, for the reason expandStagingPaths documents: core.quotePath
    // quotes a non-ASCII name, and both probes key on exact membership and
    // prefix. A quoted name would read as untracked, so a tracked system doc
    // inside a user directory would be refused instead of updated.
    const upstreamTreeOutput = git('ls-tree', '-r', '--name-only', '-z', targetCommit);
    const { kept: updatePaths, refused } = rejectUserLayerPaths(
      mergePathLists(SYSTEM_PATHS, remoteSystemPaths, BOOTSTRAP_PATHS),
      effectiveUserPaths(),
      manifestProbes({
        trackedOutput: git('ls-files', '-z'),
        upstreamOutput: upstreamTreeOutput,
      }),
    );
    const refusedSet = new Set(refused);
    if (refused.length > 0) {
      console.log('');
      console.log(`Refused ${refused.length} manifest entry(ies) naming the user layer:`);
      for (const path of refused) console.log(`  ${path}`);
      console.log('Your files were NOT touched. Please report this — it is a manifest error.');
      console.log('');
    }

    // Read the active template defaults BEFORE checkout. A configured variant
    // can be present upstream under the same filename; in that case the
    // generic locallyModifiedSystemFiles() baseline check may no longer flag
    // it, but checkout would still overwrite the user's local content.
    // This runs before the snapshot below, not after it: these are the last
    // waits before checkout, and a file staged during them must be in the
    // snapshot and the backups that a failed update restores from.
    // (dataRoot and profilePaths are resolved at 2a, before the bootstrap.)
    let configuredVariantRemoteFiles = [];
    try {
      configuredVariantRemoteFiles = git('ls-tree', '-r', '--name-only', targetCommit, '--', 'templates')
        .split('\n').map((file) => file.trim()).filter(Boolean);
    } catch {
      // If the upstream tree cannot be read, the checkout below reports the
      // real failure; do not infer a preservation decision from an empty tree.
    }
    const configuredSnapshot = await snapshotConfiguredTemplateVariantsAcrossProfiles({
      dataRoot,
      profilePaths,
      remoteFiles: configuredVariantRemoteFiles,
      readRemoteContent: (file) => gitShowRaw(`${targetCommit}:${file}`),
    });
    const { configuredVariants } = configuredSnapshot;
    for (const warning of configuredSnapshot.warnings) console.log(`Warning: ${warning}`);
    const configuredReferencePaths = configuredSnapshot.localFiles;
    const configuredAtRisk = configuredSnapshot.preservedPaths;

    // 3b. Local edits to system files (#2337). The checkout is a raw overwrite,
    // so anything this install fixed locally and upstream has not adopted is
    // about to vanish silently. Default is to KEEP the local version and say
    // so; `--force` overwrites. Either way a .bak of the local content is
    // written first, so the fix is recoverable even from the forced path.
    // Write boundary (see refreshPreUpdateSnapshot): the start snapshot predates
    // the fetch. Re-take it before any system file is backed up or written.
    refreshPreUpdateSnapshot(initialStatusPaths, initialIndexState);
    const preservedPaths = [];
    // file -> .bak for every successful backup, so a failed update can put a
    // FORCEd-overwritten local edit back (restoreWrittenDirtyState).
    const backupByFile = new Map();
    // Overlaid files (#4326) are merged rather than kept or overwritten, so they
    // are planned first and leave the list below. The plan writes nothing in
    // the worktree; a conflict stops the update before the checkout, once the
    // configured-template check below has had its say. Copies and conflict
    // files go in this run's directory under the git dir (overlayArtifactRoot),
    // where the parent also saved any overlaid updater file before its
    // bootstrap checkout: that copy, not the worktree, holds the local version.
    // A declared file this update no longer manages (upstream dropped it from
    // the manifest) is still planned, so an edited one is reported and kept
    // with the other local edits instead of being skipped without a word. It
    // stays out of the checkout, which only covers updatePaths.
    const overlayFiles = localOverlayPaths(ROOT, overlayManifest, dataRoot, overlayShipped);
    const overlayRetired = new Set(
      overlayFiles.filter((file) => !updatePaths.some((path) => pathMatchesManifest(file, path))),
    );
    const overlayArtifacts = overlayFiles.length > 0 ? overlayArtifactRoot() : '';
    const overlayRunDir = overlayArtifacts ? join(overlayArtifacts, backupBranch) : '';
    // Bases an earlier update saved but could not record were written before
    // the backup was paired (2a), so every merge below reads them.
    const { sources: overlayLocalSources, lost: overlayLost } = overlayFiles.length > 0
      ? bootstrapOverlaySources(overlayFiles, {
        // Trusted only from an authenticated parent; without it, only a .bak
        // this run wrote is used (see bootstrapOverlaySources).
        handoff: authenticatedReexec ? process.env.CAREER_OPS_UPDATE_OVERLAY_SOURCES : undefined,
        runDir: overlayRunDir,
        backupBranch,
        targetRef: targetCommit,
      })
      : { sources: new Map(), lost: [] };
    // A parent from before overlays replaced these with no copy: merging the
    // checkout would drop the committed customization without a word. Stop;
    // the parent restores its checkout from HEAD, which still holds it.
    if (overlayLost.length > 0 && !updateForce) {
      throw new Error(
        `The updater that started this run replaced overlaid file(s) without saving a copy: ${overlayLost.join(', ')}. `
        + 'Nothing was changed. Your committed version is in HEAD; if the file still shows the upstream version, '
        + `run \`git checkout HEAD -- ${overlayLost.join(' ')}\`. Then run the update again (a transient copy failure `
        + `clears), remove the file from ${SYSTEM_OVERLAY_FILE}, or run with --force to take the upstream version.`,
      );
    }
    const overlayPending = overlayArtifacts ? readOverlayPending(overlayArtifacts) : {};
    // --force takes upstream's version, so no merge is run for it to wait on.
    const overlayResults = overlayFiles.length > 0
      ? mergeSystemOverlays(overlayFiles, targetCommit, {
        localSources: overlayLocalSources, pending: overlayPending, planOnly: updateForce, retired: overlayRetired,
      })
      : [];
    // An overlaid updater file the bootstrap already replaced cannot be kept
    // at its local version the ordinary way, so one that cannot be merged
    // stops the update; the parent then puts the local version back.
    const bootstrapKept = overlayResults.filter((r) => r.status === 'kept' && overlayLocalSources.has(r.file));
    if (bootstrapKept.length > 0 && !updateForce) {
      for (const { file, reason } of bootstrapKept) console.log(`Overlay ${file} cannot be merged: ${reason}.`);
      throw new Error(
        `Overlaid updater file(s) cannot be merged: ${bootstrapKept.map((r) => r.file).join(', ')}. Nothing was changed. `
        + `Remove them from ${SYSTEM_OVERLAY_FILE}, or run with --force to take the upstream version.`,
      );
    }
    // A file that cannot be merged is an ordinary local edit, handled below.
    const overlayKept = overlayResults.filter((r) => r.status === 'kept' && !overlayLocalSources.has(r.file));
    for (const { file, reason } of overlayKept) console.log(`Overlay ${file} cannot be merged: ${reason}.`);
    // Copy every overlay the update will replace. One that cannot be copied is
    // never merged: it is kept like any other local edit.
    let overlayMerges = [];
    for (const r of overlayResults.filter((x) => x.status === 'merged' || x.status === 'changed' || x.status === 'conflict')) {
      if (r.status !== 'conflict') {
        try {
          r.copy = overlayLocalSources.get(r.file)
            || saveOverlayArtifact(overlayRunDir, r.file, { from: join(ROOT, ...r.file.split('/')) });
        } catch (err) {
          console.log(`Overlay ${r.file} will not be merged: could not save a copy of it (${err.message}).`);
          overlayKept.push(r);
          continue;
        }
      }
      overlayMerges.push(r);
    }
    // Every saved copy, for the failure paths. --force clears overlayMerges, but
    // a forced overlay's copy may be the only one left if its .bak failed too.
    const overlaySaved = overlayMerges.filter((r) => r.copy);
    if (updateForce) {
      const replaced = overlayMerges.filter((r) => r.copy);
      if (replaced.length > 0) {
        console.log(`--force: taking the upstream version of ${replaced.length} overlaid file(s); your versions are saved:`);
        for (const { file, copy } of replaced) console.log(`  ${file}  (${copy})`);
      }
      overlayMerges = [];
    }
    const overlayHandled = new Set(overlayMerges.map((r) => r.file));
    const atRisk = mergePathLists(
      locallyModifiedSystemFiles(updatePaths, targetCommit).filter((file) => !overlayHandled.has(file)),
      overlayKept.map((r) => r.file),
    );
    if (atRisk.length > 0) {
      console.log('');
      console.log(`${atRisk.length} system file(s) differ from upstream because THIS install changed them:`);
      for (const result of backupSystemFiles(atRisk)) {
        if (result.error) {
          // A .bak we could not write is worth saying out loud, but it must not
          // abort the update — the file itself is still listed either way.
          console.log(`  ${result.file}  (could not write ${result.backup}: ${result.error})`);
        } else {
          generatedBackupPaths.add(result.backup);
          backupByFile.set(result.file, result.backup);
          console.log(`  ${result.file}  (local copy saved: ${result.backup})`);
        }
      }
      if (updateForce) {
        console.log('--force: overwriting them with the upstream version.');
      } else {
        preservedPaths.push(...atRisk);
        console.log('Keeping your versions. They will NOT receive upstream changes.');
        console.log('Re-run with `node update-system.mjs apply --force --confirm` to take the upstream version instead.');
      }
      console.log('');
    }
    if (configuredAtRisk.length > 0) {
      preservedPaths.push(...configuredAtRisk.filter((file) => !preservedPaths.includes(file)));
      console.log(`Keeping configured template variant(s) with local content: ${configuredAtRisk.join(', ')}`);
    }
    // A preserved file is not checked out or staged, so a merge written into
    // it would be left uncommitted; it keeps its local version instead.
    overlayMerges = overlayMerges.filter(({ file }) => !preservedPaths.includes(file));
    // Any conflict left stops the update here, before the checkout. The run
    // records which upstream version each conflict was against and where its
    // conflict file is. Resolving that file is the explicit step: the next run
    // merges the resolution against that version instead of conflicting again
    // (mergeSystemOverlays' `pending`), while an edit to the overlaid file
    // alone conflicts again.
    const overlayConflicts = overlayMerges.filter((r) => r.status === 'conflict');
    if (overlayConflicts.length > 0) {
      console.log('');
      console.log(`${overlayConflicts.length} overlaid file(s) conflict with upstream's changes. Nothing was updated.`);
      for (const r of overlayConflicts) {
        if (r.content === undefined) {
          console.log(`  ${r.file}  (${r.reason})`);
          continue;
        }
        const merge = saveOverlayArtifact(overlayRunDir, r.file, { content: r.content, suffix: '.merge' });
        // `local` is what the file holds, not the merge input: after an
        // accepted resolution conflicts with a newer target, the file the user
        // left unchanged is still accepted on the next run.
        overlayPending[r.file] = { local: r.worktree, upstream: r.upstream, merge };
        console.log(`  ${r.file}  (${r.conflicts} conflict(s); the merge with markers is in ${merge})`);
      }
      writeOverlayPending(overlayArtifacts, overlayPending);
      console.log('Resolve the markers in that .merge file, leave it where it is, and run the update again:');
      console.log('the next run installs your resolution, merged with this upstream version. Your file itself');
      console.log('can stay as it is, or hold the same resolution; other edits to it conflict again.');
      console.log('Or run `node update-system.mjs apply --force --confirm` to take the upstream version.');
      throw new Error(`Overlay merge conflict in ${overlayConflicts.map((r) => r.file).join(', ')}`);
    }
    // Excluding by pathspec at the scoped commit's staging keeps the index
    // and the working tree in agreement: checking a preserved file out and
    // restoring it afterwards would leave the index holding the upstream
    // blob, so the commit would record the very content the user asked to
    // keep out. The checkouts themselves leave preserved files out by
    // expansion instead — see checkoutSystemPathsBatched() and
    // fallbackCheckoutSpecs().
    const preserveSpecs = preservedPaths.map((file) => `${EXCLUDE_PATHSPEC_PREFIX}${file}`);

    const preservedSet = new Set(preservedPaths);

    const skippedPaths = [];
    // One checkout for every path that needs one (in chunks, for command-line
    // limits), not one git process per manifest entry. planSystemCheckout()
    // decides the skips from the target tree by the loop's own rules. Any
    // failure falls back to the per-path loop below, which names the path that
    // failed and restores what was written, including anything this attempt
    // wrote before it stopped.
    // Every failed-update restore below excludes the pre-update-dirty paths
    // alongside the preserved ones: a file the install had already edited to
    // the target's content is not preserved (it does not differ from
    // upstream), yet resetting it to HEAD would destroy an edit the checkout
    // left byte-identical. Genuinely edited files are already in
    // preservedPaths; this only spares the equal-content ones. Their index
    // keeps the staged blob, which `git status` shows.
    const restoreExclusions = mergePathLists(preservedPaths, [...initialStatusPaths]);
    const batchAttempted = [];
    let batched = false;
    const upstreamFiles = upstreamTreeOutput.split('\0').filter(Boolean);
    if (upstreamFiles.length > 0) {
      try {
        const result = checkoutSystemPathsBatched(updatePaths, preservedPaths, upstreamFiles, targetCommit, { attempted: batchAttempted });
        updated.push(...result.updated);
        skippedPaths.push(...result.skipped);
        batched = true;
      } catch (err) {
        // A collision refusal is a verdict about the manifest, not a batch
        // failure: the per-path loop would write the entries listed before the
        // colliding one and then refuse the same path, and its restore would
        // reset those writes — including a pre-update edit whose content
        // already matched the target, which preserving never flagged. Nothing
        // has been written yet here, so let the refusal speak as-is.
        if (String(err?.message || '').startsWith('Cannot check out ')) throw err;
        // Retried path by path below.
      }
    }
    for (const path of batched ? [] : updatePaths) {
      // In the catch's non-benign branch this loop restores what it wrote;
      // the collision refusal below throws inside the same try so an earlier
      // path's writes — or a partial write the primary attempt left — are
      // restored before the error rethrows.
      let preservedState;
      try {
        // Refuse a cross-version file/directory collision before the
        // exact-preserve skip and before touching the worktree: neither the
        // skip (which would hide what the target ships) nor the checkout
        // (which would write over the preserved side) is acceptable. The
        // refusal message never matches the benign-cancel regex, so the catch
        // below rethrows it instead of reporting a silent skip.
        const collision = preservedCheckoutCollision(path, preservedPaths, upstreamFiles);
        if (collision) throw new Error(`Cannot check out ${path}: ${collision}`);
        // An entry whose upstream content is all preserved has nothing to check
        // out. Skip it outright rather than letting git say so: the checkout
        // would fail with "did not match any file(s)", which the catch below
        // cannot tell from a genuine failure, and it would abort the entire
        // update (#3824). pathFullyPreserved reads the same pinned target this
        // loop checks out from, not FETCH_HEAD.
        preservedState = pathFullyPreserved(path, preservedPaths, preservedSet, targetCommit);
        if (preservedState === true) continue;
        // Name the entry the way checkoutSystemPathsBatched() does — a
        // directory with preserved files under it expands to its upstream files
        // minus the preserved ones, and an entry left with nothing to check out
        // is skipped here — so this checkout can pass --literal-pathspecs: a
        // `:(exclude)` spec would be read as a literal filename there, fail the
        // checkout, and abort the update (#3825).
        const fallbackSpecs = fallbackCheckoutSpecs(path, preservedPaths, upstreamFiles);
        if (fallbackSpecs.length === 0) continue;
        // The entry-level check above looks at the entry itself; refuse a
        // collision sitting below it before any git run here too, matching
        // checkoutSystemPathsBatched().
        for (const spec of fallbackSpecs) {
          const specCollision = preservedSpecCollision(spec, preservedPaths);
          if (specCollision) throw new Error(`Cannot check out ${path}: ${specCollision}`);
        }
        // stderr is piped rather than inherited here. A path absent upstream is
        // an EXPECTED skip (a stale manifest entry such as `.gemini/commands/`),
        // but execFileSync inherits stderr by default, so git printed
        // `error: pathspec '...' did not match any file(s) known to git`
        // immediately before the success banner — which reads as a failed
        // update and sends people chasing the wrong root cause (#1998).
        fallbackCheckoutBatched(fallbackSpecs, targetCommit);
        // Only after every batch landed: the catch restores this path on any
        // failed run, including one batch of several.
        updated.push(path);
      } catch (err) {
        // A path genuinely absent upstream is the expected skip. But the catch
        // also caught timeouts, permission errors, and repo corruption and
        // reported them as skips too — letting a partial update reach the
        // success banner (#1998). Confirm the path is actually absent from
        // the target tree before treating the failure as benign; else rethrow.
        // A fully-preserved directory whose upstream content we could not
        // enumerate up front ('unknown') is the second benign shape: the
        // exclusions cancelled the checkout out and git said "did not match
        // any file(s)" (#3824).
        const spec = path.endsWith('/') ? path.slice(0, -1) : path;
        const absentUpstream = probeAbsentUpstream(spec, targetCommit);
        if (!checkoutErrorIsBenign(err, { absentUpstream, preservedState })) {
          // Rethrowing alone left every path checked out before this one at the
          // new version, uncommitted, under the old VERSION: a half-updated
          // install that `check` still reports as needing the update. The path
          // that failed is restored on its own, after the others: git may have
          // updated its index entry or written part of a directory before
          // failing, and whatever made it fail (a file held open) can make its
          // restore fail too, which must not be reported as the others failing.
          console.error(`Update stopped while checking out ${path}.`);
          // batchAttempted: paths a failed batched checkout may have written
          // that this loop had not reached yet.
          const written = mergePathLists(updated, batchAttempted).filter((p) => p !== path);
          // Pre-update-dirty paths join the exclusions: a file the install had
          // already edited to the target's content is not preserved (it does
          // not differ from upstream), yet resetting it to HEAD would destroy
          restoreAfterFailedUpdate(written, initialStatusPaths, { what: 'system path(s) it had already updated', exclude: restoreExclusions });
          restoreAfterFailedUpdate([path], initialStatusPaths, { what: `path it stopped on (${path})`, exclude: restoreExclusions });
          // The exclusion above spares pre-update-dirty paths from the HEAD
          // reset; their exact pre-update state (worktree bytes and index
          // entry) is restored separately here.
          restoreWrittenDirtyState(mergePathLists(written, [path]), { initialStatusPaths, initialIndexState, backupByFile, preservedSet });
          restoreOverlayCopies(overlaySaved);
          throw err;
        }
        skippedPaths.push(path);
      }
    }
    if (skippedPaths.length > 0) {
      console.log(`Skipped ${skippedPaths.length} path(s) absent upstream: ${skippedPaths.join(', ')}`);
    }

    // The checkout wrote upstream's version of each overlaid file; replace it
    // with the clean merge planned in 3b. The file's manifest entry is in
    // `updated`, so the update commit stages the merged content. A write that
    // fails is handled like a failed checkout: restore what the update wrote,
    // then put each overlay's saved local version back over it. The merge is
    // converted to its checkout form only now, under the attributes the
    // checkout just installed, and written only over a regular file.
    try {
      // Lazy and package-free, like the .gitignore write: see writeGitignoreAtomic().
      const { renameSyncWithRetry } = overlayMerges.length > 0 ? await import('./lib/rename-retry.mjs') : {};
      for (const { file, content, copy } of overlayMerges) {
        writeOverlayFile(file, overlayCheckoutForm(file, content), { rename: renameSyncWithRetry });
        console.log(`Merged your overlay into the new upstream version: ${file} (your version before the merge: ${copy})`);
      }
    } catch (err) {
      console.error(`Update stopped while writing a merged overlay (${err.message}).`);
      const written = mergePathLists(updated, batchAttempted);
      restoreAfterFailedUpdate(written, initialStatusPaths, { what: 'system path(s) it had already updated', exclude: restoreExclusions });
      restoreWrittenDirtyState(written, { initialStatusPaths, initialIndexState, backupByFile, preservedSet });
      restoreOverlayCopies(overlaySaved);
      throw err;
    }

    // All tracked system files need the same stale-file treatment. In
    // particular, root-level system files removed upstream (for example an
    // old plugins-registry.json) are not covered by a directory-only prune.
    // Never infer a deletion from an empty/failed tree lookup, and never touch
    // untracked files or paths explicitly classified as user data (#2532).
    try {
      let remoteFiles = new Set();
      try {
        remoteFiles = new Set(
          git('ls-tree', '-r', '--name-only', targetCommit)
            .split('\n').filter(Boolean).map((p) => p.replace(/\\/g, '/'))
        );
      } catch {
        // A failed tree lookup is not evidence that the target is empty.
      }
      if (remoteFiles.size > 0) {
        const localFiles = git('ls-files').split('\n').filter(Boolean);
        const preservedReferencePaths = mergePathLists(preservedPaths, configuredReferencePaths);
        const preservedReferenceRoots = [...new Set([ROOT, dataRoot])];
        // A file just preserved above because THIS install modified it (e.g. a
        // custom cv-template.*.html no longer shipped upstream) must never also
        // be deleted here as "stale" — the two checks used to run independently,
        // so a preserved file with no upstream counterpart was backed up to
        // .bak by the block above and then unlinked by this one in the same run.
        const staleCandidates = staleSystemFiles(
          localFiles, remoteFiles, updatePaths, mergePathLists(manifestUserPaths, preservedPaths), configuredVariants,
        );
        for (const f of staleCandidates) {
          if (isReferencedByPreservedFile(
            f, preservedReferencePaths, undefined, preservedReferenceRoots,
          )) {
            console.log(`Kept stale asset still referenced by a preserved file: ${f}`);
            continue;
          }
          if (!wasEverShippedUpstream(f, targetCommit)) {
            console.log(`Kept local file upstream has never shipped: ${f}`);
            continue;
          }
          try {
            unlinkSync(join(ROOT, f));
            updated.push(f);
            console.log(`Pruned stale system file: ${f}`);
          } catch (err) {
            console.error(`Failed to prune stale system file ${f}: ${err.message}`);
          }
        }
      }
    } catch (err) {
      console.error(`Stale system-file prune step failed: ${err.message}`);
    }

    // 3c. Reconcile .gitignore (#2756). Every other system file is checked out
    // above; this one cannot be, because it is the one system file users also
    // write to. A raw checkout would delete their rules silently — the same
    // failure shape as the bug being fixed. Append what is missing, touch
    // nothing else. The consequence of skipping it entirely for 43 releases was
    // that new ignore rules never reached an existing install, so a candidate's
    // CV or tracker could sit unignored in a fork after a reflexive `git add .`
    // — exactly what tests/user-layer-gitignored.test.mjs exists to prevent,
    // and what it could only prevent inside this repository.
    try {
      const gitignorePath = join(ROOT, '.gitignore');
      const upstreamGitignore = gitShowRaw(`${targetCommit}:.gitignore`);
      // Uncommitted local edits to .gitignore are the user's, and that is a
      // routine state rather than an exotic one: agent-inbox.mjs's own
      // ensureGitignored() appends a rule without committing it. Such a file
      // must stay OUT of `updated`, for the two reasons #2337 established for
      // system files. `updated` is the rollback pathspec, and revertPaths()
      // runs a bare `git checkout HEAD -- <path>` whose protectedPaths guard
      // covers only newly ADDED files, so a tracked .gitignore would be hard
      // reset and the user's uncommitted rules destroyed. `updated` is also the
      // commit pathspec, so their edit would be swept in under an "auto-update
      // system files" message. The reconciled rules are live on disk either
      // way, which is all that ignoring actually requires.
      const gitignoreWasDirty = initialStatusPaths.has('.gitignore');
      const trackGitignore = () => {
        if (!gitignoreWasDirty) {
          updated.push('.gitignore');
          return;
        }
        console.log('.gitignore had uncommitted local changes. The new rules are applied but left');
        console.log('  unstaged, so they land in your own commit rather than in this update.');
      };
      if (!existsSync(gitignorePath)) {
        // No local file at all (deleted by hand, or a checkout predating it).
        // Nothing is co-owned yet, so the upstream copy can be written whole.
        // Written exactly as upstream has it. The read is untrimmed, so the blob
        // already carries its own final newline; the guard is only for a blob that
        // somehow lacks one.
        const seed = upstreamGitignore.endsWith('\n') ? upstreamGitignore : `${upstreamGitignore}\n`;
        await writeGitignoreAtomic(gitignorePath, seed);
        trackGitignore();
        console.log('Restored .gitignore (it was missing).');
      } else {
        const { text, added } = reconcileGitignore(readFileSync(gitignorePath, 'utf-8'), upstreamGitignore);
        if (added.length > 0) {
          await writeGitignoreAtomic(gitignorePath, text);
          trackGitignore();
          console.log(`.gitignore: appended ${added.length} missing rule(s): ${added.join(', ')}`);
        }
      }
    } catch (err) {
      // Never abort an update over this, but never swallow it either: a silent
      // skip here is precisely how the original bug stayed invisible.
      console.error(`Could not reconcile .gitignore: ${err.message}`);
      console.error(`Your own rules were left untouched. Compare manually with: git diff ${targetCommit} -- .gitignore`);
    }

    // Lazy import: keep update-system.mjs self-loading (see the top-of-file
    // note). scaffolder/ was just checked out by the update stage above, so the
    // module resolves here even on a pre-#1245 old→new re-exec.
    const { ensureSkillEntrypoints } = await import('./scaffolder/bin/skill-entrypoints.mjs');
    const materializedSkillEntrypoints = ensureSkillEntrypoints(ROOT);
    if (materializedSkillEntrypoints.length > 0) {
      for (const path of materializedSkillEntrypoints) {
        if (!updated.includes(path)) updated.push(path);
      }
      console.log(`Materialized ${materializedSkillEntrypoints.length} skill entrypoint(s) for filesystems without symlink support`);
    }

    // 4. Validate: check NO user files were touched.
    //
    // Track which user paths the update unexpectedly touched so we
    // can exclude them from the revert and log what was preserved.
    const violatedUserPaths = new Set();
    try {
      // effectiveUserPaths(), not USER_PATHS: a fork's own files are declared
      // in the gitignored local file (#2421) and are just as untouchable as
      // cv.md. Explicit SYSTEM_PATHS entries still override a prefix match
      // (e.g. writing-samples/README.md is system-owned doc inside a user dir).
      const changed = gitStatusEntries()
        .map((entry) => entry.path)
        .filter((file) => !initialStatusPaths.has(file) && !generatedBackupPaths.has(file));
      for (const file of userLayerViolations(changed, updatePaths, manifestUserPaths)) {
        console.error(`SAFETY VIOLATION: User file was modified: ${file}`);
        violatedUserPaths.add(file);
      }
    } catch (err) {
      // Fail closed: if we can't validate the safety invariant we must
      // not silently proceed — that would let a real violation slip
      // through. Revert what we already applied and abort.
      console.error(`Aborting: could not validate user-layer safety (${err.message}).`);
      // Both repairs are attempted: a path the HEAD restore cannot put back
      // must not stop a forced-overwritten dirty file getting its bytes and
      // index entry back (restoreWrittenDirtyState reports its own failures).
      const revertFailures = [];
      try {
        revertPaths(updated, initialStatusPaths, { exclude: restoreExclusions });
      } catch (revertErr) {
        revertFailures.push(revertErr.message);
      }
      try {
        const unrestored = restoreWrittenDirtyState(updated, { initialStatusPaths, initialIndexState, backupByFile, preservedSet });
        if (unrestored.length > 0) revertFailures.push(`could not fully restore ${unrestored.join(', ')}`);
      } catch (restoreErr) {
        revertFailures.push(restoreErr.message);
      }
      // Both repairs above are caught, so this always runs: a revert that
      // failed partway may already have reset an overlay to HEAD, and its
      // uncommitted version is only in the saved copy (#4326).
      restoreOverlayCopies(overlaySaved);
      if (revertFailures.length > 0) {
        // If the revert itself fails (likely whatever broke `git
        // status` also broke `git checkout --`), don't lose the
        // original validation error — chain it via `cause`.
        throw new Error(
          `Validation failed (${err.message}) and revert also failed (${revertFailures.join('; ')})`,
          { cause: err },
        );
      }
      throw err;
    }

    if (violatedUserPaths.size > 0) {
      console.error('Aborting: user files were touched. Rolling back system files...');
      // Revert ONLY the system-layer updates — never `git checkout` the
      // violated user paths back to HEAD. Doing so would overwrite the
      // user's working-tree content (accumulated STAR+R stories, local
      // edits) with whatever is committed upstream, causing data loss.
      // The user files were flagged as touched by the update, not by the
      // user; leaving them as-is is the safe choice — the user decides
      // what to do with them.
      const violation = new Error('Update aborted: user files were touched.');
      const revertFailures = [];
      try {
        revertPaths([...updated], initialStatusPaths, { exclude: restoreExclusions });
      } catch (revertErr) {
        revertFailures.push(revertErr.message);
      }
      try {
        const unrestored = restoreWrittenDirtyState([...updated], { initialStatusPaths, initialIndexState, backupByFile, preservedSet });
        if (unrestored.length > 0) revertFailures.push(`could not fully restore ${unrestored.join(', ')}`);
      } catch (restoreErr) {
        revertFailures.push(restoreErr.message);
      }
      restoreOverlayCopies(overlaySaved);
      if (revertFailures.length > 0) {
        // If the revert itself fails, don't lose the safety-violation
        // diagnostic — chain it via `cause` so the user sees both.
        throw new Error(
          `Safety violation (${violation.message}) and revert also failed (${revertFailures.join('; ')})`,
          { cause: violation },
        );
      }
      console.error(`User file(s) left as-is (your content was NOT overwritten):`);
      for (const f of violatedUserPaths) console.error(`  ${f}`);
      // `throw` (not `process.exit`) so the outer `finally` runs and
      // .update-lock is removed. Exiting here would leak the lock and
      // permanently block subsequent updates until the user deletes
      // it manually.
      throw violation;
    }

    // 5. Install any new dependencies, then the Playwright browser
    const dependencies = refreshDependencies();

    // 6. Rebuild compiled dashboard if Go sources changed
    rebuildDashboardBinaryIfNeeded();

    // 7. Commit the update
    // The version this run VERIFIED and installed, not whatever VERSION happens
    // to say now. Re-reading disk reports the target only when the checkout
    // reached VERSION at all: a VERSION this install had edited locally is a
    // preserved path (#2337) and stays at the old value, so the banner printed
    // `v1.26.0 → v1.26.0` — the very line #3052 reports as the symptom, from
    // the succeeding path rather than the failing one.
    const remote = targetVersion;
    // Files deliberately left untouched are excluded from the staging pathspec
    // too: this update did not change them, so an "auto-update system files"
    // commit must not sweep the user's local edit in under its message (#2337).
    const pathsToStage = [...updated, ...preserveSpecs];
    const dismissFile = join(ROOT, '.update-dismissed');
    if (existsSync(dismissFile)) {
      // Only stage the marker when git actually tracks it. It is gitignored by
      // default, so on a stock checkout it is not in the index — and `git add`
      // on a deleted, never-tracked path is a fatal "pathspec did not match any
      // files" (exit 128) that `-f` does not rescue. Staging it unconditionally
      // meant that dismissing an update and then applying one broke the commit
      // in a stock checkout, with no local customization involved.
      //
      // Probe BEFORE unlinking. isTracked reads the index, which a worktree
      // deletion does not touch, so the answer is the same either way — but it
      // deliberately does not catch, so an abnormal git failure throws here.
      // Probing first leaves the marker on disk when that happens, and a retry
      // re-enters this block and re-probes. Unlinking first would delete it,
      // fail, and then find `existsSync` false on the retry — skipping a
      // deletion the commit still owed, and leaving the worktree dirty after an
      // update that printed success. (Ported from #2591, @calebwhite-io #1996.)
      const dismissMarkerTracked = isTracked('.update-dismissed');
      unlinkSync(dismissFile);
      if (dismissMarkerTracked) pathsToStage.push('.update-dismissed');
    }

    // Which commit form was used, so the failure path can suggest the matching
    // recovery command. Declared outside the try because the catch reads it.
    let usedIndexCommit = false;
    // Keep the closing summary consistent with a withheld commit.
    let skippedBranchCommit = false;
    // The commit this update's core commit made, read right after it.
    let coreCommit = '';

    // The staging and scoped-commit paths must use the same concrete file list.
    // Passing a manifest directory to `git commit -- <dir>` reads matching
    // tracked files from the working tree, including files the target tree no
    // longer ships, which can sweep a user's unstaged edit into the updater
    // commit even though staging never touched it (#3504). stagingFileList
    // expands the positive specs and subtracts the preserved files, so no
    // `:(exclude)` spec reaches addPaths (where --literal-pathspecs would read
    // it as a literal filename and abort the commit) and no preserved file is
    // staged. preservedSet is the same Set built at the top of apply(), and the
    // expansion reads the pinned target rather than re-resolving FETCH_HEAD.
    const expandedPathsToStage = stagingFileList(pathsToStage, preservedSet, targetCommit);

    try {
      prepareMaterializedSkillEntrypointsForStage(materializedSkillEntrypoints);
      // Stage per filename, never per directory. pathsToStage is the manifest,
      // so it carries directory entries, and `-f` on one of those sweeps every
      // ignored file underneath into the commit.
      addPaths(expandedPathsToStage);
      // Scope the commit to only the staged update paths (#915 bug 2).
      // A bare `git commit` would sweep any unrelated pre-staged files into
      // the update commit. Passing the explicit pathspec list constrains the
      // commit to exactly the files this update touched.
      //
      // …but the pathspec form builds the commit from the WORKING TREE for those
      // paths rather than from the index. Where `core.fileMode` is false — the
      // default on Windows — the working tree cannot express the executable bit,
      // so a mode change that `git checkout <target> -- <path>` just staged is
      // dropped from the commit and left sitting in the index. The install is
      // dirty the instant a "clean" update finishes, and stays dirty, because
      // every later update re-stages the same mode and drops it again.
      //
      // Committing the index captures the mode. That is only equivalent to the
      // scoped commit when the index holds nothing beyond what this update
      // staged — which is precisely the #915 bug 2 hazard — so verify it rather
      // than assume it, and fall back to the scoped form when anything else is
      // staged. Content is committed identically either way; only the mode bits
      // ride on the index-based path.
      //
      // Ownership is judged on the EXPANDED list, not the manifest spelling:
      // staging expands a slashless directory entry to its concrete shipped
      // files, and git's name-only output reports those files — the original
      // spelling (`lib`) would match none of them, marking the update's own
      // staged files as unrelated work in the notice below and needlessly
      // blocking the index commit. The expanded list never carries a preserved
      // file (expansion excludes them), and the preserved argument still wins
      // for anything preserved that did get staged.
      const unrelated = stagedPathsOutside(
        [...expandedPathsToStage, ...materializedSkillEntrypoints],
        preservedPaths,
      );
      usedIndexCommit = unrelated.length === 0;
      // Decide after staging so withholding a commit does not withhold the update.
      const branchDecision = resolveUpdateCommitBranch(ROOT, {
        optIn: commitOnBranch,
        updatePaths: [...expandedPathsToStage, ...materializedSkillEntrypoints],
      });
      if (!branchDecision.commit && branchDecision.reason !== 'no-staged-update') {
        skippedBranchCommit = true;
        // Distinguish this update from user edits on the next run.
        recordStagedUpdate(remote, { preservedPaths });
        console.log(skippedBranchCommitNotice({
          currentBranch: branchDecision.currentBranch,
          defaultBranch: branchDecision.defaultBranch,
          version: remote,
          commitCommand: updateCommitCommand(remote, usedIndexCommit, expandedPathsToStage, { targetCommit }),
          unrelatedStaged: unrelated,
          unrelatedUnstaged: unstagedPathsOutside(
            [...expandedPathsToStage, ...materializedSkillEntrypoints], preservedPaths,
          ),
        }));
      } else if (branchDecision.commit && usedIndexCommit) {
        const parent = git('rev-parse', 'HEAD');
        git('commit', '-m', updateCommitMessage(remote, overlayMerges.map((r) => r.file), targetCommit));
        coreCommit = commitMadeOn(parent);
        clearStagedUpdate();
      } else if (branchDecision.commit) {
        const parent = git('rev-parse', 'HEAD');
        commitPathspecs(updateCommitMessage(remote, overlayMerges.map((r) => r.file), targetCommit), expandedPathsToStage, { literal: true });
        coreCommit = commitMadeOn(parent);
        clearStagedUpdate();
      }
    } catch (e) {
      let commitFailed = false;
      try {
        const entries = gitStatusEntries();
        const changedPaths = new Set(entries.map(entry => entry.path));
        const allTargetPaths = [
          ...expandedPathsToStage.filter((spec) => !spec.startsWith(EXCLUDE_PATHSPEC_PREFIX)),
          ...materializedSkillEntrypoints,
        ];
        commitFailed = allTargetPaths.some(p => changedPaths.has(p));
      } catch (err) {
        commitFailed = true;
      }

      if (commitFailed) {
        // Print the command matching the path actually taken. Suggesting the
        // pathspec form after the index form was selected would tell the user to
        // run the very thing that drops the staged mode bits — a recovery step
        // that quietly reintroduces the bug it is recovering from.
        const recovery = updateCommitCommand(remote, usedIndexCommit, expandedPathsToStage, { pathspecFile: e.pathspecFile, targetCommit });
        throw new Error(
          `Update commit failed (files may be staged but not committed).\n` +
          `    Error: ${e.message.split('\n')[0]}\n` +
          `    Please run manually to finish the update:\n` +
          `    ${recovery}`
        );
      }
      // Otherwise, genuinely nothing to commit (already up to date)
    }

    // Recorded now, before any exit below that asks for a second run (a
    // dependency install that failed, a manifest the old updater missed): that
    // run is linked to this backup by it. Only a commit this run made.
    if (coreCommit) {
      try {
        recordInstalledCommit(backupBranch, coreCommit);
      } catch (err) {
        // Only a later retry's link needs it, and that retry still finds this
        // commit by its place in the graph (coreUpdateCommitParent).
        console.error(`Updater warning: could not record the commit this update made (${err.message}).`);
      }
    }

    // Record each overlaid file's next merge ancestor (#4326): the target's
    // blob where the file received it, its previous base where the update kept
    // the local version. A resolved conflict is merged now, so none is pending.
    // A ref write that fails is retried by the next update before it merges
    // anything (recordOverlayBase(), settleOverlayBase()).
    try {
      const { saved, error } = recordOverlayBase(nextOverlayBase(overlayResults, preservedSet, targetCommit));
      if (error) {
        console.error(`Updater warning: could not record ${OVERLAY_BASE_REF} (${error.message}).`);
        console.error(saved
          ? 'The next update records it before merging any overlaid file.'
          : 'Saving it for a retry failed too: the next update merges overlaid files against older bases, and they may conflict.');
      }
      if (overlayArtifacts) writeOverlayPending(overlayArtifacts, {});
    } catch (err) {
      console.error(`Updater warning: could not clear the overlay conflicts this update resolved (${err.message}).`);
    }

    // Verify the update actually produced a coherent install before claiming
    // success. A client whose local manifest predates the target checks out
    // only the paths ITS OWN manifest lists, so everything added upstream since
    // is silently absent and the next script dies with ERR_MODULE_NOT_FOUND.
    // Re-running apply fixes it (the first pass did update update-system.mjs
    // itself, so the second pass uses the target manifest) — but only if the
    // user is told, instead of being shown "Update complete" (#1998).
    // Refused entries were never checked out, so verifying them would report a
    // gap this run deliberately created and exit 1 with advice to re-run — which
    // refuses the same entry and fails identically, forever. That would turn a
    // manifest mistake into a permanently dead updater, the opposite of the
    // refuse-loudly-do-not-abort contract at 3a.
    const unmaterialized = missingFromTargetManifest(
      remoteSystemPaths.filter((path) => !refusedSet.has(path)),
      targetCommit,
    );
    if (unmaterialized.length > 0) {
      console.error(`\nUpdate incomplete: v${local} → v${remote}`);
      console.error(`${unmaterialized.length} path(s) from the target manifest were not checked out:`);
      for (const path of unmaterialized) console.error(`  ${path}`);
      console.error('\nThis happens when the installed updater predates the paths the target adds.');
      console.error('Run `node update-system.mjs apply --confirm` again — the updater itself is now current,');
      console.error('so the second pass uses the target manifest and picks up what this one missed.');
      if (includeWeb) console.error(`web/ was not updated: the core update is incomplete. The second pass with ${INCLUDE_WEB_FLAG} updates it.`);
      process.exit(1);
    }

    // The new system files are in place, but node_modules still holds the
    // dependencies of the version this install came from. Scripts that import a
    // new package, or a new major of an old one, fail when they load. Saying
    // "Update complete" here sends the user straight into those failures.
    if (!dependencies.ok) {
      console.error(`\nUpdate incomplete: v${local} → v${remote}`);
      console.error(`The system files were updated, but npm install failed: ${dependencies.reason}`);
      console.error('Scripts can fail to load until node_modules matches package.json.');
      console.error('Run `npm install`, then `node doctor.mjs`.');
      console.error('Rollback available: node update-system.mjs rollback');
      if (includeWeb) console.error(`web/ was not updated: the core dependencies must install first. Run the same command again once they do.`);
      process.exitCode = UPDATE_APPLIED_INSTALL_FAILED_EXIT;
      return;
    }

    if (preservedSet.has('VERSION')) {
      console.log(`\nUpdate complete: target v${remote}; local VERSION preserved at v${localVersion()}`);
    } else {
      console.log(`\nUpdate complete: v${local} → v${remote}`);
    }
    console.log(`Updated ${updated.length} system paths.${skippedBranchCommit ? ' Staged, not committed (see above).' : ''}`);
    console.log(`Rollback available: node update-system.mjs rollback`);
    try {
      const deleted = pruneOldBackupBranches();
      if (deleted.length > 0) console.log(`Removed ${deleted.length} old backup branch(es); kept the newest ${BACKUP_BRANCH_RETENTION}.`);
    } catch (err) {
      // Retention housekeeping must not turn a finished update into a failed one.
      console.error(`Updater warning: could not remove old backup branches (${err.message}).`);
    }

    // web/ (#3269): replaced as one unit only on request, after the core update
    // is committed, in a commit of its own. Every outcome from here exits 0 or
    // WEB_UPDATE_INCOMPLETE_EXIT, never 1: the core update stands either way,
    // and the parent must not restore updater files over it.
    if (includeWeb) {
      try {
        const webBranch = resolveUpdateCommitBranch(ROOT, { optIn: commitOnBranch });
        let deferral = '';
        if (skippedBranchCommit || !webBranch.commit) {
          deferral = `HEAD is on ${webBranch.currentBranch}, not ${webBranch.defaultBranch}, and the web/ update is committed `
            + `only where the core update is (run it from ${webBranch.defaultBranch}, or add ${COMMIT_ON_BRANCH_FLAG})`;
        }
        let webOk;
        if (deferral) {
          webOk = reportWebResult({ status: 'deferred', reason: deferral });
        } else {
          const web = await runWebUpdate({
            source: targetCommit,
            coreVersion: remote,
            dataRoot,
            label: `apply v${remote}`,
          });
          webOk = web.ok;
          if (webOk) console.log(`To undo web/ as well: node update-system.mjs rollback ${INCLUDE_WEB_FLAG} --confirm`);
          // The web/ commit is this update's as well, and HEAD now sits on it:
          // the same command run again from here (after a dashboard that did not
          // start, or just repeated) is a second run of this update, linked to
          // this backup like one that starts from the core commit. Only the
          // commit the transaction itself made, and only while it is still
          // HEAD: a commit of the user's made meanwhile is never recorded as
          // this update's, so a retry after it stays a rollback point of its own.
          let webCommit = '';
          try {
            if (web.commit && git('rev-parse', 'HEAD') === web.commit) webCommit = web.commit;
          } catch {
            // HEAD unreadable: nothing is recorded.
          }
          if (webCommit) {
            try {
              recordInstalledCommit(backupBranch, webCommit);
            } catch (err) {
              // Only a later retry's link needs it: that retry stays a rollback point of its own.
              console.error(`Updater warning: could not record the web/ commit this update made (${err.message}).`);
            }
          }
        }
        if (!webOk) process.exitCode = WEB_UPDATE_INCOMPLETE_EXIT;
      } catch (err) {
        console.error(`web/ was not updated: ${err.message}`);
        process.exitCode = WEB_UPDATE_INCOMPLETE_EXIT;
      }
    } else {
      try {
        const notice = webLeftBehindNotice(targetCommit, { legacyParent: legacyWebParent });
        if (notice) console.log(`\n${notice}`);
      } catch {
        // A notice only; never a reason to fail a finished update.
      }
    }

  } finally {
    // Remove lock
    if (!isReexec) releaseUpdateLock(ROOT);
  }
}

// ── DEPENDENCIES ────────────────────────────────────────────────

/**
 * Bring node_modules in line with the package.json on disk.
 *
 * `--loglevel=error` rather than `--silent`: silent also suppresses the error,
 * which left the caller nothing to report when the install failed.
 * `--no-audit`: the audit is a second request to the registry that the
 * install does not need, and it shares NPM_INSTALL_TIMEOUT_MS. When the audit
 * endpoint is slow it alone can use up the budget.
 *
 * PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD stops package.json's postinstall from
 * downloading Chromium inside this command. That download is the slow part,
 * and it had to finish within NPM_INSTALL_TIMEOUT_MS: on a slow link the
 * timeout killed npm partway through. refreshDependencies() installs the
 * browser next, under its own budget (an explicit `playwright install`
 * ignores the variable).
 *
 * @param {{exec?: typeof execSync, root?: string}} [ctx] - test seams.
 * @returns {{ok: true} | {ok: false, reason: string}}
 */
export function installDependencies(ctx = {}) {
  const exec = ctx.exec || execSync;
  try {
    exec('npm install --no-audit --no-fund --loglevel=error', {
      cwd: ctx.root || ROOT,
      timeout: NPM_INSTALL_TIMEOUT_MS,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1' },
    });
    return { ok: true };
  } catch (err) {
    if (isTimeoutLikeError(err)) {
      return {
        ok: false,
        reason: `timed out after ${timeoutSeconds(NPM_INSTALL_TIMEOUT_MS)}s (raise it with CAREER_OPS_NPM_INSTALL_TIMEOUT_MS)`,
      };
    }
    const firstErrorLine = String(err?.stderr || '').split(/\r?\n/).map((line) => line.trim()).find(Boolean);
    return { ok: false, reason: firstErrorLine || String(err?.message || err).split('\n')[0] };
  }
}

/**
 * Install the npm dependencies, then the Playwright browser, for the
 * package.json on disk.
 *
 * apply() runs this after checking out the target and rollback() after
 * restoring the backup. Both have just changed package.json, and node_modules
 * keeps the previous set until npm runs. The browser step stays non-fatal,
 * since only PDF generation and browser checks need it, and is skipped when
 * npm failed. A failed npm install is returned, so the caller does not report
 * success over it.
 *
 * @param {{exec?: typeof execSync, root?: string, nixos?: boolean}} [ctx] - test seams.
 * @returns {{ok: true} | {ok: false, reason: string}}
 */
export function refreshDependencies(ctx = {}) {
  const exec = ctx.exec || execSync;
  const root = ctx.root || ROOT;
  if (!existsSync(join(root, 'package.json'))) return { ok: true };

  const install = installDependencies({ exec, root });
  if (!install.ok) {
    // Without the pinned playwright in node_modules, npx would fetch whatever
    // version is current and install that version's browser, and a network
    // failure would cost another PLAYWRIGHT_INSTALL_TIMEOUT_MS first.
    console.log(`npm install failed: ${install.reason}`);
    return install;
  }

  // The browsers `npx playwright install` downloads cannot start on NixOS, so
  // the download only costs time there; the flake dev shell supplies nixpkgs'
  // browsers instead. Inlined rather than imported from
  // lib/playwright-install-hint.mjs: the updater must run before the modules it
  // is installing exist.
  const nixos = ctx.nixos ?? existsSync('/etc/NIXOS');
  if (nixos) {
    console.log('playwright install skipped on NixOS (run career-ops inside `nix develop`; see docs/NIXOS.md)');
    return install;
  }
  try {
    exec('npx playwright install chromium', { cwd: root, timeout: PLAYWRIGHT_INSTALL_TIMEOUT_MS, stdio: 'ignore' });
  } catch {
    console.log('playwright install skipped (run manually: npx playwright install chromium)');
  }
  return install;
}

// ── ROLLBACK ────────────────────────────────────────────────────

// A concrete manifest filename is still unsafe to access when one of its
// existing parent directories has been replaced by a symlink/junction. Both
// checkout and rm could otherwise follow that parent outside the repository.
function symlinkedAncestor(path, root = ROOT) {
  const segments = path.split('/');
  let current = root;
  for (let i = 0; i < segments.length - 1; i++) {
    current = join(current, segments[i]);
    try {
      const stat = lstatSync(current);
      if (stat.isSymbolicLink()) {
        return segments.slice(0, i + 1).join('/');
      }
      // Nothing below a non-directory parent can be reached; stop here and
      // let nonDirectoryAncestor report it instead of failing with ENOTDIR.
      if (!stat.isDirectory()) return null;
    } catch (err) {
      if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return null;
      throw err;
    }
  }
  return null;
}

function nonDirectoryAncestor(path, root = ROOT) {
  const segments = path.split('/');
  let current = root;
  for (let i = 0; i < segments.length - 1; i++) {
    current = join(current, segments[i]);
    try {
      const stat = lstatSync(current);
      if (!stat.isDirectory() && !stat.isSymbolicLink()) {
        return segments.slice(0, i + 1).join('/');
      }
    } catch (err) {
      if (err?.code === 'ENOENT') return null;
      throw err;
    }
  }
  return null;
}

/** Whether anything, a dangling symlink included, exists at `path`. */
function lexists(path) {
  try {
    lstatSync(path);
    return true;
  } catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return false;
    throw err;
  }
}

/**
 * Why rollback must leave `file` alone, or '' when it may write or remove it.
 * Through a symlinked parent a checkout or rm could reach outside the repo;
 * below a regular file there is nothing to reach; a directory where a file
 * was would take its children with it.
 *
 * @param {string} file - Repo-relative path.
 * @param {string} [root=ROOT]
 * @returns {string}
 */
function rollbackSkipReason(file, root = ROOT) {
  const symlink = symlinkedAncestor(file, root);
  if (symlink) return `has symlinked parent ${symlink}; leaving it untouched`;
  const nonDirectory = nonDirectoryAncestor(file, root);
  if (nonDirectory) return `has non-directory parent ${nonDirectory}; leaving it untouched`;
  const absolute = join(root, file);
  if (existsSync(absolute) && lstatSync(absolute).isDirectory()) {
    return 'is now a directory; leaving it and its children untouched';
  }
  return '';
}

/**
 * Files with uncommitted changes that rollback would overwrite or delete.
 * Rollback checks `restoreFiles` out of the backup branch, which replaces any
 * edit and any untracked or ignored file at those paths, and `git rm`s tracked
 * target-only files. An untracked target-only file is left alone, so it is not
 * at risk. A rename's origin is gone from disk and holds nothing to lose.
 *
 * @param {{code: string, path: string, renameOrigin?: boolean}[]} statusEntries - gitStatusEntries(),
 *   plus a `!!` entry for each ignored file on disk at a restore path.
 * @param {string[]} restoreFiles - Paths rollback checks out of the backup.
 * @param {string[]} removableFiles - Target-only paths rollback may remove.
 * @param {Set<string>} [updateOwned] - stagedUpdateOwnedFiles(): uncommitted
 *   changes that are a withheld update's own, which rollback exists to undo.
 * @returns {string[]} Sorted repo-relative paths.
 */
export function rollbackDirtyFiles(statusEntries, restoreFiles, removableFiles, updateOwned = new Set()) {
  const restore = new Set(restoreFiles);
  const removable = new Set(removableFiles);
  const dirty = new Set();
  for (const { code, path, renameOrigin } of statusEntries) {
    if (renameOrigin) continue;
    if (updateOwned.has(path) && code !== '??' && code !== '!!') continue;
    if (restore.has(path) || (removable.has(path) && code !== '??')) dirty.add(path);
  }
  return [...dirty].sort();
}

/**
 * Files a withheld update (apply off the default branch, #3846) staged and
 * nobody has changed since: the snapshot at STAGED_UPDATE_REF delivered them,
 * and the index and the worktree both still match it. Their uncommitted
 * change is the update itself, so rollback may undo it without --force. A
 * path apply preserved as a local edit is never the update's own. Any read
 * that fails returns an empty set, so every change still blocks.
 *
 * Unlike stagedUpdateBaseline(), this answers per file and needs both sides
 * to match: an index match alone would let an edit made on top through.
 *
 * @param {{git?: Function, gitRaw?: Function}} [ctx] - test seams.
 * @returns {Set<string>}
 */
export function stagedUpdateOwnedFiles(ctx = {}) {
  const runGit = ctx.git || gitQuiet;
  const runRaw = ctx.gitRaw || gitRaw;
  try {
    const ref = runGit('rev-parse', '--verify', '--quiet', `${STAGED_UPDATE_REF}^{commit}`).trim();
    if (!ref) return new Set();
    const marker = runGit('log', '-1', '--format=%B', ref)
      .split('\n').find((line) => line.startsWith('Career-Ops-Preserved: '));
    const preserved = new Set(marker ? JSON.parse(marker.slice('Career-Ops-Preserved: '.length)) : []);
    const names = (...args) => runRaw(...args).split('\0').filter(Boolean);
    const changedSince = new Set([
      ...names('diff-index', '--cached', '--name-only', '-z', ref, '--'),
      ...names('diff', '--name-only', '-z', ref, '--'),
    ]);
    return new Set(names('diff-tree', '--no-commit-id', '--name-only', '-r', '-z', ref)
      .filter((file) => !preserved.has(file) && !changedSince.has(file)));
  } catch {
    return new Set();
  }
}

/**
 * Copy the files `rollback --force` is about to overwrite into a new
 * directory of their own, at their repo-relative paths. Each run gets its own
 * directory, so a later rollback never replaces an earlier run's copies. The
 * directory sits inside the git directory, which holds no user-layer file.
 * A symlink is saved as a symlink. A deleted file has nothing to copy and is
 * skipped.
 *
 * @param {string[]} files - rollbackDirtyFiles().
 * @param {{root?: string, now?: Date}} [ctx] - test seams.
 * @returns {{dir: string, saved: string[]}}
 */
export function saveRollbackBackups(files, ctx = {}) {
  const root = ctx.root || ROOT;
  const parent = join(gitIn(root, 'rev-parse', '--absolute-git-dir'), 'career-ops', 'rollback');
  mkdirSync(parent, { recursive: true });
  const stamp = (ctx.now || new Date()).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const dir = mkdtempSync(join(parent, `${stamp}-`));
  const saved = [];
  for (const file of files) {
    const source = join(root, ...file.split('/'));
    if (!lexists(source)) continue;
    const dest = join(dir, ...file.split('/'));
    mkdirSync(dirname(dest), { recursive: true });
    // A link is saved as the link, so a retargeted or dangling one survives.
    if (lstatSync(source).isSymbolicLink()) symlinkSync(readlinkSync(source), dest);
    else copyFileSync(source, dest, fsConstants.COPYFILE_EXCL);
    saved.push(file);
  }
  return { dir, saved };
}

/**
 * `rollback-pinned` is `rollback` with both pins required. It is a command of
 * its own because an updater from before the pins ignores flags it does not
 * know: a caller that checked this file first could still reach such an
 * updater, put back by another rollback in between, and get an unpinned
 * rollback. That updater answers a command it does not know with its usage and
 * exit code 1, and changes nothing.
 */
async function rollback() {
  // Same precondition as apply(): a nested .git-less install would look its
  // backup branches up — and check files out — in the enclosing repo (#3334).
  assertOwnGitToplevel();
  const pinFlags = ['--expect-backup', '--expect-head'];
  const pinned = process.argv[2] === 'rollback-pinned';
  for (const flag of pinFlags) {
    const problem = argvFlagRepeated(process.argv, flag) ? `supply ${flag} only once`
      : pinned && argvFlagValue(process.argv, flag) === undefined ? `rollback-pinned needs ${flag}` : '';
    if (problem) {
      console.error(`Rollback refused: ${problem}. Nothing was changed.`);
      process.exit(1);
    }
  }
  // The command a message below tells the operator to run again keeps the pins
  // this one was given: without them the retry would restore whatever backup is
  // selected by then. HEAD can have moved for a reason of the rollback's own (a
  // web/ commit made or undone), and then the old pin is rightly refused.
  const pins = pinFlags.map((flag) => [flag, argvFlagValue(process.argv, flag)]).filter(([, value]) => value !== undefined)
    .map(([flag, value]) => ` ${flag} ${value ?? ''}`).join('');
  // --force too: files it saved and did not get to overwrite are still edited.
  const force = process.argv.includes('--force') ? ' --force' : '';
  const thisRollback = (web) => `\`node update-system.mjs ${process.argv[2]}${web ? ` ${INCLUDE_WEB_FLAG} --confirm` : ''}${pins}${force}\``;
  const pinsNote = pins ? ' If it refuses because the backup or HEAD is no longer the one expected (restoring or recovering web/ can move HEAD), compare the two again and decide again.' : '';
  // `rollback --include-web --confirm` (#3269) also puts web/ back as one unit.
  // Without --confirm the flag is refused before anything changes; a plain
  // rollback is unchanged and leaves web/ alone.
  const includeWeb = process.argv.includes(INCLUDE_WEB_FLAG);
  if (includeWeb && !process.argv.includes('--confirm')) {
    console.error(`Rollback failed: ${INCLUDE_WEB_FLAG} replaces web/ and requires explicit confirmation. `
      + `Re-run with ${thisRollback(true)}.${pinsNote} Nothing was changed.`);
    process.exit(1);
  }
  // Every rollback runs under the update lock, taken before anything is read,
  // like apply: a rollback must not restore and commit core files while an
  // apply, recover-web or another rollback is changing the same checkout.
  // Only --include-web lets it replace web/.
  if (!claimUpdateLock(ROOT)) {
    console.error(updateLockBusyMessage(ROOT));
    process.exit(1);
  }
  // rollback() leaves through process.exit, which skips finally blocks.
  process.once('exit', () => releaseUpdateLock(ROOT));
  try {
    assertNoPendingWebUpdate(includeWeb || pins ? thisRollback(includeWeb) : 'the rollback', pinsNote);
    const branches = git('for-each-ref', '--sort=-committerdate', '--format=%(refname:short)', 'refs/heads/backup-pre-update-*');
    const latest = rollbackBackupBranch(branches);
    if (!latest) {
      console.error('No backup branches found. Nothing to rollback.');
      process.exit(1);
    }
    // The backup as a commit, read once: every read of it below, the checkout
    // and the web/ transaction use the same commit even if the branch moves
    // meanwhile (recover-web acts only on a commit id). The branch name is kept
    // for messages and for the refs named after it.
    const latestCommit = git('rev-parse', '--verify', `${latest}^{commit}`);
    const pinned = pinBackup(latest, latestCommit);
    const notExpected = expectedBackupRefusal(latestCommit, latest, argvFlagValue(process.argv, '--expect-backup'));
    if (notExpected) {
      console.error(`Rollback refused: ${notExpected}. Nothing was changed.`);
      process.exit(1);
    }
    const expectHead = argvFlagValue(process.argv, '--expect-head');
    const headMoved = expectHead === undefined ? null : expectedHeadRefusal(git('rev-parse', '--verify', 'HEAD^{commit}'), expectHead);
    if (headMoved) {
      console.error(`Rollback refused: ${headMoved}. Nothing was changed.`);
      process.exit(1);
    }

    console.log(`Rolling back to: ${latest}`);
    const userPaths = effectiveUserPaths();
    const warnRejected = (origin) => (path, reason) => {
      console.error(`Rollback: ignoring unsafe ${origin} path ${JSON.stringify(path)} — ${reason}.`);
    };
    const safeCurrentPaths = filterSafeManifestPaths(
      mergePathLists(requireLocalSystemPaths('Rollback'), BOOTSTRAP_PATHS),
      userPaths,
      warnRejected('current-manifest'),
    );

    // The backup's own manifest knows files that may have retired from the
    // current manifest. If it is a legacy backup without a readable manifest,
    // current+bootstrap coverage still gives a conservative restore set.
    let backupManifestPaths = [];
    try {
      const backupSource = git('show', `${latestCommit}:update-system.mjs`);
      const { file: backupManifestFile, paths: backupSystemPaths } = manifestSystemPathsAt(latestCommit);
      const backupBootstrapPaths = extractArrayFromSource(backupSource, 'BOOTSTRAP_PATHS');
      if (backupSystemPaths.length === 0) throw new Error(`SYSTEM_PATHS in ${backupManifestFile} is missing or empty`);
      backupManifestPaths = filterSafeManifestPaths(
        mergePathLists(backupSystemPaths, backupBootstrapPaths),
        userPaths,
        warnRejected('backup-manifest'),
      );
    } catch (err) {
      console.error(`Rollback warning: backup manifest is unavailable (${err.message}); restoring safe files known to the current updater.`);
    }

    const restoreCandidates = mergePathLists(safeCurrentPaths, backupManifestPaths);
    const concreteWarnings = warnRejected('tree');
    const backupFiles = manifestTreeFiles(restoreCandidates, latestCommit, userPaths, {
      onRejected: concreteWarnings,
    });

    // A paired target ref records exactly which release this backup preceded.
    // It is the only safe source for target-only removals: FETCH_HEAD is mutable
    // process-global state and may now identify an unrelated fetch.
    let targetFiles = [];
    let targetPairAvailable = false;
    let targetRef = '';
    try {
      targetRef = targetRefForBackup(latest);
      git('show-ref', '--verify', '--quiet', targetRef);
      const targetSource = git('show', `${targetRef}:update-system.mjs`);
      const { file: targetManifestFile, paths: targetSystemPaths } = manifestSystemPathsAt(targetRef);
      const targetBootstrapPaths = extractArrayFromSource(targetSource, 'BOOTSTRAP_PATHS');
      if (targetSystemPaths.length === 0) throw new Error(`target SYSTEM_PATHS in ${targetManifestFile} is missing or empty`);
      const safeTargetPaths = filterSafeManifestPaths(
        mergePathLists(targetSystemPaths, targetBootstrapPaths),
        userPaths,
        warnRejected('target-manifest'),
      );
      targetFiles = manifestTreeFiles(safeTargetPaths, targetRef, userPaths, {
        onRejected: concreteWarnings,
      });
      targetPairAvailable = true;
    } catch (err) {
      console.error(`Rollback warning: paired target is missing or unavailable (${err.message}).`);
      console.error('Target-only system files may remain as leftovers; mutable FETCH_HEAD was not consulted.');
    }

    // Restoration remains limited to safe manifest coverage, but deciding
    // whether a target path is genuinely new requires the complete backup
    // tree. A pre-existing tracked file can be absent from both the current
    // and backup manifests after manifest drift; treating that omission as
    // proof that the target introduced it would delete backup-owned bytes.
    // Read the raw NUL-delimited tree before mutating the worktree and use it
    // only as membership evidence, never as scope authority. Prefix membership
    // is conservative across file/directory transitions: if either tree has a
    // leaf where the other has descendants, that path was not wholly new.
    const backupTreeFiles = targetPairAvailable
      ? gitRaw('--literal-pathspecs', 'ls-tree', '-r', '--name-only', '-z', latestCommit, '--')
        .split('\0')
        .filter(Boolean)
      : [];
    const backupTreeFileSet = new Set(backupTreeFiles);
    const backupTreeFileKeySet = new Set();
    const backupTreeDirectoryKeySet = new Set();
    for (const file of backupTreeFiles) {
      const segments = manifestPathSegments(file);
      backupTreeFileKeySet.add(segments.join('/'));
      for (let length = 1; length < segments.length; length++) {
        backupTreeDirectoryKeySet.add(segments.slice(0, length).join('/'));
      }
    }
    const backupTreeConflict = (file) => {
      if (backupTreeFileSet.has(file)) return 'exact path';
      const segments = manifestPathSegments(file);
      const key = segments.join('/');
      if (backupTreeFileKeySet.has(key)) return 'filesystem-equivalent backup path';
      if (backupTreeDirectoryKeySet.has(key)) return 'backup directory at this path';
      for (let length = segments.length - 1; length > 0; length--) {
        const ancestor = segments.slice(0, length).join('/');
        if (backupTreeFileKeySet.has(ancestor)) return `backup file at ancestor ${ancestor}`;
      }
      return '';
    };

    // apply() also overwrites a file the target manifest claims when it was
    // already in the backup tree, even if neither restore manifest lists it.
    // Restore those through the same guards, or they keep the update's bytes.
    const backupFileSet = new Set(backupFiles);
    const restoreFiles = [
      ...backupFiles,
      ...targetFiles.filter((file) => backupTreeFileSet.has(file) && !backupFileSet.has(file)),
    ];

    const removalCandidates = [];
    if (targetPairAvailable) {
      for (const file of targetFiles) {
        const conflict = backupTreeConflict(file);
        if (!conflict) {
          removalCandidates.push(file);
        } else if (conflict !== 'exact path') {
          console.error(`Rollback warning: ${file} conflicts with the backup tree (${conflict}); leaving it untouched.`);
        }
      }
    }
    // Tree membership says the target ships the path, not that this update
    // wrote it. The update's checkout stages what it writes, so an untracked
    // file there may be the user's own, kept by apply or never reached by it.
    // Rollback cannot tell, and removing it could lose bytes no backup holds.
    // Restoring never changes which removal candidates are tracked: those
    // paths are absent from the backup tree the checkout reads.
    const trackedFileSet = new Set(gitRaw('ls-files', '-z').split('\0').filter(Boolean));

    // Why rollback leaves a path untouched, read before anything is written,
    // so the dirty check below counts only files rollback will change.
    const skipReasons = new Map();
    // Adds a reason for each path that has none yet. A path already skipped
    // stays skipped: it was left out of the dirty check below, so it must not
    // become writable later in the same run.
    const readSkipReasons = (when = '') => {
      for (const file of mergePathLists(restoreFiles, removalCandidates)) {
        if (skipReasons.has(file)) continue;
        try {
          const reason = rollbackSkipReason(file);
          if (reason) skipReasons.set(file, reason);
        } catch (err) {
          throw new Error(`could not inspect ${file}${when}: ${err.message}`);
        }
      }
    };
    readSkipReasons();
    const willTouch = (file) => !skipReasons.has(file);

    // Checkout and `git rm` replace uncommitted edits without a word, so stop
    // before the first write unless the user said to go ahead.
    // Status omits ignored files, and checkout replaces one at a restore path
    // as readily as any other untracked file, so read the disk for those. On a
    // case-insensitive disk a path can resolve to a tracked file spelled
    // differently; status already reports that file's changes.
    const restoreTargets = restoreFiles.filter(willTouch);
    const trackedFolded = new Set([...trackedFileSet].map(foldedPath));
    // An update apply left staged is uncommitted too, and undoing it is what
    // rollback is for: only changes made on top of it block.
    const dirtyNow = () => rollbackDirtyFiles(
      [
        ...gitStatusEntries(),
        ...restoreTargets
          .filter((file) => !trackedFolded.has(foldedPath(file)) && lexists(join(ROOT, file)))
          .map((path) => ({ code: '!!', path })),
      ],
      restoreTargets,
      removalCandidates.filter(willTouch),
      stagedUpdateOwnedFiles(),
    );
    const dirty = dirtyNow();
    // What each was when it was saved: one edited again during the web/ step
    // is saved again, so its newest contents are kept too.
    // The executable bit counts too: checkout overwrites a mode-only edit as
    // well. Git's: the owner's (a group or other bit alone is not executable to it).
    const printOf = (file) => {
      const path = join(ROOT, ...file.split('/'));
      try {
        const info = lstatSync(path);
        if (info.isSymbolicLink()) return `link:${readlinkSync(path)}`;
        return `file:${info.mode & 0o100 ? 'x' : '-'}:${createHash('sha256').update(readFileSync(path)).digest('hex')}`;
      } catch {
        return 'missing';
      }
    };
    const savedPrints = new Map(dirty.map((file) => [file, printOf(file)]));
    if (dirty.length > 0) {
      if (!process.argv.includes('--force')) {
        throw new Error(
          `uncommitted changes to ${dirty.length} system file(s) rollback would overwrite: ${dirty.join(', ')}. `
          + 'Nothing was changed. Commit or stash them, or re-run with --force to save a copy of each and roll back anyway.',
        );
      }
      const { dir, saved } = saveRollbackBackups(dirty);
      console.log(`Saved ${saved.length} file(s) with uncommitted changes to ${dir} before overwriting them.`);
    }

    // web/ first, before any core file is written. Restoring the core can put
    // back an updater from before --include-web and remove lib/update-web.mjs,
    // and with them recover-web: the web/ transaction runs while this updater,
    // which can finish or recover it, is still the one installed.
    // Whether the backup's updater has recover-web (and --include-web).
    let backupHasRecoverWeb = true;
    try {
      gitQuiet('cat-file', '-e', `${latestCommit}:lib/update-web.mjs`);
    } catch {
      backupHasRecoverWeb = false;
    }
    let webOk = true;
    if (includeWeb) {
      ({ ok: webOk } = await runWebUpdate({
        source: latestCommit,
        coreVersion: localVersion(),
        dataRoot: await resolvedDataRoot(),
        label: `rollback ${latest}`,
        rollbackFrom: latest,
        rollback: true,
      }));
      if (pendingWebUpdateJournal()) {
        throw new Error('the web/ step left its update journal in place (see above), so the core files were left as they are. '
          + `Run \`node update-system.mjs recover-web\`, then ${thisRollback(true)} again.${pinsNote}`);
      }
      // The core restore would put back an updater with no recover-web or
      // --include-web while web/ still needs one (not restored, or a dashboard
      // start owed): the core is left as it is, and the same command retries.
      if (!backupHasRecoverWeb && (!webOk || pendingDashboardRestart())) {
        console.error('The core files were left as they are: the backup\'s updater has no recover-web or --include-web, and web/ is not settled yet (see above).');
        console.error(`Fix what is reported (or run \`node update-system.mjs recover-web\`), then run ${thisRollback(true)} again; `
          + `or run ${thisRollback(false)} to restore only the core files and leave web/ as it is.${pinsNote}`);
        process.exit(WEB_UPDATE_INCOMPLETE_EXIT);
      }
      // The web/ step can take minutes (npm ci, a build), and the path guards
      // above were read before it. A parent directory replaced by a symlink
      // meanwhile, or a file by a directory, must stop the save, the checkout
      // and the removal below from reaching through it, --force or not: read
      // them again, and leave such a path untouched like any other.
      readSkipReasons(' after the web/ step (web/ is restored and settled; the core files were left as they are)');
      // Likewise a system file edited meanwhile, or edited again after it was
      // saved, is not overwritten without --force, which saves its current
      // contents first.
      const dirtyLater = dirtyNow()
        .filter(willTouch)
        .filter((file) => !savedPrints.has(file) || savedPrints.get(file) !== printOf(file));
      if (dirtyLater.length > 0) {
        if (!process.argv.includes('--force')) {
          throw new Error(
            `uncommitted changes to ${dirtyLater.length} system file(s) appeared while web/ was being restored: ${dirtyLater.join(', ')}. `
            + `web/ is restored and settled; the core files were left as they are. Commit or stash them, then run the same command again, `
            + `or add --force to save a copy of each and roll back anyway.${pinsNote}`,
          );
        }
        const { dir, saved } = saveRollbackBackups(dirtyLater);
        console.log(`Saved ${saved.length} file(s) changed during the web/ restore to ${dir} before overwriting them.`);
      }
    } else if (pendingDashboardRestart() && !backupHasRecoverWeb) {
      // A plain rollback is unchanged, but the start an earlier web/ update
      // still owes would outlive the recover-web that makes it. On macOS the
      // update unloaded the job (bootout): a restart (kickstart) cannot find
      // it, so the definition is loaded again instead. The record is the
      // checkout's own (its git directory, not always .git/), and is removed
      // by hand only once the dashboard runs, or a later recover-web would
      // start it again.
      // The service name is per user, not per checkout: another checkout may
      // have installed its own dashboard under it since. Its working folder
      // says whose it is, so that is checked before the start and before the
      // record goes; a manager's "running" alone says nothing about this debt.
      // On macOS the plist is not that check while a job is loaded: launchd
      // runs the job as it was when loaded, a restart and the status both act
      // on that job by its label, and an interrupted install can leave this
      // checkout's plist beside another checkout's loaded job. So the loaded
      // job's own folder is read, and the plist only when none is loaded.
      const record = pendingDashboardRestart();
      const ownerCheck = {
        darwin: '`launchctl print gui/$(id -u)/io.career-ops.web | sed -n \'s/^[[:space:]]*working directory = //p\'` '
          + '(the job launchd has loaded, which is the one a restart and the status act on; only when launchctl answers that there is no such job, '
          + 'the check is `plutil -extract WorkingDirectory raw ~/Library/LaunchAgents/io.career-ops.web.plist` instead)',
        linux: '`systemctl --user show -p WorkingDirectory career-ops-web.service`',
        win32: '`powershell -NoProfile -Command "(Get-ScheduledTask -TaskName \'career-ops web\').Actions[0].WorkingDirectory"`',
      }[process.platform] || 'the dashboard service definition\'s working folder';
      console.error('Rollback warning: an earlier web/ update still owes a dashboard start, and the restored updater has no recover-web. '
        + `Once the rollback is done, first check that the dashboard service still runs this checkout's web/: ${ownerCheck} must print ${join(ROOT, 'web')}. `
        + `If the check fails or prints no folder, keep ${record} and run the check again later. `
        + `If it prints another checkout's web/, that dashboard is not this one's: do not start or restart it, and remove ${record}, since the start it records was for this checkout's dashboard. `
        + 'If it prints this checkout\'s web/, '
        + (process.platform === 'darwin'
          ? 'start the dashboard with `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/io.career-ops.web.plist` when no job is loaded, '
            + 'or with `node web/scripts/web-service.mjs restart` when one is (the check then read that job\'s folder).'
          : 'start the dashboard with `node web/scripts/web-service.mjs restart`.')
        + ` Once \`node web/scripts/web-service.mjs status\` shows it running, and the check above still prints this checkout's web/, remove ${record}, so a later recover-web does not start it again.`);
    }

    const recorded = recordBackupAgain(pinned);
    const restored = [];
    const checkoutArgs = ['--literal-pathspecs', 'checkout', latestCommit, '--'];
    const checkoutBudget = ARGV_BUDGET - checkoutArgs.join(' ').length - 1;
    for (const candidates of argvBatches(restoreFiles, { budget: checkoutBudget })) {
      const batch = [];
      for (const file of candidates) {
        const skip = skipReasons.get(file);
        if (skip) {
          console.error(`Rollback warning: ${file} ${skip}.`);
          continue;
        }
        batch.push(file);
      }
      if (batch.length === 0) continue;
      try {
        git(...checkoutArgs, ...batch);
      } catch (err) {
        throw new Error(`could not restore checkout batch: ${err.message}`);
      }
      restored.push(...batch);
    }

    const removed = [];
    for (const file of removalCandidates) {
      const absolute = join(ROOT, file);
      try {
        // Same guard as the restore loop. With a regular file where a parent
        // directory used to be, there is nothing to remove at this path, and
        // recording it as removed would misreport what rollback did.
        const skip = skipReasons.get(file);
        if (skip) {
          console.error(`Rollback warning: ${file} ${skip}.`);
          continue;
        }
        if (!trackedFileSet.has(file)) {
          if (existsSync(absolute)) {
            console.error(`Rollback warning: ${file} is not tracked, so rollback cannot tell whether this update wrote it; leaving it untouched.`);
          }
          continue;
        }
        git('--literal-pathspecs', 'rm', '-f', '--ignore-unmatch', '--', file);
        try { unlinkSync(absolute); } catch (err) {
          if (existsSync(absolute)) throw err;
        }
        removed.push(file);
      } catch (err) {
        throw new Error(`could not remove target-only file ${file}: ${err.message}`);
      }
    }

    // Restore and stage only concrete backup files. `git rm` already staged
    // target-only deletions; no directory pathspec is ever passed to add/commit.
    if (restored.length > 0) addPaths(restored);
    const concreteRollbackPaths = mergePathLists(restored, removed);
    // Commit from the index, not from the path list. The concrete list runs to
    // well over a thousand files, which exceeds the Windows command-line limit
    // as one argv. Only what is staged can be committed, so name just those
    // paths, and only when something unrelated is staged alongside them.
    const rollbackPathSet = new Set(concreteRollbackPaths);
    const stagedRollbackPaths = gitRaw('diff', '--cached', '--name-only', '-z')
      .split('\0')
      .filter((path) => path !== '' && rollbackPathSet.has(path));
    // A second rollback has nothing staged, and so nothing to commit.
    if (stagedRollbackPaths.length > 0) {
      const message = `chore: rollback system files from ${latest}`;
      const scoped = stagedPathsOutside(concreteRollbackPaths).length > 0;
      try {
        if (!scoped) {
          git('commit', '-m', message);
        } else {
          commitPathspecs(message, stagedRollbackPaths, { literal: true });
        }
      } catch (err) {
        // Something unrelated is staged on the scoped path, so a bare
        // `git commit` would sweep it in. Name the file commitPathspecs left.
        let recovery = 'Fix the cause and commit the staged files.';
        if (scoped) {
          try {
            recovery = `Fix the cause, then run: git --literal-pathspecs commit -m "${message}" `
              + `"--pathspec-from-file=${err.pathspecFile ?? writePathspecFile(stagedRollbackPaths)}" --pathspec-file-nul`;
          } catch {
            recovery = 'Fix the cause and commit only the rollback files; other staged work would go in with them.';
          }
        }
        throw new Error(
          `the files were restored and staged, but the rollback commit failed (${err.message}). `
          + recovery,
        );
      }
    }

    // The restored tree no longer contains the withheld update snapshot.
    clearStagedUpdate();
    // Nor the merge bases the update recorded for overlaid files (#4326):
    // merging against them would read that update's changes as local reverts.
    // An overlaid file the loop above left untouched still holds the update's
    // content: it keeps its current base, and the rollback is incomplete.
    const restoredSet = new Set(restored);
    const removedSet = new Set(removed);
    // Files still holding the update's content: one the loops above did not
    // restore, and a target-only file they left on disk (an untracked one).
    const leftAsUpdated = mergePathLists(
      restoreFiles.filter((file) => !restoredSet.has(file)),
      targetFiles.filter((file) => !restoredSet.has(file) && !removedSet.has(file) && existsSync(join(ROOT, file))),
    );
    // Which of them have a base entry. Only for-each-ref's empty answer means
    // "no base"; a lookup that fails keeps every such file's current base.
    let baseFiles = null;
    try {
      const baseCommit = overlayRefTarget(OVERLAY_BASE_REF, git);
      baseFiles = new Set(baseCommit ? gitRaw('ls-tree', '-r', '-z', '--name-only', baseCommit).split('\0').filter(Boolean) : []);
    } catch (err) {
      console.error(`Rollback warning: could not read ${OVERLAY_BASE_REF} (${err.message}).`);
    }
    const overlaySkipped = baseFiles ? leftAsUpdated.filter((file) => baseFiles.has(file)) : leftAsUpdated;
    let overlayBaseRestored = overlaySkipped.length === 0;
    if (!overlayBaseRestored) {
      console.error(baseFiles
        ? `Rollback warning: overlaid file(s) left at the updated version: ${overlaySkipped.join(', ')}. Fix the paths named above and run rollback again.`
        : `Rollback warning: kept the current merge base of ${overlaySkipped.length} file(s) rollback left at the updated version. Fix the paths named above and run rollback again.`);
    }
    try {
      // Bases the undone update saved for a retry (its ref write failed) are
      // the bases in force: write them first, so a file left as updated keeps
      // the base its content has. That also removes the retry file before the
      // restore, so no later apply can write it over the restored ref.
      settleOverlayBase();
      restoreOverlayBase(recorded, { keep: overlaySkipped });
    } catch (err) {
      overlayBaseRestored = false;
      console.error(`Rollback warning: could not restore ${OVERLAY_BASE_REF} for ${recorded} (${err.message}).`);
      console.error(`Before the next update, set it to ${overlayBaseRefForBackup(recorded)}, or delete it if that ref does not exist,`);
      let retryFile = OVERLAY_BASE_RETRY_FILE;
      try {
        retryFile = join(overlayArtifactRoot(), OVERLAY_BASE_RETRY_FILE);
      } catch {
        // The bare name still tells the user what to look for.
      }
      console.error(`and delete ${retryFile} if it is still there.`);
    }

    // package.json is back at the backup's version, but node_modules still
    // holds what the update installed, and package-lock.json is not tracked,
    // so the backup did not carry one to restore.
    const dependencies = refreshDependencies();

    const summary = `Restored ${restored.length} file(s) from ${latest}, removed ${removed.length} target-only file(s).`;
    if (!overlayBaseRestored) {
      console.error(`Rollback incomplete. ${summary} Overlaid files or their merge base were not restored (see above).`);
      process.exitCode = 1;
    } else if (dependencies.ok) {
      console.log(`Rollback complete. ${summary}`);
    } else {
      console.error(`Rollback incomplete. ${summary}`);
      console.error(`npm install failed: ${dependencies.reason}`);
      console.error('node_modules still holds the dependencies of the version you rolled back from.');
      console.error('Run `npm install` so it matches the restored package.json.');
      process.exitCode = 1;
    }
    console.log('Your data (CV, profile, tracker, reports) was not affected.');

    if (includeWeb) {
      // The core's own failure (exit 1) outranks web/'s (exit 4).
      if (!webOk && !process.exitCode) process.exitCode = WEB_UPDATE_INCOMPLETE_EXIT;
      // Not "was not restored": web/ may be restored with only the dashboard start owed.
      if (!webOk) console.error('The web/ step is incomplete (see the web/ lines above); the core rollback went ahead.');
    } else {
      const notice = webRollbackNotice(recorded);
      if (notice) console.log(notice);
    }
  } catch (err) {
    console.error('Rollback failed:', err.message);
    process.exit(1);
  }
}

// ── DISMISS ─────────────────────────────────────────────────────

/**
 * Record a "no" to one release. The version comes from `--version X.Y.Z`
 * (AGENTS.md passes the `remote` that check() just offered, so no network is
 * needed); without it, from the same release lookup check() makes. If that
 * fails too, only the moment is recorded, and dismissalCovers() falls back
 * to publish dates: a release published afterwards asks again.
 *
 * @param {string[]} [argv]
 * @param {{curlGet?: typeof curlGet, root?: string, now?: () => Date}} [ctx] - test seams.
 */
export async function dismiss(argv = process.argv, ctx = {}) {
  const raw = argvFlagValue(argv, '--version');
  let version = raw !== undefined ? String(raw || '').trim().replace(/^v/i, '') : '';
  if (raw !== undefined && !/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error(`--version '${raw ?? ''}' is not a release version (X.Y.Z). Nothing was dismissed.`);
  }
  if (!version) {
    const latest = await latestRelease(ctx.curlGet || curlGet);
    if (latest.status === 'ok') version = latest.version;
  }
  const at = (ctx.now ? ctx.now() : new Date()).toISOString();
  writeFileSync(join(ctx.root || ROOT, DISMISS_FILE), JSON.stringify(version ? { version, at } : { at }) + '\n');
  console.log(version
    ? `Update to v${version} dismissed. You will be asked again when a newer release is out; run "node update-system.mjs check --force" or say "check for updates" to see it anyway.`
    : 'Update dismissed. You will be asked again when a newer release is out; run "node update-system.mjs check --force" or say "check for updates" to see it anyway.');
}

// ── MAIN ────────────────────────────────────────────────────────

// Only run the CLI when executed directly, so importing this module
// (e.g. from test-all.mjs to exercise SEMVER_RE) does not trigger a
// live update check.
//
// This is the ONE place that inlines lib/is-main-module.mjs instead of importing
// it (#3170). #1706 requires this file to be SELF-LOADING: a pre-#1245 client's
// apply() checks out only update-system.mjs and re-execs it, so any static
// relative import crashes the old→new jump with ERR_MODULE_NOT_FOUND. The
// semantics must still match the helper exactly — realpath BOTH sides, because
// `import.meta.url` is realpath-resolved by Node while argv[1] keeps whatever
// spelling the caller typed, and a mismatch makes the updater a silent no-op
// that exits 0. tests/main-guard-convention.test.mjs exempts this file BY NAME
// from its no-hand-rolled-guard source scan (the #1706 constraint is why), and
// pins the semantics behaviourally instead: it invokes this file through a
// symlink and requires the CLI tail to answer. Keep that in mind when editing —
// the scan will not catch a regression here; only that behaviour test will.
//
// `.native` matches lib/is-main-module.mjs's canonicalize(): it expands Windows
// 8.3 short names and reports on-disk casing, which the JS realpath leaves
// alone. Both sides go through the SAME function, which is the property that
// actually matters — a divergence here would make this copy answer differently
// from the helper on exactly the platforms the helper was hardened for.
const canonicalizePath = realpathSync.native ?? realpathSync;

// Imported at the point of use, like every other local module here (see the
// NOTE at the top): an older path-resolver.mjs without the export reads as
// "not a plugin install".
async function managedByPlugin() {
  try {
    const { isPluginInstallCopy } = await import('./path-resolver.mjs');
    return typeof isPluginInstallCopy === 'function' && isPluginInstallCopy(ROOT);
  } catch {
    return false;
  }
}

const entryPath = process.argv[1] ? resolve(process.argv[1]) : '';
const selfPath = fileURLToPath(import.meta.url);
let isCli = Boolean(process.argv[1]) && entryPath === selfPath;
if (process.argv[1] && !isCli) {
  try { isCli = canonicalizePath(entryPath) === canonicalizePath(selfPath); } catch { isCli = false; }
}

if (isCli) {
  const cmd = process.argv[2] || 'check';

  try {
    // A Claude Code plugin install is a copy Claude Code owns and replaces on
    // every plugin update, with no .git of its own, so this updater has
    // nothing to act on there. `managed-by-plugin` joins the statuses agents
    // stay silent on (AGENTS.md → Update Check).
    if (cmd !== 'status' && await managedByPlugin()) {
      if (cmd === 'check') {
        console.log(JSON.stringify({ status: 'managed-by-plugin', local: localVersion() }));
        process.exit(0);
      }
      console.error('career-ops is installed here as a Claude Code plugin, which Claude Code updates: run /plugin, open the Installed tab and update career-ops. Nothing was changed.');
      process.exit(1);
    }

    // From a linked worktree the update belongs on main, not this branch.
    const redirected = redirectToMainCheckout(cmd);
    if (redirected !== null) process.exit(redirected);

    switch (cmd) {
      case 'check': await check(); break;
      case 'status': console.log(`career-ops v${formatLocalVersion()}`); break;
      case 'apply': await apply(); break;
      case 'rollback':
      case 'rollback-pinned': await rollback(); break;
      case 'recover-web': await recoverWeb(); break;
      case 'dismiss': await dismiss(); break;
      default:
        console.log('Usage: node update-system.mjs [check [--force] [--channel main]|status|apply --confirm [--expect-ref REF] [--expect-sha SHA] [--force] [--channel main] [--commit-on-branch] [--include-web]|rollback [--force] [--include-web --confirm] [--expect-backup SHA] [--expect-head SHA]|rollback-pinned --expect-backup SHA --expect-head SHA [--force] [--include-web --confirm]|recover-web|dismiss [--version X.Y.Z]]');
        process.exit(1);
    }
  } catch (err) {
    // Subcommands now `throw` on aborts so their outer `finally` blocks
    // run (e.g. apply() must release `.update-lock`). Print a clean
    // message here instead of letting Node spit out a stack trace.
    console.error(err.message || err);
    process.exit(1);
  }
}
