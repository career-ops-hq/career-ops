import { readFollowupsCadence } from "@/lib/followups-cadence";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The DEMAND loop, from the core's own followup-cadence.mjs --json. The run,
// its cache and the response shape live in lib/followups-cadence.ts, which the
// home page also reads for its first HTML.
// Default: capped list for the home card. `?full=1`: the complete cadence
// (entries + metadata + cadenceConfig) for the /followups tracker page.
export async function GET(req: Request) {
  const full = new URL(req.url).searchParams.get("full") === "1";
  const { status, body } = await readFollowupsCadence(full);
  return Response.json(body, { status });
}
