import {
  createScheduledJob,
  listScheduledJobs,
  parseScheduledJobInput,
  ScheduledJobValidationError,
} from "@/lib/scheduled-jobs";
import { readJsonObject } from "@/lib/json-body";

const MAX_BODY_BYTES = 64 * 1024;

function apiError(error: unknown, fallback: string) {
  if (error instanceof ScheduledJobValidationError || (error instanceof SyntaxError)) return { status: 400, body: { error: error.message || fallback } };
  if (error instanceof Error && /lock timeout/i.test(error.message)) return { status: 409, body: { error: "Scheduled jobs are busy; try again." } };
  return { status: 500, body: { error: fallback } };
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return Response.json(listScheduledJobs(), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const failure = apiError(error, "Could not read scheduled jobs.");
    return Response.json(failure.body, { status: failure.status });
  }
}

export async function POST(req: Request) {
  try {
    const body = await readJsonObject(req, { maxBytes: MAX_BODY_BYTES });
    if (!body) throw new ScheduledJobValidationError("Scheduled job body must be a JSON object.");
    const fields = parseScheduledJobInput(body);
    const job = await createScheduledJob(fields);
    return Response.json(job, { status: 201 });
  } catch (error) {
    const failure = apiError(error, "Could not create scheduled job.");
    return Response.json(failure.body, { status: failure.status });
  }
}
