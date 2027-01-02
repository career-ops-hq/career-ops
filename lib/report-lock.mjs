// lib/report-lock.mjs — the lock of one report file.
//
// Every command that rewrites an existing report takes it from the read to the
// write, or the later one puts back what the earlier one changed. A command that
// needs the tracker lock too takes that one first.
//
// No packages here: application-answers.mjs imports it, and that one reads
// answers without node_modules.

import { acquireDirLock, tryAcquireDirLockSync } from './dir-lock.mjs';
import { canonicalLockPath } from './lock-path.mjs';

/**
 * Wait up to `timeoutMs` for the lock. Release it with releaseOrWarn.
 *
 * Throws `LOCK_TIMEOUT` when another command keeps the report. A folder that
 * cannot be written throws the code of that error instead: running the command
 * again does not help there.
 *
 * @param {string} reportPath
 * @param {{timeoutMs?: number}} [options]
 */
export async function acquireReportLock(reportPath, { timeoutMs = 5_000 } = {}) {
  const lockDir = `${canonicalLockPath(reportPath)}.lock`;
  const staleMs = 30_000;
  const denied = (/** @type {string | null | undefined} */ code) => code === 'EACCES' || code === 'EPERM';
  const lockError = (/** @type {string | null | undefined} */ mkdirError) => Object.assign(
    new Error(denied(mkdirError)
      ? `report cannot be locked (${mkdirError}): ${reportPath}; check that its folder can be written`
      : `report is busy: ${reportPath}; run the command again`),
    { code: denied(mkdirError) ? mkdirError : 'LOCK_TIMEOUT' },
  );
  try {
    // One try that does not wait: with no time left, a report nobody holds is
    // still had.
    const lock = tryAcquireDirLockSync(lockDir, { staleMs });
    if (lock) return lock;
    const waitMs = Math.max(0, timeoutMs);
    return await acquireDirLock(lockDir, {
      timeoutMs: waitMs,
      maxWaitMs: waitMs,
      retryMs: 25,
      staleMs,
      timeoutError: ({ lastMkdirError }) => lockError(lastMkdirError),
    });
  } catch (err) {
    // A folder that cannot be written refuses the lock's mkdir at once.
    if (err?.syscall === 'mkdir' && denied(err.code)) throw lockError(err.code);
    throw err;
  }
}
