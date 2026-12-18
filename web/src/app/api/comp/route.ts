import { readCompByN } from "@/lib/comp-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Pay fields per tracker row, keyed by the row id. The Pipeline page fetches
// this after it renders: the query spawns tracker.mjs, and awaiting it in the
// page held the whole page behind its loading boundary on every navigation.
export async function GET() {
  return Response.json({ pay: Object.fromEntries(await readCompByN()) });
}
