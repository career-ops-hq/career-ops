// tests/evaluator-privacy-no-network.test.mjs — integration proof that the
// outbound privacy guard stops a real evaluator BEFORE any network call.
//
// tests/llm-outbound-bypass-guards.test.mjs covers assertLlmRequestAllowed
// and wrapFetch as units with a synthetic guard. That leaves the wiring
// unproven per evaluator: an engine that forgets its explicit gate (and
// whose ambient interceptor is then the only layer) would still pass every
// unit test. privacy-status.mjs exists because exactly that class of
// "diagnostic says active, evaluator runs unguarded" failure shipped before.
//
// This suite drives the real openai-eval.mjs entrypoint against a sandbox
// data root whose privacy config protects one configured value planted in
// the CV the prompt is built from. globalThis.fetch is replaced (preload)
// with a recording stub that must NEVER be called: the guard must throw
// before fetch, the process must exit non-zero, and no request body may
// leave the machine. A clean-CV control run proves the same wiring reaches
// fetch when nothing protected is present.
//
// Run: node --test tests/evaluator-privacy-no-network.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describeSpawn, exitedNonZero } from './helpers/describe-spawn.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const PROTECTED = 'protected-value-12345@example.invalid';

function setupRoot(cvBody) {
  const root = mkdtempSync(join(tmpdir(), 'co-eval-privacy-'));
  mkdirSync(join(root, 'config'), { recursive: true });
  mkdirSync(join(root, 'modes'), { recursive: true });
  mkdirSync(join(root, 'data'), { recursive: true });
  writeFileSync(join(root, 'cv.md'), cvBody);
  writeFileSync(join(root, 'config', 'profile.yml'), 'name: Jane Doe\n');
  writeFileSync(join(root, 'config', 'privacy.yml'), [
    'enabled: true',
    'values:',
    `  - ${PROTECTED}`,
    'auto_detect:',
    '  email: false',
    '  phone: false',
    '',
  ].join('\n'));
  writeFileSync(join(root, 'jd.txt'), 'Senior Platform Engineer role at Acme. Build reliable systems.\n');
  return root;
}

function runEval(root, markerFile) {
  const preload = join(root, 'preload-fetch-recorder.mjs');
  writeFileSync(preload, `
    import { writeFileSync } from 'node:fs';
    globalThis.fetch = async (url, init) => {
      writeFileSync(${JSON.stringify(markerFile)}, JSON.stringify({ url: String(url), called: true }));
      return new Response(JSON.stringify({
        choices: [{ index: 0, message: { content: '85\\n**Global:** 4.2/5' }, finish_reason: 'stop' }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
  `);
  const env = {
    ...process.env,
    CAREER_OPS_ROOT: root,
    CAREER_OPS_TRACKER: '',
    TMP: join(root, 'tmp'),
    TEMP: join(root, 'tmp'),
    TMPDIR: join(root, 'tmp'),
  };
  delete env.OPENAI_API_KEY;
  delete env.OPENAI_BASE_URL;
  delete env.OPENAI_MODEL;
  // Isolate the privacy configuration from the developer's own: an inherited
  // config path, redact mode or bypass would change what the guard does and
  // make this suite pass or fail for reasons outside its fixtures.
  delete env.PRIVACY_REDACT;
  delete env.PRIVACY_GUARD;
  delete env.PRIVACY_BYPASS_TOKEN;
  env.CAREER_OPS_PRIVACY = join(root, 'config', 'privacy.yml');
  // Same for the profile: getProfilePath() prefers CAREER_OPS_PROFILE, and an
  // inherited override would feed the developer's own profile to the prompt.
  env.CAREER_OPS_PROFILE = join(root, 'config', 'profile.yml');
  mkdirSync(join(root, 'tmp'), { recursive: true });
  // Mutation note (verified during development): commenting out the explicit
  // assertLlmRequestAllowed call in openai-eval.mjs does NOT make this test
  // fail, and commenting out its explicit installPiiInterceptor() call does
  // not either — lib/pii-interceptor.mjs self-installs on module load
  // (pii-interceptor.mjs:235), so the ambient layer is armed by import alone.
  // What this suite pins is the composed behaviour a user relies on: with a
  // protected value anywhere in the prompt inputs, the real evaluator exits
  // non-zero and fetch is never called; without one, fetch is reached.
  return spawnSync(
    process.execPath,
    [
      '--import', pathToFileURL(preload).href,
      join(ROOT, 'openai-eval.mjs'),
      '--url', 'http://127.0.0.1:1234/v1',
      '--model', 'test-model',
      '--file', join(root, 'jd.txt'),
    ],
    { cwd: root, encoding: 'utf8', env, timeout: 60_000 },
  );
  // NOTE: the script path must stay absolute (join(ROOT, ...)). With cwd at
  // the sandbox root, a relative 'openai-eval.mjs' dies with
  // ERR_MODULE_NOT_FOUND before any guard runs — which looks exactly like a
  // privacy refusal (non-zero exit, fetch never called). The assertions below
  // therefore also require the guard's own wording, not just exit != 0.
}

test('openai-eval refuses to call the network when the prompt carries a protected value', () => {
  const root = setupRoot(`# Jane Doe\n\nReachable at ${PROTECTED} for details.\n`);
  const marker = join(root, 'fetch-called.json');
  try {
    const res = runEval(root, marker);
    assert.ok(exitedNonZero(res), describeSpawn(res, 'the guard must stop the run'));
    // The guard's own diagnostic, not the unconditional startup banner (which
    // also matches /privacy/i): a TypeError or another early crash must not
    // be able to satisfy this assertion.
    assert.match(res.stderr + res.stdout, /Privacy guard blocked an outbound LLM request/);
    assert.equal(existsSync(marker), false, 'fetch must never be called when the guard blocks the request');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('control: openai-eval reaches fetch when no protected value is present', () => {
  const root = setupRoot('# Jane Doe\n\nSenior platform engineer.\n');
  const marker = join(root, 'fetch-called.json');
  try {
    const res = runEval(root, marker);
    const called = JSON.parse(readFileSync(marker, 'utf8'));
    assert.equal(called.called, true, `fetch must be reached on a clean run (${describeSpawn(res)})`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
