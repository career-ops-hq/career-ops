// Run `claude` on the primary account; when it hits the usage limit, retry once
// on CLAUDE_CODE_OAUTH_TOKEN_FALLBACK and keep using that token until the reset
// time the primary printed. An empty fallback leaves the call untouched.
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { constants, homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { renameSyncWithRetry } from './rename-retry.mjs';

// Claude Code's own limit lines ("You've hit your weekly limit", "5-hour limit
// reached", "You're out of usage credits"). Read only from a call that failed.
const LIMIT_RE = /\b(?:hit|reached) your [^.!\n]{0,40}(?:limit|budget)|(?:usage|session) limit|(?:5-hour|weekly|spend)\s+limit\s+reached|out of (?:usage credits|extra usage)/i;
const HOUR_MS = 3_600_000;
// No limit resets later than this. A date read as next year is an old line.
const MAX_RESET_MS = 32 * 24 * HOUR_MS;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export function isUsageLimitText(text) {
  return LIMIT_RE.test(String(text));
}

const within = (at, now) => (at > now && at - now <= MAX_RESET_MS ? at : null);

// Wall-clock fields in `tz` to epoch ms: guess UTC, then correct by the offset
// Intl reports for that guess.
function zonedMs(y, mo, d, h, mi, tz) {
  const guess = Date.UTC(y, mo, d, h, mi);
  // The offset at the guess can be the other side of a daylight-saving change
  // from the answer: read it again at the corrected instant.
  return guess - offsetMs(guess - offsetMs(guess, tz), tz);
}

function offsetMs(at, tz) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
    }).formatToParts(new Date(at)).map((p) => [p.type, Number(p.value)]),
  );
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute) - Math.floor(at / 60_000) * 60_000;
}

/**
 * When the limit in `text` resets, as epoch ms, or null. Reads
 * "resets|reset at [Mon D, ]H[:MM]am|pm [(Zone)]", in this machine's time zone when none
 * is named, and "usage limit reached|<epoch seconds>".
 */
export function parseResetMs(text, now = Date.now()) {
  const epoch = /limit reached\|(\d{10})\b/i.exec(String(text));
  if (epoch) return within(Number(epoch[1]) * 1000, now);
  const m = /reset(?:s|\s+at)\s+(?:([A-Za-z]{3})[a-z]*\s+(\d{1,2}),?\s+)?(\d{1,2})(?::(\d{2}))?\s*([ap]m)(?:\s*\(([^)]+)\))?/i.exec(String(text));
  if (!m) return null;
  const tz = m[6] || undefined;
  const hour = Number(m[3]) % 12 + (m[5].toLowerCase() === 'pm' ? 12 : 0);
  const minute = Number(m[4] || 0);
  try {
    const local = new Date(now);
    const here = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric' })
        .formatToParts(local).map((p) => [p.type, Number(p.value)]),
    );
    let month = here.month - 1;
    let day = here.day;
    if (m[1]) {
      month = MONTHS.indexOf(m[1].toLowerCase());
      day = Number(m[2]);
      if (month < 0) return null;
    }
    let at = zonedMs(here.year, month, day, hour, minute, tz);
    if (at <= now) at = m[1] ? zonedMs(here.year + 1, month, day, hour, minute, tz) : zonedMs(here.year, month, day + 1, hour, minute, tz);
    return within(at, now);
  } catch {
    return null;
  }
}

function statePath(env) {
  return env.CAREER_OPS_CLAUDE_FALLBACK_STATE || join(env.HOME || homedir() || tmpdir(), '.career-ops-claude-fallback.json');
}

function readUntil(env) {
  try { return Number(JSON.parse(readFileSync(statePath(env), 'utf8')).until) || 0; } catch { return 0; }
}

function writeUntil(env, until) {
  const file = statePath(env);
  const tmp = `${file}.${process.pid}`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    // Rename over the file, so another call never reads half of it.
    writeFileSync(tmp, JSON.stringify({ until }));
    renameSyncWithRetry(tmp, file);
  } catch {
    // A state file that cannot be written only costs one retry per call.
    try { rmSync(tmp, { force: true }); } catch { /* nothing to remove */ }
  }
}

// `token` null keeps the primary credentials. The fallback variable itself never
// reaches the CLI, whose tools could read it.
function childEnv(env, token) {
  const out = { ...env };
  if (token) out.CLAUDE_CODE_OAUTH_TOKEN = token;
  delete out.CLAUDE_CODE_OAUTH_TOKEN_FALLBACK;
  return out;
}

const STOP_SIGNALS = ['SIGTERM', 'SIGINT', 'SIGHUP'];
const STOP_GRACE_MS = 5_000;

// Run the CLI once. Output is held for holdMs so a usage-limit failure, which
// ends within seconds, never reaches the caller; a longer run streams from then
// on. holdMs 0 streams from the start. stdout and stderr are always pipes: if
// this wrapper is killed, the caller's pipes close with it.
function attempt(bin, args, env, holdMs) {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { env, stdio: ['inherit', 'pipe', 'pipe'], windowsHide: true });
    const held = [];
    let flushed = holdMs === 0;
    let tail = '';
    const flush = () => {
      flushed = true;
      for (const [stream, chunk] of held.splice(0)) stream.write(chunk);
    };
    const timer = flushed ? null : setTimeout(flush, holdMs);
    const take = (stream) => (chunk) => {
      tail = (tail + chunk).slice(-4000);
      if (flushed) stream.write(chunk);
      else held.push([stream, chunk]);
    };
    child.stdout.on('data', take(process.stdout));
    child.stderr.on('data', take(process.stderr));
    // The caller stops this process, not the CLI, so pass the signal on.
    let stopped = null;
    // A CLI that ignores the signal is killed here, before the caller kills this
    // wrapper (batch-runner.sh: 10 s), which would leave the CLI running.
    let hardKill = null;
    const forward = (signal) => {
      stopped = signal;
      child.kill(signal);
      hardKill ??= setTimeout(() => {
        child.kill('SIGKILL');
        // A helper the CLI left running still holds these pipes; 'close' waits for them.
        child.stdout.destroy();
        child.stderr.destroy();
      }, STOP_GRACE_MS);
    };
    for (const signal of STOP_SIGNALS) process.on(signal, forward);
    const done = (result) => {
      clearTimeout(timer);
      clearTimeout(hardKill);
      for (const signal of STOP_SIGNALS) process.off(signal, forward);
      resolve(result);
    };
    child.on('error', (err) => {
      // ENOENT in the words batch-runner.sh retries as a swapped npm shim.
      const why = err.code === 'ENOENT' ? 'claude: command not found' : err.message;
      process.stderr.write(`claude-fallback: ${why}\n`);
      done({ code: err.code === 'ENOENT' ? 127 : 126, limitText: null });
    });
    child.on('close', (code, signal) => {
      const rc = stopped || signal ? 128 + (constants.signals[stopped ?? signal] ?? 0) : code ?? 1;
      const text = flushed ? '' : Buffer.concat(held.map(([, chunk]) => chunk)).toString('utf8');
      const limited = !stopped && rc !== 0 && isUsageLimitText(text);
      if (!limited) flush();
      done({ code: rc, limitText: limited ? text : null, endedLimited: !stopped && rc !== 0 && isUsageLimitText(tail) });
    });
  });
}

/** Exit code of `bin args` run with the fallback switch. */
export async function runClaudeWithFallback(bin, args, env = process.env, now = Date.now()) {
  const fallback = env.CLAUDE_CODE_OAUTH_TOKEN_FALLBACK;
  if (!fallback) return (await attempt(bin, args, env, 0)).code;
  if (readUntil(env) <= now) {
    const holdMs = Number(env.CAREER_OPS_CLAUDE_FALLBACK_HOLD_MS) || 5000;
    const first = await attempt(bin, args, childEnv(env, null), holdMs);
    if (first.limitText === null) return first.code;
    // An overlapping call may have stored a later reset meanwhile.
    writeUntil(env, Math.max(readUntil(env), parseResetMs(first.limitText, now) ?? now + HOUR_MS));
    // No limit wording here: batch-runner.sh scans this log for it and would pause.
    process.stderr.write('claude-fallback: switched to CLAUDE_CODE_OAUTH_TOKEN_FALLBACK\n');
  }
  const second = await attempt(bin, args, childEnv(env, fallback), 0);
  // batch-runner.sh pauses on "usage limit"; not every Claude limit line says it.
  if (second.endedLimited) process.stderr.write('claude-fallback: both accounts hit a usage limit\n');
  return second.code;
}
