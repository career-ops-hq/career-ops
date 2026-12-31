#!/usr/bin/env node
/**
 * updater-apply-e2e-pack-files.test.mjs — which pack files apply() keeps (#5951).
 *
 *   - `--force` does not overwrite a file templates.lock records for a template
 *     pack, and the prune does not delete one
 *   - a pack file no readable record names is any other local file: a plain
 *     update keeps it, `--force` replaces it, and both save a .bak
 *   - the template install lock is held while templates/ is checked out
 *
 * When an update waits or stops for a pack: updater-apply-e2e-pack-lock.test.mjs.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { pass, fail } from './helpers.mjs';
import { publishPackRelease, updaterApplyFixture } from './helpers/updater-apply-fixture.mjs';

const base = mkdtempSync(join(tmpdir(), 'co-apply-pack-files-'));

console.log('\n🧪 Testing which template pack files apply keeps...');

try {
  const fixture = updaterApplyFixture(base);
  const { git, tail, inst, PACK_DIR, RETIRED_PACK_FILE, reset, mockLog, run, versionOf, next } = fixture;
  const { PACK_FILE, mine, lock, packLock, forceApply } = publishPackRelease(fixture);

  const dataRoot = join(base, 'pack-data-root');
  mkdirSync(dataRoot);
  for (const [label, lockDir, key] of [
    ['in the checkout', inst, '.'],
    ['in a separate data root', dataRoot, '../inst'],
  ]) {
    mkdirSync(join(inst, dirname(PACK_FILE)), { recursive: true });
    writeFileSync(join(inst, PACK_FILE), mine);
    writeFileSync(join(lockDir, 'templates.lock'), lock(key));
    const r = forceApply(lockDir);
    const out = r.stdout + r.stderr;
    const kept = existsSync(join(inst, PACK_FILE)) ? readFileSync(join(inst, PACK_FILE), 'utf-8') : null;
    const committed = git(inst, 'ls-tree', '--name-only', 'HEAD', '--', PACK_FILE);
    if (r.status === 0 && kept === mine && versionOf(inst) === next && committed === ''
      && !existsSync(join(inst, `${PACK_FILE}.bak`)) && out.includes(`Keeping installed template pack file(s): ${PACK_FILE}`)) {
      pass(`--force keeps an installed pack file a release also ships, with templates.lock ${label} (#5951)`);
    } else {
      fail(`--force did not keep the installed pack file, templates.lock ${label} (status ${r.status}, file ${JSON.stringify(kept)}) ${tail(r)}`);
    }
    if (existsSync(join(inst, RETIRED_PACK_FILE)) && !out.includes(`Pruned stale system file: ${RETIRED_PACK_FILE}`)) {
      pass(`an installed pack file upstream no longer ships is not pruned, with templates.lock ${label} (#5951)`);
    } else {
      fail(`an installed pack file was pruned as stale, templates.lock ${label} ${tail(r)}`);
    }
    rmSync(join(lockDir, 'templates.lock'), { force: true });
    rmSync(join(inst, PACK_DIR), { recursive: true, force: true });
    reset(inst);
  }

  // A pack file no readable record names is any other local file: kept with a
  // .bak, and replaced by --force, which is what --force is for.
  for (const [label, otherRoot] of [['is missing', null], ['is in another data root', dataRoot]]) {
    for (const force of [false, true]) {
      mkdirSync(join(inst, dirname(PACK_FILE)), { recursive: true });
      writeFileSync(join(inst, PACK_FILE), mine);
      if (otherRoot) writeFileSync(join(otherRoot, 'templates.lock'), lock('../inst'));
      const r = force ? forceApply(inst) : run(inst, ['apply', '--confirm', '--channel', 'main'], { CAREER_OPS_ROOT: inst, CAREER_OPS_DATA_DIR: '' });
      const read = (f) => (existsSync(join(inst, f)) ? readFileSync(join(inst, f), 'utf-8') : null);
      const wanted = force ? '<h1>upstream\'s file</h1>\n' : mine;
      if (r.status === 0 && read(PACK_FILE) === wanted && read(`${PACK_FILE}.bak`) === mine
        && (r.stdout + r.stderr).includes(`${PACK_FILE}  (local copy saved: ${PACK_FILE}.bak)`)) {
        pass(`${force ? '--force replaces' : 'a plain update keeps'} a pack file whose templates.lock ${label}, and saves a .bak (#5951)`);
      } else {
        fail(`${force ? '--force' : 'a plain update'} with a pack file whose templates.lock ${label}: status ${r.status}, file ${JSON.stringify(read(PACK_FILE))}, .bak ${JSON.stringify(read(`${PACK_FILE}.bak`))} ${tail(r)}`);
      }
      rmSync(join(dataRoot, 'templates.lock'), { force: true });
      rmSync(join(inst, PACK_DIR), { recursive: true, force: true });
      reset(inst);
    }
  }

  const held = readFileSync(mockLog, 'utf-8').match(/pack lock held: \w+/g) || [];
  if (held.length > 0 && held.every((l) => l.endsWith('true')) && !existsSync(packLock)) {
    pass('the template install lock is held while templates/ is checked out, and released afterwards (#5951)');
  } else {
    fail(`the template install lock was not held through the checkout, or was left behind (${JSON.stringify(held)}, left: ${existsSync(packLock)})`);
  }
} finally {
  rmSync(base, { recursive: true, force: true });
}
