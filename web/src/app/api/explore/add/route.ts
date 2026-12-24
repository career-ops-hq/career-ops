import { NextRequest } from "next/server";
import { addOffersToPipeline } from "@/lib/core/pipeline";
import type { DiscoveredOffer } from "@/lib/explore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Free + reversible: append chosen discovered offers to data/pipeline.md AND
// record them in data/scan-history.tsv, via the core's CANONICAL exported writers
// (no parallel writer). No tokens spent. `historyOnly` is Explore's "Try again":
// the offers are saved already and only their scan-history line is missing.
export async function POST(req: NextRequest) {
  let offers: DiscoveredOffer[] = [];
  let historyOnly = false;
  try {
    const body = (await req.json()) as { offers?: DiscoveredOffer[]; historyOnly?: boolean };
    offers = Array.isArray(body.offers) ? body.offers : [];
    historyOnly = body.historyOnly === true;
  } catch {
    return Response.json({ added: 0, error: "bad request" }, { status: 400 });
  }
  if (offers.length === 0) return Response.json({ added: 0 });

  const result = await addOffersToPipeline(offers, historyOnly);
  return Response.json(result);
}
