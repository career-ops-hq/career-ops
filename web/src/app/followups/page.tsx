import Link from "next/link";
import { FollowupsView } from "@/components/followups/followups-view";
import { readFollowupsEnabled } from "@/lib/followups-server";
import { readFollowupsCadence } from "@/lib/followups-cadence";
import { firstPaintWaitMs } from "@/lib/first-paint-wait.mjs";

export const dynamic = "force-dynamic"; // cadence is computed fresh per request

// The full cadence for the first HTML, from the same cached run as
// GET /api/followups?full=1, so the table paints with the page instead of after a
// client fetch. The core script can be slow on a cold cache: wait at most
// CADENCE_WAIT_MS, then let the view fetch it after paint as before. A wait of 0
// (CAREER_OPS_WEB_FIRST_PAINT_WAIT_MS, lib/first-paint-wait.mjs) skips the read.
const CADENCE_WAIT_MS = 150;
async function readInitialCadence(): Promise<Record<string, unknown> | undefined> {
  const waitMs = firstPaintWaitMs(CADENCE_WAIT_MS);
  if (waitMs === 0) return undefined;
  const run = readFollowupsCadence(true)
    .then((r) => (r.status === 200 ? r.body : undefined))
    .catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(resolve, waitMs, undefined);
  });
  try {
    return await Promise.race([run, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export default async function FollowupsPage() {
  if (!readFollowupsEnabled()) {
    return (
      <div className="mx-auto max-w-2xl px-6 py-10">
        <h1 className="font-display text-2xl tracking-tight text-landing">Follow-ups are turned off</h1>
        <p className="mt-2 text-sm text-muted">
          Turn them back on in{" "}
          <Link href="/config" className="font-medium text-brand-text hover:underline">Config</Link>, or set{" "}
          <span className="font-mono">follow_ups.enabled: true</span> in <span className="font-mono">config/profile.yml</span>.
        </p>
      </div>
    );
  }
  // No <Suspense> here: this route renders per request, so useSearchParams needs
  // none, and an empty boundary would commit blank and then hold the view for
  // React's ~300ms fallback throttle on a first visit.
  return <FollowupsView initial={await readInitialCadence()} />;
}
