import { pipelineSummary, withAppliedDates, withCloseDates } from "@/lib/career-ops";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const summary = pipelineSummary();
    const withClose = await withCloseDates(summary.applications);
    const applications = await withAppliedDates(withClose);
    return Response.json({
      applications,
      rootExists: summary.rootExists,
    });
  } catch (err) {
    console.error("GET /api/tracker failed", err);
    return Response.json(
      { error: "Failed to load tracker applications" },
      { status: 500 },
    );
  }
}
