// `npm run ui` on a checkout where the root or web/ has no dependencies
// installed must say so before printing a URL, and a server that dies on
// startup must not be blamed on the port.
//
// The launcher finds web/ next to its own directory, so each test copies it and
// the modules it imports into a throwaway tree.
import { test } from 'node:test';
import { listenOnSafePort } from './helpers/listen-safe-port.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const COPIED = [
  'scripts/ui-server.mjs',
  'path-resolver.mjs',
  'web/src/lib/bind-host.mjs',
  'web/src/lib/origin-guard.mjs',
];

function installPackage(root, name) {
  const dir = join(root, 'node_modules', name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0', main: 'index.js' }));
  writeFileSync(join(dir, 'index.js'), '');
}

function launcherTree({ rootPackages = ['js-yaml', 'undici'], webPackages = ['next'] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'co-ui-server-'));
  for (const rel of COPIED) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    cpSync(join(ROOT, rel), join(dir, rel));
  }
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'career-ops', dependencies: { 'js-yaml': '^5.0.0', undici: '^8.0.0' } }));
  writeFileSync(join(dir, 'web', 'package.json'), JSON.stringify({ name: 'web', dependencies: { next: '^15.0.0' } }));
  for (const name of rootPackages) installPackage(dir, name);
  for (const name of webPackages) installPackage(join(dir, 'web'), name);
  // Stands in for the real server: exit code 3 means the launcher got this far.
  writeFileSync(join(dir, 'web', 'server.mjs'), 'process.exitCode = 3;\n');
  return dir;
}

async function freePort() {
  const server = createServer();
  await listenOnSafePort(server);
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function launch(dir, extraArgs = []) {
  const port = await freePort();
  const run = spawnSync(process.execPath, [join(dir, 'scripts', 'ui-server.mjs'), '--no-open', `--port=${port}`, ...extraArgs], {
    cwd: dir,
    encoding: 'utf-8',
    timeout: 30_000,
    env: { ...process.env, CAREER_OPS_ROOT: dir, CAREER_OPS_WEB_ALLOWED_HOSTS: '' },
  });
  return { ...run, port };
}

test('missing web dependencies are named, with the install command, before any URL', async () => {
  const dir = launcherTree({ webPackages: [] });
  try {
    const run = await launch(dir);
    assert.equal(run.status, 1, describeSpawn(run));
    assert.match(run.stderr, /Web UI dependencies are not installed/);
    assert.match(run.stderr, /npm --prefix web ci/);
    assert.doesNotMatch(run.stderr, /npm install/);
    assert.doesNotMatch(run.stdout, /Web UI:/);
    assert.doesNotMatch(run.stderr, /Port may be occupied/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('missing root packages are named, with the install command, before any URL', async () => {
  const dir = launcherTree({ rootPackages: ['undici'] });
  try {
    const run = await launch(dir);
    assert.equal(run.status, 1, describeSpawn(run));
    assert.match(run.stderr, /career-ops dependencies are not installed \(missing: js-yaml\)/);
    assert.match(run.stderr, /^ {2}npm install$/m);
    assert.doesNotMatch(run.stderr, /npm --prefix web ci/);
    assert.doesNotMatch(run.stdout, /Web UI:/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a checkout with nothing installed gets both install commands in one run', async () => {
  const dir = launcherTree({ rootPackages: [], webPackages: [] });
  try {
    const run = await launch(dir);
    assert.equal(run.status, 1, describeSpawn(run));
    assert.match(run.stderr, /missing: js-yaml, undici/);
    assert.match(run.stderr, /^ {2}npm install\n {2}npm --prefix web ci$/m);
    assert.doesNotMatch(run.stdout, /Web UI:/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a server that exits during startup is not blamed on the port', async () => {
  const dir = launcherTree();
  try {
    const run = await launch(dir);
    assert.equal(run.status, 3, describeSpawn(run));
    assert.doesNotMatch(run.stderr, /Port may be occupied/);
    assert.match(run.stderr, /exited with code 3 before it was ready/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an unknown or mistyped flag is rejected before anything starts', () => {
  for (const arg of ['--prot=4000', '--no-opne', 'extra']) {
    const run = spawnSync(process.execPath, [join(ROOT, 'scripts', 'ui-server.mjs'), arg], { encoding: 'utf-8', timeout: 15_000 });
    assert.equal(run.status, 1, describeSpawn(run));
    assert.match(run.stderr, /Unknown argument/);
    assert.doesNotMatch(run.stdout, /Web UI:/);
  }
});

test('--host localhost and ::1 are loopback and do not need the network opt-in', async () => {
  for (const host of ['localhost', '::1', '[::1]', '127.0.0.2']) {
    const dir = launcherTree();
    try {
      const run = await launch(dir, [`--host=${host}`]);
      assert.equal(run.status, 3, `${host}: ${describeSpawn(run)}`);
      assert.match(run.stdout, /Starting Career-ops Web Server/, host);
      assert.doesNotMatch(run.stderr, /cannot open the UI to the network/, host);
      assert.doesNotMatch(run.stderr, /CAREER_OPS_WEB_ALLOWED_HOSTS/, host);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('a non-loopback --host still requires the allow-list opt-in', async () => {
  const dir = launcherTree();
  try {
    const run = await launch(dir, ['--host=192.0.2.10']);
    assert.equal(run.status, 1, describeSpawn(run));
    assert.match(run.stderr, /cannot open the UI to the network/);
    assert.match(run.stderr, /CAREER_OPS_WEB_ALLOWED_HOSTS="192\.0\.2\.10"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
