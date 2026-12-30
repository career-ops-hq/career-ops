import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { getBash } from './helpers.mjs';
import { validPdf } from './helpers/pdf-fixtures.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const NODE = process.execPath;

// Windows IPC only listens on named pipes, the same kind of path the batch uses there.
function testSocket(dir) {
  if (process.platform === 'win32') return `\\\\.\\pipe\\career-ops-pdf-test-${process.pid}-${Math.random().toString(36).slice(2)}`;
  return join(dir, 'pdf.sock');
}

// renderHtmlToPdf prints lines that start with an emoji. When such a line reaches the
// `node --test` parent in the same read as a test report, Node 22 takes its bytes for the
// next report's length and fails the whole file (nodejs/node#65934).
function muteLog(t) {
  t.mock.method(console, 'log', () => {});
}

function runNode(args, env) {
  return spawnSync(NODE, args, {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    env: { ...process.env, CAREER_OPS_PDF_SHARED: '', ...env },
  });
}

test('build-cv-html self-test does not load Playwright', () => {
  const marker = join(tmpdir(), `playwright-marker-${process.pid}.txt`);
  rmSync(marker, { force: true });
  const result = runNode([
    '--import', pathToFileURL(join(ROOT, 'tests/helpers/block-playwright-register.mjs')).href,
    'build-cv-html.mjs',
    '--test',
  ], { PLAYWRIGHT_MARKER: marker });
  const loaded = (() => {
    try { return readFileSync(marker, 'utf8'); } catch { return ''; }
  })();
  rmSync(marker, { force: true });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(loaded, '', 'build-cv-html loaded Playwright');
});

test('one shared browser paints two documents', async () => {
  const serverMod = await import(new URL('../lib/pdf-server.mjs', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-pdf-shared-'));
  const socketPath = testSocket(dir);
  let launches = 0;
  const server = await serverMod.startPdfServer({
    socketPath,
    launchBrowser: async () => {
      launches += 1;
      return { async close() {} };
    },
    render: async (_browser, html, outputPath) => {
      writeFileSync(outputPath, html);
      return { outputPath, pageCount: 1, size: Buffer.byteLength(html) };
    },
  });
  try {
    const first = await serverMod.requestPdfRender(socketPath, {
      html: '<p>one</p>',
      outputPath: join(dir, 'one.pdf'),
      opts: {},
    });
    const second = await serverMod.requestPdfRender(socketPath, {
      html: '<p>two</p>',
      outputPath: join(dir, 'two.pdf'),
      opts: {},
    });
    assert.equal(launches, 1);
    assert.equal(first.pageCount, 1);
    assert.equal(second.size, Buffer.byteLength('<p>two</p>'));
    assert.equal(readFileSync(join(dir, 'one.pdf'), 'utf8'), '<p>one</p>');
    assert.equal(readFileSync(join(dir, 'two.pdf'), 'utf8'), '<p>two</p>');
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('renderHtmlToPdf uses the shared browser when the batch asks it to', async (t) => {
  muteLog(t);
  const serverMod = await import(new URL('../lib/pdf-server.mjs', import.meta.url));
  const { renderHtmlToPdf } = await import(new URL('../generate-pdf.mjs', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-pdf-delegate-'));
  const socketPath = testSocket(dir);
  let launches = 0;
  const seen = [];
  const server = await serverMod.startPdfServer({
    socketPath,
    launchBrowser: async () => {
      launches += 1;
      return { async close() {} };
    },
    render: async (_browser, html, outputPath, opts) => {
      seen.push(opts.reportNum);
      writeFileSync(outputPath, 'shared-pdf');
      return { outputPath, pageCount: 1, size: 10 };
    },
  });
  const previousShared = process.env.CAREER_OPS_PDF_SHARED;
  const previousSocket = process.env.CAREER_OPS_PDF_SOCKET;
  process.env.CAREER_OPS_PDF_SHARED = '1';
  process.env.CAREER_OPS_PDF_SOCKET = socketPath;
  try {
    const outputPath = join(dir, 'shared-delegate.pdf');
    const result = await renderHtmlToPdf('<html><body><p>Casey Example</p></body></html>', outputPath, {
      reportNum: '404',
      workspaceRoot: dir,
      baseDir: dir,
    });
    assert.equal(launches, 1);
    assert.deepEqual(seen, ['404']);
    assert.equal(result.pageCount, 1);
    assert.equal(readFileSync(outputPath, 'utf8'), 'shared-pdf');
  } finally {
    if (previousShared === undefined) delete process.env.CAREER_OPS_PDF_SHARED;
    else process.env.CAREER_OPS_PDF_SHARED = previousShared;
    if (previousSocket === undefined) delete process.env.CAREER_OPS_PDF_SOCKET;
    else process.env.CAREER_OPS_PDF_SOCKET = previousSocket;
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('sourceMtime survives the shared-renderer round trip', async () => {
  const serverMod = await import(new URL('../lib/pdf-server.mjs', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-pdf-source-mtime-'));
  const socketPath = testSocket(dir);
  let receivedMtime;
  const server = await serverMod.startPdfServer({
    socketPath,
    launchBrowser: async () => ({ async close() {} }),
    render: async (_browser, html, outputPath, opts) => {
      receivedMtime = opts.sourceMtime;
      writeFileSync(outputPath, html);
      return { outputPath, pageCount: 1, size: Buffer.byteLength(html) };
    },
  });
  try {
    const sourceMtime = 1700000000123;
    await serverMod.requestPdfRender(socketPath, {
      html: '<p>mtime</p>',
      outputPath: join(dir, 'mtime.pdf'),
      opts: { sourceMtime },
    });
    assert.equal(receivedMtime, sourceMtime);
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a painter that is gone reads as unavailable, so the caller paints locally', async () => {
  const serverMod = await import(new URL('../lib/pdf-server.mjs', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-pdf-gone-'));
  try {
    await assert.rejects(
      serverMod.requestPdfRender(testSocket(dir), { html: '<p>x</p>', outputPath: join(dir, 'x.pdf'), opts: {} }),
      (err) => err.code === 'PDF_SERVER_UNAVAILABLE',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a painter that never answers times out as unavailable', { timeout: 2000 }, async () => {
  const serverMod = await import(new URL('../lib/pdf-server.mjs', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-pdf-hang-'));
  const hanging = testSocket(dir);
  const hanger = net.createServer((socket) => {
    socket.on('data', () => {});
  });
  await new Promise((resolve) => hanger.listen(hanging, resolve));
  try {
    await assert.rejects(
      serverMod.requestPdfRender(hanging, {
        html: '<p>z</p>',
        outputPath: join(dir, 'z.pdf'),
        opts: {},
        timeoutMs: 50,
      }),
      (err) => err.code === 'PDF_SERVER_UNAVAILABLE' && /timed out/.test(err.message) && !/dropped/.test(err.message)
        && /may already have written this PDF/.test(err.message),
    );
  } finally {
    await new Promise((resolve) => hanger.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a painter that drops the request reads as unavailable, and a render error does not', async () => {
  const serverMod = await import(new URL('../lib/pdf-server.mjs', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-pdf-drop-'));
  const failing = testSocket(dir);
  const server = await serverMod.startPdfServer({
    socketPath: failing,
    launchBrowser: async () => ({ async close() {} }),
    render: async () => { throw new Error('bad html'); },
  });
  const dropping = process.platform === 'win32' ? testSocket(dir) : join(dir, 'drop.sock');
  const dropper = net.createServer((socket) => socket.once('data', () => socket.destroy()));
  await new Promise((resolve) => dropper.listen(dropping, resolve));
  try {
    await assert.rejects(
      serverMod.requestPdfRender(failing, { html: '<p>x</p>', outputPath: join(dir, 'x.pdf'), opts: {} }),
      (err) => err.message === 'bad html' && err.code === undefined,
    );
    await assert.rejects(
      serverMod.requestPdfRender(dropping, { html: '<p>y</p>', outputPath: join(dir, 'y.pdf'), opts: {} }),
      (err) => err.code === 'PDF_SERVER_UNAVAILABLE',
    );
  } finally {
    await server.close();
    await new Promise((resolve) => dropper.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});

// A painter started from a build before verification (#1926): the same frame
// format and payload check, and it paints and replies without verifying.
async function startOldPainter(socketPath) {
  const painted = [];
  const server = net.createServer((socket) => {
    let buf = Buffer.alloc(0);
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length < 4 || buf.length < 4 + buf.readUInt32BE(0)) return;
      const payload = JSON.parse(buf.subarray(4, 4 + buf.readUInt32BE(0)).toString('utf8'));
      let reply;
      if (typeof payload.html !== 'string' || typeof payload.outputPath !== 'string' || !payload.outputPath.trim()) {
        reply = { ok: false, error: 'invalid PDF render request payload' };
      } else {
        writeFileSync(payload.outputPath, 'unverified-pdf');
        painted.push(payload.outputPath);
        reply = { ok: true, outputPath: payload.outputPath, pageCount: 1, size: 14 };
      }
      const body = Buffer.from(JSON.stringify(reply));
      const head = Buffer.alloc(4);
      head.writeUInt32BE(body.length);
      socket.end(Buffer.concat([head, body]));
    });
  });
  await new Promise((resolve) => server.listen(socketPath, resolve));
  return { painted, close: () => new Promise((resolve) => server.close(resolve)) };
}

test('a painter from before verification on CAREER_OPS_PDF_SOCKET paints nothing, so the caller paints locally', async () => {
  const serverMod = await import(new URL('../lib/pdf-server.mjs', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-pdf-old-painter-'));
  const socketPath = testSocket(dir);
  const old = await startOldPainter(socketPath);
  const saved = process.env.CAREER_OPS_PDF_SOCKET;
  process.env.CAREER_OPS_PDF_SOCKET = socketPath;
  try {
    const out = join(dir, 'cv.pdf');
    await assert.rejects(
      serverMod.renderViaSharedPdfServer('<p>Casey Example</p>', out, { verifyPdf: 'require', workspaceRoot: dir }, join(ROOT, 'generate-pdf.mjs'), dir),
      (err) => err.code === 'PDF_SERVER_UNAVAILABLE' && /older version/.test(err.message),
    );
    assert.deepEqual(old.painted, [], 'the old painter must not write the PDF');
    assert.throws(() => statSync(out), { code: 'ENOENT' });
  } finally {
    if (saved === undefined) delete process.env.CAREER_OPS_PDF_SOCKET; else process.env.CAREER_OPS_PDF_SOCKET = saved;
    await old.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// The real renderer behind a painter, with a test double for Chromium.
const launchFixtureBrowser = async () => ({
  async newPage() { return { async goto() {}, async evaluate() {}, async pdf() { return validPdf(); } }; },
  async close() {},
});

test('a painter whose client stopped waiting publishes nothing over the local render', { timeout: 20_000 }, async (t) => {
  muteLog(t);
  const serverMod = await import(new URL('../lib/pdf-server.mjs', import.meta.url));
  const { renderHtmlToPdf } = await import(new URL('../generate-pdf.mjs', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-pdf-abandoned-'));
  const socketPath = testSocket(dir);
  const out = join(dir, 'cv.pdf');
  const savedIndex = process.env.CAREER_OPS_PDF_INDEX;
  process.env.CAREER_OPS_PDF_INDEX = join(dir, 'pdf-index.tsv');
  let checking;
  const verifying = new Promise((resolve) => { checking = resolve; });
  let finishCheck;
  const checked = new Promise((resolve) => { finishCheck = resolve; });
  let settle;
  const settled = new Promise((resolve) => { settle = resolve; });
  const server = await serverMod.startPdfServer({
    socketPath,
    launchBrowser: launchFixtureBrowser,
    render: (browser, html, outputPath, opts, { signal } = {}) => {
      const run = renderHtmlToPdf(html, outputPath, {
        ...opts, signal, workspaceRoot: dir, styleTokens: {}, launchBrowser: async () => browser,
        pdfVerifier: async () => {
          checking();
          await checked;
          return { status: 'verified', errors: [], missing: [], details: { pages: 1, fonts: [], textChars: 99 } };
        },
      });
      run.then((value) => settle({ value }), (err) => settle({ err }));
      return run;
    },
  });
  try {
    const request = serverMod.requestPdfRender(socketPath, { html: '<p>Casey Example</p>', outputPath: out, opts: { kind: 'cv', verifyPdf: 'auto' }, timeoutMs: 1_000 });
    request.catch(() => {});
    await Promise.race([verifying, settled]);
    await assert.rejects(request, (err) => err.code === 'PDF_SERVER_UNAVAILABLE' && /timed out/.test(err.message));
    // What the caller does next: it paints the PDF itself.
    writeFileSync(out, 'local render');
    finishCheck();
    const { err } = await settled;
    assert.match(err?.message ?? 'the painter published', /stopped waiting/);
    assert.equal(readFileSync(out, 'utf8'), 'local render');
    assert.equal(existsSync(process.env.CAREER_OPS_PDF_INDEX), false, 'and indexes nothing');
    assert.deepEqual(readdirSync(dir).filter((name) => name.endsWith('.tmp')), []);
  } finally {
    finishCheck();
    if (savedIndex === undefined) delete process.env.CAREER_OPS_PDF_INDEX; else process.env.CAREER_OPS_PDF_INDEX = savedIndex;
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a caller that aborts a shared render gets its own error and no PDF, not a local render', { timeout: 20_000 }, async (t) => {
  muteLog(t);
  const warn = t.mock.method(console, 'warn', () => {});
  const serverMod = await import(new URL('../lib/pdf-server.mjs', import.meta.url));
  const { renderHtmlToPdf } = await import(new URL('../generate-pdf.mjs', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-pdf-signal-'));
  const socketPath = testSocket(dir);
  let requests = 0;
  let started;
  const painting = new Promise((resolve) => { started = resolve; });
  const server = await serverMod.startPdfServer({
    socketPath,
    launchBrowser: async () => ({ async close() {} }),
    render: async (_browser, _html, outputPath, _opts, { signal }) => {
      requests += 1;
      started();
      // Ends when the client hangs up; the timer only keeps a regression from hanging.
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 3_000);
        signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
      });
      signal.throwIfAborted();
      writeFileSync(outputPath, 'published');
      return { outputPath, pageCount: 1, size: 9 };
    },
  });
  const saved = Object.fromEntries(['CAREER_OPS_PDF_SHARED', 'CAREER_OPS_PDF_SOCKET', 'CAREER_OPS_PDF_INDEX'].map((key) => [key, process.env[key]]));
  Object.assign(process.env, { CAREER_OPS_PDF_SHARED: '1', CAREER_OPS_PDF_SOCKET: socketPath, CAREER_OPS_PDF_INDEX: join(dir, 'pdf-index.tsv') });
  const out = join(dir, 'cv.pdf');
  const render = (signal) => renderHtmlToPdf('<p>Casey Example</p>', out, { workspaceRoot: dir, kind: 'cv', signal });
  try {
    const during = new AbortController();
    const running = render(during.signal);
    running.catch(() => {});
    await painting;
    during.abort(new Error('caller gave up'));
    await assert.rejects(running, /caller gave up/);
    assert.equal(requests, 1);

    await assert.rejects(render(AbortSignal.abort(new Error('caller gave up earlier'))), /caller gave up earlier/);
    assert.equal(requests, 1, 'an aborted render is never sent to the painter');

    assert.equal(existsSync(out), false);
    assert.deepEqual(warn.mock.calls.filter((call) => /painting locally/.test(call.arguments[0])), []);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an abort while the connection is still failing rejects with the abort reason', async () => {
  const serverMod = await import(new URL('../lib/pdf-server.mjs', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-pdf-connect-abort-'));
  try {
    const controller = new AbortController();
    const request = serverMod.requestPdfRender(testSocket(dir), {
      html: '<p>x</p>', outputPath: join(dir, 'x.pdf'), opts: {}, signal: controller.signal,
    });
    controller.abort(new Error('caller gave up'));
    await assert.rejects(request, (err) => err.message === 'caller gave up' && err.code === undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a queued request whose client stopped waiting is never painted', { timeout: 20_000 }, async () => {
  const serverMod = await import(new URL('../lib/pdf-server.mjs', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-pdf-queued-'));
  const socketPath = testSocket(dir);
  const painted = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let filled;
  const slotsFull = new Promise((resolve) => { filled = resolve; });
  const server = await serverMod.startPdfServer({
    socketPath,
    launchBrowser: async () => ({ async close() {} }),
    render: async (_browser, html, outputPath) => {
      painted.push(html);
      if (painted.length === 4) filled();
      await gate;
      return { outputPath, pageCount: 1, size: 1 };
    },
  });
  const request = (html, timeoutMs) => serverMod.requestPdfRender(socketPath, { html, outputPath: join(dir, `${html}.pdf`), opts: {}, timeoutMs });
  try {
    const running = ['a', 'b', 'c', 'd'].map((html) => request(html, 10_000));
    await slotsFull;
    await assert.rejects(request('gone', 200), (err) => err.code === 'PDF_SERVER_UNAVAILABLE');
    // The painter shares this process here: let it read the disconnect.
    await new Promise((resolve) => setTimeout(resolve, 50));
    release();
    await Promise.all(running);
    await request('after', 10_000);
    assert.deepEqual(painted.slice(4), ['after']);
  } finally {
    release();
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the painter looks for Poppler on the PATH of the client that asked', {
  skip: process.platform === 'win32' && 'the stand-in tools are shell scripts',
}, async (t) => {
  muteLog(t);
  const serverMod = await import(new URL('../lib/pdf-server.mjs', import.meta.url));
  const { renderHtmlToPdf } = await import(new URL('../generate-pdf.mjs', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-pdf-path-'));
  const socketPath = testSocket(dir);
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const tools = {
    pdfinfo: 'Pages: 1\nEncrypted: no',
    pdffonts: 'name type encoding emb sub uni object ID\n---- ---- ---- --- --- --- ----\nF TrueType WinAnsi yes yes yes 5 0',
    pdftotext: 'x'.repeat(80),
  };
  for (const [tool, output] of Object.entries(tools)) {
    writeFileSync(join(bin, tool), `#!/bin/sh\n/bin/cat <<'OUT'\n${output}\nOUT\n`, { mode: 0o755 });
  }
  const saved = Object.fromEntries(['PATH', 'CAREER_OPS_PDF_SHARED', 'CAREER_OPS_PDF_SOCKET', 'CAREER_OPS_PDF_INDEX'].map((key) => [key, process.env[key]]));
  const painterPath = join(dir, 'no-poppler-here');
  const server = await serverMod.startPdfServer({
    socketPath,
    launchBrowser: launchFixtureBrowser,
    // Runs as the painter does, under the PATH the painter was started with.
    render: async (browser, html, outputPath, opts) => {
      process.env.PATH = painterPath;
      assert.equal(opts.popplerPath, bin);
      return renderHtmlToPdf(html, outputPath, { ...opts, workspaceRoot: dir, styleTokens: {}, launchBrowser: async () => browser });
    },
  });
  process.env.CAREER_OPS_PDF_SHARED = '1';
  process.env.CAREER_OPS_PDF_SOCKET = socketPath;
  process.env.CAREER_OPS_PDF_INDEX = join(dir, 'pdf-index.tsv');
  // Relative to this process: the painter must not read it against its own directory.
  process.env.PATH = relative(process.cwd(), bin);
  try {
    const result = await renderHtmlToPdf('<p>Casey Example</p>', join(dir, 'cv.pdf'), { workspaceRoot: dir, kind: 'cv', verifyPdf: 'require' });
    assert.equal(process.env.PATH, painterPath, 'the painter rendered it');
    assert.equal(result.verification, 'verified');
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a painter others could connect to never uses a PATH from the request', {
  skip: process.platform === 'win32' && 'named pipes, no socket directory',
}, async () => {
  const serverMod = await import(new URL('../lib/pdf-server.mjs', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-pdf-open-dir-'));
  const socketPath = testSocket(dir);
  const seen = [];
  const server = await serverMod.startPdfServer({
    socketPath,
    launchBrowser: async () => ({ async close() {} }),
    render: async (_browser, _html, outputPath, opts) => {
      seen.push(opts);
      return { outputPath, pageCount: 1, size: 1 };
    },
  });
  const request = () => serverMod.requestPdfRender(socketPath, {
    html: '<p>x</p>', outputPath: join(dir, 'x.pdf'), opts: { kind: 'cv', popplerPath: '/example/bin' },
  });
  try {
    for (const mode of [0o755, 0o711, 0o770]) {
      chmodSync(dir, mode);
      await request();
      assert.deepEqual(seen.pop(), { kind: 'cv' }, `directory mode ${mode.toString(8)}`);
    }
    chmodSync(dir, 0o700);
    await request();
    assert.deepEqual(seen.pop(), { kind: 'cv', popplerPath: '/example/bin' }, 'a private directory');
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a painter others could connect to never checks less than its own setting', {
  skip: process.platform === 'win32' && 'named pipes, no socket directory',
}, async (t) => {
  const serverMod = await import(new URL('../lib/pdf-server.mjs', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-pdf-own-mode-'));
  const socketPath = testSocket(dir);
  const seen = [];
  const server = await serverMod.startPdfServer({
    socketPath,
    launchBrowser: async () => ({ async close() {} }),
    render: async (_browser, _html, outputPath, opts) => {
      seen.push(opts.verifyPdf);
      return { outputPath, pageCount: 1, size: 1 };
    },
  });
  const used = async (own, verifyPdf) => {
    process.env.CAREER_OPS_PDF_VERIFY = own;
    await serverMod.requestPdfRender(socketPath, { html: '<p>x</p>', outputPath: join(dir, 'x.pdf'), opts: { kind: 'cv', verifyPdf } });
    return seen.pop();
  };
  const saved = process.env.CAREER_OPS_PDF_VERIFY;
  t.after(() => {
    if (saved === undefined) delete process.env.CAREER_OPS_PDF_VERIFY; else process.env.CAREER_OPS_PDF_VERIFY = saved;
  });
  try {
    chmodSync(dir, 0o755);
    for (const [own, asked, expected] of [
      ['require', 'off', 'require'], ['require', 'auto', 'require'], ['auto', 'off', 'auto'],
      ['off', 'require', 'require'], ['auto', 'require', 'require'], ['off', 'off', 'off'],
    ]) assert.equal(await used(own, asked), expected, `painter ${own}, request ${asked}`);
    // A mistyped setting must not count as no minimum.
    await assert.rejects(used('requre', 'off'), /Invalid CAREER_OPS_PDF_VERIFY/);
    assert.deepEqual(seen, [], 'nothing was rendered');

    chmodSync(dir, 0o700);
    assert.equal(await used('require', 'off'), 'off', 'a private directory: only this user asks');
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a painter without Poppler that ignored the PATH of its client says so', {
  skip: process.platform === 'win32' && 'named pipes, no socket directory',
}, async (t) => {
  muteLog(t);
  const warn = t.mock.method(console, 'warn', () => {});
  const serverMod = await import(new URL('../lib/pdf-server.mjs', import.meta.url));
  const { renderHtmlToPdf } = await import(new URL('../generate-pdf.mjs', import.meta.url));
  const { evaluatePopplerRuns } = await import(new URL('../lib/pdf-verify.mjs', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-pdf-ignored-path-'));
  const socketPath = testSocket(dir);
  const out = join(dir, 'cv.pdf');
  const index = join(dir, 'pdf-index.tsv');
  const missing = { missing: true, code: null, stdout: '', stderr: '' };
  let verdict = () => evaluatePopplerRuns({ info: missing, fonts: missing, text: missing });
  const server = await serverMod.startPdfServer({
    socketPath,
    launchBrowser: launchFixtureBrowser,
    render: (browser, html, outputPath, opts) => renderHtmlToPdf(html, outputPath, {
      ...opts, workspaceRoot: dir, styleTokens: {}, launchBrowser: async () => browser, pdfVerifier: async () => verdict(),
    }),
  });
  const saved = Object.fromEntries(['CAREER_OPS_PDF_SHARED', 'CAREER_OPS_PDF_SOCKET', 'CAREER_OPS_PDF_INDEX'].map((key) => [key, process.env[key]]));
  Object.assign(process.env, { CAREER_OPS_PDF_SHARED: '1', CAREER_OPS_PDF_SOCKET: socketPath, CAREER_OPS_PDF_INDEX: index });
  const request = (verifyPdf) => serverMod.requestPdfRender(socketPath, {
    html: '<p>Casey Example</p>', outputPath: out, opts: { kind: 'cv', verifyPdf, popplerPath: '/example/bin' },
  });
  try {
    chmodSync(dir, 0o755);
    // Unavailable is what makes the caller paint locally, with its own PATH.
    await assert.rejects(request('require'), (err) => err.code === 'PDF_SERVER_UNAVAILABLE' && err.verifyPdf === 'require' && /ignores this PATH/.test(err.message));
    assert.equal(existsSync(out), false, 'the painter published nothing');
    assert.equal(existsSync(index), false);

    warn.mock.resetCalls();
    const result = await renderHtmlToPdf('<p>Casey Example</p>', out, { workspaceRoot: dir, kind: 'cv', verifyPdf: 'auto' });
    assert.equal(result.verification, 'unverified');
    assert.match(warn.mock.calls.at(-1).arguments[0], /PDF not verified: .*CAREER_OPS_PDF_SOCKET.*chmod 700/);

    // A PDF that failed the check is a render error, whichever PATH was used.
    verdict = () => ({ status: 'failed', errors: ['the file uses no fonts'], missing: [], details: {} });
    await assert.rejects(request('require'), (err) => err.code === undefined && /uses no fonts/.test(err.message));

    // A private directory: the PATH was used, so a local render would find no more.
    verdict = () => evaluatePopplerRuns({ info: missing, fonts: missing, text: missing });
    chmodSync(dir, 0o700);
    await assert.rejects(request('require'), (err) => err.code === undefined && /Poppler is not available/.test(err.message));
    assert.equal((await request('auto')).popplerPathIgnored, undefined);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

for (const via of ['its own browser', 'the painter']) {
  test(`through ${via}, a slow older render does not take the report's index row from a newer one`, { timeout: 20_000 }, async (t) => {
    muteLog(t);
    const warn = t.mock.method(console, 'warn', () => {});
    const serverMod = await import(new URL('../lib/pdf-server.mjs', import.meta.url));
    const { renderHtmlToPdf } = await import(new URL('../generate-pdf.mjs', import.meta.url));
    const dir = mkdtempSync(join(tmpdir(), 'career-ops-pdf-overlap-'));
    const socketPath = testSocket(dir);
    const index = join(dir, 'pdf-index.tsv');
    let checking;
    let release;
    const olderIsChecking = new Promise((resolve) => { checking = resolve; });
    const held = new Promise((resolve) => { release = resolve; });
    const paint = (html, outputPath, opts) => renderHtmlToPdf(html, outputPath, {
      ...opts, workspaceRoot: dir, styleTokens: {}, launchBrowser: launchFixtureBrowser, verifyPdf: 'auto',
      pdfVerifier: async () => {
        if (outputPath.endsWith('older.pdf')) { checking(); await held; }
        return { status: 'verified', errors: [], missing: [], details: { pages: 1, fonts: [], textChars: 99 } };
      },
    });
    const saved = Object.fromEntries(['CAREER_OPS_PDF_SHARED', 'CAREER_OPS_PDF_SOCKET', 'CAREER_OPS_PDF_INDEX'].map((key) => [key, process.env[key]]));
    process.env.CAREER_OPS_PDF_INDEX = index;
    const server = via === 'the painter' && await serverMod.startPdfServer({
      socketPath,
      launchBrowser: launchFixtureBrowser,
      render: (_browser, html, outputPath, opts, { startedAt }) => paint(html, outputPath, { ...opts, startedAt }),
    });
    const opts = { kind: 'cv', reportNum: '007' };
    if (server) Object.assign(process.env, { CAREER_OPS_PDF_SHARED: '1', CAREER_OPS_PDF_SOCKET: socketPath });
    const render = (name) => (server
      ? renderHtmlToPdf('<p>Casey Example</p>', join(dir, name), { ...opts, workspaceRoot: dir, verifyPdf: 'auto' })
      : paint('<p>Casey Example</p>', join(dir, name), opts));
    try {
      const older = render('older.pdf');
      await olderIsChecking;
      await new Promise((resolve) => setTimeout(resolve, 5));
      await render('newer.pdf');
      release();
      await older;
      const rows = readFileSync(index, 'utf8').split('\n').filter((line) => line && !line.startsWith('#'));
      assert.deepEqual(rows.map((line) => line.split('\t')[1].split('/').at(-1)), ['newer.pdf']);
      assert.ok(existsSync(join(dir, 'older.pdf')), 'the older PDF is still written');
      // The painter runs in this process here, so its own warning comes first and the client's second.
      const told = warn.mock.calls.filter((call) => /started later already recorded another PDF for report 007/.test(call.arguments[0]));
      assert.equal(told.length, server ? 2 : 1);
    } finally {
      release();
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
      if (server) await server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('the reply deadline leaves room for the check after the painting', async (t) => {
  const serverMod = await import(new URL('../lib/pdf-server.mjs', import.meta.url));
  const { TOOL_TIMEOUT_MS } = await import(new URL('../lib/pdf-verify.mjs', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-pdf-deadline-'));
  const socketPath = testSocket(dir);
  const sockets = [];
  let received;
  const requested = new Promise((resolve) => { received = resolve; });
  const server = net.createServer((socket) => { sockets.push(socket); socket.on('error', () => {}); socket.once('data', received); });
  await new Promise((resolve) => server.listen(socketPath, resolve));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    let error;
    const request = serverMod.requestPdfRender(socketPath, { html: '<p>x</p>', outputPath: join(dir, 'x.pdf'), opts: {} })
      .catch((err) => { error = err; });
    await requested;
    t.mock.timers.tick(180_000 + TOOL_TIMEOUT_MS - 1);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(error, undefined, 'still waiting while the PDF may be being checked');
    t.mock.timers.tick(1);
    await request;
    assert.match(error?.message ?? '', /timed out/);
  } finally {
    t.mock.timers.reset();
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the shared path repeats the page-budget warning the painter cannot print', async (t) => {
  muteLog(t);
  const serverMod = await import(new URL('../lib/pdf-server.mjs', import.meta.url));
  const { renderHtmlToPdf } = await import(new URL('../generate-pdf.mjs', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-pdf-budget-'));
  const socketPath = testSocket(dir);
  const server = await serverMod.startPdfServer({
    socketPath,
    launchBrowser: async () => ({ async close() {} }),
    render: async (_browser, _html, outputPath) => {
      writeFileSync(outputPath, 'shared-pdf');
      return { outputPath, pageCount: 3, size: 10 };
    },
  });
  const saved = { shared: process.env.CAREER_OPS_PDF_SHARED, socket: process.env.CAREER_OPS_PDF_SOCKET };
  process.env.CAREER_OPS_PDF_SHARED = '1';
  process.env.CAREER_OPS_PDF_SOCKET = socketPath;
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => { warnings.push(args.join(' ')); };
  try {
    await renderHtmlToPdf('<html><body><p>Casey Example</p></body></html>', join(dir, 'long.pdf'), {
      workspaceRoot: dir,
      baseDir: dir,
      maxPages: 2,
    });
  } finally {
    console.warn = originalWarn;
    if (saved.shared === undefined) delete process.env.CAREER_OPS_PDF_SHARED; else process.env.CAREER_OPS_PDF_SHARED = saved.shared;
    if (saved.socket === undefined) delete process.env.CAREER_OPS_PDF_SOCKET; else process.env.CAREER_OPS_PDF_SOCKET = saved.socket;
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
  assert.ok(warnings.some((line) => /CV is 3 pages; the allowed maximum is 2 pages/.test(line)), warnings.join('\n'));
});

function runOneOffer(skipPdf) {
  const dir = mkdtempSync(join(tmpdir(), 'career-ops-batch-pdf-'));
  const batchDir = join(dir, 'batch');
  const binDir = join(dir, 'bin');
  mkdirSync(batchDir, { recursive: true });
  mkdirSync(binDir, { recursive: true });
  mkdirSync(join(dir, 'reports'), { recursive: true });
  mkdirSync(join(dir, 'data'), { recursive: true });
  writeFileSync(join(batchDir, 'batch-runner.sh'), readFileSync(join(ROOT, 'batch/batch-runner.sh')));
  chmodSync(join(batchDir, 'batch-runner.sh'), 0o755);
  writeFileSync(join(batchDir, 'batch-prompt.md'), 'Fixture prompt for {{URL}}\n');
  writeFileSync(join(batchDir, 'batch-input.tsv'), 'id\turl\tsource\tnotes\n1\thttps://example.com/roles/1\tfixture\t-\n');
  writeFileSync(join(dir, 'reserve-report-num.mjs'), [
    "import { readFileSync, writeFileSync, existsSync } from 'node:fs';",
    "if (!process.argv.includes('--release')) {",
    "  const n = (existsSync('counter.txt') ? parseInt(readFileSync('counter.txt', 'utf8'), 10) : 0) + 1;",
    "  writeFileSync('counter.txt', String(n));",
    "  console.log(String(n).padStart(3, '0'));",
    "}",
  ].join('\n') + '\n');
  for (const script of ['merge-tracker', 'reconcile-pipeline', 'verify-pipeline']) {
    writeFileSync(join(dir, `${script}.mjs`), '');
  }
  writeFileSync(join(binDir, 'curl'), '#!/usr/bin/env bash\nexit 1\n');
  writeFileSync(join(binDir, 'claude'), `#!/usr/bin/env bash
printf '%s\\n' "\${CAREER_OPS_PDF_SHARED-unset}" > "$FIXTURE_DIR/pdf-shared"
exit 0
`);
  chmodSync(join(binDir, 'curl'), 0o755);
  chmodSync(join(binDir, 'claude'), 0o755);
  const args = ['--max-retries', '0', '--parallel', '1'];
  if (skipPdf) args.push('--skip-pdf');
  const env = { ...process.env, PATH: `${binDir}${delimiter}${process.env.PATH}`, FIXTURE_DIR: dir };
  delete env.CAREER_OPS_PDF_SHARED;
  try {
    const result = spawnSync(getBash(), [join(batchDir, 'batch-runner.sh'), ...args], {
      cwd: dir,
      env,
      encoding: 'utf8',
      timeout: 40_000,
    });
    const recorded = (() => {
      try { return readFileSync(join(dir, 'pdf-shared'), 'utf8').trim(); } catch { return ''; }
    })();
    return { status: result.status, stderr: result.stderr, stdout: result.stdout, recorded };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('batch runner shares one PDF browser across offers', () => {
  const shared = runOneOffer(false);
  assert.equal(shared.status, 0, shared.stderr || shared.stdout);
  assert.equal(shared.recorded, '1');
  const skipped = runOneOffer(true);
  assert.equal(skipped.status, 0, skipped.stderr || skipped.stdout);
  assert.equal(skipped.recorded, 'unset');
});

test('the painter socket sits in a directory only this user can open', { skip: process.platform === 'win32' && 'named pipes, no socket directory' }, async () => {
  const serverMod = await import(new URL('../lib/pdf-server.mjs', import.meta.url));
  const base = mkdtempSync(join(tmpdir(), 'career-ops-pdf-dir-'));
  const saved = { TMPDIR: process.env.TMPDIR, SOCKET: process.env.CAREER_OPS_PDF_SOCKET };
  process.env.TMPDIR = base;
  delete process.env.CAREER_OPS_PDF_SOCKET;
  try {
    const socketPath = serverMod.sharedPdfSocketPath('/example/career-ops');
    assert.ok(socketPath.startsWith(base), socketPath);
    // A unix socket path is capped near 104 bytes and the macOS temp dir is about 50.
    assert.ok(socketPath.length - base.length <= 40, `name under the temp dir is short: ${socketPath.slice(base.length)}`);
    const dir = statSync(dirname(socketPath));
    assert.equal(dir.mode & 0o077, 0, 'no group or other access');
    assert.equal(dir.uid, process.getuid());

    // A directory another user could write (or pre-create) is refused, so the
    // CV HTML never goes to a socket someone else planted there.
    chmodSync(dirname(socketPath), 0o777);
    assert.throws(() => serverMod.sharedPdfSocketPath('/example/career-ops'), (err) => err.code === 'PDF_SERVER_UNAVAILABLE');
  } finally {
    if (saved.TMPDIR === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = saved.TMPDIR;
    if (saved.SOCKET !== undefined) process.env.CAREER_OPS_PDF_SOCKET = saved.SOCKET;
    rmSync(base, { recursive: true, force: true });
  }
});
