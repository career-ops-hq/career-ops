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
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_SETUP_TIMEOUT_MS, classifySetupFailure, probePayload, setupFailureAdvice, setupTimeoutMs, setupVariants,
} from '../lib/latex-bundle.mjs';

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

test('the probe payload builds through build-cv-latex.mjs for both templates', () => {
  const dir = mkdtempSync(join(tmpdir(), 'latex-bundle-'));
  try {
    const input = join(dir, 'probe.json');
    writeFileSync(input, JSON.stringify(probePayload()));
    for (const [variant, args] of [['standard', []], ['cjk', ['--template=cjk']]]) {
      const tex = join(dir, `${variant}.tex`);
      const build = spawnSync(process.execPath, [join(ROOT, 'build-cv-latex.mjs'), input, tex, ...args], {
        cwd: ROOT, encoding: 'utf-8', timeout: 60_000,
      });
      assert.equal(build.status, 0, `${variant}: ${(build.stderr || build.stdout).trim().slice(-400)}`);
      assert.ok(existsSync(tex), `${variant}: build-cv-latex.mjs wrote no .tex`);
      const body = readFileSync(tex, 'utf-8');
      assert.match(body, /\\documentclass/, `${variant}: the preamble the fetch depends on is missing`);
      assert.match(body, /\\begin\{document\}/, `${variant}: the document never opens`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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
