import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createServer, ensureToken } from '../capture-server.mjs';
import { listenOnSafePort } from './helpers/listen-safe-port.mjs';

function makeRoot(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'capture-server-sec-'));
  mkdirSync(path.join(root, 'data'), { recursive: true });
  writeFileSync(path.join(root, 'data', 'pipeline.md'), '# Pipeline\n\n## Pending\n\n## Processed\n');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function rawRequest({ port, method = 'GET', reqPath = '/health', headers = {}, body = '' }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: reqPath, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        json: JSON.parse(Buffer.concat(chunks).toString('utf-8')),
      }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function rawHttp10NoHost({ port, reqPath = '/health' }) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: '127.0.0.1', port }, () => {
      sock.end(`GET ${reqPath} HTTP/1.0\r\nConnection: close\r\n\r\n`);
    });
    const chunks = [];
    sock.on('data', (c) => chunks.push(c));
    sock.on('error', reject);
    sock.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf-8');
      const status = Number(/^HTTP\/\d\.\d\s+(\d{3})/.exec(raw)?.[1] || 0);
      resolve(status);
    });
  });
}

test('capture-server refuses DNS-rebinding Host headers and credential-smuggled Hosts', async (t) => {
  const root = makeRoot(t);
  const token = ensureToken(root);
  const server = createServer({ dataRoot: root, token, evalEnabled: false, allowNetwork: false });
  await listenOnSafePort(server);
  t.after(() => new Promise((r) => server.close(r)));
  const { port } = server.address();

  for (const badHost of [`evil.example:${port}`, `localhost.example:${port}`, `evil@127.0.0.1:${port}`, '   ']) {
    const res = await rawRequest({
      port,
      method: 'POST',
      reqPath: '/capture',
      headers: {
        Host: badHost,
        'Content-Type': 'application/json',
        'X-Capture-Token': token,
      },
      body: JSON.stringify({ url: 'https://acme.test/jobs/1', commit: false }),
    });
    assert.equal(res.status, 403, `expected 403 for Host=${JSON.stringify(badHost)}, got ${res.status}`);
    assert.equal(res.json.ok, false);
  }

  assert.equal(await rawHttp10NoHost({ port }), 403, 'expected 403 for HTTP/1.0 request missing Host header');

  for (const okHost of [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]) {
    const res = await rawRequest({ port, headers: { Host: okHost } });
    assert.equal(res.status, 200, `expected 200 for Host=${okHost}`);
    assert.equal(res.json.ok, true);
  }
});

test('capture-server rejects non-extension Origin headers across health and capture routes', async (t) => {
  const root = makeRoot(t);
  const token = ensureToken(root);
  const server = createServer({ dataRoot: root, token, evalEnabled: false, allowNetwork: false });
  await listenOnSafePort(server);
  t.after(() => new Promise((r) => server.close(r)));
  const { port } = server.address();

  for (const badOrigin of ['https://evil.example', 'http://127.0.0.1:3000', 'null', 'https://chrome-extension.evil/abc']) {
    const health = await rawRequest({ port, headers: { Origin: badOrigin } });
    assert.equal(health.status, 403, `expected 403 for /health Origin=${badOrigin}`);
    assert.equal(health.headers['access-control-allow-origin'], undefined);

    const capture = await rawRequest({
      port,
      method: 'POST',
      reqPath: '/capture',
      headers: { Origin: badOrigin, 'Content-Type': 'application/json', 'X-Capture-Token': token },
      body: JSON.stringify({ url: 'https://acme.test/jobs/2', commit: false }),
    });
    assert.equal(capture.status, 403, `expected 403 for /capture Origin=${badOrigin}`);
  }

  for (const extOrigin of ['chrome-extension://abcdefghijklmnop', 'moz-extension://123e4567-e89b-12d3-a456-426614174000']) {
    const health = await rawRequest({ port, headers: { Origin: extOrigin } });
    assert.equal(health.status, 200);
    assert.equal(health.headers['access-control-allow-origin'], extOrigin);
  }
});

test('capture-server returns 400 instead of 500 for non-object JSON payloads and sets timeouts', async (t) => {
  const root = makeRoot(t);
  const token = ensureToken(root);
  const server = createServer({ dataRoot: root, token, evalEnabled: false, allowNetwork: false });
  await listenOnSafePort(server);
  t.after(() => new Promise((r) => server.close(r)));
  const { port } = server.address();

  assert.ok(server.requestTimeout > 0);
  assert.ok(server.headersTimeout > 0);

  for (const payload of ['null', '[]', '"text"', '42']) {
    const res = await rawRequest({
      port,
      method: 'POST',
      reqPath: '/capture',
      headers: { 'Content-Type': 'application/json', 'X-Capture-Token': token },
      body: payload,
    });
    assert.equal(res.status, 400, `expected 400 for payload ${payload}, got ${res.status}`);
    assert.match(res.json.error, /JSON object/);
  }
});
