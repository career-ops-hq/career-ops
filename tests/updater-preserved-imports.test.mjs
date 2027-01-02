#!/usr/bin/env node
/**
 * updater-preserved-imports.test.mjs — after `apply()` keeps locally edited
 * system files in `preservedPaths`, warn when a kept JS/MJS file imports a
 * relative module or export that the updated version moved or removed (#10736).
 */
import { execFileSync, spawnSync } from 'child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { pass, fail, sealProcessGitEnv } from './helpers.mjs';
import {
  checkPreservedFileImports,
  formatPreservedImportWarnings,
} from '../update-system.mjs';

sealProcessGitEnv();

console.log('\n🧪 Testing preserved-file post-update import warnings (#10736)...');

// ── 1. Unit tests for checkPreservedFileImports() & formatPreservedImportWarnings() ──
{
  const root = mkdtempSync(join(tmpdir(), 'co-preserved-imports-unit-'));
  try {
    mkdirSync(join(root, 'lib'), { recursive: true });
    writeFileSync(
      join(root, 'lib/status-log.mjs'),
      'export function foldObservations() {}\nexport const parseStatusLog = () => [];\n',
    );
    writeFileSync(
      join(root, 'funnel-velocity.mjs'),
      // New version moved foldObservations out to lib/status-log.mjs
      'import { foldObservations } from "./lib/status-log.mjs";\nexport function computeVelocity() { return foldObservations(); }\n',
    );
    writeFileSync(
      join(root, 'followup-cadence.mjs'),
      'import { foldObservations, computeVelocity } from "./funnel-velocity.mjs";\nexport function run() { return [foldObservations, computeVelocity]; }\n',
    );
    writeFileSync(
      join(root, 'aliased.mjs'),
      'import { foldObservations as fold } from "./funnel-velocity.mjs";\nexport { fold };\n',
    );
    writeFileSync(
      join(root, 'reexport-broken.mjs'),
      'export { foldObservations } from "./funnel-velocity.mjs";\n',
    );
    writeFileSync(
      join(root, 'missing-default.mjs'),
      'import velocity from "./funnel-velocity.mjs";\nexport const v = velocity;\n',
    );
    writeFileSync(
      join(root, 'missing-file.mjs'),
      'import { helper } from "./lib/gone.mjs";\nexport const h = helper;\n',
    );
    writeFileSync(
      join(root, 'reexport-ok-target.mjs'),
      'export * from "./lib/status-log.mjs";\nexport const { destructuredExport } = { destructuredExport: 1 };\nexport default function main() {}\n',
    );
    writeFileSync(
      join(root, 'healthy.mjs'),
      [
        'import { readFileSync } from "node:fs";',
        'import def, { foldObservations, destructuredExport } from "./reexport-ok-target.mjs";',
        '// import { fake } from "./does-not-exist.mjs";',
        'const doc = `import { fake2 } from "./also-missing.mjs";`;',
        'export const ok = [readFileSync, def, foldObservations, destructuredExport, doc];',
      ].join('\n'),
    );
    writeFileSync(join(root, 'modes-note.md'), 'import { x } from "./nope.mjs";\n');

    // 1a. Missing named export (exact #10736 scenario)
    const missingNamed = checkPreservedFileImports(['followup-cadence.mjs'], { root });
    if (
      missingNamed.length === 1 &&
      missingNamed[0].file === 'followup-cadence.mjs' &&
      missingNamed[0].kind === 'missing-export' &&
      missingNamed[0].specifier === './funnel-velocity.mjs' &&
      missingNamed[0].missingExports.length === 1 &&
      missingNamed[0].missingExports[0] === 'foldObservations'
    ) {
      pass('detects missing named export when a release moved it out of the imported module');
    } else {
      fail(`unexpected missing-named result: ${JSON.stringify(missingNamed)}`);
    }

    // 1b. Aliased import reports the exported name, not the local alias
    const aliased = checkPreservedFileImports(['aliased.mjs'], { root });
    if (
      aliased.length === 1 &&
      aliased[0].kind === 'missing-export' &&
      aliased[0].missingExports[0] === 'foldObservations'
    ) {
      pass('reports the original export name for aliased imports');
    } else {
      fail(`unexpected aliased result: ${JSON.stringify(aliased)}`);
    }

    // 1c. Broken static re-export
    const reexport = checkPreservedFileImports(['reexport-broken.mjs'], { root });
    if (
      reexport.length === 1 &&
      reexport[0].kind === 'missing-export' &&
      reexport[0].missingExports[0] === 'foldObservations'
    ) {
      pass('detects missing export in static re-exports');
    } else {
      fail(`unexpected re-export result: ${JSON.stringify(reexport)}`);
    }

    // 1d. Missing default export
    const missingDef = checkPreservedFileImports(['missing-default.mjs'], { root });
    if (
      missingDef.length === 1 &&
      missingDef[0].kind === 'missing-export' &&
      missingDef[0].missingExports[0] === 'default'
    ) {
      pass('detects missing default export');
    } else {
      fail(`unexpected missing-default result: ${JSON.stringify(missingDef)}`);
    }

    // 1e. Missing relative module
    const missingMod = checkPreservedFileImports(['missing-file.mjs'], { root });
    if (
      missingMod.length === 1 &&
      missingMod[0].kind === 'missing-module' &&
      missingMod[0].specifier === './lib/gone.mjs'
    ) {
      pass('detects missing relative module');
    } else {
      fail(`unexpected missing-module result: ${JSON.stringify(missingMod)}`);
    }

    // 1f. Healthy imports (incl. export * from, destructured export, default, bare imports, comments/templates) & non-JS files
    const healthy = checkPreservedFileImports(['healthy.mjs', 'modes-note.md', 'does-not-exist.mjs'], { root });
    if (healthy.length === 0) {
      pass('produces zero warnings for valid imports, export * re-exports, comments/templates, non-JS files, and absent paths');
    } else {
      fail(`unexpected false positives: ${JSON.stringify(healthy)}`);
    }

    // 1g. Formatted warning names file, missing import, overlay option, and force option
    const msg = formatPreservedImportWarnings([...missingNamed, ...missingMod]);
    const hasFile = msg.includes('followup-cadence.mjs') && msg.includes('missing-file.mjs');
    const hasMissing = msg.includes('foldObservations') && msg.includes('./funnel-velocity.mjs') && msg.includes('./lib/gone.mjs');
    const hasOverlay = msg.includes('config/system-overlay.txt');
    const hasForce = msg.includes('apply --force --confirm');
    if (hasFile && hasMissing && hasOverlay && hasForce) {
      pass('formatPreservedImportWarnings names each file, its missing import, config/system-overlay.txt, and apply --force --confirm');
    } else {
      fail(`warning message missing expected details:\n${msg}`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// ── 2. End-to-end apply() test against a local bare upstream ──────────────────
{
  const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
  const CANON = 'https://github.com/career-ops-hq/career-ops.git';
  const base = mkdtempSync(join(tmpdir(), 'co-preserved-imports-e2e-'));
  const gitEnv = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: join(base, 'no-global-config'),
    GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com',
    GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com',
    GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: 'commit.gpgsign', GIT_CONFIG_VALUE_0: 'false',
    GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false',
  };
  const git = (cwd, ...args) =>
    execFileSync('git', args, { cwd, env: gitEnv, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

  try {
    const inst = join(base, 'inst');
    mkdirSync(inst);
    const tracked = execFileSync('git', ['-c', `safe.directory=${ROOT}`, 'ls-files', '-z'], {
      cwd: ROOT, maxBuffer: 64 << 20,
    }).toString().split('\0').filter(Boolean);
    for (const f of tracked) {
      const src = join(ROOT, f);
      if (!existsSync(src)) continue;
      mkdirSync(dirname(join(inst, f)), { recursive: true });
      cpSync(src, join(inst, f));
    }

    // Reproduce the exact #10736 scenario with real SYSTEM_PATHS files:
    // followup-cadence.mjs imports { parseStatusLog, foldObservations } from ./funnel-velocity.mjs.
    const PROVIDER = 'funnel-velocity.mjs';
    const CONSUMER = 'followup-cadence.mjs';

    git(inst, 'init', '-q', '-b', 'main');
    git(inst, 'add', '-A');
    git(inst, 'commit', '-q', '-m', 'installed');
    const installedSha = git(inst, 'rev-parse', 'HEAD');
    const installedVersion = readFileSync(join(inst, 'VERSION'), 'utf-8').trim().split(/\s+/)[0];
    const [maj, min, pat = 0] = installedVersion.split('.').map(Number);
    const nextVersion = `${maj}.${min}.${pat + 1}`;

    const bare = join(base, 'upstream.git');
    git(base, 'clone', '-q', '--bare', inst, bare);
    const work = join(base, 'work');
    git(base, 'clone', '-q', bare, work);

    // Upstream release moves parseStatusLog & foldObservations out of funnel-velocity.mjs
    // and updates followup-cadence.mjs to stop importing them from there.
    writeFileSync(join(work, 'VERSION'), `${nextVersion}\n`);
    const updatedProvider = readFileSync(join(work, PROVIDER), 'utf-8')
      .replace(/export function parseStatusLog\b/g, 'function parseStatusLog')
      .replace(/export function foldObservations\b/g, 'function foldObservations');
    writeFileSync(join(work, PROVIDER), updatedProvider);
    const updatedConsumer = readFileSync(join(work, CONSUMER), 'utf-8')
      .replace(
        "import { parseStatusLog, foldObservations } from './funnel-velocity.mjs';",
        '// moved to lib/status-log.mjs in fixture release',
      );
    writeFileSync(join(work, CONSUMER), updatedConsumer);
    git(work, 'add', '-A');
    git(work, 'commit', '-q', '-m', `release ${nextVersion}`);
    const targetSha = git(work, 'rev-parse', 'HEAD');
    git(work, 'push', '-q', '--force', 'origin', `${targetSha}:refs/heads/main`);

    // Preload stubs network (GitHub API curl) and npm install, matching updater-apply-e2e-guards.test.mjs.
    const preload = join(base, 'preload.cjs');
    writeFileSync(preload, `
      const cp = require('child_process');
      const target = ${JSON.stringify(targetSha)};
      const realExecFile = cp.execFile;
      const realExecSync = cp.execSync;
      cp.execFile = function(file, args, opts, cb) {
        if (file !== 'curl') return realExecFile.apply(this, arguments);
        const done = typeof opts === 'function' ? opts : cb;
        const url = String((args || []).slice(-1)[0]);
        if (url.endsWith('/git/ref/heads/main')) {
          setImmediate(() => done(null, JSON.stringify({ object: { sha: target } }), ''));
        } else {
          setImmediate(() => done(Object.assign(new Error('curl failed'), { code: 22 }), '', ''));
        }
        return { kill() {}, on() {} };
      };
      cp.execSync = function(cmd) {
        if (/^npm install\\b/.test(String(cmd)) && process.env.CAREER_OPS_TEST_FAIL_NPM_INSTALL === '1') {
          const err = new Error('simulated npm install failure');
          err.stderr = 'npm ERR! E404 simulated registry failure';
          throw err;
        }
        if (/^(npm install|npx playwright install)\\b/.test(String(cmd))) return '';
        return realExecSync.apply(this, arguments);
      };
    `);

    const runApply = (cwd, extraEnv = {}) => {
      const env = {
        ...gitEnv,
        GIT_CONFIG_COUNT: '3',
        GIT_CONFIG_KEY_2: `url.${pathToFileURL(bare).href}.insteadOf`,
        GIT_CONFIG_VALUE_2: CANON,
        NODE_OPTIONS: `--require ${JSON.stringify(preload)}`,
        CAREER_OPS_UPDATE_IN_WORKTREE: '1',
        ...extraEnv,
      };
      return spawnSync(process.execPath, ['update-system.mjs', 'apply', '--channel', 'main', '--confirm'], {
        cwd, env, encoding: 'utf-8', timeout: 60000,
      });
    };

    // Case A: User locally edited followup-cadence.mjs (still importing parseStatusLog & foldObservations from ./funnel-velocity.mjs).
    const localEdit = `${readFileSync(join(inst, CONSUMER), 'utf-8')}\n// local user edit\n`;
    writeFileSync(join(inst, CONSUMER), localEdit);

    const resA = runApply(inst);
    const outA = `${resA.stdout}\n${resA.stderr}`;
    if (resA.status === 0) {
      pass('E2E apply succeeds (exit 0) when a kept local file has a broken import');
    } else {
      fail(`E2E apply exited ${resA.status}:\n${outA.slice(-600)}`);
    }
    if (readFileSync(join(inst, CONSUMER), 'utf-8') === localEdit) {
      pass('E2E apply keeps the locally edited file untouched');
    } else {
      fail('E2E apply modified the kept local file');
    }
    if (
      outA.includes(CONSUMER) &&
      outA.includes('foldObservations') &&
      outA.includes('parseStatusLog') &&
      outA.includes('./funnel-velocity.mjs') &&
      outA.includes('config/system-overlay.txt') &&
      outA.includes('apply --force --confirm')
    ) {
      pass('E2E apply warns with the kept file name, missing exports, module path, config/system-overlay.txt, and apply --force --confirm');
    } else {
      fail(`E2E apply output missing expected warning details:\n${outA.slice(-1400)}`);
    }

    // Case B: Reset install and keep a locally edited file whose imports ARE still valid -> no broken-import warning.
    git(inst, 'reset', '-q', '--hard', installedSha);
    git(inst, 'clean', '-qfdx');
    for (const b of git(inst, 'branch', '--list', 'backup-pre-update-*', '--format=%(refname:short)').split('\n').filter(Boolean)) git(inst, 'branch', '-D', b);
    for (const r of git(inst, 'for-each-ref', '--format=%(refname)', 'refs/career-ops', 'refs/backup-pre-update-wip').split('\n').filter(Boolean)) git(inst, 'update-ref', '-d', r);
    const healthyEdit = `${updatedConsumer}\n// local user edit whose imports remain valid\n`;
    writeFileSync(join(inst, CONSUMER), healthyEdit);
    const resB = runApply(inst);
    const outB = `${resB.stdout}\n${resB.stderr}`;
    if (resB.status === 0 && !outB.includes('may no longer load')) {
      pass('E2E apply prints no broken-import warning when kept local file imports remain valid');
    } else {
      fail(`E2E healthy kept file triggered unexpected warning or non-zero exit (${resB.status}):\n${outB.slice(-800)}`);
    }

    // Case C: npm install fails after system files are updated -> keeps exit code 3 AND still prints the broken-import warning.
    git(inst, 'reset', '-q', '--hard', installedSha);
    git(inst, 'clean', '-qfdx');
    for (const b of git(inst, 'branch', '--list', 'backup-pre-update-*', '--format=%(refname:short)').split('\n').filter(Boolean)) git(inst, 'branch', '-D', b);
    for (const r of git(inst, 'for-each-ref', '--format=%(refname)', 'refs/career-ops', 'refs/backup-pre-update-wip').split('\n').filter(Boolean)) git(inst, 'update-ref', '-d', r);
    writeFileSync(join(inst, CONSUMER), localEdit);
    const resC = runApply(inst, { CAREER_OPS_TEST_FAIL_NPM_INSTALL: '1' });
    const outC = `${resC.stdout}\n${resC.stderr}`;
    if (resC.status === 3) {
      pass('E2E apply preserves exit code 3 when npm install fails');
    } else {
      fail(`E2E failed-install path exited ${resC.status} (expected 3):\n${outC.slice(-800)}`);
    }
    if (
      outC.includes(CONSUMER) &&
      outC.includes('foldObservations') &&
      outC.includes('parseStatusLog') &&
      outC.includes('./funnel-velocity.mjs') &&
      outC.includes('config/system-overlay.txt') &&
      outC.includes('apply --force --confirm')
    ) {
      pass('E2E apply still warns about broken preserved-file imports when npm install fails');
    } else {
      fail(`E2E failed-install output missing broken-import warning:\n${outC.slice(-1400)}`);
    }
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}
