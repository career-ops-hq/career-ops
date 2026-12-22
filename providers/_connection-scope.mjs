// providers/_connection-scope.mjs — give one unit of work (one board in a
// sweep) its own connection pool, and release every socket in it when the
// unit ends.
//
// Why: Node's fetch keeps one keep-alive socket open per origin it has talked
// to, and in practice those sockets stay ESTABLISHED for the rest of the
// process. Shortening keepAliveTimeout does not release them, and neither does
// a `connection: close` request header; only closing the pool does. That is
// harmless for a provider that serves a whole directory from one hostname
// (greenhouse, lever, ashby), and ruinous for one that gives every tenant its
// own hostname (workday, icims, bamboohr): a full sweep visits tens of
// thousands of distinct origins and so holds tens of thousands of idle sockets.
//
// Measured on macOS, Node 26, 2,000 BambooHR boards in one fresh process:
// established sockets grew in a straight line, ~1 per board, to 1,927 at the
// end. In the full nightly order (greenhouse, lever, ashby, workday, icims,
// bamboohr) the later stages then fail wholesale: on two consecutive nights
// Workday successes collapsed after its first 3,500-5,000 tenants, iCIMS lost
// 60-86% of its boards and BambooHR 99.9%, while the same BambooHR boards
// answered normally when fetched on their own.
//
// The scope uses undici's OWN fetch together with its Agent. Mixing the npm
// package's Agent with Node's built-in fetch is not safe across versions: an
// undici 6 Agent handed to Node 26's fetch fails every request with
// "invalid onError method", because the dispatcher handler interface changed.
// A matched pair works on every Node version this project supports.
//
// undici is optional at runtime, exactly as for trusted proxy egress in
// _http.mjs: if it cannot be imported, withConnectionScope() just runs the
// work with the default pool. CAREER_OPS_CONNECTION_SCOPE=0 opts out.

import { AsyncLocalStorage } from 'node:async_hooks';
import { createDirectConnect } from './_tls-connect.mjs';

const storage = new AsyncLocalStorage();

/** @type {null | false | { Agent: any, fetch: typeof fetch }} */
let undiciModule = null; // null = not tried yet, false = unavailable

async function loadUndici() {
  if (undiciModule === null) {
    try {
      const mod = await import('undici');
      undiciModule = (typeof mod.Agent === 'function' && typeof mod.fetch === 'function')
        ? { Agent: mod.Agent, fetch: mod.fetch }
        : false;
    } catch {
      undiciModule = false;
    }
  }
  return undiciModule;
}

/**
 * The pool and fetch for the unit of work currently running, if any.
 * @returns {{ agent: any, fetch: typeof fetch } | undefined}
 */
export function currentConnectionScope() {
  return storage.getStore();
}

/**
 * Run `fn` with a private connection pool, then destroy the pool.
 *
 * `destroy` (not `close`) is deliberate: when a caller's watchdog has already
 * given up on `fn`, its requests may still be in flight, and close() would
 * wait for them. Destroying aborts them and frees their sockets now.
 *
 * @template T
 * @param {() => Promise<T>} fn
 * @param {{ agentOptions?: object, signal?: AbortSignal, deadlineAt?: number, paceMeter?: PaceMeter }} [options]
 * @returns {Promise<T>}
 */
export async function withConnectionScope(fn, { agentOptions, signal, deadlineAt, paceMeter } = {}) {
  // The board-level abort signal (a sweep's per-company watchdog) rides in the
  // same store, so every scoped request can fold it into its own timeout and a
  // timed-out board stops issuing work instead of running on in the background
  // (#5570). It is carried even when the pool itself is skipped, so cancellation
  // never depends on undici being present. The pace meter rides the same way.
  if (process.env.CAREER_OPS_CONNECTION_SCOPE === '0') {
    return signal || paceMeter ? storage.run({ signal, ...boardTimes(deadlineAt), paceMeter }, fn) : fn();
  }
  const undici = await loadUndici();
  if (!undici) return signal || paceMeter ? storage.run({ signal, ...boardTimes(deadlineAt), paceMeter }, fn) : fn();
  const resolvedAgentOptions = typeof agentOptions?.connect === 'function'
    ? agentOptions
    : (() => {
      const connectObj = agentOptions?.connect && typeof agentOptions.connect === 'object'
        ? agentOptions.connect
        : undefined;
      const { socketPath: connectSocketPath, ...restConnect } = connectObj ?? {};
      const socketPath = connectSocketPath !== undefined
        ? connectSocketPath
        : agentOptions?.socketPath;
      return {
        ...agentOptions,
        connect: createDirectConnect({
          ...agentOptions?.tls,
          ...(socketPath !== undefined ? { path: socketPath } : undefined),
          ...(agentOptions?.connectTimeout !== undefined ? { timeout: agentOptions.connectTimeout } : undefined),
          ...(typeof agentOptions?.autoSelectFamily === 'boolean'
            ? {
              autoSelectFamily: agentOptions.autoSelectFamily,
              autoSelectFamilyAttemptTimeout: agentOptions.autoSelectFamilyAttemptTimeout,
            }
            : undefined),
          ...restConnect,
        }),
      };
    })();
  const agent = new undici.Agent(resolvedAgentOptions);
  try {
    return await storage.run({ agent, fetch: undici.fetch, signal, ...boardTimes(deadlineAt), paceMeter }, fn);
  } finally {
    await agent.destroy().catch(() => {});
  }
}

/**
 * Run `fn` carrying only a board-level abort signal, with no private pool.
 * Single-host sources deliberately share one pool, but a timed-out board still
 * needs its work cancelled (#5570), so they carry the signal this way.
 *
 * @template T
 * @param {AbortSignal} signal
 * @param {() => T} fn
 * @param {{ deadlineAt?: number, paceMeter?: PaceMeter }} [options]
 * @returns {T}
 */
export function withAbortScope(signal, fn, { deadlineAt, paceMeter } = {}) {
  return storage.run({ signal, ...boardTimes(deadlineAt), paceMeter }, fn);
}

/**
 * Run `fn` inside the unit of work already running (its pool, deadline and pace
 * meter unchanged), also cancelled by `signal`. For work that belongs to the
 * board but may stop earlier, such as pages prefetched by a walk that has ended:
 * aborting `signal` cancels only what `fn` started, never the board.
 *
 * @template T
 * @param {AbortSignal} signal
 * @param {() => T} fn
 * @returns {T}
 */
export function withLinkedAbort(signal, fn) {
  const store = storage.getStore();
  return storage.run({ ...store, signal: store?.signal ? AbortSignal.any([store.signal, signal]) : signal }, fn);
}

/**
 * The board-level abort signal for the unit of work currently running, if any.
 * @returns {AbortSignal | null}
 */
export function currentAbortSignal() {
  return storage.getStore()?.signal ?? null;
}

/**
 * Take a provider's answer for the board currently running, or throw if the
 * board was cancelled while the provider worked. Every caller that can cancel a
 * board reads it through here, inside the scope, before using the answer: a
 * provider may catch the cancel as one failed search and return the rest, and
 * nothing it returns then may be recorded, processed or counted.
 *
 * The scope itself cannot hold this rule. Work inside a scope goes on to use
 * the answer before the scope ends, and may handle its own timeout.
 *
 * Reading also has a time limit here (currentReadLimit): past it every wait
 * ends and every request is refused, wherever in the provider it is made, so
 * the provider comes back with what it read before the watchdog discards it.
 * Work on the answer afterwards is not reading and keeps the full deadline.
 *
 * @template T
 * @param {() => Promise<T>} read - e.g. `() => provider.fetch(entry, ctx)`.
 * @returns {Promise<T>}
 */
export async function readBoard(read) {
  const store = storage.getStore();
  const answer = await (store ? storage.run({ ...store, reading: true }, read) : read());
  currentAbortSignal()?.throwIfAborted();
  return answer;
}

/**
 * @typedef {{ waitedMs: number, active: number, activeSince: number }} PaceMeter
 * Wall-clock time the unit of work has spent waiting for a host-pacing slot
 * (providers/_host-pacing.mjs). A sweep's board watchdog adds it to its
 * deadline, so time spent in the pacer queue never uses up the board's budget.
 * `waitedMs` holds finished waits; `active` counts waits in progress, which
 * started at `activeSince`. Overlapping waits of one board count once.
 */

/** @returns {PaceMeter} */
export function createPaceMeter() {
  return { waitedMs: 0, active: 0, activeSince: 0 };
}

/**
 * Run `wait` and record its wall-clock time on `meter`.
 *
 * @template T
 * @param {PaceMeter|null} meter
 * @param {() => Promise<T>} wait
 * @returns {Promise<T>}
 */
export async function meterWait(meter, wait) {
  if (!meter) return wait();
  if (meter.active++ === 0) meter.activeSince = Date.now();
  try {
    return await wait();
  } finally {
    if (--meter.active === 0) meter.waitedMs += Date.now() - meter.activeSince;
  }
}

/**
 * Milliseconds waited so far, including a wait still in progress.
 * @param {PaceMeter} meter
 */
export function paceMeterWaitedMs(meter) {
  return meter.waitedMs + (meter.active > 0 ? Date.now() - meter.activeSince : 0);
}

/**
 * The pace meter of the unit of work currently running, if any.
 * @returns {PaceMeter | null}
 */
export function currentPaceMeter() {
  return storage.getStore()?.paceMeter ?? null;
}

/**
 * Part of a board's time kept for handing back what was read. It is set aside
 * once, when the board starts, so every walk of the board shares it: a second
 * walk cannot spend what the first one left.
 */
const HANDBACK_SHARE = 0.1;

/** @param {number | undefined} deadlineAt */
function boardTimes(deadlineAt) {
  if (!Number.isFinite(deadlineAt)) return {};
  const at = /** @type {number} */ (deadlineAt);
  return { deadlineAt: at, returnBy: at - Math.max(0, at - Date.now()) * HANDBACK_SHARE };
}

/** @param {'deadlineAt' | 'returnBy'} key */
function boardTime(key) {
  const store = storage.getStore();
  const at = store?.[key];
  if (!Number.isFinite(at)) return null;
  return at + (store.paceMeter ? paceMeterWaitedMs(store.paceMeter) : 0);
}

/**
 * When the watchdog of the unit of work currently running will give up on it
 * (epoch ms), if it set one. Time spent in the pacer queue extends it, as it
 * extends the watchdog.
 * @returns {number | null}
 */
export function currentDeadline() {
  return boardTime('deadlineAt');
}

/**
 * When the unit of work currently running has to stop reading (epoch ms) to
 * return what it has before the watchdog discards it all. A paginated walk
 * waits for no page past it. Extended like currentDeadline().
 * @returns {number | null}
 */
export function currentReturnBy() {
  return boardTime('returnBy');
}

/**
 * When the board being read has to stop reading (epoch ms), or null when no
 * board is being read under a deadline. The shared waits and requests in
 * _http.mjs end here, so a provider's own pauses, retries and detail requests
 * keep to the same limit as a paginated walk.
 * @returns {number | null}
 */
export function currentReadLimit() {
  return storage.getStore()?.reading ? currentReturnBy() : null;
}

/** @returns {boolean} whether the board being read is out of reading time. */
export function readTimeIsUp() {
  const by = currentReadLimit();
  return by !== null && Date.now() >= by;
}

/**
 * Call `stop` once the board being read is out of reading time. The limit is
 * read again when the timer fires, because pacer waits move it out.
 * @param {() => void} stop
 * @returns {() => void} cancels it; always call it when the work settles.
 */
export function onReadTimeUp(stop) {
  if (currentReadLimit() === null) return () => {};
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  const check = () => {
    const left = Number(currentReadLimit()) - Date.now();
    if (left > 0) timer = setTimeout(check, left);
    else stop();
  };
  check();
  return () => clearTimeout(timer);
}

/**
 * The failure of work refused or cut off because the board is out of reading
 * time. Not a cancel (the board still returns what it read) and never retried.
 * @param {string} [what]
 * @returns {Error & { deadlineExceeded: true, walkReason: 'deadline' }}
 */
export function readTimeUpError(what = 'the board ran out of its time budget') {
  return Object.assign(new Error(what), { deadlineExceeded: /** @type {const} */ (true), walkReason: /** @type {const} */ ('deadline') });
}

/** Test hook: forget the cached import result. */
export function _resetConnectionScopeForTests() {
  undiciModule = null;
}
