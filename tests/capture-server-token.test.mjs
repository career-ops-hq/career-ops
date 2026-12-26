// The capture server's bearer token (data/.capture-token).
//
// The run that creates the token prints it in full, because the user has to
// paste it into the extension. A later start prints it masked, so the secret
// does not land in every terminal scrollback and shared log; `--show-token`
// prints it again, and the banner names the file that holds it.
//
// A token file that already exists is reused as is, so one created by hand or
// copied in with a loose mode stayed readable by other local users. Reuse now
// tightens it to 0600 on POSIX. Windows has no POSIX modes, so it is skipped.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { ensureToken, maskToken } from '../capture-server.mjs';

const SERVER = path.join(import.meta.dirname, '..', 'capture-server.mjs');
const sandbox = mkdtempSync(path.join(tmpdir(), 'capture-token-suite-'));
test.after(() => rmSync(sandbox, { recursive: true, force: true }));

function dataRoot() {
  const root = mkdtempSync(path.join(sandbox, 'data-'));
  mkdirSync(path.join(root, 'data'), { recursive: true });
  return root;
}

/** Start the server on an OS-assigned port, return its banner once the token line is out, then stop it. */
function banner(root, args = []) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_DATA_DIR: '', CAREER_OPS_CAPTURE_EVAL: 'off' };
    const child = spawn(process.execPath, [SERVER, '--port', '0', ...args], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error(`no banner: ${out}${err}`)); }, 15000);
    child.stdout.on('data', (d) => {
      out += d;
      if (/^\s*token\b.*\n/m.test(out) && /Paste the token|--show-token/.test(out)) {
        clearTimeout(timer);
        child.kill('SIGTERM');
      }
    });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('close', () => { clearTimeout(timer); resolve(out); });
  });
}

const tokenLine = (out) => out.split('\n').find((l) => /^\s*token\b/.test(l)) || '';

test('the first start prints the token it creates in full', async () => {
  const root = dataRoot();
  const out = await banner(root);
  const token = readFileSync(path.join(root, 'data', '.capture-token'), 'utf-8').trim();
  assert.match(token, /^[0-9a-f]{48}$/);
  assert.ok(tokenLine(out).includes(token), out);
  assert.match(out, /Paste the token into the extension options page/);
});

test('a later start masks the token, and --show-token prints it again', async () => {
  const root = dataRoot();
  const token = ensureToken(root);

  const out = await banner(root);
  assert.equal(out.includes(token), false, `the full token was printed:\n${out}`);
  assert.ok(tokenLine(out).includes(maskToken(token)), out);
  assert.match(out, /--show-token/);
  assert.ok(out.includes(path.join(root, 'data', '.capture-token')), 'the banner names the token file');

  const shown = await banner(root, ['--show-token']);
  assert.ok(tokenLine(shown).includes(token), shown);
});

test('--quiet never prints the token, not even on the first start or with --show-token', async () => {
  const root = dataRoot();
  const first = await banner(root, ['--quiet']);
  const token = readFileSync(path.join(root, 'data', '.capture-token'), 'utf-8').trim();
  assert.match(token, /^[0-9a-f]{48}$/);
  assert.equal(first.includes(token), false, `the full token was printed:\n${first}`);
  assert.equal(first.includes(maskToken(token)), false, `part of the token was printed:\n${first}`);
  assert.ok(tokenLine(first).includes(path.join(root, 'data', '.capture-token')), first);

  const both = await banner(root, ['--quiet', '--show-token']);
  assert.equal(both.includes(token), false, `--show-token overrode --quiet:\n${both}`);
});

test('maskToken keeps only enough of the token to recognize it', () => {
  const token = 'a1b2c3d4'.repeat(6);
  const masked = maskToken(token);
  assert.equal(masked, 'a1b2…c3d4');
  assert.equal(masked.includes(token.slice(4, -4)), false);
  assert.equal(maskToken(''), '');
});

test('reusing a token file tightens a loose mode to 0600', { skip: process.platform === 'win32' && 'Windows has no POSIX file modes' }, () => {
  const root = dataRoot();
  const file = path.join(root, 'data', '.capture-token');
  writeFileSync(file, `${'f'.repeat(48)}\n`);
  chmodSync(file, 0o644);
  assert.equal(ensureToken(root), 'f'.repeat(48));
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

test('a token file created on first run is 0600', { skip: process.platform === 'win32' && 'Windows has no POSIX file modes' }, () => {
  const root = dataRoot();
  ensureToken(root);
  assert.equal(statSync(path.join(root, 'data', '.capture-token')).mode & 0o777, 0o600);
});

test('an empty token file with a loose mode is restricted before the new token is written', { skip: process.platform === 'win32' && 'Windows has no POSIX file modes' }, () => {
  const root = dataRoot();
  const file = path.join(root, 'data', '.capture-token');
  writeFileSync(file, '');
  chmodSync(file, 0o644);
  const token = ensureToken(root);
  assert.match(token, /^[0-9a-f]{48}$/);
  assert.equal(readFileSync(file, 'utf-8').trim(), token);
  assert.equal(statSync(file).mode & 0o777, 0o600);
});
