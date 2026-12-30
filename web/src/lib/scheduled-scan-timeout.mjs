export const MAX_ATTEMPTS = 3;
export const SCAN_TIMEOUT_MS = 25 * 60 * 1_000;
const MIN_SCAN_TIMEOUT_MINUTES = 5;
const MAX_SCAN_TIMEOUT_MINUTES = 600;

/**
 * The scan's time limit: the job's own `scanTimeoutMinutes`, then
 * CAREER_OPS_SCHEDULED_SCAN_TIMEOUT_MINUTES, then 25 minutes.
 */
export function scanTimeoutMs(job, env = process.env) {
  for (const value of [job.scanTimeoutMinutes, env.CAREER_OPS_SCHEDULED_SCAN_TIMEOUT_MINUTES]) {
    if (value === undefined || value === null || String(value).trim() === "") continue;
    const minutes = Number(value);
    if (!Number.isFinite(minutes) || minutes <= 0) continue;
    return Math.min(MAX_SCAN_TIMEOUT_MINUTES, Math.max(MIN_SCAN_TIMEOUT_MINUTES, Math.round(minutes))) * 60_000;
  }
  return SCAN_TIMEOUT_MS;
}
