// tests/latex-bundle-setup.test.mjs — the LaTeX setup step, apart from the
// template checks (#8904).
//
// Tectonic fetches its TeX bundle on the first compile. While that fetch shared
// a step with the template checks, a slow download exhausted the engine's
// per-compile budget and the job failed with a timeout that named neither the
// network nor the template (#8884, #8823). The fix is a setup step of its own:
// it warms the cache, and the checks then render from it.
//
// What a test can pin without a TeX engine is what that step decides — which
// templates it warms, how long it gives the fetch, the payload it builds with,
// and how it reads a failure — plus the workflow wiring that keeps the two
// apart. The compile itself runs in the canonical renderer image, in CI.
//
// Run:  node --test tests/latex-bundle-setup.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_SETUP_TIMEOUT_MS, classifySetupFailure, probePayload, setupFailureAdvice, setupTimeoutMs, setupVariants,
} from '../lib/latex-bundle.mjs';
import { compileTimeoutMs } from '../generate-latex.mjs';
import { describeSpawn, exitedNonZero } from './helpers/describe-spawn.mjs';
import { buildProbeTex, probeEnv } from '../warm-latex-cache.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WORKFLOW = join(ROOT, '.github', 'workflows', 'test.yml');

test('tectonic warms both templates, pdflatex only the one it can build, no engine warms nothing', () => {
  assert.deepEqual(setupVariants('tectonic'), ['standard', 'cjk']);
  assert.deepEqual(setupVariants('pdflatex'), ['standard']);
  for (const engine of [null, undefined, '']) assert.deepEqual(setupVariants(engine), [], String(engine));
});

test('setup gets its own budget, and a bad override falls back to it', () => {
  assert.equal(setupTimeoutMs({}), DEFAULT_SETUP_TIMEOUT_MS);
  assert.equal(setupTimeoutMs({ LATEX_SETUP_TIMEOUT_MS: '60000' }), 60000);
  for (const raw of ['', 'abc', '0', '-5', 'NaN']) {
    assert.equal(setupTimeoutMs({ LATEX_SETUP_TIMEOUT_MS: raw }), DEFAULT_SETUP_TIMEOUT_MS, JSON.stringify(raw));
  }
  assert.ok(DEFAULT_SETUP_TIMEOUT_MS >= 5 * 60_000, 'a bundle download needs minutes, not seconds');
});

test('both budgets demand whole milliseconds, because Node rejects a fractional timeout', () => {
  // spawnSync and execFileSync throw ERR_OUT_OF_RANGE for 60000.5 before the
  // engine starts, which would report a broken setup or a failed compile for a
  // document that is fine. Measured on Node v24: "It must be an unsigned
  // integer".
  for (const raw of ['60000.5', '0.5', 'NaN', 'Infinity', '-1.5']) {
    assert.equal(setupTimeoutMs({ LATEX_SETUP_TIMEOUT_MS: raw }), DEFAULT_SETUP_TIMEOUT_MS, `setup ${raw}`);
    assert.equal(compileTimeoutMs({ LATEX_COMPILE_TIMEOUT_MS: raw }), 120_000, `compile ${raw}`);
  }
  assert.equal(setupTimeoutMs({ LATEX_SETUP_TIMEOUT_MS: '45000' }), 45000);
  assert.equal(compileTimeoutMs({ LATEX_COMPILE_TIMEOUT_MS: '45000' }), 45000);
  assert.equal(compileTimeoutMs({}), 120_000, 'the default compile budget is unchanged');
});

test('the probe builds for both templates in a data root of its own', () => {
  const dir = mkdtempSync(join(tmpdir(), 'latex-bundle-'));
  try {
    for (const variant of ['standard', 'cjk']) {
      const build = buildProbeTex(variant, dir);
      assert.ok(build.ok, `${variant}: ${build.detail}`);
      const body = readFileSync(build.tex, 'utf-8');
      assert.match(body, /\\documentclass/, `${variant}: the preamble the fetch depends on is missing`);
      assert.match(body, /\\begin\{document\}/, `${variant}: the document never opens`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the probe never meets the candidate cv.md, which would fact-check its made-up employer', () => {
  const dir = mkdtempSync(join(tmpdir(), 'latex-bundle-cv-'));
  try {
    // A developer machine has a data root with a real cv.md in it. Built
    // against that root, the probe's "Setup Co" and "Setup University" are
    // unsourced claims and build-cv-latex.mjs blocks, which would fail the
    // setup step on exactly the machines that run it by hand.
    const candidate = join(dir, 'candidate');
    mkdirSync(candidate, { recursive: true });
    writeFileSync(join(candidate, 'cv.md'), '# CV\n\nA real person. Python, Go.\n', 'utf-8');
    const input = join(dir, 'probe.json');
    writeFileSync(input, JSON.stringify(probePayload()), 'utf-8');
    const control = spawnSync(process.execPath, [join(ROOT, 'build-cv-latex.mjs'), input, join(dir, 'control.tex'), '--template=standard'], {
      cwd: ROOT, encoding: 'utf-8', timeout: 60_000,
      env: { ...process.env, CAREER_OPS_ROOT: candidate, CAREER_OPS_DATA_DIR: '' },
    });
    assert.ok(exitedNonZero(control), describeSpawn(control, 'the control build should block on the candidate cv.md, or this test proves nothing'));

    // The probe has to ignore the root it inherits, not just the one a clean
    // checkout happens to have. CI has no cv.md at the code root, so a build
    // that inherited the environment would still pass here and the isolation
    // could be deleted without a red test. The candidate root therefore goes
    // into the environment this test hands to buildProbeTex, where only the
    // override inside it keeps the fact gate from blocking.
    const inherited = {};
    for (const key of ['CAREER_OPS_ROOT', 'CAREER_OPS_DATA_DIR']) {
      inherited[key] = process.env[key];
      process.env[key] = candidate;
    }
    try {
      const build = buildProbeTex('standard', dir);
      assert.ok(build.ok, `the probe inherited the candidate root instead of isolating itself: ${build.detail}`);
    } finally {
      for (const [key, value] of Object.entries(inherited)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the probe environment keeps the probe root and drops the candidate overrides', () => {
  const env = probeEnv('/tmp/probe-root', {
    CAREER_OPS_ROOT: '/home/dev/workspace',
    CAREER_OPS_DATA_DIR: '/home/dev/workspace/data',
    CAREER_OPS_PROFILE: '/home/dev/workspace/config/profile.yml',
    PATH: '/usr/bin',
  });
  assert.equal(env.CAREER_OPS_ROOT, '/tmp/probe-root');
  assert.equal(env.CAREER_OPS_DATA_DIR, undefined, 'a data directory would reach back to the real workspace');
  assert.equal(env.CAREER_OPS_PROFILE, undefined, 'a profile override outranks the probe root for the sheet size');
  assert.equal(env.PATH, '/usr/bin', 'unrelated environment must survive');
});

test('the probe ignores the profile override, which decides the sheet size', () => {
  // getProfilePath() lets CAREER_OPS_PROFILE outrank the data root, so a
  // developer whose profile says a4 got an a4 probe from the setup step that
  // is supposed to exercise the template and nothing else.
  const dir = mkdtempSync(join(tmpdir(), 'latex-bundle-profile-'));
  try {
    const profile = join(dir, 'dev-profile.yml');
    writeFileSync(profile, 'page_format: a4\n', 'utf-8');
    const input = join(dir, 'probe.json');
    writeFileSync(input, JSON.stringify(probePayload()), 'utf-8');

    // Control: with the override in place the builder really does take a4 from
    // it, so the assertion below tests the isolation and not a profile the
    // builder never reads.
    const controlTex = join(dir, 'control.tex');
    const control = spawnSync(process.execPath, [join(ROOT, 'build-cv-latex.mjs'), input, controlTex, '--template=standard'], {
      cwd: ROOT, encoding: 'utf-8', timeout: 60_000,
      env: { ...process.env, CAREER_OPS_PROFILE: profile, CAREER_OPS_ROOT: dir, CAREER_OPS_DATA_DIR: '' },
    });
    assert.equal(control.status, 0, describeSpawn(control, 'the control build should read the profile override'));
    const controlBody = readFileSync(controlTex, 'utf-8');
    assert.ok(controlBody.includes('a4paper'), 'the control build ignored page_format from the profile, so this test proves nothing');

    const inherited = process.env.CAREER_OPS_PROFILE;
    process.env.CAREER_OPS_PROFILE = profile;
    try {
      const build = buildProbeTex('standard', dir);
      assert.ok(build.ok, `the probe failed under a profile override: ${build.detail}`);
      const body = readFileSync(build.tex, 'utf-8');
      assert.ok(body.includes('letterpaper'), 'the probe took its sheet size from the developer profile');
      assert.ok(!body.includes('a4paper'), 'the probe took its sheet size from the developer profile');
    } finally {
      if (inherited === undefined) delete process.env.CAREER_OPS_PROFILE;
      else process.env.CAREER_OPS_PROFILE = inherited;
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a TeX error still reads as the template when the engine prefixes its stderr', () => {
  // execFileSync reports "Command failed: <command>" before stderr, so `!` is
  // never at index 0 of the message the caller sees.
  assert.equal(classifySetupFailure("Command failed: tectonic probe.tex\n! LaTeX Error: File `fullpage.sty' not found."), 'tex');
  assert.equal(classifySetupFailure('Command failed: tectonic probe.tex\n! Undefined control sequence.'), 'tex');
});

test('--help is documented, so it must not be an unrecognized flag', () => {
  const result = spawnSync(process.execPath, [join(ROOT, 'warm-latex-cache.mjs'), '--help'], {
    cwd: ROOT, encoding: 'utf-8', timeout: 60_000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Usage: node warm-latex-cache\.mjs/);
  assert.match(result.stdout, /--check/);
  assert.doesNotMatch(result.stderr, /unrecognized flag/);
});


test('a failure is read as the template, the network, a timeout, or neither', () => {
  // The TeX markers win over the network ones: a document that does not parse
  // is a template problem however much else the log holds.
  assert.equal(classifySetupFailure('! LaTeX Error: File `fullpage.sty\' not found.'), 'tex');
  assert.equal(classifySetupFailure('! Undefined control sequence.\nl.42 \\resumeItem'), 'tex');
  assert.equal(classifySetupFailure('error: failed to download https://relay.fullyjustified.net/...'), 'network');
  assert.equal(classifySetupFailure('getaddrinfo ENOTFOUND relay.fullyjustified.net'), 'network');
  assert.equal(classifySetupFailure('HTTP 503 from the bundle server'), 'network');
  assert.equal(classifySetupFailure('spawnSync tectonic ETIMEDOUT'), 'timeout');
  assert.equal(classifySetupFailure(''), 'unknown');
  assert.equal(classifySetupFailure('something else entirely'), 'unknown');
});

test('each failure kind says which half of the job to look at', () => {
  assert.match(setupFailureAdvice('network'), /network, not the template/);
  assert.match(setupFailureAdvice('tex'), /template problem, not the network/);
  assert.match(setupFailureAdvice('timeout', { timeoutMs: 600_000 }), /10 minutes/);
  assert.match(setupFailureAdvice('unknown'), /output above/);
});

test('--check reports the plan without touching the network', () => {
  const result = spawnSync(process.execPath, [join(ROOT, 'warm-latex-cache.mjs'), '--check', '--json'], {
    cwd: ROOT, encoding: 'utf-8', timeout: 60_000,
  });
  const report = JSON.parse(result.stdout);
  if (report.ok) {
    assert.ok(report.engine, 'a plan names the engine it would warm with');
    assert.deepEqual(report.variants, setupVariants(report.engine));
    assert.ok(report.cacheDir, 'a plan names the cache directory it would fill');
    assert.equal(result.status, 0);
  } else {
    // No engine on this machine: the step says so instead of pretending.
    assert.match(report.error, /install-latex-engine\.mjs/);
    assert.equal(result.status, 1);
  }
});

test('the workflow prepares the engine in its own step, before the checks', () => {
  const workflow = readFileSync(WORKFLOW, 'utf-8');
  const job = workflow.slice(workflow.indexOf('\n  tool-suites:'), workflow.indexOf('\n  upgrade-gate:'));
  assert.ok(job.includes('tool-suites'), 'the tool-suites job is still there');

  const prepareAt = job.indexOf('Prepare the TeX engine and its bundle (network)');
  const runAt = job.indexOf('Run the suites that need Chromium or a TeX engine');
  assert.ok(prepareAt > 0, 'the setup step exists');
  assert.ok(runAt > prepareAt, 'the setup step runs before the checks');

  const prepare = job.slice(prepareAt, runAt);
  const run = job.slice(runAt);
  assert.match(prepare, /node install-latex-engine\.mjs/, 'the pinned engine is installed in setup');
  assert.match(prepare, /node warm-latex-cache\.mjs/, 'setup warms the bundle');
  assert.match(prepare, /timeout-minutes:/, 'setup has a budget of its own');
  assert.match(prepare, /TECTONIC_CACHE_DIR=\/tectonic-cache/, 'setup points the engine at the mounted cache');
  assert.match(run, /TECTONIC_CACHE_DIR=\/tectonic-cache/, 'the checks render from the same cache');
  assert.match(run, /--volume "\$RUNNER_TEMP\/tectonic-cache:\/tectonic-cache"/, 'the cache is the mounted directory');
  assert.match(prepare, /--volume "\$RUNNER_TEMP\/tectonic-cache:\/tectonic-cache"/);
  assert.doesNotMatch(run, /install-latex-engine\.mjs/, 'the check step no longer installs the engine');
  assert.doesNotMatch(run, /npm install/, 'the check step reuses the installed modules');
  assert.match(run, /test-all\.mjs --needs browser,latex/, 'the checks themselves are unchanged');
  assert.match(prepare, /--volume career-ops-node-modules:\/work\/node_modules/, 'the two steps share node_modules');
  assert.match(run, /--volume career-ops-node-modules:\/work\/node_modules/);
});
