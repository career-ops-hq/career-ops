/**
 * Persist inbox Skip/undo by flipping the `data/pipeline.md` checkbox for one
 * posting URL. localStorage is only a cache; this is the file write.
 *
 * The URL is a matcher, never a filesystem path. Only the checkbox on matching
 * Pending rows changes — company/role and every other line stay byte-identical.
 *
 * The rule and the write are the core's lib/inbox-skip.mjs (./core/inbox-skip.mjs
 * is a byte copy), the module the dashboard's Inbox `x` and `u` keys run through
 * the core's inbox-skip.mjs (#5269). This file only loads the core pipeline
 * lock from the checkout and hands it over.
 */
import { pathToFileURL } from "node:url";
import { postingUrl } from "./posting-url.mjs";
import { applyInboxSkip, inboxRowTarget, jobUrlFromRest, setInboxSkip as setInboxSkipWithLock } from "./core/inbox-skip.mjs";

export { postingUrl, applyInboxSkip, jobUrlFromRest };

const unlocked = (_pipelinePath, run) => run();

/**
 * Read-modify-write `pipeline.md` under the core pipeline lock when available.
 *
 * @param {string} pipelinePath absolute path to data/pipeline.md
 * @param {string} url posting URL or `local:jds/` reference
 * @param {boolean} done
 * @param {{ lockModule?: string, timeoutMs?: number, row?: string, at?: number, of?: number }} [options]
 *   row: only that line may be flipped (an undo naming the row a Skip closed);
 *   at: which of identical rows it is (0-based); of: how many identical rows
 *   there were when the handle was written
 * @returns {Promise<{ ok: true, text: string, matched: number, changed: number,
 *   rows: { row: string, at: number, of: number }[], durabilityError?: string }
 *   | { ok: false, error: "invalid-url" | "unmatched" | "not-found" | "busy" | "stale" }>}
 *   durabilityError: the rows changed in the file but the directory sync after
 *   the rename failed — the handles come back with the error.
 */
export async function setInboxSkip(pipelinePath, url, done, options = {}) {
  // A posting URL or a `local:jds/` reference (a pasted JD's row, #7854).
  const parsed = inboxRowTarget(url);
  if (!parsed) return { ok: false, error: "invalid-url" };
  const row = { row: options.row, at: options.at, of: options.of };

  const lockModule = options.lockModule;
  if (!lockModule) return setInboxSkipWithLock(pipelinePath, parsed, done, unlocked, {}, row);

  const mod = await import(/* webpackIgnore: true */ pathToFileURL(lockModule).href);
  if (typeof mod.withPipelineLock !== "function") {
    throw new Error("pipeline-lock.mjs has no withPipelineLock");
  }
  return setInboxSkipWithLock(pipelinePath, parsed, done, mod.withPipelineLock, {
    timeoutMs: options.timeoutMs ?? (Number(process.env.CAREER_OPS_WEB_LOCK_TIMEOUT_MS) || 5_000),
    retryMs: 50,
  }, row);
}
