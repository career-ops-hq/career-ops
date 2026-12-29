// tests/updater-reexec-and-rebuild.test.mjs: pieces of update-system.mjs an
// update depends on and that fail without a message: the budget it gives its
// own re-exec, the imports it must check out first, the tags it can read, and
// the dashboard rebuild.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SYSTEM_PATHS } from '../lib/update-manifest.mjs';
import {
  DASHBOARD_REBUILD_TIMEOUT_MS, NPM_INSTALL_TIMEOUT_MS, PLAYWRIGHT_INSTALL_TIMEOUT_MS, REEXEC_BUFFER_TIMEOUT_MS,
  SEMVER_RE, UPDATE_PATH_CHECKOUT_BUDGET_MS, gitTimeoutMs, parsePositiveInt, reexecTimeoutMs, relativeImportSpecifiers,
} from '../update-system.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';
import { sealProcessGitEnv } from './helpers.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
// An exported GIT_DIR would send the fixtures' git commands, and the updater's
// own, to the repository it names.
sealProcessGitEnv();

function sandbox(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'career-ops-updater-')));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10 }));
  return dir;
}

test('a timeout override must be a positive integer', () => {
  assert.equal(parsePositiveInt('42', 7), 42);
  for (const value of ['-1', '0', 'nope', '', undefined]) assert.equal(parsePositiveInt(value, 7), 7, String(value));
});

test('the re-exec budget covers every step the child runs', () => {
  assert.ok(gitTimeoutMs(['fetch']) > gitTimeoutMs(['checkout']), 'a fetch gets longer than a local git command');
  const paths = 100;
  const steps = gitTimeoutMs(['fetch']) + 3 * gitTimeoutMs(['checkout']) + paths * UPDATE_PATH_CHECKOUT_BUDGET_MS
    + NPM_INSTALL_TIMEOUT_MS + PLAYWRIGHT_INSTALL_TIMEOUT_MS + DASHBOARD_REBUILD_TIMEOUT_MS + REEXEC_BUFFER_TIMEOUT_MS;
  assert.ok(reexecTimeoutMs(paths) >= steps, `${reexecTimeoutMs(paths)} ms for ${steps} ms of work`);
});

// Release Please tags carry the component name. When SEMVER_RE did not read
// them, the releases-API fallback never found a version (#923).
test('SEMVER_RE reads release tags and nothing shorter', () => {
  const parse = (tag) => tag.match(SEMVER_RE)?.[1] ?? null;
  for (const [tag, version] of [
    ['career-ops-v1.9.0', '1.9.0'], ['v1.9.0', '1.9.0'], ['1.9.0', '1.9.0'],
    ['career-ops', null], ['v1.9', null], ['v1.9.0-rc.1', null],
  ]) assert.equal(parse(tag), version, tag);
});

test('CODEX.md is updated with the other CLI wrappers', () => {
  assert.ok(SYSTEM_PATHS.includes('CODEX.md'));
});

// The re-exec checks out the files update-system.mjs imports before it runs the
// new copy, and finds them with this function (#1245).
test('relativeImportSpecifiers finds each relative import and skips packages', () => {
  assert.deepEqual(relativeImportSpecifiers(`
    import { a } from './scaffolder/bin/skill-entrypoints.mjs';
    import b from "../lib/helper.mjs";
    export { c } from './sibling.mjs';
    import './side-effect.mjs';
    import { readFileSync } from 'node:fs';
    import pkg from 'some-package';
  `).sort(), ['../lib/helper.mjs', './scaffolder/bin/skill-entrypoints.mjs', './sibling.mjs', './side-effect.mjs']);
});

// An old client checks out only update-system.mjs before it re-executes, so a
// static import of any other file crashes every update from it (#1706).
test('update-system.mjs loads with no other career-ops file beside it', async (t) => {
  const copy = join(sandbox(t), 'update-system.mjs');
  writeFileSync(copy, readFileSync(join(ROOT, 'update-system.mjs')));
  assert.equal(typeof (await import(pathToFileURL(copy).href)).reexecTimeoutMs, 'function');
});

// rebuildDashboardBinaryIfNeeded() is private, so this exports it from a copy
// and puts a `go` on PATH that records how it was called. updater-dashboard-
// rebuild.test.mjs covers which paths count and what the binary is called.
test('the dashboard is rebuilt in place when its sources change', { skip: process.platform === 'win32' && 'needs a shell script as go' }, async (t) => {
  const root = sandbox(t);
  const bin = sandbox(t);
  mkdirSync(join(root, 'dashboard'));
  writeFileSync(join(root, 'dashboard', 'main.go'), 'package main\n');
  writeFileSync(join(root, 'dashboard', 'README.md'), 'dashboard\n');
  writeFileSync(join(root, 'update-system.mjs'),
    `${readFileSync(join(ROOT, 'update-system.mjs'), 'utf-8')}\nexport { rebuildDashboardBinaryIfNeeded };\n`);
  const calls = join(bin, 'calls');
  const env = { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` };
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: root, env, stdio: 'pipe' });
  git('init', '-q', '--template='); // no hooks from the user's template
  git('add', '-A', '-f');
  git('commit', '-q', '-m', 'base');

  const rebuild = (exitCode) => {
    writeFileSync(join(bin, 'go'), `#!/bin/sh\necho "$PWD|$*" >> '${calls}'\nexit ${exitCode}\n`);
    chmodSync(join(bin, 'go'), 0o755);
    rmSync(calls, { force: true });
    const r = spawnSync(process.execPath, ['--input-type=module', '-e',
      `(await import(${JSON.stringify(pathToFileURL(join(root, 'update-system.mjs')).href)})).rebuildDashboardBinaryIfNeeded()`,
    ], { cwd: bin, env, encoding: 'utf-8', timeout: 60_000 });
    assert.equal(r.status, 0, describeSpawn(r));
    return { said: r.stdout.trim(), called: existsSync(calls) ? readFileSync(calls, 'utf-8').trim() : null };
  };

  writeFileSync(join(root, 'dashboard', 'README.md'), 'changed\n');
  assert.deepEqual(rebuild(0), { said: '', called: null }, 'a README change needs no rebuild');

  writeFileSync(join(root, 'dashboard', 'main.go'), 'package main // changed\n');
  const called = `${join(root, 'dashboard')}|build -o career-dashboard .`;
  assert.deepEqual(rebuild(0), { said: 'dashboard binary rebuilt (dashboard/career-dashboard)', called });
  // Without a working Go the update still finishes and says what to run.
  assert.deepEqual(rebuild(1), { said: 'dashboard binary rebuild skipped -- run `npm run build:dashboard` manually', called });
});
