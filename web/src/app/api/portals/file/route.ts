import fs from "node:fs";
import { careerOpsRoot, portalsConfigPath } from "@/lib/career-ops";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TEXT_HEADERS = { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" };

function isMissing(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error
    && (error as { code?: unknown }).code === "ENOENT";
}

// The user's portals.yml as text, so the schedule form can open it in a new tab
// (#10742). Browsers refuse file:// links, and the real path carries the
// account name, so the link names no path at all.
export async function GET() {
  let text: string;
  try {
    text = fs.readFileSync(portalsConfigPath(careerOpsRoot()), "utf8");
  } catch (error) {
    if (isMissing(error)) {
      return new Response("portals.yml has not been created yet.\n", { status: 404, headers: TEXT_HEADERS });
    }
    return new Response("Could not read portals.yml.\n", { status: 500, headers: TEXT_HEADERS });
  }
  return new Response(text, { headers: TEXT_HEADERS });
}
