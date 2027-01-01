import { addUrlToPipeline } from "@/lib/core/pipeline-add-url";
import { parseAddUrlRequest } from "@/lib/core/pipeline-url.mjs";
import { readJsonObject } from "@/lib/json-body";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Free + no evaluation: the Pipeline page's "Add a job URL" (#8752). One pasted
// posting URL, tracking params stripped, written to data/pipeline.md by the
// core's appendToPipeline() (the scanner's writer) so the CLI reads the same
// row. Nothing is fetched: a LinkedIn posting is never opened (#4121).
export async function POST(req: Request) {
  const body = await readJsonObject(req, { maxBytes: 16 * 1024 });
  if (!body) return Response.json({ ok: false, error: "bad request" }, { status: 400 });
  const parsed = parseAddUrlRequest(body);
  if ("error" in parsed) return Response.json({ ok: false, error: parsed.error }, { status: 400 });

  const result = await addUrlToPipeline(parsed.url);
  if (!result.ok) return Response.json(result, { status: result.invalid ? 400 : 500 });
  return Response.json(result);
}
