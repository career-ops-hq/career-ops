// Pure status helpers for the macOS (launchd) and Linux (cron) scan schedule.
// The install scripts write CRON_MARKER on the crontab line they own.
export const CRON_MARKER = "# career-ops recurring scan";

const EMPTY_TASK = { exists: false, enabled: false, status: null, nextRun: null, lastRun: null };

export function parseCrontab(text) {
  const line = String(text).split("\n").map((l) => l.trimEnd()).find((l) => l.endsWith(CRON_MARKER));
  if (line === undefined) return { exists: false, enabled: false };
  return { exists: true, enabled: !line.trimStart().startsWith("#") };
}

export function parseLaunchctlPrint(exitCode) {
  const loaded = exitCode === 0;
  return { exists: loaded, enabled: loaded };
}

// Next */15 boundary strictly after `now`, as an ISO string. Every UTC offset in
// use is a multiple of 15 minutes, so epoch quarters equal local quarters; this
// stays correct across DST transitions (wall-clock rounding repeated or skipped
// an hour at fall-back and spring-forward).
export function nextQuarterHour(now) {
  const QUARTER_MS = 15 * 60_000;
  return new Date((Math.floor(now.getTime() / QUARTER_MS) + 1) * QUARTER_MS).toISOString();
}

export function osScheduleStatus({ platform, crontabText, launchctlExitCode, tickMtimeMs, now }) {
  let parsed;
  if (platform === "linux") parsed = parseCrontab(crontabText);
  else if (platform === "darwin") parsed = parseLaunchctlPrint(launchctlExitCode);
  else return { ...EMPTY_TASK };

  if (!parsed.exists) return { ...EMPTY_TASK };
  const lastRun = typeof tickMtimeMs === "number" ? new Date(tickMtimeMs).toISOString() : null;
  if (!parsed.enabled) return { exists: true, enabled: false, status: "Disabled", nextRun: null, lastRun };
  return { exists: true, enabled: true, status: "Ready", nextRun: nextQuarterHour(now), lastRun };
}

// The runner stamps the tick file on every start, so a tick older than two
// missed 15-minute checks means the outside scheduler stopped calling it.
export const EXTERNAL_TICK_FRESH_MS = 35 * 60_000;

/**
 * Status when CAREER_OPS_SCHEDULER=external: a systemd timer, a container
 * sidecar or another host runs the runner, so there is no crontab or launchd
 * job to read. The runner's own tick is the evidence that it is being called.
 */
export function externalScheduleStatus({ tickMtimeMs, now }) {
  const lastRun = typeof tickMtimeMs === "number" ? new Date(tickMtimeMs).toISOString() : null;
  const fresh = typeof tickMtimeMs === "number" && now.getTime() - tickMtimeMs <= EXTERNAL_TICK_FRESH_MS;
  if (!fresh) return { exists: true, enabled: false, status: "No recent check", nextRun: null, lastRun };
  // The outside timer's phase is unknown, so no next check is claimed.
  return { exists: true, enabled: true, status: "Ready", nextRun: null, lastRun };
}

export function schedulerIsExternal(env = process.env) {
  return String(env.CAREER_OPS_SCHEDULER || "").trim().toLowerCase() === "external";
}
