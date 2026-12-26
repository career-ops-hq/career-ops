/**
 * updater-local-overlay.test.mjs — system files declared in
 * config/system-overlay.txt are three-way merged with upstream on update
 * instead of being frozen or overwritten (#4326).
 *
 * apply() is not exported and fetches the canonical repo, so it cannot run
 * here (see updater-failed-checkout-restore.test.mjs). The overlay decisions
 * live in exported functions that apply() calls unchanged. Sections 1 to 14
 * and 16 drive them against throwaway repos through several updates,
 * replaying only the checkout and commit apply() performs for every system
 * file. Section 15 asserts against apply()'s source that it calls them in
 * that order.
 */

import { mkdirSync, readFileSync, writeFileSync, copyFileSync, existsSync, utimesSync, symlinkSync, lstatSync, realpathSync } from 'fs';
import { join, dirname } from 'path';
import { pass, fail, makeUpdaterRepo, sealProcessGitEnv, rmSync, ROOT } from './helpers.mjs';
import {
  SYSTEM_OVERLAY_FILE,
  OVERLAY_BASE_REF,
  localOverlayPaths,
  mergeSystemOverlays,
  overlayBaseBlob,
  overlayBaseRefForBackup,
  overlayArtifactRoot,
  saveOverlayArtifact,
  readOverlayPending,
  writeOverlayPending,
  bootstrapOverlaySources,
  nextOverlayBase,
  writeOverlayBase,
  pairOverlayBase,
  restoreOverlayBase,
  pruneOverlayRuns,
  restoreOverlayCopies,
  updateCommitMessage,
  overlayCheckoutForm,
  writeOverlayFile,
  recordOverlayBase,
  settleOverlayBase,
} from '../update-system.mjs';

// mergeSystemOverlays runs git with the process environment.
sealProcessGitEnv();

const FILE = 'sys/a.txt';
const BACKUP_1 = 'backup-pre-update-1.0.0-20260101T000000Z';
const BACKUP_2 = 'backup-pre-update-2.0.0-20260102T000000Z';
const BACKUP_3 = 'backup-pre-update-3.0.0-20260103T000000Z';

function write(dir, rel, text) {
  mkdirSync(join(dir, rel, '..'), { recursive: true });
  writeFileSync(join(dir, rel), text);
}
const read = (dir, rel) => readFileSync(join(dir, rel), 'utf-8');
const lines = (...l) => `${l.join('\n')}\n`;
const threw = (fn) => {
  try {
    fn();
    return null;
  } catch (err) {
    return err;
  }
};

/**
 * An install on `main` at upstream v1, plus upstream versions as commits on
 * the `upstream` branch: the objects a real update has after its fetch.
 */
function makeInstall(versions) {
  const repo = makeUpdaterRepo({ prefix: 'co-overlay-', includeRoot: true });
  const { dir, g } = repo;
  write(dir, FILE, versions[0]);
  write(dir, 'sys/other.txt', 'other\n');
  g('add', '-A');
  g('commit', '-qm', 'upstream v1');
  const commits = [g('rev-parse', 'HEAD')];
  g('checkout', '-q', '-b', 'upstream');
  for (const [i, text] of versions.slice(1).entries()) {
    write(dir, FILE, text);
    g('commit', '-qam', `upstream v${i + 2}`);
    commits.push(g('rev-parse', 'HEAD'));
  }
  g('checkout', '-q', 'main');
  return { ...repo, commits };
}

/**
 * What apply() does around a planned merge: pair the base with the backup,
 * check out, write the merges, commit, record the next bases.
 */
function replayUpdate({ dir, g }, target, results, backupBranch) {
  pairOverlayBase(backupBranch, { root: dir });
  g('checkout', target, '--', 'sys/');
  const merged = results.filter((r) => r.status === 'merged');
  for (const { file, content } of merged) writeFileSync(join(dir, file), content);
  g('add', '-A', 'sys/');
  g('commit', '-qm', updateCommitMessage('x', merged.map((r) => r.file)));
  writeOverlayBase(nextOverlayBase(results, new Set(), target, { git: g }), { root: dir });
}

// The local edit is on G. Upstream edits stay at least one unchanged line
// away from it, since git merges adjacent edits as a conflict.
const V1 = lines('A', 'B', 'C', 'D', 'E', 'F', 'G');
const V2 = lines('A up1', 'B', 'C up1', 'D', 'E', 'F', 'G');
// Re-edits line A, which v2 already changed: a stale base would conflict here.
const V3 = lines('A up2', 'B', 'C up1', 'D', 'E up3', 'F', 'G');
const V4 = lines('A up2', 'B', 'C up1', 'D', 'E up3', 'F', 'G up4');
const LOCAL1 = lines('A', 'B', 'C', 'D', 'E', 'F', 'G local');
const MERGED2 = lines('A up1', 'B', 'C up1', 'D', 'E', 'F', 'G local');
const MERGED3 = lines('A up2', 'B', 'C up1', 'D', 'E up3', 'F', 'G local');
const RESOLVED4 = lines('A up2', 'B', 'C up1', 'D', 'E up3', 'F', 'G local and up4');

console.log('\n🧪 Testing local system-file overlays (#4326)...');

// ── 1. The declaration file is read from the data root and validated ──
{
  const { dir } = makeUpdaterRepo({ prefix: 'co-overlay-decl-' });
  const { dir: data } = makeUpdaterRepo({ prefix: 'co-overlay-data-' });
  try {
    const system = ['sys/', 'update-system.mjs'];
    if (localOverlayPaths(dir, system).length === 0) pass('no declaration file: no overlays');
    else fail('an absent declaration file must declare nothing');

    write(data, SYSTEM_OVERLAY_FILE, '# mine\r\n\r\nsys/a.txt\r\nupdate-system.mjs\r\nsys/a.txt\r\n');
    const declared = localOverlayPaths(dir, system, data);
    if (JSON.stringify(declared) === JSON.stringify(['sys/a.txt', 'update-system.mjs'])
        && localOverlayPaths(dir, system).length === 0) {
      pass('the declaration is read from the data root, not the checkout');
    } else {
      fail(`unexpected declaration: ${JSON.stringify(declared)}`);
    }

    mkdirSync(join(dir, 'sys', 'nested'), { recursive: true });
    for (const [entry, why] of [
      ['sys/', /not directories/],
      ['sys/nested', /is a directory/],
      ['/etc/passwd', /absolute/],
      ['sys/../cv.md', /segments are forbidden/],
      ['./sys/a.txt', /"\.\/" aliases/],
      ['cv.md', /protected user path/],
      ['notes/todo.txt', /not a system file/],
    ]) {
      write(data, SYSTEM_OVERLAY_FILE, `${entry}\n`);
      const err = threw(() => localOverlayPaths(dir, system, data));
      if (err && why.test(err.message) && err.message.includes(`"${entry}"`)) pass(`refuses "${entry}", naming it`);
      else fail(`"${entry}" refused wrongly or not at all: ${err?.message}`);
    }
    write(data, SYSTEM_OVERLAY_FILE, 'sys\n');
    const dirEntry = threw(() => localOverlayPaths(dir, ['sys/'], data));
    if (dirEntry && /is a directory/.test(dirEntry.message)) pass('refuses a manifest directory named without its slash');
    else fail(`"sys" must be refused as a directory: ${dirEntry?.message}`);

    // apply() passes a check against the installed and target trees: a file
    // under a shipped prefix that no release had is refused by name.
    write(data, SYSTEM_OVERLAY_FILE, 'sys/a.txt\nsys/never.txt\n');
    const shipped = (path) => path === 'sys/a.txt';
    const never = threw(() => localOverlayPaths(dir, system, data, shipped));
    write(data, SYSTEM_OVERLAY_FILE, 'sys/a.txt\n');
    if (never && /"sys\/never\.txt"/.test(never.message) && /nothing to merge with/.test(never.message)
        && localOverlayPaths(dir, system, data, shipped).length === 1) {
      pass('refuses a file neither the installed version nor the update ships');
    } else {
      fail(`never-shipped file: ${never?.message}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(data, { recursive: true, force: true });
  }
}

// ── 2-6. Three updates, a conflict and its resolution, rollback ──
{
  const install = makeInstall([V1, V2, V3, V4]);
  const { dir, g, commits } = install;
  const [c1, c2, c3, c4] = commits;
  try {
    // An uncommitted edit, as most local fixes are.
    write(dir, FILE, LOCAL1);

    // 2. First update: no recorded base yet, so the ancestor is what the
    //    install started from (v1), never an empty file.
    const first = mergeSystemOverlays([FILE], c2, { root: dir });
    if (first[0].status === 'merged' && String(first[0].content) === MERGED2) {
      pass('first update: upstream changes and the uncommitted local edit both land');
    } else {
      fail(`first update: ${first[0].status} ${JSON.stringify(String(first[0].content))}`);
    }
    if (read(dir, FILE) === LOCAL1) pass('planning the merge leaves the worktree file untouched');
    else fail('mergeSystemOverlays wrote to the worktree');
    replayUpdate(install, c2, first, BACKUP_1);
    if (g('rev-parse', `${OVERLAY_BASE_REF}:${FILE}`) === g('rev-parse', `${c2}:${FILE}`)) {
      pass('the update records the target\'s blob as the file\'s next merge base');
    } else {
      fail('OVERLAY_BASE_REF does not hold the delivered blob');
    }
    if (g('ls-tree', '-r', '--name-only', overlayBaseRefForBackup(BACKUP_1)) === '') {
      pass('"no base yet" is paired with the backup explicitly, as an empty tree');
    } else {
      fail('the first backup must pair an empty base');
    }

    // 3. Second update re-edits a line the first one changed. Its ancestor
    //    must be v2 as upstream shipped it, not v1 and not the merged file.
    const second = mergeSystemOverlays([FILE], c3, { root: dir });
    if (second[0].status === 'merged' && String(second[0].content) === MERGED3) {
      pass('second update: merges against the version the first one installed');
    } else {
      fail(`second update: ${second[0].status} ${JSON.stringify(String(second[0].content))}`);
    }
    const afterFirst = g('rev-parse', OVERLAY_BASE_REF);
    replayUpdate(install, c3, second, BACKUP_2);
    if (read(dir, FILE) === MERGED3 && g('rev-parse', overlayBaseRefForBackup(BACKUP_2)) === afterFirst) {
      pass('the replaced base is paired with the backup branch for rollback');
    } else {
      fail('second update did not pair the previous base');
    }

    // 4. A file the update kept at its local version keeps its old base, so
    //    the upstream change it skipped is not read as a local revert later.
    const kept = nextOverlayBase(
      [{ file: FILE, base: g('rev-parse', `${c2}:${FILE}`) }], new Set([FILE]), c3, { git: g },
    );
    const received = nextOverlayBase(
      [{ file: FILE, base: g('rev-parse', `${c2}:${FILE}`) }], new Set(), c3, { git: g },
    );
    if (kept.get(FILE) === g('rev-parse', `${c2}:${FILE}`) && received.get(FILE) === g('rev-parse', `${c3}:${FILE}`)) {
      pass('per-file base: advances only for a file that received the target');
    } else {
      fail(`per-file base: kept ${kept.get(FILE)}, received ${received.get(FILE)}`);
    }

    // 5. Upstream edits the locally edited line: a conflict, with markers,
    //    and nothing in the worktree changes.
    const before = read(dir, FILE);
    const [third] = mergeSystemOverlays([FILE], c4, { root: dir });
    const text = String(third.content);
    if (third.status === 'conflict' && third.conflicts === 1
        && text.includes('<<<<<<< yours') && text.includes('||||||| previous upstream')
        && text.includes('>>>>>>> new upstream') && text.includes('G local') && text.includes('G up4')) {
      pass('conflict: diff3 markers name all three sides');
    } else {
      fail(`conflict not reported: ${third.status} ${JSON.stringify(text)}`);
    }
    if (read(dir, FILE) === before) pass('conflict: the local file is untouched');
    else fail('a conflicting merge changed the local file');

    //    The run records the conflict and its .merge file. Unchanged, the file
    //    conflicts again; with markers left in, the update says so. Only a
    //    resolved .merge file counts as a resolution: an edit to the file
    //    alone conflicts again.
    const conflictRun = join(overlayArtifactRoot(dir), 'backup-pre-update-4.0.0-20260104T000000Z');
    const mergeFile = saveOverlayArtifact(conflictRun, FILE, { content: third.content, suffix: '.merge' });
    const pending = { [FILE]: { local: third.local, upstream: third.upstream, merge: mergeFile } };
    const [again] = mergeSystemOverlays([FILE], c4, { root: dir, pending });
    if (again.status === 'conflict' && again.content !== undefined) pass('an unresolved conflict conflicts again');
    else fail(`unresolved conflict: ${again.status}`);
    write(dir, FILE, text);
    const [markers] = mergeSystemOverlays([FILE], c4, { root: dir, pending });
    if (markers.status === 'conflict' && markers.content === undefined && /conflict markers/.test(markers.reason)) {
      pass('a file still holding conflict markers is reported, not merged');
    } else {
      fail(`markers left in: ${JSON.stringify(markers)}`);
    }
    write(dir, FILE, RESOLVED4);
    const [editedOnly] = mergeSystemOverlays([FILE], c4, { root: dir, pending });
    if (editedOnly.status === 'conflict' && editedOnly.content !== undefined) {
      pass('editing the overlaid file without resolving the .merge file conflicts again');
    } else {
      fail(`an edit alone must not count as a resolution: ${editedOnly.status}`);
    }
    write(dir, FILE, MERGED3);
    // Each marker counts on its own: a .merge file with any one left is
    // unresolved, including a bare ======= line.
    const halfResolved = [
      text.replace(/^>{7} .*\n/m, ''),
      text.replace(/^<{7} .*\n/m, ''),
      text.replace(/^\|{7} .*\n/m, ''),
      text.replace(/^(?:<{7}|\|{7}|>{7}) .*\n/gm, ''),
    ].map((partial) => {
      writeFileSync(mergeFile, partial);
      return mergeSystemOverlays([FILE], c4, { root: dir, pending })[0];
    });
    if (halfResolved.every((r) => r.status === 'conflict' && r.content !== undefined)) {
      pass('a .merge file with any conflict marker left is not taken as a resolution');
    } else {
      fail(`partly resolved .merge file accepted: ${halfResolved.map((r) => r.status).join(', ')}`);
    }
    writeFileSync(mergeFile, RESOLVED4);
    const [resolved] = mergeSystemOverlays([FILE], c4, { root: dir, pending });
    write(dir, FILE, RESOLVED4);
    const [copied] = mergeSystemOverlays([FILE], c4, { root: dir, pending });
    if (resolved.status === 'merged' && String(resolved.content) === RESOLVED4
        && copied.status === 'merged' && String(copied.content) === RESOLVED4) {
      pass('a resolved .merge file is installed on the next run, with the file untouched or holding it');
    } else {
      fail(`resolved conflict: ${resolved.status}/${copied.status} ${JSON.stringify(String(resolved.content))}`);
    }
    write(dir, FILE, `${MERGED3}extra\n`);
    const [diverged] = mergeSystemOverlays([FILE], c4, { root: dir, pending });
    if (diverged.status === 'conflict' && /does not have those changes/.test(diverged.reason)) {
      pass('a file edited apart from the resolution is reported, not overwritten by it');
    } else {
      fail(`diverged file: ${JSON.stringify(diverged)}`);
    }
    rmSync(conflictRun, { recursive: true, force: true });
    const [forced] = mergeSystemOverlays([FILE], c4, { root: dir, planOnly: true });
    if (forced.status === 'changed' && forced.content === undefined) pass('--force plans without running a merge');
    else fail(`planOnly: ${JSON.stringify(forced)}`);
    write(dir, FILE, MERGED3);

    // 6. Rollback restores the base each backup replaced, including "none
    //    yet"; a backup with no pair predates overlays and removes the ref.
    // A file rollback could not restore keeps the base matching its content.
    const beforeRollback = g('rev-parse', `${OVERLAY_BASE_REF}:${FILE}`);
    const keptBase = restoreOverlayBase(BACKUP_2, { git: g, root: dir, keep: [FILE] });
    if (g('rev-parse', `${keptBase}:${FILE}`) === beforeRollback && g('rev-parse', OVERLAY_BASE_REF) === keptBase) {
      pass('rollback keeps the current base for an overlaid file it left untouched');
    } else {
      fail('a skipped file must keep its current base');
    }
    if (restoreOverlayBase(BACKUP_2, { git: g }) === afterFirst && g('rev-parse', OVERLAY_BASE_REF) === afterFirst) {
      pass('rollback puts back the previous merge base');
    } else {
      fail('rollback did not restore the paired base');
    }
    const lookupFails = (...args) => {
      if (args[0] === 'for-each-ref') throw new Error('git timed out');
      return g(...args);
    };
    if (threw(() => restoreOverlayBase(BACKUP_3, { git: lookupFails }))?.message === 'git timed out'
        && g('rev-parse', OVERLAY_BASE_REF) === afterFirst) {
      pass('a failed pair lookup is reported, and the current base is not deleted');
    } else {
      fail('a lookup failure must throw before anything is deleted');
    }
    // Pairing: a failed lookup of the current base is not "no base yet".
    const UNPAIRED = 'backup-pre-update-lookup-failed';
    if (threw(() => pairOverlayBase(UNPAIRED, { root: dir, git: lookupFails }))?.message === 'git timed out'
        && g('for-each-ref', `refs/backup-pre-update-overlay-base/${UNPAIRED}`) === '') {
      pass('a failed base lookup stops pairing instead of recording an empty ancestor');
    } else {
      fail('pairOverlayBase must throw on a lookup error and pair nothing');
    }
    restoreOverlayBase(BACKUP_1, { git: g });
    if (overlayBaseBlob(FILE, c4, { git: g }) === g('rev-parse', `${c1}:${FILE}`)) {
      pass('rollback to "no base yet" returns to history, which skips merged update commits');
    } else {
      fail(`after rollback to the first backup: ${overlayBaseBlob(FILE, c4, { git: g })}`);
    }
    if (restoreOverlayBase(BACKUP_3, { git: g }) === null && g('for-each-ref', OVERLAY_BASE_REF) === '') {
      pass('a backup with no pair removes the ref');
    } else {
      fail('a backup with no pair must delete OVERLAY_BASE_REF');
    }
    const failing = (...args) => {
      if (args[0] === 'update-ref') throw new Error('cannot lock ref');
      return g(...args);
    };
    if (threw(() => restoreOverlayBase(BACKUP_2, { git: failing }))?.message === 'cannot lock ref') {
      pass('a failed base write is reported, not taken for a missing pair');
    } else {
      fail('restoreOverlayBase must throw when it cannot write the ref');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 7. An install from before overlays: its last update delivered upstream ──
{
  const install = makeInstall([V1, V2, V3]);
  const { dir, g, commits } = install;
  const [, c2, c3] = commits;
  try {
    g('checkout', c2, '--', 'sys/');
    g('commit', '-qm', 'chore: auto-update system files to v2');
    write(dir, FILE, MERGED2);
    const [result] = mergeSystemOverlays([FILE], c3, { root: dir });
    if (result.status === 'merged' && String(result.content) === MERGED3) {
      pass('first overlay update on an updated install merges against the delivered version');
    } else {
      fail(`pre-overlay install: ${result.status} ${JSON.stringify(String(result.content))}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 8. Line endings, missing sides ──
{
  const install = makeInstall([V1, V2]);
  const { dir, g, commits } = install;
  const [, c2] = commits;
  try {
    g('config', 'core.autocrlf', 'true');
    write(dir, FILE, LOCAL1.replace(/\n/g, '\r\n'));
    const [crlf] = mergeSystemOverlays([FILE], c2, { root: dir });
    // The merge stays in stored form until it is written, after the checkout,
    // under the attributes in force then.
    const written = crlf.content === undefined ? '' : String(overlayCheckoutForm(FILE, crlf.content, { root: dir }));
    if (crlf.status === 'merged' && String(crlf.content) === MERGED2 && written === MERGED2.replace(/\n/g, '\r\n')) {
      pass('a CRLF worktree merges line by line, and the merge is written back as CRLF');
    } else {
      fail(`CRLF worktree: ${crlf.status} ${JSON.stringify(String(crlf.content))} → ${JSON.stringify(written)}`);
    }
    g('config', 'core.autocrlf', 'false');
    if (String(overlayCheckoutForm(FILE, crlf.content, { root: dir })) === MERGED2) {
      pass('the checkout form follows the attributes at write time, not at planning time');
    } else {
      fail('overlayCheckoutForm must read the attributes in force when it runs');
    }

    write(dir, FILE, V1);
    const [unedited] = mergeSystemOverlays([FILE], c2, { root: dir });
    if (unedited.status === 'none') pass('an unedited overlay is left to the ordinary checkout');
    else fail(`unedited overlay: ${unedited.status}`);

    rmSync(join(dir, FILE));
    const [gone] = mergeSystemOverlays([FILE], c2, { root: dir });
    if (gone.status === 'none') pass('a locally deleted overlay is left to the local-edit check');
    else fail(`deleted overlay: ${gone.status}`);

    write(dir, 'sys/new.txt', 'mine\n');
    const [noBase] = mergeSystemOverlays(['sys/new.txt'], c2, { root: dir });
    if (noBase.status === 'kept' && /no earlier upstream version/.test(noBase.reason)) {
      pass('a file no ancestor has is kept, not merged');
    } else {
      fail(`no base: ${JSON.stringify(noBase)}`);
    }

    g('checkout', '-q', 'upstream');
    g('rm', '-q', 'sys/other.txt');
    g('commit', '-qm', 'upstream removes other');
    const removed = g('rev-parse', 'HEAD');
    g('checkout', '-q', 'main');
    write(dir, 'sys/other.txt', 'other, edited\n');
    const [dropped] = mergeSystemOverlays(['sys/other.txt'], removed, { root: dir });
    if (dropped.status === 'kept' && /no longer ships/.test(dropped.reason)) {
      pass('an overlay upstream deleted is kept as a local edit');
    } else {
      fail(`upstream deletion: ${JSON.stringify(dropped)}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 9-10. Where an overlaid updater file's local version comes from ──
{
  const install = makeInstall([V1, V2]);
  const { dir, g, commits } = install;
  const [, c2] = commits;
  try {
    // 9. A parent that knows overlays copies the file into the run directory
    //    and lists it; the child merges from that copy.
    const runDir = join(overlayArtifactRoot(dir), BACKUP_1);
    write(dir, FILE, LOCAL1);
    saveOverlayArtifact(runDir, FILE, { from: join(dir, FILE) });
    g('checkout', c2, '--', FILE);
    const { sources: listed } = bootstrapOverlaySources([FILE, 'sys/other.txt'], {
      handoff: JSON.stringify([FILE]), runDir, backupBranch: BACKUP_1, targetRef: c2, root: dir,
    });
    const [boot] = mergeSystemOverlays([FILE], c2, { root: dir, localSources: listed });
    if (listed.size === 1 && listed.get(FILE) === join(runDir, 'sys', 'a.txt')
        && boot.status === 'merged' && String(boot.content) === MERGED2) {
      pass('an overlaid updater file merges from the copy saved before the bootstrap checkout');
    } else {
      fail(`handoff: ${JSON.stringify([...listed])} ${boot.status}`);
    }

    // 10. A parent from before overlays passes nothing but saved <file>.bak
    //     (#2337). Only a copy this run wrote is used.
    copyFileSync(join(runDir, 'sys', 'a.txt'), join(dir, `${FILE}.bak`));
    // Pinned just after BACKUP_1's timestamp, so the host clock plays no part.
    const justAfter = new Date('2026-01-01T00:00:05Z');
    utimesSync(join(dir, `${FILE}.bak`), justAfter, justAfter);
    const fresh = bootstrapOverlaySources([FILE], { runDir, backupBranch: BACKUP_1, targetRef: c2, root: dir });
    if (fresh.sources.get(FILE) === join(dir, 'sys', 'a.txt.bak') && fresh.lost.length === 0) {
      pass('without a handoff, a .bak this run wrote is the local version');
    } else {
      fail(`legacy parent: ${JSON.stringify([...fresh.sources])}`);
    }
    const past = new Date('2025-06-01T00:00:00Z');
    utimesSync(join(dir, `${FILE}.bak`), past, past);
    const stale = bootstrapOverlaySources([FILE], { runDir, backupBranch: BACKUP_1, targetRef: c2, root: dir });
    if (stale.sources.size === 0 && stale.lost.length === 0) {
      pass('an older .bak is never taken for this run\'s copy; an unedited file is not reported lost');
    } else {
      fail(`a .bak older than the run must be ignored: ${JSON.stringify(stale.lost)}`);
    }
    rmSync(join(dir, `${FILE}.bak`));

    // That parent goes on with its checkout when the .bak copy fails. With a
    // committed customization in HEAD and no copy, the file is reported lost
    // (apply() stops) rather than merged from upstream's own bytes.
    write(dir, FILE, LOCAL1);
    g('commit', '-qam', 'local customization');
    g('checkout', c2, '--', FILE);
    const failedCopy = bootstrapOverlaySources([FILE], { runDir, backupBranch: BACKUP_1, targetRef: c2, root: dir });
    if (failedCopy.sources.size === 0 && JSON.stringify(failedCopy.lost) === JSON.stringify([FILE])) {
      pass('a legacy parent\'s failed .bak copy over a committed customization is reported, not merged');
    } else {
      fail(`failed legacy copy: ${JSON.stringify(failedCopy)}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 11-13. Recovery files live under the git dir and are never replaced ──
{
  const { dir, g } = makeUpdaterRepo({ prefix: 'co-overlay-artifacts-', includeRoot: true });
  try {
    const root = overlayArtifactRoot(dir);
    // git reports the resolved path (macOS: /var -> /private/var), so compare
    // against the resolved repo dir, not the mkdtemp path as handed out.
    if (root.startsWith(join(realpathSync(dir), '.git'))) pass('overlay artifacts live inside the git directory');
    else fail(`artifact root outside .git: ${root}`);

    const runDir = join(root, BACKUP_1);
    const merge = saveOverlayArtifact(runDir, FILE, { content: 'x\n', suffix: '.merge' });
    const again = threw(() => saveOverlayArtifact(runDir, FILE, { content: 'y\n', suffix: '.merge' }));
    if (merge === join(runDir, 'sys', 'a.txt.merge') && again && readFileSync(merge, 'utf-8') === 'x\n') {
      pass('an artifact is created exclusively, never replacing an existing file');
    } else {
      fail(`exclusive creation: ${merge} ${again?.message}`);
    }

    // After a failed update restored from HEAD, the saved copy goes back.
    write(dir, FILE, 'restored from HEAD\n');
    const copy = saveOverlayArtifact(join(root, BACKUP_3), FILE, { content: 'uncommitted edit\n' });
    const notPutBack = restoreOverlayCopies([{ file: FILE, copy }, { file: 'sys/none.txt' }], { root: dir });
    if (notPutBack.length === 0 && read(dir, FILE) === 'uncommitted edit\n') {
      pass('a failed update puts each overlay\'s saved local version back');
    } else {
      fail(`restoreOverlayCopies: ${JSON.stringify(notPutBack)} ${read(dir, FILE)}`);
    }
    rmSync(join(root, BACKUP_3), { recursive: true, force: true });

    writeOverlayPending(root, { [FILE]: { local: 'a'.repeat(40), upstream: 'b'.repeat(40) } });
    const roundTrip = readOverlayPending(root);
    writeOverlayPending(root, {});
    if (roundTrip[FILE]?.upstream === 'b'.repeat(40) && Object.keys(readOverlayPending(root)).length === 0) {
      pass('pending conflicts are recorded and cleared');
    } else {
      fail(`pending round trip: ${JSON.stringify(roundTrip)}`);
    }

    // 13. A run directory goes when its backup branch goes.
    write(dir, 'x.txt', 'x\n');
    g('add', 'x.txt');
    g('commit', '-qm', 'x');
    g('branch', BACKUP_2);
    mkdirSync(join(root, BACKUP_2), { recursive: true });
    const pruned = pruneOverlayRuns({ root: dir, git: g });
    if (JSON.stringify(pruned) === JSON.stringify([BACKUP_1]) && existsSync(join(root, BACKUP_2)) && !existsSync(runDir)) {
      pass('run directories are pruned with their backup branches');
    } else {
      fail(`prune: ${JSON.stringify(pruned)}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 14. The commit names merged files; a plain update keeps its subject ──
{
  const plain = updateCommitMessage('1.2.3');
  const merged = updateCommitMessage('1.2.3', ['b.mjs', 'a.mjs']);
  const both = updateCommitMessage('1.2.3', ['a.mjs'], 'c'.repeat(40));
  if (plain === 'chore: auto-update system files to v1.2.3'
      && merged === 'chore: auto-update system files to v1.2.3\n\nCareer-Ops-Overlay-Merged: ["a.mjs","b.mjs"]'
      && both === `chore: auto-update system files to v1.2.3\n\nCareer-Ops-Overlay-Merged: ["a.mjs"]\nCareer-Ops-Update-Target: ${'c'.repeat(40)}`) {
    pass('update commit message: subject unchanged, merged overlays and the installed commit in trailers');
  } else {
    fail(`unexpected messages: ${JSON.stringify([plain, merged, both])}`);
  }
}

// ── 15. apply() calls the helpers in the order the guarantees need ──
{
  const source = readFileSync(join(ROOT, 'update-system.mjs'), 'utf-8');
  const body = source.slice(source.indexOf('async function apply() {'), source.indexOf('function rollback() {'));
  const at = (needle, from = 0) => body.indexOf(needle, from);

  // Saved bases are settled once, before the backup is paired with any base:
  // pairing the live ref while a retry file holds newer bases would let
  // rollback restore bases older than the files it restores.
  const settle = at('if (settleOverlayBase({ hint:');
  const targetPair = at("git('update-ref', pairedTargetRef, targetCommit)");
  const basePair = at('pairOverlayBase(backupBranch)', targetPair);
  const dataRoot = at('dataRoot = getCareerOpsRoot()', basePair);
  const bootstrapCopy = at('saveOverlayArtifact(overlayRunDir, file, { from: source })', dataRoot);
  const copyFailStop = at('Could not save your overlaid', bootstrapCopy);
  const bootstrapCheckout = at("git('--literal-pathspecs', 'checkout', targetCommit, '--', ...reexecFiles)", copyFailStop);
  // The guarded restore, which never writes through a link left at the path.
  const copyRestore = at('restoreOverlayCopies(overlayCopies)', bootstrapCheckout);
  if (settle !== -1 && body.split('settleOverlayBase({').length === 2
      && targetPair > settle && basePair > targetPair && dataRoot > basePair && bootstrapCopy > dataRoot
      && copyFailStop > bootstrapCopy && bootstrapCheckout > copyFailStop && copyRestore > bootstrapCheckout
      && !body.includes('copyFileSync(copy, join(ROOT')) {
    pass('parent: settles saved bases, pairs the base, reads the data root, copies overlays (or stops) before its checkout, restores them guarded on failure');
  } else {
    fail(`parent order broken: ${JSON.stringify({ settle, targetPair, basePair, dataRoot, bootstrapCopy, copyFailStop, bootstrapCheckout, copyRestore })}`);
  }

  // The configured-template snapshot runs first; 3b then re-takes the
  // pre-update snapshot (the write boundary) before any overlay is planned.
  const configured = at('snapshotConfiguredTemplateVariantsAcrossProfiles(');
  const boundary = at('refreshPreUpdateSnapshot(initialStatusPaths, initialIndexState);', configured);
  const lostStop = at('replaced overlaid file(s) without saving a copy');
  const plan = at('mergeSystemOverlays(overlayFiles, targetCommit');
  if (configured !== -1 && boundary > configured && lostStop > boundary && lostStop < plan && /if \(overlayLost\.length > 0 && !updateForce\) \{\s*throw new Error/.test(body)) {
    pass('child: stops before merging an updater file a legacy parent replaced without a copy');
  } else {
    fail('the lost-copy stop must come before the merge plan');
  }
  const bootstrapStop = at('Overlaid updater file(s) cannot be merged', plan);
  const localEdits = at('locallyModifiedSystemFiles(updatePaths, targetCommit)', bootstrapStop);
  const keepConfigured = at('Keeping configured template variant(s)', localEdits);
  const conflictStop = at('throw new Error(`Overlay merge conflict', keepConfigured);
  const checkout = at('checkoutSystemPathsBatched(', conflictStop);
  const writeMerged = at('for (const { file, content, copy } of overlayMerges)', checkout);
  const writeRestore = at('restoreOverlayCopies(overlaySaved)', at('Update stopped while writing a merged overlay', writeMerged));
  const commit = at('updateCommitMessage(remote, overlayMerges', writeRestore);
  const record = at('recordOverlayBase(nextOverlayBase(overlayResults, preservedSet, targetCommit))', commit);
  if (plan !== -1 && bootstrapStop > plan && localEdits > bootstrapStop && keepConfigured > localEdits
      && conflictStop > keepConfigured && checkout > conflictStop && writeMerged > checkout
      && writeRestore > writeMerged && commit > writeRestore && record > commit) {
    pass('child: snapshot, plan, stop, keep configured templates, stop on conflict, check out, write (or restore), commit, record');
  } else {
    fail(`child order broken: ${JSON.stringify({ plan, bootstrapStop, localEdits, keepConfigured, conflictStop, checkout, writeMerged, writeRestore, commit, record })}`);
  }
  const declarations = body.match(/localOverlayPaths\(ROOT, (\w+), dataRoot, (\w+)\)/g) || [];
  if (declarations.length === 2
      && declarations.every((d) => d.includes('overlayManifest') && d.includes('overlayShipped'))
      && /const overlayManifest = mergePathLists\(SYSTEM_PATHS, remoteSystemPaths, installedSystemPaths\)/.test(body)) {
    pass('both processes validate declarations against the installed and target manifests together');
  } else {
    fail(`declarations must use the union manifest: ${JSON.stringify(declarations)}`);
  }
  const checkoutFail = at('Update stopped while checking out');
  const checkoutRestore = at('restoreOverlayCopies(overlaySaved)', checkoutFail);
  const restores = body.split('restoreOverlayCopies(overlaySaved)').length - 1;
  // Both safety reverts catch each repair's error, so a restore placed after
  // them runs even when a revert fails partway.
  const afterReverts = body.match(/\} catch \(restoreErr\) \{\s*revertFailures\.push\(restoreErr\.message\);\s*\}\s*(?:\/\/[^\n]*\n\s*)*restoreOverlayCopies\(overlaySaved\);\s*if \(revertFailures\.length > 0\)/g) || [];
  if (checkoutFail !== -1 && checkoutRestore > checkoutFail && checkoutRestore < at('throw err;', checkoutFail)
      && restores === 4 && afterReverts.length === 2) {
    pass('saved overlays are put back on every failure path, after a revert that fails too');
  } else {
    fail(`restoreOverlayCopies calls: ${restores}, after both reverts: ${afterReverts.length}`);
  }
  if (/planOnly: updateForce/.test(body)) pass('--force skips running merges');
  else fail('mergeSystemOverlays must get planOnly: updateForce');
  if (/handoff: authenticatedReexec \? process\.env\.CAREER_OPS_UPDATE_OVERLAY_SOURCES : undefined/.test(body)) {
    pass('the child trusts the overlay handoff only from an authenticated parent');
  } else {
    fail('CAREER_OPS_UPDATE_OVERLAY_SOURCES must be read only under authenticatedReexec');
  }

  const rollbackBody = source.slice(source.indexOf('function rollback() {'));
  // Saved bases are written before the restore, never discarded after it.
  if (/try \{\s*(?:\/\/[^\n]*\n\s*)*settleOverlayBase\(\);\s*restoreOverlayBase\(recorded, \{ keep: overlaySkipped \}\);\s*\} catch/.test(rollbackBody)
      && !rollbackBody.includes('discardOverlayBaseRetry')
      && /const overlaySkipped = baseFiles \? leftAsUpdated\.filter\(\(file\) => baseFiles\.has\(file\)\) : leftAsUpdated;/.test(rollbackBody)
      && /let overlayBaseRestored = overlaySkipped\.length === 0;/.test(rollbackBody)
      && rollbackBody.includes('Rollback incomplete. ${summary} Overlaid files or their merge base')) {
    pass('rollback settles saved bases, restores the overlay base, keeps it for files left as updated (all of them if the lookup fails), and reports either failure');
  } else {
    fail('rollback must call restoreOverlayBase and report its failure');
  }
  if (readFileSync(join(ROOT, '.gitignore'), 'utf-8').split(/\r?\n/).includes(SYSTEM_OVERLAY_FILE)) {
    pass(`${SYSTEM_OVERLAY_FILE} is gitignored`);
  } else {
    fail(`${SYSTEM_OVERLAY_FILE} must be gitignored`);
  }
}

// ── 16. Rolled-back updates, regular files, retired entries, base retries ──
{
  const install = makeInstall([V1, V2]);
  const { dir, g, commits } = install;
  const [c1, c2] = commits;
  try {
    const v1Blob = g('rev-parse', `${c1}:${FILE}`);
    const v2Blob = g('rev-parse', `${c2}:${FILE}`);

    // An update (here a forced one, which records no merge) and its rollback.
    // The update commit stays in history, but rollback put back what the
    // backup had: the ancestor is v1 again, so a retry still merges v2's change.
    g('branch', BACKUP_1);
    g('checkout', c2, '--', 'sys/');
    g('commit', '-qm', 'chore: auto-update system files to v2');
    g('checkout', BACKUP_1, '--', 'sys/');
    g('commit', '-qm', `chore: rollback system files from ${BACKUP_1}`);
    write(dir, FILE, LOCAL1);
    const [retry] = mergeSystemOverlays([FILE], c2, { root: dir });
    if (overlayBaseBlob(FILE, c2, { git: g }) === v1Blob && retry.status === 'merged' && String(retry.content) === MERGED2) {
      pass('a rolled-back update is no ancestor: the retry merges its changes instead of reading them as reverts');
    } else {
      fail(`after rollback: base ${overlayBaseBlob(FILE, c2, { git: g })}, ${retry.status}`);
    }
    g('branch', '-D', BACKUP_1);
    if (overlayBaseBlob(FILE, c2, { git: g }) !== v2Blob) {
      pass('with the rolled-back backup branch gone, the starting point is used, never the undone update');
    } else {
      fail('the undone update\'s blob must not be the ancestor');
    }

    // A file the update no longer manages is kept, even where the target still
    // has it: nothing would stage a merge written into it.
    const [retired] = mergeSystemOverlays([FILE], c2, { root: dir, retired: new Set([FILE]) });
    if (retired.status === 'kept' && /no longer ships it as a system file/.test(retired.reason)) {
      pass('an edited overlay the update no longer manages is reported and kept');
    } else {
      fail(`retired overlay: ${JSON.stringify(retired)}`);
    }

    // Upstream turns the file into a symbolic link: never merged as text.
    const linkTarget = join(dir, 'link-target.tmp');
    writeFileSync(linkTarget, 'other.txt');
    const linkBlob = g('hash-object', '-w', linkTarget);
    rmSync(linkTarget);
    g('checkout', '-q', '-f', 'upstream');
    g('update-index', '--cacheinfo', `120000,${linkBlob},${FILE}`);
    g('commit', '-qm', 'upstream makes a.txt a link');
    const linkCommit = g('rev-parse', 'HEAD');
    g('checkout', '-q', '-f', 'main');
    write(dir, FILE, LOCAL1);
    const [linked] = mergeSystemOverlays([FILE], linkCommit, { root: dir });
    if (linked.status === 'kept' && /symbolic link/.test(linked.reason)) {
      pass('an overlay upstream ships as a symbolic link is kept, not merged');
    } else {
      fail(`upstream link: ${JSON.stringify(linked)}`);
    }

    writeOverlayFile(FILE, 'merged\n', { root: dir });
    if (read(dir, FILE) === 'merged\n' && lstatSync(join(dir, FILE)).isFile()) {
      pass('merged text replaces a regular file');
    } else {
      fail('writeOverlayFile did not write a regular file');
    }
    let canLink = true;
    try {
      symlinkSync('other.txt', join(dir, 'sys', 'link.txt'));
    } catch {
      canLink = false;
    }
    if (canLink) {
      const err = threw(() => writeOverlayFile('sys/link.txt', 'merged\n', { root: dir }));
      const [localLink] = mergeSystemOverlays(['sys/link.txt'], c2, { root: dir });
      if (err && /not a regular file/.test(err.message) && read(dir, 'sys/other.txt') === 'other\n'
          && localLink.status === 'kept' && /not a regular file/.test(localLink.reason)) {
        pass('merged text is never written through a link, and a local link is never merged');
      } else {
        fail(`link destination: ${err?.message} ${JSON.stringify(localLink)}`);
      }
      // A saved copy goes back over a link left at the path, not through it
      // (the bootstrap failure path uses this too).
      const linkCopy = saveOverlayArtifact(join(overlayArtifactRoot(dir), BACKUP_3), 'sys/link.txt', { content: 'saved\n' });
      const notRestored = restoreOverlayCopies([{ file: 'sys/link.txt', copy: linkCopy }], { root: dir });
      if (notRestored.length === 0 && !lstatSync(join(dir, 'sys', 'link.txt')).isSymbolicLink()
          && read(dir, 'sys/link.txt') === 'saved\n' && read(dir, 'sys/other.txt') === 'other\n') {
        pass('a saved overlay copy replaces a link at its path instead of writing through it');
      } else {
        fail(`restore over a link: ${JSON.stringify(notRestored)} ${read(dir, 'sys/other.txt')}`);
      }
      rmSync(join(overlayArtifactRoot(dir), BACKUP_3), { recursive: true, force: true });
    } else {
      console.log('  (skipped: this system cannot create symbolic links)');
    }

    // A base the update could not record is saved, and written before the
    // next merge; while it still cannot be written, that update stops.
    const lock = join(dir, '.git', 'refs', 'career-ops', 'overlay-base.lock');
    mkdirSync(dirname(lock), { recursive: true });
    writeFileSync(lock, '');
    const entries = new Map([[FILE, v2Blob]]);
    const recorded = recordOverlayBase(entries, { root: dir });
    const blocked = threw(() => settleOverlayBase({ root: dir }));
    rmSync(lock);
    const settled = settleOverlayBase({ root: dir });
    if (recorded.error && recorded.saved && blocked && /The bases it needs are in .*base-retry\.json/.test(blocked.message)
        && settled === true && g('rev-parse', `${OVERLAY_BASE_REF}:${FILE}`) === v2Blob
        && settleOverlayBase({ root: dir }) === false) {
      pass('a failed base write is saved, blocks the next merge until written, then clears');
    } else {
      fail(`base retry: ${JSON.stringify({ error: recorded.error?.message, saved: recorded.saved, blocked: blocked?.message, settled })}`);
    }

    // The v2 update paired v1, then saved v2's bases when its ref write
    // failed. The next update settles them before it pairs its own backup, so
    // rolling that update back restores v2's bases, not v1's.
    const retryFile = join(overlayArtifactRoot(dir), 'base-retry.json');
    const failV2Record = () => {
      writeOverlayBase(new Map([[FILE, v1Blob]]), { root: dir });
      pairOverlayBase(BACKUP_2, { root: dir });
      writeFileSync(lock, '');
      try {
        recordOverlayBase(new Map([[FILE, v2Blob]]), { root: dir });
      } finally {
        rmSync(lock);
      }
    };
    failV2Record();
    settleOverlayBase({ root: dir });
    pairOverlayBase(BACKUP_3, { root: dir });
    if (g('rev-parse', `${overlayBaseRefForBackup(BACKUP_3)}:${FILE}`) === v2Blob && !existsSync(retryFile)) {
      pass('a saved base is settled before the next backup is paired, so the pair holds it');
    } else {
      fail(`pair after a failed record: ${g('rev-parse', `${overlayBaseRefForBackup(BACKUP_3)}:${FILE}`)}`);
    }

    // Rolling v2 back while its bases are only in the retry file: a file
    // rollback left at v2 keeps v2's base, and no retry file is left for a
    // later apply to write over the restored ref.
    failV2Record();
    settleOverlayBase({ root: dir });
    restoreOverlayBase(BACKUP_2, { git: g, root: dir, keep: [FILE] });
    const keptV2 = g('rev-parse', `${OVERLAY_BASE_REF}:${FILE}`) === v2Blob;
    failV2Record();
    settleOverlayBase({ root: dir });
    restoreOverlayBase(BACKUP_2, { git: g, root: dir });
    const restoredV1 = g('rev-parse', `${OVERLAY_BASE_REF}:${FILE}`) === v1Blob;
    if (keptV2 && restoredV1 && !existsSync(retryFile) && settleOverlayBase({ root: dir }) === false) {
      pass('rollback keeps saved bases for files it leaves as updated, restores the rest, and leaves no retry to settle');
    } else {
      fail(`rollback over a saved base: kept v2 ${keptV2}, restored v1 ${restoredV1}, retry left ${existsSync(retryFile)}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 17. An install with history unrelated to upstream has no ancestor ──
{
  // The install's first commit already holds the customization. Taking that
  // commit as the ancestor would read the file as unedited and check
  // upstream's version out over it; with no ancestor, it is kept.
  const { dir, g } = makeUpdaterRepo({ prefix: 'co-overlay-unrelated-', includeRoot: true });
  try {
    write(dir, FILE, LOCAL1);
    g('add', '-A');
    g('commit', '-qm', 'copied install, customized');
    g('checkout', '-q', '--orphan', 'upstream');
    write(dir, FILE, V2);
    g('add', '-A');
    g('commit', '-qm', 'upstream v2');
    const target = g('rev-parse', 'HEAD');
    g('checkout', '-q', '-f', 'main');
    const [result] = mergeSystemOverlays([FILE], target, { root: dir });
    if (overlayBaseBlob(FILE, target, { git: g }) === null && result.status === 'kept'
        && /no earlier upstream version/.test(result.reason) && read(dir, FILE) === LOCAL1) {
      pass('unrelated history: the install\'s own first commit is never the ancestor; the overlay is kept');
    } else {
      fail(`unrelated history: ${JSON.stringify({ ...result, content: undefined })}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ── 18. A resolution that conflicts with a newer target keeps the file's identity ──
{
  const W2 = lines('A', 'B', 'C', 'D', 'E', 'F', 'G up2');
  const W3 = lines('A', 'B', 'C', 'D', 'E', 'F', 'G up3');
  const R2 = lines('A', 'B', 'C', 'D', 'E', 'F', 'G local and up2');
  const R3 = lines('A', 'B', 'C', 'D', 'E', 'F', 'G local and up3');
  const install = makeInstall([V1, W2, W3]);
  const { dir, commits } = install;
  const [, c2, c3] = commits;
  try {
    write(dir, FILE, LOCAL1);
    // apply() records each conflict as below: `local` is the file's own blob.
    const recordConflict = (r, backup) => {
      const merge = saveOverlayArtifact(join(overlayArtifactRoot(dir), backup), FILE, { content: r.content, suffix: '.merge' });
      return { [FILE]: { local: r.worktree, upstream: r.upstream, merge } };
    };
    const [first] = mergeSystemOverlays([FILE], c2, { root: dir });
    let pending = recordConflict(first, BACKUP_2);
    writeFileSync(pending[FILE].merge, R2);
    // v3 changes the line the v2 resolution touched: a second conflict, with
    // the file itself still as the user left it.
    const [second] = mergeSystemOverlays([FILE], c3, { root: dir, pending });
    pending = recordConflict(second, BACKUP_3);
    writeFileSync(pending[FILE].merge, R3);
    const [unchanged] = mergeSystemOverlays([FILE], c3, { root: dir, pending });
    write(dir, FILE, `${LOCAL1}extra\n`);
    const [edited] = mergeSystemOverlays([FILE], c3, { root: dir, pending });
    write(dir, FILE, LOCAL1);
    if (first.status === 'conflict' && second.status === 'conflict' && second.content !== undefined
        && second.worktree === first.worktree && second.local !== second.worktree
        && unchanged.status === 'merged' && String(unchanged.content) === R3
        && edited.status === 'conflict' && /does not have those changes/.test(edited.reason)) {
      pass('after a resolution conflicts again, the unchanged file is accepted with the new resolution; a separate edit is not');
    } else {
      fail(`second conflict: ${JSON.stringify([first, second, unchanged, edited].map((r) => ({ ...r, content: undefined })))}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const source = readFileSync(join(ROOT, 'update-system.mjs'), 'utf-8');
  if (/overlayPending\[r\.file\] = \{ local: r\.worktree, upstream: r\.upstream, merge \}/.test(source)) {
    pass('apply() records the file\'s own blob for a pending conflict, not the merge input');
  } else {
    fail('apply() must record r.worktree as the pending local blob');
  }
}
