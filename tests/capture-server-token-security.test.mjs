import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ensureToken } from '../capture-server.mjs';

const serverPath = fileURLToPath(new URL('../capture-server.mjs', import.meta.url));
const token = '0123456789abcdef0123456789abcdef0123456789abcdef';

function makeRoot(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'capture-server-token-'));
  mkdirSync(path.join(root, 'data'));
  writeFileSync(path.join(root, 'data', '.capture-token'), `${token}\n`);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('ensureToken tightens an existing token file to mode 0600 on POSIX', { skip: process.platform === 'win32' }, (t) => {
  const root = makeRoot(t);
  const tokenPath = path.join(root, 'data', '.capture-token');
  chmodSync(tokenPath, 0o644);

  assert.equal(ensureToken(root), token);
  assert.equal(statSync(tokenPath).mode & 0o777, 0o600);
});

test('capture-server masks a reused token and identifies its file in the startup banner', async (t) => {
  const root = makeRoot(t);
  const child = spawn(process.execPath, [serverPath, '--port', '0', '--no-eval'], {
    env: { ...process.env, CAREER_OPS_ROOT: root },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => child.kill('SIGTERM'));

  const output = await new Promise((resolve, reject) => {
    let stdout = '';
    const timeout = setTimeout(() => reject(new Error('capture-server did not print its startup banner')), 5000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      if (stdout.includes('token       ')) {
        clearTimeout(timeout);
        resolve(stdout);
      }
    });
    child.once('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`capture-server exited before printing its banner (${code})`));
    });
  });

  assert.match(output, /token +0123…cdef/);
  assert.doesNotMatch(output, new RegExp(token));
  assert.match(output, /data\/\.capture-token/);
});
