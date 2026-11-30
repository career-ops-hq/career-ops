/**
 * How long a page waits for a slow read (the follow-ups cadence, fresh matches)
 * before it renders without it and the view fetches it after paint.
 *
 * CAREER_OPS_WEB_FIRST_PAINT_WAIT_MS overrides the default. 0 means never wait:
 * the first HTML carries no seed and the view always fetches on mount. The
 * browser suites for that fallback path (followups-loading, loading-transition)
 * set 0, because a warm cache would otherwise answer in time on every load and
 * the path they guard (busy table, error with Retry) would never run.
 * Anything that is not a non-negative integer keeps the default.
 * @param {number} fallback
 * @param {Record<string, string | undefined>} [env]
 * @returns {number}
 */
export function firstPaintWaitMs(fallback, env = process.env) {
  const raw = env.CAREER_OPS_WEB_FIRST_PAINT_WAIT_MS;
  if (raw === undefined || !/^\d+$/.test(raw.trim())) return fallback;
  return Number(raw.trim());
}
