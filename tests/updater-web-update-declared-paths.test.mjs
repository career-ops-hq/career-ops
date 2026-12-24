#!/usr/bin/env node
/**
 * updater-web-update-declared-paths.test.mjs — the opt-in web/ update (#3269)
 * and the paths an install declares as its own in config/local-paths.txt.
 *
 * web/ is replaced as one unit: a tracked file becomes the target's, install
 * and build output stays with the old tree and is deleted with it, and an
 * ignored file where the target ships one is replaced. A declared path is
 * user-owned (DATA_CONTRACT.md "The Rule"), so the update defers instead.
 * First the matching rule on its own, then the plan on a small repository,
 * then `apply --include-web --confirm` end to end on the fixture
 * updater-web-update-apply.test.mjs uses (tests/helpers/web-update-fixture.mjs).
 */
import { rmSync, existsSync, mkdirSync, writeFileSync, chmodSync, symlinkSync } from 'fs';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { pass, fail } from './helpers.mjs';
import { ROOT, fixtureBase, createUpstreamFixture } from './helpers/web-update-fixture.mjs';

const fb = fixtureBase('co-web-declared-');
const { base, gitEnv, git, read, tail } = fb;
// chmod 000 keeps nobody out on Windows, and not root anywhere.
const canLock = process.platform !== 'win32' && process.getuid?.() !== 0;

console.log('\n🧪 web/ update: paths declared in config/local-paths.txt are never deleted or replaced');

try {
  const webLib = await import(pathToFileURL(join(ROOT, 'lib', 'update-web.mjs')).href);
  const updater = await import(pathToFileURL(join(ROOT, 'update-system.mjs')).href);
  const { userOwnedAmong } = webLib;

  // ── 1. the matching rule ────────────────────────────────────────
  const dir = join(base, 'rule');
  mkdirSync(join(dir, 'web', '.next', 'mine'), { recursive: true });
  writeFileSync(join(dir, 'web', '.next', 'notes.txt'), 'mine\n');
  const same = (p) => p;
  const lower = (p) => p.toLowerCase();
  const among = (userPaths, entries, fold = same) => JSON.stringify(userOwnedAmong(dir, userPaths, entries, fold));
  const entries = ['web/.next/', 'web/node_modules/', 'web/next-env.d.ts', 'web/.env', 'web/src/old.ts'];
  const cases = [
    // A file inside build output: named when it is there, not when it is not.
    [['web/.next/notes.txt'], '["web/.next/notes.txt"]'],
    [['web/.next/gone.txt'], '[]'],
    // A directory prefix inside it, and one that covers the entry or all of web/.
    [['web/.next/mine/'], '["web/.next/mine/"]'],
    [['web/.next/'], '["web/.next/"]'],
    [['web/'], JSON.stringify([...entries].sort())],
    // An exact path is one path, a directory included; it claims no neighbour
    // that shares its start.
    [['web/.next'], '["web/.next/"]'],
    [['web/.env'], '["web/.env"]'],
    [['web/src/old.ts'], '["web/src/old.ts"]'],
    [['web/.envelope', 'web/.nex', 'web/next-env.d.ts.bak', 'cv.md', 'web/src/app/page.tsx'], '[]'],
  ];
  const wrong = cases.filter(([userPaths, want]) => among(userPaths, entries) !== want).map(([userPaths]) => `${userPaths} -> ${among(userPaths, entries)}`);
  // Folding is the comparison's only: the declared spelling is the one on
  // disk, and the entry is spelled as a case-insensitive filesystem may list it.
  const folded = among(['web/.next/notes.txt', 'web/.env'], ['web/.NEXT/', 'web/.ENV'], lower);
  const unfolded = among(['web/.next/notes.txt', 'web/.env', 'web/.next/'], ['web/.NEXT/', 'web/.ENV']);
  if (wrong.length === 0 && folded === '["web/.ENV","web/.next/notes.txt"]' && unfolded === '[]') {
    pass('a declared path is matched like the user layer: an exact path (a directory included) or a directory prefix, inside or over an entry, folded only where the filesystem folds');
  } else fail(`declared paths matched wrongly: ${JSON.stringify(wrong)} folded ${folded} unfolded ${unfolded}`);

  // A declared path that cannot be looked at is not taken for an absent one.
  if (canLock) {
    const locked = join(dir, 'web', '.next', 'locked');
    mkdirSync(locked);
    writeFileSync(join(locked, 'notes.txt'), 'mine\n');
    chmodSync(locked, 0o000);
    let thrown = '';
    try {
      among(['web/.next/locked/notes.txt'], entries);
    } catch (err) {
      thrown = err.message;
    }
    chmodSync(locked, 0o700);
    if (/could not look at web\/\.next\/locked\/notes\.txt, which is declared as yours/.test(thrown)) pass('a declared path that cannot be looked at throws: it is not taken for an absent one');
    else fail(`an unreadable declared path was not reported: ${thrown || 'no error'}`);

    // The declaration file itself: absent means no declarations, out of reach does not.
    const install = join(base, 'unreadable-config');
    mkdirSync(join(install, 'config'), { recursive: true });
    const none = JSON.stringify(updater.localUserPaths(install));
    writeFileSync(join(install, 'config', 'local-paths.txt'), 'web/.next/notes.txt\n');
    chmodSync(join(install, 'config'), 0o000);
    let refused = '';
    try {
      updater.localUserPaths(install);
    } catch (err) {
      refused = err.code || err.message;
    }
    chmodSync(join(install, 'config'), 0o700);
    if (none === '[]' && refused === 'EACCES') pass('config/local-paths.txt: absent is no declarations, one that cannot be reached is an error');
    else fail(`unreachable declaration file: absent ${none}, unreachable ${refused || 'no error'}`);
  }

  // ── 2. the plan, on a small repository ──────────────────────────
  // web/node_modules/.keep is tracked, so git lists the ignored files beside
  // it one by one instead of the directory as a whole.
  const repo = join(base, 'repo');
  const put = (rel, text) => {
    mkdirSync(join(repo, rel, '..'), { recursive: true });
    writeFileSync(join(repo, rel), text);
  };
  put('web/.gitignore', 'node_modules\n.next\n');
  put('web/package.json', '{"name":"career-ops-web","version":"0.1.0"}\n');
  put('web/src/keep.ts', 'export const keep = 1;\n');
  put('web/src/changed.ts', 'export const v = 1;\n');
  put('web/src/dropped.ts', 'export const gone = true;\n');
  put('web/src/locked/edited.ts', 'export const mine = 1;\n');
  put('web/node_modules/.keep', '');
  // A tracked symlink whose target is missing, where symlinks can be made.
  let linked = false;
  try {
    symlinkSync('missing-target', join(repo, 'web', 'src', 'link'));
    linked = true;
  } catch { /* no symlinks here (Windows without the privilege): that case is skipped */ }
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '-A');
  git(repo, 'add', '-f', 'web/node_modules/.keep');
  git(repo, 'commit', '-q', '-m', 'installed');
  const installed = git(repo, 'rev-parse', 'HEAD');
  put('web/package.json', '{"name":"career-ops-web","version":"0.2.0"}\n');
  put('web/src/changed.ts', 'export const v = 2;\n');
  git(repo, 'rm', '-q', 'web/src/dropped.ts');
  if (linked) git(repo, 'rm', '-q', 'web/src/link');
  git(repo, 'commit', '-q', '-am', 'target');
  const target = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'reset', '-q', '--hard', installed);
  put('web/node_modules/notes.txt', 'mine, beside a tracked file\n');
  put('web/node_modules/pkg/index.js', 'module.exports = 1;\n');
  put('web/.next/BUILD_ID', '0.1.0\n');
  // Build output no ignore rule covers: untracked, not ignored.
  put('web/dist/notes.txt', 'mine, in output git does not ignore\n');

  let declared = [];
  const ctx = webLib.createWebUpdateContext({
    root: repo, dataRoot: repo, env: gitEnv, locallyModified: () => [], userPaths: () => declared, log: () => {}, warn: () => {},
  });
  const planFor = (userPaths) => {
    declared = userPaths;
    return webLib.planWebUpdate(ctx, target);
  };
  const free = planFor([]);
  const nested = planFor(['web/node_modules/notes.txt']);
  if (free.action === 'ready' && free.retained.includes('node_modules/notes.txt') && !free.carried.some((entry) => entry.startsWith('node_modules/'))
    && nested.action === 'blocked' && JSON.stringify(nested.userOwned) === '["web/node_modules/notes.txt"]') {
    pass('an ignored file beside a tracked one in web/node_modules stays with the old tree, not carried into the tree npm ci clears; declared, it blocks the plan');
  } else fail(`nested install output: ${JSON.stringify({ free: [free.action, free.retained, free.carried], nested: [nested.action, nested.userOwned] })}`);

  // Output is output whether git ignores it or not, and whether the file in
  // it is tracked or not: none of it is carried, and the install clears it.
  const unignored = planFor(['web/dist/notes.txt']);
  const trackedOutput = planFor(['web/node_modules/.keep']);
  if (free.retained.includes('dist/') && !free.carried.some((entry) => entry.startsWith('dist'))
    && unignored.action === 'blocked' && JSON.stringify(unignored.userOwned) === '["web/dist/notes.txt"]'
    && trackedOutput.action === 'blocked' && JSON.stringify(trackedOutput.userOwned) === '["web/node_modules/.keep"]') {
    pass('install and build output git does not ignore is not carried either, and a declared file in it, or a tracked one the target ships unchanged, blocks the plan');
  } else fail(`unignored and tracked output: ${JSON.stringify({ free: [free.retained, free.carried], unignored: [unignored.action, unignored.userOwned], trackedOutput: [trackedOutput.action, trackedOutput.userOwned] })}`);

  // A symlink whose target is missing is on disk all the same: declared, it
  // blocks the plan when the target drops it; edited, it is a local change.
  if (linked) {
    const dangling = planFor(['web/src/link']);
    rmSync(join(repo, 'web', 'src', 'link'));
    symlinkSync('another-missing-target', join(repo, 'web', 'src', 'link'));
    const edited = planFor([]);
    git(repo, 'checkout', '-q', '--', 'web/src/link');
    if (dangling.action === 'blocked' && JSON.stringify(dangling.userOwned) === '["web/src/link"]'
      && edited.action === 'blocked' && JSON.stringify(edited.localChanges) === '["web/src/link"]') {
      pass('a tracked symlink whose target is missing counts as on disk: declared, it blocks the plan, and edited, it is a local change');
    } else fail(`dangling symlink: ${JSON.stringify({ dangling: [dangling.action, dangling.userOwned], edited: [edited.action, edited.localChanges] })}`);
  }

  const slashless = planFor(['web/.next']);
  if (slashless.action === 'blocked' && JSON.stringify(slashless.userOwned) === '["web/.next/"]') pass('a directory declared without a trailing slash is that directory: web/.next blocks the plan');
  else fail(`slashless directory declaration: ${JSON.stringify([slashless.action, slashless.userOwned])}`);

  // Tracked files: the one the target drops, the one it changes; not the one
  // it ships unchanged, nor one that is declared and not there.
  const tracked = planFor(['web/src/dropped.ts', 'web/src/changed.ts', 'web/src/keep.ts', 'web/src/never.ts']);
  const back = planFor(['web/src/dropped.ts']);
  if (tracked.action === 'blocked' && JSON.stringify(tracked.userOwned) === '["web/src/changed.ts","web/src/dropped.ts"]' && tracked.localChanges.length === 0
    && webLib.planWebUpdate(ctx, target, { rollback: true }).action === 'blocked' && back.reason.includes('declared as yours')) {
    pass('a declared tracked file the target changes or drops blocks the plan, for an update and a rollback; one the target ships unchanged does not');
  } else fail(`declared tracked files: ${JSON.stringify([tracked.action, tracked.userOwned, tracked.localChanges, back.reason])}`);

  // Through the transaction: deferred before anything is stopped or moved.
  declared = ['web/node_modules/notes.txt', 'web/src/dropped.ts'];
  const result = await webLib.updateWebComponent(ctx, { source: target, label: 'test', message: () => 'web/ update' });
  if (result.status === 'deferred' && git(repo, 'rev-parse', 'HEAD') === installed && git(repo, 'status', '--porcelain', '--untracked-files=no') === ''
    && read(join(repo, 'web', 'node_modules', 'notes.txt')) === 'mine, beside a tracked file\n' && existsSync(join(repo, 'web', 'src', 'dropped.ts'))) {
    pass('the update defers on them and changes nothing: HEAD, the tracked files and the declared files are as they were');
  } else fail(`deferral through the transaction: ${JSON.stringify({ status: result.status, reason: result.reason })}`);

  // A tracked file that cannot be looked at is not taken for a missing one:
  // git still lists it as differing, and an edit to it must not be swapped away.
  if (canLock) {
    declared = [];
    writeFileSync(join(repo, 'web', 'src', 'locked', 'edited.ts'), 'export const mine = 2; // my edit\n');
    chmodSync(join(repo, 'web', 'src', 'locked'), 0o000);
    let planned = '';
    let hidden;
    try {
      planned = webLib.planWebUpdate(ctx, target).action;
      hidden = await webLib.updateWebComponent(ctx, { source: target, label: 'test', message: () => 'web/ update' });
    } catch (err) {
      planned = `threw: ${err.message}`;
      hidden = hidden || await webLib.updateWebComponent(ctx, { source: target, label: 'test', message: () => 'web/ update' });
    } finally {
      chmodSync(join(repo, 'web', 'src', 'locked'), 0o700);
    }
    if (/^threw: could not look at web\/src\/locked\/edited\.ts/.test(planned) && hidden.status === 'deferred' && /could not inspect web\//.test(hidden.reason)
      && read(join(repo, 'web', 'src', 'locked', 'edited.ts')) === 'export const mine = 2; // my edit\n' && git(repo, 'rev-parse', 'HEAD') === installed) {
      pass('a tracked file under web/ that cannot be looked at is not taken for a missing one: the plan throws, the update defers, and the edit stays');
    } else fail(`unreadable tracked file: plan ${planned}, update ${JSON.stringify({ status: hidden?.status, reason: hidden?.reason })}`);
    git(repo, 'checkout', '-q', '--', 'web/src/locked/edited.ts');
  }

  // ── 3. the CLI, end to end ──────────────────────────────────────
  const fx = createUpstreamFixture(fb);
  const { inst, installedWeb, releaseWeb, cli, webAt, diskIs, reset } = fx;
  const declaration = join(inst, 'config', 'local-paths.txt');
  const notes = join(inst, 'web', '.next', 'notes.txt');
  {
    reset();
    writeFileSync(notes, 'my own notes, kept in build output\n');
    mkdirSync(join(inst, 'config'), { recursive: true });
    // The second is a tracked file release 1 deletes.
    writeFileSync(declaration, '# mine\nweb/.next/notes.txt\nweb/src/old-only.ts\n');
    const deferred = cli(['apply', '--include-web', '--confirm']);
    const kept = existsSync(notes) && read(notes) === 'my own notes, kept in build output\n' && existsSync(join(inst, 'web', 'src', 'old-only.ts'));
    if (deferred.status === 4 && /declared as yours are where the update would delete or replace them/.test(deferred.stderr)
      && /Paths declared as yours \(config\/local-paths\.txt\)[^\n]*\n\s+web\/\.next\/notes\.txt\n\s+web\/src\/old-only\.ts/.test(deferred.stderr)
      && kept && webAt() === installedWeb && diskIs(installedWeb)) {
      pass('a declared file inside web/.next and a declared tracked file the release deletes: apply --include-web defers (exit 4), lists both, and leaves them and web/ as they were');
    } else fail(`declared files under web/: exit ${deferred.status}, kept ${kept} ${tail(deferred)}`);

    // Moved out, and the shipped file no longer declared, the same command goes through.
    rmSync(notes, { force: true });
    rmSync(declaration, { force: true });
    const applied = cli(['apply', '--include-web', '--confirm']);
    if (applied.status === 0 && webAt() === releaseWeb && diskIs(releaseWeb)) pass('once the file is moved out and the shipped file no longer declared, the same command updates web/');
    else fail(`after clearing the declared paths: exit ${applied.status} ${tail(applied)}`);
  }
} catch (err) {
  fail(`web/ update declared-paths test crashed: ${err.stack || err.message}`);
}

rmSync(base, { recursive: true, force: true, maxRetries: 3 });
