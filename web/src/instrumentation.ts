// Runs once when a Next.js server instance starts (next start / next dev).
//
// The home page and /followups server-render the follow-ups cadence (and the
// home page the fresh matches) but wait only briefly for them; past that the
// section is fetched after paint and pushes the page down. On the first request
// after start the core-run cache is cold (followup-cadence.mjs takes ~0.3-0.6s),
// so that first visit always fell back. lib/server-warmup.ts warms it.
//
// Never awaited: register() must finish before the server takes requests, and
// startup must not wait on a core script. The NEXT_RUNTIME check is replaced at
// compile time, so the edge bundle does not include the Node-only warm-up.
export function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    void import("@/lib/server-warmup").then((m) => m.scheduleWarmup()).catch(() => {});
  }
}
