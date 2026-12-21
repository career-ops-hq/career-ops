import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { createServer, ensureToken } from '../capture-server.mjs';
import { listenOnSafePort } from './helpers/listen-safe-port.mjs';

for (const key of Object.keys(process.env)) {
  if (/^GIT_/i.test(key)) delete process.env[key];
}

const sandbox = mkdtempSync(path.join(tmpdir(), 'capture-server-default-'));
test.after(() => rmSync(sandbox, { recursive: true, force: true }));

function git(root, ...args) {
  return spawnSync('git', args, { cwd: root, encoding: 'utf-8', env: {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: path.join(sandbox, 'no-global-config'),
    GIT_TERMINAL_PROMPT: '0',
  } });
}

test('POST /capture does not commit unless commit is true', async () => {
  const root = mkdtempSync(path.join(sandbox, 'data-'));
  mkdirSync(path.join(root, 'data'), { recursive: true });
  writeFileSync(path.join(root, 'data', 'pipeline.md'), '# Pipeline\n\n## Pending\n\n## Processed\n');

  assert.equal(git(root, 'init', '-q').status, 0);
  assert.equal(git(root, 'config', 'user.email', 'capture@example.test').status, 0);
  assert.equal(git(root, 'config', 'user.name', 'Capture Test').status, 0);
  assert.equal(git(root, 'add', '--', 'data/pipeline.md').status, 0);
  assert.equal(git(root, 'commit', '-qm', 'initial').status, 0);
  const before = git(root, 'rev-parse', 'HEAD').stdout.trim();

  const token = ensureToken(root);
  const server = createServer({ dataRoot: root, token, evalEnabled: false });
  await listenOnSafePort(server);
  const { port } = server.address();

  try {
    const res = await fetch(`http://127.0.0.1:${port}/capture`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Capture-Token': token },
      body: JSON.stringify({ url: 'https://acme.test/jobs/no-commit-field', title: 'Engineer at Acme', evaluate: false }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();

    assert.equal(body.committed, false, JSON.stringify(body));
    assert.equal(body.pushed, false, JSON.stringify(body));
    assert.equal(git(root, 'rev-parse', 'HEAD').stdout.trim(), before);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
