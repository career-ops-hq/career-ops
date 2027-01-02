// The browser's egress proxy must not hold the process open once the browser is
// gone. A site that never closes its side of a tunnel did: a Greenhouse CDN kept
// prefetch-jds.mjs running for over a minute after its last line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PROXY = pathToFileURL(fileURLToPath(new URL('../lib/egress-proxy.mjs', import.meta.url))).href;

// One browser that hangs up while the site is still at work, in a process of its own.
async function exitsAlone(site, script) {
  await new Promise((done) => site.listen(0, '127.0.0.1', done));
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { connect } from 'node:net';
    import { startEgressProxy } from ${JSON.stringify(PROXY)};
    const proxy = await startEgressProxy({ env: {}, vet: async () => ({ ok: true, addresses: ['127.0.0.1'] }) });
    const site = 'site.example:${site.address().port}';
    ${script}
  `], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
  const [code, signal] = await new Promise((done) => child.on('close', (...result) => done(result)));
  clearTimeout(timer);
  return { out, end: [code, signal] };
}

test('a tunnel whose site never hangs up does not keep the process alive', async () => {
  const sockets = [];
  const site = createServer({ allowHalfOpen: true }, (socket) => { sockets.push(socket); socket.on('error', () => {}); socket.resume(); });
  const { out, end } = await exitsAlone(site, `
    const browser = connect(proxy.port, '127.0.0.1', () => browser.write('CONNECT ' + site + ' HTTP/1.1\\r\\n\\r\\n'));
    browser.once('data', (reply) => { console.log(String(reply).split('\\r')[0]); browser.end(); browser.unref(); });
  `);
  sockets.forEach((socket) => socket.destroy());
  site.close();
  assert.match(out, /200 Connection Established/);
  assert.deepEqual(end, [0, null], `the process did not exit by itself: ${out}`);
});

test('a plain http request the site never finishes answering does not either', async () => {
  for (const answer of ['', 'HTTP/1.1 200 OK\r\nContent-Length: 1000\r\n\r\nstart']) {
    const sockets = [];
    let asked = false;
    const site = createServer((socket) => { sockets.push(socket); socket.on('error', () => {}); socket.once('data', () => { asked = true; if (answer) socket.write(answer); }); });
    try {
      const { out, end } = await exitsAlone(site, `
        const browser = connect(proxy.port, '127.0.0.1', () => browser.write('GET http://' + site + '/ HTTP/1.1\\r\\nHost: ' + site + '\\r\\n\\r\\n'));
        browser.on('error', () => {});
        setTimeout(() => { console.log('hung up'); browser.destroy(); }, 1000);
      `);
      assert.match(out, /hung up/);
      assert.equal(asked, true, 'the request reached the site');
      assert.deepEqual(end, [0, null], `the process did not exit by itself: ${out}`);
    } finally {
      sockets.forEach((socket) => socket.destroy());
      site.close();
    }
  }
});
