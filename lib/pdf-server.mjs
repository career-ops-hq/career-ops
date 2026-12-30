// An idle painter exits on its own, so a crashed run does not leave Chromium up forever.

import net from 'node:net';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { lstatSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { writeFile } from 'node:fs/promises';
import { getCareerOpsRoot, getProfilePath, rawTrackerPath } from '../path-resolver.mjs';
import { resolveBrowserExecutable } from './browser-launch.mjs';
import { TOOL_TIMEOUT_MS, resolveVerifyMode, stricterVerifyMode } from './pdf-verify.mjs';

const MAX_FRAME = 32 * 1024 * 1024;
const IDLE_MS = 30 * 60 * 1000;
const CONNECT_TIMEOUT_MS = 5_000;
const REQUEST_READ_TIMEOUT_MS = 10_000;
// The painting, then the check of the PDF: a painter whose client gives up
// publishes nothing, so a slow check must not use up the time to paint.
const RENDER_TIMEOUT_MS = 180_000 + TOOL_TIMEOUT_MS;
const INVALID_PAYLOAD = 'invalid PDF render request payload';
// The painter refused the PDF for want of Poppler without trying the client's PATH.
const POPPLER_PATH_IGNORED = 'POPPLER_PATH_IGNORED';
// The painter may have finished and only its reply was lost.
const OUTCOME_UNKNOWN = 'it may already have written this PDF, and a new render replaces that one';

const OPT_KEYS = [
  'format', 'baseDir', 'reportNum', 'inputPath', 'workspaceRoot',
  'maxPages', 'strictPages', 'styleTokens', 'kind', 'country', 'verifyPdf', 'popplerPath', 'sourceMtime',
];

function unavailable(message) {
  const err = new Error(message);
  err.code = 'PDF_SERVER_UNAVAILABLE';
  return err;
}

// Owned by this user, and nobody else can open it, so nobody else can reach a
// socket inside it.
function isPrivateDir(dir) {
  const st = lstatSync(dir);
  return st.isDirectory() && st.uid === process.getuid() && (st.mode & 0o077) === 0;
}

// On Linux the temp dir is shared by every user. A socket at a guessable path
// there could be planted by someone else, and the client would send it the CV
// HTML. The socket goes in a directory this user owns and only this user can
// open; anything else means paint locally instead.
function privateSocketDir() {
  const dir = join(tmpdir(), `co-pdf-${process.getuid()}`);
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (err) {
    if (err.code !== 'EEXIST') throw unavailable(`cannot create ${dir}: ${err.message}`);
  }
  if (!isPrivateDir(dir)) {
    throw unavailable(`${dir} is not a private directory owned by this user`);
  }
  return dir;
}

export function sharedPdfSocketPath(
  rootDir,
  workspaceRoot = getCareerOpsRoot(),
  browserRoot = getCareerOpsRoot(),
) {
  if (process.env.CAREER_OPS_PDF_SOCKET) return process.env.CAREER_OPS_PDF_SOCKET;
  // The painter inherits its first client's manifest/profile paths. Another
  // workspace must not send its PDFs to that process and replace its mappings.
  const dataRoot = getCareerOpsRoot();
  // The RESOLVED browser, not the raw variable: a painter auto-detected onto
  // Brave must not be handed work by a client that resolves a different binary,
  // which is the same reasoning that put the explicit override in this key.
  const execPath = resolveBrowserExecutable({ projectRoot: browserRoot })?.path || '';
  const context = [String(rootDir), String(workspaceRoot), String(browserRoot), dataRoot, resolve(rawTrackerPath(dataRoot)), getProfilePath(),
    process.env.CAREER_OPS_PDF_INDEX ? resolve(process.env.CAREER_OPS_PDF_INDEX) : '', execPath,
    // Bumped when a reply gains a field a client relies on, so a painter left
    // running from an older build is never handed work: 'verify' is #1926,
    // 'source-mtime' preserves the caller's source timestamp across arbitration.
    'protocol:verify:source-mtime'];
  const hash = createHash('sha256').update(JSON.stringify(context)).digest('hex').slice(0, 16);
  if (process.platform === 'win32' || typeof process.getuid !== 'function') {
    return `\\\\.\\pipe\\career-ops-pdf-${hash}`;
  }
  // Short names: a unix socket path is capped near 104 bytes, and the macOS
  // temp dir alone is about 50.
  return join(privateSocketDir(), `${hash}.sock`);
}

function isPipe(socketPath) {
  return /^\\\\[.?]\\pipe\\/i.test(socketPath);
}

// Whether only this user can send requests to the painter at `socketPath`.
// A request's `popplerPath` picks the programs the painter runs, so it counts
// only here: CAREER_OPS_PDF_SOCKET can name a socket in a directory other
// accounts can open. A pipe Node creates keeps the default Windows permissions,
// which let only its owner, administrators and the system write to it.
function onlyThisUserCanConnect(socketPath) {
  if (isPipe(socketPath)) return true;
  try {
    return isPrivateDir(dirname(socketPath));
  } catch {
    return false;
  }
}

// A Windows named pipe is not a file, so its pid file lives in the temp dir.
function pidFile(socketPath) {
  if (isPipe(socketPath)) {
    const hash = createHash('sha256').update(socketPath).digest('hex').slice(0, 16);
    return join(tmpdir(), `career-ops-pdf-${hash}.pid`);
  }
  return `${socketPath}.pid`;
}

function removeSocket(socketPath) {
  if (!isPipe(socketPath)) rmSync(socketPath, { force: true });
}

function pickOpts(opts) {
  const out = {};
  if (!opts || typeof opts !== 'object') return out;
  for (const key of OPT_KEYS) {
    if (Object.hasOwn(opts, key) && opts[key] !== undefined) out[key] = opts[key];
  }
  return out;
}

function readOwnPid(pidPath) {
  try {
    const st = lstatSync(pidPath);
    if (!st.isFile() || st.isSymbolicLink()) return '';
    return readFileSync(pidPath, 'utf8').trim();
  } catch {
    return '';
  }
}

function frame(value) {
  const body = Buffer.from(JSON.stringify(value));
  if (body.length > MAX_FRAME) {
    const err = new Error('PDF render request is too large');
    err.code = 'PDF_SERVER_UNAVAILABLE';
    throw err;
  }
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length);
  return Buffer.concat([head, body]);
}

function readFrame(socket, timeoutMs = 0) {
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    let settled = false;
    const timer = timeoutMs > 0
      // A busy event loop runs this timer before it reads bytes that already
      // arrived. setImmediate runs after that read, so only a late sender is dropped.
      ? setTimeout(() => setImmediate(() => {
          if (settled) return;
          socket.destroy();
          finish(new Error('timed out reading PDF frame'));
        }), timeoutMs)
      : null;
    const onData = (chunk) => {
      if (buf.length < 4 && buf.length + chunk.length >= 4) {
        const head = buf.length === 0 ? chunk : Buffer.concat([buf, chunk.subarray(0, 4 - buf.length)]);
        const declared = head.readUInt32BE(0);
        if (declared === 0) return finish(new Error('empty PDF frame'));
        if (declared > MAX_FRAME) return finish(new Error('PDF render response is too large'));
      }
      if (buf.length + chunk.length > 4 + MAX_FRAME) {
        return finish(new Error('PDF render response is too large'));
      }
      buf = Buffer.concat([buf, chunk]);
      if (buf.length < 4) return;
      const length = buf.readUInt32BE(0);
      if (length === 0) return finish(new Error('empty PDF frame'));
      if (length > MAX_FRAME) return finish(new Error('PDF render response is too large'));
      if (buf.length < 4 + length) return;
      try {
        finish(null, JSON.parse(buf.subarray(4, 4 + length).toString('utf8')));
      } catch (err) {
        finish(err);
      }
    };
    const onError = (err) => finish(err);
    const onEnd = () => finish(new Error('PDF browser closed the connection'));
    function finish(err, value) {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('end', onEnd);
      if (err) reject(err);
      else resolve(value);
    }
    socket.on('data', onData);
    socket.on('error', onError);
    socket.on('end', onEnd);
  });
}

function connect(socketPath, timeoutMs = CONNECT_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(socketPath);
    let settled = false;
    const timer = setTimeout(() => {
      const err = new Error('timed out connecting to the shared PDF browser');
      err.code = 'PDF_SERVER_UNAVAILABLE';
      fail(err);
    }, timeoutMs);
    function fail(err) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      reject(err);
    }
    socket.once('connect', () => {
      if (settled) {
        socket.destroy();
        return;
      }
      settled = true;
      clearTimeout(timer);
      socket.off('error', fail);
      resolve(socket);
    });
    socket.once('error', fail);
  });
}

async function socketIsLive(socketPath) {
  try {
    const socket = await connect(socketPath);
    socket.destroy();
    return true;
  } catch {
    return false;
  }
}

function listen(server, socketPath) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(socketPath);
  });
}

function createLimiter(max) {
  let active = 0;
  const waiting = [];
  return function limit(fn) {
    return new Promise((resolve, reject) => {
      const run = () => {
        active += 1;
        Promise.resolve()
          .then(fn)
          .then(resolve, reject)
          .finally(() => {
            active -= 1;
            const next = waiting.shift();
            if (next) next();
          });
      };
      if (active >= max) waiting.push(run);
      else run();
    });
  };
}

async function claimSocket(server, socketPath) {
  try {
    await listen(server, socketPath);
    return true;
  } catch (err) {
    if (err.code !== 'EADDRINUSE') throw err;
  }
  if (await socketIsLive(socketPath)) return false;
  removeSocket(socketPath);
  try {
    await listen(server, socketPath);
    return true;
  } catch (err) {
    if (err.code === 'EADDRINUSE' && await socketIsLive(socketPath)) return false;
    throw err;
  }
}

/**
 * Listen for paint requests. Returns once the socket accepts connections.
 * `close` stops this listener. It does not stop a painter someone else owns.
 *
 * @param {{
 *   socketPath?: string,
 *   rootDir?: string,
 *   launchBrowser: (options: {headless: boolean}) => Promise<{close?: () => Promise<void>}>
 *   render: (browser: object, html: string, outputPath: string, opts: object, context: {signal: AbortSignal, startedAt: number}) => Promise<{outputPath: string, pageCount: number, size: number, pageFill?: number|null}>
 *   idleMs?: number
 * }} options
 */
export async function startPdfServer({
  socketPath,
  rootDir,
  launchBrowser,
  render,
  idleMs = IDLE_MS,
  readTimeoutMs = REQUEST_READ_TIMEOUT_MS,
}) {
  const path = socketPath || sharedPdfSocketPath(rootDir || process.cwd());
  // The default closes this side when the client closes its own, and a reply
  // to a render that was already running is then a write on an ended socket.
  const server = net.createServer({ allowHalfOpen: true });
  const owned = await claimSocket(server, path);
  if (!owned) {
    return {
      socketPath: path,
      alreadyRunning: true,
      close: async () => {},
      closed: Promise.resolve(),
    };
  }

  let browserPromise = null;
  let lastUse = Date.now();
  let stopped = false;
  let closeResolve = () => {};
  const closed = new Promise((resolve) => { closeResolve = resolve; });
  const limit = createLimiter(4);

  function browser() {
    if (!browserPromise) {
      const pending = Promise.resolve()
        .then(() => launchBrowser({ headless: true }))
        .then((painted) => {
          painted.once?.('disconnected', () => {
            if (browserPromise === pending) browserPromise = null;
          });
          return painted;
        })
        .catch((err) => {
          browserPromise = null;
          throw err;
        });
      browserPromise = pending;
    }
    return browserPromise;
  }

  server.on('connection', (socket) => {
    socket.on('error', () => {});
    lastUse = Date.now();
    // requestPdfRender keeps its side open until it has the reply. When that
    // side ends, the caller has given up and may be painting the PDF itself, so
    // a render still running here must not replace that file later.
    const abandoned = new AbortController();
    const abandon = () => abandoned.abort(new Error('the client stopped waiting for this PDF, so it was not published'));
    socket.once('end', abandon);
    socket.once('close', abandon);
    (async () => {
      let payload;
      try {
        payload = await readFrame(socket, readTimeoutMs);
      } catch {
        socket.destroy();
        return;
      }
      if (stopped) {
        if (!socket.destroyed) socket.destroy();
        return;
      }
      // Current clients send the page as `sourceDocument` when passing
      // `sourceMtime` so older painters (even via CAREER_OPS_PDF_SOCKET) reject
      // the request instead of dropping the timestamp; otherwise `document`
      // (`html` is the field painters from before #1926 read).
      const html = payload && typeof payload === 'object'
        ? (typeof payload.sourceDocument === 'string'
          ? payload.sourceDocument
          : (typeof payload.document === 'string' ? payload.document : payload.html))
        : undefined;
      if (
        !payload ||
        typeof payload !== 'object' ||
        Array.isArray(payload) ||
        typeof html !== 'string' ||
        typeof payload.outputPath !== 'string' ||
        !payload.outputPath.trim()
      ) {
        reply(socket, { ok: false, error: INVALID_PAYLOAD });
        return;
      }
      // Taken here, not from the request: a wrong time could hold a report's
      // index row. Waiting for a free slot below must not make it look newer.
      const startedAt = Date.now();
      await limit(async () => {
        if (stopped) {
          if (!socket.destroyed) socket.destroy();
          return;
        }
        if (abandoned.signal.aborted) {
          socket.destroy();
          return;
        }
        const opts = pickOpts(payload.opts);
        // Without it the verifier uses this process's own PATH. The client is
        // told when Poppler was missing there: it may have Poppler itself.
        const othersCanConnect = !onlyThisUserCanConnect(path);
        const popplerPathIgnored = opts.popplerPath !== undefined && othersCanConnect;
        if (popplerPathIgnored) delete opts.popplerPath;
        try {
          // Anyone who can connect may ask for a stricter check than this
          // painter's own setting, never for a looser one.
          if (othersCanConnect && opts.verifyPdf !== undefined) {
            const own = resolveVerifyMode(undefined, { projectRoot: getCareerOpsRoot() });
            opts.verifyPdf = stricterVerifyMode(resolveVerifyMode(opts.verifyPdf), own);
          }
          const painted = await browser();
          const result = await render(painted, html, payload.outputPath, opts, { signal: abandoned.signal, startedAt });
          lastUse = Date.now();
          reply(socket, {
            ok: true,
            outputPath: result.outputPath,
            pageCount: result.pageCount,
            size: result.size,
            // A one-page CV's measured fill (generate-pdf.mjs measurePageFill), else absent.
            ...(typeof result.pageFill === 'number' ? { pageFill: result.pageFill } : {}),
            // Set only on a warn-only page-budget overflow: the PDF is at the
            // draft and outputPath was not written (#6377).
            ...(result.draftPath ? { draftPath: result.draftPath } : {}),
            // How the published PDF was verified (lib/pdf-verify.mjs, #1926).
            ...(result.verification ? { verification: result.verification } : {}),
            // Whether data/pdf-index.tsv lists it: nobody reads this process's own warnings.
            ...(result.indexing ? { indexing: result.indexing } : {}),
            ...(popplerPathIgnored && result.verification === 'unverified' ? { popplerPathIgnored } : {}),
          });
        } catch (err) {
          const noPoppler = err?.code === 'PDF_VERIFICATION_FAILED' && err.result?.status === 'unavailable';
          reply(socket, {
            ok: false,
            error: err?.message || String(err),
            ...(popplerPathIgnored && noPoppler ? { code: POPPLER_PATH_IGNORED } : {}),
          });
        }
      });
    })().catch(() => {
      if (!socket.destroyed) socket.destroy();
    });
  });

  let timer = null;
  const pidPath = pidFile(path);
  try {
    rmSync(pidPath, { force: true });
    await writeFile(pidPath, String(process.pid), { flag: 'wx' });
  } catch (err) {
    // close() ends the listener, and Node unlinks the Unix socket it created. No
    // second unlink here: a successor may already own the path.
    await close();
    throw err;
  }

  timer = setInterval(() => {
    if (Date.now() - lastUse >= idleMs) close();
  }, 30_000);
  timer.unref();

  async function close() {
    if (stopped) return;
    stopped = true;
    if (timer !== null) clearInterval(timer);
    await new Promise((resolve) => server.close(() => resolve()));
    if (browserPromise) {
      const painted = await browserPromise.catch(() => null);
      if (painted && typeof painted.close === 'function') await painted.close().catch(() => {});
    }
    // A successor may have bound the path while this listener drained. Leave
    // its socket and pid file alone.
    const ownsPid = readOwnPid(pidFile(path)) === String(process.pid);
    if (ownsPid && !(await socketIsLive(path))) {
      removeSocket(path);
      rmSync(pidFile(path), { force: true });
    }
    closeResolve();
  }

  return { socketPath: path, alreadyRunning: false, close, closed };
}

export async function ensureSharedPdfServer(
  generatePdfPath,
  workspaceRoot = getCareerOpsRoot(),
  browserRoot = getCareerOpsRoot(),
) {
  const socketPath = sharedPdfSocketPath(dirname(generatePdfPath), workspaceRoot, browserRoot);
  if (await socketIsLive(socketPath)) return socketPath;
  const child = spawn(process.execPath, [generatePdfPath, '--pdf-server'], {
    detached: true,
    stdio: 'ignore',
    env: {
      ...process.env,
      CAREER_OPS_PDF_SHARED: '1',
      CAREER_OPS_PDF_SERVER_PROCESS: '1',
      CAREER_OPS_PDF_SOCKET: socketPath,
      CAREER_OPS_PDF_BROWSER_ROOT: browserRoot,
    },
  });
  let spawnError = null;
  let exited = false;
  let exitInfo = null;
  child.once('error', (err) => {
    spawnError = err;
  });
  child.once('exit', (code, signal) => {
    exited = true;
    exitInfo = { code, signal };
  });
  child.unref();
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (await socketIsLive(socketPath)) return socketPath;
    if (spawnError) throw unavailable(`shared PDF browser failed to start: ${spawnError.message}`);
    if (exited) {
      const detail = exitInfo?.signal ? `signal ${exitInfo.signal}` : `exit code ${exitInfo?.code ?? 'unknown'}`;
      throw unavailable(`shared PDF browser exited before listening (${detail})`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw unavailable('shared PDF browser did not start');
}

function reply(socket, value) {
  if (!socket.writable || socket.destroyed) {
    socket.destroy();
    return;
  }
  try {
    socket.end(frame(value));
  } catch {
    socket.destroy();
  }
}

// A painter that is gone, or that drops the connection before it answers,
// is unavailable and the caller paints locally. A painter that accepts the
// socket and never answers is the same outage, bounded by a timeout. An
// { ok: false } answer is a real render error and is not retried, except when
// the painter lacked Poppler and ignored this client's PATH: it published
// nothing, and a local render looks for Poppler on that PATH. The painter only
// refuses for that under `require`, so the error carries that mode for the retry.
// Aborting `signal` hangs up, which stops the painter from publishing, and
// rejects with the signal's reason.
export async function requestPdfRender(socketPath, { html, outputPath, opts, signal, timeoutMs = RENDER_TIMEOUT_MS } = {}) {
  let socket;
  try {
    socket = await connect(socketPath);
  } catch (err) {
    if (signal?.aborted) throw signal.reason;
    if (err?.code === 'PDF_SERVER_UNAVAILABLE') throw err;
    throw unavailable(`cannot reach the shared PDF browser: ${err.message}`);
  }
  socket.on('error', () => {});
  if (signal?.aborted) {
    socket.destroy();
    throw signal.reason;
  }
  let timer;
  let timedOut = false;
  const pending = readFrame(socket);
  pending.catch(() => {});
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      socket.destroy();
      reject(unavailable(`the shared PDF browser timed out; ${OUTCOME_UNKNOWN}`));
    }, timeoutMs);
  });
  let onAbort;
  const aborted = new Promise((_, reject) => {
    onAbort = () => {
      socket.destroy();
      reject(signal.reason);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
  aborted.catch(() => {});
  try {
    const pickedOpts = pickOpts(opts);
    const hasSourceMtime = Number.isFinite(pickedOpts.sourceMtime) && pickedOpts.sourceMtime > 0;
    // The page goes as `document` (or `sourceDocument` when `sourceMtime` is
    // present), which an older painter does not read: it refuses the request as
    // invalid without painting, so it can never write/index a PDF unverified or
    // drop `sourceMtime`. That holds for CAREER_OPS_PDF_SOCKET too, where the
    // socket name carries no version.
    const requestPayload = hasSourceMtime
      ? { sourceDocument: html, outputPath, opts: pickedOpts }
      : { document: html, outputPath, opts: pickedOpts };
    socket.write(frame(requestPayload));
    let response;
    try {
      response = await Promise.race([pending, timeout, aborted]);
    } catch (err) {
      if (signal?.aborted) throw signal.reason;
      if (timedOut) throw unavailable(`the shared PDF browser timed out; ${OUTCOME_UNKNOWN}`);
      throw unavailable(`the shared PDF browser dropped the request: ${err.message}; ${OUTCOME_UNKNOWN}`);
    }
    if (!response?.ok && response?.error === INVALID_PAYLOAD) {
      throw unavailable(hasSourceMtime
        ? 'the shared PDF browser is from an older version and cannot preserve source timestamps'
        : 'the shared PDF browser is from an older version and cannot verify PDFs');
    }
    if (!response?.ok && response?.code === POPPLER_PATH_IGNORED) {
      const err = unavailable('the shared PDF browser refuses unverified PDFs but has no Poppler on its own PATH, and ignores this PATH because other accounts may be able to open its socket directory');
      err.verifyPdf = 'require';
      throw err;
    }
    if (!response?.ok) {
      const err = new Error(response?.error || 'PDF render failed');
      throw err;
    }
    return {
      outputPath: response.outputPath,
      pageCount: response.pageCount,
      size: response.size,
      ...(typeof response.pageFill === 'number' ? { pageFill: response.pageFill } : {}),
      ...(response.draftPath ? { draftPath: response.draftPath } : {}),
      ...(typeof response.verification === 'string' ? { verification: response.verification } : {}),
      ...(typeof response.indexing === 'string' ? { indexing: response.indexing } : {}),
      ...(response.popplerPathIgnored === true ? { popplerPathIgnored: true } : {}),
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    socket.destroy();
  }
}

export async function renderViaSharedPdfServer(
  html,
  outputPath,
  opts,
  generatePdfPath,
  browserRoot = getCareerOpsRoot(),
) {
  const socketPath = await ensureSharedPdfServer(
    generatePdfPath,
    opts.workspaceRoot || getCareerOpsRoot(),
    browserRoot,
  );
  return requestPdfRender(socketPath, { html, outputPath, opts, signal: opts.signal });
}

export async function stopSharedPdfServer(rootDir) {
  let socketPath;
  let pid = 0;
  try {
    socketPath = sharedPdfSocketPath(rootDir || process.cwd());
    const raw = readOwnPid(pidFile(socketPath));
    if (!/^[1-9]\d*$/.test(raw)) return;
    pid = Number(raw);
  } catch {
    return;
  }
  if (!Number.isSafeInteger(pid) || pid <= 0) return;
  try { process.kill(pid, 'SIGTERM'); } catch {}
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch {
      removeSocket(socketPath);
      rmSync(pidFile(socketPath), { force: true });
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  try { process.kill(pid, 'SIGKILL'); } catch {}
  removeSocket(socketPath);
  rmSync(pidFile(socketPath), { force: true });
}
