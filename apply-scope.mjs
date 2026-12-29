import { realpathSync } from 'node:fs';
import { isAbsolute, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getCareerOpsRoot } from './path-resolver.mjs';
import { chromiumSandboxStatus, withWindowPosition } from './lib/browser-launch.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { isReservedReportName } from './lib/output-names.mjs';
import { pathIsInsideCanonical } from './tracker-utils.mjs';

export class ApplyScopeError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ApplyScopeError';
  }
}

const LAUNCH_KEYS = new Set(['headless', 'channel', 'args', 'timeout']);
const LAUNCH_CHANNELS = new Set(['chrome', 'chromium', 'msedge']);
const MAX_TIMER_MS = 2_147_483_647;
const ATTACH_ARG = /remote-debugging|user-data-dir|DevToolsActivePort|devtools/i;
const UNSAFE_LAUNCH_ARG = /(?:^--?(?:no-sandbox|single-process|disable-(?:setuid-|namespace-|gpu-|seccomp-filter-)?sandbox|disable-web-security|allow-file-access-from-files|allow-running-insecure-content|ignore-certificate-errors|proxy-server|proxy-pac-url|host-resolver-rules|host-rules)(?:=|$))|js-flags/i;

function realOrLexical(p) {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

export function projectRoot() {
  return dirname(fileURLToPath(import.meta.url));
}

export function allowedRoots() {
  const code = projectRoot();
  const data = getCareerOpsRoot();
  if (realOrLexical(data) === realOrLexical(code)) return [code];
  return [code, data];
}

export function resolveInsideProject(root, candidate) {
  if (typeof candidate !== 'string' || candidate.trim() === '' || candidate.includes('\0')) {
    throw new ApplyScopeError('Apply refused a path outside the project.');
  }
  const abs = isAbsolute(candidate) ? resolve(candidate) : resolve(root, candidate);
  if (!pathIsInsideCanonical(abs, root)) {
    throw new ApplyScopeError('Apply refused a path outside the project.');
  }
  return abs;
}

function insideAnyRoot(candidate) {
  let last = new ApplyScopeError('Apply refused a path outside the project.');
  for (const root of allowedRoots()) {
    try {
      return resolveInsideProject(root, candidate);
    } catch (e) {
      last = e;
    }
  }
  throw last;
}

export function freshLaunchOptions(requested = {}) {
  if (requested == null || typeof requested !== 'object' || Array.isArray(requested)) {
    throw new ApplyScopeError('Apply refused to attach to an existing browser.');
  }
  for (const key of Object.keys(requested)) {
    if (!LAUNCH_KEYS.has(key)) {
      throw new ApplyScopeError('Apply refused to attach to an existing browser.');
    }
  }
  if (requested.channel != null && !LAUNCH_CHANNELS.has(requested.channel)) {
    throw new ApplyScopeError('Apply refused to attach to an existing browser.');
  }
  const args = requested.args ?? [];
  if (!Array.isArray(args)) {
    throw new ApplyScopeError('Apply refused invalid browser launch arguments.');
  }
  for (const arg of args) {
    if (typeof arg !== 'string' || arg.trim() === '' || arg.includes('\0')) {
      throw new ApplyScopeError('Apply refused invalid browser launch arguments.');
    }
    if (ATTACH_ARG.test(arg)) {
      throw new ApplyScopeError('Apply refused to attach to an existing browser.');
    }
    if (UNSAFE_LAUNCH_ARG.test(arg.trim())) {
      throw new ApplyScopeError('Apply refused unsafe browser launch flag.');
    }
  }
  if (requested.timeout !== undefined && (typeof requested.timeout !== 'number' || !Number.isFinite(requested.timeout) || requested.timeout < 0 || requested.timeout > MAX_TIMER_MS)) {
    throw new ApplyScopeError('Apply refused out-of-range browser launch timeout.');
  }
  // An application form is a third-party page. Set here rather than accepted as
  // a key, so no caller can ask for a launch without the sandbox. The channel
  // names the browser, whose sandbox helper decides it on Linux.
  const options = { chromiumSandbox: chromiumSandboxStatus({ channel: requested.channel }).enabled };
  if (requested.headless !== undefined) options.headless = Boolean(requested.headless);
  if (requested.channel !== undefined) options.channel = requested.channel;
  if (requested.timeout !== undefined) options.timeout = requested.timeout;
  if (args.length) options.args = args.map(String);
  return options;
}

export const HEADED_APPLY_LAUNCH = freshLaunchOptions({
  channel: 'chrome',
  headless: false,
  args: withWindowPosition(['--window-position=-3200,-3200', '--window-size=1280,940']),
});

export const BUNDLED_HEADED_LAUNCH = freshLaunchOptions({
  headless: false,
  args: withWindowPosition(['--window-position=-3200,-3200', '--window-size=1280,940']),
});

export function defaultLaunchOptions() {
  const args = withWindowPosition();
  return freshLaunchOptions(args.length ? { headless: false, args } : { headless: false });
}

export function locateApplyReport(dataRoot, ref, io) {
  if (typeof ref !== 'string' || ref.trim() === '') return { ok: false, reason: 'missing' };
  const looksLikePath = /[\\/]/.test(ref) || isAbsolute(ref);
  if (looksLikePath) {
    const file = resolveInsideProject(dataRoot, ref);
    if (!io.exists(file)) return { ok: false, reason: 'missing' };
    return { ok: true, path: file };
  }
  const wanted = Number(ref.trim());
  if (!Number.isInteger(wanted) || wanted < 0) return { ok: false, reason: 'missing' };
  const reportsDir = resolveInsideProject(dataRoot, 'reports');
  const names = io.list(reportsDir);
  // Count only real reports. `NNN-RESERVED.md` is the reservation sentinel
  // reserve-report-num.mjs leaves beside the report until `--release`, and a
  // stray `NNN-acme-2026-01-01.md.bak` is a backup, not a report: counting
  // either made one report read as two and refused a number that named one.
  const matches = names.filter((name) => {
    if (isReservedReportName(name) || !/\.md$/i.test(name)) return false;
    const parsed = /^(\d+)-/.exec(name);
    return parsed != null && Number(parsed[1]) === wanted;
  });
  if (matches.length === 0) return { ok: false, reason: 'missing' };
  // Two reports can carry one number (verify-pipeline.mjs Check 9 warns about
  // exactly that). Picking the first would draft application answers from
  // another role's evaluation, so the number names nothing until the caller
  // says which file it meant — the same refusal `tracker.mjs delete --num` and
  // set-status.mjs apply to a shared number.
  if (matches.length > 1) return { ok: false, reason: 'ambiguous', candidates: matches };
  return { ok: true, path: resolveInsideProject(dataRoot, join('reports', matches[0])) };
}

function printUsage() {
  console.log('Usage: node apply-scope.mjs <root|check-path|launch-options>');
}

if (isMainModule(import.meta.url)) {
  const args = process.argv.slice(2);
  const badUsage = (msg) => {
    if (msg) console.error(msg);
    console.error('Usage: node apply-scope.mjs <root|check-path|launch-options>');
    process.exit(2);
  };
  if (args.includes('--help') || args.includes('-h')) {
    if (args.length !== 1) badUsage('unexpected argument with --help');
    printUsage();
    process.exit(0);
  }
  const [cmd, arg] = args;
  try {
    if (cmd === 'root') {
      if (args.length !== 1) badUsage('root takes no extra arguments');
      for (const root of allowedRoots()) console.log(root);
    } else if (cmd === 'check-path') {
      if (args.length !== 2) badUsage('check-path requires a single path argument');
      console.log(insideAnyRoot(arg));
    } else if (cmd === 'launch-options') {
      if (args.length !== 1) badUsage('launch-options takes no extra arguments');
      console.log(JSON.stringify(defaultLaunchOptions()));
    } else {
      badUsage();
    }
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
}
