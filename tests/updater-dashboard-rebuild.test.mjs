/**
 * updater-dashboard-rebuild.test.mjs — when apply() rebuilds the compiled
 * dashboard, and what it names the binary.
 *
 * Two gaps this pins shut:
 *
 *   - A Go dependency bump changes only dashboard/go.mod and dashboard/go.sum.
 *     The rebuild trigger looked for `.go` files, so an install with a built
 *     binary kept the old dependency code through every such update.
 *   - `go build -o career-dashboard .` writes exactly that filename. On Windows
 *     the binary is career-dashboard.exe (build-dashboard.mjs), so the rebuild
 *     wrote a second, extension-less file and left the .exe stale, while the
 *     updater printed "dashboard binary rebuilt".
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dashboardBinaryName, dashboardBuildInputsChanged, targetRefForBackup } from '../update-system.mjs';
import { fail, pass, makeUpdaterRepo, rmSync, ROOT, sealProcessGitEnv } from './helpers.mjs';

sealProcessGitEnv();

function check(condition, passMessage, failMessage) {
  if (condition) pass(passMessage);
  else fail(failMessage);
}

console.log('\n🧪 Testing the updater dashboard rebuild trigger and binary name...');

for (const changed of [
  ['dashboard/go.sum'],
  ['dashboard/go.mod', 'dashboard/go.sum'],
  ['dashboard/main.go'],
  ['dashboard/internal/data/career.go'],
  ['', 'docs/SCRIPTS.md', 'dashboard/go.mod'],
]) {
  check(
    dashboardBuildInputsChanged(changed),
    `a change to ${changed.filter(Boolean).join(' + ')} triggers a rebuild`,
    `a change to ${changed.filter(Boolean).join(' + ')} did not trigger a rebuild`,
  );
}

for (const changed of [
  [],
  [''],
  ['dashboard/README.md'],
  ['go.sum', 'internal/go.mod'],
  ['dashboard/internal/testdata/go.sum.txt'],
  ['web/go.mod'],
]) {
  check(
    !dashboardBuildInputsChanged(changed),
    `a change to ${JSON.stringify(changed)} does not trigger a rebuild`,
    `a change to ${JSON.stringify(changed)} triggered a rebuild`,
  );
}

check(
  dashboardBinaryName('win32') === 'career-dashboard.exe',
  'the Windows rebuild writes career-dashboard.exe',
  `the Windows rebuild writes ${dashboardBinaryName('win32')}`,
);
for (const platform of ['darwin', 'linux', 'freebsd']) {
  check(
    dashboardBinaryName(platform) === 'career-dashboard',
    `the ${platform} rebuild writes career-dashboard`,
    `the ${platform} rebuild writes ${dashboardBinaryName(platform)}`,
  );
}

// Run only copied updaters in disposable repositories. The preload replaces
// go/npm at the process boundary, so no compiler, install or network is used.
const updaterSource = readFileSync(join(ROOT, 'update-system.mjs'), 'utf8');
const backup = 'backup-pre-update-1.0.0-20260101T000000Z';
for (const scenario of ['committed', 'staged', 'go-failure', 'removed-package', 'removed-source', 'release-failure', 'held-lock', 'no-backup', 'dirty']) {
  const { dir, g } = makeUpdaterRepo({ prefix: 'co-rollback-build-' });
  try {
    mkdirSync(join(dir, 'lib'));
    mkdirSync(join(dir, 'dashboard'));
    // An older updater cannot rebuild; recovery must not install it early.
    writeFileSync(join(dir, 'update-system.mjs'), scenario === 'go-failure'
      ? 'const SYSTEM_PATHS = ["update-system.mjs", "dashboard/", "package.json"];\nconsole.log("OLD_UPDATER_WITHOUT_REBUILD");\n' : updaterSource);
    const manifest = 'export const SYSTEM_PATHS = ["update-system.mjs", "lib/update-manifest.mjs", "dashboard/", "package.json"];\n';
    if (scenario !== 'go-failure') writeFileSync(join(dir, 'lib/update-manifest.mjs'), manifest);
    if (scenario !== 'removed-package') writeFileSync(join(dir, 'dashboard/main.go'), 'package main // backup\n');
    writeFileSync(join(dir, 'package.json'), '{"name":"backup"}\n');
    g('add', '-A');
    g('commit', '-qm', 'backup');
    if (scenario !== 'no-backup') g('branch', backup);
    writeFileSync(join(dir, 'update-system.mjs'), updaterSource);
    writeFileSync(join(dir, 'lib/update-manifest.mjs'), manifest);
    writeFileSync(join(dir, 'dashboard/main.go'), 'package main // target\n');
    if (scenario === 'removed-source') writeFileSync(join(dir, 'dashboard/extra.go'), 'package main\n');
    writeFileSync(join(dir, 'package.json'), '{"name":"target"}\n');
    g('add', '-A');
    if (scenario !== 'staged') g('commit', '-qm', 'target');
    if (scenario !== 'no-backup') g('update-ref', targetRefForBackup(backup), 'HEAD');
    // Mark the staged update as updater-owned, as apply() does off main.
    if (scenario === 'staged') {
      const tree = g('write-tree');
      const commit = g('commit-tree', tree, '-p', 'HEAD', '-m', 'staged update');
      g('update-ref', 'refs/career-ops/staged-update', commit);
    }
    const binary = join(dir, 'dashboard', dashboardBinaryName());
    writeFileSync(binary, 'TARGET_BINARY');
    writeFileSync(join(dir, '.git/info/exclude'), `dashboard/${dashboardBinaryName()}\n.update-lock\n`);
    const lock = join(dir, '.update-lock');
    if (scenario === 'held-lock') writeFileSync(lock, 'OTHER_OPERATION');
    if (scenario === 'dirty') writeFileSync(join(dir, 'dashboard/main.go'), 'local edit\n');
    const head = g('rev-parse', 'HEAD');
    const preload = join(dir, '.git', 'stub-tools.cjs');
    writeFileSync(preload, `
const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const original = cp.execFileSync;
const unlink = fs.unlinkSync;
fs.unlinkSync = function(file) {
  if (process.env.CO_FAIL_RELEASE === '1' && String(file).endsWith('.update-lock')) {
    throw Object.assign(new Error('fixture release denied'), { code: 'EACCES' });
  }
  return unlink.apply(this, arguments);
};
cp.execFileSync = function(command, args, options) {
  if (command !== 'go') return original.apply(this, arguments);
  if (!fs.existsSync(path.join(options.cwd, '..', '.update-lock'))) throw new Error('missing operation lock');
  fs.writeFileSync(path.join(options.cwd, '..', '.git', 'go-called'), 'yes');
  if (process.env.CO_FAIL_GO === '1') throw new Error('fixture build failed');
  fs.copyFileSync(path.join(options.cwd, 'main.go'), path.join(options.cwd, args[2]));
  return Buffer.alloc(0);
};
cp.execSync = function(command, options) {
  if (!/^(npm install|npx playwright install)/.test(command)) throw new Error('unexpected shell command');
  if (!fs.existsSync(path.join(options.cwd, '.update-lock'))) throw new Error('missing operation lock');
  if (command.startsWith('npm install')) fs.copyFileSync(path.join(options.cwd, 'package.json'), path.join(options.cwd, '.git', 'npm-saw.json'));
  return Buffer.alloc(0);
};
`);
    const result = spawnSync(process.execPath, ['--require', preload, 'update-system.mjs', 'rollback'], {
      cwd: dir, encoding: 'utf8', timeout: 60_000,
      env: { ...process.env, CAREER_OPS_GIT_TIMEOUT_MS: '10000', CO_FAIL_GO: scenario === 'go-failure' ? '1' : '0', CO_FAIL_RELEASE: scenario === 'release-failure' ? '1' : '0' },
    });
    const output = `${result.stdout || ''}\n${result.stderr || ''}`;
    const succeeds = ['committed', 'staged', 'removed-package', 'removed-source'].includes(scenario);
    check(result.status === (succeeds ? 0 : 1), `${scenario}: expected exit`, `${scenario}: exit ${result.status} (${result.error?.message || result.signal || 'no spawn error'}): ${output}`);
    if (scenario === 'removed-package') {
      check(!existsSync(join(dir, 'dashboard/main.go')) && !existsSync(join(dir, '.git/go-called')) && output.includes('Rollback complete.'), 'removed package skips build', `removed package: ${output}`);
    } else if (scenario === 'release-failure') {
      check(output.includes('Rollback cleanup failed:') && output.includes('remove it manually') && !output.includes('at releaseUpdateLock'), 'release failure has actionable diagnostic', output);
    } else if (succeeds || scenario === 'go-failure') {
      const sawPackage = join(dir, '.git/npm-saw.json');
      check(existsSync(sawPackage) && readFileSync(sawPackage, 'utf8') === '{"name":"backup"}\n', `${scenario}: npm sees restored package`, `${scenario}: npm did not see restored package: ${output}`);
      check(existsSync(join(dir, '.git/go-called')), `${scenario}: dashboard rebuild runs`, `${scenario}: no rebuild: ${output}`);
      check(readFileSync(binary, 'utf8') === (succeeds ? 'package main // backup\n' : 'TARGET_BINARY'), `${scenario}: binary reflects build outcome`, `${scenario}: unexpected binary`);
      check(output.includes(succeeds ? 'Rollback complete.' : 'Rollback incomplete.') && (succeeds || output.includes('npm run build:dashboard')), `${scenario}: completion reports build outcome`, `${scenario}: wrong completion: ${output}`);
    } else {
      check(g('rev-parse', 'HEAD') === head && readFileSync(binary, 'utf8') === 'TARGET_BINARY' && !existsSync(join(dir, '.git/go-called')), `${scenario}: refusal leaves HEAD and binary untouched`, `${scenario}: refusal mutated state`);
    }
    check(scenario === 'held-lock' ? readFileSync(lock, 'utf8') === 'OTHER_OPERATION' : scenario === 'release-failure' ? existsSync(lock) : !existsSync(lock), `${scenario}: operation lock ownership respected`, `${scenario}: lock cleanup incorrect`);
    if (scenario === 'removed-source') check(!existsSync(join(dir, 'dashboard/extra.go')), 'target-only source removed', 'target-only source remains');
    if (scenario === 'go-failure') {
      check(readFileSync(join(dir, 'update-system.mjs'), 'utf8') === updaterSource, 'failed rebuild retains recovery updater', 'older updater installed before rebuild');
      check(readFileSync(join(dir, 'lib/update-manifest.mjs'), 'utf8') === manifest, 'failed rebuild retains recovery manifest', 'recovery manifest lost');
      const retry = spawnSync(process.execPath, ['--require', preload, 'update-system.mjs', 'rollback'], {
        cwd: dir, encoding: 'utf8', timeout: 60_000,
        env: { ...process.env, CAREER_OPS_GIT_TIMEOUT_MS: '10000', CO_FAIL_GO: '0' },
      });
      const retryOutput = `${retry.stdout || ''}\n${retry.stderr || ''}`;
      check(
        retry.status === 0 && retryOutput.includes('Rollback complete.')
          && readFileSync(binary, 'utf8') === 'package main // backup\n',
        'retry after failed build replaces the stale binary even with restored inputs',
        `build retry exited ${retry.status}: ${retryOutput}`,
      );
      check(!existsSync(lock), 'successful build retry releases its operation lock', 'build retry left its lock behind');
      check(readFileSync(join(dir, 'update-system.mjs'), 'utf8').includes('OLD_UPDATER_WITHOUT_REBUILD'), 'successful retry restores older updater', 'older updater not restored');
      check(!existsSync(join(dir, 'lib/update-manifest.mjs')), 'successful retry removes target-only manifest', 'target-only manifest remains');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
