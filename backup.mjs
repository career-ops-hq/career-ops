#!/usr/bin/env node
/**
 * backup.mjs — copy your career-ops User Layer to a backup folder (zero-token).
 *
 * Copies the User Layer (the paths in USER_PATHS, update-system.mjs: CV,
 * profile, portals, tracker and everything under data/, reports/, output/,
 * jds/ ..., plus config/benchmarks.yml) from the data root to a destination
 * folder. Nothing is ever deleted at the destination, so a file you removed
 * locally stays in the backup. data/Connections.csv, data/contacts.tsv, data/reply-candidates.json, data/references.md and
 * output/contacts.vcf (the default vCard export)
 * hold other people's contact details and are left out unless you pass
 * --include-contacts.
 *
 * Claude Code's auto-memory for this checkout lives outside the data root
 * (~/.claude/projects/<checkout-slug>/memory/). --include-claude-memory copies
 * it too, into claude-memory/ at the destination; --claude-memory-dir <dir>
 * names the folder yourself when Claude Code keeps it somewhere else.
 *
 * Nothing is chosen for you: say where the backup goes. First match wins:
 *   1. --dest <dir>                 exactly this folder
 *   2. CAREER_OPS_BACKUP_DIR        exactly this folder
 *   3. --provider google-drive | dropbox | onedrive | icloud
 *      the drive folder found on this machine, plus Backups/career-ops
 *
 * Files are copied whole. rsync's delta mode maps the old copy into memory,
 * which Google Drive's file-system layer refuses ("mmap: Resource deadlock
 * avoided"), so this never uses it.
 *
 * Usage: node backup.mjs (--dest <dir> | --provider <name>) [--account <text>]
 *                        [--folder <path>] [--include-contacts [--allow-synced-contacts]]
 *                        [--include-claude-memory | --claude-memory-dir <dir>]
 *                        [--dry-run] [--json] [--quiet]
 *
 * Exit status: 0 success, 1 a file failed to copy or there was nothing to
 * copy, 2 no usable destination, invalid option or an unsafe data root.
 */

import {
  accessSync, closeSync, constants as fsConstants, copyFileSync, existsSync, lstatSync, mkdirSync, openSync,
  readdirSync, readFileSync, readSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync,
} from 'fs';
import { randomUUID } from 'node:crypto';
import { homedir, platform as osPlatform } from 'os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'path';
import { fileURLToPath } from 'url';
import { flagValue, hasFlag, validateFlags } from './lib/cli-flags.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { walkTree } from './lib/walk-tree.mjs';
import { kebab, loadProfileDefault } from './cv-templates.mjs';
import { acquireTemplateLocks, recordedFiles, releaseTemplateLocks } from './lib/templates-install.mjs';
import { getCareerOpsRoot, getProfilePath, hasProfileOverride } from './path-resolver.mjs';
import {
  LOCAL_PATHS_FILE,
  USER_PATHS,
  effectiveUserPaths,
  isGeneratedTemplateArtifact,
  isUserConfiguredTemplateVariant,
} from './update-system.mjs';
import { renameSyncWithRetry } from './lib/rename-retry.mjs';

const CODE_ROOT = dirname(fileURLToPath(import.meta.url));

export const DEFAULT_FOLDER = join('Backups', 'career-ops');
export const PROVIDERS = ['google-drive', 'dropbox', 'onedrive', 'icloud'];
export const MANIFEST_NAME = '.career-ops-backup.json';

/** Waits between manifest write attempts: up to 4 retries, ~1.1s worst case. */
export const MANIFEST_RETRY_DELAYS_MS = [100, 200, 300, 500];

/**
 * Is this the sync client briefly holding the file? On macOS, iCloud's file
 * provider can answer EDEADLK (errno 11) to an open or rename. libuv has no
 * name for it, so Node reports "Unknown system error -11" and `code` is not
 * 'EDEADLK'; match the errno. Elsewhere 11 is EAGAIN, so it is retried too.
 */
export function isTransientWriteError(error) {
  return error?.errno === -11 || error?.code === 'EDEADLK' || error?.code === 'EAGAIN';
}

/** Error text with the errno, code and syscall that "Unknown system error -11" hides. */
export function describeFsError(error) {
  const bits = [];
  if (error?.code && !String(error.message).includes(error.code)) bits.push(error.code);
  if (error?.errno !== undefined) bits.push(`errno ${error.errno}`);
  if (error?.syscall) bits.push(`syscall ${error.syscall}`);
  return bits.length ? `${error.message} (${bits.join(', ')})` : String(error?.message ?? error);
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Write the manifest through a temp file in the same folder and a rename, so a
 * sync client never uploads a truncated marker and the open-for-truncate on the
 * existing file (which iCloud can refuse) is avoided. Retries a transient
 * sync-client refusal a few times, then rethrows the last error.
 * A failure to remove the temp file never replaces the manifest error or stops
 * the retries: it is ignored, and at worst leaves a stray dotfile.
 * `write`, `remove` and `sleep` are injectable for tests.
 */
export function writeManifestWithRetry(path, content, { write = writeFileSync, remove = rmSync, sleep = sleepSync, delays = MANIFEST_RETRY_DELAYS_MS } = {}) {
  for (let attempt = 0; ; attempt++) {
    const tmp = join(dirname(path), `.career-ops-${randomUUID()}.part`);
    try {
      write(tmp, content);
      renameSyncWithRetry(tmp, path);
      return;
    } catch (error) {
      try {
        remove(tmp, { force: true });
      } catch {
        // keep the manifest error and the retry budget
      }
      if (!isTransientWriteError(error) || attempt >= delays.length) throw error;
      sleep(delays[attempt]);
    }
  }
}
// Where --include-claude-memory puts the memory files at the destination. Not
// a User Layer path, so it cannot collide with one.
export const CLAUDE_MEMORY_FOLDER = 'claude-memory';

// Files that hold other people's contact details (DATA_CONTRACT.md: third-party
// PII). Any other .vcf file is left out too. All of it stays out unless the
// caller opts in with --include-contacts.
const CONTACT_FILES = ['data/Connections.csv', 'data/contacts.tsv', 'data/reply-candidates.json', 'data/references.md', 'output/contacts.vcf'];

// A User Layer file that DATA_CONTRACT.md lists and USER_PATHS does not: your
// benchmark overrides, the reference ranges funnel-velocity.mjs reports your
// funnel against. The other paths that list leaves out stay out, because a copy
// restored later can act on newer data or bring back a rule you removed (the
// destination never deletes):
// - config/cv-facts.json: the CV fact checks apply whatever it allows, so an
//   old copy would bring back an allowance you took away.
// - batch/tracker-additions/: a restore can put rows merged long ago back in
//   the queue for merge-tracker.mjs.
// - config/system-overlay.txt: it steers what update-system.mjs merges.
// - the tracker and status log in the original root layout: two files written
//   apart, so a copy can hold one without the other's latest change.
const MORE_USER_FILES = ['config/benchmarks.yml'];

/**
 * User Layer paths (relative to the data root, no trailing slash) a backup
 * covers. USER_PATHS is the updater's own list of what is yours, exported so
 * tools derive the same boundary; a fork's `config/local-paths.txt`
 * declarations come with it. MORE_USER_FILES adds a file that list leaves out,
 * and the declaration file itself is added so a restore brings the declarations
 * back. A declaration file that cannot be parsed falls
 * back to the built-in list and is reported in `failed`, so the run exits non-zero.
 */
export function backupPaths(dataRoot, warnings = [], failed = []) {
  let paths = [...USER_PATHS];
  try {
    paths = effectiveUserPaths(dataRoot);
  } catch (error) {
    // Declared files are missing from this backup, so the run must not read as a clean success.
    failed.push({ path: LOCAL_PATHS_FILE, error: `${error.message}; backing up the built-in user paths only` });
  }
  // A file by name: a folder, pipe or device at that path is not the benchmark
  // file, and is copied only when config/local-paths.txt declares it. A link
  // stays in the list, so the run still says it skipped one. So does a path that
  // cannot be looked at: runBackup() reports it as a failed file and carries on
  // with the rest.
  const moreFiles = MORE_USER_FILES.filter((rel) => {
    try {
      const stat = lstatSync(join(dataRoot, rel), { throwIfNoEntry: false });
      return !stat || stat.isFile() || stat.isSymbolicLink();
    } catch {
      return true;
    }
  });
  return [...new Set([...paths, ...moreFiles, LOCAL_PATHS_FILE, ...templateUserFiles(dataRoot, warnings, failed)].map((p) => p.replace(/\/+$/, '')))];
}

/**
 * Files under templates/ that are yours, not the shipped templates: generated
 * per-application CVs and cover letters, and the named variants config/profile.yml
 * selects. The updater tells them apart by name (the `templates/` prefix alone
 * cannot), so this reuses its recognizers and looks one folder down for packs,
 * as the updater does.
 */
function templateUserFiles(dataRoot, warnings, failed) {
  // Both the data-root profile and the CAREER_OPS_PROFILE override can select a
  // variant; a file either one selects is yours (DATA_CONTRACT.md).
  const variants = {};
  const profiles = new Set([getProfilePath(dataRoot), ...(hasProfileOverride() ? [getProfilePath()] : [])]);
  if (hasProfileOverride()) {
    if (!within(resolve(getProfilePath()), resolve(dataRoot))) {
      warnings.push(`CAREER_OPS_PROFILE points at ${getProfilePath()}, outside the data root; it is not copied. Back that profile up separately.`);
    }
  }
  for (const profile of profiles) {
    // The same reader the template resolver uses (inline mappings included). A
    // missing profile is "none"; any other read or parse error is a failure.
    for (const kind of ['cv', 'cover']) {
      try {
        const configured = loadProfileDefault(kind, { profilePath: profile, strict: true });
        const name = configured ? kebab(configured) : '';
        if (name && name !== 'standard') variants[kind] = [...new Set([...(variants[kind] || []), name])];
      } catch (error) {
        failed.push({ path: profile, error: `could not discover configured template variants: ${error.message}` });
        break;
      }
    }
  }
  const found = [];
  const listDir = (relDir) => {
    try {
      return readdirSync(join(dataRoot, relDir), { withFileTypes: true }).map((e) => ({ rel: `${relDir}/${e.name}`, entry: e }));
    } catch (error) {
      // An absent folder is normal; an unreadable one would silently drop user templates.
      if (error.code !== 'ENOENT') failed.push({ path: relDir, error: `could not list for template files: ${error.message}` });
      return [];
    }
  };
  // templates/ itself, then one level down for template packs; no deeper.
  const top = listDir('templates');
  const packDirs = top.filter(({ entry }) => entry.isDirectory()).map(({ rel }) => rel);
  const levels = [top, ...packDirs.map(listDir)];
  for (const { rel, entry } of levels.flat()) {
    if (entry.isFile() && (isGeneratedTemplateArtifact(rel) || isUserConfiguredTemplateVariant(rel, variants))) found.push(rel);
  }
  return [...new Set([...found, ...installedPackFiles(dataRoot, packDirs, warnings, failed)])].sort();
}

// The raw bytes of templates.lock, or null when there is none or it cannot be read.
function readLockText(dataRoot) {
  try { return readFileSync(join(dataRoot, 'templates.lock'), 'utf-8'); } catch { return null; }
}

// A pack's template file (validate-template-pack.mjs fixes the name) under the name setAside() gives it.
const SET_ASIDE_TEMPLATE = /^(cv-template|cover-letter-template)\..+\.html\.bak(\.\d+)?$/;

// templates.lock is copied, so the pack files it records have to go with it. A
// checkout outside the data root is not part of this backup: say so.
function installedPackFiles(dataRoot, packDirs, warnings, failed) {
  let recorded;
  try {
    recorded = recordedFiles(dataRoot);
  } catch (error) {
    failed.push({ path: 'templates.lock', error: `could not list installed template packs: ${error.message}` });
    return [];
  }
  const found = [];
  const outside = new Set();
  const inside = new Set();
  for (const { checkout, rel, message } of recorded.refused) {
    if (within(checkout, recorded.base)) failed.push({ path: rel, error: message });
    else outside.add(checkout);
  }
  for (const { checkout, abs } of recorded.files) {
    const rel = relative(recorded.base, abs);
    if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) { outside.add(checkout); continue; }
    inside.add(abs);
    // Listing a folder would copy everything in it. A symlink is skipped later, with
    // a warning, and a file that cannot be looked up is reported when it is listed,
    // except a missing one: a warning, since the user may have deleted it.
    let st;
    try { st = lstatSync(abs); } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') warnings.push(`${rel.split(sep).join('/')} is recorded in templates.lock but is missing, so this backup does not have it. Run the pack's templates.mjs add command again with --force to put it back.`);
    }
    if (st && !st.isFile() && !st.isSymbolicLink()) failed.push({ path: rel.split(sep).join('/'), error: 'templates.lock records this as a pack file, but it is not a regular file; it was not copied' });
    else found.push(rel.split(sep).join('/'));
  }
  // templates.mjs moves a file that may be the user's to a .bak name beside the pack's,
  // and it stays there when the pack, and so its record, is removed.
  for (const dir of new Set([...packDirs.map((rel) => join(recorded.base, rel)), ...[...inside].map((abs) => dirname(abs))])) {
    let names = [];
    try { names = readdirSync(dir); } catch { /* the files in it are reported when they are listed */ }
    for (const name of names) {
      if (!SET_ASIDE_TEMPLATE.test(name)) continue;
      warnings.push(`${relative(recorded.base, join(dir, name)).split(sep).join('/')} is a set-aside copy, not a pack file, and is not copied. Save it somewhere else if you need it.`);
    }
  }
  for (const { checkout, id } of recorded.pending) {
    if (within(checkout, recorded.base)) warnings.push(`template pack "${id}" was not completely installed, so this backup may hold a mix of its versions. Run the same templates.mjs add command again with --force to finish it, then back up again.`);
  }
  for (const checkout of outside) warnings.push(`template packs installed in ${checkout} are outside the data root and are not copied. Back that folder's templates/ up separately.`);
  return found;
}

// Agent-tool settings can hold API tokens. They are kept out of a backup that
// goes into a sync folder, whose client would upload them.
const isAgentSetting = (lower) => lower.startsWith('.claude/') || lower === 'opencode.json'
  || lower === 'plugins.local' || lower.startsWith('plugins.local/');

// Editor leftovers. Vim swap files (`.name.swp`, `.swo`, `.swn`, ...), emacs
// `#name#` autosaves and `.#name` locks, and `name~` are transient and never
// copied, for any file. `.bak`/`.orig`/`.old`/`.save` copies are not transient,
// but one of a secret or contact file holds the same data, so for those the
// original's name decides. `data/..env.swp` is therefore the `.env` swap file.
const BACKUP_COPY_SUFFIX = /\.(bak|orig|old|save)$/;
function editorLeftover(name) {
  let base = name;
  let temp = false;
  for (let changed = true; changed;) {
    const before = base;
    const emacs = base.match(/^#(.+)#$/) || base.match(/^\.#(.+)$/);
    const vim = base.match(/^\.(.+)\.sw[a-z]$/) || base.match(/^(.+)\.sw[a-z]$/);
    if (emacs) { base = emacs[1]; temp = true; }
    else if (vim) { base = vim[1]; temp = true; }
    else if (base.length > 1 && base.endsWith('~')) { base = base.slice(0, -1); temp = true; }
    else base = base.replace(BACKUP_COPY_SUFFIX, '');
    changed = base !== before;
  }
  return { base, temp };
}

function isContactFile(dir, base) {
  // A hidden copy (`.contacts.tsv.bak`, `.Connections.csv`) is the same data.
  const n = base.replace(/^\./, '');
  return base.endsWith('.vcf') || n.endsWith('.vcf') || CONTACT_FILES.some((f) => dir + n === f.toLowerCase());
}

/**
 * Never copied: secrets, rebuildable caches, lock/temp files, a mailbox run's
 * scratch folder, and (unless
 * `includeContacts`) the files holding other people's contact details.
 */
export function isExcluded(relPath, { includeContacts = false, skipAgentSettings = false } = {}) {
  const p = relPath.split(sep).join('/');
  // Lowercased: macOS and Windows volumes are case-insensitive, so a renamed
  // `Data/connections.csv` or `.ENV` is the same file.
  const lower = p.toLowerCase();
  const dir = lower.slice(0, lower.lastIndexOf('/') + 1);
  const name = lower.slice(dir.length);
  const { base, temp } = editorLeftover(name);
  if (temp) return true;
  if (name === '.ds_store' || base === '.env' || base.startsWith('.env.')) return true;
  // A nested checkout is copied for its files, but its git metadata (remote
  // URLs can embed tokens) and dependency folders are not.
  if (lower.split('/').some((seg) => seg === '.git' || seg === 'node_modules')) return true;
  if (lower === 'data/cache' || lower.startsWith('data/cache/')) return true;
  // A mailbox run's folder holds email subjects and quotes only until its commit
  // deletes it (modes/mailbox.md); a backup would keep them.
  if (/^data\/mailbox\/run-[^/]+(\/|$)/.test(lower)) return true;
  if (skipAgentSettings && isAgentSetting(lower)) return true;
  // Any .vcf is a vCard export from contacts.mjs, which takes a custom path.
  if (!includeContacts && isContactFile(dir, base)) return true;
  // plugins.lock and templates.lock are User Layer files (USER_PATHS), not transient locks.
  if (lower === 'plugins.lock' || lower === 'templates.lock') return false;
  return /\.(lock|tmp|tick|part)$/.test(name);
}

// ── Destination discovery ────────────────────────────────────────────────

const subdirs = (dir) => {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
};

/**
 * Candidate sync roots for a provider on this machine. Each is
 * `{ label, path }`; `label` is what `--account` matches against.
 */
export function providerRoots(provider, { home = homedir(), platform = osPlatform(), exists = existsSync } = {}) {
  const out = [];
  const add = (label, path) => { if (exists(path)) out.push({ label, path }); };
  const cloud = join(home, 'Library', 'CloudStorage');
  if (provider === 'google-drive') {
    for (const d of subdirs(cloud).filter((n) => n.startsWith('GoogleDrive-'))) {
      add(d, join(cloud, d, 'My Drive'));
    }
    add('Google Drive', join(home, 'Google Drive', 'My Drive'));
    add('Google Drive', join(home, 'Google Drive'));
    if (platform === 'win32') add('G:', 'G:\\My Drive');
  } else if (provider === 'dropbox') {
    add('Dropbox', join(home, 'Dropbox'));
    for (const d of subdirs(cloud).filter((n) => n.startsWith('Dropbox'))) add(d, join(cloud, d));
  } else if (provider === 'onedrive') {
    for (const d of subdirs(cloud).filter((n) => n.startsWith('OneDrive'))) add(d, join(cloud, d));
    for (const d of subdirs(home).filter((n) => n.startsWith('OneDrive'))) add(d, join(home, d));
  } else if (provider === 'icloud') {
    add('iCloud Drive', join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs'));
    add('iCloud Drive', join(home, 'iCloudDrive'));
  }
  // The same folder can be reached by two spellings; keep the first.
  return out.filter((c, i) => out.findIndex((o) => o.path === c.path) === i);
}

/**
 * Work out the backup folder. Nothing is the default: with no `dest`, no
 * CAREER_OPS_BACKUP_DIR and no `provider` it throws. Returns `{ dest, source }`
 * or throws an Error whose message says what to pass instead (the CLI turns it
 * into exit 2).
 */
export function resolveDestination({ dest, provider, account, folder, env = process.env, ...machine } = {}) {
  const exact = (dest ?? '').trim() || (env.CAREER_OPS_BACKUP_DIR ?? '').trim();
  if (exact) {
    return { dest: resolve(exact), source: dest?.trim() ? '--dest' : 'CAREER_OPS_BACKUP_DIR' };
  }
  const name = (provider ?? '').trim();
  if (!name) {
    throw new Error(
      'No backup destination chosen. Pass --dest <dir> (or set CAREER_OPS_BACKUP_DIR), ' +
      `or name a drive with --provider ${PROVIDERS.join(' | ')}.`,
    );
  }
  if (!PROVIDERS.includes(name)) {
    throw new Error(`Unknown provider "${name}". Use one of: ${PROVIDERS.join(', ')}.`);
  }
  const sub = (folder ?? '').trim() || DEFAULT_FOLDER;
  if (isAbsolute(sub) || sub.split(/[\\/]/).includes('..')) {
    throw new Error('--folder must be a relative path under the drive, without "..".');
  }
  let roots = providerRoots(name, machine);
  if (roots.length === 0) {
    throw new Error(
      `No ${name} folder found on this machine. Install and sign in to its desktop app, ` +
      'or choose the folder yourself with --dest <dir> (or CAREER_OPS_BACKUP_DIR).',
    );
  }
  if (account) {
    const want = account.toLowerCase();
    roots = roots.filter((r) => r.label.toLowerCase().includes(want) || r.path.toLowerCase().includes(want));
    if (roots.length === 0) throw new Error(`No ${name} folder matches --account "${account}".`);
  }
  if (roots.length > 1) {
    throw new Error(
      `Found ${roots.length} ${name} folders and will not guess which one is yours:\n` +
      roots.map((r) => `  ${r.path}`).join('\n') +
      '\nPick one with --account <text from the folder name> or --dest <dir>.',
    );
  }
  return { dest: join(roots[0].path, sub), base: roots[0].path, source: `${name} (${roots[0].label})` };
}

// ── Safety ───────────────────────────────────────────────────────────────

export function canonical(path) {
  // realpath of the deepest ancestor that exists, so a not-yet-created
  // destination under a symlinked folder is still compared by its real place.
  let probe = resolve(path);
  const tail = [];
  while (!existsSync(probe) && dirname(probe) !== probe) {
    tail.unshift(basename(probe));
    probe = dirname(probe);
  }
  let real = probe;
  try { real = realpathSync.native(probe); } catch { /* keep lexical */ }
  return join(real, ...tail);
}

const within = (child, parent) => {
  const rel = relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
};

/**
 * The provider whose sync folder holds `dest`, or null. Uses the same folders
 * `--provider` resolves, so a `--dest` pointed into one is recognised too.
 */
export function syncProviderOf(dest, machine = {}) {
  // Compared case-insensitively: macOS and Windows volumes ignore case, and a
  // false match only refuses a flag, so erring wide is safe.
  const d = canonical(dest).toLowerCase();
  for (const name of PROVIDERS) {
    for (const root of providerRoots(name, machine)) {
      if (within(d, canonical(root.path).toLowerCase())) return name;
    }
  }
  return null;
}

/**
 * Refuse contact files going into a recognized sync folder: the client would
 * upload them. `allowSynced` (--allow-synced-contacts) is the separate,
 * explicit acknowledgement that lets them through.
 */
export function assertContactsNotSynced(dest, includeContacts, machine = {}, allowSynced = false) {
  const synced = includeContacts && !allowSynced ? syncProviderOf(dest, machine) : null;
  if (synced) {
    throw new Error(`--include-contacts cannot be used with a folder inside ${synced} (${dest}): the sync client would upload the contact files. Use a folder that is not synced, or add --allow-synced-contacts to say they may be uploaded.`);
  }
}

/** The destination must not sit inside what it backs up (it would copy itself). */
export function assertSafeDestination(dest, dataRoot, codeRoot = CODE_ROOT) {
  const d = canonical(dest);
  for (const base of [dataRoot, codeRoot]) {
    if (within(d, canonical(base))) {
      throw new Error(`Backup folder ${dest} is inside ${base}. Choose a folder outside your career-ops files.`);
    }
  }
  // A destination that holds the data root would map a backed-up file onto the
  // live one (dest/config/profile.yml is the live config/profile.yml).
  for (const base of [dataRoot, codeRoot]) {
    if (within(canonical(base), d)) {
      throw new Error(`Backup folder ${dest} contains ${base}. Choose a separate folder.`);
    }
  }
}

/**
 * The main checkout of a linked git worktree, or `codeRoot` itself. Claude Code
 * keys auto-memory on the repository, so every worktree shares the main
 * checkout's folder. A linked worktree's `.git` is a file naming its git dir,
 * whose `commondir` file points at the shared `.git`.
 */
export function mainCheckoutOf(codeRoot) {
  const root = resolve(codeRoot);
  try {
    const dotGit = join(root, '.git');
    if (!lstatSync(dotGit).isFile()) return root;
    const gitDir = resolve(root, readFileSync(dotGit, 'utf8').match(/^gitdir:\s*(.+)$/m)[1].trim());
    const common = resolve(gitDir, readFileSync(join(gitDir, 'commondir'), 'utf8').trim());
    // Only a shared `.git` folder has a checkout above it (a submodule's git dir does not).
    return basename(common) === '.git' ? dirname(common) : root;
  } catch {
    return root;
  }
}

/**
 * Claude Code's default auto-memory folder for a checkout (AGENTS.md,
 * "Auto-memory scope"). Claude Code keeps one folder per repository under its
 * config dir, named after the main checkout's path with every non-alphanumeric
 * character replaced by "-". It is outside the data root, so it is not part of
 * the User Layer. A Claude Code setting that moves the folder is not read
 * here: pass the folder with --claude-memory-dir instead.
 */
export function claudeMemoryDir({ codeRoot = CODE_ROOT, home = homedir(), env = process.env } = {}) {
  const configDir = (env.CLAUDE_CONFIG_DIR ?? '').trim() || join(home, '.claude');
  return join(configDir, 'projects', mainCheckoutOf(codeRoot).replace(/[^a-zA-Z0-9]/g, '-'), 'memory');
}

/** The destination and the memory folder must not hold one another (it would copy itself, or onto itself). */
export function assertMemoryApartFromDestination(dest, memoryDir) {
  const d = canonical(dest);
  const m = canonical(memoryDir);
  if (within(d, m) || within(m, d)) {
    throw new Error(`Backup folder ${dest} overlaps the Claude memory folder ${memoryDir}. Choose a separate folder.`);
  }
}

// ── Copy ─────────────────────────────────────────────────────────────────

/** True when a folder on the way down to `entry` is a symlink (it could lead out of the data root). */
function hasSymlinkedParent(dataRoot, entry) {
  let current = dataRoot;
  for (const part of entry.split('/').filter(Boolean).slice(0, -1)) {
    current = join(current, part);
    try {
      if (lstatSync(current).isSymbolicLink()) return true;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Regular files under `dataRoot/entry` (a file or a folder), as
 * `{ rel, size, mtimeMs }`. A file that cannot be read is reported through
 * `onError` and skipped, so one bad file never hides the rest.
 */
function listEntry(dataRoot, entry, { include, onError, onSkip = () => {} }) {
  const abs = join(dataRoot, entry);
  let st;
  try {
    st = lstatSync(abs);
  } catch (error) {
    // Only an absent path stays silent; an unreadable parent would otherwise drop the entry unreported.
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') onError(entry, error);
    return [];
  }
  if (st.isSymbolicLink() || hasSymlinkedParent(dataRoot, entry)) {
    onSkip(entry);
    return [];
  }
  if (isExcluded(entry, include)) return [];
  const paths = st.isDirectory()
    ? walkTree(abs, {
      // Symlinks are skipped (the default), so the backup never follows a link
      // out of the data root.
      // Nested checkouts (a git-cloned plugin under plugins.local/) are the
      // user's own work, so they are copied rather than skipped.
      allowNestedCheckouts: true,
      // A symlink nested in a copied directory is skipped (see the default
      // above), and skipping it silently makes the backup report success while
      // omitting the user's files. The top-level entry already warns; this makes
      // the nested case say so too. It goes through the callback `listEntry`
      // already receives, because `result` belongs to the caller and is not in
      // scope here.
      onSkip: (skipped) => onSkip(relative(dataRoot, skipped)),
      skip: (dirent, dir) => {
        const p = join(dir, dirent.name);
        if (isExcluded(relative(dataRoot, p), include)) return true;
        // walkTree throws on a folder it cannot read, which would lose every
        // other file under this entry. Report that folder and carry on without it.
        if (dirent.isDirectory()) {
          try {
            accessSync(p, fsConstants.R_OK | fsConstants.X_OK);
            readdirSync(p);
          } catch (error) {
            onError(relative(dataRoot, p), error);
            return true;
          }
        }
        return false;
      },
    })
    : [abs];
  const files = [];
  for (const p of paths) {
    try {
      const s = statSync(p);
      files.push({ rel: relative(dataRoot, p), size: s.size, mtimeMs: s.mtimeMs });
    } catch (error) {
      onError(relative(dataRoot, p), error);
    }
  }
  return files;
}

function sameContents(srcPath, destPath) {
  const src = openSync(srcPath, 'r');
  try {
    const dest = openSync(destPath, 'r');
    try {
      const left = Buffer.allocUnsafe(64 * 1024);
      const right = Buffer.allocUnsafe(left.length);
      while (true) {
        const size = readSync(src, left, 0, left.length, null);
        if (readSync(dest, right, 0, right.length, null) !== size) return false;
        if (size === 0) return true;
        if (!left.subarray(0, size).equals(right.subarray(0, size))) return false;
      }
    } finally {
      closeSync(dest);
    }
  } finally {
    closeSync(src);
  }
}

const unchanged = (src, srcPath, destPath) => {
  try {
    const d = lstatSync(destPath);
    // Drive and network volumes round mtimes, so compare contents when metadata matches.
    return d.isFile() && d.size === src.size && Math.abs(d.mtimeMs - src.mtimeMs) < 2000
      && sameContents(srcPath, destPath);
  } catch {
    return false;
  }
};

/**
 * Copy every backed-up file under `dataRoot` to `dest`. Throws only when the
 * destination folder cannot be created; every per-file problem lands in
 * `failed` and the run carries on. `found` counts the files discovered (copied
 * or not), so a run that found nothing is distinguishable from one that found
 * only unchanged files.
 *
 * With `includeClaudeMemory`, the files under `memoryDir` (default: this
 * checkout's Claude Code auto-memory) are copied to `dest/claude-memory/` by
 * the same rules. They are counted in `found` and again in `claudeMemory`, so a
 * caller can tell an empty data root from one that only had memory files. A
 * missing default folder is a warning; a missing `memoryDir` the caller named
 * (`memoryDirChosen`) is a failure.
 * @returns {{found: number, copied: number, unchanged: number, failed: {path: string, error: string}[], bytes: number, warnings: string[], claudeMemory?: number}}
 */
export function runBackup({ dataRoot, dest, dryRun = false, includeContacts = false, allowSyncedContacts = false, includeClaudeMemory = false, memoryDir = claudeMemoryDir(), memoryDirChosen = false }) {
  const syncedTo = syncProviderOf(dest);
  const include = { includeContacts, skipAgentSettings: Boolean(syncedTo) };
  const result = { found: 0, copied: 0, unchanged: 0, failed: [], bytes: 0, warnings: [] };
  const fail = (path, error) => result.failed.push({ path, error: error.message });
  // The exported API enforces this too, not only the CLI: a caller must not be
  // able to point a backup at a folder that overlaps what it reads.
  assertSafeDestination(dest, dataRoot);
  assertContactsNotSynced(dest, includeContacts, {}, allowSyncedContacts);
  if (includeContacts && allowSyncedContacts && syncedTo) {
    result.warnings.push(`the contact files are being copied into a ${syncedTo} folder (${dest}), which a sync client uploads.`);
  }
  if (includeClaudeMemory) assertMemoryApartFromDestination(dest, memoryDir);
  if (!dryRun) mkdirSync(dest, { recursive: true });
  // Copy one discovered file from `srcRoot` to `destRel` under the destination.
  const copyFile = (srcRoot, file, destRel) => {
    result.found++;
    const source = join(srcRoot, file.rel);
    const target = join(dest, destRel);
    // A symlinked folder inside the destination could point back at live files.
    if (hasSymlinkedParent(dest, destRel.split(sep).join('/'))) {
      fail(destRel, new Error('a folder in the backup destination is a symlink; not copying through it'));
      return;
    }
    if (unchanged(file, source, target)) { result.unchanged++; return; }
    if (dryRun) { result.copied++; result.bytes += file.size; return; }
    // Keep overlapping copies from renaming or cleaning up each other's file.
    const part = join(dirname(target), `.career-ops-${randomUUID()}.part`);
    try {
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(source, part);
      utimesSync(part, new Date(), new Date(file.mtimeMs));
      renameSyncWithRetry(part, target);
      result.copied++;
      result.bytes += file.size;
    } catch (error) {
      try { rmSync(part, { force: true }); } catch { /* best effort */ }
      fail(destRel, error);
    }
  };
  // With an external data root, fork-local files declared in the checkout's
  // config/local-paths.txt are not looked up there: say so instead of
  // reporting a clean run that silently left them out.
  if (resolve(dataRoot) !== resolve(CODE_ROOT) && existsSync(join(CODE_ROOT, LOCAL_PATHS_FILE))) {
    result.warnings.push(`${LOCAL_PATHS_FILE} in the checkout is not read when the data root is elsewhere; back up fork-local files it declares separately.`);
  }
  let skippedAgentFiles = 0;
  // The pack files are listed from templates.lock, and templates.lock is copied
  // with them. A reinstall in between would leave the copy half old and half new.
  // A reinstall changes the pack files under a lock file that names old and new, so
  // the lock is held from listing to the last copy: no install, replace or remove can
  // run meanwhile. A dry run writes nothing and takes none, and a data root with
  // no templates.lock takes none either, so a read-only one can still be copied.
  // This one read decides both: with no file here the run expects none at the end,
  // so a first install at any point after it fails the comparison below. One that
  // fails and takes its record away again is caught when templates.lock is copied:
  // the record is there before any pack file, and this run copies it before them.
  const hadLock = readLockText(dataRoot) !== null;
  let held = [];
  if (!dryRun && hadLock) {
    try {
      held = acquireTemplateLocks(dataRoot);
    } catch (error) {
      result.failed.push({ path: 'templates.lock', error: `${error.message}; nothing was copied` });
      return result;
    }
  }
  let entries;
  let lockAppeared = false;
  try {
    const lockBefore = hadLock ? readLockText(dataRoot) : null;
    entries = backupPaths(dataRoot, result.warnings, result.failed);
    for (const entry of entries) {
      // Count what a synced destination leaves out, from the effective backup
      // paths themselves (declared ones such as .claude/settings.local.json too),
      // so the warning below appears only when a settings file was really skipped.
      if (syncedTo && isAgentSetting(entry.toLowerCase())) {
        try {
          skippedAgentFiles += listEntry(dataRoot, entry, { include: { includeContacts }, onError: () => {} }).length;
        } catch { /* unreadable: nothing to count */ }
        continue;
      }
      let files;
      try {
        files = listEntry(dataRoot, entry, {
          include,
          onError: fail,
          onSkip: (p) => {
            // Pack files without their record would come back as folders no command owns.
            if (p === 'templates.lock') result.failed.push({ path: p, error: 'templates.lock is a symlink, so it was not copied; put the file itself there and run the backup again' });
            else result.warnings.push(`skipped ${p}: it is, or sits under, a symlink`);
          },
        });
      } catch (error) {
        fail(entry, error);
        continue;
      }
      if (!hadLock && entry === 'templates.lock' && files.length) lockAppeared = true;
      for (const file of files) copyFile(dataRoot, file, file.rel);
    }
    if (lockAppeared || readLockText(dataRoot) !== lockBefore) {
      result.failed.push({ path: 'templates.lock', error: 'templates.lock changed while the backup ran, so the copied lock and pack files may not match; run the backup again' });
    }
  } finally {
    releaseTemplateLocks(held);
  }
  if (includeClaudeMemory) {
    result.claudeMemory = 0;
    const label = (rel) => (rel ? join(CLAUDE_MEMORY_FOLDER, rel) : memoryDir);
    let files = [];
    // Only ENOENT/ENOTDIR mean "no memory folder"; any other error keeps its code and is a failure.
    let memoryState = 'present';
    try {
      if (!statSync(memoryDir).isDirectory()) memoryState = new Error('the Claude memory path is not a folder');
    } catch (error) {
      memoryState = error.code === 'ENOENT' || error.code === 'ENOTDIR' ? 'absent' : error;
    }
    // A fork can declare its own claude-memory path (config/local-paths.txt).
    // Its files were just copied to that folder, so the memory copy stays out of it.
    const taken = entries.map((e) => e.toLowerCase()).some((e) => e === CLAUDE_MEMORY_FOLDER || e.startsWith(`${CLAUDE_MEMORY_FOLDER}/`));
    if (taken) {
      fail(CLAUDE_MEMORY_FOLDER, new Error(`a backed-up path is named ${CLAUDE_MEMORY_FOLDER}, where the Claude memory copy goes; memory was not copied`));
    } else if (memoryState === 'absent') {
      if (memoryDirChosen) {
        fail(memoryDir, new Error('the Claude memory folder named with --claude-memory-dir does not exist'));
      } else {
        // A checkout Claude Code has written no memory for: not an error.
        result.warnings.push(`no Claude memory folder at ${memoryDir}; nothing copied for --include-claude-memory. If Claude Code keeps it elsewhere, pass --claude-memory-dir <dir>.`);
      }
    } else if (memoryState instanceof Error) {
      // Not "absent": a folder that cannot be read must not look like a clean run.
      fail(memoryDir, memoryState);
    } else {
      try {
        files = listEntry(memoryDir, '', {
          include,
          onError: (rel, error) => fail(label(rel), error),
          onSkip: () => result.warnings.push(`skipped ${memoryDir}: it is a symlink`),
        });
      } catch (error) {
        fail(memoryDir, error);
      }
    }
    for (const file of files) {
      result.claudeMemory++;
      copyFile(memoryDir, file, join(CLAUDE_MEMORY_FOLDER, file.rel));
    }
  }
  if (skippedAgentFiles > 0) {
    result.warnings.push(`${skippedAgentFiles} agent-tool settings file(s) (.claude/, opencode.json, plugins.local/) were not copied: the destination is in a ${syncedTo} folder and they can contain tokens. Back them up to a folder that is not synced.`);
  }
  if (!dryRun && result.found > 0) {
    try {
      writeManifestWithRetry(join(dest, MANIFEST_NAME), `${JSON.stringify({
        lastRun: new Date().toISOString(),
        found: result.found,
        copied: result.copied,
        unchanged: result.unchanged,
        failed: result.failed.length,
      }, null, 2)}\n`);
    } catch (error) {
      fail(MANIFEST_NAME, { message: `files were copied but the marker was not written: ${describeFsError(error)}` });
    }
  }
  return result;
}

// ── CLI ──────────────────────────────────────────────────────────────────

const KNOWN_FLAGS = ['--dest', '--provider', '--account', '--folder', '--include-contacts', '--allow-synced-contacts', '--include-claude-memory', '--claude-memory-dir', '--dry-run', '--json', '--quiet', '--help', '-h'];
const VALUE_FLAGS = ['--dest', '--provider', '--account', '--folder', '--claude-memory-dir'];

const USAGE = `Usage:
  node backup.mjs --dest <dir>             # back up to exactly this folder
  node backup.mjs --provider google-drive  # <drive>/Backups/career-ops; also dropbox | onedrive | icloud
  node backup.mjs --provider <name> --account <text>   # pick one drive when several are signed in
  node backup.mjs --provider <name> --folder <relative/path>   # folder under the drive (default Backups/career-ops)
  node backup.mjs ... --include-contacts # also copy Connections.csv, contacts.tsv, reply-candidates.json, data/references.md (including consent records), output/contacts.vcf and any other .vcf (other people's contact details); not with --provider or a --dest inside a recognized sync folder unless --allow-synced-contacts is also given (a synced folder moved from its default location is not detected, so verify yourself that the destination is not synced)
  node backup.mjs ... --include-contacts --allow-synced-contacts # say the contact files may be uploaded by a sync client; the run still warns
  node backup.mjs ... --include-claude-memory # also copy Claude Code's auto-memory for this checkout (~/.claude/projects/<checkout>/memory/) into claude-memory/
  node backup.mjs ... --claude-memory-dir <dir> # the same, from a memory folder you name (when Claude Code keeps it elsewhere)
  node backup.mjs ... --dry-run            # show what would be copied, copy nothing
  node backup.mjs ... --json | --quiet     # machine-readable result | errors only
  CAREER_OPS_BACKUP_DIR=<dir>              # same as --dest
Nothing is chosen for you: pass --dest, set CAREER_OPS_BACKUP_DIR, or name a drive with --provider.`;

function main(args) {
  // Exit 1 means "a file failed", so a mistyped command is 2.
  validateFlags(args, KNOWN_FLAGS, USAGE, { valueFlags: VALUE_FLAGS, requireOperand: true, usageExitCode: 2 });
  const json = args.includes('--json');
  const quiet = args.includes('--quiet');
  const dryRun = args.includes('--dry-run');
  const includeContacts = args.includes('--include-contacts');
  const allowSyncedContacts = args.includes('--allow-synced-contacts');
  const refuse = (message) => {
    if (json) console.log(JSON.stringify({ ok: false, error: message }));
    else console.error(`backup: ${message}`);
    return 2;
  };
  // A blank operand must not quietly turn the memory copy off.
  const chosenMemoryDir = (flagValue(args, '--claude-memory-dir') ?? '').trim();
  if (hasFlag(args, '--claude-memory-dir') && !chosenMemoryDir) {
    return refuse('--claude-memory-dir needs a folder, not an empty value.');
  }
  const includeClaudeMemory = args.includes('--include-claude-memory') || Boolean(chosenMemoryDir);
  const memoryDir = chosenMemoryDir ? resolve(chosenMemoryDir) : claudeMemoryDir();

  if (allowSyncedContacts && !includeContacts) {
    return refuse('--allow-synced-contacts only applies together with --include-contacts.');
  }
  // The export holds other people's contact details and a provider folder is
  // uploaded by a sync client, so the two flags only combine when the caller
  // says so with --allow-synced-contacts.
  if (includeContacts && !allowSyncedContacts && flagValue(args, '--provider')) {
    return refuse('--include-contacts cannot be combined with --provider (the contact files would be uploaded by the sync client). Add --allow-synced-contacts to say they may be uploaded, or use --dest with a folder you control.');
  }

  let dataRoot;
  let target;
  try {
    dataRoot = getCareerOpsRoot();
    target = resolveDestination({
      dest: flagValue(args, '--dest'),
      provider: flagValue(args, '--provider'),
      account: flagValue(args, '--account'),
      folder: flagValue(args, '--folder'),
    });
    assertSafeDestination(target.dest, dataRoot);
    assertContactsNotSynced(target.dest, includeContacts, {}, allowSyncedContacts);
    if (includeClaudeMemory) assertMemoryApartFromDestination(target.dest, memoryDir);
    // A provider destination only needs its drive to be there: runBackup creates
    // Backups/career-ops under it. --dest and CAREER_OPS_BACKUP_DIR need their parent.
    const mustExist = target.base ?? dirname(target.dest);
    if (!existsSync(mustExist)) {
      throw new Error(`${mustExist} does not exist (is the drive mounted?). Nothing was created.`);
    }
  } catch (error) {
    return refuse(error.message);
  }

  let result;
  try {
    result = runBackup({ dataRoot, dest: target.dest, dryRun, includeContacts, allowSyncedContacts, includeClaudeMemory, memoryDir, memoryDirChosen: Boolean(chosenMemoryDir) });
  } catch (error) {
    return refuse(`cannot write to ${target.dest}: ${error.message}`);
  }
  // Memory files sit outside the data root: they must not hide an empty one.
  const empty = result.found - (result.claudeMemory ?? 0) === 0;
  const ok = result.failed.length === 0 && !empty;
  if (json) {
    console.log(JSON.stringify({ ok, dryRun, dest: target.dest, via: target.source, ...result }));
  } else {
    for (const w of result.warnings) console.error(`backup: ${w}`);
    for (const f of result.failed) console.error(`backup: failed ${f.path}: ${f.error}`);
    if (empty) {
      console.error(`backup: found nothing to back up under ${dataRoot}. Is CAREER_OPS_ROOT (or the data root) the right folder?`);
    } else if (!quiet) {
      const mb = (result.bytes / 1048576).toFixed(1);
      console.log(`${dryRun ? 'Would copy' : 'Copied'} ${result.copied} file(s) (${mb} MB), ${result.unchanged} unchanged -> ${target.dest} [${target.source}]`);
    }
  }
  return ok ? 0 : 1;
}

if (isMainModule(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
