#!/usr/bin/env node
/**
 * updater-apply-e2e-pack-lock.test.mjs — apply() while packs change, and when it must stop (#5951).
 *
 *   - a pack cannot be removed or added while an update runs, even the first
 *     update that brings the pack installer
 *   - an update refuses to run while a pack is being installed, when
 *     templates.lock cannot be read, and when it would replace a pack's folder
 *
 * Which pack files an update keeps: updater-apply-e2e-pack-files.test.mjs.
 */
import { spawnSync } from 'child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { pathToFileURL } from 'url';
import { pass, fail, ROOT } from './helpers.mjs';
import { tryAcquireDirLockSync } from '../lib/dir-lock.mjs';
import { publishPackRelease, updaterApplyFixture } from './helpers/updater-apply-fixture.mjs';

const base = mkdtempSync(join(tmpdir(), 'co-apply-pack-lock-'));

console.log('\n🧪 Testing apply against template pack changes...');

try {
  const fixture = updaterApplyFixture(base);
  const { git, tail, inst, installedSha, installedVersion, work, PACK_DIR, RETIRED_PACK_FILE, publish, reset, mockLog, run, versionOf, state, before, next } = fixture;
  const { PACK_FILE, mine, lock, target, packLock, forceApply } = publishPackRelease(fixture);

  // A recorded pack file that is gone from disk is checked out like any other.
  // Removing the pack before the update has committed it would take it away again.
  {
    writeFileSync(join(inst, 'templates.lock'), lock('.'));
    const removeScript = `const { removePack } = await import(${JSON.stringify(pathToFileURL(join(ROOT, 'lib/templates-install.mjs')).href)});
      try { removePack(${JSON.stringify(inst)}, 'e2e-pack', { force: true }); console.log('removed'); } catch (err) { console.log('refused: ' + err.message); }`;
    const r = run(inst, ['apply', '--force', '--confirm', '--channel', 'main'], { CAREER_OPS_ROOT: inst, CAREER_OPS_DATA_DIR: '', CO_TEST_REMOVE_PACK: removeScript });
    const removal = readFileSync(mockLog, 'utf-8').match(/remove during install: .*/)?.[0] || '';
    if (/^remove during install: refused: .*in use by another/.test(removal) && r.status === 0 && (r.stdout + r.stderr).includes('Update complete') && existsSync(join(inst, PACK_FILE))) {
      pass('a pack cannot be removed until the update has checked what it installed (#5951)');
    } else {
      fail(`a pack was removed under a running update (${JSON.stringify(removal)}, status ${r.status}) ${tail(r)}`);
    }
    rmSync(join(inst, 'templates.lock'), { force: true });
    rmSync(join(inst, PACK_DIR), { recursive: true, force: true });
    reset(inst);
  }

  // The first update that brings the installer: neither it nor the modules it
  // locks with are on disk when the update starts. The pack holds a path
  // upstream retired and git still tracks, which is what the prune deletes.
  {
    git(work, 'rm', '-q', '-r', PACK_DIR);
    git(work, 'commit', '-q', '-m', `release ${next}, with nothing in the pack folder`);
    git(work, 'push', '-q', '--force', 'origin', 'HEAD:refs/heads/main');
    const installerFiles = ['templates.mjs', 'lib/templates-install.mjs', 'lib/dir-lock.mjs', 'lib/lock-path.mjs'];
    git(inst, 'rm', '-q', ...installerFiles);
    git(inst, 'commit', '-q', '-m', 'a release from before template packs');
    rmSync(join(inst, PACK_DIR), { recursive: true, force: true });
    const pack = join(base, 'pack');
    for (const [rel, body] of Object.entries({
      'pack.json': JSON.stringify({
        packVersion: 1, id: 'e2e-pack', name: 'career-ops-template-e2e-pack', displayName: 'E2E', description: 'd', author: 'a', license: 'MIT', version: '0.1.0',
        templates: [{ id: 'retired', displayName: 'R', kind: 'cv', ats: true, atsRisk: 'none', files: { cv: 'templates/cv-template.retired.html' }, previews: { cv: 'previews/a.png' } }],
      }),
      'templates/cv-template.retired.html': '<html><body><h1>{{NAME}}</h1><h2>{{SECTION_EXPERIENCE}}</h2>{{EXPERIENCE}}<h2>{{SECTION_EDUCATION}}</h2>{{EDUCATION}}</body></html>',
      'previews/a.png': 'x',
    })) {
      mkdirSync(dirname(join(pack, rel)), { recursive: true });
      writeFileSync(join(pack, rel), body);
    }
    // Only once the update has checked the installer out. This tree's copy of
    // it runs, because the fixture has no node_modules for its own to import.
    const addScript = `import { cpSync, existsSync, mkdtempSync } from 'node:fs';
      if (!existsSync(${JSON.stringify(join(inst, 'lib/templates-install.mjs'))})) throw new Error('no installer yet');
      const { installPack } = await import(${JSON.stringify(pathToFileURL(join(ROOT, 'lib/templates-install.mjs')).href)});
      const clone = () => { const d = mkdtempSync(${JSON.stringify(join(base, 'clone-'))}); cpSync(${JSON.stringify(pack)}, d, { recursive: true }); return d; };
      try { installPack(${JSON.stringify(inst)}, { repoUrl: 'https://github.com/someone/career-ops-template-e2e-pack', sha: ${JSON.stringify('b'.repeat(40))}, clone }); console.log('added'); } catch (err) { console.log('refused: ' + err.message); }`;
    const r = run(inst, ['apply', '--force', '--confirm', '--channel', 'main'], { CAREER_OPS_ROOT: inst, CAREER_OPS_DATA_DIR: '', CO_TEST_ADD_PACK: addScript });
    const added = readFileSync(mockLog, 'utf-8').match(/add during update: .*/)?.[0] || '';
    if (/^add during update: refused: .*in use by another/.test(added) && r.status === 0 && (r.stdout + r.stderr).includes('Update complete')
      && installerFiles.every((f) => existsSync(join(inst, f))) && !existsSync(packLock)) {
      pass('a pack cannot be added while the first update that brings the installer runs (#5951)');
    } else {
      fail(`the first update did not lock out the installer it brought (${JSON.stringify(added)}, pack file: ${existsSync(join(inst, RETIRED_PACK_FILE))}, status ${r.status}) ${tail(r)}`);
    }
    const after = spawnSync(process.execPath, ['--input-type=module', '-e', addScript], { encoding: 'utf-8', env: { ...process.env, NODE_OPTIONS: '' } });
    if (after.stdout.trim() === 'added' && existsSync(join(inst, RETIRED_PACK_FILE))) {
      pass('the same pack can be added once that update has finished (#5951)');
    } else {
      fail(`the pack could not be added after the first update: ${after.stdout}${after.stderr}`);
    }
    git(work, 'push', '-q', '--force', 'origin', `${target}:refs/heads/main`);
    rmSync(join(inst, 'templates.lock'), { force: true });
    rmSync(join(inst, PACK_DIR), { recursive: true, force: true });
    reset(inst);
  }

  // An install in progress: its pack may not be in templates.lock yet.
  {
    const busy = tryAcquireDirLockSync(packLock, { staleMs: 30_000 });
    const r = forceApply(inst);
    const out = r.stdout + r.stderr;
    if (r.status !== 0 && /template pack is being installed or removed/.test(out) && !/No system file was updated/.test(out) && out.includes('templates.lock.lock') && state(inst) === before && existsSync(packLock)) {
      pass('an update refuses to run while a template pack is being installed, and leaves the checkout as it was (#5951)');
    } else {
      fail(`an update ran during a template pack install (status ${r.status}) ${tail(r)}`);
    }
    busy.release();
    reset(inst);
  }

  // A lock that cannot be read could be hiding pack files, so the update stops.
  writeFileSync(join(inst, 'templates.lock'), '{ not json');
  const r = forceApply(inst);
  if (r.status !== 0 && /templates\.lock .*Refusing to update/.test(r.stdout + r.stderr) && state(inst) === before) {
    pass('an unreadable templates.lock stops the update, and the checkout is left as it was (#5951)');
  } else {
    fail(`an unreadable templates.lock did not stop the update cleanly (status ${r.status}) ${tail(r)}`);
  }
  rmSync(join(inst, 'templates.lock'), { force: true });
  if (existsSync(packLock)) fail('a refused update left the template install lock behind (#5951)');
  else pass('a refused update releases the template install lock (#5951)');
  reset(inst);

  // A release that ships a FILE where the pack has its folder: checking it out
  // would delete the folder, so the update stops first.
  git(work, 'checkout', '-q', '--detach', installedSha);
  writeFileSync(join(work, 'VERSION'), `${next}\n`);
  git(work, 'rm', '-q', '-r', PACK_DIR);
  writeFileSync(join(work, PACK_DIR), 'a file\n');
  git(work, 'add', '-f', 'VERSION', PACK_DIR);
  git(work, 'commit', '-q', '-m', `release ${next}`);
  git(work, 'push', '-q', '--force', 'origin', 'HEAD:refs/heads/main');
  mkdirSync(join(inst, PACK_DIR), { recursive: true });
  writeFileSync(join(inst, PACK_FILE), mine);
  writeFileSync(join(inst, 'templates.lock'), lock('.'));
  const clash = forceApply(inst);
  if (clash.status !== 0 && /Cannot check out templates\/.*as a file/.test(clash.stdout + clash.stderr)
    && existsSync(join(inst, PACK_FILE)) && readFileSync(join(inst, PACK_FILE), 'utf-8') === mine && state(inst) === before) {
    pass('a release that ships a file in place of an installed pack folder is refused, even with --force (#5951)');
  } else {
    fail(`a release file replaced an installed pack folder (status ${clash.status}, kept: ${existsSync(join(inst, PACK_FILE))}) ${tail(clash)}`);
  }
  rmSync(join(inst, PACK_DIR), { recursive: true, force: true });

  // The pack folder moved elsewhere and linked back. The release writes another
  // file into it, for which git would replace the link with a real folder.
  if (process.platform !== 'win32') {
    publish(next);
    const moved = join(base, 'moved-pack');
    mkdirSync(moved);
    writeFileSync(join(moved, 'cv-template.e2e.html'), mine);
    symlinkSync(moved, join(inst, PACK_DIR));
    const linked = forceApply(inst);
    if (linked.status !== 0 && /Cannot check out .*symlinked folder/.test(linked.stdout + linked.stderr) && !/remove the pack/.test(linked.stdout + linked.stderr)
      && lstatSync(join(inst, PACK_DIR)).isSymbolicLink() && readFileSync(join(inst, PACK_FILE), 'utf-8') === mine && versionOf(inst) === installedVersion) {
      pass('a release that writes into a symlinked pack folder is refused, and the link stays (#5951)');
    } else {
      fail(`a symlinked pack folder was replaced (status ${linked.status}) ${tail(linked)}`);
    }
    rmSync(join(inst, PACK_DIR), { recursive: true, force: true });
  }
  rmSync(join(inst, 'templates.lock'), { force: true });
  reset(inst);
} finally {
  rmSync(base, { recursive: true, force: true });
}
