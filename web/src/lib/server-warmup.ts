// Background warm-up for the first request after server start (see
// src/instrumentation.ts). Fire-and-forget; every error is swallowed: a warm-up
// that fails leaves the cache cold, which is the behaviour without it, and a
// failed run is not cached (lib/core-run-cache.mjs), so the request path still
// runs it again and reports the failure.
export function scheduleWarmup(env: NodeJS.ProcessEnv = process.env): boolean {
  // `next build` loads instrumentation to prerender; a build has no user data
  // and must never spawn a core script. Tests never start a server.
  if (env.NEXT_PHASE === "phase-production-build" || env.NODE_ENV === "test") return false;
  setTimeout(() => void warm().catch(() => {}), 0).unref?.();
  return true;
}

async function warm() {
  // Same modules, process env and cwd as a request, so CAREER_OPS_ROOT and the
  // cache key resolve exactly as they will at request time. The cadence run is
  // keyed by route alone ("followup-cadence"): home (full=false) and /followups
  // (full=true) share one cached script run. readWhatsNew is not cached; calling
  // it loads the core helpers it imports lazily (text key, aggregator rule,
  // workplace policy), which is its cold-start cost.
  const [{ readFollowupsCadence }, { readWhatsNew }] = await Promise.all([
    import("@/lib/followups-cadence"),
    import("@/lib/whats-new-read"),
  ]);
  await Promise.allSettled([readFollowupsCadence(false), readWhatsNew(new URLSearchParams())]);
}
