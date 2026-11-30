import { readWhatsNew } from "@/lib/whats-new-read";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The SUPPLY loop, ZERO tokens: "new matches this week" from the history past
// free scans wrote. The read lives in lib/whats-new-read.ts, which the home
// page also uses for its first HTML.
export async function GET(req: Request) {
  const { status, body } = await readWhatsNew(new URL(req.url).searchParams);
  return Response.json(body, { status });
}
