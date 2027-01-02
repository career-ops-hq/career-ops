import { skipOffersToPipeline } from "@/lib/core/pipeline";
import type { DiscoveredOffer } from "@/lib/explore";
import { readJsonObject } from "@/lib/json-body";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// "Skip" on an Explore result: close the posting's data/pipeline.md row (or add
// it closed, when it has none) so later scans leave the role out. Free, no
// tokens, no scan-history row. Undo is the existing Inbox skip API, called with
// done:false.
export async function POST(req: Request) {
  const body = await readJsonObject<{ offers?: unknown }>(req);
  if (!body) return Response.json({ skipped: 0, error: "bad request" }, { status: 400 });
  const offers = Array.isArray(body.offers) ? (body.offers as DiscoveredOffer[]) : [];
  if (offers.length === 0) return Response.json({ skipped: 0 });

  const result = await skipOffersToPipeline(offers);
  return Response.json(result);
}
