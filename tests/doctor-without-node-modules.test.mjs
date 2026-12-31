import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeSpawn, linkNodeModules } from './helpers.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SHIPPED_FILES = spawnSync('git', ['ls-files', '-z', '--', '.', ':!tests', ':!web', ':!docs'], { cwd: ROOT, encoding: 'utf-8' })
  .stdout.split('\0').filter(Boolean);

// One copy of the shipped tree for the whole file: copying all of it per test
// was most of this suite's time on Windows, and doctor never writes to it.
// Each test sets only what differs, package.json and the node_modules link.
let checkout = null;
let linked = false;
after(() => { if (checkout) rmSync(checkout, { recursive: true, force: true, maxRetries: 10 }); });

function doctorCheckout({ packageJson, nodeModules }) {
  if (!checkout) {
    checkout = mkdtempSync(join(tmpdir(), 'co-doctor-no-deps-'));
    for (const file of SHIPPED_FILES) {
      if (file === 'package.json') continue;
      mkdirSync(dirname(join(checkout, file)), { recursive: true });
      copyFileSync(join(ROOT, file), join(checkout, file));
    }
  }
  if (nodeModules && !linked) {
    assert.equal(linkNodeModules(checkout), null);
    linked = true;
  } else if (!nodeModules && linked) {
    // A link to the repo's tree, or a directory of per-package links when the
    // packages are inherited (tests/helpers.mjs). rmSync follows no link either way.
    rmSync(join(checkout, 'node_modules'), { recursive: true, force: true });
    linked = false;
  }
  rmSync(join(checkout, 'package.json'), { force: true });
  if (packageJson) writeFileSync(join(checkout, 'package.json'), packageJson);
  return checkout;
}

function runDoctor(dir, args) {
  const run = spawnSync(process.execPath, [join(dir, 'doctor.mjs'), ...args], {
    cwd: dir, encoding: 'utf-8', timeout: 60_000,
    // This suite checks the dependency report, not the browser. A human run
    // prints its checks only after launching up to two browsers (the installed
    // Chrome among them), and on a busy Windows runner that outlasted the timeout.
    env: { ...process.env, CAREER_OPS_ROOT: dir, CAREER_OPS_DATA_DIR: '', NODE_PATH: '', CAREER_OPS_DOCTOR_SKIP_BROWSER: '1' },
  });
  // A run killed at the timeout has printed only doctor's header: name the
  // kill here instead of failing on a line the output never reached.
  assert.equal(run.error, undefined, describeSpawn(run, ['doctor', ...args].join(' ')));
  return { ...run, output: run.stdout + run.stderr };
}

const realPackageJson = readFileSync(join(ROOT, 'package.json'), 'utf8');

for (const args of [[], ['--json']]) {
  const mode = args.join(' ') || '(human run)';

  test(`doctor ${mode} names the package it needs when package.json is missing`, () => {
    const run = runDoctor(doctorCheckout({ packageJson: null }), args);
    assert.equal(run.status, 1, run.output);
    assert.doesNotMatch(run.output, /ENOENT|ERR_MODULE_NOT_FOUND/);
    assert.match(run.output, /dependencies are not installed in .* \(missing: [\w@\/.-]+\)/);
    assert.match(run.output, /Fix: run `npm install`/);
  });
}

test('doctor --json still reports when only a package doctor does not load is missing', () => {
  const manifest = JSON.parse(realPackageJson);
  manifest.dependencies = { ...manifest.dependencies, 'career-ops-test-absent': '1.0.0' };
  const dir = doctorCheckout({ packageJson: JSON.stringify(manifest), nodeModules: true });
  const json = runDoctor(dir, ['--json']);
  assert.equal(json.status, 0, json.output);
  assert.doesNotThrow(() => JSON.parse(json.stdout), json.output);
  const human = runDoctor(dir, []);
  assert.match(human.output, /Dependencies missing: career-ops-test-absent/);
});

test('doctor reports a missing package.json as a failed check when packages are installed', () => {
  const run = runDoctor(doctorCheckout({ packageJson: null, nodeModules: true }), []);
  assert.doesNotMatch(run.output, /^Error: ENOENT/m);
  assert.match(run.output, /Dependencies could not be checked: package.json unreadable/);
});

test('the human doctor runs in this file launch no browser', () => {
  const run = runDoctor(doctorCheckout({ packageJson: realPackageJson, nodeModules: true }), []);
  assert.match(run.output, /Playwright chromium: skipped/);
});
