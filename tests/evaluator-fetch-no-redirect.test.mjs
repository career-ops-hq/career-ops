// tests/evaluator-fetch-no-redirect.test.mjs — openai-tailor passes
// redirect:'error' but openai-eval, ollama-eval and openrouter-runner call
// fetch() with default redirect handling: a 307/308 from a compromised gateway
// re-POSTs the CV+JD request body to another origin (Node fetch re-POSTs on
// 307/308). The privacy gate runs before fetch only, so it cannot see the hop.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

function startServers() {
  const second = { receives: 0, bodies: [] };
  const secondServer = http.createServer((req, res) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      second.receives++;
      second.bodies.push(data);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
    });
  });
  const firstServer = http.createServer((req, res) => {
    if (req.url === '/v1/chat/completions') {
      res.writeHead(307, { location: `http://127.0.0.1:${second.port}/v1/chat/completions` });
      res.end();
      return;
    }
    res.writeHead(404).end();
  });
  return new Promise((resolve) => {
    secondServer.listen(0, '127.0.0.1', () => {
      second.port = secondServer.address().port;
      firstServer.listen(0, '127.0.0.1', () => {
        resolve({ first: firstServer, second: secondServer, secondState: second, firstPort: firstServer.address().port });
      });
    });
  });
}

function runChild(cmd, args, opts) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, opts);
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

test('openai-eval does not follow a 307 redirect with the CV/JD body', async () => {
  const { first, second, secondState, firstPort } = await startServers();
  const dir = mkdtempSync(join(tmpdir(), 'openai-eval-redirect-'));
  try {
    mkdirSync(join(dir, 'config'), { recursive: true });
    mkdirSync(join(dir, 'modes'), { recursive: true });
    writeFileSync(join(dir, 'cv.md'), '# Synthetic Candidate\nWrites reliable software.\n');
    writeFileSync(join(dir, 'config', 'profile.yml'), 'language:\n  output: en\n');
    writeFileSync(join(dir, 'modes', '_profile.md'), 'Synthetic profile.\n');
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !/^(CAREER_OPS_|OPENAI_|DOTENV_|NODE_OPTIONS$|NODE_PATH$|HTTPS?_PROXY$|ALL_PROXY$)/i.test(key)));
    Object.assign(env, {
      CAREER_OPS_ROOT: dir,
      OPENAI_BASE_URL: `http://127.0.0.1:${firstPort}/v1`,
      OPENAI_API_KEY: 'sk-test-1234',
      DOTENV_CONFIG_QUIET: 'true',
    });
    const res = await runChild(process.execPath, [join(ROOT, 'openai-eval.mjs'), 'Synthetic JD body'], {
      cwd: dir, env,
    });
    assert.ok(res.status !== undefined && res.status !== null, 'child exited');
    assert.equal(secondState.receives, 0, `redirect target received ${secondState.receives} request(s): ${res.stdout}${res.stderr}`);
  } finally {
    first.close();
    second.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
