#!/usr/bin/env node

/**
 * updater-migration-tests.mjs — source-level safety checks for update-system.
 *
 * Protects cross-version migrations where an older installed updater must fetch
 * newly introduced system paths without touching user data.
 */

import { readFileSync, existsSync, rmSync, realpathSync } from 'fs';
import { execFileSync, spawnSync } from 'child_process';
import { dirname, join, sep } from 'path';
import {
  MANIFEST_USER_PATH_OVERLAPS,
  createReexecMarker,
  consumeReexecMarker,
  isSafeManifestPath,
} from './update-system.mjs';

let passed = 0;
let failed = 0;

function pass(message) {
  console.log(`PASS ${message}`);
  passed++;
}

function fail(message) {
  console.error(`FAIL ${message}`);
  failed++;
}

function applyFailure(result) {
  const stderr = String(result?.stderr ?? '').trim().replace(/\s+/g, ' ');
  return `status=${String(result?.status)}${stderr ? ` stderr=${stderr.slice(0, 240)}` : ''}`;
}

let source = '';
try {
  source = readFileSync('update-system.mjs', 'utf-8');
  pass('update-system.mjs is readable');
} catch (error) {
  fail(`update-system.mjs is readable: ${error.message}`);
  process.exit(1);
}

// test-all runs this suite from a throwaway copy nested inside the real
// checkout. Give that copy its own tiny repository so update-system's
// production guard can distinguish a valid fixture from an install whose git
// operations would escape into an enclosing repository.
//
// That repository is scaffolding for this suite alone, so it is removed again
// on exit. test-all runs every smoke script from the SAME shared copy, and a
// `.git` left behind makes that copy a checkout of its own for every script
// after this one: `update-system.mjs check` then passes its nested-install
// guard and fetches upstream main into the empty fixture repository - a full
// clone over the network inside the smoke matrix, killed at the shared 30s
// budget on any connection slow enough (`exit null, signal SIGTERM`).
//
// Removal is keyed on whether `.git` existed BEFORE this script ran, never on
// the toplevel comparison below: a cleanup keyed on a path comparison could
// delete a real repository the day that comparison is wrong again. A `.git`
// this script did not create is never touched, a linked worktree's `.git` file
// included. The handler is registered before `git init` so a setup that fails
// halfway still leaves the copy as it found it.

// Two spellings of one directory must compare equal (#3732). git prints the
// toplevel with forward slashes and Node's process.cwd() uses backslashes on
// Windows, so a plain string comparison never matched there and a standalone
// run from the checkout root took the init branch inside the real repository,
// overwriting its repo-local identity. Both paths exist, so resolve each to
// its canonical on-disk form before comparing.
function sameDirectory(a, b) {
  return realpathSync.native(a) === realpathSync.native(b);
}

{
  const cwd = process.cwd();
  const spellings = [
    ['forward slashes, as git prints a Windows toplevel', cwd.split(sep).join('/')],
    ['a trailing separator', cwd + sep],
  ];
  for (const [label, spelling] of spellings) {
    if (sameDirectory(spelling, cwd)) pass(`toplevel guard matches the cwd spelled with ${label} (#3732)`);
    else fail(`toplevel guard matches the cwd spelled with ${label} (#3732)`);
  }
  // A checkout at a filesystem root is its own parent, so there is nothing
  // distinct to compare against there.
  const parent = dirname(cwd);
  if (parent !== cwd) {
    if (!sameDirectory(parent, cwd)) pass('toplevel guard still tells the parent directory apart');
    else fail('toplevel guard still tells the parent directory apart');
  }
}

try {
  const cwd = process.cwd();
  const toplevel = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8' }).trim();
  if (!sameDirectory(toplevel, cwd)) {
    const fixtureGitDir = join(cwd, '.git');
    if (!existsSync(fixtureGitDir)) {
      process.on('exit', () => {
        try {
          rmSync(fixtureGitDir, { recursive: true, force: true });
        } catch (error) {
          console.error(`FAIL migration fixture cleanup: ${error.message}`);
          process.exitCode = 1;
        }
      });
    }
    execFileSync('git', ['init', '-q'], { cwd });
    execFileSync('git', ['config', 'user.email', 'tests@example.invalid'], { cwd });
    execFileSync('git', ['config', 'user.name', 'career-ops tests'], { cwd });
    execFileSync('git', ['add', 'update-system.mjs', 'updater-migration-tests.mjs', 'AGENTS.md'], { cwd });
    execFileSync('git', ['commit', '-qm', 'test fixture'], { cwd });
  }
} catch (error) {
  fail(`migration fixture git setup: ${error.message}`);
}

// The system list moved to lib/update-manifest.mjs (#5554); the user and
// bootstrap lists are still in update-system.mjs.
let manifestSource = '';
try {
  manifestSource = readFileSync('lib/update-manifest.mjs', 'utf-8');
  pass('lib/update-manifest.mjs is readable');
} catch (error) {
  fail(`lib/update-manifest.mjs is readable: ${error.message}`);
}

function extractArray(name, from = source) {
  const match = from.match(new RegExp(`const\\s+${name}\\s*=\\s*\\[([\\s\\S]*?)\\];`));
  if (!match) {
    fail(`${name} array exists`);
    return [];
  }
  pass(`${name} array exists`);
  return Array.from(match[1].matchAll(/['"]([^'"]+)['"]/g), (entry) => entry[1]);
}

const systemPaths = extractArray('SYSTEM_PATHS', manifestSource);
const userPaths = extractArray('USER_PATHS');
const bootstrapPaths = extractArray('BOOTSTRAP_PATHS');

if (/const updateConfirmed = process\.argv\.includes\('--confirm'\)[\s\S]{0,160}isReexec/.test(source) &&
    /Installation requires explicit confirmation/.test(source) &&
    /'apply',\s*'--confirm'/.test(source) &&
    /CAREER_OPS_UPDATE_REEXEC_MARKER/.test(source) &&
    /function isLegacyReexec/.test(source)) {
  pass('apply requires explicit confirmation and carries it through authenticated and legacy self-reexec');
} else {
  fail('apply does not require explicit confirmation or propagate it safely through self-reexec');
}

function runApplyWithEnv(env, args = ['apply']) {
  // The migration suite runs from a throwaway copy, which may inherit a stale
  // lock from another fixture or an interrupted prior run. Each initial
  // invocation must start from the same lock-free state so the assertions
  // below test the child, not test-order residue.
  rmSync('.update-lock', { force: true, recursive: true });
  return spawnSync(process.execPath, ['update-system.mjs', ...args], {
    cwd: process.cwd(),
    encoding: 'utf8',
    env: {
      ...process.env,
      CAREER_OPS_UPDATE_CONFIRM: '',
      CAREER_OPS_UPDATE_FORCE: '',
      CAREER_OPS_UPDATE_REEXEC: '',
      CAREER_OPS_UPDATE_BACKUP_BRANCH: '',
      CAREER_OPS_UPDATE_REEXEC_MARKER: '',
      CAREER_OPS_UPDATE_REEXEC_TOKEN: '',
      ...env,
    },
  });
}

const envOnlyConfirmation = runApplyWithEnv({
  CAREER_OPS_UPDATE_CONFIRM: '1',
  CAREER_OPS_UPDATE_REEXEC: '',
});
if (envOnlyConfirmation.status !== 0 &&
    /Installation requires explicit confirmation/.test(envOnlyConfirmation.stderr)) {
  pass('environment-only confirmation cannot authorize initial apply');
} else {
  fail(`environment-only confirmation can authorize initial apply (${applyFailure(envOnlyConfirmation)})`);
}

const envOnlyForce = runApplyWithEnv({
  CAREER_OPS_UPDATE_FORCE: '1',
  CAREER_OPS_UPDATE_REEXEC: '',
});
if (envOnlyForce.status !== 0 &&
    /Installation requires explicit confirmation/.test(envOnlyForce.stderr)) {
  pass('environment-only force cannot authorize initial apply');
} else {
  fail(`environment-only force can authorize initial apply (${applyFailure(envOnlyForce)})`);
}

const forceWithoutConfirmation = runApplyWithEnv({}, ['apply', '--force']);
if (forceWithoutConfirmation.status !== 0 &&
    /Installation requires explicit confirmation/.test(forceWithoutConfirmation.stderr)) {
  pass('force without confirmation cannot authorize initial apply');
} else {
  fail(`force without confirmation can authorize initial apply (${applyFailure(forceWithoutConfirmation)})`);
}

const forgedReexec = runApplyWithEnv({
  CAREER_OPS_UPDATE_REEXEC_MARKER: '/tmp/career-ops-reexec-forged/marker',
  CAREER_OPS_UPDATE_REEXEC_TOKEN: 'forged',
  CAREER_OPS_UPDATE_CONFIRM: '1',
});
if (forgedReexec.status !== 0 &&
    /Installation requires explicit confirmation/.test(forgedReexec.stderr)) {
  pass('forged reexec marker cannot authorize initial apply');
} else {
  fail(`forged reexec marker can authorize initial apply (${applyFailure(forgedReexec)})`);
}

const legacyBranch = `backup-pre-update-99.99.99-${new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')}`;
const createdLegacyBranch = spawnSync('git', ['branch', legacyBranch, 'HEAD'], { encoding: 'utf8' });
const forgedLegacyReexec = runApplyWithEnv({
  CAREER_OPS_UPDATE_REEXEC: '1',
  CAREER_OPS_UPDATE_BACKUP_BRANCH: legacyBranch,
  CAREER_OPS_UPDATE_CONFIRM: '1',
});
if (createdLegacyBranch.status !== 0) {
  fail(`could not create the matching backup branch fixture: ${createdLegacyBranch.stderr}`);
} else if (forgedLegacyReexec.status !== 0 &&
    /Installation requires explicit confirmation/.test(forgedLegacyReexec.stderr)) {
  pass('legacy reexec with a matching backup branch still needs an active parent lock');
} else {
  fail(`legacy reexec with a matching backup branch can authorize initial apply without an active parent lock (${applyFailure(forgedLegacyReexec)})`);
}
if (createdLegacyBranch.status === 0) {
  spawnSync('git', ['branch', '-D', legacyBranch], { encoding: 'utf8' });
}

const marker = createReexecMarker();
const previousMarkerPath = process.env.CAREER_OPS_UPDATE_REEXEC_MARKER;
const previousMarkerToken = process.env.CAREER_OPS_UPDATE_REEXEC_TOKEN;
try {
  process.env.CAREER_OPS_UPDATE_REEXEC_MARKER = marker.path;
  process.env.CAREER_OPS_UPDATE_REEXEC_TOKEN = marker.token;
  const firstConsume = consumeReexecMarker();
  const secondConsume = consumeReexecMarker();
  if (firstConsume && !secondConsume && !existsSync(marker.path)) {
    pass('created reexec marker authorizes exactly once');
  } else {
    fail('created reexec marker does not authorize exactly once');
  }
} finally {
  if (previousMarkerPath === undefined) delete process.env.CAREER_OPS_UPDATE_REEXEC_MARKER;
  else process.env.CAREER_OPS_UPDATE_REEXEC_MARKER = previousMarkerPath;
  if (previousMarkerToken === undefined) delete process.env.CAREER_OPS_UPDATE_REEXEC_TOKEN;
  else process.env.CAREER_OPS_UPDATE_REEXEC_TOKEN = previousMarkerToken;
  rmSync(dirname(marker.path), { recursive: true, force: true });
}

// Every concrete (non-directory) manifest entry (SYSTEM_PATHS or
// BOOTSTRAP_PATHS) must exist in the working tree. A path deleted upstream
// but left in the manifest survives as a permanent `error: pathspec ...` in
// every user's upgrade output (#2002). Directory entries (trailing '/') are
// exempt: git checkout of a directory pathspec tolerates content drift
// inside it. Add an entry to ALLOWED_MISSING_ENTRIES only with a comment
// justifying why it may legitimately be absent.
const ALLOWED_MISSING_ENTRIES = new Set([
  // Retired by #3765, which moved these four suites into tests/. They are kept
  // in SYSTEM_PATHS deliberately so `staleSystemFiles` can still prune an
  // upgrading install's leftover copies (see the "Retired paths" block in
  // update-system.mjs); a retired path is only useful to the prune while it is
  // still listed, and by definition it is no longer on disk here.
  'agent-inbox-tests.mjs',
  'followup-seed-tests.mjs',
  'paste-reply-tests.mjs',
  'set-status-tests.mjs',
  // Kept in SYSTEM_PATHS for one release so staleSystemFiles() prunes each
  // retired suite during upgrades after it moved into tests/.
  'lib/context-budget.test.mjs',
  // Same reason: moved to tests/contact-extract.test.mjs, kept listed so the
  // prune still reaches an upgrading install's leftover copy.
  'contact-extract-tests.mjs',
  'tracker-columns-tests.mjs', // → tests/tracker-columns.test.mjs (#4758)
  // Same reason: moved to tests/tracker-writer-lock.test.mjs (#4759).
  'tracker-writer-lock-tests.mjs',
]);
for (const [listName, entries] of [['SYSTEM_PATHS', systemPaths], ['BOOTSTRAP_PATHS', bootstrapPaths]]) {
  for (const entry of entries) {
    if (entry.endsWith('/')) continue;
    if (ALLOWED_MISSING_ENTRIES.has(entry)) continue;
    if (existsSync(entry)) {
      pass(`${listName} entry exists on disk: ${entry}`);
    } else {
      fail(`${listName} entry missing from tree (stale manifest entry, #2002): ${entry}`);
    }
  }
}

const requiredSystemPaths = [
  'modes/email.md',
  'modes/followup.md',
  'modes/interview.md',
  'modes/interview-prep.md',
  'modes/patterns.md',
  'modes/update.md',
  'modes/ar/',
  'modes/hi/',
  'modes/tr/',
  'modes/ua/',
  'batch/README.md',
  'examples/',
  'config/profile.example.yml',
  '.env.example',
  '.claude-plugin/',
  '.qwen/',
  '.antigravitycli/skills/',
  '.grok/skills/',
  'updater-migration-tests.mjs',
  'README.ar.md',
  'README.de.md',
  'README.hi.md',
  'README.ja.md',
  'README.ua.md',
  'CHANGELOG.md',
  'CODE_OF_CONDUCT.md',
  'GOVERNANCE.md',
  'SECURITY.md',
  'SUPPORT.md',
  'TRADEMARK.md',
];

const requiredBootstrapPaths = [
  '.agents/',
  '.opencode/skills/',
  '.antigravitycli/skills/',
  '.grok/skills/',
  'providers/',
  'liveness-browser.mjs',
  'role-matcher.mjs',
  'tracker-utils.mjs',
  'tracker-parse.mjs',
  'updater-migration-tests.mjs',
];

for (const path of requiredSystemPaths) {
  if (systemPaths.includes(path)) pass(`SYSTEM_PATHS covers ${path}`);
  else fail(`SYSTEM_PATHS missing ${path}`);
}

for (const path of requiredBootstrapPaths) {
  if (bootstrapPaths.includes(path)) pass(`BOOTSTRAP_PATHS covers ${path}`);
  else fail(`BOOTSTRAP_PATHS missing ${path}`);
}

const twoPassManifestChecks = [
  {
    name: 'apply has a re-exec guard',
    pattern: /CAREER_OPS_UPDATE_REEXEC/,
  },
  {
    // #3052's own mechanism: bare `main` lets git auto-follow a tag into
    // FETCH_HEAD. Naming the full ref (refs/heads/main, or refs/tags/<release>
    // on the default channel) and disabling tag-following is what makes the
    // fetch produce the requested ref and nothing else.
    name: 'apply fetches the requested ref by explicit refspec with tag-following off (#3052)',
    pattern: /const targetRefspec = refspecForTarget\(targetRef\);[\s\S]{0,2000}?git\('fetch',\s*'--no-tags',\s*CANONICAL_REPO,\s*targetRefspec\)/,
  },
  {
    // The authoritative SHA must be read BEFORE the fetch: read after, a push
    // landing in between makes the legitimate new tip look like a stale target.
    name: 'apply reads the authoritative SHA before fetching (#3052)',
    pattern: /const authoritativeCommit = inheritedTarget \? '' : await upstreamRefCommit\(targetRefspec\);[\s\S]{0,900}?git\('fetch',\s*'--no-tags'/,
  },
  {
    // #3052: FETCH_HEAD is a pseudo-ref, re-resolved on every read. apply() read
    // it a dozen times, so nothing tied those reads to one tree. Resolve once.
    // `const`, and no try/catch around it: a child that cannot resolve its
    // parent's SHA must abort, not silently re-pin its own FETCH_HEAD while
    // running bootstrap files the parent checked out from the parent's target.
    name: 'apply pins the fetched target to an immutable SHA, with no fallback (#3052)',
    pattern: /const targetCommit = inheritedTarget\s*\n?\s*\? pinInheritedTarget\(inheritedTarget\)\s*\n?\s*: pinRefToCommit\('FETCH_HEAD'\);/,
  },
  {
    // Verifying the version direction is not verifying the target's identity:
    // a rogue tree shipping a high VERSION passes the downgrade guard. apply()
    // must consume the authoritative SHA check() has always resolved.
    name: 'apply cross-checks the pinned target against the requested upstream ref (#3052)',
    pattern: /const identity = targetIdentityRefusal\(targetCommit,\s*authoritativeCommit,\s*targetRefspec\);\s*\n\s*if \(identity\) throw new Error\(/,
  },
  {
    // #3052: compareVersions() was only ever called from check(), which decides
    // whether to NOTIFY. apply() installed whatever the fetch produced.
    //
    // The call SHAPE is pinned, not just the call: `versionAtRef('HEAD')` would
    // compare the installed tree with itself, always return null, and otherwise
    // survive every test in this repo. The guard is only a guard when it reads
    // the same pinned commit the checkout will install from.
    name: 'apply refuses a target older than the installed version (#3052)',
    pattern: /const targetVersion = versionAtRef\(targetCommit\);\s*\n\s*const refusal = downgradeRefusal\(local, targetVersion\);\s*\n\s*if \(refusal\) \{\s*\n\s*throw new Error\(/,
  },
  {
    // A guard whose refusal is unreachable is not a guard. Pin the throw.
    name: 'a refused target aborts apply instead of being logged (#3052)',
    pattern: /if \(refusal\) \{\s*\n\s*throw new Error\(refusalMessage\(targetCommit, refusal, isReexec\)\);\s*\n\s*\}/,
  },
  {
    // #3052's reported symptom is the banner: `v1.26.0 -> v1.26.0`. Re-reading
    // VERSION off disk reports the target only when the checkout reached
    // VERSION; a locally-edited VERSION is preserved and keeps the old value.
    name: 'the completion banner reports the verified target version (#3052)',
    pattern: /const remote = targetVersion;/,
  },
  {
    name: 'apply resolves the re-exec checkout closure from the pinned target (#1245, #3052)',
    pattern: /resolveReexecCheckout\(targetCommit,\s*'update-system\.mjs'\)/,
  },
  {
    name: 'apply checks out the resolved re-exec files literally from the pinned target (#1245, #3052)',
    pattern: /git\('--literal-pathspecs',\s*'checkout',\s*targetCommit,\s*'--',\s*\.\.\.reexecFiles\)/,
  },
  {
    name: 'apply validates the canonical form of the self-bootstrap import closure',
    pattern: /const reexecFiles = assertCanonicalManifestPaths\([\s\S]{0,240}?resolveReexecCheckout\(targetCommit,\s*'update-system\.mjs'\)[\s\S]{0,240}?'Target updater import closure'/,
  },
  {
    name: 'apply gives the self-bootstrap import closure the same user-layer decision as the manifest',
    pattern: /const \{ refused: refusedReexecFiles \} = rejectUserLayerPaths\(\s*reexecFiles,\s*manifestUserPaths,\s*manifestProbes\(/,
  },
  {
    name: 'apply rejects self-bootstrap files outside the validated merged manifest',
    pattern: /uncoveredReexecFiles = reexecFiles\.filter\([\s\S]{0,200}?pathMatchesManifest\(file, path\)[\s\S]{0,240}?uncoveredReexecFiles\.length > 0/,
  },
  {
    name: 're-exec fallback still covers the skill-entrypoints import (#1245)',
    pattern: /REEXEC_FALLBACK_FILES\s*=\s*\[[^\]]*'scaffolder\/bin\/skill-entrypoints\.mjs'/,
  },
  {
    name: 'apply re-execs through the current Node binary',
    pattern: /execFileSync\(process\.execPath,\s*\[[\s\S]*?'update-system\.mjs',\s*'apply',\s*'--confirm'/,
  },
  {
    name: 'apply carries the original backup branch across re-exec',
    pattern: /CAREER_OPS_UPDATE_BACKUP_BRANCH:\s*backupBranch/,
  },
  {
    name: 'authenticated re-exec consumes the inherited backup branch instead of generating another',
    pattern: /const inheritedBackupBranch = process\.env\.CAREER_OPS_UPDATE_BACKUP_BRANCH[^;]*;[\s\S]{0,160}?const backupBranch = isReexec \? inheritedBackupBranch : updateBackupBranchName\(local\)/,
  },
  {
    name: 'apply reads the target updater manifest from the pinned target (#3052)',
    pattern: /git\('show',\s*`\$\{targetCommit\}:update-system\.mjs`\)/,
  },
  {
    name: 'apply reads SYSTEM_PATHS from the pinned target, module first (#5554)',
    pattern: /manifestSystemPathsAt\(targetCommit\)/,
  },
  {
    name: 'apply merges local and target system manifests',
    pattern: /mergePathLists\(SYSTEM_PATHS,\s*remoteSystemPaths[\s\S]*?\)/,
  },
  {
    // The guard must wrap the MERGED manifest. apply() self-bootstraps into the
    // fetched updater before this runs, so the local SYSTEM_PATHS constant is
    // upstream's list too — a regression that filters only remoteSystemPaths
    // reads as protection while the same entry walks in through the other half.
    name: 'apply filters the MERGED manifest against the user layer, not just the fetched half',
    pattern: /rejectUserLayerPaths\(\s*mergePathLists\(SYSTEM_PATHS,\s*remoteSystemPaths,\s*BOOTSTRAP_PATHS\),/,
  },
  {
    // The unit suite drives the rule with a synthetic user-path list and synthetic
    // probes, so THIS is the only assertion tying the guard to the real sources.
    // Weakening it to a shape-only match would let the rule keep passing while
    // apply() fed it something other than the user layer and the real checkout.
    name: 'the guard reads the real user layer, not a local stand-in',
    pattern: /rejectUserLayerPaths\([\s\S]{0,200}?effectiveUserPaths\(\)/,
  },
  {
    // The probes must be built by manifestProbes() from real git output, INSIDE
    // the rejectUserLayerPaths() call. A source pattern cannot tell
    // `trackedFiles.has(path)` from `() => true`, so what the probes DO is
    // verified behaviourally in tests/updater-remote-manifest-user-paths.test.mjs
    // against the factory's own exports; this only has to pin that apply() feeds
    // it `ls-files -z` and `ls-tree -z` rather than something of its own.
    name: 'the guard is handed probes built by manifestProbes from real git output',
    pattern: /rejectUserLayerPaths\([\s\S]{0,300}?manifestProbes\(\{\s*trackedOutput:\s*git\('ls-files',\s*'-z'\),\s*upstreamOutput:\s*git\('ls-tree',\s*'-r',\s*'--name-only',\s*'-z',\s*targetCommit\),\s*\}\),/,
  },
  {
    name: 'configured template variants are listed from the pinned target',
    pattern: /configuredVariantRemoteFiles = git\('ls-tree',\s*'-r',\s*'--name-only',\s*targetCommit,\s*'--',\s*'templates'\)/,
  },
  {
    name: 'configured template variant contents are read from the pinned target',
    pattern: /readRemoteContent:\s*\(file\) => gitShowRaw\(\x60\$\{targetCommit\}:\$\{file\}\x60\)/,
  },
  {
    // A refused entry was never checked out, so verifying it would report a gap
    // this run created on purpose, exit 1, and advise a re-run that refuses the
    // same entry and fails identically — a manifest mistake turned into a
    // permanently dead updater, which is the opposite of refusing loudly without
    // aborting. Subtracting the refused set is what keeps that contract.
    name: 'the completeness check skips entries the guard refused',
    pattern: /missingFromTargetManifest\(\s*remoteSystemPaths\.filter\(\(path\) => !refusedSet\.has\(path\)\),\s*targetCommit,?\s*\)/,
  },
  {
    name: 'apply checks out the merged manifest instead of only the local manifest',
    pattern: /for\s*\(const path of updatePaths\)/,
  },
  {
    name: 'revertPaths uses git checkout HEAD (not just --) to reset index+worktree (#915)',
    pattern: /\b(?:git|runGit)\('checkout',\s*'HEAD',\s*'--'/,
  },
  {
    // A collision refusal is a verdict about the manifest, not a batch
    // failure: the per-path loop would write the entries listed before the
    // colliding one and then refuse the same path, and its restore would
    // reset those writes — including a pre-update edit whose content already
    // matched the target, which preserving never flagged.
    name: 'a batched collision refusal rethrows instead of falling through to the per-path loop',
    pattern: /\} catch \(err\) \{[\s\S]{0,500}?startsWith\('Cannot check out '\)\) throw err;/,
  },
  {
    // A pre-update edit whose content already matched the target is not
    // preserved (it does not differ from upstream), so it can sit in
    // `written`; resetting it to HEAD would destroy an edit the checkout
    // left byte-identical.
    name: 'the failed-checkout restore excludes pre-update-dirty paths, not just preserved ones',
    pattern: /restoreExclusions = mergePathLists\(preservedPaths, \[\.\.\.initialStatusPaths\]\)/,
  },
  {
    name: 'the user-violation abort restores with the same pre-update-dirty exclusions',
    pattern: /revertPaths\(\[\.\.\.updated\], initialStatusPaths, \{ exclude: restoreExclusions \}\)/,
  },
  {
    // Genuine updater-file edits come back via restoreBootstrapBackups(); an
    // equal-content edit has no .bak, so the HEAD reset must skip pre-dirty
    // updater files too.
    name: 'the self-reexec restore skips pre-update-dirty updater files',
    pattern: /restoreAfterFailedUpdate\(checkedOutForReexec, initialStatusPaths, \{ what: 'updater file\(s\) loaded to run the new version', exclude: \[\.\.\.initialStatusPaths\] \}\)/,
  },
  {
    name: 'apply commit is scoped to expanded update files, not directories (#3504)',
    // Through commitPathspecs, which keeps the list off argv (#5103), with
    // literal pathspecs so a bracketed filename is never read as a glob at
    // commit time, matching staging and rollback. The message names overlays
    // merged in this update (#4326).
    pattern: /commitPathspecs\(updateCommitMessage\(remote,[^\n]{0,80}?\),\s*expandedPathsToStage,\s*\{\s*literal:\s*true\s*\}\)/,
  },
  {
    name: 'rollback expands backup and target manifests to safe concrete tree files',
    pattern: /const backupFiles = manifestTreeFiles\(restoreCandidates, latest,[\s\S]{0,1400}?targetFiles = manifestTreeFiles\(safeTargetPaths, targetRef/,
  },
  {
    name: 'rollback restores and stages only concrete backup files',
    pattern: /if \(restored\.length > 0\) addPaths\(restored\)/,
  },
  {
    name: 'rollback commit is scoped to concrete restore/removal files under literal pathspecs (#3504)',
    // An index commit only when nothing unrelated is staged; otherwise scoped
    // to the staged rollback paths, read from a file. Never a path list on argv.
    pattern: /const scoped = stagedPathsOutside\(concreteRollbackPaths\)\.length > 0;[\s\S]{0,40}if \(!scoped\)\s*\{\s*git\('commit',\s*'-m',\s*message\);\s*\}\s*else\s*\{\s*commitPathspecs\(message,\s*stagedRollbackPaths,\s*\{\s*literal:\s*true\s*\}\)/,
  },
  {
    name: 'apply captures uncommitted work via git stash create before branching (#915)',
    pattern: /git\('stash',\s*'create'\)/,
  },
  {
    // A client whose manifest predates the target checks out only its own
    // paths, so everything added upstream since is silently absent and apply
    // still printed "Update complete" (#1998).
    name: 'apply verifies the target manifest materialized before claiming success (#1998)',
    // The TARGET manifest is what must be verified — verifying the local one
    // would re-introduce #1998, since a client whose manifest predates the
    // target's is exactly the case this check exists for. Which entries are
    // subtracted before the comparison is pinned separately below; the tree it
    // is compared against must be the pinned target, not FETCH_HEAD.
    pattern: /missingFromTargetManifest\(\s*remoteSystemPaths[\s\S]{0,160}?,\s*targetCommit,?\s*\)/,
  },
  {
    name: 'an incomplete apply exits non-zero instead of reporting success (#1998)',
    pattern: /Update incomplete[\s\S]{0,600}?process\.exit\(1\)/,
  },
  {
    // execFileSync inherits stderr, so an expected per-path skip printed git's
    // raw pathspec error right before the success banner (#1998). The spread is
    // the fallback's literal expansion specs (#3825 review); the property this
    // pins is the runner (gitQuiet, not git) and the ref, not the arity.
    name: 'per-path checkout pipes stderr so expected skips stay quiet (#1998)',
    pattern: /fallbackCheckoutBatched\(\s*fallbackSpecs,\s*targetCommit\s*\)/,
  },
  {
    // #2337: a system file this install edited must be listed and backed up
    // before the checkout, not overwritten in silence.
    name: 'locally edited system files are detected before checkout (#2337)',
    // Merged overlays leave the list; unmergeable ones join it (#4326).
    pattern: /const atRisk = mergePathLists\(\s*locallyModifiedSystemFiles\(updatePaths, targetCommit\)/,
  },
  {
    name: 'the local copy is saved as .bak before any overwrite (#2337)',
    // backupSystemFiles owns the byte copy for both the normal update and the
    // earlier self-bootstrap overwrite (#3207); pin the normal call site here.
    pattern: /backupSystemFiles\(atRisk\)/,
  },
  // "Overwriting a locally edited system file requires --force" (#2337) is not
  // pinned here. A regex over the source matched the inverted branch just as
  // well; `upgrade-tests.mjs --local-edit` runs a real apply, with and without
  // --force, against a committed local edit, and `--local-edit-canary` proves
  // that leg goes red on the inverted branch (#5759).
  {
    // Excluded paths must stay out of the scoped commit too, or the
    // "auto-update" commit records the very edit the user kept (#2337).
    name: 'preserved paths are excluded from the update commit (#2337)',
    pattern: /pathsToStage = \[\.\.\.updated, \.\.\.preserveSpecs\]/,
  },
  {
    name: 'skipped upstream-absent paths are summarized explicitly (#1998)',
    pattern: /Skipped \$\{skippedPaths\.length\} path\(s\) absent upstream/,
  },
  {
    // existsSync on a pre-existing directory (docs/) would call it materialized
    // even when the target added files under it — the verification must recurse
    // into directory entries against the target tree (#1998 CodeRabbit review).
    name: 'manifest verification recurses into directory entries via ls-tree (#1998)',
    pattern: /ls-tree', '-r', '--name-only', targetRef[\s\S]{0,400}?treeFiles\.some\(f => !existsSync/,
  },
  {
    // A checkout failure is an expected skip only when `probeAbsentUpstream`
    // returns true (a SUCCESSFUL empty `ls-tree` — the path is truly gone from
    // the pinned target), or — for a directory whose upstream content could not be
    // enumerated (#3824) — when the exclusions cancelled the pathspec out. A
    // thrown probe, a timeout or a permission error must rethrow, not report
    // success (#1998). The catch must NOT set `absentUpstream` any other way:
    // an inline `catch { absentUpstream = true }` is exactly the regression.
    // The rethrow sits in a block because the paths already checked out are
    // restored first; the branch must still end in `throw err`.
    name: 'the checkout catch derives absentUpstream only from probeAbsentUpstream (#1998, #3824)',
    pattern: /const absentUpstream = probeAbsentUpstream\(spec, targetCommit\);\s*if \(!checkoutErrorIsBenign\(err, \{ absentUpstream, preservedState \}\)\) \{[\s\S]{0,2100}?\n\s*throw err;\s*\n\s*\}/,
  },
  {
    name: 'the checkout catch never assigns absentUpstream = true directly (#1998 regression)',
    // The old blanket `catch { absentUpstream = true }` — must not reappear in
    // the per-path checkout loop.
    pattern: /absentUpstream = true;?\s*\}/,
    expectAbsent: true,
  },
  {
    // `git checkout HEAD -- docs/` restores tracked content but never removes
    // paths HEAD lacks, so files the update introduced under a directory
    // pathspec survived the rollback as staged additions (#2015).
    name: 'revertPaths clears additions HEAD lacks under a directory pathspec (#2015)',
    pattern: /removeAdditionsNotInHead\(p, protectedPaths, ctx\)/,
  },
  {
    name: 'removeAdditionsNotInHead only targets additions, never modifications (#2015)',
    pattern: /'--diff-filter=A'/,
  },
  {
    // A persistent write blocker can defeat the restore's own HEAD checkout:
    // record it, still remove the update's additions, keep restoring the
    // other paths, and surface the specific error at the end (#3825 review).
    name: 'revertPaths records a failed HEAD checkout and still cleans additions (#3825)',
    pattern: /unrestored\.push\(`\$\{pathspec\} \(\$\{String\(err\.message\)/,
  },
  {
    // The cleanup must not delete a file the user already had staged before the
    // update ran, only additions the update itself introduced (#2015 review).
    name: 'rollback cleanup skips pre-update staged paths (protectedPaths) (#2015)',
    pattern: /if \(protectedPaths\.has\(file\)\) continue;/,
  },
  {
    // The preserved files ride along: a bare `git checkout HEAD -- <dir>` would
    // reset an uncommitted edit the update had kept out of its checkout (#2337).
    name: 'revertPaths receives the pre-update snapshot and the preserved files at its call sites (#2015)',
    // restoreExclusions = preservedPaths + every pre-update-dirty path, so the
    // preserved files still reach the call through it.
    pattern: /revertPaths\(updated, initialStatusPaths, \{ exclude: restoreExclusions \}\)/,
  },
  {
    // -z output is NUL-delimited/unquoted, so a path with spaces or newlines is
    // not mangled by split('\n').trim() (#2015 review).
    name: 'rollback cleanup parses NUL-delimited git output (#2015)',
    pattern: /'--cached', '-z', '--name-only', '--diff-filter=A'[\s\S]*?added\.split\('\\0'\)\.filter/,
  },
  {
    // The worktree file is deleted only after git rm succeeds, so a failed
    // index removal never strands a staged addition with no file (#2015).
    name: 'rollback deletes the worktree copy only after a successful git rm (#2015)',
    pattern: /removed = true;[\s\S]{0,400}?if \(removed\) \{[\s\S]{0,80}?rmSync/,
  },
];

for (const check of twoPassManifestChecks) {
  const present = check.pattern.test(source);
  const want = check.expectAbsent ? !present : present;
  if (want) pass(check.name);
  else fail(check.name);
}

function appearsInOrder(text, tokens) {
  let cursor = 0;
  for (const token of tokens) {
    const index = text.indexOf(token, cursor);
    if (index === -1) return false;
    cursor = index + token.length;
  }
  return true;
}

const applyStart = source.indexOf('async function apply()');
const rollbackMarker = source.indexOf('// ── ROLLBACK', applyStart);
const rollbackStart = source.indexOf('function rollback()', rollbackMarker);
const dismissMarker = source.indexOf('// ── DISMISS', rollbackStart);
const applySectionValid = applyStart >= 0 && rollbackMarker > applyStart;
const rollbackSectionValid = applySectionValid
  && rollbackStart > rollbackMarker
  && dismissMarker > rollbackStart;

if (applySectionValid) pass('apply source section boundaries are present');
else fail('apply source section boundaries are present');

if (rollbackSectionValid) pass('rollback source section boundaries are present');
else fail('rollback source section boundaries are present');

const applySource = applySectionValid
  ? source.slice(applyStart, rollbackMarker)
  : '';
const rollbackSource = rollbackSectionValid
  ? source.slice(rollbackStart, dismissMarker)
  : '';

// The pair must name the commit apply() pinned (#3052), and be written as soon
// as that commit is known: nothing else may touch git between the pin and it.
const fetchCall = "git('fetch', '--no-tags', CANONICAL_REPO, targetRefspec);";
const pinCall = ": pinRefToCommit('FETCH_HEAD');";
const pairCall = "git('update-ref', pairedTargetRef, targetCommit);";
const pinAt = applySource.indexOf(pinCall, applySource.indexOf(fetchCall));
const pairAt = applySource.indexOf(pairCall, pinAt + pinCall.length);
const gitBetweenPinAndPair = pinAt >= 0 && pairAt >= 0
  ? /\b(?:git|gitQuiet|gitShowRaw|runGit|gitIn|gitRawIn)\(/.test(
      applySource.slice(pinAt + pinCall.length, pairAt),
    )
  : true;
if (appearsInOrder(applySource, [
  fetchCall,
  pinCall,
  pairCall,
]) && !gitBetweenPinAndPair) {
  pass('apply pairs the backup with the pinned target commit immediately after pinning it');
} else {
  fail('apply does not pair the backup with the pinned target before another git operation');
}

const targetRefDeclaration = 'const pairedTargetRef = targetRefForBackup(backupBranch);';
const branchCreation = "git('branch', backupBranch);";
if (applySource.indexOf(targetRefDeclaration) >= 0
  && applySource.indexOf(branchCreation) > applySource.indexOf(targetRefDeclaration)) {
  pass('apply validates the paired target-ref name before creating its backup branch');
} else {
  fail('apply can create a backup branch before validating its paired target-ref name');
}

if (appearsInOrder(applySource, [pairCall, 'pruneStaleTargetRefs();'])) {
  pass('apply prunes stale paired target refs after creating the new pair');
} else {
  fail('apply does not prune stale paired target refs after creating the new pair');
}

if (appearsInOrder(applySource, [
  pairCall,
  "git('show', `${targetCommit}:update-system.mjs`);",
  'manifestSystemPathsAt(targetCommit)',
  "remoteSystemPaths = assertCanonicalManifestPaths(remoteSystemPaths, `Target SYSTEM_PATHS (${remoteManifestFile})`);",
  'const validatedManifestPaths = assertCanonicalManifestPaths(',
  "'Merged updater manifest',",
  "resolveReexecCheckout(targetCommit, 'update-system.mjs')",
  "'Target updater import closure',",
  'uncoveredReexecFiles.length > 0',
  'const { refused: refusedReexecFiles } = rejectUserLayerPaths(',
  'refusedReexecFiles.length > 0',
  "git('--literal-pathspecs', 'checkout', targetCommit, '--', ...reexecFiles)",
])) {
  pass('apply validates target and merged manifests before any self-bootstrap checkout');
} else {
  fail('apply does not validate target and merged manifests before self-bootstrap checkout');
}

if (appearsInOrder(rollbackSource, [
  'targetRef = targetRefForBackup(latest);',
  "git('show-ref', '--verify', '--quiet', targetRef);",
  "git('show', `${targetRef}:update-system.mjs`);",
  'manifestSystemPathsAt(targetRef)',
  'manifestTreeFiles(safeTargetPaths, targetRef, userPaths,',
]) && !/\b(?:git|gitQuiet|gitShowRaw)\([^)]*\bFETCH_HEAD\b[^)]*\)/s.test(rollbackSource)) {
  pass('rollback derives target removals only from the durable backup-paired ref, never FETCH_HEAD');
} else {
  fail('rollback can derive target removals from a mutable or unpaired ref');
}

const completeBackupTree = /const backupTreeFiles = targetPairAvailable\s*\? gitRaw\('--literal-pathspecs', 'ls-tree', '-r', '--name-only', '-z', latest, '--'\)/;
const conflictFreeRemovals = /for \(const file of targetFiles\) \{\s*const conflict = backupTreeConflict\(file\);\s*if \(!conflict\) \{\s*removalCandidates\.push\(file\)/;
if (completeBackupTree.test(rollbackSource) && conflictFreeRemovals.test(rollbackSource)) {
  pass('rollback removes only concrete target files absent from the complete backup tree');
} else {
  fail('rollback removes only concrete target files absent from the complete backup tree');
}

// #1706: update-system.mjs must be self-loading — no static (top-level) relative
// imports. A pre-#1245 client's apply() self-reexec checks out ONLY
// update-system.mjs before re-execing it, so any top-level `import ... from
// './...'` (or bare `import './...'`) crashes that re-exec with
// ERR_MODULE_NOT_FOUND on the old→new jump. Relative modules must be lazily
// `await import()`ed at their point of use instead.
const staticRelativeImport = /^\s*(?:import|export)\b[^\n]*?\bfrom\s*['"]\.[^'"]*['"]|^\s*import\s*['"]\.[^'"]*['"]/m;
if (staticRelativeImport.test(source)) {
  fail('update-system.mjs is self-loading — no static relative imports (#1706)');
} else {
  pass('update-system.mjs is self-loading — no static relative imports (#1706)');
}

for (const userPath of ['cv.md', 'config/profile.yml', 'modes/_profile.md', 'portals.yml', 'data/', 'reports/']) {
  if (userPaths.includes(userPath)) pass(`USER_PATHS protects ${userPath}`);
  else fail(`USER_PATHS missing ${userPath}`);
}

for (const overlap of MANIFEST_USER_PATH_OVERLAPS) {
  if (systemPaths.includes(overlap)) pass(`SYSTEM_PATHS includes documented user-layer scaffold ${overlap}`);
  else fail(`SYSTEM_PATHS missing documented user-layer scaffold ${overlap}`);
}

let hasUnsafeSystemPath = false;
for (const systemPath of systemPaths) {
  if (!isSafeManifestPath(systemPath, userPaths)) {
    hasUnsafeSystemPath = true;
    fail(`SYSTEM_PATHS must not update unsafe or protected path ${systemPath}`);
  }
}
if (!hasUnsafeSystemPath) {
  pass('SYSTEM_PATHS passes the production canonical path policy');
}

if (failed > 0) {
  console.error(`\n${passed} passed, ${failed} failed`);
  process.exit(1);
}

console.log(`\n${passed} passed, ${failed} failed`);
