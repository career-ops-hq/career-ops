import { addOffersToPipeline } from "@/lib/core/pipeline";
import type { DiscoveredOffer } from "@/lib/explore";
import { readJsonObject } from "@/lib/json-body";

// A page of discovered offers is a few hundred KB at most.
const MAX_BODY_BYTES = 2 * 1024 * 1024;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Free + reversible: append chosen discovered offers to data/pipeline.md AND
// record them in data/scan-history.tsv, via the core's CANONICAL exported writers
// (no parallel writer). No tokens spent.
export async function POST(req: Request) {
  const body = await readJsonObject<{ offers?: DiscoveredOffer[] }>(req, { maxBytes: MAX_BODY_BYTES });
  if (!body) return Response.json({ added: 0, error: "bad request" }, { status: 400 });
  const offers: DiscoveredOffer[] = Array.isArray(body.offers) ? body.offers : [];
  if (offers.length === 0) return Response.json({ added: 0 });

  const result = await addOffersToPipeline(offers);
  return Response.json(result);
}
