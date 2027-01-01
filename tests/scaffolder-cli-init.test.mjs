// tests/scaffolder-cli-init.test.mjs: `npx @santifer/career-ops init` end to end.
//
// scaffolder-release-tag and scaffolder-npm-command cover the helper modules
// and only grep cli.mjs's source. This runs cli.mjs itself, with no network:
// a --require preload replaces child_process.execFileSync (git and npm) and
// globalThis.fetch (the GitHub /releases/latest call), records every call, and
// creates the clone folder where git would. The assertions are on what
// cli.mjs asked for: the clone ref, the target folder, the npm install
// invocation and its cwd, and the message when it falls back to main.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rmSync } from './helpers.mjs';
import { describeSpawn } from './helpers/describe-spawn.mjs';
import { LATEST_RELEASE } from '../scaffolder/bin/release-tag.mjs';
import { npmCommand } from '../scaffolder/bin/npm-command.mjs';

const CLI = fileURLToPath(new URL('../scaffolder/bin/cli.mjs', import.meta.url));
const REPO = 'https://github.com/career-ops-hq/career-ops.git';

const PRELOAD = `
const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const record = (entry) => fs.appendFileSync(process.env.SCAFFOLDER_STUB_LOG, JSON.stringify(entry) + '\\n');
cp.execFileSync = function (file, args = [], opts = {}) {
  record({ kind: 'exec', file, args, cwd: opts.cwd ?? null });
  if (file === 'git' && args[0] === 'clone') fs.mkdirSync(path.resolve(args[args.length - 1]), { recursive: true });
  return Buffer.alloc(0);
};
require('node:module').syncBuiltinESMExports();
globalThis.fetch = async (url) => {
  record({ kind: 'fetch', url: String(url) });
  const tag = process.env.SCAFFOLDER_STUB_TAG;
  const headers = { get: () => null };
  if (!tag) return { ok: false, status: 404, headers, json: async () => ({}) };
  return { ok: true, status: 200, headers, json: async () => ({ tag_name: tag }) };
};
`;

function runInit(t, { args, tag }) {
  const dir = mkdtempSync(join(tmpdir(), 'scaffolder-cli-init-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const preload = join(dir, 'stub.cjs');
  const log = join(dir, 'calls.jsonl');
  writeFileSync(preload, PRELOAD);
  const result = spawnSync(process.execPath, ['--require', preload, CLI, 'init', ...args], {
    cwd: dir,
    env: { ...process.env, SCAFFOLDER_STUB_LOG: log, SCAFFOLDER_STUB_TAG: tag ?? '' },
    encoding: 'utf8', timeout: 30_000,
  });
  const calls = existsSync(log)
    ? readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    : [];
  return { dir, result, calls };
}

test('init clones the latest release tag into the named folder and installs there', (t) => {
  const tag = 'career-ops-v1.37.0';
  const { dir, result, calls } = runInit(t, { args: ['my-ws'], tag });
  assert.equal(result.status, 0, describeSpawn(result));
  // The live process.env, as cli.mjs passes it. A spread copy loses Windows'
  // case-insensitive lookup, so under Git Bash (COMSPEC) it would miss ComSpec.
  const npm = npmCommand(['install']);
  assert.deepEqual(calls, [
    { kind: 'exec', file: 'git', args: ['--version'], cwd: null },
    { kind: 'fetch', url: LATEST_RELEASE },
    { kind: 'exec', file: 'git', args: ['clone', '--depth=1', '--branch', tag, REPO, 'my-ws'], cwd: null },
    { kind: 'exec', file: npm.file, args: npm.args, cwd: 'my-ws' },
  ]);
  assert.ok(existsSync(join(dir, 'my-ws')), 'the stubbed clone created the target folder');
  assert.match(result.stdout, /→ Cloning career-ops @ career-ops-v1\.37\.0 into \.\/my-ws \.\.\./);
  assert.match(result.stdout, /✓ career-ops @ career-ops-v1\.37\.0 is ready in \.\/my-ws/);
  assert.doesNotMatch(result.stderr, /Could not resolve/);
});

test('init without a usable release clones main into ./career-ops and says why', (t) => {
  const { result, calls } = runInit(t, { args: [] });
  assert.equal(result.status, 0, describeSpawn(result));
  const npm = npmCommand(['install']);
  assert.deepEqual(calls, [
    { kind: 'exec', file: 'git', args: ['--version'], cwd: null },
    { kind: 'fetch', url: LATEST_RELEASE },
    { kind: 'exec', file: 'git', args: ['clone', '--depth=1', REPO, 'career-ops'], cwd: null },
    { kind: 'exec', file: npm.file, args: npm.args, cwd: 'career-ops' },
  ]);
  assert.match(result.stderr,
    /! Could not resolve the latest career-ops release: the GitHub API answered HTTP 404\./);
  assert.match(result.stderr,
    /Installing the main branch instead, which can include changes not yet in a release\./);
  assert.match(result.stderr, /To install a release, delete \.\/career-ops and run this command again later\./);
  assert.match(result.stdout, /→ Cloning career-ops @ main \(unreleased\) into \.\/career-ops \.\.\./);
  assert.match(result.stdout, /✓ career-ops @ main \(unreleased\) is ready in \.\/career-ops/);
});
