import { closedOffersInPipeline } from "@/lib/core/pipeline";
import { readJsonObject } from "@/lib/json-body";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Which of these postings the pipeline still holds closed — the read Explore's
// snapshot restore reconciles its saved Skip markers against. A Skip marker
// means the posting's row is closed, so a row reopened outside Explore (the
// Inbox toggle, another tab, an edit of pipeline.md) is no longer a reason to
// hide the card. The answer is the core's own (posting identity, struck-through
// and cached-JD rows included), read by closedOffersInPipeline; the URLs come
// back as they were asked about, so the marker stays the offer's own URL.
export async function POST(req: Request) {
  const body = await readJsonObject<{ urls?: unknown }>(req);
  if (!body) return Response.json({ closed: [], error: "bad request" }, { status: 400 });
  const asked = Array.isArray(body.urls) ? body.urls.filter((url): url is string => typeof url === "string") : [];
  if (asked.length === 0) return Response.json({ closed: [] });

  const result = await closedOffersInPipeline(asked);
  // A read that failed answers the error with no closed set: the client keeps
  // nothing hidden then rather than trusting a half answer.
  if (result.error) return Response.json({ closed: [], error: result.error }, { status: 503 });
  return Response.json({ closed: result.closed });
}
