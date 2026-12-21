import { NextRequest } from "next/server";
import { skipOffersToPipeline } from "@/lib/core/pipeline";
import type { DiscoveredOffer } from "@/lib/explore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// "Skip" on an Explore result: close the posting's data/pipeline.md row (or add
// it closed, when it has none) so later scans leave the role out. Free, no
// tokens, no scan-history row. Undo is the existing Inbox skip API, called with
// done:false.
export async function POST(req: NextRequest) {
  let offers: DiscoveredOffer[] = [];
  try {
    const body = (await req.json()) as { offers?: DiscoveredOffer[] };
    offers = Array.isArray(body.offers) ? body.offers : [];
  } catch {
    return Response.json({ skipped: 0, error: "bad request" }, { status: 400 });
  }
  if (offers.length === 0) return Response.json({ skipped: 0 });

  const result = await skipOffersToPipeline(offers);
  return Response.json(result);
}
