import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  startPdfServer,
  requestPdfRender,
  ensureSharedPdfServer,
} from '../lib/pdf-server.mjs';

function testSocket(dir, label) {
  if (process.platform === 'win32') {
    return `\\\\.\\pipe\\career-ops-pdf-guard-${process.pid}-${label}-${Math.random().toString(36).slice(2)}`;
  }
  return join(dir, `${label}.sock`);
}

test('slow-loris / stalled IPC clients do not starve startPdfServer render slots', { timeout: 3_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'co-pdf-loris-'));
  const socketPath = testSocket(dir, 'loris');
  const stalls = [];
  const server = await startPdfServer({
    socketPath,
    readTimeoutMs: 40,
    launchBrowser: async () => ({ async close() {} }),
    render: async (_browser, html, outputPath) => {
      writeFileSync(outputPath, html);
      return { outputPath, pageCount: 1, size: Buffer.byteLength(html) };
    },
  });
  try {
    // Open more stalled sockets than createLimiter(4) slots and send nothing.
    for (let i = 0; i < 6; i++) {
      const sock = net.connect(socketPath);
      sock.on('error', () => {});
      stalls.push(sock);
    }
    const out = join(dir, 'ok.pdf');
    const res = await requestPdfRender(socketPath, {
      html: '<p>unblocked</p>',
      outputPath: out,
      opts: {},
      timeoutMs: 1_000,
    });
    assert.equal(res.pageCount, 1);
    assert.equal(readFileSync(out, 'utf8'), '<p>unblocked</p>');
  } finally {
    for (const sock of stalls) sock.destroy();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('startPdfServer reads a request that arrived before a late read timeout ran', { timeout: 5_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'co-pdf-late-timer-'));
  const socketPath = testSocket(dir, 'late');
  const server = await startPdfServer({
    socketPath,
    readTimeoutMs: 300,
    launchBrowser: async () => ({ async close() {} }),
    render: async (_browser, html, outputPath) => ({ outputPath, pageCount: 1, size: Buffer.byteLength(html) }),
  });
  try {
    // Hold the server's read timer and fire it by hand, so no real time is
    // involved. It is armed once the server has accepted the connection.
    const realSetTimeout = globalThis.setTimeout;
    let expireRead;
    const armed = new Promise((resolve) => {
      t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => {
        if (ms !== 300 || expireRead) return realSetTimeout(fn, ms, ...args);
        expireRead = fn;
        resolve();
        return realSetTimeout(() => {}, 0);
      });
    });
    const chunks = [];
    const sock = net.connect(socketPath);
    const replied = new Promise((resolve, reject) => {
      sock.on('data', (c) => chunks.push(c));
      sock.on('error', reject);
      sock.on('end', () => resolve(JSON.parse(Buffer.concat(chunks).subarray(4).toString('utf8'))));
    });
    await Promise.all([armed, new Promise((resolve) => sock.once('connect', resolve))]);
    t.mock.restoreAll();
    const body = Buffer.from(JSON.stringify({ html: '<p>sent</p>', outputPath: join(dir, 'late.pdf'), opts: {} }));
    const head = Buffer.alloc(4);
    head.writeUInt32BE(body.length);
    // The request arrives and the timer expires before the next socket read,
    // as on a busy host. Called from setImmediate, that read comes before any
    // setImmediate the timer queues.
    await new Promise((resolve) => setImmediate(() => {
      sock.write(Buffer.concat([head, body]));
      expireRead();
      resolve();
    }));
    const reply = await replied;
    assert.equal(reply.ok, true);

    // A client that sends nothing is still dropped.
    const answered = await new Promise((resolve) => {
      let bytes = 0;
      const sock = net.connect(socketPath);
      sock.on('data', (c) => { bytes += c.length; });
      sock.on('error', () => {});
      sock.on('close', () => resolve(bytes));
    });
    assert.equal(answered, 0, 'a silent client is dropped with no reply');
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('startPdfServer validates IPC payload and filters unknown/prototype opts without launching browser', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'co-pdf-opts-'));
  const socketPath = testSocket(dir, 'opts');
  let launches = 0;
  let seenOpts = null;
  const server = await startPdfServer({
    socketPath,
    launchBrowser: async () => {
      launches += 1;
      return { async close() {} };
    },
    render: async (_browser, html, outputPath, opts) => {
      seenOpts = opts;
      writeFileSync(outputPath, html);
      return { outputPath, pageCount: 1, size: Buffer.byteLength(html) };
    },
  });
  try {
    // Send a null payload directly over raw framed IPC — browser must not launch.
    const rawResp = await new Promise((resolve, reject) => {
      const sock = net.connect(socketPath, () => {
        const body = Buffer.from('null');
        const head = Buffer.alloc(4);
        head.writeUInt32BE(body.length);
        sock.write(Buffer.concat([head, body]));
      });
      const chunks = [];
      sock.on('data', (c) => chunks.push(c));
      sock.on('error', reject);
      sock.on('end', () => {
        const buf = Buffer.concat(chunks);
        resolve(JSON.parse(buf.subarray(4).toString('utf8')));
      });
    });
    assert.equal(rawResp.ok, false);
    assert.match(rawResp.error, /invalid PDF render request payload/);
    assert.equal(launches, 0, 'invalid payload must not launch Chromium');

    // Oversized declared frame is rejected promptly before allocating.
    const oversizedClosed = await new Promise((resolve) => {
      const sock = net.connect(socketPath, () => {
        sock.resume();
        const head = Buffer.alloc(4);
        head.writeUInt32BE(64 * 1024 * 1024);
        sock.write(head);
      });
      sock.on('error', () => resolve(true));
      sock.on('close', () => resolve(true));
    });
    assert.equal(oversizedClosed, true);

    // Null opts on client side does not throw TypeError, and server enforces OPT_KEYS allowlist.
    const out = join(dir, 'clean.pdf');
    await requestPdfRender(socketPath, { html: '<p>clean</p>', outputPath: out, opts: null });
    assert.deepEqual(seenOpts, {});

    await new Promise((resolve, reject) => {
      const sock = net.connect(socketPath, () => {
        sock.resume();
        const rawPayload = JSON.stringify({
          html: '<p>filtered</p>',
          outputPath: out,
          opts: { reportNum: '12', manifestLocation: { manifestPath: '/tmp/x/pdf-index.tsv', workspaceRoot: '/tmp/x' }, evilKey: 'drop-me' },
        });
        const body = Buffer.from(rawPayload);
        const head = Buffer.alloc(4);
        head.writeUInt32BE(body.length);
        sock.write(Buffer.concat([head, body]));
      });
      sock.on('error', reject);
      sock.on('end', resolve);
    });
    assert.equal(seenOpts.reportNum, '12');
    assert.equal('evilKey' in seenOpts, false, 'server must strip non-allowlisted option keys');
    assert.deepEqual(
      seenOpts.manifestLocation,
      { manifestPath: '/tmp/x/pdf-index.tsv', workspaceRoot: '/tmp/x' },
      'the client\'s pre-launch manifest snapshot reaches the painter (#8898)',
    );
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ensureSharedPdfServer fails fast when the child process exits before listening', { timeout: 3_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'co-pdf-failfast-'));
  const scriptPath = join(dir, 'exit-immediately.mjs');
  writeFileSync(scriptPath, "throw new Error('exit before listening');\n");
  const savedSocket = process.env.CAREER_OPS_PDF_SOCKET;
  process.env.CAREER_OPS_PDF_SOCKET = testSocket(dir, 'never');
  const start = Date.now();
  try {
    await assert.rejects(
      ensureSharedPdfServer(scriptPath, dir, dir),
      (err) => err.code === 'PDF_SERVER_UNAVAILABLE' && /exited before listening/.test(err.message),
    );
    assert.ok(Date.now() - start < 2_500, 'should fail fast instead of waiting full 15s');
    assert.equal(existsSync(scriptPath), true);
  } finally {
    if (savedSocket === undefined) delete process.env.CAREER_OPS_PDF_SOCKET;
    else process.env.CAREER_OPS_PDF_SOCKET = savedSocket;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('startPdfServer cleans up socket and rethrows FS error without ReferenceError when PID write fails', async (t) => {
  if (process.platform === 'win32') return t.skip('uses Unix socket path for .pid collision');
  const dir = mkdtempSync(join(tmpdir(), 'co-pdf-pid-fail-'));
  const socketPath = testSocket(dir, 'pidfail');
  mkdirSync(`${socketPath}.pid`, { recursive: true });
  try {
    await assert.rejects(
      startPdfServer({
        socketPath,
        launchBrowser: async () => ({ async close() {} }),
        render: async () => ({ outputPath: 'x.pdf', pageCount: 1, size: 1 }),
      }),
      (err) => err && !(err instanceof ReferenceError),
    );
    assert.equal(existsSync(socketPath), false, 'failed startup must unlink bound socket');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('startPdfServer shutdown destroys queued requests and does not hang', { timeout: 10_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'co-pdf-shutdown-'));
  const socketPath = testSocket(dir, 'shutdown');
  let active = 0;
  let releaseRenders;
  const gate = new Promise((resolve) => { releaseRenders = resolve; });
  let fourEntered;
  const allFour = new Promise((resolve) => { fourEntered = resolve; });

  const server = await startPdfServer({
    socketPath,
    launchBrowser: async () => ({ async close() {} }),
    render: async (_browser, html, outputPath) => {
      active += 1;
      if (active === 4) fourEntered();
      await gate;
      return { outputPath, pageCount: 1, size: Buffer.byteLength(html) };
    },
  });
  try {
    const reqs = Array.from({ length: 5 }, (_, i) =>
      requestPdfRender(socketPath, { html: `<p>${i}</p>`, outputPath: join(dir, `${i}.pdf`), opts: {}, timeoutMs: 5_000 })
        .then((value) => ({ value }), (err) => ({ rejected: err })),
    );
    await allFour;
    await new Promise((r) => setTimeout(r, 30));
    const startedAt = Date.now();
    const closing = server.close();
    releaseRenders();
    const results = await Promise.all(reqs);
    await closing;
    // Shutdown itself released the queued request, long before its 5s client
    // timeout could destroy the socket and make close() finish by accident.
    assert.ok(Date.now() - startedAt < 2_000, 'shutdown must not wait for the client timeout');
    const dropped = results.filter((r) => r.rejected);
    assert.equal(dropped.length, 1, 'exactly the queued request is dropped');
    assert.equal(dropped[0].rejected.code, 'PDF_SERVER_UNAVAILABLE');
    assert.match(dropped[0].rejected.message, /dropped the request/);
    assert.doesNotMatch(dropped[0].rejected.message, /timed out/);
    assert.equal(results.filter((r) => r.value).length, 4, 'the four running renders finish');
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
