// A pipeline row can unmount while its status save is still running. The
// editor's own error state goes with it, so the page keeps the pending save
// and any failure here until that row is mounted again. A status key refused
// during another save is kept here too.

/**
 * @typedef {{ phase: "pending", status: string, n: string } | { phase: "failed", error: string, n: string, refused?: true }} HeldStatusSave
 * @typedef {{ type: "start", key: string, status: string, n: string } | { type: "fail" | "refuse", key: string, error: string, n: string } | { type: "clear", key: string }} HeldStatusSaveEvent
 */

/** @param {ReadonlyMap<string, HeldStatusSave>} holds @param {HeldStatusSaveEvent} event */
export function reduceHeldSave(holds, event) {
  if (event.type === "clear") {
    if (!holds.has(event.key)) return holds;
    const next = new Map(holds);
    next.delete(event.key);
    return next;
  }
  if (event.type === "start") {
    const prev = holds.get(event.key);
    if (prev?.phase === "pending" && prev.status === event.status && prev.n === event.n) return holds;
    const next = new Map(holds);
    next.set(event.key, { phase: "pending", status: event.status, n: event.n });
    return next;
  }
  if (event.type === "fail" || event.type === "refuse") {
    const prev = holds.get(event.key);
    if (prev?.phase === "failed" && prev.error === event.error && prev.n === event.n) return holds;
    const next = new Map(holds);
    next.set(event.key, { phase: "failed", error: event.error, n: event.n, ...(event.type === "refuse" ? { refused: true } : {}) });
    return next;
  }
  return holds;
}

/** Drop settled holds for the given keys, such as a failure a bulk save replaced.
 * A pending hold stays. That save has not settled, and dropping it lets another
 * write start before this one finishes.
 * @param {ReadonlyMap<string, HeldStatusSave>} holds
 * @param {Iterable<string>} keys
 */
export function clearHeldSaves(holds, keys) {
  let next = holds;
  for (const key of keys) {
    if (next.get(key)?.phase === "pending") continue;
    next = reduceHeldSave(next, { type: "clear", key });
  }
  return next;
}

/** Rows a bulk status write may include. A row still saving is left out so the
 * two writes cannot overlap.
 * @template T
 * @param {readonly T[]} rows
 * @param {ReadonlyMap<string, HeldStatusSave>} holds
 * @param {(row: T) => string} keyOf
 * @returns {{ write: T[], inFlight: T[] }}
 */
export function excludeInFlightStatusRows(rows, holds, keyOf) {
  const write = [];
  const inFlight = [];
  for (const row of rows) {
    if (holds.get(keyOf(row))?.phase === "pending") inFlight.push(row);
    else write.push(row);
  }
  return { write, inFlight };
}

/**
 * A tracker save started from a key or the bulk button, while it runs.
 * `keys` are the rows it writes. `refused` collects the rows that got a
 * different status key meanwhile, so the end of this save keeps their message.
 * @typedef {{ status: string, keys: ReadonlySet<string>, refused: Set<string> }} RunningStatusSave
 */

/** Rows to mark "not saved" when a status key arrives during another save. A
 * row that already has that status, or is getting it from the running save,
 * loses nothing.
 * @template {{ status: string }} T
 * @param {readonly T[]} rows
 * @param {string} status
 * @param {RunningStatusSave} running
 * @param {(row: T) => string} keyOf
 * @returns {T[]}
 */
export function refusedStatusRows(rows, status, running, keyOf) {
  return rows.filter((row) => (running.keys.has(keyOf(row)) ? running.status : row.status) !== status);
}

/** Failures for rows that are not currently mounted. The mounted row shows its own alert.
 * @param {ReadonlyMap<string, HeldStatusSave>} holds
 * @param {Iterable<string>} mountedKeys
 * @returns {{ key: string, n: string, error: string }[]}
 */
export function offscreenStatusFailures(holds, mountedKeys) {
  const visible = new Set(mountedKeys);
  const failures = [];
  for (const [key, hold] of holds) {
    if (hold.phase === "failed" && !hold.refused && !visible.has(key)) {
      failures.push({ key, n: hold.n, error: hold.error });
    }
  }
  return failures;
}

/** Refused status keys for rows that are not currently mounted. One key can be
 * refused for every checked row, so rows with the same message share a line.
 * @param {ReadonlyMap<string, HeldStatusSave>} holds
 * @param {Iterable<string>} mountedKeys
 * @returns {{ error: string, numbers: string[] }[]}
 */
export function offscreenStatusRefusals(holds, mountedKeys) {
  const visible = new Set(mountedKeys);
  const numbersByError = new Map();
  for (const [key, hold] of holds) {
    if (hold.phase !== "failed" || !hold.refused || visible.has(key)) continue;
    numbersByError.set(hold.error, [...(numbersByError.get(hold.error) ?? []), hold.n]);
  }
  return [...numbersByError].map(([error, numbers]) => ({ error, numbers }));
}
