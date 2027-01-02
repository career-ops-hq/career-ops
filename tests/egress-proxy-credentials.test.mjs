import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { startEgressProxy } from '../lib/egress-proxy.mjs';

const basic = (user, pass) => `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;

test('an upstream proxy password with a literal % is sent as typed, not a crash', async () => {
  const seen = [];
  const upstream = http.createServer((req, res) => {
    seen.push(req.headers['proxy-authorization']);
    res.end('ok');
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const url = `http://us%40er:pa%ss@127.0.0.1:${upstream.address().port}`;
  const proxy = await startEgressProxy({ resolve: async () => ['93.184.216.34'], env: { http_proxy: url }, warn: () => {} });
  try {
    const status = await new Promise((resolve, reject) => {
      const socket = net.connect(proxy.port, '127.0.0.1', () => {
        socket.write('GET http://jobs.example/ HTTP/1.1\r\nHost: jobs.example\r\nConnection: close\r\n\r\n');
      });
      let data = '';
      socket.on('data', (chunk) => { data += chunk; });
      socket.on('close', () => resolve(data.split(' ')[1]));
      socket.on('error', reject);
      socket.setTimeout(3000, () => { socket.destroy(); reject(new Error('the request was never answered')); });
    });
    assert.equal(status, '200');
    assert.deepEqual(seen, [basic('us@er', 'pa%ss')]);
  } finally {
    await proxy.close();
    upstream.close();
  }
});
