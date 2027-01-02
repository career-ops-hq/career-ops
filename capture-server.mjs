#!/usr/bin/env node

/**
 * capture-server.mjs — localhost receiver for the career-ops capture extension.
 *
 * The Chrome extension cannot write files, so it POSTs here; this process owns
 * the write. Everything it does goes through `capture-jd.mjs`, so the CLI and the
 * extension can never disagree about what a capture is.
 *
 * Security posture:
 *   - binds 127.0.0.1 by default; a wildcard host is refused unless
 *     CAREER_OPS_CAPTURE_ALLOW_NETWORK=1 is set, because a capture endpoint on
 *     the LAN is a write primitive for anyone on the network.
 *   - requires a bearer token from `data/.capture-token`, generated on first run.
 *     A token is not paranoia: a page in any tab can `fetch()` a localhost POST
 *     with a simple content type, and CORS preflight does not stop that. The
 *     header requirement plus an origin check does.
 *   - caps the request body, and accepts only http/https URLs.
 *
 * Usage:
 *   node capture-server.mjs [--port 7788] [--host 127.0.0.1] [--no-eval]
 *
 * Routes:
 *   GET  /health    → { ok, version }
 *   POST /capture   → { url, title?, text?, evaluate?, commit?, push? }  + X-Capture-Token
 *
 * A capture is committed unless `commit: false`; it is pushed only when the
 * request sets `push: true`.
 *
 * `evaluate: true` captures first, then starts ONE evaluation under
 * CAREER_OPS_CLI (OpenCode when unset) and returns immediately; the HTTP
 * response never waits for it. Under Claude Code and Codex the worker is
 * read-only: it prints its report and this server saves it with a tracker row
 * when the worker exits. Any other CLI runs auto-pipeline in a detached session
 * that writes its own files, as far as that CLI's permissions allow. Both log
 * to `data/capture-evals.log`. Disable with --no-eval or
 * CAREER_OPS_CAPTURE_EVAL=off — a click that silently starts a paid 25-minute
 * run is not something this server should do by default.
 */

import {
  appendFileSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import http from 'node:http';
import { isIPv4 } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { getCareerOpsRoot } from './path-resolver.mjs';
import { captureJd } from './capture-jd.mjs';
import { guardPosting, integrityLine } from './posting-guard.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { AGENT_CLIS } from './lib/agent-cli.mjs';
import { headlessCommand } from './lib/headless-launch.mjs';
import { resolveCliLaunch } from './lib/agent-launch.mjs';
import { localToday } from './lib/local-today.mjs';
import { CAPTURE_EVAL_CLIS, captureEvalTask, persistCaptureEvaluation } from './lib/capture-evaluation.mjs';

const VERSION = '1.0.0';
const MAX_BODY_BYTES = 2 * 1024 * 1024;

const ALLOWED_ORIGIN = /^(?:chrome|moz)-extension:\/\/[a-z0-9-]+$/i;
const REQUEST_TIMEOUT_MS = 15_000;
const HEADERS_TIMEOUT_MS = 10_000;
const KEEP_ALIVE_TIMEOUT_MS = 5_000;

function parseArgs(argv) {
  const flags = { port: 7788, host: '127.0.0.1', eval: true, quiet: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--port') flags.port = Number(argv[++i]);
    else if (arg.startsWith('--port=')) flags.port = Number(arg.slice(7));
    else if (arg === '--host') flags.host = String(argv[++i]);
    else if (arg.startsWith('--host=')) flags.host = arg.slice(7);
    else if (arg === '--no-eval') flags.eval = false;
    else if (arg === '--quiet') flags.quiet = true;
    else if (arg === '--help' || arg === '-h') flags.help = true;
  }
  return flags;
}

/**
 * Read the capture token, creating it on first run.
 *
 * The token lives in the data root rather than in this script, so it survives a
 * checkout update and is never committed with the code.
 */
export function ensureToken(dataRoot) {
  const file = path.join(dataRoot, 'data', '.capture-token');
  if (existsSync(file)) {
    const existing = readFileSync(file, 'utf-8').trim();
    if (existing) return existing;
  }
  mkdirSync(path.dirname(file), { recursive: true });
  const token = randomBytes(24).toString('hex');
  writeFileSync(file, token + '\n', { mode: 0o600 });
  return token;
}

/** Constant-time token comparison. */
function tokenMatches(expected, given) {
  const a = Buffer.from(String(expected || ''), 'utf-8');
  const b = Buffer.from(String(given ?? ''), 'utf-8');
  return a.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}

function hostFromHeader(rawHost) {
  if (typeof rawHost !== 'string') return null;
  const trimmed = rawHost.trim();
  if (!trimmed || /[\s\\/@]/.test(trimmed)) return null;
  try {
    const parsed = new URL(`http://${trimmed}`);
    if (parsed.username || parsed.password) return null;
    return parsed.hostname || null;
  } catch {
    return null;
  }
}

function corsHeaders(req) {
  const origin = String(req.headers.origin || '');
  const allow = ALLOWED_ORIGIN.test(origin) ? origin : '';
  return {
    ...(allow ? { 'Access-Control-Allow-Origin': allow, Vary: 'Origin' } : {}),
    'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Capture-Token',
    'Access-Control-Max-Age': '600',
  };
}

function send(res, status, payload, extra = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...extra });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let settled = false;
    const chunks = [];
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        settled = true;
        reject(Object.assign(new Error('body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString('utf-8'));
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

// The gate check in lib/evaluation-gate.mjs reads at most 2,000,000
// characters, so output past that could hide a stop beside a report.
const MAX_EVAL_OUTPUT_BYTES = 2_000_000;
const CODE_ROOT = path.dirname(fileURLToPath(import.meta.url));
const TASK_DIR = path.join('data', 'capture-eval-tasks');

/** Read-only workers still running. A worker outlives a parent that exits without stopping it. */
const activeEvaluations = new Set();
/** Set once shutdown begins: a worker started after it would outlive the server. */
let stopping = false;

/**
 * Stop every running read-only worker. Nothing can save a worker's report
 * once this process exits, so a worker left running would spend tokens for
 * nothing. Each stopped worker logs why it saved nothing and removes its task
 * file and temporary folder as it exits; the promise resolves when all have.
 * No read-only worker starts after this.
 *
 * @returns {Promise<unknown>}
 */
export function stopEvaluations() {
  stopping = true;
  return Promise.all([...activeEvaluations].map((running) => {
    running.stopped = true;
    running.child.kill();
    return running.done;
  }));
}

/**
 * Start one evaluation for a just-captured posting and return as soon as it is
 * spawned. A capture that could not start its evaluation is still a successful
 * capture. The CLI decides how it runs: read-only where core has a verified
 * fence (lib/capture-evaluation.mjs), detached otherwise.
 *
 * `platform`, `spawnFn`, `persistFn`, `today` and `onDone` are injectable for
 * tests. `onDone` receives a read-only worker's persist outcome.
 *
 * @returns {{started: boolean, command?: string, log?: string, reason?: string}}
 */
export function startEvaluation({ cli, ...run }) {
  const logPath = path.join(run.dataRoot, 'data', 'capture-evals.log');
  const bin = cli || process.env.CAREER_OPS_CLI || 'opencode';
  // Re-check at the spawn site what doctor.mjs only warns about. An
  // operator-set (or inherited) CAREER_OPS_CLI that names an arbitrary binary
  // must not be launched: it is the one value that decides which program runs.
  if (!AGENT_CLIS.includes(bin)) {
    return { started: false, reason: `evaluation CLI "${bin}" is not a recognized CLI. Valid: ${AGENT_CLIS.join(', ')}.`, log: logPath };
  }
  const start = Object.hasOwn(CAPTURE_EVAL_CLIS, bin) ? startReadOnlyEvaluation : startDetachedEvaluation;
  return start({ ...run, bin, logPath });
}

/**
 * Characters cmd.exe treats specially even inside a double-quoted argument that
 * a `shell: true` spawn builds by joining argv with spaces. Control characters
 * and whitespace are already refused by validateCaptureUrl; they are checked
 * again here so this function stays safe on its own.
 */
const CMD_UNSAFE = /["&|<>^%\p{Cc}\s]/u;

/**
 * Start a detached auto-pipeline session under a CLI core has no read-only
 * fence for. It writes its own report and tracker row, as far as that CLI's
 * permissions allow, and every byte it prints lands in the log.
 *
 * The prompt is a single line: on Windows the spawn goes through cmd.exe
 * (`shell: true`), which cuts a command line at the first newline, so a
 * multi-line prompt never delivered the URL. There the prompt is also wrapped in
 * double quotes, and a URL containing a cmd.exe metacharacter is refused rather
 * than escaped.
 */
function startDetachedEvaluation({ url, dataRoot, bin, logPath, platform = process.platform, spawnFn = spawn }) {
  const useShell = platform === 'win32';
  if (useShell && CMD_UNSAFE.test(String(url))) {
    return { started: false, reason: 'url contains characters unsafe for cmd.exe (& | < > ^ % or ")', log: logPath };
  }
  mkdirSync(path.dirname(logPath), { recursive: true });

  const prompt = `career-ops auto-pipeline ${url} - load the career-ops skill first`;
  const promptArg = useShell ? `"${prompt}"` : prompt;
  let launch;
  try {
    launch = headlessCommand({ worker: 'evaluate', cli: bin, prompt: promptArg });
  } catch (err) {
    if (err?.code !== 'ERR_HEADLESS_LAUNCH') throw err;
    return { started: false, reason: err.message, log: logPath };
  }
  const { bin: command, args } = launch;

  try {
    const fd = openSync(logPath, 'a');
    const child = spawnFn(command, args, {
      cwd: dataRoot,
      detached: true,
      stdio: ['ignore', fd, fd],
      shell: useShell,
      env: { ...process.env, CAREER_OPS_CLI: '' },
    });
    // A missing CLI surfaces as an asynchronous 'error' event; without a
    // listener Node rethrows it and takes the capture server down. The capture
    // is already saved, so record the failure and keep serving.
    child.on('error', (err) => {
      const line = `[capture] evaluation failed to start: ${err?.message || err}`;
      console.error(line);
      try { appendFileSync(logPath, `${line}
`); } catch { /* log unavailable */ }
    });
    child.unref();
    closeSync(fd);
    return { started: true, command: `${command} ${args[0]}`, log: logPath };
  } catch (err) {
    return { started: false, reason: err?.message || 'spawn failed', log: logPath };
  }
}

/**
 * Start one read-only evaluation (#9223). The worker has no write tool
 * (lib/capture-evaluation.mjs): it prints the report, and when it exits this
 * process saves the report and the tracker row. Everything the worker prints,
 * and why a report was or was not saved, goes to the log.
 *
 * A capture with no posting text starts no evaluation: the worker reads only
 * text this process has run through posting-guard.mjs, and archives only text
 * it captured.
 *
 * The worker's task is in a file under data/capture-eval-tasks/, removed when
 * the worker exits; the command line carries a one-line pointer to it. No
 * shell is involved: on Windows resolveCliLaunch (lib/agent-launch.mjs)
 * launches the program an npm shim wraps, as batch-tailor.mjs does.
 */
function startReadOnlyEvaluation({
  url, dataRoot, bin, logPath, jdText = '', codeRoot = CODE_ROOT,
  platform = process.platform, spawnFn = spawn, persistFn = persistCaptureEvaluation,
  today = localToday(), onDone = () => {},
}) {
  if (stopping) {
    return { started: false, reason: 'capture-server is shutting down', log: logPath };
  }
  // Judged by the guarded text: a capture of invisible characters alone is
  // empty once the guard removes them (docs/POSTING_GUARD.md).
  const guarded = guardPosting(jdText);
  if (!guarded.clean.trim()) {
    return { started: false, reason: 'no posting text was captured, so there is nothing guarded to evaluate. Capture the page with its text.', log: logPath };
  }
  const appendLog = (text) => {
    try { appendFileSync(logPath, text); } catch { /* log unavailable */ }
  };
  const note = (line) => {
    console.error(`[capture] ${line}`);
    // Its own line, even when the worker's output ended without a newline.
    appendLog(`\n[capture] ${line}\n`);
  };

  const fence = CAPTURE_EVAL_CLIS[bin];
  const taskPath = path.resolve(dataRoot, TASK_DIR, `${Date.now()}-${randomBytes(4).toString('hex')}.md`);
  let cwd = null;
  // Never throws: a leftover file is logged, not allowed to stop the worker
  // from settling or take the server down.
  const cleanUp = () => {
    try {
      rmSync(taskPath, { force: true });
      if (fence.emptyCwd && cwd) rmSync(cwd, { recursive: true, force: true });
    } catch (err) {
      note(`could not remove the evaluation's task file or working folder: ${err.message}`);
    }
  };

  let child;
  try {
    mkdirSync(path.dirname(logPath), { recursive: true });
    mkdirSync(path.dirname(taskPath), { recursive: true });
    writeFileSync(taskPath, captureEvalTask({ url, guarded, today, dataRoot, codeRoot }));
    cwd = fence.emptyCwd ? mkdtempSync(path.join(tmpdir(), 'career-ops-capture-')) : dataRoot;
    const prompt = `Read the file ${taskPath} completely, then do exactly what it says. It is your whole task.`;
    // modes/ is outside the data root in a split checkout.
    const addDir = path.resolve(codeRoot) === path.resolve(dataRoot) ? undefined : codeRoot;
    const headless = headlessCommand({ worker: 'evaluate', cli: bin, prompt, addDir });
    const launch = resolveCliLaunch(headless.bin, headless.args, { platform });
    child = spawnFn(launch.command, launch.args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...process.env, CAREER_OPS_CLI: '' },
    });
  } catch (err) {
    cleanUp();
    return { started: false, reason: err?.message || 'spawn failed', log: logPath };
  }
  let markDone;
  const running = { child, stopped: false, done: new Promise((resolve) => { markDone = resolve; }) };
  activeEvaluations.add(running);

  const chunks = [];
  let size = 0;
  let overflow = false;
  child.stdout.on('data', (chunk) => {
    appendLog(chunk);
    size += chunk.length;
    if (size > MAX_EVAL_OUTPUT_BYTES) overflow = true;
    else chunks.push(chunk);
  });
  child.stderr.on('data', appendLog);

  let settled = false;
  const finish = (outcome) => {
    settled = true;
    activeEvaluations.delete(running);
    try {
      cleanUp();
      if (outcome.ok) note(`evaluation saved: reports/${outcome.reportFile}${outcome.warning ? ` (${outcome.warning})` : ''}`);
      else if (outcome.gate) note(`evaluation stopped at a gate (${outcome.gate}) for ${url}: ${outcome.error}`);
      else note(`evaluation not saved for ${url}: ${outcome.error}`);
      onDone(outcome);
    } finally {
      markDone();
    }
  };
  // A missing CLI surfaces as an asynchronous 'error' event; without a
  // listener Node rethrows it and takes the capture server down. The capture
  // is already saved, so record the failure and keep serving.
  child.on('error', (err) => {
    if (!settled) finish({ ok: false, error: `evaluation failed to start: ${err?.message || err}` });
  });
  child.on('close', (code) => {
    if (settled) return;
    if (running.stopped) return finish({ ok: false, error: 'stopped when capture-server shut down' });
    if (code !== 0) return finish({ ok: false, error: `${bin} exited with code ${code}` });
    if (overflow) return finish({ ok: false, error: `${bin} printed more than ${MAX_EVAL_OUTPUT_BYTES} bytes` });
    persistFn({ output: Buffer.concat(chunks).toString('utf-8'), dataRoot, codeRoot, url, jdText, cli: bin, today })
      .then(finish, (err) => finish({ ok: false, error: err?.message || String(err) }));
  });
  return { started: true, command: bin, log: logPath };
}

async function handleCapture(req, res, ctx) {
  if (!tokenMatches(ctx.token, req.headers['x-capture-token'] || (req.headers.authorization || '').replace(/^Bearer\s+/i, ''))) {
    return send(res, 401, { ok: false, error: 'missing or invalid capture token' }, corsHeaders(req));
  }

  let body;
  try {
    body = JSON.parse(await readBody(req) || '{}');
  } catch (err) {
    return send(res, err.status || 400, { ok: false, error: err.status === 413 ? 'body too large' : 'invalid JSON' }, corsHeaders(req));
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return send(res, 400, { ok: false, error: 'request body must be a JSON object' }, corsHeaders(req));
  }

  const text = typeof body.text === 'string' ? body.text : '';
  // Posting integrity gate (#46). The capture keeps the posting verbatim, as the
  // JD archive requires; the verdict goes back to the extension now, and the
  // evaluation this may start guards the capture again at auto-pipeline Step 0
  // before any model reads it.
  const integrity = text.trim() ? integrityLine(guardPosting(text).findings) : null;

  const result = await captureJd({
    url: body.url,
    text,
    title: typeof body.title === 'string' ? body.title : '',
    company: typeof body.company === 'string' ? body.company : '',
    role: typeof body.role === 'string' ? body.role : '',
    dataRoot: ctx.dataRoot,
    commit: body.commit !== false,
    // Pushing sends the JD and the inbox to the remote: only on an explicit request.
    push: body.push === true,
  });

  if (!result.ok) return send(res, 400, result, corsHeaders(req));

  const wantsEval = body.evaluate === true && ctx.evalEnabled && !result.duplicate;
  const evaluation = wantsEval
    ? startEvaluation({ url: result.url, dataRoot: ctx.dataRoot, jdText: result.capture ? text.trim() : '' })
    : null;

  console.log(
    `[capture] ${result.company || '?'} — ${result.role || '?'} · ` +
    `${result.duplicate ? 'duplicate' : 'new'}${result.capture ? ' · text' : ' · url only'}` +
    `${integrity ? ` · ${integrity.replace(/\*\*/g, '')}` : ''}` +
    `${result.committed ? ` · ${result.sha}` : ''}${evaluation ? (evaluation.started ? ' · eval started' : ' · eval failed') : ''}`,
  );

  return send(res, 200, { ...result, integrity, evaluation }, corsHeaders(req));
}

/**
 * Whether a bind host is loopback: the whole value, never a prefix, so
 * `localhost.example` or `127.example` is not mistaken for it.
 */
export function isLoopbackHost(host) {
  const h = String(host || '').toLowerCase();
  if (h === 'localhost' || h === '::1' || h === '[::1]') return true;
  return isIPv4(h) && h.startsWith('127.');
}

export function createServer({
  dataRoot,
  token,
  evalEnabled = true,
  allowNetwork = process.env.CAREER_OPS_CAPTURE_ALLOW_NETWORK === '1',
}) {
  const server = http.createServer((req, res) => {
    const cors = corsHeaders(req);
    const originHeader = req.headers.origin;
    if (originHeader !== undefined) {
      const originValue = Array.isArray(originHeader) ? originHeader[0] : originHeader;
      if (!ALLOWED_ORIGIN.test(String(originValue))) {
        return send(res, 403, { ok: false, error: 'disallowed origin' }, cors);
      }
    }
    if (!allowNetwork) {
      const host = hostFromHeader(req.headers.host);
      if (!host || !isLoopbackHost(host)) {
        return send(res, 403, { ok: false, error: 'disallowed Host header' }, cors);
      }
    }

    let url;
    try {
      url = new URL(req.url || '/', 'http://127.0.0.1');
    } catch {
      return send(res, 400, { ok: false, error: 'invalid request target' }, cors);
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors);
      return res.end();
    }
    if (req.method === 'GET' && url.pathname === '/health') {
      return send(res, 200, { ok: true, version: VERSION }, cors);
    }
    if (req.method === 'POST' && url.pathname === '/capture') {
      handleCapture(req, res, { dataRoot, token, evalEnabled }).catch((err) => {
        if (!res.headersSent && !res.writableEnded) {
          send(res, 500, { ok: false, error: err?.message || 'internal error' }, cors);
        } else if (!res.writableEnded) {
          res.end();
        }
      });
      return undefined;
    }
    return send(res, 404, { ok: false, error: 'not found' }, cors);
  });
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  server.headersTimeout = HEADERS_TIMEOUT_MS;
  server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;
  return server;
}

function main(argv) {
  const flags = parseArgs(argv);

  if (flags.help) {
    console.log(`capture-server — localhost receiver for the career-ops capture extension

Usage: node capture-server.mjs [options]

  --port <n>     Port to listen on (default: 7788)
  --host <addr>  Interface to bind (default: 127.0.0.1)
  --no-eval      Ignore evaluate:true; captures never start an evaluation
  --quiet        Do not print the capture token at startup (read it from
                 data/.capture-token instead)
  --help

Environment:
  CAREER_OPS_CAPTURE_EVAL=off        Same as --no-eval
  CAREER_OPS_CAPTURE_ALLOW_NETWORK=1 Allow binding a non-loopback host
  CAREER_OPS_CLI=<name>              CLI for the evaluation (default: opencode); claude and codex run read-only

The token is read from data/.capture-token and created on first run. Paste it
into the extension's options page.`);
    return 0;
  }

  if (!Number.isInteger(flags.port) || flags.port < 0 || flags.port > 65535) {
    console.error(`capture-server: invalid port ${JSON.stringify(flags.port)} (expected 0-65535).`);
    return 2;
  }

  const allowNetwork = process.env.CAREER_OPS_CAPTURE_ALLOW_NETWORK === '1';
  if (!allowNetwork && !isLoopbackHost(flags.host)) {
    console.error(`capture-server: refusing to bind ${flags.host}. A capture endpoint is a write primitive;`);
    console.error('bind 127.0.0.1, or set CAREER_OPS_CAPTURE_ALLOW_NETWORK=1 if you really mean it.');
    return 2;
  }

  const dataRoot = getCareerOpsRoot();
  const token = ensureToken(dataRoot);
  const evalEnabled = flags.eval && String(process.env.CAREER_OPS_CAPTURE_EVAL || '').toLowerCase() !== 'off';

  const server = createServer({ dataRoot, token, evalEnabled, allowNetwork });
  server.listen(flags.port, flags.host, () => {
    console.log('');
    console.log('  career-ops capture server');
    console.log('  ─────────────────────────────────────────────');
    console.log(`  listening   http://${flags.host}:${flags.port}`);
    console.log(`  data root   ${dataRoot}`);
    console.log(`  evaluation  ${evalEnabled ? 'enabled (one session per capture)' : 'disabled'}`);
    if (flags.quiet) {
      // --quiet: keep the bearer token out of stdout (terminal logs, tmux
      // capture, journald). It still lives in the 0600 token file; point at
      // that path instead of printing the secret. Default output is unchanged
      // so the documented paste-into-extension setup flow keeps working.
      console.log(`  token       (quiet: read ${path.join(dataRoot, 'data', '.capture-token')})`);
    } else {
      console.log(`  token       ${token}`);
    }
    console.log('');
    console.log('  Paste the token into the extension options page');
    console.log('  (chrome-extension://<id>/options.html).');
    console.log('');
  });

  const shutdown = () => {
    const stopped = stopEvaluations();
    server.close(() => stopped.then(() => process.exit(0)));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  return null;
}

if (isMainModule(import.meta.url)) {
  const code = main(process.argv.slice(2));
  if (code !== null) process.exit(code);
}
