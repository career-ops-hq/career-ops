#!/usr/bin/env node
/**
 * updater-apply-e2e-guards.test.mjs — apply()'s high-stakes guards, run, not read.
 *
 * update-system.mjs apply() is not exported, so updater-migration-tests.mjs
 * pinned these guards with regexes over its source. A regex matches an
 * inverted or misplaced branch as readily as the right one, and fails on a
 * harmless rewording. Each check here runs the real `apply`
 * against a local upstream instead and asserts what the user would see:
 *
 *   - a target older than the installed version is refused, nothing changes (#3052)
 *   - a target that does not descend from what GitHub reports for the ref is
 *     refused, nothing changes (#3052)
 *   - the completion banner names the version that was installed (#3052)
 *   - uncommitted work is saved to a WIP stash ref before the update (#915)
 *   - a target path that did not materialize makes apply exit 1 with
 *     "Update incomplete", not "Update complete" (#1998)
 *   - a kept local edit to a system file stays out of the update commit (#2337)
 *   - the .gitignore and overlay writes, which run before `npm install`, work in
 *     an install with no js-yaml
 *
 * The template pack guards (#5951) are in updater-apply-e2e-pack-files.test.mjs
 * and updater-apply-e2e-pack-lock.test.mjs. The installation and upstream are
 * built by helpers/updater-apply-fixture.mjs.
 */
import { spawnSync } from 'child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { pass, fail } from './helpers.mjs';
import { updaterApplyFixture } from './helpers/updater-apply-fixture.mjs';

const base = mkdtempSync(join(tmpdir(), 'co-apply-guards-'));

console.log('\n🧪 Testing apply guards end to end against a local upstream...');

try {
  const {
    git, tail, inst, installedSha, installedVersion, maj, min, work, SYSTEM_FILE,
    NEW_SYSTEM_FILE, DIR_SYSTEM_FILE, USER_NOTE, bare, publish, reset, mockLog, refShaFile, env,
    apply, versionOf, state, before, next,
  } = updaterApplyFixture(base);

  // ── #3052: a target older than the installed version is refused ──────────
  {
    // X.0.0 has no older minor: the previous major is older too.
    if (min === 0 && maj === 0) throw new Error(`installed VERSION ${installedVersion} has no older version to publish`);
    publish(min > 0 ? `${maj}.${min - 1}.0` : `${maj - 1}.99.0`);
    const r = apply(inst);
    if (r.status !== 0 && /is older than installed .*refusing/.test(r.stdout + r.stderr) && !/Update complete/.test(r.stdout) && state(inst) === before) {
      pass('a target older than the installed version is refused and no tracked file changed (#3052)');
    } else {
      fail(`an older target was not refused cleanly (status ${r.status}) ${tail(r)}`);
    }
    reset(inst);
  }

  // ── #3052: a target that does not descend from the API's ref is refused ──
  {
    const target = publish(next);
    // A commit the fetch never sees: GitHub "reports" a main that the fetched
    // tree does not descend from.
    git(work, 'checkout', '-q', '--detach', installedSha);
    writeFileSync(join(work, 'e2e-unrelated.txt'), 'other\n');
    git(work, 'add', '-A');
    git(work, 'commit', '-q', '-m', 'unrelated');
    const reported = git(work, 'rev-parse', 'HEAD');
    writeFileSync(refShaFile, `${reported}\n`);
    const r = apply(inst);
    rmSync(refShaFile, { force: true });
    if (r.status !== 0 && /does not descend from upstream main/.test(r.stdout + r.stderr) && state(inst) === before) {
      pass('a target that does not descend from the ref GitHub reports is refused and no tracked file changed (#3052)');
    } else {
      fail(`a target off the reported ref was not refused cleanly (status ${r.status}) ${tail(r)}`);
    }
    // The refused run cut a backup branch named to the second; clear it so the
    // next run cannot collide with it.
    reset(inst);
    // Non-vacuity: with the API reporting the fetched commit itself, the same
    // target installs.
    writeFileSync(refShaFile, `${target}\n`);
    const ok = apply(inst);
    rmSync(refShaFile, { force: true });
    if (ok.status === 0 && git(inst, 'rev-parse', `HEAD:${SYSTEM_FILE}`) === git(bare, 'rev-parse', `${target}:${SYSTEM_FILE}`)) {
      pass('the same target installs when the reported ref matches it');
    } else {
      fail(`the matching target did not install (status ${ok.status}) ${tail(ok)}`);
    }
    reset(inst);
  }

  // ── #3052 banner and #915 WIP stash, on one successful update ────────────
  {
    publish(next);
    writeFileSync(join(inst, USER_NOTE), 'uncommitted edit\n');
    const r = apply(inst);
    const out = r.stdout + r.stderr;
    if (r.status === 0 && out.includes(`Update complete: v${installedVersion} → v${next}`)
      && versionOf(inst) === next) {
      pass('the completion banner names the installed target version (#3052)');
    } else {
      fail(`the completion banner did not report v${installedVersion} → v${next} (status ${r.status}) ${tail(r)}`);
    }
    let wip = null;
    try { wip = git(inst, 'show', `refs/backup-pre-update-wip/${installedVersion}:${USER_NOTE}`); } catch { /* reported below */ }
    if (wip === 'uncommitted edit') pass('uncommitted work is saved to the WIP stash ref before the update (#915)');
    else fail(`refs/backup-pre-update-wip/${installedVersion} does not hold the uncommitted edit (got ${JSON.stringify(wip)})`);
    if (readFileSync(join(inst, USER_NOTE), 'utf-8') === 'uncommitted edit\n') pass('the uncommitted edit itself is left in place');
    else fail('the update touched an uncommitted edit outside the manifest');
    reset(inst);
  }

  // ── #2337: an uncommitted local edit to a system file is kept out of the
  //    update commit ──────────────────────────────────────────────────────
  {
    publish(next);
    const local = `${readFileSync(join(inst, DIR_SYSTEM_FILE), 'utf-8')}\n<!-- this install's own uncommitted fix -->\n`;
    writeFileSync(join(inst, DIR_SYSTEM_FILE), local);
    const r = apply(inst);
    const out = r.stdout + r.stderr;
    const bak = join(inst, `${DIR_SYSTEM_FILE}.bak`);
    if (r.status === 0 && out.includes(`${DIR_SYSTEM_FILE}  (local copy saved: ${DIR_SYSTEM_FILE}.bak)`)
      && existsSync(bak) && readFileSync(bak, 'utf-8') === local
      && readFileSync(join(inst, DIR_SYSTEM_FILE), 'utf-8') === local
      && git(inst, 'rev-parse', `HEAD:${DIR_SYSTEM_FILE}`) === git(inst, 'rev-parse', `${installedSha}:${DIR_SYSTEM_FILE}`)
      && versionOf(inst) === next) {
      pass('a kept local edit stays on disk and out of the update commit, and the rest of the update lands (#2337)');
    } else {
      fail(`the kept local edit was committed, overwritten or blocked the update (status ${r.status}) ${tail(r)}`);
    }
    reset(inst);
    rmSync(join(inst, `${DIR_SYSTEM_FILE}.bak`), { force: true });
  }

  // ── #1998: a target path that did not materialize fails the update ───────
  {
    publish(next, { addFile: true });
    const r = apply(inst, { CO_TEST_DROP_FILE: NEW_SYSTEM_FILE });
    const out = r.stdout + r.stderr;
    const dropped = existsSync(mockLog) && readFileSync(mockLog, 'utf-8').includes(`dropped ${NEW_SYSTEM_FILE}`);
    if (dropped && r.status === 1 && out.includes(`Update incomplete: v${installedVersion} → v${next}`)
      && out.includes('  modes/pdf/') && !out.includes('Update complete')) {
      pass('a target path that did not materialize exits 1 with "Update incomplete", not "Update complete" (#1998)');
    } else {
      fail(`an unmaterialized target path did not fail the update (dropped: ${dropped}, status ${r.status}) ${tail(r)}`);
    }
    reset(inst);
  }

  // ── The writes apply() makes before `npm install` work without js-yaml ───
  // The fixture has no node_modules, like an install whose packages are missing
  // or older than the target needs. Both writes load their rename helper lazily,
  // and a helper that reaches js-yaml fails there.
  {
    // An ESM import, as the updater does: require.resolve() also reads NODE_PATH.
    const probe = spawnSync(process.execPath, ['--input-type=module', '-e', "await import('js-yaml')"], { cwd: inst, env, encoding: 'utf-8' });
    if (!/ERR_MODULE_NOT_FOUND/.test(probe.stderr)) fail(`the fixture can import js-yaml, so the next two checks prove nothing ${tail(probe)}`);

    const IGNORE_RULE = '/e2e-guards-ignored/';
    publish(next, { ignoreRule: IGNORE_RULE });
    const r = apply(inst);
    if (r.status === 0 && !/Could not reconcile \.gitignore/.test(r.stdout + r.stderr)
      && readFileSync(join(inst, '.gitignore'), 'utf-8').split(/\r?\n/).includes(IGNORE_RULE)) {
      pass('a new upstream .gitignore rule is appended when js-yaml is not installed');
    } else {
      fail(`the new .gitignore rule was not appended without js-yaml (status ${r.status}) ${`${r.stdout}${r.stderr}`.match(/Could not reconcile.*/)?.[0] ?? tail(r)}`);
    }
    reset(inst);
  }
  {
    // The local edit is at the top and the fixture release edits the end, so
    // the overlay merges cleanly. helpers.mjs pins CAREER_OPS_ROOT to a sandbox;
    // cleared here, the overlay list is read from the installation.
    publish(next);
    const overlayList = join(inst, 'config/system-overlay.txt');
    const LOCAL_LINE = '<!-- this install\'s overlay -->';
    writeFileSync(overlayList, `${SYSTEM_FILE}\n`);
    writeFileSync(join(inst, SYSTEM_FILE), `${LOCAL_LINE}\n${readFileSync(join(inst, SYSTEM_FILE), 'utf-8')}`);
    const r = apply(inst, { CAREER_OPS_ROOT: '' });
    const merged = readFileSync(join(inst, SYSTEM_FILE), 'utf-8');
    if (r.status === 0 && versionOf(inst) === next
      && merged.startsWith(LOCAL_LINE) && merged.includes(`<!-- fixture release ${next} -->`)) {
      pass('a declared overlay is merged when js-yaml is not installed');
    } else {
      fail(`the overlay merge failed without js-yaml (status ${r.status}) ${`${r.stdout}${r.stderr}`.match(/Update stopped while writing.*/)?.[0] ?? tail(r)}`);
    }
    rmSync(overlayList, { force: true });
    reset(inst);
  }

  // The preload, not a real curl or npm, answered the updater.
  {
    const calls = existsSync(mockLog) ? readFileSync(mockLog, 'utf-8') : '';
    if (/^curl .*\/git\/ref\/heads\/main$/m.test(calls) && /^exec npm install /m.test(calls)) pass('the updater\'s curl and npm calls were answered by the test preload');
    else fail(`the preload did not answer the updater's curl and npm calls: ${JSON.stringify(calls.slice(0, 300))}`);
  }
} finally {
  rmSync(base, { recursive: true, force: true });
}
