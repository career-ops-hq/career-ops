// tests/capture-server-quiet-token.test.mjs — the capture token must not be
// printed to stdout in quiet mode.
//
// capture-server prints its bearer token at startup so the user can paste it
// into the extension options. That is the documented setup flow, but the
// token then lives in every terminal log, scrollback and screenshot. The
// token file itself is 0600 under the data root, so `--quiet` gives
// log-collecting setups (systemd, tmux capture, CI) a way to start the server
// without the secret entering stdout: the startup banner omits the token and
// points at the token file instead. Default output is unchanged.
//
// Run: node --test tests/capture-server-quiet-token.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT } from './helpers.mjs';

function startServer(root, extraArgs) {
  const child = spawn(process.execPath, [join(ROOT, 'capture-server.mjs'), '--port', '0', ...extraArgs], {
    cwd: root,
    env: {
      ...process.env,
      CAREER_OPS_ROOT: root,
      CAREER_OPS_TRACKER: '',
      TMP: join(root, 'tmp'),
      TEMP: join(root, 'tmp'),
      TMPDIR: join(root, 'tmp'),
    },
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  return { child, output: () => ({ stdout, stderr }) };
}

async function waitForBanner(running, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { stdout } = running.output();
    if (stdout.includes('listening') && stdout.includes('token')) return stdout;
    if (running.child.exitCode !== null) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  return running.output().stdout;
}

async function stopServer(running) {
  const { child } = running;
  if (child.exitCode === null) {
    child.kill();
    await Promise.race([
      new Promise((r) => child.once('exit', r)),
      new Promise((r) => setTimeout(r, 3_000)),
    ]);
  }
}

test('--quiet starts the capture server without printing the token', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'co-capture-quiet-'));
  const running = startServer(root, ['--quiet']);
  try {
    const banner = await waitForBanner(running);
    assert.match(banner, /listening/, 'server must announce its address');
    const tokenFile = join(root, 'data', '.capture-token');
    const token = readFileSync(tokenFile, 'utf8').trim();
    assert.ok(token.length >= 32, 'the token file must hold a real token');
    assert.equal(banner.includes(token), false, 'quiet mode must never print the token value');
    assert.match(banner, /quiet/i, 'quiet mode must say where the token lives instead');
  } finally {
    await stopServer(running);
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('default startup still prints the token for the extension setup flow', async () => {
  const root = mkdtempSync(join(tmpdir(), 'co-capture-loud-'));
  const running = startServer(root, []);
  try {
    const banner = await waitForBanner(running);
    const token = readFileSync(join(root, 'data', '.capture-token'), 'utf8').trim();
    assert.ok(banner.includes(token), 'the default banner keeps the documented setup flow');
  } finally {
    await stopServer(running);
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
